import { AlertCircle, CheckCircle2, Download, FolderOpen, Play, X, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { formatBytes, formatDuration, formatElapsed } from "../lib/format";
import type { ExportState } from "../state/useExport";
import { Button } from "./ui";
import "./ExportBar.css";

interface Props {
  state: ExportState;
  summary: string;
  blocker: string | null;
  totalDuration: number;
  onExport: () => void;
  onCancel: () => void;
  onDismiss: () => void;
  onOpenFolder: (path: string) => void;
  onPlayResult: (path: string) => void;
}

export function ExportBar({ state, summary, blocker, totalDuration, onExport, onCancel, onDismiss, onOpenFolder, onPlayResult }: Props) {
  return (
    <footer className={`export-bar export-bar--${state.phase}`} aria-live="polite">
      {state.phase === "running" ? (
        <Running state={state} totalDuration={totalDuration} onCancel={onCancel} />
      ) : state.phase === "completed" ? (
        <>
          <div className="export-bar__status">
            <CheckCircle2 size={20} className="export-bar__icon is-success" />
            <div className="export-bar__text">
              <div className="export-bar__title">Export successful</div>
              <div className="export-bar__sub tnum">
                <span className="export-bar__file" title={state.result.path}>
                  {state.result.fileName}
                </span>
                <span>· {formatDuration(state.result.duration)}</span>
                <span>· {formatBytes(state.result.sizeBytes)}</span>
                <span>· rendered in {formatElapsed(state.result.elapsedMs)}</span>
              </div>
            </div>
          </div>
          <div className="export-bar__actions">
            <Button variant="ghost" icon={<Play size={14} />} onClick={() => onPlayResult(state.result.path)}>
              Play
            </Button>
            <Button variant="secondary" icon={<FolderOpen size={15} />} onClick={() => onOpenFolder(state.result.path)}>
              Open Folder
            </Button>
            <Button variant="ghost" icon={<X size={15} />} aria-label="Dismiss" onClick={onDismiss} />
          </div>
        </>
      ) : state.phase === "cancelled" ? (
        <>
          <div className="export-bar__status">
            <XCircle size={20} className="export-bar__icon is-muted" />
            <div className="export-bar__text">
              <div className="export-bar__title">Export cancelled</div>
              <div className="export-bar__sub">The partial file was removed. Your settings are unchanged.</div>
            </div>
          </div>
          <div className="export-bar__actions">
            <Button variant="ghost" onClick={onDismiss}>
              Dismiss
            </Button>
            <Button variant="primary" size="lg" icon={<Download size={16} />} onClick={onExport} disabled={!!blocker}>
              Export Again
            </Button>
          </div>
        </>
      ) : state.phase === "failed" ? (
        <>
          <div className="export-bar__status">
            <AlertCircle size={20} className="export-bar__icon is-error" />
            <div className="export-bar__text">
              <div className="export-bar__title">Export failed</div>
              <div className="export-bar__sub export-bar__sub--wrap">{state.message}</div>
            </div>
          </div>
          <div className="export-bar__actions">
            <Button variant="ghost" onClick={onDismiss}>
              Dismiss
            </Button>
            <Button variant="primary" size="lg" icon={<Download size={16} />} onClick={onExport} disabled={!!blocker}>
              Try Again
            </Button>
          </div>
        </>
      ) : (
        <>
          <div className="export-bar__status">
            <div className="export-bar__text">
              <div className="export-bar__summary tnum">{summary}</div>
              {blocker && <div className="export-bar__blocker">{blocker}</div>}
            </div>
          </div>
          <div className="export-bar__actions">
            <Button variant="primary" size="lg" icon={<Download size={16} />} onClick={onExport} disabled={!!blocker} className="export-bar__cta">
              Export Audio
            </Button>
          </div>
        </>
      )}
    </footer>
  );
}

function Running({ state, totalDuration, onCancel }: { state: Extract<ExportState, { phase: "running" }>; totalDuration: number; onCancel: () => void }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(id);
  }, []);
  const elapsed = now - state.startedAt;
  const pct = Math.floor(state.progress * 100);
  // Remaining time is derived from measured throughput, shown once it's meaningful.
  const remaining = state.progress > 0.03 && elapsed > 3000 ? (elapsed * (1 - state.progress)) / state.progress : null;
  return (
    <>
      <div className="export-bar__status export-bar__status--progress">
        <div className="export-bar__progress-head">
          <span className="export-bar__title">{state.cancelling ? "Cancelling…" : "Exporting audio…"}</span>
          <span className="export-bar__pct tnum">{pct}%</span>
        </div>
        <div
          className="progress"
          role="progressbar"
          aria-label="Export progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
        >
          <div className="progress__fill" style={{ transform: `scaleX(${state.progress})` }} />
        </div>
        <div className="export-bar__sub tnum">
          <span>
            Rendered {formatDuration(state.progress * totalDuration)} of {formatDuration(totalDuration)}
          </span>
          <span>· Elapsed {formatElapsed(elapsed)}</span>
          {remaining !== null && <span>· About {formatElapsed(remaining)} left</span>}
        </div>
      </div>
      <div className="export-bar__actions">
        <Button variant="danger" icon={<X size={15} />} onClick={onCancel} disabled={state.cancelling}>
          Cancel
        </Button>
      </div>
    </>
  );
}
