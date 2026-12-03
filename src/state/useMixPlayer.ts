import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import type { MixSpec } from "../lib/types";

/** Builds the render job for the span [from, to) of the current mix. */
export type RangeBuilder = (from: number, to: number) => MixSpec;

export interface MixPlayerState {
  playing: boolean;
  /** Waiting for the first chunk after play/seek. */
  buffering: boolean;
  /** Playhead on the mix timeline, seconds. */
  position: number;
}

const FIRST_CHUNK = 4; // seconds — short so playback starts quickly
const CHUNK = 20;
const LOOKAHEAD = 12; // keep at least this much audio scheduled ahead
const START_DELAY = 0.06;

/**
 * Plays the arrangement through Web Audio. The Rust engine renders the mix in
 * consecutive chunks (the same code path as export), which are scheduled
 * back-to-back on the AudioContext clock, so playback is gapless and exactly
 * what the exported file will contain. Memory stays at a few chunks.
 */
export function useMixPlayer(opts: { total: number; sampleRate: number; build: RangeBuilder; onError: (title: string, detail?: string) => void; errorTitle: string }) {
  const [state, setState] = useState<MixPlayerState>({ playing: false, buffering: false, position: 0 });
  const ctxRef = useRef<AudioContext | null>(null);
  const session = useRef(0);
  const sources = useRef<AudioBufferSourceNode[]>([]);
  // Timeline second that corresponds to ctx time `anchorCtx`.
  const anchor = useRef({ ctx: 0, timeline: 0 });
  const scheduledTo = useRef(0); // timeline second up to which audio is scheduled
  // Session whose chunk is being rendered (0 = none). Per session, so a restart
  // while an old chunk is still rendering does not wait on it forever.
  const fetching = useRef(0);
  const lastLen = useRef(0);
  const positionRef = useRef(0);
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const ctx = useCallback(() => {
    const sr = optsRef.current.sampleRate;
    if (!ctxRef.current || ctxRef.current.sampleRate !== sr) {
      void ctxRef.current?.close();
      ctxRef.current = new AudioContext({ sampleRate: sr, latencyHint: "playback" });
    }
    return ctxRef.current;
  }, []);

  const clearSources = () => {
    for (const s of sources.current) {
      try {
        s.stop();
      } catch {
        /* already stopped */
      }
      s.disconnect();
    }
    sources.current = [];
  };

  const currentPosition = useCallback(() => {
    const c = ctxRef.current;
    if (!c || !state.playing) return positionRef.current;
    return Math.max(anchor.current.timeline, anchor.current.timeline + (c.currentTime - anchor.current.ctx));
  }, [state.playing]);

  /** Render and schedule the next chunk. */
  const pump = useCallback(async (id: number) => {
    if (fetching.current === id || id !== session.current) return;
    const { total, build } = optsRef.current;
    const from = scheduledTo.current;
    if (from >= total - 1e-3) return;
    fetching.current = id;
    // Grow chunks 4 → 8 → 16 → 20 s: quick start, and each chunk renders well
    // before the previous one finishes playing.
    const len = from === anchor.current.timeline ? FIRST_CHUNK : Math.min(CHUNK, lastLen.current * 2);
    lastLen.current = len;
    const to = Math.min(total, from + len);
    try {
      const pcm = new Float32Array(await api.renderPcm(build(from, to)));
      if (id !== session.current) return;
      const c = ctx();
      const frames = pcm.length / 2;
      const buf = c.createBuffer(2, frames, c.sampleRate);
      const l = buf.getChannelData(0);
      const r = buf.getChannelData(1);
      for (let i = 0; i < frames; i++) {
        l[i] = pcm[2 * i];
        r[i] = pcm[2 * i + 1];
      }
      const src = c.createBufferSource();
      src.buffer = buf;
      src.connect(c.destination);
      if (from === anchor.current.timeline && sources.current.length === 0) {
        // First chunk of this session: start the clock now.
        anchor.current = { ctx: c.currentTime + START_DELAY, timeline: from };
        setState((s) => ({ ...s, buffering: false }));
      }
      src.start(anchor.current.ctx + (from - anchor.current.timeline));
      src.onended = () => {
        sources.current = sources.current.filter((x) => x !== src);
        if (id === session.current && sources.current.length === 0 && scheduledTo.current >= optsRef.current.total - 1e-3) {
          // Reached the end of the mix.
          session.current++;
          positionRef.current = 0;
          setState({ playing: false, buffering: false, position: 0 });
        }
      };
      sources.current.push(src);
      scheduledTo.current = to;
    } catch (e) {
      if (id === session.current) {
        session.current++;
        clearSources();
        setState((s) => ({ ...s, playing: false, buffering: false }));
        optsRef.current.onError(optsRef.current.errorTitle, errorMessage(e));
      }
    } finally {
      if (fetching.current === id) fetching.current = 0;
    }
  }, [ctx]);

  const play = useCallback(
    (from?: number) => {
      const start = Math.max(0, Math.min(from ?? positionRef.current, optsRef.current.total - 0.05));
      const id = ++session.current;
      clearSources();
      void ctx().resume();
      anchor.current = { ctx: 0, timeline: start };
      scheduledTo.current = start;
      positionRef.current = start;
      setState({ playing: true, buffering: true, position: start });
      void pump(id);
    },
    [ctx, pump],
  );

  const pause = useCallback(() => {
    const pos = currentPosition();
    session.current++;
    clearSources();
    positionRef.current = pos;
    setState({ playing: false, buffering: false, position: pos });
  }, [currentPosition]);

  /** Move the playhead; keeps playing if it was playing. */
  const seek = useCallback(
    (t: number) => {
      const clamped = Math.max(0, Math.min(t, optsRef.current.total));
      if (state.playing) play(clamped);
      else {
        positionRef.current = clamped;
        setState((s) => ({ ...s, position: clamped }));
      }
    },
    [state.playing, play],
  );

  // Clock: update the playhead and keep the buffer topped up.
  useEffect(() => {
    if (!state.playing) return;
    const id = session.current;
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      if (now - last > 50) {
        last = now;
        const c = ctxRef.current;
        if (c && !state.buffering) {
          const pos = Math.min(optsRef.current.total, anchor.current.timeline + Math.max(0, c.currentTime - anchor.current.ctx));
          positionRef.current = pos;
          setState((s) => (s.playing ? { ...s, position: pos } : s));
          if (scheduledTo.current - pos < LOOKAHEAD) void pump(id);
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [state.playing, state.buffering, pump]);

  // Keep the playhead inside the mix when its length changes.
  useEffect(() => {
    if (positionRef.current > opts.total) {
      positionRef.current = 0;
      setState((s) => ({ ...s, position: 0 }));
    }
  }, [opts.total]);

  useEffect(
    () => () => {
      session.current++;
      clearSources();
      void ctxRef.current?.close();
    },
    [],
  );

  return { state, play, pause, seek, positionRef };
}
