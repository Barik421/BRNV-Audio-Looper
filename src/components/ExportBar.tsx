import { AlertCircle, CheckCircle2, Download, FolderOpen, Play, X, XCircle } from "lucide-react";
import { useEffect, useState } from "react";
import { formatBytes, formatDuration, formatElapsed } from "../lib/format";
import type { ExportState } from "../state/useExport";
import { Button, Tooltip } from "./ui";
import { useI18n } from "../i18n";
import "./ExportBar.css";

interface Props {
  /** Narrow form for the collapsed settings rail. */
  compact?: boolean;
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

export function ExportBar({ compact, state, summary, blocker, totalDuration, onExport, onCancel, onDismiss, onOpenFolder, onPlayResult }: Props) {
  const { t, tb } = useI18n();
  if (compact) {
    const pct = state.phase === "running" ? Math.floor(state.progress * 100) : 0;
    return (
      <footer className="export-bar export-bar--compact" aria-live="polite">
        {state.phase === "running" ? (
          <>
            <span className="export-bar__pct tnum">{pct}%</span>
            <Tooltip content={t("bar.cancel")} side="top">
              <Button variant="danger" size="sm" icon={<X size={14} />} aria-label={t("bar.cancel")} onClick={onCancel} disabled={state.cancelling} />
            </Tooltip>
          </>
        ) : (
          <Tooltip content={blocker ?? `${t("bar.export")} · ${summary}`} side="top">
            <Button variant="primary" icon={<Download size={16} />} aria-label={t("bar.export")} onClick={onExport} disabled={!!blocker} />
          </Tooltip>
        )}
      </footer>
    );
  }
  return (
    <footer className={`export-bar export-bar--${state.phase}`} aria-live="polite">
      {state.phase === "running" ? (
        <Running state={state} totalDuration={totalDuration} onCancel={onCancel} />
      ) : state.phase === "completed" ? (
        <>
          <div className="export-bar__status">
            <CheckCircle2 size={20} className="export-bar__icon is-success" />
            <div className="export-bar__text">
              <div className="export-bar__title">{t("bar.success")}</div>
              <div className="export-bar__sub tnum">
                <span className="export-bar__file" title={state.result.path}>
                  {state.result.fileName}
                </span>
                <span>· {formatDuration(state.result.duration)}</span>
                <span>· {formatBytes(state.result.sizeBytes)}</span>
                <span>· {t("bar.renderedIn", { time: formatElapsed(state.result.elapsedMs) })}</span>
              </div>
            </div>
          </div>
          <div className="export-bar__actions">
            <Button variant="ghost" icon={<Play size={14} />} onClick={() => onPlayResult(state.result.path)}>
              {t("bar.play")}
            </Button>
            <Button variant="secondary" icon={<FolderOpen size={15} />} onClick={() => onOpenFolder(state.result.path)}>
              {t("bar.openFolder")}
            </Button>
            <Button variant="ghost" icon={<X size={15} />} aria-label={t("bar.dismiss")} onClick={onDismiss} />
          </div>
        </>
      ) : state.phase === "cancelled" ? (
        <>
          <div className="export-bar__status">
            <XCircle size={20} className="export-bar__icon is-muted" />
            <div className="export-bar__text">
              <div className="export-bar__title">{t("bar.cancelled")}</div>
              <div className="export-bar__sub">{t("bar.cancelledText")}</div>
            </div>
          </div>
          <div className="export-bar__actions">
            <Button variant="ghost" onClick={onDismiss}>
              {t("bar.dismiss")}
            </Button>
            <Button variant="primary" size="lg" icon={<Download size={16} />} onClick={onExport} disabled={!!blocker}>
              {t("bar.exportAgain")}
            </Button>
          </div>
        </>
      ) : state.phase === "failed" ? (
        <>
          <div className="export-bar__status">
            <AlertCircle size={20} className="export-bar__icon is-error" />
            <div className="export-bar__text">
              <div className="export-bar__title">{t("bar.failed")}</div>
              <div className="export-bar__sub export-bar__sub--wrap">{tb(state.message)}</div>
            </div>
          </div>
          <div className="export-bar__actions">
            <Button variant="ghost" onClick={onDismiss}>
              {t("bar.dismiss")}
            </Button>
            <Button variant="primary" size="lg" icon={<Download size={16} />} onClick={onExport} disabled={!!blocker}>
              {t("bar.tryAgain")}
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
              {t("bar.export")}
            </Button>
          </div>
        </>
      )}
    </footer>
  );
}

function Running({ state, totalDuration, onCancel }: { state: Extract<ExportState, { phase: "running" }>; totalDuration: number; onCancel: () => void }) {
  const { t } = useI18n();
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
          <span className="export-bar__title">{state.cancelling ? t("bar.cancelling") : t("bar.exporting")}</span>
          <span className="export-bar__pct tnum">{pct}%</span>
        </div>
        <div
          className="progress"
          role="progressbar"
          aria-label={t("bar.progress")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct}
        >
          <div className="progress__fill" style={{ transform: `scaleX(${state.progress})` }} />
        </div>
        <div className="export-bar__sub tnum">
          <span>
            {t("bar.rendered", { done: formatDuration(state.progress * totalDuration), total: formatDuration(totalDuration) })}
          </span>
          <span>· {t("bar.elapsed", { time: formatElapsed(elapsed) })}</span>
          {remaining !== null && <span>· {t("bar.left", { time: formatElapsed(remaining) })}</span>}
        </div>
      </div>
      <div className="export-bar__actions">
        <Button variant="danger" icon={<X size={15} />} onClick={onCancel} disabled={state.cancelling}>
          {t("bar.cancel")}
        </Button>
      </div>
    </>
  );
}
