import { ChevronLeft, ChevronRight, Headphones, Maximize2, Pause, Play, Square, X, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type WheelEvent } from "react";
import { trackColor, withAlpha } from "../lib/colors";
import { formatDuration, formatLongDuration } from "../lib/format";
import type { Arrangement, ReadyTrack } from "../lib/types";
import type { PlayerState } from "../state/usePlayer";
import type { MixPlayerState } from "../state/useMixPlayer";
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
  onPreviewTransition: (index: number) => void;
  onStop: () => void;
  onPlayPause: () => void;
  onSeek: (t: number) => void;
  onRange: (r: Range | null) => void;
  onEditOrder: (order: string[]) => void;
  onResetOrder: () => void;
}

export function ArrangementView(props: Props) {
  const { arrangement, tracksById, selectedTrackId, player, mix, range, analyzing, hasTracks, onPreviewTransition, onStop, onSeek, onRange } = props;
  const scrollRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [viewW, setViewW] = useState(0);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [zoom, setZoom] = useState(1); // 1 = fit
  const [hoverTransition, setHoverTransition] = useState<number | null>(null);
  const [selectedT, setSelectedT] = useState(0);
  const [hoverTitle, setHoverTitle] = useState("");
  const rangeDrag = useRef<{ anchor: number; startX: number; moved: boolean } | null>(null);

  const { items, transitions, totalDuration, crossfade } = arrangement;
  const fitPps = viewW > 0 && totalDuration > 0 ? (viewW - LEFT * 2) / totalDuration : 1;
  const pps = Math.min(MAX_PPS, fitPps * zoom);
  const contentW = Math.max(viewW, Math.ceil(totalDuration * pps) + LEFT * 2);
  const maxZoom = Math.max(1, MAX_PPS / fitPps);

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

  const playingTransition = player.target?.kind === "transition" ? player.target : null;
  const transitionHead = playingTransition && player.status === "playing" ? playingTransition.timelineStart + player.position : null;
  const playhead = transitionHead ?? mix.position;

  const setScroll = useCallback((x: number) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollLeft = Math.max(0, x);
    setScrollLeft(el.scrollLeft);
  }, []);

  // Follow the playhead while the mix plays (only matters when zoomed in).
  useEffect(() => {
    if (!mix.playing || zoom === 1) return;
    const x = LEFT + mix.position * pps;
    if (x < scrollLeft + 24 || x > scrollLeft + viewW - 48) setScroll(x - viewW / 3);
  }, [mix.playing, mix.position, pps, zoom, scrollLeft, viewW, setScroll]);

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
    const X = (t: number) => LEFT + t * pps - scrollLeft;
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
    for (let t = Math.max(0, Math.floor(t0 / step) * step); t <= Math.min(t1, totalDuration); t += step) {
      const x = Math.round(X(t)) + 0.5;
      ctx.fillStyle = "#35445A";
      ctx.fillRect(x, RULER_H - 8, 1, 8);
      ctx.fillStyle = "rgba(53,68,90,0.35)";
      ctx.fillRect(x, RULER_H, 1, CANVAS_H - RULER_H);
      ctx.fillStyle = "#9BAABC";
      ctx.fillText(formatDuration(t), x + 4, RULER_H / 2);
      for (let k = 1; k < 4; k++) {
        if (t + (step * k) / 4 > totalDuration) break;
        ctx.fillStyle = "#293547";
        ctx.fillRect(Math.round(X(t + (step * k) / 4)) + 0.5, RULER_H - 4, 1, 4);
      }
    }

    // Render range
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

    // Items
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

      // Waveform shaped by the actual crossfade gain curves.
      const peaks = track.peaks;
      const mid = y + LANE_H / 2 + 6;
      const amp = (LANE_H - 18) / 2;
      ctx.fillStyle = withAlpha(color, 0.85);
      const fadeInEnd = i > 0 ? it.start + crossfade : it.start;
      const fadeOutStart = i < items.length - 1 ? it.end - crossfade : Infinity;
      const px0 = Math.max(Math.floor(x), 0);
      const px1 = Math.min(Math.ceil(x + w), viewW);
      for (let px = px0; px < px1; px += 3) {
        const t = it.start + (px - x) / pps;
        let g = 1;
        if (t < fadeInEnd && crossfade > 0) g *= Math.sin(((t - it.start) / crossfade) * (Math.PI / 2));
        if (t > fadeOutStart && crossfade > 0) g *= Math.cos(((t - fadeOutStart) / crossfade) * (Math.PI / 2));
        let p = 0.08;
        if (peaks && peaks.length) {
          const a = Math.floor(((t - it.start) / it.duration) * peaks.length);
          const b = Math.max(a + 1, Math.floor(((t - it.start + 3 / pps) / it.duration) * peaks.length));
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

    // Transitions
    for (const tr of transitions) {
      if (tr.end < t0 || tr.start > t1 || tr.start >= totalDuration) continue;
      const xs = X(tr.start);
      const xe = X(Math.min(tr.end, totalDuration));
      const active = tr.index - 1 === selectedT || tr.index - 1 === hoverTransition || playingTransition?.index === tr.index;
      const top = RULER_H + PAD_Y;
      const h = LANE_H * 2 + LANE_GAP;
      if (xe - xs >= 1) {
        ctx.fillStyle = active ? "rgba(112,184,255,0.16)" : "rgba(242,245,250,0.05)";
        ctx.fillRect(xs, top, xe - xs, h);
      }
      ctx.fillStyle = active ? "#70B8FF" : "rgba(155,170,188,0.45)";
      ctx.fillRect(Math.round(xs), top - 4, 1, h + 8);
      if (xe - xs >= 2) ctx.fillRect(Math.round(xe), top - 4, 1, h + 8);
    }

    // End of mix
    const xEnd = X(totalDuration);
    if (xEnd <= viewW) {
      ctx.fillStyle = "#F2F5FA";
      ctx.fillRect(Math.round(xEnd), RULER_H, 1, CANVAS_H - RULER_H);
    }

    // Playhead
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
  }, [items, transitions, totalDuration, crossfade, pps, scrollLeft, viewW, tracksById, selectedTrackId, selectedT, hoverTransition, playhead, playingTransition, range]);

  // ---------- interaction ----------
  const timeAt = (clientX: number) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return Math.max(0, Math.min(totalDuration, (clientX - rect.left - LEFT + scrollLeft) / pps));
  };
  const transitionAt = useCallback(
    (t: number) => {
      const pad = 5 / pps;
      let lo = 0;
      let hi = transitions.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (transitions[mid].end + pad < t) lo = mid + 1;
        else hi = mid;
      }
      const tr = transitions[lo];
      return tr && tr.start - pad <= t && tr.start < totalDuration ? lo : null;
    },
    [transitions, pps, totalDuration],
  );

  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const y = e.clientY - rect.top;
    const t = timeAt(e.clientX);
    if (y <= RULER_H) {
      // Ruler: click = move playhead, drag = select a render range.
      e.currentTarget.setPointerCapture(e.pointerId);
      rangeDrag.current = { anchor: t, startX: e.clientX, moved: false };
      return;
    }
    const ti = transitionAt(t);
    if (ti !== null) {
      setSelectedT(ti);
      onPreviewTransition(transitions[ti].index);
    } else {
      onSeek(t);
    }
  };
  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const t = timeAt(e.clientX);
    const d = rangeDrag.current;
    if (d) {
      if (Math.abs(e.clientX - d.startX) > 4) d.moved = true;
      if (d.moved) onRange({ from: snap(Math.min(d.anchor, t)), to: snap(Math.max(d.anchor, t)) });
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    if (e.clientY - rect.top <= RULER_H) {
      setHoverTransition(null);
      setHoverTitle(`${formatDuration(t)} — click to move the playhead, drag to select a render range`);
      return;
    }
    const ti = transitionAt(t);
    setHoverTransition(ti);
    if (ti !== null) {
      const tr = transitions[ti];
      setHoverTitle(`Transition ${ti + 1}: ${tracksById.get(tr.fromTrackId)?.fileName ?? ""} → ${tracksById.get(tr.toTrackId)?.fileName ?? ""} at ${formatDuration(tr.start)} — click to preview`);
      return;
    }
    const it = items.find((x) => x.start <= t && t <= Math.min(x.end, totalDuration));
    setHoverTitle(it ? `${it.index + 1}. ${tracksById.get(it.trackId)?.fileName ?? ""} · ${formatDuration(it.start)}–${formatDuration(Math.min(it.end, totalDuration))} — click to move the playhead` : "");
  };
  const onPointerUp = (e: PointerEvent<HTMLCanvasElement>) => {
    const d = rangeDrag.current;
    rangeDrag.current = null;
    if (!d) return;
    if (!d.moved) onSeek(timeAt(e.clientX));
    else if (range && range.to - range.from < 1) onRange(null);
  };

  const zoomAround = (factor: number, anchorX?: number) => {
    const el = scrollRef.current;
    if (!el) return;
    const nz = Math.min(maxZoom, Math.max(1, zoom * factor));
    if (nz === zoom) return;
    const ax = anchorX ?? viewW / 2;
    const tAnchor = (el.scrollLeft + ax - LEFT) / pps;
    const npps = Math.min(MAX_PPS, fitPps * nz);
    setZoom(nz);
    requestAnimationFrame(() => setScroll(tAnchor * npps + LEFT - ax));
  };
  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const rect = scrollRef.current!.getBoundingClientRect();
    zoomAround(e.deltaY < 0 ? 1.25 : 0.8, e.clientX - rect.left);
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
          <h2 id="arr-title" className="panel__title">Mix Arrangement</h2>
          {hasTracks && items.length > 0 && (
            <span className="panel__meta tnum">
              {plays} plays · {transitions.filter((t) => t.start < totalDuration).length} transitions · {crossfade}s crossfade
            </span>
          )}
        </div>
        <div className="arrangement__total">
          <span className="arrangement__total-label">Total</span>
          <span className="arrangement__total-value tnum">{formatDuration(totalDuration)}</span>
        </div>
      </div>

      {!hasTracks ? (
        <div className="arrangement__empty">
          <EmptyLanes />
          <p className="arrangement__empty-title">Your mix will appear here</p>
          <p className="arrangement__empty-text">Import tracks to see the full sequence, crossfades and transition points for the selected duration.</p>
        </div>
      ) : (
        <>
          <div className="transport">
            <Tooltip content={mix.playing ? "Pause (Space)" : "Play mix from the playhead (Space)"}>
              <button
                type="button"
                className={`transport__play${mix.playing ? " is-playing" : ""}`}
                aria-label={mix.playing ? "Pause mix" : "Play mix"}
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
            {range && (
              <div className="range-chip tnum">
                <span className="range-chip__label">Range</span>
                {formatDuration(range.from)}–{formatDuration(range.to)}
                <button type="button" className="range-chip__clear" aria-label="Clear render range" onClick={() => onRange(null)}>
                  <X size={12} />
                </button>
              </div>
            )}
            <span className="transport__spacer" />
            <div className="arrangement__zoom" role="group" aria-label="Timeline zoom">
              <Tooltip content="Zoom out">
                <Button variant="ghost" size="sm" icon={<ZoomOut size={14} />} aria-label="Zoom out" disabled={zoom <= 1} onClick={() => zoomAround(0.5)} />
              </Tooltip>
              <Tooltip content="Fit whole mix">
                <Button variant="ghost" size="sm" icon={<Maximize2 size={13} />} aria-label="Fit whole mix" disabled={zoom === 1} onClick={() => setZoom(1)} />
              </Tooltip>
              <Tooltip content="Zoom in (Ctrl + scroll)">
                <Button variant="ghost" size="sm" icon={<ZoomIn size={14} />} aria-label="Zoom in" disabled={zoom >= maxZoom} onClick={() => zoomAround(2)} />
              </Tooltip>
            </div>
          </div>

          <div ref={scrollRef} className="arrangement__scroll" onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)} onWheel={onWheel}>
            <div style={{ width: contentW, height: CANVAS_H }}>
              <canvas
                ref={canvasRef}
                className={`arrangement__canvas${hoverTransition !== null ? " is-pointer" : ""}`}
                style={{ width: viewW, height: CANVAS_H }}
                title={hoverTitle}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerLeave={() => setHoverTransition(null)}
                role="img"
                aria-label={`Arrangement of ${plays} plays with ${transitions.length} crossfades, total ${formatLongDuration(totalDuration)}.`}
              />
            </div>
            {analyzing && (
              <div className="arrangement__overlay" role="status">
                <Spinner size={14} /> Analyzing audio…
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
              onPan={(center) => setScroll(LEFT + center * pps - viewW / 2)}
              onSeek={onSeek}
            />
            <p className="arrangement__hint">Click the timeline to move the playhead · drag on the ruler to select a range to render · I / O set range start / end</p>
          </div>

          <div className="transition-bar">
            {current ? (
              <>
                <div className="transition-bar__nav">
                  <Button variant="ghost" size="sm" icon={<ChevronLeft size={15} />} aria-label="Previous transition" disabled={selectedT === 0} onClick={() => stepTransition(-1)} />
                  <span className="transition-bar__count tnum">
                    {selectedT + 1} / {transitions.length}
                  </span>
                  <Button variant="ghost" size="sm" icon={<ChevronRight size={15} />} aria-label="Next transition" disabled={selectedT >= transitions.length - 1} onClick={() => stepTransition(1)} />
                </div>
                <div className="transition-bar__info">
                  <span className="dot" style={{ background: trackColor(tracksById.get(current.fromTrackId)?.colorIndex ?? 0) }} />
                  <span className="transition-bar__name">{tracksById.get(current.fromTrackId)?.fileName}</span>
                  <ChevronRight size={13} className="transition-bar__arrow" />
                  <span className="dot" style={{ background: trackColor(tracksById.get(current.toTrackId)?.colorIndex ?? 0) }} />
                  <span className="transition-bar__name">{tracksById.get(current.toTrackId)?.fileName}</span>
                  <span className="transition-bar__time tnum">at {formatDuration(current.start)}</span>
                  <InfoTip label="Equal-power crossfade">
                    <strong>Equal-power crossfade.</strong> The outgoing track fades on a cosine curve while the incoming one rises on a sine curve, so perceived loudness stays even through the overlap instead of dipping in the middle.
                  </InfoTip>
                </div>
                <Button
                  variant={isPlayingCurrent ? "secondary" : "primary"}
                  size="sm"
                  icon={isPlayingCurrent && player.status === "loading" ? <Spinner size={12} /> : isPlayingCurrent ? <Square size={12} /> : <Headphones size={14} />}
                  onClick={() => (isPlayingCurrent ? onStop() : onPreviewTransition(current.index))}
                >
                  {isPlayingCurrent ? (
                    player.status === "loading" ? "Rendering…" : "Stop"
                  ) : (
                    <>
                      <span className="label-full">Preview Transition</span>
                      <span className="label-short">Preview</span>
                    </>
                  )}
                </Button>
              </>
            ) : (
              <span className="transition-bar__empty">Add at least two tracks, or a longer duration, to create transitions.</span>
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

/** Ranges snap to whole tenths of a second. */
const snap = (t: number) => Math.round(t * 10) / 10;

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
