// Study: one card at a time, on a pile of paper cards. Tap the card, drag it
// sideways (it turns under your finger) or press Show answer to turn it over,
// then throw it: right = Got it, left = Again (it goes back under the pile),
// up = Easy. Buttons and arrow keys do the same. Once turned, a tap (or Space)
// turns it over again, to look at the other side; the answer stays given.
// Pulled down, a turned card goes into one of three pockets that rise in
// place of the buttons: Explain (straight down, the widest), Edit (down left),
// Share with AI (down right: both faces as text, through the share sheet).
//
// The pile is real: every card has its own spot (a little off, a little
// turned), so taking the top one moves nothing else. Its height is the number
// of cards dealt and left (src/domain/piles.ts); the card under the top one is
// the next card, fixed once shown (StudySession.peek). A finished pile ends on
// the table here: its check is drawn (a blue second one, ×N, once more was
// dealt today), today's cards lie crosswise where it was (they went under the
// pile as they were answered: src/ui/crossed.ts; tapped, they are gone through
// again), and handfuls of words not done today lie aside; tapped, one drops
// onto the table and studying goes on.
// The big button goes back to the table (src/screens/home.ts), where the spot
// keeps the checks; tapping that spot opens this screen again.
import { app, errorText, fullScreen, go, hold, setKeys } from "../app";
import type { Card, Note } from "../domain/collection";
import type { ReviewPayload } from "../domain/events";
import { clozeParts, gappedCloze, isCloze, unbracket } from "../domain/cloze";
import { gapped } from "../domain/gap";
import type { EntityId } from "../domain/ids";
import { pileLabel } from "../domain/labels";
import type { Draw } from "../domain/piles";
import { AHEAD } from "../pictures";
import { codeDue, putOff, shareCode } from "../savecode";
import { StudySession } from "../session";
import { Body, type Pose } from "../ui/body";
import { CHECK_DRAWN, checks } from "../ui/checks";
import { type CrossCard, Crossed } from "../ui/crossed";
import { autoReadScrap } from "../ui/autoread";
import { h, ICON_DOWN, ICON_PEN, ICON_SPEAK, langName, toast } from "../ui/h";
import { marks } from "../ui/marks";
import { relight } from "../ui/light";
import { haptic, seeded } from "../ui/paper";
import { cutout, livePicture } from "../ui/picture";
import { cardShadow } from "../ui/shadow";
import { notesOpen, openNotes } from "../ui/notes";
import { EDGE, Turn } from "../ui/turn";
import { languages, lastLanguage, rememberLanguage } from "./languages";
import { stickerTag } from "./stickers";
import { t, tn } from "../i18n/i18n";
import { refreshStatuses } from "../statuses";

/** Cards drawn under the top one; the pile's shadow stands in for the rest. */
const SHOWN = 6;

type Rating = ReviewPayload["rating"];
/** What a handful on a finished pile deals: more words not done today, or all of a sticker's left. */
type Deal = "more";
/** Where a card goes: -1 Again (left), 1 Got it (right), 2 Easy (up). */
type Dir = -1 | 1 | 2;
const RATING: Record<Dir, Rating> = { [-1]: 1, 1: 3, 2: 4 };

/**
 * Pencil notes on the back of a card teach the throws: each one is gone for
 * good on this device once a card was thrown that way LEARN times.
 */
const LEARN = 3;
const THROWS_KEY = "rcfc:throws";
const NOTE: Record<Dir, { name: string; text: () => string; side: string }> = {
  [-1]: { name: "again", text: () => t("again"), side: "l" },
  1: { name: "good", text: () => t("got it"), side: "r" },
  2: { name: "easy", text: () => t("easy"), side: "u" },
};
function throws(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(THROWS_KEY) ?? "{}") as Record<string, number>;
  } catch {
    return {};
  }
}
/** Pulled down into a pocket (any): the pencil note about them is learnt like a throw. */
const POCKETS_NOTE = "down";
function threw(name: string): void {
  const n = throws();
  n[name] = (n[name] ?? 0) + 1;
  try {
    localStorage.setItem(THROWS_KEY, JSON.stringify(n));
  } catch {
    /* storage unavailable: the notes just stay */
  }
}

const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

/** The pockets a turned card is pulled down into. */
type Pocket = "edit" | "notes" | "share";

/** Both faces of a card as text, for the user's own chat to talk about. */
function shareText(note: Note): string {
  const f = note.fields;
  const memo = [f.memo_target, f.memo_known].map((m) => m?.trim()).filter(Boolean);
  const lang = langName(note.lang_pair.from);
  // A sentence card keeps its brackets: they say what is practised.
  const sentence = isCloze(f.front);
  return [
    sentence ? t("Let's talk about this sentence from my flashcards ({lang}). The parts in [brackets] are what I'm practising:", { lang }) : t("Let's talk about this word from my flashcards ({lang}):", { lang }),
    "",
    `${sentence ? f.front : unbracket(f.front)} — ${f.back}`,
    f.example?.trim() ? t("Example: {text}", { text: f.example.trim() }) : null,
    ...memo.map((m) => t("My note: {text}", { text: m! })),
  ]
    .filter((l) => l !== null)
    .join("\n");
}

/** The undo scrap's arrow, drawn in pencil: back round to the left. */
const ICON_UNDO = '<svg viewBox="0 0 32 24" aria-hidden="true"><path d="M9.6 9.4 C13.4 6.1 20.6 5.6 23.9 10.2 C26.6 14.1 24.3 19.3 18.2 19.6" /><path d="M8.9 4.3 L9.4 9.8 L14.8 9.1" /></svg>';

const ICON_BACK = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>';

/** Study a pile: a sticker's (`label:7`), or a language's ("es"; default: the last one studied). */
export async function study(want?: string): Promise<void> {
  const label = want === undefined ? undefined : pileLabel(want);
  let pile: string;
  if (label !== undefined && app.store.col.labelNotes(label).length) pile = want!;
  else {
    const langs = languages();
    const wanted = label === undefined ? (want ?? lastLanguage()) : lastLanguage();
    const lang = wanted && langs.includes(wanted) ? wanted : langs[0];
    if (!lang) return go.home();
    rememberLanguage(lang);
    pile = lang;
  }
  const s = new StudySession(app.store, pile);
  const from = app.opening?.pile === s.pile ? app.opening : null;
  app.opening = null;
  if (!(await s.startNow())) {
    fullScreen(h("p", { class: "muted center" }, t("Preparing…")));
    await s.start();
  }
  const table = new Table(s);
  table.next();
  if (from) table.dropIn(from.rect, from.copy);
}

interface Faces {
  /** The side lying up, and the one underneath (its content stays hidden until turned over). */
  front: HTMLElement;
  back: HTMLElement;
  answer: HTMLElement;
  say: () => void;
  forward: boolean;
}

/**
 * One card per word, like a real one: the studied language on the white side
 * (word, pronunciation, example), the known language and the picture on the
 * cream side, and on a reverse card the example with the word blanked out.
 * A forward card lies white side up, a reverse card cream side up. A cloze
 * (a sentence card) lies cream side up too: the translation, the picture and
 * the sentence with its blanks; its white side is the whole sentence.
 * `covered`: the card under the top one (its picture, if it comes now, is put
 * in place, not brought in over the top card).
 */
function faces(card: Card, note: Note, picTilt: "l" | "r", covered = false): Faces {
  const lang = note.lang_pair;
  const forward = card.template === "forward";
  const sentence = card.template === "cloze";
  const spoken = unbracket(note.fields.front);
  const say = () => void app.speech.say(spoken, lang.from);
  const speakBtn = (label: string, onclick: () => void, cls = "speak") => {
    if (!app.speech.canSay(lang.from)) return null;
    const b = h("button", { class: cls, "aria-label": label, title: label, onclick });
    b.innerHTML = ICON_SPEAK;
    return b;
  };
  const example = sentence ? undefined : note.fields.example?.trim();
  /** The user's own note on a side, in pencil. */
  const memo = (text: string | undefined, l: string) => (text?.trim() ? h("div", { class: "memo", lang: l }, text.trim()) : null);
  const target = [
    sentence
      ? h("div", { class: "face sentence", lang: lang.from }, ...clozeParts(note.fields.front).map((p) => (p.blank ? h("b", {}, p.text) : p.text)), speakBtn(t("Pronounce"), say, "speak inline"))
      : h("div", { class: "face", lang: lang.from }, note.fields.front, speakBtn(t("Pronounce"), say, "speak inline")),
    example ? h("div", { class: "example", lang: lang.from }, example, speakBtn(t("Say the example"), () => void app.speech.say(example, lang.from), "speak small")) : null,
    memo(note.fields.memo_target, lang.from),
  ];
  // A reverse card's cream side also gets the example with the word blanked out (a cloze):
  // the translation says which word, the sentence which form. The white side shows it whole.
  const gaps = sentence ? gappedCloze(note.fields.front) : forward ? null : gapped(note.fields.front, example, lang.from);
  const cloze = gaps ? h("div", { class: "example cloze", lang: lang.from }, ...gaps.flatMap((p, i) => (i ? [h("span", { class: "gap" }), p] : [p]))) : null;
  const known = [
    note.picture ? cutout(note.picture.key, picTilt) : note.noPicture ? null : livePicture(note.id, picTilt, covered),
    h("div", { class: sentence ? "face sentence" : "face", lang: lang.to }, note.fields.back),
    cloze,
    memo(note.fields.memo_known, lang.to),
  ];
  const up = forward ? target : known;
  up.find((e) => e?.classList.contains("face"))!.classList.add("prompt");
  const answer = h("div", { class: "answer hidden" }, ...(forward ? known : target));
  const side = (geom: "front" | "back", lng: "target" | "known") => `side ${geom} ${lng}`;
  const front = h("div", { class: side("front", forward ? "target" : "known") }, ...up, h("div", { class: "shade" }));
  const back = h("div", { class: side("back", forward ? "known" : "target") }, answer, h("div", { class: "shade" }));
  return { front, back, answer, say, forward };
}

/**
 * The pile's name in the top bar, as the table shows it: a language printed on
 * the table, a sticker on its own coloured paper (the band round its bundle).
 */
function pileName(s: StudySession): HTMLElement {
  const l = s.label !== undefined ? app.store.col.liveLabel(s.label) : undefined;
  if (l) return h("div", { class: "study-pile" }, stickerTag(l));
  return h("div", { class: "study-pile" }, h("span", { class: "study-lang" }, s.lang ? langName(s.lang) : ""));
}

/** The study screen: the pile, the top card and the buttons, kept while cards come and go. */
class Table {
  readonly el: HTMLElement;
  private readonly pile: HTMLElement;
  private readonly pileShadow = h("div", { class: "pile-shadow" });
  /** Today's cards from this pile, crosswise under it. */
  private readonly crossed: Crossed;
  private readonly controls: HTMLElement;
  /** Cards shown so far; card number i lies at pose(i). */
  private n = -1;
  private left = 1;
  private readonly seed = Math.floor(Math.random() * 1e6);
  private peekId: EntityId | null = null;
  /** The pile has been on screen: cards coming into view further down fade in from now on. */
  private shown = false;
  /** Says the top card's word if its word side is up (when reading by itself is switched on). */
  private sayUp: (() => void) | null = null;
  /** Takes back the last answer (StudySession.undo): there while there is one. */
  private readonly undoBtn: HTMLElement;
  /** How the last answered card left: which way, and the time looked at before. */
  private lastThrow: { dir: Dir; spentMs: number } | null = null;
  /** The next card's spot under the top one appears at once (an undone card came back over it). */
  private instant?: number;

  constructor(private s: StudySession) {
    const back = h("button", { class: "icon back", "aria-label": t("Back"), onclick: () => go.home() });
    back.innerHTML = ICON_BACK;
    this.undoBtn = h("button", { class: "undo-scrap off", type: "button", "aria-label": t("Take back the last card"), title: t("Take back the last card"), tabindex: "-1", onclick: () => void this.undo() });
    this.undoBtn.innerHTML = ICON_UNDO;
    this.pile = h("div", { class: "pile" }, this.pileShadow);
    this.crossed = new Crossed(this.pile, this.seed);
    this.pile.prepend(this.crossed.el);
    this.controls = h("div", { class: "controls" });
    this.el = h(
      "section",
      { class: "study" },
      h("div", { class: "glow", "data-light": "-3" }),
      h("div", { class: "study-top" }, back, pileName(s), h("div", { class: "study-top-end" }, this.undoBtn, autoReadScrap((on) => on && this.sayUp?.()))),
      this.pile,
      this.controls,
    );
    fullScreen(this.el);
    // Tilt light (startTilt) is off: the phone's motion sensor isn't read.
  }

  /** Today's cards have been laid crosswise under the pile. */
  private laid = false;

  /** The undo scrap there or not: laid down on the table when it comes. */
  private showUndo(on: boolean): void {
    const b = this.undoBtn;
    if (on === !b.classList.contains("off")) return;
    b.classList.toggle("off", !on);
    b.tabIndex = on ? 0 : -1;
    if (on && !matchMedia("(prefers-reduced-motion: reduce)").matches)
      b.animate([{ opacity: 0, translate: "0 -6px", rotate: "-9deg" }, { opacity: 1, translate: "0 0", rotate: "0deg" }], { duration: 220, easing: "cubic-bezier(.2,.8,.3,1.1)" });
  }

  private undoing = false;

  /**
   * The last answer taken back (a misthrown card): it is gone as if never
   * given, and the card comes back in on top from where it left, turned over as
   * it was, to be thrown again. The card on top goes back under it, where it
   * lay; a finished pile is open again.
   */
  private async undo(): Promise<void> {
    // Only while the scrap is there: from a throw until the next card is down, that answer is still being saved.
    if (this.undoing || this.dealing || this.undoBtn.classList.contains("off") || !this.s.canUndo()) return;
    const thrown = this.lastThrow;
    this.undoing = true;
    haptic("tap");
    this.undoBtn.classList.add("turning"); // turned over as it goes
    let id: EntityId | null;
    try {
      id = await this.s.undo();
    } catch (e) {
      toast(t("Could not take it back: {error}", { error: errorText(e) }));
      return;
    } finally {
      this.undoing = false;
      this.undoBtn.classList.remove("turning");
    }
    if (id === null || !this.el.isConnected) return;
    this.lastThrow = null;
    setKeys(null);
    for (const el of this.pile.querySelectorAll(".flashcard")) el.remove(); // the top card is back under it, a thrown one still flying is gone
    const finished = this.pile.querySelector(".finish");
    if (finished) {
      finished.remove();
      this.dropCode();
      this.crossed.show(this.crossCards());
      this.shown = false; // the pile comes whole
    } else if (this.s.crossed().length < this.crossed.size) this.crossed.takeBack(thrown?.dir === 2 ? "top" : "right");
    // The cards under it drop one spot: only the colours of the deeper ones show, the new one under the top shows its face.
    for (const sheet of this.pile.querySelectorAll(".under > .sheet")) sheet.replaceChildren();
    this.peekId = null;
    this.n = Math.max(-1, this.n - 2);
    this.instant = this.n + 2;
    this.s.keepTurned(id, thrown?.spentMs ?? 0);
    this.next();
    const el = this.pile.querySelector<HTMLElement>(".flashcard");
    if (!el || !thrown || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // In from where it left: the side it was thrown or tucked to, or the top.
    const box = this.pile.getBoundingClientRect();
    const from = thrown.dir === 2 ? `${(box.width * 0.1).toFixed(0)}px ${(-box.bottom - 40).toFixed(0)}px` : `${(thrown.dir * (innerWidth / 2 + box.width * 0.6)).toFixed(0)}px ${(-box.height * 0.04).toFixed(0)}px`;
    el.animate([{ translate: from, rotate: `${thrown.dir === 2 ? -4 : thrown.dir * 14}deg` }, { translate: "0 0", rotate: "0deg" }], { duration: 380, easing: "cubic-bezier(.2,.85,.3,1.04)" });
    window.setTimeout(() => haptic("thud"), 330);
  }

  next(): void {
    if (!this.el.isConnected) return; // closed while an answer was saving
    if (!this.laid) {
      this.laid = true;
      this.crossed.show(this.crossCards());
    }
    const n = this.s.next();
    if (!n) {
      this.finish(); // finished now, or opened from its finished spot
      return;
    }
    this.n++;
    this.show(n.pick, n.left);
  }

  /**
   * The pile is finished (just now, or when opened from its spot on the
   * table): its check is drawn where it lay, and today's cards, crosswise
   * under the pile until now, move into the room under it: a tap gathers them
   * up and goes through them again. Beside them lie handfuls of words not done
   * today: more, and on a sticker with more than that left, all of them. The
   * way out is the big button. Every handful finished draws the bonus check,
   * ×N from the second.
   */
  private finish(): void {
    const s = this.s;
    const rounds = s.rounds();
    const done = s.doneToday().length;
    const crossed = s.crossed();
    this.left = 0;
    this.sayUp = null;
    this.syncPile();
    delete this.el.dataset.left;
    this.showUndo(s.canUndo());
    const fresh = s.answered > 0; // finished just now: the check is drawn in, the cards move over
    // Today's words known now or no longer, written down for the Claude connector.
    if (fresh) void refreshStatuses(null, [...new Set(s.doneToday().map((id) => app.store.col.cards.get(id)?.note_id ?? 0))]).catch(() => {});
    const title = h("div", { class: "finish-title" }, !done ? t("Nothing due") : rounds ? t("Bonus done") : t("Done for today"));
    const fin = h("div", { class: "finish" }, done ? checks(rounds, fresh, this.seed) : null, title);
    // Words not done today: more (a language's pile; a sticker's showed all its words).
    const more = s.moreCount();
    const offers: { kind: Deal; cards: string; note: string }[] = [];
    if (more) offers.push({ kind: "more", cards: `+${more}`, note: rounds ? tn(more, "another {n}?") : tn(more, "tap for {n} more") });
    let hands: HTMLElement | null = null;
    if (offers.length) {
      hands = h(
        "div",
        { class: "handfuls" },
        ...offers.map((o) => {
          const hand: HTMLElement = h(
            "button",
            { class: `handful ${o.kind}`, onclick: () => void this.handful(hand, o.kind) },
            h("span", { class: "handful-cards", "aria-hidden": "true" }, o.cards),
            h("span", { class: "handful-note" }, o.note),
          );
          return hand;
        }),
      );
      fin.append(hands);
    }
    // The big button first: the pile's room is measured below, and opened from the table there were no buttons yet.
    this.controls.replaceChildren(h("button", { class: "primary wide big", onclick: () => go.home() }, t("Back to the table")));
    this.pile.append(fin);
    if (crossed.length) {
      // Today's cards move into the room between the title and the handfuls.
      const box = this.pile.getBoundingClientRect();
      // Layout boxes, not the screen's: the handfuls are still in their lay-down animation (moved and turned).
      // Under the cards is their note ("tap for today's N again"): its line is kept free above the handfuls.
      const NOTE = 30;
      const top = title.offsetTop + title.offsetHeight + 12; // their turned corners stay clear of the title
      const bottom = (hands ? hands.offsetTop - 18 : box.height - 40) - NOTE;
      const at = this.crossed.fit(top, bottom);
      this.crossed.moveTo(at.dy, at.s, !fresh);
      const y = box.height / 2 + at.dy - at.h / 2;
      const n = crossed.length;
      const tap = h("button", { class: "cross-tap", "aria-label": tn(n, "Today's {n} cards again"), onclick: () => void this.again(crossed) });
      Object.assign(tap.style, { left: `${(box.width - at.w) / 2}px`, top: `${y}px`, width: `${at.w}px`, height: `${at.h}px` });
      const note = h("div", { class: "cross-note" }, tn(n, "tap for today's {n} cards again"));
      note.style.top = `${y + at.h + 10}px`;
      fin.append(tap, note);
    }
    if (fresh && done) setTimeout(() => haptic("double"), CHECK_DRAWN);
    if (fresh && done && !rounds) void this.askCode();
    setKeys((e) => {
      if (undoKey(e)) {
        e.preventDefault();
        void this.undo();
        return;
      }
      if (e.key !== "Enter" || this.codeSlip) return;
      e.preventDefault();
      go.home();
    });
  }

  private codeSlip: { el: HTMLElement; release: () => void } | null = null;

  /**
   * The day's first finish, on one phone that hasn't saved its sync code
   * (src/savecode.ts): a slip lies over "Back to the table" until it's saved
   * or put off (back too). Studying on takes it away unanswered.
   */
  private async askCode(): Promise<void> {
    const due = await codeDue(app.store);
    if (!due || !this.el.isConnected || this.codeSlip || !this.controls.querySelector(".big")) return;
    const off = (unhold: boolean) => {
      if (this.codeSlip?.el !== el) return;
      this.codeSlip = null;
      if (unhold) release();
      el.classList.remove("show");
      setTimeout(() => el.remove(), 250);
    };
    const save = h(
      "button",
      {
        type: "button",
        class: "primary",
        onclick: () =>
          void shareCode(app.store, app.sync.code).then((how) => {
            if (!how) return; // closed without sharing: the slip stays
            toast(how === "copied" ? t("Copied. Paste it somewhere other than this device") : t("Saved. It's also in Settings"));
            off(true);
          }),
      },
      t("Save it"),
    );
    const later = h("button", { type: "button", class: "link", onclick: () => (void putOff(app.store), off(true)) }, t("Not now"));
    const el = h(
      "div",
      { class: "code-slip", role: "dialog", "aria-label": t("Save your sync code") },
      h("p", {}, tn(due.days, "{n} days of words now, all kept by one code."), " ", t("Save it somewhere other than this device.")),
      h("div", { class: "code-acts" }, later, save),
    );
    const release = hold(() => (void putOff(app.store), off(false)));
    this.codeSlip = { el, release };
    this.controls.append(el);
    setTimeout(() => el.classList.add("show"), CHECK_DRAWN);
  }

  /** Studying goes on: the slip goes, asked again next time. */
  private dropCode(): void {
    const c = this.codeSlip;
    if (!c) return;
    this.codeSlip = null;
    c.release();
    c.el.remove();
  }

  private dealing = false;

  /** A handful is taken: dealt onto the table where it lay (today's cards go back under it), and studying goes on. */
  private async handful(from: HTMLElement, kind: Deal): Promise<void> {
    if (this.dealing) return;
    this.dealing = true;
    const at = from.getBoundingClientRect();
    try {
      await this.s.more();
    } catch (e) {
      toast(t("Could not deal: {error}", { error: errorText(e) }));
      return;
    } finally {
      this.dealing = false;
    }
    if (!this.el.isConnected) return;
    this.pile.querySelector(".finish")?.remove();
    this.crossed.tuck();
    this.shown = false; // the pile comes whole
    this.next();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // The new pile comes from the handful, moved and turned only, never scaled (the pile's many layers
    // lag on Android); today's cards stay where they lie, so the pile's cards move, not the pile.
    const box = this.pile.getBoundingClientRect();
    const dx = at.left + at.width / 2 - (box.left + box.width / 2), dy = at.top + at.height / 2 - (box.top + box.height / 2);
    for (const el of this.pile.children as HTMLCollectionOf<HTMLElement>) {
      if (el === this.crossed.el) continue;
      el.animate([{ translate: `${dx}px ${dy}px`, rotate: "-6deg" }, { translate: "0 0", rotate: "0deg" }], { duration: 420, easing: "cubic-bezier(.25,.8,.35,1)" });
    }
    window.setTimeout(() => haptic("thud"), 380);
  }

  /**
   * Today's cards tapped: they stand up into the pile, turning over to the
   * side they lie on there, and are gone through again, the top of the stack
   * (the latest answered) first. The real pile fades in over them.
   */
  private async again(cards: EntityId[]): Promise<void> {
    if (this.dealing) return;
    this.dealing = true;
    this.pile.querySelector(".finish")?.remove();
    haptic("tick");
    const order = [...cards].reverse();
    // The top one turns into the card as study will draw it (same face, picture and tilt), the others into their side's colour and word.
    const lie = order.map((id, k) => (k === 0 ? this.topFace(id) : null) ?? this.lieCard(id)).filter((c): c is CrossCard | HTMLElement => c !== null);
    const p = this.pose(this.n + 1); // where the top card will lie
    const clear = await this.crossed.gather(lie, `translate(${p.x}px, ${p.y}px) rotate(${p.r}deg) scale(1)`);
    this.dealing = false;
    if (!this.el.isConnected) return clear();
    // The stand-in stays over the real card until the real one's picture is there: a new image shows only
    // once decoded (in Safari a few frames late), and the card without it looked like another card.
    this.crossed.el.style.zIndex = "30";
    this.s.againThese(order);
    this.shown = false; // the pile comes whole
    this.next();
    await picturesShown(this.pile.querySelector(".flashcard"), 700);
    clear();
    this.crossed.el.style.zIndex = "";
  }

  /** A card's face as the next card shown on top draws it (`show`), for a stand-in that becomes it unseen. */
  private topFace(id: EntityId): HTMLElement | null {
    const card = app.store.col.cards.get(id);
    const note = card && app.store.col.notes.get(card.note_id);
    if (!card || !note) return null;
    const f = faces(card, note, (this.n + 1) % 2 ? "r" : "l").front;
    f.setAttribute("aria-hidden", "true");
    return f;
  }

  /** How a card lies in the pile, in a word: its question side (a forward card the word, a reverse or sentence card the translation). */
  private lieCard(id: EntityId): CrossCard | null {
    const card = app.store.col.cards.get(id);
    const note = card && app.store.col.notes.get(card.note_id);
    if (!card || !note) return null;
    const forward = card.template === "forward";
    return { known: !forward, text: forward ? note.fields.front : note.fields.back, lang: forward ? note.lang_pair.from : note.lang_pair.to };
  }

  /** How an answered card lies crosswise: the side that was up when it was answered (its answer side). */
  private crossCard(id: EntityId): CrossCard | null {
    const card = app.store.col.cards.get(id);
    const note = card && app.store.col.notes.get(card.note_id);
    if (!card || !note) return null;
    const forward = card.template === "forward";
    return { known: forward, text: forward ? note.fields.back : unbracket(note.fields.front), lang: forward ? note.lang_pair.to : note.lang_pair.from };
  }

  /** Today's cards as they lie crosswise, the latest last (on top, where each answered card landed). */
  private crossCards(): CrossCard[] {
    return this.s
      .crossed()
      .map((id) => this.crossCard(id))
      .filter((c): c is CrossCard => c !== null);
  }

  /**
   * Opened from the table: the tapped pile is picked up and leaves through
   * the top of the screen (`copy`, a copy of it at `from`, where it lay), then
   * the study pile is brought in and laid down like a picture on the card in
   * the editor. Never one grown into the other: that dropped frames on
   * Android (the study pile is many layers) and showed their faces differ.
   * Nothing waits for it.
   */
  dropIn(from: DOMRect, copy: HTMLElement): void {
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const stand = h("div", { class: "pile-lift", "aria-hidden": "true" }, copy);
    Object.assign(stand.style, { left: `${from.left}px`, top: `${from.top}px`, width: `${from.width}px`, height: `${from.height}px` });
    document.body.append(stand);
    stand.animate([{ transform: "none" }, { transform: `translate(0, ${-(from.bottom + 60)}px) rotate(-4deg)` }], { duration: 230, easing: "cubic-bezier(0.5, 0, 0.75, 0)", fill: "forwards" }).onfinish = () => stand.remove();
    // Brought in and laid down along the path the card editor lays a picture on the card (src/ui/sketch.ts
    // bringIn): from past the top right, turning as it slows over its place, hovering, coming down. Only moved
    // and turned: scaled (the picture is, near the lens) or with blurred shadows, the pile's many layers lagged
    // on Android and shimmered when the scaling ended.
    const box = this.pile.getBoundingClientRect();
    const x = box.width * 0.25, y = -(box.bottom + box.height * 0.4 + 60);
    const MS = 820, T = 0.45, DELAY = 30; // it starts far above: on its way while the old pile leaves, the table never stands empty
    this.pile.animate(
      [
        { transform: `translate(${x}px, ${y}px) rotate(12deg)` },
        { transform: "translate(6px, -14px) rotate(-2deg)", offset: T, easing: "cubic-bezier(.2,.6,.35,1)" },
        { transform: "translate(2px, -4.7px) rotate(-0.7deg)", offset: T + (0.8 - T) * 0.55, easing: "ease-in" },
        { transform: "none", offset: 0.8, easing: "ease-out" },
        { transform: "translate(0, 1px)", offset: 0.88 },
        { transform: "none" },
      ],
      { duration: MS, delay: DELAY, easing: "cubic-bezier(.45,.05,.55,.95)", fill: "backwards" },
    );
    // It lands where its fall ends (keyframe T, which the overall easing brings to 47% of the time); the
    // hover and settle after it read as a little bounce.
    window.setTimeout(() => haptic("thud"), DELAY + MS * 0.473);
    for (const e of this.el.children) if (e !== this.pile) e.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: 120, fill: "backwards" });
  }

  /** Each card's own spot in the pile. */
  pose(i: number): Pose {
    const r = seeded(this.seed + i * 7919);
    return { x: (r() - 0.5) * 10, y: (r() - 0.5) * 8, r: (r() - 0.5) * 5 };
  }

  /**
   * The cards under the top one, keyed by their number; `instant` appears
   * without fading in. Each lies with its own side up: white (studied
   * language) or cream (known language), fixed once its edge shows.
   */
  private syncPile(instant?: number): void {
    const want = Math.min(SHOWN, this.left - 1);
    const faces = this.s.faces(want);
    const have = new Map([...this.pile.querySelectorAll<HTMLElement>(".under")].map((el) => [Number(el.dataset.i), el]));
    for (const [i, el] of have) if (i <= this.n || i > this.n + want) el.remove();
    for (let d = 1; d <= want; d++) {
      const i = this.n + d;
      let el = have.get(i);
      if (!el?.isConnected) {
        const p = this.pose(i);
        el = h("div", { class: "under" }, h("div", { class: "sheet" }));
        el.dataset.i = String(i);
        el.style.transform = `translate(${p.x}px,${p.y}px) rotate(${p.r}deg)`;
        this.pile.prepend(el);
        if (i !== instant && this.shown) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300 }); // a card further down comes into view (not when the pile first appears: it comes whole)
      }
      el.firstElementChild!.classList.toggle("known", faces[d - 1] === "reverse");
      el.style.zIndex = String(10 - d);
      el.dataset.light = (d * 0.25).toFixed(2);
    }
    // The pile's own shadow: deeper while it's thick, lighter as it shrinks.
    const d = Math.min(Math.max(0, this.left - 1), 40) * 0.12;
    this.pileShadow.style.boxShadow = this.left > 1 ? `0 ${(1 + d).toFixed(1)}px ${(2 + d * 2.5).toFixed(1)}px rgb(var(--shadow) / ${(0.14 + d * 0.012).toFixed(3)})` : "none";
    relight(this.el);
    this.shown = true;
  }

  /** The card right under the top one shows the next card's front, so dragging the top away uncovers it. */
  private showPeek(): void {
    const id = this.s.peek();
    const sheet = this.pile.querySelector<HTMLElement>(`.under[data-i="${this.n + 1}"] > .sheet`);
    if (!sheet || id === this.peekId) return;
    this.peekId = id;
    sheet.replaceChildren();
    const card = id === null ? undefined : app.store.col.cards.get(id);
    const note = card && app.store.col.notes.get(card.note_id);
    if (!card || !note) return;
    const f = faces(card, note, "l", true).front;
    f.classList.add("peek");
    f.querySelector(".face")?.classList.remove("prompt"); // only the top card's prompt is "the prompt"
    sheet.append(f);
  }

  private show(pick: Draw, left: number): void {
    const { store } = app;
    const s = this.s;
    const card = store.col.cards.get(pick.card)!;
    const note = store.col.notes.get(card.note_id)!;
    if (!note.picture) void app.pictures.ensure(note.id); // no picture yet: draw one for next time
    const coming = s.upcoming(AHEAD);
    void app.pictures.ahead(coming); // and for the cards coming up
    void app.speech.ahead([card.id, ...coming]); // their word and example, so they speak at once
    void app.summaries.ahead([card.id, ...coming]); // and their notes
    this.left = left;
    this.showUndo(s.canUndo());
    this.el.dataset.left = String(left); // for the smoke test: the pile's thickness shows it
    // The top card was the peeked one in most cases; otherwise it takes that spot anyway.
    this.pile.querySelector(`.under[data-i="${this.n}"]`)?.remove();
    this.peekId = null;

    const f = faces(card, note, this.n % 2 ? "r" : "l");
    if (pick.kind === "new") f.front.append(h("div", { class: "new-note" }, t("New word")));
    const thrown = throws();
    for (const dir of [-1, 1, 2] as Dir[]) if ((thrown[NOTE[dir].name] ?? 0) < LEARN) f.back.append(h("div", { class: `note ${NOTE[dir].side}`, "aria-hidden": "true" }, NOTE[dir].text()));
    /** Not learnt yet: the card bounces with its pencil note when it turns, as when the tab is tapped. */
    const learning = (thrown[POCKETS_NOTE] ?? 0) < LEARN;
    const shRest = h("div", { class: "sh rest", "data-light": "0.6" });
    const shLift = h("div", { class: "sh lift", "data-light": "1.7" });
    const shadow = h("div", { class: "shs" }, shRest, shLift);
    // Each face's bottom edge, shaded with it while it turns.
    const lip = (geom: "front" | "back", side: HTMLElement) => h("div", { class: `lip ${geom}${side.classList.contains("known") ? " known" : ""}` }, h("div", { class: "shade" }));
    const flipper = h("div", { class: "flipper" }, f.front, f.back, lip("front", f.front), lip("back", f.back), h("div", { class: "rim l" }), h("div", { class: "rim r" }));
    const stamps = { good: h("div", { class: "stamp good" }, t("got it")), again: h("div", { class: "stamp again" }, t("again")), easy: h("div", { class: "stamp easy" }, t("easy")) };
    const pullHint = h("div", { class: "pull-hint", "aria-hidden": "true" }, t("pull the card down ↓"));
    // Pulled down before it is turned: not yet (the pockets are for a card whose answer was seen).
    const notYet = h("div", { class: "pull-hint", "aria-hidden": "true" }, t("turn it over first"));
    const el = h("div", { class: "flashcard" }, shadow, flipper, stamps.good, stamps.again, stamps.easy, pullHint, notYet);
    el.style.zIndex = "20";
    this.pile.append(el);
    const body = new Body(el, this.pile.offsetWidth, this.pile.offsetHeight, shRest, shLift);
    shRest.append(cardShadow(body.w, body.h, "rest"));
    shLift.append(cardShadow(body.w, body.h, "lift"));
    const turn = new Turn(flipper, shadow, [...el.querySelectorAll<HTMLElement>(".shade")], body.w);
    body.home = this.pose(this.n);
    Object.assign(body, body.home);
    body.render();
    this.syncPile(this.instant);
    this.instant = undefined;
    this.showPeek();
    requestAnimationFrame(() => this.crossed.settle()); // the pile's size, now its buttons are in

    // Back from the card editor: still turned over, the editing not counted.
    const spent = s.takeTurned(card.id);
    const shownAt = performance.now() - (spent ?? 0);
    let revealed = false;
    let busy = false;

    // Pulled down, the turned card goes into a pocket: they rise in place of the buttons.
    // The tab between the buttons raises them to be tapped, and shows the pull: the card bounces
    // with a pencil note. A touch on the card puts them down, and the pull goes on as usual.
    const icon = (svg: string) => {
      const i = h("span", { class: "pocket-icon" });
      i.innerHTML = svg;
      return i;
    };
    const pocket = (p: Pocket, ...content: (Node | string)[]) => h("button", { class: `secondary pocket ${p}`, type: "button", tabindex: "-1", onclick: () => tapped(p) }, ...content);
    const pocketEls: Record<Pocket, HTMLElement> = {
      edit: pocket("edit", icon(ICON_PEN), h("span", {}, t("Edit"))),
      notes: pocket("notes", h("span", {}, t("Explain"))),
      share: pocket("share", marks(16), h("span", {}, t("Share with AI"))),
    };
    const pockets = h("div", { class: "pockets", "aria-hidden": "true" }, pocketEls.edit, pocketEls.notes, pocketEls.share);
    const putPockets = () => this.controls.replaceChildren(ratings, pockets);
    const tab = h("button", { class: "secondary pockets-tab", type: "button", "aria-label": t("Explain, edit, share"), title: t("Explain, edit, share"), onclick: () => openPockets() });
    tab.innerHTML = ICON_DOWN;
    const reveal = h("button", { class: "secondary wide big", onclick: () => doReveal() }, t("Show answer"));
    const again = h("button", { class: "rate r1", onclick: () => answer(-1) }, t("Again"));
    const gotIt = h("button", { class: "rate r3", onclick: () => answer(1) }, t("Got it"));
    const ratings = h("div", { class: "ratings two tabbed" }, again, tab, gotIt);
    this.dropCode();
    this.controls.replaceChildren(reveal);
    this.controls.classList.remove("pocketing");

    /** Where the card is turning to, in degrees: every turn adds half a turn the same way. */
    let angle = 0;
    /** Only the side lying up shows its pencil, and neither while turning: browsers draw a face-down side's pencil through the card. */
    const settled = () => {
      el.classList.remove("turning");
      el.dataset.up = Math.round(angle / 180) % 2 ? "back" : "front";
    };

    /** Turn the card over (towards `side`: 1 = to the right), from wherever a drag left it. */
    const doReveal = (side: 1 | -1 = 1) => {
      if (revealed || busy) return;
      revealed = true;
      haptic("tap");
      el.classList.add("turned");
      f.answer.classList.remove("hidden");
      angle = side * 180;
      el.classList.add("turning");
      turn.to(angle, { done: () => (el.classList.add("noted"), settled(), learning && setTimeout(bounce, 350)) });
      putPockets();
      if (!f.forward) this.sayUp?.(); // the word side just came up
    };

    /** After the answer was shown: turn the card over again, onwards the same way. */
    const turnAgain = () => {
      if (!revealed || busy) return;
      haptic("tap");
      angle += Math.sign(angle) * 180;
      el.classList.add("turning");
      turn.to(angle, { done: settled });
    };

    // Stamps ink in while dragging; the matching button rises.
    let hot = 0;
    const ink = (x: number, y: number) => {
      if (!revealed) return;
      if (pocketing) x = y = 0; // going into a pocket rates nothing
      const up = -y > Math.abs(x);
      const p = up ? 0 : clamp((Math.abs(x) - 18) / 90, 0, 1), pu = up ? clamp((-y - 18) / 100, 0, 1) : 0;
      stamps.good.style.opacity = String(x > 0 ? p : 0);
      stamps.again.style.opacity = String(x < 0 ? p : 0);
      stamps.easy.style.opacity = String(pu);
      stamps.good.style.transform = `rotate(-12deg) scale(${1.25 - 0.25 * (x > 0 ? p : 0)})`;
      stamps.again.style.transform = `rotate(10deg) scale(${1.25 - 0.25 * (x < 0 ? p : 0)})`;
      stamps.easy.style.transform = `rotate(-4deg) scale(${1.25 - 0.25 * pu})`;
      const now = p > 0.5 ? Math.sign(x) : 0;
      if (now !== hot) {
        hot = now;
        again.classList.toggle("hot", hot === -1);
        gotIt.classList.toggle("hot", hot === 1);
      }
    };
    // Where the card goes if let go now: 0 = back to its spot.
    const zone = (): Dir | 0 => {
      if (!revealed || pocketing) return 0;
      const x = body.x - body.home.x, y = body.y - body.home.y;
      if (-y > Math.abs(x)) return -y > body.h * 0.22 ? 2 : 0;
      return Math.abs(x) > body.w * 0.33 ? (Math.sign(x) as Dir) : 0;
    };
    const settle = () => {
      const { x, y, r } = body.home;
      body.unpivot();
      body.spring({ x, y, r, lift: 0 }, { k: 380, c: 22, onFrame: () => ink(body.x - x, body.y - y) });
    };

    /*
     * Pulled down past POCKET_IN of its height (and more down than sideways), the card is
     * carried to the pockets: it shrinks once to a pocket's width and snaps into the one the
     * finger points at (left, straight down, right of where it was picked up), hanging half
     * inside it. Sideways it hops between them; pulled back up past POCKET_OUT it grows back
     * into the finger. Before that the pockets rise with the pull, from their tops peeking out
     * at the bottom. While over the pockets the card's pose is a WAAPI animation (transform
     * only, a scale set once per move, never per frame): the finger only picks.
     */
    // A side pocket takes a long sideways pull: a quick one down lands in Notes, not Edit.
    const POCKET_IN = 0.14, POCKET_OUT = 0.08, POCKET_SIDE = 0.35;
    let pocketing = false;
    let inPocket: Pocket | null = null;
    let pose: Animation | null = null;
    const paperOf = (): "cream" | "white" => (f.forward ? "cream" : "white");
    /** The card's transform hanging in pocket `p` (sunk: all the way in). */
    const inPose = (p: Pocket, sunk = false) => {
      const pk = pocketEls[p];
      const c = this.controls.getBoundingClientRect(), pb = this.pile.getBoundingClientRect();
      // As wide as a third of the pockets' row, whichever pocket it hangs in (one scale per move).
      const k = (((pockets.offsetWidth - 20) / 3.5) * 0.92) / body.w;
      // Where the pockets stand up: in place of the buttons (style.css .pockets --up), the hot one 8px higher.
      const top = c.bottom - 22 - pockets.offsetHeight + pk.offsetTop - 8;
      const x = c.left + pockets.offsetLeft + pk.offsetLeft + pk.offsetWidth / 2 - (pb.left + pb.width / 2);
      const y = top - (sunk ? -0.55 : 0.2) * k * body.h - (pb.top + pb.height / 2);
      const r = p === "edit" ? -7 : p === "share" ? 7 : body.home.r * 0.5;
      return `translate(${x.toFixed(1)}px,${y.toFixed(1)}px) rotate(${r}deg) scale(${k.toFixed(3)})`;
    };
    /** Move the card's pose to `to`, from wherever it is now (mid-move too). */
    const poseTo = (to: string, opt: KeyframeAnimationOptions, done?: () => void) => {
      const from = pose ? getComputedStyle(el).transform : body.css();
      pose?.cancel();
      const a = el.animate([{ transform: from }, { transform: to }], { ...opt, fill: "forwards" });
      pose = a;
      if (done) a.onfinish = done;
    };
    /** Off the pockets' animation: the card is where Body puts it. */
    const unpose = () => {
      pose?.cancel();
      pose = null;
      body.render();
    };
    const pickPocket = (p: Pocket) => {
      if (p === inPocket) return;
      inPocket = p;
      for (const [k, e] of Object.entries(pocketEls)) e.classList.toggle("hot", k === p);
      haptic("tick");
      poseTo(inPose(p), { duration: 240, easing: "cubic-bezier(.3,1.3,.5,1)" });
    };
    /** The pockets rising with a pull (0..1 of the way), before the card is carried there. */
    const rise = (p: number | null) => {
      const ratingsEl = ratings as HTMLElement;
      if (p === null) {
        this.controls.classList.remove("pulling");
        pockets.style.transform = ratingsEl.style.opacity = ratingsEl.style.transform = "";
        return;
      }
      this.controls.classList.add("pulling");
      pockets.style.transform = `translateY(calc(var(--up) * ${p.toFixed(3)}))`;
      ratingsEl.style.opacity = String(1 - p);
      ratingsEl.style.transform = `translateY(${(p * 26).toFixed(1)}px)`;
    };
    const enterPockets = () => {
      pocketing = true;
      hideHint();
      rise(null);
      body.stop();
      this.controls.classList.add("pocketing");
    };
    /** Pulled back up: the card grows back into the finger. */
    const leavePockets = () => {
      haptic("tick"); // back over the snap point
      pocketing = false;
      inPocket = null;
      for (const e of Object.values(pocketEls)) e.classList.remove("hot");
      this.controls.classList.remove("pocketing");
      poseTo(body.css(), { duration: 180, easing: "cubic-bezier(.2,.8,.3,1)" }, unpose);
    };
    /**
     * Following the finger: (dx, dy) from where it was picked up at `x0`. A side pocket
     * takes POCKET_SIDE of the card's width that way, or less when the screen's edge is
     * nearer: half the room the finger has (held on the card's right half, Share was out of reach).
     */
    const pocketFollow = (dx: number, dy: number, x0: number) => {
      const room = (toward: number) => Math.min(body.w * POCKET_SIDE, Math.max(24, toward * 0.5));
      const toEdit = room(x0), toShare = room(innerWidth - x0);
      if (!pocketing) {
        if (dy > 0 && dy > Math.abs(dx)) {
          if (dy > body.h * POCKET_IN) enterPockets();
          else rise(dy / (body.h * POCKET_IN));
        } else rise(null);
      } else if (dy < body.h * POCKET_OUT) leavePockets();
      if (pocketing) pickPocket(dx < -toEdit ? "edit" : dx > toShare ? "share" : "notes");
    };
    /** Back home at full size (behind a page, or coming back out of a pocket). */
    const comeBack = (animate: boolean) => {
      this.controls.classList.remove("pocketing");
      for (const e of Object.values(pocketEls)) e.classList.remove("hot");
      inPocket = null;
      body.stop();
      body.unpivot();
      Object.assign(body, body.home, { lift: 0 });
      if (animate) poseTo(body.css(), { duration: 360, easing: "cubic-bezier(.2,.9,.3,1.1)" }, unpose);
      else unpose();
    };
    /**
     * The tab tapped (and, until the pockets are learnt, each card as it turns): the card
     * bounces a little, up and down, and a pencil note at its bottom says to pull it down; the
     * pull itself is the usual one. `translate`, so it composes with Body's `transform`.
     */
    let hintOff = 0;
    const bounce = () => {
      if (busy || pocketing || down || !el.isConnected) return;
      const k = { duration: 700, easing: "ease-in-out" };
      const at = [0, 0.2, 0.45, 0.65, 0.82, 1];
      el.animate(["0px 0px", "0px -10px", "0px 9px", "0px -4px", "0px 2px", "0px 0px"].map((v, i) => ({ translate: v, offset: at[i] })), k);
      tab.animate(["0px 0px", "0px -3px", "0px 4px", "0px -1px", "0px 1px", "0px 0px"].map((v, i) => ({ translate: v, offset: at[i] })), k);
      pullHint.classList.add("show");
      clearTimeout(hintOff);
      hintOff = window.setTimeout(hideHint, 3500);
    };
    const hideHint = () => {
      clearTimeout(hintOff);
      pullHint.classList.remove("show");
    };
    let unhold: (() => void) | null = null;
    const openPockets = () => {
      if (busy || pocketing || unhold) return;
      haptic("tap");
      bounce();
      this.controls.classList.add("pocketing", "open");
      pockets.removeAttribute("aria-hidden");
      for (const e of Object.values(pocketEls)) e.removeAttribute("tabindex");
      unhold = hold(closePockets);
    };
    const closePockets = () => {
      if (!unhold) return;
      unhold = null;
      this.controls.classList.remove("open");
      if (!pocketing) this.controls.classList.remove("pocketing");
      pockets.setAttribute("aria-hidden", "true");
      for (const e of Object.values(pocketEls)) e.setAttribute("tabindex", "-1");
    };
    const putDown = () => {
      const release = unhold;
      closePockets();
      release?.();
    };
    /** A pocket tapped: the card flies into it and sinks in. */
    const tapped = (p: Pocket) => {
      if (!unhold || busy) return;
      if (p === "share") share(); // in the tap itself: iOS shares only then
      putDown();
      hideHint();
      this.controls.classList.add("pocketing");
      for (const [k, e] of Object.entries(pocketEls)) e.classList.toggle("hot", k === p);
      inPocket = p;
      body.stop();
      body.unpivot();
      poseTo(inPose(p), { duration: 260, easing: "cubic-bezier(.3,1.1,.5,1)" }, () => drop(p, p === "share"));
    };
    /** Both faces to the user's own chat: the share sheet, else the clipboard. Called in the gesture itself (iOS shares only then). */
    const share = () => {
      const text = shareText(note);
      if (typeof navigator.share === "function") navigator.share({ text }).catch(() => {}); // closed without sharing
      else navigator.clipboard?.writeText(text).then(() => toast(t("Copied")), () => {});
    };
    const edit = () => {
      if (busy) return;
      busy = true;
      setKeys(null);
      s.keepTurned(card.id, performance.now() - shownAt);
      go.edit(note.id);
    };
    /** Let go over a pocket: the card sinks into it, and its pocket does its thing. */
    const drop = (p: Pocket, shared = false) => {
      threw(POCKETS_NOTE);
      pocketing = false;
      const sink = (done: () => void) => poseTo(inPose(p, true), { duration: 200, easing: "cubic-bezier(.5,0,.9,.6)" }, done);
      if (p === "share") {
        if (!shared) share();
        sink(() => setTimeout(() => comeBack(true), 120));
      } else if (p === "edit") {
        busy = true;
        sink(() => ((busy = false), edit()));
      } else {
        openNotes(note, paperOf());
        sink(() => setTimeout(() => comeBack(false), 150)); // under the page by now
      }
    };

    const commit = async (dir: Dir, vx: number, vy: number, thrown = false) => {
      busy = true;
      this.showUndo(false); // the answer before this one can't be taken back now
      if (thrown) threw(NOTE[dir].name);
      setKeys(null);
      el.classList.add("leaving"); // no longer the card being studied, while it moves away
      haptic(dir === -1 ? "double" : "thud");
      ink(dir === 2 ? 0 : dir * 200, dir === 2 ? -400 : 0);
      const duration = Math.min(performance.now() - shownAt, 120_000);
      // A sticker's card got right with its other side still to go: under the pile as it lies, turned over.
      const under = dir === -1 || s.turnsOver(card.id);
      if (under) {
        // Back under the pile: out to the side, then tucked beneath, into the bottom spot.
        const bottom = this.n + this.left;
        const to = this.pose(bottom);
        const side = dir === -1 ? -1 : 1;
        body.spring({ x: side * body.w * 0.78, y: body.y + 6, r: body.r + side * 7, lift: 1 }, { k: 520, c: 34 });
        el.style.zIndex = "19";
        setTimeout(() => {
          el.style.zIndex = "1"; // under every sheet, over the pile's shadow
          for (const st of Object.values(stamps)) st.animate([{ opacity: st.style.opacity }, { opacity: 0 }], { duration: 250, fill: "forwards" });
          body.unpivot();
          body.spring({ x: to.x, y: to.y, r: to.r, lift: 0 }, {
            k: 260,
            c: 26,
            done: () => {
              el.remove();
              if (this.el.isConnected) this.syncPile(bottom);
            },
          });
          setTimeout(() => haptic("tick"), 260); // it lands under the pile
        }, 230);
      } else {
        if (dir === 2) body.fly(clamp(vx, -0.5, 0.5), Math.min(vy, -2.2), (Math.random() - 0.5) * 0.08, body.w * 2.2, () => el.remove(), 0);
        else body.fly(dir * Math.max(Math.abs(vx), 1.5), clamp(vy, -0.6, 0.6), dir * (0.12 + Math.random() * 0.1), body.w * 2.2, () => el.remove());
        // Done for the day: it leaves the screen, then comes back in from there, crosswise, under the pile.
        const crossed = this.crossCard(card.id);
        if (crossed) setTimeout(() => this.el.isConnected && this.crossed.land(crossed, dir === 2 ? "top" : "right"), 230);
      }

      try {
        await s.answer(card, RATING[dir], duration);
        this.lastThrow = { dir, spentMs: duration };
      } catch (e) {
        toast(t("Could not save: {error}", { error: errorText(e) }));
        this.crossed.show(this.crossCards()); // it isn't done after all
        this.show(pick, left); // nothing was saved: the same card again
        return;
      }
      await s.refresh(card);
      this.next();
    };

    const answer = (dir: Dir) => {
      if (!revealed || busy) return;
      body.stop();
      body.unpivot();
      body.px = 0;
      body.py = body.h * 0.3;
      body.spring({ lift: 1 }, { k: 900, c: 50 });
      void commit(dir, dir === 2 ? 0 : dir * 1.6, dir === 2 ? -2.2 : -0.25);
    };

    // Dragging: the card follows the finger, turning around the point held.
    let down: { x: number; y: number; bx: number; by: number; br: number; moved: boolean; queued: boolean; zone: Dir | 0; turning: boolean; early: boolean; target: Element | null } | null = null;
    let samples: { x: number; y: number; t: number }[] = [];
    const velocity = (e: PointerEvent) => {
      const s0 = samples[0], dt = s0 ? Math.max(1, performance.now() - s0.t) : 1;
      return s0 ? { vx: (e.clientX - s0.x) / dt, vy: (e.clientY - s0.y) / dt } : { vx: 0, vy: 0 };
    };
    el.addEventListener("pointerdown", (e) => {
      putDown(); // raised by the tab: a touch on the card puts them down (a pull raises them again)
      if (busy || (e.target as HTMLElement).closest("button")) return;
      body.grab(e.clientX, e.clientY);
      down = { x: e.clientX, y: e.clientY, bx: body.x, by: body.y, br: body.r, moved: false, queued: false, zone: 0, turning: false, early: false, target: e.target as Element };
      samples = [{ x: e.clientX, y: e.clientY, t: performance.now() }];
      try {
        el.setPointerCapture(e.pointerId);
      } catch {
        /* synthetic or already released */
      }
      body.spring({ lift: 1 }, { k: 700, c: 40 });
    });
    el.addEventListener("pointermove", (e) => {
      if (!down) return;
      const now = performance.now();
      samples.push({ x: e.clientX, y: e.clientY, t: now });
      while (samples.length > 2 && now - samples[0].t > 90) samples.shift();
      let dx = e.clientX - down.x, dy = e.clientY - down.y;
      if (Math.hypot(dx, dy) > 6) down.moved = true;
      if (!revealed) {
        // The front turns with a sideways drag, up to its edge: the answer stays hidden until let go.
        turn.drag(dx);
        const turning = Math.abs(turn.a) > 45;
        if (turning !== down.turning) {
          down.turning = turning;
          haptic("tick"); // over the edge (letting go now turns it over) or back
        }
        body.x = down.bx + dx * 0.18;
        body.y = down.by + dy * 0.1;
        if (!down.early && dy > 30 && dy > 2 * Math.abs(dx)) {
          down.early = true;
          notYet.classList.add("show");
          haptic("tick");
        }
        if (!body.moving) body.render();
        return;
      }
      const { vx } = velocity(e);
      const gy = clamp(body.py / (body.h / 2), -1, 1);
      body.x = down.bx + dx;
      body.y = down.by + dy * 0.85;
      body.r = down.br + clamp(dx * 0.055 * -gy + vx * 2.2, -24, 24);
      if (down.queued) return;
      down.queued = true;
      requestAnimationFrame(() => {
        if (!down) return;
        const d0 = down;
        down.queued = false;
        pocketFollow(e.clientX - d0.x, e.clientY - d0.y, d0.x);
        if (!body.moving && !pocketing) body.render(); // else the pick-up spring draws it, or the card is in a pocket
        ink(body.x - body.home.x, body.y - body.home.y);
        // A detent: a light tick the moment letting go would answer, and again when it no longer would.
        const z = zone();
        if (z !== down.zone) {
          haptic("tick");
          down.zone = z;
        }
      });
    });
    const end = (e: PointerEvent, cancelled: boolean) => {
      if (!down) return;
      const d = down;
      down = null;
      if (!d.moved && !cancelled) {
        settle();
        if (revealed) turnAgain();
        else doReveal();
        return;
      }
      rise(null);
      if (pocketing) {
        if (!cancelled && inPocket) drop(inPocket);
        else comeBack(true);
        return;
      }
      const { vx, vy } = velocity(e);
      if (!revealed && d.early) {
        // Not yet: back to its spot with a little shake, the note fading after a moment.
        settle();
        turn.to(0, { k: 320, c: 16 });
        el.animate(["0px 0px", "-7px 0px", "6px 0px", "-3px 0px", "1px 0px", "0px 0px"].map((v) => ({ translate: v })), { duration: 380, easing: "ease-in-out" });
        setTimeout(() => notYet.classList.remove("show"), 1600);
        return;
      }
      if (!revealed) {
        settle();
        const side = Math.sign(turn.a || vx) as 1 | -1;
        if (!cancelled && (Math.abs(turn.a) > 45 || (Math.abs(vx) > 0.6 && Math.sign(vx) === Math.sign(turn.a)))) doReveal(side);
        else turn.to(0, { k: 320, c: 16 }); // back down, with a little wobble
        return;
      }
      const z = zone();
      const dx = body.x - body.home.x, dy = body.y - body.home.y;
      const fastUp = vy < -0.6 && -dy > 30 && -vy > Math.abs(vx);
      const fastSide = Math.abs(vx) > 0.55 && Math.sign(vx) === Math.sign(dx) && Math.abs(dx) > 24 && Math.abs(vx) > -vy;
      if (!cancelled && (z === 2 || (!z && fastUp))) void commit(2, vx, vy, true);
      else if (!cancelled && (z || fastSide)) void commit((z || Math.sign(dx || vx)) as Dir, vx, vy, true);
      else settle();
    };
    el.addEventListener("pointerup", (e) => end(e, false));
    el.addEventListener("pointercancel", (e) => end(e, true));

    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || notesOpen()) return;
      if (unhold) {
        if (e.key === "Escape") putDown();
        return;
      }
      if (undoKey(e)) {
        e.preventDefault();
        void this.undo();
      } else if ((e.key === " " || e.key === "Enter") && !(e.target instanceof HTMLButtonElement)) {
        e.preventDefault();
        if (revealed) turnAgain();
        else doReveal();
      } else if (revealed && e.key === "ArrowRight") answer(1);
      else if (revealed && e.key === "ArrowLeft") answer(-1);
      else if (revealed && e.key === "ArrowUp") {
        e.preventDefault();
        answer(2);
      } else if (revealed && e.key === "ArrowDown") {
        e.preventDefault();
        openNotes(note, paperOf());
      } else if (revealed && e.key === "e") edit();
    };
    setKeys(onKey);
    this.sayUp = () => {
      if (app.speech.auto && (f.forward || revealed)) f.say();
    };
    if (spent !== undefined) {
      // As it was left: turned over, the notes already read.
      revealed = true;
      el.classList.add("turned", "noted");
      f.answer.classList.remove("hidden");
      angle = 180;
      turn.set(angle);
      settled();
      putPockets();
      return;
    }
    if (f.forward) this.sayUp(); // a card lying word side up says its word
  }
}

/** Backspace, Z or Ctrl/⌘+Z: take back the last answer. */
function undoKey(e: KeyboardEvent): boolean {
  return e.key === "Backspace" || e.key === "z" || e.key === "Z";
}

/** Resolves once the pictures in `el` have their image and it is decoded, or after `ms` at most. */
async function picturesShown(el: Element | null, ms: number): Promise<void> {
  if (!el) return;
  const end = performance.now() + ms;
  const frame = () => new Promise((res) => requestAnimationFrame(res));
  for (;;) {
    const imgs = [...el.querySelectorAll<HTMLImageElement>(".pic img")];
    if (imgs.every((i) => i.getAttribute("src"))) {
      await Promise.race([Promise.all(imgs.map((i) => i.decode().catch(() => {}))), new Promise((res) => setTimeout(res, Math.max(0, end - performance.now())))]);
      return;
    }
    if (performance.now() > end) return;
    await frame();
  }
}
