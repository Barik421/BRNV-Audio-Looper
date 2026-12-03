import { useEffect, useRef, useState, type PointerEvent } from "react";
import { trackColor, withAlpha } from "../lib/colors";
import { clipEnd, type Timeline } from "../lib/timeline";
import type { ReadyTrack } from "../lib/types";

const H = 30;

/**
 * Overview of the whole mix. Drag the highlighted window to pan the zoomed
 * timeline; click anywhere else to jump there (moves the playhead too).
 */
export function Minimap({
  timeline,
  total,
  tracksById,
  viewStart,
  viewEnd,
  playhead,
  range,
  label,
  onPan,
  onView,
  onSeek,
}: {
  timeline: Timeline;
  total: number;
  tracksById: Map<string, ReadyTrack>;
  /** Visible part of the timeline, seconds. */
  viewStart: number;
  viewEnd: number;
  playhead: number | null;
  range: { from: number; to: number } | null;
  label: string;
  /** Center the visible window on this time. */
  onPan: (center: number) => void;
  /** Show exactly this span (dragging an edge of the window zooms, like FL Studio). */
  onView: (start: number, end: number) => void;
  onSeek: (t: number) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ kind: "pan"; grabOffset: number } | { kind: "edge"; edge: "start" | "end" } | null>(null);
  const [cursor, setCursor] = useState("");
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
      const rowH = Math.max(2, (H - 6) / timeline.lanes);
      for (const c of timeline.clips) {
        if (c.start >= total) continue;
        const t = tracksById.get(c.trackId);
        if (!t) continue;
        const x = X(c.start);
        const x2 = X(Math.min(clipEnd(c), total));
        ctx.fillStyle = withAlpha(trackColor(t.colorIndex), 0.75);
        ctx.beginPath();
        ctx.roundRect(x, 3 + c.lane * rowH, Math.max(1, x2 - x - 1), Math.max(1.5, rowH - 1.5), Math.min(3, rowH / 2));
        ctx.fill();
      }
      if (range) {
        ctx.fillStyle = "rgba(75,157,255,0.18)";
        ctx.fillRect(X(range.from), 0, X(range.to) - X(range.from), H);
        ctx.fillStyle = "#4B9DFF";
        ctx.fillRect(X(range.from), 0, 1, H);
        ctx.fillRect(X(range.to) - 1, 0, 1, H);
      }
      // The visible window, with grips on both edges to resize it.
      const vx = X(viewStart);
      const vw = Math.max(6, X(viewEnd) - vx);
      if (zoomed) {
        ctx.fillStyle = "rgba(12,16,24,0.55)";
        ctx.fillRect(0, 0, vx, H);
        ctx.fillRect(vx + vw, 0, w - vx - vw, H);
      }
      ctx.fillStyle = "rgba(112,184,255,0.08)";
      ctx.beginPath();
      ctx.roundRect(vx + 0.5, 0.5, vw - 1, H - 1, 6);
      ctx.fill();
      ctx.strokeStyle = zoomed ? "rgba(112,184,255,0.85)" : "rgba(155,170,188,0.4)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.lineWidth = 1;
      ctx.fillStyle = zoomed ? "#C9E2FF" : "#9BAABC";
      for (const gx of [vx + 1, vx + vw - 4]) {
        ctx.beginPath();
        ctx.roundRect(gx + 1, H / 2 - 6, 2.5, 12, 1.25);
        ctx.fill();
      }
      if (playhead !== null) {
        ctx.fillStyle = "#F2F5FA";
        ctx.beginPath();
        ctx.roundRect(X(playhead) - 1, 1, 2, H - 2, 1);
        ctx.fill();
      }
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(c);
    return () => ro.disconnect();
  }, [timeline, tracksById, total, viewStart, viewEnd, zoomed, playhead, range]);

  const timeAt = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return Math.max(0, Math.min(total, ((clientX - r.left) / r.width) * total));
  };
  const GRIP = 7;
  const edgeAt = (clientX: number): "start" | "end" | null => {
    const r = ref.current!.getBoundingClientRect();
    const x = clientX - r.left;
    const xs = (viewStart / total) * r.width;
    const xe = (viewEnd / total) * r.width;
    if (Math.abs(x - xe) <= GRIP && x >= xs + GRIP / 2) return "end";
    if (Math.abs(x - xs) <= GRIP) return "start";
    if (Math.abs(x - xe) <= GRIP) return "end";
    return null;
  };
  const onDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const t = timeAt(e.clientX);
    const edge = edgeAt(e.clientX);
    e.currentTarget.setPointerCapture(e.pointerId);
    if (edge) {
      drag.current = { kind: "edge", edge };
      return;
    }
    if (zoomed && t >= viewStart && t <= viewEnd) {
      drag.current = { kind: "pan", grabOffset: t - (viewStart + viewEnd) / 2 };
      return;
    }
    onSeek(t);
    onPan(t);
    drag.current = zoomed ? { kind: "pan", grabOffset: 0 } : null;
  };
  const onMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    const t = timeAt(e.clientX);
    if (!d) {
      setCursor(edgeAt(e.clientX) ? "ew-resize" : zoomed && t >= viewStart && t <= viewEnd ? "grab" : "");
      return;
    }
    if (d.kind === "pan") onPan(t - d.grabOffset);
    else {
      const minSpan = Math.min(total, 10);
      if (d.edge === "start") onView(Math.max(0, Math.min(t, viewEnd - minSpan)), viewEnd);
      else onView(viewStart, Math.min(total, Math.max(t, viewStart + minSpan)));
    }
  };

  return (
    <canvas
      ref={ref}
      className={`minimap${zoomed ? " is-zoomed" : ""}`}
      style={{ height: H, cursor: cursor || undefined }}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={() => (drag.current = null)}
      onPointerCancel={() => (drag.current = null)}
      role="slider"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={Math.round(total)}
      aria-valuenow={Math.round(playhead ?? 0)}
      tabIndex={-1}
    />
  );
}
