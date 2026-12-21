/**
 * Project files (.brnvproj): the library (file paths, not the audio), track
 * edits, the timeline and the mix settings, as JSON. A project also carries
 * the finished render job (`mix`), so the command line can export it exactly
 * as the app would without re-implementing the timeline.
 */
import type { Settings } from "../state/useSettings";
import type { Timeline } from "./timeline";
import type { MixSpec, Track } from "./types";

export const PROJECT_EXTENSION = "brnvproj";
const FORMAT = 1;

/** Settings that belong to a project (the rest are app preferences). */
export const PROJECT_SETTING_KEYS = [
  "mode",
  "durationMinutes",
  "customDuration",
  "crossfade",
  "format",
  "mp3Bitrate",
  "wavBitDepth",
  "fadeOutEnabled",
  "fadeOutSeconds",
  "fadeInSeconds",
  "masterGainDb",
  "matchLoudness",
  "sampleRate",
] as const satisfies readonly (keyof Settings)[];
export type ProjectSettings = Pick<Settings, (typeof PROJECT_SETTING_KEYS)[number]>;

export interface ProjectTrack {
  id: string;
  path: string;
  fileName: string;
  colorIndex: number;
  gainDb: number;
  keep: [number, number][] | null;
  groupId: string | null;
}

export interface ProjectState {
  tracks: ProjectTrack[];
  settings: ProjectSettings;
  seed: number;
  edits: Timeline | null;
  /** Export file name, if the user typed one. */
  fileName: string | null;
}

export interface ProjectFile extends ProjectState {
  app: "BRNV Audio Looper";
  format: number;
  savedAt: string;
  mix?: MixSpec;
}

export function projectTracks(tracks: Track[]): ProjectTrack[] {
  return tracks.map((t) => ({
    id: t.id,
    path: t.path,
    fileName: t.fileName,
    colorIndex: t.colorIndex,
    gainDb: t.gainDb,
    keep: t.keep && t.keep.length ? t.keep : null,
    groupId: t.groupId ?? null,
  }));
}

export function pickProjectSettings(s: Settings): ProjectSettings {
  const out = {} as Record<string, unknown>;
  for (const k of PROJECT_SETTING_KEYS) out[k] = s[k];
  return out as ProjectSettings;
}

/** What decides whether the project has unsaved changes. */
export function projectKey(state: ProjectState): string {
  return JSON.stringify({ ...state, tracks: state.tracks.map(({ fileName: _f, ...t }) => t) });
}

export function serializeProject(state: ProjectState, mix: MixSpec | undefined): string {
  const file: ProjectFile = { app: "BRNV Audio Looper", format: FORMAT, savedAt: new Date().toISOString(), ...state, mix };
  return JSON.stringify(file, null, 1);
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Reads a project file; throws a user-facing message if it is not one. */
export function parseProject(text: string): ProjectState {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("notProject");
  }
  const p = raw as Partial<ProjectFile>;
  if (!p || typeof p !== "object" || p.app !== "BRNV Audio Looper" || !Array.isArray(p.tracks)) throw new Error("notProject");
  if (isNum(p.format) && p.format > FORMAT) throw new Error("newerProject");

  const tracks: ProjectTrack[] = [];
  const ids = new Set<string>();
  for (const t of p.tracks as Partial<ProjectTrack>[]) {
    if (!t || typeof t.path !== "string" || typeof t.id !== "string" || ids.has(t.id)) continue;
    ids.add(t.id);
    const keep = Array.isArray(t.keep) ? t.keep.filter((k): k is [number, number] => Array.isArray(k) && isNum(k[0]) && isNum(k[1]) && k[1] > k[0]) : null;
    tracks.push({
      id: t.id,
      path: t.path,
      fileName: typeof t.fileName === "string" ? t.fileName : (t.path.split(/[\\/]/).pop() ?? t.path),
      colorIndex: isNum(t.colorIndex) ? Math.max(0, Math.floor(t.colorIndex)) : tracks.length,
      gainDb: isNum(t.gainDb) ? Math.max(-60, Math.min(24, t.gainDb)) : 0,
      keep: keep && keep.length ? keep : null,
      groupId: typeof t.groupId === "string" ? t.groupId : null,
    });
  }

  const settings = {} as Record<string, unknown>;
  const src = (p.settings ?? {}) as Record<string, unknown>;
  for (const k of PROJECT_SETTING_KEYS) if (k in src && src[k] !== undefined && src[k] !== null) settings[k] = src[k];

  let edits: Timeline | null = null;
  const e = p.edits as Timeline | null | undefined;
  if (e && isNum(e.lanes) && Array.isArray(e.clips)) {
    const clips = e.clips.filter(
      (c) => c && typeof c.id === "string" && ids.has(c.trackId) && isNum(c.lane) && isNum(c.start) && isNum(c.srcIn) && isNum(c.duration) && c.duration > 0,
    );
    const lanes = Math.max(1, Math.min(16, Math.floor(e.lanes)));
    edits = {
      lanes,
      clips: clips.map((c) => ({ ...c, lane: Math.max(0, Math.min(lanes - 1, c.lane)), fadeIn: isNum(c.fadeIn) ? c.fadeIn : 0, fadeOut: isNum(c.fadeOut) ? c.fadeOut : 0 })),
    };
  }

  return {
    tracks,
    settings: settings as ProjectSettings,
    seed: isNum(p.seed) ? p.seed >>> 0 : 1,
    edits,
    fileName: typeof p.fileName === "string" && p.fileName.trim() ? p.fileName : null,
  };
}

/** "D:\\Mixes\\Night drive.brnvproj" -> "Night drive". */
export function projectName(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  return base.replace(/\.brnvproj$/i, "");
}
