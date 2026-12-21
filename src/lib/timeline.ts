/**
 * Clip timeline, as in an audio editor: clips sit on lanes at a position;
 * where there is no clip there is silence. Overlapping clips crossfade
 * automatically over the overlap. The generated mix (playback mode +
 * duration) is turned into clips; once you edit, the clips are yours.
 */
import { dbToGain, trackDuration, trackGainDb } from "./arrangement";
import type { Arrangement, MixSpec, ReadyTrack } from "./types";

export interface Clip {
  id: string;
  trackId: string;
  lane: number;
  /** Timeline position, seconds. */
  start: number;
  /** Where in the (edited) track the clip begins, seconds. */
  srcIn: number;
  duration: number;
  /** Fades set by hand; overlaps add an automatic crossfade on top. */
  fadeIn: number;
  fadeOut: number;
}

export interface Timeline {
  lanes: number;
  clips: Clip[];
}

/** A crossfade between two overlapping clips. */
export interface Overlap {
  index: number;
  fromClip: string;
  toClip: string;
  fromTrackId: string;
  toTrackId: string;
  start: number;
  end: number;
}

export const MIN_CLIP = 0.1;
const SNAP_EPS = 1e-6;

let seq = 0;
export const newClipId = () => `c${Date.now().toString(36)}${(seq++).toString(36)}`;

/** The generated mix as clips: plays alternate between two lanes. */
export function fromArrangement(arr: Arrangement): Timeline {
  const clips: Clip[] = arr.items
    .filter((it) => it.start < arr.totalDuration)
    .map((it, i) => ({ id: `g${i}`, trackId: it.trackId, lane: i % 2, start: it.start, srcIn: 0, duration: it.duration, fadeIn: 0, fadeOut: 0 }));
  return { lanes: 2, clips };
}

export const clipEnd = (c: Clip) => c.start + c.duration;

/** Fades actually applied: the overlap with neighbouring clips, or the hand-set fade if longer. */
export function effectiveFades(tl: Timeline): Map<string, { fadeIn: number; fadeOut: number }> {
  const out = new Map<string, { fadeIn: number; fadeOut: number }>();
  const sorted = [...tl.clips].sort((a, b) => a.start - b.start);
  for (const c of sorted) out.set(c.id, { fadeIn: c.fadeIn, fadeOut: c.fadeOut });
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    for (let j = i + 1; j < sorted.length && sorted[j].start < clipEnd(a); j++) {
      const b = sorted[j];
      if (clipEnd(b) <= clipEnd(a)) continue; // b lies inside a: just layered
      const ov = clipEnd(a) - b.start;
      if (ov <= SNAP_EPS) continue;
      const fa = out.get(a.id)!;
      const fb = out.get(b.id)!;
      fa.fadeOut = Math.max(fa.fadeOut, Math.min(ov, a.duration / 2));
      fb.fadeIn = Math.max(fb.fadeIn, Math.min(ov, b.duration / 2));
    }
  }
  return out;
}

export function overlaps(tl: Timeline): Overlap[] {
  const res: Overlap[] = [];
  const sorted = [...tl.clips].sort((a, b) => a.start - b.start);
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    for (let j = i + 1; j < sorted.length && sorted[j].start < clipEnd(a); j++) {
      const b = sorted[j];
      if (clipEnd(b) <= clipEnd(a) || clipEnd(a) - b.start <= SNAP_EPS) continue;
      res.push({ index: res.length, fromClip: a.id, toClip: b.id, fromTrackId: a.trackId, toTrackId: b.trackId, start: b.start, end: clipEnd(a) });
    }
  }
  return res.sort((x, y) => x.start - y.start).map((o, i) => ({ ...o, index: i }));
}

// ---------------------------------------------------------------------------
// Edits (pure: each returns a new timeline)
// ---------------------------------------------------------------------------

export function splitClip(tl: Timeline, id: string, t: number): Timeline {
  const c = tl.clips.find((x) => x.id === id);
  if (!c || t <= c.start + MIN_CLIP || t >= clipEnd(c) - MIN_CLIP) return tl;
  const left: Clip = { ...c, duration: t - c.start, fadeOut: 0 };
  const right: Clip = { ...c, id: newClipId(), start: t, srcIn: c.srcIn + (t - c.start), duration: clipEnd(c) - t, fadeIn: 0 };
  return { ...tl, clips: tl.clips.flatMap((x) => (x.id === id ? [left, right] : [x])) };
}

/** Splits every clip under time `t` (all lanes, or one lane). */
export function splitAt(tl: Timeline, t: number, lane?: number): Timeline {
  let out = tl;
  for (const c of tl.clips) if ((lane === undefined || c.lane === lane) && c.start < t && t < clipEnd(c)) out = splitClip(out, c.id, t);
  return out;
}

/**
 * Moves a clip and everything that starts after it (on all lanes) by the same
 * amount, so closing a gap pulls the rest of the mix along. The lane changes
 * for the dragged clip only.
 */
/** Clips that move along when `id` is dragged with ripple: it and everything starting at or after it. */
export function rippleSet(tl: Timeline, id: string): Set<string> {
  const c = tl.clips.find((x) => x.id === id);
  return new Set(c ? tl.clips.filter((x) => x.id === id || x.start >= c.start - SNAP_EPS).map((x) => x.id) : []);
}

export function rippleMove(tl: Timeline, id: string, start: number, lane: number): Timeline {
  const c = tl.clips.find((x) => x.id === id);
  if (!c) return tl;
  const after = (x: Clip) => x.id !== id && x.start >= c.start - SNAP_EPS;
  const first = Math.min(c.start, ...tl.clips.filter(after).map((x) => x.start));
  const d = Math.max(start - c.start, -first);
  return {
    ...tl,
    clips: tl.clips.map((x) =>
      x.id === id ? { ...x, start: x.start + d, lane: Math.max(0, Math.min(tl.lanes - 1, lane)) } : after(x) ? { ...x, start: x.start + d } : x,
    ),
  };
}

/**
 * Moves the clip at position `from` (in time order) to position `to`, like
 * reordering a playlist. Each position keeps its lane and its gap or overlap
 * with the clip before it, so the mix keeps its shape; the clips themselves
 * (with their own fades) change places. Overlaps never exceed half of either clip.
 */
export function reorderClips(tl: Timeline, from: number, to: number): Timeline {
  const sorted = [...tl.clips].sort((a, b) => a.start - b.start || a.lane - b.lane);
  if (from === to || from < 0 || to < 0 || from >= sorted.length || to >= sorted.length) return tl;
  const slots = sorted.map((c, i) => ({ lane: c.lane, gap: i === 0 ? c.start : c.start - clipEnd(sorted[i - 1]) }));
  const order = sorted.slice();
  const [moved] = order.splice(from, 1);
  order.splice(to, 0, moved);
  const clips: Clip[] = [];
  let prevEnd = 0;
  order.forEach((c, i) => {
    let start: number;
    if (i === 0) start = slots[0].gap;
    else {
      const prev = clips[i - 1];
      const gap = slots[i].gap;
      start = gap >= 0 ? prevEnd + gap : prevEnd - Math.min(-gap, prev.duration / 2, c.duration / 2);
    }
    start = Math.max(0, start);
    clips.push({ ...c, start, lane: slots[i].lane });
    prevEnd = start + c.duration;
  });
  return { ...tl, clips };
}

export function moveClip(tl: Timeline, id: string, start: number, lane: number): Timeline {
  return { ...tl, clips: tl.clips.map((c) => (c.id === id ? { ...c, start: Math.max(0, start), lane: Math.max(0, Math.min(tl.lanes - 1, lane)) } : c)) };
}

export function deleteClip(tl: Timeline, id: string): Timeline {
  return { ...tl, clips: tl.clips.filter((c) => c.id !== id) };
}

/** Removes the span [a, b] from every clip (leaves silence there). */
export function deleteRange(tl: Timeline, a: number, b: number): Timeline {
  let out = splitAt(splitAt(tl, a), b);
  out = { ...out, clips: out.clips.filter((c) => !(c.start >= a - SNAP_EPS && clipEnd(c) <= b + SNAP_EPS)) };
  return out;
}

export function setClipFade(tl: Timeline, id: string, which: "in" | "out", seconds: number): Timeline {
  return {
    ...tl,
    clips: tl.clips.map((c) => {
      if (c.id !== id) return c;
      const v = Math.max(0, Math.min(seconds, c.duration / 2));
      return which === "in" ? { ...c, fadeIn: v } : { ...c, fadeOut: v };
    }),
  };
}

export function insertClip(tl: Timeline, track: ReadyTrack, start: number, lane: number): { tl: Timeline; id: string } {
  const id = newClipId();
  const clip: Clip = { id, trackId: track.id, lane: Math.max(0, Math.min(tl.lanes - 1, lane)), start: Math.max(0, start), srcIn: 0, duration: trackDuration(track), fadeIn: 0, fadeOut: 0 };
  return { tl: { ...tl, clips: [...tl.clips, clip] }, id };
}

/**
 * Drags one edge of a clip: the start edge reveals or hides the beginning of
 * the track (the audio stays in place), the end edge its end.
 */
export function trimClip(tl: Timeline, id: string, edge: "start" | "end", t: number, sourceLength: number): Timeline {
  return {
    ...tl,
    clips: tl.clips.map((c) => {
      if (c.id !== id) return c;
      if (edge === "start") {
        const s = Math.max(c.start - c.srcIn, 0, Math.min(t, clipEnd(c) - MIN_CLIP));
        const d = s - c.start;
        const duration = c.duration - d;
        return { ...c, start: s, srcIn: c.srcIn + d, duration, fadeIn: Math.min(c.fadeIn, duration / 2) };
      }
      const e = Math.max(c.start + MIN_CLIP, Math.min(t, c.start + sourceLength - c.srcIn));
      const duration = e - c.start;
      return { ...c, duration, fadeOut: Math.min(c.fadeOut, duration / 2) };
    }),
  };
}

/** The span heard when previewing an overlap: a few seconds before and after it. */
export function overlapPreviewSpan(ov: Overlap, total: number, lead = 6, tail = 6): [number, number] {
  return [Math.max(0, ov.start - lead), Math.min(total, ov.end + tail)];
}

/** Clips in timeline order (what the list under the timeline shows). */
export function clipsInOrder(tl: Timeline, total: number): Clip[] {
  return tl.clips.filter((c) => c.start < total).sort((a, b) => a.start - b.start || a.lane - b.lane);
}

export function addLane(tl: Timeline): Timeline {
  return { ...tl, lanes: Math.min(16, tl.lanes + 1) };
}

/** Deletes a lane and its clips; lanes below move up. */
export function deleteLane(tl: Timeline, lane: number): Timeline {
  if (tl.lanes <= 1) return tl;
  return {
    lanes: tl.lanes - 1,
    clips: tl.clips.filter((c) => c.lane !== lane).map((c) => (c.lane > lane ? { ...c, lane: c.lane - 1 } : c)),
  };
}

/**
 * Keeps clips valid when the library changes: clips of removed tracks go, and
 * clips of a track that was trimmed shorter end where the track now ends.
 */
export function fitToTracks(tl: Timeline, tracksById: Map<string, ReadyTrack>): Timeline {
  let changed = false;
  const clips: Clip[] = [];
  for (const c of tl.clips) {
    const t = tracksById.get(c.trackId);
    if (!t) {
      changed = true;
      continue;
    }
    const len = trackDuration(t);
    if (c.srcIn + c.duration <= len + 1e-6) {
      clips.push(c);
      continue;
    }
    changed = true;
    const duration = len - c.srcIn;
    if (duration >= MIN_CLIP) clips.push({ ...c, duration, fadeIn: Math.min(c.fadeIn, duration / 2), fadeOut: Math.min(c.fadeOut, duration / 2) });
  }
  return changed ? { ...tl, clips } : tl;
}

/** Snaps a time to nearby clip edges / the playhead (within `tolerance` seconds). */
export function snapTime(t: number, tl: Timeline, tolerance: number, exclude?: string | Set<string>, extra: number[] = []): number {
  const skip = (id: string) => (typeof exclude === "string" ? id === exclude : !!exclude?.has(id));
  let best = t;
  let bestD = tolerance;
  const points = [0, ...extra];
  for (const c of tl.clips) if (!skip(c.id)) points.push(c.start, clipEnd(c));
  for (const p of points) {
    const d = Math.abs(p - t);
    if (d < bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

export interface RenderOptions {
  sampleRate: number;
  fadeIn: number;
  fadeOut: number;
  masterGainDb: number;
  matchLoudness: boolean;
  totalDuration: number;
}

/**
 * Render job for the span [from, to): the clips that touch it, with their
 * effective fades, gains and the track edits. Player chunks, previews and
 * exports all go through here, so they always match each other.
 */
export function timelineSpec(tl: Timeline, tracksById: Map<string, ReadyTrack>, from: number, to: number, opts: RenderOptions): MixSpec {
  const total = opts.totalDuration;
  from = Math.max(0, Math.min(from, total));
  to = Math.max(from, Math.min(to, total));
  const fades = effectiveFades(tl);
  const clips: MixSpec["clips"] = [];
  for (const c of tl.clips) {
    if (c.start >= to || clipEnd(c) <= from) continue;
    const t = tracksById.get(c.trackId);
    if (!t) continue;
    const f = fades.get(c.id)!;
    clips.push({
      path: t.path,
      start: r6(c.start),
      srcIn: r6(c.srcIn),
      duration: r6(c.duration),
      gain: r6(dbToGain(trackGainDb(t, opts.matchLoudness))),
      fadeIn: r6(f.fadeIn),
      fadeOut: r6(f.fadeOut),
      keep: t.keep && t.keep.length ? t.keep : null,
    });
  }
  return {
    clips,
    totalDuration: r6(to - from),
    timelineOffset: r6(from),
    timelineTotal: total,
    fadeIn: Math.max(0, Math.min(opts.fadeIn, total / 2)),
    fadeOut: Math.max(0, Math.min(opts.fadeOut, total / 2)),
    masterGain: r6(dbToGain(opts.masterGainDb)),
    sampleRate: opts.sampleRate,
  };
}

const r6 = (v: number) => Math.round(v * 1e6) / 1e6;
