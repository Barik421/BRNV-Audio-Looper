import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../state/useSettings";
import { parseProject, pickProjectSettings, projectKey, projectName, serializeProject, type ProjectState } from "./project";

const state: ProjectState = {
  tracks: [
    { id: "t1", path: "D:\\Music\\a.mp3", fileName: "a.mp3", colorIndex: 0, gainDb: -2, keep: [[0, 30], [40, 90]], groupId: "g1" },
    { id: "t2", path: "D:\\Music\\b.wav", fileName: "b.wav", colorIndex: 1, gainDb: 0, keep: null, groupId: null },
  ],
  settings: pickProjectSettings({ ...DEFAULT_SETTINGS, crossfade: 12, mode: "sequential" }),
  seed: 1234,
  edits: { lanes: 2, clips: [{ id: "c1", trackId: "t1", lane: 0, start: 0, srcIn: 0, duration: 70, fadeIn: 0, fadeOut: 3 }] },
  fileName: "Night drive",
};

describe("project files", () => {
  it("round-trips everything a project needs", () => {
    const back = parseProject(serializeProject(state, undefined));
    expect(back).toEqual(state);
    expect(projectKey(back)).toBe(projectKey(state));
  });

  it("keeps app preferences out of the project", () => {
    const keys = Object.keys(state.settings);
    expect(keys).not.toContain("language");
    expect(keys).not.toContain("folder");
    expect(keys).not.toContain("autosave");
  });

  it("drops clips of tracks that are not in the project and bad values", () => {
    const raw = JSON.parse(serializeProject(state, undefined));
    raw.edits.clips.push({ id: "c2", trackId: "gone", lane: 0, start: 0, srcIn: 0, duration: 5 });
    raw.tracks.push({ id: "t1", path: "dup.mp3" }, { path: 5 });
    raw.seed = "x";
    const back = parseProject(JSON.stringify(raw));
    expect(back.edits!.clips.map((c) => c.id)).toEqual(["c1"]);
    expect(back.tracks).toHaveLength(2);
    expect(back.seed).toBe(1);
  });

  it("rejects other files", () => {
    expect(() => parseProject("not json")).toThrow("notProject");
    expect(() => parseProject(JSON.stringify({ tracks: [] }))).toThrow("notProject");
    expect(() => parseProject(JSON.stringify({ app: "BRNV Audio Looper", format: 99, tracks: [] }))).toThrow("newerProject");
  });

  it("names projects after the file", () => {
    expect(projectName("D:\\Mixes\\Night drive.brnvproj")).toBe("Night drive");
  });
});
