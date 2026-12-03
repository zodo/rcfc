// A cloze: a sentence card for grammar (pronouns, verb forms). Its word is a
// sentence with the parts to practise in [square brackets], its translation the
// whole sentence translated: "Le pedí el libro y ella [me lo] dio." / "I asked
// her for the book and she gave it to me." The same text in the card editor,
// the CSV of Your AI and the connector. One card (template `cloze`) instead of
// forward + reverse; it lies cream side up (the translation, the picture and
// the sentence with its blanks), the white side the whole sentence. Every
// blank of a sentence is blanked at once.
import type { CardTemplate } from "./events";

const BRACKETED = /\[([^[\]\n]*\p{L}[^[\]\n]*)\]/gu;

/** A word with the part to practise in brackets is a sentence card. */
export const isCloze = (front: string | undefined): boolean => !!front && new RegExp(BRACKETED.source, "u").test(front);

/** The cards a new note gets. */
export const templatesFor = (front: string): CardTemplate[] => (isCloze(front) ? ["cloze"] : ["forward", "reverse"]);

/** Which side a card lies up: white (`forward`: the word) or cream (`reverse`: picture and translation); a cloze lies cream side up. */
export type Lie = "forward" | "reverse";
export const liesAs = (t: CardTemplate): Lie => (t === "forward" ? "forward" : "reverse");

/** The sentence as said and read in full, brackets off. */
export const unbracket = (front: string): string => front.replace(BRACKETED, "$1");

export interface ClozePart {
  text: string;
  blank: boolean;
}

/** The sentence in pieces: the blanks and the text between them. */
export function clozeParts(front: string): ClozePart[] {
  const out: ClozePart[] = [];
  let at = 0;
  for (const m of front.matchAll(BRACKETED)) {
    if (m.index > at) out.push({ text: front.slice(at, m.index), blank: false });
    out.push({ text: m[1], blank: true });
    at = m.index + m[0].length;
  }
  if (at < front.length) out.push({ text: front.slice(at), blank: false });
  return out;
}

/** The text around the blanks, as `gapped` gives it (src/domain/gap.ts): a blank between each two pieces. */
export function gappedCloze(front: string): string[] {
  const out = [""];
  for (const p of clozeParts(front)) {
    if (p.blank) out.push("");
    else out[out.length - 1] += p.text;
  }
  return out;
}

/** Anki's cloze markup ({{c1::fui}}, {{c1::fui::ir}}) as ours ([fui]); a hint after `::` is dropped, the translation pins the form. */
export const fromAnki = (s: string): string => s.replace(/\{\{c\d+::(.*?)(?:::[^}]*)?\}\}/g, "[$1]");

// ---------------------------------------------------------------- the editor: blanks in the typed sentence

/** A blank as a range of the plain sentence, [start, end). */
export type Blank = readonly [number, number];

export interface Word {
  start: number;
  end: number;
  text: string;
}

const LETTER = /[\p{L}\p{M}\p{N}'’]/u;

/** The sentence's words, what a tap cuts out. */
export const wordsOf = (plain: string): Word[] => [...plain.matchAll(/[\p{L}\p{M}\p{N}]+(?:['’][\p{L}\p{M}\p{N}]+)*/gu)].map((m) => ({ start: m.index, end: m.index + m[0].length, text: m[0] }));

/** The plain sentence and its blanks, from a word as saved. */
export function blanksOf(front: string): { plain: string; blanks: Blank[] } {
  let plain = "";
  const blanks: [number, number][] = [];
  for (const p of clozeParts(front)) {
    if (p.blank) blanks.push([plain.length, plain.length + p.text.length]);
    plain += p.text;
  }
  return { plain, blanks: tidy(plain, blanks) };
}

/** The word as saved: the sentence with its blanks in brackets (brackets typed in the text itself taken out, they would read as blanks). */
export function bracketed(plain: string, blanks: readonly Blank[]): string {
  let out = "";
  let at = 0;
  for (const [a, b] of tidy(plain, blanks)) {
    out += strip(plain.slice(at, a)) + "[" + strip(plain.slice(a, b)) + "]";
    at = b;
  }
  return out + strip(plain.slice(at));
}
const strip = (s: string) => s.replace(/[[\]]/g, "");

/**
 * Blanks as whole words, in order, without spaces at their ends; two with only
 * spaces between are one ("me lo"); one without a letter goes.
 */
export function tidy(plain: string, blanks: readonly Blank[]): [number, number][] {
  const out: [number, number][] = [];
  for (let [a, b] of [...blanks].sort((x, y) => x[0] - y[0])) {
    a = Math.max(0, Math.min(a, plain.length));
    b = Math.max(a, Math.min(b, plain.length));
    while (a > 0 && LETTER.test(plain[a - 1]) && LETTER.test(plain[a])) a--;
    while (b < plain.length && b > 0 && LETTER.test(plain[b]) && LETTER.test(plain[b - 1])) b++;
    while (a < b && /\s/.test(plain[a])) a++;
    while (b > a && /\s/.test(plain[b - 1])) b--;
    if (!/\p{L}|\p{N}/u.test(plain.slice(a, b))) continue;
    const last = out.at(-1);
    if (last && /^\s*$/.test(plain.slice(last[1], a))) last[1] = Math.max(last[1], b);
    else if (last && a < last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** A word tapped: cut out of the sentence, or put back (only that word, when it is part of a longer blank). */
export function toggleWord(plain: string, blanks: readonly Blank[], w: Word): [number, number][] {
  const inside = blanks.some(([a, b]) => a <= w.start && w.end <= b);
  if (!inside) return tidy(plain, [...blanks, [w.start, w.end]]);
  const out: [number, number][] = [];
  for (const [a, b] of blanks) {
    if (b <= w.start || a >= w.end) out.push([a, b]);
    else {
      if (a < w.start) out.push([a, w.start]);
      if (w.end < b) out.push([w.end, b]);
    }
  }
  return tidy(plain, out);
}

/**
 * The blanks after the sentence was typed in (`was` → `now`): the text before
 * and after the change keeps its blanks; a blank the change touched takes the
 * typing in, so "lo" typed on to "los" stays one blank.
 */
export function carryBlanks(was: string, now: string, blanks: readonly Blank[]): [number, number][] {
  if (was === now) return tidy(now, blanks);
  let p = 0;
  while (p < was.length && p < now.length && was[p] === now[p]) p++;
  let s = 0;
  while (s < was.length - p && s < now.length - p && was[was.length - 1 - s] === now[now.length - 1 - s]) s++;
  const oldEnd = was.length - s, newEnd = now.length - s, d = now.length - was.length;
  const out: [number, number][] = [];
  for (const [a, b] of blanks) {
    if (b <= p) out.push([a, b]);
    else if (a >= oldEnd) out.push([a + d, b + d]);
    else out.push([Math.min(a, p), b > oldEnd ? b + d : newEnd]);
  }
  return tidy(now, out);
}
