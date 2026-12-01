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
  /** Track duration, seconds. */
  duration: number;
}

export interface Transition {
  /** Index of the incoming item. */
  index: number;
  fromTrackId: string;
  toTrackId: string;
  /** Overlap region on the timeline, seconds. */
  start: number;
  end: number;
}

export interface Arrangement {
  items: ArrangementItem[];
  transitions: Transition[];
  totalDuration: number;
  crossfade: number;
}

export type ExportFormat = "mp3" | "wav";

export interface Segment {
  path: string;
  start?: number;
  duration?: number | null;
}

export interface MixSpec {
  segments: Segment[];
  crossfade: number;
  totalDuration: number;
  fadeIn?: number;
  fadeOut?: number;
  sampleRate: number;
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
