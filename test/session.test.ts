import { describe, expect, it } from "bun:test";
import type { PileDealt } from "../src/domain/events";
import { StudySession } from "../src/session";
import { Clock, DAY, Device } from "./support/harness";

const ES = "es";
const HOUR = 3_600_000;

/** Answer the pile's cards in order (`rate` picks the rating per card) until it is empty or `max` answers. */
async function run(s: StudySession, max = 200, rate: (front: string, i: number) => 1 | 3 = () => 3): Promise<string[]> {
  const seen: string[] = [];
  for (let i = 0; i < max; i++) {
    const n = s.next();
    if (!n) break;
    const card = s["store"].col.cards.get(n.pick.card)!;
    const note = s["store"].col.notes.get(card.note_id)!;
    const name = `${note.fields.front}${card.template === "reverse" ? "'" : ""}`;
    seen.push(name);
    s.peek();
    await s.answer(card, rate(name, i), 2000);
    await s.refresh(card);
  }
  return seen;
}

async function sitting(d: Device): Promise<StudySession> {
  const s = new StudySession(d.store, ES);
  await s.start();
  return s;
}

function deals(d: Device) {
  return [...d.store.col.deals.get("lang:es")?.entries() ?? []].map(([, v]) => v);
}

async function newPerDay(d: Device, n: number) {
  await d.store.append([d.store.factory.preset({ ...d.store.preset(), new_per_day: n })]);
}

describe("piles", () => {
  it("deals today's cards once: 10 new words of 15, then the pile is empty", async () => {
    const d = await Device.open();
    await d.deck(15);
    const s = await sitting(d);
    expect(s.next()!.left).toBe(10);
    expect(await run(s)).toHaveLength(10);
    expect(s.next()).toBeNull();
    expect(deals(d)).toEqual([{ deal: 0, more: 0, moreDue: 0, all: 0, rounds: 0 }]); // no due cards: new words come within the day's limit
    // Opening it again the same day deals nothing new.
    expect((await sitting(d)).next()).toBeNull();
    expect(deals(d)).toHaveLength(1);
    expect(d.store.col.reviews.every((r) => r.payload.pile === "lang:es")).toBe(true);
  });

  it("Got it takes a card out, Again tucks it under the pile", async () => {
    const d = await Device.open();
    await d.deck(3);
    const s = await sitting(d);
    const seen = await run(s, 200, (w) => (w === "palabra 0" && !againOnce++ ? 1 : 3));
    expect(seen).toEqual(["palabra 0", "palabra 1", "palabra 2", "palabra 0"]);
    expect(s.answered).toBe(4);
  });
  let againOnce = 0;

  it("counts what is left; the card peeked under the top comes next", async () => {
    const d = await Device.open();
    await d.deck(5);
    const s = await sitting(d);
    for (let i = 0; i < 5; i++) {
      const n = s.next()!;
      expect(n.left).toBe(5 - i);
      const peeked = s.peek();
      expect(peeked).not.toBe(n.pick.card);
      const card = d.store.col.cards.get(n.pick.card)!;
      await s.answer(card, 3, 2000);
      await s.refresh(card);
      expect(s.next()?.pick.card ?? null).toBe(peeked);
    }
  });

  it("keeps the top card when the pile is left and opened again", async () => {
    const d = await Device.open();
    await d.deck(5);
    const top = (await sitting(d)).next()!.pick.card;
    expect((await sitting(d)).next()!.pick.card).toBe(top);
  });

  it("a card left turned over for the editor comes back turned, the time looked at it kept", async () => {
    const d = await Device.open();
    await d.deck(5);
    const s = await sitting(d);
    const top = s.next()!.pick.card;
    s.keepTurned(top, 4000);
    const back = await sitting(d);
    expect(back.next()!.pick.card).toBe(top);
    expect(back.takeTurned(top)).toBe(4000);
    expect(back.takeTurned(top)).toBeUndefined(); // once
  });

  it("a card that is no longer on top doesn't come back turned", async () => {
    const d = await Device.open();
    await d.deck(5);
    const s = await sitting(d);
    const n = s.next()!;
    s.keepTurned(n.pick.card, 4000);
    const card = d.store.col.cards.get(n.pick.card)!;
    await d.store.append([d.store.factory.make("note_deleted", { note_id: card.note_id })]);
    const back = await sitting(d);
    const top = back.next()!.pick.card;
    expect(top).not.toBe(n.pick.card);
    expect(back.takeTurned(top)).toBeUndefined();
  });

  it("more deals new words beyond the day's limit, and changes nothing the next day", async () => {
    const clock = new Clock();
    const d = await Device.open(clock);
    await d.deck(40);
    const s = await sitting(d);
    expect(await run(s)).toHaveLength(10);
    expect(s.rounds()).toBe(0);
    expect(s.moreCount()).toBe(10);
    await s.more();
    expect(await run(s)).toHaveLength(10);
    expect(s.rounds()).toBe(1);
    clock.advance(DAY);
    const next = await sitting(d);
    expect(next.view().newAvailable()).toBe(10); // 10 a day, new words and other sides of words learned before together
  });

  it("deals every card due by the day's end at once, at most 30; the rest come first the next day", async () => {
    const clock = new Clock();
    const d = await Device.open(clock);
    await newPerDay(d, 40);
    await d.deck(40);
    await run(await sitting(d)); // 40 new words learned
    clock.advance(40 * DAY); // all of them due
    await newPerDay(d, 10);
    const s = await sitting(d);
    expect(deals(d).at(-1)!.deal).toBe(30);
    expect(s.next()!.left).toBe(30); // the other sides (new) wait for a day their words aren't due
    expect(await run(s)).toHaveLength(30);
    await s.closing;
    expect(s.moreCount()).toBe(10); // the due cards that didn't fit today come with more
    clock.advance(DAY);
    expect((await sitting(d)).next()!.left).toBeGreaterThanOrEqual(10);
  });

  it("finished is finished: a card turning due later in the day waits for tomorrow, or for more", async () => {
    const clock = new Clock();
    const d = await Device.open(clock);
    await d.deck(10);
    await run(await sitting(d));
    // half the words answered right a few more times: they hold longer
    const strong = [...d.store.col.cards.values()].filter((c) => c.reviews > 0).slice(0, 5);
    for (let i = 0; i < 4; i++) for (const c of strong) await d.store.answer(c, 3, 1000);
    clock.advance(2 * DAY);
    const s = await sitting(d);
    await run(s);
    await s.closing;
    expect(s.next()).toBeNull();
    // the model now puts one of the strong ones below the target
    d.store.preds.set(strong[0].id, 0.5);
    const later = new StudySession(d.store, ES); // no fresh predictions: the one set above stands
    expect(later.next()).toBeNull();
    expect(later.moreCount()).toBe(1); // offered by more: due cards past the deal first
    await later.more();
    expect(later.next()!.pick.card).toBe(strong[0].id);
    expect(deals(d).at(-1)).toMatchObject({ more: 0, moreDue: 1, rounds: 1 });
  });

  it("a word added after the pile is finished joins it", async () => {
    const d = await Device.open();
    const deckId = await d.deck(3);
    const s = await sitting(d);
    expect(await run(s)).toHaveLength(3);
    await s.closing;
    expect(s.next()).toBeNull();
    await d.store.append(d.store.factory.note(deckId, { front: "el gato", back: "cat" }, { from: "es", to: "en" }));
    const later = new StudySession(d.store, ES);
    expect(await run(later)).toEqual(["el gato"]);
  });

  it("more after the day's new words deals more new words, while there are any", async () => {
    const d = await Device.open();
    await d.deck(27);
    const s = await sitting(d);
    expect(await run(s)).toHaveLength(10); // the day's 10 new words
    expect(s.moreCount()).toBe(10);
    await s.more();
    expect(await run(s)).toHaveLength(10);
    expect(s.moreCount()).toBe(7);
    await s.more();
    expect(await run(s)).toHaveLength(7);
    expect(s.moreCount()).toBe(0);
  });

  it("knows the cards coming up: the top, the peeked one, then the draws, in the order they come", async () => {
    const d = await Device.open();
    await d.deck(8);
    const s = await sitting(d);
    s.next();
    s.peek();
    const ahead = s.upcoming(5);
    expect(ahead).toHaveLength(5);
    const names = ahead.map((id) => d.store.col.notes.get(d.store.col.cards.get(id)!.note_id)!.fields.front);
    expect((await run(s)).slice(0, 5)).toEqual(names);
    expect(s.upcoming(5)).toEqual([]);
  });

  it("Got it is done for the day, even if the model would want the card back within minutes", async () => {
    const d = await Device.open();
    await d.deck(2);
    const s = await sitting(d);
    const first = s.next()!.pick.card;
    await s.answer(d.store.col.cards.get(first)!, 3, 2000);
    d.store.preds.set(first, 0.5); // the model's minute-scale noise
    await s.more(); // even with room in the pile
    const rest = await run(s);
    expect(rest.length).toBeGreaterThan(0);
    expect(rest.map((w) => w)).not.toContain(d.store.col.notes.get(d.store.col.cards.get(first)!.note_id)!.fields.front);
  });

  it("cards answered Again stay under the pile overnight, on top of the next deal", async () => {
    const clock = new Clock();
    const d = await Device.open(clock);
    await d.deck(3);
    const s = await sitting(d);
    const first = s.next()!.pick.card;
    await s.answer(d.store.col.cards.get(first)!, 1, 2000);
    clock.advance(DAY);
    const t = await sitting(d);
    t["screen"].top = null; // a reload: nothing on screen
    expect(t.view().carried).toEqual([first]);
    expect(t.next()!.pick).toMatchObject({ card: first, kind: "again" });
  });

  it("both sides of a word due: the other side comes when nothing else is left", async () => {
    const clock = new Clock();
    const d = await Device.open(clock);
    await d.deck(3);
    await run(await sitting(d)); // forward faces learned today
    clock.advance(DAY);
    await run(await sitting(d)); // reverse faces start the next day
    clock.advance(20 * DAY); // both faces of every word are due now
    const s = await sitting(d);
    const order = await run(s);
    // The fake model doesn't raise a side once its other side is answered (the real one does): all six come, one side of each word first.
    expect(order).toHaveLength(6);
    expect(new Set(order.slice(0, 3).map((w) => w.replace("'", ""))).size).toBe(3);
    clock.advance(2 * HOUR);
    expect((await sitting(d)).next()).toBeNull();
  });

  it("a side never seen waits for a day its other side is neither answered nor due", async () => {
    const clock = new Clock();
    const d = await Device.open(clock);
    await d.deck(3);
    await run(await sitting(d)); // forward faces learned today
    clock.advance(DAY);
    const s = await sitting(d);
    // The forward faces aren't due yet: the reverse ones come as new cards.
    expect(s.view().newAvailable()).toBe(3);
    clock.advance(20 * DAY); // the forward faces are due: their reverse sides wait
    expect((await sitting(d)).view().newAvailable()).toBe(0);
  });

  it("cards under the top keep the colour their edge showed", async () => {
    const clock = new Clock();
    const d = await Device.open(clock);
    await d.deck(16);
    await run(await sitting(d)); // white sides learned today
    clock.advance(DAY);
    await run(await sitting(d)); // cream sides the next day
    clock.advance(30 * DAY); // both sides of every word due
    // Half the words' white sides answered elsewhere the day before: their cream sides make a mixed pile.
    const fronts = [...d.store.col.cards.values()].filter((c) => c.template === "forward").slice(0, 8);
    for (const c of fronts) await d.store.answer(c, 3, 1000);
    clock.advance(DAY);
    const s = await sitting(d);
    let n = s.next()!;
    let faces = s.faces(5);
    const seen = new Set(faces);
    for (let i = 0; i < 20; i++) {
      await s.answer(d.store.col.cards.get(n.pick.card)!, 3, 1000);
      await s.refresh(d.store.col.cards.get(n.pick.card)!);
      if (!faces.length) break; // the last card
      n = s.next()!;
      expect(d.store.col.cards.get(n.pick.card)!.template).toBe(faces[0]); // the peeked card, now on top
      const now = s.faces(5);
      expect(now.slice(0, 4)).toEqual(faces.slice(1, 5)); // every spot moved up one, same colours
      faces = now;
      for (const f of now) seen.add(f);
    }
    expect(seen.size).toBe(2); // the pile went from white sides to cream ones
  });

  it("a spot that showed a colour gets a card of that colour, even when another one became needier", async () => {
    const clock = new Clock();
    const d = await Device.open(clock);
    await d.deck(8);
    await run(await sitting(d));
    clock.advance(DAY);
    await run(await sitting(d));
    clock.advance(30 * DAY);
    const s = await sitting(d);
    const top = s.next()!.pick.card;
    const faces = s.faces(4);
    const other = faces[1] === "forward" ? "reverse" : "forward";
    const others = s.source().filter((c) => c.template === other && ![top, s.peek()].includes(c.id));
    d.store.preds.set(others[0].id, 0.01); // now the hardest card of all
    d.store.preds.set(others[1].id, 0.89); // and the easiest due one
    await s.answer(d.store.col.cards.get(top)!, 3, 1000);
    s.next();
    expect(d.store.col.cards.get(s.peek()!)!.template).toBe(faces[1]); // spot 2 showed its colour
  });

  it("Again, these N goes through exactly the same cards once more", async () => {
    const d = await Device.open();
    await d.deck(4);
    const s = await sitting(d);
    const first = await run(s);
    expect(first).toHaveLength(4);
    s.againThese();
    expect(s.next()!.left).toBe(4);
    expect(await run(s)).toEqual(first);
    expect(s.next()).toBeNull();
  });

  it("words marked known are answered Easy on both faces and don't count against the daily limit", async () => {
    const clock = new Clock();
    const d = await Device.open(clock);
    const deckId = await d.deck(12);
    const notes = d.store.col.liveNotes(deckId);
    expect(await d.store.markKnown(notes.slice(0, 4).map((n) => n.id))).toBe(4);
    expect(d.store.col.reviews.map((r) => r.payload.rating)).toEqual([4, 4, 4, 4, 4, 4, 4, 4]);
    expect(d.store.newQueue(deckId)).toHaveLength(8);
    expect(await d.store.markKnown([notes[0].id])).toBe(1);
    expect(d.store.col.reviews).toHaveLength(10);
    // The next day no face of a known word is waiting as a new card: the new words are the unknown ones.
    clock.advance(DAY);
    const known = new Set(notes.slice(0, 4).map((n) => n.id));
    expect(d.store.newQueue(deckId).filter((c) => known.has(c.note_id))).toEqual([]);
  });

  it("words marked known with one face get the other one answered Easy, once per device", async () => {
    const d = await Device.open();
    const deckId = await d.deck(3);
    const [n0] = d.store.col.liveNotes(deckId);
    const fwd = d.store.col.cardsByNote.get(n0.id)!.map((c) => d.store.col.cards.get(c)!).find((c) => c.template === "forward")!;
    await d.store.answer(fwd, 4, 2000); // "I know" before it covered both faces
    expect(await d.store.repairKnown()).toBe(1);
    expect(d.store.col.cardsByNote.get(n0.id)!.every((c) => d.store.col.cards.get(c)!.reviews === 1)).toBe(true);
    expect(await d.store.repairKnown()).toBe(0);
  });

  it("don't know: studied words come back due, unseen ones first among new words", async () => {
    const clock = new Clock();
    const d = await Device.open(clock);
    const deckId = await d.deck(12);
    const notes = d.store.col.liveNotes(deckId);
    await d.store.markKnown([notes[0].id]);
    clock.advance(DAY);
    expect(await d.store.markUnknown([notes[0].id, notes[9].id])).toEqual({ forgotten: 1, next: 1 });
    expect(d.store.col.reviews.map((r) => r.payload.rating)).toEqual([4, 4, 1, 1]);
    clock.advance(18 * HOUR); // forgotten again: due (fake engine: P = 0.9 after half a day)
    const order = await run(await sitting(d));
    expect(order[1]).toBe("palabra 9"); // the word asked for: first among new words, spread after the first due card
    expect(order.filter((w) => w.startsWith("palabra 0"))).toHaveLength(2); // both studied faces due (the fake model doesn't raise the other one)
    expect(order.indexOf("palabra 0'") - order.indexOf("palabra 0")).not.toBe(1);
    expect(order.indexOf("palabra 0") - order.indexOf("palabra 0'")).not.toBe(1);
  });

  it("the table shows the pile before it is dealt, and study starts with the card it showed", async () => {
    const d = await Device.open();
    await d.deck(15);
    const table = new StudySession(d.store, ES);
    await table.prepare();
    const shown = table.next()!;
    expect(shown.left).toBe(10);
    const edges = table.faces(9);
    expect(edges).toHaveLength(9);
    expect(deals(d)).toEqual([]); // looking deals nothing
    const s = await sitting(d);
    expect(deals(d)).toEqual([{ deal: 0, more: 0, moreDue: 0, all: 0, rounds: 0 }]);
    expect(s.next()!.pick.card).toBe(shown.pick.card);
    expect(s.faces(4)).toEqual(edges.slice(0, 4)); // the study screen shows fewer edges, same colours
    expect(new StudySession(d.store, ES).faces(9)).toEqual(edges); // and the table's deeper ones stay
  });

  it("again from the table: today's cards from this pile, in the order they were answered", async () => {
    const d = await Device.open();
    await d.deck(3);
    const first = await run(await sitting(d));
    const table = new StudySession(d.store, ES);
    await table.prepare();
    expect(table.next()).toBeNull();
    table.againThese(table.doneToday()); // gathered on the table
    expect(table.next()!.left).toBe(3);
    const later = await sitting(d); // then studied
    expect(await run(later)).toEqual(first);
    expect(later.next()).toBeNull();
  });

  it("cards gathered to go through again lie there until studied, but not past the day", async () => {
    const clock = new Clock();
    const d = await Device.open(clock);
    await d.deck(3);
    await run(await sitting(d));
    const table = new StudySession(d.store, ES);
    await table.prepare();
    table.againThese(table.doneToday());
    expect((await sitting(d)).next()!.pick.kind).toBe("again");
    clock.advance(DAY);
    expect((await sitting(d)).next()!.pick.kind).not.toBe("again");
  });

  it("one pile per studied language: a word translated into another language joins it", async () => {
    const d = await Device.open();
    const deckId = await d.deck(2);
    await d.store.append(d.store.factory.note(deckId, { front: "el gato", back: "кот" }, { from: "es", to: "ru" }));
    expect(await run(await sitting(d))).toEqual(["palabra 0", "palabra 1", "el gato"]); // the forward faces, today
  });

  it("piles named per pair before read as their studied language's pile", async () => {
    const clock = new Clock();
    const d = await Device.open(clock);
    await d.deck(30);
    const day = (await sitting(d)).view().today; // dealt as lang:es
    clock.advance(DAY);
    // Yesterday, as an older app recorded it: "more" on the pair's pile.
    await d.store.append([d.store.factory.make<PileDealt>("pile_dealt", { pile: "lang:es>en", day, n: 5, more: true })]);
    expect(deals(d)).toEqual([{ deal: 0, more: 5, moreDue: 0, all: 0, rounds: 1 }]);
  });

  it("two devices dealing the same day offline count the deal once", async () => {
    const d = await Device.open();
    await d.deck(3);
    const day = new StudySession(d.store, ES).view().today;
    await d.store.append([d.store.factory.make<PileDealt>("pile_dealt", { pile: "lang:es", day, n: 3, more: false })]);
    await d.store.append([d.store.factory.make<PileDealt>("pile_dealt", { pile: "lang:es>en", day, n: 2, more: false })]);
    expect(deals(d)).toEqual([{ deal: 3, more: 0, moreDue: 0, all: 0, rounds: 0 }]);
  });

});
