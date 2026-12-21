import { useCallback, useEffect, useState } from "react";
import type { LanguageSetting } from "../i18n";
import type { ExportFormat, PlaybackMode } from "../lib/types";

export const DURATION_PRESETS = [15, 30, 60, 90, 120, 180] as const;

export interface Settings {
  mode: PlaybackMode;
  /** Minutes; one of DURATION_PRESETS or a custom value. */
  durationMinutes: number;
  customDuration: boolean;
  crossfade: number;
  format: ExportFormat;
  mp3Bitrate: number;
  wavBitDepth: 16 | 24;
  folder: string | null;
  fadeOutEnabled: boolean;
  fadeOutSeconds: number;
  /** Fade-in at the very start of the mix, seconds (0 = off). */
  fadeInSeconds: number;
  /** Master volume, dB. */
  masterGainDb: number;
  /** Bring all tracks to the same loudness (EBU R128, -14 LUFS). */
  matchLoudness: boolean;
  sampleRate: 44100 | 48000;
  language: LanguageSetting;
  /** Save the project automatically (to its file, or to an internal autosave). */
  autosave: boolean;
  /** Open the last project when the app starts. */
  reopenLast: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  mode: "smart",
  durationMinutes: 60,
  customDuration: false,
  crossfade: 8,
  format: "mp3",
  mp3Bitrate: 320,
  wavBitDepth: 16,
  folder: null,
  fadeOutEnabled: true,
  fadeOutSeconds: 10,
  fadeInSeconds: 0,
  masterGainDb: 0,
  matchLoudness: false,
  sampleRate: 44100,
  language: "system",
  autosave: true,
  reopenLast: true,
};

const KEY = "brnv.audio-looper.settings.v1";

function load(): Settings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(raw) as Partial<Settings>) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function useSettings() {
  const [settings, setSettings] = useState<Settings>(load);
  useEffect(() => {
    localStorage.setItem(KEY, JSON.stringify(settings));
  }, [settings]);
  const update = useCallback(<K extends keyof Settings>(key: K, value: Settings[K]) => {
    setSettings((s) => ({ ...s, [key]: value }));
  }, []);
  const patch = useCallback((p: Partial<Settings>) => setSettings((s) => ({ ...s, ...p })), []);
  return { settings, update, patch };
}
