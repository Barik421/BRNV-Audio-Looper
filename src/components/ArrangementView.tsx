import { ChevronLeft, ChevronRight, Expand, Headphones, Lightbulb, Minimize, Minus, MoveHorizontal, Pause, Pencil, Play, Plus, Scissors, Square, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type MutableRefObject, type PointerEvent } from "react";
import { useI18n } from "../i18n";
import { trackColor, withAlpha } from "../lib/colors";
import { formatDuration, formatLongDuration, parseDurationInput } from "../lib/format";
import { editedToFile, trackDuration } from "../lib/arrangement";
import { addLane, clipEnd, clipsInOrder, deleteClip, deleteLane, effectiveFades, moveClip, overlaps as findOverlaps, reorderClips, rippleMove, rippleSet, setClipFade, snapTime, splitClip, trimClip, type Clip, type Overlap, type Timeline } from "../lib/timeline";
import type { ReadyTrack } from "../lib/types";
import type { MixPlayerState } from "../state/useMixPlayer";
import type { PlayerState } from "../state/usePlayer";
import { Minimap } from "./Minimap";
import { SequenceList } from "./SequenceList";
import { Button, InfoTip, Spinner, Tooltip } from "./ui";
import "./ArrangementView.css";

const RULER_H = 24;
const LANE_GAP = 6;
const PAD_Y = 8;
const ADD_ROW = 28; // space under the lanes for the "add lane" button
const FADE_HANDLE = 7; // px half-size of fade handles
const MAX_FADE = 60;
const MAX_PPS = 40; // pixels per second at full zoom
const TICK_STEPS = [5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600];
const LEFT = 8; // timeline left padding, px
const EDGE_PX = 6; // grab distance for clip edges
const SNAP_PX = 5;
const MIN_TOTAL = 60;
const END_PX = 6; // grab distance of the mix-end handle
const MAX_TOTAL = 600 * 60;

export type Range = { from: number; to: number };
export type DropTarget = { kind: "lane"; lane: number; time: number } | null;

interface Props {
  timeline: Timeline;
  totalDuration: number;
  crossfade: number;
  tracksById: Map<string, ReadyTrack>;
  selectedTrackId: string | null;
  player: PlayerState;
  mix: MixPlayerState;
  range: Range | null;
  analyzing: boolean;
  hasTracks: boolean;
  /** The clips were changed by hand (no longer the generated mix). */
  edited: boolean;
  modeLabel: string;
  /** A finished edit (one undo step). */
  onChange: (tl: Timeline) => void;
  onReset: () => void;
  selectedClip: string | null;
  onSelectClip: (id: string | null) => void;
  onPreviewOverlap: (ov: Overlap) => void;
  onStop: () => void;
  onPlayPause: () => void;
  onSeek: (t: number) => void;
  /** Playhead dragging on the ruler. */
  onScrub: (phase: "start" | "move" | "end", t: number) => void;
  onRange: (r: Range | null) => void;
  onDeleteRange: () => void;
  onTotalChange: (seconds: number) => void;
  fadeIn: number;
  fadeOut: number;
  onFadeChange: (fade: { fadeIn?: number; fadeOut?: number }) => void;
  maximized: boolean;
  onToggleMaximize: () => void;
  onEditTrack: (trackId: string) => void;
  /** A library track being dragged over the window (for the drop preview). */
  libDrag: { trackId: string; clientX: number; clientY: number } | null;
  /** Lets the app turn a drop point into a lane and time. */
  dropTargetRef: MutableRefObject<((clientX: number, clientY: number) => DropTarget) | null>;
}

type Hit =
  | { kind: "ruler" }
  | { kind: "masterFade"; which: "in" | "out" }
  | { kind: "clipFade"; id: string; which: "in" | "out" }
  | { kind: "trim"; id: string; edge: "start" | "end" }
  | { kind: "clip"; id: string; overlap: number | null }
  | { kind: "lane"; lane: number; overlap: number | null }
  | { kind: "end" }
  | { kind: "below" };

type Drag =
  | { kind: "scrub" }
  | { kind: "select"; anchor: number; startX: number; moved: boolean }
  | { kind: "move"; id: string; grab: number; startX: number; startY: number; moved: boolean; base: Timeline; single: boolean }
  | { kind: "trim"; id: string; edge: "start" | "end"; base: Timeline }
  | { kind: "clipFade"; id: string; which: "in" | "out"; base: Timeline }
  | { kind: "masterFade"; which: "in" | "out" }
  | { kind: "end"; value: number };

type Menu = { x: number; y: number; time: number; lane: number | null; clip: string | null };

export function ArrangementView(props: Props) {
  const { timeline, totalDuration, tracksById, selectedTrackId, player, mix, range, analyzing, hasTracks, onSeek, onRange, selectedClip } = props;
  const { t } = useI18n();
  const { fadeIn, fadeOut } = props;
  const scrollRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [viewW, setViewW] = useState(0);
  const [scrollLeft, setScrollLeft] = useState(0);
  const [zoom, setZoom] = useState(1); // 1 = fit
  const pendingScroll = useRef<number | null>(null);
  // When the user last moved the view (minimap, wheel); auto-follow waits.
  const manualAt = useRef(0);
  const [hover, setHover] = useState<Hit | null>(null);
  const [hoverTitle, setHoverTitle] = useState("");
  const [selectedO, setSelectedO] = useState(0);
  const drag = useRef<Drag | null>(null);
  // While a clip is dragged the change is only drawn; it is applied on release.
  const [dragTl, setDragTlState] = useState<Timeline | null>(null);
  // The latest drag result, readable on release even before React re-renders.
  const dragTlRef = useRef<Timeline | null>(null);
  const setDragTl = (v: Timeline | null) => {
    dragTlRef.current = v;
    setDragTlState(v);
  };
  const [label, setLabel] = useState<{ x: number; text: string } | null>(null);
  // The mix end while its handle is dragged (applied on release).
  const [dragEnd, setDragEnd] = useState<number | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);

  const tl = dragTl ?? timeline;
  const lanes = tl.lanes;
  // Bigger lanes when the arrangement fills the window; slimmer with many lanes.
  const LANE_H = props.maximized ? (lanes <= 3 ? 92 : 64) : lanes <= 2 ? 52 : 42;
  const laneY = (l: number) => RULER_H + PAD_Y + l * (LANE_H + LANE_GAP);
  const LANES_BOTTOM = laneY(lanes) - LANE_GAP;
  const CANVAS_H = LANES_BOTTOM + ADD_ROW;

  const fades = useMemo(() => effectiveFades(tl), [tl]);
  const ovs = useMemo(() => findOverlaps(tl).filter((o) => o.start < totalDuration), [tl, totalDuration]);
  const clipById = useMemo(() => new Map(tl.clips.map((c) => [c.id, c])), [tl]);
  const ordered = useMemo(() => clipsInOrder(timeline, totalDuration), [timeline, totalDuration]);
  const nameOf = (trackId: string) => tracksById.get(trackId)?.fileName ?? "";
  /** A lane takes the color of the first track placed on it. */
  const laneColor = (l: number) => {
    const first = (lane: number) => {
      const c = timeline.clips.find((c) => c.lane === lane);
      const tr = c && tracksById.get(c.trackId);
      return tr ? trackColor(tr.colorIndex) : null;
    };
    // An empty lane gets its own color, one no other lane is showing yet.
    const colors = Array.from({ length: timeline.lanes }, (_, i) => first(i));
    const used = new Set(colors.filter(Boolean));
    for (let i = 0; i <= l; i++) {
      if (colors[i]) continue;
      let pick = trackColor(i);
      for (let k = 0; k < 16; k++)
        if (!used.has(trackColor(i + k))) {
          pick = trackColor(i + k);
          break;
        }
      colors[i] = pick;
      used.add(pick);
    }
    return colors[l]!;
  };

  const fitPps = viewW > 0 && totalDuration > 0 ? (viewW - LEFT * 2) / totalDuration : 1;
  const maxZoom = Math.max(1, MAX_PPS / fitPps);
  const pps = Math.min(MAX_PPS, fitPps * zoom);
  const contentW = Math.max(viewW, Math.ceil(totalDuration * pps) + LEFT * 2);
  const zoomed = zoom > 1.001;

  useEffect(() => {
    setSelectedO((s) => (ovs.length === 0 ? 0 : Math.min(s, ovs.length - 1)));
  }, [ovs.length]);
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

  // Close the context menu on any outside press or Escape.
  useEffect(() => {
    if (!menu) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== "Escape") return;
      if (e.target instanceof Element && e.target.closest(".ctx-menu")) return;
      setMenu(null);
    };
    window.addEventListener("pointerdown", close, true);
    window.addEventListener("keydown", close, true);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", close, true);
      window.removeEventListener("keydown", close, true);
      window.removeEventListener("blur", close);
    };
  }, [menu]);

  const playingTransition = player.target?.kind === "transition" ? player.target : null;
  const transitionHead = playingTransition && player.status === "playing" ? playingTransition.timelineStart + player.position : null;
  const playhead = transitionHead ?? mix.position;

  const timeAtLocal = (x: number) => Math.max(0, Math.min(totalDuration, (x - LEFT + scrollLeft) / pps));
  const laneAtY = (y: number) => Math.max(0, Math.min(lanes - 1, Math.floor((y - RULER_H - PAD_Y + LANE_GAP / 2) / (LANE_H + LANE_GAP))));
  // Gentle: a few pixels, never more than 2 s, so overlaps can still be set freely.
  const snapTol = Math.min(SNAP_PX / pps, 2);

  /** Where a dragged library track or dropped file would land. */
  const dropTarget = (clientX: number, clientY: number): DropTarget => {
    const c = canvasRef.current;
    if (!c) return null;
    const r = c.getBoundingClientRect();
    const x = clientX - r.left;
    const y = clientY - r.top;
    if (x < 0 || x > r.width || y < RULER_H || y > CANVAS_H) return null;
    if (y > LANES_BOTTOM + 4) return null;
    return { kind: "lane", lane: laneAtY(y), time: snapTime(timeAtLocal(x), timeline, snapTol, undefined, [playhead]) };
  };
  props.dropTargetRef.current = dropTarget;
  const libDrop = useMemo(() => {
    if (!props.libDrag) return null;
    const d = dropTarget(props.libDrag.clientX, props.libDrag.clientY);
    const tr = tracksById.get(props.libDrag.trackId);
    return d?.kind === "lane" && tr ? { ...d, duration: trackDuration(tr), track: tr } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.libDrag, scrollLeft, pps, lanes, LANE_H, timeline]);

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
  // Buttons, keys and "fit" glide to the new zoom instead of jumping.
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const zoomAnim = useRef(0);
  const animateZoom = useCallback(
    (target: number, anchorT: number, anchorX: number) => {
      cancelAnimationFrame(zoomAnim.current);
      const from = zoomRef.current;
      const to = Math.min(maxZoom, Math.max(1, target));
      const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      if (reduce || Math.abs(Math.log(to / from)) < 0.01) {
        zoomTo(to, anchorT, anchorX);
        return;
      }
      const start = performance.now();
      const step = (now: number) => {
        const u = Math.min(1, (now - start) / 220);
        const e = 1 - Math.pow(1 - u, 3);
        zoomTo(from * Math.pow(to / from, e), anchorT, anchorX);
        if (u < 1) zoomAnim.current = requestAnimationFrame(step);
      };
      zoomAnim.current = requestAnimationFrame(step);
    },
    [maxZoom, zoomTo],
  );
  useEffect(() => () => cancelAnimationFrame(zoomAnim.current), []);
  /** Buttons and keys zoom around the playhead (kept in place, or centred if off-screen). */
  const zoomAtPlayhead = useCallback(
    (factor: number) => {
      const x = LEFT + playhead * pps - scrollLeft;
      animateZoom(zoom * factor, playhead, x >= 0 && x <= viewW ? x : viewW / 2);
    },
    [playhead, pps, scrollLeft, viewW, zoom, animateZoom],
  );
  const zoomFit = useCallback(() => {
    animateZoom(1, Math.max(0, (scrollLeft + viewW / 2 - LEFT) / pps), viewW / 2);
  }, [animateZoom, scrollLeft, viewW, pps]);

  // Wheel / touchpad: native non-passive listener so we can preventDefault.
  const wheelRef = useRef<(e: WheelEvent) => void>(() => {});
  wheelRef.current = (e: WheelEvent) => {
    const el = scrollRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const horizontal = e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY);
    e.preventDefault();
    if (!horizontal) {
      // Like a map: the wheel, a two-finger scroll or a pinch (ctrl + wheel)
      // zooms in and out around the point under the cursor.
      const ax = e.clientX - rect.left;
      const at = (el.scrollLeft + ax - LEFT) / pps;
      const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : e.ctrlKey ? 0.01 : 0.002));
      manualAt.current = performance.now();
      zoomTo(zoom * factor, at, ax);
    } else {
      // Horizontal swipe, or Shift + wheel, moves along the timeline.
      manualAt.current = performance.now();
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
      if (e.defaultPrevented || !hasTracks || e.altKey || (el instanceof Element && el.closest("input, textarea, select, dialog"))) return;
      if (e.code === "Equal" || e.code === "NumpadAdd") zoomAtPlayhead(2);
      else if (e.code === "Minus" || e.code === "NumpadSubtract") zoomAtPlayhead(0.5);
      else if (e.code === "Backslash" || (e.code === "Digit0" && e.ctrlKey)) zoomFit();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hasTracks, zoomAtPlayhead, zoomFit]);

  // Follow the playhead while the mix plays (only matters when zoomed in): turn
  // the page when it runs off the right edge. If you moved the view somewhere
  // else (minimap, wheel), it stays there instead of jumping back.
  // Only when playback itself carries the playhead across the edge — never
  // while (or right after) you move the view yourself, so it doesn't snap.
  const prevFollow = useRef(mix.position);
  useEffect(() => {
    const prev = prevFollow.current;
    prevFollow.current = mix.position;
    if (!mix.playing || !zoomed || performance.now() - manualAt.current < 1500) return;
    const edge = scrollLeft + viewW - 48;
    const x = LEFT + mix.position * pps;
    if (LEFT + prev * pps <= edge && x > edge && mix.position > prev) setScroll(x - viewW / 3);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mix.position]);
  // A jump of the playhead (seek from the list, Home, I/O…) brings it into view.
  const lastPos = useRef(mix.position);
  useEffect(() => {
    const jumped = Math.abs(mix.position - lastPos.current) > 1.5;
    lastPos.current = mix.position;
    if (!jumped || !zoomed) return;
    const x = LEFT + mix.position * pps;
    if (x < scrollLeft || x > scrollLeft + viewW) setScroll(x - viewW / 3);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mix.position]);

  const hoverClip = hover && "id" in hover ? hover.id : null;
  const activeOverlap = hover && (hover.kind === "clip" || hover.kind === "lane") ? hover.overlap : null;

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
    const rulerBg = ctx.createLinearGradient(0, 0, 0, RULER_H);
    rulerBg.addColorStop(0, "rgba(27,38,53,0.9)");
    rulerBg.addColorStop(1, "rgba(20,28,41,0.6)");
    ctx.fillStyle = rulerBg;
    ctx.fillRect(0, 0, viewW, RULER_H);
    ctx.fillStyle = "rgba(53,68,90,0.6)";
    ctx.fillRect(0, RULER_H - 1, viewW, 1);
    // Lanes: soft rounded beds; empty space in them is silence.
    for (let l = 0; l < lanes; l++) {
      ctx.fillStyle = l % 2 ? "rgba(242,245,250,0.028)" : "rgba(242,245,250,0.018)";
      roundRect(ctx, 0, laneY(l), viewW, LANE_H, 4);
      ctx.fill();
    }
    for (let s = Math.max(0, Math.floor(t0 / step) * step); s <= Math.min(t1, totalDuration); s += step) {
      const x = Math.round(X(s)) + 0.5;
      ctx.fillStyle = "rgba(155,170,188,0.55)";
      ctx.beginPath();
      ctx.arc(x, RULER_H - 5, 1.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = "rgba(53,68,90,0.22)";
      ctx.fillRect(x - 0.5, RULER_H, 1, LANES_BOTTOM - RULER_H);
      ctx.fillStyle = "#7A899C";
      ctx.fillText(formatDuration(s), x + 5, RULER_H / 2 - 2);
      for (let k = 1; k < 4; k++) {
        if (s + (step * k) / 4 > totalDuration) break;
        ctx.fillStyle = "rgba(122,137,156,0.35)";
        ctx.beginPath();
        ctx.arc(Math.round(X(s + (step * k) / 4)) + 0.5, RULER_H - 5, 1, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    if (range) {
      const xs = X(range.from);
      const xe = X(range.to);
      ctx.fillStyle = "rgba(75,157,255,0.09)";
      ctx.fillRect(xs, RULER_H, xe - xs, LANES_BOTTOM - RULER_H);
      ctx.fillStyle = "rgba(75,157,255,0.45)";
      roundRect(ctx, xs, 3, xe - xs, RULER_H - 8, 3);
      ctx.fill();
      ctx.fillStyle = "rgba(112,184,255,0.8)";
      ctx.fillRect(Math.round(xs), RULER_H, 1.5, LANES_BOTTOM - RULER_H);
      ctx.fillRect(Math.round(xe) - 1, RULER_H, 1.5, LANES_BOTTOM - RULER_H);
    }

    // Clips
    for (const c of tl.clips) {
      if (clipEnd(c) < t0 || c.start > t1 || c.start >= totalDuration) continue;
      const track = tracksById.get(c.trackId);
      if (!track) continue;
      const color = trackColor(track.colorIndex);
      const x = X(c.start);
      const w = (Math.min(clipEnd(c), totalDuration) - c.start) * pps;
      const y = laneY(c.lane);
      const emph = selectedTrackId === null || selectedTrackId === c.trackId;
      const isSel = selectedClip === c.id;
      const f = fades.get(c.id) ?? { fadeIn: 0, fadeOut: 0 };
      const hov = hoverClip === c.id;
      const R = 4;
      ctx.globalAlpha = emph ? 1 : 0.35;
      // Selected clips float on a soft colored glow.
      if (isSel) {
        ctx.save();
        ctx.shadowColor = withAlpha(color, 0.7);
        ctx.shadowBlur = 14;
        ctx.fillStyle = withAlpha(color, 0.3);
        roundRect(ctx, x, y, w, LANE_H, R);
        ctx.fill();
        ctx.restore();
      }
      const body = ctx.createLinearGradient(0, y, 0, y + LANE_H);
      const k = isSel ? 1.5 : hov || selectedTrackId === c.trackId ? 1.25 : 1;
      body.addColorStop(0, withAlpha(color, 0.3 * k));
      body.addColorStop(1, withAlpha(color, 0.1 * k));
      ctx.fillStyle = body;
      roundRect(ctx, x, y, w, LANE_H, R);
      ctx.fill();
      // Header band with the track name.
      const HEAD = LANE_H >= 40 ? 15 : 0;
      if (HEAD && w > 6) {
        ctx.save();
        roundRect(ctx, x, y, w, LANE_H, R);
        ctx.clip();
        ctx.fillStyle = withAlpha(color, isSel ? 0.55 : 0.32);
        ctx.fillRect(x, y, w, HEAD);
        ctx.restore();
      }
      ctx.strokeStyle = isSel ? withAlpha(color, 1) : withAlpha(color, hov ? 0.75 : 0.32);
      ctx.lineWidth = isSel ? 1.5 : 1;
      roundRect(ctx, x + 0.5, y + 0.5, w - 1, LANE_H - 1, R);
      ctx.stroke();
      ctx.lineWidth = 1;

      // Waveform (the edited track, from the clip's in-point), shaped by the fades:
      // mirrored rounded bars, like a music player.
      const peaks = track.peaks;
      const fileDur = track.info.duration;
      const mid = y + HEAD + (LANE_H - HEAD) / 2;
      const amp = (LANE_H - HEAD - 8) / 2;
      const wave = ctx.createLinearGradient(0, mid - amp, 0, mid + amp);
      wave.addColorStop(0, withAlpha(color, 0.95));
      wave.addColorStop(0.5, withAlpha(color, 0.75));
      wave.addColorStop(1, withAlpha(color, 0.95));
      ctx.fillStyle = wave;
      const px0 = Math.max(Math.floor(x + 2), 0);
      const px1 = Math.min(Math.ceil(x + w - 2), viewW);
      ctx.beginPath();
      for (let px = px0; px < px1; px += 3) {
        const u = (px - x) / pps;
        let g = 1;
        if (f.fadeIn > 0 && u < f.fadeIn) g *= Math.sin((u / f.fadeIn) * (Math.PI / 2));
        const tail = c.duration - u;
        if (f.fadeOut > 0 && tail < f.fadeOut) g *= Math.sin((Math.max(0, tail) / f.fadeOut) * (Math.PI / 2));
        let p = 0.08;
        if (peaks && peaks.length && fileDur > 0) {
          const fa = editedToFile(track.keep, fileDur, c.srcIn + u);
          const fb = editedToFile(track.keep, fileDur, c.srcIn + u + 3 / pps);
          const a = Math.floor((fa / fileDur) * peaks.length);
          const b = Math.max(a + 1, Math.floor((fb / fileDur) * peaks.length));
          p = 0;
          for (let k = Math.max(0, a); k < Math.min(b, peaks.length); k++) p = Math.max(p, peaks[k]);
        }
        const h = Math.max(2, p * g * amp * 2);
        ctx.roundRect(px, mid - h / 2, 2, h, 1);
      }
      ctx.fill();
      // Fade curves and their handles (on the selected or hovered clip).
      if (isSel || hoverClip === c.id) {
        ctx.strokeStyle = "rgba(242,245,250,0.8)";
        ctx.lineWidth = 1.5;
        ctx.lineCap = "round";
        const curve = (from: number, len: number, rising: boolean) => {
          if (len <= 0) return;
          ctx.beginPath();
          for (let k = 0; k <= 16; k++) {
            const u = k / 16;
            const g = rising ? Math.sin((u * Math.PI) / 2) : Math.cos((u * Math.PI) / 2);
            const px = X(from + len * u);
            const py = y + LANE_H - 2 - g * (LANE_H - 6);
            if (k === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
          }
          ctx.stroke();
        };
        curve(c.start, f.fadeIn, true);
        curve(clipEnd(c) - f.fadeOut, f.fadeOut, false);
        // Round grab dots at the fade ends.
        ctx.fillStyle = "#F2F5FA";
        for (const fx of [x + Math.max(10, f.fadeIn * pps), x + w - Math.max(10, f.fadeOut * pps)]) {
          ctx.beginPath();
          ctx.arc(fx, y + 5, 3, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.lineWidth = 1;
        ctx.lineCap = "butt";
      }
      if (w > 40) {
        const lx = Math.max(x + 8, 8);
        const maxW = Math.min(x + w - lx - 8, 260);
        if (maxW > 24) {
          ctx.fillStyle = emph ? "#F2F5FA" : "#9BAABC";
          ctx.font = "600 10.5px 'Inter Variable', 'Segoe UI', sans-serif";
          ctx.fillText(ellipsize(ctx, track.fileName.replace(/\.[^.]+$/, ""), maxW), lx, y + (HEAD ? HEAD / 2 + 0.5 : 10));
          ctx.font = font;
        }
      }
      ctx.globalAlpha = 1;
    }

    // Overlaps crossfade automatically; the one you point at or pick is highlighted.
    for (const o of ovs) {
      if (o.end < t0 || o.start > t1) continue;
      const a = clipById.get(o.fromClip);
      const b = clipById.get(o.toClip);
      if (!a || !b) continue;
      const top = laneY(Math.min(a.lane, b.lane));
      const bottom = laneY(Math.max(a.lane, b.lane)) + LANE_H;
      const xs = X(o.start);
      const xe = X(Math.min(o.end, totalDuration));
      const active = o.index === selectedO || o.index === activeOverlap || playingTransition?.index === o.index;
      ctx.fillStyle = active ? "rgba(112,184,255,0.16)" : "rgba(242,245,250,0.05)";
      ctx.fillRect(xs, top, Math.max(1, xe - xs), bottom - top);
      ctx.fillStyle = active ? "#70B8FF" : "rgba(155,170,188,0.4)";
      ctx.fillRect(Math.round(xs), top - 3, active ? 2 : 1, bottom - top + 6);
      ctx.fillRect(Math.round(xe) - (active ? 1 : 0), top - 3, active ? 2 : 1, bottom - top + 6);
    }

    // Where a track dragged from the library would land.
    if (libDrop) {
      const x = X(libDrop.time);
      const w = libDrop.duration * pps;
      const y = laneY(libDrop.lane);
      const lc = trackColor(libDrop.track.colorIndex);
      ctx.fillStyle = withAlpha(lc, 0.22);
      roundRect(ctx, x, y, w, LANE_H, 4);
      ctx.fill();
      ctx.strokeStyle = withAlpha(lc, 0.9);
      ctx.lineWidth = 1.5;
      ctx.setLineDash([6, 5]);
      roundRect(ctx, x + 0.75, y + 0.75, w - 1.5, LANE_H - 1.5, 4);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineWidth = 1;
      ctx.fillStyle = "#F2F5FA";
      ctx.font = "600 10.5px 'Inter Variable', 'Segoe UI', sans-serif";
      if (w > 60) ctx.fillText(ellipsize(ctx, "+ " + libDrop.track.fileName.replace(/\.[^.]+$/, ""), Math.min(w - 16, 260)), x + 8, y + LANE_H / 2);
      ctx.font = font;
    }

    // Master fades: shaded area + curve + draggable handle on the top edge.
    const fadeTop = RULER_H + PAD_Y;
    const fadeH = LANES_BOTTOM - fadeTop;
    const drawFade = (from: number, to: number, rising: boolean) => {
      const xa = X(from);
      const xb = X(to);
      if (xb < 0 || xa > viewW) return;
      const pt = (k: number) => {
        const u = k / 24;
        const g = rising ? Math.sin((u * Math.PI) / 2) : Math.cos((u * Math.PI) / 2);
        return [xa + (xb - xa) * u, fadeTop + fadeH - g * fadeH] as const;
      };
      ctx.fillStyle = "rgba(12,16,24,0.4)";
      ctx.beginPath();
      ctx.moveTo(xa, fadeTop);
      for (let k = 0; k <= 24; k++) ctx.lineTo(...pt(k));
      ctx.lineTo(xb, fadeTop);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = "#E3A857";
      ctx.lineWidth = 2;
      ctx.lineCap = "round";
      ctx.beginPath();
      for (let k = 0; k <= 24; k++) {
        const [px, py] = pt(k);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
      ctx.lineWidth = 1;
      ctx.lineCap = "butt";
    };
    if (fadeIn > 0) drawFade(0, fadeIn, true);
    if (fadeOut > 0) drawFade(totalDuration - fadeOut, totalDuration, false);
    const handle = (x: number) => {
      if (x < -FADE_HANDLE || x > viewW + FADE_HANDLE) return;
      ctx.save();
      ctx.shadowColor = "rgba(227,168,87,0.6)";
      ctx.shadowBlur = 8;
      ctx.fillStyle = "#E3A857";
      ctx.beginPath();
      ctx.arc(x, fadeTop, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      ctx.strokeStyle = "#0C1018";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, fadeTop, 5.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.lineWidth = 1;
    };
    handle(X(fadeIn));
    handle(X(totalDuration - fadeOut));

    const endT = dragEnd ?? totalDuration;
    const xEnd = X(endT);
    const endActive = dragEnd !== null || hover?.kind === "end";
    if (xEnd <= viewW) {
      ctx.fillStyle = "rgba(12,16,24,0.45)";
      ctx.fillRect(Math.round(xEnd), RULER_H, viewW - xEnd, LANES_BOTTOM - RULER_H);
      ctx.strokeStyle = endActive ? "#E3A857" : "rgba(242,245,250,0.45)";
      if (!endActive) ctx.setLineDash([3, 4]);
      ctx.lineWidth = endActive ? 2 : 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(xEnd) + 0.5, RULER_H);
      ctx.lineTo(Math.round(xEnd) + 0.5, LANES_BOTTOM);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.lineWidth = 1;
      // Grip in the ruler: drag it to make the mix shorter or longer.
      ctx.fillStyle = endActive ? "#E3A857" : "rgba(242,245,250,0.7)";
      ctx.beginPath();
      ctx.roundRect(Math.round(xEnd) - 3, 4, 7, RULER_H - 8, 2);
      ctx.fill();
    }

    // Playhead: a glowing line with a round pin in the ruler.
    const x = X(playhead);
    if (x >= -8 && x <= viewW + 8) {
      ctx.save();
      ctx.shadowColor = "rgba(112,184,255,0.9)";
      ctx.shadowBlur = 8;
      ctx.fillStyle = "#F2F5FA";
      ctx.fillRect(x - 0.75, RULER_H / 2, 1.5, LANES_BOTTOM - RULER_H / 2);
      ctx.beginPath();
      ctx.arc(x, RULER_H / 2 - 1, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      ctx.fillStyle = "#4B9DFF";
      ctx.beginPath();
      ctx.arc(x, RULER_H / 2 - 1, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tl, fades, ovs, totalDuration, pps, scrollLeft, viewW, tracksById, selectedTrackId, selectedClip, selectedO, hoverClip, activeOverlap, playhead, playingTransition, range, fadeIn, fadeOut, LANE_H, CANVAS_H, libDrop, dragEnd, hover]);

  // ---------- hit testing ----------
  const overlapAt = (s: number, lane: number | null): number | null => {
    for (const o of ovs) {
      if (s < o.start || s > o.end) continue;
      if (lane === null) return o.index;
      const a = clipById.get(o.fromClip);
      const b = clipById.get(o.toClip);
      if (a && b && lane >= Math.min(a.lane, b.lane) && lane <= Math.max(a.lane, b.lane)) return o.index;
    }
    return null;
  };
  /** The end of the mix can be dragged anywhere along its line, unless a clip edge or fade is right there. */
  const hitAt = (x: number, y: number): Hit => {
    const h = hitAtInner(x, y);
    const xEnd = LEFT + totalDuration * pps - scrollLeft;
    if (Math.abs(x - xEnd) <= END_PX && y <= LANES_BOTTOM && (h.kind === "ruler" || h.kind === "lane" || h.kind === "clip")) return { kind: "end" };
    return h;
  };
  const hitAtInner = (x: number, y: number): Hit => {
    const s = timeAtLocal(x);
    const top = RULER_H + PAD_Y;
    if (Math.abs(y - top) <= FADE_HANDLE + 3) {
      if (Math.abs(x - (LEFT + fadeIn * pps - scrollLeft)) <= FADE_HANDLE + 2) return { kind: "masterFade", which: "in" };
      if (Math.abs(x - (LEFT + (totalDuration - fadeOut) * pps - scrollLeft)) <= FADE_HANDLE + 2) return { kind: "masterFade", which: "out" };
    }
    if (y <= RULER_H) return { kind: "ruler" };
    if (y > LANES_BOTTOM) return { kind: "below" };
    const lane = laneAtY(y);
    const ly = laneY(lane);
    const inLane = y >= ly && y <= ly + LANE_H;
    if (inLane) {
      // Topmost clip under the pointer (later clips are drawn on top).
      const under = tl.clips.filter((c) => c.lane === lane && c.start - EDGE_PX / pps <= s && s <= clipEnd(c) + EDGE_PX / pps);
      for (let k = under.length - 1; k >= 0; k--) {
        const c = under[k];
        const xs = LEFT + c.start * pps - scrollLeft;
        const xe = LEFT + clipEnd(c) * pps - scrollLeft;
        const f = fades.get(c.id)!;
        if (xe - xs > 24) {
          // Fades: grab the fade line, or the top corner of the clip to pull a new one in.
          const fin = f.fadeIn * pps;
          const fout = f.fadeOut * pps;
          const curveY = (u: number) => ly + LANE_H - 2 - Math.sin(Math.max(0, Math.min(1, u)) * (Math.PI / 2)) * (LANE_H - 6);
          const top = y - ly <= 12;
          if ((top && x - xs > EDGE_PX && x - xs <= Math.max(16, fin) + 4) || (fin > 6 && x >= xs && x <= xs + fin && Math.abs(y - curveY((x - xs) / fin)) <= 6))
            return { kind: "clipFade", id: c.id, which: "in" };
          if ((top && xe - x > EDGE_PX && xe - x <= Math.max(16, fout) + 4) || (fout > 6 && x <= xe && x >= xe - fout && Math.abs(y - curveY((xe - x) / fout)) <= 6))
            return { kind: "clipFade", id: c.id, which: "out" };
        }
        if (xe - xs > 3 * EDGE_PX) {
          if (Math.abs(x - xs) <= EDGE_PX) return { kind: "trim", id: c.id, edge: "start" };
          if (Math.abs(x - xe) <= EDGE_PX) return { kind: "trim", id: c.id, edge: "end" };
        }
        if (s >= c.start && s <= clipEnd(c)) return { kind: "clip", id: c.id, overlap: overlapAt(s, lane) };
      }
    }
    return { kind: "lane", lane, overlap: inLane ? null : overlapAt(s, null) };
  };
  const localPoint = (e: { clientX: number; clientY: number }) => {
    const r = canvasRef.current!.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const describe = (h: Hit, s: number): string => {
    switch (h.kind) {
      case "ruler":
        return t("arr.hoverRuler", { time: formatDuration(s) });
      case "masterFade":
        return t(h.which === "in" ? "arr.fadeInHandle" : "arr.fadeOutHandle");
      case "clipFade":
        return t("arr.clipFadeHandle");
      case "trim":
        return t("arr.trimHandle");
      case "end":
        return t("arr.endHandle");
      case "clip": {
        const c = clipById.get(h.id)!;
        return t("arr.hoverClip", { name: nameOf(c.trackId), start: formatDuration(c.start), end: formatDuration(Math.min(clipEnd(c), totalDuration)) });
      }
      default:
        return t("arr.hoverEmpty");
    }
  };

  // ---------- interaction ----------
  const onPointerDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0) return;
    const { x, y } = localPoint(e);
    const s = timeAtLocal(x);
    const h = hitAt(x, y);
    const capture = () => e.currentTarget.setPointerCapture(e.pointerId);
    // Shift + drag selects a part of the mix even over clips.
    if (e.shiftKey && (h.kind === "clip" || h.kind === "trim" || h.kind === "clipFade" || h.kind === "lane")) {
      capture();
      drag.current = { kind: "select", anchor: s, startX: e.clientX, moved: false };
      return;
    }
    switch (h.kind) {
      case "masterFade":
        capture();
        drag.current = { kind: "masterFade", which: h.which };
        return;
      case "end":
        capture();
        drag.current = { kind: "end", value: totalDuration };
        setDragEnd(totalDuration);
        return;
      case "ruler":
        capture();
        drag.current = { kind: "scrub" };
        props.onScrub("start", s);
        return;
      case "below":
        return;
      case "clipFade":
        capture();
        props.onSelectClip(h.id);
        drag.current = { kind: "clipFade", id: h.id, which: h.which, base: timeline };
        return;
      case "trim":
        capture();
        props.onSelectClip(h.id);
        drag.current = { kind: "trim", id: h.id, edge: h.edge, base: timeline };
        return;
      case "clip": {
        capture();
        const c = clipById.get(h.id)!;
        drag.current = { kind: "move", id: h.id, grab: s - c.start, startX: e.clientX, startY: e.clientY, moved: false, base: timeline, single: e.altKey };
        if (h.overlap !== null) setSelectedO(h.overlap);
        return;
      }
      case "lane":
        capture();
        if (h.overlap !== null) setSelectedO(h.overlap);
        drag.current = { kind: "select", anchor: s, startX: e.clientX, moved: false };
        return;
    }
  };

  const onPointerMove = (e: PointerEvent<HTMLCanvasElement>) => {
    const { x, y } = localPoint(e);
    const s = timeAtLocal(x);
    const d = drag.current;
    if (!d) {
      const h = hitAt(x, y);
      setHover(h);
      setHoverTitle(describe(h, s));
      return;
    }
    switch (d.kind) {
      case "scrub":
        props.onScrub("move", s);
        return;
      case "select":
        if (Math.abs(e.clientX - d.startX) > 4) d.moved = true;
        if (d.moved) {
          props.onSelectClip(null);
          onRange({ from: snapTenth(Math.min(d.anchor, s)), to: snapTenth(Math.max(d.anchor, s)) });
        }
        return;
      case "masterFade": {
        const v = Math.round(Math.max(0, Math.min(MAX_FADE, d.which === "in" ? s : totalDuration - s, totalDuration / 2)));
        if (d.which === "in" && v !== fadeIn) props.onFadeChange({ fadeIn: v });
        if (d.which === "out" && v !== fadeOut) props.onFadeChange({ fadeOut: v });
        setLabel({ x, text: t(d.which === "in" ? "arr.fadeInDrag" : "arr.fadeOutDrag", { n: v }) });
        return;
      }
      case "end": {
        // Not clamped to the current end: the mix can also be made longer.
        const raw = Math.max(MIN_TOTAL, Math.min(MAX_TOTAL, (x - LEFT + scrollLeft) / pps));
        const snapped = snapTime(raw, timeline, snapTol, undefined, [playhead]);
        const v = snapped !== raw ? Math.round(snapped * 10) / 10 : Math.round(raw);
        d.value = Math.max(MIN_TOTAL, v);
        setDragEnd(d.value);
        setLabel({ x, text: formatDuration(d.value) });
        return;
      }
      case "clipFade": {
        const c = d.base.clips.find((k) => k.id === d.id);
        if (!c) return;
        const v = Math.round(Math.max(0, d.which === "in" ? s - c.start : clipEnd(c) - s) * 10) / 10;
        const next = setClipFade(d.base, d.id, d.which, v);
        setDragTl(next);
        const nc = next.clips.find((k) => k.id === d.id)!;
        setLabel({ x, text: t(d.which === "in" ? "arr.fadeInDrag" : "arr.fadeOutDrag", { n: d.which === "in" ? nc.fadeIn : nc.fadeOut }) });
        return;
      }
      case "trim": {
        const c = d.base.clips.find((k) => k.id === d.id);
        const tr = c && tracksById.get(c.trackId);
        if (!c || !tr) return;
        const st = snapTime(s, d.base, snapTol, d.id, [playhead]);
        let next = trimClip(d.base, d.id, d.edge, st, trackDuration(tr));
        // Pulling the start edge left past the beginning of the track moves the
        // clip instead (with everything after it), e.g. to lengthen a crossfade.
        const full = c.start - c.srcIn;
        if (d.edge === "start" && s < full) {
          const moved = trimClip(d.base, d.id, "start", full, trackDuration(tr));
          const target = snapTime(s, moved, snapTol, rippleSet(moved, d.id), [playhead]);
          next = (e.altKey ? moveClip : rippleMove)(moved, d.id, target, c.lane);
        }
        setDragTl(next);
        const nc = next.clips.find((k) => k.id === d.id)!;
        setLabel({ x, text: `${formatDuration(nc.start)}–${formatDuration(clipEnd(nc))}` });
        return;
      }
      case "move": {
        if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 4) return;
        d.moved = true;
        const c = d.base.clips.find((k) => k.id === d.id);
        if (!c) return;
        // Snap either edge of the clip to other clips' edges or the playhead.
        const raw = Math.max(0, s - d.grab);
        // While rippling, the clips that move along are not snap targets.
        const moving = d.single || e.altKey ? d.id : rippleSet(d.base, d.id);
        const a = snapTime(raw, d.base, snapTol, moving, [playhead]);
        const b = snapTime(raw + c.duration, d.base, snapTol, moving, [playhead]) - c.duration;
        const start = a !== raw && (b === raw || Math.abs(a - raw) <= Math.abs(b - raw)) ? a : b;
        const lane = laneAtY(y);
        // Everything after the clip moves with it; Alt moves this clip alone.
        setDragTl((d.single || e.altKey ? moveClip : rippleMove)(d.base, d.id, start, lane));
        setLabel({ x, text: `${formatDuration(start)} · ${t("arr.lane", { n: lane + 1 })}` });
        return;
      }
    }
  };

  const finishDrag = (e: PointerEvent<HTMLCanvasElement> | null) => {
    const d = drag.current;
    drag.current = null;
    setLabel(null);
    const pending = dragTlRef.current;
    setDragTl(null);
    setDragEnd(null);
    if (!d) return;
    if (d.kind === "end") {
      if (e && Math.abs(d.value - totalDuration) > 0.05) props.onTotalChange(d.value);
      return;
    }
    if (d.kind === "scrub") {
      if (e) props.onScrub("end", timeAtLocal(localPoint(e).x));
      return;
    }
    if (!e) return;
    if (d.kind === "move" && !d.moved) {
      // A click on a clip selects it.
      onRange(null);
      props.onSelectClip(d.id);
      return;
    }
    if ((d.kind === "move" || d.kind === "trim" || d.kind === "clipFade") && pending && pending !== d.base) {
      props.onChange(pending);
      return;
    }
    if (d.kind === "select") {
      if (d.moved) {
        if (range && range.to - range.from < 0.5) onRange(null);
        return;
      }
      // A click on empty space clears the selection.
      onRange(null);
      props.onSelectClip(null);
    }
  };

  const onContextMenu = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const { x, y } = localPoint(e);
    const s = timeAtLocal(x);
    const h = hitAt(x, y);
    if (h.kind === "ruler" || h.kind === "masterFade" || h.kind === "below") return;
    if (h.kind === "end") {
      setMenu({ x: e.clientX, y: e.clientY, time: s, lane: null, clip: null });
      return;
    }
    const clip = h.kind === "lane" ? null : h.id;
    if (clip) props.onSelectClip(clip);
    setMenu({ x: e.clientX, y: e.clientY, time: s, lane: h.kind === "lane" ? h.lane : (clipById.get(clip!)?.lane ?? null), clip });
  };

  const onDoubleClick = (e: ReactMouseEvent<HTMLCanvasElement>) => {
    const { x, y } = localPoint(e);
    const h = hitAt(x, y);
    if (h.kind === "end") fitEndToClips();
    else if ((h.kind === "clip" || h.kind === "lane") && h.overlap !== null) props.onPreviewOverlap(ovs[h.overlap]);
    else if (h.kind === "clip") {
      const c = clipById.get(h.id);
      if (c) props.onEditTrack(c.trackId);
    }
  };

  /** Ends the mix where the last clip ends (e.g. after deleting the end). */
  const lastClipEnd = timeline.clips.length ? Math.max(...timeline.clips.map(clipEnd)) : 0;
  const canFitEnd = lastClipEnd >= MIN_TOTAL && Math.abs(lastClipEnd - totalDuration) > 0.05;
  const fitEndToClips = () => {
    if (canFitEnd) props.onTotalChange(Math.min(MAX_TOTAL, Math.round(lastClipEnd * 10) / 10));
  };

  const revealOverlap = (i: number) => {
    const o = ovs[i];
    if (!o) return;
    const x = LEFT + ((o.start + o.end) / 2) * pps;
    if (x < scrollLeft + 40 || x > scrollLeft + viewW - 40) setScroll(x - viewW / 2);
  };
  const stepOverlap = (d: number) => {
    const n = Math.max(0, Math.min(ovs.length - 1, selectedO + d));
    setSelectedO(n);
    revealOverlap(n);
  };

  const current = ovs[selectedO];
  const isPlayingCurrent = !!current && playingTransition?.index === current.index;
  const viewStart = Math.max(0, (scrollLeft - LEFT) / pps);
  const viewEnd = Math.min(totalDuration, (scrollLeft + viewW - LEFT) / pps);
  const sel = selectedClip ? clipById.get(selectedClip) : undefined;
  const selIndex = sel ? ordered.findIndex((c) => c.id === sel.id) : -1;
  const cursorClass = (() => {
    const k = drag.current?.kind ?? hover?.kind;
    if (k === "trim" || k === "clipFade" || k === "masterFade" || k === "end") return " is-resize";
    if (k === "move") return " is-grabbing";
    if (k === "clip") return " is-grab";
    return "";
  })();

  const menuItems = menu && (
    <div className="ctx-menu" role="menu" style={{ left: Math.min(menu.x, window.innerWidth - 230), top: Math.min(menu.y, window.innerHeight - 180) }} onContextMenu={(e) => e.preventDefault()}>
      {menu.clip ? (
        <>
          <div className="ctx-menu__title">{nameOf(clipById.get(menu.clip)?.trackId ?? "")}</div>
          <MenuItem icon={<Scissors size={13} />} hint="S" onClick={() => (setMenu(null), props.onChange(splitClip(timeline, menu.clip!, menu.time)))}>
            {t("arr.splitHere")}
          </MenuItem>
          <MenuItem icon={<Pencil size={13} />} onClick={() => (setMenu(null), props.onEditTrack(clipById.get(menu.clip!)!.trackId))}>
            {t("arr.editTrack")}
          </MenuItem>
          <MenuItem icon={<Trash2 size={13} />} hint="Del" danger onClick={() => (setMenu(null), props.onSelectClip(null), props.onChange(deleteClip(timeline, menu.clip!)))}>
            {t("arr.deleteClip")}
          </MenuItem>
        </>
      ) : (
        <>
          {range && (
            <MenuItem icon={<Scissors size={13} />} hint="Del" onClick={() => (setMenu(null), props.onDeleteRange())}>
              {t("arr.cutRange")}
            </MenuItem>
          )}
          {canFitEnd && (
            <MenuItem icon={<MoveHorizontal size={13} />} onClick={() => (setMenu(null), fitEndToClips())}>
              {t("arr.fitEnd", { time: formatDuration(lastClipEnd) })}
            </MenuItem>
          )}
          <MenuItem icon={<Plus size={13} />} onClick={() => (setMenu(null), props.onChange(addLane(timeline)))}>
            {t("arr.addLane")}
          </MenuItem>
          {menu.lane !== null && lanes > 1 && (
            <MenuItem icon={<Trash2 size={13} />} danger onClick={() => (setMenu(null), props.onChange(deleteLane(timeline, menu.lane!)))}>
              {t("arr.deleteLaneN", { n: menu.lane + 1 })}
            </MenuItem>
          )}
        </>
      )}
    </div>
  );

  return (
    <section className="panel arrangement" aria-labelledby="arr-title">
      <div className="panel__head">
        <div className="panel__title-row">
          <h2 id="arr-title" className="panel__title">
            {t("arr.title")}
          </h2>
          {hasTracks && tl.clips.length > 0 && (
            <span className="panel__meta tnum">{t("arr.meta", { plays: ordered.length, transitions: ovs.length, xf: props.crossfade })}</span>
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
                disabled={tl.clips.length === 0}
              >
                {mix.buffering ? <Spinner size={14} /> : mix.playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" />}
              </button>
            </Tooltip>
            <div className="transport__time tnum" aria-live="off">
              <span className={`eq${mix.playing ? " is-on" : ""}`} aria-hidden>
                <i />
                <i />
                <i />
                <i />
              </span>
              <span className="transport__now">{formatDuration(playhead)}</span>
              <span className="transport__sep">/</span>
              <span>{formatDuration(totalDuration)}</span>
            </div>
            <div className="arrangement__zoom" role="group" aria-label={t("arr.zoomGroup")}>
              <Tooltip content={t("arr.zoomIn")}>
                <Button variant="ghost" size="sm" icon={<Plus size={14} />} aria-label={t("arr.zoomIn")} disabled={zoom >= maxZoom} onClick={() => zoomAtPlayhead(2)} />
              </Tooltip>
              <Tooltip content={t("arr.zoomOut")}>
                <Button variant="ghost" size="sm" icon={<Minus size={14} />} aria-label={t("arr.zoomOut")} disabled={!zoomed} onClick={() => zoomAtPlayhead(0.5)} />
              </Tooltip>
              <Tooltip content={t("arr.zoomFit")}>
                <Button variant="ghost" size="sm" icon={<MoveHorizontal size={15} />} aria-label={t("arr.zoomFit")} disabled={!zoomed} onClick={zoomFit} />
              </Tooltip>
              <Tooltip wide content={<HelpList text={t("arr.hint")} title={t("arr.helpTitle")} />}>
                <button type="button" className="help-btn" aria-label={t("arr.helpTitle")}>
                  <Lightbulb size={15} />
                </button>
              </Tooltip>
            </div>
            {sel && (
              <div className="sel-actions">
                <span className="dot" style={{ background: trackColor(props.tracksById.get(sel.trackId)?.colorIndex ?? 0) }} />
                <span className="sel-actions__label">{t("arr.selectedPlay", { n: selIndex + 1, name: nameOf(sel.trackId) })}</span>
                <Tooltip content={t("arr.splitAtPlayhead")}>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<Scissors size={13} />}
                    aria-label={t("arr.splitAtPlayhead")}
                    disabled={!(sel.start < playhead && playhead < clipEnd(sel))}
                    onClick={() => props.onChange(splitClip(timeline, sel.id, playhead))}
                  />
                </Tooltip>
                <Tooltip content={t("arr.editTrack")}>
                  <Button variant="ghost" size="sm" icon={<Pencil size={13} />} aria-label={t("arr.editTrack")} onClick={() => props.onEditTrack(sel.trackId)} />
                </Tooltip>
                <Tooltip content={t("arr.deleteClip")}>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<Trash2 size={13} />}
                    aria-label={t("arr.deleteClip")}
                    onClick={() => {
                      props.onSelectClip(null);
                      props.onChange(deleteClip(timeline, sel.id));
                    }}
                  />
                </Tooltip>
              </div>
            )}
            {range && (
              <Tooltip content={t("arr.cutRangeTip")}>
                <Button variant="secondary" size="sm" icon={<Scissors size={13} />} onClick={props.onDeleteRange}>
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
            <div className="lane-heads" style={{ height: CANVAS_H }}>
              <div className="lane-head lane-head--ruler" style={{ height: RULER_H }} />
              {Array.from({ length: lanes }, (_, l) => (
                <div key={l} className="lane-head" style={{ top: laneY(l), height: LANE_H, ["--lane-c" as string]: laneColor(l) }}>
                  <span className="lane-head__num">{l + 1}</span>
                  <span className="lane-head__name">{t("arr.lane", { n: l + 1 })}</span>
                  {lanes > 1 && (
                    <Tooltip content={t("arr.deleteLane")}>
                      <button type="button" className="lane-head__del" aria-label={t("arr.deleteLaneN", { n: l + 1 })} onClick={() => props.onChange(deleteLane(timeline, l))}>
                        <X size={12} />
                      </button>
                    </Tooltip>
                  )}
                </div>
              ))}
              <button type="button" className="lane-add" style={{ top: LANES_BOTTOM + 4, height: ADD_ROW - 8 }} disabled={lanes >= 16} onClick={() => props.onChange(addLane(timeline))}>
                <Plus size={12} /> <span className="lane-head__name">{t("arr.addLane")}</span>
              </button>
            </div>
            <div ref={scrollRef} className="arrangement__scroll" onScroll={(e) => setScrollLeft(e.currentTarget.scrollLeft)}>
              <div style={{ width: contentW, height: CANVAS_H }}>
                <canvas
                  ref={canvasRef}
                  className={`arrangement__canvas${cursorClass}${libDrop ? " is-drop" : ""}`}
                  style={{ width: viewW, height: CANVAS_H }}
                  title={label || menu ? "" : hoverTitle}
                  onPointerDown={onPointerDown}
                  onPointerMove={onPointerMove}
                  onPointerUp={(e) => finishDrag(e)}
                  onPointerCancel={() => finishDrag(null)}
                  onContextMenu={onContextMenu}
                  onDoubleClick={onDoubleClick}
                  onPointerLeave={() => {
                    if (!drag.current) setHover(null);
                  }}
                  role="img"
                  aria-label={t("arr.canvasAria", { plays: ordered.length, transitions: ovs.length, total: formatLongDuration(totalDuration) })}
                />
              </div>
              {label && (
                <div className="xf-label tnum" style={{ left: Math.max(8, Math.min(viewW - 160, label.x + 12)) }}>
                  {label.text}
                </div>
              )}
              {analyzing && (
                <div className="arrangement__overlay" role="status">
                  <Spinner size={14} /> {t("arr.analyzing")}
                </div>
              )}
            </div>
          </div>
          {menuItems}

          <div className="arrangement__minimap">
            <Minimap
              timeline={tl}
              total={totalDuration}
              tracksById={tracksById}
              viewStart={viewStart}
              viewEnd={viewEnd}
              playhead={playhead}
              range={range}
              label={t("arr.minimap")}
              onPan={(center) => {
                manualAt.current = performance.now();
                setScroll(LEFT + center * pps - viewW / 2);
              }}
              onView={(start, end) => {
                manualAt.current = performance.now();
                // Resize the minimap window = zoom so that exactly [start, end] fits.
                const z = Math.min(maxZoom, Math.max(1, totalDuration / Math.max(1, end - start)));
                const npps = Math.min(MAX_PPS, fitPps * z);
                const x = start <= 0 ? 0 : LEFT + start * npps;
                if (Math.abs(z - zoom) < 1e-9) setScroll(x);
                else {
                  pendingScroll.current = x;
                  setZoom(z);
                }
              }}
              onSeek={onSeek}
            />
          </div>

          <div className="transition-bar">
            {current ? (
              <>
                <div className="transition-bar__nav">
                  <Button variant="ghost" size="sm" icon={<ChevronLeft size={15} />} aria-label={t("arr.prevTransition")} disabled={selectedO === 0} onClick={() => stepOverlap(-1)} />
                  <span className="transition-bar__count tnum">
                    {selectedO + 1} / {ovs.length}
                  </span>
                  <Button variant="ghost" size="sm" icon={<ChevronRight size={15} />} aria-label={t("arr.nextTransition")} disabled={selectedO >= ovs.length - 1} onClick={() => stepOverlap(1)} />
                </div>
                <div key={selectedO} className="transition-bar__info">
                  <span className="dot" style={{ background: trackColor(tracksById.get(current.fromTrackId)?.colorIndex ?? 0) }} />
                  <span className="transition-bar__name">{nameOf(current.fromTrackId)}</span>
                  <ChevronRight size={13} className="transition-bar__arrow" />
                  <span className="dot" style={{ background: trackColor(tracksById.get(current.toTrackId)?.colorIndex ?? 0) }} />
                  <span className="transition-bar__name">{nameOf(current.toTrackId)}</span>
                  <span className="transition-bar__time tnum">
                    {t("arr.at", { time: formatDuration(current.start) })} · {Math.round((current.end - current.start) * 10) / 10} {t("unit.s")}
                  </span>
                  <InfoTip label={t("arr.equalPower")}>
                    <strong>{t("arr.equalPower")}</strong> {t("arr.equalPowerText")}
                  </InfoTip>
                </div>
                <Button
                  variant={isPlayingCurrent ? "secondary" : "primary"}
                  size="sm"
                  icon={isPlayingCurrent && player.status === "loading" ? <Spinner size={12} /> : isPlayingCurrent ? <Square size={12} /> : <Headphones size={14} />}
                  onClick={() => (isPlayingCurrent ? props.onStop() : props.onPreviewOverlap(current))}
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
            clips={ordered}
            tracksById={tracksById}
            totalDuration={totalDuration}
            selectedTrackId={selectedTrackId}
            selectedClip={selectedClip}
            playhead={playhead}
            edited={props.edited}
            modeLabel={props.modeLabel}
            onSeek={onSeek}
            onSelectClip={props.onSelectClip}
            onDeleteClip={(id) => props.onChange(deleteClip(timeline, id))}
            onMoveClip={(from, to) => props.onChange(reorderClips(timeline, from, to))}
            onReset={props.onReset}
          />
        </>
      )}
    </section>
  );
}

function MenuItem({ icon, hint, danger, onClick, children }: { icon: React.ReactNode; hint?: string; danger?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" role="menuitem" className={`ctx-menu__item${danger ? " is-danger" : ""}`} onClick={onClick}>
      {icon}
      <span>{children}</span>
      {hint && <kbd>{hint}</kbd>}
    </button>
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
const snapTenth = (s: number) => Math.round(s * 10) / 10;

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

export type { Clip };
