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
  const totalMin = Math.round(seconds / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let v = bytes / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 ? 0 : 1)} ${units[i]}`;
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
