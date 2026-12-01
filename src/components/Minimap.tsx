import { useEffect, useRef, type PointerEvent } from "react";
import { trackColor, withAlpha } from "../lib/colors";
import type { Arrangement, ReadyTrack } from "../lib/types";

const H = 30;

/**
 * Overview of the whole mix. Drag the highlighted window to pan the zoomed
 * timeline; click anywhere else to jump there (moves the playhead too).
 */
export function Minimap({
  arrangement,
  tracksById,
  viewStart,
  viewEnd,
  playhead,
  range,
  onPan,
  onSeek,
}: {
  arrangement: Arrangement;
  tracksById: Map<string, ReadyTrack>;
  /** Visible part of the timeline, seconds. */
  viewStart: number;
  viewEnd: number;
  playhead: number | null;
  range: { from: number; to: number } | null;
  /** Center the visible window on this time. */
  onPan: (center: number) => void;
  onSeek: (t: number) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ grabOffset: number } | null>(null);
  const total = arrangement.totalDuration;
  const zoomed = viewEnd - viewStart < total - 0.5;

  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const draw = () => {
      const w = c.clientWidth;
      if (!w || total <= 0) return;
      const dpr = window.devicePixelRatio || 1;
      c.width = Math.round(w * dpr);
      c.height = Math.round(H * dpr);
      const ctx = c.getContext("2d")!;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, H);
      const X = (t: number) => (t / total) * w;
      for (const it of arrangement.items) {
        if (it.start >= total) break;
        const t = tracksById.get(it.trackId);
        if (!t) continue;
        const x = X(it.start);
        const x2 = X(Math.min(it.end, total));
        ctx.fillStyle = withAlpha(trackColor(t.colorIndex), 0.75);
        ctx.fillRect(x, it.index % 2 ? 16 : 5, Math.max(1, x2 - x - 0.5), 9);
      }
      if (range) {
        ctx.fillStyle = "rgba(75,157,255,0.18)";
        ctx.fillRect(X(range.from), 0, X(range.to) - X(range.from), H);
        ctx.fillStyle = "#4B9DFF";
        ctx.fillRect(X(range.from), 0, 1, H);
        ctx.fillRect(X(range.to) - 1, 0, 1, H);
      }
      if (zoomed) {
        const vx = X(viewStart);
        const vw = Math.max(6, X(viewEnd) - vx);
        ctx.fillStyle = "rgba(12,16,24,0.55)";
        ctx.fillRect(0, 0, vx, H);
        ctx.fillRect(vx + vw, 0, w - vx - vw, H);
        ctx.strokeStyle = "#9BAABC";
        ctx.lineWidth = 1;
        ctx.strokeRect(vx + 0.5, 0.5, vw - 1, H - 1);
      }
      if (playhead !== null) {
        ctx.fillStyle = "#F2F5FA";
        ctx.fillRect(Math.round(X(playhead)), 0, 2, H);
      }
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(c);
    return () => ro.disconnect();
  }, [arrangement, tracksById, total, viewStart, viewEnd, zoomed, playhead, range]);

  const timeAt = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.max(0, Math.min(total, ((clientX - r.left) / r.width) * total));
  };
  const onDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const t = timeAt(e.clientX);
    if (zoomed && t >= viewStart && t <= viewEnd) {
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { grabOffset: t - (viewStart + viewEnd) / 2 };
      return;
    }
    onSeek(t);
    onPan(t);
    if (zoomed) {
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { grabOffset: 0 };
    }
  };
  const onMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (drag.current) onPan(timeAt(e.clientX) - drag.current.grabOffset);
  };

  return (
    <canvas
      ref={ref}
      className={`minimap${zoomed ? " is-zoomed" : ""}`}
      style={{ height: H }}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      role="slider"
      aria-label="Mix overview. Click to jump, drag the window to scroll."
      aria-valuemin={0}
      aria-valuemax={Math.round(total)}
      aria-valuenow={Math.round(playhead ?? 0)}
      tabIndex={-1}
    />
  );
}
