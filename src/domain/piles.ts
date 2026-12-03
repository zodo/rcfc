// Piles (docs/design.md, "Piles, labels and languages"). Like real cards dealt
// on a table:
//
// 1. Every study day each pile is dealt its size (`pile_dealt` events).
// 2. A pile fixes how many cards, not which: a card is chosen when drawn, the
//    one in the pile's words that needs the user most right then.
// 3. A seen card stays fixed. Again tucks it under its pile (it waits there,
//    past the rollover too, until answered right); the top card and the one
//    peeked under it are fixed by the session (src/session.ts).
// 4. Got it or Easy puts the card in the done tray for the day, in every pile.
// 5. One card per word: a language's pile deals one side of a word a day (its
//    answer shows the other side's); a sticker's pile is every word, both
//    sides: Got it on one side turns the card over under the pile.
//
// Everything here is derived from the log, so it syncs. Pure: a function of
// the folded collection, predictions and a clock.
import type { Card, Collection } from "./collection";
import { liesAs, type Lie } from "./cloze";
import type { EntityId } from "./ids";
import { newQueue, type DayClock } from "./newcards";
import { studyDay } from "./rows";
import { TARGET_RECALL } from "./scheduler";

/** A pile's size before it has history, and how it learns: +STEP after "more", -STEP when left unfinished. */
export const PILE_START = 20;
export const PILE_STEP = 5;
export const PILE_MIN = 10;
export const PILE_MAX = 50;
/** Cards "more" deals. */
export const MORE = 10;

/** The pile of every word in one studied language, whatever its translations are in. */
export function languagePile(lang: string): string {
  return `lang:${lang}`;
}

export type DrawKind = "again" | "due" | "new";
export interface Draw {
  card: EntityId;
  kind: DrawKind;
  /** P(recall) now, for reviewed cards. */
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

/**
 * Today's size: replays the pile's past days. Starts at PILE_START; a day with
 * "more" grows it, a day that ended with cards left shrinks it. Days the pile
 * was not dealt change nothing.
 */
export function pileSize(col: Collection, pile: string, clock: DayClock): number {
  const t = today(clock);
  const days = [...(col.deals.get(pile)?.entries() ?? [])].filter(([d]) => d < t).sort((a, b) => a[0] - b[0]);
  if (!days.length) return PILE_START;
  const done = doneFromPile(col, pile, clock.rolloverHour, days[0][0]);
  let size = PILE_START;
  for (const [day, { deal, more, all, closed }] of days) {
    const asked = more - all; // "10 more"; "All N" is a one-off
    const ranOut = closed !== undefined && closed.more === more; // finished, with fewer cards than dealt
    const unfinished = !ranOut && (done.get(day)?.size ?? 0) < deal + asked;
    size += (asked > 0 ? PILE_STEP : 0) - (unfinished ? PILE_STEP : 0);
    size = Math.max(PILE_MIN, Math.min(PILE_MAX, size));
  }
  return size;
}

export interface PileInput {
  col: Collection;
  pile: string;
  /** The pile's words (live cards). */
  source: readonly Card[];
  /** Current P(recall) of reviewed cards. */
  preds: ReadonlyMap<EntityId, number>;
  clock: DayClock;
  /** Today's size (pileSize). */
  size: number;
  /** New words allowed today per studied language, "more" included (Infinity = no limit). */
  newLimit: (lang: string) => number;
  /** Piles whose new words don't count toward the limit (sticker piles the user asked for more today). */
  notCounted?: ReadonlySet<string>;
  /**
   * A sticker's pile: every word, one card each, both sides. Words not touched
   * today on top, hardest first, the harder side up (a side never seen is the
   * hardest); a card answered turns over under the pile (Got it, its other
   * side still to go) or goes under as it lies (Again), until both sides were
   * got right from this pile today. No size, nothing carried to the next day.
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
  /** Dealt today (deal + more); 0 = not dealt yet. */
  readonly dealt: number;
  /** Dealt today by "more". */
  readonly more: number;
  /** Cards answered right from this pile today. */
  readonly completed: Set<EntityId>;
  /** Under the pile since an earlier day (on top of today's deal), oldest first. */
  readonly carried: EntityId[] = [];
  /** Tucked under the pile today, oldest first. */
  readonly againToday: EntityId[] = [];
  private readonly waiting = new Set<EntityId>();
  /** Today's slots once the pile ran out (`pile_dealt.closed`), "more" since included. */
  private readonly slots?: number;
  private readonly doneToday = new Set<EntityId>();
  /** The pile's words, without cards tucked under other piles. */
  private readonly source: readonly Card[];
  /** Wide: today's order, one card per word left (its side up), top first. */
  private order?: Card[];

  constructor(private i: PileInput) {
    const { col, pile, clock } = i;
    this.source = i.skip ? i.source.filter((c) => !i.skip!(c)) : i.source;
    this.today = today(clock);
    const d = col.deals.get(pile)?.get(this.today);
    this.dealt = d ? d.deal + d.more : 0;
    this.more = d?.more ?? 0;
    if (d?.closed) this.slots = d.closed.n + (d.more - d.closed.more);
    this.completed = doneFromPile(col, pile, clock.rolloverHour, this.today).get(this.today) ?? new Set();
    const tucked: Card[] = [];
    for (const c of i.wide ? [] : this.source) {
      if (c.last_review_ts === undefined) continue;
      if (c.last_rating === 1 && c.last_pile === pile) tucked.push(c);
      else if (c.last_rating! >= 2 && this.dayOf(c.last_review_ts) === this.today) this.doneToday.add(c.id);
    }
    tucked.sort((a, b) => a.last_review_ts! - b.last_review_ts!);
    for (const c of tucked) {
      this.waiting.add(c.id);
      (this.dayOf(c.last_review_ts!) < this.today ? this.carried : this.againToday).push(c.id);
    }
  }

  private dayOf(ts: number): number {
    return studyDay(ts, this.i.clock.tzOffsetMin, this.i.clock.rolloverHour);
  }

  /**
   * Ran out with slots unused: what `pile_dealt.closed` records (how many it
   * held), or undefined when it was drawn to the end of its deal, or already closed.
   */
  closing(): number | undefined {
    if (this.i.wide || !this.dealt || this.freshSlots === 0) return undefined;
    return this.completed.size + this.waitingOpen;
  }

  /** Waiting cards that hold one of today's slots (not answered right from it today). */
  private get waitingOpen(): number {
    let n = 0;
    for (const id of this.waiting) if (!this.completed.has(id)) n++;
    return n;
  }

  /**
   * Slots today's deal still has for cards chosen when drawn. Before the deal
   * is recorded (the table shows the pile before anyone studies it), the deal
   * it would get.
   */
  private get freshSlots(): number {
    this.preview ??= this.slots ?? (this.dealt || this.dealSize());
    return Math.max(0, this.preview - this.completed.size - this.waitingOpen);
  }
  private preview?: number;

  /** Cards left in the pile (the visible top card included). Before today's deal: what a deal would give. */
  left(): number {
    if (this.i.wide) return this.wideOrder().length;
    if (!this.dealt) return this.dealSize();
    return Math.min(this.freshSlots, this.available()) + this.waiting.size;
  }

  /** What dealing now would put in the pile: waiting cards plus cards to draw, up to the size. */
  dealSize(): number {
    if (this.i.wide) return this.wideOrder().length;
    return Math.min(this.i.size, this.waiting.size + this.available());
  }

  private dueCards(): { card: Card; p: number }[] {
    const out: { card: Card; p: number }[] = [];
    for (const c of this.source) {
      const p = this.i.preds.get(c.id);
      if (c.reviews > 0 && p !== undefined && p < TARGET_RECALL && !this.doneToday.has(c.id) && !this.waiting.has(c.id)) out.push({ card: c, p });
    }
    return out.sort((a, b) => a.p - b.p);
  }

  private newCards(): Card[] {
    return newQueue(this.i.col, this.i.clock, this.i.newLimit, this.source, this.i.notCounted);
  }

  /** Wide: the pile today, one card per word not got right both ways from it, top first. */
  private wideOrder(): Card[] {
    if (this.order) return this.order;
    const { col, pile, clock, preds } = this.i;
    // The last answer from this pile today, per card.
    const last = new Map<EntityId, number>();
    for (let k = col.reviews.length - 1; k >= 0; k--) {
      const r = col.reviews[k];
      if (this.dayOf(r.ts) < this.today - 1) break;
      if (r.payload.pile !== pile || studyDay(r.ts, r.payload.tz_offset_min, clock.rolloverHour) !== this.today) continue;
      if (!last.has(r.payload.card_id)) last.set(r.payload.card_id, r.ts);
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
    this.order = [...fresh.map((f) => f.card), ...under.map((u) => u.card)];
    return this.order;
  }

  /** Wide: the next card under the visible ones; words on top of other piles only when nothing else is left. */
  private wideNext(visible: readonly EntityId[], face?: Lie): Draw | null {
    const notes = new Set(visible.map((id) => this.i.col.cards.get(id)?.note_id));
    const cards = this.wideOrder().filter((c) => !notes.has(c.note_id));
    const avoid = this.i.avoid;
    const c =
      (face && cards.find((c) => liesAs(c.template) === face && !avoid?.has(c.note_id))) ??
      cards.find((c) => !avoid?.has(c.note_id)) ??
      (face && cards.find((c) => liesAs(c.template) === face)) ??
      cards[0];
    return c ? this.draw(c.id, c.reviews > 0 ? "due" : "new") : null;
  }

  /** Cards that could be drawn into the pile now: due ones, then new words, one side of a word a day; wide, every word left. */
  available(): number {
    if (this.i.wide) return this.wideOrder().length;
    let n = 0;
    for (const d of this.dueCards()) if (!this.twinToday(d.card)) n++;
    for (const c of this.newCards()) if (!this.twinToday(c)) n++;
    return n;
  }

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
   * (due ones weakest first, then new words), then cards tucked under today.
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
    const visibleFresh = visible.filter((id) => !this.waiting.has(id)).length;
    if (this.freshSlots - visibleFresh > 0) {
      const notes = new Set(visible.map((id) => this.i.col.cards.get(id)?.note_id));
      const avoid = this.i.avoid;
      // Words on top of other piles only when nothing else is left.
      for (const spare of avoid?.size ? [true, false] : [false]) {
        const free = (c: Card) => !vis.has(c.id) && !notes.has(c.note_id) && fits(c) && !(spare && avoid!.has(c.note_id));
        const chosen = this.choose(free);
        if (chosen) return chosen;
      }
    }
    const again = this.againToday.find(ok);
    return again === undefined ? null : this.draw(again, "again");
  }

  /** A card chosen now: due ones weakest first, then new words, never a side whose other side was answered today. */
  private choose(free: (c: Card) => boolean): Draw | null {
    const due = this.dueCards().find((d) => free(d.card) && !this.twinToday(d.card));
    if (due) return { card: due.card.id, kind: "due", p: due.p };
    const fresh = this.newCards().find((c) => free(c) && !this.twinToday(c));
    return fresh ? { card: fresh.id, kind: "new" } : null;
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
