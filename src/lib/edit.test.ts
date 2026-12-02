import { describe, expect, it } from "vitest";
import { cutOut, isKept, nextKept, trimTo } from "./edit";

describe("track editing", () => {
  it("trims to the selection", () => {
    expect(trimTo(null, 100, [10, 40])).toEqual([[10, 40]]);
    expect(trimTo(null, 100, [40, 10])).toEqual([[10, 40]]);
  });

  it("cuts a part out of the middle", () => {
    expect(cutOut(null, 100, [30, 50])).toEqual([[0, 30], [50, 100]]);
  });

  it("combines several edits", () => {
    const a = cutOut(null, 100, [30, 50])!;
    const b = cutOut(a, 100, [70, 80])!;
    expect(b).toEqual([[0, 30], [50, 70], [80, 100]]);
    expect(trimTo(b, 100, [20, 90])).toEqual([[20, 30], [50, 70], [80, 90]]);
  });

  it("returns null when the whole file is kept again", () => {
    expect(trimTo(null, 100, [0, 100])).toBeNull();
  });

  it("refuses edits that leave almost nothing", () => {
    expect(trimTo(null, 100, [10, 11])).toBeUndefined();
    expect(cutOut(null, 100, [0.5, 99.5])).toBeUndefined();
  });

  it("drops slivers shorter than 0.1 s", () => {
    expect(cutOut(null, 100, [0.05, 50])).toEqual([[50, 100]]);
  });

  it("finds kept positions for previewing", () => {
    const k: [number, number][] = [[0, 30], [50, 100]];
    expect(isKept(k, 40)).toBe(false);
    expect(nextKept(k, 40)).toBe(50);
    expect(nextKept(k, 10)).toBe(10);
    expect(nextKept(k, 100)).toBeNull();
  });
});
