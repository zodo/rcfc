// The languages the app knows, in one place: the pickers (src/ui/h.ts), the
// importer and the connector (src/import/anything.ts), the voices
// (src/domain/tts.ts) and the AI prompts all read this. Pure, DOM-free.
//
// `LANGUAGES` are the ones offered first: each has an Azure neural voice and
// the AIs write it well. Any other language with an ISO 639-1 code works too
// (`MORE`): the browser names it, the AIs try, and the browser voice speaks it
// when the device has one.

export interface Language {
  /** English name, for the AI prompts ("Slovak"). The UI names it with Intl. */
  name: string;
  /** Azure neural voice; without one the browser voice speaks it. */
  voice?: string;
}

export const LANGUAGES: Record<string, Language> = {
  es: { name: "Spanish", voice: "es-ES-ElviraNeural" },
  en: { name: "English", voice: "en-US-JennyNeural" },
  ru: { name: "Russian", voice: "ru-RU-SvetlanaNeural" },
  uk: { name: "Ukrainian", voice: "uk-UA-PolinaNeural" },
  de: { name: "German", voice: "de-DE-KatjaNeural" },
  fr: { name: "French", voice: "fr-FR-DeniseNeural" },
  it: { name: "Italian", voice: "it-IT-ElsaNeural" },
  pt: { name: "Portuguese", voice: "pt-BR-FranciscaNeural" },
  pl: { name: "Polish", voice: "pl-PL-ZofiaNeural" },
  nl: { name: "Dutch", voice: "nl-NL-FennaNeural" },
  tr: { name: "Turkish", voice: "tr-TR-EmelNeural" },
  ja: { name: "Japanese", voice: "ja-JP-NanamiNeural" },
  zh: { name: "Chinese", voice: "zh-CN-XiaoxiaoNeural" },
  ko: { name: "Korean", voice: "ko-KR-SunHiNeural" },
  ar: { name: "Arabic", voice: "ar-SA-ZariyahNeural" },
  he: { name: "Hebrew", voice: "he-IL-HilaNeural" },
  sv: { name: "Swedish", voice: "sv-SE-SofieNeural" },
  cs: { name: "Czech", voice: "cs-CZ-VlastaNeural" },
  sk: { name: "Slovak", voice: "sk-SK-ViktoriaNeural" },
  fi: { name: "Finnish", voice: "fi-FI-NooraNeural" },
  da: { name: "Danish", voice: "da-DK-ChristelNeural" },
  no: { name: "Norwegian", voice: "nb-NO-PernilleNeural" },
  is: { name: "Icelandic", voice: "is-IS-GudrunNeural" },
  el: { name: "Greek", voice: "el-GR-AthinaNeural" },
  hu: { name: "Hungarian", voice: "hu-HU-NoemiNeural" },
  ro: { name: "Romanian", voice: "ro-RO-AlinaNeural" },
  bg: { name: "Bulgarian", voice: "bg-BG-KalinaNeural" },
  hr: { name: "Croatian", voice: "hr-HR-GabrijelaNeural" },
  sr: { name: "Serbian", voice: "sr-RS-SophieNeural" },
  bs: { name: "Bosnian", voice: "bs-BA-VesnaNeural" },
  sl: { name: "Slovenian", voice: "sl-SI-PetraNeural" },
  mk: { name: "Macedonian", voice: "mk-MK-MarijaNeural" },
  sq: { name: "Albanian", voice: "sq-AL-AnilaNeural" },
  be: { name: "Belarusian" },
  lt: { name: "Lithuanian", voice: "lt-LT-OnaNeural" },
  lv: { name: "Latvian", voice: "lv-LV-EveritaNeural" },
  et: { name: "Estonian", voice: "et-EE-AnuNeural" },
  ca: { name: "Catalan", voice: "ca-ES-JoanaNeural" },
  eu: { name: "Basque", voice: "eu-ES-AinhoaNeural" },
  gl: { name: "Galician", voice: "gl-ES-SabelaNeural" },
  ga: { name: "Irish", voice: "ga-IE-OrlaNeural" },
  cy: { name: "Welsh", voice: "cy-GB-NiaNeural" },
  mt: { name: "Maltese", voice: "mt-MT-GraceNeural" },
  ka: { name: "Georgian", voice: "ka-GE-EkaNeural" },
  hy: { name: "Armenian", voice: "hy-AM-AnahitNeural" },
  az: { name: "Azerbaijani", voice: "az-AZ-BanuNeural" },
  kk: { name: "Kazakh", voice: "kk-KZ-AigulNeural" },
  uz: { name: "Uzbek", voice: "uz-UZ-MadinaNeural" },
  mn: { name: "Mongolian", voice: "mn-MN-YesuiNeural" },
  fa: { name: "Persian", voice: "fa-IR-DilaraNeural" },
  ur: { name: "Urdu", voice: "ur-PK-UzmaNeural" },
  hi: { name: "Hindi", voice: "hi-IN-SwaraNeural" },
  bn: { name: "Bengali", voice: "bn-IN-TanishaaNeural" },
  pa: { name: "Punjabi", voice: "pa-IN-VaaniNeural" },
  mr: { name: "Marathi", voice: "mr-IN-AarohiNeural" },
  gu: { name: "Gujarati", voice: "gu-IN-DhwaniNeural" },
  ta: { name: "Tamil", voice: "ta-IN-PallaviNeural" },
  te: { name: "Telugu", voice: "te-IN-ShrutiNeural" },
  kn: { name: "Kannada", voice: "kn-IN-SapnaNeural" },
  ml: { name: "Malayalam", voice: "ml-IN-SobhanaNeural" },
  ne: { name: "Nepali", voice: "ne-NP-HemkalaNeural" },
  si: { name: "Sinhala", voice: "si-LK-ThiliniNeural" },
  th: { name: "Thai", voice: "th-TH-PremwadeeNeural" },
  vi: { name: "Vietnamese", voice: "vi-VN-HoaiMyNeural" },
  id: { name: "Indonesian", voice: "id-ID-GadisNeural" },
  ms: { name: "Malay", voice: "ms-MY-YasminNeural" },
  tl: { name: "Tagalog", voice: "fil-PH-BlessicaNeural" },
  km: { name: "Khmer", voice: "km-KH-SreymomNeural" },
  lo: { name: "Lao", voice: "lo-LA-KeomanyNeural" },
  my: { name: "Burmese", voice: "my-MM-NilarNeural" },
  sw: { name: "Swahili", voice: "sw-KE-ZuriNeural" },
  am: { name: "Amharic", voice: "am-ET-MekdesNeural" },
  so: { name: "Somali", voice: "so-SO-UbaxNeural" },
  zu: { name: "Zulu", voice: "zu-ZA-ThandoNeural" },
  af: { name: "Afrikaans", voice: "af-ZA-AdriNeural" },
  ps: { name: "Pashto", voice: "ps-AF-LatifaNeural" },
  eo: { name: "Esperanto" },
  la: { name: "Latin" },
};

/** The offered languages' codes, in the table's order (the first 18 are the most used). */
export const LANGS = Object.keys(LANGUAGES);

/** Every other ISO 639-1 language: allowed anywhere, listed after the offered ones. */
export const MORE = (
  "aa ab ae ak an as av ay ba bh bi bm bo br ce ch co cr cu cv dv dz ee ff fj fo fy gd gn gv ha ho ht hz ia ie ig ii ik io iu jv kg ki kj kl kr ks ku kv kw ky lb lg li ln lu mg mh mi na nd ng nr nv ny oc oj om or os pi qu rm rn rw sa sc sd sg sm sn ss st su tg ti tk tn to ts tt tw ty ug ve vo wa wo xh yi yo za"
).split(" ");

const ALL = new Set([...LANGS, ...MORE]);

/** Codes people write for a language that mean one of ours (ISO 639-2, country codes, old codes). */
export const CODE_ALIASES: Record<string, string> = {
  spa: "es", eng: "en", rus: "ru", ukr: "uk", ua: "uk", deu: "de", ger: "de", fra: "fr", fre: "fr", ita: "it", por: "pt", pol: "pl",
  nld: "nl", dut: "nl", tur: "tr", jpn: "ja", jp: "ja", zho: "zh", chi: "zh", cn: "zh", kor: "ko", kr: "ko", ara: "ar", heb: "he", iw: "he",
  swe: "sv", se: "sv", ces: "cs", cze: "cs", cz: "cs", slk: "sk", slo: "sk", fin: "fi", dan: "da", dk: "da", nb: "no", nn: "no", nor: "no",
  ell: "el", gre: "el", gr: "el", hun: "hu", ron: "ro", rum: "ro", bul: "bg", hrv: "hr", srp: "sr", slv: "sl", lit: "lt", lav: "lv", est: "et",
  cat: "ca", eus: "eu", baq: "eu", glg: "gl", hin: "hi", ind: "id", in: "id", msa: "ms", may: "ms", vie: "vi", vn: "vi", tha: "th", fas: "fa",
  per: "fa", kat: "ka", geo: "ka", hye: "hy", arm: "hy", kaz: "kk", bel: "be", fil: "tl", tgl: "tl", ji: "yi",
};

/** A language code as the app keeps it: lower case, the base only ("es-MX" → "es"), aliases resolved. */
export const baseLang = (code: string): string => {
  const b = code.trim().toLowerCase().split(/[-_]/)[0];
  return CODE_ALIASES[b] ?? b;
};

/** Is this a language the app can have (offered, or any other ISO 639-1)? */
export const isLang = (code: string): boolean => ALL.has(baseLang(code));

/** English name of a language, for prompts ("Slovak"); the code when none is known. */
export function languageName(code: string): string {
  const base = baseLang(code);
  if (LANGUAGES[base]) return LANGUAGES[base].name;
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(base) ?? code;
  } catch {
    return code;
  }
}

// ---------------------------------------------------------------- search

/** For matching: lower case, accents off ("Slovenčina" → "slovencina"). */
const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();

const displays = new Map<string, Intl.DisplayNames | null>();
function nameIn(display: string, code: string): string | undefined {
  if (!displays.has(display)) {
    try {
      displays.set(display, new Intl.DisplayNames([display], { type: "language" }));
    } catch {
      displays.set(display, null);
    }
  }
  try {
    const n = displays.get(display)?.of(code);
    return n && n !== code ? n : undefined;
  } catch {
    return undefined;
  }
}

/** A language's name for itself ("slovenčina", "English"); the code when none is known. */
export const selfName = (code: string): string => nameIn(code, code) ?? code;

/** A language's own name ("slovenčina"), when it differs from the English one. */
export function ownName(code: string): string | undefined {
  const own = nameIn(code, code);
  return own && fold(own) !== fold(nameIn("en", code) ?? "") ? own : undefined;
}

export interface LanguageHit {
  code: string;
  /** The name the query matched, when it isn't the English one ("словацкий"). */
  matched?: string;
}

/**
 * Languages whose name starts with the query, or has a word that does: in
 * `ui` (the language names are shown in), in English, in their own language
 * and in each of `in` (the user's languages), so "slo", "slovenčina" and
 * "слов" all find Slovak. A code finds itself. Offered languages first; within
 * that, names in `ui` starting with it first. `matched`: the name that matched
 * when it isn't the `ui` one.
 */
export function searchLanguages(query: string, inLangs: readonly string[] = [], limit = 30, ui = "en"): LanguageHit[] {
  const q = fold(query.trim());
  if (!q) return [];
  const shows = [...new Set([ui, "en", ...inLangs.map(baseLang)])];
  const hits: { code: string; matched?: string; rank: number; en: string }[] = [];
  for (const code of [...LANGS, ...MORE]) {
    const en = nameIn(ui, code) ?? nameIn("en", code);
    if (!en) continue;
    const names = [en, ...shows.slice(1).map((d) => nameIn(d, code)), nameIn(code, code)].filter((n): n is string => !!n);
    let best: { rank: number; name: string } | undefined;
    names.forEach((name, i) => {
      const f = fold(name);
      const rank = f.startsWith(q) ? (i === 0 ? 0 : 1) : f.split(/[^\p{L}]+/u).some((w) => w.startsWith(q)) ? 2 : -1;
      if (rank >= 0 && (!best || rank < best.rank)) best = { rank, name };
    });
    if (!best && code === q) best = { rank: 0, name: en };
    if (!best) continue;
    const offered = code in LANGUAGES ? 0 : 3;
    hits.push({ code, en, rank: best.rank + offered, ...(fold(best.name) !== fold(en) && { matched: best.name }) });
  }
  hits.sort((a, b) => a.rank - b.rank || a.en.localeCompare(b.en, ui));
  return hits.slice(0, limit).map(({ code, matched }) => (matched ? { code, matched } : { code }));
}
