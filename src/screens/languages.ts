// Languages, shared by several screens. The UI shows only the language
// studied (Spanish): it exists while it has words and has one pile. Each word
// also records the language its translation is in (`note.lang_pair.to`), picked
// per word on the Add screen, defaulting to the last one used for that
// language. Under each studied language sits one hidden deck, because the
// model takes a deck id (src/domain/rows.ts): made with its first word, its id
// derived from the language so devices adding offline agree.
import { app, go, sheet } from "../app";
import { derivedEntityId, type EntityId } from "../domain/ids";
import { labelPile, pileLabel } from "../domain/labels";
import { languagePile } from "../domain/piles";
import { baseLang, isLang, LANGS, searchLanguages } from "../domain/langs";
import { h, langName } from "../ui/h";
import { t, uiLang } from "../i18n/i18n";

const LAST_KEY = "rcfc:lastLanguage";
const OPEN_KEY = "rcfc:wordsOpen";
const OLD_OPEN_KEY = "rcfc:wordsLanguage"; // a language code, before stickers
const TRANSLATION_KEY = "rcfc:translation:";

/** Every studied language with words, in the order its first word was added. */
export function languages(): string[] {
  const out: string[] = [];
  for (const n of app.store.col.liveNotes()) if (!out.includes(n.lang_pair.from)) out.push(n.lang_pair.from);
  return out;
}

function read(k: string): string | null {
  try {
    return localStorage.getItem(k)?.split(">")[0] || null; // older values were pairs, "es>en"
  } catch {
    return null; // storage unavailable
  }
}
function write(k: string, v: string | null): void {
  try {
    if (v) localStorage.setItem(k, v);
    else localStorage.removeItem(k);
  } catch {
    /* ignore */
  }
}

/** The language last studied, added to or picked (maybe one with no words yet: just picked to add the first). */
export function lastLanguage(): string | undefined {
  return read(LAST_KEY) ?? languages()[0];
}
export function rememberLanguage(lang: string): void {
  write(LAST_KEY, lang);
}

/** The chip open in Words, as a pile key: a language (`lang:es`) or a sticker (`label:7`); null = all words. */
export function openChip(): string | null {
  const old = read(OLD_OPEN_KEY);
  const k = read(OPEN_KEY) ?? (old ? languagePile(old) : null);
  if (!k) return null;
  const label = pileLabel(k);
  if (label !== undefined) return app.store.col.liveLabel(label) ? k : null;
  return languages().includes(k.slice("lang:".length)) ? k : null;
}
export function setOpenChip(k: string | null): void {
  write(OPEN_KEY, k);
  write(OLD_OPEN_KEY, null);
  if (k?.startsWith("lang:")) rememberLanguage(k.slice("lang:".length));
}

/** The language open in Words; null = all words or a sticker. */
export function openLanguage(): string | null {
  const k = openChip();
  return k?.startsWith("lang:") ? k.slice("lang:".length) : null;
}
export function setOpenLanguage(lang: string | null): void {
  setOpenChip(lang ? languagePile(lang) : null);
}

/** The sticker open in Words, if one is. */
export function openLabel(): EntityId | undefined {
  const k = openChip();
  return k ? pileLabel(k) : undefined;
}

let editNext = false;
/** Open Words on this sticker, in Edit (sticking words on and off). */
export function editSticker(id: EntityId): void {
  setOpenChip(labelPile(id));
  editNext = true;
  go.words();
}
/** Whether Words should open in Edit (once). */
export function takeEditNext(): boolean {
  const e = editNext;
  editNext = false;
  return e;
}

/** The language a new word's translation is in: the last one picked for this language, else its latest word's, else any word's. */
export function translationFor(lang: string): string {
  let pick: string | null = null;
  try {
    pick = localStorage.getItem(TRANSLATION_KEY + lang);
  } catch {
    /* storage unavailable */
  }
  if (pick) return pick;
  const notes = app.store.col.liveNotes();
  return (notes.findLast((n) => n.lang_pair.from === lang) ?? notes.at(-1))?.lang_pair.to ?? (lang === "en" ? "es" : "en");
}
export function rememberTranslation(lang: string, to: string): void {
  write(TRANSLATION_KEY + lang, to);
}

/** The hidden deck new words of this language go into: the existing one, else one made now. */
export async function deckFor(lang: string): Promise<EntityId> {
  const { store } = app;
  const same = [...store.col.decks.values()].filter((d) => d.lang_pair.from === lang).sort((a, b) => a.id - b.id)[0];
  if (same) return same.id;
  const id = derivedEntityId(`deck:${languagePile(lang)}`);
  await store.append([store.factory.deck(langName(lang), store.preset().preset_id, { from: lang, to: translationFor(lang) }, id)]);
  return id;
}

/** The phone's languages, the app's codes ("nb-NO" → "no"), first preferred first. */
export function deviceLanguages(): string[] {
  const nav = typeof navigator === "undefined" ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
  return [...new Set(nav.filter(Boolean).map(baseLang).filter(isLang))];
}

/** The user's languages, most used first: the studied ones and their translations', then the phone's. */
export function yourLanguages(): string[] {
  const n = new Map<string, number>();
  for (const x of app.store.col.liveNotes()) for (const l of [x.lang_pair.from, x.lang_pair.to]) n.set(l, (n.get(l) ?? 0) + 1);
  return [...new Set([...[...n].sort((a, b) => b[1] - a[1]).map(([l]) => l), ...deviceLanguages()])];
}

/** The most studied languages, by name: what the search offers before anything is typed. */
const popular = () => LANGS.slice(0, 18).sort((a, b) => langName(a).localeCompare(langName(b), uiLang()));

/**
 * A search field over every language and the languages it finds, as chips: in
 * English, in their own language and in the user's ("slo", "slovenčina",
 * "слов"). Before anything is typed: `suggest`. Enter picks the first.
 */
function languageSearch(onPick: (lang: string) => void, skip: () => string[], suggest: () => string[] = popular): { input: HTMLInputElement; chips: HTMLElement; render: () => void } {
  const input = h("input", { type: "search", name: "find-language", placeholder: t("Search languages"), autocomplete: "off", autocapitalize: "off", spellcheck: false, enterkeyhint: "done" });
  const chips = h("div", { class: "chips lang-hits" });
  let first: string | undefined;
  const render = () => {
    const out = skip();
    const q = input.value.trim();
    const hits = (q ? searchLanguages(q, yourLanguages(), 30, uiLang()) : suggest().map((code) => ({ code, matched: undefined }))).filter((x) => !out.includes(x.code));
    first = hits[0]?.code;
    chips.replaceChildren(
      ...hits.map((x) => h("button", { type: "button", class: "chip", "data-lang": x.code, onclick: () => onPick(x.code) }, langName(x.code), x.matched ? h("span", { class: "also" }, ` ${x.matched}`) : null)),
    );
    if (!hits.length) chips.append(h("p", { class: "muted" }, t("No language by that name")));
  };
  input.addEventListener("input", render);
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    if (first) onPick(first);
  });
  render();
  return { input, chips, render };
}

/** A sheet to find any language by name ("Pick a language", or `title`). */
export function pickLanguage(onPick: (lang: string) => void, o: { title?: string; skip?: string[]; suggest?: () => string[] } = {}): void {
  const title = o.title ?? t("Pick a language");
  const find = languageSearch((l) => (close(), onPick(l)), () => o.skip ?? [], o.suggest);
  find.input.setAttribute("aria-label", t("Search languages")); // on the form it is labelled "I'm learning"
  const close = sheet(title, title, find.input, find.chips);
}

/** The most studied languages not studied yet: what adding a language offers before anything is typed. */
export const notStudied = (): string[] => popular().filter((l) => !languages().includes(l));

const OTHER = "other";

/**
 * A language picker that stays short: this one, the user's languages and the
 * phone's, then "Other language…", which finds any language on a sheet (and
 * adds it here). Picking fires `change` as a plain select would.
 */
export function languagePicker(name: string, value: string): HTMLSelectElement {
  const s = h("select", { name });
  const option = (c: string) => h("option", { value: c }, langName(c));
  s.append(...[...new Set([value, ...yourLanguages()])].map(option), h("option", { value: OTHER }, t("Other language…")));
  s.value = value;
  // The value before the picker opened (the screen sets it too, without a change event): what Other puts back.
  let was = value;
  s.addEventListener("focus", () => (was = s.value));
  s.addEventListener("change", (e) => {
    if (s.value !== OTHER) return void (was = s.value);
    e.stopImmediatePropagation();
    s.value = was;
    pickLanguage((l) => {
      if (![...s.options].some((o) => o.value === l)) s.insertBefore(option(l), s.lastElementChild);
      s.value = was = l;
      s.dispatchEvent(new Event("change"));
    });
  });
  return s;
}

/** "I speak … / I'm learning …": picks a language (made once its first word is added) and its translations' language. */
export function languageForm(onDone: (lang: string) => void): HTMLElement {
  const last = lastLanguage();
  const to = last ? translationFor(last) : (deviceLanguages()[0] ?? "en");
  const speak = languagePicker("to", to);
  const find = languageSearch(
    (l) => {
      rememberLanguage(l);
      rememberTranslation(l, speak.value);
      onDone(l);
    },
    () => [speak.value],
    notStudied,
  );
  speak.addEventListener("change", find.render);
  return h("div", { class: "card-box lang-form" }, h("label", {}, t("I speak"), speak), h("label", {}, t("I'm learning"), find.input), find.chips);
}
