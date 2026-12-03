import type { Arrangement, ArrangementItem, Layer, MixSpec, OrderEntry, PlaybackMode, ReadyTrack, Segment, Transition } from "./types";

/** Hard cap so tiny tracks + long mixes can never freeze the UI. */
export const MAX_ITEMS = 20_000;
export const MAX_CROSSFADE = 30;
/** Crossfade at cut points inside an edited track (must match the Rust engine). */
export const EDIT_CROSSFADE = 0.03;
/** Pseudo track id of a silence gap on the timeline. */
export const SILENCE_ID = "__silence__";
export const DEFAULT_SILENCE = 10;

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
  customOrder?: (OrderEntry | string)[] | null,
): Arrangement {
  const xf = Math.max(0, Math.min(crossfade, maxCrossfadeFor(tracks)));
  const items: ArrangementItem[] = [];
  const transitions: Transition[] = [];
  const byId = new Map(tracks.map((t, i) => [t.id, i]));
  const order: OrderEntry[] = (customOrder ?? []).map((e) => (typeof e === "string" ? { trackId: e } : e)).filter((e) => e.trackId === SILENCE_ID || byId.has(e.trackId));
  if (tracks.length === 0 || targetSeconds <= 0) {
    return { items, transitions, totalDuration: Math.max(0, targetSeconds), crossfade: xf };
  }
  const units = linkUnits(tracks);
  const gen: Iterator<OrderEntry> =
    order.length > 0
      ? (function* () {
          for (let i = 0; ; i++) yield order[i % order.length];
        })()
      : (function* () {
          const unitGen = orderGenerator(units.length, mode, seed);
          for (;;) for (const i of units[unitGen.next().value as number]) yield { trackId: tracks[i].id };
        })();
  while (items.length < MAX_ITEMS) {
    const entry = gen.next().value as OrderEntry;
    const isSilence = entry.trackId === SILENCE_ID;
    const track = isSilence ? null : tracks[byId.get(entry.trackId)!];
    const keep = isSilence ? null : (entry.keep ?? track!.keep ?? null);
    const duration = isSilence ? Math.max(0.5, entry.silence ?? DEFAULT_SILENCE) : keptDuration(keep, track!.info.duration);
    const prev = items[items.length - 1];
    // Each transition may have its own crossfade; never more than half of either play.
    const xfIn = prev ? Math.max(0, Math.min(entry.xfIn ?? xf, MAX_CROSSFADE, prev.duration / 2, duration / 2)) : 0;
    const start = prev ? prev.end - xfIn : 0;
    const override = entry.keep != null || entry.xfIn != null ? { keep: entry.keep, xfIn: entry.xfIn } : undefined;
    const item: ArrangementItem = { index: items.length, trackId: entry.trackId, start, end: start + duration, duration, keep, xfIn, override, silence: isSilence || undefined };
    if (prev) {
      transitions.push({ index: item.index, fromTrackId: prev.trackId, toTrackId: entry.trackId, start: item.start, end: prev.end, crossfade: xfIn });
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

export interface MixOptions {
  sampleRate: number;
  fadeIn: number;
  fadeOut: number;
  masterGainDb: number;
  matchLoudness: boolean;
  bed?: BedLayer | null;
}

function segmentFor(t: ReadyTrack | undefined, it: ArrangementItem, matchLoudness: boolean, start?: number, withXf = true): Segment {
  if (it.silence || !t) {
    const s: Segment = { path: "", silence: round6(Math.max(0, it.duration - (start ?? 0))) };
    if (withXf) s.crossfadeIn = round6(it.xfIn);
    return s;
  }
  const s: Segment = { path: t.path, gain: round6(dbToGain(trackGainDb(t, matchLoudness))) };
  if (it.keep && it.keep.length) s.keep = it.keep;
  if (start) s.start = round6(start);
  if (withXf) s.crossfadeIn = round6(it.xfIn);
  return s;
}

/**
 * One layer's share of the span [from, to). If `from` falls inside a
 * crossfade, rendering starts at the outgoing track early enough to rebuild the
 * whole overlap and the lead-in is skipped, so the output is sample-identical
 * to that span of the full mix.
 */
function layerRange(arrangement: Arrangement, tracksById: Map<string, ReadyTrack>, from: number, to: number, matchLoudness: boolean): Layer {
  const { items, crossfade: xf } = arrangement;
  if (items.length === 0) return { segments: [], crossfade: xf, skip: 0 };
  let j = 0;
  while (j + 1 < items.length && items[j + 1].start <= from) j++;
  if (j > 0 && from < items[j - 1].end) j--;
  const it = items[j];
  const hasNext = j + 1 < items.length;
  let segStart = from - it.start;
  // The mixer holds back `xf` seconds as the tail of each segment; make sure
  // the whole tail is rendered so the next crossfade is exact.
  const holdBack = hasNext ? items[j + 1].xfIn : 0;
  if (hasNext && it.duration - segStart < holdBack) segStart = Math.max(0, it.duration - holdBack);
  const skip = from - it.start - segStart;
  const segments: Segment[] = [segmentFor(tracksById.get(it.trackId), it, matchLoudness, segStart, false)];
  for (let k = j + 1; k < items.length && items[k].start < to; k++) {
    segments.push(segmentFor(tracksById.get(items[k].trackId), items[k], matchLoudness));
  }
  return { segments, crossfade: xf, skip: round6(skip) };
}

/** The background layer laid out over the whole mix (looped with its own crossfade). */
export function bedArrangement(bed: BedLayer, totalSeconds: number): Arrangement {
  return buildArrangement([bed.track], "sequential", 0, bed.crossfade, totalSeconds);
}

/**
 * Render job for the span [from, to) of the mix: player chunks, previews and
 * exports all go through this, so they always match each other.
 */
export function rangeSpec(arrangement: Arrangement, tracksById: Map<string, ReadyTrack>, from: number, to: number, opts: MixOptions): MixSpec {
  const { totalDuration } = arrangement;
  from = Math.max(0, Math.min(from, totalDuration));
  to = Math.max(from, Math.min(to, totalDuration));
  const layers: Layer[] = [layerRange(arrangement, tracksById, from, to, opts.matchLoudness)];
  if (opts.bed) {
    const bedArr = bedArrangement(opts.bed, totalDuration);
    const bedLayer = layerRange(bedArr, new Map([[opts.bed.track.id, opts.bed.track]]), from, to, opts.matchLoudness);
    bedLayer.gain = round6(dbToGain(opts.bed.gainDb));
    layers.push(bedLayer);
  }
  const fadeIn = Math.max(0, Math.min(opts.fadeIn, totalDuration / 2));
  const fadeOut = Math.max(0, Math.min(opts.fadeOut, totalDuration / 2));
  return {
    layers,
    totalDuration: round6(to - from),
    fadeIn,
    fadeOut,
    sampleRate: opts.sampleRate,
    timelineOffset: round6(from),
    timelineTotal: totalDuration,
    masterGain: round6(dbToGain(opts.masterGainDb)),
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
  opts: MixOptions,
): TransitionPreview {
  const from = Math.max(0, transition.start - PREVIEW_LEAD);
  const to = Math.min(arrangement.totalDuration, transition.end + PREVIEW_TAIL);
  return { spec: rangeSpec(arrangement, tracksById, from, to, opts), timelineStart: from };
}

// ---------------------------------------------------------------------------
// Timeline editing. Each operation turns the current arrangement into an
// explicit play order (keeping per-play changes) so the result is stable.
// ---------------------------------------------------------------------------

/** The plays that are heard, as an editable order with their per-play changes. */
export function entriesFrom(arrangement: Arrangement): OrderEntry[] {
  return arrangement.items
    .filter((it) => it.start < arrangement.totalDuration)
    .map((it) => {
      const e: OrderEntry = { trackId: it.trackId };
      if (it.silence) e.silence = it.duration;
      if (it.override?.keep != null) e.keep = it.override.keep;
      if (it.override?.xfIn != null) e.xfIn = it.override.xfIn;
      return e;
    });
}

/**
 * Removes the timeline span [a, b] from every play it touches (ripple delete:
 * everything after it moves left). Plays left shorter than 2 s are removed.
 */
export function cutTimeline(arrangement: Arrangement, tracksById: Map<string, ReadyTrack>, a: number, b: number, cutOut: (keep: [number, number][] | null | undefined, dur: number, sel: [number, number]) => [number, number][] | null | undefined): OrderEntry[] {
  const entries = entriesFrom(arrangement);
  const out: OrderEntry[] = [];
  entries.forEach((e, i) => {
    const it = arrangement.items[i];
    const s0 = Math.max(a, it.start);
    const s1 = Math.min(b, it.end);
    if (s1 - s0 < 0.05) {
      out.push(e);
      return;
    }
    if (it.silence) {
      // Cutting into a silence gap just makes it shorter.
      const left = it.duration - (s1 - s0);
      if (left >= 0.5) out.push({ ...e, silence: Math.round(left * 10) / 10 });
      return;
    }
    const t = tracksById.get(it.trackId)!;
    const dur = t.info.duration;
    const f0 = editedToFile(it.keep, dur, s0 - it.start);
    const f1 = editedToFile(it.keep, dur, s1 - it.start);
    const next = cutOut(it.keep, dur, [f0, f1]);
    if (next === undefined) return; // nothing useful left: drop this play
    out.push({ ...e, keep: next ?? [[0, dur]] });
  });
  return out;
}

/** Index at which something dropped at time `t` is inserted. */
export function insertIndex(arrangement: Arrangement, t: number): number {
  const visible = arrangement.items.filter((it) => it.start < arrangement.totalDuration);
  for (let k = 0; k < visible.length; k++) if (t < visible[k].start + visible[k].duration / 2) return k;
  return visible.length;
}

/** Inserts a gap of silence at the boundary nearest to `t`. */
export function insertSilence(arrangement: Arrangement, t: number, seconds = DEFAULT_SILENCE): { entries: OrderEntry[]; index: number } {
  const entries = entriesFrom(arrangement);
  const index = insertIndex(arrangement, t);
  entries.splice(index, 0, { trackId: SILENCE_ID, silence: seconds, xfIn: 0 });
  // A gap should start and end cleanly: no crossfade on either side.
  if (entries[index + 1]) entries[index + 1] = { ...entries[index + 1], xfIn: 0 };
  return { entries, index };
}

export function setSilenceLength(arrangement: Arrangement, index: number, seconds: number): OrderEntry[] {
  const entries = entriesFrom(arrangement);
  if (entries[index]?.trackId === SILENCE_ID) entries[index] = { ...entries[index], silence: Math.max(0.5, Math.min(3600, seconds)) };
  return entries;
}

/** Inserts a play of `trackId` at timeline position `t` (before or after the play under it). */
export function insertAt(arrangement: Arrangement, trackId: string, t: number): OrderEntry[] {
  const entries = entriesFrom(arrangement);
  let i = entries.length;
  for (let k = 0; k < entries.length; k++) {
    const it = arrangement.items[k];
    if (t < it.start + it.duration / 2) {
      i = k;
      break;
    }
  }
  entries.splice(i, 0, { trackId });
  return entries;
}

export function removeAt(arrangement: Arrangement, index: number): OrderEntry[] {
  const entries = entriesFrom(arrangement);
  if (entries.length > 1) entries.splice(index, 1);
  return entries;
}

export function moveEntry(arrangement: Arrangement, from: number, to: number): OrderEntry[] {
  const entries = entriesFrom(arrangement);
  if (from === to || to < 0 || to >= entries.length) return entries;
  const [e] = entries.splice(from, 1);
  entries.splice(to, 0, e);
  return entries;
}

/** Sets the crossfade of one transition (into play `itemIndex`). */
export function setTransitionXf(arrangement: Arrangement, itemIndex: number, xf: number): OrderEntry[] {
  const entries = entriesFrom(arrangement);
  if (entries[itemIndex]) entries[itemIndex] = { ...entries[itemIndex], xfIn: xf };
  return entries;
}

/** Largest crossfade allowed for one transition. */
export function maxTransitionXf(arrangement: Arrangement, itemIndex: number): number {
  const a = arrangement.items[itemIndex - 1];
  const b = arrangement.items[itemIndex];
  if (!a || !b) return 0;
  return Math.floor(Math.min(MAX_CROSSFADE, a.duration / 2, b.duration / 2));
}
