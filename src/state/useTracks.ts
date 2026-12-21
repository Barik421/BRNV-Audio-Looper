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

  /** Reads metadata, then the waveform and loudness, of a track already in the list. Returns an error message if it can't be read. */
  const analyze = useCallback(
    async (t: Track): Promise<string | null> => {
      try {
        const info = await api.probeAudio(t.path);
        patchTrack(t.id, { status: "ready", info, fileName: info.fileName });
        api
          .waveform(t.path, WAVEFORM_BUCKETS)
          .then((peaks) => patchTrack(t.id, { peaks }))
          .catch(() => patchTrack(t.id, { peaks: [] }))
          // Loudness is measured after the waveform so the timeline appears first.
          .then(() => api.loudness(t.path))
          .then((loudness) => patchTrack(t.id, { loudness }))
          .catch(() => patchTrack(t.id, { loudness: null }));
        return null;
      } catch (e) {
        setTracks((ts) => ts.filter((x) => x.id !== t.id));
        return errorMessage(e);
      }
    },
    [patchTrack],
  );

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
          const err = await analyze(t);
          if (err) notify.error(tr("toast.importFailed"), tb(err));
          else added++;
        }),
      );
      if (added > 0) notify.success(added === 1 ? tr("toast.trackAdded") : tp("toast.tracksAdded", added));
    },
    [notify, analyze, tr, tp, tb],
  );

  /** Replaces the library with a project's tracks (same ids, so its timeline still matches). Returns the files that are missing. */
  const restore = useCallback(
    async (list: Omit<Track, "status">[]): Promise<string[]> => {
      const fresh: Track[] = list.map((t) => ({ ...t, status: "loading" }));
      setTracks(fresh);
      colorCursor.current = fresh.reduce((m, t) => Math.max(m, t.colorIndex + 1), 0);
      const missing: string[] = [];
      await Promise.all(
        fresh.map(async (t) => {
          if (await analyze(t)) missing.push(t.fileName);
        }),
      );
      return missing;
    },
    [analyze],
  );

  const clear = useCallback(() => {
    setTracks([]);
    colorCursor.current = 0;
  }, []);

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
  /** Puts two tracks in the same group (joining or merging existing groups). */
  const link = useCallback((a: string, b: string) => {
    if (a === b) return;
    setTracks((ts) => {
      const ga = ts.find((t) => t.id === a)?.groupId ?? null;
      const gb = ts.find((t) => t.id === b)?.groupId ?? null;
      const target = ga ?? gb ?? `g${Date.now().toString(36)}`;
      return ts.map((t) => (t.id === a || t.id === b || (gb && t.groupId === gb) || (ga && t.groupId === ga) ? { ...t, groupId: target } : t));
    });
  }, []);
  /** Takes a track out of its group; a group left with one track dissolves. */
  const unlink = useCallback((id: string) => {
    setTracks((ts) => {
      const g = ts.find((t) => t.id === id)?.groupId;
      if (!g) return ts;
      const next = ts.map((t) => (t.id === id ? { ...t, groupId: null } : t));
      const left = next.filter((t) => t.groupId === g);
      return left.length === 1 ? next.map((t) => (t.groupId === g ? { ...t, groupId: null } : t)) : next;
    });
  }, []);

  const ready = useMemo(() => tracks.filter((t): t is ReadyTrack => t.status === "ready" && !!t.info), [tracks]);
  const byId = useMemo(() => new Map(ready.map((t) => [t.id, t])), [ready]);
  const loadingCount = tracks.length - ready.length;

  return { tracks, ready, byId, loadingCount, importPaths, restore, clear, remove, move, setGain, setKeep, link, unlink };
}
