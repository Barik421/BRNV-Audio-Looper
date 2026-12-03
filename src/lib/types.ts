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

/** One play in a hand-edited order, with optional per-play changes. */
export interface OrderEntry {
  trackId: string;
  /** Kept parts of the file for this play only (cut on the timeline). */
  keep?: [number, number][] | null;
  /** Crossfade with the previous play, seconds (dragged on the timeline). */
  xfIn?: number | null;
  /** For a silence gap (trackId = SILENCE_ID): its length, seconds. */
  silence?: number;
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
  /** Per-play changes from the edited order, carried through edits. */
  override?: { keep?: [number, number][] | null; xfIn?: number | null };
  /** True for a silence gap. */
  silence?: boolean;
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

export interface Segment {
  path: string;
  start?: number;
  duration?: number | null;
  /** Linear gain. */
  gain?: number;
  keep?: [number, number][] | null;
  /** Overlap with the previous segment, seconds (per transition). */
  crossfadeIn?: number;
  /** A gap of silence instead of a file. */
  silence?: number;
}

export interface Layer {
  segments: Segment[];
  crossfade: number;
  /** Seconds of this layer to drop at the start (range starting mid-crossfade). */
  skip?: number;
  gain?: number;
}

export interface MixSpec {
  /** Layer 0 is the main sequence; others play underneath it. */
  layers: Layer[];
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
