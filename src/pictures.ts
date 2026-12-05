// Card pictures on the client: a persistent queue of pictures to draw, run
// against POST /api/pictures while online, and a local copy of every picture
// for offline study (IndexedDB, via Store).
//
// When pictures are queued:
// - a typed word: right after it is added (the add screen shows it arriving);
// - any other word without one (imports, words from other devices): the first
//   time it is shown in study, so pictures fill in gradually as you practice;
// - a redraw on a card that already exists is the card editor's (sketcher/adopt);
//   jobs marked force (older versions' redraws) are still drawn.
// A word whose picture the user removed, or that no picture can show (the server
// answers none: of, however), is never drawn automatically.
import { apiFetch } from "./api";
import type { DraftPicture } from "./domain/cards";
import type { AssetAttached } from "./domain/events";
import type { EntityId } from "./domain/ids";
import { flattenPaper, sheetCrop } from "./domain/paper";
import { takeLines, type PictureLine } from "./domain/pictures";
import type { PicBlob, PicJob, Store } from "./store";
import { helpersOn, ONLINE_EVENT } from "./online";

export type PicState = "queued" | "drawing" | "waiting" | "failed";

const MAX_TRIES = 5;
const JPEG_QUALITY = 0.82;
/** Bump when downloaded pictures should be processed again. */
export const BLOB_VERSION = 3;

export interface Prepared {
  data: ArrayBuffer;
  type: string;
  flat: boolean;
}

export interface PictureView {
  url: string;
  /** White paper background: blend into the card instead of framing it. */
  flat: boolean;
  /** Dark mode: already on its dimmed sheet of cream paper, cut out, on a transparent frame of the picture's size. */
  sheet?: SheetBox;
}

/** Where the sheet lies in its frame, in % of the frame's width / height (for the shadow it casts while brought in). */
export interface SheetBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** What a picture shows, known before the picture comes: the meaning, then the scene as it is written. */
export interface SceneText {
  sense?: string;
  scene?: string;
}

/** What the card editor asks to be drawn: its words as typed, and the user's details. */
export interface SketchRequest {
  word: string;
  translation: string;
  example?: string;
  details?: string;
  /** The user asked for a picture ("draw one"): the server never answers none. */
  always?: boolean;
  /** Called as the meaning and the scene arrive, before the picture. */
  onText?: (t: SceneText) => void;
}

/** `none`: no picture can show this word (of, however); the card gets none, as if removed. */
type Drawn = { ok: true; key: string; sense: string; scene: string } | { ok: false; reason: "offline" | "limit" | "failed" | "none" };

/** A drawing for the editor: the picture (stored on the device), or why there is none. `stale`: a newer drawing replaced it. */
export type SketchResult = { ok: true; picture: DraftPicture } | { ok: false; reason: "off" | "offline" | "limit" | "failed" | "none" | "stale"; until?: number };

export interface Sketcher {
  draw(r: SketchRequest): Promise<SketchResult>;
  /** Ignore whatever is drawing now (the words changed, or the card was abandoned). */
  cancel(): void;
}

/** Cards per pile whose pictures are drawn ahead, so they are there when the card comes up (offline too). */
export const AHEAD = 10;

/** Which job is drawn first: redraws, then pictures needed now, then ones drawn ahead. */
function rank(j: PicJob): number {
  return j.force ? 2 : j.ahead ? 0 : 1;
}

export class Pictures {
  /** How requests reach the API; tests route them to the Worker handler. */
  fetch: (url: string, init?: RequestInit) => Promise<Response> = apiFetch;
  /** Process downloaded pictures before storing (browser: white paper, smaller JPEG). */
  prepare: (data: ArrayBuffer, type: string) => Promise<Prepared> = browserPrepare;
  now: () => number = Date.now;

  private jobs = new Map<EntityId, PicJob>();
  private states = new Map<EntityId, PicState>();
  private listeners = new Set<(noteId: EntityId) => void>();
  private urls = new Map<string, PictureView>();
  private texts = new Map<EntityId, SceneText>();
  private haveBlobs: Set<string> | null = null;
  private running: Promise<void> | null = null;
  private again = false;
  private prefetching: Promise<void> | null = null;
  /** The server's daily limit was hit: no requests before this (ms epoch). */
  pausedUntil = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;

  private constructor(
    private store: Store,
    private code: () => string,
  ) {}

  static async open(store: Store, code: () => string): Promise<Pictures> {
    const p = new Pictures(store, code);
    for (const j of await store.picJobs()) {
      p.jobs.set(j.note_id, j);
      p.states.set(j.note_id, "queued");
    }
    return p;
  }

  /** Start background work: drawing queued pictures and downloading missing ones. */
  start(): void {
    for (const ev of ["online", ONLINE_EVENT])
      window.addEventListener(ev, () => {
        this.kick();
        void this.prefetch();
      });
    this.kick();
    void this.prefetch();
  }

  /** Stop the retry timer (tests). */
  stop(): void {
    clearTimeout(this.timer);
  }

  /** Called with a note id whenever its picture or picture state changes. Returns an unsubscribe. */
  subscribe(f: (noteId: EntityId) => void): () => void {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  }

  private emit(noteId: EntityId) {
    for (const f of this.listeners) f(noteId);
  }

  private setState(noteId: EntityId, s: PicState | undefined) {
    if (s) this.states.set(noteId, s);
    else this.states.delete(noteId);
    this.emit(noteId);
  }

  state(noteId: EntityId): PicState | undefined {
    return this.states.get(noteId);
  }

  /** While the queue draws a note's picture: its meaning and scene so far. */
  text(noteId: EntityId): SceneText | undefined {
    return this.texts.get(noteId);
  }

  /**
   * One picture from POST /api/pictures, streamed: `onText` gets the meaning
   * and the scene as they arrive. An older server's whole JSON answer works too.
   */
  private async request(body: Record<string, unknown>, onText?: (t: SceneText) => void): Promise<Drawn> {
    let res: Response;
    try {
      res = await this.fetch("/api/pictures", {
        method: "POST",
        headers: { "content-type": "application/json", "x-user-code": this.code() },
        body: JSON.stringify({ ...body, stream: true }),
      });
    } catch {
      return { ok: false, reason: "offline" };
    }
    if (res.status === 429) {
      const b = (await res.json().catch(() => ({}))) as { retry_after?: number };
      this.pausedUntil = this.now() + (b.retry_after ?? 3600) * 1000;
      return { ok: false, reason: "limit" };
    }
    if (!res.ok || !res.body) return { ok: false, reason: "failed" };
    if (!(res.headers.get("content-type") ?? "").includes("ndjson")) {
      const j = (await res.json().catch(() => null)) as { key?: string; sense?: string; scene?: string; none?: boolean } | null;
      if (j?.none) return { ok: false, reason: "none" };
      return j?.key ? { ok: true, key: j.key, sense: j.sense ?? "", scene: j.scene ?? "" } : { ok: false, reason: "failed" };
    }
    const text: SceneText = {};
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (value) buf += dec.decode(value, { stream: !done });
        const { lines, rest } = takeLines(done ? buf + "\n" : buf);
        buf = rest;
        for (const line of lines) {
          let l: PictureLine;
          try {
            l = JSON.parse(line) as PictureLine;
          } catch {
            continue;
          }
          if ("error" in l) return { ok: false, reason: "failed" };
          if ("none" in l) return { ok: false, reason: "none" };
          if ("key" in l) return { ok: true, key: l.key, sense: l.sense, scene: l.scene };
          if ("sense" in l) text.sense = l.sense;
          else text.scene = l.scene;
          onText?.({ ...text });
        }
        if (done) return { ok: false, reason: "failed" }; // cut off before the picture
      }
    } catch {
      return { ok: false, reason: "offline" };
    }
  }

  /**
   * Queue a picture for a note that has none (no-op if it has one or was
   * removed). `ahead`: for a card coming up, drawn after pictures needed now;
   * needed now, a job queued ahead moves up.
   */
  async ensure(noteId: EntityId, ahead = false): Promise<void> {
    const n = this.store.col.liveNote(noteId);
    if (!n || n.picture || n.noPicture) return;
    const queued = this.jobs.get(noteId);
    if (queued) {
      if (queued.ahead && !ahead) {
        queued.ahead = false;
        await this.store.putPicJob(queued);
        this.kick();
      }
      return;
    }
    await this.enqueue({ note_id: noteId, tries: 0, not_before: 0, created: this.now(), ...(ahead ? { ahead } : {}) });
  }

  /** Queue pictures for cards coming up next (src/session.ts upcoming), in that order. */
  async ahead(cardIds: Iterable<EntityId>): Promise<void> {
    for (const id of cardIds) {
      const c = this.store.col.cards.get(id);
      if (c) await this.ensure(c.note_id, true);
    }
  }

  /**
   * Drawing for a card that is still being filled in (the card editor). Each
   * card gets its own sketcher; a new drawing on it supersedes the one before.
   */
  sketcher(): Sketcher {
    let gen = 0;
    return {
      draw: (r) => {
        const mine = ++gen;
        const onText = r.onText;
        return this.sketch({ ...r, onText: onText && ((t) => mine === gen && onText(t)) }).then((res) => (mine === gen ? res : { ok: false, reason: "stale" }));
      },
      cancel: () => void gen++,
    };
  }

  private async sketch(r: SketchRequest): Promise<SketchResult> {
    if (!helpersOn()) return { ok: false, reason: "off" };
    if (this.pausedUntil > this.now()) return { ok: false, reason: "limit", until: this.pausedUntil };
    if (typeof navigator !== "undefined" && navigator.onLine === false) return { ok: false, reason: "offline" };
    const d = await this.request({ word: r.word, translation: r.translation, example: r.example || undefined, details: r.details?.trim() || undefined, always: r.always || undefined }, r.onText);
    if (!d.ok) return d.reason === "limit" ? { ok: false, reason: "limit", until: this.pausedUntil } : d;
    const { key, sense, scene } = d;
    try {
      await this.download(key); // on the device before it is shown, so it works offline
    } catch {
      return { ok: false, reason: "failed" };
    }
    return { ok: true, picture: { key, sense, scene, details: r.details?.trim() || undefined } };
  }

  /**
   * A card was saved while its picture was still drawing: when the drawing
   * arrives it becomes the card's picture, if the card's picture is still
   * `was` (none on a new card) and wasn't removed. If drawing failed, the
   * queue draws one as usual. Never draws twice.
   */
  async adopt(noteId: EntityId, pending: Promise<SketchResult>, was?: string): Promise<void> {
    this.cancel(noteId);
    this.setState(noteId, "drawing");
    const r = await pending;
    const n = this.store.col.liveNote(noteId);
    if (r.ok && n && !n.noPicture && n.picture?.key === was) {
      await this.store.append([this.store.factory.make<AssetAttached>("asset_attached", { note_id: noteId, kind: "image", r2_key: r.picture.key, sense: r.picture.sense, details: r.picture.details, scene: r.picture.scene })]);
    }
    // Nothing to draw for this word: none, as if removed, so it isn't asked for again.
    if (!r.ok && r.reason === "none" && n && !n.picture && !n.noPicture && was === undefined) {
      await this.store.append([this.store.factory.make<AssetAttached>("asset_attached", { note_id: noteId, kind: "image", r2_key: null })]);
    }
    this.setState(noteId, undefined); // after the picture is attached, so listeners see it
    if (!r.ok && n && !n.picture && !n.noPicture && was === undefined) await this.ensure(noteId);
  }

  /** The card's picture was decided elsewhere (the editor): drop any queued drawing, so it can't overwrite it. */
  cancel(noteId: EntityId): void {
    if (!this.jobs.has(noteId)) return;
    this.jobs.delete(noteId);
    void this.store.deletePicJob(noteId);
    this.setState(noteId, undefined);
  }

  private async enqueue(j: PicJob) {
    this.jobs.set(j.note_id, j);
    await this.store.putPicJob(j);
    this.setState(j.note_id, this.pausedUntil > this.now() ? "waiting" : "queued");
    this.kick();
  }

  /** Process the queue now; concurrent calls coalesce. Resolves when the queue is idle. */
  kick(): Promise<void> {
    this.again = true;
    // Checking for another round and stopping happen in one step, so a kick near the end is never lost.
    this.running ??= (async () => {
      try {
        while (this.again) {
          this.again = false;
          await this.runQueue();
        }
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  private nextJob(): PicJob | undefined {
    const now = this.now();
    let best: PicJob | undefined;
    for (const j of this.jobs.values()) {
      if (j.not_before > now || this.states.get(j.note_id) === "failed") continue;
      // Pictures the user is waiting for (redraws, then typed or shown words) go first, cards coming up last; else oldest first.
      if (!best || rank(j) > rank(best) || (rank(j) === rank(best) && j.created < best.created)) best = j;
    }
    return best;
  }

  private async runQueue(): Promise<void> {
    clearTimeout(this.timer);
    for (;;) {
      if (!helpersOn()) return; // kept queued: drawn once they're on again
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      if (this.pausedUntil > this.now()) return this.retryAt(this.pausedUntil);
      const j = this.nextJob();
      if (!j) {
        const later = [...this.jobs.values()].filter((x) => this.states.get(x.note_id) !== "failed").map((x) => x.not_before);
        if (later.length) this.retryAt(Math.min(...later));
        return;
      }
      const n = this.store.col.liveNote(j.note_id);
      if (!n || (!j.force && (n.picture || n.noPicture))) {
        await this.finish(j.note_id);
        continue;
      }
      this.setState(j.note_id, "drawing");
      const d = await this.request({ word: n.fields.front, translation: n.fields.back, example: n.fields.example, sense: j.sense, details: j.details ?? n.fields.picture_details, always: j.force || undefined }, (t) => {
        this.texts.set(j.note_id, t);
        this.emit(j.note_id);
      });
      this.texts.delete(j.note_id);
      if (!d.ok && d.reason === "offline") {
        this.setState(j.note_id, "queued"); // offline: retried on reconnect
        return this.retryAt(this.now() + 60_000);
      }
      if (!d.ok && d.reason === "none") {
        // No picture can show this word: none, as if removed, so it isn't queued again.
        if (this.jobs.get(j.note_id) === j && this.store.col.liveNote(j.note_id)) {
          await this.store.append([this.store.factory.make<AssetAttached>("asset_attached", { note_id: j.note_id, kind: "image", r2_key: null })]);
        }
        await this.finish(j.note_id);
        continue;
      }
      if (!d.ok && d.reason === "limit") {
        for (const id of this.jobs.keys()) this.setState(id, "waiting");
        continue;
      }
      if (!d.ok) {
        j.tries++;
        j.not_before = this.now() + 60_000 * 2 ** j.tries;
        await this.store.putPicJob(j);
        this.setState(j.note_id, j.tries >= MAX_TRIES ? "failed" : "queued");
        continue;
      }
      const { key, sense, scene } = d;
      // Keep the picture for offline use before it appears anywhere.
      await this.download(key).catch(() => {});
      // Edited away while drawing: drop the result.
      if (this.jobs.get(j.note_id) !== j) continue;
      if (this.store.col.liveNote(j.note_id)) {
        await this.store.append([this.store.factory.make<AssetAttached>("asset_attached", { note_id: j.note_id, kind: "image", r2_key: key, sense, details: j.details ?? n.fields.picture_details, scene })]);
      }
      await this.finish(j.note_id);
    }
  }

  private async finish(noteId: EntityId) {
    this.jobs.delete(noteId);
    await this.store.deletePicJob(noteId);
    this.setState(noteId, undefined);
  }

  private retryAt(t: number) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.kick(), Math.max(1000, Math.min(t - this.now(), 6 * 3600_000)));
  }

  /** Give a failed picture another go. */
  async retry(noteId: EntityId): Promise<void> {
    const j = this.jobs.get(noteId);
    if (!j) return;
    j.tries = 0;
    j.not_before = 0;
    await this.store.putPicJob(j);
    this.setState(noteId, "queued");
    this.kick();
  }

  private current(b: PicBlob | undefined): b is PicBlob {
    return !!b && b.v === BLOB_VERSION;
  }

  private async download(key: string): Promise<void> {
    if (this.haveBlobs?.has(key) || this.current(await this.store.getPicBlob(key))) return;
    if (!helpersOn()) throw new Error("pictures are off");
    const res = await this.fetch(`/api/media/${key}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const type = res.headers.get("content-type") ?? "image/jpeg";
    const ready = await this.prepare(await res.arrayBuffer(), type);
    await this.store.putPicBlob({ key, ...ready, v: BLOB_VERSION });
    this.haveBlobs?.add(key);
  }

  /** Download every picture not stored yet (pictures drawn on other devices, a fresh install). */
  prefetch(): Promise<void> {
    if (this.prefetching) return this.prefetching;
    this.prefetching = (async () => {
      this.haveBlobs ??= await this.store.picBlobKeys(BLOB_VERSION);
      for (const n of this.store.col.liveNotes()) {
        const key = n.picture?.key;
        if (!key || this.haveBlobs.has(key)) continue;
        if (typeof navigator !== "undefined" && navigator.onLine === false) return;
        try {
          await this.download(key);
        } catch {
          return; // offline or server trouble: next time
        }
      }
    })().finally(() => (this.prefetching = null));
    return this.prefetching;
  }

  /** A stored picture as an object URL, downloading it first if needed; undefined if unavailable. `onPaper`: shown on its own piece of paper, never blended into the card (dark mode always is). */
  async view(key: string, onPaper = false): Promise<PictureView | undefined> {
    const dark = typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: dark)").matches;
    const cached = this.urls.get(dark ? `dark:${key}` : key);
    if (cached) return cached;
    let b = await this.store.getPicBlob(key);
    if (!this.current(b)) {
      try {
        await this.download(key);
      } catch {
        return undefined;
      }
      b = await this.store.getPicBlob(key);
      if (!b) return undefined;
    }
    if (dark) {
      const sheet = await browserSheet(b.data, b.type, !!b.flat);
      if (sheet) {
        const view = { url: URL.createObjectURL(sheet.blob), flat: false, sheet: sheet.box };
        this.urls.set(`dark:${key}`, view);
        return view;
      }
    }
    const view = { url: URL.createObjectURL(new Blob([b.data], { type: b.type })), flat: !!b.flat };
    this.urls.set(key, view);
    return view;
  }
}

/**
 * Dark mode: the picture on a sheet of cream paper (the light theme's cream
 * side) at 80% brightness, cut out with hand-cut edges, on a transparent frame
 * the size of the picture, as a PNG; null if it can't be made. On black card
 * stock a white sheet glared, and taking the white paper out (pieces lifted
 * onto the black card) lost white pieces that met the paper with no line
 * (Dec 2026). A flattened picture's sheet is trimmed to the drawing
 * (`sheetCrop`), which is scaled to fill the frame, with the same margin of
 * paper all round: a tall drawing gets a tall sheet. Kept in memory only.
 */
const SHEET = "#c8c3b6"; // #faf4e4 × 0.8
/** The margin of paper round a trimmed drawing: 14 px on a 300 px wide card picture. */
const SHEET_MARGIN = 14 / 300;
/** The sheet's hand-cut outline, in shares of its width / height (as `.pic.cut img`'s clip-path). */
const CUT: [number, number][] = [
  [0.006, 0.018], [0.22, 0.004], [0.47, 0.014], [0.71, 0], [0.992, 0.012], [1, 0.34], [0.991, 0.68], [0.997, 0.986],
  [0.74, 0.996], [0.51, 0.984], [0.26, 1], [0.004, 0.989], [0.012, 0.66], [0, 0.33],
];
async function browserSheet(data: ArrayBuffer, type: string, flat: boolean): Promise<{ blob: Blob; box: SheetBox } | null> {
  if (typeof createImageBitmap === "undefined" || typeof document === "undefined") return null;
  try {
    const bmp = await createImageBitmap(new Blob([data], { type }));
    const W = bmp.width;
    const H = bmp.height;
    const c = document.createElement("canvas");
    c.width = W;
    c.height = H;
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    let crop = null;
    if (flat) {
      ctx.drawImage(bmp, 0, 0);
      crop = sheetCrop(ctx.getImageData(0, 0, W, H).data, W, H);
      ctx.clearRect(0, 0, W, H);
    }
    // the sheet: the drawing scaled to fill the frame less the margin, centred
    let sx = 0;
    let sy = 0;
    let sw = W;
    let sh = H;
    let draw = () => ctx.drawImage(bmp, 0, 0);
    if (crop) {
      const m = W * SHEET_MARGIN;
      const rw = crop.w + crop.left + crop.right;
      const s = Math.min((W - 2 * m) / rw, (H - 2 * m) / crop.h);
      sw = rw * s + 2 * m;
      sh = crop.h * s + 2 * m;
      sx = (W - sw) / 2;
      sy = (H - sh) / 2;
      const { x, y, w, h, left } = crop;
      draw = () => ctx.drawImage(bmp, x, y, w, h, sx + m + left * s, sy + m, w * s, h * s);
    }
    ctx.beginPath();
    for (const [px, py] of CUT) ctx.lineTo(sx + px * sw, sy + py * sh);
    ctx.closePath();
    ctx.clip();
    ctx.fillStyle = SHEET;
    ctx.fillRect(sx, sy, sw, sh);
    ctx.globalCompositeOperation = "multiply";
    draw();
    bmp.close();
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/png"));
    if (!blob) return null;
    const pct = (v: number, of: number) => Math.round((v / of) * 1000) / 10;
    return { blob, box: { left: pct(sx, W), top: pct(sy, H), right: pct(W - sx - sw, W), bottom: pct(H - sy - sh, H) } };
  } catch {
    return null;
  }
}

/** Whiten the paper background (if the picture has one) and re-encode as a smaller JPEG. */
async function browserPrepare(data: ArrayBuffer, type: string): Promise<Prepared> {
  if (type !== "image/jpeg" || typeof createImageBitmap === "undefined" || typeof document === "undefined") return { data, type, flat: false };
  try {
    const bmp = await createImageBitmap(new Blob([data], { type }));
    const c = document.createElement("canvas");
    c.width = bmp.width;
    c.height = bmp.height;
    const ctx = c.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(bmp, 0, 0);
    bmp.close();
    const img = ctx.getImageData(0, 0, c.width, c.height);
    const flat = flattenPaper(img.data, c.width, c.height);
    if (flat) ctx.putImageData(img, 0, 0);
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/jpeg", JPEG_QUALITY));
    if (!blob) return { data, type, flat: false };
    return { data: await blob.arrayBuffer(), type: "image/jpeg", flat };
  } catch {
    return { data, type, flat: false };
  }
}
