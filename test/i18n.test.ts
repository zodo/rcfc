import { describe, expect, it } from "bun:test";
import { detectUiLang, t, tn, tx, UI_LANGS, useLocale, type Locale, type Msg } from "../src/i18n/i18n";
import { LOCALES } from "../src/i18n/load";
import { sourceKeys } from "./support/i18nkeys";

const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const texts = (m: Msg): string[] => (typeof m === "string" ? [m] : typeof m === "function" ? [] : Object.values(m).filter((x): x is string => !!x));

describe("i18n", () => {
  const keys = sourceKeys();

  it("finds the app's keys", () => {
    expect(keys.size).toBeGreaterThan(200);
    expect(keys.get("{n} words")?.plural).toBe(true);
    expect(keys.has("Not saved")).toBe(true);
  });

  it("English has plural forms for every count", async () => {
    const en = (await LOCALES.en()).default;
    for (const [k, { plural }] of keys) if (plural) expect([k, typeof en.messages[k]]).toEqual([k, "object"]);
  });

  for (const lang of UI_LANGS.filter((l) => l !== "en")) {
    it(`${lang} has every key, with the same places`, async () => {
      const loc: Locale = (await LOCALES[lang]()).default;
      const missing = [...keys.keys()].filter((k) => !(k in loc.messages));
      expect(missing).toEqual([]);
      const extra = Object.keys(loc.messages).filter((k) => !keys.has(k));
      expect(extra).toEqual([]);
      for (const [k, m] of Object.entries(loc.messages)) {
        const want = vars(k).filter((v) => v !== "n");
        for (const s of texts(m)) expect([k, vars(s).filter((v) => v !== "n")]).toEqual([k, want]);
        if (keys.get(k)?.plural) expect([k, typeof m]).toEqual([k, "object"]);
      }
    });
  }

  it("fills places, counts and nodes", async () => {
    useLocale("ru", (await LOCALES.ru()).default);
    expect(tn(1, "{n} words")).toBe("1 слово");
    expect(tn(3, "{n} words")).toBe("3 слова");
    expect(tn(5, "{n} words")).toBe("5 слов");
    expect(t("Deleted {word}", { word: "el perro" })).toContain("el perro");
    useLocale("en", (await LOCALES.en()).default);
    expect(tn(1, "{n} words")).toBe("1 word");
    expect(tn(2, "{n} words")).toBe("2 words");
    expect(t("Not saved")).toBe("Not saved");
    const node = { nodeType: 1 } as unknown as Node;
    expect(tx("the {lang} word goes here", { lang: node })).toEqual(["the ", node, " word goes here"]);
  });

  it("the phone's language, else English", () => {
    expect(detectUiLang(["ru-RU", "en"])).toBe("ru");
    expect(detectUiLang(["sk", "de-AT"])).toBe("de");
    expect(detectUiLang(["sk"])).toBe("en");
    expect(detectUiLang(["zh-TW"])).toBe("zh");
  });
});
