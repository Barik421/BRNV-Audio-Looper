import { Copy, Play, RotateCcw, SquareTerminal, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n";
import { Button } from "./ui";

interface Props {
  open: boolean;
  onClose: () => void;
  /** The command for the app's current state. */
  current: string;
  /** Applies a command to the app; resolves to an error message, or null when done. */
  onApply: (text: string) => Promise<string | null>;
  onCopy: (text: string) => void;
}

/**
 * The in-app command line: shows the current settings as a command and takes
 * one back (typed, or pasted from a script or an AI) to set up the app.
 */
export function CommandDialog({ open, onClose, current, onApply, onCopy }: Props) {
  const { t } = useI18n();
  const ref = useRef<HTMLDialogElement>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(current);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      setText(current);
      setError(null);
      d.showModal();
      requestAnimationFrame(() => area.current?.focus());
    }
    if (!open && d.open) d.close();
    // Only refreshed when the window opens, so typing isn't overwritten.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const apply = async () => {
    if (busy) return;
    setBusy(true);
    const err = await onApply(text);
    setBusy(false);
    setError(err);
    if (!err) onClose();
  };

  return (
    <dialog ref={ref} className="dialog dialog--wide cmd-dialog" aria-labelledby="cmd-title" onClose={onClose} onCancel={onClose}>
      <div className="dialog__head">
        <h2 id="cmd-title" className="dialog__title cmd-dialog__title">
          <SquareTerminal size={17} /> {t("cmd.title")}
        </h2>
        <Button variant="ghost" size="sm" icon={<X size={15} />} aria-label={t("set.close")} onClick={onClose} />
      </div>
      <div className="dialog__body">
        <p className="cmd-dialog__intro">{t("cmd.intro")}</p>
        <textarea
          ref={area}
          className={`input cmd-dialog__text${error ? " is-invalid" : ""}`}
          spellCheck={false}
          value={text}
          aria-label={t("cmd.title")}
          onChange={(e) => {
            setText(e.target.value);
            setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              void apply();
            }
          }}
        />
        {error ? <div className="cmd-dialog__error" role="alert">{error}</div> : <div className="cmd-dialog__hint">{t("cmd.hint")}</div>}
      </div>
      <div className="dialog__foot">
        <Button variant="ghost" icon={<RotateCcw size={14} />} onClick={() => (setText(current), setError(null))} disabled={text === current}>
          {t("cmd.reset")}
        </Button>
        <span className="dialog__spacer" />
        <Button variant="secondary" icon={<Copy size={14} />} onClick={() => onCopy(text)}>
          {t("cmd.copy")}
        </Button>
        <Button variant="primary" icon={<Play size={14} />} onClick={() => void apply()} disabled={busy || text.trim() === "" || text === current}>
          {t("cmd.apply")} · Ctrl+Enter
        </Button>
      </div>
    </dialog>
  );
}
