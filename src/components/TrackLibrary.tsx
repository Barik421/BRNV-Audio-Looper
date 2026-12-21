import { AudioLines, ClipboardPaste, GripVertical, Link2, Link2Off, PanelLeftClose, Pause, Play, Plus, Scissors, Trash2, Upload } from "lucide-react";
import { trackDuration } from "../lib/arrangement";
import { TRACK_COLORS } from "../lib/colors";

const groupColor = (n: number) => TRACK_COLORS[(n * 3 + 1) % TRACK_COLORS.length];
import type { ReadyTrack } from "../lib/types";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { trackColor } from "../lib/colors";
import { formatDuration } from "../lib/format";
import type { Track } from "../lib/types";
import type { PlayerState } from "../state/usePlayer";
import { MiniWaveform } from "./MiniWaveform";
import { Button, Spinner, Tooltip } from "./ui";
import { useI18n } from "../i18n";
import "./TrackLibrary.css";

const ROW = 64; // row height
const GAP = 4;
const PITCH = ROW + GAP;

interface Props {
  tracks: Track[];
  selectedId: string | null;
  player: PlayerState;
  dragActive: boolean;
  disabled: boolean;
  onSelect: (id: string | null) => void;
  onAdd: () => void;
  onRemove: (id: string) => void;
  onMove: (from: number, to: number) => void;
  onPlay: (track: Track) => void;
  onStop: () => void;
  onEdit: (id: string) => void;
  /** Track waiting to be linked (link mode), if any. */
  linkingFrom: string | null;
  onLinkStart: (id: string | null) => void;
  onLink: (a: string, b: string) => void;
  onUnlink: (id: string) => void;
  /** Dragging a track out of the library (onto the timeline). */
  onLibDrag: (d: { trackId: string; name: string; clientX: number; clientY: number } | null) => void;
  onLibDrop: (trackId: string, clientX: number, clientY: number) => void;
  onPaste: () => void;
  /** Removes every track from the library. */
  onClear: () => void;
  onCollapse: () => void;
}

export function TrackLibrary(props: Props) {
  const { tracks, dragActive, disabled, onAdd } = props;
  const { t, tp } = useI18n();
  const total = tracks.reduce((s, t) => s + (t.info?.duration ?? 0), 0);

  return (
    <section className="panel library" aria-labelledby="library-title">
      <div className="panel__head">
        <div className="panel__title-row">
          <h2 id="library-title" className="panel__title">{t("lib.title")}</h2>
          {tracks.length > 0 && (
            <span className="panel__meta tnum">
              {tp("lib.count", tracks.length)} · {formatDuration(total)}
            </span>
          )}
        </div>
        <div className="panel__actions">
          <Tooltip content={t("lib.paste")}>
            <Button variant="ghost" size="sm" icon={<ClipboardPaste size={14} />} aria-label={t("lib.pasteShort")} onClick={props.onPaste} disabled={disabled} />
          </Tooltip>
          {tracks.length > 0 && (
            <Tooltip content={t("lib.clear")}>
              <Button variant="ghost" size="sm" icon={<Trash2 size={14} />} aria-label={t("lib.clear")} onClick={props.onClear} disabled={disabled} />
            </Tooltip>
          )}
          <Button variant="secondary" size="sm" icon={<Plus size={14} />} onClick={onAdd} disabled={disabled}>
            {t("lib.add")}
          </Button>
          <Tooltip content={t("lib.collapse")}>
            <Button variant="ghost" size="sm" icon={<PanelLeftClose size={15} />} aria-label={t("lib.collapse")} onClick={props.onCollapse} />
          </Tooltip>
        </div>
      </div>

      {tracks.length === 0 ? (
        <EmptyLibrary dragActive={dragActive} disabled={disabled} onAdd={onAdd} />
      ) : (
        <>
          {props.linkingFrom && (
            <div className="link-banner" role="status">
              <Link2 size={14} />
              <span>{t("lib.linkPick", { name: tracks.find((x) => x.id === props.linkingFrom)?.fileName ?? "" })}</span>
              <Button variant="ghost" size="sm" onClick={() => props.onLinkStart(null)}>
                {t("bar.cancel")}
              </Button>
            </div>
          )}
          <TrackList {...props} />
          <div className={`drop-hint${dragActive ? " is-active" : ""}`} aria-hidden>
            <Upload size={14} />
            <span>{dragActive ? t("lib.releaseToAdd") : t("lib.dropMore")}</span>
          </div>
        </>
      )}
    </section>
  );
}

function EmptyLibrary({ dragActive, disabled, onAdd }: { dragActive: boolean; disabled: boolean; onAdd: () => void }) {
  const { t } = useI18n();
  return (
    <div className={`dropzone${dragActive ? " is-active" : ""}`}>
      <div className="dropzone__icon">
        <AudioLines size={22} />
      </div>
      <p className="dropzone__title">{dragActive ? t("lib.releaseToImport") : t("lib.dropHere")}</p>
      <p className="dropzone__text">{t("lib.emptyText")}</p>
      <Button variant="primary" icon={<Plus size={15} />} onClick={onAdd} disabled={disabled}>
        {t("lib.add")}
      </Button>
      <p className="dropzone__formats">{t("lib.formats")}</p>
    </div>
  );
}

function TrackList({ tracks, selectedId, player, onSelect, onRemove, onMove, onPlay, onStop, onEdit, linkingFrom, onLinkStart, onLink, onUnlink, onLibDrag, onLibDrop }: Props) {
  // Groups are numbered in the order they first appear in the library.
  const groupNo = new Map<string, number>();
  for (const t of tracks) if (t.groupId && !groupNo.has(t.groupId)) groupNo.set(t.groupId, groupNo.size + 1);
  // Drag a row (not its handle or buttons) onto the timeline to insert it there.
  const outDrag = useRef<{ id: string; name: string; x: number; y: number; active: boolean } | null>(null);
  const suppressClick = useRef(false);
  const onRowPointerDown = (e: PointerEvent<HTMLLIElement>, t: Track) => {
    if (e.button !== 0 || t.status !== "ready" || (e.target as Element).closest("button")) return;
    outDrag.current = { id: t.id, name: t.fileName, x: e.clientX, y: e.clientY, active: false };
    const move = (ev: globalThis.PointerEvent) => {
      const d = outDrag.current;
      if (!d) return;
      if (!d.active && Math.hypot(ev.clientX - d.x, ev.clientY - d.y) > 6) d.active = true;
      if (d.active) onLibDrag({ trackId: d.id, name: d.name, clientX: ev.clientX, clientY: ev.clientY });
    };
    const up = (ev: globalThis.PointerEvent) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      const d = outDrag.current;
      outDrag.current = null;
      if (d?.active) {
        suppressClick.current = true;
        onLibDrop(d.id, ev.clientX, ev.clientY);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const { t: tr } = useI18n();
  const [drag, setDrag] = useState<{ id: string; from: number; dy: number } | null>(null);
  const startY = useRef(0);
  const listRef = useRef<HTMLOListElement>(null);
  const refocus = useRef<string | null>(null);

  const target = drag ? clamp(drag.from + Math.round(drag.dy / PITCH), 0, tracks.length - 1) : -1;

  useEffect(() => {
    if (!refocus.current) return;
    listRef.current?.querySelector<HTMLButtonElement>(`[data-handle="${refocus.current}"]`)?.focus();
    refocus.current = null;
  }, [tracks]);

  const onHandleDown = (e: PointerEvent<HTMLButtonElement>, id: string, index: number) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    startY.current = e.clientY;
    setDrag({ id, from: index, dy: 0 });
  };
  const onHandleMove = (e: PointerEvent<HTMLButtonElement>) => {
    if (!drag) return;
    const min = -drag.from * PITCH - ROW / 2;
    const max = (tracks.length - 1 - drag.from) * PITCH + ROW / 2;
    setDrag({ ...drag, dy: clamp(e.clientY - startY.current, min, max) });
  };
  const [settling, setSettling] = useState(false);
  const onHandleUp = () => {
    if (!drag) return;
    if (target !== drag.from) {
      setSettling(true);
      requestAnimationFrame(() => requestAnimationFrame(() => setSettling(false)));
      onMove(drag.from, target);
    }
    setDrag(null);
  };
  const onHandleKey = (e: KeyboardEvent<HTMLButtonElement>, id: string, index: number) => {
    const to = e.key === "ArrowUp" ? index - 1 : e.key === "ArrowDown" ? index + 1 : null;
    if (to === null) return;
    e.preventDefault();
    if (to < 0 || to >= tracks.length) return;
    refocus.current = id;
    onMove(index, to);
  };

  return (
    <ol ref={listRef} className={`track-list${drag ? " is-dragging" : ""}${settling ? " is-settling" : ""}`} aria-label={tr("lib.list")}>
      {tracks.map((t, i) => {
        let offset = 0;
        if (drag) {
          if (t.id === drag.id) offset = drag.dy;
          else if (drag.from < i && i <= target) offset = -PITCH;
          else if (target <= i && i < drag.from) offset = PITCH;
        }
        const color = trackColor(t.colorIndex);
        const playing = player.target?.kind === "track" && player.target.trackId === t.id;
        const progress = playing && player.duration ? player.position / player.duration : undefined;
        const selected = selectedId === t.id;
        return (
          <li
            key={t.id}
            className={`track${selected ? " is-selected" : ""}${drag?.id === t.id ? " is-lifted" : ""}${t.status === "loading" ? " is-loading" : ""}${t.groupId ? " is-grouped" : ""}${linkingFrom && linkingFrom !== t.id ? " is-link-target" : ""}${linkingFrom === t.id ? " is-link-source" : ""}`}
            onDoubleClick={() => t.status === "ready" && onEdit(t.id)}
            style={{ transform: offset ? `translateY(${offset}px)` : undefined, ["--track" as string]: color }}
            onPointerDown={(e) => onRowPointerDown(e, t)}
            onClick={() => {
              if (suppressClick.current) {
                suppressClick.current = false;
                return;
              }
              // In link mode a click picks the track to link with.
              if (linkingFrom) {
                if (linkingFrom !== t.id && t.status === "ready") onLink(linkingFrom, t.id);
                onLinkStart(null);
                return;
              }
              onSelect(selected ? null : t.id);
            }}
          >
            <button
              type="button"
              className="track__handle"
              data-handle={t.id}
              aria-label={tr("lib.reorder", { name: t.fileName })}
              onPointerDown={(e) => onHandleDown(e, t.id, i)}
              onPointerMove={onHandleMove}
              onPointerUp={onHandleUp}
              onPointerCancel={() => setDrag(null)}
              onKeyDown={(e) => onHandleKey(e, t.id, i)}
              onClick={(e) => e.stopPropagation()}
            >
              <GripVertical size={14} />
            </button>
            <span className="track__swatch" aria-hidden />
            <div className="track__body">
              <div className="track__name" title={t.path}>
                {t.fileName}
              </div>
              {t.status === "loading" || !t.info ? (
                <div className="track__meta">
                  <Spinner size={10} /> {tr("lib.reading")}
                </div>
              ) : (
                <div className="track__meta tnum">
                  <span>{formatDuration(t.info.duration)}</span>
                  <span className="track__badge">{t.info.format}</span>
                  {t.keep && t.keep.length > 0 && (
                    <span className="track__badge track__badge--edit" title={tr("lib.edited")}>
                      <Scissors size={9} /> {formatDuration(trackDuration(t as ReadyTrack))}
                    </span>
                  )}
                  {t.gainDb !== 0 && <span className="track__badge track__badge--gain">{t.gainDb > 0 ? "+" : ""}{t.gainDb} dB</span>}
                  {t.groupId && (
                    <span
                      className="track__badge track__badge--group"
                      style={{ ["--g" as string]: groupColor(groupNo.get(t.groupId)!) }}
                      title={`${tr("lib.group", { n: groupNo.get(t.groupId)! })} — ${tr("lib.groupTip")}`}
                      aria-label={tr("lib.group", { n: groupNo.get(t.groupId)! })}
                    >
                      <Link2 size={9} /> {groupNo.get(t.groupId)!}
                    </span>
                  )}
                  {t.info.sampleRate > 0 && <span className="track__rate">{(t.info.sampleRate / 1000).toFixed(1).replace(/\.0$/, "")} kHz</span>}
                </div>
              )}
              <MiniWaveform peaks={t.peaks} color={color} progress={progress} />
            </div>
            <div className="track__actions">
              <Tooltip content={tr("lib.edit")}>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={<Scissors size={13} />}
                  aria-label={tr("lib.editNamed", { name: t.fileName })}
                  disabled={t.status !== "ready"}
                  onClick={(e) => {
                    e.stopPropagation();
                    onEdit(t.id);
                  }}
                />
              </Tooltip>
              <Tooltip content={playing ? tr("lib.stop") : tr("lib.playTrack")}>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={playing ? <Pause size={14} /> : <Play size={14} />}
                  aria-label={playing ? tr("lib.stopNamed", { name: t.fileName }) : tr("lib.playNamed", { name: t.fileName })}
                  aria-pressed={playing}
                  disabled={t.status !== "ready"}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (playing) onStop();
                    else onPlay(t);
                  }}
                />
              </Tooltip>
              {tracks.length > 1 && (
                <Tooltip content={t.groupId ? tr("lib.unlink") : tr("lib.link")}>
                  <Button
                    variant="ghost"
                    size="sm"
                    className={`track__link${t.groupId ? " is-on" : ""}${linkingFrom === t.id ? " is-active" : ""}`}
                    icon={t.groupId ? <Link2Off size={13} /> : <Link2 size={13} />}
                    aria-label={t.groupId ? tr("lib.unlink") : tr("lib.link")}
                    aria-pressed={linkingFrom === t.id}
                    disabled={t.status !== "ready"}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (linkingFrom && linkingFrom !== t.id) {
                        onLink(linkingFrom, t.id);
                        onLinkStart(null);
                      } else if (t.groupId) onUnlink(t.id);
                      else onLinkStart(linkingFrom === t.id ? null : t.id);
                    }}
                  />
                </Tooltip>
              )}
              <Tooltip content={tr("lib.remove")}>
                <Button
                  variant="ghost"
                  size="sm"
                  className="track__remove"
                  icon={<Trash2 size={14} />}
                  aria-label={tr("lib.removeNamed", { name: t.fileName })}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (playing) onStop();
                    onRemove(t.id);
                  }}
                />
              </Tooltip>
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}
