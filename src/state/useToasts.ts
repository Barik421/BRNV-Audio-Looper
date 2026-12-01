import { useCallback, useMemo, useState } from "react";

export interface Toast {
  id: number;
  kind: "success" | "error" | "info";
  title: string;
  detail?: string;
}

let nextId = 1;

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const dismiss = useCallback((id: number) => setToasts((ts) => ts.filter((t) => t.id !== id)), []);

  const push = useCallback(
    (kind: Toast["kind"], title: string, detail?: string) => {
      const id = nextId++;
      setToasts((ts) => [...ts.slice(-3), { id, kind, title, detail }]);
      // Errors stay a little longer so they can be read.
      window.setTimeout(() => dismiss(id), kind === "error" ? 7000 : 3500);
    },
    [dismiss],
  );

  const notify = useMemo(
    () => ({
      success: (title: string, detail?: string) => push("success", title, detail),
      error: (title: string, detail?: string) => push("error", title, detail),
      info: (title: string, detail?: string) => push("info", title, detail),
    }),
    [push],
  );

  return { toasts, notify, dismiss };
}
