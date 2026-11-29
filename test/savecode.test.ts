// Saving the sync code (src/savecode.ts): asked once a phone alone holds 3 days of words.
import { afterEach, describe, expect, it } from "bun:test";
import { resetOnline, setOnline } from "../src/online";
import { codeDue, codeHolders, putOff } from "../src/savecode";
import { Clock, DAY, Device, Server } from "./support/harness";

afterEach(resetOnline);

async function studyDays(d: Device, days: number) {
  const cards = [...d.store.col.cards.values()];
  for (let i = 0; i < days; i++) {
    await d.store.answer(cards[i], 3, 2000, "lang:es");
    d.clock.advance(DAY);
  }
}

describe("save your sync code", () => {
  it("is due on one synced phone with 30 words and 3 study days, until saved or put off", async () => {
    const server = new Server();
    const a = await Device.open(new Clock(), server);
    await a.deck(30);
    await studyDays(a, 2);
    await a.sync.now();
    expect(await codeDue(a.store)).toBeNull(); // 2 days
    await studyDays(a, 1);
    expect(await codeDue(a.store)).toEqual({ days: 3 });

    await putOff(a.store);
    expect(await codeDue(a.store, Date.now() + 10 * DAY)).toBeNull();
    expect(await codeDue(a.store, Date.now() + 31 * DAY)).toEqual({ days: 3 });

    await a.store.setMeta("code_saved_at", Date.now());
    expect(await codeDue(a.store, Date.now() + 31 * DAY)).toBeNull();
  });

  it("not before a sync went through, below Sync, or with fewer than 30 words", async () => {
    const server = new Server();
    const a = await Device.open(new Clock(), server);
    await a.deck(30);
    await studyDays(a, 3);
    expect(await codeDue(a.store)).toBeNull(); // never synced: nothing on the server
    await a.sync.now();
    await setOnline(a.store, "helpers");
    expect(await codeDue(a.store)).toBeNull();

    const b = await Device.open(new Clock(), server);
    await b.deck(29);
    await studyDays(b, 3);
    await b.sync.now();
    expect(await codeDue(b.store)).toBeNull();
  });

  it("a second phone that studied holds the code too; the connector doesn't", async () => {
    const server = new Server();
    const clock = new Clock();
    const a = await Device.open(clock, server);
    await a.deck(30);
    await studyDays(a, 3);
    await a.sync.now();
    const b = await Device.open(clock, server);
    await b.sync.join(a.sync.code);
    expect(await codeDue(a.store)).not.toBeNull(); // joined but never studied: nothing says so here
    await studyDays(b, 1);
    await b.sync.now();
    await a.sync.now();
    expect(codeHolders(a.store.col.reviews).phones).toBe(2);
    expect(await codeDue(a.store)).toBeNull();

    const r = a.store.col.reviews[0];
    expect(codeHolders([r, { ...r, device_id: "claude" }]).phones).toBe(1);
  });
});
