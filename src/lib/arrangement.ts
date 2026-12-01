import type { Arrangement, ArrangementItem, MixSpec, PlaybackMode, ReadyTrack, Segment, Transition } from "./types";

/** Hard cap so tiny tracks + long mixes can never freeze the UI. */
export const MAX_ITEMS = 20_000;
export const MAX_CROSSFADE = 30;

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

/**
 * Yields track indexes forever according to the playback mode.
 * - sequential: 0,1,2,…,n-1,0,1,…
 * - random:     independent uniform picks (repeats possible)
 * - smart:      shuffled "bags"; every track plays once per round and the same
 *               track never plays twice in a row (also across round boundaries).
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

/** Largest usable crossfade for a set of tracks (half the shortest track, max 30 s). */
export function maxCrossfadeFor(tracks: ReadyTrack[]): number {
  if (tracks.length === 0) return MAX_CROSSFADE;
  const shortest = Math.min(...tracks.map((t) => t.info.duration));
  return Math.max(0, Math.min(MAX_CROSSFADE, Math.floor(shortest / 2)));
}

/**
 * Builds the timeline. With `customOrder` (a list of track ids edited by the
 * user) that order is used and repeated as needed to fill the duration;
 * otherwise the playback mode decides the order.
 */
export function buildArrangement(
  tracks: ReadyTrack[],
  mode: PlaybackMode,
  seed: number,
  crossfade: number,
  targetSeconds: number,
  customOrder?: string[] | null,
): Arrangement {
  const xf = Math.max(0, Math.min(crossfade, maxCrossfadeFor(tracks)));
  const items: ArrangementItem[] = [];
  const transitions: Transition[] = [];
  const byId = new Map(tracks.map((t, i) => [t.id, i]));
  const order = customOrder?.filter((id) => byId.has(id)) ?? [];
  if (tracks.length === 0 || targetSeconds <= 0) {
    return { items, transitions, totalDuration: Math.max(0, targetSeconds), crossfade: xf };
  }
  const gen: Iterator<number> =
    order.length > 0
      ? (function* () {
          for (let i = 0; ; i++) yield byId.get(order[i % order.length])!;
        })()
      : orderGenerator(tracks.length, mode, seed);
  let t = 0;
  while (items.length < MAX_ITEMS) {
    const track = tracks[gen.next().value as number];
    const duration = track.info.duration;
    const item: ArrangementItem = { index: items.length, trackId: track.id, start: t, end: t + duration, duration };
    const prev = items[items.length - 1];
    if (prev) {
      transitions.push({ index: item.index, fromTrackId: prev.trackId, toTrackId: track.id, start: item.start, end: prev.end });
    }
    items.push(item);
    if (item.end >= targetSeconds) break;
    t = item.end - xf;
  }
  return { items, transitions, totalDuration: targetSeconds, crossfade: xf };
}

export function mixSpecFor(
  arrangement: Arrangement,
  tracksById: Map<string, ReadyTrack>,
  opts: { fadeOut: number; sampleRate: number },
): MixSpec {
  return {
    segments: arrangement.items.map((it) => ({ path: tracksById.get(it.trackId)!.path })),
    crossfade: arrangement.crossfade,
    totalDuration: arrangement.totalDuration,
    fadeIn: 0,
    fadeOut: Math.min(opts.fadeOut, arrangement.totalDuration / 2),
    sampleRate: opts.sampleRate,
  };
}

/**
 * A span [from, to) of the mix as its own render job (player chunks and
 * "export selected range"). Output is sample-identical to that span of the
 * full mix: if `from` falls inside a crossfade, rendering starts at the
 * outgoing track early enough to rebuild the whole overlap, and the lead-in is
 * skipped. Master fades stay anchored to the full mix.
 */
export function rangeSpec(
  arrangement: Arrangement,
  tracksById: Map<string, ReadyTrack>,
  from: number,
  to: number,
  opts: { fadeOut: number; sampleRate: number },
): MixSpec {
  const { items, crossfade: xf, totalDuration } = arrangement;
  from = Math.max(0, Math.min(from, totalDuration));
  to = Math.max(from, Math.min(to, totalDuration));
  // Last item that has started at `from`.
  let j = 0;
  while (j + 1 < items.length && items[j + 1].start <= from) j++;
  // Inside the overlap with the previous item? Start from the outgoing one.
  if (j > 0 && from < items[j - 1].end) j--;
  const it = items[j];
  const hasNext = j + 1 < items.length;
  let segStart = from - it.start;
  // The mixer holds back `xf` seconds as the tail of each segment; make sure
  // the whole tail is rendered so the next crossfade is exact.
  if (hasNext && it.duration - segStart < xf) segStart = Math.max(0, it.duration - xf);
  const skip = from - it.start - segStart;
  const segments: Segment[] = [{ path: tracksById.get(it.trackId)!.path, start: round6(segStart) }];
  for (let k = j + 1; k < items.length && items[k].start < to; k++) {
    segments.push({ path: tracksById.get(items[k].trackId)!.path });
  }
  return {
    segments,
    crossfade: xf,
    totalDuration: round6(to - from),
    fadeIn: 0,
    fadeOut: Math.min(opts.fadeOut, totalDuration / 2),
    sampleRate: opts.sampleRate,
    skip: round6(skip),
    timelineOffset: round6(from),
    timelineTotal: totalDuration,
  };
}

const round6 = (v: number) => Math.round(v * 1e6) / 1e6;

export const PREVIEW_LEAD = 6;
export const PREVIEW_TAIL = 6;

export interface TransitionPreview {
  spec: MixSpec;
  /** Timeline second at which the preview audio starts. */
  timelineStart: number;
}

/** A short clip around one transition, rendered by the same engine as the export. */
export function transitionPreviewSpec(
  arrangement: Arrangement,
  transition: Transition,
  tracksById: Map<string, ReadyTrack>,
  sampleRate: number,
): TransitionPreview {
  const a = arrangement.items[transition.index - 1];
  const b = arrangement.items[transition.index];
  const xf = arrangement.crossfade;
  const aStart = Math.max(0, a.duration - xf - PREVIEW_LEAD);
  const bLen = Math.min(b.duration, xf + PREVIEW_TAIL);
  const total = a.duration - aStart + bLen - xf;
  return {
    spec: {
      segments: [
        { path: tracksById.get(a.trackId)!.path, start: aStart },
        { path: tracksById.get(b.trackId)!.path, start: 0, duration: bLen },
      ],
      crossfade: xf,
      totalDuration: Math.round(total * 1000) / 1000,
      fadeIn: 0,
      fadeOut: 0,
      sampleRate,
    },
    timelineStart: a.start + aStart,
  };
}
