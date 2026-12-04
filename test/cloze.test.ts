import { describe, expect, it } from "bun:test";
import { addEvents, draftOf } from "../src/domain/cards";
import { blanksOf, bracketed, carryBlanks, clozeParts, fromAnki, gappedCloze, isCloze, liesAs, tidy, toggleWord, unbracket, wordsOf } from "../src/domain/cloze";
import { Collection, EventFactory } from "../src/domain/collection";
import type { CardCreated, NoteCreated } from "../src/domain/events";
import { planChanges, readImport } from "../src/import/anything";
import { sceneMessages, senseFor } from "../src/domain/pictures";
import { fitSummary, summaryMessages, summaryRequestOk } from "../src/domain/summary";

const S = "Le pedí el libro y ella [me lo] dio.";
let t = Date.UTC(2026, 11, 3);
const f = new EventFactory("dev", () => (t += 1000));

describe("the markup", () => {
  it("knows a sentence card by a bracket with a letter in it", () => {
    expect(isCloze(S)).toBe(true);
    expect(isCloze("el perro")).toBe(false);
    expect(isCloze("[ ]")).toBe(false);
    expect(isCloze("a [1] b")).toBe(false);
  });

  it("reads the sentence, its blanks, and the gaps", () => {
    expect(unbracket(S)).toBe("Le pedí el libro y ella me lo dio.");
    expect(clozeParts("[Se] lo di.")).toEqual([
      { text: "Se", blank: true },
      { text: " lo di.", blank: false },
    ]);
    expect(gappedCloze(S)).toEqual(["Le pedí el libro y ella ", " dio."]);
    expect(gappedCloze("Ayer [fui]")).toEqual(["Ayer ", ""]);
  });

  it("lies cream side up", () => {
    expect(liesAs("cloze")).toBe("reverse");
    expect(liesAs("forward")).toBe("forward");
  });

  it("reads Anki's markup as brackets, dropping hints", () => {
    expect(fromAnki("Ayer {{c1::fui}} al cine.")).toBe("Ayer [fui] al cine.");
    expect(fromAnki("Ayer {{c1::fui::ir}} al {{c2::cine}}.")).toBe("Ayer [fui] al [cine].");
  });
});

describe("blanks in the editor", () => {
  const plain = "Le pedí el libro y ella me lo dio.";
  const w = (text: string) => wordsOf(plain).find((x) => x.text === text)!;

  it("cuts words, merging neighbours into one blank, and puts one back", () => {
    let b = toggleWord(plain, [], w("me"));
    b = toggleWord(plain, b, w("lo"));
    expect(bracketed(plain, b)).toBe(S);
    expect(bracketed(plain, toggleWord(plain, b, w("me")))).toBe("Le pedí el libro y ella me [lo] dio.");
    expect(toggleWord(plain, toggleWord(plain, b, w("me")), w("lo"))).toEqual([]);
  });

  it("round-trips the saved form", () => {
    const { plain: p, blanks } = blanksOf(S);
    expect(p).toBe(plain);
    expect(bracketed(p, blanks)).toBe(S);
  });

  it("follows typing: before, after, and into a blank", () => {
    const b = blanksOf(S).blanks;
    expect(bracketed("Yo le pedí el libro y ella me lo dio.", carryBlanks(plain, "Yo le pedí el libro y ella me lo dio.", b))).toBe("Yo le pedí el libro y ella [me lo] dio.");
    expect(bracketed("Le pedí el libro y ella me lo dio ayer.", carryBlanks(plain, "Le pedí el libro y ella me lo dio ayer.", b))).toBe("Le pedí el libro y ella [me lo] dio ayer.");
    const one = blanksOf("Le pedí el libro y ella me [lo] dio.");
    expect(bracketed("Le pedí el libro y ella me los dio.", carryBlanks(one.plain, "Le pedí el libro y ella me los dio.", one.blanks))).toBe("Le pedí el libro y ella me [los] dio.");
  });

  it("drops a blank whose words were deleted, and snaps to whole words", () => {
    const one = blanksOf("Ayer [fui] al cine.");
    expect(carryBlanks(one.plain, "Ayer al cine.", one.blanks)).toEqual([]);
    expect(tidy("Ayer fui al cine.", [[6, 7]])).toEqual([[5, 8]]);
  });

  it("keeps brackets typed in the text out of the saved form", () => {
    expect(bracketed("a [b c", [[3, 4]])).toBe("a [b] c");
  });
});

describe("a sentence card's events", () => {
  it("gets one cloze card, and no example", () => {
    const d = draftOf({ from: "es", to: "en" });
    d.text.front = S;
    d.text.back = "I asked her for the book and she gave it to me.";
    d.text.example = "left over from the word card";
    const { events } = addEvents(f, 1, d);
    const created = events.find((e) => e.type === "note_created") as NoteCreated;
    expect(created.payload.fields.example).toBeUndefined();
    expect(events.filter((e) => e.type === "card_created").map((e) => (e as CardCreated).payload.template)).toEqual(["cloze"]);
  });

  it("a word still gets both faces", () => {
    expect(f.note(1, { front: "el perro", back: "dog" }, { from: "es", to: "en" }).filter((e) => e.type === "card_created").map((e) => (e as CardCreated).payload.template)).toEqual(["forward", "reverse"]);
  });
});

describe("Your AI", () => {
  it("reads sentence rows, Anki's markup too", () => {
    const r = readImport(`word,translation,example\n"Le pedí el libro y ella [me lo] dio.","I asked her for the book and she gave it to me.",\n"Ayer {{c1::fui}} al cine.","Yesterday I went to the cinema.",`);
    expect(r.rows.map((x) => x.word)).toEqual([S, "Ayer [fui] al cine."]);
  });

  it("refuses turning a word into a sentence card by id", () => {
    const col = new Collection();
    for (const e of f.note(1, { front: "el perro", back: "dog" }, { from: "es", to: "en" })) col.apply(e);
    const id = col.liveNotes()[0].id;
    const r = readImport(`id,word,translation\n${id},"El [perro] ladra.",`);
    const plan = planChanges(r.changes, col, () => "new");
    expect(plan.changes).toEqual([]);
    expect(plan.refused[0].reason).toContain("sentence card");
  });
});

describe("helpers", () => {
  it("draws the sentence's situation, meaning the whole translation", () => {
    const r = { word: S, translation: "I asked her for the book, and she gave it to me." };
    expect(senseFor(r)).toBe(r.translation);
    const m = sceneMessages(r, r.translation);
    expect(m[1].content).toContain("Sentence: Le pedí el libro y ella me lo dio.");
    expect(m[0].content).toContain("who does what to whom");
  });

  it("explains a sentence card's gaps, seeing the sentence and its whole translation", () => {
    const r = { from: "es", to: "en", in: "en", word: S, translation: "I asked her for the book, and she gave it to me." };
    expect(summaryRequestOk(r)).toBe(true);
    const m = summaryMessages(r);
    expect(m[0].content).toContain("one section per gap");
    expect(m[1].content).toBe(`Spanish sentence, gaps in [brackets]: ${S}\nEnglish translation: ${r.translation}`);
    expect(summaryRequestOk({ ...r, word: `${S} ${"x".repeat(300)}` })).toBe(false);
  });

  it("keeps a sentence card's explanation to its gaps", () => {
    const r = { from: "es", to: "ru", in: "ru", word: "no [lo] sé", translation: "я не знаю" };
    const s = {
      gist: "lo",
      forms: [],
      notes: [
        { title: "lo", lines: ["a"] },
        { title: "no sé", lines: ["b"] },
        { title: "[lo]", lines: ["c"] },
      ],
      examples: { title: "примеры", items: [["No lo sé todavía.", ""], ["No sé nadar.", ""]] as [string, string][] },
    };
    const fit = fitSummary(s, r)!;
    expect(fit.notes.map((n) => n.title)).toEqual(["lo", "lo"]);
    expect(fit.examples.items.map(([x]) => x)).toEqual(["No lo sé todavía."]);
    expect(fitSummary(s, { ...r, word: "saber" })).toBe(s);
  });
});
