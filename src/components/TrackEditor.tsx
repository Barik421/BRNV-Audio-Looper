import { convertFileSrc } from "@tauri-apps/api/core";
import { Pause, Play, RotateCcw, Scissors, Undo2, X } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { useI18n } from "../i18n";
import { dbToGain, LOUDNESS_TARGET, trackDuration, trackGainDb } from "../lib/arrangement";
import { trackColor, withAlpha } from "../lib/colors";
import { cutOut, isKept, nextKept, normalize, trimTo, type Ranges } from "../lib/edit";
import { formatDuration } from "../lib/format";
import type { ReadyTrack } from "../lib/types";
import { Button, Field, InfoTip, Slider } from "./ui";

const H = 150;

interface Props {
  track: ReadyTrack;
  matchLoudness: boolean;
  onKeep: (keep: Ranges | null) => void;
  onGain: (db: number) => void;
  onClose: () => void;
  /** Stops other playback before the editor plays audio. */
  onBeforePlay: () => void;
}

/**
 * Edit one track: select part of the waveform with the mouse, then keep only
 * that part (trim) or remove it (cut). Several cuts can be combined; edits are
 * non-destructive and can be undone or reset.
 */
export function TrackEditor({ track, matchLoudness, onKeep, onGain, onClose, onBeforePlay }: Props) {
  const { t } = useI18n();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCtx = useRef<{ ctx: AudioContext; gain: GainNode } | null>(null);
  const [sel, setSel] = useState<[number, number] | null>(null);
  const [playing, setPlaying] = useState(false);
  const [pos, setPos] = useState(0);
  const [history, setHistory] = useState<(Ranges | null)[]>([]);
  const [error, setError] = useState<string | null>(null);
  const dragFrom = useRef<number | null>(null);
  const dur = track.info.duration;
  const keep = track.keep ?? null;
  const color = trackColor(track.colorIndex);

  useEffect(() => {
    dialogRef.current?.showModal();
    const a = new Audio();
    // Through Web Audio so the volume slider is heard live (and can boost above 0 dB).
    a.crossOrigin = "anonymous";
    a.src = convertFileSrc(track.path);
    a.preload = "auto";
    audioRef.current = a;
    let graph: { ctx: AudioContext; gain: GainNode } | null = null;
    try {
      const ctx = new AudioContext();
      const gain = ctx.createGain();
      ctx.createMediaElementSource(a).connect(gain).connect(ctx.destination);
      graph = { ctx, gain };
    } catch {
      graph = null; // plain element playback still works, just without the gain
    }
    audioCtx.current = graph;
    return () => {
      a.pause();
      a.src = "";
      void graph?.ctx.close();
      audioCtx.current = null;
    };
  }, [track.path]);

  // Volume (and loudness matching) applies while listening.
  const gainDb = trackGainDb(track, matchLoudness);
  useEffect(() => {
    const g = audioCtx.current;
    if (g) g.gain.gain.setTargetAtTime(dbToGain(gainDb), g.ctx.currentTime, 0.03);
  }, [gainDb, track.path]);

  // Playback that skips removed parts, so you hear the edited track.
  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    const tick = () => {
      const a = audioRef.current!;
      const now = a.currentTime;
      const end = sel ? Math.max(sel[0], sel[1]) : dur;
      if (!sel && !isKept(keep, now)) {
        const next = nextKept(keep, now);
        if (next === null) {
          a.pause();
          setPlaying(false);
          return;
        }
        a.currentTime = next;
      }
      if (now >= end || a.ended) {
        a.pause();
        setPlaying(false);
      }
      setPos(a.currentTime);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, keep, sel, dur]);

  const togglePlay = async () => {
    const a = audioRef.current!;
    if (playing) {
      a.pause();
      setPlaying(false);
      return;
    }
    onBeforePlay();
    await audioCtx.current?.ctx.resume().catch(() => {});
    const start = sel ? Math.min(sel[0], sel[1]) : (nextKept(keep, pos >= dur - 0.2 ? 0 : pos) ?? 0);
    a.currentTime = start;
    await a.play().catch(() => {});
    setPlaying(true);
  };

  // Space plays / pauses this track while the editor is open (not the whole mix).
  const toggleRef = useRef(togglePlay);
  toggleRef.current = togglePlay;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.ctrlKey || e.altKey || e.metaKey) return;
      const t = e.target;
      if ((t instanceof HTMLInputElement && t.type !== "range") || t instanceof HTMLTextAreaElement) return;
      e.preventDefault();
      if (!e.repeat) void toggleRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ---------- drawing ----------
  useEffect(() => {
    const c = canvasRef.current;
    if (!c) return;
    const draw = () => {
      const w = c.clientWidth;
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.round(w * dpr);
      c.height = Math.round(H * dpr);
      const ctx = c.getContext("2d")!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, H);
      const X = (s: number) => (s / dur) * w;
      const kept = normalize(keep, dur);
      // Removed parts: hatched.
      ctx.fillStyle = "rgba(240,120,120,0.08)";
      ctx.fillRect(0, 0, w, H);
      for (const [a, b] of kept) {
        ctx.fillStyle = withAlpha(color, 0.1);
        ctx.fillRect(X(a), 0, X(b) - X(a), H);
      }
      const peaks = track.peaks ?? [];
      const mid = H / 2;
      for (let px = 0; px < w; px += 2) {
        const s = (px / w) * dur;
        const k = Math.min(peaks.length - 1, Math.floor((px / w) * peaks.length));
        const p = peaks.length ? peaks[Math.max(0, k)] : 0.1;
        const h = Math.max(1, p * (H - 16));
        ctx.fillStyle = isKept(keep, s) ? withAlpha(color, 0.9) : "rgba(155,170,188,0.25)";
        ctx.fillRect(px, mid - h / 2, 1.5, h);
      }
      for (const [a, b] of kept) {
        ctx.fillStyle = color;
        ctx.fillRect(Math.round(X(a)), 0, 1, H);
        ctx.fillRect(Math.round(X(b)) - 1, 0, 1, H);
      }
      if (sel) {
        const a = X(Math.min(sel[0], sel[1]));
        const b = X(Math.max(sel[0], sel[1]));
        ctx.fillStyle = "rgba(75,157,255,0.18)";
        ctx.fillRect(a, 0, b - a, H);
        ctx.fillStyle = "#4B9DFF";
        ctx.fillRect(Math.round(a), 0, 2, H);
        ctx.fillRect(Math.round(b) - 1, 0, 2, H);
      }
      ctx.fillStyle = "#F2F5FA";
      ctx.fillRect(Math.round(X(pos)), 0, 2, H);
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(c);
    return () => ro.disconnect();
  }, [keep, sel, pos, dur, track.peaks, color]);

  const timeAt = (clientX: number) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return Math.max(0, Math.min(dur, ((clientX - r.left) / r.width) * dur));
  };
  const onDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const s = timeAt(e.clientX);
    dragFrom.current = s;
    setSel(null);
    setPos(s);
    if (audioRef.current && playing) audioRef.current.currentTime = s;
  };
  const onMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (dragFrom.current === null) return;
    const s = timeAt(e.clientX);
    if (Math.abs(s - dragFrom.current) > dur / 400) setSel([round1(dragFrom.current), round1(s)]);
  };
  const onUp = () => {
    dragFrom.current = null;
  };

  const apply = (next: Ranges | null | undefined) => {
    if (next === undefined) {
      setError(t("edit.tooShort"));
      return;
    }
    setError(null);
    setHistory((h) => [...h, keep]);
    onKeep(next);
    setSel(null);
  };
  const undo = () => {
    const prev = history[history.length - 1];
    setHistory((h) => h.slice(0, -1));
    onKeep(prev ?? null);
  };

  const close = () => {
    audioRef.current?.pause();
    onClose();
  };

  const selLen = sel ? Math.abs(sel[1] - sel[0]) : 0;
  const matchDb = track.loudness != null ? Math.max(-12, Math.min(12, LOUDNESS_TARGET - track.loudness)) : null;

  return (
    <dialog ref={dialogRef} className="dialog dialog--wide" aria-labelledby="editor-title" onCancel={close} onClose={close}>
      <div className="dialog__head">
        <h2 id="editor-title" className="dialog__title editor__title">
          <span className="dot" style={{ background: color }} /> {track.fileName}
        </h2>
        <Button variant="ghost" size="sm" icon={<X size={15} />} aria-label={t("set.close")} onClick={close} />
      </div>
      <div className="dialog__body">
        <div className="editor__stats tnum">
          <span>{t("edit.original", { time: formatDuration(dur) })}</span>
          <span>→</span>
          <span className="editor__edited">{t("edit.edited", { time: formatDuration(trackDuration(track)) })}</span>
          {sel && <span className="editor__sel">{t("edit.selection", { from: formatDuration(Math.min(...sel)), to: formatDuration(Math.max(...sel)), len: formatDuration(selLen) })}</span>}
        </div>
        <canvas
          ref={canvasRef}
          className="editor__wave"
          style={{ height: H }}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          role="img"
          aria-label={t("edit.waveAria")}
        />
        <p className="field__hint">{t("edit.hint")}</p>
        {error && (
          <p className="field__hint is-error" role="alert">
            {error}
          </p>
        )}
        <div className="editor__tools">
          <Button variant="primary" size="sm" icon={playing ? <Pause size={14} /> : <Play size={14} />} onClick={togglePlay}>
            {playing ? t("edit.pause") : sel ? t("edit.playSelection") : t("edit.play")}
          </Button>
          <span className="editor__spacer" />
          <Button variant="secondary" size="sm" disabled={!sel} onClick={() => sel && apply(trimTo(keep, dur, sel))}>
            {t("edit.keep")}
          </Button>
          <Button variant="secondary" size="sm" icon={<Scissors size={13} />} disabled={!sel} onClick={() => sel && apply(cutOut(keep, dur, sel))}>
            {t("edit.cut")}
          </Button>
          <Button variant="ghost" size="sm" icon={<Undo2 size={13} />} disabled={history.length === 0} onClick={undo}>
            {t("edit.undo")}
          </Button>
          <Button variant="ghost" size="sm" icon={<RotateCcw size={13} />} disabled={!keep} onClick={() => apply(null)}>
            {t("edit.reset")}
          </Button>
        </div>

        <Field
          label={t("edit.volume")}
          tip={t("edit.volumeTip")}
          hint={
            track.loudness != null
              ? t(matchLoudness ? "edit.loudnessMatched" : "edit.loudness", { lufs: track.loudness.toFixed(1), db: (matchDb! > 0 ? "+" : "") + matchDb!.toFixed(1) })
              : track.loudness === null
                ? t("edit.loudnessUnknown")
                : t("edit.loudnessMeasuring")
          }
        >
          <div className="slider-row">
            <Slider label={t("edit.volume")} min={-24} max={12} value={track.gainDb} valueText={`${track.gainDb} dB`} onChange={onGain} />
            <output className="slider-row__value tnum">
              {track.gainDb > 0 ? "+" : ""}
              {track.gainDb} dB
            </output>
            <InfoTip label="LUFS">{t("edit.lufsTip")}</InfoTip>
          </div>
        </Field>
      </div>
      <div className="dialog__foot">
        <span className="dialog__spacer" />
        <Button variant="primary" onClick={close}>
          {t("set.done")}
        </Button>
      </div>
    </dialog>
  );
}

const round1 = (v: number) => Math.round(v * 10) / 10;
