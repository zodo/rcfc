// App shell shared by the screens (src/screens/): the open store and sync,
// which screen is showing, page chrome, keyboard handling and navigation.
import { launchAway } from "./ui/launch";
import type { EntityId } from "./domain/ids";
import type { Filler } from "./fill";
import type { Pictures } from "./pictures";
import type { Speech } from "./speech";
import type { Summaries } from "./summaries";
import type { Hold } from "./router";
import type { Store } from "./store";
import { cantReach, SYNC_STATUS_EVENT, type Sync } from "./sync";
import { append, clear, h } from "./ui/h";
import { t } from "./i18n/i18n";

export type Tab = "home" | "words" | "settings";
/** "study" covers the full-screen study flow (no tab bar). */
export type ScreenName = Tab | "study";

export interface Screens {
  home(): void | Promise<void>;
  /** A pile: a studied language's ("es"; default: the last one studied) or a sticker's ("label:7"). */
  study(pile?: string): void | Promise<void>;
  /** The Words tab: every word, or the language open there (languages.ts `openLanguage`). */
  words(): void;
  /** Add a word to the last language used (languages.ts `lastLanguage`). */
  add(): void;
  edit(noteId: EntityId): void;
  addLanguage(): void;
  /** Your AI: words added and changed through the user's own chat (yourai.ts), on top of Words. */
  yourAi(): void;
  settings(): void;
}

/** Navigation. Filled in by main.ts, so screens never import each other. */
export const go = {} as Screens;

let holdBack: Hold = () => () => {};
/** Holds of the screen showing, released when another one renders. */
const held = new Set<() => void>();
/**
 * Hold the phone's back gesture while something is open on the screen (a
 * sheet, Select, Edit): back runs `onBack` instead of leaving (src/router.ts).
 * Returns release, for when it is closed by other means.
 */
export const hold: Hold = (onBack) => {
  const release = holdBack(() => {
    held.delete(release);
    onBack();
  });
  held.add(release);
  return () => {
    held.delete(release);
    release();
  };
};
export function setHold(h: Hold): void {
  holdBack = h;
}

let backOne: () => void = () => {};
/** Leave this screen for the one under it in history: Edit opened in study goes back to study, from Words to Words. */
export function back(): void {
  backOne();
}
export function setBack(f: () => void): void {
  backOne = f;
}

export const app = {
  root: document.getElementById("app")!,
  /** Set once at boot, before any screen renders. */
  store: undefined as unknown as Store,
  sync: undefined as unknown as Sync,
  pictures: undefined as unknown as Pictures,
  filler: undefined as unknown as Filler,
  speech: undefined as unknown as Speech,
  summaries: undefined as unknown as Summaries,
  /** What is on screen, so sync knows when it may re-render or reload. */
  current: "home" as ScreenName,
  /** The model needs a full replay; reload at the next safe moment (home). */
  reloadPending: false,
  /** A pile tapped on the table, where it lay and a copy of it: study lifts the copy away, then drops its own pile in. */
  opening: null as { pile: string; rect: DOMRect; copy: HTMLElement } | null,
};

/** Reload now if nothing is in progress on screen, else on the next visit home. */
export function reloadWhenSafe(): void {
  if (app.current === "home") location.reload();
  else app.reloadPending = true;
}

/** One keyboard handler for the current screen. */
let keyHandler: ((e: KeyboardEvent) => void) | null = null;
export function setKeys(f: ((e: KeyboardEvent) => void) | null): void {
  if (keyHandler) document.removeEventListener("keydown", keyHandler);
  keyHandler = f;
  if (f) document.addEventListener("keydown", f);
}

const ICONS = {
  home: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="3" width="13" height="17" rx="1.5" transform="rotate(8 12 12)" opacity=".45"/><rect x="5" y="4" width="13" height="17" rx="1.5"/></svg>',
  words: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M5 7h14M5 12h14M5 17h9"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M10.3 2h3.4l.5 2.6 1.6.7 2.2-1.5 2.4 2.4-1.5 2.2.7 1.6 2.6.5v3.4l-2.6.5-.7 1.6 1.5 2.2-2.4 2.4-2.2-1.5-1.6.7-.5 2.6h-3.4l-.5-2.6-1.6-.7-2.2 1.5-2.4-2.4 1.5-2.2-.7-1.6L2 13.7v-3.4l2.6-.5.7-1.6-1.5-2.2 2.4-2.4 2.2 1.5 1.6-.7zM12 8.5a3.5 3.5 0 100 7 3.5 3.5 0 000-7z"/></svg>',
};

/**
 * Asked before a tab leaves the screen (the card editor: a card not added yet,
 * an edit to save). Returns true when it takes over: it calls `go` itself once
 * it is done. Cleared when another screen renders.
 */
let leaveGuard: ((go: () => void) => boolean) | null = null;
export function guardLeaving(f: ((go: () => void) => boolean) | null): void {
  leaveGuard = f;
}

/** The tab bar: paper tabs, the current one lifted. */
function nav(active: Tab) {
  const item = (s: Tab, label: string) => {
    const icon = h("span", { class: "nav-icon", "aria-hidden": "true" });
    icon.innerHTML = ICONS[s];
    const to = () => go[s]();
    return h("button", { class: `nav-item${active === s ? " active" : ""}`, "data-tab": s, onclick: () => (leaveGuard?.(to) ? undefined : to()), "aria-label": label }, icon, h("span", {}, label));
  };
  const el = h("nav", { class: "nav" }, item("home", t("Study")), item("words", t("Words")), item("settings", t("Settings")));
  syncDot(el);
  return el;
}

/** A dot on the Settings tab while the server can't be reached; Settings says why (src/screens/sync.ts). */
function syncDot(root: ParentNode = document): void {
  const tab = root.querySelector<HTMLElement>('.nav-item[data-tab="settings"]');
  if (!tab) return;
  const down = !!app.sync && cantReach(app.sync.status);
  tab.classList.toggle("dot", down);
  tab.setAttribute("aria-label", down ? t("Settings: can't reach the server") : t("Settings"));
}
if (typeof window !== "undefined") window.addEventListener(SYNC_STATUS_EVENT, () => syncDot());

type Body = (Node | string | null | false)[];

/** A tab screen: title, content and the tab bar. */
export function page(active: Tab, title: string | Node, ...body: Body): void {
  show(active, h("header", { class: "top" }, typeof title === "string" ? h("h1", {}, title) : title), body);
}

/** A screen reached from a tab (add, edit, import): a back button instead of a title row of its own. */
export function subPage(active: Tab, title: string, back: () => void, ...body: Body): void {
  const b = h("button", { class: "icon back", onclick: back, "aria-label": t("Back") });
  b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>';
  show(active, h("header", { class: "top sub" }, b, h("h1", {}, title)), body);
}

let keepHolds = false;
/** The next screen renders over this one (a card opened on top of the one being edited): its holds stay, under the new screen's. */
export function keepHoldsNext(): void {
  keepHolds = true;
}

function releaseHolds(): void {
  if (keepHolds) return void (keepHolds = false);
  for (const r of [...held].reverse()) r();
  held.clear();
}

function show(active: Tab, header: Node, body: Body): void {
  releaseHolds();
  leaveGuard = null;
  if (active !== "home") launchAway(); // the table and the welcome card send it off themselves
  app.current = active;
  setKeys(null);
  clear(app.root);
  app.root.classList.toggle("pane", PANES);
  append(app.root, [header, h("section", { class: "content" }, ...body), nav(active)]);
  if (PANES) watchHead(header as HTMLElement);
}

/**
 * A screen with tabs scrolls only what is under its title, and the title is
 * moved up with it by the browser itself (a scroll-driven animation, style.css
 * `.pane`): it scrolls away with the list, but iOS's bounce past the top
 * stretches only the list, the title stays still. Where the browser can't
 * (iOS before 26), the page scrolls as a whole and doesn't bounce.
 */
const PANES = typeof CSS !== "undefined" && CSS.supports("animation-timeline", "--a") && CSS.supports("timeline-scope", "--a");
let headSize: ResizeObserver | null = null;
/** The title's height, what the list starts under and the title moves up by. */
function watchHead(head: HTMLElement): void {
  headSize ??= new ResizeObserver((es) => {
    for (const e of es) if (e.target.isConnected) app.root.style.setProperty("--head-h", `${(e.target as HTMLElement).offsetHeight}px`);
  });
  headSize.disconnect();
  app.root.style.setProperty("--head-h", `${head.offsetHeight}px`);
  headSize.observe(head);
}

/**
 * This screen scrolls as a whole page, its title too: the card editor, whose
 * keyboard handling (src/ui/fold.ts) scrolls the window.
 */
export function wholePage(): void {
  app.root.classList.remove("pane");
}

/** What scrolls on this screen: the part under the title, or the page. */
export const scroller = (): Element | null => (app.root.classList.contains("pane") ? app.root.querySelector(":scope > .content") : null);

/** A full-screen view without the tab bar (study and its summary). */
export function fullScreen(...children: Node[]): void {
  releaseHolds();
  leaveGuard = null;
  launchAway();
  app.current = "study";
  setKeys(null);
  clear(app.root);
  app.root.classList.remove("pane");
  append(app.root, children);
}

/**
 * Keeps a bottom sheet above the on-screen keyboard and within what shows.
 * iOS (and Android Chrome by default) doesn't shrink the page for the
 * keyboard, it covers it: a sheet fixed to the page's bottom lies under it.
 * The visual viewport is what shows. Returns the stop.
 */
function aboveKeyboard(el: HTMLElement): () => void {
  const vv = window.visualViewport;
  if (!vv) return () => {};
  const fit = () => {
    const covered = Math.max(0, window.innerHeight - vv.offsetTop - vv.height);
    el.style.bottom = covered > 1 ? `${covered + 12}px` : "";
    el.style.maxHeight = `${vv.height - 24}px`;
    // The field typed in stays in sight: the sheet shrank under it as the keyboard came up.
    const f = document.activeElement;
    if (!(f instanceof HTMLElement) || f === el || !el.contains(f)) return;
    const box = el.getBoundingClientRect(), at = f.getBoundingClientRect();
    if (at.bottom > box.bottom - 8) el.scrollTop += at.bottom - box.bottom + 8;
    else if (at.top < box.top + 8) el.scrollTop -= box.top + 8 - at.top;
  };
  fit();
  vv.addEventListener("resize", fit);
  vv.addEventListener("scroll", fit);
  el.addEventListener("focusin", fit);
  return () => {
    vv.removeEventListener("resize", fit);
    vv.removeEventListener("scroll", fit);
  };
}

/**
 * A sheet of paper over the screen, with what can be done next. A tap
 * outside, Escape or the back gesture closes it. Returns close.
 */
export function sheet(label: string, title: string | Node, ...body: Body): () => void {
  return sheetOr(undefined, label, title, ...body);
}

/** A sheet whose back gesture does `onBack` after closing it (e.g. leaves the screen). */
export function sheetOr(onBack: (() => void) | undefined, label: string, title: string | Node, ...body: Body): () => void {
  const backdrop = h("div", { class: "sheet-backdrop" });
  const el = h("div", { class: "pile-sheet", role: "dialog", "aria-label": label }, h("h2", {}, title), ...body);
  const remove = () => {
    backdrop.remove();
    el.remove();
    unfit();
    document.removeEventListener("keydown", onKey);
  };
  const close = () => {
    remove();
    release();
  };
  const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
  backdrop.addEventListener("click", close);
  document.addEventListener("keydown", onKey);
  app.root.append(backdrop, el);
  const unfit = aboveKeyboard(el);
  const release = hold(() => {
    remove();
    onBack?.();
  });
  (el.querySelector("input, button") as HTMLElement | null)?.focus();
  return close;
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Ask the browser not to evict our IndexedDB once there is data worth keeping. */
export async function requestPersistence(): Promise<void> {
  try {
    if (navigator.storage?.persist && !(await navigator.storage.persisted())) await navigator.storage.persist();
  } catch {
    /* not supported */
  }
}
