import { useCallback, useMemo, useRef, useState } from "react";
import { api, errorMessage, hasSupportedExtension } from "../lib/api";
import { TRACK_COLORS } from "../lib/colors";
import { getEntitlements } from "../lib/entitlements";
import type { ReadyTrack, Track } from "../lib/types";

export const WAVEFORM_BUCKETS = 800;

interface Notify {
  error: (title: string, detail?: string) => void;
  success: (title: string, detail?: string) => void;
}

let idCounter = 0;
const newId = () => `t${Date.now().toString(36)}${(idCounter++).toString(36)}`;

export function useTracks(notify: Notify) {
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
          rejected.length === 1 ? `“${name}” isn't a supported audio file` : `${rejected.length} files aren't supported audio files`,
          "Supported formats: MP3, WAV, FLAC, M4A and OGG.",
        );
      }
      const limit = getEntitlements().maxTracks;
      const fresh: Track[] = supported.map((path) => ({
        id: newId(),
        path,
        fileName: path.split(/[\\/]/).pop() ?? path,
        colorIndex: colorCursor.current++ % TRACK_COLORS.length,
        status: "loading",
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
              .catch(() => patchTrack(t.id, { peaks: [] }));
          } catch (e) {
            setTracks((ts) => ts.filter((x) => x.id !== t.id));
            notify.error("Couldn't import a file", errorMessage(e));
          }
        }),
      );
      if (added > 0) notify.success(added === 1 ? "Track added" : `${added} tracks added`);
    },
    [notify, patchTrack],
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

  const ready = useMemo(() => tracks.filter((t): t is ReadyTrack => t.status === "ready" && !!t.info), [tracks]);
  const byId = useMemo(() => new Map(ready.map((t) => [t.id, t])), [ready]);
  const loadingCount = tracks.length - ready.length;

  return { tracks, ready, byId, loadingCount, importPaths, remove, move };
}
