// Fetches the words of the app's language (each locale is its own chunk, precached for offline).
import en from "./en";
import { detectUiLang, uiSetting, useLocale, type Locale, type UiLang } from "./i18n";

const LOCALES: Record<UiLang, () => Promise<{ default: Locale }>> = {
  en: async () => ({ default: en }), // in the main chunk: the fallback for every key
  es: () => import("./es"),
  zh: () => import("./zh"),
  hi: () => import("./hi"),
  pt: () => import("./pt"),
  fr: () => import("./fr"),
  ru: () => import("./ru"),
  de: () => import("./de"),
  ja: () => import("./ja"),
  uk: () => import("./uk"),
};

/** The language picked in Settings, else the phone's; English when a locale can't load. */
export async function loadUiLang(): Promise<void> {
  const s = uiSetting();
  const lang = s === "auto" ? detectUiLang() : s;
  try {
    useLocale(lang, (await LOCALES[lang]()).default);
  } catch (e) {
    console.error(e);
  }
}

export { LOCALES };
