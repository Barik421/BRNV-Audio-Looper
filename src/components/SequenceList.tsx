import { useLayoutEffect, useRef, useState } from "react";
import { trackColor } from "../lib/colors";
import { formatDuration } from "../lib/format";
import type { ArrangementItem, ReadyTrack } from "../lib/types";

const ROW_H = 32;
const OVERSCAN = 8;

/**
 * The full play order of the mix. Windowed, so a 10-hour mix with thousands of
 * plays stays cheap to render.
 */
export function SequenceList({
  items,
  tracksById,
  totalDuration,
  selectedTrackId,
}: {
  items: ArrangementItem[];
  tracksById: Map<string, ReadyTrack>;
  totalDuration: number;
  selectedTrackId: string | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(0);
  const visible = items.filter((i) => i.start < totalDuration);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const last = Math.min(visible.length, Math.ceil((scrollTop + viewH) / ROW_H) + OVERSCAN);

  return (
    <div className="sequence">
      <div className="sequence__head" aria-hidden>
        <span>#</span>
        <span>Track</span>
        <span className="sequence__num">Starts</span>
        <span className="sequence__num">Ends</span>
      </div>
      <div ref={ref} className="sequence__body" onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)} role="list" aria-label="Play order">
        <div style={{ height: visible.length * ROW_H, position: "relative" }}>
          {visible.slice(first, last).map((it) => {
            const t = tracksById.get(it.trackId);
            const dim = selectedTrackId !== null && selectedTrackId !== it.trackId;
            return (
              <div
                key={it.index}
                role="listitem"
                className={`sequence__row${dim ? " is-dim" : ""}`}
                style={{ transform: `translateY(${it.index * ROW_H}px)` }}
              >
                <span className="sequence__idx tnum">{it.index + 1}</span>
                <span className="sequence__track">
                  <span className="dot" style={{ background: trackColor(t?.colorIndex ?? 0) }} />
                  <span className="sequence__name">{t?.fileName}</span>
                </span>
                <span className="sequence__num tnum">{formatDuration(it.start)}</span>
                <span className="sequence__num tnum">{formatDuration(Math.min(it.end, totalDuration))}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
