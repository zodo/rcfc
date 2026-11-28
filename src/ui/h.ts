// Tiny DOM helpers. No framework: the app has a handful of screens.

import { LANGS, MORE } from "../domain/langs";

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

const names = typeof Intl !== "undefined" && "DisplayNames" in Intl ? new Intl.DisplayNames(["en"], { type: "language" }) : null;
export function langName(code: string): string {
  try {
    return names?.of(code) ?? code;
  } catch {
    return code;
  }
}

export { LANGS };

const byName = (codes: string[]) => codes.map((c) => [c, langName(c)] as const).filter(([c, n]) => !names || n !== c).sort((a, b) => a[1].localeCompare(b[1]));
let sorted: { offered: (readonly [string, string])[]; more: (readonly [string, string])[] } | undefined;

/** A language picker: the offered languages by name, then every other one under "More languages". */
export function langSelect(name: string, value: string): HTMLSelectElement {
  sorted ??= { offered: byName(LANGS), more: byName(MORE) };
  const s = h("select", { name });
  const option = ([c, n]: readonly [string, string]) => h("option", { value: c, selected: c === value }, n);
  if (!LANGS.includes(value) && !MORE.includes(value)) s.appendChild(option([value, langName(value)]));
  s.append(...sorted.offered.map(option), h("optgroup", { label: "More languages" }, ...sorted.more.map(option)));
  return s;
}

/** The speak button's icon. */
export const ICON_PEN = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 2.5l2.5 2.5L6 12.5 2.5 13.5 3.5 10z"/></svg>';
export const ICON_SPEAK = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16 8.5c1.3 1 2 2.2 2 3.5s-.7 2.5-2 3.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
