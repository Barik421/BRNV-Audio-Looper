import { getVersion } from "@tauri-apps/api/app";
import { resolveResource } from "@tauri-apps/api/path";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";
import { openPath, revealItemInDir } from "@tauri-apps/plugin-opener";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrangementView } from "./components/ArrangementView";
import { ExportBar } from "./components/ExportBar";
import { ExportSettings } from "./components/ExportSettings";
import { Header } from "./components/Header";
import { ModePanel } from "./components/ModePanel";
import { SettingsDialog } from "./components/SettingsDialog";
import { Toasts } from "./components/Toasts";
import { TrackLibrary } from "./components/TrackLibrary";
import { Button } from "./components/ui";
import { api, errorMessage, SUPPORTED_EXTENSIONS } from "./lib/api";
import { buildArrangement, maxCrossfadeFor, mixSpecFor, newSeed, transitionPreviewSpec } from "./lib/arrangement";
import { formatLongDuration } from "./lib/format";
import type { Encoding, EngineStatus, PlaybackMode } from "./lib/types";
import { useExport } from "./state/useExport";
import { usePlayer } from "./state/usePlayer";
import { DEFAULT_SETTINGS, useSettings } from "./state/useSettings";
import { useToasts } from "./state/useToasts";
import { useTracks } from "./state/useTracks";

const MODE_LABEL: Record<PlaybackMode, string> = { sequential: "Sequential Loop", random: "Random Shuffle", smart: "Smart Shuffle" };

export default function App() {
  const { toasts, notify, dismiss } = useToasts();
  const { settings, update, patch } = useSettings();
  const { tracks, ready, byId, loadingCount, importPaths, remove, move } = useTracks(notify);
  const player = usePlayer(notify.error);
  const exporter = useExport();

  const [version, setVersion] = useState("");
  const [engine, setEngine] = useState<EngineStatus | null>(null);
  const [seed, setSeed] = useState(newSeed);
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
    getVersion().then(setVersion).catch(() => {});
    checkEngine();
  }, [checkEngine]);

  useEffect(() => {
    if (settings.folder) {
      api.folderExists(settings.folder).then((ok) => setFolderMissing(!ok));
    } else {
      api.defaultExportFolder().then((f) => f && update("folder", f));
    }
  }, [settings.folder, update]);

  // ---------- arrangement ----------
  const targetSeconds = settings.durationMinutes * 60;
  const arrangement = useMemo(
    () => buildArrangement(ready, settings.mode, seed, settings.crossfade, targetSeconds),
    [ready, settings.mode, seed, settings.crossfade, targetSeconds],
  );
  const maxXf = maxCrossfadeFor(ready);
  const shortest = useMemo(() => {
    if (!ready.length) return null;
    const t = ready.reduce((a, b) => (a.info.duration <= b.info.duration ? a : b));
    return { name: t.fileName, duration: t.info.duration };
  }, [ready]);

  // Default file name follows the settings until the user types their own.
  const autoName = `BRNV Mix - ${MODE_LABEL[settings.mode]} - ${formatLongDuration(targetSeconds)}`;
  useEffect(() => {
    if (!fileNameEdited.current) setFileName(autoName);
  }, [autoName]);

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

  // ---------- previews ----------
  const previewTransition = useCallback(
    (index: number) => {
      const tr = arrangement.transitions.find((t) => t.index === index);
      if (!tr) return;
      const { spec, timelineStart } = transitionPreviewSpec(arrangement, tr, byId, settings.sampleRate);
      void player.playTransition(index, spec, timelineStart);
    },
    [arrangement, byId, settings.sampleRate, player],
  );

  // A changed sequence makes a playing transition preview stale. Waveforms
  // arriving later re-create `ready` but do not change this key.
  const sequenceKey = useMemo(
    () => `${arrangement.crossfade}|${arrangement.totalDuration}|${arrangement.items.map((i) => i.trackId).join(",")}`,
    [arrangement],
  );
  const { stop: stopPlayer } = player;
  const playingTransitionRef = useRef(false);
  playingTransitionRef.current = player.state.target?.kind === "transition";
  useEffect(() => {
    if (playingTransitionRef.current) stopPlayer();
  }, [sequenceKey, stopPlayer]);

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

  const startExport = useCallback(async () => {
    if (blocker || exporting || !settings.folder) return;
    if (!(await api.folderExists(settings.folder))) {
      setFolderMissing(true);
      return;
    }
    player.stop();
    const spec = mixSpecFor(arrangement, byId, { fadeOut: settings.fadeOutEnabled ? settings.fadeOutSeconds : 0, sampleRate: settings.sampleRate });
    const result = await exporter.start(spec, encoding, settings.folder, fileName.trim());
    if (result?.status === "completed") notify.success("Export complete", result.fileName);
  }, [blocker, exporting, settings, player, arrangement, byId, exporter, encoding, fileName, notify]);

  const qualityLabel = settings.format === "mp3" ? `MP3 ${settings.mp3Bitrate} kbps` : `WAV ${settings.wavBitDepth}-bit`;
  const summary = `${formatLongDuration(targetSeconds)} · ${qualityLabel} · ${arrangement.crossfade} s crossfade · ${MODE_LABEL[settings.mode]}${
    settings.fadeOutEnabled ? ` · ${settings.fadeOutSeconds} s fade-out` : ""
  }`;

  // ---------- keyboard shortcuts ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement;
      if (e.ctrlKey && e.key.toLowerCase() === "o" && canImport) {
        e.preventDefault();
        void addAudio();
      } else if (e.ctrlKey && e.key.toLowerCase() === "e" && !typing) {
        e.preventDefault();
        void startExport();
      } else if (e.key === "Escape" && player.state.target && !settingsOpen) {
        player.stop();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [addAudio, startExport, canImport, player, settingsOpen]);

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

      <main className="workspace">
        <div className="workspace__library">
          <TrackLibrary
            tracks={tracks}
            selectedId={selectedTrack}
            player={player.state}
            dragActive={dragActive}
            disabled={!canImport}
            onSelect={setSelectedTrack}
            onAdd={addAudio}
            onRemove={removeTrack}
            onMove={move}
            onPlay={(t) => player.playTrack(t.id, t.path)}
            onStop={player.stop}
          />
        </div>
        <div className="workspace__main">
          <ModePanel mode={settings.mode} onChange={(m) => update("mode", m)} onReshuffle={() => setSeed(newSeed())} trackCount={ready.length} />
          <ArrangementView
            arrangement={arrangement}
            tracksById={byId}
            selectedTrackId={selectedTrack}
            player={player.state}
            analyzing={loadingCount > 0 || ready.some((t) => !t.peaks)}
            hasTracks={tracks.length > 0}
            onPreviewTransition={previewTransition}
            onStop={player.stop}
          />
        </div>
        <div className="workspace__settings">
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
          />
        </div>
      </main>

      <ExportBar
        state={exporter.state}
        summary={summary}
        blocker={blocker}
        totalDuration={targetSeconds}
        onExport={startExport}
        onCancel={exporter.cancel}
        onDismiss={exporter.reset}
        onOpenFolder={(p) => revealItemInDir(p).catch((e) => notify.error("Couldn't open the folder", errorMessage(e)))}
        onPlayResult={(p) => player.playTrack(`export:${p}`, p)}
      />

      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        update={update}
        onReset={() => {
          patch({ ...DEFAULT_SETTINGS, folder: settings.folder });
          fileNameEdited.current = false;
          notify.info("Settings reset to defaults");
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
