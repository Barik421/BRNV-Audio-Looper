import type { KeyboardEvent, PointerEvent, ReactNode } from "react";
import { useRef } from "react";
import { useI18n } from "../i18n";

/**
 * Vertical splitter between workspace columns. Drag to resize, double-click to
 * restore the default width, arrow keys for keyboard resizing.
 */
export function Splitter({
  label,
  value,
  min,
  max,
  direction,
  onChange,
  onReset,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  /** +1: dragging right makes the panel wider (left panel); -1 for a right panel. */
  direction: 1 | -1;
  onChange: (width: number) => void;
  onReset: () => void;
}) {
  const { t } = useI18n();
  const start = useRef<{ x: number; w: number } | null>(null);
  const onDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { x: e.clientX, w: value };
    document.body.classList.add("is-resizing");
  };
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!start.current) return;
    onChange(clamp(start.current.w + (e.clientX - start.current.x) * direction, min, max));
  };
  const onUp = () => {
    start.current = null;
    document.body.classList.remove("is-resizing");
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 40 : 10;
    if (e.key === "ArrowLeft") onChange(clamp(value - step * direction, min, max));
    else if (e.key === "ArrowRight") onChange(clamp(value + step * direction, min, max));
    else return;
    e.preventDefault();
  };
  return (
    <div
      className="splitter"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(value)}
      tabIndex={0}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onDoubleClick={onReset}
      onKeyDown={onKey}
      title={t("panel.resizeTip")}
    />
  );
}

/** Narrow strip shown in place of a collapsed panel. */
export function CollapsedRail({ label, icon, badge, side, onExpand }: { label: string; icon: ReactNode; badge?: string; side: "left" | "right"; onExpand: () => void }) {
  const { t } = useI18n();
  return (
    <button type="button" className={`rail rail--${side}`} onClick={onExpand} aria-label={t("panel.show", { label })} title={t("panel.show", { label })}>
      <span className="rail__icon">{icon}</span>
      <span className="rail__label">{label}</span>
      {badge && <span className="rail__badge tnum">{badge}</span>}
    </button>
  );
}

function clamp(v: number, lo: number, hi: number) {
  return Math.max(lo, Math.min(hi, v));
}
