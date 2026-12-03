import { RotateCcw, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { trackColor } from "../lib/colors";
import { formatDuration } from "../lib/format";
import { clipEnd, type Clip } from "../lib/timeline";
import type { ReadyTrack } from "../lib/types";
import { useI18n } from "../i18n";
import { Button, Tooltip } from "./ui";

const ROW_H = 32;
const OVERSCAN = 8;

interface Props {
  /** Clips in timeline order. */
  clips: Clip[];
  tracksById: Map<string, ReadyTrack>;
  totalDuration: number;
  selectedTrackId: string | null;
  selectedClip: string | null;
  playhead: number;
  edited: boolean;
  modeLabel: string;
  onSeek: (t: number) => void;
  onSelectClip: (id: string) => void;
  onDeleteClip: (id: string) => void;
  onReset: () => void;
}

/**
 * The clips of the mix in time order: click a row to select the clip and move
 * the playhead there, × removes it (leaving silence). Windowed, so a 10-hour
 * mix with thousands of clips stays cheap to render.
 */
export function SequenceList({ clips, tracksById, totalDuration, selectedTrackId, selectedClip, playhead, edited, modeLabel, onSeek, onSelectClip, onDeleteClip, onReset }: Props) {
  const { t } = useI18n();
  const ref = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(0);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - OVERSCAN);
  const last = Math.min(clips.length, Math.ceil((scrollTop + viewH) / ROW_H) + OVERSCAN);
  let current = -1;
  for (let i = 0; i < clips.length && clips[i].start <= playhead; i++) if (playhead < clipEnd(clips[i])) current = i;

  return (
    <div className="sequence">
      <div className="sequence__bar">
        <span className="sequence__title">{t("seq.title")}</span>
        {edited ? (
          <>
            <span className="sequence__badge">{t("seq.edited")}</span>
            <Tooltip content={t("seq.resetTip", { mode: modeLabel })}>
              <Button variant="ghost" size="sm" icon={<RotateCcw size={13} />} onClick={onReset}>
                {t("seq.reset")}
              </Button>
            </Tooltip>
          </>
        ) : (
          <span className="sequence__sub">{t("seq.subClips", { mode: modeLabel })}</span>
        )}
      </div>
      <div className="sequence__head" aria-hidden>
        <span>#</span>
        <span>{t("seq.track")}</span>
        <span className="sequence__num">{t("seq.lane")}</span>
        <span className="sequence__num">{t("seq.starts")}</span>
        <span className="sequence__num">{t("seq.ends")}</span>
        <span />
      </div>
      <div ref={ref} className="sequence__body" onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)} role="list" aria-label={t("seq.list")}>
        <div style={{ height: clips.length * ROW_H, position: "relative" }}>
          {clips.slice(first, last).map((c, k) => {
            const i = first + k;
            const tr = tracksById.get(c.trackId);
            const dim = selectedTrackId !== null && selectedTrackId !== c.trackId;
            return (
              <div
                key={c.id}
                role="listitem"
                className={`sequence__row${dim ? " is-dim" : ""}${i === current ? " is-current" : ""}${selectedClip === c.id ? " is-selected" : ""}`}
                style={{ transform: `translateY(${i * ROW_H}px)` }}
                onClick={() => {
                  onSelectClip(c.id);
                  onSeek(c.start);
                }}
                title={t("seq.rowTitle")}
              >
                <span className="sequence__idx tnum">{i + 1}</span>
                <span className="sequence__track">
                  <span className="dot" style={{ background: trackColor(tr?.colorIndex ?? 0) }} />
                  <span className="sequence__name">{tr?.fileName}</span>
                </span>
                <span className="sequence__num tnum">{c.lane + 1}</span>
                <span className="sequence__num tnum">{formatDuration(c.start)}</span>
                <span className="sequence__num tnum">{formatDuration(Math.min(clipEnd(c), totalDuration))}</span>
                <button
                  type="button"
                  className="sequence__remove"
                  aria-label={t("seq.removeAria", { n: i + 1 })}
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteClip(c.id);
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
