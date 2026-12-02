import { convertFileSrc } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import type { MixSpec } from "../lib/types";

export type PlayerTarget = { kind: "track"; trackId: string } | { kind: "transition"; index: number; timelineStart: number };

export interface PlayerState {
  target: PlayerTarget | null;
  status: "idle" | "loading" | "playing";
  /** Seconds into the current clip. */
  position: number;
  duration: number;
}

const IDLE: PlayerState = { target: null, status: "idle", position: 0, duration: 0 };

/** One shared audio element for previews; only one thing plays at a time. */
export function usePlayer(onError: (title: string, detail?: string) => void, text: { playbackFailed: string; previewFailed: string }) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [state, setState] = useState<PlayerState>(IDLE);
  const request = useRef(0);

  useEffect(() => {
    const a = new Audio();
    a.preload = "auto";
    audioRef.current = a;
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      // ~20 updates per second is plenty for a playhead and keeps re-renders cheap.
      if (now - last > 50) {
        last = now;
        setState((s) => (s.status === "playing" ? { ...s, position: a.currentTime, duration: a.duration || s.duration } : s));
      }
      raf = requestAnimationFrame(tick);
    };
    const onPlay = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(tick);
    };
    const onStop = () => cancelAnimationFrame(raf);
    const onEnded = () => setState(IDLE);
    a.addEventListener("playing", onPlay);
    a.addEventListener("pause", onStop);
    a.addEventListener("ended", onEnded);
    return () => {
      cancelAnimationFrame(raf);
      a.pause();
      a.src = "";
    };
  }, []);

  const stop = useCallback(() => {
    request.current++;
    const a = audioRef.current;
    if (a) {
      a.pause();
      a.removeAttribute("src");
      a.load();
    }
    api.cancelPreview().catch(() => {});
    setState(IDLE);
  }, []);

  const playFile = useCallback(
    async (path: string, target: PlayerTarget, req: number) => {
      const a = audioRef.current!;
      a.src = convertFileSrc(path);
      try {
        await a.play();
        if (req !== request.current) return;
        setState({ target, status: "playing", position: 0, duration: a.duration || 0 });
      } catch (e) {
        if (req !== request.current) return;
        setState(IDLE);
        onError(text.playbackFailed, errorMessage(e));
      }
    },
    [onError, text.playbackFailed],
  );

  const playTrack = useCallback(
    (trackId: string, path: string) => {
      const req = ++request.current;
      audioRef.current?.pause();
      const target: PlayerTarget = { kind: "track", trackId };
      setState({ target, status: "loading", position: 0, duration: 0 });
      void playFile(path, target, req);
    },
    [playFile],
  );

  const playTransition = useCallback(
    async (index: number, spec: MixSpec, timelineStart: number) => {
      const req = ++request.current;
      audioRef.current?.pause();
      const target: PlayerTarget = { kind: "transition", index, timelineStart };
      setState({ target, status: "loading", position: 0, duration: spec.totalDuration });
      try {
        const { path } = await api.renderPreview(spec);
        if (req !== request.current || !path) return;
        await playFile(path, target, req);
      } catch (e) {
        if (req !== request.current) return;
        setState(IDLE);
        onError(text.previewFailed, errorMessage(e));
      }
    },
    [playFile, onError, text.previewFailed],
  );

  return { state, playTrack, playTransition, stop };
}
