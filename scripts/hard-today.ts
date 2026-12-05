// What "today's hard cards again" would draw, per pile, under different rules,
// on a real log replayed through the real RWKV model (no browser).
//
//   bun scripts/hard-today.ts <backup.json>          a Settings → Download backup file
//   RCFC_CODE=<sync code> bun scripts/hard-today.ts  pulls the account from production
//   [--url https://rcfc-preview.zzodoo.workers.dev] [--at 2026-11-27T22:00]
import { readFileSync } from "node:fs";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { initSync, Rwkv } from "../src/rwkv/pkg/rcfc_rwkv.js";
import type { EngineApi } from "../src/engine/client";
import { Store } from "../src/store";
import { StudySession } from "../src/session";
import { studyDay } from "../src/domain/rows";
import { pileLabel } from "../src/domain/labels";
import type { AppEvent, Review } from "../src/domain/events";
import type { EntityId } from "../src/domain/ids";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : undefined;
};
const base = opt("--url") ?? "https://rcfc.220400.xyz";
const atArg = opt("--at");
const at = atArg ? Date.parse(atArg) : Date.now();
const file = args[0];

async function loadEvents(): Promise<AppEvent[]> {
  if (file) {
    const data = JSON.parse(readFileSync(file, "utf8"));
    if (data?.app !== "rcfc" || !Array.isArray(data.events)) throw new Error("not an rcfc backup");
    return data.events;
  }
  const code = process.env.RCFC_CODE;
  if (!code) throw new Error("give a backup file or RCFC_CODE");
  const out: AppEvent[] = [];
  let after = 0;
  for (;;) {
    const res = await fetch(`${base}/api/sync/pull?after=${after}`, { headers: { "X-User-Code": code } });
    if (!res.ok) throw new Error(`pull: HTTP ${res.status}`);
    const page = (await res.json()) as { events: AppEvent[]; next?: number; last?: number; more?: boolean; upTo?: number };
    out.push(...page.events);
    const next = page.next ?? page.upTo ?? page.last;
    if (!page.events.length || next === undefined || next === after) break;
    after = next;
    if (page.more === false) break;
  }
  return out;
}

class WasmEngine implements EngineApi {
  private rt: Rwkv;
  private reviews = 0;
  private last: string | null = null;
  constructor(private weights: Uint8Array) {
    this.rt = new Rwkv(weights);
  }
  async init() {
    return { restored: 0, lastReviewId: null, modelSha: "local", loadMs: 0 };
  }
  async reset() {
    this.rt.free();
    this.rt = new Rwkv(this.weights);
    this.reviews = 0;
    return null;
  }
  async rekey() {
    return null;
  }
  async apply(rows: Float64Array, lastReviewId: string) {
    this.rt.apply(rows);
    this.reviews += rows.length / Rwkv.rowWidth();
    this.last = lastReviewId;
    return null;
  }
  async process(rows: Float64Array, lastReviewId: string) {
    const p = this.rt.process(rows);
    this.reviews += rows.length / Rwkv.rowWidth();
    this.last = lastReviewId;
    return p;
  }
  async undo(lastReviewId: string | null) {
    if (!this.rt.undo()) return false;
    this.reviews--;
    this.last = lastReviewId;
    return true;
  }
  async predict(rows: Float64Array) {
    return this.rt.predict(rows);
  }
  async flush() {}
  async stats() {
    return { memoryBytes: this.rt.memoryBytes, reviewsProcessed: this.reviews };
  }
}

const root = new URL("..", import.meta.url).pathname;
initSync({ module: readFileSync(`${root}src/rwkv/pkg/rcfc_rwkv_bg.wasm`) });
const engine = new WasmEngine(new Uint8Array(readFileSync(`${root}rwkv/models/RWKV_trained_on_101_4999.safetensors`)));

const events = await loadEvents();
const idb = new IDBFactory();
const dexie = { indexedDB: idb, IDBKeyRange };
const now = () => at;
{
  const { store } = await Store.open({ engine, dbName: "hard", dexie, now });
  await store.ingest(events);
  store.close();
}
await engine.reset();
const t0 = performance.now();
const { store, info } = await Store.open({ engine, dbName: "hard", dexie, now });
console.log(`${info.events} events, ${info.reviews} reviews replayed in ${((performance.now() - t0) / 1000).toFixed(1)} s; as of ${new Date(at).toLocaleString()}\n`);

const { col } = store;
const clock = store.clock();
const today = studyDay(clock.now, clock.tzOffsetMin, clock.rolloverHour);
const isToday = (r: Review) => studyDay(r.ts, r.payload.tz_offset_min, clock.rolloverHour) === today;
const todays = col.reviews.filter(isToday);
const piles = [...new Set(todays.map((r) => r.payload.pile).filter((p): p is string => !!p))];
if (!piles.length) console.log("No pile answers today.");

const H = 3_600_000;
const D = 24 * H;
const pct = (p: number | undefined) => (p === undefined ? "  –" : `${Math.round(p * 100)}`.padStart(3));
const pad = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s.padEnd(n));

for (const pile of piles) {
  const s = new StudySession(store, pile);
  const crossed = s.crossed(); // latest first: the order "tap for today's N again" stands them up
  if (!crossed.length) continue;
  const cards = crossed.map((id) => col.cards.get(id)!);
  const [p1, p3, p7] = await Promise.all([1, 3, 7].map((d) => store.predictAt(cards, at + d * D)));
  const mine = (id: EntityId) => todays.filter((r) => r.payload.card_id === id && r.payload.pile === pile);
  const rows = crossed.map((id) => {
    const c = col.cards.get(id)!;
    const n = col.notes.get(c.note_id)!;
    const rs = mine(id);
    const word = c.template === "forward" ? `${n.fields.front} → ${n.fields.back}` : `${n.fields.back} → ${n.fields.front}`;
    const ok = rs.filter((r) => r.payload.rating >= 2);
    return {
      id,
      word,
      seen: c.reviews - rs.length === 0 ? "new" : `${c.reviews - rs.length}x`,
      ratings: rs.map((r) => "·AHGE"[r.payload.rating]).join(""),
      misses: rs.filter((r) => r.payload.rating === 1).length,
      secs: ok.length ? ok[ok.length - 1].payload.duration_ms / 1000 : 0,
      p1: p1.get(id),
      p3: p3.get(id),
      p7: p7.get(id),
    };
  });
  const label = pileLabel(pile);
  const name = label !== undefined ? `sticker "${col.labels.get(label)?.name ?? label}"` : pile;
  console.log(`━━ ${name}: ${rows.length} done today ━━`);
  console.log(`   ${pad("card (shown → answer)", 38)} ${pad("before", 6)} today  sec  1d  3d  7d`);
  const order = new Map(crossed.map((id, i) => [id, i]));
  for (const r of [...rows].sort((a, b) => (a.p1 ?? 1) - (b.p1 ?? 1))) {
    console.log(`   ${pad(r.word, 38)} ${pad(r.seen, 6)} ${pad(r.ratings, 6)}${r.secs.toFixed(0).padStart(4)} ${pct(r.p1)} ${pct(r.p3)} ${pct(r.p7)}`);
  }
  const list = (title: string, ids: typeof rows) => {
    console.log(`\n   ${title} (${ids.length})`);
    console.log(ids.length ? ids.map((r, i) => `     ${String(i + 1).padStart(2)}. ${r.word}`).join("\n") : "     —");
  };
  const byP1 = [...rows].sort((a, b) => (a.p1 ?? 1) - (b.p1 ?? 1));
  console.log("\n   Rules (top of the pile first):");
  list("A. now: all of today's, latest first", [...rows].sort((a, b) => order.get(a.id)! - order.get(b.id)!));
  list("B. missed today (any Again), most misses first, then weakest tomorrow", rows.filter((r) => r.misses > 0).sort((a, b) => b.misses - a.misses || (a.p1 ?? 1) - (b.p1 ?? 1)));
  list("C. weakest tomorrow: below 90% in 1 day", byP1.filter((r) => (r.p1 ?? 1) < 0.9));
  list("D. weakest in 3 days: below 80%", [...rows].filter((r) => (r.p3 ?? 1) < 0.8).sort((a, b) => (a.p3 ?? 1) - (b.p3 ?? 1)));
  list("E. missed today + barely held tomorrow (below 80%, not missed)", [
    ...rows.filter((r) => r.misses > 0).sort((a, b) => b.misses - a.misses || (a.p1 ?? 1) - (b.p1 ?? 1)),
    ...byP1.filter((r) => r.misses === 0 && (r.p1 ?? 1) < 0.8),
  ]);
  list("F. slowest answers (over 8 s to the right answer)", [...rows].filter((r) => r.secs > 8).sort((a, b) => b.secs - a.secs));
  console.log("");
}
store.close();
