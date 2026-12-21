import { getVersion } from "@tauri-apps/api/app";
import { resolveResource } from "@tauri-apps/api/path";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { ask, open, save } from "@tauri-apps/plugin-dialog";
import { openPath, revealItemInDir } from "@tauri-apps/plugin-opener";
import { AlertTriangle, Library, RefreshCw, SlidersHorizontal } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrangementView, type DropTarget, type Range } from "./components/ArrangementView";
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
import { cliCommand, CommandError, parseCliCommand, type ParsedCommand } from "./lib/cliCommand";
import { CommandDialog } from "./components/CommandDialog";
import { buildArrangement, maxCrossfadeFor, newSeed } from "./lib/arrangement";
import { clipEnd, deleteClip, deleteRange, fitToTracks, fromArrangement, insertClip, overlapPreviewSpan, splitAt, splitClip, timelineSpec, type Overlap, type RenderOptions, type Timeline } from "./lib/timeline";
import { TrackEditor } from "./components/TrackEditor";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { formatDuration, formatLongDuration } from "./lib/format";
import { I18nProvider, resolveLanguage, setCurrentLang, translate, translateBackend, translatePlural } from "./i18n";
import type { StringKey } from "./i18n/strings";
import { DURATION_PRESETS } from "./state/useSettings";
import { parseProject, pickProjectSettings, PROJECT_EXTENSION, projectKey, projectName, projectTracks, serializeProject, type ProjectState } from "./lib/project";
import type { Encoding, EngineStatus, PlaybackMode } from "./lib/types";
import { useExport } from "./state/useExport";
import { LAYOUT_LIMITS, useLayout } from "./state/useLayout";
import { useMixPlayer } from "./state/useMixPlayer";
import { usePlayer } from "./state/usePlayer";
import { DEFAULT_SETTINGS, useSettings, type Settings } from "./state/useSettings";
import { getEntitlements } from "./lib/entitlements";
import { useToasts } from "./state/useToasts";
import { useTracks } from "./state/useTracks";

const LAST_VERSION_KEY = "brnv.audio-looper.last-version";
const LAST_PROJECT_KEY = "brnv.audio-looper.last-project";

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
  const { tracks, ready, byId, loadingCount, importPaths, restore, clear: clearTracks, remove, move, setGain, setKeep, link, unlink } = useTracks(notify, i18n);
  const playerText = useMemo(() => ({ playbackFailed: t("toast.playbackFailed"), previewFailed: t("toast.previewFailed") }), [t]);
  const player = usePlayer(notify.error, playerText);
  const exporter = useExport();
  const layout = useLayout();

  const [version, setVersion] = useState("");
  const [engine, setEngine] = useState<EngineStatus | null>(null);
  const [seed, setSeed] = useState(newSeed);
  // Hand-edited clips; null = the mix generated from the playback mode.
  const [edits, setEditsRaw] = useState<Timeline | null>(null);
  // Timeline edits can be undone with Ctrl+Z.
  const editHistory = useRef<(Timeline | null)[]>([]);
  const setEdits = useCallback((next: Timeline | null) => {
    setEditsRaw((prev) => {
      if (prev !== next) editHistory.current = [...editHistory.current.slice(-99), prev];
      return next;
    });
  }, []);
  const undoEdit = useCallback(() => {
    const prev = editHistory.current.pop();
    if (prev === undefined) return false;
    setEditsRaw(prev);
    return true;
  }, []);
  const [linkingFrom, setLinkingFrom] = useState<string | null>(null);
  const [selectedClip, setSelectedClip] = useState<string | null>(null);
  const [libDrag, setLibDrag] = useState<{ trackId: string; name: string; clientX: number; clientY: number } | null>(null);
  const dropTargetRef = useRef<((x: number, y: number) => DropTarget) | null>(null);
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
    () => buildArrangement(ready, settings.mode, seed, settings.crossfade, targetSeconds),
    [ready, settings.mode, seed, settings.crossfade, targetSeconds],
  );
  const maxXf = maxCrossfadeFor(ready);
  // What plays: your edited clips, or the generated mix as clips.
  const timeline = useMemo(() => (edits ? fitToTracks(edits, byId) : fromArrangement(arrangement)), [edits, byId, arrangement]);
  useEffect(() => {
    setSelectedClip((id) => (id && timeline.clips.some((c) => c.id === id) ? id : null));
  }, [timeline]);
  /** Applies an edit to the clips (undoable). */
  const editTimeline = useCallback((next: Timeline) => setEdits(next), [setEdits]);
  const shortest = useMemo(() => {
    if (!ready.length) return null;
    const t = ready.reduce((a, b) => (a.info.duration <= b.info.duration ? a : b));
    return { name: t.fileName, duration: t.info.duration };
  }, [ready]);
  const fadeOut = settings.fadeOutEnabled ? settings.fadeOutSeconds : 0;
  const [editingId, setEditingId] = useState<string | null>(null);
  const [maximized, setMaximized] = useState(false);
  const mixOpts: RenderOptions = useMemo(
    () => ({
      sampleRate: settings.sampleRate,
      fadeIn: settings.fadeInSeconds,
      fadeOut,
      masterGainDb: settings.masterGainDb,
      matchLoudness: settings.matchLoudness,
      totalDuration: targetSeconds,
    }),
    [settings.sampleRate, settings.fadeInSeconds, fadeOut, settings.masterGainDb, settings.matchLoudness, targetSeconds],
  );

  // Mode changes and reshuffles replace hand-edited clips (Ctrl+Z brings them back).
  const setMode = (m: PlaybackMode) => {
    if (edits) setEdits(null);
    update("mode", m);
  };
  const reshuffle = () => {
    if (edits) setEdits(null);
    setSeed(newSeed());
  };
  const moveTrack = (from: number, to: number) => move(from, to);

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
    (from: number, to: number) => timelineSpec(timeline, byId, from, to, mixOpts),
    [timeline, byId, mixOpts],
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
        timeline,
        ready.map((r) => [r.id, r.gainDb, r.keep, r.loudness]),
        mixOpts,
      ]),
    [timeline, ready, mixOpts],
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
    // Short debounce: dragging a slider changes the mix many times a second,
    // restart once it settles instead of rendering every step.
    const id = window.setTimeout(() => {
      if (live.current.mixPlaying) live.current.play(live.current.position.current);
    }, 150);
    return () => window.clearTimeout(id);
  }, [sequenceKey, stopPlayer]);

  const previewOverlap = useCallback(
    (ov: Overlap) => {
      if (mix.state.playing) mix.pause();
      const [from, to] = overlapPreviewSpan(ov, targetSeconds);
      void player.playTransition(ov.index, timelineSpec(timeline, byId, from, to, mixOpts), from);
    },
    [timeline, byId, mixOpts, player, mix, targetSeconds],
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
        const proj = p.paths.find((x) => x.toLowerCase().endsWith(`.${PROJECT_EXTENSION}`));
        if (proj) void projectActions.current.open(proj);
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

  // ---------- projects ----------
  const [projectPath, setProjectPath] = useState<string | null>(null);
  const autosaveFile = useRef<string | null>(null);
  const projectState: ProjectState = useMemo(
    () => ({ tracks: projectTracks(tracks), settings: pickProjectSettings(settings), seed, edits, fileName: fileNameEdited.current ? fileName : null }),
    [tracks, settings, seed, edits, fileName],
  );
  const key = useMemo(() => projectKey(projectState), [projectState]);
  // The state last written to (or read from) a project file; null until startup is done.
  const [savedKey, setSavedKey] = useState<string | null>(null);
  const dirty = savedKey !== null && key !== savedKey;
  // Work that would be lost: changes to a project file, or tracks never saved to one.
  const hasUnsaved = projectPath ? dirty : tracks.length > 0;

  const stopAll = () => {
    player.stop();
    if (mix.state.playing) mix.pause();
  };
  const resetSelections = () => {
    setSelectedClip(null);
    setSelectedTrack(null);
    setRange(null);
    setUseRange(false);
    setLinkingFrom(null);
  };

  /** Writes the project; the finished render goes along for the command line. */
  const writeProjectFile = async (path: string) => {
    const full = loadingCount === 0 && ready.length > 0 && timeline.clips.length > 0 ? timelineSpec(timeline, byId, 0, targetSeconds, mixOpts) : undefined;
    await api.writeProject(path, serializeProject(projectState, full));
    setSavedKey(key);
  };

  const saveProject = async (saveAs = false): Promise<boolean> => {
    let path = saveAs ? null : projectPath;
    if (!path) {
      const picked = await save({
        title: t("project.saveAs"),
        defaultPath: projectPath ?? `${fileName.trim() || t("project.untitled")}.${PROJECT_EXTENSION}`,
        filters: [{ name: t("dialog.projectFiles"), extensions: [PROJECT_EXTENSION] }],
      });
      if (!picked) return false;
      path = picked.toLowerCase().endsWith(`.${PROJECT_EXTENSION}`) ? picked : `${picked}.${PROJECT_EXTENSION}`;
    }
    try {
      await writeProjectFile(path);
      setProjectPath(path);
      localStorage.setItem(LAST_PROJECT_KEY, path);
      notify.success(t("toast.projectSaved"), projectName(path));
      return true;
    } catch (e) {
      notify.error(t("toast.projectSaveFailed"), translateBackend(lang, errorMessage(e)));
      return false;
    }
  };

  /** Saves pending changes right away (autosave), e.g. before opening another project. */
  const flushAutosave = async () => {
    const path = projectPath ?? autosaveFile.current;
    if (!settings.autosave || !dirty || !path) return;
    try {
      await writeProjectFile(path);
    } catch {
      /* reported by the regular autosave */
    }
  };

  /** True when the open work may be replaced (saved, autosaved, or the user agrees to discard it). */
  const confirmDiscard = async (): Promise<boolean> => {
    if (projectPath && settings.autosave) {
      await flushAutosave();
      return true;
    }
    if (!hasUnsaved) return true;
    return ask(t("project.discardText"), { title: t("project.discardTitle"), kind: "warning", okLabel: t("project.discard"), cancelLabel: t("bar.cancel") });
  };

  const loadProject = async (path: string, quiet = false): Promise<boolean> => {
    let state: ProjectState;
    try {
      state = parseProject(await api.readProject(path));
    } catch (e) {
      if (quiet) return false;
      const m = errorMessage(e);
      notify.error(t("toast.projectOpenFailed"), m === "notProject" ? t("toast.notProject") : m === "newerProject" ? t("toast.newerProject") : translateBackend(lang, m));
      return false;
    }
    stopAll();
    resetSelections();
    patch(state.settings);
    setSeed(state.seed);
    editHistory.current = [];
    setEditsRaw(state.edits);
    fileNameEdited.current = !!state.fileName;
    if (state.fileName) setFileName(state.fileName);
    const isAutosave = path === autosaveFile.current;
    setProjectPath(isAutosave ? null : path);
    localStorage.setItem(LAST_PROJECT_KEY, path);
    setSavedKey(projectKey({ ...state, settings: { ...pickProjectSettings(settings), ...state.settings } }));
    const missing = await restore(state.tracks.map((tr) => ({ ...tr, groupId: tr.groupId })));
    if (missing.length) notify.error(t("toast.filesMissing", { count: missing.length }), t("toast.filesMissingDetail", { names: missing.slice(0, 3).join(", ") + (missing.length > 3 ? "…" : "") }));
    else if (!isAutosave && !quiet) notify.success(t("toast.projectOpened"), projectName(path));
    return true;
  };

  const openProject = async (path?: string) => {
    if (exporting || !(await confirmDiscard())) return;
    let target = path;
    if (!target) {
      const picked = await open({ multiple: false, directory: false, title: t("project.open"), filters: [{ name: t("dialog.projectFiles"), extensions: [PROJECT_EXTENSION] }] });
      if (typeof picked !== "string") return;
      target = picked;
    }
    await loadProject(target);
  };

  const newProject = async () => {
    if (exporting || !(await confirmDiscard())) return;
    stopAll();
    resetSelections();
    clearTracks();
    editHistory.current = [];
    setEditsRaw(null);
    const s = newSeed();
    setSeed(s);
    fileNameEdited.current = false;
    setProjectPath(null);
    localStorage.removeItem(LAST_PROJECT_KEY);
    setSavedKey(projectKey({ tracks: [], settings: pickProjectSettings(settings), seed: s, edits: null, fileName: null }));
  };

  /** Removes every track from the library (the files stay on disk). */
  const clearLibrary = async () => {
    if (!tracks.length || exporting) return;
    const ok = await ask(t("lib.clearText", { count: tracks.length }), { title: t("lib.clearTitle"), kind: "warning", okLabel: t("lib.clearConfirm"), cancelLabel: t("bar.cancel") });
    if (!ok) return;
    stopAll();
    resetSelections();
    clearTracks();
    setEdits(null);
    notify.info(t("toast.libraryCleared"));
  };

  // Callbacks registered once (drag & drop, window close) call the latest versions.
  const projectActions = useRef({ open: openProject, guardClose: async () => true });
  projectActions.current = {
    open: (p?: string) => openProject(p),
    guardClose: async () => {
      if (settings.autosave) {
        await flushAutosave();
        return true;
      }
      if (!hasUnsaved) return true;
      return ask(t("project.discardText"), { title: t("project.discardTitle"), kind: "warning", okLabel: t("project.discard"), cancelLabel: t("bar.cancel") });
    },
  };

  // Startup: the project the app was opened with, or the last one.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      autosaveFile.current = await api.autosavePath().catch(() => null);
      const arg = await api.startupProject().catch(() => null);
      const last = settings.reopenLast ? localStorage.getItem(LAST_PROJECT_KEY) : null;
      if (arg && (await loadProject(arg))) return;
      if (last && (await loadProject(last, true))) return;
      setSavedKey((k) => k ?? keyRef.current);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const keyRef = useRef(key);
  keyRef.current = key;

  // Autosave a moment after the last change.
  useEffect(() => {
    if (!settings.autosave || !dirty || loadingCount > 0 || exporting) return;
    const path = projectPath ?? autosaveFile.current;
    if (!path) return;
    const id = window.setTimeout(() => {
      writeProjectFile(path)
        .then(() => {
          if (!projectPath) localStorage.setItem(LAST_PROJECT_KEY, path);
        })
        .catch((e) => notify.error(t("toast.autosaveFailed"), translateBackend(lang, errorMessage(e))));
    }, 1500);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, dirty, settings.autosave, loadingCount, exporting, projectPath]);

  // Window title: project name, and a dot while there are unsaved changes.
  useEffect(() => {
    const name = projectPath ? projectName(projectPath) : null;
    const title = name ? `${name}${dirty && !settings.autosave ? " •" : ""} — BRNV Audio Looper` : "BRNV Audio Looper";
    void getCurrentWindow().setTitle(title).catch(() => {});
  }, [projectPath, dirty, settings.autosave]);

  // Closing the window saves (autosave) or asks before losing changes.
  useEffect(() => {
    const w = getCurrentWindow();
    let closing = false;
    const un = w.onCloseRequested(async (e) => {
      if (closing) return;
      e.preventDefault();
      // Never trap the window: if saving fails unexpectedly, close anyway.
      const ok = await projectActions.current.guardClose().catch(() => true);
      if (ok) {
        closing = true;
        await w.destroy();
      }
    });
    return () => {
      void un.then((f) => f());
    };
  }, []);

  // ---------- export ----------
  const chooseFolder = useCallback(async () => {
    const dir = await open({ directory: true, multiple: false, title: t("dialog.chooseFolder"), defaultPath: settings.folder ?? undefined });
    if (typeof dir === "string") update("folder", dir);
  }, [settings.folder, update, t]);

  const blocker = !engine
    ? t("block.checking")
    : !engine.available
      ? t("block.engine")
      : ready.length === 0 || timeline.clips.length === 0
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
    const spec = timelineSpec(timeline, byId, exportFrom, exportTo, mixOpts);
    const result = await exporter.start(spec, encoding, settings.folder, fileName.trim());
    if (result?.status === "completed") notify.success(t("toast.exportComplete"), result.fileName);
  }, [blocker, exporting, settings, player, mix, timeline, byId, exportFrom, exportTo, mixOpts, exporter, encoding, fileName, notify, t]);

  // ---------- command line (Ctrl+Shift+K) ----------
  const [commandOpen, setCommandOpen] = useState(false);
  const [cliExe, setCliExe] = useState("BRNVLooper.exe");
  useEffect(() => {
    api.cliExecutable().then(setCliExe, () => {});
  }, []);
  // A saved project carries the timeline with its edits; autosave keeps it current.
  const commandProject = projectPath && (!dirty || settings.autosave) ? projectPath : null;
  const currentCommand = useMemo(() => {
    const name = fileName.trim() || "BRNV Mix";
    const out = settings.folder ? `${settings.folder.replace(/[\\/]+$/, "")}\\${name}.${settings.format}` : `${name}.${settings.format}`;
    return cliCommand({
      exe: cliExe,
      project: commandProject,
      inputs: ready.map((r) => r.path),
      out,
      mode: settings.mode,
      seed,
      durationSeconds: targetSeconds,
      crossfade: arrangement.crossfade,
      gainDb: settings.masterGainDb,
      normalize: settings.matchLoudness,
      fadeIn: settings.fadeInSeconds,
      fadeOut: settings.fadeOutEnabled ? settings.fadeOutSeconds : 0,
      sampleRate: settings.sampleRate,
      format: settings.format,
      mp3Bitrate: settings.mp3Bitrate,
      wavBitDepth: settings.wavBitDepth,
    });
  }, [cliExe, commandProject, ready, fileName, settings, seed, targetSeconds, arrangement.crossfade]);

  const copyCommand = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify.success(
        t("toast.commandCopied"),
        commandProject && text === currentCommand ? t("toast.commandProject", { name: projectName(commandProject) }) : edits && text === currentCommand ? t("toast.commandNoEdits") : t("toast.commandTracks"),
      );
    } catch (e) {
      notify.error(t("toast.commandCopyFailed"), errorMessage(e));
    }
  };

  /** Sets the app up from a command; returns an error message, or null when applied. */
  const applyCommand = async (text: string): Promise<string | null> => {
    let p: ParsedCommand;
    try {
      p = parseCliCommand(text, getEntitlements().mp3Bitrates);
    } catch (e) {
      return e instanceof CommandError ? t(e.key as StringKey, e.vars) : errorMessage(e);
    }
    if (exporting) return t("cmd.errBusy");
    if (p.project) {
      if (!(await confirmDiscard())) return t("cmd.errCancelled");
      if (!(await loadProject(p.project))) return t("cmd.errProject", { path: p.project });
    } else if (p.inputs) {
      let files: string[];
      try {
        files = await api.collectAudioInputs(p.inputs);
      } catch (e) {
        return translateBackend(lang, errorMessage(e));
      }
      const same = files.length === tracks.length && files.every((f, i) => tracks[i].path.toLowerCase() === f.toLowerCase());
      if (!same) {
        if (!(await confirmDiscard())) return t("cmd.errCancelled");
        stopAll();
        resetSelections();
        clearTracks();
        setProjectPath(null);
        localStorage.removeItem(LAST_PROJECT_KEY);
        void importPaths(files);
      }
    }
    const s: Partial<Settings> = {};
    if (p.mode) s.mode = p.mode;
    if (p.durationSeconds !== undefined) {
      const minutes = Math.round((p.durationSeconds / 60) * 1000) / 1000;
      s.durationMinutes = minutes;
      s.customDuration = !(DURATION_PRESETS as readonly number[]).includes(minutes);
    }
    if (p.crossfade !== undefined) s.crossfade = p.crossfade;
    if (p.gainDb !== undefined) s.masterGainDb = p.gainDb;
    if (p.normalize !== undefined) s.matchLoudness = p.normalize;
    if (p.fadeIn !== undefined) s.fadeInSeconds = p.fadeIn;
    if (p.fadeOut !== undefined) {
      s.fadeOutEnabled = p.fadeOut > 0;
      if (p.fadeOut > 0) s.fadeOutSeconds = p.fadeOut;
    }
    if (p.sampleRate) s.sampleRate = p.sampleRate;
    if (p.bitrate) s.mp3Bitrate = p.bitrate;
    if (p.bits) s.wavBitDepth = p.bits;
    if (p.out) {
      const m = /^(.*[\\/])?([^\\/]+)\.(mp3|wav)$/i.exec(p.out.trim());
      if (m) {
        if (m[1] && /^([a-z]:|\\\\)/i.test(m[1])) s.folder = m[1].replace(/[\\/]+$/, "") || m[1];
        s.format = m[3].toLowerCase() as "mp3" | "wav";
        fileNameEdited.current = true;
        setFileName(m[2]);
      }
    }
    patch(s);
    if (p.seed !== undefined) setSeed(p.seed);
    // A command describes an automatic mix: hand-made timeline edits give way to it.
    if (!p.project && (p.inputs || p.mode || p.seed !== undefined || p.durationSeconds !== undefined || p.crossfade !== undefined)) setEdits(null);
    notify.success(t("cmd.applied"));
    return null;
  };

  const qualityLabel = settings.format === "mp3" ? `MP3 ${settings.mp3Bitrate} kbps` : `WAV ${settings.wavBitDepth}-bit`;
  const lengthLabel = rangeActive
    ? t("bar.summaryRange", { from: formatDuration(exportFrom), to: formatDuration(exportTo), length: formatDuration(exportTo - exportFrom) })
    : formatLongDuration(targetSeconds);
  const summary = `${lengthLabel} · ${qualityLabel} · ${t("bar.summaryCrossfade", { xf: arrangement.crossfade })} · ${edits ? t("mode.custom") : MODE_LABEL[settings.mode]}${
    settings.fadeOutEnabled ? ` · ${t("bar.summaryFade", { n: settings.fadeOutSeconds })}` : ""
  }`;

  // ---------- selections ----------
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const el = e.target as Element | null;
      if (!el || !el.closest) return;
      // Controls, rows, the timeline and dialogs manage their own selection.
      if (el.closest("button, input, select, textarea, a, label, [role=slider], [role=radio], [role=switch], [role=separator], .track, .sequence__row, .arrangement__canvas, .lane-heads, .ctx-menu, .minimap, dialog, .export-settings, .export-bar, .toast, .tip")) return;
      setSelectedTrack(null);
      setSelectedClip(null);
      setRange(null);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, []);

  /** Deletes a clip; its place on the timeline becomes silence. */
  const removeClip = (id: string) => {
    const c = timeline.clips.find((x) => x.id === id);
    if (!c) return;
    editTimeline(deleteClip(timeline, id));
    setSelectedClip(null);
    notify.info(t("toast.removedPlay", { name: byId.get(c.trackId)?.fileName ?? "" }), t("toast.undoHint"));
  };
  /** S: cuts the selected clip at the playhead, or every clip under it. */
  const splitAtPlayhead = () => {
    const at = mix.positionRef.current;
    const sel = selectedClip ? timeline.clips.find((c) => c.id === selectedClip) : undefined;
    const next = sel && sel.start < at && at < clipEnd(sel) ? splitClip(timeline, sel.id, at) : splitAt(timeline, at);
    if (next !== timeline) editTimeline(next);
  };

  // ---------- library → timeline drag ----------
  const onLibDrag = useCallback((d: { trackId: string; name: string; clientX: number; clientY: number } | null) => setLibDrag(d), []);
  const onLibDrop = useCallback(
    (trackId: string, clientX: number, clientY: number) => {
      setLibDrag(null);
      const target = dropTargetRef.current?.(clientX, clientY);
      const track = byId.get(trackId);
      if (!track || !target) return;
      const { tl, id } = insertClip(timeline, track, target.time, target.lane);
      editTimeline(tl);
      setSelectedClip(id);
    },
    [timeline, byId, editTimeline],
  );

  // ---------- keyboard shortcuts ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || settingsOpen || commandOpen || editingId) return; // the track editor has its own keys
      const typing = isTyping(e.target);
      // Physical key codes, so shortcuts work in any keyboard layout
      // (with a Ukrainian layout Ctrl+V arrives as key "м").
      const k = e.code;
      if (e.ctrlKey && k === "KeyS") {
        e.preventDefault();
        if (tracks.length || projectPath) void saveProject(e.shiftKey);
      } else if (e.ctrlKey && e.shiftKey && k === "KeyO") {
        e.preventDefault();
        void openProject();
      } else if (e.ctrlKey && e.shiftKey && k === "KeyN") {
        e.preventDefault();
        void newProject();
      } else if (e.ctrlKey && e.shiftKey && k === "KeyK") {
        e.preventDefault();
        if (!exporting) setCommandOpen(true);
      } else if (e.ctrlKey && k === "KeyO" && canImport) {
        e.preventDefault();
        void addAudio();
      } else if (e.ctrlKey && k === "KeyV" && !typing) {
        e.preventDefault();
        void paste();
      } else if (e.ctrlKey && k === "KeyZ" && !typing) {
        e.preventDefault();
        if (undoEdit()) notify.info(t("toast.undone"));
      } else if (e.ctrlKey && k === "KeyA" && !typing) {
        // Select the whole mix on all lanes (instead of the page's text).
        e.preventDefault();
        if (ready.length > 0) {
          setSelectedClip(null);
          // The whole mix: export stays "Whole mix", no need to switch to the range.
          setRange({ from: 0, to: targetSeconds });
        }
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
      } else if (k === "KeyS" && ready.length > 0 && !exporting) {
        e.preventDefault();
        splitAtPlayhead();
      } else if ((e.key === "Delete" || e.key === "Backspace") && selectedClip !== null && !exporting) {
        e.preventDefault();
        removeClip(selectedClip);
      } else if ((e.key === "Delete" || e.key === "Backspace") && range && !exporting) {
        e.preventDefault();
        deleteSelectedRange();
      } else if ((e.key === "Delete" || e.key === "Backspace") && selectedTrack && !exporting) {
        e.preventDefault();
        removeTrack(selectedTrack);
      } else if (e.key === "Escape" && maximized && !player.state.target && !range) {
        setMaximized(false);
      } else if (e.key === "Escape") {
        if (player.state.target) player.stop();
        else if (linkingFrom) setLinkingFrom(null);
        else if (range) changeRange(null);
        else if (selectedClip !== null) setSelectedClip(null);
        else if (selectedTrack) setSelectedTrack(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /** Removes what is inside the selected span from all lanes; silence stays. */
  function deleteSelectedRange() {
    if (!range) return;
    editTimeline(deleteRange(timeline, range.from, range.to));
    changeRange(null);
  }

  const L = LAYOUT_LIMITS;
  const { layout: lay } = layout;

  return (
    <I18nProvider lang={lang}>
    <div className={`app${exporting ? " is-exporting" : ""}${maximized ? " is-maximized" : ""}`}>
      <Header
        version={version}
        onOpenSettings={() => setSettingsOpen(true)}
        project={projectPath ? projectName(projectPath) : null}
        unsaved={projectPath ? dirty && !settings.autosave : tracks.length > 0}
        busy={exporting}
        canSave={tracks.length > 0 || !!projectPath}
        onNew={() => void newProject()}
        onOpen={() => void openProject()}
        onSave={() => void saveProject()}
        onSaveAs={() => void saveProject(true)}
        onCommandLine={() => setCommandOpen(true)}
      />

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
              onClear={() => void clearLibrary()}
              onEdit={setEditingId}
              onLibDrag={onLibDrag}
              onLibDrop={onLibDrop}
              linkingFrom={linkingFrom}
              onLinkStart={setLinkingFrom}
              onLink={link}
              onUnlink={unlink}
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
          {!maximized && <ModePanel mode={settings.mode} onChange={setMode} onReshuffle={reshuffle} trackCount={ready.length} customOrder={!!edits} />}
          <ArrangementView
            timeline={timeline}
            totalDuration={targetSeconds}
            crossfade={arrangement.crossfade}
            tracksById={byId}
            selectedTrackId={selectedTrack}
            player={player.state}
            mix={mix.state}
            range={range}
            analyzing={loadingCount > 0 || ready.some((t) => !t.peaks)}
            hasTracks={tracks.length > 0}
            edited={!!edits}
            modeLabel={MODE_LABEL[settings.mode]}
            onChange={editTimeline}
            onReset={() => setEdits(null)}
            selectedClip={selectedClip}
            onSelectClip={(id) => {
              setSelectedClip(id);
              if (id) setSelectedTrack(null);
            }}
            onPreviewOverlap={previewOverlap}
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
            onRange={changeRange}
            onDeleteRange={deleteSelectedRange}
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
            onEditTrack={setEditingId}
            libDrag={libDrag}
            dropTargetRef={dropTargetRef}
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
          <ExportBar
            compact={lay.settingsCollapsed}
            state={exporter.state}
            summary={summary}
            blocker={blocker}
            totalDuration={exportTo - exportFrom}
            onExport={startExport}
            onCancel={exporter.cancel}
            onDismiss={exporter.reset}
            onOpenFolder={(p) => revealItemInDir(p).catch((e) => notify.error(t("toast.folderOpenFailed"), errorMessage(e)))}
            onPlayResult={(p) => {
              // Open the finished file in the user's own player (Windows default app).
              if (mix.state.playing) mix.pause();
              player.stop();
              openPath(p).catch((e) => notify.error(t("toast.openFileFailed"), errorMessage(e)));
            }}
          />
        </div>
      </main>


      <CommandDialog open={commandOpen} onClose={() => setCommandOpen(false)} current={currentCommand} onApply={applyCommand} onCopy={(c) => void copyCommand(c)} />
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
          onKeep={(keep) => setKeep(editingId, keep)}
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
