// Piles (docs/design.md, "Piles, labels and languages"). Like real cards dealt
// on a table:
//
// 1. Every study day a language's pile is dealt once (`pile_dealt` events):
//    every card falling below the target recall before the day ends (the
//    predictions are for the day's end), at most DUE_MAX, plus new words
//    within the day's limit. Done is done: cards turning due later wait for
//    tomorrow; words added today join, as new words.
// 2. The deal fixes how many due cards, not which: a card is chosen when
//    drawn: the hardest due card when the pile can carry it at the user's
//    usual first-try success (`usualSuccess`), else the easiest, so they take
//    turns; past the deal's size the cards in the middle wait. New words
//    spread through.
//    (Dec 2026: weakest first had a batch of just-met words fill a whole pile
//    at 46% right; scripts/sim-piles.ts compares the rules.)
// 3. A seen card stays fixed. Again tucks it under its pile (it waits there,
//    past the rollover too, until answered right); the top card and the one
//    peeked under it are fixed by the session (src/session.ts).
// 4. Got it or Easy puts the card in the done tray for the day, in every pile.
// 5. One card per word: a word's other side, once studied, is weighed by the
//    model, which already raises it after one side is answered; a side never
//    seen waits for a day its other side wasn't answered. A sticker's pile is
//    every word, both sides: Got it on one side turns the card over under it.
//    Its untouched words go in the same hard-and-easy turns; a side never
//    seen counts as hard as such first answers usually go (`firstTrySuccess`).
//    Cards under it (Again, or turned over by Got it) come up only once every
//    untouched word has, oldest first, as from under a real pile.
//    (Dec 2026, scripts/sim-sticker.ts: hardest first opened with runs of
//    misses; new words first met a fresh batch all at once. Cards under it
//    drawn among the untouched ones came back 1-3 cards later: a miss was the
//    hardest, a turned-over side the easiest.)
//
// Everything here is derived from the log, so it syncs. Pure: a function of
// the folded collection, predictions and a clock.
import type { Card, Collection } from "./collection";
import { liesAs, type Lie } from "./cloze";
import type { Review } from "./events";
import type { EntityId } from "./ids";
import { introducedToday, newQueue, type DayClock } from "./newcards";
import { studyDay } from "./rows";
import { TARGET_RECALL } from "./scheduler";

/** At most this many due cards a day in a language's pile (after a break the backlog takes a few days). */
export const DUE_MAX = 30;
/** New words "more" deals once the day's are done. */
export const MORE = 10;

/** The pile of every word in one studied language, whatever its translations are in. */
export function languagePile(lang: string): string {
  return `lang:${lang}`;
}

export type DrawKind = "again" | "due" | "new";
export interface Draw {
  card: EntityId;
  kind: DrawKind;
  /** P(recall) at the end of the study day, for reviewed cards. */
  p?: number;
}

function today(clock: DayClock): number {
  return studyDay(clock.now, clock.tzOffsetMin, clock.rolloverHour);
}

/** Cards answered right (Got it, Easy; Hard counts too) from `pile`, per study day. */
function doneFromPile(col: Collection, pile: string, rolloverHour: number, sinceDay = -Infinity): Map<number, Set<EntityId>> {
  const out = new Map<number, Set<EntityId>>();
  for (let i = col.reviews.length - 1; i >= 0; i--) {
    const r = col.reviews[i];
    const day = studyDay(r.ts, r.payload.tz_offset_min, rolloverHour);
    if (day < sinceDay - 1) break; // reviews are in time order; one day of slack for time zones
    if (day < sinceDay || r.payload.pile !== pile || r.payload.rating < 2) continue;
    const set = out.get(day) ?? new Set<EntityId>();
    set.add(r.payload.card_id);
    out.set(day, set);
  }
  return out;
}

/** Days of first answers `usualSuccess` looks back on. */
const USUAL_DAYS = 30;
const usualCache = new WeakMap<Collection, { reviews: number; day: number; value: number }>();

/**
 * The user's usual first-try success: of studied cards' first answers of the
 * day in language piles over the last 30 days, the share answered right, as if
 * 20 more had gone at the target recall (so a new user starts there). The
 * pile picks hard or easy cards to go about this well.
 */
export function usualSuccess(col: Collection, clock: DayClock): number {
  const day = today(clock);
  const hit = usualCache.get(col);
  if (hit && hit.reviews === col.reviews.length && hit.day === day) return hit.value;
  // Walking back, the rating left per card and day is that day's first answer.
  const first = new Map<string, number>();
  for (let i = col.reviews.length - 1; i >= 0; i--) {
    const r = col.reviews[i];
    const { card_id: id, tz_offset_min: tz, pile } = r.payload;
    const d = studyDay(r.ts, tz, clock.rolloverHour);
    if (d < day - USUAL_DAYS - 1) break;
    if (d < day - USUAL_DAYS || !pile?.startsWith("lang:")) continue;
    const since = col.cards.get(id)?.first_review_ts;
    if (since !== undefined && studyDay(since, tz, clock.rolloverHour) === d) continue; // a new word that day
    first.set(`${id}:${d}`, r.payload.rating);
  }
  let n = 0;
  let ok = 0;
  for (const rating of first.values()) {
    n++;
    if (rating >= 2) ok++;
  }
  const value = (ok + 20 * TARGET_RECALL) / (n + 20);
  usualCache.set(col, { reviews: col.reviews.length, day, value });
  return value;
}

const firstCache = new WeakMap<Collection, { reviews: number; day: number; value: FirstTries }>();
export interface FirstTries {
  /** A new word's first side. */
  word: number;
  /** A side never seen of a word whose other side was. */
  side: number;
}

/**
 * How often a card's first answer from a pile went right over the last 30
 * days: a new word's, and a side never seen of a word already seen; as if 20
 * more had gone at the user's usual success. The model has nothing to go on
 * for a card never seen, so a sticker's pile weighs those with these.
 */
export function firstTrySuccess(col: Collection, clock: DayClock): FirstTries {
  const day = today(clock);
  const hit = firstCache.get(col);
  if (hit && hit.reviews === col.reviews.length && hit.day === day) return hit.value;
  const usual = usualSuccess(col, clock);
  const n = { word: 0, side: 0 };
  const ok = { word: 0, side: 0 };
  for (let i = col.reviews.length - 1; i >= 0; i--) {
    const r = col.reviews[i];
    const { card_id: id, tz_offset_min: tz, pile } = r.payload;
    const d = studyDay(r.ts, tz, clock.rolloverHour);
    if (d < day - USUAL_DAYS - 1) break;
    if (d < day - USUAL_DAYS || !pile || col.cards.get(id)?.first_review_ts !== r.ts) continue;
    const kind = firstSeenBefore(col, id, r.ts) ? "side" : "word";
    n[kind]++;
    if (r.payload.rating >= 2) ok[kind]++;
  }
  const value = { word: (ok.word + 20 * usual) / (n.word + 20), side: (ok.side + 20 * usual) / (n.side + 20) };
  firstCache.set(col, { reviews: col.reviews.length, day, value });
  return value;
}

/** Whether another side of the card's word was answered before `ts`. */
function firstSeenBefore(col: Collection, id: EntityId, ts: number): boolean {
  for (const o of col.cardsByNote.get(col.cards.get(id)?.note_id ?? -1) ?? []) {
    const f = col.cards.get(o)?.first_review_ts;
    if (o !== id && f !== undefined && f < ts) return true;
  }
  return false;
}

export interface PileInput {
  col: Collection;
  pile: string;
  /** The pile's words (live cards). */
  source: readonly Card[];
  /** Current P(recall) of reviewed cards. */
  preds: ReadonlyMap<EntityId, number>;
  clock: DayClock;
  /** At most this many due cards today (DUE_MAX; a sticker's pile has none). */
  size: number;
  /** New words allowed today per studied language, "more" included (Infinity = no limit). */
  newLimit: (lang: string) => number;
  /** Piles whose new words don't count toward the limit (sticker piles the user asked for more today). */
  notCounted?: ReadonlySet<string>;
  /**
   * A sticker's pile: every word, one card each, both sides. A word not
   * touched today lies its harder side up (a side never seen is the hardest);
   * a card answered turns over under the pile (Got it, its other side still to
   * go) or goes under as it lies (Again), until both sides were got right from
   * this pile today. Drawn hard and easy in turns, from every card it holds.
   * No size, nothing carried to the next day.
   */
  wide?: boolean;
  /** Words on top of another pile: not drawn here unless nothing else is left. */
  avoid?: ReadonlySet<EntityId>;
  /** Cards that belong elsewhere (tucked under another pile): never drawn here. */
  skip?: (c: Card) => boolean;
}

/** A pile as it lies on the table today. */
export class PileView {
  readonly today: number;
  /** Whether today's deal is recorded. */
  readonly dealt: boolean;
  /** Cards answered right from this pile today. */
  readonly completed: Set<EntityId>;
  /** Under the pile since an earlier day (on top of today's deal), oldest first. */
  readonly carried: EntityId[] = [];
  /** Tucked under the pile today, oldest first. */
  readonly againToday: EntityId[] = [];
  private readonly waiting = new Set<EntityId>();
  /** Today's due cards: dealt, or held when the pile ran out (`pile_dealt.closed`). */
  private readonly slots?: number;
  private readonly doneToday = new Set<EntityId>();
  /** First answers today from this pile: studied cards (how many, the P(recall) they were drawn with) and new words. */
  private readonly firstToday = { due: 0, p: 0, fresh: 0, seen: new Set<EntityId>() };
  /** The pile's words, without cards tucked under other piles. */
  private readonly source: readonly Card[];
  /** Wide: today's cards, one per word left (its side up): the untouched words, then the cards under it, oldest first. */
  private order?: Card[];
  /** Wide: the untouched words' cards in `order`. */
  private untouched = new Set<EntityId>();
  /** Wide: today's answers from this pile, and the P(recall)s they were drawn with. */
  private wideDrawn = { n: 0, p: 0 };

  constructor(private i: PileInput) {
    const { col, pile, clock } = i;
    this.source = i.skip ? i.source.filter((c) => !i.skip!(c)) : i.source;
    this.today = today(clock);
    const d = col.deals.get(pile)?.get(this.today);
    this.dealt = !!d;
    if (d) this.slots = d.closed ? d.closed.n + d.moreDue - d.closed.moreDue : d.deal + d.moreDue;
    this.completed = doneFromPile(col, pile, clock.rolloverHour, this.today).get(this.today) ?? new Set();
    const tucked: Card[] = [];
    for (const c of i.wide ? [] : this.source) {
      if (c.last_review_ts === undefined) continue;
      if (c.last_rating === 1 && c.last_pile === pile) tucked.push(c);
      else if (c.last_rating! >= 2 && this.dayOf(c.last_review_ts) === this.today) this.doneToday.add(c.id);
    }
    tucked.sort((a, b) => a.last_review_ts! - b.last_review_ts!);
    if (!i.wide) {
      // Walking back, the answer left per card is its first one today.
      const first = new Map<EntityId, Review["payload"]>();
      for (let k = col.reviews.length - 1; k >= 0; k--) {
        const r = col.reviews[k];
        const day = this.dayOf(r.ts);
        if (day < this.today - 1) break;
        if (day === this.today && r.payload.pile === pile) first.set(r.payload.card_id, r.payload);
      }
      for (const [id, r] of first) {
        this.firstToday.seen.add(id);
        if (this.newToday(id)) this.firstToday.fresh++;
        else {
          this.firstToday.due++;
          this.firstToday.p += r.p ?? (r.rating >= 2 ? 1 : 0); // older answers carry no P: how it went
        }
      }
    }
    for (const c of tucked) {
      this.waiting.add(c.id);
      (this.dayOf(c.last_review_ts!) < this.today ? this.carried : this.againToday).push(c.id);
    }
  }

  private dayOf(ts: number): number {
    return studyDay(ts, this.i.clock.tzOffsetMin, this.i.clock.rolloverHour);
  }

  /**
   * Ran out with due slots unused (cards moved out of due): what
   * `pile_dealt.closed` records, the due cards it held, so cards turning due
   * later don't open it again today. Undefined when there is nothing to record.
   */
  closing(): number | undefined {
    if (this.i.wide || !this.dealt || this.dueSlots() === 0) return undefined;
    return this.dueUsed();
  }

  /** A card first seen today: a new word, which takes no due slot. */
  private newToday(id: EntityId): boolean {
    const ts = this.i.col.cards.get(id)?.first_review_ts;
    return ts !== undefined && this.dayOf(ts) === this.today;
  }

  /** Due slots taken: cards answered right from the pile today, and waiting ones not yet, new words left out. */
  private dueUsed(): number {
    let n = 0;
    for (const id of this.completed) if (!this.newToday(id)) n++;
    for (const id of this.waiting) if (!this.completed.has(id) && !this.newToday(id)) n++;
    return n;
  }

  /** Due slots left for cards chosen when drawn. Before the deal is recorded (the table shows the pile first), the deal it would get. */
  private dueSlots(): number {
    this.preview ??= this.slots ?? this.dueDeal();
    return Math.max(0, this.preview - this.dueUsed());
  }
  private preview?: number;

  /** Cards left in the pile (the visible top card included). */
  left(): number {
    if (this.i.wide) return this.wideOrder().length;
    return Math.min(this.dueSlots(), this.dueAvailable()) + this.newAvailable() + this.waiting.size;
  }

  /** Due cards dealing now would give: waiting ones and those falling due today, up to DUE_MAX. */
  dueDeal(): number {
    return Math.min(this.i.size, this.waiting.size + this.dueAvailable());
  }

  /** Whether dealing now would put anything in the pile. */
  dealSize(): number {
    if (this.i.wide) return this.wideOrder().length;
    return this.dueDeal() + this.newAvailable();
  }

  private dueCards(): { card: Card; p: number }[] {
    const out: { card: Card; p: number }[] = [];
    for (const c of this.source) {
      const p = this.i.preds.get(c.id);
      if (c.reviews > 0 && p !== undefined && p < TARGET_RECALL && !this.doneToday.has(c.id) && !this.waiting.has(c.id)) out.push({ card: c, p });
    }
    return out.sort((a, b) => a.p - b.p);
  }

  /**
   * New cards that may be drawn now. A language's pile takes the day's limit
   * once for both kinds together (new words, and the other side of words
   * started before), so a day is at most DUE_MAX + the limit; newQueue gives
   * each kind its own limit (30 + 10 + 10 = 50 cards).
   */
  private newCards(): Card[] {
    const { col, clock, newLimit, notCounted, pile } = this.i;
    const queue = newQueue(col, clock, newLimit, this.source, notCounted);
    if (this.i.wide || !pile.startsWith("lang:")) return queue;
    const lang = pile.slice("lang:".length);
    const used = introducedToday(col, clock, lang, notCounted);
    // Taken in turns, an other side then a new word, so yesterday's words' other sides don't fill every place.
    const seconds = queue.filter((c) => (col.cardsByNote.get(c.note_id) ?? []).some((id) => id !== c.id && col.cards.get(id)?.first_review_ts !== undefined));
    const fresh = queue.filter((c) => !seconds.includes(c));
    const mixed: Card[] = [];
    for (let k = 0; k < Math.max(seconds.length, fresh.length); k++) mixed.push(...[seconds[k], fresh[k]].filter((c): c is Card => !!c));
    return mixed.slice(0, Math.max(0, newLimit(lang) - used.words - used.second));
  }

  /** Wide: the pile today, one card per word not got right both ways from it. */
  private wideOrder(): Card[] {
    if (this.order) return this.order;
    const { col, pile, clock, preds } = this.i;
    // The last answer from this pile today, per card; and how hard each answer was meant to be.
    const last = new Map<EntityId, number>();
    const first = firstTrySuccess(col, clock);
    for (let k = col.reviews.length - 1; k >= 0; k--) {
      const r = col.reviews[k];
      if (this.dayOf(r.ts) < this.today - 1) break;
      if (r.payload.pile !== pile || studyDay(r.ts, r.payload.tz_offset_min, clock.rolloverHour) !== this.today) continue;
      if (!last.has(r.payload.card_id)) last.set(r.payload.card_id, r.ts);
      const id = r.payload.card_id;
      const once = col.cards.get(id)?.first_review_ts === r.ts;
      this.wideDrawn.n++;
      this.wideDrawn.p += r.payload.p ?? (once ? first[firstSeenBefore(col, id, r.ts) ? "side" : "word"] : r.payload.rating >= 2 ? 1 : 0);
    }
    const byNote = new Map<EntityId, Card[]>();
    for (const c of this.source) byNote.set(c.note_id, [...(byNote.get(c.note_id) ?? []), c]);
    const hardness = (c: Card) => (c.reviews === 0 ? -1 : (preds.get(c.id) ?? 0));
    const fresh: { card: Card; key: number; face: number }[] = [];
    const under: { card: Card; ts: number }[] = [];
    for (const faces of byNote.values()) {
      const open = faces.filter((c) => !this.completed.has(c.id));
      if (!open.length) continue;
      const answered = faces.filter((c) => last.has(c.id));
      if (!answered.length) {
        const card = open.sort((a, b) => hardness(a) - hardness(b) || (a.template === "forward" ? -1 : 1))[0];
        fresh.push({ card, key: hardness(card), face: card.template === "forward" ? 0 : 1 });
        continue;
      }
      // Touched today: under the pile since its latest answer, the side still to go up (the one answered Again last, else the other).
      const ts = Math.max(...answered.map((c) => last.get(c.id)!));
      const card = open.filter((c) => last.has(c.id)).sort((a, b) => last.get(b.id)! - last.get(a.id)!)[0] ?? open[0];
      under.push({ card, ts });
    }
    fresh.sort((a, b) => a.key - b.key || a.face - b.face);
    under.sort((a, b) => a.ts - b.ts);
    this.untouched = new Set(fresh.map((f) => f.card.id));
    this.order = [...fresh.map((f) => f.card), ...under.map((u) => u.card)];
    return this.order;
  }

  /**
   * Wide: the next card under the visible ones. From the untouched words: the
   * hardest when the pile can carry it, today's answers from it and the cards
   * on screen averaging the user's usual first-try success, else the easiest.
   * Once none is left, the card longest under the pile.
   * Words on top of other piles only when nothing else is left.
   */
  private wideNext(visible: readonly EntityId[], face?: Lie): Draw | null {
    const { col, avoid } = this.i;
    const onScreen = visible.map((id) => col.cards.get(id)).filter((c): c is Card => !!c);
    const notes = new Set(onScreen.map((c) => c.note_id));
    const order = this.wideOrder();
    const cards = order.filter((c) => !notes.has(c.note_id));
    if (!cards.length) return null;
    const free = (c: Card) => !avoid?.has(c.note_id);
    const lies = (c: Card) => !face || liesAs(c.template) === face;
    const fresh = cards.filter((c) => this.untouched.has(c.id));
    const from = fresh.length ? fresh : cards;
    const pool = [(c: Card) => free(c) && lies(c), free, lies].map((f) => from.filter(f)).find((l) => l.length) ?? from;
    if (!fresh.length) return this.draw(pool[0].id, pool[0].reviews > 0 ? "due" : "new");
    const p = new Map(pool.map((c) => [c.id, this.wideP(c)]));
    // Ties: white side first, then the pile's order.
    const rank = (a: Card, b: Card) => (a.template === "forward" ? 0 : 1) - (b.template === "forward" ? 0 : 1) || order.indexOf(a) - order.indexOf(b);
    const hardest = [...pool].sort((a, b) => p.get(a.id)! - p.get(b.id)! || rank(a, b))[0];
    const easiest = [...pool].sort((a, b) => p.get(b.id)! - p.get(a.id)! || rank(a, b))[0];
    const n = this.wideDrawn.n + onScreen.length;
    const sum = this.wideDrawn.p + onScreen.reduce((a, c) => a + this.wideP(c), 0);
    const c = (sum + p.get(hardest.id)!) / (n + 1) >= usualSuccess(col, this.i.clock) ? hardest : easiest;
    return this.draw(c.id, c.reviews > 0 ? "due" : "new");
  }

  /** Wide: the P(recall) a card is drawn with: the model's, else (a side never seen) how such first answers usually go. */
  private wideP(c: Card): number {
    const { col, clock, preds } = this.i;
    if (c.reviews > 0) return preds.get(c.id) ?? usualSuccess(col, clock);
    const first = firstTrySuccess(col, clock);
    const seen = (col.cardsByNote.get(c.note_id) ?? []).some((id) => id !== c.id && (col.cards.get(id)?.reviews ?? 0) > 0);
    return seen ? first.side : first.word;
  }

  /** Due cards that could be drawn now. */
  private dueAvailable(): number {
    return this.dueCards().length;
  }

  /** Due cards past today's deal, which "more" deals first. */
  dueBeyond(): number {
    if (this.i.wide) return 0;
    return Math.max(0, this.dueAvailable() - this.dueSlots());
  }

  /** New words that could be drawn now, within the day's limit, never a side whose other side is answered or due today. */
  newAvailable(): number {
    if (this.i.wide) return 0;
    return this.newCards().filter((c) => this.newFree(c)).length;
  }

  /** A side never seen waits for a day its word's other side is neither answered nor due: their answers show each other. */
  private newFree(c: Card): boolean {
    if (this.twinToday(c)) return false;
    this.dueNotes ??= new Set(this.dueCards().map((d) => d.card.note_id));
    return !this.dueNotes.has(c.note_id);
  }
  private dueNotes?: Set<EntityId>;

  /** Whether the word's other side was answered today (in any pile): its answer was this side's. */
  private twinToday(c: Card): boolean {
    for (const id of this.i.col.cardsByNote.get(c.note_id) ?? []) {
      const s = this.i.col.cards.get(id);
      if (id !== c.id && s?.last_review_ts !== undefined && this.dayOf(s.last_review_ts) === this.today) return true;
    }
    return false;
  }

  /**
   * The next card under the `visible` ones (the top card, the one peeked under
   * it). Order: cards carried over from an earlier day, then cards chosen now
   * (`choose`), then cards tucked under today.
   * With `face`, the card must lie that side up (its spot already showed that
   * colour), unless no card of that colour is left.
   */
  next(visible: readonly EntityId[] = [], face?: Lie): Draw | null {
    if (this.i.wide) return this.wideNext(visible, face);
    if (face) return this.pick(visible, (c) => liesAs(c.template) === face) ?? this.pick(visible, () => true);
    return this.pick(visible, () => true);
  }

  private pick(visible: readonly EntityId[], fits: (c: Card) => boolean): Draw | null {
    const vis = new Set(visible);
    const ok = (id: EntityId) => !vis.has(id) && fits(this.i.col.cards.get(id)!);
    const carried = this.carried.find(ok);
    if (carried !== undefined) return this.draw(carried, "again");
    // Cards on screen already chosen: due ones take due slots, new ones the day's new words.
    const fresh = visible.filter((id) => !this.waiting.has(id)).map((id) => this.i.col.cards.get(id)!);
    const dueRoom = this.dueSlots() - fresh.filter((c) => c.reviews > 0).length;
    const newRoom = this.newAvailable() - fresh.filter((c) => c.reviews === 0).length;
    if (dueRoom > 0 || newRoom > 0) {
      const notes = new Set(visible.map((id) => this.i.col.cards.get(id)?.note_id));
      const avoid = this.i.avoid;
      // Words on top of other piles, and sides whose other side was answered today (its answer showed this one), only when nothing else is left.
      const spared = (c: Card) => !!avoid?.has(c.note_id) || this.twinToday(c);
      for (const spare of [true, false]) {
        const free = (c: Card) => !vis.has(c.id) && !notes.has(c.note_id) && fits(c) && !(spare && spared(c));
        const chosen = this.choose(free, dueRoom, newRoom, fresh);
        if (chosen) return chosen;
      }
    }
    const again = this.againToday.find(ok);
    return again === undefined ? null : this.draw(again, "again");
  }

  /**
   * A card chosen now, `dueRoom` due cards and `newRoom` new words still to
   * go: new words spread evenly among the due cards; a due card is the
   * hardest when the pile can carry it, the P(recall)s of today's cards from
   * it averaging the user's usual first-try success (`usualSuccess`; or the
   * median due card's when that is lower: due cards are all under the target
   * recall, and with none above the aim the hardest would never fit),
   * else the easiest. So a pile starts easy, hard and easy cards take turns,
   * and past the deal's size the cards in the middle wait.
   */
  private choose(free: (c: Card) => boolean, dueRoom: number, newRoom: number, onScreen: readonly Card[] = []): Draw | null {
    const due = dueRoom > 0 ? this.dueCards().filter((d) => free(d.card)) : [];
    const fresh = newRoom > 0 ? this.newCards().find((c) => free(c) && this.newFree(c)) : undefined;
    // Today's first answers, and the cards on screen above this one (drawn, not answered yet).
    const shown = onScreen.filter((c) => c.reviews > 0 && !this.firstToday.seen.has(c.id));
    const dueDone = this.firstToday.due + shown.length;
    const drawn = this.firstToday.p + shown.reduce((a, c) => a + (this.i.preds.get(c.id) ?? usualSuccess(this.i.col, this.i.clock)), 0);
    const newDone = this.firstToday.fresh + onScreen.filter((c) => c.reviews === 0).length;
    const dueLeft = Math.min(dueRoom, due.length);
    // Even spread: a new word while fewer of today's new words than of its due cards have gone.
    const takeNew = fresh && (!dueLeft || newDone * (dueDone + dueLeft) < dueDone * (newDone + newRoom));
    if (takeNew || !dueLeft) return fresh ? { card: fresh.id, kind: "new" } : null;
    const usual = Math.min(usualSuccess(this.i.col, this.i.clock), due[Math.floor(due.length / 2)].p);
    const d = (drawn + due[0].p) / (dueDone + 1) >= usual ? due[0] : due[due.length - 1];
    return { card: d.card.id, kind: "due", p: d.p };
  }

  private draw(id: EntityId, kind: DrawKind): Draw {
    const p = this.i.preds.get(id);
    return p === undefined ? { card: id, kind } : { card: id, kind, p };
  }

  /** Whether a card on screen can no longer lie there: done for today (wide: got right from this pile today). */
  isDone(id: EntityId): boolean {
    return this.i.wide ? this.completed.has(id) : this.doneToday.has(id);
  }

  /** Wide: whether Got it on this card turns it over under the pile (its other side still to go today). */
  turnsOver(id: EntityId): boolean {
    if (!this.i.wide) return false;
    const c = this.i.col.cards.get(id);
    return this.source.some((o) => o.note_id === c?.note_id && o.id !== id && !this.completed.has(o.id));
  }

  /** Wide: of `cards` (in answer order), the words got right both ways from this pile today, one card each: the side answered last. */
  wordsDone(cards: EntityId[]): EntityId[] {
    if (!this.i.wide) return cards;
    const left = new Set(this.wideOrder().map((c) => c.note_id));
    const note = (id: EntityId) => this.i.col.cards.get(id)?.note_id ?? 0;
    const lastOf = new Map<EntityId, number>();
    cards.forEach((id, k) => lastOf.set(note(id), k));
    return cards.filter((id, k) => !left.has(note(id)) && lastOf.get(note(id)) === k);
  }
}
