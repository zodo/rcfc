// Taking back an answer just given (study's ↶): StudySession.undo →
// Store.undoAnswer → a `review_undone` event and the engine's undo.
import { describe, expect, it } from "bun:test";
import { StudySession } from "../src/session";
import { Clock, Device, Server } from "./support/harness";

async function sitting(d: Device): Promise<StudySession> {
  const s = new StudySession(d.store, "es");
  await s.start();
  return s;
}

/** Answer the top card. */
async function answerTop(s: StudySession, d: Device, rating: 1 | 3 | 4 = 3) {
  const n = s.next()!;
  s.peek();
  const card = d.store.col.cards.get(n.pick.card)!;
  await s.answer(card, rating, 2000);
  await s.refresh(card);
  return card.id;
}

describe("undo", () => {
  it("takes back the last answer: the card is on top again, as if never answered", async () => {
    const d = await Device.open();
    await d.deck(5);
    const s = await sitting(d);
    await answerTop(s, d);
    const left = s.next()!.left;
    const under = s.peek();
    const id = await answerTop(s, d);
    expect(d.store.col.cards.get(id)!.reviews).toBe(1);
    expect(s.canUndo()).toBe(true);

    expect(await s.undo()).toBe(id);
    expect(s.canUndo()).toBe(false); // only the last one
    expect(await s.undo()).toBeNull();
    const c = d.store.col.cards.get(id)!;
    expect(c.reviews).toBe(0);
    expect(c.last_review_ts).toBeUndefined();
    expect(d.store.col.reviews).toHaveLength(1);
    expect(d.engine.applied).toHaveLength(1);
    expect(s.answered).toBe(1);
    expect(s.sitting).toHaveLength(1);
    const n = s.next()!;
    expect(n.pick.card).toBe(id);
    expect(n.left).toBe(left);
    expect(s.peek()).toBe(under);
  });

  it("an Again taken back leaves nothing under the pile", async () => {
    const d = await Device.open();
    await d.deck(3);
    const s = await sitting(d);
    const id = await answerTop(s, d, 1);
    await s.undo();
    expect(d.store.col.cards.get(id)!.again).toBe(0);
    expect(s.next()!.left).toBe(3);
    expect(s.next()!.pick.card).toBe(id);
  });

  it("the last card of the pile taken back opens it again", async () => {
    const d = await Device.open();
    await d.deck(2);
    const s = await sitting(d);
    await answerTop(s, d); // two new words: two cards today
    const last = await answerTop(s, d);
    expect(s.next()).toBeNull();
    await s.undo();
    expect(s.next()!.pick.card).toBe(last);
    expect(s.next()!.left).toBe(1);
  });

  it("stays taken back after a reload, and the model's checkpoint agrees", async () => {
    const d = await Device.open();
    await d.deck(3);
    const s = await sitting(d);
    await answerTop(s, d);
    const id = await answerTop(s, d);
    await s.undo();
    await d.store.engine.flush();
    const info = await d.reopen();
    expect(info.replayed).toBe(0); // the checkpoint is the model without the answer: nothing to replay
    expect(d.store.col.cards.get(id)!.reviews).toBe(0);
    expect(d.store.col.reviews).toHaveLength(1);
  });

  it("another device never feeds the answer to its model, or replays if it had", async () => {
    const clock = new Clock();
    const server = new Server();
    const a = await Device.open(clock, server);
    const b = await Device.open(clock, server);
    await a.deck(3);
    await a.sync.now();
    await b.sync.join(a.sync.code);
    const s = await sitting(a);
    const kept = await answerTop(s, a);
    await a.sync.now();
    await b.sync.now(); // b's model has the first answer
    const gone = await answerTop(s, a);
    await a.sync.now();
    await b.sync.now(); // and the second
    expect(b.store.col.cards.get(gone)!.reviews).toBe(1);
    await s.undo();
    await a.sync.now();
    await b.sync.now();
    expect(b.store.col.cards.get(gone)!.reviews).toBe(0);
    expect(b.store.stale).toBe(true); // its model saw it: a replay drops it

    // A third device pulling both never feeds it.
    const c = await Device.open(clock, server);
    await c.sync.join(a.sync.code);
    expect(c.store.col.cards.get(gone)!.reviews).toBe(0);
    expect(c.store.col.cards.get(kept)!.reviews).toBe(1);
    expect(c.store.stale).toBe(false);
  });
});
