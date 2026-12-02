/**
 * Track editing on "kept parts": a track is a list of [start, end] ranges of
 * the source file (seconds) that are played back-to-back. Trimming and
 * cutting only change this list; the file itself is never modified.
 */
export type Ranges = [number, number][];

/** Pieces shorter than this are dropped (they would only make clicks). */
export const MIN_PIECE = 0.1;
/** An edit may not leave less audio than this. */
export const MIN_KEPT = 2;

export function normalize(keep: Ranges | null | undefined, fileDuration: number): Ranges {
  const r = (keep && keep.length ? keep : [[0, fileDuration]]) as Ranges;
  return r
    .map(([a, b]) => [Math.max(0, a), Math.min(fileDuration, b)] as [number, number])
    .filter(([a, b]) => b - a >= MIN_PIECE)
    .sort((x, y) => x[0] - y[0]);
}

export const keptLength = (r: Ranges) => r.reduce((s, [a, b]) => s + (b - a), 0);

/** null when nothing is removed any more (the whole file is kept). */
function finish(r: Ranges, fileDuration: number): Ranges | null {
  const out = r.filter(([a, b]) => b - a >= MIN_PIECE).map(([a, b]) => [round3(a), round3(b)] as [number, number]);
  if (out.length === 1 && out[0][0] <= 0.001 && out[0][1] >= fileDuration - 0.001) return null;
  return out;
}

/** Keep only the selected part. Returns undefined if too little would remain. */
export function trimTo(keep: Ranges | null | undefined, fileDuration: number, sel: [number, number]): Ranges | null | undefined {
  const [s, e] = sel[0] <= sel[1] ? sel : [sel[1], sel[0]];
  const r = normalize(keep, fileDuration)
    .map(([a, b]) => [Math.max(a, s), Math.min(b, e)] as [number, number])
    .filter(([a, b]) => b > a);
  if (keptLength(r) < MIN_KEPT) return undefined;
  return finish(r, fileDuration);
}

/** Remove the selected part. Returns undefined if too little would remain. */
export function cutOut(keep: Ranges | null | undefined, fileDuration: number, sel: [number, number]): Ranges | null | undefined {
  const [s, e] = sel[0] <= sel[1] ? sel : [sel[1], sel[0]];
  const r: Ranges = [];
  for (const [a, b] of normalize(keep, fileDuration)) {
    if (e <= a || s >= b) r.push([a, b]);
    else {
      if (s > a) r.push([a, s]);
      if (e < b) r.push([e, b]);
    }
  }
  if (keptLength(r) < MIN_KEPT) return undefined;
  return finish(r, fileDuration);
}

/** Is the file position `t` inside a kept part? */
export function isKept(keep: Ranges | null | undefined, t: number): boolean {
  if (!keep || keep.length === 0) return true;
  return keep.some(([a, b]) => t >= a && t < b);
}

/** Next kept position at or after `t` (for previewing the edit), or null at the end. */
export function nextKept(keep: Ranges | null | undefined, t: number): number | null {
  if (!keep || keep.length === 0) return t;
  for (const [a, b] of keep) {
    if (t < a) return a;
    if (t < b) return t;
  }
  return null;
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;
