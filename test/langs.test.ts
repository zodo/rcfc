import { describe, expect, it } from "bun:test";
import { baseLang, isLang, languageName, ownName, searchLanguages } from "../src/domain/langs";

const codes = (q: string, inLangs: string[] = []) => searchLanguages(q, inLangs).map((h) => h.code);

describe("languages", () => {
  it("codes and names", () => {
    expect(baseLang("nb-NO")).toBe("no");
    expect(isLang("sk")).toBe(true);
    expect(isLang("yo")).toBe(true);
    expect(isLang("xx")).toBe(false);
    expect(languageName("sk")).toBe("Slovak");
    expect(languageName("yo")).toBe("Yoruba");
    expect(ownName("sk")?.toLowerCase()).toBe("slovenčina");
    expect(ownName("en")).toBeUndefined();
  });

  it("finds a language by its English name, its own and the user's", () => {
    expect(codes("slo").slice(0, 2)).toEqual(["sk", "sl"]);
    expect(codes("slovencina")[0]).toBe("sk");
    expect(searchLanguages("slovenč")[0].code).toBe("sk");
    expect(searchLanguages("slovenč")[0].matched?.toLowerCase()).toBe("slovenčina");
    expect(codes("слов", ["ru"]).slice(0, 2).sort()).toEqual(["sk", "sl"]);
    expect(codes("sk")[0]).toBe("sk");
    expect(codes("gaelic")).toContain("gd"); // a word of "Scottish Gaelic"
    expect(codes("")).toEqual([]);
  });

  it("offered languages before the others", () => {
    const s = codes("s");
    expect(s.indexOf("sk")).toBeLessThan(s.findIndex((c) => c === "sa" || c === "sd"));
  });
});
