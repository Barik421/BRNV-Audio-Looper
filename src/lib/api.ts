import { invoke } from "@tauri-apps/api/core";
import type { AudioInfo, Encoding, EngineStatus, ExportResult, MixSpec } from "./types";

/** Thin, typed wrappers around the Rust commands. */
export const api = {
  engineStatus: () => invoke<EngineStatus>("engine_status"),
  probeAudio: (path: string) => invoke<AudioInfo>("probe_audio", { path }),
  waveform: (path: string, buckets: number) => invoke<number[]>("audio_waveform", { path, buckets }),
  loudness: (path: string) => invoke<number | null>("audio_loudness", { path }),
  defaultExportFolder: () => invoke<string | null>("default_export_folder"),
  folderExists: (path: string) => invoke<boolean>("folder_exists", { path }),
  startExport: (request: { jobId: string; mix: MixSpec; encoding: Encoding; folder: string; fileName: string }) =>
    invoke<ExportResult>("start_export", { request }),
  cancelExport: (jobId: string) => invoke<boolean>("cancel_export", { jobId }),
  renderPreview: (mix: MixSpec) => invoke<{ path: string | null }>("render_preview", { mix }),
  cancelPreview: () => invoke<void>("cancel_preview"),
  /** Interleaved stereo f32 PCM for a span of the mix. */
  renderPcm: (mix: MixSpec) => invoke<ArrayBuffer>("render_pcm", { mix }),
  clipboardPaths: () => invoke<string[]>("clipboard_paths"),
  readProject: (path: string) => invoke<string>("read_project", { path }),
  writeProject: (path: string, contents: string) => invoke<void>("write_project", { path, contents }),
  autosavePath: () => invoke<string>("autosave_path"),
  startupProject: () => invoke<string | null>("startup_project"),
  cliExecutable: () => invoke<string>("cli_executable"),
  collectAudioInputs: (paths: string[]) => invoke<string[]>("collect_audio_inputs", { paths }),
};

export const SUPPORTED_EXTENSIONS = ["mp3", "wav", "flac", "m4a", "ogg"] as const;

export function hasSupportedExtension(path: string): boolean {
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return (SUPPORTED_EXTENSIONS as readonly string[]).includes(ext);
}

export function errorMessage(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return "Something went wrong.";
}
