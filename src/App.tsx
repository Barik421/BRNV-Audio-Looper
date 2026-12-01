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
import { buildArrangement, maxCrossfadeFor, newSeed, rangeSpec, transitionPreviewSpec } from "./lib/arrangement";
import { formatDuration, formatLongDuration } from "./lib/format";
import type { Encoding, EngineStatus, PlaybackMode } from "./lib/types";
import { useExport } from "./state/useExport";
import { LAYOUT_LIMITS, useLayout } from "./state/useLayout";
import { useMixPlayer } from "./state/useMixPlayer";
import { usePlayer } from "./state/usePlayer";
import { DEFAULT_SETTINGS, useSettings } from "./state/useSettings";
import { useToasts } from "./state/useToasts";
import { useTracks } from "./state/useTracks";

const MODE_LABEL: Record<PlaybackMode, string> = { sequential: "Sequential Loop", random: "Random Shuffle", smart: "Smart Shuffle" };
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
  const { tracks, ready, byId, loadingCount, importPaths, remove, move } = useTracks(notify);
  const player = usePlayer(notify.error);
  const exporter = useExport();
  const layout = useLayout();

  const [version, setVersion] = useState("");
  const [engine, setEngine] = useState<EngineStatus | null>(null);
  const [seed, setSeed] = useState(newSeed);
  const [customOrder, setCustomOrder] = useState<string[] | null>(null);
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
        if (last && last !== v) notify.info(`Updated to version ${v}`, "Your settings and layout were kept.");
        localStorage.setItem(LAST_VERSION_KEY, v);
      })
      .catch(() => {});
    checkEngine();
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
  const shortest = useMemo(() => {
    if (!ready.length) return null;
    const t = ready.reduce((a, b) => (a.info.duration <= b.info.duration ? a : b));
    return { name: t.fileName, duration: t.info.duration };
  }, [ready]);
  const fadeOut = settings.fadeOutEnabled ? settings.fadeOutSeconds : 0;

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
    ? `BRNV Mix - ${MODE_LABEL[settings.mode]} - ${formatDuration(range!.from).replace(/:/g, ".")} to ${formatDuration(range!.to).replace(/:/g, ".")}`
    : `BRNV Mix - ${MODE_LABEL[settings.mode]} - ${formatLongDuration(targetSeconds)}`;
  useEffect(() => {
    if (!fileNameEdited.current) setFileName(autoName);
  }, [autoName]);

  // ---------- playback ----------
  const buildRange = useCallback(
    (from: number, to: number) => rangeSpec(arrangement, byId, from, to, { fadeOut, sampleRate: settings.sampleRate }),
    [arrangement, byId, fadeOut, settings.sampleRate],
  );
  const mix = useMixPlayer({ total: targetSeconds, sampleRate: settings.sampleRate, build: buildRange, onError: notify.error });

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
    () => `${arrangement.crossfade}|${arrangement.totalDuration}|${fadeOut}|${settings.sampleRate}|${arrangement.items.map((i) => i.trackId).join(",")}`,
    [arrangement, fadeOut, settings.sampleRate],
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
      const { spec, timelineStart } = transitionPreviewSpec(arrangement, tr, byId, settings.sampleRate);
      void player.playTransition(index, spec, timelineStart);
    },
    [arrangement, byId, settings.sampleRate, player, mix],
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
      title: "Add audio files",
      filters: [{ name: "Audio files", extensions: [...SUPPORTED_EXTENSIONS] }],
    });
    if (picked) void importPaths(Array.isArray(picked) ? picked : [picked]);
  }, [importPaths]);

  const canImport = engineReady && !exporting;
  const paste = useCallback(async () => {
    if (!canImport) return;
    const paths = await api.clipboardPaths().catch(() => [] as string[]);
    if (paths.length === 0) {
      notify.info("Nothing to paste", "Copy audio files in File Explorer (Ctrl+C), then press Ctrl+V here.");
      return;
    }
    void importPaths(paths);
  }, [canImport, importPaths, notify]);

  const canImportRef = useRef(canImport);
  canImportRef.current = canImport;
  useEffect(() => {
    const un = getCurrentWebview().onDragDropEvent((event) => {
      const p = event.payload;
      if (p.type === "enter" || p.type === "over") setDragActive(canImportRef.current);
      else if (p.type === "leave") setDragActive(false);
      else if (p.type === "drop") {
        setDragActive(false);
        if (canImportRef.current && p.paths.length) void importPaths(p.paths);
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

  // ---------- export ----------
  const chooseFolder = useCallback(async () => {
    const dir = await open({ directory: true, multiple: false, title: "Choose export folder", defaultPath: settings.folder ?? undefined });
    if (typeof dir === "string") update("folder", dir);
  }, [settings.folder, update]);

  const blocker = !engine
    ? "Checking the audio engine…"
    : !engine.available
      ? "The audio engine is missing, so export is unavailable."
      : ready.length === 0
        ? "Add at least one track to export."
        : loadingCount > 0
          ? "Waiting for tracks to finish loading…"
          : !durationValid
            ? "Enter a valid target duration."
            : !settings.folder || folderMissing
              ? "Choose a destination folder."
              : !fileName.trim()
                ? "Enter a file name."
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
    const spec = rangeSpec(arrangement, byId, exportFrom, exportTo, { fadeOut, sampleRate: settings.sampleRate });
    const result = await exporter.start(spec, encoding, settings.folder, fileName.trim());
    if (result?.status === "completed") notify.success("Export complete", result.fileName);
  }, [blocker, exporting, settings, player, mix, arrangement, byId, exportFrom, exportTo, fadeOut, exporter, encoding, fileName, notify]);

  const qualityLabel = settings.format === "mp3" ? `MP3 ${settings.mp3Bitrate} kbps` : `WAV ${settings.wavBitDepth}-bit`;
  const lengthLabel = rangeActive ? `Range ${formatDuration(exportFrom)}–${formatDuration(exportTo)} (${formatDuration(exportTo - exportFrom)})` : formatLongDuration(targetSeconds);
  const summary = `${lengthLabel} · ${qualityLabel} · ${arrangement.crossfade} s crossfade · ${customOrder ? "Custom order" : MODE_LABEL[settings.mode]}${
    settings.fadeOutEnabled ? ` · ${settings.fadeOutSeconds} s fade-out` : ""
  }`;

  // ---------- keyboard shortcuts ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || settingsOpen) return;
      const typing = isTyping(e.target);
      const k = e.key.toLowerCase();
      if (e.ctrlKey && k === "o" && canImport) {
        e.preventDefault();
        void addAudio();
      } else if (e.ctrlKey && k === "v" && !typing) {
        e.preventDefault();
        void paste();
      } else if (e.ctrlKey && k === "e" && !typing) {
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
      } else if (k === "i" && ready.length > 0) {
        const t = mix.positionRef.current;
        changeRange({ from: Math.round(t * 10) / 10, to: range && range.to > t + 1 ? range.to : targetSeconds });
      } else if (k === "o" && ready.length > 0) {
        const t = mix.positionRef.current;
        changeRange({ from: range && range.from < t - 1 ? range.from : 0, to: Math.round(t * 10) / 10 });
      } else if (e.key === "Home") {
        mix.seek(0);
      } else if ((e.key === "Delete" || e.key === "Backspace") && selectedTrack && !exporting) {
        e.preventDefault();
        removeTrack(selectedTrack);
      } else if (e.key === "Escape") {
        if (player.state.target) player.stop();
        else if (range) changeRange(null);
        else if (selectedTrack) setSelectedTrack(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const L = LAYOUT_LIMITS;
  const { layout: lay } = layout;

  return (
    <div className={`app${exporting ? " is-exporting" : ""}`}>
      <Header version={version} onOpenSettings={() => setSettingsOpen(true)} />

      {engine && !engine.available && (
        <div className="banner banner--error" role="alert">
          <AlertTriangle size={16} />
          <div className="banner__text">
            <strong>Audio engine missing.</strong> {engine.message} Importing and exporting are disabled until it is restored.
          </div>
          <Button variant="secondary" size="sm" icon={<RefreshCw size={13} />} onClick={checkEngine}>
            Check Again
          </Button>
        </div>
      )}

      <main className="workspace" style={{ gridTemplateColumns: `${layout.libraryWidth}px 1px minmax(0, 1fr) 1px ${layout.settingsWidth}px` }}>
        <div className="workspace__library">
          {lay.libraryCollapsed ? (
            <CollapsedRail label="Track Library" icon={<Library size={16} />} badge={tracks.length ? String(tracks.length) : undefined} side="left" onExpand={() => layout.patch({ libraryCollapsed: false })} />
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
              onCollapse={() => layout.patch({ libraryCollapsed: true })}
            />
          )}
        </div>
        {lay.libraryCollapsed ? (
          <div className="divider" />
        ) : (
          <Splitter
            label="Resize track library"
            value={layout.libraryWidth}
            min={L.library.min}
            max={L.library.max}
            direction={1}
            onChange={(w) => layout.patch({ libraryWidth: w })}
            onReset={() => layout.patch({ libraryWidth: L.library.default })}
          />
        )}
        <div className="workspace__main">
          <ModePanel mode={settings.mode} onChange={setMode} onReshuffle={reshuffle} trackCount={ready.length} />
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
            onRange={changeRange}
            onEditOrder={setCustomOrder}
            onResetOrder={() => setCustomOrder(null)}
          />
        </div>
        {lay.settingsCollapsed ? (
          <div className="divider" />
        ) : (
          <Splitter
            label="Resize export settings"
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
            <CollapsedRail label="Export Settings" icon={<SlidersHorizontal size={16} />} side="right" onExpand={() => layout.patch({ settingsCollapsed: false })} />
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
        onOpenFolder={(p) => revealItemInDir(p).catch((e) => notify.error("Couldn't open the folder", errorMessage(e)))}
        onPlayResult={(p) => playTrack(`export:${p}`, p)}
      />

      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        update={update}
        onReset={() => {
          patch({ ...DEFAULT_SETTINGS, folder: settings.folder });
          layout.reset();
          fileNameEdited.current = false;
          notify.info("Settings and layout reset to defaults");
        }}
        engine={engine}
        version={version}
        onOpenLicenses={async () => {
          try {
            await openPath(await resolveResource("licenses"));
          } catch (e) {
            notify.error("Couldn't open the license files", errorMessage(e));
          }
        }}
      />

      <Toasts toasts={toasts} onDismiss={dismiss} />
      {dragActive && <div className="drop-overlay" aria-hidden />}
    </div>
  );
}
