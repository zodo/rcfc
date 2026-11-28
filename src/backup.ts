// The backup file: every event as JSON, saved by the user (Settings, and the
// reminder on Words when nothing else keeps a copy: Settings → Online below Sync).
import type { Store } from "./store";
import { h } from "./ui/h";

export async function downloadBackup(store: Store): Promise<void> {
  const events = await store.allEvents();
  const blob = new Blob([JSON.stringify({ app: "rcfc", version: 1, exported_at: new Date().toISOString(), events })], { type: "application/json" });
  const a = h("a", { href: URL.createObjectURL(blob), download: `rcfc-backup-${new Date().toISOString().slice(0, 10)}.json` });
  document.body.appendChild(a);
  a.click();
  a.remove();
  await store.setMeta("backup_at", Date.now());
}

const MONTH = 30 * 86_400_000;

/**
 * Below Sync & backup nothing outside the phone has the words: once a month
 * without a backup file, Words says so (with Download). Never at Sync.
 */
export async function backupDue(store: Store, now = Date.now()): Promise<boolean> {
  const since = await store.getMeta<number>("unsynced_since");
  if (!since || !store.col.liveNotes().length) return false;
  const last = Math.max(since, (await store.getMeta<number>("backup_at")) ?? 0, (await store.getMeta<number>("backup_asked_at")) ?? 0);
  return now - last >= MONTH;
}
