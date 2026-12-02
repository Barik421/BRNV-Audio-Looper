import { describe, expect, it } from "vitest";
import { translate, translateBackend, translatePlural } from "./index";
import { en, uk } from "./strings";

describe("i18n", () => {
  it("has a Ukrainian string for every English key", () => {
    const missing = Object.keys(en).filter((k) => !(k in uk));
    expect(missing).toEqual([]);
  });

  it("keeps the same placeholders in both languages", () => {
    const vars = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join();
    for (const k of Object.keys(en) as (keyof typeof en)[]) {
      expect(vars(uk[k]), k).toBe(vars(en[k]));
    }
  });

  it("uses Ukrainian plural forms", () => {
    expect(translatePlural("uk", "lib.count", 1)).toBe("1 трек");
    expect(translatePlural("uk", "lib.count", 3)).toBe("3 треки");
    expect(translatePlural("uk", "lib.count", 5)).toBe("5 треків");
    expect(translatePlural("uk", "lib.count", 11)).toBe("11 треків");
    expect(translatePlural("uk", "lib.count", 22)).toBe("22 треки");
    expect(translatePlural("en", "lib.count", 1)).toBe("1 track");
    expect(translatePlural("en", "lib.count", 4)).toBe("4 tracks");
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
