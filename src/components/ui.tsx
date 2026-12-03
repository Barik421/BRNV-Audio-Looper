import { Info } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import "./ui.css";

type Variant = "primary" | "secondary" | "ghost" | "danger";

export function Button({
  variant = "secondary",
  size = "md",
  icon,
  children,
  className = "",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: "sm" | "md" | "lg"; icon?: ReactNode }) {
  const iconOnly = !children;
  return (
    <button
      type="button"
      className={`btn btn--${variant} btn--${size}${iconOnly ? " btn--icon" : ""} ${className}`}
      {...rest}
    >
      {icon}
      {children && <span>{children}</span>}
    </button>
  );
}

export function Spinner({ size = 14, label }: { size?: number; label?: string }) {
  return <span className="spinner" style={{ width: size, height: size }} role={label ? "status" : undefined} aria-label={label} />;
}

const TIP_MARGIN = 8;

/**
 * Hover/focus tooltip. Rendered in a portal with fixed positioning so it is
 * never clipped by scroll containers, and kept inside the window: it shifts
 * away from edges and flips below the trigger when there is no room above.
 */
export function Tooltip({ content, children, side = "top", wide = false }: { content: ReactNode; children: ReactNode; side?: "top" | "bottom"; wide?: boolean }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; placed: "top" | "bottom" } | null>(null);
  const timer = useRef<number>(0);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);

  const show = () => {
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(true), 250);
  };
  const hide = () => {
    window.clearTimeout(timer.current);
    setOpen(false);
    setPos(null);
  };

  useLayoutEffect(() => {
    if (!open || !anchorRef.current || !tipRef.current) return;
    const a = anchorRef.current.getBoundingClientRect();
    const t = tipRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let placed = side;
    if (placed === "top" && a.top - t.height - TIP_MARGIN < 0) placed = "bottom";
    else if (placed === "bottom" && a.bottom + t.height + TIP_MARGIN > vh) placed = "top";
    const top = placed === "top" ? a.top - t.height - TIP_MARGIN : a.bottom + TIP_MARGIN;
    const left = Math.min(Math.max(TIP_MARGIN, a.left + a.width / 2 - t.width / 2), vw - t.width - TIP_MARGIN);
    setPos({ left, top, placed });
  }, [open, side, content]);

  useEffect(() => {
    if (!open) return;
    const close = () => hide();
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
    };
  }, [open]);

  return (
    <span
      ref={anchorRef}
      className="tip-anchor"
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={() => setOpen(true)}
      onBlur={hide}
      onKeyDown={(e) => e.key === "Escape" && hide()}
      aria-describedby={id}
    >
      {children}
      {createPortal(
        <span
          ref={tipRef}
          id={id}
          role="tooltip"
          className={`tip tip--${pos?.placed ?? side}${open && pos ? " tip--open" : ""}${wide ? " tip--wide" : ""}`}
          style={pos ? { left: pos.left, top: pos.top } : { left: -9999, top: -9999 }}
        >
          {content}
        </span>,
        document.body,
      )}
    </span>
  );
}

export function InfoTip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Tooltip content={children}>
      <button type="button" className="info-tip" aria-label={`About ${label}`}>
        <Info size={13} strokeWidth={2} />
      </button>
    </Tooltip>
  );
}

export interface SegmentOption<T extends string> {
  value: T;
  label: ReactNode;
  icon?: ReactNode;
  disabled?: boolean;
}

/** Accessible segmented control (radio group with roving focus). */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  size = "md",
}: {
  value: T;
  options: SegmentOption<T>[];
  onChange: (v: T) => void;
  label: string;
  size?: "md" | "lg";
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const idx = Math.max(0, options.findIndex((o) => o.value === value));
  const onKey = (e: KeyboardEvent) => {
    const dir = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!dir) return;
    e.preventDefault();
    let n = idx;
    for (let k = 0; k < options.length; k++) {
      n = (n + dir + options.length) % options.length;
      if (!options[n].disabled) break;
    }
    onChange(options[n].value);
    refs.current[n]?.focus();
  };
  return (
    <div className={`segmented segmented--${size}`} role="radiogroup" aria-label={label} onKeyDown={onKey}>
      <span
        className="segmented__thumb"
        aria-hidden
        style={{ width: `calc((100% - 4px) / ${options.length})`, transform: `translateX(${idx * 100}%)` }}
      />
      {options.map((o, i) => (
        <button
          key={o.value}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          tabIndex={o.value === value ? 0 : -1}
          disabled={o.disabled}
          className={`segmented__opt${o.value === value ? " is-active" : ""}`}
          onClick={() => onChange(o.value)}
        >
          {o.icon}
          <span>{o.label}</span>
        </button>
      ))}
    </div>
  );
}

export function Slider({
  value,
  min,
  max,
  step = 1,
  onChange,
  label,
  valueText,
  disabled,
}: {
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (v: number) => void;
  label: string;
  valueText?: string;
  disabled?: boolean;
}) {
  const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
  return (
    <input
      className="slider"
      type="range"
      min={min}
      max={max}
      step={step}
      value={value}
      disabled={disabled}
      aria-label={label}
      aria-valuetext={valueText}
      style={{ ["--fill" as string]: `${pct}%` }}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`switch${checked ? " is-on" : ""}`}
      onClick={() => onChange(!checked)}
    >
      <span className="switch__knob" />
    </button>
  );
}

export function Field({ label, hint, children, tip, htmlFor }: { label: string; hint?: ReactNode; children: ReactNode; tip?: ReactNode; htmlFor?: string }) {
  return (
    <div className="field">
      <div className="field__label">
        <label htmlFor={htmlFor}>{label}</label>
        {tip && <InfoTip label={label}>{tip}</InfoTip>}
      </div>
      {children}
      {hint && <div className="field__hint">{hint}</div>}
    </div>
  );
}
