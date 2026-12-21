import { describe, expect, it } from "vitest";
import { buildArrangement } from "./arrangement";
import { addLane, deleteClip, deleteLane, deleteRange, effectiveFades, fromArrangement, insertClip, moveClip, overlaps, rippleMove, snapTime, splitClip, timelineSpec, trimClip, type Timeline } from "./timeline";
import type { ReadyTrack } from "./types";

function track(id: string, duration: number): ReadyTrack {
  return {
    id,
    path: `C:/m/${id}.mp3`,
    fileName: `${id}.mp3`,
    colorIndex: 0,
    gainDb: 0,
    status: "ready",
    info: { path: `C:/m/${id}.mp3`, fileName: `${id}.mp3`, format: "MP3", codec: "mp3", duration, sampleRate: 44100, channels: 2, bitRate: 320000, sizeBytes: 1 },
  };
}
const tracks = [track("a", 100), track("b", 100)];
const byId = new Map(tracks.map((t) => [t.id, t]));
const base = (): Timeline => fromArrangement(buildArrangement(tracks, "sequential", 1, 10, 280));
const opts = { sampleRate: 44100, fadeIn: 0, fadeOut: 0, masterGainDb: 0, matchLoudness: false, totalDuration: 280 };

describe("clip timeline", () => {
  it("turns the generated mix into clips on two lanes with automatic crossfades", () => {
    const tl = base();
    expect(tl.clips.map((c) => [c.trackId, c.lane, c.start])).toEqual([
      ["a", 0, 0],
      ["b", 1, 90],
      ["a", 0, 180],
    ]);
    const f = effectiveFades(tl);
    expect(f.get(tl.clips[0].id)).toEqual({ fadeIn: 0, fadeOut: 10 });
    expect(f.get(tl.clips[1].id)).toEqual({ fadeIn: 10, fadeOut: 10 });
    expect(overlaps(tl).map((o) => [o.start, o.end])).toEqual([
      [90, 100],
      [180, 190],
    ]);
  });

  it("splits a clip and moving one part leaves silence", () => {
    let tl = splitClip(base(), "g0", 40);
    const right = tl.clips.find((c) => c.trackId === "a" && c.start === 40)!;
    expect(right.srcIn).toBe(40);
    expect(right.duration).toBe(60);
    tl = moveClip(tl, right.id, 55, 0);
    const spec = timelineSpec(tl, byId, 0, 120, { ...opts, totalDuration: 280 });
    const starts = spec.clips.map((c) => [c.start, c.srcIn, c.duration]);
    expect(starts).toContainEqual([0, 0, 40]);
    expect(starts).toContainEqual([55, 40, 60]); // 40–55 s is now silence
  });

  it("closing a gap pulls everything after the clip along", () => {
    let tl = deleteRange(base(), 20, 40); // a: 0–20 and 40–100, gap 20–40
    const right = tl.clips.find((c) => c.trackId === "a" && c.start === 40)!;
    tl = rippleMove(tl, right.id, 20, 0);
    expect(tl.clips.filter((c) => c.trackId === "a").map((c) => c.start)).toEqual([0, 20, 160]);
    expect(tl.clips.find((c) => c.trackId === "b")!.start).toBe(70);
    // Never moves anything before 0.
    tl = rippleMove(tl, right.id, -500, 0);
    expect(Math.min(...tl.clips.map((c) => c.start))).toBe(0);
  });

  it("deleting a clip leaves a gap instead of shifting the rest", () => {
    const tl = deleteClip(base(), "g1");
    expect(tl.clips.map((c) => c.start)).toEqual([0, 180]);
  });

  it("deletes a time range from all lanes", () => {
    const tl = deleteRange(base(), 20, 95);
    const a0 = tl.clips.filter((c) => c.trackId === "a" && c.start < 100);
    expect(a0.map((c) => [c.start, c.duration])).toEqual([
      [0, 20],
      [95, 5],
    ]);
    const b = tl.clips.find((c) => c.trackId === "b")!;
    expect([b.start, b.srcIn]).toEqual([95, 5]);
  });

  it("adds, uses and deletes lanes", () => {
    let tl = addLane(base());
    expect(tl.lanes).toBe(3);
    const ins = insertClip(tl, tracks[1], 30, 2);
    tl = ins.tl;
    expect(tl.clips.find((c) => c.id === ins.id)!.lane).toBe(2);
    tl = deleteLane(tl, 0);
    expect(tl.lanes).toBe(2);
    expect(tl.clips.every((c) => c.lane <= 1)).toBe(true);
    expect(tl.clips.filter((c) => c.trackId === "a")).toHaveLength(0);
  });

  it("trims clip edges within the track", () => {
    let tl = trimClip(base(), "g0", "start", 20, 100);
    expect(tl.clips[0]).toMatchObject({ start: 20, srcIn: 20, duration: 80 });
    tl = trimClip(tl, "g0", "start", -50, 100); // cannot reveal more than the track has
    expect(tl.clips[0]).toMatchObject({ start: 0, srcIn: 0, duration: 100 });
    tl = trimClip(tl, "g0", "end", 500, 100);
    expect(tl.clips[0].duration).toBe(100);
    tl = trimClip(tl, "g0", "end", 60, 100);
    expect(tl.clips[0].duration).toBe(60);
  });

  it("applies track gain and loudness matching to its clips", () => {
    const a = { ...tracks[0], gainDb: -6, loudness: -20 };
    const spec = timelineSpec(base(), new Map([["a", a], ["b", tracks[1]]]), 0, 50, { ...opts, matchLoudness: true, masterGainDb: 3 });
    expect(spec.clips[0].gain).toBeCloseTo(1); // -6 dB + 6 dB loudness match
    expect(spec.masterGain).toBeCloseTo(Math.pow(10, 3 / 20));
  });

  it("snaps to nearby clip edges", () => {
    expect(snapTime(99.6, base(), 1, "g1")).toBe(100);
    expect(snapTime(50, base(), 1)).toBe(50);
  });

  it("renders only the clips that touch the span, with fades and track edits", () => {
    const t2 = { ...tracks[0], keep: [[0, 30], [40, 100]] as [number, number][] };
    const spec = timelineSpec(base(), new Map([["a", t2], ["b", tracks[1]]]), 95, 120, opts);
    expect(spec.clips.map((c) => c.start)).toEqual([0, 90]);
    expect(spec.clips[0].keep).toEqual([[0, 30], [40, 100]]);
    expect(spec.clips[1].fadeIn).toBe(10);
    expect(spec).toMatchObject({ timelineOffset: 95, totalDuration: 25, timelineTotal: 280 });
  });
});

import { reorderClips } from "./timeline";
describe("reorderClips", () => {
  const c = (id: string, start: number, duration: number, lane: number) => ({ id, trackId: id, lane, start, srcIn: 0, duration, fadeIn: 0, fadeOut: 0 });
  it("swaps plays and keeps crossfades and lanes in place", () => {
    const tl = { lanes: 2, clips: [c("a", 0, 100, 0), c("b", 92, 60, 1), c("c", 144, 80, 0)] };
    const out = reorderClips(tl, 2, 0);
    const by = Object.fromEntries(out.clips.map((x) => [x.id, x]));
    expect(by.c).toMatchObject({ start: 0, lane: 0 });
    expect(by.a).toMatchObject({ start: 72, lane: 1 });
    expect(by.b).toMatchObject({ start: 164, lane: 0 });
    expect(reorderClips(tl, 1, 1)).toBe(tl);
  });
  it("keeps silence gaps where they were", () => {
    const tl = { lanes: 1, clips: [c("a", 0, 10, 0), c("b", 15, 10, 0)] };
    const out = reorderClips(tl, 1, 0);
    expect(out.clips.find((x) => x.id === "a")!.start).toBe(15);
  });
});
