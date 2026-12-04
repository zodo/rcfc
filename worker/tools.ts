// The words tools: what the Claude connector (worker/mcp.ts) and the words API
// (worker/api.ts, /api/v1/*, described by /llms.txt and an OpenAPI spec for
// ChatGPT) both offer. Each one is a fold of the user's D1 events into a
// Wordbook (src/domain/wordbook.ts), a change made there, and the events it
// made appended, which the app gets on its next sync like another device's.
import * as z from "zod";
import { Collection, EventFactory } from "../src/domain/collection";
import type { AppEvent } from "../src/domain/events";
import { monotonicClock, Wordbook, WordbookError } from "../src/domain/wordbook";
import { appendEvents, isClosed, loadEvents, type SqlDb, type WireEvent } from "./sync";

/** device_id of the events the tools write. */
export const MCP_DEVICE = "claude";

export const INSTRUCTIONS = `rcfc is the user's flashcard app for learning languages. Each word is one card, studied both ways: the word in the studied language on one side (with an example sentence), its translation on the other, and a picture the app draws by itself. Words can wear stickers (topics like "Kitchen" or "Trip to Rome"); every sticker is a pile the user can study. Status: new (never studied), learning, known.

How to use these tools:
- Call overview first to see the languages and stickers.
- Add words in their dictionary form, nouns with their article where the language has one ("el perro", "der Hund"), the translation short (a word or two, the common meaning), and an example sentence in the studied language that shows the word in use. add_words never adds a word twice: one the user already has gets the stickers given, and the example and notes it lacks.
- The example is also a fill-in-the-blank: the word is studied both ways, and when the user sees the translation and recalls the word, the app shows the example with the word blanked out ("никакой" + "No tengo ___ problema." → ningún). So write an example that holds the word itself, in this or another regular form, where the translation and the sentence together leave only this word: they pin down which word, and the sentence pins down which form. That matters most for grammar words (ningún, por, sich). The app finds the word by its letters, so a form spelt differently (fue for ir) means that side shows no sentence.
- Sentence cards, for grammar practice (pronouns, verb forms, small words): the word is a whole sentence with the part to practise in [square brackets], the translation the whole sentence translated, no example: word "Le pedí el libro y ella [me lo] dio.", translation "I asked her for the book and she gave it to me.". It is one card: the user sees the translation, the picture and the sentence with its brackets blanked out, and recalls what goes there (several brackets are blanked together). The translation must leave only one answer. Make them when the user asks for grammar practice or sentences to fill in: many different sentences per point, each its own card, under a sticker for the point. A word doesn't turn into a sentence card or back: add a new one.
- Words the user finds hard: find_words with order "hardest" (reviews / again / last_seen on each word).
- Ids come from find_words or add_words. Act on the words the user means; ask before deleting many.
- The app picks up changes on its next sync, usually within a minute while it's open.`;

const ids = z.array(z.number().int().positive()).min(1).max(500).describe("Word ids, from find_words or add_words");
const status = z.enum(["new", "learning", "known"]);
const language = z.string().min(2).max(40).describe('A language code or name, e.g. "es" or "Spanish"');

const newWord = z.object({
  word: z.string().min(1).max(200).describe("The word or phrase in the studied language, in dictionary form (nouns with their article); or, for a sentence card, a sentence with the part to practise in [brackets]"),
  translation: z.string().min(1).max(200).describe("Its translation, short"),
  language: language.describe("The studied language (the word's)"),
  translation_language: language.optional().describe("The translation's language; default: the one this language's words already use"),
  example: z.string().max(400).optional().describe("An example sentence in the studied language that holds the word; shown blanked out (\"No tengo ___ problema.\") when the user recalls the word from its translation, so only this word should fit"),
  note: z.string().max(400).optional().describe("A note shown on the word side (gender, irregular forms…)"),
  translation_note: z.string().max(400).optional().describe("A note shown on the translation side"),
  picture: z.string().max(200).optional().describe("What the picture should show, only when the word alone is ambiguous"),
  stickers: z.array(z.string().min(1).max(30)).max(10).optional().describe("Sticker names to stick on (made when new)"),
  status: status.optional().describe('"known" if the user already knows it, "learning" to learn it before other new words; default "new"'),
});


export interface Annotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface Tool<S extends z.ZodObject = z.ZodObject> {
  name: string;
  title: string;
  description: string;
  input: S;
  annotations: Annotations;
  run: (w: Wordbook, input: z.infer<S>) => unknown;
}

const tool = <S extends z.ZodObject>(t: Tool<S>): Tool => t as unknown as Tool;
const read = { readOnlyHint: true, openWorldHint: false } as const;
const write = { readOnlyHint: false, destructiveHint: false, openWorldHint: false } as const;
const sticker = z.string().min(1).max(30);

export const TOOLS: Tool[] = [
  tool({
    name: "overview",
    title: "Overview",
    description: "The languages the user studies (word counts by status, translation languages) and their stickers (word counts). Start here.",
    input: z.object({}),
    annotations: read,
    run: (w) => w.overview(),
  }),
  tool({
    name: "find_words",
    title: "Find words",
    description:
      "List the user's words, oldest first or hardest first, optionally narrowed by language, sticker, status or text. Returns the total matching and one page of words with their ids and how each has gone: reviews (times answered, both directions), again (times not remembered), last_seen (the day last answered); a known word also has known_since (the day it became known: answered Easy, or the app's model found it remembered a week ahead). known_since_from finds the words that became known since a day, e.g. to add other forms of verbs whose infinitive was just learned.",
    input: z.object({
      language: language.optional(),
      sticker: z.string().max(30).optional().describe("Only words wearing this sticker"),
      status: status.optional(),
      known_since_from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Only words known since this day (YYYY-MM-DD), that day included"),
      text: z.string().max(200).optional().describe("Text anywhere in the word, translation, example or notes (case and accents ignored)"),
      deleted: z.boolean().optional().describe("List deleted words instead (to restore them)"),
      order: z.enum(["oldest", "hardest"]).optional().describe('"hardest": most again answers first, to find the words the user struggles with; default "oldest"'),
      limit: z.number().int().min(1).max(500).optional().describe("Page size, default 50"),
      offset: z.number().int().min(0).optional(),
    }),
    annotations: read,
    run: (w, q) => w.find(q),
  }),
  tool({
    name: "add_words",
    title: "Add words",
    description:
      "Add words to study. A word the user already has with the same translation isn't added again (it's listed under skipped with its id): it gets the stickers given, and the example and notes where it has none; nothing it has is written over and its progress stays (those changed are listed under updated). So repeating a call adds nothing, and adding words again with a sticker sticks it on. Pictures, audio and notes are made by the app when the word comes up.",
    input: z.object({ words: z.array(newWord).min(1).max(200) }),
    annotations: write,
    run: (w, { words }) => w.add(words),
  }),
  tool({
    name: "edit_words",
    title: "Edit words",
    description:
      "Change words' text or their translation's language, many in one call. Per word only the fields given change; an empty string clears an example or note. To translate a word into another language, give translation and translation_language together (and translation_note in that language, if it has one). The studied language can't change: delete the word and add it again. If one edit can't be made, none is made.",
    input: z.object({
      words: z
        .array(
          z.object({
            id: z.number().int().positive(),
            word: z.string().max(200).optional(),
            translation: z.string().max(200).optional(),
            example: z.string().max(400).optional().describe("A sentence that holds the word (blanked out when recalled from the translation)"),
            note: z.string().max(400).optional(),
            translation_note: z.string().max(400).optional(),
            translation_language: language.optional().describe('The translation\'s language, e.g. "ru"'),
          }),
        )
        .min(1)
        .max(200),
    }),
    annotations: { ...write, idempotentHint: true },
    run: (w, { words }) => w.editAll(words),
  }),
  tool({
    name: "delete_words",
    title: "Delete words",
    description: "Delete words. They can be brought back with restore_words, progress and all.",
    input: z.object({ ids }),
    annotations: { ...write, destructiveHint: true, idempotentHint: true },
    run: (w, { ids }) => ({ deleted: w.remove(ids) }),
  }),
  tool({
    name: "restore_words",
    title: "Restore words",
    description: "Bring back deleted words (find them with find_words deleted=true).",
    input: z.object({ ids }),
    annotations: { ...write, idempotentHint: true },
    run: (w, { ids }) => ({ restored: w.restore(ids) }),
  }),
  tool({
    name: "mark_known",
    title: "Mark words known",
    description: 'The user already knows these words: the app stops asking them until they are due, far out (the app\'s "I know").',
    input: z.object({ ids }),
    annotations: write,
    run: (w, { ids }) => ({ marked: w.markKnown(ids) }),
  }),
  tool({
    name: "mark_unknown",
    title: "Mark words not known",
    description: 'The user doesn\'t know these words: studied ones come back soon, new ones are learned before other new words (the app\'s "Don\'t know").',
    input: z.object({ ids }),
    annotations: write,
    run: (w, { ids }) => ({ marked: w.markUnknown(ids) }),
  }),
  tool({
    name: "stick",
    title: "Stick a sticker on",
    description: "Stick a sticker on words; a sticker with a new name is made.",
    input: z.object({ sticker, ids }),
    annotations: { ...write, idempotentHint: true },
    run: (w, { sticker, ids }) => w.stick(sticker, ids, true),
  }),
  tool({
    name: "unstick",
    title: "Peel a sticker off",
    description: "Peel a sticker off words (the sticker and the words stay).",
    input: z.object({ sticker, ids }),
    annotations: { ...write, idempotentHint: true },
    run: (w, { sticker, ids }) => w.stick(sticker, ids, false),
  }),
  tool({
    name: "rename_sticker",
    title: "Rename a sticker",
    description: "Rename a sticker. Renamed to another sticker's name, the two become one.",
    input: z.object({ sticker, to: sticker }),
    annotations: { ...write, idempotentHint: true },
    run: (w, { sticker, to }) => ({ sticker: w.renameSticker(sticker, to) }),
  }),
  tool({
    name: "delete_sticker",
    title: "Delete a sticker",
    description: "Delete a sticker and its pile. Its words stay.",
    input: z.object({ sticker }),
    annotations: { ...write, destructiveHint: true, idempotentHint: true },
    run: (w, { sticker }) => (w.deleteSticker(sticker), { deleted: sticker }),
  }),
];

export const CLOSED = "This account's words were deleted from the server (rcfc Settings → Online). Nothing can be read or changed here any more.";

export type Outcome = { ok: true; out: unknown } | { ok: false; closed?: true; error: string };

/** One call: fold the user's log, run, store what it made. A WordbookError is the caller's mistake, said back. */
export async function runTool(db: SqlDb, code: string, run: (w: Wordbook) => unknown): Promise<Outcome> {
  if (await isClosed(db, code)) return { ok: false, closed: true, error: CLOSED };
  const col = new Collection();
  for (const e of await loadEvents(db, code)) col.apply(e as AppEvent);
  const w = new Wordbook(col, new EventFactory(MCP_DEVICE, monotonicClock()));
  let out: unknown;
  try {
    out = run(w);
  } catch (e) {
    if (e instanceof WordbookError) return { ok: false, error: e.message };
    throw e;
  }
  if (w.made.length) await appendEvents(db, code, w.made as WireEvent[]);
  return { ok: true, out };
}
