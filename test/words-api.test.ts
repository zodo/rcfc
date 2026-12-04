// The words API (worker/api.ts): a key from the app, tool calls with it, the
// guide and the OpenAPI spec, on bun:sqlite with the real migrations.
import { describe, expect, it } from "bun:test";
import { Collection, EventFactory } from "../src/domain/collection";
import type { AppEvent } from "../src/domain/events";
import { newSyncCode } from "../src/domain/sync";
import { handleApi } from "../worker/api";
import { preflight } from "../worker/cors";
import { appendEvents, handleSync, loadEvents, type WireEvent } from "../worker/sync";
import { sqliteD1 } from "./support/d1";

const ORIGIN = "https://rcfc.example";

async function world() {
  const db = sqliteD1();
  const code = newSyncCode();
  const f = new EventFactory("phone");
  const events: AppEvent[] = [f.preset({ preset_id: 7 }), f.deck("Spanish", 7, { from: "es", to: "en" }, 11), ...f.note(11, { front: "el perro", back: "dog" }, { from: "es", to: "en" })];
  await appendEvents(db, code, events as WireEvent[]);
  const call = async (path: string, init: RequestInit = {}) => (await handleApi(new Request(ORIGIN + path, init), db, ORIGIN))!;
  const key = async (method = "GET") => ((await (await call("/api/v1/key", { method, headers: { "x-user-code": code } })).json()) as { key: string }).key;
  const tool = (name: string, k: string, body: unknown) => call(`/api/v1/${name}`, { method: "POST", headers: { authorization: `Bearer ${k}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { db, code, call, key, tool };
}

describe("words API", () => {
  it("gives the app one key, the same until replaced", async () => {
    const { key } = await world();
    const k = await key();
    expect(k).toMatch(/^rcfc_[a-z2-7]{32}$/);
    expect(await key()).toBe(k);
    const k2 = await key("POST");
    expect(k2).not.toBe(k);
    expect(await key()).toBe(k2);
  });

  it("refuses the key route without a sync code", async () => {
    const { call } = await world();
    expect((await call("/api/v1/key")).status).toBe(401);
  });

  it("runs the connector's tools with the key, writing the app's events", async () => {
    const { db, code, key, tool, call } = await world();
    const k = await key();
    const ov = await tool("overview", k, {});
    expect(ov.status).toBe(200);
    expect(ov.headers.get("access-control-allow-origin")).toBe("*");
    expect(((await ov.json()) as { words: number }).words).toBe(1);

    const add = await tool("add_words", k, { words: [{ word: "el gato", translation: "cat", language: "es", stickers: ["Pets"] }] });
    expect(add.status).toBe(200);
    const added = (await add.json()) as { added: { id: number }[] };
    expect(added.added).toHaveLength(1);

    const col = new Collection();
    for (const e of await loadEvents(db, code)) col.apply(e as AppEvent);
    expect(col.liveNotes().map((n) => n.fields.front).sort()).toEqual(["el gato", "el perro"]);
    expect(col.liveLabels().map((l) => l.name)).toEqual(["Pets"]);

    // A read tool by GET, the key in the query, numbers from the query string.
    const found = await call(`/api/v1/find_words?key=${k}&sticker=Pets&limit=5`);
    expect(found.status).toBe(200);
    expect(((await found.json()) as { total: number }).total).toBe(1);
  });

  it("says why a call can't be done", async () => {
    const { key, tool, call } = await world();
    const k = await key();
    expect((await tool("overview", "rcfc_" + "a".repeat(32), {})).status).toBe(401);
    const bad = await tool("add_words", k, { words: [] });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toContain("words");
    const unknown = await tool("edit_words", k, { words: [{ id: 123, word: "x" }] });
    expect(unknown.status).toBe(400);
    expect((await call(`/api/v1/add_words?key=${k}`)).status).toBe(405);
    expect((await tool("nope", k, {})).status).toBe(404);
  });

  it("stops working once the server copy is deleted, and an old key stops when replaced", async () => {
    const { db, code, key, tool } = await world();
    const old = await key();
    const k = await key("POST");
    expect((await tool("overview", old, {})).status).toBe(401);
    await handleSync(new Request(ORIGIN + "/api/sync/delete", { method: "POST", headers: { "x-user-code": code } }), db);
    expect((await tool("overview", k, {})).status).toBe(401);
  });

  it("describes itself: llms.txt and an OpenAPI spec ChatGPT takes", async () => {
    const { call } = await world();
    const txt = await (await call("/llms.txt")).text();
    expect(txt).toContain(`POST ${ORIGIN}/api/v1/add_words`);
    expect(txt).toContain("Authorization: Bearer");
    const spec = (await (await call("/api/v1/openapi.json")).json()) as { servers: { url: string }[]; paths: Record<string, { post: { operationId: string; description: string } }> };
    expect(spec.servers[0].url).toBe(ORIGIN);
    const ops = Object.values(spec.paths).map((p) => p.post);
    expect(ops.map((o) => o.operationId)).toContain("find_words");
    for (const o of ops) expect(o.description.length).toBeLessThanOrEqual(300);
  });

  it("lets any page call it, but not the app's key route", () => {
    const pre = (path: string) => preflight(new Request(ORIGIN + path, { method: "OPTIONS", headers: { origin: "https://elsewhere.example" } }), ORIGIN);
    expect(pre("/api/v1/overview")!.headers.get("access-control-allow-origin")).toBe("*");
    expect(pre("/api/v1/key")!.status).toBe(403);
  });
});
