import { ChevronLeft, ChevronRight, Headphones, Maximize2, Square, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type WheelEvent } from "react";
import { trackColor, withAlpha } from "../lib/colors";
import { formatDuration, formatLongDuration } from "../lib/format";
import type { Arrangement, ReadyTrack } from "../lib/types";
import type { PlayerState } from "../state/usePlayer";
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

interface Props {
  arrangement: Arrangement;
  tracksById: Map<string, ReadyTrack>;
  selectedTrackId: string | null;
  player: PlayerState;
  analyzing: boolean;
  hasTracks: boolean;
  onPreviewTransition: (index: number) => void;
  onStop: () => void;
}

export function ArrangementView({ arrangement, tracksById, selectedTrackId, player, analyzing, hasTracks, onPreviewTransition, onStop }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [viewW, setViewW] = useState(0);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [zoom, setZoom] = useState(1); // 1 = fit
  const [hoverTransition, setHoverTransition] = useState<number | null>(null);
  const [selectedT, setSelectedT] = useState(0);
  const [hoverTitle, setHoverTitle] = useState("");

  const { items, transitions, totalDuration, crossfade } = arrangement;
  const fitPps = viewW > 0 && totalDuration > 0 ? (viewW - 16) / totalDuration : 1;
  const pps = Math.min(MAX_PPS, fitPps * zoom);
  const contentW = Math.max(viewW, Math.ceil(totalDuration * pps) + 16);
  const maxZoom = Math.max(1, MAX_PPS / fitPps);

  // Keep the selected transition valid as the arrangement changes.
  useEffect(() => {
    setSelectedT((s) => (transitions.length === 0 ? 0 : Math.min(s, transitions.length - 1)));
  }, [transitions.length]);

  // Fit again when the mix length changes substantially.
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
  const playheadTime = playingTransition && player.status === "playing" ? playingTransition.timelineStart + player.position : null;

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
    const X = (t: number) => 8 + t * pps - scrollLeft;
    const t0 = (scrollLeft - 8) / pps;
    const t1 = (scrollLeft + viewW) / pps;

    // Ruler
    const minSpacing = 84;
    const step = TICK_STEPS.find((s) => s * pps >= minSpacing) ?? 7200;
    ctx.font = "500 11px 'Inter Variable', 'Segoe UI', sans-serif";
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
      // minor ticks
      for (let k = 1; k < 4; k++) {
        const mx = Math.round(X(t + (step * k) / 4)) + 0.5;
        if (t + (step * k) / 4 > totalDuration) break;
        ctx.fillStyle = "#293547";
        ctx.fillRect(mx, RULER_H - 4, 1, 4);
      }
    }

    // Items (binary search for the first visible one)
    let lo = 0;
    let hi = items.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (items[mid].end < t0) lo = mid + 1;
      else hi = mid;
    }
    const laneY = (i: number) => RULER_H + PAD_Y + (i % 2) * (LANE_H + LANE_GAP);
    for (let i = lo; i < items.length && items[i].start <= t1; i++) {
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

      // Label (sticks to the left edge while scrolled)
      if (w > 48) {
        const lx = Math.max(x + 8, 8);
        const maxW = Math.min(x + w - lx - 8, 260);
        if (maxW > 24) {
          ctx.fillStyle = emph ? "#F2F5FA" : "#9BAABC";
          ctx.font = "500 11px 'Inter Variable', 'Segoe UI', sans-serif";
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
      if (active) {
        // Handle on the ruler so the selection is visible even at small zoom.
        ctx.beginPath();
        const cx = (xs + xe) / 2;
        ctx.moveTo(cx - 5, RULER_H - 7);
        ctx.lineTo(cx + 5, RULER_H - 7);
        ctx.lineTo(cx, RULER_H - 1);
        ctx.closePath();
        ctx.fill();
      }
    }

    // End of mix
    const xEnd = X(totalDuration);
    if (xEnd <= viewW) {
      ctx.fillStyle = "#F2F5FA";
      ctx.fillRect(Math.round(xEnd), RULER_H, 1, CANVAS_H - RULER_H);
    }

    // Playhead
    if (playheadTime !== null) {
      const x = Math.round(X(playheadTime)) + 0.5;
      ctx.fillStyle = "#F2F5FA";
      ctx.fillRect(x - 0.5, RULER_H - 6, 2, CANVAS_H - RULER_H + 6);
      ctx.beginPath();
      ctx.arc(x + 0.5, RULER_H - 6, 4, 0, Math.PI * 2);
      ctx.fill();
    }
  }, [items, transitions, totalDuration, crossfade, pps, scrollLeft, viewW, tracksById, selectedTrackId, selectedT, hoverTransition, playheadTime, playingTransition]);

  // ---------- interaction ----------
  const timeAt = (clientX: number) => {
    const rect = canvasRef.current!.getBoundingClientRect();
    return (clientX - rect.left - 8 + scrollLeft) / pps;
  };
  const transitionAt = useCallback(
    (t: number) => {
      const pad = 5 / pps;
      // Transitions are sorted by start time.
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

  const onMove = (e: MouseEvent) => {
    const t = timeAt(e.clientX);
    const ti = transitionAt(t);
    setHoverTransition(ti);
    if (ti !== null) {
      const tr = transitions[ti];
      const a = tracksById.get(tr.fromTrackId)?.fileName ?? "";
      const b = tracksById.get(tr.toTrackId)?.fileName ?? "";
      setHoverTitle(`Transition ${ti + 1}: ${a} → ${b} at ${formatDuration(tr.start)} — click to preview`);
      return;
    }
    const it = items.find((x) => x.start <= t && t <= Math.min(x.end, totalDuration));
    setHoverTitle(it ? `${it.index + 1}. ${tracksById.get(it.trackId)?.fileName ?? ""} · ${formatDuration(it.start)}–${formatDuration(Math.min(it.end, totalDuration))}` : "");
  };
  const onClick = (e: MouseEvent) => {
    const ti = transitionAt(timeAt(e.clientX));
    if (ti !== null) {
      setSelectedT(ti);
      onPreviewTransition(transitions[ti].index);
    }
  };
  const zoomAround = (factor: number, anchorX?: number) => {
    const el = scrollRef.current;
    if (!el) return;
    const nz = Math.min(maxZoom, Math.max(1, zoom * factor));
    if (nz === zoom) return;
    const ax = anchorX ?? viewW / 2;
    const tAnchor = (el.scrollLeft + ax - 8) / pps;
    const npps = Math.min(MAX_PPS, fitPps * nz);
    setZoom(nz);
    requestAnimationFrame(() => {
      el.scrollLeft = Math.max(0, tAnchor * npps + 8 - ax);
      setScrollLeft(el.scrollLeft);
    });
  };
  const onWheel = (e: WheelEvent) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const rect = scrollRef.current!.getBoundingClientRect();
    zoomAround(e.deltaY < 0 ? 1.25 : 0.8, e.clientX - rect.left);
  };

  const revealTransition = (ti: number) => {
    const el = scrollRef.current;
    const tr = transitions[ti];
    if (!el || !tr) return;
    const x = 8 + ((tr.start + tr.end) / 2) * pps;
    if (x < el.scrollLeft + 40 || x > el.scrollLeft + viewW - 40) {
      el.scrollLeft = Math.max(0, x - viewW / 2);
      setScrollLeft(el.scrollLeft);
    }
  };
  const stepTransition = (d: number) => {
    const n = Math.max(0, Math.min(transitions.length - 1, selectedT + d));
    setSelectedT(n);
    revealTransition(n);
  };

  const current = transitions[selectedT];
  const isPlayingCurrent = !!current && playingTransition?.index === current.index;
  const plays = useMemo(() => items.filter((i) => i.start < totalDuration).length, [items, totalDuration]);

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
          <div className="arrangement__toolbar">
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
            <span className="arrangement__hint">Click a transition on the timeline to hear it</span>
          </div>

          <div
            ref={scrollRef}
            className="arrangement__scroll"
            onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)}
            onWheel={onWheel}
          >
            <div style={{ width: contentW, height: CANVAS_H }}>
              <canvas
                ref={canvasRef}
                className={`arrangement__canvas${hoverTransition !== null ? " is-pointer" : ""}`}
                style={{ width: viewW, height: CANVAS_H }}
                title={hoverTitle}
                onMouseMove={onMove}
                onMouseLeave={() => setHoverTransition(null)}
                onClick={onClick}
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

          <SequenceList items={items} tracksById={tracksById} totalDuration={totalDuration} selectedTrackId={selectedTrackId} />
        </>
      )}
    </section>
  );
}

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
