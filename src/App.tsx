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
} from 'lucide-react';
import LightPalette from './components/LightPalette';
import TimelineEditor from './components/TimelineEditor';
import ShowLauncher from './components/ShowLauncher';
import MidiSetupView from './components/MidiSetupView';
import { ShowPanel, BreakEditorPanel } from './components/ShowStrip';
import TitleBar from './components/TitleBar';
import { Toaster } from './components/ui/sonner';
import { toast } from 'sonner';
import { BorderBeam } from './components/magicui/border-beam';
import ResizeHandle, { usePersistedSize } from './components/ResizeHandle';
import { midiEngine, COLOR_CHIPS } from './lib/kohadaMidi';
import { analyzeAudioBuffer } from './lib/audioAnalyzer';
import { buildMidiFileBytes } from './lib/midiExporter';
import { computeCueTransitions, sortShowEvents, migrateFadeEventsToCues } from './lib/transitionMath';
import { parseShowPlan } from './lib/showPlanImporter';
import { generateMetalShowPlan } from './lib/metalShowPlanner';
import { expandMetalMacro } from './lib/metalMacros';
import { UI_THEMES, loadSavedUiThemeId, applyUiTheme } from './lib/uiThemes';
import type { TransientMarker } from './lib/audioAnalyzer';
import type { LiveStageState } from './lib/setlistPlayer';
import type { LiveBreakState } from './components/ShowStrip';
import type {
  KohadaShowAsset,
  MidiLogEntry,
  MidiOutputInfo,
  ShowData,
  ShowItem,
  SongSection,
  TimelineEvent,
} from './types/kohada';

function createEmptyShow(): ShowData {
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
function normalizeShow(raw: Partial<ShowData> | null | undefined): ShowData {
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
      ...createEmptyShow(),
      ...raw,
      items: migratedItems,
      ...(Array.isArray(raw.events) ? { events: migrateFadeEventsToCues(raw.events) } : {}),
      activeItemId: activeId,
    };
  }
  if (raw.audioPath) {
    const songItem: ShowItem = {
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
      ...createEmptyShow(),
      ...raw,
      items: [songItem],
      activeItemId: songItem.id,
    };
  }
  return { ...createEmptyShow(), ...raw, items: [], activeItemId: null };
}

function createFallbackKohadaShow(): KohadaShowAsset {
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
        fadeBeats: 4,
        delaySpread: 0,
        darkMove: false,
        sequenceStepBeats: [],
        sequenceTotalBeats: 0,
        sequenceLoop: true,
        playMode: 'hold' as const,
        cueStrobeHz: 0,
        cueGain: 1,
        rhythm: 0,
        rhythmBeats: 0,
        rhythmDepth: 0,
        parBreathBeats: 0,
        laserPanSwing: false,
        laserMulticolor: false,
        behaviorSummary: 'Static hold look',
        sprite: null,
      };
    }),
    hits: Array.from({ length: 8 }, (_, h) => ({
      page: p,
      index: h,
      cueId: `P${p + 1}_H${h + 1}`,
      name: `HIT ${h + 1}`,
      empty: false,
      fadeBeats: 0,
      delaySpread: 0,
      sprite: null,
    })),
  }));
  return {
    showName: 'Generic Kohada Grid',
    sourcePath: '',
    pages,
    atlases: {},
    atlasInfo: {
      mode: 'asset-default',
      activeAtlasPath: null,
      activeAtlasMtimeMs: null,
      overridePath: null,
      preferLatestUserAtlas: true,
      matchedPreferredSprites: 0,
      totalResolvedSprites: 0,
      availableUserAtlases: [],
      loadedAt: Date.now(),
    },
  };
}

export default function App() {
  const [activeTab, setActiveTab] = useState<'editor' | 'launcher' | 'midi'>('editor');
  const [kohadaShow, setKohadaShow] = useState<KohadaShowAsset | null>(null);
  const [savedShows, setSavedShows] = useState<ShowData[]>([]);
  const [show, setShow] = useState<ShowData>(createEmptyShow);
  const [peaks, setPeaks] = useState<number[]>([]);
  const [transients, setTransients] = useState<TransientMarker[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [hoverPreview, setHoverPreview] = useState<Record<string, unknown> | null>(null);
  const [isReloadingAsset, setIsReloadingAsset] = useState(false);

  // Responsive left dock (Show Designer | Light Palette) & rail popovers
  const [showLeftDock, setShowLeftDock] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 880 : true
  );
  const [leftDockTab, setLeftDockTab] = useState<'show' | 'lights'>('show');
  const [uiThemeId, setUiThemeId] = useState(loadSavedUiThemeId);
  const [showThemeMenu, setShowThemeMenu] = useState(false);
  const [showFileMenu, setShowFileMenu] = useState(false);

  const toggleLeftDockTab = useCallback(
    (targetTab: 'show' | 'lights') => {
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
  const undoStackRef = useRef<ShowData[]>([]);
  const redoStackRef = useRef<ShowData[]>([]);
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
    (snap: ShowData | ShowItem = showRef.current) => {
      if (!snap) return;
      undoStackRef.current.push(snap as ShowData);
      if (undoStackRef.current.length > 60) undoStackRef.current.shift();
      redoStackRef.current = [];
      syncHistoryMeta();
    },
    [syncHistoryMeta]
  );

  const handleUndo = useCallback(() => {
    if (undoStackRef.current.length === 0) return;
    const prev = undoStackRef.current.pop();
    if (!prev) return;
    redoStackRef.current.push(showRef.current);
    setShow(prev);
    syncHistoryMeta();
  }, [syncHistoryMeta]);

  const handleRedo = useCallback(() => {
    if (redoStackRef.current.length === 0) return;
    const next = redoStackRef.current.pop();
    if (!next) return;
    undoStackRef.current.push(showRef.current);
    setShow(next);
    syncHistoryMeta();
  }, [syncHistoryMeta]);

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
  const [liveBreakState, setLiveBreakState] = useState<LiveBreakState | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [lastTriggeredEvent, setLastTriggeredEvent] = useState<Partial<TimelineEvent> | null>(null);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);
  const [loadingTrackName, setLoadingTrackName] = useState('');
  const [uiMode, setUiMode] = useState<'simple' | 'pro'>(() => {
    try {
      return localStorage.getItem('kohada_ui_mode') === 'pro' ? 'pro' : 'simple';
    } catch {
      return 'simple';
    }
  });
  const handleChangeUiMode = useCallback((nextMode: string) => {
    const mode: 'simple' | 'pro' = nextMode === 'pro' ? 'pro' : 'simple';
    setUiMode(mode);
    try {
      localStorage.setItem('kohada_ui_mode', mode);
    } catch {}
  }, []);
  const [volume, setVolume] = useState(0.85);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1.0);
  const [loopRange, setLoopRange] = useState<{ start: number; end: number } | null>(null);

  // MIDI state
  const [midiOutputs, setMidiOutputs] = useState<MidiOutputInfo[]>([]);
  const [selectedPortId, setSelectedPortId] = useState('');
  const [midiLogs, setMidiLogs] = useState<MidiLogEntry[]>([]);
  const [sendGoAfterTile, setSendGoAfterTile] = useState(false);

  // Audio & Show Playback refs
  const audioBufferRef = useRef<AudioBuffer | null>(null);
  const loadedAudioPathRef = useRef('');
  const audioCtxRef = useRef<AudioContext | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const sourceNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const volumeRef = useRef(0.85);
  const mutedRef = useRef(false);
  const playStartCtxTimeRef = useRef(0);
  const playOffsetRef = useRef(0);
  const playbackRateRef = useRef(1.0);
  const loopRangeRef = useRef<{ start: number; end: number } | null>(null);
  const rafRef = useRef<number | null>(null);
  const breakTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const firedEventIdsRef = useRef<Set<string>>(new Set());
  const preFiredCueFadeIdsRef = useRef<Set<string>>(new Set());
  const activeFxFadeRef = useRef(3);
  const playheadSubscribersRef = useRef<Set<(t: number) => void>>(new Set());
  const lastUiTimeSyncRef = useRef(0);
  const showRef = useRef<ShowData>(show);

  const subscribePlayhead = useCallback((fn: (t: number) => void) => {
    playheadSubscribersRef.current.add(fn);
    return () => {
      playheadSubscribersRef.current.delete(fn);
    };
  }, []);

  const notifyPlayhead = useCallback((t: number) => {
    for (const fn of playheadSubscribersRef.current) {
      fn(t);
    }
  }, []);
  const sendGoRef = useRef(sendGoAfterTile);
  const isPlayingShowRef = useRef(false);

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

  const activeSongRef = useRef(activeSong);
  useEffect(() => {
    activeSongRef.current = activeSong;
  }, [activeSong]);

  const handleVolumeChange = useCallback((val: number) => {
    const clamped = Math.max(0, Math.min(1, val));
    setVolume(clamped);
    if (clamped > 0 && mutedRef.current) {
      setMuted(false);
    }
  }, []);

  const handleToggleMute = useCallback(() => {
    setMuted((prev) => !prev);
  }, []);

  const showToast = useCallback((msg: string) => {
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

  // Initialize MIDI, default KohadaShow asset, config, and saved shows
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
        const chosen = midiEngine.autoSelectBestOutput(
          typeof cfg.midiPortName === 'string' ? cfg.midiPortName : null
        );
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
        const list = await api.listShows();
        const normalized = (list || []).map(normalizeShow);
        setSavedShows(normalized);

        // Auto-open the last edited show (or most recently updated saved show)
        if (normalized.length > 0) {
          let lastId = '';
          try {
            lastId = localStorage.getItem('kohada_last_show_id') || '';
          } catch {}
          const byRecent = [...normalized].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
          const initialShow = byRecent.find((s) => s.id === lastId) || byRecent[0];
          if (initialShow) {
            setShow(initialShow);
            const activeItem =
              (initialShow.items || []).find((i) => i.id === initialShow.activeItemId) ||
              (initialShow.items || []).find((i) => i.kind === 'song');
            const audioPath = activeItem?.audioPath || initialShow.audioPath;
            if (audioPath && (!api.audioExists || (await api.audioExists(audioPath)))) {
              decodeSongAudio(audioPath);
            }
          }
        }
      } else {
        setKohadaShow(createFallbackKohadaShow());
      }
    }

    boot();
    return () => {
      unsubPorts();
      unsubLogs();
    };
  }, []);

  // Remember last edited show ID so we reopen it automatically on next launch
  useEffect(() => {
    if (show?.id && (show.items?.length ?? 0) > 0) {
      try {
        localStorage.setItem('kohada_last_show_id', show.id);
      } catch {}
    }
  }, [show?.id, show?.items?.length]);

  // Stop audio & break timers
  const stopAudioInternal = useCallback((resetTime = false, stopWholeShow = false) => {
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
      isPlayingShowRef.current = false;
      setIsPlayingShow(false);
    }
    if (resetTime) {
      playOffsetRef.current = 0;
      setCurrentTime(0);
      notifyPlayhead(0);
      firedEventIdsRef.current.clear();
      setLastTriggeredEvent(null);
    }
  }, [notifyPlayhead]);

  // Decode audio for a specific song item without mutating show structure
  const decodeSongAudio = useCallback(
    async (filePath: string | undefined) => {
      if (!filePath) {
        audioBufferRef.current = null;
        loadedAudioPathRef.current = '';
        setPeaks([]);
        setTransients([]);
        return null;
      }
      if (loadedAudioPathRef.current === filePath && audioBufferRef.current) {
        return {
          audioBuffer: audioBufferRef.current,
          duration: audioBufferRef.current.duration,
          bpm: activeSongRef.current?.bpm || 140,
          sections: activeSongRef.current?.sections || [],
          peaks,
          transients,
        };
      }
      setLoadingTrackName(filePath.split(/[\\/]/).pop() || 'Audio Track');
      setIsLoadingAudio(true);
      try {
        if (!window.kohadaAPI) return null;
        const rawBuf = await window.kohadaAPI.readAudioFile(filePath);
        const analysis = await analyzeAudioBuffer(rawBuf);
        audioBufferRef.current = analysis.audioBuffer;
        loadedAudioPathRef.current = filePath;
        setPeaks(analysis.peaks);
        setTransients(analysis.transients || []);
        return analysis;
      } catch (err: unknown) {
        console.error(err);
        showToast(`Failed to load audio: ${err instanceof Error ? err.message : String(err)}`);
        return null;
      } finally {
        setIsLoadingAudio(false);
        setLoadingTrackName('');
      }
    },
    [showToast]
  );

  // Forward ref for advancing to next item when playing the whole show
  const advanceShowRef = useRef<(() => void) | null>(null);

  const startPlaybackFrom = useCallback(
    async (offsetSec = 0) => {
      const buf = audioBufferRef.current;
      if (!buf) {
        showToast('No audio loaded for this song.');
        return;
      }

      stopAudioInternal(false, false);

      const AudioCtx = window.AudioContext || window.webkitAudioContext!;
      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new AudioCtx();
      }
      const ctx = audioCtxRef.current;
      if (ctx.state === 'suspended') {
        await ctx.resume();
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

      const activeEvents = sortShowEvents(activeSongRef.current?.events || []);
      firedEventIdsRef.current.clear();
      preFiredCueFadeIdsRef.current.clear();
      let initialFxFade = 3;
      for (const ev of activeEvents) {
        if (ev.time < clampedOffset - 0.02) {
          firedEventIdsRef.current.add(ev.id);
          if (ev.type === 'fade') initialFxFade = ev.fadeIndex ?? 3;
          else if (ev.type === 'release') initialFxFade = 3;
        }
      }
      activeFxFadeRef.current = initialFxFade;
      // Sync Kohada LX modal fade state when starting playback mid-song
      midiEngine.ensureFade(initialFxFade);

      playOffsetRef.current = clampedOffset;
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

      src.start(0, clampedOffset);
      setIsPlaying(true);
      lastUiTimeSyncRef.current = performance.now();
      notifyPlayhead(clampedOffset);

      const tick = () => {
        if (!sourceNodeRef.current || !audioCtxRef.current) return;
        const activeRate = playbackRateRef.current || 1.0;
        const elapsed =
          playOffsetRef.current +
          (audioCtxRef.current.currentTime - playStartCtxTimeRef.current) * activeRate;

        // 60/144fps GPU playhead update with zero React re-render cost
        notifyPlayhead(elapsed);

        const events = sortShowEvents(activeSongRef.current?.events || []);
        const FADE_LOOKAHEAD_SEC = 0.04; // Fire Fade 40ms early so co-timed Cues always land dead-on the beat
        let firedAny = false;
        for (const ev of events) {
          // 1. Standalone FX-track Fade events: fire 40ms ahead automatically (no manual -0.03s offset needed)
          if (ev.type === 'fade') {
            if (!firedEventIdsRef.current.has(ev.id) && ev.time <= elapsed + FADE_LOOKAHEAD_SEC) {
              firedEventIdsRef.current.add(ev.id);
              activeFxFadeRef.current = ev.fadeIndex ?? 3;
              midiEngine.triggerEvent(ev, { sendGoAfterTile: sendGoRef.current });
              setLastTriggeredEvent(ev);
              firedAny = true;
            }
            continue;
          }

          // 2. Per-Cue Fade Override (and automatic restore to active FX/Default fade) 40ms ahead of the Cue
          if (
            ev.type === 'cue' &&
            !firedEventIdsRef.current.has(ev.id) &&
            !preFiredCueFadeIdsRef.current.has(ev.id) &&
            ev.time <= elapsed + FADE_LOOKAHEAD_SEC
          ) {
            preFiredCueFadeIdsRef.current.add(ev.id);
            const desiredFade = Number.isInteger(ev.fadeOverride)
              ? ev.fadeOverride
              : activeFxFadeRef.current;
            midiEngine.ensureFade(desiredFade);
          }

          // 3. Normal event trigger on exact timestamp (with priority ordering)
          if (!firedEventIdsRef.current.has(ev.id) && ev.time <= elapsed + 0.015) {
            firedEventIdsRef.current.add(ev.id);
            if (ev.type === 'release') {
              activeFxFadeRef.current = 3;
            }
            const desiredFade =
              ev.type === 'cue'
                ? Number.isInteger(ev.fadeOverride)
                  ? ev.fadeOverride
                  : activeFxFadeRef.current
                : undefined;
            midiEngine.triggerEvent(ev, {
              sendGoAfterTile: sendGoRef.current,
              desiredFadeIndex: desiredFade,
            });
            setLastTriggeredEvent(ev);
            firedAny = true;
          }
        }

        // Sync React UI state (LCD readout & Stage Monitor) at ~20Hz or immediately on cue trigger
        const nowMs = performance.now();
        if (firedAny || nowMs - lastUiTimeSyncRef.current >= 50) {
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
    async (idx: number) => {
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
        if (item.lightingMode === 'release') {
          midiEngine.triggerEvent({ type: 'release' });
        } else if (item.lightingMode === 'blackout') {
          midiEngine.triggerEvent({ type: 'accent', accentIndex: 1 });
        } else if (item.lightingMode === 'ambient') {
          midiEngine.triggerEvent({ type: 'master', masterValue: 50 });
          midiEngine.triggerEvent({ type: 'cue', page: 0, slot: 0, label: 'Break Ambient' }, { sendGoAfterTile: sendGoRef.current });
        }

        if (item.waitForGo) {
          setLiveBreakState({ remainingSec: 0, waitingForGo: true, itemIndex: idx });
        } else {
          const total = Math.max(2, Number(item.duration) || 15);
          const startedAt = performance.now();
          setLiveBreakState({ remainingSec: total, waitingForGo: false, itemIndex: idx });
          breakTimerRef.current = setInterval(() => {
            const rem = total - (performance.now() - startedAt) / 1000;
            if (rem <= 0) {
              if (breakTimerRef.current) clearInterval(breakTimerRef.current);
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
      if (decoded && isPlayingShowRef.current) {
        await startPlaybackFrom(0);
      }
    },
    [stopAudioInternal, decodeSongAudio, startPlaybackFrom, showToast]
  );

  useEffect(() => {
    advanceShowRef.current = () => {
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
        (audioCtxRef.current
          ? (audioCtxRef.current.currentTime - playStartCtxTimeRef.current) * rate
          : 0);
      stopAudioInternal(false, false);
      playOffsetRef.current = elapsed;
      setCurrentTime(elapsed);
    } else {
      startPlaybackFrom(playOffsetRef.current || currentTime);
    }
  }, [isPlaying, currentTime, stopAudioInternal, startPlaybackFrom]);

  const handlePlaybackRateChange = useCallback(
    (nextRate: number) => {
      const clamped = Math.max(0.5, Math.min(1.5, Number(nextRate) || 1.0));
      if (isPlaying && audioCtxRef.current) {
        const oldRate = playbackRateRef.current || 1.0;
        const elapsed =
          playOffsetRef.current +
          (audioCtxRef.current.currentTime - playStartCtxTimeRef.current) * oldRate;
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
    (newTime: number) => {
      const dur = activeSongRef.current?.duration || 0;
      const clamped = Math.max(0, Math.min(dur, newTime));
      playOffsetRef.current = clamped;
      notifyPlayhead(clamped);
      setCurrentTime(clamped);
      if (isPlaying) {
        startPlaybackFrom(clamped);
      }
    },
    [isPlaying, startPlaybackFrom, notifyPlayhead]
  );

  // Update the currently active Song item inside show.items
  const handleUpdateActiveSong = useCallback(
    (nextSongData: Partial<ShowItem & ShowData>, opts: { recordHistory?: boolean } = { recordHistory: true }) => {
      if (opts?.recordHistory !== false) {
        recordUndoSnapshot(showRef.current);
      }
      setShow((prev) => {
        const items = prev.items || [];
        const activeId = prev.activeItemId;
        const updatedItems = items.map((it) =>
          it.id === activeId && it.kind === 'song'
            ? {
                ...it,
                title: nextSongData.title ?? it.title,
                bpm: nextSongData.bpm ?? it.bpm,
                duration: nextSongData.duration ?? it.duration,
                sections: nextSongData.sections ?? it.sections,
                events: nextSongData.events ?? it.events,
                markers: nextSongData.markers ?? it.markers,
                tracks: nextSongData.tracks ?? it.tracks,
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
      });
    },
    [recordUndoSnapshot]
  );

  // Select a song or break in the Show Strip
  const handleSelectShowItem = useCallback(
    async (itemId: string) => {
      const target = (showRef.current.items || []).find((i) => i.id === itemId);
      if (!target) return;
      stopAudioInternal(true, true);
      setSelectedEventId(null);
      setLoopRange(null);
      setShow((prev) => ({ ...prev, activeItemId: itemId }));
      if (target.kind === 'song') {
        activeSongRef.current = target;
        await decodeSongAudio(target.audioPath);
      }
    },
    [stopAudioInternal, decodeSongAudio]
  );

  // Start a brand-new Show from a dropped audio file
  const handleCreateShowFromAudioFile = useCallback(
    async (filePath: string, fileName?: string) => {
      if (!filePath) {
        showToast('Could not read file path for dropped audio.');
        return;
      }
      stopAudioInternal(true, true);
      clearHistory();
      const analysis = await decodeSongAudio(filePath);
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
      setActiveTab('editor');
      showToast(`Started new show "${cleanTitle}" (${analysis.bpm} BPM, ${analysis.sections.length} sections)`);
    },
    [stopAudioInternal, clearHistory, decodeSongAudio, showToast]
  );

  // External file drag-and-drop overlay state (only for OS file drags, never internal cue drags)
  const [isFileDragging, setIsFileDragging] = useState(false);
  const fileDragDepthRef = useRef(0);

  useEffect(() => {
    const isExternalFileDrag = (e: DragEvent) => {
      const types = e.dataTransfer?.types;
      return Boolean(types && Array.from(types).includes('Files'));
    };

    const onDragEnter = (e: DragEvent) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      fileDragDepthRef.current += 1;
      setIsFileDragging(true);
    };

    const onDragOver = (e: DragEvent) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };

    const onDragLeave = (e: DragEvent) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      fileDragDepthRef.current = Math.max(0, fileDragDepthRef.current - 1);
      if (fileDragDepthRef.current === 0) {
        setIsFileDragging(false);
      }
    };

    const onDrop = (e: DragEvent) => {
      if (!isExternalFileDrag(e)) return;
      e.preventDefault();
      fileDragDepthRef.current = 0;
      setIsFileDragging(false);

      const file = e.dataTransfer?.files?.[0] as (File & { path?: string }) | undefined;
      if (!file) return;

      const isAudio =
        (file.type && file.type.startsWith('audio/')) ||
        /\.(mp3|wav|ogg|flac|m4a|aac|webm)$/i.test(file.name || '');

      if (!isAudio) {
        showToast('Drop an audio file (MP3, WAV, OGG, FLAC, M4A, AAC) to start a new show.');
        return;
      }

      const filePath = window.kohadaAPI?.getPathForFile?.(file) || file.path || '';
      handleCreateShowFromAudioFile(filePath, file.name);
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

  // Add a song to the current Show (or start a show if empty)
  const handleAddSongToShow = async () => {
    stopAudioInternal(true, true);
    const firstSongPath =
      (showRef.current?.items || []).find((it) => it.kind === 'song' && it.audioPath)?.audioPath ||
      showRef.current?.audioPath ||
      undefined;
    const picked = await window.kohadaAPI?.openAudioDialog(firstSongPath);
    if (!picked) return;
    const analysis = await decodeSongAudio(picked.filePath);
    if (!analysis) return;

    const cleanTitle = (picked.fileName || 'New Song').replace(/\.[^.]+$/, '');
    const songItem = {
      id: `song_${Date.now()}`,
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

    recordUndoSnapshot(showRef.current);
    setShow((prev) => {
      const nextItems = [...(prev.items || []), songItem];
      return {
        ...prev,
        title: prev.items?.length ? prev.title : cleanTitle,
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
    setActiveTab('editor');
    showToast(`Added "${cleanTitle}" (${analysis.bpm} BPM, ${analysis.sections.length} sections)`);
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

  const handleMoveShowItem = (itemId: string, dir: number) => {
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

  const handleReorderShowItem = (fromIdx: number, toIdx: number) => {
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

  const handleRemoveShowItem = async (itemId: string) => {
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
    if (nextActive?.kind === 'song') {
      await decodeSongAudio(nextActive.audioPath);
    } else if (!nextActive) {
      audioBufferRef.current = null;
      loadedAudioPathRef.current = '';
      setPeaks([]);
      setTransients([]);
    }
  };

  const handleUpdateBreakItem = (updatedBreak: ShowItem) => {
    setShow((prev) => ({
      ...prev,
      items: (prev.items || []).map((it) => (it.id === updatedBreak.id ? updatedBreak : it)),
      updatedAt: Date.now(),
    }));
  };

  // Import a generated Kohada Show Plan (.kplan.json) as a song in the show
  const applyParsedShowPlan = useCallback(
    async (plan: ReturnType<typeof parseShowPlan>, { mode = 'replace' }: { mode?: 'replace' | 'merge' } = {}) => {
      const curSong = activeSongRef.current;
      const mergeMode = mode === 'merge' && !!curSong?.audioPath;

      let audioPath = plan.audioPath || curSong?.audioPath || '';
      let audioName = plan.audioName || curSong?.audioName || '';
      const hasPlanAudio = audioPath && (await window.kohadaAPI?.audioExists?.(audioPath));

      if (!hasPlanAudio && !curSong?.audioPath) {
        const picked = await window.kohadaAPI?.openAudioDialog();
        if (!picked) {
          showToast('Pick the song audio file to view the imported plan.');
          return;
        }
        audioPath = picked.filePath;
        audioName = picked.fileName;
      }

      stopAudioInternal(true, true);
      const analysis = await decodeSongAudio(audioPath);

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
      const picked = await window.kohadaAPI?.openShowPlanDialog();
      if (!picked) return;
      const plan = parseShowPlan(picked.content, {
        kohadaShow,
        fallbackDuration: activeSong?.duration || 0,
      });
      await applyParsedShowPlan(plan, { mode: 'replace' });
    } catch (err: unknown) {
      console.error(err);
      showToast(`Failed to import show plan: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // Kohada .asset & Atlas Handlers
  const handleImportKohadaAsset = async () => {
    try {
      if (!window.kohadaAPI) return;
      const parsed = await window.kohadaAPI.openKohadaAssetDialog();
      if (!parsed) return;
      setKohadaShow(parsed);
      midiEngine.setPageCount(parsed.pages?.length || 4);
      const cfg = await window.kohadaAPI.loadConfig();
      await window.kohadaAPI.saveConfig({ ...cfg, kohadaAssetPath: parsed.sourcePath });
      showToast(`Loaded ${parsed.showName} (${parsed.pages.length} pages)`);
    } catch (err: unknown) {
      showToast(`Could not parse .asset: ${err instanceof Error ? err.message : String(err)}`);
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
    } catch (err: unknown) {
      showToast(`Reload failed: ${err instanceof Error ? err.message : String(err)}`);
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
    } catch (err: unknown) {
      showToast(`Could not load atlas: ${err instanceof Error ? err.message : String(err)}`);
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
    } catch (err: unknown) {
      showToast(`Failed to clear atlas: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleTogglePreferLatestAtlas = async (preferLatest: boolean) => {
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
    } catch (err: unknown) {
      showToast(`Failed to switch atlas mode: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // Save / Load / Export Shows
  const handleSaveShow = useCallback(async () => {
    const currentShow = showRef.current;
    if (!currentShow?.items?.length) {
      showToast('Add at least one song before saving a show.');
      return;
    }
    if (!window.kohadaAPI) return;
    const saved = await window.kohadaAPI.saveShow(currentShow);
    setShow(normalizeShow(saved));
    const list = await window.kohadaAPI.listShows();
    setSavedShows((list || []).map(normalizeShow));
    showToast(`Saved "${saved.title}"!`);
  }, [showToast]);

  // Global Ctrl+S / Cmd+S shortcut to save current progress from anywhere in the app
  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!e.repeat) {
          handleSaveShow();
        }
      }
    };
    window.addEventListener('keydown', onGlobalKeyDown);
    return () => window.removeEventListener('keydown', onGlobalKeyDown);
  }, [handleSaveShow]);

  const handleDeleteShow = async (id: string) => {
    if (!window.kohadaAPI) return;
    await window.kohadaAPI.deleteShow(id);
    const list = await window.kohadaAPI.listShows();
    setSavedShows((list || []).map(normalizeShow));
    showToast('Show deleted.');
  };

  const handleEditShow = async (targetShow: ShowData) => {
    stopAudioInternal(true, true);
    clearHistory();
    const norm = normalizeShow(targetShow);
    setShow(norm);
    const items = norm.items || [];
    const firstSong =
      items.find((i) => i.id === norm.activeItemId && i.kind === 'song') ||
      items.find((i) => i.kind === 'song');
    if (firstSong?.audioPath) {
      activeSongRef.current = firstSong;
      await decodeSongAudio(firstSong.audioPath);
    }
    setActiveTab('editor');
  };

  const handleLaunchShow = async (targetShow: ShowData) => {
    await handleEditShow(targetShow);
    isPlayingShowRef.current = true;
    setIsPlayingShow(true);
    await playShowItemAtIndex(0);
  };

  const handleExportKShow = async (targetShow: ShowData = show) => {
    const outPath = await window.kohadaAPI?.exportKShow(targetShow);
    if (outPath) showToast(`Exported show to ${outPath}`);
  };

  const handleImportKShow = async () => {
    if (!window.kohadaAPI) return;
    const imported = await window.kohadaAPI.importKShow();
    if (!imported) return;
    const saved = await window.kohadaAPI.saveShow(normalizeShow(imported));
    const list = await window.kohadaAPI.listShows();
    setSavedShows((list || []).map(normalizeShow));
    await handleEditShow(saved);
    showToast(`Imported "${saved.title}"!`);
  };

  const handleExportMidi = async (targetShow: ShowData | ShowItem | null = activeSong || show) => {
    if (!targetShow || !window.kohadaAPI) return;
    const bytes = buildMidiFileBytes(targetShow, midiEngine.midiMap);
    const outPath = await window.kohadaAPI.exportMidi({
      title: targetShow.title || show.title,
      bytes,
    });
    if (outPath) showToast(`Exported Standard MIDI (.mid) to ${outPath}`);
  };

  // Metal Show Foundation Planner
  const handleAutoFillCues = (
    options: {
      themeId?: string;
      intensity?: string;
      layers?: { cues?: boolean; hits?: boolean; colors?: boolean; fx?: boolean };
      replaceSelectedLayers?: boolean;
      sectionIds?: string[] | null;
    } = {}
  ) => {
    const song = activeSongRef.current;
    if (!song?.sections?.length || !kohadaShow?.pages?.length) return;
    const { events, summary } = generateMetalShowPlan({
      show: song,
      kohadaShow,
      themeId: options.themeId || 'blood-halo',
      intensity: options.intensity || 'arena',
      layers: options.layers || { cues: true, hits: true, colors: true, fx: true },
      replaceSelectedLayers: options.replaceSelectedLayers !== false,
      sectionIds: options.sectionIds || null,
      transients,
    });

    handleUpdateActiveSong({ ...song, events }, { recordHistory: true });
    const scopeLabel = options.sectionIds?.length === 1 ? 'section' : 'song foundation';
    showToast(
      `Planned ${scopeLabel}: ${summary.cues} cues · ${summary.hits} HITs · ${summary.colors} colors · ${summary.fx} FX`
    );
  };

  const handleQuickAddEvent = (payload: Record<string, unknown>) => {
    const song = activeSongRef.current;
    if (!song?.audioPath) return;
    if (payload.type === 'macro') {
      const expanded = expandMetalMacro(String(payload.macroId || ''), currentTime, {
        bpm: song.bpm,
        duration: song.duration,
        kohadaShow,
      });
      if (!expanded.length) return;
      handleUpdateActiveSong(
        { ...song, events: [...(song.events || []), ...expanded].sort((a, b) => a.time - b.time) },
        { recordHistory: true }
      );
      setSelectedEventId(expanded[0].id);
      showToast(`Stamped "${payload.label}" (${expanded.length} events)`);
      return;
    }
    const newEvt: TimelineEvent = {
      ...(payload as Partial<TimelineEvent>),
      type: (payload.type as TimelineEvent['type']) || 'cue',
      id: `evt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      time: Number(currentTime.toFixed(2)),
    };
    handleUpdateActiveSong(
      { ...song, events: [...(song.events || []), newEvt].sort((a, b) => a.time - b.time) },
      { recordHistory: true }
    );
    setSelectedEventId(newEvt.id);
  };

  const handleSelectMidiPort = async (portId: string) => {
    midiEngine.selectOutput(portId);
    setSelectedPortId(portId);
    const chosen = midiEngine.getOutputs().find((o) => o.id === portId);
    if (window.kohadaAPI) {
      const cfg = await window.kohadaAPI.loadConfig();
      await window.kohadaAPI.saveConfig({ ...cfg, midiPortName: chosen?.name || '' });
    }
    if (chosen) showToast(`Connected MIDI: ${chosen.name}`);
  };

  const handleToggleSendGo = async (checked: boolean) => {
    setSendGoAfterTile(checked);
    if (window.kohadaAPI) {
      const cfg = await window.kohadaAPI.loadConfig();
      await window.kohadaAPI.saveConfig({ ...cfg, sendGoAfterTile: checked });
    }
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
    const events = sortedActiveEvents;
    let prevCue = null;
    let activeCue = null;
    let activeHit = null;
    let colorTint = null;
    let masterPct = 100;
    let blackout = false;
    let whiteHouse = false;
    let strobe = false;

    for (const ev of events) {
      if (ev.time > currentTime + 0.02) break;
      if (ev.type === 'cue') {
        prevCue = activeCue;
        activeCue = ev;
      } else if (ev.type === 'hit') {
        if (currentTime <= ev.time + (ev.duration || 1.0)) activeHit = ev;
      } else if (ev.type === 'color') {
        colorTint = ev.colorIndex === 11 || ev.colorIndex == null ? null : COLOR_CHIPS[ev.colorIndex]?.hex || null;
      } else if (ev.type === 'master') {
        masterPct = ev.masterValue ?? 100;
      } else if (ev.type === 'accent') {
        if (ev.accentIndex === 0) {
          whiteHouse = !whiteHouse;
          if (whiteHouse) blackout = false;
        } else if (ev.accentIndex === 1) {
          blackout = !blackout;
          if (blackout) whiteHouse = false;
        } else if (ev.accentIndex === 2 && currentTime <= ev.time + (ev.duration || 1.0)) {
          strobe = true;
        }
      } else if (ev.type === 'release') {
        colorTint = null;
        blackout = false;
        whiteHouse = false;
        strobe = false;
      }
    }

    const resolveSprite = (ev: TimelineEvent | null) => {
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
  }, [sortedActiveEvents, currentTime, kohadaShow, cueTransitions]);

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
      <TitleBar activeTab={activeTab} showTitle={show.title} />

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
            disabled={!show.items?.length}
            title="Save Show (Ctrl+S)"
          >
            <Save size={15} />
          </button>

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
                <div className="native-menu" style={{ left: 46, bottom: 0, top: 'auto', width: 215 }}>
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
                  <div className="native-menu-sep" />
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
                        activeItemId={show.activeItemId ?? null}
                        onSelectItem={handleSelectShowItem}
                        onAddSong={handleAddSongToShow}
                        onAddBreak={handleAddBreakToShow}
                        onMoveItem={handleMoveShowItem}
                        onReorderItem={handleReorderShowItem}
                        onRemoveItem={handleRemoveShowItem}
                        isPlayingShow={isPlayingShow}
                        onPlayWholeShow={handlePlayWholeShow}
                        onStopShow={() => stopAudioInternal(true, true)}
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
                  onStop={() => stopAudioInternal(true, true)}
                  onSeek={handleSeek}
                  onImportAudio={handleAddSongToShow}
                  onImportShowPlan={handleImportShowPlan}
                  onApplyShowPlan={applyParsedShowPlan}
                  onUpdateShow={handleUpdateActiveSong}
                  onRecordUndoSnapshot={recordUndoSnapshot}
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
            onStop={() => stopAudioInternal(true, true)}
            onEditShow={handleEditShow}
            onDeleteShow={handleDeleteShow}
            onExportKShow={handleExportKShow}
            onExportMidi={handleExportMidi}
            onNewShow={() => {
              stopAudioInternal(true, true);
              clearHistory();
              setShow(createEmptyShow());
              setPeaks([]);
              setTransients([]);
              audioBufferRef.current = null;
              loadedAudioPathRef.current = '';
              setActiveTab('editor');
            }}
            onImportKShow={handleImportKShow}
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
              Drop Song to Start a New Show
            </div>
            <div style={{ fontSize: 12.5, color: '#94a3b8' }}>
              MP3, WAV, OGG, FLAC, M4A, or AAC — auto-analyzes BPM &amp; sections
            </div>
          </div>
        </div>
      )}

      <Toaster />
    </div>
  );
}
