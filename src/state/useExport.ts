import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import type { Encoding, ExportProgressEvent, ExportResult, MixSpec } from "../lib/types";

export type ExportState =
  | { phase: "idle" }
  | { phase: "running"; jobId: string; progress: number; startedAt: number; cancelling: boolean }
  | { phase: "completed"; result: Extract<ExportResult, { status: "completed" }> }
  | { phase: "cancelled"; elapsedMs: number }
  | { phase: "failed"; message: string };

export function useExport() {
  const [state, setState] = useState<ExportState>({ phase: "idle" });
  const jobRef = useRef<string | null>(null);

  useEffect(() => {
    const un = listen<ExportProgressEvent>("export-progress", (e) => {
      const p = e.payload;
      if (p.jobId !== jobRef.current) return;
      setState((s) => (s.phase === "running" && s.jobId === p.jobId ? { ...s, progress: p.totalFrames ? p.framesWritten / p.totalFrames : 0 } : s));
    });
    return () => {
      void un.then((f) => f());
    };
  }, []);

  const start = useCallback(async (mix: MixSpec, encoding: Encoding, folder: string, fileName: string) => {
    const jobId = crypto.randomUUID();
    jobRef.current = jobId;
    setState({ phase: "running", jobId, progress: 0, startedAt: Date.now(), cancelling: false });
    try {
      const result = await api.startExport({ jobId, mix, encoding, folder, fileName });
      if (jobRef.current !== jobId) return result;
      setState(result.status === "completed" ? { phase: "completed", result } : { phase: "cancelled", elapsedMs: result.elapsedMs });
      return result;
    } catch (e) {
      if (jobRef.current === jobId) setState({ phase: "failed", message: errorMessage(e) });
      return null;
    } finally {
      if (jobRef.current === jobId) jobRef.current = null;
    }
  }, []);

  const cancel = useCallback(() => {
    const id = jobRef.current;
    if (!id) return;
    setState((s) => (s.phase === "running" ? { ...s, cancelling: true } : s));
    void api.cancelExport(id);
  }, []);

  const reset = useCallback(() => setState({ phase: "idle" }), []);

  return { state, start, cancel, reset };
}
