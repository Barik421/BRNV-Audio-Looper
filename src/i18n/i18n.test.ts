import { describe, expect, it } from "vitest";
import { LANGS, translate, translateBackend, translatePlural } from "./index";
import { de } from "./locales/de";
import { es } from "./locales/es";
import { fr } from "./locales/fr";
import { it as itLang } from "./locales/it";
import { pl } from "./locales/pl";
import { pt } from "./locales/pt";
import { en, uk } from "./strings";

const ALL: Record<string, Record<string, string>> = { uk, pl, de, es, fr, pt, it: itLang };
const EN = en as Record<string, string>;
const isPlural = (k: string) => /_(one|few|many|other)$/.test(k);
const pluralBase = (k: string) => k.replace(/_(one|few|many|other)$/, "");
const vars = (s: string) =>
  [...s.matchAll(/\{(\w+)\}/g)]
    .map((m) => m[1])
    .sort()
    .join();

describe("i18n", () => {
  it.each(Object.keys(ALL))("%s has every string with the same placeholders", (lang) => {
    const dict = ALL[lang];
    const missing = Object.keys(EN).filter((k) => !isPlural(k) && !(k in dict));
    expect(missing).toEqual([]);
    const enPluralBases = new Set(Object.keys(EN).filter(isPlural).map(pluralBase));
    for (const k of Object.keys(dict)) {
      if (isPlural(k)) {
        expect(enPluralBases.has(pluralBase(k)), `${lang}: unknown plural ${k}`).toBe(true);
        const ref = EN[`${pluralBase(k)}_many`] ?? EN[`${pluralBase(k)}_one`];
        expect(vars(dict[k]), `${lang}: ${k}`).toBe(vars(ref));
      } else {
        expect(k in EN, `${lang}: unknown key ${k}`).toBe(true);
        expect(vars(dict[k]), `${lang}: ${k}`).toBe(vars(EN[k]));
      }
    }
  });

  it.each(LANGS.map((l) => [l]))("%s has a plural form for every count", (lang) => {
    for (const n of [0, 1, 2, 3, 5, 11, 21, 22, 25, 101]) {
      const s = translatePlural(lang, "lib.count", n);
      expect(s, `${lang} ${n}`).toContain(String(n));
      expect(s).not.toMatch(/lib\.count/);
    }
  });

  it("uses the right plural forms", () => {
    expect(translatePlural("uk", "lib.count", 1)).toBe("1 трек");
    expect(translatePlural("uk", "lib.count", 3)).toBe("3 треки");
    expect(translatePlural("uk", "lib.count", 5)).toBe("5 треків");
    expect(translatePlural("uk", "lib.count", 11)).toBe("11 треків");
    expect(translatePlural("uk", "lib.count", 22)).toBe("22 треки");
    expect(translatePlural("en", "lib.count", 1)).toBe("1 track");
    expect(translatePlural("en", "lib.count", 4)).toBe("4 tracks");
    expect(translatePlural("pl", "lib.count", 3)).toBe("3 utwory");
    expect(translatePlural("pl", "lib.count", 21)).toBe("21 utworów");
    expect(translatePlural("de", "lib.count", 2)).toBe("2 Titel");
    expect(translatePlural("fr", "lib.count", 2)).toBe("2 pistes");
  });

  it("fills placeholders", () => {
    expect(translate("uk", "arr.at", { time: "3:24" })).toBe("на 3:24");
  });

  it("translates known engine messages", () => {
    expect(translateBackend("uk", "“a.mp3” was moved or deleted. Remove it from the library or re-import it.")).toBe(
      "«a.mp3» переміщено або видалено. Видаліть його з бібліотеки або імпортуйте знову.",
    );
    expect(translateBackend("en", "Anything")).toBe("Anything");
  });
});
