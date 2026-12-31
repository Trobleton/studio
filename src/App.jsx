import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import {
  Sliders,
  Rocket,
  Radio,
  Upload,
  Save,
  Download,
  FileAudio,
  FileJson,
  Palette,
  Check,
  FolderOpen,
  ListMusic,
  Layers,
  SaveAll,
  FolderInput,
  FolderSearch,
  Replace,
  Package,
  Send,
  Inbox,
  FileSearch,
} from 'lucide-react';
import LightPalette from './components/LightPalette';
import TimelineEditor from './components/TimelineEditor';
import { rehearsalWindow } from './lib/showReadiness.mjs';
import ShowLauncher from './components/ShowLauncher';
import MidiSetupView from './components/MidiSetupView';
import { ShowPanel, BreakEditorPanel } from './components/ShowStrip';
import ExportBundleDialog from './components/ExportBundleDialog';
import ShowHistory from './components/ShowHistory';
import AgentPanel from './components/AgentPanel';
import TitleBar from './components/TitleBar';
import { Toaster } from './components/ui/sonner';
import { toast } from 'sonner';
import { BorderBeam } from './components/magicui/border-beam';
import ResizeHandle, { usePersistedSize } from './components/ResizeHandle';
import { midiEngine, COLOR_CHIPS } from './lib/kohadaMidi';
import { PLAY_BOUNDARY_SEC, resolveActiveState } from './lib/playbackState';
import { placeColor, settleEdit } from './lib/stateSpans';
import { foldCuts, openCuts } from './lib/spanCuts';
import { analyzeAudioBuffer } from './lib/audioAnalyzer';
import { buildMidiFileBytes } from './lib/midiExporter';
import { computeCueTransitions, sortShowEvents, migrateFadeEventsToCues } from './lib/transitionMath';
import { parseShowPlan } from './lib/showPlanImporter';
import { generateMetalShowPlan } from './lib/metalShowPlanner';
import { expandMetalMacro } from './lib/metalMacros';
import { tempoAt, tempoStretches } from './lib/tempoMap';
import { sendBreakLook } from './lib/breakLook';
import { UI_THEMES, loadSavedUiThemeId, applyUiTheme } from './lib/uiThemes';
import { useProjectSession } from './lib/useProjectSession';
import { applyPathMap, splitProject } from './lib/projectSession';
import { isSharedFile, useShare } from './lib/useShare';
import { createTrackCache } from './lib/trackCache';
import { createLivePlayback } from './lib/livePlayback';
import { useAgentBridge } from './lib/useAgentBridge';

// Prepared tracks survive song changes for the whole session.
const trackCache = createTrackCache({
  stat: async (path) => window.kohadaAPI.statAudioFile?.(path),
  load: async (path) => analyzeAudioBuffer(await window.kohadaAPI.readAudioFile(path)),
});

function createEmptyShow() {
  return {
    id: `show_${Date.now()}`,
    title: 'Untitled Show',
    items: [],
    activeItemId: null,
    audioPath: '',
    audioName: '',
    duration: 0,
    bpm: 140,
    sections: [],
    events: [],
    updatedAt: Date.now(),
  };
}

/**
 * Normalizes legacy single-song shows into the multi-song + breaks show model.
 */
function normalizeShow(raw) {
  if (!raw) return createEmptyShow();
  if (Array.isArray(raw.items) && raw.items.length > 0) {
    const activeId =
      raw.activeItemId && raw.items.some((i) => i.id === raw.activeItemId)
        ? raw.activeItemId
        : raw.items[0].id;
    const migratedItems = raw.items.map((it) =>
      it.kind === 'song' && Array.isArray(it.events)
        ? { ...it, events: migrateFadeEventsToCues(it.events) }
        : it
    );
    return {
      ...raw,
      items: migratedItems,
      ...(Array.isArray(raw.events) ? { events: migrateFadeEventsToCues(raw.events) } : {}),
      activeItemId: activeId,
    };
  }
  if (raw.audioPath) {
    const songItem = {
      id: `song_${raw.id || Date.now()}`,
      kind: 'song',
      title: raw.title || (raw.audioName || 'Song 1').replace(/\.[^.]+$/, ''),
      audioPath: raw.audioPath,
      audioName: raw.audioName || '',
      duration: raw.duration || 0,
      bpm: raw.bpm || 140,
      sections: raw.sections || [],
      events: migrateFadeEventsToCues(raw.events || []),
      markers: raw.markers || [],
      tracks: raw.tracks || undefined,
    };
    return {
      ...raw,
      items: [songItem],
      activeItemId: songItem.id,
    };
  }
  return { ...createEmptyShow(), ...raw, items: [], activeItemId: null };
}

function createFallbackKohadaShow() {
  const rowNames = ['AMBIENT', 'BUILD', 'DROP', 'GROOVE'];
  const pages = Array.from({ length: 4 }, (_, p) => ({
    index: p,
    name: `PAGE ${p + 1}`,
    cues: Array.from({ length: 32 }, (_, s) => {
      const row = Math.floor(s / 8);
      return {
        page: p,
        slot: s,
        row,
        col: s % 8,
        category: rowNames[row],
        cueId: `P${p + 1}_C${s + 1}`,
        name: `${rowNames[row]} ${(s % 8) + 1}`,
        empty: false,
      };
    }),
    hits: Array.from({ length: 8 }, (_, h) => ({
      page: p,
      index: h,
      cueId: `P${p + 1}_H${h + 1}`,
      name: `HIT ${h + 1}`,
      empty: false,
    })),
  }));
  return { showName: 'Generic Kohada Grid', sourcePath: '', pages };
}

/** The show with new content for the song on screen. */
function withActiveSong(prev, nextSongData) {
  const items = prev.items || [];
  const activeId = prev.activeItemId;
  const updatedItems = items.map((it) =>
    it.id === activeId && it.kind === 'song'
      ? {
          ...it,
          title: nextSongData.title,
          bpm: nextSongData.bpm,
          duration: nextSongData.duration,
          sections: nextSongData.sections,
          events: nextSongData.events,
          markers: nextSongData.markers,
          tracks: nextSongData.tracks,
        }
      : it
  );
  return {
    ...prev,
    items: updatedItems,
    // Keep top-level mirror of active song for backward-compatible exports
    audioPath: nextSongData.audioPath || prev.audioPath,
    audioName: nextSongData.audioName || prev.audioName,
    duration: nextSongData.duration || prev.duration,
    bpm: nextSongData.bpm || prev.bpm,
    sections: nextSongData.sections || prev.sections,
    events: nextSongData.events || prev.events,
    markers: nextSongData.markers || prev.markers,
    tracks: nextSongData.tracks || prev.tracks,
    updatedAt: Date.now(),
  };
}

export default function App() {
  const [activeTab, setActiveTab] = useState('editor'); // editor | launcher | midi
  const [kohadaShow, setKohadaShow] = useState(null);
  const [savedShows, setSavedShows] = useState([]);
  const [show, setShow] = useState(createEmptyShow);
  const [peaks, setPeaks] = useState([]);
  const [transients, setTransients] = useState([]);
  const [selectedEventId, setSelectedEventId] = useState(null);
  const [hoverPreview, setHoverPreview] = useState(null);
  const [isReloadingAsset, setIsReloadingAsset] = useState(false);

  // Responsive left dock (Show Designer | Light Palette) & rail popovers
  const [showLeftDock, setShowLeftDock] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 880 : true
  );
  const [leftDockTab, setLeftDockTab] = useState('show'); // 'show' | 'lights'
  const [uiThemeId, setUiThemeId] = useState(loadSavedUiThemeId);
  const [showThemeMenu, setShowThemeMenu] = useState(false);
  const [showFileMenu, setShowFileMenu] = useState(false);
  const [exportBundleShow, setExportBundleShow] = useState(null);

  const toggleLeftDockTab = useCallback(
    (targetTab) => {
      setShowLeftDock((open) => (open && leftDockTab === targetTab ? false : true));
      setLeftDockTab(targetTab);
    },
    [leftDockTab]
  );

  useEffect(() => {
    applyUiTheme(uiThemeId);
  }, [uiThemeId]);

  const activeUiTheme = useMemo(
    () => UI_THEMES.find((t) => t.id === uiThemeId) || UI_THEMES[0],
    [uiThemeId]
  );

  // Undo / Redo History
  const undoStackRef = useRef([]);
  const redoStackRef = useRef([]);
  const [historyMeta, setHistoryMeta] = useState({ canUndo: false, canRedo: false });

  const syncHistoryMeta = useCallback(() => {
    setHistoryMeta({
      canUndo: undoStackRef.current.length > 0,
      canRedo: redoStackRef.current.length > 0,
    });
  }, []);

  const clearHistory = useCallback(() => {
    undoStackRef.current = [];
    redoStackRef.current = [];
    syncHistoryMeta();
  }, [syncHistoryMeta]);

  const recordUndoSnapshot = useCallback(
    (snap = showRef.current) => {
      if (!snap) return;
      undoStackRef.current.push(snap);
      if (undoStackRef.current.length > 60) undoStackRef.current.shift();
      redoStackRef.current = [];
      syncHistoryMeta();
    },
    [syncHistoryMeta]
  );
  // The timeline only knows the active song, but an undo step is the whole show.
  const recordEditorUndo = useCallback(() => recordUndoSnapshot(showRef.current), [recordUndoSnapshot]);

  // Resizable Left Dock width (persisted)
  const [paletteWidth, setPaletteWidth, resetPaletteWidth] = usePersistedSize(
    'palette_w',
    284,
    236,
    460
  );

  // Playback state
  const [isPlaying, setIsPlaying] = useState(false);
  const [isPlayingShow, setIsPlayingShow] = useState(false);
  const [liveBreakState, setLiveBreakState] = useState(null); // { remainingSec, waitingForGo } | null
  const [currentTime, setCurrentTime] = useState(0);
  const [lastTriggeredEvent, setLastTriggeredEvent] = useState(null);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [loadingTrackName, setLoadingTrackName] = useState('');
  const [uiMode, setUiMode] = useState(() => {
    try {
      return localStorage.getItem('kohada_ui_mode') === 'pro' ? 'pro' : 'simple';
    } catch {
      return 'simple';
    }
  });
  const handleChangeUiMode = useCallback((nextMode) => {
    const mode = nextMode === 'pro' ? 'pro' : 'simple';
    setUiMode(mode);
    try {
      localStorage.setItem('kohada_ui_mode', mode);
    } catch {}
  }, []);
  const [volume, setVolume] = useState(0.85);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [loopRange, setLoopRange] = useState(null);

  // MIDI state
  const [midiOutputs, setMidiOutputs] = useState([]);
  const [selectedPortId, setSelectedPortId] = useState('');
  const [midiLogs, setMidiLogs] = useState([]);
  const [sendGoAfterTile, setSendGoAfterTile] = useState(false);

  // Audio & Show Playback refs
  const audioRef = useRef(null);
  const loadIdRef = useRef(0);
  const playbackIdRef = useRef(0);
  const audioCtxRef = useRef(null);
  const gainNodeRef = useRef(null);
  const sourceNodeRef = useRef(null);
  const volumeRef = useRef(0.85);
  const mutedRef = useRef(false);
  const playStartCtxTimeRef = useRef(0);
  const playOffsetRef = useRef(0);
  const playbackRateRef = useRef(1.0);
  const loopRangeRef = useRef(null);
  const rafRef = useRef(null);
  const breakTimerRef = useRef(null);
  const playheadSubscribersRef = useRef(new Set());
  const lastUiTimeSyncRef = useRef(0);
  const showRef = useRef(show);

  const subscribePlayhead = useCallback((fn) => {
    playheadSubscribersRef.current.add(fn);
    return () => playheadSubscribersRef.current.delete(fn);
  }, []);

  const notifyPlayhead = useCallback((t) => {
    for (const fn of playheadSubscribersRef.current) {
      fn(t);
    }
  }, []);
  const sendGoRef = useRef(sendGoAfterTile);
  const rehearsalRef = useRef(null);
  const isPlayingShowRef = useRef(false);
  const isScrubbingRef = useRef(false);
  const resumeAfterScrubRef = useRef(false);

  useEffect(() => {
    showRef.current = show;
  }, [show]);

  useEffect(() => {
    sendGoRef.current = sendGoAfterTile;
  }, [sendGoAfterTile]);

  useEffect(() => {
    playbackRateRef.current = playbackRate;
  }, [playbackRate]);

  useEffect(() => {
    loopRangeRef.current = loopRange;
  }, [loopRange]);

  useEffect(() => {
    isPlayingShowRef.current = isPlayingShow;
  }, [isPlayingShow]);

  useEffect(() => {
    volumeRef.current = volume;
    mutedRef.current = muted;
    if (gainNodeRef.current) {
      gainNodeRef.current.gain.value = muted ? 0 : volume;
    }
  }, [volume, muted]);

  // Active item & song projection for TimelineEditor
  const activeItem = useMemo(() => {
    const items = show.items || [];
    if (!items.length) return null;
    return items.find((i) => i.id === show.activeItemId) || items[0];
  }, [show.items, show.activeItemId]);

  const activeSong = useMemo(() => {
    if (activeItem?.kind === 'song') return activeItem;
    if (show.audioPath && (!show.items || show.items.length === 0)) return show;
    return null;
  }, [activeItem, show]);

  useEffect(() => {
    setLoopRange(null);
  }, [show.id, activeItem?.id, activeSong?.audioPath]);

  const activeSongRef = useRef(activeSong);
  useEffect(() => {
    activeSongRef.current = activeSong;
  }, [activeSong]);

  const handleVolumeChange = useCallback((val) => {
    const clamped = Math.max(0, Math.min(1, val));
    setVolume(clamped);
    if (clamped > 0 && mutedRef.current) {
      setMuted(false);
    }
  }, []);

  const handleToggleMute = useCallback(() => {
    setMuted((prev) => !prev);
  }, []);

  const showToast = useCallback((msg) => {
    if (!msg) return;
    const text = String(msg);
    if (/^(failed|could not|error)/i.test(text)) {
      toast.error(text);
    } else if (/^(saved|exported|imported|connected|applied|reloaded|loaded|started|added)/i.test(text)) {
      toast.success(text);
    } else {
      toast(text);
    }
  }, []);

  // Project folders: save / save as / unsaved changes / collect files (see lib/useProjectSession)
  const [missingProjects, setMissingProjects] = useState([]);
  const refreshLibrary = useCallback(async () => {
    const list = (await window.kohadaAPI.listShows()) || [];
    const normalized = list.filter((s) => !s.projectMissing).map(normalizeShow);
    setSavedShows(normalized);
    setMissingProjects(list.filter((s) => s.projectMissing));
    return normalized;
  }, []);
  const project = useProjectSession({
    show,
    showRef,
    setShow,
    refreshLibrary,
    notify: showToast,
    onPathsRemapped: (map) => {
      undoStackRef.current = undoStackRef.current.map((snap) => applyPathMap(snap, map));
      redoStackRef.current = redoStackRef.current.map((snap) => applyPathMap(snap, map));
      const loaded = audioRef.current;
      if (loaded?.path) loaded.path = applyPathMap({ audioPath: loaded.path }, map).audioPath;
    },
  });

  // Initialize MIDI, default KohadaShow asset, config, and saved shows
  const [booted, setBooted] = useState(false);
  useEffect(() => {
    let unsubPorts = () => {};
    let unsubLogs = () => {};

    async function boot() {
      const api = window.kohadaAPI;
      const cfg = api ? await api.loadConfig() : {};
      if (typeof cfg.sendGoAfterTile === 'boolean') {
        setSendGoAfterTile(cfg.sendGoAfterTile);
      }

      try {
        await midiEngine.init();
        const chosen = midiEngine.autoSelectBestOutput(cfg.midiPortName);
        setMidiOutputs(midiEngine.getOutputs());
        if (chosen) setSelectedPortId(chosen.id);
      } catch (err) {
        console.error('MIDI init warning:', err);
      }

      unsubPorts = midiEngine.onPortsChange((outputs, selId) => {
        setMidiOutputs(outputs);
        setSelectedPortId(selId || '');
      });
      unsubLogs = midiEngine.onLog((entry) => {
        setMidiLogs((prev) => [entry, ...prev].slice(0, 120));
      });

      if (api) {
        const parsed = await api.loadDefaultKohadaShow();
        const loaded = parsed || createFallbackKohadaShow();
        setKohadaShow(loaded);
        midiEngine.setPageCount(loaded.pages?.length || 4);
        const normalized = await refreshLibrary();

        // Auto-open the last edited show (or most recently updated saved show)
        if (normalized.length > 0) {
          let lastId = '';
          try {
            lastId = localStorage.getItem('kohada_last_show_id') || '';
          } catch {}
          const byRecent = [...normalized].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
          const initialEntry = byRecent.find((s) => s.id === lastId) || byRecent[0];
          const initialShow = initialEntry ? splitProject(initialEntry).show : null;
          if (initialShow) {
            setShow(initialShow);
            project.attach(initialShow, splitProject(initialEntry).projectDir);
            const activeItem =
              (initialShow.items || []).find((i) => i.id === initialShow.activeItemId) ||
              (initialShow.items || []).find((i) => i.kind === 'song');
            if (activeItem?.kind === 'song') decodeSongAudio(activeItem.audioPath);
          }
        }
      } else {
        setKohadaShow(createFallbackKohadaShow());
      }
    }

    boot().finally(() => setBooted(true));
    return () => {
      unsubPorts();
      unsubLogs();
    };
  }, []);

  // Remember last edited show ID so we reopen it automatically on next launch
  useEffect(() => {
    if (show?.id && (show.items?.length > 0 || project.projectDir)) {
      try {
        localStorage.setItem('kohada_last_show_id', show.id);
      } catch {}
    }
  }, [show?.id, show?.items?.length, project.projectDir]);

  // Stop audio & break timers
  const stopAudioInternal = useCallback((resetTime = false, stopWholeShow = false) => {
    playbackIdRef.current++;
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (breakTimerRef.current) {
      clearInterval(breakTimerRef.current);
      breakTimerRef.current = null;
    }
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.onended = null;
        sourceNodeRef.current.stop();
      } catch {}
      sourceNodeRef.current = null;
    }
    midiEngine.releaseAllHolds();
    setIsPlaying(false);
    setLiveBreakState(null);
    if (stopWholeShow) {
      if (rehearsalRef.current) {
        rehearsalRef.current = null;
        midiEngine.triggerEvent({ type: 'release' });
      }
      isPlayingShowRef.current = false;
      setIsPlayingShow(false);
    }
    if (resetTime) {
      playOffsetRef.current = 0;
      setCurrentTime(0);
      notifyPlayhead(0);
      setLastTriggeredEvent(null);
    }
  }, [notifyPlayhead]);

  // Decode audio for a specific song item without mutating show structure
  const decodeSongAudio = useCallback(
    async (filePath, { adding = false } = {}) => {
      const loadId = ++loadIdRef.current;
      const current = !!filePath && audioRef.current?.path === filePath;
      const unload = () => {
        if (adding) return;
        audioRef.current = null;
        setPeaks([]);
        setTransients([]);
      };
      setIsLoadingAudio(false);
      setLoadingTrackName('');
      if (!current) unload();
      if (!filePath) return null;
      try {
        // No "preparing" state unless this track really has to be loaded.
        const analysis = await trackCache.get(filePath, () => {
          if (loadId !== loadIdRef.current) return;
          if (current) unload(); // the file changed on disk
          setLoadingTrackName(filePath.split(/[\\/]/).pop() || 'Audio Track');
          setIsLoadingAudio(true);
        }, current ? audioRef.current.analysis : undefined);
        if (loadId !== loadIdRef.current) return null;
        // Playback compares this object by identity: keep it for an unchanged track.
        if (audioRef.current?.path !== filePath || audioRef.current.analysis !== analysis) {
          audioRef.current = { path: filePath, analysis };
        }
        setPeaks(analysis.peaks);
        setTransients(analysis.transients || []);
        return analysis;
      } catch (err) {
        if (loadId !== loadIdRef.current) return null;
        console.error(err);
        showToast(`Failed to load audio: ${err.message}`);
        return null;
      } finally {
        if (loadId === loadIdRef.current) {
          setIsLoadingAudio(false);
          setLoadingTrackName('');
        }
      }
    },
    [showToast]
  );

  // Opening a different show forgets the previous show's tracks.
  useEffect(() => {
    const paths = (show.items || []).map((it) => it.audioPath).concat(show.audioPath);
    trackCache.openShow(show.id, paths.filter(Boolean));
  }, [show.id]);

  const restoreSnapshot = useCallback((snapshot) => {
    const target = snapshot.items.find((item) => item.id === snapshot.activeItemId) || snapshot.items[0];
    const song = target?.kind === 'song' ? target : null;
    if (song?.id !== activeSongRef.current?.id || song?.audioPath !== activeSongRef.current?.audioPath) {
      stopAudioInternal(true, true);
      activeSongRef.current = song;
      decodeSongAudio(song?.audioPath);
    }
    setShow(snapshot);
  }, [stopAudioInternal, decodeSongAudio]);

  const handleUndo = useCallback(() => {
    if (undoStackRef.current.length === 0) return;
    const prev = undoStackRef.current.pop();
    redoStackRef.current.push(showRef.current);
    restoreSnapshot(prev);
    syncHistoryMeta();
  }, [syncHistoryMeta, restoreSnapshot]);

  const handleRedo = useCallback(() => {
    if (redoStackRef.current.length === 0) return;
    const next = redoStackRef.current.pop();
    undoStackRef.current.push(showRef.current);
    restoreSnapshot(next);
    syncHistoryMeta();
  }, [syncHistoryMeta, restoreSnapshot]);

  // Forward ref for advancing to next item when playing the whole show
  const advanceShowRef = useRef(null);

  const startPlaybackFrom = useCallback(
    async (offsetSec = 0) => {
      const audio = audioRef.current;
      const buf = audio?.analysis.audioBuffer;
      if (!buf || audio.path !== activeSongRef.current?.audioPath) {
        showToast('No audio loaded for this song.');
        return;
      }

      stopAudioInternal(false, false);

      const playbackId = playbackIdRef.current;
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new AudioCtx();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        await ctx.resume();
        if (playbackIdRef.current !== playbackId || audioRef.current !== audio) return;
      }

      const clampedOffset = Math.max(0, Math.min(buf.duration - 0.05, offsetSec));
      const rate = playbackRateRef.current || 1.0;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.playbackRate.value = rate;
      if (!gainNodeRef.current || gainNodeRef.current.context !== ctx) {
        gainNodeRef.current = ctx.createGain();
        gainNodeRef.current.connect(ctx.destination);
      }
      gainNodeRef.current.gain.value = mutedRef.current ? 0 : volumeRef.current;
      src.connect(gainNodeRef.current);

      const playingSong = activeSongRef.current;
      const live = createLivePlayback({
        events: playingSong.events,
        songBpm: playingSong.bpm,
        startSec: clampedOffset,
        engine: midiEngine,
        sendGoAfterTile: () => sendGoRef.current,
      });
      playOffsetRef.current = clampedOffset;
      setIsPlaying(true);
      notifyPlayhead(clampedOffset);

      // Reset Kohada LX to defaults (Release All) and restore persistent state at playhead. Live
      // events wait for its last message, or a late one could undo them.
      await new Promise((resolve) => {
        midiEngine.restorePlaybackState(live.state, { sendGoAfterTile: sendGoRef.current, onDone: resolve });
      });
      if (playbackIdRef.current !== playbackId || audioRef.current !== audio) return;

      playStartCtxTimeRef.current = ctx.currentTime;
      sourceNodeRef.current = src;

      src.onended = () => {
        if (sourceNodeRef.current === src) {
          stopAudioInternal(true, false);
          if (isPlayingShowRef.current) {
            advanceShowRef.current?.();
          }
        }
      };

      const finalExcerpt = rehearsalRef.current && rehearsalRef.current.to === activeSongRef.current?.id;
      const { end } = rehearsalWindow(rehearsalRef.current, activeSongRef.current?.id, buf.duration);
      if (finalExcerpt) src.start(0, clampedOffset, Math.max(0, end - clampedOffset));
      else src.start(0, clampedOffset);
      lastUiTimeSyncRef.current = performance.now();

      const tick = () => {
        if (!sourceNodeRef.current || !audioCtxRef.current) return;
        const activeRate = playbackRateRef.current || 1.0;
        const elapsed =
          playOffsetRef.current +
          (audioCtxRef.current.currentTime - playStartCtxTimeRef.current) * activeRate;

        if (finalExcerpt && elapsed >= end) {
          stopAudioInternal(true, true);
          return;
        }

        // 60/144fps GPU playhead update with zero React re-render cost
        notifyPlayhead(elapsed);

        // Edits made while playing are picked up here; see livePlayback.ts for what they send.
        const song = activeSongRef.current?.id === playingSong.id ? activeSongRef.current : playingSong;
        const fired = live.tick(elapsed, song.events, finalExcerpt ? end : undefined);
        if (fired) setLastTriggeredEvent(fired);

        // Sync React UI state (LCD readout & Stage Monitor) at ~20Hz or immediately on cue trigger
        const nowMs = performance.now();
        if (fired || nowMs - lastUiTimeSyncRef.current >= 50) {
          lastUiTimeSyncRef.current = nowMs;
          setCurrentTime(elapsed);
        }

        const lr = loopRangeRef.current;
        if (lr && lr.end > lr.start + 0.25 && elapsed >= lr.end) {
          startPlaybackFrom(lr.start);
          return;
        }

        if (elapsed >= buf.duration) {
          stopAudioInternal(true, false);
          if (isPlayingShowRef.current) {
            advanceShowRef.current?.();
          }
          return;
        }
        rafRef.current = requestAnimationFrame(tick);
      };

      rafRef.current = requestAnimationFrame(tick);
    },
    [stopAudioInternal, showToast, notifyPlayhead]
  );

  // Play a specific item index in show.items (song or break) during whole-show playback
  const playShowItemAtIndex = useCallback(
    async (idx) => {
      const items = showRef.current.items || [];
      if (idx < 0 || idx >= items.length) {
        stopAudioInternal(true, true);
        showToast('Show finished!');
        return;
      }

      const item = items[idx];
      setShow((prev) => ({ ...prev, activeItemId: item.id }));
      setLoopRange(null);

      if (item.kind === 'break') {
        stopAudioInternal(true, false);
        // Trigger break lighting action
        sendBreakLook(midiEngine, item.lightingMode, sendGoRef.current);

        if (item.waitForGo) {
          setLiveBreakState({ remainingSec: 0, waitingForGo: true, itemIndex: idx });
        } else {
          const total = Math.max(2, Number(item.duration) || 15);
          const startedAt = performance.now();
          setLiveBreakState({ remainingSec: total, waitingForGo: false, itemIndex: idx });
          breakTimerRef.current = setInterval(() => {
            const rem = total - (performance.now() - startedAt) / 1000;
            if (rem <= 0) {
              clearInterval(breakTimerRef.current);
              breakTimerRef.current = null;
              setLiveBreakState(null);
              if (item.lightingMode === 'blackout') {
                midiEngine.triggerEvent({ type: 'accent', accentIndex: 1 }); // un-blackout before next song
              }
              if (isPlayingShowRef.current) {
                playShowItemAtIndex(idx + 1);
              }
            } else {
              setLiveBreakState({ remainingSec: rem, waitingForGo: false, itemIndex: idx });
            }
          }, 100);
        }
        return;
      }

      // Song item
      activeSongRef.current = item;
      const decoded = await decodeSongAudio(item.audioPath);
      if (!decoded && activeSongRef.current === item && isPlayingShowRef.current) {
        stopAudioInternal(true, true);
      } else if (decoded && isPlayingShowRef.current) {
        const { start } = rehearsalWindow(rehearsalRef.current, item.id, decoded.audioBuffer.duration);
        await startPlaybackFrom(start);
      }
    },
    [stopAudioInternal, decodeSongAudio, startPlaybackFrom, showToast]
  );

  useEffect(() => {
    advanceShowRef.current = () => {
      if (rehearsalRef.current && rehearsalRef.current.to === activeSongRef.current?.id) {
        stopAudioInternal(true, true);
        showToast('Rehearsal complete');
        return;
      }
      const items = showRef.current.items || [];
      const curIdx = items.findIndex((i) => i.id === showRef.current.activeItemId);
      if (curIdx >= 0 && curIdx + 1 < items.length) {
        playShowItemAtIndex(curIdx + 1);
      } else {
        stopAudioInternal(true, true);
        showToast('Show playback complete!');
      }
    };
  }, [playShowItemAtIndex, stopAudioInternal, showToast]);

  const handlePlayWholeShow = async () => {
    const items = show.items || [];
    if (!items.length) return;
    const startIdx = Math.max(0, items.findIndex((i) => i.id === show.activeItemId));
    isPlayingShowRef.current = true;
    setIsPlayingShow(true);
    await playShowItemAtIndex(startIdx);
  };

  const handleContinueFromBreak = () => {
    const items = showRef.current.items || [];
    const curIdx = items.findIndex((i) => i.id === showRef.current.activeItemId);
    const curItem = items[curIdx];
    if (curItem?.kind === 'break' && curItem.lightingMode === 'blackout') {
      midiEngine.triggerEvent({ type: 'accent', accentIndex: 1 });
    }
    if (breakTimerRef.current) {
      clearInterval(breakTimerRef.current);
      breakTimerRef.current = null;
    }
    setLiveBreakState(null);
    if (curIdx >= 0 && curIdx + 1 < items.length) {
      playShowItemAtIndex(curIdx + 1);
    } else {
      stopAudioInternal(true, true);
    }
  };

  const handlePlayPause = useCallback(() => {
    if (isPlaying) {
      const rate = playbackRateRef.current || 1.0;
      const elapsed =
        playOffsetRef.current +
        (sourceNodeRef.current && audioCtxRef.current
          ? (audioCtxRef.current.currentTime - playStartCtxTimeRef.current) * rate
          : 0);
      stopAudioInternal(false, false);
      midiEngine.pauseLights();
      playOffsetRef.current = elapsed;
      setCurrentTime(elapsed);
    } else {
      startPlaybackFrom(playOffsetRef.current || currentTime);
    }
  }, [isPlaying, currentTime, stopAudioInternal, startPlaybackFrom]);

  const handleStopPlayback = useCallback(() => {
    isScrubbingRef.current = false;
    resumeAfterScrubRef.current = false;
    stopAudioInternal(true, true);
    midiEngine.pauseLights();
  }, [stopAudioInternal]);

  const handlePlaybackRateChange = useCallback(
    (nextRate) => {
      const clamped = Math.max(0.5, Math.min(1.5, Number(nextRate) || 1.0));
      if (isPlaying && audioCtxRef.current) {
        const oldRate = playbackRateRef.current || 1.0;
        const elapsed =
          playOffsetRef.current +
          (sourceNodeRef.current
            ? (audioCtxRef.current.currentTime - playStartCtxTimeRef.current) * oldRate
            : 0);
        playbackRateRef.current = clamped;
        setPlaybackRate(clamped);
        startPlaybackFrom(elapsed);
      } else {
        playbackRateRef.current = clamped;
        setPlaybackRate(clamped);
      }
    },
    [isPlaying, startPlaybackFrom]
  );

  const handleSeek = useCallback(
    (newTime, options) => {
      const dur = activeSongRef.current?.duration || 0;
      const clamped = Math.max(0, Math.min(dur, newTime));
      if (options?.scrubbing) {
        if (!isScrubbingRef.current) {
          isScrubbingRef.current = true;
          resumeAfterScrubRef.current = isPlaying;
          if (isPlaying) {
            stopAudioInternal(false, false);
          }
        }
        playOffsetRef.current = clamped;
        notifyPlayhead(clamped);
        setCurrentTime(clamped);
        return;
      }

      const shouldPlay = isPlaying || resumeAfterScrubRef.current;
      isScrubbingRef.current = false;
      resumeAfterScrubRef.current = false;
      playOffsetRef.current = clamped;
      notifyPlayhead(clamped);
      setCurrentTime(clamped);
      if (shouldPlay) {
        startPlaybackFrom(clamped);
      }
    },
    [isPlaying, stopAudioInternal, startPlaybackFrom, notifyPlayhead]
  );

  // Update the currently active Song item inside show.items
  const handleUpdateActiveSong = useCallback(
    (nextSongData, opts = { recordHistory: true }) => {
      if (opts?.recordHistory !== false) {
        recordUndoSnapshot(showRef.current);
      }
      setShow((prev) => withActiveSong(prev, nextSongData));
    },
    [recordUndoSnapshot]
  );

  // Select a song or break in the Show Strip
  const handleSelectShowItem = useCallback(
    async (itemId) => {
      const target = (showRef.current.items || []).find((i) => i.id === itemId);
      if (!target) return;
      stopAudioInternal(true, true);
      setSelectedEventId(null);
      setLoopRange(null);
      setShow((prev) => ({ ...prev, activeItemId: itemId }));
      activeSongRef.current = target.kind === 'song' ? target : null;
      await decodeSongAudio(activeSongRef.current?.audioPath);
    },
    [stopAudioInternal, decodeSongAudio]
  );

  // Agent connection: answers reads from the open show, and shows a place in the editor.
  // Unlike handleSelectShowItem and handleSeek this never stops or starts playback, and so never
  // sends MIDI. The bridge refuses the call while anything is playing, paused in a rehearsal or dragged.
  const showPlaceForAgent = (itemId, sec) => {
    const target = (showRef.current.items || []).find((i) => i.id === itemId);
    if (!target) return;
    if (showRef.current.activeItemId !== itemId) {
      setSelectedEventId(null);
      setShow((prev) => ({ ...prev, activeItemId: itemId }));
      activeSongRef.current = target.kind === 'song' ? target : null;
      void decodeSongAudio(activeSongRef.current?.audioPath);
    }
    playOffsetRef.current = sec;
    notifyPlayhead(sec);
    setCurrentTime(sec);
    setActiveTab('editor');
  };
  // One undo step, on its own song. Computed here and not in setShow, because the agent is told the result.
  const applyAgentEdit = (itemId, sec, events) => {
    showPlaceForAgent(itemId, sec);
    const before = { ...showRef.current, activeItemId: itemId };
    const after = withActiveSong(before, { ...before.items.find((i) => i.id === itemId), events });
    recordUndoSnapshot(before);
    showRef.current = after;
    setShow(after);
    setSelectedEventId(null);
    return { before, after };
  };
  const agentChanges = useAgentBridge({
    ready: booted,
    show,
    showRef,
    palette: kohadaShow,
    projectOpen: !!project.projectDir,
    dirty: project.dirty,
    isPlaying: () => isPlaying || !!liveBreakState || isPlayingShowRef.current || !!rehearsalRef.current,
    isScrubbing: () => isScrubbingRef.current,
    isLoading: isLoadingAudio,
    showPlace: showPlaceForAgent,
    applyEdit: applyAgentEdit,
    undo: handleUndo,
  });

  // Start a brand-new Show from a dropped audio file
  const handleCreateShowFromAudioFile = useCallback(
    async (filePath, fileName) => {
      if (!filePath) {
        showToast('Could not read file path for dropped audio.');
        return;
      }
      if (project.projectDir) {
        // A project is open: the dropped song joins it (and is copied into its audio folder).
        await addSongRef.current({ filePath, fileName });
        return;
      }
      if (!(await project.confirmDiscard('Dropping a song starts a new show.'))) return;
      stopAudioInternal(true, true);
      clearHistory();
      const analysis = await decodeSongAudio(filePath, { adding: true });
      if (!analysis) return;

      const resolvedName = fileName || filePath.split(/[\\/]/).pop() || 'New Song.mp3';
      const cleanTitle = resolvedName.replace(/\.[^.]+$/, '');
      const songItem = {
        id: `song_${Date.now()}`,
        kind: 'song',
        title: cleanTitle,
        audioPath: filePath,
        audioName: resolvedName,
        duration: Number(analysis.duration.toFixed(2)),
        bpm: analysis.bpm,
        sections: analysis.sections,
        events: [],
        markers: [],
      };

      const freshShow = {
        ...createEmptyShow(),
        title: cleanTitle,
        items: [songItem],
        activeItemId: songItem.id,
        audioPath: songItem.audioPath,
        audioName: songItem.audioName,
        duration: songItem.duration,
        bpm: songItem.bpm,
        sections: songItem.sections,
        events: songItem.events,
        updatedAt: Date.now(),
      };

      setShow(freshShow);
      project.attach(freshShow, null, { saved: false });
      setActiveTab('editor');
      showToast(`Started new show "${cleanTitle}" (${analysis.bpm} BPM, ${analysis.sections.length} sections)`);
    },
    [stopAudioInternal, clearHistory, decodeSongAudio, showToast, project.projectDir, project.confirmDiscard, project.attach]
  );

  // External file drag-and-drop overlay state (only for OS file drags, never internal cue drags)
  const [isFileDragging, setIsFileDragging] = useState(false);
  const fileDragDepthRef = useRef(0);

  useEffect(() => {
    const isExternalFileDrag = (e) => {
      const types = e.dataTransfer?.types;
      return Boolean(types && Array.from(types).includes('Files'));
    };

    const onDragEnter = (e) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      fileDragDepthRef.current += 1;
      setIsFileDragging(true);
    };

    const onDragOver = (e) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };

    const onDragLeave = (e) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      fileDragDepthRef.current = Math.max(0, fileDragDepthRef.current - 1);
      if (fileDragDepthRef.current === 0) {
        setIsFileDragging(false);
      }
    };

    const onDrop = (e) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      fileDragDepthRef.current = 0;
      setIsFileDragging(false);

      const files = Array.from(e.dataTransfer?.files || []);
      if (!files.length) return;

      const sharedFile = files.find((file) => isSharedFile(file.name || ''));
      if (sharedFile) {
        const sharedPath = window.kohadaAPI?.getPathForFile?.(sharedFile);
        if (sharedPath) void openSharedRef.current(sharedPath);
        return;
      }

      const audioFiles = files.filter(
        (file) =>
          (file.type && file.type.startsWith('audio/')) ||
          /\.(mp3|wav|ogg|flac|m4a|aac|webm)$/i.test(file.name || '')
      );

      if (!audioFiles.length) {
        showToast('Drop audio files (MP3, WAV, OGG, FLAC, M4A, AAC) to add them to the show, or a shared .kproject / .ksong file.');
        return;
      }

      const presets = audioFiles
        .map((file) => ({
          filePath: window.kohadaAPI?.getPathForFile?.(file) || file.path || '',
          fileName: file.name,
        }))
        .filter((p) => Boolean(p.filePath))
        .sort((a, b) =>
          (a.fileName || '').localeCompare(b.fileName || '', undefined, {
            numeric: true,
            sensitivity: 'base',
          })
        );

      if (!presets.length) {
        showToast('Could not read file path for dropped audio.');
        return;
      }

      void addSongRef.current(presets);
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [handleCreateShowFromAudioFile, showToast]);

  // Add one or more songs to the current Show (or start a show if empty)
  const handleAddSongToShow = async (preset) => {
    stopAudioInternal(true, true);
    const firstSongPath =
      (showRef.current?.items || []).find((it) => it.kind === 'song' && it.audioPath)?.audioPath ||
      showRef.current?.audioPath ||
      undefined;
    let chosenList = [];
    if (Array.isArray(preset)) {
      chosenList = preset.filter((p) => p && typeof p.filePath === 'string');
    } else if (preset && typeof preset.filePath === 'string') {
      chosenList = [preset];
    } else if (window.kohadaAPI?.openAudioFilesDialog) {
      chosenList = (await window.kohadaAPI.openAudioFilesDialog(firstSongPath)) || [];
    } else {
      const single = await window.kohadaAPI.openAudioDialog(firstSongPath);
      if (single) chosenList = [single];
    }
    if (!chosenList.length) return;

    const baseTs = Date.now();
    let addedCount = 0;
    let firstAdded = null;
    for (let i = 0; i < chosenList.length; i++) {
      const chosen = chosenList[i];
      // With a project open the file is copied into <project>/audio first.
      const picked = await project.importAudio(chosen.filePath);
      if (!picked) continue;
      const analysis = await decodeSongAudio(picked.filePath, { adding: true });
      if (!analysis) continue;

      const cleanTitle = (picked.fileName || 'New Song').replace(/\.[^.]+$/, '');
      const songItem = {
        id: `song_${baseTs}_${i}`,
        kind: 'song',
        title: cleanTitle,
        audioPath: picked.filePath,
        audioName: picked.fileName,
        duration: Number(analysis.duration.toFixed(2)),
        bpm: analysis.bpm,
        sections: analysis.sections,
        events: [],
        markers: [],
      };
      if (addedCount === 0) {
        recordUndoSnapshot(showRef.current);
        firstAdded = songItem;
      }
      addedCount++;
      setShow((prev) => {
        const nextItems = [...(prev.items || []), songItem];
        return {
          ...prev,
          title: prev.items?.length ? prev.title : songItem.title,
          items: nextItems,
          activeItemId: songItem.id,
          audioPath: songItem.audioPath,
          audioName: songItem.audioName,
          duration: songItem.duration,
          bpm: songItem.bpm,
          sections: songItem.sections,
          events: songItem.events,
          updatedAt: Date.now(),
        };
      });
    }
    if (!addedCount || !firstAdded) return;

    setActiveTab('editor');
    if (addedCount === 1) {
      showToast(`Added "${firstAdded.title}" (${firstAdded.bpm} BPM, ${firstAdded.sections.length} sections)`);
    } else {
      showToast(`Added ${addedCount} songs to show`);
    }
  };

  const openSharedRef = useRef(() => {});
  const addSongRef = useRef(handleAddSongToShow);
  addSongRef.current = handleAddSongToShow;

  // Replace the audio file of the active song. The song keeps its id and cues;
  // because the timing may no longer match, its cues are flagged for review.
  const handleReplaceSongAudio = async () => {
    const song = activeSongRef.current;
    if (!song || song.kind !== 'song') return;
    const chosen = await window.kohadaAPI.openAudioDialog(song.audioPath || undefined);
    if (!chosen) return;
    const picked = await project.importAudio(chosen.filePath);
    if (!picked) return;
    if (picked.filePath === song.audioPath) {
      showToast('This song already uses that file.');
      return;
    }
    stopAudioInternal(true, true);
    const analysis = await decodeSongAudio(picked.filePath);
    if (!analysis) {
      decodeSongAudio(song.audioPath);
      return;
    }
    const duration = Number(analysis.duration.toFixed(2));
    recordUndoSnapshot(showRef.current);
    setShow((prev) => ({
      ...prev,
      items: (prev.items || []).map((it) =>
        it.id === song.id
          ? {
              ...it,
              audioPath: picked.filePath,
              audioName: picked.fileName,
              duration,
              cuesNeedReview: (it.events || []).length > 0 ? true : it.cuesNeedReview,
            }
          : it
      ),
      ...(prev.activeItemId === song.id
        ? { audioPath: picked.filePath, audioName: picked.fileName, duration }
        : {}),
      updatedAt: Date.now(),
    }));
    showToast(
      (song.events || []).length > 0
        ? `Replaced the audio of "${song.title}". Its cues are flagged for review.`
        : `Replaced the audio of "${song.title}".`
    );
  };

  const handleMarkCuesReviewed = (songId) => {
    recordUndoSnapshot(showRef.current);
    setShow((prev) => ({
      ...prev,
      items: (prev.items || []).map((it) => {
        if (it.id !== songId || !it.cuesNeedReview) return it;
        const { cuesNeedReview: _flag, ...rest } = it;
        return rest;
      }),
      updatedAt: Date.now(),
    }));
  };

  // Insert a Break right after the currently active item
  const handleAddBreakToShow = () => {
    const breakItem = {
      id: `brk_${Date.now()}`,
      kind: 'break',
      title: 'Intermission',
      duration: 15,
      waitForGo: false,
      lightingMode: 'release',
      notes: '',
    };
    recordUndoSnapshot(showRef.current);
    setShow((prev) => {
      const items = [...(prev.items || [])];
      const curIdx = items.findIndex((i) => i.id === prev.activeItemId);
      const insertAt = curIdx >= 0 ? curIdx + 1 : items.length;
      items.splice(insertAt, 0, breakItem);
      return { ...prev, items, activeItemId: breakItem.id, updatedAt: Date.now() };
    });
    stopAudioInternal(true, true);
    setActiveTab('editor');
    showToast('Added Break to show');
  };

  const handleMoveShowItem = (itemId, dir) => {
    recordUndoSnapshot(showRef.current);
    setShow((prev) => {
      const items = [...(prev.items || [])];
      const idx = items.findIndex((i) => i.id === itemId);
      const nextIdx = idx + dir;
      if (idx < 0 || nextIdx < 0 || nextIdx >= items.length) return prev;
      const [moved] = items.splice(idx, 1);
      items.splice(nextIdx, 0, moved);
      return { ...prev, items, updatedAt: Date.now() };
    });
  };

  const handleReorderShowItem = (fromIdx, toIdx) => {
    if (fromIdx === toIdx) return;
    recordUndoSnapshot(showRef.current);
    setShow((prev) => {
      const items = [...(prev.items || [])];
      if (fromIdx < 0 || fromIdx >= items.length || toIdx < 0 || toIdx >= items.length) return prev;
      const [moved] = items.splice(fromIdx, 1);
      items.splice(toIdx, 0, moved);
      return { ...prev, items, updatedAt: Date.now() };
    });
  };

  const handleRemoveShowItem = async (itemId) => {
    const items = showRef.current.items || [];
    const remaining = items.filter((i) => i.id !== itemId);
    recordUndoSnapshot(showRef.current);
    stopAudioInternal(true, true);
    const nextActive = remaining[0] || null;
    setShow((prev) => ({
      ...prev,
      items: remaining,
      activeItemId: nextActive?.id || null,
      updatedAt: Date.now(),
    }));
    await decodeSongAudio(nextActive?.kind === 'song' ? nextActive.audioPath : null);
  };

  const handleUpdateBreakItem = (updatedBreak) => {
    setShow((prev) => ({
      ...prev,
      items: (prev.items || []).map((it) => (it.id === updatedBreak.id ? updatedBreak : it)),
      updatedAt: Date.now(),
    }));
  };

  // Import a generated Kohada Show Plan (.kplan.json) as a song in the show
  const applyParsedShowPlan = useCallback(
    async (plan, { mode = 'replace' } = {}) => {
      const curSong = activeSongRef.current;
      const mergeMode = mode === 'merge' && !!curSong?.audioPath;

      let audioPath = plan.audioPath || curSong?.audioPath || '';
      let audioName = plan.audioName || curSong?.audioName || '';
      const hasPlanAudio = audioPath && (await window.kohadaAPI.audioExists?.(audioPath));

      if (!hasPlanAudio && !curSong?.audioPath) {
        const picked = await window.kohadaAPI.openAudioDialog();
        if (!picked) {
          showToast('Pick the song audio file to view the imported plan.');
          return;
        }
        audioPath = picked.filePath;
        audioName = picked.fileName;
      }

      if (audioPath) {
        // With a project open, audio from outside is copied into <project>/audio.
        const local = await project.importAudio(audioPath);
        if (!local) return;
        if (local.filePath !== audioPath) {
          audioPath = local.filePath;
          audioName = local.fileName;
        }
      }

      stopAudioInternal(true, true);
      const analysis = await decodeSongAudio(audioPath, { adding: true });
      if (!analysis) return;

      const songObj = {
        id: mergeMode ? curSong.id : `song_${Date.now()}`,
        kind: 'song',
        title: plan.title || curSong?.title || audioName.replace(/\.[^.]+$/, '') || 'Imported Song',
        audioPath,
        audioName: audioName || audioPath.split(/[\\/]/).pop() || 'audio.mp3',
        duration: Number((analysis?.duration || plan.duration || curSong?.duration || 0).toFixed(2)),
        bpm: plan.bpm || curSong?.bpm || analysis?.bpm || 140,
        tracks: plan.tracks || curSong?.tracks,
        sections: plan.sections.length > 0 ? plan.sections : curSong?.sections || analysis?.sections || [],
        events: mergeMode
          ? [...(curSong.events || []), ...plan.events].sort((a, b) => a.time - b.time)
          : plan.events,
        markers: mergeMode
          ? [...(curSong.markers || []), ...plan.markers].sort((a, b) => a.time - b.time)
          : plan.markers,
      };

      recordUndoSnapshot(showRef.current);
      setShow((prev) => {
        const items = prev.items || [];
        const exists = items.some((i) => i.id === songObj.id);
        const nextItems = exists
          ? items.map((i) => (i.id === songObj.id ? songObj : i))
          : [...items, songObj];
        return {
          ...prev,
          title: items.length === 0 ? songObj.title : prev.title,
          items: nextItems,
          activeItemId: songObj.id,
          audioPath: songObj.audioPath,
          audioName: songObj.audioName,
          duration: songObj.duration,
          bpm: songObj.bpm,
          sections: songObj.sections,
          events: songObj.events,
          updatedAt: Date.now(),
        };
      });
      setActiveTab('editor');
      showToast(`Imported plan "${songObj.title}" (${plan.summary.events} events)`);
    },
    [stopAudioInternal, decodeSongAudio, recordUndoSnapshot, showToast]
  );

  const handleImportShowPlan = async () => {
    try {
      const picked = await window.kohadaAPI.openShowPlanDialog();
      if (!picked) return;
      const plan = parseShowPlan(picked.content, {
        kohadaShow,
        fallbackDuration: activeSong?.duration || 0,
      });
      await applyParsedShowPlan(plan, { mode: 'replace' });
    } catch (err) {
      console.error(err);
      showToast(`Failed to import show plan: ${err.message}`);
    }
  };

  // Kohada .asset & Atlas Handlers
  const handleImportKohadaAsset = async () => {
    try {
      const parsed = await window.kohadaAPI.openKohadaAssetDialog();
      if (!parsed) return;
      setKohadaShow(parsed);
      midiEngine.setPageCount(parsed.pages?.length || 4);
      const cfg = await window.kohadaAPI.loadConfig();
      await window.kohadaAPI.saveConfig({ ...cfg, kohadaAssetPath: parsed.sourcePath });
      showToast(`Loaded ${parsed.showName} (${parsed.pages.length} pages)`);
    } catch (err) {
      showToast(`Could not parse .asset: ${err.message}`);
    }
  };

  const handleReloadKohadaAsset = async () => {
    if (!window.kohadaAPI?.reloadKohadaShow) return;
    setIsReloadingAsset(true);
    try {
      const parsed = await window.kohadaAPI.reloadKohadaShow({
        assetPath: kohadaShow?.sourcePath || undefined,
      });
      if (!parsed) return;
      setKohadaShow(parsed);
      midiEngine.setPageCount(parsed.pages?.length || 4);
      showToast(`Reloaded ${parsed.showName} (${parsed.pages.length} pages)`);
    } catch (err) {
      showToast(`Reload failed: ${err.message}`);
    } finally {
      setIsReloadingAsset(false);
    }
  };

  const handlePickKohadaAtlas = async () => {
    if (!window.kohadaAPI?.openKohadaAtlasDialog || !window.kohadaAPI?.reloadKohadaShow) return;
    try {
      const picked = await window.kohadaAPI.openKohadaAtlasDialog();
      if (!picked?.filePath) return;
      const cfg = await window.kohadaAPI.loadConfig();
      await window.kohadaAPI.saveConfig({ ...cfg, kohadaAtlasPath: picked.filePath });
      const parsed = await window.kohadaAPI.reloadKohadaShow({
        assetPath: kohadaShow?.sourcePath || undefined,
        atlasOverridePath: picked.filePath,
      });
      if (parsed) {
        setKohadaShow(parsed);
        midiEngine.setPageCount(parsed.pages?.length || 4);
        showToast('Applied custom atlas.');
      }
    } catch (err) {
      showToast(`Could not load atlas: ${err.message}`);
    }
  };

  const handleClearKohadaAtlas = async () => {
    if (!window.kohadaAPI?.reloadKohadaShow) return;
    try {
      const cfg = await window.kohadaAPI.loadConfig();
      const { kohadaAtlasPath: _removed, ...rest } = cfg || {};
      await window.kohadaAPI.saveConfig(rest);
      const parsed = await window.kohadaAPI.reloadKohadaShow({
        assetPath: kohadaShow?.sourcePath || undefined,
        atlasOverridePath: null,
      });
      if (parsed) {
        setKohadaShow(parsed);
        showToast('Cleared custom atlas override.');
      }
    } catch (err) {
      showToast(`Failed to clear atlas: ${err.message}`);
    }
  };

  const handleTogglePreferLatestAtlas = async (preferLatest) => {
    if (!window.kohadaAPI?.reloadKohadaShow) return;
    try {
      const cfg = await window.kohadaAPI.loadConfig();
      await window.kohadaAPI.saveConfig({ ...cfg, preferLatestUserAtlas: preferLatest });
      const parsed = await window.kohadaAPI.reloadKohadaShow({
        assetPath: kohadaShow?.sourcePath || undefined,
        preferLatestUserAtlas: preferLatest,
      });
      if (parsed) {
        setKohadaShow(parsed);
        showToast(preferLatest ? 'Using latest venue atlas' : 'Using .asset default previews');
      }
    } catch (err) {
      showToast(`Failed to switch atlas mode: ${err.message}`);
    }
  };

  // Save / Load / Export Shows
  // Save writes show.kshow.json in the project folder; a show without a
  // project folder (new, legacy, imported, restored) goes through Save As.
  const handleSaveShow = useCallback(() => project.save(), [project.save]);
  const handleSaveShowAs = useCallback(() => project.saveAs(), [project.saveAs]);

  // Global Ctrl+S / Cmd+S shortcut to save current progress from anywhere in the app
  useEffect(() => {
    const onGlobalKeyDown = (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!e.repeat) {
          if (e.shiftKey) handleSaveShowAs();
          else handleSaveShow();
        }
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, [handleSaveShow, handleSaveShowAs]);

  const handleDeleteShow = async (id) => {
    await window.kohadaAPI.deleteShow(id);
    await refreshLibrary();
    showToast('Show deleted.');
  };

  // The launcher's copy of a show can be older than what was just saved
  // (e.g. "Save" chosen in the unsaved-changes prompt): always open the latest.
  const latestLibraryEntry = async (target) => {
    const list = await refreshLibrary();
    return (
      list.find((s) => s.id === target.id && (s.projectDir || null) === (target.projectDir || null)) ||
      target
    );
  };

  const handleEditShow = async (targetShow, { saved = true } = {}) => {
    if (!(await project.confirmDiscard())) return false;
    stopAudioInternal(true, true);
    clearHistory();
    const source = saved
      ? { ...(await latestLibraryEntry(targetShow)), activeItemId: targetShow.activeItemId }
      : targetShow;
    const opened = splitProject(source);
    const norm = normalizeShow(opened.show);
    project.attach(norm, opened.projectDir, { saved });
    setLoopRange(null);
    showRef.current = norm;
    setShow(norm);
    const item = norm.items.find((i) => i.id === norm.activeItemId) || norm.items[0];
    activeSongRef.current = item?.kind === 'song' ? item : null;
    await decodeSongAudio(activeSongRef.current?.audioPath);
    setActiveTab('editor');
    return true;
  };

  const handleOpenProject = async (mode = 'folder') => {
    const entry = await project.pickProject(mode);
    if (!entry) return;
    if (await handleEditShow(entry)) showToast(`Opened project "${entry.title}" from ${entry.projectDir}`);
  };

  // Sharing: .kproject / .ksong files and missing audio (see lib/useShare)
  const applyShareEdit = (next) => {
    const norm = normalizeShow(next);
    recordUndoSnapshot(showRef.current);
    stopAudioInternal(true, true);
    setSelectedEventId(null);
    showRef.current = norm;
    setShow(norm);
    const item = norm.items.find((i) => i.id === norm.activeItemId) || norm.items[0];
    activeSongRef.current = item?.kind === 'song' ? item : null;
    void decodeSongAudio(activeSongRef.current?.audioPath);
    setActiveTab('editor');
    return norm;
  };
  const share = useShare({
    show,
    showRef,
    projectDir: project.projectDir,
    savedShows,
    kohadaShow,
    saveProject: project.save,
    openEntry: handleEditShow,
    refreshLibrary,
    applyEdit: applyShareEdit,
    undo: handleUndo,
  });
  openSharedRef.current = share.open;

  // A project received from someone brings its own light palette. It is used when
  // no Kohada .asset is loaded here, and offered when the loaded one differs.
  const ownAssetRef = useRef(null);
  if (kohadaShow?.sourcePath) ownAssetRef.current = kohadaShow;
  const assetReady = !!kohadaShow;
  useEffect(() => {
    if (!assetReady) return undefined;
    let current = true;
    const use = (asset) => {
      setKohadaShow(asset);
      midiEngine.setPageCount(asset.pages?.length || 4);
    };
    share.loadPalette(project.projectDir).then((received) => {
      if (!current) return;
      const own = ownAssetRef.current;
      setKohadaShow((prev) => {
        const next = own || received || (prev?.fromShare ? createFallbackKohadaShow() : prev);
        midiEngine.setPageCount(next.pages?.length || 4);
        return next;
      });
      if (own && received && share.looksOf(own) !== share.looksOf(received)) {
        toast(`This project was made with the light palette "${received.showName}", which differs from yours.`, {
          id: 'share-palette',
          duration: 15000,
          action: { label: 'Use theirs here', onClick: () => use(received) },
        });
      }
    });
    return () => {
      current = false;
      toast.dismiss('share-palette');
    };
  }, [project.projectDir, assetReady]);

  const handleLocateProject = async (entry) => {
    const res = await window.kohadaAPI.locateProject(entry.projectDir);
    if (res.status === 'error') showToast(res.message);
    await refreshLibrary();
    if (res.status === 'opened') showToast(`Found "${res.show.title}" in ${res.show.projectDir}`);
  };

  // Removes a project from the list only. Nothing on disk is deleted.
  const handleForgetProject = async (entry) => {
    await window.kohadaAPI.forgetProject(entry.projectDir);
    if (project.projectDir === entry.projectDir) project.detach();
    await refreshLibrary();
    showToast(`Removed "${entry.title}" from the list. Its folder was not touched: ${entry.projectDir}`);
  };

  const inspectItem = async (target, item, time = 0) => {
    setLeftDockTab('show');
    setShowLeftDock(true);
    if (!(await handleEditShow({ ...target, activeItemId: item.id }))) return;
    if (item.kind === 'song') handleSeek(time);
  };

  const rehearse = async (target, from, to) => {
    if (!(await project.confirmDiscard())) return;
    const opened = splitProject(await latestLibraryEntry(target));
    stopAudioInternal(true, true);
    clearHistory();
    const selected = { ...opened.show, activeItemId: from.id };
    project.attach(selected, opened.projectDir);
    showRef.current = selected;
    setShow(selected);
    setLeftDockTab('show');
    setShowLeftDock(true);
    setActiveTab('editor');
    rehearsalRef.current = { from: from.id, to: to.id };
    isPlayingShowRef.current = true;
    setIsPlayingShow(true);
    playShowItemAtIndex(selected.items.findIndex((item) => item.id === from.id));
  };

  const handleLaunchShow = async (targetShow) => {
    if (!(await handleEditShow(targetShow))) return;
    isPlayingShowRef.current = true;
    setIsPlayingShow(true);
    await playShowItemAtIndex(0);
  };

  const handleExportKShow = async (targetShow = show) => {
    const outPath = await window.kohadaAPI.exportKShow(splitProject(targetShow).show);
    if (outPath) showToast(`Exported show to ${outPath}`);
  };

  const handleImportKShow = async () => {
    const imported = await window.kohadaAPI.importKShow();
    if (!imported) return;
    // An imported file opens as a new, unsaved show (own id, song ids kept);
    // Save puts it in a project folder and offers to collect its audio.
    const copy = { ...normalizeShow(imported), id: `show_${Date.now()}` };
    if (await handleEditShow(copy, { saved: false })) {
      showToast(`Imported "${copy.title}". Save it (Ctrl+S) to give it a project folder.`);
    }
  };

  const handleExportMidi = async (targetShow = activeSong || show) => {
    if (!targetShow) return;
    const bytes = buildMidiFileBytes(targetShow, midiEngine.midiMap);
    const outPath = await window.kohadaAPI.exportMidi({
      title: targetShow.title || show.title,
      bytes,
    });
    if (outPath) showToast(`Exported Standard MIDI (.mid) to ${outPath}`);
  };

  // Metal Show Foundation Planner
  const plannerAnalysis = activeSong?.audioPath && audioRef.current?.path === activeSong.audioPath
    ? audioRef.current.analysis : undefined;
  const handleAutoFillCues = (options = {}) => {
    const current = activeSongRef.current;
    const song = options.useDetected && plannerAnalysis && current?.audioPath === activeSong?.audioPath
      ? { ...current, bpm: plannerAnalysis.bpm, sections: plannerAnalysis.sections } : current;
    if (!song?.sections?.length || !kohadaShow?.pages?.length) return;
    const { events, summary } = generateMetalShowPlan({
      show: song,
      kohadaShow,
      themeId: options.themeId || 'blood-halo',
      intensity: options.intensity || 'arena',
      layers: options.layers || { cues: true, hits: true, colors: true, fx: true },
      replaceSelectedLayers: options.replaceSelectedLayers !== false,
      sectionIds: options.sectionIds || null,
      music: plannerAnalysis?.music,
      seed: options.seed,
      transients: plannerAnalysis?.transients,
    });

    handleUpdateActiveSong({ ...song, events }, { recordHistory: true });
    const scopeLabel = options.sectionIds?.length === 1 ? 'section' : 'song foundation';
    showToast(
      `Planned ${scopeLabel}: ${summary.cues} cues · ${summary.hits} HITs · ${summary.colors} colors · ${summary.fx} FX`
    );
  };

  const handleQuickAddEvent = (payload) => {
    const stored = activeSongRef.current;
    if (!stored?.audioPath) return;
    // Parts of a blade cut are edited on their own here too, as in the timeline
    const song = { ...stored, events: openCuts(stored.events || [], stored.duration || 10) };
    const save = (events) =>
      handleUpdateActiveSong(
        { ...song, events: foldCuts(settleEdit(song.events, events), song.events).events },
        { recordHistory: true }
      );
    if (payload.type === 'macro') {
      const expanded = expandMetalMacro(payload.macroId, currentTime, {
        bpm: tempoAt(tempoStretches(song.events, song.bpm), currentTime)?.bpm ?? song.bpm,
        duration: song.duration,
        kohadaShow,
      });
      if (!expanded.length) return;
      save([...song.events, ...expanded].sort((a, b) => a.time - b.time));
      setSelectedEventId(expanded[0].id);
      showToast(`Stamped "${payload.label}" (${expanded.length} events)`);
      return;
    }
    if (payload.type === 'color') {
      const chip = payload.colorIndex ?? 11;
      const placed = placeColor(song.events, song.duration || 10, chip, Number(currentTime.toFixed(2)), payload.lane);
      if (placed.already) {
        showToast(chip === 11 ? 'The color is already released here' : `${payload.label} is already on here`);
        return;
      }
      save(placed.events);
      setSelectedEventId(placed.selectId);
      return;
    }
    const newEvt = {
      ...payload,
      id: `evt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      time: Number(currentTime.toFixed(2)),
    };
    save([...song.events, newEvt].sort((a, b) => a.time - b.time));
    setSelectedEventId(newEvt.id);
  };

  const handleSelectMidiPort = async (portId) => {
    midiEngine.selectOutput(portId);
    setSelectedPortId(portId);
    const chosen = midiEngine.getOutputs().find((o) => o.id === portId);
    const cfg = await window.kohadaAPI.loadConfig();
    await window.kohadaAPI.saveConfig({ ...cfg, midiPortName: chosen?.name || '' });
    if (chosen) showToast(`Connected MIDI: ${chosen.name}`);
  };

  const handleToggleSendGo = async (checked) => {
    setSendGoAfterTile(checked);
    const cfg = await window.kohadaAPI.loadConfig();
    await window.kohadaAPI.saveConfig({ ...cfg, sendGoAfterTile: checked });
  };

  const isMidiConnected = !!midiOutputs.find((o) => o.id === selectedPortId);

  const cueTransitions = useMemo(
    () => computeCueTransitions(activeSong?.events || [], activeSong?.bpm || 140, kohadaShow),
    [activeSong?.events, activeSong?.bpm, kohadaShow]
  );

  const sortedActiveEvents = useMemo(
    () => sortShowEvents(activeSong?.events || []),
    [activeSong?.events]
  );

  // Live visual stage state at playhead
  const liveStageState = useMemo(() => {
    // The same rules live playback uses, looked up where Play would start from here.
    const state = resolveActiveState(sortedActiveEvents, currentTime + PLAY_BOUNDARY_SEC, { songBpm: activeSong?.bpm });
    const activeCue = state.cue.source;
    const cuesSoFar = sortedActiveEvents.filter(
      (ev) => ev.type === 'cue' && (ev.time || 0) <= currentTime + PLAY_BOUNDARY_SEC
    );
    const prevCue = cuesSoFar[cuesSoFar.length - 2] || null;
    const activeHit = state.hit.active ? state.hit.source : null;
    const colorTint = state.color.active ? COLOR_CHIPS[state.color.value].hex : null;
    const masterPct = state.master.value;
    const blackout = state.blackout.value;
    const whiteHouse = state.white.value;
    const strobe = state.strobe.active;

    const resolveSprite = (ev) => {
      if (!ev || !kohadaShow?.pages) return null;
      const p = kohadaShow.pages[ev.page ?? 0];
      if (!p) return null;
      if (ev.type === 'hit') return p.hits?.[ev.hitIndex ?? 0]?.sprite || null;
      if (ev.type === 'cue') return p.cues?.[ev.slot ?? 0]?.sprite || null;
      return null;
    };

    const activeSprite = resolveSprite(activeHit) || resolveSprite(activeCue);
    const prevSprite = !activeHit && prevCue ? resolveSprite(prevCue) : null;

    let isTransitioning = false;
    let transitionProgress = 1;
    let transitionRemainingSec = 0;
    let transitionTotalSec = 0;
    if (!activeHit && activeCue) {
      const tr = cueTransitions.get(activeCue.id);
      if (tr && tr.transitionSec > 0.05) {
        const elapsed = currentTime - tr.startTime;
        if (elapsed >= 0 && elapsed < tr.transitionSec) {
          isTransitioning = true;
          transitionProgress = Math.max(0, Math.min(1, elapsed / tr.transitionSec));
          transitionRemainingSec = Math.max(0, tr.transitionSec - elapsed);
          transitionTotalSec = tr.transitionSec;
        }
      }
    }

    return {
      activeCue,
      activeHit,
      activeSprite,
      prevSprite,
      isTransitioning,
      transitionProgress,
      transitionRemainingSec,
      transitionTotalSec,
      colorTint,
      masterPct,
      blackout,
      whiteHouse,
      strobe,
    };
  }, [sortedActiveEvents, activeSong?.bpm, currentTime, kohadaShow, cueTransitions]);

  const emptyShowFallback = useMemo(() => createEmptyShow(), []);
  const recentShowsList = useMemo(
    () => [...savedShows].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 5),
    [savedShows]
  );
  const showContextProp = useMemo(
    () => ({
      showTitle: show.title || 'Untitled Show',
      activeIndex: Math.max(0, (show.items || []).findIndex((i) => i.id === show.activeItemId)),
      totalItems: (show.items || []).length,
      isPlayingShow,
      onOpenShowPanel: () => {
        setShowLeftDock(true);
        setLeftDockTab('show');
      },
    }),
    [show.title, show.items, show.activeItemId, isPlayingShow]
  );

  return (
    <div className="app-shell">
      <TitleBar
        activeTab={activeTab}
        showTitle={show.title}
        dirty={project.dirty}
        projectDir={project.projectDir}
        reviewNotice={
          activeItem?.kind === 'song' && activeItem.cuesNeedReview
            ? `Audio replaced: review the cues of "${activeItem.title}"`
            : undefined
        }
        onClearReview={() => handleMarkCuesReviewed(activeItem?.id)}
      />

      <div className="app-body">
        {/* Slim 44px Left Native Activity Rail */}
        <aside className="activity-rail">
        <div className="rail-group">
          <button
            className={`rail-btn ${activeTab === 'editor' ? 'active' : ''}`}
            onClick={() => setActiveTab('editor')}
            title="Timeline Editor"
          >
            <Sliders size={16} />
          </button>
          <button
            className={`rail-btn ${activeTab === 'launcher' ? 'active' : ''}`}
            onClick={() => setActiveTab('launcher')}
            title={`Saved Shows (${savedShows.length})`}
          >
            <Rocket size={16} />
          </button>
          <button
            className={`rail-btn ${activeTab === 'midi' ? 'active' : ''}`}
            onClick={() => setActiveTab('midi')}
            title={isMidiConnected ? 'MIDI Setup (Connected)' : 'MIDI Setup (Not Connected)'}
          >
            <Radio size={16} />
            <span className={`rail-led ${isMidiConnected ? 'on' : ''}`} />
          </button>

          {activeTab === 'editor' && (
            <>
              <div className="rail-sep" />
              <button
                className={`rail-btn ${showLeftDock && leftDockTab === 'show' ? 'active' : ''}`}
                onClick={() => toggleLeftDockTab('show')}
                title={showLeftDock && leftDockTab === 'show' ? 'Hide Show Designer' : 'Show Designer (Run of Show)'}
              >
                <ListMusic size={16} strokeWidth={2} absoluteStrokeWidth />
              </button>
              <button
                className={`rail-btn ${showLeftDock && leftDockTab === 'lights' ? 'active' : ''}`}
                onClick={() => toggleLeftDockTab('lights')}
                title={showLeftDock && leftDockTab === 'lights' ? 'Hide Light Palette' : 'Kohada LX Light Palette'}
              >
                <Layers size={16} strokeWidth={2} absoluteStrokeWidth />
              </button>
            </>
          )}
        </div>

        <div className="rail-group">
          <button
            className="rail-btn"
            onClick={handleSaveShow}
            data-testid="save-project"
            title={
              project.projectDir
                ? `Save Project (Ctrl+S)${project.dirty ? ' · unsaved changes' : ''}\n${project.projectDir}`
                : 'Save Project (Ctrl+S): choose a project folder'
            }
          >
            <Save size={15} color={project.dirty ? 'var(--accent)' : undefined} />
            <span className={`rail-led ${project.dirty ? 'on' : ''}`} style={project.dirty ? undefined : { display: 'none' }} />
          </button>
          <button
            className="rail-btn"
            onClick={handleSaveShowAs}
            data-testid="save-project-as"
            title="Save Project As… (Ctrl+Shift+S): choose or create a project folder"
          >
            <SaveAll size={15} />
          </button>

          <ShowHistory
            show={show}
            savedShows={savedShows}
            onRestore={(copy) => handleEditShow(copy, { saved: false })}
          />

          <AgentPanel changes={agentChanges} />

          {/* File Popover */}
          <div style={{ position: 'relative' }}>
            <button
              className={`rail-btn ${showFileMenu ? 'active' : ''}`}
              onClick={() => {
                setShowThemeMenu(false);
                setShowFileMenu((v) => !v);
              }}
              title="File: Import / Export"
            >
              <FolderOpen size={15} />
            </button>
            {showFileMenu && (
              <>
                <div style={{ position: 'fixed', inset: 0, zIndex: 90 }} onClick={() => setShowFileMenu(false)} />
                <div className="native-menu" style={{ left: 46, bottom: 0, top: 'auto', width: 250 }}>
                  <button className="native-menu-item" onClick={() => { setShowFileMenu(false); handleSaveShow(); }}>
                    <Save size={12} />
                    <span>Save Project (Ctrl+S)</span>
                  </button>
                  <button className="native-menu-item" onClick={() => { setShowFileMenu(false); handleSaveShowAs(); }}>
                    <SaveAll size={12} />
                    <span>Save Project As… (Ctrl+Shift+S)</span>
                  </button>
                  <button className="native-menu-item" onClick={() => { setShowFileMenu(false); handleOpenProject('folder'); }}>
                    <FolderOpen size={12} />
                    <span>Open Project Folder…</span>
                  </button>
                  <button className="native-menu-item" onClick={() => { setShowFileMenu(false); handleOpenProject('file'); }}>
                    <FileJson size={12} />
                    <span>Open Project File (show.kshow.json)…</span>
                  </button>
                  <button
                    className="native-menu-item"
                    disabled={!show.items?.length}
                    onClick={() => { setShowFileMenu(false); project.collect(); }}
                  >
                    <FolderInput size={12} />
                    <span>Collect Files into Project…</span>
                  </button>
                  <button
                    className="native-menu-item"
                    disabled={!project.projectDir}
                    onClick={() => { setShowFileMenu(false); window.kohadaAPI.revealProject(project.projectDir); }}
                  >
                    <FolderSearch size={12} />
                    <span>Show Project Folder</span>
                  </button>
                  <div className="native-menu-sep" />
                  <button
                    className="native-menu-item"
                    data-testid="menu-send-project"
                    disabled={!show.items?.length}
                    onClick={() => { setShowFileMenu(false); share.send('project', show); }}
                  >
                    <Send size={12} />
                    <span>Send Project to Someone…</span>
                  </button>
                  <button
                    className="native-menu-item"
                    data-testid="menu-send-song"
                    disabled={activeItem?.kind !== 'song'}
                    onClick={() => { setShowFileMenu(false); share.send('song', show, activeItem.id); }}
                  >
                    <Send size={12} />
                    <span>Send This Song to Someone…</span>
                  </button>
                  <button
                    className="native-menu-item"
                    data-testid="menu-open-shared"
                    onClick={() => { setShowFileMenu(false); share.open(); }}
                  >
                    <Inbox size={12} />
                    <span>Open Shared Project or Song…</span>
                  </button>
                  <button
                    className="native-menu-item"
                    data-testid="menu-find-audio"
                    disabled={!show.items?.length}
                    onClick={() => { setShowFileMenu(false); share.findMissing(); }}
                  >
                    <FileSearch size={12} />
                    <span>Find Missing Audio…</span>
                  </button>
                  <div className="native-menu-sep" />
                  <button
                    className="native-menu-item"
                    onClick={() => {
                      setShowFileMenu(false);
                      handleAddSongToShow();
                    }}
                  >
                    <Upload size={12} />
                    <span>Add Song Audio...</span>
                  </button>
                  <button
                    className="native-menu-item"
                    onClick={() => {
                      setShowFileMenu(false);
                      handleImportShowPlan();
                    }}
                  >
                    <FileJson size={12} />
                    <span>Import Show Plan (.kplan)</span>
                  </button>
                  <button
                    className="native-menu-item"
                    disabled={activeItem?.kind !== 'song'}
                    onClick={() => {
                      setShowFileMenu(false);
                      handleReplaceSongAudio();
                    }}
                  >
                    <Replace size={12} />
                    <span>Replace Song Audio…</span>
                  </button>
                  <div className="native-menu-sep" />
                  <button
                    className="native-menu-item"
                    disabled={!show.items?.length}
                    onClick={() => {
                      setShowFileMenu(false);
                      setExportBundleShow(show);
                    }}
                  >
                    <Package size={12} />
                    <span>Export Show Bundle (.kshowbundle)…</span>
                  </button>
                  <button
                    className="native-menu-item"
                    disabled={!activeSong?.audioPath}
                    onClick={() => {
                      setShowFileMenu(false);
                      handleExportMidi(activeSong);
                    }}
                  >
                    <FileAudio size={12} />
                    <span>Export Song MIDI (.mid)</span>
                  </button>
                  <button
                    className="native-menu-item"
                    disabled={!show.items?.length}
                    onClick={() => {
                      setShowFileMenu(false);
                      handleExportKShow(show);
                    }}
                  >
                    <Download size={12} />
                    <span>Export Show File (.kshow)</span>
                  </button>
                </div>
              </>
            )}
          </div>

          {/* Theme Switcher Popover */}
          <div style={{ position: 'relative' }}>
            <button
              className={`rail-btn ${showThemeMenu ? 'active' : ''}`}
              onClick={() => {
                setShowFileMenu(false);
                setShowThemeMenu((v) => !v);
              }}
              title={`Theme: ${activeUiTheme.name}`}
            >
              <Palette size={15} color="var(--accent)" />
            </button>
            {showThemeMenu && (
              <>
                <div style={{ position: 'fixed', inset: 0, zIndex: 90 }} onClick={() => setShowThemeMenu(false)} />
                <div className="theme-popover" style={{ left: 46, right: 'auto', bottom: 0, top: 'auto' }}>
                  <div className="theme-popover-header">
                    <span style={{ fontWeight: 700, fontSize: 12 }}>Studio Theme</span>
                    <span style={{ fontSize: 10.5, color: 'var(--text-1)' }}>{activeUiTheme.name}</span>
                  </div>
                  <div className="theme-popover-list">
                    {UI_THEMES.map((t) => {
                      const active = t.id === uiThemeId;
                      return (
                        <button
                          key={t.id}
                          type="button"
                          className={`theme-option ${active ? 'active' : ''}`}
                          onClick={() => {
                            setUiThemeId(t.id);
                            setShowThemeMenu(false);
                            showToast(`Theme: ${t.name}`);
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                            <div style={{ display: 'flex', gap: 3, flexShrink: 0 }}>
                              {t.swatches.map((hex, idx) => (
                                <span
                                  key={idx}
                                  style={{
                                    width: 10,
                                    height: 10,
                                    borderRadius: 2,
                                    background: hex,
                                    border: '1px solid rgba(255,255,255,0.22)',
                                  }}
                                />
                              ))}
                            </div>
                            <div style={{ textAlign: 'left' }}>
                              <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-0)' }}>{t.name}</div>
                              <div style={{ fontSize: 9.5, color: 'var(--text-1)' }}>{t.subtitle}</div>
                            </div>
                          </div>
                          {active && <Check size={12} color="var(--accent)" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="workspace-main">
        {activeTab === 'editor' && (
          <div className="editor-shell">
            <div className="workspace">
              {showLeftDock && (
                <>
                  <aside className="editor-left-dock" style={{ width: paletteWidth }}>
                    {leftDockTab === 'show' ? (
                      <ShowPanel
                        showTitle={show.title}
                        onChangeShowTitle={(title) => setShow((prev) => ({ ...prev, title }))}
                        items={show.items || []}
                        activeItemId={show.activeItemId}
                        onSelectItem={handleSelectShowItem}
                        onAddSong={handleAddSongToShow}
                        onAddBreak={handleAddBreakToShow}
                        onMoveItem={handleMoveShowItem}
                        onReorderItem={handleReorderShowItem}
                        onRemoveItem={handleRemoveShowItem}
                        isPlayingShow={isPlayingShow}
                        onPlayWholeShow={handlePlayWholeShow}
                        onStopShow={handleStopPlayback}
                        onExportBundle={() => setExportBundleShow(show)}
                        onSendSong={(id) => share.send('song', show, id)}
                        onSendProject={() => share.send('project', show)}
                        onOpenShared={() => share.open()}
                      />
                    ) : (
                      <LightPalette
                        kohadaShow={kohadaShow}
                        uiMode={uiMode}
                        onImportAsset={handleImportKohadaAsset}
                        onReloadAsset={handleReloadKohadaAsset}
                        onPickAtlas={handlePickKohadaAtlas}
                        onClearAtlas={handleClearKohadaAtlas}
                        onTogglePreferLatestAtlas={handleTogglePreferLatestAtlas}
                        isReloadingAsset={isReloadingAsset}
                        onQuickAddEvent={handleQuickAddEvent}
                        onHoverPreview={setHoverPreview}
                      />
                    )}
                  </aside>
                  <ResizeHandle
                    direction="horizontal"
                    onDelta={(d) => setPaletteWidth((w) => w + d)}
                    onReset={resetPaletteWidth}
                    title="Drag to resize sidebar width · Double-click to reset"
                  />
                </>
              )}

              {activeItem?.kind === 'break' ? (
                <BreakEditorPanel
                  item={activeItem}
                  onUpdate={handleUpdateBreakItem}
                  onRemove={() => handleRemoveShowItem(activeItem.id)}
                  canRemove={(show.items || []).length > 1}
                  liveBreakState={liveBreakState}
                  onContinueNow={handleContinueFromBreak}
                />
              ) : (
                <TimelineEditor
                  show={activeSong || emptyShowFallback}
                  uiMode={uiMode}
                  onChangeUiMode={handleChangeUiMode}
                  recentShows={recentShowsList}
                  onOpenRecentShow={handleEditShow}
                  showContext={showContextProp}
                  kohadaShow={kohadaShow}
                  peaks={peaks}
                  transients={transients}
                  plannerAnalysis={plannerAnalysis}
                  isPlaying={isPlaying}
                  currentTime={currentTime}
                  subscribePlayhead={subscribePlayhead}
                  playbackRate={playbackRate}
                  onPlaybackRateChange={handlePlaybackRateChange}
                  loopRange={loopRange}
                  onLoopRangeChange={setLoopRange}
                  volume={volume}
                  muted={muted}
                  onVolumeChange={handleVolumeChange}
                  onToggleMute={handleToggleMute}
                  liveStageState={liveStageState}
                  cueTransitions={cueTransitions}
                  hoverPreview={hoverPreview}
                  onPlayPause={handlePlayPause}
                  onStop={handleStopPlayback}
                  onSeek={handleSeek}
                  onImportAudio={handleAddSongToShow}
                  onImportShowPlan={handleImportShowPlan}
                  onApplyShowPlan={applyParsedShowPlan}
                  onUpdateShow={handleUpdateActiveSong}
                  onRecordUndoSnapshot={recordEditorUndo}
                  canUndo={historyMeta.canUndo}
                  canRedo={historyMeta.canRedo}
                  onUndo={handleUndo}
                  onRedo={handleRedo}
                  onAutoFillCues={handleAutoFillCues}
                  selectedEventId={selectedEventId}
                  onSelectEvent={setSelectedEventId}
                  onToast={showToast}
                />
              )}
            </div>
          </div>
        )}

        {activeTab === 'launcher' && (
          <ShowLauncher
            shows={savedShows}
            missingProjects={missingProjects}
            onOpenProject={() => handleOpenProject('folder')}
            onLocateProject={handleLocateProject}
            onForgetProject={handleForgetProject}
            asset={kohadaShow}
            midiReady={midiOutputs.some((out) => out.id === selectedPortId && out.state === 'connected')}
            onInspectItem={inspectItem}
            onRehearse={rehearse}
            activeShow={show}
            isPlaying={isPlaying || isPlayingShow}
            currentTime={currentTime}
            volume={volume}
            muted={muted}
            onVolumeChange={handleVolumeChange}
            onToggleMute={handleToggleMute}
            lastTriggeredEvent={lastTriggeredEvent}
            liveStageState={liveStageState}
            onLaunchShow={handleLaunchShow}
            onPlayPause={handlePlayPause}
            onStop={handleStopPlayback}
            onEditShow={handleEditShow}
            onDeleteShow={handleDeleteShow}
            onExportKShow={handleExportKShow}
            onExportMidi={handleExportMidi}
            onExportBundle={(target) => setExportBundleShow(target)}
            onNewShow={async () => {
              if (!(await project.confirmDiscard('You are starting a new show.'))) return;
              stopAudioInternal(true, true);
              clearHistory();
              const fresh = createEmptyShow();
              setShow(fresh);
              project.attach(fresh, null, { saved: false });
              decodeSongAudio(null);
              setActiveTab('editor');
            }}
            onImportKShow={handleImportKShow}
            onOpenShared={() => share.open()}
            onSendProject={(target) => share.send('project', target.id === show.id ? show : target)}
          />
        )}

        {activeTab === 'midi' && (
          <MidiSetupView
            kohadaShow={kohadaShow}
            midiOutputs={midiOutputs}
            selectedPortId={selectedPortId}
            onSelectPort={handleSelectMidiPort}
            onRefreshPorts={() => setMidiOutputs(midiEngine.getOutputs())}
            midiLogs={midiLogs}
            onClearLogs={() => setMidiLogs([])}
            sendGoAfterTile={sendGoAfterTile}
            onToggleSendGo={handleToggleSendGo}
            onToast={showToast}
          />
        )}
      </main>
      </div>

      {isLoadingAudio && (
        <div className="track-prep-overlay" role="status" aria-live="polite">
          <div className="track-prep-card relative overflow-hidden">
            <BorderBeam duration={3.6} colorFrom="#38bdf8" colorTo="#a855f7" borderWidth={1.5} />
            <div className="track-prep-eq" aria-hidden="true">
              {[0, 0.12, 0.24, 0.36, 0.24, 0.12, 0].map((delay, i) => (
                <span
                  key={i}
                  className="track-prep-bar"
                  style={{ animationDelay: `${delay}s` }}
                />
              ))}
            </div>
            <div className="track-prep-title">Preparing Track…</div>
            {loadingTrackName && <div className="track-prep-name">{loadingTrackName}</div>}
            <div className="track-prep-sub">Decoding audio · Estimating BPM · Detecting sections</div>
            <div className="track-prep-progress">
              <div className="track-prep-progress-bar" />
            </div>
          </div>
        </div>
      )}

      {isFileDragging && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9999,
            background: 'rgba(9, 13, 22, 0.82)',
            backdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            pointerEvents: 'none',
          }}
        >
          <div
            style={{
              border: '2px dashed #38bdf8',
              borderRadius: 16,
              padding: '36px 52px',
              background: 'rgba(15, 23, 42, 0.92)',
              boxShadow: '0 20px 60px rgba(0, 0, 0, 0.55)',
              textAlign: 'center',
            }}
          >
            <div style={{ fontSize: 20, fontWeight: 700, color: '#f8fafc', marginBottom: 8 }}>
              Drop Songs to Add to This Show
            </div>
            <div style={{ fontSize: 12.5, color: '#94a3b8' }}>
              MP3, WAV, OGG, FLAC, M4A, or AAC — auto-analyzes BPM &amp; sections
              <br />
              or a .kproject / .ksong file someone sent you
            </div>
          </div>
        </div>
      )}

      {exportBundleShow && (
        <ExportBundleDialog
          show={exportBundleShow}
          assetPath={kohadaShow?.sourcePath || null}
          projectDir={exportBundleShow === show ? project.projectDir : exportBundleShow.projectDir || null}
          onClose={() => setExportBundleShow(null)}
        />
      )}

      {project.dialogs}
      {share.dialogs}
      <Toaster />
    </div>
  );
}
