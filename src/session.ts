// One sitting at a pile: which card lies on top, which one under it, and what
// an answer changes. The pile rules live in src/domain/piles.ts; this adds what
// only this device knows: the cards on screen. UI-free (src/screens/study.ts
// renders it), so tests drive it with a stub engine.
import type { Card } from "./domain/collection";
import type { PileDealt, ReviewPayload } from "./domain/events";
import { liesAs, type Lie } from "./domain/cloze";
import type { EntityId } from "./domain/ids";
import { pileLabel } from "./domain/labels";
import { DUE_MAX, languagePile, MORE, PileView, type Draw } from "./domain/piles";
import { studyDay } from "./domain/rows";
import type { Store } from "./store";

/** Answered cards whose predictions are refreshed after each answer. */
const HOT = 50;
/** Stalest predictions refreshed in the background after each answer. */
const REFRESH = 100;

/**
 * What is on screen per device and pile, kept while the app runs: the top
 * card, the one under it, and the colour (which side lies up) of each card
 * further down whose edge shows. Those colours are fixed once shown; which
 * card fills each spot is still chosen when it is drawn.
 */
interface OnScreen {
  top: Draw | null;
  under: Draw | null;
  /** Spots 2, 3, … under the top card. */
  faces: Lie[];
  /** A finished pile gathered to go through once more ("Go through these N again"): the cards left, top first, and the day it was gathered. */
  again: { day: number; cards: EntityId[] } | null;
  /** The top card, left turned over for the card editor, and the time spent looking at it before. */
  turned?: { card: EntityId; spentMs: number } | null;
}
const shown = new Map<string, OnScreen>();

/** The cards on screen as they are now, apart from what changes later. */
function copyScreen(o: OnScreen): OnScreen {
  return { top: o.top, under: o.under, faces: [...o.faces], again: o.again && { day: o.again.day, cards: [...o.again.cards] }, turned: null };
}

export class StudySession {
  /** The pile key: `lang:es` or `label:<id>`. */
  readonly pile: string;
  /** The studied language, for a language's pile. */
  readonly lang?: string;
  /** The sticker, for a sticker's pile. */
  readonly label?: EntityId;
  /** Answers this sitting. */
  answered = 0;
  /** Cards answered this sitting, in order of first answer: "Again, these N". */
  readonly sitting: EntityId[] = [];
  private recent: EntityId[] = [];
  private screen: OnScreen;
  /** The last answer this sitting, while it can be taken back: its review, and the cards on screen just before it. */
  private last: { review: string; card: EntityId; screen: OnScreen; first: boolean } | null = null;

  constructor(
    private store: Store,
    /** A pile key, or a studied language ("es": its words, whatever their translations are in). */
    pile: string,
  ) {
    this.pile = pile.includes(":") ? pile : languagePile(pile);
    this.label = pileLabel(this.pile);
    if (this.label === undefined) this.lang = this.pile.slice("lang:".length);
    const key = `${store.deviceId}|${this.pile}`;
    this.screen = shown.get(key) ?? { top: null, under: null, faces: [], again: null };
    shown.set(key, this.screen);
  }

  /** The pile's words: a language's, or those wearing the sticker. */
  source(): Card[] {
    const { col } = this.store;
    if (this.label !== undefined) return col.labelNotes(this.label).flatMap((n) => (col.cardsByNote.get(n.id) ?? []).map((id) => col.cards.get(id)!));
    return col.liveCards().filter((c) => col.notes.get(c.note_id)!.lang_pair.from === this.lang);
  }

  /**
   * The pile as it lies today. A language's pile is the schedule: due words,
   * hard and easy in turns, and new words within the day's limit spread among
   * them (src/domain/piles.ts `choose`). A sticker's pile is outside it: every word of the
   * sticker, both sides, hardest first (src/domain/piles.ts `wide`); its new
   * words don't count toward the language's limit. `asking`: as if
   * "more" were asked now (a language's pile may go MORE new words past today's limit).
   */
  view(asking = false): PileView {
    const { store } = this;
    const { col } = store;
    const source = this.source();
    const clock = store.clock();
    const today = studyDay(clock.now, clock.tzOffsetMin, clock.rolloverHour);
    const more = (pile: string) => col.deals.get(pile)?.get(today)?.more ?? 0;
    const perDay = store.preset().new_per_day;
    // New words learnt in a sticker's pile never count toward their language's limit.
    const notCounted = new Set<string>();
    for (const pile of col.deals.keys()) if (pileLabel(pile) !== undefined) notCounted.add(pile);
    const wide = this.label !== undefined;
    const extra = asking ? MORE : 0;
    const newLimit = this.lang !== undefined ? () => perDay + more(this.pile) + extra : () => Infinity;
    return new PileView({
      col,
      pile: this.pile,
      source,
      preds: store.predsOf(source),
      clock,
      size: this.label !== undefined ? Infinity : DUE_MAX,
      newLimit,
      notCounted,
      wide,
      avoid: this.onTopElsewhere(),
    });
  }

  /** Words lying on top of this device's other piles. */
  private onTopElsewhere(): Set<EntityId> {
    const out = new Set<EntityId>();
    const mine = `${this.store.deviceId}|`;
    for (const [key, on] of shown) {
      if (!key.startsWith(mine) || on === this.screen || !on.top) continue;
      const note = this.store.col.cards.get(on.top.card)?.note_id;
      if (note !== undefined) out.add(note);
    }
    return out;
  }



  /** Fresh predictions for the pile's words, and today's deal if it hasn't been dealt. */
  async start(): Promise<void> {
    await this.prepare();
    const v = this.view();
    if (!v.dealt && v.dealSize() > 0) await this.deal(v.today, v.dueDeal(), false);
  }

  /**
   * Ready to study at once when the table has just drawn this pile: its
   * predictions are there and its top card is fixed, so nothing is waited for;
   * fresh predictions for the cards after it come in the background. False
   * when there are none yet (start() waits for them).
   */
  async startNow(): Promise<boolean> {
    if (!this.predicted()) return false;
    this.settle();
    const v = this.view();
    if (!v.dealt && v.dealSize() > 0) await this.deal(v.today, v.dueDeal(), false);
    void this.store.predict(this.source());
    return true;
  }

  /** Fresh predictions and the cards on screen checked, without dealing: the pile as the table shows it. */
  async prepare(): Promise<void> {
    await this.store.predict(this.source());
    this.settle();
  }

  /** Whether every studied card of the pile has a prediction already, so the table can draw it now and refresh them after. */
  predicted(): boolean {
    const { preds } = this.store;
    return this.source().every((c) => c.reviews === 0 || preds.has(c.id));
  }

  /** The pile from the predictions there are: the cards on screen checked. */
  settle(): void {
    const { store } = this;
    const v = this.view();
    // Cards on screen last time: still valid unless deleted or answered right since (e.g. on another device).
    for (const k of ["top", "under"] as const) {
      const d = this.screen[k];
      if (d && (!store.col.liveNote(store.col.cards.get(d.card)?.note_id ?? 0) || v.isDone(d.card))) this.screen[k] = null;
    }
    if (!this.screen.top && this.screen.under) [this.screen.top, this.screen.under] = [this.screen.under, null];
  }

  private async deal(day: number, n: number, more: boolean, all = false, due = 0): Promise<void> {
    await this.store.append([this.store.factory.make<PileDealt>("pile_dealt", { pile: this.pile, day, n, more, ...(all ? { all } : {}), ...(due ? { due } : {}) })]);
  }

  /** Recording that the pile ran out (`pile_dealt.closed`), while it is being written. */
  closing?: Promise<unknown>;

  /** The top card and how many cards are left (it included); null when the pile is empty. */
  next(): { pick: Draw; left: number } | null {
    const v = this.view();
    const replay = this.replay(v);
    if (replay) return { pick: { card: replay[0]!, kind: "again", p: this.store.preds.get(replay[0]!) }, left: replay.length };
    if (!this.screen.top) {
      this.screen.top = this.screen.under ?? v.next();
      this.screen.under = null;
    }
    if (!this.screen.top) {
      // Ran out before its deal did: it stays finished today.
      const n = this.closing ? undefined : v.closing();
      if (n !== undefined)
        this.closing = this.store
          .append([this.store.factory.make<PileDealt>("pile_dealt", { pile: this.pile, day: v.today, n, more: false, closed: true })])
          .finally(() => (this.closing = undefined));
      return null;
    }
    return { pick: this.screen.top, left: Math.max(1, v.left()) };
  }

  /** The card under the top one (shown when the top is dragged away); fixed once shown. */
  peek(): EntityId | null {
    const replay = this.replay();
    if (replay) return replay[1] ?? null;
    const top = this.screen.top;
    if (!top) return null;
    if (!this.screen.under) {
      const v = this.view();
      if (v.left() >= 2) this.screen.under = v.next([top.card], this.screen.faces.shift());
    }
    return this.screen.under?.card ?? null;
  }

  /**
   * Which side lies up on the cards under the top one, for the `count` spots
   * whose edges show (the peeked card first). A spot seen for the first time
   * gets the colour of the card expected there; then it keeps it.
   */
  faces(count: number): Lie[] {
    const { col } = this.store;
    const face = (id: EntityId | null | undefined): Lie | undefined => {
      const t = id == null ? undefined : col.cards.get(id)?.template;
      return t && liesAs(t);
    };
    const replay = this.replay();
    if (replay) return replay.slice(1, count + 1).map((id) => face(id) ?? "forward");
    const under = this.peek();
    if (under === null || count < 1) return [];
    const top = this.screen.top!.card;
    const faces = this.screen.faces;
    const v = this.view();
    faces.length = Math.min(faces.length, Math.max(0, v.left() - 2)); // spots below the pile's bottom are gone
    const visible = [top, under];
    for (let spot = 0; spot < count - 1; spot++) {
      const d = v.next(visible, faces[spot]);
      if (!d) break;
      visible.push(d.card);
      if (spot >= faces.length) faces.push(face(d.card)!);
    }
    return [face(under)!, ...faces].slice(0, count);
  }

  /**
   * Leave the top card turned over for a while (the card editor): it comes
   * back turned, and only the time spent looking at it counts toward the answer.
   */
  keepTurned(card: EntityId, spentMs: number): void {
    this.screen.turned = { card, spentMs };
  }

  /** The time already spent on this card if it comes back turned over; once, and only for that card. */
  takeTurned(card: EntityId): number | undefined {
    const t = this.screen.turned;
    this.screen.turned = null;
    return t?.card === card ? t.spentMs : undefined;
  }

  /** Record an answer. If this throws, nothing was saved and the card can be rated again. */
  async answer(card: Card, rating: ReviewPayload["rating"], durationMs: number): Promise<void> {
    const screen = copyScreen(this.screen);
    this.last = null;
    await this.store.answer(card, rating, durationMs, this.pile, card.reviews > 0 ? this.store.preds.get(card.id) : undefined);
    const first = !this.sitting.includes(card.id);
    this.last = { review: this.store.lastAnswer!, card: card.id, screen, first };
    this.answered++;
    if (first) this.sitting.push(card.id);
    this.recent.push(card.id);
    if (this.recent.length > HOT) this.recent.shift();
    const replay = this.replay();
    if (replay) {
      replay.shift();
      if (rating === 1) replay.push(card.id); // under the pile
    } else if (this.screen.top?.card === card.id) this.screen.top = null;
  }

  /** Whether the last answer this sitting can be taken back. */
  canUndo(): boolean {
    return this.last !== null;
  }

  /**
   * Take back the last answer (study's ↶): it is gone as if never given (the
   * model too, src/store.ts `undoAnswer`), and the cards on screen are as they
   * were just before it, so that card is on top again. Returns it, or null when
   * there was nothing to take back.
   */
  async undo(): Promise<EntityId | null> {
    const l = this.last;
    if (!l) return null;
    this.last = null;
    if (!(await this.store.undoAnswer(l.review))) return null;
    Object.assign(this.screen, l.screen, { turned: null });
    this.answered--;
    if (l.first) this.sitting.splice(this.sitting.lastIndexOf(l.card), 1);
    const r = this.recent.lastIndexOf(l.card);
    if (r >= 0) this.recent.splice(r, 1);
    return l.card;
  }

  /** After an answer: resolves once the answered card's prediction, and its word's other side's, are fresh. */
  async refresh(card: Card): Promise<void> {
    const { store } = this;
    // The answered card's prediction must be fresh before the next draw, and the
    // other side's (an answer raises it: whether it is still due today);
    // others refresh in the background (recently answered + stalest).
    const twins = (store.col.cardsByNote.get(card.note_id) ?? []).filter((id) => id !== card.id).map((id) => store.col.cards.get(id)!);
    await store.predict([card, ...twins.filter((c) => c?.reviews > 0)]);
    const hot = this.recent.map((id) => store.col.cards.get(id)!).filter(Boolean);
    void store.predict([...hot, ...store.stalest(this.source(), REFRESH)]);
  }

  /**
   * What "more" would deal now (0 = nothing left): first due cards that
   * didn't fit today's deal, then new words past the day's limit. A sticker's
   * pile is all its words.
   */
  private moreParts(): { due: number; fresh: number } {
    if (this.label !== undefined) return { due: 0, fresh: 0 };
    const due = Math.min(MORE, this.view().dueBeyond());
    return { due, fresh: Math.min(MORE - due, this.view(true).newAvailable()) };
  }

  moreCount(): number {
    const { due, fresh } = this.moreParts();
    return due + fresh;
  }

  /** Deal "more" onto the pile: due cards past today's deal, then new words past today's limit. */
  async more(): Promise<void> {
    this.screen.again = null;
    this.last = null;
    const { due, fresh } = this.moreParts();
    if (due + fresh > 0) await this.deal(this.view().today, due + fresh, true, false, due);
  }

  /** Whether Got it on this card turns it over under the pile instead of putting it crosswise (a sticker's, its other side still to go). */
  turnsOver(card: EntityId): boolean {
    return !this.replay() && this.view().turnsOver(card);
  }

  /** A sticker pile's words, all of them (none: its spot is printed empty). */
  allCount(): number {
    return this.label === undefined ? 0 : this.store.col.labelNotes(this.label).length;
  }



  /**
   * Today's cards lying crosswise under the pile, in the order answered (the
   * latest last, on top): done today from it, less those gathered up again
   * and still to go through.
   */
  crossed(): EntityId[] {
    const done = this.view().wordsDone(this.doneToday());
    const replay = this.replay();
    return replay ? done.filter((id) => !replay.includes(id)) : done;
  }

  /** Go through these cards once more, exactly those: this sitting's, or the given ones. */
  againThese(cards: EntityId[] = this.sitting): void {
    this.last = null;
    this.screen.again = cards.length ? { day: this.view().today, cards: [...cards] } : null;
  }

  /** The gathered cards still to go through, top first; null when there are none (gone through, or gathered on an earlier day). */
  private replay(v?: PileView): EntityId[] | null {
    const a = this.screen.again;
    if (a && a.cards.length && a.day === (v ?? this.view()).today) return a.cards;
    this.screen.again = null;
    return null;
  }

  /**
   * The cards coming next, top first, as far as they are known now (at most
   * `n`): the top card, the one peeked under it, then what the pile would
   * draw if nothing changed. For work done ahead, such as drawing pictures.
   */
  upcoming(n: number): EntityId[] {
    const replay = this.replay();
    if (replay) return replay.slice(0, n);
    const v = this.view();
    const out = [this.screen.top?.card, this.screen.under?.card].filter((id): id is EntityId => id !== undefined);
    const max = Math.min(n, Math.max(v.left(), out.length));
    while (out.length < max) {
      const d = v.next(out);
      if (!d) break;
      out.push(d.card);
    }
    return out.slice(0, n);
  }

  /** How many times more was dealt onto this pile today (the bonus check's ×N). */
  rounds(): number {
    return this.store.col.deals.get(this.pile)?.get(this.view().today)?.rounds ?? 0;
  }

  /** Cards answered right from this pile today, in the order they were answered. */
  doneToday(): EntityId[] {
    return [...this.view().completed].reverse();
  }

  /** Words in this pile never studied (none left: offer adding words). */
  unseenLeft(): number {
    return this.store.unseenWords(this.source()).length;
  }
}
