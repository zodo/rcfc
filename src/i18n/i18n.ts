// The app's own words in the user's language. The English text is the key:
// `t("Not saved")`, `t("Deleted {word}", { word })`, `tn(n, "{n} words")`.
// Each locale (src/i18n/<lang>.ts) maps those keys to its text: a string, plural
// forms (Intl.PluralRules categories), or a function where grammar needs one.
// English needs entries only for plurals. test/i18n.test.ts finds every key in
// the source and checks each locale has it, with the same placeholders.
//
// The language is the one picked in Settings, else the phone's first one the
// app has (`detectUiLang`), else English. Strings are read when a screen
// renders, so a change reloads the app.

import { baseLang } from "../domain/langs";
import en from "./en";

/** The languages the app's own words come in: the most spoken, all written left to right. */
export const UI_LANGS = ["en", "es", "zh", "hi", "pt", "fr", "ru", "de", "ja", "uk"] as const;
export type UiLang = (typeof UI_LANGS)[number];

export type Plural = Partial<Record<Intl.LDMLPluralRule, string>> & { other: string };
export type Vars = Record<string, string | number>;
export type Msg = string | Plural | ((v: Vars) => string);

export interface Locale {
  messages: Record<string, Msg>;
  /**
   * A language's name as it stands in "the {lang} word goes here" (Russian: "на
   * испанском" takes "испанском"). Without it, the name as Intl gives it.
   */
  langIn?: (name: string) => string;
}

const KEY = "rcfc:ui-lang";

let lang: UiLang = "en";
let locale: Locale = en;

/** The phone's first language the app's words come in, else English. */
export function detectUiLang(langs: readonly string[] = typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language]): UiLang {
  for (const l of langs) {
    const b = l && baseLang(l);
    if ((UI_LANGS as readonly string[]).includes(b)) return b as UiLang;
  }
  return "en";
}

/** What Settings has: a language, or "auto" (the phone's). */
export function uiSetting(): UiLang | "auto" {
  try {
    const v = localStorage.getItem(KEY);
    if (v && (UI_LANGS as readonly string[]).includes(v)) return v as UiLang;
  } catch {
    /* storage unavailable */
  }
  return "auto";
}
export function setUiSetting(v: UiLang | "auto"): void {
  try {
    if (v === "auto") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, v);
  } catch {
    /* storage unavailable */
  }
}

export const uiLang = (): UiLang => lang;

/** Use this language's words from now on (`load` in src/i18n/load.ts fetches them). */
export function useLocale(l: UiLang, loc: Locale): void {
  lang = l;
  locale = loc;
  plurals = undefined;
  if (typeof document !== "undefined") document.documentElement.lang = l;
}

const fill = (s: string, v: Vars = {}) => s.replace(/\{(\w+)\}/g, (m, k: string) => (k in v ? String(v[k]) : m));

let plurals: Intl.PluralRules | undefined;
function pick(p: Plural, n: number): string {
  plurals ??= new Intl.PluralRules(lang);
  return p[plurals.select(n)] ?? p.other;
}

function render(key: string, v: Vars, n?: number): string {
  const m = locale.messages[key] ?? en.messages[key] ?? key;
  if (typeof m === "function") return m(v);
  if (typeof m === "string") return fill(m, v);
  return fill(pick(m, n ?? Number(v.n ?? 0)), v);
}

/** The text in the user's language. */
export function t(key: string, v: Vars = {}): string {
  return render(key, v);
}

/** A count: `tn(3, "{n} words")` → "3 words", "3 слова". */
export function tn(n: number, key: string, v: Vars = {}): string {
  return render(key, { ...v, n }, n);
}

/** The text with nodes in its places: `tx("the {lang} word goes here", { lang: picker })`. */
export function tx(key: string, v: Record<string, string | number | Node>): (string | Node)[] {
  const nodes: Record<string, Node> = {};
  const vars: Vars = {};
  for (const [k, x] of Object.entries(v)) {
    if (typeof x === "object") {
      nodes[k] = x;
      vars[k] = `\u0000${k}\u0000`;
    } else vars[k] = x;
  }
  return render(key, vars)
    .split("\u0000")
    .map((part, i) => (i % 2 ? (nodes[part] ?? part) : part))
    .filter((p) => p !== "");
}

/** A language's name inside a sentence of this locale (see `Locale.langIn`). */
export const langIn = (name: string): string => locale.langIn?.(name) ?? name;
