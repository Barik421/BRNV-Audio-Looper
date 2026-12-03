import type { Arrangement, ArrangementItem, PlaybackMode, ReadyTrack, Transition } from "./types";

/** Hard cap so tiny tracks + long mixes can never freeze the UI. */
export const MAX_ITEMS = 20_000;
export const MAX_CROSSFADE = 30;
/** Crossfade at cut points inside an edited track (must match the Rust engine). */
export const EDIT_CROSSFADE = 0.03;

/** Loudness target for "match loudness" (streaming-platform standard). */
export const LOUDNESS_TARGET = -14;
/** Loudness matching never changes a track by more than this. */
const MAX_LOUDNESS_ADJUST = 12;

/** Small, fast, seedable PRNG (mulberry32). Same seed = same arrangement. */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function newSeed(): number {
  return Math.floor(Math.random() * 2 ** 32);
}

export const dbToGain = (db: number) => Math.pow(10, db / 20);

/** Length of the kept parts joined with short crossfades. */
export function keptDuration(keep: [number, number][] | null | undefined, fileDuration: number): number {
  const k = keep?.filter(([a, b]) => b > a);
  if (!k || k.length === 0) return fileDuration;
  return k.reduce((s, [a, b]) => s + (b - a), 0) - (k.length - 1) * EDIT_CROSSFADE;
}

/** Playable length of a track after trimming/cutting. */
export function trackDuration(t: ReadyTrack): number {
  return keptDuration(t.keep, t.info.duration);
}

/** Position in the source file for a position inside the edited (cut) audio. */
export function editedToFile(keep: [number, number][] | null | undefined, fileDuration: number, u: number): number {
  const k = keep?.filter(([a, b]) => b > a);
  if (!k || k.length === 0) return Math.max(0, Math.min(fileDuration, u));
  let pos = 0;
  for (let i = 0; i < k.length; i++) {
    const [a, b] = k[i];
    if (u <= pos + (b - a)) return a + Math.max(0, u - pos);
    pos += b - a - EDIT_CROSSFADE;
  }
  return k[k.length - 1][1];
}

/** Track volume in dB including optional loudness matching. */
export function trackGainDb(t: ReadyTrack, matchLoudness: boolean): number {
  let db = t.gainDb ?? 0;
  if (matchLoudness && t.loudness != null) {
    db += Math.max(-MAX_LOUDNESS_ADJUST, Math.min(MAX_LOUDNESS_ADJUST, LOUDNESS_TARGET - t.loudness));
  }
  return db;
}

/**
 * Yields unit indexes forever according to the playback mode.
 * - sequential: 0,1,2,…,n-1,0,1,…
 * - random:     independent uniform picks (repeats possible)
 * - smart:      shuffled "bags"; every unit plays once per round and the same
 *               unit never plays twice in a row (also across round boundaries).
 */
export function* orderGenerator(n: number, mode: PlaybackMode, seed: number): Generator<number> {
  if (n <= 0) return;
  const rng = createRng(seed);
  if (mode === "sequential") {
    for (let i = 0; ; i++) yield i % n;
  }
  if (mode === "random") {
    for (;;) yield Math.floor(rng() * n);
  }
  let last = -1;
  for (;;) {
    const bag = Array.from({ length: n }, (_, i) => i);
    for (let i = n - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [bag[i], bag[j]] = [bag[j], bag[i]];
    }
    if (n > 1 && bag[0] === last) {
      const j = 1 + Math.floor(rng() * (n - 1));
      [bag[0], bag[j]] = [bag[j], bag[0]];
    }
    for (const i of bag) {
      last = i;
      yield i;
    }
  }
}

/**
 * Playback units: every linked group plays as one block (its tracks back to
 * back, in library order) and shuffles move the whole block; other tracks are
 * units of one.
 */
export function linkUnits(tracks: ReadyTrack[]): number[][] {
  const units: number[][] = [];
  const byGroup = new Map<string, number[]>();
  tracks.forEach((t, i) => {
    if (!t.groupId) {
      units.push([i]);
      return;
    }
    let g = byGroup.get(t.groupId);
    if (!g) {
      g = [];
      byGroup.set(t.groupId, g);
      units.push(g); // the block sits where its first track is
    }
    g.push(i);
  });
  return units;
}

/** Largest usable crossfade for a set of tracks (half the shortest track, max 30 s). */
export function maxCrossfadeFor(tracks: ReadyTrack[]): number {
  if (tracks.length === 0) return MAX_CROSSFADE;
  const shortest = Math.min(...tracks.map(trackDuration));
  return Math.max(0, Math.min(MAX_CROSSFADE, Math.floor(shortest / 2)));
}

/**
 * Builds the timeline. With `customOrder` (a list of track ids edited by the
 * user) that order is used and repeated as needed to fill the duration;
 * otherwise the playback mode decides the order of link units.
 */
export function buildArrangement(
  tracks: ReadyTrack[],
  mode: PlaybackMode,
  seed: number,
  crossfade: number,
  targetSeconds: number,
): Arrangement {
  const xf = Math.max(0, Math.min(crossfade, maxCrossfadeFor(tracks)));
  const items: ArrangementItem[] = [];
  const transitions: Transition[] = [];
  if (tracks.length === 0 || targetSeconds <= 0) {
    return { items, transitions, totalDuration: Math.max(0, targetSeconds), crossfade: xf };
  }
  const units = linkUnits(tracks);
  const gen = (function* () {
    const unitGen = orderGenerator(units.length, mode, seed);
    for (;;) for (const i of units[unitGen.next().value as number]) yield tracks[i];
  })();
  while (items.length < MAX_ITEMS) {
    const track = gen.next().value as ReadyTrack;
    const keep = track.keep ?? null;
    const duration = keptDuration(keep, track.info.duration);
    const prev = items[items.length - 1];
    // Each transition may have its own crossfade; never more than half of either play.
    const xfIn = prev ? Math.max(0, Math.min(xf, prev.duration / 2, duration / 2)) : 0;
    const start = prev ? prev.end - xfIn : 0;
    const item: ArrangementItem = { index: items.length, trackId: track.id, start, end: start + duration, duration, keep, xfIn };
    if (prev) {
      transitions.push({ index: item.index, fromTrackId: prev.trackId, toTrackId: track.id, start: item.start, end: prev.end, crossfade: xfIn });
    }
    items.push(item);
    if (item.end >= targetSeconds) break;
  }
  return { items, transitions, totalDuration: targetSeconds, crossfade: xf };
}

export interface BedLayer {
  track: ReadyTrack;
  gainDb: number;
  /** Crossfade used when the background track loops. */
  crossfade: number;
}

/** The background layer laid out over the whole mix (looped with its own crossfade). */
export function bedArrangement(bed: BedLayer, totalSeconds: number): Arrangement {
  return buildArrangement([bed.track], "sequential", 0, bed.crossfade, totalSeconds);
}
