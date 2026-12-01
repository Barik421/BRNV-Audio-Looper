import { describe, expect, it } from "vitest";
import { buildArrangement, maxCrossfadeFor, orderGenerator, rangeSpec, transitionPreviewSpec } from "./arrangement";
import type { ReadyTrack } from "./types";

function track(id: string, duration: number): ReadyTrack {
  return {
    id,
    path: `C:/music/${id}.mp3`,
    fileName: `${id}.mp3`,
    colorIndex: 0,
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
  const opts = { fadeOut: 4, sampleRate: 44100 };

  it("starts inside a crossfade from the outgoing track with a full tail", () => {
    const s = rangeSpec(arr, byId, 9, 29, opts);
    expect(s.segments.map((x) => x.path)).toEqual([byId.get("a")!.path, byId.get("b")!.path, byId.get("c")!.path, byId.get("a")!.path]);
    expect(s.segments[0].start).toBe(8);
    expect(s.skip).toBe(1);
    expect(s).toMatchObject({ totalDuration: 20, timelineOffset: 9, timelineTotal: 60 });
  });

  it("starts mid-track without skipping", () => {
    const s = rangeSpec(arr, byId, 12.5, 15, opts);
    expect(s.segments).toHaveLength(1);
    expect(s.segments[0]).toMatchObject({ path: byId.get("b")!.path, start: 4.5 });
    expect(s.skip).toBe(0);
  });

  it("clamps to the mix", () => {
    const s = rangeSpec(arr, byId, 50, 999, opts);
    expect(s.totalDuration).toBe(10);
  });
});

describe("transitionPreviewSpec", () => {
  it("renders lead-in, the full crossfade and a tail", () => {
    const tracks = [track("a", 180), track("b", 240)];
    const byId = new Map(tracks.map((t) => [t.id, t]));
    const arr = buildArrangement(tracks, "sequential", 1, 10, 3600);
    const { spec, timelineStart } = transitionPreviewSpec(arr, arr.transitions[0], byId, 44100);
    expect(spec.segments[0].start).toBe(164);
    expect(spec.segments[1].duration).toBe(16);
    expect(spec.totalDuration).toBe(22); // 16 s of A + 16 s of B - 10 s overlap
    expect(timelineStart).toBe(164);
  });
});
