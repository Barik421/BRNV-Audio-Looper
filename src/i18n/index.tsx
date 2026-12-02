import { createContext, useContext, useMemo, type ReactNode } from "react";
import { de } from "./locales/de";
import { es } from "./locales/es";
import { fr } from "./locales/fr";
import { it } from "./locales/it";
import { pl } from "./locales/pl";
import { pt } from "./locales/pt";
import { backendUk, en, uk, type StringKey } from "./strings";

export const LANGS = ["uk", "en", "pl", "de", "es", "fr", "pt", "it"] as const;
export type Lang = (typeof LANGS)[number];
export type LanguageSetting = "system" | Lang;

export const LANGUAGE_NAMES: Record<Lang, string> = {
  uk: "Українська",
  en: "English",
  pl: "Polski",
  de: "Deutsch",
  es: "Español",
  fr: "Français",
  pt: "Português",
  it: "Italiano",
};

const DICTS: Record<Lang, Record<string, string>> = { en, uk, pl, de, es, fr, pt, it };

/** First Windows display language we have a translation for; English otherwise. */
export function systemLanguage(): Lang {
  const langs = navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const l of langs) {
    const base = l?.toLowerCase().split("-")[0] as Lang;
    if ((LANGS as readonly string[]).includes(base)) return base;
  }
  return "en";
}

export function resolveLanguage(setting: LanguageSetting): Lang {
  return setting === "system" ? systemLanguage() : setting;
}

// Module-level copy for non-React helpers (formatters).
let current: Lang = "en";
export const getLang = () => current;
export const setCurrentLang = (lang: Lang) => {
  current = lang;
};

type Vars = Record<string, string | number>;

function fill(s: string, vars?: Vars) {
  return vars ? s.replace(/\{(\w+)\}/g, (_, k) => (k in vars ? String(vars[k]) : `{${k}}`)) : s;
}

const pluralRules = new Map<Lang, Intl.PluralRules>();
/** CLDR plural category for `n` (one / few / many / other) in this language. */
function pluralCategory(lang: Lang, n: number): string {
  let r = pluralRules.get(lang);
  if (!r) pluralRules.set(lang, (r = new Intl.PluralRules(lang)));
  return r.select(n);
}

export function translate(lang: Lang, key: StringKey | string, vars?: Vars): string {
  const dict = DICTS[lang];
  return fill(dict[key] ?? (en as Record<string, string>)[key] ?? key, vars);
}

/** Plural-aware lookup: `tp("lib.count", 3)` → "3 треки". */
export function translatePlural(lang: Lang, base: string, count: number, vars?: Vars): string {
  const dict = DICTS[lang];
  const cat = pluralCategory(lang, count);
  // Dictionaries provide the forms their language needs; fall back sensibly.
  const key = [cat, "many", "other", "one"].map((c) => `${base}_${c}`).find((k) => k in dict) ?? `${base}_many`;
  return translate(lang, key, { count, ...vars });
}

export function translateBackend(lang: Lang, message: string): string {
  if (lang !== "uk") return message;
  for (const [re, out] of backendUk) if (re.test(message)) return message.replace(re, out);
  return message;
}

export interface I18n {
  lang: Lang;
  t: (key: StringKey, vars?: Vars) => string;
  tp: (base: string, count: number, vars?: Vars) => string;
  tb: (message: string) => string;
}

const Ctx = createContext<I18n | null>(null);

export function I18nProvider({ lang, children }: { lang: Lang; children: ReactNode }) {
  current = lang;
  const value = useMemo<I18n>(
    () => ({
      lang,
      t: (k, v) => translate(lang, k, v),
      tp: (b, n, v) => translatePlural(lang, b, n, v),
      tb: (m) => translateBackend(lang, m),
    }),
    [lang],
  );
  document.documentElement.lang = lang;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n(): I18n {
  const v = useContext(Ctx);
  if (!v) throw new Error("useI18n outside I18nProvider");
  return v;
}
