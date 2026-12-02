import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { useI18n } from "../i18n";
import type { Toast } from "../state/useToasts";

export function Toasts({ toasts, onDismiss }: { toasts: Toast[]; onDismiss: (id: number) => void }) {
  const { t, tb } = useI18n();
  return (
    <div className="toasts" aria-live="polite" aria-relevant="additions">
      {toasts.map((toast) => (
        <div key={toast.id} className={`toast toast--${toast.kind}`} role={toast.kind === "error" ? "alert" : "status"}>
          {toast.kind === "success" ? <CheckCircle2 size={16} /> : toast.kind === "error" ? <AlertCircle size={16} /> : <Info size={16} />}
          <div className="toast__body">
            <div className="toast__title">{toast.title}</div>
            {toast.detail && <div className="toast__detail">{tb(toast.detail)}</div>}
          </div>
          <button type="button" className="toast__close" aria-label={t("toast.dismiss")} onClick={() => onDismiss(toast.id)}>
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
