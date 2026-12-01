/** Harmonious, mid-saturation track identities that read well on #0C1018. */
export const TRACK_COLORS = [
  "#59B8EC", // waveform blue
  "#9B82D7", // purple
  "#49C69C", // teal green
  "#E3A857", // amber
  "#E07FA0", // rose
  "#7C9CF2", // periwinkle
  "#5FC7C9", // cyan
  "#C58BD8", // orchid
] as const;

export function trackColor(index: number): string {
  return TRACK_COLORS[index % TRACK_COLORS.length];
}

/** "#RRGGBB" + alpha -> rgba() */
export function withAlpha(hex: string, alpha: number): string {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}
