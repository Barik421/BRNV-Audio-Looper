import { ChevronLeft, ChevronRight, Headphones, Maximize2, Pause, Play, Square, X, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent } from "react";
import { useI18n } from "../i18n";
import { trackColor, withAlpha } from "../lib/colors";
import { formatDuration, formatLongDuration, parseDurationInput } from "../lib/format";
import type { Arrangement, ReadyTrack } from "../lib/types";
import type { MixPlayerState } from "../state/useMixPlayer";
import type { PlayerState } from "../state/usePlayer";
import { Minimap } from "./Minimap";
import { SequenceList } from "./SequenceList";
import { Button, InfoTip, Spinner, Tooltip } from "./ui";
import "./ArrangementView.css";

const RULER_H = 24;
const LANE_H = 52;
const LANE_GAP = 6;
const PAD_Y = 8;
const CANVAS_H = RULER_H + PAD_Y + LANE_H * 2 + LANE_GAP + PAD_Y;
const MAX_PPS = 40; // pixels per second at full zoom
const TICK_STEPS = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
const LEFT = 8; // timeline left padding, px
const EDGE_PX = 6; // grab distance for crossfade edges
const MIN_TOTAL = 60;
const MAX_TOTAL = 600 * 60;

export type Range = { from: number; to: number };

interface Props {
  arrangement: Arrangement;
  tracksById: Map<string, ReadyTrack>;
  selectedTrackId: string | null;
  player: PlayerState;
  mix: MixPlayerState;
  range: Range | null;
  analyzing: boolean;
  hasTracks: boolean;
  customOrder: boolean;
  modeLabel: string;
  maxCrossfade: number;
  onPreviewTransition: (index: number) => void;
  onStop: () => void;
  onPlayPause: () => void;
  onSeek: (t: number) => void;
  onRange: (r: Range | null) => void;
  onEditOrder: (order: string[]) => void;
  onResetOrder: () => void;
  onCrossfade: (seconds: number) => void;
  onTotalChange: (seconds: number) => void;
}

type Drag =
  | { kind: "range"; anchor: number; startX: number; moved: boolean }
  | { kind: "crossfade"; edge: "start" | "end"; startX: number; xf0: number };

export function ArrangementView(props: Props) {
  const { arrangement, tracksById, selectedTrackId, player, mix, range, analyzing, hasTracks, onPreviewTransition, onStop, onSeek, onRange } = props;
  const { t } = useI18n();
  const scrollRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [viewW, setViewW] = useState(0);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [zoom, setZoom] = useState(1); // 1 = fit
  const pendingScroll = useRef<number | null>(null);
  const [hoverTransition, setHoverTransition] = useState<number | null>(null);
  const [hoverEdge, setHoverEdge] = useState(false);
  const [selectedT, setSelectedT] = useState(0);
  const [hoverTitle, setHoverTitle] = useState("");
  const drag = useRef<Drag | null>(null);
  const [xfLabel, setXfLabel] = useState<{ x: number; xf: number } | null>(null);

  const { items, transitions, totalDuration, crossfade } = arrangement;
  const fitPps = viewW > 0 && totalDuration > 0 ? (viewW - LEFT * 2) / totalDuration : 1;
  const maxZoom = Math.max(1, MAX_PPS / fitPps);
  const pps = Math.min(MAX_PPS, fitPps * zoom);
  const contentW = Math.max(viewW, Math.ceil(totalDuration * pps) + LEFT * 2);
  const zoomed = zoom > 1.001;

  useEffect(() => {
    setSelectedT((s) => (transitions.length === 0 ? 0 : Math.min(s, transitions.length - 1)));
  }, [transitions.length]);

  useEffect(() => setZoom(1), [totalDuration]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewW(el.clientWidth));
    ro.observe(el);
    setViewW(el.clientWidth);
    return () => ro.disconnect();
  }, [hasTracks]);

  // Apply a scroll position computed for the new zoom once the wider content exists.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || pendingScroll.current === null) return;
    el.scrollLeft = Math.max(0, pendingScroll.current);
    pendingScroll.current = null;
    setScrollLeft(el.scrollLeft);
  }, [zoom, contentW]);

  const playingTransition = player.target?.kind === "transition" ? player.target : null;
  const transitionHead = playingTransition && player.status === "playing" ? playingTransition.timelineStart + player.position : null;
  const playhead = transitionHead ?? mix.position;

  const setScroll = useCallback((x: number) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollLeft = Math.max(0, x);
    setScrollLeft(el.scrollLeft);
  }, []);

  /** Zoom keeping `anchorT` (seconds) at screen x `anchorX`. */
  const zoomTo = useCallback(
    (nz: number, anchorT: number, anchorX: number) => {
      const z = Math.min(maxZoom, Math.max(1, nz));
      const npps = Math.min(MAX_PPS, fitPps * z);
      pendingScroll.current = LEFT + anchorT * npps - anchorX;
      setZoom(z);
    },
    [maxZoom, fitPps],
  );
  /** Buttons and keys zoom around the playhead (kept in place, or centred if off-screen). */
  const zoomAtPlayhead = useCallback(
    (factor: number) => {
      const x = LEFT + playhead * pps - scrollLeft;
      zoomTo(zoom * factor, playhead, x >= 0 && x <= viewW ? x : viewW / 2);
    },
    [playhead, pps, scrollLeft, viewW, zoom, zoomTo],
  );

  // Wheel / touchpad: native non-passive listener so we can preventDefault.
  const wheelRef = useRef<(e: WheelEvent) => void>(() => {});
  wheelRef.current = (e: WheelEvent) => {
    const el = scrollRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (e.ctrlKey || e.altKey) {
      // Ctrl + wheel, or a touchpad pinch (reported as ctrl + wheel): zoom at the cursor.
      e.preventDefault();
      const ax = e.clientX - rect.left;
      const at = (el.scrollLeft + ax - LEFT) / pps;
      const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0025));
      zoomTo(zoom * factor, at, ax);
    } else if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      // Two-finger horizontal swipe.
      e.preventDefault();
      setScroll(el.scrollLeft + e.deltaX);
    } else if (zoomed) {
      // Vertical wheel pans the timeline when zoomed (as in video editors).
      e.preventDefault();
      setScroll(el.scrollLeft + e.deltaY);
    }
  };
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const fn = (e: WheelEvent) => wheelRef.current(e);
    el.addEventListener("wheel", fn, { passive: false });
    return () => el.removeEventListener("wheel", fn);
  }, [hasTracks]);

  // Keyboard zoom: = / + in, - out, \ fit (with or without Ctrl).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target;
      // Works with or without Ctrl (= / − like video editors, Ctrl+= / Ctrl+− like browsers).
      if (e.defaultPrevented || !hasTracks || e.altKey || (el instanceof Element && el.closest("input, textarea, select, dialog"))) return;
      if (e.code === "Equal" || e.code === "NumpadAdd") zoomAtPlayhead(2);
      else if (e.code === "Minus" || e.code === "NumpadSubtract") zoomAtPlayhead(0.5);
      else if (e.code === "Backslash" || e.code === "Digit0" && e.ctrlKey) setZoom(1);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hasTracks, zoomAtPlayhead]);

  // Follow the playhead while the mix plays (only matters when zoomed in).
  useEffect(() => {
    if (!mix.playing || !zoomed) return;
    const x = LEFT + mix.position * pps;
    if (x < scrollLeft + 24 || x > scrollLeft + viewW - 48) setScroll(x - viewW / 3);
  }, [mix.playing, mix.position, pps, zoomed, scrollLeft, viewW, setScroll]);

  // ---------- drawing ----------
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || viewW === 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(viewW * dpr);
    canvas.height = Math.round(CANVAS_H * dpr);
    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, viewW, CANVAS_H);
    const X = (s: number) => LEFT + s * pps - scrollLeft;
    const t0 = (scrollLeft - LEFT) / pps;
    const t1 = (scrollLeft + viewW) / pps;
    const font = "500 11px 'Inter Variable', 'Segoe UI', sans-serif";

    // Ruler
    const step = TICK_STEPS.find((s) => s * pps >= 84) ?? 7200;
    ctx.font = font;
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#141C29";
    ctx.fillRect(0, 0, viewW, RULER_H);
    ctx.fillStyle = "#293547";
    ctx.fillRect(0, RULER_H - 1, viewW, 1);
    for (let s = Math.max(0, Math.floor(t0 / step) * step); s <= Math.min(t1, totalDuration); s += step) {
      const x = Math.round(X(s)) + 0.5;
      ctx.fillStyle = "#35445A";
      ctx.fillRect(x, RULER_H - 8, 1, 8);
      ctx.fillStyle = "rgba(53,68,90,0.35)";
      ctx.fillRect(x, RULER_H, 1, CANVAS_H - RULER_H);
      ctx.fillStyle = "#9BAABC";
      ctx.fillText(formatDuration(s), x + 4, RULER_H / 2);
      for (let k = 1; k < 4; k++) {
        if (s + (step * k) / 4 > totalDuration) break;
        ctx.fillStyle = "#293547";
        ctx.fillRect(Math.round(X(s + (step * k) / 4)) + 0.5, RULER_H - 4, 1, 4);
      }
    }

    if (range) {
      const xs = X(range.from);
      const xe = X(range.to);
      ctx.fillStyle = "rgba(75,157,255,0.10)";
      ctx.fillRect(xs, RULER_H, xe - xs, CANVAS_H - RULER_H);
      ctx.fillStyle = "rgba(75,157,255,0.55)";
      ctx.fillRect(xs, 2, xe - xs, RULER_H - 6);
      ctx.fillStyle = "#4B9DFF";
      ctx.fillRect(Math.round(xs), 0, 2, CANVAS_H);
      ctx.fillRect(Math.round(xe) - 1, 0, 2, CANVAS_H);
    }

    let lo = 0;
    let hi = items.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (items[mid].end < t0) lo = mid + 1;
      else hi = mid;
    }
    const laneY = (i: number) => RULER_H + PAD_Y + (i % 2) * (LANE_H + LANE_GAP);
    for (let i = lo; i < items.length && items[i].start <= t1 && items[i].start < totalDuration; i++) {
      const it = items[i];
      const track = tracksById.get(it.trackId);
      if (!track) continue;
      const color = trackColor(track.colorIndex);
      const end = Math.min(it.end, totalDuration);
      const x = X(it.start);
      const w = (end - it.start) * pps;
      const y = laneY(i);
      const emph = selectedTrackId === null || selectedTrackId === it.trackId;
      ctx.globalAlpha = emph ? 1 : 0.35;
      ctx.fillStyle = withAlpha(color, selectedTrackId === it.trackId ? 0.24 : 0.12);
      roundRect(ctx, x, y, w, LANE_H, 4);
      ctx.fill();
      ctx.strokeStyle = withAlpha(color, 0.55);
      ctx.lineWidth = 1;
      roundRect(ctx, x + 0.5, y + 0.5, w - 1, LANE_H - 1, 4);
      ctx.stroke();

      const peaks = track.peaks;
      const mid = y + LANE_H / 2 + 6;
      const amp = (LANE_H - 18) / 2;
      ctx.fillStyle = withAlpha(color, 0.85);
      const fadeInEnd = i > 0 ? it.start + crossfade : it.start;
      const fadeOutStart = i < items.length - 1 ? it.end - crossfade : Infinity;
      const px0 = Math.max(Math.floor(x), 0);
      const px1 = Math.min(Math.ceil(x + w), viewW);
      for (let px = px0; px < px1; px += 3) {
        const s = it.start + (px - x) / pps;
        let g = 1;
        if (s < fadeInEnd && crossfade > 0) g *= Math.sin(((s - it.start) / crossfade) * (Math.PI / 2));
        if (s > fadeOutStart && crossfade > 0) g *= Math.cos(((s - fadeOutStart) / crossfade) * (Math.PI / 2));
        let p = 0.08;
        if (peaks && peaks.length) {
          const a = Math.floor(((s - it.start) / it.duration) * peaks.length);
          const b = Math.max(a + 1, Math.floor(((s - it.start + 3 / pps) / it.duration) * peaks.length));
          p = 0;
          for (let k = Math.max(0, a); k < Math.min(b, peaks.length); k++) p = Math.max(p, peaks[k]);
        }
        const h = Math.max(1, p * g * amp * 2);
        ctx.fillRect(px, mid - h / 2, 2, h);
      }
      if (w > 48) {
        const lx = Math.max(x + 8, 8);
        const maxW = Math.min(x + w - lx - 8, 260);
        if (maxW > 24) {
          ctx.fillStyle = emph ? "#F2F5FA" : "#9BAABC";
          ctx.font = font;
          ctx.fillText(ellipsize(ctx, `${i + 1}  ${track.fileName.replace(/\.[^.]+$/, "")}`, maxW), lx, y + 11);
        }
      }
      ctx.globalAlpha = 1;
    }

    const dragging = drag.current?.kind === "crossfade";
    for (const tr of transitions) {
      if (tr.end < t0 || tr.start > t1 || tr.start >= totalDuration) continue;
      const xs = X(tr.start);
      const xe = X(Math.min(tr.end, totalDuration));
      const active = dragging || tr.index - 1 === selectedT || tr.index - 1 === hoverTransition || playingTransition?.index === tr.index;
      const top = RULER_H + PAD_Y;
      const h = LANE_H * 2 + LANE_GAP;
      if (xe - xs >= 1) {
        ctx.fillStyle = active ? "rgba(112,184,255,0.16)" : "rgba(242,245,250,0.05)";
        ctx.fillRect(xs, top, xe - xs, h);
      }
      ctx.fillStyle = active ? "#70B8FF" : "rgba(155,170,188,0.45)";
      ctx.fillRect(Math.round(xs), top - 4, active ? 2 : 1, h + 8);
      if (xe - xs >= 2) ctx.fillRect(Math.round(xe) - (active ? 1 : 0), top - 4, active ? 2 : 1, h + 8);
    }

    const xEnd = X(totalDuration);
    if (xEnd <= viewW) {
      ctx.fillStyle = "#F2F5FA";
      ctx.fillRect(Math.round(xEnd), RULER_H, 1, CANVAS_H - RULER_H);
    }

    const x = Math.round(X(playhead)) + 0.5;
    if (x >= -4 && x <= viewW + 4) {
      ctx.fillStyle = "#F2F5FA";
      ctx.fillRect(x - 0.5, RULER_H - 2, 2, CANVAS_H - RULER_H + 2);
      ctx.beginPath();
      ctx.moveTo(x - 5.5, 2);
      ctx.lineTo(x + 6.5, 2);
      ctx.lineTo(x + 0.5, RULER_H - 2);
      ctx.closePath();
      ctx.fill();
    }
  }, [items, transitions, totalDuration, crossfade, pps, scrollLeft, viewW, tracksById, selectedTrackId, selectedT, hoverTransition, playhead, playingTransition, range, xfLabel]);

  // ---------- interaction ----------
  const localX = (clientX: number) => clientX - canvasRef.current!.getBoundingClientRect().left;
  const timeAt = (clientX: number) => Math.max(0, Math.min(totalDuration, (localX(clientX) - LEFT + scrollLeft) / pps));
  const transitionAt = useCallback(
    (s: number) => {
      // Small hit area so that at "fit" zoom clicks between transitions move the playhead.
      const pad = 3 / pps;
      let lo = 0;
      let hi = transitions.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (transitions[mid].end + pad < s) lo = mid + 1;
        else hi = mid;
      }
      const tr = transitions[lo];
      return tr && tr.start - pad <= s && tr.start < totalDuration ? lo : null;
    },
    [transitions, pps, totalDuration],
  );
  /** Is the pointer on a crossfade edge? */
  const edgeAt = (clientX: number): "start" | "end" | null => {
    const s = timeAt(clientX);
    const ti = transitionAt(s);
    if (ti === null) return null;
    const tr = transitions[ti];
    const x = localX(clientX);
    const xs = LEFT + tr.start * pps - scrollLeft;
    const xe = LEFT + tr.end * pps - scrollLeft;
    // At "fit" zoom a crossfade is a pixel or two wide: clicks there move the
    // playhead instead. Once zoomed in (≥ 2 px per second) the edges can be
    // grabbed — including a 0 s cut, which can be dragged open into a crossfade.
    if (xe - xs < 8 && pps < 2) return null;
    if (xe - xs < 2 * EDGE_PX) return Math.abs(x - (xs + xe) / 2) <= EDGE_PX ? (x < (xs + xe) / 2 ? "start" : "end") : null;
    if (Math.abs(x - xe) <= EDGE_PX) return "end";
    if (Math.abs(x - xs) <= EDGE_PX) return "start";
    return null;
  };

  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
    const s = timeAt(e.clientX);
    if (y <= RULER_H) {
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { kind: "range", anchor: s, startX: e.clientX, moved: false };
      return;
    }
    const edge = edgeAt(e.clientX);
    if (edge && props.maxCrossfade > 0) {
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { kind: "crossfade", edge, startX: e.clientX, xf0: crossfade };
      setXfLabel({ x: localX(e.clientX), xf: crossfade });
      return;
    }
    const ti = transitionAt(s);
    if (ti !== null) {
      setSelectedT(ti);
      onPreviewTransition(transitions[ti].index);
    } else {
      onSeek(s);
    }
  };
  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const s = timeAt(e.clientX);
    const d = drag.current;
    if (d?.kind === "range") {
      if (Math.abs(e.clientX - d.startX) > 4) d.moved = true;
      if (d.moved) onRange({ from: snap(Math.min(d.anchor, s)), to: snap(Math.max(d.anchor, s)) });
      return;
    }
    if (d?.kind === "crossfade") {
      // Dragging the overlap wider (end edge right / start edge left) lengthens the crossfade.
      const dt = (e.clientX - d.startX) / pps;
      const xf = Math.round(Math.max(0, Math.min(props.maxCrossfade, d.xf0 + (d.edge === "end" ? dt : -dt))));
      if (xf !== crossfade) props.onCrossfade(xf);
      setXfLabel({ x: localX(e.clientX), xf });
      return;
    }
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
    if (y <= RULER_H) {
      setHoverTransition(null);
      setHoverEdge(false);
      setHoverTitle(t("arr.hoverRuler", { time: formatDuration(s) }));
      return;
    }
    setHoverEdge(!!edgeAt(e.clientX) && props.maxCrossfade > 0);
    const ti = transitionAt(s);
    setHoverTransition(ti);
    if (ti !== null) {
      const tr = transitions[ti];
      setHoverTitle(
        t("arr.hoverTransition", {
          n: ti + 1,
          from: tracksById.get(tr.fromTrackId)?.fileName ?? "",
          to: tracksById.get(tr.toTrackId)?.fileName ?? "",
          time: formatDuration(tr.start),
        }),
      );
      return;
    }
    const it = items.find((x) => x.start <= s && s <= Math.min(x.end, totalDuration));
    setHoverTitle(
      it
        ? t("arr.hoverItem", {
            n: it.index + 1,
            name: tracksById.get(it.trackId)?.fileName ?? "",
            start: formatDuration(it.start),
            end: formatDuration(Math.min(it.end, totalDuration)),
          })
        : "",
    );
  };
  const onPointerUp = (e: PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    drag.current = null;
    setXfLabel(null);
    if (d?.kind !== "range") return;
    if (!d.moved) onSeek(timeAt(e.clientX));
    else if (range && range.to - range.from < 1) onRange(null);
  };

  const revealTransition = (ti: number) => {
    const tr = transitions[ti];
    if (!tr) return;
    const x = LEFT + ((tr.start + tr.end) / 2) * pps;
    if (x < scrollLeft + 40 || x > scrollLeft + viewW - 40) setScroll(x - viewW / 2);
  };
  const stepTransition = (d: number) => {
    const n = Math.max(0, Math.min(transitions.length - 1, selectedT + d));
    setSelectedT(n);
    revealTransition(n);
  };

  const current = transitions[selectedT];
  const isPlayingCurrent = !!current && playingTransition?.index === current.index;
  const plays = useMemo(() => items.filter((i) => i.start < totalDuration).length, [items, totalDuration]);
  const viewStart = Math.max(0, (scrollLeft - LEFT) / pps);
  const viewEnd = Math.min(totalDuration, (scrollLeft + viewW - LEFT) / pps);

  return (
    <section className="panel arrangement" aria-labelledby="arr-title">
      <div className="panel__head">
        <div className="panel__title-row">
          <h2 id="arr-title" className="panel__title">
            {t("arr.title")}
          </h2>
          {hasTracks && items.length > 0 && (
            <span className="panel__meta tnum">
              {t("arr.meta", { plays, transitions: transitions.filter((x) => x.start < totalDuration).length, xf: crossfade })}
            </span>
          )}
        </div>
        <TotalEditor total={totalDuration} onChange={props.onTotalChange} />
      </div>

      {!hasTracks ? (
        <div className="arrangement__empty">
          <EmptyLanes />
          <p className="arrangement__empty-title">{t("arr.emptyTitle")}</p>
          <p className="arrangement__empty-text">{t("arr.emptyText")}</p>
        </div>
      ) : (
        <>
          <div className="transport">
            <Tooltip content={mix.playing ? t("arr.pause") : t("arr.play")}>
              <button
                type="button"
                className={`transport__play${mix.playing ? " is-playing" : ""}`}
                aria-label={mix.playing ? t("arr.pauseAria") : t("arr.playAria")}
                onClick={props.onPlayPause}
                disabled={items.length === 0}
              >
                {mix.buffering ? <Spinner size={14} /> : mix.playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
              </button>
            </Tooltip>
            <div className="transport__time tnum" aria-live="off">
              <span className="transport__now">{formatDuration(playhead)}</span>
              <span className="transport__sep">/</span>
              <span>{formatDuration(totalDuration)}</span>
            </div>
            <div className="arrangement__zoom" role="group" aria-label={t("arr.zoomGroup")}>
              <Tooltip content={t("arr.zoomOut")}>
                <Button variant="ghost" size="sm" icon={<ZoomOut size={14} />} aria-label={t("arr.zoomOut")} disabled={!zoomed} onClick={() => zoomAtPlayhead(0.5)} />
              </Tooltip>
              <Tooltip content={t("arr.zoomFit")}>
                <Button variant="ghost" size="sm" icon={<Maximize2 size={13} />} aria-label={t("arr.zoomFit")} disabled={!zoomed} onClick={() => setZoom(1)} />
              </Tooltip>
              <Tooltip content={t("arr.zoomIn")}>
                <Button variant="ghost" size="sm" icon={<ZoomIn size={14} />} aria-label={t("arr.zoomIn")} disabled={zoom >= maxZoom} onClick={() => zoomAtPlayhead(2)} />
              </Tooltip>
            </div>
            {range && (
              <div className="range-chip tnum">
                <span className="range-chip__label">{t("arr.range")}</span>
                {formatDuration(range.from)}–{formatDuration(range.to)}
                <button type="button" className="range-chip__clear" aria-label={t("arr.clearRange")} onClick={() => onRange(null)}>
                  <X size={12} />
                </button>
              </div>
            )}
          </div>

          <div ref={scrollRef} className="arrangement__scroll" onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)}>
            <div style={{ width: contentW, height: CANVAS_H }}>
              <canvas
                ref={canvasRef}
                className={`arrangement__canvas${hoverEdge || drag.current?.kind === "crossfade" ? " is-resize" : hoverTransition !== null ? " is-pointer" : ""}`}
                style={{ width: viewW, height: CANVAS_H }}
                title={xfLabel ? "" : hoverTitle}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={() => {
                  drag.current = null;
                  setXfLabel(null);
                }}
                onPointerLeave={() => {
                  setHoverTransition(null);
                  setHoverEdge(false);
                }}
                role="img"
                aria-label={t("arr.canvasAria", { plays, transitions: transitions.length, total: formatLongDuration(totalDuration) })}
              />
            </div>
            {xfLabel && (
              <div className="xf-label tnum" style={{ left: Math.max(8, Math.min(viewW - 120, xfLabel.x + 12)) }}>
                {t("arr.crossfadeDrag", { xf: xfLabel.xf })}
              </div>
            )}
            {analyzing && (
              <div className="arrangement__overlay" role="status">
                <Spinner size={14} /> {t("arr.analyzing")}
              </div>
            )}
          </div>

          <div className="arrangement__minimap">
            <Minimap
              arrangement={arrangement}
              tracksById={tracksById}
              viewStart={viewStart}
              viewEnd={viewEnd}
              playhead={playhead}
              range={range}
              label={t("arr.minimap")}
              onPan={(center) => setScroll(LEFT + center * pps - viewW / 2)}
              onSeek={onSeek}
            />
            <p className="arrangement__hint">{t("arr.hint")}</p>
          </div>

          <div className="transition-bar">
            {current ? (
              <>
                <div className="transition-bar__nav">
                  <Button variant="ghost" size="sm" icon={<ChevronLeft size={15} />} aria-label={t("arr.prevTransition")} disabled={selectedT === 0} onClick={() => stepTransition(-1)} />
                  <span className="transition-bar__count tnum">
                    {selectedT + 1} / {transitions.length}
                  </span>
                  <Button variant="ghost" size="sm" icon={<ChevronRight size={15} />} aria-label={t("arr.nextTransition")} disabled={selectedT >= transitions.length - 1} onClick={() => stepTransition(1)} />
                </div>
                <div className="transition-bar__info">
                  <span className="dot" style={{ background: trackColor(tracksById.get(current.fromTrackId)?.colorIndex ?? 0) }} />
                  <span className="transition-bar__name">{tracksById.get(current.fromTrackId)?.fileName}</span>
                  <ChevronRight size={13} className="transition-bar__arrow" />
                  <span className="dot" style={{ background: trackColor(tracksById.get(current.toTrackId)?.colorIndex ?? 0) }} />
                  <span className="transition-bar__name">{tracksById.get(current.toTrackId)?.fileName}</span>
                  <span className="transition-bar__time tnum">{t("arr.at", { time: formatDuration(current.start) })}</span>
                  <InfoTip label={t("arr.equalPower")}>
                    <strong>{t("arr.equalPower")}</strong> {t("arr.equalPowerText")}
                  </InfoTip>
                </div>
                <Button
                  variant={isPlayingCurrent ? "secondary" : "primary"}
                  size="sm"
                  icon={isPlayingCurrent && player.status === "loading" ? <Spinner size={12} /> : isPlayingCurrent ? <Square size={12} /> : <Headphones size={14} />}
                  onClick={() => (isPlayingCurrent ? onStop() : onPreviewTransition(current.index))}
                >
                  {isPlayingCurrent ? (
                    player.status === "loading" ? t("arr.rendering") : t("arr.stop")
                  ) : (
                    <>
                      <span className="label-full">{t("arr.previewTransition")}</span>
                      <span className="label-short">{t("arr.preview")}</span>
                    </>
                  )}
                </Button>
              </>
            ) : (
              <span className="transition-bar__empty">{t("arr.noTransitions")}</span>
            )}
          </div>

          <SequenceList
            items={items}
            tracksById={tracksById}
            totalDuration={totalDuration}
            selectedTrackId={selectedTrackId}
            playhead={playhead}
            customOrder={props.customOrder}
            modeLabel={props.modeLabel}
            onSeek={onSeek}
            onEditOrder={props.onEditOrder}
            onResetOrder={props.onResetOrder}
          />
        </>
      )}
    </section>
  );
}

/** The big TOTAL value; click it to type a new mix length. */
function TotalEditor({ total, onChange }: { total: number; onChange: (seconds: number) => void }) {
  const { t } = useI18n();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState("");
  const [error, setError] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  const commit = () => {
    const secs = parseDurationInput(text);
    if (secs === null || secs < MIN_TOTAL || secs > MAX_TOTAL) {
      setError(true);
      return;
    }
    onChange(secs);
    setEditing(false);
    setError(false);
  };
  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter") commit();
    else if (e.key === "Escape") {
      e.stopPropagation();
      setEditing(false);
      setError(false);
    }
  };

  return (
    <div className="arrangement__total">
      <span className="arrangement__total-label">{t("arr.total")}</span>
      {editing ? (
        <span className="total-edit">
          <input
            ref={inputRef}
            className={`total-edit__input tnum${error ? " is-invalid" : ""}`}
            value={text}
            aria-label={t("arr.total")}
            aria-invalid={error}
            spellCheck={false}
            onChange={(e) => {
              setText(e.target.value);
              setError(false);
            }}
            onKeyDown={onKey}
            onBlur={() => (parseDurationInput(text) === null ? (setEditing(false), setError(false)) : commit())}
          />
          {error && (
            <span className="total-edit__error" role="alert">
              {t("arr.totalInvalid")}
            </span>
          )}
        </span>
      ) : (
        <Tooltip content={t("arr.totalEdit")} side="bottom">
          <button
            type="button"
            className="arrangement__total-value tnum"
            onClick={() => {
              setText(formatDuration(total));
              setEditing(true);
            }}
          >
            {formatDuration(total)}
          </button>
        </Tooltip>
      )}
    </div>
  );
}

/** Ranges snap to whole tenths of a second. */
const snap = (s: number) => Math.round(s * 10) / 10;

function EmptyLanes() {
  return (
    <svg className="arrangement__empty-art" width="280" height="64" viewBox="0 0 280 64" aria-hidden>
      <rect x="0.5" y="4.5" width="120" height="24" rx="4" fill="rgba(89,184,236,0.10)" stroke="rgba(89,184,236,0.45)" />
      <rect x="100.5" y="34.5" width="110" height="24" rx="4" fill="rgba(155,130,215,0.10)" stroke="rgba(155,130,215,0.45)" />
      <rect x="190.5" y="4.5" width="89" height="24" rx="4" fill="rgba(89,184,236,0.10)" stroke="rgba(89,184,236,0.45)" />
      <rect x="100" y="2" width="21" height="60" fill="rgba(242,245,250,0.05)" />
      <rect x="190" y="2" width="21" height="60" fill="rgba(242,245,250,0.05)" />
    </svg>
  );
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.roundRect(x, y, Math.max(0, w), h, rr);
}

function ellipsize(ctx: CanvasRenderingContext2D, text: string, maxW: number) {
  if (ctx.measureText(text).width <= maxW) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (ctx.measureText(text.slice(0, mid) + "…").width <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? text.slice(0, lo) + "…" : "";
}
