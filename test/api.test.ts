import { describe, expect, test } from "bun:test";
import { HEADERS_MS, makeApiFetch, STAY_MS, type Fetch } from "../src/api";
import { preflight, withCors } from "../worker/cors";

const SECOND = "https://proxy.test";

function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k), m };
}

/** A network where `blocked` hosts can't be reached: refused, or never answering (dropped packets). */
function network(o: { blocked: Set<string>; hang?: boolean }) {
  const calls: string[] = [];
  const f: Fetch = (url, init) => {
    calls.push(url);
    const host = url.startsWith("http") ? new URL(url).origin : "app";
    if (!o.blocked.has(host)) return Promise.resolve(new Response(`ok ${host}`));
    if (!o.hang) return Promise.reject(new TypeError("Load failed"));
    return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
  };
  return { f, calls };
}

describe("apiFetch", () => {
  test("goes straight to the app's origin when it answers", async () => {
    const net = network({ blocked: new Set() });
    const api = makeApiFetch({ second: SECOND, fetch: net.f, storage: memory() });
    expect(await (await api("/api/sync/pull?after=0")).text()).toBe("ok app");
    expect(net.calls).toEqual(["/api/sync/pull?after=0"]);
  });

  test("blocked: the same request through the proxy, then the proxy first for a while", async () => {
    let now = 1_000;
    const net = network({ blocked: new Set(["app"]) });
    const storage = memory();
    const api = makeApiFetch({ second: SECOND, fetch: net.f, storage, now: () => now });
    expect(await (await api("/api/tts?x=1")).text()).toBe(`ok ${SECOND}`);
    expect(net.calls).toEqual(["/api/tts?x=1", `${SECOND}/api/tts?x=1`]);
    net.calls.length = 0;
    await api("/api/fill", { method: "POST", body: "{}" });
    expect(net.calls).toEqual([`${SECOND}/api/fill`]);
    // A reload during the match remembers it.
    net.calls.length = 0;
    await makeApiFetch({ second: SECOND, fetch: net.f, storage, now: () => now })("/api/a");
    expect(net.calls).toEqual([`${SECOND}/api/a`]);
    // After a while the app's origin is tried again.
    now += STAY_MS + 1;
    net.calls.length = 0;
    await api("/api/b");
    expect(net.calls).toEqual(["/api/b", `${SECOND}/api/b`]);
  });

  test("the proxy failing while the app's origin is back: straight again", async () => {
    const net = network({ blocked: new Set(["app"]) });
    const storage = memory();
    const api = makeApiFetch({ second: SECOND, fetch: net.f, storage });
    await api("/api/a");
    const back = network({ blocked: new Set([SECOND]) });
    const api2 = makeApiFetch({ second: SECOND, fetch: back.f, storage });
    expect(await (await api2("/api/b")).text()).toBe("ok app");
    expect(back.calls).toEqual([`${SECOND}/api/b`, "/api/b"]);
    back.calls.length = 0;
    await api2("/api/c");
    expect(back.calls).toEqual(["/api/c"]);
    expect(storage.m.size).toBe(0);
  });

  test("an address that never answers counts as blocked after HEADERS_MS", async () => {
    const net = network({ blocked: new Set(["app"]), hang: true });
    const api = makeApiFetch({ second: SECOND, fetch: net.f, storage: memory() });
    const t0 = performance.now();
    const res = api("/api/sync/push", { method: "POST", body: "[]" });
    expect(await (await res).text()).toBe(`ok ${SECOND}`);
    expect(performance.now() - t0).toBeGreaterThanOrEqual(HEADERS_MS - 50);
  }, HEADERS_MS + 2_000);

  test("an HTTP error is an answer: no second try", async () => {
    const calls: string[] = [];
    const api = makeApiFetch({ second: SECOND, fetch: async (url) => (calls.push(url), new Response("boom", { status: 500 })), storage: memory() });
    expect((await api("/api/x")).status).toBe(500);
    expect(calls).toEqual(["/api/x"]);
  });

  test("the caller giving up is not a block, and both failing throws the first error", async () => {
    const net = network({ blocked: new Set(["app"]), hang: true });
    const api = makeApiFetch({ second: SECOND, fetch: net.f, storage: memory() });
    await expect(api("/api/tts", { signal: AbortSignal.timeout(50) })).rejects.toThrow();
    expect(net.calls).toEqual(["/api/tts"]);
    const down = network({ blocked: new Set(["app", SECOND]) });
    const api2 = makeApiFetch({ second: SECOND, fetch: down.f, storage: memory() });
    await expect(api2("/api/x")).rejects.toThrow("Load failed");
  });

  test("no proxy (dev): plain fetch", async () => {
    const net = network({ blocked: new Set(["app"]) });
    await expect(makeApiFetch({ fetch: net.f })("/api/x")).rejects.toThrow();
    expect(net.calls).toEqual(["/api/x"]);
  });
});

describe("CORS for the proxy", () => {
  const APP = "https://rcfc.test";
  const req = (path: string, init: RequestInit = {}) => new Request(`https://rcfc.test${path}`, init);

  test("preflight from the app's origin", () => {
    const res = preflight(req("/api/sync/push", { method: "OPTIONS", headers: { origin: APP, "access-control-request-headers": "x-user-code" } }), APP)!;
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(APP);
    expect(res.headers.get("access-control-allow-headers")).toContain("x-user-code");
    expect(preflight(req("/oauth/check", { method: "OPTIONS", headers: { origin: APP } }), APP)!.status).toBe(204);
  });

  test("another origin, other paths and plain requests get nothing", () => {
    expect(preflight(req("/api/x", { method: "OPTIONS", headers: { origin: "https://evil.test" } }), APP)!.status).toBe(403);
    expect(preflight(req("/oauth/token", { method: "OPTIONS", headers: { origin: APP } }), APP)).toBeNull();
    expect(preflight(req("/api/x"), APP)).toBeNull();
    expect(withCors(req("/api/x", { headers: { origin: "https://evil.test" } }), new Response("x"), APP).headers.get("access-control-allow-origin")).toBeNull();
    expect(withCors(req("/api/x", { headers: { origin: APP } }), new Response("x"), undefined).headers.get("access-control-allow-origin")).toBeNull();
  });

  test("responses readable by the app, streams kept", async () => {
    const body = new ReadableStream({ start: (c) => (c.enqueue(new TextEncoder().encode('{"a":1}\n')), c.close()) });
    const res = withCors(req("/api/pictures", { method: "POST", headers: { origin: APP } }), new Response(body, { status: 201, headers: { "content-type": "application/x-ndjson" } }), APP);
    expect(res.status).toBe(201);
    expect(res.headers.get("access-control-allow-origin")).toBe(APP);
    expect(res.headers.get("content-type")).toBe("application/x-ndjson");
    expect(await res.text()).toBe('{"a":1}\n');
  });
});
