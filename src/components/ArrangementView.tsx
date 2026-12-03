import { ChevronLeft, ChevronRight, CircleHelp, Expand, Headphones, Layers, Maximize2, Minimize, Pause, Play, Scissors, SquarePen, Square, Trash2, VolumeX, X, ZoomIn, ZoomOut } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type MutableRefObject, type PointerEvent } from "react";
import { useI18n } from "../i18n";
import { trackColor, withAlpha } from "../lib/colors";
import { formatDuration, formatLongDuration, parseDurationInput } from "../lib/format";
import { maxTransitionXf, SILENCE_ID, type BedLayer } from "../lib/arrangement";
import type { Arrangement, ReadyTrack } from "../lib/types";
import type { MixPlayerState } from "../state/useMixPlayer";
import type { PlayerState } from "../state/usePlayer";
import { Minimap } from "./Minimap";
import { SequenceList } from "./SequenceList";
import { Button, InfoTip, Slider, Spinner, Tooltip } from "./ui";
import "./ArrangementView.css";

const RULER_H = 24;
const LANE_GAP = 6;
const PAD_Y = 8;
const BED_GAP = 8;
const BED_H = 34;
const FADE_HANDLE = 7; // px half-size of fade handles
const MAX_FADE = 60;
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
  onMoveItem: (from: number, to: number) => void;
  onRemoveItem: (index: number) => void;
  onResetOrder: () => void;
  /** Crossfade of one transition (into play `itemIndex`). */
  onTransitionXf: (itemIndex: number, seconds: number) => void;
  onTotalChange: (seconds: number) => void;
  fadeIn: number;
  fadeOut: number;
  onFadeChange: (fade: { fadeIn?: number; fadeOut?: number }) => void;
  maximized: boolean;
  onToggleMaximize: () => void;
  bed: BedLayer | null;
  bedArrangement: Arrangement | null;
  onAddBed: () => void;
  onRemoveBed: () => void;
  onBedGain: (db: number) => void;
  selectedItem: number | null;
  onSelectItem: (index: number | null) => void;
  /** Playhead dragging on the ruler. */
  onScrub: (phase: "start" | "move" | "end", t: number) => void;
  onCutRange: () => void;
  onEditTrack: (trackId: string) => void;
  /** A library track being dragged over the window (for the insert marker). */
  libDrag: { clientX: number; clientY: number } | null;
  /** Lets the app turn a drop point into a timeline time (null = not over the lanes). */
  dropTimeRef: MutableRefObject<((clientX: number, clientY: number) => number | null) | null>;
  onAddSilence: () => void;
  onSilenceLength: (index: number, seconds: number) => void;
}

type Drag =
  | { kind: "scrub" }
  | { kind: "select"; anchor: number; startX: number; moved: boolean; item: number | null; transition: number | null }
  | { kind: "crossfade"; edge: "start" | "end"; startX: number; xf0: number; itemIndex: number; max: number }
  | { kind: "fade"; which: "in" | "out" };

export function ArrangementView(props: Props) {
  const { arrangement, tracksById, selectedTrackId, player, mix, range, analyzing, hasTracks, onPreviewTransition, onStop, onSeek, onRange } = props;
  const { t } = useI18n();
  // Bigger lanes when the arrangement fills the window.
  const LANE_H = props.maximized ? 92 : 52;
  const LANES_BOTTOM = RULER_H + PAD_Y + LANE_H * 2 + LANE_GAP;
  const BED_Y = LANES_BOTTOM + BED_GAP;
  const CANVAS_H = BED_Y + BED_H + PAD_Y;
  const { fadeIn, fadeOut, bed, bedArrangement } = props;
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
  const [xfLabel, setXfLabel] = useState<{ x: number; xf: number; fade?: "in" | "out" } | null>(null);
  const [dragT, setDragT] = useState<number | null>(null);
  const { selectedItem } = props;
  const nameOf = (trackId: string) => (trackId === SILENCE_ID ? t("arr.silence") : (tracksById.get(trackId)?.fileName ?? ""));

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

  // Library drag: where would the dropped track go?
  const insertAt = useMemo(() => {
    const c = canvasRef.current;
    if (!props.libDrag || !c) return null;
    const r = c.getBoundingClientRect();
    const { clientX: x, clientY: y } = props.libDrag;
    if (x < r.left || x > r.right || y < r.top || y > r.top + LANES_BOTTOM) return null;
    const time = Math.max(0, Math.min(totalDuration, (x - r.left - LEFT + scrollLeft) / pps));
    // Snap to the boundary the track would be inserted at.
    for (const it of items) if (it.start < totalDuration && time < it.start + it.duration / 2) return it.start;
    const last = items.filter((it) => it.start < totalDuration).pop();
    return last ? Math.min(totalDuration, last.end) : 0;
  }, [props.libDrag, items, totalDuration, pps, scrollLeft, LANES_BOTTOM]);
  props.dropTimeRef.current = (x: number, y: number) => {
    const c = canvasRef.current;
    if (!c) return null;
    const r = c.getBoundingClientRect();
    if (x < r.left || x > r.right || y < r.top || y > r.top + LANES_BOTTOM) return null;
    return Math.max(0, Math.min(totalDuration, (x - r.left - LEFT + scrollLeft) / pps));
  };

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
    const horizontal = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);
    if (!horizontal) {
      // Like a map: the wheel, a two-finger scroll or a pinch (ctrl + wheel)
      // zooms in and out around the point under the cursor.
      e.preventDefault();
      const ax = e.clientX - rect.left;
      const at = (el.scrollLeft + ax - LEFT) / pps;
      const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : e.ctrlKey ? 0.01 : 0.002));
      zoomTo(zoom * factor, at, ax);
    } else {
      // Horizontal swipe, or Shift + wheel, moves along the timeline.
      e.preventDefault();
      setScroll(el.scrollLeft + (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX));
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
      if (it.silence) {
        const end = Math.min(it.end, totalDuration);
        const x = X(it.start);
        const w = (end - it.start) * pps;
        const y = laneY(i);
        ctx.save();
        roundRect(ctx, x, y, w, LANE_H, 4);
        ctx.clip();
        ctx.fillStyle = "rgba(155,170,188,0.06)";
        ctx.fillRect(x, y, w, LANE_H);
        ctx.strokeStyle = "rgba(155,170,188,0.18)";
        for (let hx = Math.floor((x - LANE_H) / 10) * 10; hx < x + w; hx += 10) {
          ctx.beginPath();
          ctx.moveTo(hx, y + LANE_H);
          ctx.lineTo(hx + LANE_H, y);
          ctx.stroke();
        }
        ctx.restore();
        ctx.strokeStyle = selectedItem === i ? "#F2F5FA" : "rgba(155,170,188,0.5)";
        ctx.lineWidth = selectedItem === i ? 2 : 1;
        ctx.setLineDash([4, 3]);
        roundRect(ctx, x + 0.5, y + 0.5, w - 1, LANE_H - 1, 4);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.lineWidth = 1;
        if (w > 40) {
          ctx.fillStyle = "#9BAABC";
          ctx.font = font;
          ctx.fillText(ellipsize(ctx, `${i + 1}  ${t("arr.silence")} ${Math.round(it.duration * 10) / 10} s`, Math.min(w - 16, 200)), Math.max(x + 8, 8), y + 11);
        }
        continue;
      }
      const track = tracksById.get(it.trackId);
      if (!track) continue;
      const color = trackColor(track.colorIndex);
      const end = Math.min(it.end, totalDuration);
      const x = X(it.start);
      const w = (end - it.start) * pps;
      const y = laneY(i);
      const emph = selectedTrackId === null || selectedTrackId === it.trackId;
      const isSel = selectedItem === i;
      ctx.globalAlpha = emph ? 1 : 0.35;
      ctx.fillStyle = withAlpha(color, selectedTrackId === it.trackId ? 0.24 : 0.12);
      roundRect(ctx, x, y, w, LANE_H, 4);
      ctx.fill();
      ctx.strokeStyle = isSel ? "#F2F5FA" : withAlpha(color, 0.55);
      ctx.lineWidth = isSel ? 2 : 1;
      roundRect(ctx, x + 0.5, y + 0.5, w - 1, LANE_H - 1, 4);
      ctx.stroke();
      ctx.lineWidth = 1;

      const peaks = track.peaks;
      const mid = y + LANE_H / 2 + 6;
      const amp = (LANE_H - 18) / 2;
      ctx.fillStyle = withAlpha(color, 0.85);
      const xin = it.xfIn;
      const xout = items[i + 1]?.xfIn ?? 0;
      const fadeInEnd = it.start + xin;
      const fadeOutStart = i < items.length - 1 ? it.end - xout : Infinity;
      const px0 = Math.max(Math.floor(x), 0);
      const px1 = Math.min(Math.ceil(x + w), viewW);
      for (let px = px0; px < px1; px += 3) {
        const s = it.start + (px - x) / pps;
        let g = 1;
        if (s < fadeInEnd && xin > 0) g *= Math.sin(((s - it.start) / xin) * (Math.PI / 2));
        if (s > fadeOutStart && xout > 0) g *= Math.cos(((s - fadeOutStart) / xout) * (Math.PI / 2));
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

    for (const tr of transitions) {
      if (tr.end < t0 || tr.start > t1 || tr.start >= totalDuration) continue;
      const xs = X(tr.start);
      const xe = X(Math.min(tr.end, totalDuration));
      // Only the transition you point at, select or drag is highlighted.
      const active = dragT === tr.index || tr.index - 1 === selectedT || tr.index - 1 === hoverTransition || playingTransition?.index === tr.index;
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

    // Background layer lane
    ctx.fillStyle = "rgba(242,245,250,0.03)";
    ctx.fillRect(0, BED_Y, viewW, BED_H);
    if (bed && bedArrangement) {
      for (const it of bedArrangement.items) {
        if (it.end < t0 || it.start > t1 || it.start >= totalDuration) continue;
        const x = X(it.start);
        const w = (Math.min(it.end, totalDuration) - it.start) * pps;
        ctx.fillStyle = "rgba(155,170,188,0.14)";
        roundRect(ctx, x, BED_Y, w, BED_H, 4);
        ctx.fill();
        ctx.strokeStyle = "rgba(155,170,188,0.45)";
        roundRect(ctx, x + 0.5, BED_Y + 0.5, w - 1, BED_H - 1, 4);
        ctx.stroke();
        const peaks = bed.track.peaks;
        ctx.fillStyle = "rgba(155,170,188,0.7)";
        const mid = BED_Y + BED_H / 2;
        for (let px = Math.max(Math.floor(x), 0); px < Math.min(Math.ceil(x + w), viewW); px += 3) {
          const s = it.start + (px - x) / pps;
          let p = 0.1;
          if (peaks && peaks.length) p = peaks[Math.min(peaks.length - 1, Math.max(0, Math.floor(((s - it.start) / it.duration) * peaks.length)))];
          const h = Math.max(1, p * (BED_H - 10));
          ctx.fillRect(px, mid - h / 2, 2, h);
        }
      }
      ctx.fillStyle = "#9BAABC";
      ctx.font = font;
      ctx.fillText(ellipsize(ctx, bed.track.fileName, Math.max(40, viewW - 24)), 10, BED_Y + 10);
    } else {
      ctx.strokeStyle = "rgba(155,170,188,0.35)";
      ctx.setLineDash([4, 4]);
      ctx.strokeRect(4.5, BED_Y + 0.5, viewW - 9, BED_H - 1);
      ctx.setLineDash([]);
      ctx.fillStyle = "#7A899C";
      ctx.font = font;
      ctx.fillText("+  " + t("arr.bedAdd"), 14, BED_Y + BED_H / 2);
    }

    // Master fades: shaded area + curve + draggable handle on the top edge.
    const fadeTop = RULER_H + PAD_Y;
    const fadeH = CANVAS_H - fadeTop - PAD_Y;
    const drawFade = (from: number, to: number, rising: boolean) => {
      const xa = X(from);
      const xb = X(to);
      if (xb < 0 || xa > viewW) return;
      ctx.beginPath();
      ctx.moveTo(xa, fadeTop + fadeH);
      for (let k = 0; k <= 24; k++) {
        const u = k / 24;
        const g = rising ? Math.sin((u * Math.PI) / 2) : Math.cos((u * Math.PI) / 2);
        ctx.lineTo(xa + (xb - xa) * u, fadeTop + fadeH - g * fadeH);
      }
      ctx.lineTo(xb, fadeTop + fadeH);
      ctx.closePath();
      ctx.fillStyle = "rgba(12,16,24,0.45)";
      ctx.beginPath();
      // Darken the attenuated part (above the curve).
      ctx.moveTo(xa, fadeTop);
      for (let k = 0; k <= 24; k++) {
        const u = k / 24;
        const g = rising ? Math.sin((u * Math.PI) / 2) : Math.cos((u * Math.PI) / 2);
        ctx.lineTo(xa + (xb - xa) * u, fadeTop + fadeH - g * fadeH);
      }
      ctx.lineTo(xb, fadeTop);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "#E3A857";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let k = 0; k <= 24; k++) {
        const u = k / 24;
        const g = rising ? Math.sin((u * Math.PI) / 2) : Math.cos((u * Math.PI) / 2);
        const px = xa + (xb - xa) * u;
        const py = fadeTop + fadeH - g * fadeH;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.lineWidth = 1;
    };
    if (fadeIn > 0) drawFade(0, fadeIn, true);
    if (fadeOut > 0) drawFade(totalDuration - fadeOut, totalDuration, false);
    const handle = (x: number) => {
      if (x < -FADE_HANDLE || x > viewW + FADE_HANDLE) return;
      ctx.fillStyle = "#E3A857";
      ctx.strokeStyle = "#0C1018";
      ctx.beginPath();
      ctx.rect(Math.round(x) - 5, fadeTop - 5, 10, 10);
      ctx.fill();
      ctx.stroke();
    };
    handle(X(fadeIn));
    handle(X(totalDuration - fadeOut));

    // Where a track dragged from the library would be inserted.
    if (insertAt !== null) {
      const xi = Math.round(X(insertAt));
      ctx.fillStyle = "#4B9DFF";
      ctx.fillRect(xi - 1, RULER_H, 3, LANES_BOTTOM - RULER_H);
      ctx.beginPath();
      ctx.moveTo(xi - 6, RULER_H);
      ctx.lineTo(xi + 7, RULER_H);
      ctx.lineTo(xi + 0.5, RULER_H + 8);
      ctx.closePath();
      ctx.fill();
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, transitions, totalDuration, crossfade, pps, scrollLeft, viewW, tracksById, selectedTrackId, selectedT, hoverTransition, playhead, playingTransition, range, xfLabel, fadeIn, fadeOut, bed, bedArrangement, LANE_H, CANVAS_H, selectedItem, dragT, insertAt]);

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
    if (maxTransitionXf(arrangement, tr.index) === 0) return null;
    if (xe - xs < 2 * EDGE_PX) return Math.abs(x - (xs + xe) / 2) <= EDGE_PX ? (x < (xs + xe) / 2 ? "start" : "end") : null;
    if (Math.abs(x - xe) <= EDGE_PX) return "end";
    if (Math.abs(x - xs) <= EDGE_PX) return "start";
    return null;
  };

  /** Is the pointer on a fade handle (top edge of the lanes)? */
  const fadeHandleAt = (clientX: number, y: number): "in" | "out" | null => {
    const top = RULER_H + PAD_Y;
    if (Math.abs(y - top) > FADE_HANDLE + 3) return null;
    const x = localX(clientX);
    if (Math.abs(x - (LEFT + fadeIn * pps - scrollLeft)) <= FADE_HANDLE + 2) return "in";
    if (Math.abs(x - (LEFT + (totalDuration - fadeOut) * pps - scrollLeft)) <= FADE_HANDLE + 2) return "out";
    return null;
  };

  const itemAt = (s: number, y: number): number | null => {
    if (y < RULER_H + PAD_Y || y > LANES_BOTTOM) return null;
    const lane = y < RULER_H + PAD_Y + LANE_H + LANE_GAP / 2 ? 0 : 1;
    const it = items.find((x) => x.index % 2 === lane && x.start <= s && s <= Math.min(x.end, totalDuration));
    return it ? it.index : null;
  };

  /**
   * Ruler (top strip): click or drag moves the playhead.
   * Lanes: drag selects a span, click selects a play, click on empty space
   * clears the selection. Crossfade edges and fade handles can be dragged.
   */
  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
    const s = timeAt(e.clientX);
    const fh = fadeHandleAt(e.clientX, y);
    if (fh) {
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { kind: "fade", which: fh };
      return;
    }
    if (y <= RULER_H) {
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { kind: "scrub" };
      props.onScrub("start", s);
      return;
    }
    if (y >= BED_Y) {
      if (!bed) props.onAddBed();
      return;
    }
    const edge = edgeAt(e.clientX);
    if (edge) {
      const ti = transitionAt(s)!;
      const tr = transitions[ti];
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { kind: "crossfade", edge, startX: e.clientX, xf0: tr.crossfade, itemIndex: tr.index, max: maxTransitionXf(arrangement, tr.index) };
      setDragT(tr.index);
      setSelectedT(ti);
      setXfLabel({ x: localX(e.clientX), xf: tr.crossfade });
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { kind: "select", anchor: s, startX: e.clientX, moved: false, item: itemAt(s, y), transition: transitionAt(s) };
  };
  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const s = timeAt(e.clientX);
    const d = drag.current;
    if (d?.kind === "scrub") {
      props.onScrub("move", s);
      return;
    }
    if (d?.kind === "select") {
      if (Math.abs(e.clientX - d.startX) > 4) d.moved = true;
      if (d.moved) {
        props.onSelectItem(null);
        onRange({ from: snap(Math.min(d.anchor, s)), to: snap(Math.max(d.anchor, s)) });
      }
      return;
    }
    if (d?.kind === "fade") {
      const v = Math.round(Math.max(0, Math.min(MAX_FADE, d.which === "in" ? s : totalDuration - s, totalDuration / 2)));
      if (d.which === "in" && v !== fadeIn) props.onFadeChange({ fadeIn: v });
      if (d.which === "out" && v !== fadeOut) props.onFadeChange({ fadeOut: v });
      setXfLabel({ x: localX(e.clientX), xf: v, fade: d.which });
      return;
    }
    if (d?.kind === "crossfade") {
      // Dragging the overlap wider (end edge right / start edge left) lengthens this transition only.
      const dt = (e.clientX - d.startX) / pps;
      const xf = Math.round(Math.max(0, Math.min(d.max, d.xf0 + (d.edge === "end" ? dt : -dt))));
      const cur = arrangement.items[d.itemIndex]?.xfIn;
      if (xf !== cur) props.onTransitionXf(d.itemIndex, xf);
      setXfLabel({ x: localX(e.clientX), xf });
      return;
    }
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
    const fh = fadeHandleAt(e.clientX, y);
    if (fh) {
      setHoverTransition(null);
      setHoverEdge(true);
      setHoverTitle(t(fh === "in" ? "arr.fadeInHandle" : "arr.fadeOutHandle"));
      return;
    }
    if (y >= BED_Y) {
      setHoverTransition(null);
      setHoverEdge(false);
      setHoverTitle(bed ? t("arr.bedTitle", { name: bed.track.fileName }) : t("arr.bedAdd"));
      return;
    }
    if (y <= RULER_H) {
      setHoverTransition(null);
      setHoverEdge(false);
      setHoverTitle(t("arr.hoverRuler", { time: formatDuration(s) }));
      return;
    }
    setHoverEdge(!!edgeAt(e.clientX));
    const ti = transitionAt(s);
    setHoverTransition(ti);
    if (ti !== null) {
      const tr = transitions[ti];
      setHoverTitle(
        t("arr.hoverTransition", {
          n: ti + 1,
          from: nameOf(tr.fromTrackId),
          to: nameOf(tr.toTrackId),
          time: formatDuration(tr.start),
        }),
      );
      return;
    }
    const ii = itemAt(s, y);
    const it = ii !== null ? items[ii] : null;
    setHoverTitle(
      it
        ? t("arr.hoverItem", {
            n: it.index + 1,
            name: nameOf(it.trackId),
            start: formatDuration(it.start),
            end: formatDuration(Math.min(it.end, totalDuration)),
          })
        : t("arr.hoverEmpty"),
    );
  };
  const onPointerUp = (e: PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    drag.current = null;
    setXfLabel(null);
    setDragT(null);
    if (d?.kind === "scrub") {
      props.onScrub("end", timeAt(e.clientX));
      return;
    }
    if (d?.kind !== "select") return;
    if (d.moved) {
      if (range && range.to - range.from < 0.5) onRange(null);
      return;
    }
    // A click: transition → select it; play → select the play; empty → clear.
    onRange(null);
    if (d.transition !== null && d.item === null) {
      setSelectedT(d.transition);
      props.onSelectItem(null);
    } else props.onSelectItem(d.item);
  };
  const onDoubleClick = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    const y = e.clientY - e.currentTarget.getBoundingClientRect().top;
    if (y <= RULER_H || y >= BED_Y) return;
    const ti = transitionAt(timeAt(e.clientX));
    if (ti !== null) onPreviewTransition(transitions[ti].index);
    else {
      const ii = itemAt(timeAt(e.clientX), y);
      if (ii !== null && !items[ii].silence) props.onEditTrack(items[ii].trackId);
    }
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
        <div className="arrangement__head-right">
          <TotalEditor total={totalDuration} onChange={props.onTotalChange} />
          <Tooltip content={props.maximized ? t("arr.restore") : t("arr.maximize")} side="bottom">
            <Button
              variant="ghost"
              size="sm"
              icon={props.maximized ? <Minimize size={15} /> : <Expand size={15} />}
              aria-label={props.maximized ? t("arr.restore") : t("arr.maximize")}
              aria-pressed={props.maximized}
              onClick={props.onToggleMaximize}
            />
          </Tooltip>
        </div>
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
            <Tooltip content={t("arr.addSilenceTip")}>
              <Button variant="ghost" size="sm" icon={<VolumeX size={14} />} onClick={props.onAddSilence} disabled={items.length === 0}>
                {t("arr.addSilence")}
              </Button>
            </Tooltip>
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
              <Tooltip wide content={<HelpList text={t("arr.hint")} title={t("arr.helpTitle")} />}>
                <button type="button" className="help-btn" aria-label={t("arr.helpTitle")}>
                  <CircleHelp size={15} />
                </button>
              </Tooltip>
            </div>
            {selectedItem !== null && items[selectedItem] && (
              <div className="sel-actions">
                <span className="sel-actions__label">{t("arr.selectedPlay", { n: selectedItem + 1, name: nameOf(items[selectedItem].trackId) })}</span>
                {items[selectedItem].silence ? (
                  <label className="sel-actions__len">
                    {t("arr.silenceLength")}
                    <input
                      key={selectedItem}
                      className="input input--num tnum"
                      type="number"
                      min={0.5}
                      max={3600}
                      step={0.5}
                      defaultValue={items[selectedItem].duration}
                      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
                      onBlur={(e) => {
                        const v = Number(e.target.value);
                        if (Number.isFinite(v) && v >= 0.5) props.onSilenceLength(selectedItem, v);
                      }}
                    />
                    {t("unit.s")}
                  </label>
                ) : (
                  <Button variant="ghost" size="sm" icon={<SquarePen size={13} />} onClick={() => props.onEditTrack(items[selectedItem].trackId)}>
                    {t("arr.editTrack")}
                  </Button>
                )}
                <Button variant="ghost" size="sm" icon={<Trash2 size={13} />} onClick={() => props.onRemoveItem(selectedItem)}>
                  {t("arr.removePlay")}
                </Button>
              </div>
            )}
            {range && (
              <Tooltip content={t("arr.cutRangeTip")}>
                <Button variant="secondary" size="sm" icon={<Scissors size={13} />} onClick={props.onCutRange}>
                  {t("arr.cutRange")}
                </Button>
              </Tooltip>
            )}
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

          <div className="arrangement__lanes">
          <div className="lane-heads" style={{ height: CANVAS_H }} aria-hidden>
            <div className="lane-head lane-head--ruler" style={{ height: RULER_H }} />
            <div className="lane-head" style={{ top: RULER_H + PAD_Y, height: LANE_H }}>
              <span className="lane-head__num">1</span>
              <span className="lane-head__name">{t("arr.lane", { n: 1 })}</span>
            </div>
            <div className="lane-head" style={{ top: RULER_H + PAD_Y + LANE_H + LANE_GAP, height: LANE_H }}>
              <span className="lane-head__num">2</span>
              <span className="lane-head__name">{t("arr.lane", { n: 2 })}</span>
            </div>
            <div className="lane-head lane-head--bed" style={{ top: BED_Y, height: BED_H }}>
              <Layers size={12} />
              <span className="lane-head__name">{t("arr.bedLabel")}</span>
            </div>
          </div>
          <div ref={scrollRef} className="arrangement__scroll" onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)}>
            <div style={{ width: contentW, height: CANVAS_H }}>
              <canvas
                ref={canvasRef}
                className={`arrangement__canvas${hoverEdge || drag.current?.kind === "crossfade" ? " is-resize" : hoverTransition !== null ? " is-pointer" : ""}${insertAt !== null ? " is-drop" : ""}`}
                style={{ width: viewW, height: CANVAS_H }}
                title={xfLabel ? "" : hoverTitle}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onDoubleClick={onDoubleClick}
                onPointerCancel={() => {
                  drag.current = null;
                  setXfLabel(null);
                  setDragT(null);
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
                {xfLabel.fade ? t(xfLabel.fade === "in" ? "arr.fadeInDrag" : "arr.fadeOutDrag", { n: xfLabel.xf }) : t("arr.crossfadeDrag", { xf: xfLabel.xf })}
              </div>
            )}
            {analyzing && (
              <div className="arrangement__overlay" role="status">
                <Spinner size={14} /> {t("arr.analyzing")}
              </div>
            )}
          </div>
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
          </div>

          <div className="bed-bar">
            <Layers size={14} className="bed-bar__icon" />
            <span className="bed-bar__label">{t("arr.bedLabel")}</span>
            {bed ? (
              <>
                <span className="bed-bar__name" title={bed.track.path}>
                  {bed.track.fileName}
                </span>
                <div className="bed-bar__gain">
                  <Slider label={t("arr.bedVolume")} min={-30} max={6} value={bed.gainDb} valueText={`${bed.gainDb} dB`} onChange={props.onBedGain} />
                  <output className="tnum">{bed.gainDb > 0 ? "+" : ""}{bed.gainDb} dB</output>
                </div>
                <Tooltip content={t("arr.bedRemove")}>
                  <Button variant="ghost" size="sm" icon={<Trash2 size={13} />} aria-label={t("arr.bedRemove")} onClick={props.onRemoveBed} />
                </Tooltip>
              </>
            ) : (
              <>
                <span className="bed-bar__hint">{t("arr.bedHint")}</span>
                <Button variant="secondary" size="sm" onClick={props.onAddBed}>
                  {t("arr.bedChoose")}
                </Button>
              </>
            )}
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
                  <span className="transition-bar__name">{nameOf(current.fromTrackId)}</span>
                  <ChevronRight size={13} className="transition-bar__arrow" />
                  <span className="dot" style={{ background: trackColor(tracksById.get(current.toTrackId)?.colorIndex ?? 0) }} />
                  <span className="transition-bar__name">{nameOf(current.toTrackId)}</span>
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
            onMoveItem={props.onMoveItem}
            onRemoveItem={props.onRemoveItem}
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

/** The timeline help, shown on hover of the "?" button. */
function HelpList({ title, text }: { title: string; text: string }) {
  return (
    <div className="help-list">
      <strong>{title}</strong>
      <ul>
        {text.split(" · ").map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}
