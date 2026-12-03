import { describe, expect, it } from "vitest";
import { buildArrangement, editedToFile, linkUnits, maxCrossfadeFor, orderGenerator, trackDuration } from "./arrangement";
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

  it("maps edited time back to the file", () => {
    expect(editedToFile([[0, 20], [50, 100]], 100, 10)).toBe(10);
    expect(editedToFile([[0, 20], [50, 100]], 100, 30)).toBeCloseTo(60.03);
  });
});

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

});
