// Saving the sync code: on one phone the code is the only way back to the
// words on the server (a lost phone, storage cleared). Once, on the third study
// day's finish, a slip lies over "Back to the table" asking to save it
// somewhere else (study.ts); Settings says whether it was (sync.ts).
import type { Store } from "./store";
import type { Review } from "./domain/events";
import { studyDay } from "./domain/rows";
import { formatSyncCode, pairingLink } from "./domain/sync";
import { syncOn } from "./online";
import { t } from "./i18n/i18n";

const MONTH = 30 * 86_400_000;
export const CODE_DAYS = 3;
export const CODE_WORDS = 30;

/** The phones on the account (the connector's writes aren't one) and the days studied, from the reviews. */
export function codeHolders(reviews: readonly Review[]): { phones: number; days: number } {
  const phones = new Set<string>();
  const days = new Set<number>();
  for (const r of reviews) {
    if (r.device_id === "claude") continue;
    phones.add(r.device_id);
    days.add(studyDay(r.ts, r.payload.tz_offset_min, 4));
  }
  return { phones: phones.size, days: days.size };
}

export type CodeState = { saved?: number; phones: number };

export async function codeState(store: Store): Promise<CodeState> {
  return { saved: await store.getMeta<number>("code_saved_at"), phones: codeHolders(store.col.reviews).phones };
}

/**
 * The slip is due: syncing (else no server copy to come back to), synced at
 * least once, only this phone, 3 days studied and 30 words, not saved, and not
 * put off in the last month.
 */
export async function codeDue(store: Store, now = Date.now()): Promise<{ days: number } | null> {
  if (!syncOn() || !(await store.getMeta<number>("sync_last_ok"))) return null;
  if (store.col.liveNotes().length < CODE_WORDS) return null;
  if (await store.getMeta<number>("code_saved_at")) return null;
  const asked = await store.getMeta<number>("code_asked_at");
  if (asked && now - asked < MONTH) return null;
  const { phones, days } = codeHolders(store.col.reviews);
  return phones <= 1 && days >= CODE_DAYS ? { days } : null;
}

export function putOff(store: Store): Promise<void> {
  return store.setMeta("code_asked_at", Date.now());
}

/**
 * Shares the pairing link and the code (the share sheet: Notes, a password
 * manager, a message to yourself), else copies them. Call it in the tap itself
 * (Web Share needs the user's gesture). Resolves null when nothing was done.
 */
export async function shareCode(store: Store, code: string): Promise<"shared" | "copied" | null> {
  const text = t("My rcfc words. Open this link on a new phone or computer to get them back: {link}\nCode: {code}\nKeep it private: it opens all your words.", {
    link: pairingLink(location.origin, code),
    code: formatSyncCode(code),
  });
  const how = typeof navigator.share === "function" ? "shared" : "copied";
  try {
    if (how === "shared") await navigator.share({ text });
    else await navigator.clipboard.writeText(text);
  } catch {
    return null; // closed without sharing, or no clipboard
  }
  await store.setMeta("code_saved_at", Date.now());
  return how;
}
