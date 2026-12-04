// A word's explanation: what a good learner's dictionary says about it (forms,
// how it's used, what not to mix it up with) and a few short sentences using
// it in everyday situations, written by an LLM for the card's answer side,
// where they open on a page from the Explain pocket (src/ui/notes.ts). A
// sentence card's explains its gaps instead: the rule or the word behind each
// one. Pure, so the Worker (worker/summary.ts), the client and tests share it.
import { clean, languageName, MAX_FILL_TEXT } from "./fill";
import { clozeParts, isCloze } from "./cloze";
import { wordSpans } from "./gap";

/**
 * DeepSeek V4.1 Flash, thinking off. Compared on 10 Spanish words written in
 * Spanish: Gemma 4 26B (5x cheaper) wrote things a learner would believe and
 * shouldn't ("coger una decisión", contradicting itself on tener for age);
 * gpt-oss-120b was slow and often empty; Mistral Small 3.1 repeated lines and
 * slipped into English.
 */
export const SUMMARY_MODEL = "@cf/deepseek-ai/deepseek-v4.1-flash-1017";
/** Bump when the prompt or the reply's shape changes: kept replies (server and devices) are keyed by it. */
export const SUMMARY_VERSION = 2;
/** The same for a sentence card's explanation, so a change to its prompt leaves words' notes kept. */
export const SENTENCE_VERSION = 3;
/** Estimated neurons per summary (~800 tokens in, ~900 out on DeepSeek V4.1 Flash), rounded up. Kept ones cost nothing. */
export const NEURONS_PER_SUMMARY = 130;
/** A sentence card's: the model thinks first (a few thousand tokens more). */
export const NEURONS_PER_SENTENCE = 400;
export const neuronsFor = (r: SummaryRequest): number => (isCloze(clean(r.word)) ? NEURONS_PER_SENTENCE : NEURONS_PER_SUMMARY);

const MAX_FORMS = 8;
const MAX_NOTES = 4;
const MAX_LINES = 5;
const MAX_LINE = 200;
const EXAMPLES = 4;
const MAX_EXAMPLES = 5;
/** A sentence card's sentence and translation may be longer than a word. */
const MAX_SENTENCE = 300;

export interface SummaryRequest {
  /** Studied language (the white side). */
  from: string;
  /** Known language (the cream side). */
  to: string;
  /** The language the notes are written in: the studied one by default, or the known one. */
  in: string;
  word: string;
  /** Which meaning the card is about. */
  translation: string;
}

export interface Summary {
  /** Part of speech and the key grammar fact, then the meaning: "verb, irregular · to have". */
  gist: string;
  /** Label (known language) → forms (studied language): "present" → "tengo, tienes…". */
  forms: [string, string][];
  /** A few short sections: how it's used, don't mix up, register… */
  notes: { title: string; lines: string[] }[];
  /** Short sentences using the word (studied language), each with its translation when the notes are in the known language ("" otherwise). */
  examples: { title: string; items: [string, string][] };
}

export function summaryRequestOk(r: SummaryRequest): boolean {
  const w = clean(r.word), t = clean(r.translation);
  const max = isCloze(w) ? MAX_SENTENCE : MAX_FILL_TEXT;
  return !!w && !!t && w.length <= max && t.length <= max && (r.in === r.from || r.in === r.to);
}

/** The messages for one summary. */
export function summaryMessages(r: SummaryRequest): { role: "system" | "user"; content: string }[] {
  if (isCloze(clean(r.word))) return sentenceMessages(r);
  const from = languageName(r.from), to = languageName(r.to), lang = languageName(r.in);
  const own = r.in === r.from;
  const system = [
    `You write the notes on the back of a flashcard for someone learning ${from} who knows ${to}. The card already shows the word, its ${to} translation and an example sentence. Your notes add what a good learner's dictionary says about this word in this meaning: its grammar and how it is used.`,
    own
      ? `Write everything in ${from}, in simple ${from} a learner at B1 level reads easily: short plain lines, everyday words, the usual ${from} grammar terms.`
      : `Write in ${to}; ${from} words, forms and phrases stay in ${from}.`,
    `- "gist": a few words: the part of speech and the one grammar fact that matters most (irregular, reflexive, gender…), then " · " and the meaning in a few words.`,
    `- "forms": the forms a learner needs, at most ${MAX_FORMS} rows, each {"label": a short grammar term in ${lang}, "value": the ${from} forms}. A verb: the present (all persons), other tenses only where they are irregular, plus the participle. A noun: singular and plural, with articles where ${from} has them. An adjective: its gender and number forms. Only forms that exist for this meaning. Words that don't change: [].`,
    `- "notes": 1 to 3 sections, each {"title": 1 to 3 plain words in ${lang}, "lines": 1 to 4 short lines}. Pick only what really helps with this word: how it is used (prepositions or cases it takes, set constructions, common collocations), what not to mix it up with (near-synonyms, false friends) and the difference, register or region when notable, other common meanings.`,
    `In "notes", collocations and constructions as bare phrases (e.g. "tener hambre", not "Tengo hambre."): the sentences go in "examples". Nothing obvious or generic. Every line under 15 words. No markdown, no exclamation marks.`,
    `- "examples": {"title": a word or two in ${lang} meaning "examples", "items": ${EXAMPLES} short natural ${from} sentences (under 12 words) using the word in this meaning}. Each holds the word itself; together they show it in different everyday situations, in different forms, and in the constructions from "notes". Not textbook lines: what people really say, write or hear.` +
      (own ? ` Each item {"text": the sentence, "gloss": ""}.` : ` Each item {"text": the ${from} sentence, "gloss": its ${to} translation}.`),
    `Return JSON: {"gist": "...", "forms": [{"label": "...", "value": "..."}], "notes": [{"title": "...", "lines": ["..."]}], "examples": {"title": "...", "items": [{"text": "...", "gloss": "..."}]}}`,
  ].join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: `${from} word: ${clean(r.word)}\n${to} translation: ${clean(r.translation)}` },
  ];
}

/**
 * A sentence card's: why each gap takes exactly these words. It sees the
 * sentence with its gaps and the whole translation (the page opens after the
 * answer, so it gives nothing away, and it says which meaning is meant), not
 * the user's own notes: the same card makes the same explanation for anyone.
 */
function sentenceMessages(r: SummaryRequest): { role: "system" | "user"; content: string }[] {
  const from = languageName(r.from), to = languageName(r.to), lang = languageName(r.in);
  const own = r.in === r.from;
  const system = [
    `You write the explanation on the back of a sentence card for someone learning ${from} who knows ${to}. The card shows a ${from} sentence with gaps the learner fills in (the parts in [square brackets]) and its ${to} translation. Explain why each gap takes exactly these words: the grammar rule, the word's meaning or the set phrase behind it, whatever the learner must know to fill it in right next time.`,
    own
      ? `Write everything in ${from}, in simple ${from} a learner at B1 level reads easily: short plain lines, everyday words, the usual ${from} grammar terms.`
      : `Write in ${to}; ${from} words, forms and phrases stay in ${from}.`,
    `- "gist": a few words naming what the gaps practise (a grammar point, a tense, a word), no sentence.`,
    `- "forms": the forms the gaps choose from, when the gaps are about form, at most ${MAX_FORMS} rows, each {"label": a short grammar term in ${lang}, "value": the ${from} forms}: only the set the right answer is picked from (the pronouns of that kind, the verb in this tense in all persons, the article's forms), no other sets. When the gaps are about a word's meaning or a set phrase: [].`,
    `- "notes": one section per gap and nothing else, in the sentence's order (gaps that one rule decides together, like "me lo", share a section), each {"title": the gap's words exactly as in the sentence, "lines": 1 to 4 short lines}: the rule or the meaning, why it applies here (what in the sentence decides it), and the mistake learners make here, if there is a common one. The words outside the brackets are given, not practised: no section of their own. Only what is true: never call another form wrong, or say it changes the meaning, unless it really does in this sentence. Nothing obvious or generic. Every line under 15 words. No markdown, no exclamation marks.`,
    `- "examples": {"title": a word or two in ${lang} meaning "examples", "items": ${EXAMPLES} short natural ${from} sentences (under 12 words) where the same rule or words decide the same way, each holding the gaps' words themselves (or their forms)}. What people really say, not textbook lines.` +
      (own ? ` Each item {"text": the sentence, "gloss": ""}.` : ` Each item {"text": the ${from} sentence, "gloss": its ${to} translation}.`),
    `Return JSON: {"gist": "...", "forms": [{"label": "...", "value": "..."}], "notes": [{"title": "...", "lines": ["..."]}], "examples": {"title": "...", "items": [{"text": "...", "gloss": "..."}]}}`,
  ].join("\n");
  return [
    { role: "system", content: system },
    { role: "user", content: `${from} sentence, gaps in [brackets]: ${clean(r.word)}\n${to} translation: ${clean(r.translation)}` },
  ];
}

const wordsIn = (s: string) => s.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

/**
 * A sentence card's explanation kept to its gaps, whatever the model wrote:
 * a section only for gaps (its title's words all from them), an example only
 * when it holds a gap's word. A word's goes through as it is.
 */
export function fitSummary(s: Summary | null, r: SummaryRequest): Summary | null {
  const word = clean(r.word);
  if (!s || !isCloze(word)) return s;
  const gaps = clozeParts(word).filter((p) => p.blank).map((p) => p.text);
  const gapWords = new Set(gaps.flatMap(wordsIn));
  const notes = s.notes
    .map((n) => ({ ...n, title: n.title.replace(/[[\]]/g, "").trim() }))
    .filter((n) => wordsIn(n.title).length > 0 && wordsIn(n.title).every((w) => gapWords.has(w)));
  const items = s.examples.items.filter(([text]) => gaps.some((g) => wordSpans(g, text, r.from).length > 0));
  return { ...s, notes, examples: { title: items.length ? s.examples.title : "", items } };
}

/** JSON schema for models that take one (response_format json_schema). */
export const SUMMARY_SCHEMA = {
  type: "object",
  properties: {
    gist: { type: "string" },
    forms: { type: "array", items: { type: "object", properties: { label: { type: "string" }, value: { type: "string" } }, required: ["label", "value"] } },
    notes: { type: "array", items: { type: "object", properties: { title: { type: "string" }, lines: { type: "array", items: { type: "string" } } }, required: ["title", "lines"] } },
    examples: {
      type: "object",
      properties: {
        title: { type: "string" },
        items: { type: "array", items: { type: "object", properties: { text: { type: "string" }, gloss: { type: "string" } }, required: ["text", "gloss"] } },
      },
      required: ["title", "items"],
    },
  },
  required: ["gist", "forms", "notes", "examples"],
};

/** One line of text: no markdown emphasis or list marks, within `max`. */
function line(v: unknown, max = MAX_LINE): string {
  if (typeof v !== "string") return "";
  const s = clean(v)
    .replace(/\*\*|__|`/g, "")
    .replace(/^[-•*]\s+/, "")
    .trim();
  return s.length <= max ? s : "";
}

/** The LLM's reply (an object, JSON text, or JSON in a code fence) as a summary, or null when nothing usable came. */
export function parseSummary(reply: unknown): Summary | null {
  let v: unknown = reply;
  if (typeof v === "string") {
    const text = v.replace(/^\s*```(?:json)?/, "").replace(/```\s*$/, "").trim();
    try {
      v = JSON.parse(text);
    } catch {
      const m = /\{[\s\S]*\}/.exec(text);
      try {
        v = m ? JSON.parse(m[0]) : null;
      } catch {
        v = null;
      }
    }
  }
  if (!v || typeof v !== "object") return null;
  const o = v as { gist?: unknown; forms?: unknown; notes?: unknown; examples?: unknown };
  const forms: [string, string][] = [];
  for (const f of Array.isArray(o.forms) ? o.forms : []) {
    const x = (f ?? {}) as { label?: unknown; value?: unknown };
    const label = line(x.label, 40), value = line(x.value);
    if (label && value) forms.push([label, value]);
    if (forms.length === MAX_FORMS) break;
  }
  const notes: Summary["notes"] = [];
  for (const n of Array.isArray(o.notes) ? o.notes : []) {
    const x = (n ?? {}) as { title?: unknown; lines?: unknown };
    const title = line(x.title, 60);
    const lines = (Array.isArray(x.lines) ? x.lines : []).map((l) => line(l)).filter(Boolean).slice(0, MAX_LINES);
    if (title && lines.length) notes.push({ title, lines });
    if (notes.length === MAX_NOTES) break;
  }
  const ex = (o.examples ?? {}) as { title?: unknown; items?: unknown };
  const items: [string, string][] = [];
  for (const e of Array.isArray(ex.items) ? ex.items : []) {
    const x = (typeof e === "string" ? { text: e } : (e ?? {})) as { text?: unknown; gloss?: unknown };
    const text = line(x.text);
    if (text) items.push([text, line(x.gloss)]);
    if (items.length === MAX_EXAMPLES) break;
  }
  const examples = { title: items.length ? line(ex.title, 60) : "", items };
  const gist = line(o.gist, 120);
  return gist || forms.length || notes.length || items.length ? { gist, forms, notes, examples } : null;
}

/** What a summary is kept under: the same words make the same key, on the server and on devices. */
export function summaryText(r: SummaryRequest, model = SUMMARY_MODEL): string {
  return [isCloze(clean(r.word)) ? `${SUMMARY_VERSION}s${SENTENCE_VERSION}` : SUMMARY_VERSION, model, r.from.toLowerCase(), r.to.toLowerCase(), r.in.toLowerCase(), clean(r.word), clean(r.translation)].join("\u0000");
}

/** Where the server keeps a summary, so the same words never cost twice (for anyone). */
export async function summaryKey(r: SummaryRequest, model = SUMMARY_MODEL): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(summaryText(r, model)));
  return `summary/${[...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("")}.json`;
}

/** Local dev has no AI: notes anyone can recognise, long enough to scroll. */
export function devSummary(r: SummaryRequest): Summary {
  const w = clean(r.word);
  return {
    gist: `dev notes · ${clean(r.translation)}`,
    forms: [
      ["form one", `${w}, ${w}s, ${w}ed`],
      ["form two", `${w}ing`],
    ],
    notes: [
      { title: "How it's used", lines: [`${w} + something: a dev line.`, "Another dev line, a little longer so it wraps on a phone."] },
      { title: "Don't mix up", lines: [`${w} and its neighbour: they differ.`] },
      { title: "Register", lines: ["Neutral. Dev placeholder."] },
    ],
    examples: {
      title: "Examples",
      items: [
        [`A dev sentence with ${w} in it.`, r.in === r.from ? "" : `(${clean(r.translation)})`],
        [`Another one, where ${w} comes later.`, r.in === r.from ? "" : `(${clean(r.translation)})`],
      ],
    },
  };
}

// ---- streamed: the notes as they are written ----

/** A line of a streamed summary (NDJSON): the notes so far (whole lines only), then all of them, or why there are none. */
export type SummaryLine = { part: Summary } | { summary: Summary } | { error: string };

/**
 * The notes written out completely in a reply still being streamed: every
 * line whose string has closed, none cut mid-word. `{"gist": "verbo · tener",
 * "forms": [{"label": "pres` → {gist: "verbo · tener", forms: [], notes: []}.
 */
export function summarySoFar(text: string): Summary | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  const stack: string[] = [];
  const keyNext: boolean[] = [];
  let inStr = false, esc = false, isKey = false;
  let safe = -1, open: string[] = [];
  const mark = (i: number) => ((safe = i + 1), (open = [...stack]));
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') {
        inStr = false;
        if (!isKey) mark(i);
      }
      continue;
    }
    if (c === '"') {
      inStr = true;
      isKey = stack.at(-1) === "{" && keyNext.at(-1) === true;
    } else if (c === "{" || c === "[") {
      stack.push(c);
      keyNext.push(c === "{");
    } else if (c === "}" || c === "]") {
      stack.pop();
      keyNext.pop();
      mark(i);
      if (!stack.length) break;
    } else if (c === ":") keyNext[keyNext.length - 1] = false;
    else if (c === "," && stack.at(-1) === "{") keyNext[keyNext.length - 1] = true;
  }
  if (safe < 0) return null;
  const closing = open.reverse().map((c) => (c === "{" ? "}" : "]")).join("");
  try {
    return parseSummary(JSON.parse(text.slice(start, safe) + closing));
  } catch {
    return null;
  }
}

/** The notes as they would stream in, a line at a time: for notes that came whole, and local dev. The last is `s`. */
export function summarySteps(s: Summary): Summary[] {
  const none = { title: "", items: [] };
  const out: Summary[] = [{ gist: s.gist, forms: [], notes: [], examples: none }];
  for (let i = 1; i <= s.forms.length; i++) out.push({ gist: s.gist, forms: s.forms.slice(0, i), notes: [], examples: none });
  const done: Summary["notes"] = [];
  for (const n of s.notes) {
    for (let j = 1; j <= n.lines.length; j++) out.push({ gist: s.gist, forms: s.forms, notes: [...done, { title: n.title, lines: n.lines.slice(0, j) }], examples: none });
    done.push(n);
  }
  const items = s.examples?.items ?? [];
  for (let j = 1; j <= items.length; j++) out.push({ ...s, examples: { title: s.examples.title, items: items.slice(0, j) } });
  return out;
}
