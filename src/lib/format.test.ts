import { describe, expect, it } from "vitest";
import { parseDurationInput } from "./format";

describe("parseDurationInput", () => {
  it.each([
    ["90", 5400],
    ["45:00", 2700],
    ["1:30:00", 5400],
    ["2h", 7200],
    ["1.5h", 5400],
    ["1,5h", 5400],
    ["2h 30m", 9000],
    ["90m", 5400],
    ["90 хв", 5400],
    ["2 год", 7200],
    ["1 год 15 хв", 4500],
    ["59:30", 3570],
  ])("%s → %i s", (input, secs) => {
    expect(parseDurationInput(input)).toBe(secs);
  });

  it.each(["", "abc", "1:2:3:4", "2x", "h"])("rejects %j", (input) => {
    expect(parseDurationInput(input)).toBeNull();
  });
});
