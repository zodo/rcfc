// The day's pile past its size, and which card comes next (src/domain/piles.ts `plan`, `choose`).
import { describe, expect, it } from "bun:test";
import { usualSuccess } from "../src/domain/piles";
import { StudySession } from "../src/session";
import { Clock, DAY, Device } from "./support/harness";

/** 40 words studied forward, all due 40 days later, predictions spread from 20% to 86% (a pile of 30). */
async function backlog() {
  const clock = new Clock();
  const d = await Device.open(clock);
  await d.store.append([d.store.factory.preset({ ...d.store.preset(), new_per_day: 40 })]);
  await d.deck(40);
  const first = new StudySession(d.store, "es");
  await first.start();
  for (let n = first.next(); n; n = first.next()) {
    const card = d.store.col.cards.get(n.pick.card)!;
    await first.answer(card, 3, 2000);
    await first.refresh(card);
  }
  clock.advance(40 * DAY);
  await d.store.append([d.store.factory.preset({ ...d.store.preset(), new_per_day: 0 })]);
  const due = [...d.store.col.cards.values()].filter((c) => c.reviews > 0);
  due.forEach((c, i) => d.store.preds.set(c.id, 0.2 + (0.66 * i) / (due.length - 1)));
  return { d, clock, due, p: (id: number) => d.store.preds.get(id)! };
}

describe("the day's pile", () => {
  it("past its size, takes from both ends: the middle waits", async () => {
    const { d, p } = await backlog();
    const s = new StudySession(d.store, "es"); // no fresh predictions: the ones set above stand
    await s["deal"](s.view().today, s.view().dueDeal(), false); // what start() deals
    const shown: number[] = [];
    for (let n = s.next(); n; n = s.next()) {
      shown.push(p(n.pick.card));
      const card = d.store.col.cards.get(n.pick.card)!;
      await s.answer(card, 3, 1000);
    }
    expect(shown).toHaveLength(30);
    const sorted = [...shown].sort((a, b) => a - b);
    expect(sorted[0]).toBeCloseTo(0.2); // the hardest got in
    expect(sorted.at(-1)).toBeCloseTo(0.86); // and the easiest
    // The 10 left out are all from the middle.
    expect(sorted.some((q, i) => i > 0 && q - sorted[i - 1] > 0.1)).toBe(true);
  });

  it("starts with the easiest; then the hardest while today goes at least as well as usual, else the easiest", async () => {
    const { d, p } = await backlog();
    const s = new StudySession(d.store, "es");
    const take = async (rating: 1 | 3) => {
      const n = s.next()!;
      await s.answer(d.store.col.cards.get(n.pick.card)!, rating, 1000);
      return p(n.pick.card);
    };
    const firstP = await take(3);
    const left = () => [...d.store.col.cards.values()].filter((c) => c.reviews === 1).map((c) => p(c.id));
    expect(firstP).toBeCloseTo(0.86);
    expect(p(s.next()!.pick.card)).toBeCloseTo(Math.min(...left())); // went well: the hardest
    await take(1); // missed
    expect(p(s.next()!.pick.card)).toBeGreaterThan(0.8); // eases off: the easiest left
  });

  it("new words spread through the due cards", async () => {
    const clock = new Clock();
    const d = await Device.open(clock);
    await d.deck(6);
    const s0 = new StudySession(d.store, "es");
    await s0.start();
    for (let k = 0; k < 6; k++) {
      const n = s0.next()!;
      const card = d.store.col.cards.get(n.pick.card)!;
      await s0.answer(card, 3, 1000);
      await s0.refresh(card);
    }
    clock.advance(30 * DAY);
    await d.deck(4); // 4 new words
    const s = new StudySession(d.store, "es");
    await s.start();
    const kinds: string[] = [];
    for (let n = s.next(); n; n = s.next()) {
      kinds.push(n.pick.kind);
      const card = d.store.col.cards.get(n.pick.card)!;
      await s.answer(card, 3, 1000);
      await s.refresh(card);
    }
    expect(kinds.filter((k) => k === "new")).toHaveLength(4);
    expect(kinds[0]).toBe("due");
    expect(kinds.slice(0, 4)).toContain("new"); // not all at the end
  });

  it("usual success: the user's first answers of the day on studied cards, from 90% with no history", async () => {
    const { d, clock } = await backlog();
    expect(usualSuccess(d.store.col, d.store.clock())).toBeCloseTo(0.9); // the first day's answers were new words
    const cards = [...d.store.col.cards.values()].filter((c) => c.reviews > 0).slice(0, 20);
    for (const [i, c] of cards.entries()) await d.store.answer(c, i < 10 ? 1 : 3, 1000, "lang:es");
    for (const c of cards) await d.store.answer(c, 3, 1000, "lang:es"); // later answers that day don't count
    clock.advance(1000);
    expect(usualSuccess(d.store.col, d.store.clock())).toBeCloseTo((10 + 20 * 0.9) / (20 + 20));
  });
});
