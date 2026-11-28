// How much this phone sends to the server (Settings → Online; design: docs/design.md
// "How much goes online"). Per phone, kept with the words (Store meta, not
// localStorage: cleared site settings mustn't quietly turn sync back on).
//   off      nothing leaves the phone: no pictures, fills, notes or voices made, no sync
//   helpers  "Pictures & voices": those are made from the word they're for; the list stays here
//   sync     "Sync & backup": helpers, and the whole log copied to the server (the default)
import type { Store } from "./store";

export type Online = "off" | "helpers" | "sync";
export const ONLINE_LEVELS: Online[] = ["off", "helpers", "sync"];

/** Fired on window when the level changes. */
export const ONLINE_EVENT = "rcfc-online";

let level: Online = "sync";

export async function loadOnline(store: Store): Promise<Online> {
  const l = await store.getMeta<Online>("online");
  level = l && ONLINE_LEVELS.includes(l) ? l : "sync";
  return level;
}

export function online(): Online {
  return level;
}

/** Pictures, fills, notes and voices may be asked for. */
export function helpersOn(): boolean {
  return level !== "off";
}

/** The log is synced with the server. */
export function syncOn(): boolean {
  return level === "sync";
}

export async function setOnline(store: Store, l: Online): Promise<void> {
  if (l === level) return;
  level = l;
  await store.setMeta("online", l);
  // Since when there is no copy outside this phone (the backup reminder counts from here).
  if (l === "sync") await store.setMeta("unsynced_since", undefined);
  else if (!(await store.getMeta<number>("unsynced_since"))) await store.setMeta("unsynced_since", Date.now());
  if (typeof window !== "undefined") window.dispatchEvent(new Event(ONLINE_EVENT));
}

/** Tests: back to the default. */
export function resetOnline(): void {
  level = "sync";
}
