import { createContext, useContext, useMemo, type ReactNode } from "react";
import { backendUk, en, uk, type StringKey } from "./strings";

export type Lang = "en" | "uk";
export type LanguageSetting = "system" | Lang;

export const LANGUAGE_NAMES: Record<Lang, string> = { en: "English", uk: "Українська" };

const DICTS: Record<Lang, Record<string, string>> = { en, uk };

export function systemLanguage(): Lang {
  const langs = navigator.languages?.length ? navigator.languages : [navigator.language];
  return langs.some((l) => l?.toLowerCase().startsWith("uk")) ? "uk" : "en";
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

function pluralSuffix(lang: Lang, n: number) {
  if (lang === "uk") {
    const m10 = n % 10;
    const m100 = n % 100;
    if (m10 === 1 && m100 !== 11) return "_one";
    if (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14)) return "_few";
    return "_many";
  }
  return n === 1 ? "_one" : "_many";
}

export function translate(lang: Lang, key: StringKey | string, vars?: Vars): string {
  const dict = DICTS[lang];
  return fill(dict[key] ?? (en as Record<string, string>)[key] ?? key, vars);
}

/** Plural-aware lookup: `tp("lib.count", 3)` → "3 треки". */
export function translatePlural(lang: Lang, base: string, count: number, vars?: Vars): string {
  const key = base + pluralSuffix(lang, count);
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
