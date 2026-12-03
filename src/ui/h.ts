// Tiny DOM helpers. No framework: the app has a handful of screens.

import { uiLang } from "../i18n/i18n";
import { clozeParts } from "../domain/cloze";

type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, unknown>;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (k in el && k !== "list") (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  append(el, children);
  return el;
}

export function append(el: Node, children: Child[]) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(typeof c === "string" || typeof c === "number" ? document.createTextNode(String(c)) : c);
  }
}

export function clear(el: Element) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(msg: string) {
  let t = document.getElementById("toast");
  if (!t) {
    t = h("div", { id: "toast", role: "status" });
    document.body.appendChild(t);
  }
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t!.classList.remove("show"), 2400);
}

let slipTimer: ReturnType<typeof setTimeout> | undefined;
/**
 * A slip of paper saying what just happened, with a way to take it back
 * ("Saved hola · Undo"). It stays a few seconds, whatever screen comes next.
 */
export function slip(msg: string, action: string, onAction: () => void): void {
  document.getElementById("slip")?.remove();
  clearTimeout(slipTimer);
  const el = h("div", { id: "slip", role: "status" }, h("span", {}, msg));
  const btn = h("button", { type: "button", class: "link" }, action);
  btn.addEventListener("click", () => {
    el.remove();
    clearTimeout(slipTimer);
    onAction();
  });
  el.append(btn);
  document.body.append(el);
  requestAnimationFrame(() => el.classList.add("show"));
  slipTimer = setTimeout(() => {
    el.classList.remove("show");
    setTimeout(() => el.remove(), 300);
  }, 6000);
}

const names = new Map<string, Intl.DisplayNames | null>();
/** A language's name in the app's language, as Intl writes it inside a sentence ("испанский"). */
export function langWord(code: string): string {
  const ui = uiLang();
  if (!names.has(ui)) {
    try {
      names.set(ui, new Intl.DisplayNames([ui], { type: "language" }));
    } catch {
      names.set(ui, null);
    }
  }
  try {
    return names.get(ui)?.of(code) ?? code;
  } catch {
    return code;
  }
}
/** A language's name on its own, in the app's language: a picker's option, a chip ("Испанский"). */
export function langName(code: string): string {
  const w = langWord(code);
  return w.charAt(0).toLocaleUpperCase(uiLang()) + w.slice(1);
}

/** A down arrow: the pockets under a turned card (study). */
export const ICON_DOWN = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
/** The speak button's icon. */
export const ICON_PEN = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 2.5l2.5 2.5L6 12.5 2.5 13.5 3.5 10z"/></svg>';
export const ICON_SPEAK = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16 8.5c1.3 1 2 2.2 2 3.5s-.7 2.5-2 3.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';

/**
 * A card's word as a list shows it: a sentence card's blanks underlined,
 * brackets off. `near`: on a row cut off at its end, a long sentence starts
 * two words before its first blank, so the blank shows.
 */
export function frontText(front: string, near = false): (Node | string)[] {
  const parts = clozeParts(front);
  if (near && parts.length > 1 && !parts[0].blank) {
    const words = parts[0].text.split(/(?<=\s)/);
    if (words.length > 3) parts[0] = { text: `… ${words.slice(-2).join("")}`, blank: false };
  }
  return parts.map((p) => (p.blank ? h("u", { class: "blanked" }, p.text) : p.text));
}
