import { useCallback, useMemo, useRef, useState } from "react";
import { api, errorMessage, hasSupportedExtension } from "../lib/api";
import { TRACK_COLORS } from "../lib/colors";
import { getEntitlements } from "../lib/entitlements";
import type { I18n } from "../i18n";
import type { ReadyTrack, Track } from "../lib/types";

export const WAVEFORM_BUCKETS = 800;

interface Notify {
  error: (title: string, detail?: string) => void;
  success: (title: string, detail?: string) => void;
}

let idCounter = 0;
const newId = () => `t${Date.now().toString(36)}${(idCounter++).toString(36)}`;

export function useTracks(notify: Notify, i18n: Pick<I18n, "t" | "tp" | "tb">) {
  const { t: tr, tp, tb } = i18n;
  const [tracks, setTracks] = useState<Track[]>([]);
  const colorCursor = useRef(0);

  const patchTrack = useCallback((id: string, p: Partial<Track>) => {
    setTracks((ts) => ts.map((t) => (t.id === id ? { ...t, ...p } : t)));
  }, []);

  const importPaths = useCallback(
    async (paths: string[]) => {
      const supported = paths.filter(hasSupportedExtension);
      const rejected = paths.filter((p) => !hasSupportedExtension(p));
      if (rejected.length) {
        const name = rejected[0].split(/[\\/]/).pop();
        notify.error(
          rejected.length === 1 ? tr("toast.unsupportedOne", { name: name ?? "" }) : tr("toast.unsupportedMany", { count: rejected.length }),
          tr("toast.supportedFormats"),
        );
      }
      const limit = getEntitlements().maxTracks;
      const fresh: Track[] = supported.map((path) => ({
        id: newId(),
        path,
        fileName: path.split(/[\\/]/).pop() ?? path,
        colorIndex: colorCursor.current++ % TRACK_COLORS.length,
        status: "loading",
        gainDb: 0,
      }));
      setTracks((ts) => [...ts, ...fresh].slice(0, limit));

      let added = 0;
      await Promise.all(
        fresh.map(async (t) => {
          try {
            const info = await api.probeAudio(t.path);
            patchTrack(t.id, { status: "ready", info, fileName: info.fileName });
            added++;
            api
              .waveform(t.path, WAVEFORM_BUCKETS)
              .then((peaks) => patchTrack(t.id, { peaks }))
              .catch(() => patchTrack(t.id, { peaks: [] }))
              // Loudness is measured after the waveform so the timeline appears first.
              .then(() => api.loudness(t.path))
              .then((loudness) => patchTrack(t.id, { loudness }))
              .catch(() => patchTrack(t.id, { loudness: null }));
          } catch (e) {
            setTracks((ts) => ts.filter((x) => x.id !== t.id));
            notify.error(tr("toast.importFailed"), tb(errorMessage(e)));
          }
        }),
      );
      if (added > 0) notify.success(added === 1 ? tr("toast.trackAdded") : tp("toast.tracksAdded", added));
    },
    [notify, patchTrack, tr, tp, tb],
  );

  const remove = useCallback((id: string) => setTracks((ts) => ts.filter((t) => t.id !== id)), []);

  const move = useCallback((from: number, to: number) => {
    setTracks((ts) => {
      if (from === to || from < 0 || to < 0 || from >= ts.length || to >= ts.length) return ts;
      const next = ts.slice();
      const [it] = next.splice(from, 1);
      next.splice(to, 0, it);
      return next;
    });
  }, []);

  const setGain = useCallback((id: string, gainDb: number) => patchTrack(id, { gainDb }), [patchTrack]);
  const setKeep = useCallback((id: string, keep: [number, number][] | null) => patchTrack(id, { keep }), [patchTrack]);
  const toggleLink = useCallback((id: string) => setTracks((ts) => ts.map((t) => (t.id === id ? { ...t, linkNext: !t.linkNext } : t))), []);

  const ready = useMemo(() => tracks.filter((t): t is ReadyTrack => t.status === "ready" && !!t.info), [tracks]);
  const byId = useMemo(() => new Map(ready.map((t) => [t.id, t])), [ready]);
  const loadingCount = tracks.length - ready.length;

  return { tracks, ready, byId, loadingCount, importPaths, remove, move, setGain, setKeep, toggleLink };
}
