import { describe, expect, it } from "vitest";
import { cliCommand, CommandError, parseCliCommand, parseDuration, psQuote, tokenize, type CliCommandInput } from "./cliCommand";

const base: CliCommandInput = {
  exe: "BRNVLooper.exe",
  project: null,
  inputs: ["D:\\Music\\a.mp3", "D:\\Music\\b $1.wav"],
  out: "D:\\Mixes\\BRNV Mix.mp3",
  mode: "smart",
  seed: 42,
  durationSeconds: 3600,
  crossfade: 8,
  gainDb: -1,
  normalize: true,
  fadeIn: 0,
  fadeOut: 10,
  sampleRate: 44100,
  format: "mp3",
  mp3Bitrate: 320,
  wavBitDepth: 16,
};

describe("cliCommand", () => {
  it("builds the command for the library", () => {
    expect(cliCommand(base)).toBe(
      '& "BRNVLooper.exe" --input "D:\\Music\\a.mp3" "D:\\Music\\b `$1.wav" --mode smart --seed 42 --duration 60m --crossfade 8 --gain -1 --normalize --fade-in 0 --fade-out 10 --sample-rate 44100 --bitrate 320 --out "D:\\Mixes\\BRNV Mix.mp3" | Out-Default',
    );
  });
  it("uses the project when there is one", () => {
    const cmd = cliCommand({ ...base, project: "D:\\p.brnvproj", format: "wav", wavBitDepth: 24, durationSeconds: 95 });
    expect(cmd).toBe('& "BRNVLooper.exe" --project "D:\\p.brnvproj" --sample-rate 44100 --bits 24 --out "D:\\Mixes\\BRNV Mix.mp3" | Out-Default');
  });
  it("writes odd durations in seconds and skips the seed for sequential", () => {
    const cmd = cliCommand({ ...base, mode: "sequential", durationSeconds: 95, gainDb: 0, normalize: false, fadeOut: 0 });
    expect(cmd).toContain("--mode sequential --duration 95s --crossfade 8 --gain 0 --no-normalize --fade-in 0 --fade-out 0 --sample-rate");
  });
  it("escapes PowerShell specials", () => {
    expect(psQuote("a`b$c")).toBe('"a``b`$c"');
  });
});

const RATES = [128, 192, 256, 320];
describe("parseCliCommand", () => {
  it("reads back what the app copies", () => {
    const text = cliCommand(base);
    expect(parseCliCommand(text, RATES)).toEqual({
      inputs: ["D:\\Music\\a.mp3", "D:\\Music\\b $1.wav"],
      mode: "smart",
      seed: 42,
      durationSeconds: 3600,
      crossfade: 8,
      gainDb: -1,
      normalize: true,
      fadeIn: 0,
      fadeOut: 10,
      sampleRate: 44100,
      bitrate: 320,
      out: "D:\\Mixes\\BRNV Mix.mp3",
    });
  });
  it("takes a short command from a person or an AI", () => {
    expect(parseCliCommand("BRNVLooper.exe --input D:\\Music --crossfade 6 -g -2.5 --out mix.wav", RATES)).toEqual({
      inputs: ["D:\\Music"],
      crossfade: 6,
      gainDb: -2.5,
      out: "mix.wav",
    });
    expect(parseCliCommand("--crossfade 4", RATES)).toEqual({ crossfade: 4 });
  });
  it("handles quotes and line continuations", () => {
    expect(tokenize("& 'C:\\a b\\x.exe' --out \"c d.mp3\" `\n --seed 3 | Out-Default")).toEqual(["C:\\a b\\x.exe", "--out", "c d.mp3", "--seed", "3"]);
  });
  it("explains mistakes", () => {
    const key = (t: string) => {
      try {
        parseCliCommand(t, RATES);
      } catch (e) {
        return (e as CommandError).key;
      }
      return null;
    };
    expect(key("--crossfade 40")).toBe("cmd.errRange");
    expect(key("--out x.ogg")).toBe("cmd.errOut");
    expect(key("--wat")).toBe("cmd.errUnknown");
    expect(key("--mode loud")).toBe("cmd.errMode");
    expect(key("--bitrate 100")).toBe("cmd.errChoice");
    expect(key("--seed")).toBe("cmd.errValue");
    expect(key("hello")).toBe("cmd.errEmpty");
  });
  it("reads durations like the exe", () => {
    expect(parseDuration("90")).toBe(5400);
    expect(parseDuration("1h30m")).toBe(5400);
    expect(parseDuration("1:30:00")).toBe(5400);
    expect(parseDuration("3600s")).toBe(3600);
    expect(() => parseDuration("soon")).toThrow();
  });
});
