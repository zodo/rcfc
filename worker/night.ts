// The nightly job (production cron, wrangler.jsonc triggers): what's left of
// the day's free Workers AI neurons draws the pictures words lack, and writes
// their notes in both languages, before the UTC day ends. Imported words come
// with neither; the app otherwise makes them only for the next cards of a pile.
//
// Pictures are attached as the app attaches them (`asset_attached`, device
// "night"), so the app picks them up with its next sync; notes go into the
// shared R2 cache (worker/summary.ts), where the app's own ask finds them.
// Pictures are shared between people (worker/pictures.ts): a word someone
// already has costs nothing. Accounts take turns, a word each.
import { Collection, EventFactory, type Note } from "../src/domain/collection";
import type { AppEvent, AssetAttached } from "../src/domain/events";
import { budgetDay, NEURONS_PER_PICTURE, type PictureRequest } from "../src/domain/pictures";
import { summaryRequestOk, type SummaryRequest } from "../src/domain/summary";
import { monotonicClock } from "../src/domain/wordbook";
import { makePicture, reserve, type AiRunner, type PictureEnv } from "./pictures";
import { makeSummary } from "./summary";
import { appendEvents, isClosed, loadEvents, type WireEvent } from "./sync";

/** Workers AI's free allocation per day; the job spends only what's left of it. */
export const FREE_NEURONS = 10_000;
/** Kept back for the people still studying before the day ends. */
const MARGIN = 500;
/** At most this many words per account a night. */
const PER_ACCOUNT = 60;
/** Accounts that synced within this many days. */
const ACTIVE_DAYS = 30;
/** Stop well inside a cron's 15 minutes. */
const MAX_MS = 10 * 60_000;

const DEVICE = "night";

export interface NightReport {
  accounts: number;
  pictures: number;
  none: number;
  notes: number;
  failed: number;
  stopped: "done" | "budget" | "time";
}

/** A note's picture request, as the app's picture queue makes it (src/pictures.ts). */
function pictureRequest(n: Note): PictureRequest {
  return { word: n.fields.front, translation: n.fields.back, example: n.fields.example || undefined, details: n.fields.picture_details?.trim() || undefined };
}

/** Words that lack a picture and weren't refused one, oldest first. */
function needPicture(col: Collection): Note[] {
  return col.liveNotes().filter((n) => !n.picture && !n.noPicture && n.fields.front?.trim() && n.fields.back?.trim());
}

export async function night(ai: AiRunner, env: PictureEnv, o: { cap?: number; maxMs?: number; perAccount?: number } = {}): Promise<NightReport> {
  const now = env.now ?? Date.now;
  const start = now();
  const day = budgetDay(start);
  const cap = Math.min(o.cap ?? FREE_NEURONS - MARGIN, env.budget ?? Infinity);
  const out: NightReport = { accounts: 0, pictures: 0, none: 0, notes: 0, failed: 0, stopped: "done" };
  const since = start - ACTIVE_DAYS * 86_400_000;
  const { results } = await env.DB.prepare("SELECT user_code FROM events GROUP BY user_code HAVING max(ts) > ?").bind(since).all<{ user_code: string }>();
  type Account = { code: string; col: Collection; f: EventFactory; pics: Note[]; notes: Note[] };
  const accounts: Account[] = [];
  for (const { user_code: code } of results) {
    if (await isClosed(env.DB, code)) continue;
    const col = new Collection();
    for (const e of await loadEvents(env.DB, code)) col.apply(e as AppEvent);
    const limit = o.perAccount ?? PER_ACCOUNT;
    accounts.push({ code, col, f: new EventFactory(DEVICE, monotonicClock(now)), pics: needPicture(col).slice(0, limit), notes: col.liveNotes().slice(0, limit) });
  }
  out.accounts = accounts.length;
  const late = () => now() - start > (o.maxMs ?? MAX_MS);

  // Pictures first, a word per account in turn.
  for (let more = true; more; ) {
    more = false;
    for (const a of accounts) {
      const n = a.pics.shift();
      if (!n) continue;
      more = true;
      if (late()) return { ...out, stopped: "time" };
      if (!(await reserve(env.DB, day, NEURONS_PER_PICTURE, cap))) return { ...out, stopped: "budget" };
      try {
        const d = await makePicture(ai, pictureRequest(n), env, day);
        const e = "none" in d ? a.f.make<AssetAttached>("asset_attached", { note_id: n.id, kind: "image", r2_key: null }) : a.f.make<AssetAttached>("asset_attached", { note_id: n.id, kind: "image", r2_key: d.key, sense: d.sense, scene: d.scene, ...(n.fields.picture_details ? { details: n.fields.picture_details } : {}) });
        await appendEvents(env.DB, a.code, [e as unknown as WireEvent]);
        if ("none" in d) out.none++;
        else out.pictures++;
      } catch {
        out.failed++;
      }
    }
  }
  // Then notes, in the studied language and in the known one.
  for (let more = true; more; ) {
    more = false;
    for (const a of accounts) {
      const n = a.notes.shift();
      if (!n) continue;
      more = true;
      const { from, to } = n.lang_pair;
      for (const lang of new Set([from, to])) {
        if (late()) return { ...out, stopped: "time" };
        const r: SummaryRequest = { from, to, in: lang, word: n.fields.front, translation: n.fields.back };
        if (!summaryRequestOk(r)) continue; // a sentence card has no word notes
        const res = await makeSummary(ai, r, env, cap).catch(() => "failed" as const);
        if (res === "limit") return { ...out, stopped: "budget" };
        if (res === "made") out.notes++;
        if (res === "failed") out.failed++;
      }
    }
  }
  return out;
}
