import { getVersion } from "@tauri-apps/api/app";
import { resolveResource } from "@tauri-apps/api/path";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import { openPath, revealItemInDir } from "@tauri-apps/plugin-opener";
import { AlertTriangle, Library, RefreshCw, SlidersHorizontal } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrangementView, type Range } from "./components/ArrangementView";
import { ExportBar } from "./components/ExportBar";
import { ExportSettings } from "./components/ExportSettings";
import { Header } from "./components/Header";
import { ModePanel } from "./components/ModePanel";
import { CollapsedRail, Splitter } from "./components/Panels";
import { SettingsDialog } from "./components/SettingsDialog";
import { Toasts } from "./components/Toasts";
import { TrackLibrary } from "./components/TrackLibrary";
import { Button } from "./components/ui";
import { api, errorMessage, SUPPORTED_EXTENSIONS } from "./lib/api";
import { bedArrangement, buildArrangement, cutTimeline, insertAt, insertSilence, maxCrossfadeFor, moveEntry, newSeed, rangeSpec, removeAt, setSilenceLength, setTransitionXf, SILENCE_ID, transitionPreviewSpec, type BedLayer, type MixOptions } from "./lib/arrangement";
import { cutOut } from "./lib/edit";
import { TrackEditor } from "./components/TrackEditor";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { OrderEntry, ReadyTrack } from "./lib/types";
import { formatDuration, formatLongDuration } from "./lib/format";
import { I18nProvider, resolveLanguage, setCurrentLang, translate, translateBackend, translatePlural } from "./i18n";
import type { StringKey } from "./i18n/strings";
import { DURATION_PRESETS } from "./state/useSettings";
import type { Encoding, EngineStatus, PlaybackMode } from "./lib/types";
import { useExport } from "./state/useExport";
import { LAYOUT_LIMITS, useLayout } from "./state/useLayout";
import { useMixPlayer } from "./state/useMixPlayer";
import { usePlayer } from "./state/usePlayer";
import { DEFAULT_SETTINGS, useSettings } from "./state/useSettings";
import { useToasts } from "./state/useToasts";
import { useTracks } from "./state/useTracks";

const LAST_VERSION_KEY = "brnv.audio-looper.last-version";

function isTyping(t: EventTarget | null) {
  return t instanceof HTMLInputElement || t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement;
}
/** Space on these activates them; don't steal it for play/pause. */
function isActivatable(t: EventTarget | null) {
  return t instanceof HTMLElement && !!t.closest("button, [role=radio], [role=switch], [role=separator], a");
}

export default function App() {
  const { toasts, notify, dismiss } = useToasts();
  const { settings, update, patch } = useSettings();
  const lang = resolveLanguage(settings.language);
  setCurrentLang(lang); // formatters used below read the current language
  const i18n = useMemo(
    () => ({
      t: (k: StringKey, v?: Record<string, string | number>) => translate(lang, k, v),
      tp: (b: string, n: number, v?: Record<string, string | number>) => translatePlural(lang, b, n, v),
      tb: (m: string) => translateBackend(lang, m),
    }),
    [lang],
  );
  const { t } = i18n;
  const MODE_LABEL: Record<PlaybackMode, string> = { sequential: t("mode.sequential"), random: t("mode.random"), smart: t("mode.smart") };
  const { tracks, ready, byId, loadingCount, importPaths, remove, move, setGain, setKeep, link, unlink } = useTracks(notify, i18n);
  const playerText = useMemo(() => ({ playbackFailed: t("toast.playbackFailed"), previewFailed: t("toast.previewFailed") }), [t]);
  const player = usePlayer(notify.error, playerText);
  const exporter = useExport();
  const layout = useLayout();

  const [version, setVersion] = useState("");
  const [engine, setEngine] = useState<EngineStatus | null>(null);
  const [seed, setSeed] = useState(newSeed);
  const [customOrder, setCustomOrderRaw] = useState<OrderEntry[] | null>(null);
  // Timeline edits can be undone with Ctrl+Z.
  const orderHistory = useRef<(OrderEntry[] | null)[]>([]);
  const setCustomOrder = useCallback((next: OrderEntry[] | null) => {
    setCustomOrderRaw((prev) => {
      if (prev !== next) orderHistory.current = [...orderHistory.current.slice(-49), prev];
      return next;
    });
  }, []);
  const undoOrder = useCallback(() => {
    const prev = orderHistory.current.pop();
    if (prev === undefined) return false;
    setCustomOrderRaw(prev);
    return true;
  }, []);
  const [linkingFrom, setLinkingFrom] = useState<string | null>(null);
  const [selectedItem, setSelectedItem] = useState<number | null>(null);
  const [libDrag, setLibDrag] = useState<{ trackId: string; name: string; clientX: number; clientY: number } | null>(null);
  const dropTimeRef = useRef<((x: number, y: number) => number | null) | null>(null);
  const scrubWasPlaying = useRef(false);
  const [range, setRange] = useState<Range | null>(null);
  const [useRange, setUseRange] = useState(false);
  const [selectedTrack, setSelectedTrack] = useState<string | null>(null);
  const [dragActive, setDragActive] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [folderMissing, setFolderMissing] = useState(false);
  const [durationValid, setDurationValid] = useState(true);
  const [fileName, setFileName] = useState("");
  const fileNameEdited = useRef(false);

  const exporting = exporter.state.phase === "running";
  const engineReady = engine?.available === true;

  // ---------- startup ----------
  const checkEngine = useCallback(() => {
    api.engineStatus().then(setEngine).catch((e) => setEngine({ available: false, ffmpegVersion: null, message: errorMessage(e) }));
  }, []);
  useEffect(() => {
    getVersion()
      .then((v) => {
        setVersion(v);
        // Store/installer updates replace the app; tell the user once.
        const last = localStorage.getItem(LAST_VERSION_KEY);
        if (last && last !== v) notify.info(t("toast.updated", { version: v }), t("toast.updatedDetail"));
        localStorage.setItem(LAST_VERSION_KEY, v);
      })
      .catch(() => {});
    checkEngine();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkEngine, notify]);

  useEffect(() => {
    if (settings.folder) {
      api.folderExists(settings.folder).then((ok) => setFolderMissing(!ok));
    } else {
      api.defaultExportFolder().then((f) => f && update("folder", f));
    }
  }, [settings.folder, update]);
  // The folder may be created, renamed or deleted while the app is open:
  // check again whenever the user comes back to the window.
  useEffect(() => {
    if (!settings.folder) return;
    const folder = settings.folder;
    const recheck = () => void api.folderExists(folder).then((ok) => setFolderMissing(!ok));
    window.addEventListener("focus", recheck);
    return () => window.removeEventListener("focus", recheck);
  }, [settings.folder]);

  // ---------- arrangement ----------
  const targetSeconds = settings.durationMinutes * 60;
  const arrangement = useMemo(
    () => buildArrangement(ready, settings.mode, seed, settings.crossfade, targetSeconds, customOrder),
    [ready, settings.mode, seed, settings.crossfade, targetSeconds, customOrder],
  );
  const maxXf = maxCrossfadeFor(ready);
  useEffect(() => {
    setSelectedItem((i) => (i !== null && i < arrangement.items.length && arrangement.items[i].start < arrangement.totalDuration ? i : null));
  }, [arrangement]);
  const shortest = useMemo(() => {
    if (!ready.length) return null;
    const t = ready.reduce((a, b) => (a.info.duration <= b.info.duration ? a : b));
    return { name: t.fileName, duration: t.info.duration };
  }, [ready]);
  const fadeOut = settings.fadeOutEnabled ? settings.fadeOutSeconds : 0;
  const [bed, setBed] = useState<BedLayer | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [maximized, setMaximized] = useState(false);
  const bedArr = useMemo(() => (bed ? bedArrangement(bed, settings.durationMinutes * 60) : null), [bed, settings.durationMinutes]);
  const mixOpts: MixOptions = useMemo(
    () => ({
      sampleRate: settings.sampleRate,
      fadeIn: settings.fadeInSeconds,
      fadeOut,
      masterGainDb: settings.masterGainDb,
      matchLoudness: settings.matchLoudness,
      bed,
    }),
    [settings.sampleRate, settings.fadeInSeconds, fadeOut, settings.masterGainDb, settings.matchLoudness, bed],
  );

  // Mode changes and reshuffles replace a hand-edited order.
  const setMode = (m: PlaybackMode) => {
    setCustomOrder(null);
    update("mode", m);
  };
  const reshuffle = () => {
    setCustomOrder(null);
    setSeed(newSeed());
  };
  const moveTrack = (from: number, to: number) => {
    setCustomOrder(null);
    move(from, to);
  };

  // Keep the render range inside the mix.
  useEffect(() => {
    setRange((r) => {
      if (!r) return r;
      if (r.from >= targetSeconds - 1) return null;
      return r.to > targetSeconds ? { ...r, to: targetSeconds } : r;
    });
  }, [targetSeconds]);
  const changeRange = useCallback((r: Range | null) => {
    setRange(r);
    setUseRange(!!r);
  }, []);
  const rangeActive = !!range && useRange;

  // Default file name follows the settings until the user types their own.
  const autoName = rangeActive
    ? `${t("file.mix")} - ${MODE_LABEL[settings.mode]} - ${formatDuration(range!.from).replace(/:/g, ".")} ${t("file.to")} ${formatDuration(range!.to).replace(/:/g, ".")}`
    : `${t("file.mix")} - ${MODE_LABEL[settings.mode]} - ${formatLongDuration(targetSeconds)}`;
  useEffect(() => {
    if (!fileNameEdited.current) setFileName(autoName);
  }, [autoName]);

  // ---------- playback ----------
  const buildRange = useCallback(
    (from: number, to: number) => rangeSpec(arrangement, byId, from, to, mixOpts),
    [arrangement, byId, mixOpts],
  );
  const mix = useMixPlayer({ total: targetSeconds, sampleRate: settings.sampleRate, build: buildRange, onError: notify.error, errorTitle: t("toast.playbackStopped") });

  const playPause = useCallback(() => {
    if (mix.state.playing) mix.pause();
    else {
      player.stop();
      mix.play();
    }
  }, [mix, player]);

  // A changed sequence makes previews stale; a playing mix continues from the
  // same position with the new arrangement. Waveforms arriving later
  // re-create `ready` but do not change this key.
  const sequenceKey = useMemo(
    () =>
      JSON.stringify([
        arrangement.crossfade,
        arrangement.totalDuration,
        arrangement.items.map((i) => i.trackId),
        ready.map((r) => [r.id, r.gainDb, r.keep, r.loudness]),
        { ...mixOpts, bed: bed ? [bed.track.id, bed.gainDb] : null },
      ]),
    [arrangement, ready, mixOpts, bed],
  );
  const { stop: stopPlayer } = player;
  const live = useRef({ transition: false, mixPlaying: false, play: mix.play, position: mix.positionRef });
  live.current = { transition: player.state.target?.kind === "transition", mixPlaying: mix.state.playing, play: mix.play, position: mix.positionRef };
  const firstKey = useRef(true);
  useEffect(() => {
    if (firstKey.current) {
      firstKey.current = false;
      return;
    }
    if (live.current.transition) stopPlayer();
    if (live.current.mixPlaying) live.current.play(live.current.position.current);
  }, [sequenceKey, stopPlayer]);

  const previewTransition = useCallback(
    (index: number) => {
      const tr = arrangement.transitions.find((t) => t.index === index);
      if (!tr) return;
      if (mix.state.playing) mix.pause();
      const { spec, timelineStart } = transitionPreviewSpec(arrangement, tr, byId, mixOpts);
      void player.playTransition(index, spec, timelineStart);
    },
    [arrangement, byId, mixOpts, player, mix],
  );
  const playTrack = (id: string, path: string) => {
    if (mix.state.playing) mix.pause();
    player.playTrack(id, path);
  };

  // ---------- import ----------
  const addAudio = useCallback(async () => {
    const picked = await open({
      multiple: true,
      directory: false,
      title: t("dialog.addAudio"),
      filters: [{ name: t("dialog.audioFiles"), extensions: [...SUPPORTED_EXTENSIONS] }],
    });
    if (picked) void importPaths(Array.isArray(picked) ? picked : [picked]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [importPaths, lang]);

  const canImport = engineReady && !exporting;
  const paste = useCallback(async () => {
    if (!canImport) return;
    const paths = await api.clipboardPaths().catch(() => [] as string[]);
    if (paths.length === 0) {
      notify.info(t("toast.nothingToPaste"), t("toast.nothingToPasteDetail"));
      return;
    }
    void importPaths(paths);
  }, [canImport, importPaths, notify, t]);

  const canImportRef = useRef(canImport);
  canImportRef.current = canImport;
  useEffect(() => {
    const un = getCurrentWebview().onDragDropEvent((event) => {
      const p = event.payload;
      if (p.type === "enter" || p.type === "over") setDragActive(canImportRef.current);
      else if (p.type === "leave") setDragActive(false);
      else if (p.type === "drop") {
        setDragActive(false);
        if (!canImportRef.current || !p.paths.length) return;
        const dpr = window.devicePixelRatio || 1;
        const target = document.elementFromPoint(p.position.x / dpr, p.position.y / dpr);
        if (target?.closest(".bed-bar, .bed-drop")) void setBedRef.current(p.paths[0]);
        else void importPaths(p.paths);
      }
    });
    return () => {
      void un.then((f) => f());
    };
  }, [importPaths]);

  const removeTrack = useCallback(
    (id: string) => {
      remove(id);
      if (selectedTrack === id) setSelectedTrack(null);
    },
    [remove, selectedTrack],
  );

  // ---------- background layer ----------
  const setBedFromPath = useCallback(async (picked: string) => {
    try {
      const info = await api.probeAudio(picked);
      const track: ReadyTrack = { id: "bed", path: picked, fileName: info.fileName, colorIndex: 0, status: "ready", info, gainDb: 0 };
      setBed({ track, gainDb: -6, crossfade: Math.min(5, Math.floor(info.duration / 2)) });
      api.waveform(picked, 800).then((peaks) => setBed((b) => (b && b.track.path === picked ? { ...b, track: { ...b.track, peaks } } : b))).catch(() => {});
    } catch (e) {
      notify.error(t("toast.importFailed"), translateBackend(lang, errorMessage(e)));
    }
  }, [notify, t, lang]);
  const addBed = useCallback(async () => {
    if (!canImport) return;
    const picked = await open({ multiple: false, directory: false, title: t("dialog.addBed"), filters: [{ name: t("dialog.audioFiles"), extensions: [...SUPPORTED_EXTENSIONS] }] });
    if (typeof picked === "string") void setBedFromPath(picked);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canImport, t, setBedFromPath]);
  const setBedRef = useRef(setBedFromPath);
  setBedRef.current = setBedFromPath;

  // ---------- export ----------
  const chooseFolder = useCallback(async () => {
    const dir = await open({ directory: true, multiple: false, title: t("dialog.chooseFolder"), defaultPath: settings.folder ?? undefined });
    if (typeof dir === "string") update("folder", dir);
  }, [settings.folder, update, t]);

  const blocker = !engine
    ? t("block.checking")
    : !engine.available
      ? t("block.engine")
      : ready.length === 0
        ? t("block.noTracks")
        : loadingCount > 0
          ? t("block.loading")
          : !durationValid
            ? t("block.duration")
            : !settings.folder || folderMissing
              ? t("block.folder")
              : !fileName.trim()
                ? t("block.fileName")
                : null;

  const encoding: Encoding = settings.format === "mp3" ? { kind: "mp3", bitrate: settings.mp3Bitrate } : { kind: "wav", bitDepth: settings.wavBitDepth };
  const exportFrom = rangeActive ? range!.from : 0;
  const exportTo = rangeActive ? range!.to : targetSeconds;

  const startExport = useCallback(async () => {
    if (blocker || exporting || !settings.folder) return;
    if (!(await api.folderExists(settings.folder))) {
      setFolderMissing(true);
      return;
    }
    player.stop();
    if (mix.state.playing) mix.pause();
    const spec = rangeSpec(arrangement, byId, exportFrom, exportTo, mixOpts);
    const result = await exporter.start(spec, encoding, settings.folder, fileName.trim());
    if (result?.status === "completed") notify.success(t("toast.exportComplete"), result.fileName);
  }, [blocker, exporting, settings, player, mix, arrangement, byId, exportFrom, exportTo, mixOpts, exporter, encoding, fileName, notify, t]);

  const qualityLabel = settings.format === "mp3" ? `MP3 ${settings.mp3Bitrate} kbps` : `WAV ${settings.wavBitDepth}-bit`;
  const lengthLabel = rangeActive
    ? t("bar.summaryRange", { from: formatDuration(exportFrom), to: formatDuration(exportTo), length: formatDuration(exportTo - exportFrom) })
    : formatLongDuration(targetSeconds);
  const summary = `${lengthLabel} · ${qualityLabel} · ${t("bar.summaryCrossfade", { xf: arrangement.crossfade })} · ${customOrder ? t("mode.custom") : MODE_LABEL[settings.mode]}${
    settings.fadeOutEnabled ? ` · ${t("bar.summaryFade", { n: settings.fadeOutSeconds })}` : ""
  }`;

  // ---------- selections ----------
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const el = e.target as Element | null;
      if (!el || !el.closest) return;
      // Controls, rows, the timeline and dialogs manage their own selection.
      if (el.closest("button, input, select, textarea, a, label, [role=slider], [role=radio], [role=switch], [role=separator], .track, .sequence__row, .arrangement__canvas, .minimap, dialog, .export-settings, .export-bar, .toast, .tip")) return;
      setSelectedTrack(null);
      setSelectedItem(null);
      setRange(null);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, []);

  /** Removes one play from the mix (ripple) and says so — the mix refills to its length. */
  const removePlay = (i: number) => {
    const it = arrangement.items[i];
    if (!it) return;
    setCustomOrder(removeAt(arrangement, i));
    setSelectedItem(null);
    notify.info(t("toast.removedPlay", { name: it.trackId === SILENCE_ID ? t("arr.silence") : (byId.get(it.trackId)?.fileName ?? "") }), t("toast.undoHint"));
  };

  // ---------- library → timeline drag ----------
  const onLibDrag = useCallback((d: { trackId: string; name: string; clientX: number; clientY: number } | null) => setLibDrag(d), []);
  const onLibDrop = useCallback(
    (trackId: string, clientX: number, clientY: number) => {
      setLibDrag(null);
      const time = dropTimeRef.current?.(clientX, clientY);
      if (time == null || !byId.has(trackId)) return;
      setCustomOrder(insertAt(arrangement, trackId, time));
    },
    [arrangement, byId],
  );

  // ---------- keyboard shortcuts ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || settingsOpen) return;
      const typing = isTyping(e.target);
      // Physical key codes, so shortcuts work in any keyboard layout
      // (with a Ukrainian layout Ctrl+V arrives as key "м").
      const k = e.code;
      if (e.ctrlKey && k === "KeyO" && canImport) {
        e.preventDefault();
        void addAudio();
      } else if (e.ctrlKey && k === "KeyV" && !typing) {
        e.preventDefault();
        void paste();
      } else if (e.ctrlKey && k === "KeyZ" && !typing) {
        e.preventDefault();
        if (undoOrder()) notify.info(t("toast.undone"));
      } else if (e.ctrlKey && k === "KeyE" && !typing) {
        e.preventDefault();
        void startExport();
      } else if (typing || e.ctrlKey || e.altKey || e.metaKey) {
        if (e.altKey && selectedTrack && (e.key === "ArrowUp" || e.key === "ArrowDown") && !typing) {
          const i = tracks.findIndex((t) => t.id === selectedTrack);
          e.preventDefault();
          moveTrack(i, i + (e.key === "ArrowUp" ? -1 : 1));
        }
      } else if (e.key === " " && !isActivatable(e.target) && ready.length > 0) {
        e.preventDefault();
        playPause();
      } else if (k === "KeyI" && ready.length > 0) {
        const t = mix.positionRef.current;
        changeRange({ from: Math.round(t * 10) / 10, to: range && range.to > t + 1 ? range.to : targetSeconds });
      } else if (k === "KeyO" && ready.length > 0) {
        const t = mix.positionRef.current;
        changeRange({ from: range && range.from < t - 1 ? range.from : 0, to: Math.round(t * 10) / 10 });
      } else if (e.code === "KeyF" && ready.length > 0) {
        setMaximized((m) => !m);
      } else if (e.key === "F11") {
        e.preventDefault();
        const w = getCurrentWindow();
        void w.isFullscreen().then((f) => w.setFullscreen(!f));
      } else if (e.key === "Home") {
        mix.seek(0);
      } else if ((e.key === "Delete" || e.key === "Backspace") && selectedItem !== null && !exporting) {
        e.preventDefault();
        removePlay(selectedItem);
      } else if ((e.key === "Delete" || e.key === "Backspace") && selectedTrack && !exporting) {
        e.preventDefault();
        removeTrack(selectedTrack);
      } else if (e.key === "Escape" && maximized && !player.state.target && !range) {
        setMaximized(false);
      } else if (e.key === "Escape") {
        if (player.state.target) player.stop();
        else if (linkingFrom) setLinkingFrom(null);
        else if (range) changeRange(null);
        else if (selectedItem !== null) setSelectedItem(null);
        else if (selectedTrack) setSelectedTrack(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const L = LAYOUT_LIMITS;
  const { layout: lay } = layout;

  return (
    <I18nProvider lang={lang}>
    <div className={`app${exporting ? " is-exporting" : ""}${maximized ? " is-maximized" : ""}`}>
      <Header version={version} onOpenSettings={() => setSettingsOpen(true)} />

      {engine && !engine.available && (
        <div className="banner banner--error" role="alert">
          <AlertTriangle size={16} />
          <div className="banner__text">
            <strong>{t("engine.missing")}</strong> {t("engine.missingDetail", { message: translateBackend(lang, engine.message ?? "") })}
          </div>
          <Button variant="secondary" size="sm" icon={<RefreshCw size={13} />} onClick={checkEngine}>
            {t("engine.checkAgain")}
          </Button>
        </div>
      )}

      <main
        className="workspace"
        style={{ gridTemplateColumns: maximized ? "minmax(0, 1fr)" : `${layout.libraryWidth}px 1px minmax(0, 1fr) 1px ${layout.settingsWidth}px` }}
      >
        <div className="workspace__library">
          {lay.libraryCollapsed ? (
            <CollapsedRail label={t("lib.title")} icon={<Library size={16} />} badge={tracks.length ? String(tracks.length) : undefined} side="left" onExpand={() => layout.patch({ libraryCollapsed: false })} />
          ) : (
            <TrackLibrary
              tracks={tracks}
              selectedId={selectedTrack}
              player={player.state}
              dragActive={dragActive}
              disabled={!canImport}
              onSelect={setSelectedTrack}
              onAdd={addAudio}
              onRemove={removeTrack}
              onMove={moveTrack}
              onPlay={(t) => playTrack(t.id, t.path)}
              onStop={player.stop}
              onPaste={paste}
              onEdit={setEditingId}
              onLibDrag={onLibDrag}
              onLibDrop={onLibDrop}
              linkingFrom={linkingFrom}
              onLinkStart={setLinkingFrom}
              onLink={(a, b) => {
                setCustomOrder(null);
                link(a, b);
              }}
              onUnlink={(id) => {
                setCustomOrder(null);
                unlink(id);
              }}
              onCollapse={() => layout.patch({ libraryCollapsed: true })}
            />
          )}
        </div>
        {lay.libraryCollapsed ? (
          <div className="divider" />
        ) : (
          <Splitter
            label={t("panel.resizeLibrary")}
            value={layout.libraryWidth}
            min={L.library.min}
            max={L.library.max}
            direction={1}
            onChange={(w) => layout.patch({ libraryWidth: w })}
            onReset={() => layout.patch({ libraryWidth: L.library.default })}
          />
        )}
        <div className="workspace__main">
          {!maximized && <ModePanel mode={settings.mode} onChange={setMode} onReshuffle={reshuffle} trackCount={ready.length} customOrder={!!customOrder} />}
          <ArrangementView
            arrangement={arrangement}
            tracksById={byId}
            selectedTrackId={selectedTrack}
            player={player.state}
            mix={mix.state}
            range={range}
            analyzing={loadingCount > 0 || ready.some((t) => !t.peaks)}
            hasTracks={tracks.length > 0}
            customOrder={!!customOrder}
            modeLabel={MODE_LABEL[settings.mode]}
            onPreviewTransition={previewTransition}
            onStop={player.stop}
            onPlayPause={playPause}
            onSeek={(t) => {
              if (player.state.target?.kind === "transition") player.stop();
              mix.seek(t);
            }}
            onScrub={(phase, t) => {
              if (phase === "start") {
                if (player.state.target?.kind === "transition") player.stop();
                scrubWasPlaying.current = mix.state.playing;
                if (mix.state.playing) mix.pause();
                mix.seek(t);
              } else if (phase === "move") mix.seek(t);
              else if (scrubWasPlaying.current) mix.play(t);
              else mix.seek(t);
            }}
            selectedItem={selectedItem}
            onSelectItem={(i) => {
              setSelectedItem(i);
              setSelectedTrack(null);
            }}
            onAddSilence={() => {
              const { entries, index } = insertSilence(arrangement, mix.positionRef.current);
              setCustomOrder(entries);
              setSelectedItem(index);
            }}
            onSilenceLength={(i, secs) => setCustomOrder(setSilenceLength(arrangement, i, secs))}
            onCutRange={() => {
              if (!range) return;
              setCustomOrder(cutTimeline(arrangement, byId, range.from, range.to, cutOut));
              changeRange(null);
            }}
            onEditTrack={setEditingId}
            libDrag={libDrag}
            dropTimeRef={dropTimeRef}
            onRange={changeRange}
            onMoveItem={(from, to) => setCustomOrder(moveEntry(arrangement, from, to))}
            onRemoveItem={(i) => removePlay(i)}
            onResetOrder={() => setCustomOrder(null)}
            maxCrossfade={maxXf}
            onTransitionXf={(i, xf) => setCustomOrder(setTransitionXf(arrangement, i, xf))}
            onTotalChange={(secs) => {
              const minutes = Math.round((secs / 60) * 1000) / 1000;
              patch({ durationMinutes: minutes, customDuration: !(DURATION_PRESETS as readonly number[]).includes(minutes) });
            }}
            fadeIn={settings.fadeInSeconds}
            fadeOut={fadeOut}
            onFadeChange={(f) => {
              if (f.fadeIn !== undefined) update("fadeInSeconds", f.fadeIn);
              if (f.fadeOut !== undefined) patch({ fadeOutSeconds: Math.max(2, f.fadeOut), fadeOutEnabled: f.fadeOut > 0 });
            }}
            maximized={maximized}
            onToggleMaximize={() => setMaximized((m) => !m)}
            bed={bed}
            bedArrangement={bedArr}
            onAddBed={addBed}
            onRemoveBed={() => setBed(null)}
            onBedGain={(db) => setBed((b) => (b ? { ...b, gainDb: db } : b))}
          />
        </div>
        {lay.settingsCollapsed ? (
          <div className="divider" />
        ) : (
          <Splitter
            label={t("panel.resizeSettings")}
            value={layout.settingsWidth}
            min={L.settings.min}
            max={L.settings.max}
            direction={-1}
            onChange={(w) => layout.patch({ settingsWidth: w })}
            onReset={() => layout.patch({ settingsWidth: L.settings.default })}
          />
        )}
        <div className="workspace__settings">
          {lay.settingsCollapsed ? (
            <CollapsedRail label={t("exp.title")} icon={<SlidersHorizontal size={16} />} side="right" onExpand={() => layout.patch({ settingsCollapsed: false })} />
          ) : (
            <ExportSettings
              settings={settings}
              update={update}
              maxCrossfade={maxXf}
              shortestTrack={shortest}
              fileName={fileName}
              onFileName={(v) => {
                fileNameEdited.current = v.trim() !== "" && v !== autoName;
                setFileName(v);
              }}
              onChooseFolder={chooseFolder}
              folderMissing={folderMissing}
              disabled={exporting}
              onDurationValidity={setDurationValid}
              onCollapse={() => layout.patch({ settingsCollapsed: true })}
              range={range}
              useRange={useRange}
              onUseRange={setUseRange}
            />
          )}
        </div>
      </main>

      <ExportBar
        state={exporter.state}
        summary={summary}
        blocker={blocker}
        totalDuration={exportTo - exportFrom}
        onExport={startExport}
        onCancel={exporter.cancel}
        onDismiss={exporter.reset}
        onOpenFolder={(p) => revealItemInDir(p).catch((e) => notify.error(t("toast.folderOpenFailed"), errorMessage(e)))}
        onPlayResult={(p) => playTrack(`export:${p}`, p)}
      />

      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        update={update}
        onReset={() => {
          patch({ ...DEFAULT_SETTINGS, folder: settings.folder, language: settings.language });
          layout.reset();
          fileNameEdited.current = false;
          notify.info(t("toast.reset"));
        }}
        engine={engine}
        version={version}
        onOpenLicenses={async () => {
          try {
            await openPath(await resolveResource("licenses"));
          } catch (e) {
            notify.error(t("toast.licensesOpenFailed"), errorMessage(e));
          }
        }}
      />

      {editingId && byId.get(editingId) && (
        <TrackEditor
          track={byId.get(editingId)!}
          matchLoudness={settings.matchLoudness}
          onKeep={(keep) => {
            setCustomOrder(null);
            setKeep(editingId, keep);
          }}
          onGain={(db) => setGain(editingId, db)}
          onClose={() => setEditingId(null)}
          onBeforePlay={() => {
            player.stop();
            if (mix.state.playing) mix.pause();
          }}
        />
      )}

      {libDrag && (
        <div className="lib-ghost" style={{ left: libDrag.clientX + 12, top: libDrag.clientY + 8 }} aria-hidden>
          {libDrag.name}
        </div>
      )}

      <Toasts toasts={toasts} onDismiss={dismiss} />
      {dragActive && <div className="drop-overlay" aria-hidden />}
    </div>
    </I18nProvider>
  );
}
