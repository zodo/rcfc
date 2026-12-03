// English: every key is its own text, so only the counts are here.
import type { Locale } from "./i18n";

const locale: Locale = {
  messages: {
    "all {n} left": { other: "all {n} left" },
    "{n} more": { other: "{n} more" },
    "another {n}?": { other: "another {n}?" },
    "tap for {n} more": { other: "tap for {n} more" },
    "Today's {n} cards again": { one: "Today's card again", other: "Today's {n} again" },
    "tap for today's {n} cards again": { one: "tap for today's card again", other: "tap for today's {n} again" },
    "{n} left": { other: "{n} left" },
    "Stickers for {n} words": { one: "Stickers for {n} word", other: "Stickers for {n} words" },
    'Delete the sticker "{sticker}"? It comes off its {n} words; the words stay.': {
      one: 'Delete the sticker "{sticker}"? It comes off its {n} word; the word stays.',
      other: 'Delete the sticker "{sticker}"? It comes off its {n} words; the words stay.',
    },
    "Restored {n} events, reloading…": { one: "Restored {n} event, reloading…", other: "Restored {n} events, reloading…" },
    "{n} words marked as known": { one: "{n} word marked as known", other: "{n} words marked as known" },
    "Your {n} words are copied to the server": { one: "Your {n} word is copied to the server", other: "Your {n} words are copied to the server" },
    "{n} words to review soon": { one: "{n} word to review soon", other: "{n} words to review soon" },
    "{n} words to learn next": { one: "{n} word to learn next", other: "{n} words to learn next" },
    "Delete {n} words? Their review history is kept for the model.": {
      one: "Delete {n} word? Its review history is kept for the model.",
      other: "Delete {n} words? Their review history is kept for the model.",
    },
    "Deleted {n} words": { one: "Deleted {n} word", other: "Deleted {n} words" },
    "{n} matches": { one: "{n} match", other: "{n} matches" },
    "{n} words": { one: "{n} word", other: "{n} words" },
    "Share my {n} words": { one: "Share my {n} word", other: "Share my {n} words" },
    "Download my {n} words": { one: "Download my {n} word", other: "Download my {n} words" },
    "{n} changes": { one: "{n} change", other: "{n} changes" },
    "{n} rows repeated in the reply": { one: "{n} row repeated in the reply", other: "{n} rows repeated in the reply" },
    "{n} rows couldn't be read ({why})": { one: "{n} row couldn't be read ({why})", other: "{n} rows couldn't be read ({why})" },
    "{n} words added": { one: "{n} word added", other: "{n} words added" },
    "also in {pile}": "also in {pile}",
    "and {n} done in another pile": { one: "and {n} done in another pile", other: "and {n} done in another pile" },
    "{n} cards": { one: "{n} card", other: "{n} cards" },
    "The account with this sync code has {n} words.": { one: "The account with this sync code has {n} word.", other: "The account with this sync code has {n} words." },
    "Your {n} words on this device are added to it for good, and this device stays in step with it from now on.": {
      one: "Your {n} word on this device is added to it for good, and this device stays in step with it from now on.",
      other: "Your {n} words on this device are added to it for good, and this device stays in step with it from now on.",
    },
    "{n} days of words now, all kept by one code.": {"one": "{n} day of words now, all kept by one code.", "other": "{n} days of words now, all kept by one code."},
    "on {n} devices ✓": {"one": "on {n} device ✓", "other": "on {n} devices ✓"},
  },
};
export default locale;
