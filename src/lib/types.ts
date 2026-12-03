export type PlaybackMode = "sequential" | "random" | "smart";

export interface AudioInfo {
  path: string;
  fileName: string;
  format: string;
  codec: string;
  duration: number;
  sampleRate: number;
  channels: number;
  bitRate: number | null;
  sizeBytes: number;
}

export type TrackStatus = "loading" | "ready";

export interface Track {
  id: string;
  path: string;
  fileName: string;
  colorIndex: number;
  status: TrackStatus;
  info?: AudioInfo;
  /** Downsampled peaks 0..1; undefined while loading. */
  peaks?: number[];
  /** Per-track volume, dB. */
  gainDb: number;
  /** Integrated loudness (LUFS), measured after import; null = silent/unknown. */
  loudness?: number | null;
  /** Parts of the file to keep (file seconds) after trimming or cutting. */
  keep?: [number, number][] | null;
  /** Tracks with the same group id always play together, back to back (library order). */
  groupId?: string | null;
}

export interface ReadyTrack extends Track {
  status: "ready";
  info: AudioInfo;
}

export interface ArrangementItem {
  /** Position in the arrangement. */
  index: number;
  trackId: string;
  /** Timeline start, seconds. */
  start: number;
  /** Timeline end of the full track, seconds (may exceed the mix length). */
  end: number;
  /** Play duration, seconds (after cuts). */
  duration: number;
  /** Effective kept parts for this play (per-play cut, else the track's). */
  keep?: [number, number][] | null;
  /** Overlap with the previous play, seconds. */
  xfIn: number;
}

export interface Transition {
  /** Index of the incoming item. */
  index: number;
  fromTrackId: string;
  toTrackId: string;
  /** Overlap region on the timeline, seconds. */
  start: number;
  end: number;
  crossfade: number;
}

export interface Arrangement {
  items: ArrangementItem[];
  transitions: Transition[];
  totalDuration: number;
  crossfade: number;
}

export type ExportFormat = "mp3" | "wav";

/** One clip for the engine: a part of a file placed on the mix timeline. */
export interface ClipSpec {
  path: string;
  /** Timeline position, seconds. */
  start: number;
  /** Position in the (edited) file where the clip begins. */
  srcIn: number;
  duration: number;
  /** Linear gain. */
  gain: number;
  fadeIn: number;
  fadeOut: number;
  keep: [number, number][] | null;
}

export interface MixSpec {
  /** Clips that touch the rendered span; gaps between them are silence. */
  clips: ClipSpec[];
  totalDuration: number;
  fadeIn?: number;
  fadeOut?: number;
  sampleRate: number;
  /** Position of this output on the full mix timeline (seconds). */
  timelineOffset?: number;
  /** Full mix length, so master fades land in the right place for a range. */
  timelineTotal?: number;
  /** Linear master gain. */
  masterGain?: number;
}

export type Encoding = { kind: "mp3"; bitrate: number } | { kind: "wav"; bitDepth: number };

export interface EngineStatus {
  available: boolean;
  ffmpegVersion: string | null;
  message: string | null;
}

export type ExportResult =
  | { status: "completed"; path: string; fileName: string; duration: number; elapsedMs: number; sizeBytes: number }
  | { status: "cancelled"; elapsedMs: number };

export interface ExportProgressEvent {
  jobId: string;
  framesWritten: number;
  totalFrames: number;
  elapsedMs: number;
}
