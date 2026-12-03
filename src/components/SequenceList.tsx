import { GripVertical, RotateCcw, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { trackColor } from "../lib/colors";
import { formatDuration } from "../lib/format";
import type { ArrangementItem, ReadyTrack } from "../lib/types";
import { useI18n } from "../i18n";
import { SILENCE_ID } from "../lib/arrangement";
import { Button, Tooltip } from "./ui";

const ROW_H = 32;
const OVERSCAN = 8;

interface Props {
  items: ArrangementItem[];
  tracksById: Map<string, ReadyTrack>;
  totalDuration: number;
  selectedTrackId: string | null;
  playhead: number;
  customOrder: boolean;
  modeLabel: string;
  onSeek: (t: number) => void;
  onMoveItem: (from: number, to: number) => void;
  onRemoveItem: (index: number) => void;
  onResetOrder: () => void;
}

/**
 * The play order of the mix, editable: drag a row (or use the arrow keys on its
 * handle) to move a play, × to remove it, click to move the playhead there.
 * Windowed, so a 10-hour mix with thousands of plays stays cheap to render.
 */
export function SequenceList({ items, tracksById, totalDuration, selectedTrackId, playhead, customOrder, modeLabel, onSeek, onMoveItem, onRemoveItem, onResetOrder }: Props) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(0);
  const [drag, setDrag] = useState<{ from: number; dy: number } | null>(null);
  const startY = useRef(0);
  const refocus = useRef<number | null>(null);
  const visible = items.filter((i) => i.start < totalDuration);
  const order = visible.map((i) => i.trackId);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (refocus.current === null) return;
    ref.current?.querySelector<HTMLButtonElement>(`[data-seq-handle="${refocus.current}"]`)?.focus();
    refocus.current = null;
  }, [items]);

  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= order.length) return;
    onMoveItem(from, to);
  };
  const remove = (i: number) => {
    if (order.length <= 1) return;
    onRemoveItem(i);
  };

  const target = drag ? Math.max(0, Math.min(visible.length - 1, drag.from + Math.round(drag.dy / ROW_H))) : -1;
  const onDown = (e: PointerEvent<HTMLButtonElement>, i: number) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    startY.current = e.clientY;
    setDrag({ from: i, dy: 0 });
  };
  const onMove = (e: PointerEvent<HTMLButtonElement>) => {
    if (drag) setDrag({ ...drag, dy: e.clientY - startY.current });
  };
  const onUp = () => {
    if (drag && target !== drag.from) move(drag.from, target);
    setDrag(null);
  };
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      remove(i);
      return;
    }
    const to = e.key === "ArrowUp" ? i - 1 : e.key === "ArrowDown" ? i + 1 : null;
    if (to === null) return;
    e.preventDefault();
    refocus.current = Math.max(0, Math.min(order.length - 1, to));
    move(i, to);
  };

  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const last = Math.min(visible.length, Math.ceil((scrollTop + viewH) / ROW_H) + OVERSCAN);
  const current = visible.findIndex((it) => it.start <= playhead && playhead < Math.min(it.end, totalDuration) && (!visible[it.index + 1] || playhead < visible[it.index + 1].start));

  return (
    <div className="sequence">
      <div className="sequence__bar">
        <span className="sequence__title">{t("seq.title")}</span>
        {customOrder ? (
          <>
            <span className="sequence__badge">{t("seq.edited")}</span>
            <Tooltip content={t("seq.resetTip", { mode: modeLabel })}>
              <Button variant="ghost" size="sm" icon={<RotateCcw size={13} />} onClick={onResetOrder}>
                {t("seq.reset")}
              </Button>
            </Tooltip>
          </>
        ) : (
          <span className="sequence__sub">{t("seq.sub", { mode: modeLabel })}</span>
        )}
      </div>
      <div className="sequence__head" aria-hidden>
        <span />
        <span>#</span>
        <span>{t("seq.track")}</span>
        <span className="sequence__num">{t("seq.starts")}</span>
        <span className="sequence__num">{t("seq.ends")}</span>
        <span />
      </div>
      <div ref={ref} className="sequence__body" onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)} role="list" aria-label={t("seq.list")}>
        <div style={{ height: visible.length * ROW_H, position: "relative" }}>
          {visible.slice(first, last).map((it) => {
            const i = it.index;
            const tr = tracksById.get(it.trackId);
            const dim = selectedTrackId !== null && selectedTrackId !== it.trackId;
            let offset = 0;
            if (drag) {
              if (i === drag.from) offset = drag.dy;
              else if (drag.from < i && i <= target) offset = -ROW_H;
              else if (target <= i && i < drag.from) offset = ROW_H;
            }
            return (
              <div
                key={i}
                role="listitem"
                className={`sequence__row${dim ? " is-dim" : ""}${i === current ? " is-current" : ""}${drag?.from === i ? " is-lifted" : ""}`}
                style={{ transform: `translateY(${i * ROW_H + offset}px)` }}
                onClick={() => onSeek(it.start)}
                title={t("seq.rowTitle")}
              >
                <button
                  type="button"
                  className="sequence__handle"
                  data-seq-handle={i}
                  aria-label={t("seq.moveAria", { n: i + 1, name: it.trackId === SILENCE_ID ? t("arr.silence") : (tr?.fileName ?? "") })}
                  onPointerDown={(e) => onDown(e, i)}
                  onPointerMove={onMove}
                  onPointerUp={onUp}
                  onPointerCancel={() => setDrag(null)}
                  onKeyDown={(e) => onKey(e, i)}
                  onClick={(e) => e.stopPropagation()}
                >
                  <GripVertical size={13} />
                </button>
                <span className="sequence__idx tnum">{i + 1}</span>
                <span className="sequence__track">
                  <span className="dot" style={{ background: it.trackId === SILENCE_ID ? "#7A899C" : trackColor(tr?.colorIndex ?? 0) }} />
                  <span className="sequence__name">{it.trackId === SILENCE_ID ? t("arr.silence") : tr?.fileName}</span>
                </span>
                <span className="sequence__num tnum">{formatDuration(it.start)}</span>
                <span className="sequence__num tnum">{formatDuration(Math.min(it.end, totalDuration))}</span>
                <button
                  type="button"
                  className="sequence__remove"
                  aria-label={t("seq.removeAria", { n: i + 1 })}
                  disabled={visible.length <= 1}
                  onClick={(e) => {
                    e.stopPropagation();
                    remove(i);
                  }}
                >
                  <X size={13} />
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
