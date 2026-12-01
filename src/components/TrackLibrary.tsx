import { AudioLines, ClipboardPaste, GripVertical, PanelLeftClose, Pause, Play, Plus, Trash2, Upload } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { trackColor } from "../lib/colors";
import { formatDuration } from "../lib/format";
import type { Track } from "../lib/types";
import type { PlayerState } from "../state/usePlayer";
import { MiniWaveform } from "./MiniWaveform";
import { Button, Spinner, Tooltip } from "./ui";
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
  onPaste: () => void;
  onCollapse: () => void;
}

export function TrackLibrary(props: Props) {
  const { tracks, dragActive, disabled, onAdd } = props;
  const total = tracks.reduce((s, t) => s + (t.info?.duration ?? 0), 0);

  return (
    <section className="panel library" aria-labelledby="library-title">
      <div className="panel__head">
        <div className="panel__title-row">
          <h2 id="library-title" className="panel__title">Track Library</h2>
          {tracks.length > 0 && (
            <span className="panel__meta tnum">
              {tracks.length} {tracks.length === 1 ? "track" : "tracks"} · {formatDuration(total)}
            </span>
          )}
        </div>
        <div className="panel__actions">
          <Tooltip content="Paste audio files from the clipboard (Ctrl+V)">
            <Button variant="ghost" size="sm" icon={<ClipboardPaste size={14} />} aria-label="Paste audio files" onClick={props.onPaste} disabled={disabled} />
          </Tooltip>
          <Button variant="secondary" size="sm" icon={<Plus size={14} />} onClick={onAdd} disabled={disabled}>
            Add Audio
          </Button>
          <Tooltip content="Collapse library">
            <Button variant="ghost" size="sm" icon={<PanelLeftClose size={15} />} aria-label="Collapse library" onClick={props.onCollapse} />
          </Tooltip>
        </div>
      </div>

      {tracks.length === 0 ? (
        <EmptyLibrary dragActive={dragActive} disabled={disabled} onAdd={onAdd} />
      ) : (
        <>
          <TrackList {...props} />
          <div className={`drop-hint${dragActive ? " is-active" : ""}`} aria-hidden>
            <Upload size={14} />
            <span>{dragActive ? "Release to add files" : "Drop more audio files anywhere"}</span>
          </div>
        </>
      )}
    </section>
  );
}

function EmptyLibrary({ dragActive, disabled, onAdd }: { dragActive: boolean; disabled: boolean; onAdd: () => void }) {
  return (
    <div className={`dropzone${dragActive ? " is-active" : ""}`}>
      <div className="dropzone__icon">
        <AudioLines size={22} />
      </div>
      <p className="dropzone__title">{dragActive ? "Release to import" : "Drop audio files here"}</p>
      <p className="dropzone__text">Add two or more tracks to build a long, seamless mix. Order and mode can be changed at any time.</p>
      <Button variant="primary" icon={<Plus size={15} />} onClick={onAdd} disabled={disabled}>
        Add Audio
      </Button>
      <p className="dropzone__formats">MP3 · WAV · FLAC · M4A · OGG · or paste with Ctrl+V</p>
    </div>
  );
}

function TrackList({ tracks, selectedId, player, onSelect, onRemove, onMove, onPlay, onStop }: Props) {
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
  const onHandleUp = () => {
    if (!drag) return;
    if (target !== drag.from) onMove(drag.from, target);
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
    <ol ref={listRef} className={`track-list${drag ? " is-dragging" : ""}`} aria-label="Imported tracks">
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
            className={`track${selected ? " is-selected" : ""}${drag?.id === t.id ? " is-lifted" : ""}${t.status === "loading" ? " is-loading" : ""}`}
            style={{ transform: offset ? `translateY(${offset}px)` : undefined, ["--track" as string]: color }}
            onClick={() => onSelect(selected ? null : t.id)}
          >
            <button
              type="button"
              className="track__handle"
              data-handle={t.id}
              aria-label={`Reorder ${t.fileName}. Use arrow keys to move.`}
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
                  <Spinner size={10} /> Reading metadata…
                </div>
              ) : (
                <div className="track__meta tnum">
                  <span>{formatDuration(t.info.duration)}</span>
                  <span className="track__badge">{t.info.format}</span>
                  {t.info.sampleRate > 0 && <span className="track__rate">{(t.info.sampleRate / 1000).toFixed(1).replace(/\.0$/, "")} kHz</span>}
                </div>
              )}
              <MiniWaveform peaks={t.peaks} color={color} progress={progress} />
            </div>
            <div className="track__actions">
              <Tooltip content={playing ? "Stop" : "Play track"}>
                <Button
                  variant="ghost"
                  size="sm"
                  icon={playing ? <Pause size={14} /> : <Play size={14} />}
                  aria-label={playing ? `Stop ${t.fileName}` : `Play ${t.fileName}`}
                  aria-pressed={playing}
                  disabled={t.status !== "ready"}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (playing) onStop();
                    else onPlay(t);
                  }}
                />
              </Tooltip>
              <Tooltip content="Remove">
                <Button
                  variant="ghost"
                  size="sm"
                  className="track__remove"
                  icon={<Trash2 size={14} />}
                  aria-label={`Remove ${t.fileName}`}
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
