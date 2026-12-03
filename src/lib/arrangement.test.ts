import { describe, expect, it } from "vitest";
import { buildArrangement, dbToGain, linkUnits, maxCrossfadeFor, orderGenerator, rangeSpec, trackDuration, transitionPreviewSpec, type MixOptions } from "./arrangement";
import type { ReadyTrack } from "./types";

function track(id: string, duration: number): ReadyTrack {
  return {
    id,
    path: `C:/music/${id}.mp3`,
    fileName: `${id}.mp3`,
    colorIndex: 0,
    gainDb: 0,
    status: "ready",
    info: { path: `C:/music/${id}.mp3`, fileName: `${id}.mp3`, format: "MP3", codec: "mp3", duration, sampleRate: 44100, channels: 2, bitRate: 320000, sizeBytes: 1 },
  };
}

const take = (gen: Generator<number>, n: number) => Array.from({ length: n }, () => gen.next().value as number);

describe("orderGenerator", () => {
  it("sequential loops in library order", () => {
    expect(take(orderGenerator(3, "sequential", 1), 7)).toEqual([0, 1, 2, 0, 1, 2, 0]);
  });

  it("smart shuffle plays every track once per round, never twice in a row", () => {
    for (let seed = 0; seed < 200; seed++) {
      const n = 2 + (seed % 6);
      const seq = take(orderGenerator(n, "smart", seed), n * 12);
      for (let r = 0; r < 12; r++) {
        expect(new Set(seq.slice(r * n, r * n + n)).size).toBe(n);
      }
      for (let i = 1; i < seq.length; i++) expect(seq[i]).not.toBe(seq[i - 1]);
    }
  });

  it("random shuffle uses every track and is reproducible by seed", () => {
    const a = take(orderGenerator(4, "random", 42), 400);
    const b = take(orderGenerator(4, "random", 42), 400);
    expect(a).toEqual(b);
    expect(new Set(a).size).toBe(4);
  });

  it("different seeds give different smart orders", () => {
    const a = take(orderGenerator(8, "smart", 1), 16).join();
    const b = take(orderGenerator(8, "smart", 2), 16).join();
    expect(a).not.toBe(b);
  });
});

describe("buildArrangement", () => {
  const tracks = [track("a", 180), track("b", 240)];

  it("covers the target duration with crossfaded items", () => {
    const arr = buildArrangement(tracks, "sequential", 1, 10, 3600);
    const last = arr.items[arr.items.length - 1];
    expect(last.end).toBeGreaterThanOrEqual(3600);
    expect(arr.items[arr.items.length - 2].end).toBeLessThan(3600);
    for (let i = 1; i < arr.items.length; i++) {
      expect(arr.items[i].start).toBeCloseTo(arr.items[i - 1].end - 10);
    }
    expect(arr.transitions.length).toBe(arr.items.length - 1);
    expect(arr.totalDuration).toBe(3600);
  });

  it("includes the last→first loop transition in sequential mode", () => {
    const arr = buildArrangement(tracks, "sequential", 1, 10, 1000);
    expect(arr.transitions[1]).toMatchObject({ fromTrackId: "b", toTrackId: "a" });
  });

  it("clamps the crossfade to half the shortest track", () => {
    const arr = buildArrangement([track("s", 20), track("l", 300)], "sequential", 1, 30, 600);
    expect(arr.crossfade).toBe(10);
    expect(maxCrossfadeFor([track("s", 20)])).toBe(10);
  });

  it("returns an empty arrangement without tracks", () => {
    expect(buildArrangement([], "smart", 1, 5, 60).items).toEqual([]);
  });

  it("is capped for pathological inputs", () => {
    const arr = buildArrangement([track("tiny", 1)], "sequential", 1, 0, 36000);
    expect(arr.items.length).toBeLessThanOrEqual(20000);
  });
});

describe("custom order", () => {
  it("repeats the edited order to fill the duration and ignores removed tracks", () => {
    const tracks = [track("a", 100), track("b", 100), track("c", 100)];
    const arr = buildArrangement(tracks, "smart", 1, 0, 700, ["c", "a", "gone", "c"]);
    expect(arr.items.map((i) => i.trackId)).toEqual(["c", "a", "c", "c", "a", "c", "c"]);
  });
});

describe("rangeSpec", () => {
  const tracks = [track("a", 10), track("b", 12), track("c", 9)];
  const byId = new Map(tracks.map((t) => [t.id, t]));
  // a 0–10, b 8–20, c 18–27, a 25–35 …
  const arr = buildArrangement(tracks, "sequential", 1, 2, 60);
  const opts: MixOptions = { fadeOut: 4, fadeIn: 0, sampleRate: 44100, masterGainDb: 0, matchLoudness: false };

  it("starts inside a crossfade from the outgoing track with a full tail", () => {
    const s = rangeSpec(arr, byId, 9, 29, opts);
    expect(s.layers[0].segments.map((x) => x.path)).toEqual([byId.get("a")!.path, byId.get("b")!.path, byId.get("c")!.path, byId.get("a")!.path]);
    expect(s.layers[0].segments[0].start).toBe(8);
    expect(s.layers[0].skip).toBe(1);
    expect(s).toMatchObject({ totalDuration: 20, timelineOffset: 9, timelineTotal: 60 });
  });

  it("starts mid-track without skipping", () => {
    const s = rangeSpec(arr, byId, 12.5, 15, opts);
    expect(s.layers[0].segments).toHaveLength(1);
    expect(s.layers[0].segments[0]).toMatchObject({ path: byId.get("b")!.path, start: 4.5 });
    expect(s.layers[0].skip).toBe(0);
  });

  it("clamps to the mix", () => {
    const s = rangeSpec(arr, byId, 50, 999, opts);
    expect(s.totalDuration).toBe(10);
  });
});

describe("transitionPreviewSpec", () => {
  it("renders the crossfade with a lead-in and tail, via the same range logic", () => {
    const tracks = [track("a", 180), track("b", 240)];
    const byId = new Map(tracks.map((t) => [t.id, t]));
    const arr = buildArrangement(tracks, "sequential", 1, 10, 3600);
    const opts: MixOptions = { fadeOut: 0, fadeIn: 0, sampleRate: 44100, masterGainDb: 0, matchLoudness: false };
    const { spec, timelineStart } = transitionPreviewSpec(arr, arr.transitions[0], byId, opts);
    // Transition 170–180 s: preview 164–186 s.
    expect(timelineStart).toBe(164);
    expect(spec.totalDuration).toBe(22);
    expect(spec.layers[0].segments.map((s) => s.path)).toEqual([byId.get("a")!.path, byId.get("b")!.path]);
    expect(spec.layers[0].segments[0].start).toBe(164);
  });
});

describe("links, cuts, gain and background layer", () => {
  it("keeps linked tracks together in shuffles", () => {
    const tracks = [track("intro", 60), track("main", 120), track("x", 90), track("y", 90)];
    tracks[0].groupId = "g";
    tracks[1].groupId = "g";
    expect(linkUnits(tracks)).toEqual([[0, 1], [2], [3]]);
    for (let seed = 0; seed < 50; seed++) {
      const arr = buildArrangement(tracks, "smart", seed, 5, 3600);
      const ids = arr.items.map((i) => i.trackId);
      ids.forEach((id, k) => {
        if (id === "intro" && k + 1 < ids.length) expect(ids[k + 1]).toBe("main");
        if (id === "main") expect(ids[k - 1]).toBe("intro");
      });
    }
  });

  it("uses the edited length of a cut track", () => {
    const t = track("c", 100);
    t.keep = [[0, 20], [50, 80]];
    expect(trackDuration(t)).toBeCloseTo(50 - 0.03);
    const arr = buildArrangement([t], "sequential", 1, 0, 120);
    expect(arr.items[0].duration).toBeCloseTo(49.97);
  });

  it("passes gains, cuts and the background layer to the engine", () => {
    const a = track("a", 100);
    a.gainDb = -6;
    a.loudness = -20;
    a.keep = [[0, 30], [40, 100]];
    const bedTrack = track("rain", 50);
    const byId = new Map([[a.id, a]]);
    const arr = buildArrangement([a], "sequential", 1, 5, 300);
    const s = rangeSpec(arr, byId, 0, 300, { fadeIn: 3, fadeOut: 5, sampleRate: 48000, masterGainDb: 3, matchLoudness: true, bed: { track: bedTrack, gainDb: -12, crossfade: 4 } });
    // -6 dB plus +6 dB loudness match (-20 → -14) = 0 dB.
    expect(s.layers[0].segments[0].gain).toBeCloseTo(1);
    expect(s.layers[0].segments[0].keep).toEqual([[0, 30], [40, 100]]);
    expect(s.layers).toHaveLength(2);
    expect(s.layers[1].gain).toBeCloseTo(dbToGain(-12));
    expect(s.layers[1].crossfade).toBe(4);
    expect(s.masterGain).toBeCloseTo(dbToGain(3));
    expect(s).toMatchObject({ fadeIn: 3, fadeOut: 5 });
  });
});

import { cutTimeline, editedToFile, entriesFrom, insertAt, maxTransitionXf, removeAt, setTransitionXf } from "./arrangement";
import { cutOut } from "./edit";

describe("timeline editing", () => {
  const tracks = [track("a", 100), track("b", 100)];
  const byId = new Map(tracks.map((t) => [t.id, t]));
  // a 0–100, b 90–190, a 180–280 … (10 s crossfades)
  const base = () => buildArrangement(tracks, "sequential", 1, 10, 280);

  it("gives one transition its own crossfade without touching the others", () => {
    const arr = buildArrangement(tracks, "sequential", 1, 10, 280, setTransitionXf(base(), 1, 25));
    expect(arr.transitions[0].crossfade).toBe(25);
    expect(arr.transitions[1].crossfade).toBe(10);
    expect(arr.items[1].start).toBe(75);
    expect(maxTransitionXf(arr, 1)).toBe(30);
  });

  it("cuts a span out of the mix and moves everything after it left", () => {
    const arr = base();
    const edited = buildArrangement(tracks, "sequential", 1, 10, 280, cutTimeline(arr, byId, 20, 50, cutOut));
    expect(edited.items[0].duration).toBeCloseTo(70 - 0.03);
    expect(edited.items[0].keep).toEqual([[0, 20], [50, 100]]);
    expect(edited.items[1].start).toBeCloseTo(arr.items[1].start - 30 - 0.03 + 0, 1);
    // Other plays of the same track are untouched.
    expect(edited.items[2].keep).toBeNull();
  });

  it("maps edited time back to the file", () => {
    expect(editedToFile([[0, 20], [50, 100]], 100, 10)).toBe(10);
    expect(editedToFile([[0, 20], [50, 100]], 100, 30)).toBeCloseTo(60.03);
  });

  it("inserts a dropped track and removes plays", () => {
    const arr = base();
    const ins = insertAt(arr, "b", 10); // before the first play
    expect(ins.map((e) => e.trackId).slice(0, 3)).toEqual(["b", "a", "b"]);
    const rem = removeAt(arr, 0);
    expect(rem[0].trackId).toBe("b");
    expect(entriesFrom(arr)).toHaveLength(3);
  });
});

import { insertSilence, SILENCE_ID } from "./arrangement";

describe("groups and silence", () => {
  it("links tracks that are not next to each other", () => {
    const tracks = [track("a", 60), track("x", 90), track("b", 60), track("y", 90), track("c", 60)];
    tracks[0].groupId = "g";
    tracks[2].groupId = "g";
    tracks[4].groupId = "g";
    expect(linkUnits(tracks)).toEqual([[0, 2, 4], [1], [3]]);
    for (let seed = 0; seed < 30; seed++) {
      const ids = buildArrangement(tracks, "smart", seed, 0, 3600).items.map((i) => i.trackId);
      ids.forEach((id, k) => {
        if (id === "a" && k + 2 < ids.length) expect([ids[k + 1], ids[k + 2]]).toEqual(["b", "c"]);
      });
    }
  });

  it("puts a gap of silence on the timeline and renders it", () => {
    const tracks = [track("a", 100), track("b", 100)];
    const byId = new Map(tracks.map((t) => [t.id, t]));
    const base = buildArrangement(tracks, "sequential", 1, 10, 400);
    const { entries, index } = insertSilence(base, 95, 15);
    expect(index).toBe(1);
    const arr = buildArrangement(tracks, "sequential", 1, 10, 400, entries);
    expect(arr.items[1]).toMatchObject({ trackId: SILENCE_ID, duration: 15, silence: true, xfIn: 0 });
    expect(arr.items[1].start).toBe(100);
    expect(arr.items[2].start).toBe(115);
    const spec = rangeSpec(arr, byId, 0, 400, { fadeIn: 0, fadeOut: 0, sampleRate: 44100, masterGainDb: 0, matchLoudness: false });
    expect(spec.layers[0].segments[1]).toMatchObject({ path: "", silence: 15 });
  });
});
