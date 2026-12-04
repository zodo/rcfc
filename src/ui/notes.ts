// A word's explanation (src/summaries.ts; a sentence card's explains its
// gaps) on a page of card paper that rises over study from the Explain pocket (a turned card pulled straight down: study.ts),
// scrollable; back, Escape, or a tap on the paper away from the text puts it
// down again. Not there yet, they are written in as they stream. A word on the
// page switches the notes between the studied and the known language.
import { app, hold } from "../app";
import type { Note } from "../domain/collection";
import { wordSpans } from "../domain/gap";
import { clozeParts, isCloze } from "../domain/cloze";
import { summarySteps, type Summary } from "../domain/summary";
import { h, toast } from "./h";
import { t } from "../i18n/i18n";
import { helpersOn } from "../online";

/** The page's text width. */
const pageWidth = () => Math.min(window.innerWidth, 560) - 48;

/**
 * A page's sections, top to bottom: the gist, the forms, each note, the examples. `items`
 * are its lines (a form's label and value are one), in order: what a
 * language switch replaces one by one.
 */
interface Sec {
  el: HTMLElement;
  kind: "head" | "forms" | "note" | "examples";
  items: HTMLElement[][];
}

function sections(note: Note, s: Summary): Sec[] {
  const from = note.lang_pair.from;
  const gist = h("span", { class: "sum-gist" }, s.gist);
  const out: Sec[] = [{ el: h("div", { class: "sum-head" }, headWord(note), " ", gist), kind: "head", items: [[gist]] }];
  if (s.forms.length) {
    const items = s.forms.map(([a, b]) => [h("span", { class: "sum-label" }, a), h("span", { lang: from }, b)]);
    out.push({ el: h("div", { class: "sum-sec sum-rows" }, ...items.flat()), kind: "forms", items });
  }
  for (const n of s.notes) {
    const items = [[h("div", { class: "sum-title" }, n.title)], ...n.lines.map((l) => [h("p", {}, l)])];
    out.push({ el: h("div", { class: "sum-sec" }, ...items.flat()), kind: "note", items });
  }
  const ex = s.examples?.items ?? [];
  if (ex.length) {
    const items = [
      ...(s.examples.title ? [[h("div", { class: "sum-title" }, s.examples.title)]] : []),
      ...ex.map(([text, gloss]) => [h("p", { class: "sum-ex" }, h("span", { lang: from }, ...marked(note.fields.front, text, from)), ...(gloss ? [h("span", { class: "sum-gloss" }, gloss)] : []))]),
    ];
    out.push({ el: h("div", { class: "sum-sec" }, ...items.flat()), kind: "examples", items });
  }
  return out;
}

/** The word on top of the page; a sentence card's sentence, its gaps in bold. */
function headWord(note: Note): HTMLElement {
  const front = note.fields.front;
  if (!isCloze(front)) return h("span", { class: "sum-word", lang: note.lang_pair.from }, front);
  return h("div", { class: "sum-sentence", lang: note.lang_pair.from }, ...clozeParts(front).map((p) => (p.blank ? h("b", {}, p.text) : p.text)));
}

/** A sentence with the word (any form of it; a sentence card's gaps' words) in bold, so the eye finds it. */
function marked(word: string, text: string, lang: string): (string | HTMLElement)[] {
  const words = isCloze(word) ? clozeParts(word).filter((p) => p.blank).map((p) => p.text) : [word];
  const spans = words.flatMap((w) => wordSpans(w, text, lang)).sort((x, y) => x[0] - y[0]);
  const out: (string | HTMLElement)[] = [];
  let at = 0;
  for (const [a0, b] of spans) {
    const a = Math.max(a0, at);
    if (b <= a) continue;
    out.push(text.slice(at, a), h("b", {}, text.slice(a, b)));
    at = b;
  }
  out.push(text.slice(at));
  return out;
}

function sheetOf(lang: string, secs: HTMLElement[]): HTMLElement {
  const el = h("div", { class: "sum-page", lang }, ...secs);
  el.style.width = `${pageWidth()}px`;
  return el;
}

/** A word's notes laid out at reading size. */
const page = (note: Note, s: Summary, lang: string): HTMLElement => sheetOf(lang, sections(note, s).map((x) => x.el));

/** How fast a new line inks in over the old one (ms). */
const INK_IN = 260;

/**
 * The notes in another language replacing the old ones from the top: the
 * new lines so far (`now`; null: none yet), then the old lines below them,
 * faint. `born` keeps when each new line first showed, so one drawn again
 * as more arrive goes on inking in where it was.
 */
function mixed(note: Note, now: Summary | null, done: boolean, lang: string, old: Summary, oldLang: string, born: Map<string, number>): HTMLElement {
  const fresh = now ? sections(note, now) : [];
  const prev = sections(note, old);
  const t = performance.now();
  const faint = (els: HTMLElement[]) => {
    for (const e of els) {
      e.classList.add("sum-old");
      if (!e.lang) e.lang = oldLang;
    }
  };
  fresh.forEach((sec, k) =>
    sec.items.forEach((els, i) => {
      const key = `${k}:${i}:${els.map((e) => e.textContent).join("\u0000")}`;
      const at = born.get(key) ?? (born.set(key, t), t);
      if (t - at < INK_IN) for (const e of els) (e.classList.add("sum-new"), (e.style.animationDelay = `${at - t}ms`));
    }),
  );
  const out = fresh.map((x) => x.el);
  const last = fresh.at(-1);
  if (!done) {
    // The section being written: its old lines past the new ones stay until replaced.
    const was = last && prev[fresh.length - 1];
    if (last && was && was.kind === last.kind && last.kind !== "head")
      for (const els of was.items.slice(last.items.length)) {
        faint(els);
        last.el.append(...els);
      }
    for (const sec of prev.slice(fresh.length)) {
      faint(sec.items.flat());
      out.push(sec.el);
    }
  }
  return sheetOf(lang, out);
}

/** The language's own name for itself: "español", "English". */
function ownName(code: string): string {
  try {
    return new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

const ICON_BACK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>';

/** Whether a tap at (x, y) is on the text of `el` itself (a letter's line box), not the paper around it. */
function onText(el: Element, x: number, y: number): boolean {
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (!n.textContent?.trim()) continue;
    range.selectNodeContents(n);
    for (const r of range.getClientRects()) if (x >= r.left - 4 && x <= r.right + 4 && y >= r.top - 2 && y <= r.bottom + 2) return true;
  }
  return false;
}


let open = false;
/** While the page is open, the card underneath takes no keys. */
export const notesOpen = () => open;

const RISE = { duration: 300, easing: "cubic-bezier(.2,.8,.3,1)" };
const SINK = { duration: 220, easing: "cubic-bezier(.4,0,.8,.6)" };

/**
 * Open a word's notes: a page of `paper` (the card's answer side: cream or
 * white) rising from the bottom of the screen. `closed` runs once it is down again.
 */
export function openNotes(note: Note, paper: "cream" | "white", closed?: () => void): void {
  if (open) return;
  open = true;
  const what = { lang: app.summaries.langFor(note), summary: null as Summary | null };
  const scroller = h("div", { class: "sum-scroll" });
  const view = h("div", { class: "sum-view", role: "dialog", "aria-label": t("Explanation") }, scroller);
  const backBtn = h("button", { class: "icon sum-back", "aria-label": t("Back") });
  backBtn.innerHTML = ICON_BACK;
  let pg = sheetOf(what.lang, [h("div", { class: "sum-head" }, headWord(note), " ", h("span", { class: "sum-gist sum-wait" }, "…"))]);
  const sheet = h("div", { class: `sum-sheet ${paper}` }, pg);
  scroller.append(sheet);
  view.append(backBtn);
  const put = (next: HTMLElement) => {
    pg.replaceWith(next);
    pg = next;
  };

  // The other language: the notes written in it, from now on for this studied language.
  const { from, to } = note.lang_pair;
  const langBtn = from !== to ? h("button", { class: "sum-lang", disabled: true }, ownName(what.lang === from ? to : from)) : null;
  if (langBtn) {
    const other = () => (what.lang === from ? to : from);
    langBtn.addEventListener("click", async () => {
      if (langBtn.disabled || !what.summary) return;
      const want = other();
      const was = { summary: what.summary, lang: what.lang };
      langBtn.disabled = true;
      langBtn.textContent = "…";
      const born = new Map<string, number>();
      let streamed = false;
      const show = (now: Summary | null, done: boolean) => put(mixed(note, now, done, want, was.summary, was.lang, born));
      if (scroller.scrollTop) scroller.scrollTo({ top: 0, behavior: "smooth" }); // it is rewritten from the top
      show(null, false); // the old ones go faint at once: they are being rewritten
      for (const e of pg.querySelectorAll(".sum-old")) e.animate([{ opacity: 1 }, {}], { duration: 200, easing: "ease-out" });
      const s = await app.summaries.get(note, want, (part) => ((streamed = true), show(part, false)));
      if (!s) {
        put(page(note, was.summary, was.lang));
        langBtn.disabled = false;
        langBtn.textContent = ownName(want);
        toast(helpersOn() ? t("Can't get them now") : t("Explanations are made online: Settings → Online"));
        return;
      }
      if (!streamed)
        // Kept ones come whole: written in from the top all the same, a line at a time.
        for (const step of summarySteps(s)) {
          show(step, false);
          await new Promise((res) => setTimeout(res, 45));
        }
      show(s, true);
      app.summaries.setLang(note, want);
      Object.assign(what, { summary: s, lang: want });
      langBtn.disabled = false;
      langBtn.textContent = ownName(other());
    });
    view.append(langBtn);
  }

  document.documentElement.classList.add("sum-zoom"); // the page under it must not scroll
  document.body.append(view);
  view.animate([{ transform: "translateY(100%)" }, { transform: "none" }], RISE);

  // The notes: kept ones at once, else streamed in line by line.
  const born = new Map<string, number>();
  void app.summaries
    .get(note, what.lang, (part) => {
      if (!closing) put(mixed(note, part, false, what.lang, part, what.lang, born));
    })
    .then((s) => {
      if (closing) return;
      if (!s) {
        toast(helpersOn() ? t("Can't get them now") : t("Explanations are made online: Settings → Online"));
        leave();
        return;
      }
      what.summary = s;
      put(page(note, s, what.lang));
      if (langBtn) langBtn.disabled = false;
    });

  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    document.removeEventListener("keydown", onKey);
    view.style.pointerEvents = "none";
    view.animate([{ transform: "none" }, { transform: "translateY(100%)" }], { ...SINK, fill: "forwards" }).onfinish = () => {
      document.documentElement.classList.remove("sum-zoom");
      view.remove();
      open = false;
      closed?.();
    };
  };
  const leave = () => {
    release();
    close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape" || e.key === "Backspace") {
      e.preventDefault();
      leave();
    }
  };
  const release = hold(close);
  backBtn.addEventListener("click", leave);
  // A tap on the paper, away from the text, puts it down again (a scroll is no click).
  sheet.addEventListener("click", (e) => {
    if (!onText(e.target as Element, e.clientX, e.clientY)) leave();
  });
  document.addEventListener("keydown", onKey);
}
