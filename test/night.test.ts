import { describe, expect, it } from "bun:test";
import { Collection, EventFactory } from "../src/domain/collection";
import type { AppEvent } from "../src/domain/events";
import { SCENE_MODEL } from "../src/domain/pictures";
import { SUMMARY_MODEL } from "../src/domain/summary";
import { night } from "../worker/night";
import type { AiRunner, BlobStore } from "../worker/pictures";
import { appendEvents, loadEvents, type WireEvent } from "../worker/sync";
import { sqliteD1 } from "./support/d1";
import { T0 } from "./support/harness";

class MemoryBucket implements BlobStore {
  objects = new Map<string, Uint8Array>();
  async put(key: string, value: ArrayBuffer | Uint8Array | string) {
    this.objects.set(key, typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value));
  }
  async get(key: string) {
    const o = this.objects.get(key);
    return o ? { body: new Response(new Blob([o as Uint8Array<ArrayBuffer>])).body! } : null;
  }
}

/** Scene LLM, image model and notes model stand-ins. */
class FakeAi implements AiRunner {
  calls: string[] = [];
  async run(model: string, input: unknown) {
    this.calls.push(model);
    if (model === SCENE_MODEL) {
      const user = (input as { messages: { content: string }[] }).messages[1].content;
      if (user.includes("Meanings:")) return { response: JSON.stringify({ meaning: 1 }) };
      const word = /Word: (.*)/.exec(user)![1];
      return { response: JSON.stringify(word === "pero" ? { kind: "none" } : { kind: "scene", scene: `A scene for ${word}.` }) };
    }
    if (model === SUMMARY_MODEL) return { response: JSON.stringify({ gist: "g", forms: "", notes: [], examples: ["**a** b", "**a** c", "**a** d", "**a** e"] }) };
    return { image: btoa("jpeg") };
  }
}

function account(words: [string, string][], device = "phone"): AppEvent[] {
  const f = new EventFactory(device, () => T0);
  const pair = { from: "es", to: "en" };
  const out: AppEvent[] = [f.preset({ preset_id: 7 }), f.deck("Spanish", 7, pair, 11)];
  for (const [front, back] of words) out.push(...f.note(11, { front, back }, pair));
  return out;
}

const A = "ABCDEFGHIJKLMN23";
const B = "ZYXWVUTSRQPNML23";

async function setup() {
  const db = sqliteD1();
  await appendEvents(db, A, account([["la torre", "tower"], ["pero", "but"], ["el perro", "dog"]]) as unknown as WireEvent[]);
  await appendEvents(db, B, account([["la torre", "tower"]], "other") as unknown as WireEvent[]);
  const env = { DB: db, MEDIA: new MemoryBucket(), now: () => T0 + 60_000 };
  return { db, env, ai: new FakeAi() };
}

async function fold(db: ReturnType<typeof sqliteD1>, code: string): Promise<Collection> {
  const col = new Collection();
  for (const e of await loadEvents(db, code)) col.apply(e as AppEvent);
  return col;
}

describe("the nightly job", () => {
  it("draws the pictures words lack, shared between accounts, and writes their notes in both languages", async () => {
    const { db, env, ai } = await setup();
    const r = await night(ai, env);
    expect(r).toMatchObject({ accounts: 2, pictures: 3, none: 1, failed: 0, stopped: "done" });
    const a = await fold(db, A), b = await fold(db, B);
    const pic = (col: Collection, word: string) => [...col.notes.values()].find((n) => n.fields.front === word)!;
    expect(pic(a, "la torre").picture?.key).toMatch(/^pics\//);
    expect(pic(b, "la torre").picture?.key).toBe(pic(a, "la torre").picture!.key); // drawn once
    expect(pic(a, "pero").noPicture).toBe(true);
    expect(ai.calls.filter((m) => m !== SCENE_MODEL && m !== SUMMARY_MODEL)).toHaveLength(2); // torre, perro
    expect(r.notes).toBe(6); // three words, in Spanish and English; torre's shared with the other account
    // Again: nothing left to do.
    const again = await night(ai, env);
    expect(again).toMatchObject({ pictures: 0, none: 0, notes: 0 });
  });

  it("spends only what's left under the cap", async () => {
    const { db, env, ai } = await setup();
    await db.prepare("INSERT INTO ai_budget (day, neurons) VALUES (?, ?)").bind(new Date(T0).toISOString().slice(0, 10), 9_460).all();
    const r = await night(ai, env);
    expect(r.stopped).toBe("budget");
    expect(r.pictures).toBe(0);
  });
});
