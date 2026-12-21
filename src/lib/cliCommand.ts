import type { PlaybackMode } from "./types";

/** What a "copy as command" needs: the app's current export settings. */
export interface CliCommandInput {
  /** The app's executable, or its Store alias "BRNVLooper.exe". */
  exe: string;
  /** A saved project renders exactly (timeline edits included). */
  project: string | null;
  /** Otherwise the library's files, in library order. */
  inputs: string[];
  out: string;
  mode: PlaybackMode;
  seed: number;
  durationSeconds: number;
  crossfade: number;
  gainDb: number;
  normalize: boolean;
  fadeIn: number;
  fadeOut: number;
  sampleRate: number;
  format: "mp3" | "wav";
  mp3Bitrate: number;
  wavBitDepth: number;
}

/** A PowerShell double-quoted string (` and $ escaped). */
export function psQuote(s: string): string {
  return `"${s.replace(/`/g, "``").replace(/\$/g, "`$").replace(/"/g, '`"')}"`;
}

function durationArg(seconds: number): string {
  const s = Math.max(1, Math.round(seconds));
  return s % 60 === 0 ? `${s / 60}m` : `${s}s`;
}

const num = (n: number) => String(Math.round(n * 100) / 100);

/** A PowerShell command line that renders the mix without opening the window. */
export function cliCommand(o: CliCommandInput): string {
  const parts = [`& ${psQuote(o.exe)}`];
  if (o.project) {
    parts.push(`--project ${psQuote(o.project)}`);
  } else {
    parts.push(`--input ${o.inputs.map(psQuote).join(" ")}`);
    parts.push(`--mode ${o.mode}`);
    if (o.mode !== "sequential") parts.push(`--seed ${o.seed}`);
    parts.push(`--duration ${durationArg(o.durationSeconds)}`);
    parts.push(`--crossfade ${num(o.crossfade)}`);
    parts.push(`--gain ${num(o.gainDb)}`);
    parts.push(o.normalize ? "--normalize" : "--no-normalize");
    parts.push(`--fade-in ${num(o.fadeIn)}`);
    parts.push(`--fade-out ${num(o.fadeOut)}`);
  }
  parts.push(`--sample-rate ${o.sampleRate}`);
  parts.push(o.format === "mp3" ? `--bitrate ${o.mp3Bitrate}` : `--bits ${o.wavBitDepth}`);
  parts.push(`--out ${psQuote(o.out)}`);
  // The app is a windowed exe: without a pipe PowerShell starts it and moves on
  // at once; piping makes it wait, show the progress and set $LASTEXITCODE.
  parts.push("| Out-Default");
  return parts.join(" ");
}

// ---------- reading a command back (the in-app command line) ----------

/** A command-line problem; `key` is an i18n string, `vars` its values. */
export class CommandError extends Error {
  constructor(
    public key: string,
    public vars: Record<string, string> = {},
  ) {
    super(key);
  }
}

/** What a command asks for; only the options it names are set. */
export interface ParsedCommand {
  project?: string;
  inputs?: string[];
  out?: string;
  mode?: PlaybackMode;
  seed?: number;
  durationSeconds?: number;
  crossfade?: number;
  gainDb?: number;
  normalize?: boolean;
  fadeIn?: number;
  fadeOut?: number;
  sampleRate?: 44100 | 48000;
  bitrate?: number;
  bits?: 16 | 24;
}

/** Splits a PowerShell / cmd / bash style command line into words. Stops at a pipe. */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const ch = text[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "|" || ch === "#") break;
    let word = "";
    let quoted = false;
    while (i < n && !/\s/.test(text[i])) {
      const c = text[i];
      if (c === "|") break;
      if (c === '"') {
        quoted = true;
        i++;
        while (i < n && text[i] !== '"') {
          if (text[i] === "`" && i + 1 < n) i++;
          word += text[i++];
        }
        i++;
      } else if (c === "'") {
        quoted = true;
        i++;
        while (i < n) {
          if (text[i] === "'" && text[i + 1] === "'") {
            word += "'";
            i += 2;
          } else if (text[i] === "'") break;
          else word += text[i++];
        }
        i++;
      } else {
        word += c;
        i++;
      }
    }
    // Line continuations (` ^ \) and PowerShell's call operator are not words.
    if (quoted || !["`", "^", "\\", "&"].includes(word)) out.push(word);
    if (i < n && text[i] === "|") break;
  }
  return out;
}

/** 90 = minutes; also 45m, 1h30m, 3600s, 1:30:00 (same rules as the exe). */
export function parseDuration(s: string): number {
  const v = s.trim().toLowerCase();
  const bad = () => new CommandError("cmd.errDuration", { value: s });
  if (/^\d+(\.\d+)?$/.test(v)) return Number(v) * 60;
  if (v.includes(":")) {
    const p = v.split(":");
    if (p.length < 2 || p.length > 3 || p.some((x) => !/^\d+(\.\d+)?$/.test(x))) throw bad();
    return p.reduce((acc, x) => acc * 60 + Number(x), 0);
  }
  const re = /(\d+(?:\.\d+)?)\s*(h|m|s)/g;
  let total = 0;
  let used = "";
  for (let m = re.exec(v); m; m = re.exec(v)) {
    total += Number(m[1]) * (m[2] === "h" ? 3600 : m[2] === "m" ? 60 : 1);
    used += m[0];
  }
  if (!used || used.replace(/\s/g, "") !== v.replace(/\s/g, "")) throw bad();
  return total;
}

/** Reads a command line (as copied from the app, or written by a person or an AI). */
export function parseCliCommand(text: string, bitrates: ReadonlyArray<number>): ParsedCommand {
  const words = tokenize(text);
  let i = 0;
  // The program itself (and anything before the first option) is skipped.
  while (i < words.length && !words[i].startsWith("-")) i++;
  if (i >= words.length) throw new CommandError("cmd.errEmpty");
  const p: ParsedCommand = {};
  const value = (flag: string) => {
    const v = words[++i];
    if (v === undefined || (v.startsWith("-") && !/^-\d/.test(v))) throw new CommandError("cmd.errValue", { flag });
    return v;
  };
  const number = (flag: string, min: number, max: number) => {
    const raw = value(flag);
    const v = Number(raw.replace(",", "."));
    if (!Number.isFinite(v)) throw new CommandError("cmd.errNumber", { flag, value: raw });
    if (v < min || v > max) throw new CommandError("cmd.errRange", { flag, value: raw, min: String(min), max: String(max) });
    return v;
  };
  for (; i < words.length; i++) {
    const w = words[i];
    switch (w.toLowerCase()) {
      case "--input":
      case "-i": {
        const list: string[] = [];
        while (i + 1 < words.length && !words[i + 1].startsWith("-")) list.push(words[++i]);
        if (!list.length) throw new CommandError("cmd.errValue", { flag: w });
        p.inputs = [...(p.inputs ?? []), ...list];
        break;
      }
      case "--out":
      case "-o": {
        const out = value(w);
        if (!/\.(mp3|wav)$/i.test(out)) throw new CommandError("cmd.errOut", { value: out });
        p.out = out;
        break;
      }
      case "--project":
      case "-p":
        p.project = value(w);
        break;
      case "--duration":
      case "-d": {
        const d = parseDuration(value(w));
        if (d < 1 || d > 24 * 3600) throw new CommandError("cmd.errDuration", { value: words[i] });
        p.durationSeconds = d;
        break;
      }
      case "--minutes":
        p.durationSeconds = number(w, 1 / 60, 24 * 60) * 60;
        break;
      case "--mode":
      case "-m": {
        const m = value(w).toLowerCase();
        if (m === "sequential" || m === "seq" || m === "order") p.mode = "sequential";
        else if (m === "smart" || m === "smart-shuffle" || m === "shuffle") p.mode = "smart";
        else if (m === "random") p.mode = "random";
        else throw new CommandError("cmd.errMode", { value: words[i] });
        break;
      }
      case "--seed":
        p.seed = Math.round(number(w, 0, 4294967295));
        break;
      case "--crossfade":
      case "-x":
        p.crossfade = number(w, 0, 30);
        break;
      case "--gain":
      case "-g":
        p.gainDb = number(w, -60, 18);
        break;
      case "--normalize":
      case "--match-loudness":
        p.normalize = true;
        break;
      case "--no-normalize":
        p.normalize = false;
        break;
      case "--fade-in":
        p.fadeIn = number(w, 0, 600);
        break;
      case "--fade-out":
        p.fadeOut = number(w, 0, 600);
        break;
      case "--sample-rate": {
        const r = number(w, 0, 1e6);
        if (r !== 44100 && r !== 48000) throw new CommandError("cmd.errChoice", { flag: w, value: words[i], options: "44100, 48000" });
        p.sampleRate = r;
        break;
      }
      case "--bitrate": {
        const b = number(w, 0, 1e4);
        if (!bitrates.includes(b)) throw new CommandError("cmd.errChoice", { flag: w, value: words[i], options: bitrates.join(", ") });
        p.bitrate = b;
        break;
      }
      case "--bits": {
        const b = number(w, 0, 64);
        if (b !== 16 && b !== 24) throw new CommandError("cmd.errChoice", { flag: w, value: words[i], options: "16, 24" });
        p.bits = b;
        break;
      }
      case "--quiet":
      case "-q":
        break;
      default:
        throw new CommandError("cmd.errUnknown", { flag: w });
    }
  }
  return p;
}
