import { getLang, translate } from "../i18n";

/** 3725 -> "1:02:05", 225 -> "3:45" */
export function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

/** 5400 -> "1 h 30 min", 900 -> "15 min" */
export function formatLongDuration(seconds: number): string {
  const l = getLang();
  const totalMin = Math.round(seconds / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  const H = translate(l, "unit.h");
  const M = translate(l, "unit.min");
  if (h === 0) return `${m} ${M}`;
  return m === 0 ? `${h} ${H}` : `${h} ${H} ${m} ${M}`;
}

export function formatBytes(bytes: number): string {
  const l = getLang();
  if (bytes < 1024) return `${bytes} ${translate(l, "unit.B")}`;
  const units = ["unit.KB", "unit.MB", "unit.GB"] as const;
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  const num = v.toFixed(v >= 100 ? 0 : 1);
  return `${l === "uk" ? num.replace(".", ",") : num} ${translate(l, units[i])}`;
}

/**
 * Parses a typed mix length into seconds. Accepts "90" (minutes), "45:00"
 * (m:ss), "1:30:00" (h:mm:ss), "2h", "1.5h", "2h 30m", "90m", "90 хв",
 * "2 год". Returns null when it can't be understood.
 */
export function parseDurationInput(input: string): number | null {
  const s = input.trim().toLowerCase().replace(",", ".");
  if (!s) return null;
  if (s.includes(":")) {
    const parts = s.split(":").map((p) => p.trim());
    if (parts.length > 3 || parts.some((p) => !/^\d+(\.\d+)?$/.test(p))) return null;
    const n = parts.map(Number);
    const secs = n.length === 3 ? n[0] * 3600 + n[1] * 60 + n[2] : n[0] * 60 + n[1];
    return Math.round(secs);
  }
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s) * 60);
  // Longer unit names first so "hrs" is not read as "h" + leftovers.
  const re = /(\d+(?:\.\d+)?)\s*(hours|hour|hrs|hr|h|години|годин|год|г|minutes|minute|mins|min|m|хвилини|хвилин|хвилина|хв|seconds|second|secs|sec|s|сек|с)/gu;
  let total = 0;
  let consumed = "";
  for (const m of s.matchAll(re)) {
    const v = Number(m[1]);
    const u = m[2];
    if (/^(h|hr|hrs|hour|hours|год|г)$/.test(u)) total += v * 3600;
    else if (/^(s|sec|secs|second|seconds|с|сек)$/.test(u)) total += v;
    else total += v * 60;
    consumed += m[0];
  }
  if (!consumed || consumed.replace(/\s/g, "").length !== s.replace(/\s/g, "").length) return null;
  return Math.round(total);
}

export function formatElapsed(ms: number): string {
  return formatDuration(ms / 1000);
}

export function fileStem(fileName: string): string {
  const i = fileName.lastIndexOf(".");
  return i > 0 ? fileName.slice(0, i) : fileName;
}

/** Rough output size estimate, shown before export. */
export function estimateSize(seconds: number, format: "mp3" | "wav", kbps: number, bitDepth: number, sampleRate: number): number {
  if (format === "mp3") return (seconds * kbps * 1000) / 8;
  return seconds * sampleRate * 2 * (bitDepth / 8) + 44;
}
