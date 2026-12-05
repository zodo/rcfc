// Which cards should a day's pile hold? Replays a real log through the real
// RWKV model, then simulates the coming days under several rules for picking
// the pile, with the model standing in for the user (each answer right with
// the model's P(recall) at that moment), and compares what each leaves
// remembered for how many reviews. No browser.
//
//   RCFC_CODE=<sync code> bun scripts/sim-piles.ts [--days 30] [--seeds 3] [--url …]
//   bun scripts/sim-piles.ts <backup.json>
//
// The model grades its own advice here, and its predictions after made-up
// reviews are less tested than its usual ones: read the results as direction.
import { readFileSync } from "node:fs";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { initSync, Rwkv } from "../src/rwkv/pkg/rcfc_rwkv.js";
import { Store } from "../src/store";
import { FakeEngine } from "../test/support/fake-engine";
import { RowBuilder, studyDay, studyDayEnd } from "../src/domain/rows";
import type { AppEvent, Review } from "../src/domain/events";
import type { EntityId } from "../src/domain/ids";

const args = process.argv.slice(2);
const opt = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args.splice(i, 2)[1] : undefined;
};
const base = opt("--url") ?? "https://rcfc.220400.xyz";
const DAYS = Number(opt("--days") ?? 30);
const SEEDS = Number(opt("--seeds") ?? 3);
const only = opt("--rules")?.split(",");
/** Reviewed cards a day, the same for every rule (else each rule takes as many as today's rule would). */
const sizeArg = opt("--size");
/** none: no words added; steady: 3 a day; burst: 60 on the first day, gone through once in a sticker pile that evening. */
const TRACE = args.includes("--trace");
/** Start from the log as it was then (e.g. the morning after a batch), and the sticker whose words to follow in the trace. */
const atArg = opt("--at");
const batchName = opt("--batch");
const SCENARIO = (opt("--scenario") ?? "none") as "none" | "steady" | "burst";
const SIZE = sizeArg === undefined ? undefined : Number(sizeArg);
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
    const page = (await res.json()) as { events: AppEvent[]; next?: number; last?: number; more?: boolean; upTo?: number };
    out.push(...page.events);
    const next = page.next ?? page.upTo ?? page.last;
    if (!page.events.length || next === undefined || next === after) break;
    after = next;
    if (page.more === false) break;
  }
  return out;
}

// ---- the collection, folded once ----

const root = new URL("..", import.meta.url).pathname;
initSync({ module: readFileSync(`${root}src/rwkv/pkg/rcfc_rwkv_bg.wasm`) });
const weights = new Uint8Array(readFileSync(`${root}rwkv/models/RWKV_trained_on_101_4999.safetensors`));

const events = await loadEvents();
const startAt = atArg ? Date.parse(atArg) : Date.now();
const { store } = await Store.open({ engine: new FakeEngine(), dbName: "sim", dexie: { indexedDB: new IDBFactory(), IDBKeyRange }, now: () => startAt });
await store.ingest(events.filter((e) => e.ts <= startAt));
const { col } = store;
const { tzOffsetMin: tz, rolloverHour: roll } = store.clock();
const cards = col.liveCards();
const refs = new Map(
  cards.map((c) => {
    const n = col.notes.get(c.note_id)!;
    return [c.id, { card_id: c.id, note_id: n.id, deck_id: n.deck_id, preset_id: col.decks.get(n.deck_id)!.preset_id }];
  }),
);
const noteOf = new Map(cards.map((c) => [c.id, c.note_id]));
// Words the scenario adds: two cards each (word → translation, translation → word), in the biggest deck.
const deckCount = new Map<EntityId, number>();
for (const r of refs.values()) deckCount.set(r.deck_id, (deckCount.get(r.deck_id) ?? 0) + 1);
const mainDeck = [...deckCount].sort((a, b) => b[1] - a[1])[0][0];
const presetId = col.decks.get(mainDeck)!.preset_id;
function addedWords(n: number, from: number): EntityId[] {
  const ids: EntityId[] = [];
  for (let k = from; k < from + n; k++) {
    const note = 8_000_000_000_000_000 + k;
    for (const face of [0, 1]) {
      const id = 9_000_000_000_000_000 + 2 * k + face;
      refs.set(id, { card_id: id, note_id: note, deck_id: mainDeck, preset_id: presetId });
      noteOf.set(id, note);
      ids.push(id);
    }
  }
  return ids;
}
const BURST = SCENARIO === "burst" ? addedWords(60, 0) : [];
const batchLabel = batchName === undefined ? undefined : col.liveLabels().find((l) => l.name === batchName);
if (batchName !== undefined && !batchLabel) throw new Error(`no sticker "${batchName}"`);
const FOLLOW = new Set(batchLabel ? col.labelNotes(batchLabel.id).flatMap((n) => col.cardsByNote.get(n.id) ?? []) : BURST);
const STEADY = Array.from({ length: DAYS }, (_, day) => (SCENARIO === "steady" ? addedWords(3, 1000 + 3 * day) : []));
const H = 3_600_000;
const D = 24 * H;
const DUE_MAX = 30;
const NEW_PER_DAY = 10;
const TARGET = 0.9;
const dayOf = (ts: number) => studyDay(ts, tz, roll);

// ---- one simulated learner ----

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

class Learner {
  rt = new Rwkv(weights);
  rows = new RowBuilder();
  seen = new Map<EntityId, { reviews: number; lastTs: number }>();
  constructor() {
    // Every review in order, deleted cards' too: the model saw them.
    const all: number[] = [];
    for (const r of col.reviews) {
      this.rows.push(r, roll, all);
      const s = this.seen.get(r.payload.card_id) ?? { reviews: 0, lastTs: 0 };
      this.seen.set(r.payload.card_id, { reviews: s.reviews + 1, lastTs: r.ts });
    }
    this.rt.apply(Float64Array.from(all));
  }
  predict(ids: EntityId[], at: number): number[] {
    const rows: number[] = [];
    for (const id of ids) this.rows.predictRow(refs.get(id)!, at, tz, roll, rows);
    return ids.length ? [...this.rt.predict(Float64Array.from(rows))] : [];
  }
  /** P(recall) at `later` had each card been answered `rating` at `at`. */
  whatIf(ids: EntityId[], rating: number, at: number, later: number): number[] {
    const rs: number[] = [];
    const ls: number[] = [];
    for (const id of ids) {
      const r = this.rows.predictRow(refs.get(id)!, at, tz, roll, []);
      r[7] = rating;
      r[8] = rating === 1 ? 9000 : 6000;
      r[9] = this.rows.phase(id);
      rs.push(...r);
      const l = this.rows.predictRow(refs.get(id)!, later, tz, roll, []);
      l[5] = dayOf(later) - dayOf(at);
      l[6] = Math.floor((later - at) / 1000);
      ls.push(...l);
    }
    return ids.length ? [...this.rt.whatIf(Float64Array.from(rs), Float64Array.from(ls))] : [];
  }
  answer(id: EntityId, rating: 1 | 3, at: number) {
    const ref = refs.get(id)!;
    const ev = { ts: at, payload: { ...ref, rating, duration_ms: rating === 1 ? 9000 : 6000, tz_offset_min: tz } } as unknown as Review;
    const row = this.rows.push(ev, roll);
    this.rt.apply(Float64Array.from(row));
    const s = this.seen.get(id) ?? { reviews: 0, lastTs: 0 };
    this.seen.set(id, { reviews: s.reviews + 1, lastTs: at });
  }
}

// ---- rules: the day's pile, top first ----

interface Day {
  l: Learner;
  at: number; // session start
  end: number; // the study day's end
  reviewed: EntityId[]; // reviewed cards free today (twin rule applied)
  fresh: EntityId[]; // unseen cards free today, in queue order
  pEnd: Map<EntityId, number>; // P(recall) at the day's end
}
type Rule = (d: Day) => EntityId[];

/** One side of a word a day. */
function oneSide(ids: EntityId[], taken = new Set<EntityId>()): EntityId[] {
  const out: EntityId[] = [];
  for (const id of ids) {
    const note = noteOf.get(id)!;
    if (taken.has(note)) continue;
    taken.add(note);
    out.push(id);
  }
  return out;
}

function interleave(...lists: EntityId[][]): EntityId[] {
  const out: EntityId[] = [];
  for (let k = 0; out.length < lists.reduce((n, l) => n + l.length, 0); k++) for (const l of lists) if (k < l.length) out.push(l[k]);
  return out;
}

const dueCount = (d: Day) => Math.min(DUE_MAX, oneSide(d.reviewed.filter((id) => d.pEnd.get(id)! < TARGET)).length);

function gainOf(d: Day, ids: EntityId[], horizon: number): Map<EntityId, number> {
  const later = d.at + horizon;
  const p0 = d.l.predict(ids, d.at);
  const pNo = d.l.predict(ids, later);
  const pOk = d.l.whatIf(ids, 3, d.at, later);
  const pBad = d.l.whatIf(ids, 1, d.at, later);
  return new Map(ids.map((id, i) => [id, p0[i] * pOk[i] + (1 - p0[i]) * pBad[i] - pNo[i]]));
}

const rules: Record<string, Rule> = {
  // Today: everything below 90% by the day's end, weakest first, at most 30; then new words.
  now: (d) => {
    const taken = new Set<EntityId>();
    const due = oneSide([...d.reviewed].filter((id) => d.pEnd.get(id)! < TARGET).sort((a, b) => d.pEnd.get(a)! - d.pEnd.get(b)!), taken).slice(0, SIZE ?? DUE_MAX);
    return [...due, ...oneSide(d.fresh, taken).slice(0, NEW_PER_DAY)];
  },
  // Groups: at risk (50-90%) up to 20, shaky (<50%) up to 10, sharing 30; new 10; mixed.
  groups: (d) => {
    const taken = new Set<EntityId>();
    const p = (id: EntityId) => d.pEnd.get(id)!;
    const risk = oneSide(d.reviewed.filter((id) => p(id) >= 0.5 && p(id) < TARGET).sort((a, b) => p(a) - p(b)), taken);
    const shaky = oneSide(d.reviewed.filter((id) => p(id) < 0.5).sort((a, b) => p(b) - p(a)), taken);
    const max = SIZE ?? DUE_MAX;
    let r = Math.min(Math.round((max * 2) / 3), risk.length);
    const s = Math.min(max - r, shaky.length);
    r = Math.min(max - s, risk.length);
    const fresh = oneSide(d.fresh, taken).slice(0, NEW_PER_DAY);
    return interleave(risk.slice(0, r), shaky.slice(0, s), fresh);
  },
};
// Your usual day: due cards, easiest first, then the shaky ones while the pile's
// expected first-try success stays at the user's own (first answers of the day
// in language piles, last 30 days); the rest wait. No other number.
const usual = (() => {
  let n = 0, ok = 0;
  const seen = new Set<string>();
  for (const r of col.reviews) {
    if (!r.payload.pile?.startsWith("lang:") || r.ts < startAt - 30 * D) continue;
    const k = `${r.payload.card_id}:${dayOf(r.ts)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    n++;
    if (r.payload.rating >= 2) ok++;
  }
  return n ? ok / n : 0.85;
})();
rules.usual = (d) => {
  const taken = new Set<EntityId>();
  const p = (id: EntityId) => d.pEnd.get(id)!;
  const due = oneSide(d.reviewed.filter((id) => p(id) < TARGET).sort((a, b) => p(b) - p(a)), taken);
  // From both ends: the hardest card whenever the pile can carry it at the usual success, else the easiest.
  const pile: EntityId[] = [];
  let sum = 0;
  let lo = due.length - 1;
  let hi = 0;
  while (hi <= lo && pile.length < (SIZE ?? DUE_MAX)) {
    const id = (sum + p(due[lo])) / (pile.length + 1) >= usual ? due[lo--] : due[hi++];
    pile.push(id);
    sum += p(id);
  }
  for (const id of due) if (!pile.includes(id)) taken.delete(noteOf.get(id)!);
  const fresh = oneSide(d.fresh, taken).slice(0, NEW_PER_DAY);
  const hard = [...pile].reverse();
  return interleave(pile.slice(0, Math.ceil(pile.length / 2)), hard.slice(0, Math.floor(pile.length / 2)), fresh);
};
// By gain: the cards a review now helps most (recall `h` days on), as many due cards as today's rule would take.
for (const h of [7, 30]) {
  rules[`gain${h}d`] = (d) => {
    const g = gainOf(d, d.reviewed.filter((id) => d.pEnd.get(id)! < 0.98), h * D);
    const taken = new Set<EntityId>();
    const picked = oneSide([...g.keys()].sort((a, b) => g.get(b)! - g.get(a)!), taken).slice(0, SIZE ?? dueCount(d));
    return [...picked, ...oneSide(d.fresh, taken).slice(0, NEW_PER_DAY)];
  };
}

/** What waiting a day costs: expected recall `horizon` from now if reviewed today, less if reviewed tomorrow. */
function waitCost(d: Day, ids: EntityId[], horizon: number): Map<EntityId, number> {
  const later = d.at + horizon;
  const value = (at: number) => {
    const p = d.l.predict(ids, at);
    const ok = d.l.whatIf(ids, 3, at, later);
    const bad = d.l.whatIf(ids, 1, at, later);
    return p.map((q, i) => q * ok[i] + (1 - q) * bad[i]);
  };
  const today = value(d.at);
  const tomorrow = value(d.at + D);
  return new Map(ids.map((id, i) => [id, today[i] - tomorrow[i]]));
}
for (const h of [7, 30]) {
  rules[`wait${h}d`] = (d) => {
    const g = waitCost(d, d.reviewed.filter((id) => d.pEnd.get(id)! < 0.98), h * D);
    const taken = new Set<EntityId>();
    const picked = oneSide([...g.keys()].sort((a, b) => g.get(b)! - g.get(a)!), taken).slice(0, SIZE ?? dueCount(d));
    return [...picked, ...oneSide(d.fresh, taken).slice(0, NEW_PER_DAY)];
  };
}

// ---- a run ----

interface Result {
  reviews: number;
  shown: number;
  firstTry: number;
  daily: { shown: number; firstTry: number }[];
  remembered: number; // expected cards recalled at the end (sum of P)
  solid: number; // cards ≥ 90% at the end
  durable: number; // expected cards recalled 30 days after the end, with no study
  starved: number; // cards below 50% at the end
  introduced: number; // never-seen cards first shown in a day's pile
  burst: number; // the burst's words: mean P(recall) at the end
}

/** Shown until right (at most 4 times each), misses back under the pile. Returns the time it ends. */
function session(l: Learner, rand: () => number, ids: EntityId[], t: number, res: Result, onFirst?: (ok: boolean) => void): { t: number; left: EntityId[] } {
  const queue = [...ids];
  const tries = new Map<EntityId, number>();
  const left: EntityId[] = [];
  while (queue.length) {
    const id = queue.shift()!;
    const [p] = l.predict([id], t);
    const ok = rand() < p;
    const n = (tries.get(id) ?? 0) + 1;
    tries.set(id, n);
    if (n === 1) onFirst?.(ok);
    l.answer(id, ok ? 3 : 1, t);
    res.reviews++;
    t += ok ? 8_000 : 12_000;
    if (!ok) (n < 4 ? queue : left).push(id);
  }
  return { t, left };
}

function run(rule: Rule, seed: number): Result {
  const rand = rng(seed);
  const l = new Learner();
  const first = studyDayEnd(startAt, tz, roll); // tomorrow's study day starts here
  const res: Result = { reviews: 0, shown: 0, firstTry: 0, daily: [], remembered: 0, solid: 0, durable: 0, starved: 0, introduced: 0, burst: 0 };
  const pool = cards.map((c) => c.id);
  let carried: EntityId[] = [];
  for (let day = 0; day < DAYS; day++) {
    const dayStart = first + day * D;
    pool.push(...STEADY[day]);
    const t = dayStart + (10 - roll) * H; // a session at 10:00
    const end = studyDayEnd(t, tz, roll);
    const reviewed = pool.filter((id) => l.seen.has(id));
    const fresh = pool.filter((id) => !l.seen.has(id));
    const pEndArr = l.predict(reviewed, end);
    const pEnd = new Map(reviewed.map((id, i) => [id, pEndArr[i]]));
    const pile = rule({ l, at: t, end, reviewed: reviewed.filter((id) => !carried.includes(id)), fresh, pEnd });
    res.introduced += pile.filter((id) => !l.seen.has(id)).length;
    const expected = pile.length ? l.predict(pile, t).reduce((a, b) => a + b, 0) / pile.length : 0;
    let shown = 0;
    let firstTry = 0;
    const out = session(l, rand, [...carried, ...pile.filter((id) => !carried.includes(id))], t, res, (ok) => {
      shown++;
      if (ok) firstTry++;
    });
    carried = out.left; // still wrong: waits under the pile till tomorrow
    res.shown += shown;
    res.firstTry += firstTry;
    res.daily.push({ shown, firstTry });
    if (TRACE && day < 10) {
      const nb = pile.filter((id) => FOLLOW.has(id)).length;
      const waiting = [...FOLLOW].filter((id) => l.seen.has(id) && !pile.includes(id) && pEnd.get(id)! < TARGET).length;
      console.log(`  day ${day + 1}: ${pile.length} cards, ${nb} from the batch, ${pile.length - nb} others; expected right on 1st try ${Math.round(100 * expected)}%; batch cards due but waiting: ${waiting}`);
    }
    if (day === 0 && BURST.length) {
      // That evening: the new sticker's pile, every word both ways.
      pool.push(...BURST);
      session(l, rand, BURST, dayStart + (20 - roll) * H, res);
    }
  }
  const end = first + DAYS * D;
  const studied = pool.filter((id) => l.seen.has(id));
  const pEnd = l.predict(studied, end);
  const pLate = l.predict(studied, end + 30 * D);
  res.remembered = pEnd.reduce((a, b) => a + b, 0);
  res.solid = pEnd.filter((p) => p >= TARGET).length;
  res.starved = pEnd.filter((p) => p < 0.5).length;
  res.durable = pLate.reduce((a, b) => a + b, 0);
  if (BURST.length) res.burst = l.predict(BURST, end).reduce((a, b) => a + b, 0) / BURST.length;
  return res;
}

// ---- report ----

const today = new Learner();
const studiedNow = cards.filter((c) => today.seen.has(c.id)).map((c) => c.id);
console.log(`Scenario: ${SCENARIO}; ${SIZE === undefined ? "as many reviewed cards a day as today's rule takes" : `${SIZE} reviewed cards a day`}, new words up to ${NEW_PER_DAY}.`);
const pNow = today.predict(studiedNow, studyDayEnd(startAt, tz, roll));
const band = (lo: number, hi: number) => pNow.filter((p) => p >= lo && p < hi).length;
console.log(`${cards.length} cards (${studiedNow.length} studied, ${cards.length - studiedNow.length} never seen), ${col.reviews.length} reviews.`);
console.log(`Tonight: <30% ${band(0, 0.3)}, 30-50% ${band(0.3, 0.5)}, 50-70% ${band(0.5, 0.7)}, 70-90% ${band(0.7, 0.9)}, ≥90% ${band(0.9, 2)}`);
console.log(`Your usual first-try success: ${Math.round(usual * 100)}%`);
console.log(`Simulating ${DAYS} days × ${SEEDS} seeds per rule…\n`);

const pad = (s: string | number, n: number) => String(s).padStart(n);
console.log(`${"rule".padEnd(9)} ${pad("reviews", 8)} ${pad("cards/day", 9)} ${pad("1st try", 8)} ${pad("worst day", 9)} ${pad("recalled", 9)} ${pad("≥90%", 6)} ${pad("<50%", 6)} ${pad("+30d", 6)} ${pad("new in", 6)} ${pad("burst", 6)}`);
for (const [name, rule] of Object.entries(rules)) {
  if (only && !only.includes(name)) continue;
  const t0 = performance.now();
  const rs = Array.from({ length: SEEDS }, (_, s) => run(rule, 1000 + s));
  const avg = (f: (r: Result) => number) => rs.reduce((a, r) => a + f(r), 0) / rs.length;
  const worst = avg((r) => Math.min(...r.daily.filter((d) => d.shown >= 5).map((d) => d.firstTry / d.shown)));
  console.log(
    `${name.padEnd(9)} ${pad(avg((r) => r.reviews).toFixed(0), 8)} ${pad(avg((r) => r.shown / DAYS).toFixed(1), 9)} ${pad((avg((r) => r.firstTry / r.shown) * 100).toFixed(0) + "%", 8)} ${pad((worst * 100).toFixed(0) + "%", 9)} ${pad(avg((r) => r.remembered).toFixed(0), 9)} ${pad(avg((r) => r.solid).toFixed(0), 6)} ${pad(avg((r) => r.starved).toFixed(0), 6)} ${pad(avg((r) => r.durable).toFixed(0), 6)} ${pad(avg((r) => r.introduced).toFixed(0), 6)} ${pad(BURST.length ? (avg((r) => r.burst) * 100).toFixed(0) + "%" : "", 6)}   (${((performance.now() - t0) / 1000).toFixed(0)} s)`,
  );
}
store.close();
