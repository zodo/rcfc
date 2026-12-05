import { describe, expect, it } from "bun:test";
import { Collection, EventFactory } from "../src/domain/collection";
import type { AppEvent, LabelColored, LabelCreated, LabelDeleted, LabelRenamed, NotesLabeled } from "../src/domain/events";
import { LABEL_COLORS, labelColor, labelIdFor, labelName, labelPile, nameKey } from "../src/domain/labels";
import { MORE as MORE_N } from "../src/domain/piles";
import { StudySession } from "../src/session";
import { Clock, DAY, Device } from "./support/harness";

const HOUR = 3_600_000;

/** Answer the pile's cards in order until it is empty or `max` answers; names are the words, ' for a reverse face. */
async function run(s: StudySession, max = 200, rate: (front: string) => 1 | 3 = () => 3): Promise<string[]> {
  const seen: string[] = [];
  for (let i = 0; i < max; i++) {
    const n = s.next();
    if (!n) break;
    const card = s["store"].col.cards.get(n.pick.card)!;
    const note = s["store"].col.notes.get(card.note_id)!;
    const name = `${note.fields.front}${card.template === "reverse" ? "'" : ""}`;
    seen.push(name);
    s.peek();
    await s.answer(card, rate(name), 2000);
    await s.refresh(card);
  }
  return seen;
}

/** Spanish words `palabra 0..n-1` and German `Wort 0..m-1`; returns their note ids. */
async function words(d: Device, es: number, de = 0): Promise<{ es: number[]; de: number[] }> {
  const s = d.store;
  const ids = (evs: AppEvent[]) => evs.flatMap((e) => (e.type === "note_created" ? [e.payload.note_id] : []));
  const a = Array.from({ length: es }, (_, i) => s.factory.note(1, { front: `palabra ${i}`, back: `word ${i}` }, { from: "es", to: "en" })).flat();
  const b = Array.from({ length: de }, (_, i) => s.factory.note(2, { front: `Wort ${i}`, back: `word ${i}` }, { from: "de", to: "en" })).flat();
  await s.append([s.factory.deck("Spanish", s.preset().preset_id, { from: "es", to: "en" }, 1), s.factory.deck("German", s.preset().preset_id, { from: "de", to: "en" }, 2), ...a, ...b]);
  return { es: ids(a), de: ids(b) };
}

async function sticker(d: Device, name: string, notes: number[]): Promise<StudySession> {
  const id = await d.store.makeLabel(name);
  await d.store.stick(id, notes, true);
  return new StudySession(d.store, labelPile(id));
}

describe("sticker names and ids", () => {
  it("names are trimmed, collapsed and cut at 30; the same name ignores case", () => {
    expect(labelName("  my   kitchen ")).toBe("my kitchen");
    expect([...labelName("x".repeat(40))]).toHaveLength(30);
    expect(nameKey("Kitchen ")).toBe(nameKey("kitchen"));
  });

  it("two devices making the same sticker offline make one; a deleted name made again is a new one", () => {
    const a = new EventFactory("a");
    const b = new EventFactory("b");
    const col = new Collection();
    const id1 = labelIdFor(col, "Kitchen").id;
    expect(labelIdFor(new Collection(), "kitchen").id).toBe(id1);
    col.apply(a.make<LabelCreated>("label_created", { label_id: id1, name: "Kitchen" }));
    col.apply(b.make<LabelCreated>("label_created", { label_id: id1, name: "kitchen" }));
    expect(col.liveLabels()).toHaveLength(1);
    expect(labelIdFor(col, " KITCHEN")).toEqual({ id: id1, exists: true });
    col.apply(a.make<LabelDeleted>("label_deleted", { label_id: id1 }));
    expect(col.liveLabels()).toHaveLength(0);
    const again = labelIdFor(col, "kitchen");
    expect(again.exists).toBe(false);
    expect(again.id).not.toBe(id1);
  });

  it("the latest rename and the latest stick or peel per word win", () => {
    let t = 1000;
    const a = new EventFactory("a", () => t);
    const b = new EventFactory("b", () => t);
    const col = new Collection();
    col.apply(a.make<LabelCreated>("label_created", { label_id: 7, name: "food" }));
    const late = (t = 3000, a.make<LabelRenamed>("label_renamed", { label_id: 7, name: "meals" }));
    const early = (t = 2000, b.make<LabelRenamed>("label_renamed", { label_id: 7, name: "dishes" }));
    col.apply(late);
    col.apply(early); // synced later, made earlier
    expect(col.liveLabel(7)!.name).toBe("meals");
    const peel = (t = 5000, b.make<NotesLabeled>("notes_labeled", { label_id: 7, note_ids: [1], on: false }));
    const stick = (t = 4000, a.make<NotesLabeled>("notes_labeled", { label_id: 7, note_ids: [1, 2], on: true }));
    col.apply(peel);
    col.apply(stick);
    expect(col.labelNotes(7)).toEqual([]); // no live notes in this collection
    expect([...(col as unknown as { stuck: Map<number, Set<number>> }).stuck.get(7)!]).toEqual([2]);
  });
});

describe("sticker colours", () => {
  it("one from the id until one is picked; the latest pick wins; renaming keeps it", () => {
    let t = 1000;
    const a = new EventFactory("a", () => t);
    const col = new Collection();
    col.apply(a.make<LabelCreated>("label_created", { label_id: 9, name: "food" }));
    expect(labelColor(col.liveLabel(9)!)).toBe(LABEL_COLORS[9 % LABEL_COLORS.length]);
    const late = (t = 3000, a.make<LabelColored>("label_colored", { label_id: 9, color: "pink" }));
    const early = (t = 2000, a.make<LabelColored>("label_colored", { label_id: 9, color: "mint" }));
    col.apply(late);
    col.apply(early);
    t = 4000;
    col.apply(a.make<LabelRenamed>("label_renamed", { label_id: 9, name: "meals" }));
    expect(labelColor(col.liveLabel(9)!)).toBe("pink");
    expect(labelColor({ id: 9, color: "a colour from a newer app" })).toBe(LABEL_COLORS[9 % LABEL_COLORS.length]);
  });
});

describe("stickers in the store", () => {
  it("a new sticker gets the colour fewest stickers have", async () => {
    const d = await Device.open();
    const made = [];
    for (const n of ["a", "b", "c", "d", "e", "f", "g"]) made.push(labelColor(d.store.col.liveLabel(await d.store.makeLabel(n))!));
    expect(made).toEqual([...LABEL_COLORS, "yellow"]);
  });

  it("renaming to another sticker's name merges into it", async () => {
    const d = await Device.open();
    const w = await words(d, 4);
    const food = await d.store.makeLabel("food");
    const meals = await d.store.makeLabel("meals");
    await d.store.stick(food, w.es.slice(0, 2), true);
    await d.store.stick(meals, w.es.slice(1, 3), true);
    expect(await d.store.makeLabel("Food")).toBe(food);
    expect(await d.store.renameLabel(food, "MEALS")).toBe(meals);
    expect(d.store.col.liveLabels().map((l) => l.name)).toEqual(["meals"]);
    expect(d.store.col.labelNotes(meals).map((n) => n.id)).toEqual(w.es.slice(0, 3));
    expect(await d.store.renameLabel(meals, "Meals")).toBe(meals);
    expect(d.store.col.liveLabel(meals)!.name).toBe("Meals");
  });
});

describe("sticker piles", () => {
  it("draw only the sticker's words, across languages, both sides", async () => {
    const d = await Device.open();
    const w = await words(d, 5, 3);
    const s = await sticker(d, "kitchen", [w.es[3], w.de[1]]);
    await s.start();
    expect(await run(s)).toEqual(["palabra 3", "Wort 1", "palabra 3'", "Wort 1'"]);
    expect(d.store.col.reviews.every((r) => r.payload.pile === s.pile)).toBe(true);
  });

  it("Got it turns the card over under the pile; Again puts it under as it lies; done once got right both ways", async () => {
    const d = await Device.open();
    const w = await words(d, 2);
    const s = await sticker(d, "kitchen", w.es);
    await s.start();
    const first = s.next()!.pick.card;
    expect(s.turnsOver(first)).toBe(true);
    let missed = false;
    const order = await run(s, 200, (name) => (name === "palabra 0" && !missed ? ((missed = true), 1) : 3));
    expect(order).toEqual(["palabra 0", "palabra 1", "palabra 0", "palabra 1'", "palabra 0'"]);
    expect(s.crossed()).toHaveLength(2); // one card per word
  });

  it("shows every word, new ones too, and takes nothing from its language's pile", async () => {
    const d = await Device.open();
    await d.store.append([d.store.factory.preset({ ...d.store.preset(), new_per_day: 3 })]);
    const w = await words(d, 10, 2);
    const s = await sticker(d, "kitchen", [...w.es.slice(5), ...w.de]);
    await s.start();
    expect(s.next()?.left).toBe(7); // one card per word
    expect(await run(s)).toHaveLength(14);
    const es = new StudySession(d.store, "es");
    await es.start();
    expect(await run(es)).toEqual(["palabra 0", "palabra 1", "palabra 2"]); // Spanish's 3 new words, as on any day
  });

  it("a new sticker shows its new words when the language's are used up", async () => {
    const d = await Device.open();
    await d.store.append([d.store.factory.preset({ ...d.store.preset(), new_per_day: 2 })]);
    const w = await words(d, 5);
    const es = new StudySession(d.store, "es");
    await es.start();
    expect(await run(es)).toEqual(["palabra 0", "palabra 1"]);
    const table = await sticker(d, "kitchen", w.es.slice(2));
    await table.prepare();
    expect(table.next()?.left).toBe(3);
  });

  it("a big sticker shows all its words: no size, nothing more to deal", async () => {
    const d = await Device.open();
    const w = await words(d, 30);
    const s = await sticker(d, "kitchen", w.es);
    await s.start();
    expect(await run(s)).toHaveLength(60);
    expect(s.moreCount()).toBe(0);
  });

  it("hard and easy in turns, a side never seen as hard as such first answers go; the next day every word again", async () => {
    const clock = new Clock();
    const d = await Device.open(clock);
    const w = await words(d, 3);
    const es = new StudySession(d.store, "es");
    await es.start();
    expect(await run(es, 2)).toEqual(["palabra 0", "palabra 1"]);
    const s = await sticker(d, "kitchen", w.es);
    await s.start();
    // The untouched words in turns, then the cards under the pile, oldest first.
    expect(await run(s)).toEqual(["palabra 0'", "palabra 1'", "palabra 2", "palabra 0", "palabra 1", "palabra 2'"]);
    expect(s.next()).toBeNull();
    clock.advance(DAY);
    const next = await sticker(d, "kitchen", []);
    await next.start();
    expect(await run(next)).toHaveLength(6);
  });

  it("cards under the pile come up only once every untouched word has, oldest first", async () => {
    const d = await Device.open();
    const w = await words(d, 6);
    const s = await sticker(d, "kitchen", w.es);
    await s.start();
    const order = await run(s);
    expect(order).toEqual(["palabra 0", "palabra 1", "palabra 2", "palabra 3", "palabra 4", "palabra 5", "palabra 0'", "palabra 1'", "palabra 2'", "palabra 3'", "palabra 4'", "palabra 5'"]);
    // A miss waits under the pile until the last untouched word, then comes before the sides turned over after it.
    const d2 = await Device.open();
    const w2 = await words(d2, 6);
    const s2 = await sticker(d2, "kitchen", w2.es);
    await s2.start();
    let missed = false;
    const order2 = await run(s2, 200, (name) => (name === "palabra 3" && !missed ? ((missed = true), 1) : 3));
    expect(order2.slice(6)).toEqual(["palabra 0'", "palabra 1'", "palabra 2'", "palabra 3", "palabra 4'", "palabra 5'", "palabra 3'"]);
  });

  it("today's cards gathered up again leave the crosswise ones as they are answered", async () => {
    const d = await Device.open();
    const w = await words(d, 3);
    const s = await sticker(d, "kitchen", w.es);
    await s.start();
    await run(s);
    const today = s.crossed();
    expect(today).toHaveLength(3);
    s.againThese(today);
    expect(s.crossed()).toEqual([]);
    await run(s);
    expect(new Set(s.crossed())).toEqual(new Set(today));
  });

  it("a word on top of one pile is not on top of another", async () => {
    const d = await Device.open();
    const w = await words(d, 3);
    const es = new StudySession(d.store, "es");
    await es.prepare();
    const top = d.store.col.cards.get(es.next()!.pick.card)!.note_id;
    const s = await sticker(d, "kitchen", w.es);
    await s.prepare();
    expect(d.store.col.cards.get(s.next()!.pick.card)!.note_id).not.toBe(top);
    // When it is the only word left, it comes up anyway.
    const only = await sticker(d, "one", [top]);
    await only.prepare();
    expect(d.store.col.cards.get(only.next()!.pick.card)!.note_id).toBe(top);
  });

});
