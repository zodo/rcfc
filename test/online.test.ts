// Settings → Online (src/online.ts): below Sync & backup nothing is synced, and
// deleting the server copy closes the code for every phone using it.
import { afterEach, describe, expect, it } from "bun:test";
import { resetOnline, setOnline } from "../src/online";
import { Clock, Device, Server } from "./support/harness";

afterEach(resetOnline);

describe("how much goes online", () => {
  it("below Sync & backup nothing is pushed; up again copies what was made meanwhile", async () => {
    const server = new Server();
    const a = await Device.open(new Clock(), server);
    await a.deck(2);
    await a.sync.now();
    const before = server.count(a.sync.code);
    await setOnline(a.store, "helpers");
    await a.deck(1, "German");
    await a.sync.now();
    expect(server.count(a.sync.code)).toBe(before);
    expect(await a.store.getMeta<number>("unsynced_since")).toBeGreaterThan(0);
    await setOnline(a.store, "sync");
    await a.sync.now();
    expect(server.count(a.sync.code)).toBe((await a.store.allEvents()).length);
    expect(await a.store.getMeta("unsynced_since")).toBeUndefined();
  });

  it("deleting the server copy closes the code: another phone keeps its words and is told; moving up starts a new account", async () => {
    const server = new Server();
    const clock = new Clock();
    const a = await Device.open(clock, server);
    const b = await Device.open(clock, server);
    await a.deck(3);
    await a.sync.now();
    await b.sync.join(a.sync.code);
    const old = a.sync.code;

    await setOnline(a.store, "helpers"); // first, as Settings does
    await a.sync.deleteServerCopy();
    expect(server.count(old)).toBe(0);
    expect(a.sync.code).not.toBe(old);
    expect(server.count(a.sync.code)).toBe(0); // nothing copied up below Sync

    await setOnline(a.store, "sync"); // the level is per phone; b is still at Sync
    let closed = 0;
    b.sync.onClosed = () => void closed++;
    await b.deck(1, "German");
    await b.sync.now();
    expect(closed).toBe(1);
    expect(server.count(old)).toBe(0); // its new word didn't fill the deleted account again
    expect(b.store.col.liveNotes()).toHaveLength(4);

    await a.sync.now(); // a at Sync again: everything to its fresh code
    expect(server.count(a.sync.code)).toBe((await a.store.allEvents()).length);
  });
});
