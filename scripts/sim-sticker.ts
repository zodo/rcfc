// In what order should a sticker's pile go? Replays a real log through the
// real RWKV model, then simulates one sitting through each sticker's pile
// (every word, both sides; Got it turns the card over under the pile, Again
// tucks it under; under cards come back once the untouched words are gone),
// with the model standing in for the user (right with its P(recall) at that
// moment), under different orders for the untouched words. No browser.
//
//   RCFC_CODE=<sync code> bun scripts/sim-sticker.ts [--seeds 20] [--at <date>] [--sticker <name>] [--orders now,usual,spread] [--trace]
//   bun scripts/sim-sticker.ts <backup.json>
//
// The model grades its own advice here: read the results as direction.
import { readFileSync } from "node:fs";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { initSync, Rwkv } from "../src/rwkv/pkg/rcfc_rwkv.js";
import { Store } from "../src/store";
import { FakeEngine } from "../test/support/fake-engine";
import { RowBuilder, studyDay } from "../src/domain/rows";
import type { Card } from "../src/domain/collection";
import type { AppEvent, Review } from "../src/domain/events";
import type { EntityId } from "../src/domain/ids";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : undefined;
};
const base = opt("--url") ?? "https://rcfc.220400.xyz";
const SEEDS = Number(opt("--seeds") ?? 20);
const onlySticker = opt("--sticker");
const onlyOrders = opt("--orders")?.split(",");
const TRACE = args.includes("--trace");
/** Sit down with the log as it was then (e.g. just after a batch was added). */
const atArg = opt("--at");
const file = args.find((a) => !a.startsWith("--"));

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
    const page = (await res.json()) as { events: AppEvent[]; next?: number; upTo?: number; last?: number; more?: boolean };
    out.push(...page.events);
    const next = page.next ?? page.upTo ?? page.last;
    if (!page.events.length || next === undefined || next === after) break;
    after = next;
    if (page.more === false) break;
  }
  return out;
}

const root = new URL("..", import.meta.url).pathname;
initSync({ module: readFileSync(`${root}src/rwkv/pkg/rcfc_rwkv_bg.wasm`) });
const weights = new Uint8Array(readFileSync(`${root}rwkv/models/RWKV_trained_on_101_4999.safetensors`));

const events = await loadEvents();
const startAt = atArg ? Date.parse(atArg) : Date.now();
const { store } = await Store.open({ engine: new FakeEngine(), dbName: "sim", dexie: { indexedDB: new IDBFactory(), IDBKeyRange }, now: () => startAt });
await store.ingest(events.filter((e) => e.ts <= startAt));
const { col } = store;
const { tzOffsetMin: tz, rolloverHour: roll } = store.clock();
const H = 3_600_000;
const D = 24 * H;
const dayOf = (ts: number) => studyDay(ts, tz, roll);
const refOf = (c: Card) => {
  const n = col.notes.get(c.note_id)!;
  return { card_id: c.id, note_id: n.id, deck_id: n.deck_id, preset_id: col.decks.get(n.deck_id)!.preset_id };
};

class Learner {
  rt = new Rwkv(weights);
  rows = new RowBuilder();
  constructor() {
    const all: number[] = [];
    for (const r of col.reviews) this.rows.push(r, roll, all);
    this.rt.apply(Float64Array.from(all));
  }
  predict(cs: Card[], at: number): number[] {
    const rows: number[] = [];
    for (const c of cs) this.rows.predictRow(refOf(c), at, tz, roll, rows);
    return cs.length ? [...this.rt.predict(Float64Array.from(rows))] : [];
  }
  answer(c: Card, rating: 1 | 3, at: number) {
    const ev = { ts: at, payload: { ...refOf(c), rating, duration_ms: rating === 1 ? 9000 : 6000, tz_offset_min: tz } } as unknown as Review;
    this.rt.apply(Float64Array.from(this.rows.push(ev, roll)));
  }
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The user's usual first-try success (first answers of the day in language piles, 30 days),
// and how often a never-seen card's first answer was right: a new word's first side, and a
// side whose other side was seen before. (The model has nothing to go on for a card never
// seen and predicts ~100%, so those first answers are drawn at these rates.)
const firstOfDay = new Set<string>();
let usualN = 0, usualOk = 0, newN = 0, newOk = 0, sideN = 0, sideOk = 0;
const met = new Set<EntityId>();
const siblings = (id: EntityId) => col.cardsByNote.get(col.cards.get(id)?.note_id ?? -1) ?? [];
for (const r of col.reviews) {
  const id = r.payload.card_id;
  if (!met.has(id)) {
    const side = siblings(id).some((x) => x !== id && met.has(x));
    met.add(id);
    // Marked known (Easy outside a pile) isn't a first try.
    if (r.payload.pile) {
      if (side) {
        sideN++;
        if (r.payload.rating >= 2) sideOk++;
      } else {
        newN++;
        if (r.payload.rating >= 2) newOk++;
      }
    }
  }
  if (!r.payload.pile?.startsWith("lang:") || r.ts < startAt - 30 * D) continue;
  const k = `${id}:${dayOf(r.ts)}`;
  if (firstOfDay.has(k)) continue;
  firstOfDay.add(k);
  usualN++;
  if (r.payload.rating >= 2) usualOk++;
}
const USUAL = usualN ? usualOk / usualN : 0.85;
const P_NEW = newN ? newOk / newN : 0.5;
const P_SIDE = sideN ? sideOk / sideN : 0.7;

// ---- orders for the untouched words: each word offers one card (its harder side; a new word white first) ----

interface Word { card: Card; p: number; isNew: boolean }
/** Picks the next untouched word; `drawn` = P(recall)s of the words drawn so far (new = P_NEW). */
type Order = (left: Word[], drawn: { p: number; isNew: boolean }[], total: { fresh: number; old: number }) => Word;

const balanced = (left: Word[], drawn: { p: number }[]) => {
  const s = [...left].sort((a, b) => a.p - b.p);
  const sum = drawn.reduce((a, d) => a + d.p, 0);
  return (sum + s[0].p) / (drawn.length + 1) >= USUAL ? s[0] : s[s.length - 1];
};
const orders: Record<string, Order> = {
  // Today: new words first, then the weakest.
  now: (left) => [...left].sort((a, b) => (a.isNew ? -1 : a.p) - (b.isNew ? -1 : b.p))[0],
  // Hard and easy in turns at the usual success, a new word a hard card at P_NEW.
  usual: (left, drawn) => balanced(left, drawn),
  // New words spread evenly, studied ones in turns.
  spread: (left, drawn, total) => {
    const fresh = left.filter((w) => w.isNew);
    const old = left.filter((w) => !w.isNew);
    const nNew = drawn.filter((d) => d.isNew).length;
    const nOld = drawn.length - nNew;
    if (!old.length || (fresh.length && nNew * total.old <= nOld * total.fresh)) return fresh[0];
    return balanced(old, drawn.filter((d) => !d.isNew));
  },
};

// usual+mixN: cards under the pile (turned over, or Again) join the choice once N cards went by since.
// mix1 is the app's: one back under the pile comes up again once off the screen.
const GAPS: Record<string, number> = {};
for (const g of [1, 3, 10]) {
  orders[`mix${g}`] = orders.usual;
  GAPS[`mix${g}`] = g;
}

interface Sitting { answers: boolean[]; kinds: string[]; firstTry: number; shown: number; newAt: number[] }

function sit(cards: Map<EntityId, Card[]>, order: Order, seed: number, gap = 0): Sitting {
  const rand = rng(seed);
  const l = new Learner();
  let t = startAt;
  const words: Word[] = [];
  const all = [...cards.values()].flat();
  const pAll = l.predict(all, t);
  const p0 = new Map(all.map((c, i) => [c.id, pAll[i]]));
  for (const faces of cards.values()) {
    const hard = (c: Card) => (c.reviews === 0 ? -1 : p0.get(c.id)!);
    const card = [...faces].sort((a, b) => hard(a) - hard(b) || (a.template === "forward" ? -1 : 1))[0];
    const isNew = faces.every((c) => c.reviews === 0);
    words.push({ card, p: card.reviews === 0 ? (isNew ? P_NEW : P_SIDE) : p0.get(card.id)!, isNew });
  }
  const total = { fresh: words.filter((w) => w.isNew).length, old: words.filter((w) => !w.isNew).length };
  const drawn: { p: number; isNew: boolean }[] = [];
  const under: Card[] = [];
  const wentUnder = new Map<EntityId, number>();
  const done = new Set<EntityId>();
  const tries = new Map<EntityId, number>();
  const s: Sitting = { answers: [], kinds: [], firstTry: 0, shown: 0, newAt: [] };
  const seen = new Set(all.filter((c) => c.reviews > 0).map((c) => c.id));
  let left = words;
  while (left.length || under.length) {
    let c: Card;
    const ready: Word[] = gap
      ? under.filter((u) => s.answers.length - wentUnder.get(u.id)! >= gap).map((u) => ({ card: u, p: seen.has(u.id) ? l.predict([u], t)[0] : P_SIDE, isNew: false }))
      : [];
    if (left.length || ready.length) {
      const w = order([...left, ...ready], drawn, total);
      if (ready.includes(w)) under.splice(under.indexOf(w.card), 1);
      else left = left.filter((x) => x !== w);
      drawn.push({ p: w.p, isNew: w.isNew });
      if (w.isNew) s.newAt.push(s.answers.length);
      c = w.card;
    } else c = under.shift()!;
    const p = seen.has(c.id) ? l.predict([c], t)[0] : cards.get(c.note_id)!.some((x) => seen.has(x.id)) ? P_SIDE : P_NEW;
    seen.add(c.id);
    const ok = rand() < p;
    const n = (tries.get(c.id) ?? 0) + 1;
    tries.set(c.id, n);
    if (n === 1) {
      s.shown++;
      if (ok) s.firstTry++;
    }
    s.answers.push(ok);
    s.kinds.push(c.reviews === 0 && n === 1 ? "n" : wentUnder.has(c.id) ? "u" : "s");
    l.answer(c, ok ? 3 : 1, t);
    t += ok ? 8_000 : 12_000;
    if (ok) {
      done.add(c.id);
      const other = cards.get(c.note_id)!.find((x) => !done.has(x.id));
      if (other && !under.includes(other)) {
        under.push(other);
        wentUnder.set(other.id, s.answers.length);
      }
    } else if (n < 6) {
      under.push(c);
      wentUnder.set(c.id, s.answers.length);
    }
  }
  l.rt.free();
  return s;
}

console.log(`Usual first-try success ${Math.round(USUAL * 100)}% (${usualN} first answers in 30 days); new words right first time ${Math.round(P_NEW * 100)}% (${newN}), a side never seen of a word seen ${Math.round(P_SIDE * 100)}% (${sideN}).\n`);
const pct = (x: number) => `${Math.round(x * 100)}%`.padStart(5);
for (const label of col.liveLabels()) {
  if (onlySticker && label.name !== onlySticker) continue;
  const cards = new Map<EntityId, Card[]>();
  for (const n of col.labelNotes(label.id).filter((n) => !n.deleted)) {
    const cs = (col.cardsByNote.get(n.id) ?? []).map((id) => col.cards.get(id)!).filter(Boolean);
    if (cs.length) cards.set(n.id, cs);
  }
  if (cards.size < 6) continue;
  const fresh = [...cards.values()].filter((f) => f.every((c) => c.reviews === 0)).length;
  console.log(`${label.name}: ${cards.size} words, ${fresh} new`);
  console.log(`  ${"order".padEnd(7)} answers  1st try  worst 10  first 20  new met in 20  new words at (median, last)`);
  for (const [name, order] of Object.entries(orders)) {
    if (onlyOrders && !onlyOrders.includes(name)) continue;
    const runs = Array.from({ length: SEEDS }, (_, k) => sit(cards, order, 1000 + k, GAPS[name]));
    const avg = (f: (s: Sitting) => number) => runs.reduce((a, s) => a + f(s), 0) / runs.length;
    const worst = (s: Sitting) => {
      let w = 1;
      for (let i = 0; i + 10 <= s.answers.length; i++) w = Math.min(w, s.answers.slice(i, i + 10).filter(Boolean).length / 10);
      return w;
    };
    const first20 = (s: Sitting) => s.answers.slice(0, 20).filter(Boolean).length / Math.min(20, s.answers.length);
    const at = (s: Sitting, q: number) => (s.newAt.length ? s.newAt[Math.floor(q * (s.newAt.length - 1))] / s.answers.length : 0);
    console.log(
      `  ${name.padEnd(7)} ${avg((s) => s.answers.length).toFixed(0).padStart(7)} ${pct(avg((s) => s.firstTry / s.shown)).padStart(8)} ${pct(avg(worst)).padStart(9)} ${pct(avg(first20)).padStart(9)} ${avg((s) => s.newAt.filter((i) => i < 20).length).toFixed(1).padStart(14)}  ${fresh ? `${pct(avg((s) => at(s, 0.5)))} ${pct(avg((s) => at(s, 1)))}` : ""}`,
    );
    if (TRACE) console.log(`          ${runs[0].answers.slice(0, 60).map((ok, i) => runs[0].kinds[i] + (ok ? "✓" : "✗")).join(" ")}`);
  }
  console.log();
}
store.close();
