// Client sync loop (docs/design.md, "Sync"): push the outbox, then pull pages
// after the stored cursor. Runs on start, on reconnect, when the app comes back
// to the foreground, every 30 s while visible, and shortly after local writes.
import { apiFetch } from "./api";
import type { AppEvent } from "./domain/events";
import { newSyncCode, PUSH_MAX } from "./domain/sync";
import { syncOn } from "./online";
import type { Store } from "./store";

const INTERVAL_MS = 30_000;
const AFTER_WRITE_MS = 2_000;

export type SyncState = "idle" | "syncing" | "offline" | "error";

export interface SyncStatus {
  state: SyncState;
  /** ms epoch of the last complete push + pull. */
  lastOk?: number;
  error?: string;
  /** Syncs failed in a row, and since when (ms epoch); cleared by one that goes through. */
  fails?: number;
  failingSince?: number;
}

/**
 * The server can't be reached for now: no internet, or a network that blocks it (Spanish
 * ISPs block Cloudflare's addresses during football matches, with internet still on, so
 * `navigator.onLine` says nothing there). Two failed syncs in a row, so a blip shows nothing.
 */
export function cantReach(st: SyncStatus): boolean {
  return (st.fails ?? 0) >= 2 || (st.fails !== undefined && typeof navigator !== "undefined" && navigator.onLine === false);
}

/** Fired on window whenever the sync status changes (the tab bar's dot listens). */
export const SYNC_STATUS_EVENT = "rcfc-sync-status";

export class Sync {
  status: SyncStatus = { state: "idle" };
  /** New events arrived from other devices (re-render the screen). */
  onPulled: () => void = () => {};
  /** A push and pull went through: this device has what the account has. */
  onSynced: () => void = () => {};
  /** Pulled events need a full RWKV replay; the app should reload when convenient. */
  onReplay: () => void = () => {};
  onStatus: (s: SyncStatus) => void = () => {};
  /** The server copy was deleted from another phone (410): this phone stops syncing; the app decides what to show. */
  onClosed: () => void = () => {};
  /** How requests reach the API; tests route them straight to the Worker handler. */
  fetch: (url: string, init: RequestInit) => Promise<Response> = apiFetch;

  private running: Promise<void> | null = null;
  private again = false;
  private switching: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  private constructor(
    private store: Store,
    public code: string,
  ) {}

  static async open(store: Store): Promise<Sync> {
    let code = await store.getMeta<string>("sync_code");
    if (!code) {
      code = newSyncCode();
      await store.setMeta("sync_code", code);
    }
    const s = new Sync(store, code);
    s.status.lastOk = await store.getMeta<number>("sync_last_ok");
    return s;
  }

  start(): void {
    this.store.onLocalWrite = () => {
      clearTimeout(this.timer);
      this.timer = setTimeout(() => void this.now(), AFTER_WRITE_MS);
    };
    window.addEventListener("online", () => void this.now());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") void this.now();
    });
    setInterval(() => {
      if (document.visibilityState === "visible") void this.now();
    }, INTERVAL_MS);
    void this.now();
  }

  /** Sync now; concurrent calls coalesce into one extra run. */
  now(): Promise<void> {
    if (this.switching) return this.switching.then(() => this.now());
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.once();
      } while (this.again);
    })().finally(() => (this.running = null));
    return this.running;
  }

  /**
   * Switch this device to another account (pairing). Local events are pushed
   * to it, and everything already there is pulled.
   */
  async join(code: string): Promise<void> {
    // No sync may run mid-switch: one pushing before markAllLocal would move the
    // push cursor past the pulled events, and they'd never reach the new account.
    const switching = (async () => {
      while (this.running) await this.running;
      await this.store.markAllLocal();
      await this.store.setMeta("sync_pushed", 0);
      await this.store.setMeta("sync_cursor", 0);
      await this.store.setMeta("sync_code", code);
      this.code = code;
    })();
    this.switching = switching;
    try {
      await switching;
    } finally {
      this.switching = null;
    }
    await this.now();
  }

  private setStatus(s: Partial<SyncStatus>) {
    this.status = { ...this.status, ...s };
    this.onStatus(this.status);
    if (typeof window !== "undefined") window.dispatchEvent(new Event(SYNC_STATUS_EVENT));
  }
  private failed(s: Partial<SyncStatus>) {
    this.setStatus({ ...s, fails: (this.status.fails ?? 0) + 1, failingSince: this.status.failingSince ?? Date.now() });
  }

  /**
   * Delete this account's copy on the server, for every phone using its code
   * (Settings → Online, moving down). This phone then gets a fresh code, so moving
   * up again later copies everything to a new account. Throws when it can't be reached.
   */
  async deleteServerCopy(): Promise<void> {
    await this.request("delete", { method: "POST", body: "{}" });
    await this.join(newSyncCode());
  }

  private async once(): Promise<void> {
    if (!syncOn()) return this.setStatus({ state: "idle", fails: undefined, failingSince: undefined });
    if (navigator.onLine === false) return this.failed({ state: "offline" });
    this.setStatus({ state: "syncing", error: undefined });
    try {
      await this.push();
      const { added, replay } = await this.pull();
      const lastOk = Date.now();
      await this.store.setMeta("sync_last_ok", lastOk);
      this.setStatus({ state: "idle", lastOk, fails: undefined, failingSince: undefined });
      if (replay) this.onReplay();
      else if (added) this.onPulled();
      this.onSynced();
    } catch (e) {
      if (e instanceof Closed) {
        this.setStatus({ state: "idle", fails: undefined, failingSince: undefined });
        return this.onClosed();
      }
      const offline = e instanceof TypeError; // fetch network failure
      this.failed({ state: offline ? "offline" : "error", error: offline ? undefined : e instanceof Error ? e.message : String(e) });
    }
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await this.fetch(`/api/sync/${path}`, { ...init, headers: { ...init.headers, "x-user-code": this.code, "content-type": "application/json" } });
    if (res.status === 410) throw new Closed();
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: string } | null;
      throw new Error(body?.error ?? `HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  }

  private async push(): Promise<void> {
    let after = (await this.store.getMeta<number>("sync_pushed")) ?? 0;
    for (;;) {
      const { events, upTo } = await this.store.outbox(after, PUSH_MAX);
      if (upTo === after) return;
      if (events.length) await this.request("push", { method: "POST", body: JSON.stringify({ events }) });
      after = upTo;
      await this.store.setMeta("sync_pushed", after);
    }
  }

  private async pull(): Promise<{ added: number; replay: boolean }> {
    let cursor = (await this.store.getMeta<number>("sync_cursor")) ?? 0;
    let added = 0;
    let replay = false;
    for (;;) {
      const page = await this.request<{ events: AppEvent[]; next: number; more: boolean }>(`pull?after=${cursor}`);
      const r = await this.store.ingest(page.events);
      added += r.added;
      replay ||= r.replay;
      cursor = page.next;
      await this.store.setMeta("sync_cursor", cursor);
      if (!page.more) return { added, replay };
    }
  }
}

/** The account's server copy was deleted (410). */
class Closed extends Error {}
