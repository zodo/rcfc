// Word statuses as Words shows them (new / learning / known). Known needs the
// model's recall a week ahead (`Store.predictAt`), kept here between visits so
// the list, the words file and a reply's plan all read the same.
import { app } from "./app";
import type { Note } from "./domain/collection";
import type { EntityId } from "./domain/ids";
import type { NotesStatus } from "./domain/events";
import { KNOWN_HORIZON_MS, wordStatus, type WordStatus } from "./domain/scheduler";
import { t } from "./i18n/i18n";

/** P(recall) a week ahead per studied card. */
export const weekAhead = new Map<EntityId, number>();

/** A word's status; undefined while its prediction hasn't come yet. */
export function statusOf(n: Note): WordStatus | undefined {
  const { col } = app.store;
  return wordStatus((col.cardsByNote.get(n.id) ?? []).map((id) => col.cards.get(id)!), weekAhead);
}

/** A status as the list writes it, in the app's language. */
export const statusWord = (s: WordStatus): string => (s === "new" ? t("new") : s === "learning" ? t("learning") : t("known"));

/** As `statusOf`, by id; a word not predicted yet counts as learning (never as known). */
export function statusById(id: EntityId): WordStatus {
  const n = app.store.col.notes.get(id);
  return (n && statusOf(n)) ?? "learning";
}

/** Predict a week ahead for these words' cards (default: every word), and write down what changed. */
export async function refreshStatuses(lang?: string | null, noteIds?: readonly EntityId[]): Promise<void> {
  const { store } = app;
  const { col } = store;
  const only = noteIds && new Set(noteIds);
  const cards = col.liveCards().filter((c) => (!lang || col.notes.get(c.note_id)!.lang_pair.from === lang) && (!only || only.has(c.note_id)));
  for (const [id, p] of await store.predictAt(cards, Date.now() + KNOWN_HORIZON_MS)) weekAhead.set(id, p);
  await recordStatuses(new Set(cards.map((c) => c.note_id)));
}

/**
 * Words that became known by the model, or stopped being, since the app last
 * wrote it down (`notes_status`): for the Claude connector, which has no model.
 * Words known by Easy answers alone it sees by itself.
 */
async function recordStatuses(ids: ReadonlySet<EntityId>): Promise<void> {
  const { store } = app;
  const { col } = store;
  const known: EntityId[] = [], unknown: EntityId[] = [];
  for (const id of ids) {
    const n = col.notes.get(id);
    if (!n || n.deleted) continue;
    const cards = (col.cardsByNote.get(id) ?? []).map((c) => col.cards.get(c)!);
    if (wordStatus(cards, new Map()) !== undefined) continue; // new, or known by Easy alone
    const s = statusOf(n);
    if (s === undefined) continue;
    const written = col.seenKnown(id) !== undefined;
    if (s === "known" && !written) known.push(id);
    else if (s !== "known" && n.seen?.known && written) unknown.push(id);
  }
  const events = [];
  if (known.length) events.push(store.factory.make<NotesStatus>("notes_status", { note_ids: known, known: true }));
  if (unknown.length) events.push(store.factory.make<NotesStatus>("notes_status", { note_ids: unknown, known: false }));
  if (events.length) await store.append(events);
}
