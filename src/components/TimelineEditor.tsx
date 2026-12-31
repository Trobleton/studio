import React, { useRef, useEffect, useLayoutEffect, useState, useCallback, useMemo } from 'react';
import {
  Play,
  Pause,
  Square,
  SkipBack,
  Scissors,
  Wand2,
  Trash2,
  Volume2,
  VolumeX,
  Music,
  Plus,
  ZoomIn,
  ZoomOut,
  Zap,
  FileText,
  X,
  Copy,
  ClipboardPaste,
  Magnet,
  Edit2,
  Flag,
  Repeat,
  ChevronLeft,
  ChevronRight,
  ArrowLeftToLine,
  Activity,
  FileJson,
  Undo2,
  Redo2,
  Table2,
  ShieldCheck,
  AlertTriangle,
  XCircle,
  Maximize2,
  Link2,
  ChevronDown,
  Eye,
  EyeOff,
  Wrench,
  ListChecks,
  ListMusic,
} from 'lucide-react';
import { SECTION_TYPES, getSectionColor, getSectionTypeMeta, enrichSectionMetadata } from '../lib/audioAnalyzer';
import { parseExternalSections } from '../lib/sectionImporter';
import { parseShowPlan } from '../lib/showPlanImporter';
import { METAL_THEMES, INTENSITY_PRESETS, generateMetalShowPlan } from '../lib/metalShowPlanner';
import { expandMetalMacro } from '../lib/metalMacros';
import { validateShow, applyPreflightFix } from '../lib/showValidator';
import { bandPropOf, buildBandRows, computeLaneLayout, homeLaneOf, isInstantTriggerEvent } from '../lib/timelineLayout';
import { gridBackground, gridLines, shiftBeats, snapToGrid, tempoAt, tempoStretches } from '../lib/tempoMap';
import type { BandProp, BandSegment, LaneLayoutItem } from '../lib/timelineLayout';
import {
  MIN_COLOR_SEC,
  buildStateSpans,
  colorEventAt,
  colorSpans,
  deleteEvents,
  duplicateOffset,
  moveEvents,
  pasteEvents,
  placeColor,
  recolorEvent,
  resizeColorSpan,
  settleEdit,
} from '../lib/stateSpans';
import type { CopiedEvent } from '../lib/stateSpans';
import {
  canCut,
  copyWithoutCuts,
  cutMarks,
  cutSpan,
  deleteToggleParts,
  foldCuts,
  isTogglePart,
  openCuts,
  removeCut,
  setAccentPart,
} from '../lib/spanCuts';
import { midiEngine, ROW_META, COLOR_CHIPS, FADE_PRESETS, SPEED_PRESETS, ACCENTS } from '../lib/kohadaMidi';
import CueDiagram from './CueDiagram';
import StateStrip from './StateStrip';
import { BandBackdrop, BandItem, swapZonePx, type BandActions } from './StateBands';
import CueSheetModal from './CueSheetModal';
import PreflightModal from './PreflightModal';
import ResizeHandle, { usePersistedSize } from './ResizeHandle';
import { Dialog } from './ui/dialog';
import { Popover, PopoverTrigger, PopoverContent } from './ui/popover';
import { Slider } from './ui/slider';
import SpotlightCard from './reactbits/SpotlightCard';
import ShinyText from './reactbits/ShinyText';
import type { AudioAnalysisResult, TransientMarker } from '../lib/audioAnalyzer';
import type { LiveStageState } from '../lib/setlistPlayer';
import type { TransitionInfo } from '../lib/transitionMath';
import type {
  KohadaShowAsset,
  KohadaSprite,
  ShowData,
  ShowItem,
  SongSection,
  TimelineEvent,
  TrackDef,
} from '../types/kohada';

export const DEFAULT_TRACKS: TrackDef[] = [
  { id: 'cues', title: 'Main Cues', sub: '32-tile looks', accent: '#38bdf8' },
  { id: 'hits', title: 'HITs & Accents', sub: 'Holdable / Strobe', accent: '#06b6d4' },
  { id: 'colors', title: 'Color Override', sub: '11 chips + OFF', accent: '#ec4899' },
  { id: 'fx', title: 'FX & Master', sub: 'Speed / BPM / GM', accent: '#10b981' },
];

const TRACK_COLORS = ['#38bdf8', '#06b6d4', '#ec4899', '#10b981', '#f59e0b', '#a855f7', '#f43f5e', '#818cf8'];

function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00.0';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const tenth = Math.floor((sec % 1) * 10);
  return `${m}:${String(s).padStart(2, '0')}.${tenth}`;
}

/** Number field that applies on Enter or when it loses focus, so a half-typed time or tempo changes nothing. */
function NumberField({ value, label, onCommit }: { value: number; label: string; onCommit: (sec: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    const next = Number(draft);
    if (draft !== null && draft.trim() !== '' && Number.isFinite(next) && next !== value) onCommit(next);
    setDraft(null);
  };
  return (
    <input
      type="number"
      step="0.05"
      className="input"
      style={{ height: 24, fontSize: 11.5 }}
      aria-label={label}
      value={draft ?? String(value)}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') commit();
        if (e.key === 'Escape') setDraft(null);
      }}
    />
  );
}

export interface TimelineEditorProps {
  show: ShowData | ShowItem;
  uiMode?: 'simple' | 'pro' | string;
  onChangeUiMode?: (mode: string) => void;
  recentShows?: ShowData[];
  onOpenRecentShow?: (show: ShowData) => void;
  showContext?: {
    showTitle?: string;
    songIndex?: number;
    songCount?: number;
    activeIndex?: number;
    totalItems?: number;
    isPlayingShow?: boolean;
    onPlayWholeShow?: () => void;
    onStopShow?: () => void;
    onOpenShowPanel?: () => void;
    onPrevItem?: () => void;
    onNextItem?: () => void;
    [key: string]: unknown;
  } | null;
  kohadaShow: KohadaShowAsset | null;
  peaks: number[];
  transients?: TransientMarker[];
  plannerAnalysis?: Pick<AudioAnalysisResult, 'music' | 'bpm' | 'sections' | 'transients'>;
  isPlaying: boolean;
  currentTime: number;
  subscribePlayhead?: (fn: (t: number) => void) => () => void;
  playbackRate?: number;
  onPlaybackRateChange?: (rate: number) => void;
  loopRange: { start: number; end: number; label?: string } | null;
  onLoopRangeChange: (range: { start: number; end: number; label?: string } | null) => void;
  volume: number;
  muted: boolean;
  onVolumeChange: (vol: number) => void;
  onToggleMute: () => void;
  liveStageState: (LiveStageState & {
    prevSprite?: KohadaSprite | null;
    crossfadePct?: number;
    activeTransition?: TransitionInfo | null;
    isTransitioning?: boolean;
    transitionProgress?: number;
    transitionRemainingSec?: number;
    [key: string]: unknown;
  }) | null;
  cueTransitions: Map<string, TransitionInfo>;
  hoverPreview?: {
    label?: string;
    category?: string;
    page?: number;
    behaviorSummary?: string;
    playMode?: string | null;
    sprite?: KohadaSprite | null;
    [key: string]: unknown;
  } | null;
  onPlayPause: () => void;
  onStop: () => void;
  onSeek: (time: number, options?: { scrubbing?: boolean }) => void;
  onImportAudio: () => void;
  onImportShowPlan?: () => void;
  onApplyShowPlan?: (plan: ReturnType<typeof parseShowPlan>, opts?: { mode?: 'replace' | 'merge' }) => void;
  onUpdateShow: (next: Partial<ShowData & ShowItem>, opts?: { recordHistory?: boolean }) => void;
  onRecordUndoSnapshot?: (snap?: ShowData | ShowItem) => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  onAutoFillCues?: (opts?: {
    seed?: number;
    useDetected?: boolean;
    themeId?: string;
    intensity?: string;
    layers?: { cues?: boolean; hits?: boolean; colors?: boolean; fx?: boolean };
    replaceSelectedLayers?: boolean;
    sectionIds?: string[] | null;
  }) => void;
  selectedEventId: string | null;
  onSelectEvent: (id: string | null) => void;
  onToast?: (msg: string) => void;
}

export default function TimelineEditor({
  show: storedShow,
  uiMode = 'simple',
  onChangeUiMode,
  recentShows = [],
  onOpenRecentShow,
  showContext,
  kohadaShow,
  peaks,
  transients = [],
  plannerAnalysis,
  isPlaying,
  currentTime,
  subscribePlayhead,
  playbackRate = 1.0,
  onPlaybackRateChange,
  loopRange,
  onLoopRangeChange,
  volume,
  muted,
  onVolumeChange,
  onToggleMute,
  liveStageState,
  cueTransitions,
  hoverPreview,
  onPlayPause,
  onStop,
  onSeek,
  onImportAudio,
  onImportShowPlan,
  onApplyShowPlan,
  onUpdateShow: saveShow,
  onRecordUndoSnapshot,
  canUndo = false,
  canRedo = false,
  onUndo,
  onRedo,
  onAutoFillCues,
  selectedEventId,
  onSelectEvent,
  onToast,
}: TimelineEditorProps) {
  // In here every part of a blade cut is an event of its own. Saving folds them back (spanCuts.ts).
  const show = useMemo(() => {
    const events = openCuts(storedShow.events || [], storedShow.duration || 10);
    return events === storedShow.events ? storedShow : { ...storedShow, events };
  }, [storedShow]);
  // Every edit is settled first, so it cannot turn a toggle later in the song around. A drag passes
  // the events it started `from`, because each of its frames is worked out from those.
  const onUpdateShow = useCallback(
    (
      next: Parameters<TimelineEditorProps['onUpdateShow']>[0],
      { from, ...opts }: { recordHistory?: boolean; from?: TimelineEvent[] } = {}
    ) => {
      if (!next.events) return saveShow(next, opts);
      const safe = next.events === show.events ? next.events : settleEdit(from ?? (show.events || []), next.events);
      const { events, joined } = foldCuts(safe, show.events || []);
      saveShow(events === next.events ? next : { ...next, events }, opts);
      const into = selectedEventId && joined.get(selectedEventId);
      if (into) onSelectEvent(into);
    },
    [saveShow, show, selectedEventId, onSelectEvent]
  );
  const [pxPerSec, setPxPerSec] = useState(28);
  const [snapMode, setSnapMode] = useState('beat'); // free | half | beat | bar | transient
  const [showTransientMarkers, setShowTransientMarkers] = useState(true);
  const [selectedSectionId, setSelectedSectionId] = useState<string | null>(null);
  const [dragOverLane, setDragOverLane] = useState<string | null>(null);
  const [dragOverSectionId, setDragOverSectionId] = useState<string | null>(null);
  const [swapHoverEventId, setSwapHoverEventId] = useState<string | null>(null);
  const [swapSearch, setSwapSearch] = useState('');
  const swapGridRef = useRef<HTMLDivElement | null>(null);
  const [swapScrollFade, setSwapScrollFade] = useState({ top: false, bottom: false });

  const updateSwapScrollFade = useCallback(() => {
    const el = swapGridRef.current;
    if (!el) return;
    const top = el.scrollTop > 3;
    const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 3;
    setSwapScrollFade((prev) => (prev.top === top && prev.bottom === bottom ? prev : { top, bottom }));
  }, []);

  useEffect(() => {
    const id = requestAnimationFrame(updateSwapScrollFade);
    window.addEventListener('resize', updateSwapScrollFade);
    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener('resize', updateSwapScrollFade);
    };
  }, [selectedEventId, swapSearch, updateSwapScrollFade]);
  const [showSectionModal, setShowSectionModal] = useState(false);
  const [showShortcutsModal, setShowShortcutsModal] = useState(false);
  const [showBpmPopover, setShowBpmPopover] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [sectionError, setSectionError] = useState('');
  const [showPlanModal, setShowPlanModal] = useState(false);
  const [planPasteText, setPlanPasteText] = useState('');
  const [planImportMode, setPlanImportMode] = useState<'replace' | 'merge'>('replace'); // replace | merge
  const [planError, setPlanError] = useState('');
  const [showFoundationModal, setShowFoundationModal] = useState(false);
  const [plannerThemeId, setPlannerThemeId] = useState('blood-halo');
  const [plannerIntensity, setPlannerIntensity] = useState('arena');
  const [plannerLayers, setPlannerLayers] = useState({ cues: true, hits: true, colors: true, fx: true });
  const [plannerReplace, setPlannerReplace] = useState(true);
  const [plannerSeed, setPlannerSeed] = useState(1);
  const [useDetected, setUseDetected] = useState(false);
  const [showCueSheetModal, setShowCueSheetModal] = useState(false);
  const [showPreflightModal, setShowPreflightModal] = useState(false);
  const [showToolsMenu, setShowToolsMenu] = useState(false);
  const [showStagePreview, setShowStagePreview] = useState(true);
  const [rippleSections, setRippleSections] = useState(false);
  const [selectedEventIds, setSelectedEventIds] = useState<string[]>([]);
  const [marqueeBox, setMarqueeBox] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [clipboardEvents, setClipboardEvents] = useState<CopiedEvent[]>([]);
  const [editingTrackId, setEditingTrackId] = useState<string | null>(null);
  const [editingTrackName, setEditingTrackName] = useState('');
  const [dragIndicator, setDragIndicator] = useState<{ x: number; label: string } | null>(null);
  const [isPanning, setIsPanning] = useState(false);
  const [bladeOn, setBladeOn] = useState(false);
  const bladeLineRef = useRef<HTMLDivElement | null>(null);
  const tapTimesRef = useRef<number[]>([]);
  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const playheadLineRef = useRef<HTMLDivElement | null>(null);
  const waveDrawFnRef = useRef<((t: number) => void) | null>(null);
  const suppressNextLaneClickRef = useRef(false);
  const suppressNextEventClickRef = useRef(false);

  // Sync single selectedEventId prop into selectedEventIds
  useEffect(() => {
    if (!selectedEventId) {
      setSelectedEventIds((prev) => (prev.length > 0 ? [] : prev));
    } else {
      setSelectedEventIds((prev) => (prev.includes(selectedEventId) ? prev : [selectedEventId]));
    }
  }, [selectedEventId]);

  // Resizable UI sections (persisted in localStorage)
  const [previewHeight, setPreviewHeight, resetPreviewHeight] = usePersistedSize('tl_preview_h', 84, 68, 190);
  const [trackHeaderWidth, setTrackHeaderWidth, resetTrackHeaderWidth] = usePersistedSize('tl_th_w', 132, 100, 240);
  const [sectionsRowHeight, setSectionsRowHeight, resetSectionsRowHeight] = usePersistedSize('tl_sec_h', 32, 24, 60);
  const [waveformHeight, setWaveformHeight, resetWaveformHeight] = usePersistedSize('tl_wave_h', 96, 58, 220);
  const [trackHeights, setTrackHeights] = useState<Record<string, number>>({});

  // What holds from when to when. The strip and the lanes both draw from this.
  const stateDuration = show.duration || 10;
  const stateSpans = useMemo(
    () => buildStateSpans(show.events, { duration: stateDuration, songBpm: show.bpm }),
    [show.events, stateDuration, show.bpm]
  );
  const bandRows = useMemo(() => buildBandRows(stateSpans), [stateSpans]);

  const preflightReport = useMemo(
    () => validateShow(storedShow, kohadaShow),
    [storedShow, kohadaShow]
  );

  // Swap an existing timeline event in-place (preserving its time, id & lane)
  const swapEventInPlace = useCallback(
    (targetEvent: TimelineEvent | null | undefined, replacement: Partial<TimelineEvent> | null | undefined) => {
      if (!targetEvent || !replacement) return;
      if (targetEvent.type === 'color' && replacement.type === 'color') {
        // A color is a span: swapping it, or filling the gap a Color OFF left, must not toggle a neighbour.
        const current = showRef.current.events || [];
        const next = recolorEvent(current, stateDuration, targetEvent.id, replacement.colorIndex ?? 11);
        onUpdateShow({ ...showRef.current, events: next });
        if (!next.some((ev) => ev.id === targetEvent.id)) {
          onSelectEvent(colorEventAt(next, stateDuration, targetEvent.time));
        }
        onToast?.(`Swapped "${targetEvent.label}" → "${replacement.label}"`);
        return;
      }
      const isPart = isTogglePart(showRef.current.events || [], targetEvent.id);
      if (
        targetEvent.type === 'accent' && replacement.type === 'accent' &&
        (isPart || (replacement.accentIndex !== 2 && bandRows.bySource.get(targetEvent.id)?.on))
      ) {
        if (replacement.accentIndex === 2) {
          onToast?.('STROBE cannot replace one part of a cut. Rejoin it or delete the part first');
          return;
        }
        onUpdateShow({
          ...showRef.current,
          events: setAccentPart(showRef.current.events || [], targetEvent.id, replacement.accentIndex ?? 0),
        });
        onToast?.(`Swapped "${targetEvent.label}" → "${replacement.label}"`);
        return;
      }
      const keepDuration =
        (replacement.type === 'hit' || (replacement.type === 'accent' && replacement.accentIndex === 2)) &&
        Number.isFinite(targetEvent.duration)
          ? targetEvent.duration
          : replacement.duration ?? targetEvent.duration ?? 1.0;

      const updated: TimelineEvent = {
        ...replacement,
        type: (replacement.type || targetEvent.type) as TimelineEvent['type'],
        id: targetEvent.id,
        time: targetEvent.time,
        lane: targetEvent.lane || replacement.lane,
        duration: keepDuration,
        ...(replacement.type === 'cue' && typeof targetEvent.fadeOverride === 'number' && Number.isInteger(targetEvent.fadeOverride)
          ? { fadeOverride: targetEvent.fadeOverride }
          : {}),
        ...(replacement.type === targetEvent.type ? cutMarks(targetEvent) : {}),
      };
      onUpdateShow({
        ...showRef.current,
        events: (showRef.current.events || []).map((ev) => (ev.id === targetEvent.id ? updated : ev)),
      });
      onToast?.(`Swapped "${targetEvent.label}" → "${updated.label}"`);
    },
    [onUpdateShow, onSelectEvent, onToast, stateDuration, bandRows]
  );

  // All available cues & HITs for quick swap picker in the docked inspector
  const swapCatalog = useMemo(() => {
    const cues: Array<{
      page: number;
      slot: number;
      name: string;
      pageName: string;
      category: string;
      color: string;
      sprite: KohadaSprite | null;
      fadeBeats: number;
      delaySpread: number;
    }> = [];
    const hits: Array<{
      page: number;
      hitIndex: number;
      name: string;
      pageName: string;
      color: string;
      sprite: KohadaSprite | null;
    }> = [];
    (kohadaShow?.pages || []).forEach((p, pageIdx) => {
      (p.cues || []).forEach((c) => {
        if (!c || c.empty) return;
        const rm = ROW_META[c.row ?? Math.floor((c.slot ?? 0) / 8)] || ROW_META[0];
        cues.push({
          page: pageIdx,
          slot: c.slot,
          name: c.name || `Cue ${c.slot}`,
          pageName: p.name || `Page ${pageIdx + 1}`,
          category: c.category || rm.name,
          color: rm.color,
          sprite: c.sprite,
          fadeBeats: c.fadeBeats,
          delaySpread: c.delaySpread,
        });
      });
      (p.hits || []).forEach((h) => {
        if (!h || h.empty) return;
        hits.push({
          page: pageIdx,
          hitIndex: h.index,
          name: h.name || `HIT ${(h.index ?? 0) + 1}`,
          pageName: p.name || `Page ${pageIdx + 1}`,
          color: '#06b6d4',
          sprite: h.sprite,
        });
      });
    });
    return { cues, hits };
  }, [kohadaShow]);

  // Compute DAW-style non-overlapping sub-row layout for every track lane
  const laneLayouts = useMemo(() => {
    const tList: TrackDef[] =
      show.tracks && show.tracks.length > 0 ? (show.tracks as TrackDef[]) : DEFAULT_TRACKS;
    const laneIds = tList.map((t) => t.id);
    const validIds = new Set(laneIds);
    const events = show.events || [];
    const laneOf = (ev: TimelineEvent) => (ev.lane && validIds.has(ev.lane) ? ev.lane : laneIds[0]);
    const homes = new Map<BandProp, string>();
    for (const prop of bandRows.segments.keys()) homes.set(prop, homeLaneOf(prop, events, laneIds, laneOf));
    const map = new Map<string, ReturnType<typeof computeLaneLayout>>();
    for (const lane of tList) {
      map.set(
        lane.id,
        computeLaneLayout(lane.id, events.filter((ev) => laneOf(ev) === lane.id), {
          pxPerSec,
          cueTransitions,
          baseTrackHeight: trackHeights[lane.id] ?? 68,
          songDuration: show.duration || 0,
          bands: bandRows,
          homeProps: new Set([...homes].filter(([, id]) => id === lane.id).map(([prop]) => prop)),
          laneOf,
        })
      );
    }
    return map;
  }, [show.tracks, show.events, show.duration, pxPerSec, cueTransitions, trackHeights, bandRows]);

  const laneLayoutsRef = useRef(laneLayouts);
  useEffect(() => {
    laneLayoutsRef.current = laneLayouts;
  }, [laneLayouts]);

  // The tempo in effect along the song. The grid, snapping and "one beat" all go by this.
  const tempo = useMemo(() => tempoStretches(show.events, show.bpm), [show.events, show.bpm]);

  // DAW Beat & Bar Grid CSS background for track lanes
  const dawGridStyle = useMemo(() => gridBackground(tempo, pxPerSec), [tempo, pxPerSec]);

  const getTrackHeight = useCallback(
    (trackId: string) => trackHeights[trackId] ?? 68,
    [trackHeights]
  );

  const resizeTrackHeight = useCallback((trackId: string, delta: number) => {
    setTrackHeights((prev) => {
      const curr = prev[trackId] ?? 68;
      return { ...prev, [trackId]: Math.max(44, Math.min(180, curr + delta)) };
    });
  }, []);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const laneRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const showRef = useRef(show);
  const currentTimeRef = useRef(currentTime);
  const pxPerSecRef = useRef(pxPerSec);
  const pendingZoomScrollRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    pxPerSecRef.current = pxPerSec;
    if (pendingZoomScrollRef.current !== null && scrollRef.current) {
      scrollRef.current.scrollLeft = pendingZoomScrollRef.current;
      pendingZoomScrollRef.current = null;
      waveDrawFnRef.current?.(currentTimeRef.current);
    }
  }, [pxPerSec]);

  useEffect(() => {
    showRef.current = show;
  }, [show]);

  useEffect(() => {
    currentTimeRef.current = currentTime;
  }, [currentTime]);

  const tracks = useMemo<TrackDef[]>(
    () => (show.tracks && show.tracks.length > 0 ? (show.tracks as TrackDef[]) : DEFAULT_TRACKS),
    [show.tracks]
  );

  // A RELEASE ALL that changed something draws a line from the Color Override lane to its flag.
  const releaseLines = useMemo(() => {
    const lines = new Map<string, Array<{ id: string; time: number; height: number }>>();
    const colorsIdx = tracks.findIndex((t) => t.id === 'colors');
    tracks.forEach((flagLane, flagIdx) => {
      const layout = laneLayouts.get(flagLane.id);
      for (const item of layout?.items || []) {
        if (item.shape !== 'flag' || !bandRows.effectiveReleases.has(item.ev.id)) continue;
        // A flag above the color lane has nothing to run down from.
        const from = colorsIdx >= 0 && colorsIdx < flagIdx ? colorsIdx : flagIdx;
        for (let i = from; i <= flagIdx; i++) {
          const height = i === flagIdx ? item.top + 4 : laneLayouts.get(tracks[i].id)?.totalHeight ?? 0;
          const list = lines.get(tracks[i].id) ?? [];
          list.push({ id: item.ev.id, time: item.ev.time, height });
          lines.set(tracks[i].id, list);
        }
      }
    });
    return lines;
  }, [tracks, laneLayouts, bandRows]);

  const duration = Math.max(show.duration || 0, 10);
  const totalWidth = Math.max(900, Math.ceil(duration * pxPerSec) + 80);

  const snapTime = useCallback(
    // A drag passes a `grid` without the BPM events it is moving, so they do not snap to their own.
    (t: number, allowPlayheadMagnet = true, grid = tempo): number => {
      const clamped = Math.max(0, Math.min(duration, t));
      // Magnetic snap to timeline cursor (playhead) when within ~10px
      if (allowPlayheadMagnet && Math.abs(clamped - currentTimeRef.current) * pxPerSec <= 10) {
        return Number(currentTimeRef.current.toFixed(3));
      }
      // Magnetic snap to custom Timing Markers when within ~9px
      const markers = showRef.current.markers || [];
      for (const m of markers) {
        if (Math.abs(clamped - m.time) * pxPerSec <= 9) {
          return Number(m.time.toFixed(3));
        }
      }
      // Snap to detected Breakdown / Drop transients when in transient mode (or within 7px when visible)
      if (transients.length > 0 && (snapMode === 'transient' || showTransientMarkers)) {
        const thresholdPx = snapMode === 'transient' ? 18 : 7;
        let closest = null;
        let bestDist = Infinity;
        for (const tr of transients) {
          const distPx = Math.abs(clamped - tr.time) * pxPerSec;
          if (distPx <= thresholdPx && distPx < bestDist) {
            bestDist = distPx;
            closest = tr.time;
          }
        }
        if (closest !== null) return Number(closest.toFixed(3));
        if (snapMode === 'transient') return Number(clamped.toFixed(3));
      }
      const line =
        snapMode === 'free' ? null : snapToGrid(grid, clamped, snapMode === 'half' ? 0.5 : snapMode === 'bar' ? 4 : 1);
      return Number(line === null ? clamped.toFixed(2) : line.toFixed(3));
    },
    [duration, snapMode, tempo, pxPerSec, transients, showTransientMarkers]
  );

  // Tap BPM helper for nailing metal tempos (half-time / double-time friendly)
  const handleTapBpm = useCallback(() => {
    const now = performance.now();
    const taps = tapTimesRef.current;
    if (taps.length > 0 && now - taps[taps.length - 1] > 2200) {
      taps.length = 0;
    }
    taps.push(now);
    if (taps.length > 8) taps.shift();
    if (taps.length >= 2) {
      let total = 0;
      for (let i = 1; i < taps.length; i++) total += taps[i] - taps[i - 1];
      const avgMs = total / (taps.length - 1);
      if (avgMs > 200 && avgMs < 1500) {
        const nextBpm = Math.max(40, Math.min(240, Math.round(60000 / avgMs)));
        onUpdateShow({ ...showRef.current, bpm: nextBpm });
        onToast?.(`Tapped BPM: ${nextBpm}`);
      }
    }
  }, [onUpdateShow, onToast]);

  // Drop a custom timing marker at current playhead (Shortcut: M)
  const addTimingMarkerAtPlayhead = useCallback(() => {
    const t = Number(currentTimeRef.current.toFixed(3));
    const existing = showRef.current.markers || [];
    const newMarker = {
      id: `mkr_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
      time: t,
      label: `Mark ${existing.length + 1}`,
    };
    onUpdateShow({
      ...showRef.current,
      markers: [...existing, newMarker].sort((a, b) => a.time - b.time),
    });
    onToast?.(`Dropped timing marker at ${formatTime(t)}`);
  }, [onUpdateShow, onToast]);

  const removeTimingMarker = useCallback(
    (id: string) => {
      onUpdateShow({
        ...showRef.current,
        markers: (showRef.current.markers || []).filter((m) => m.id !== id),
      });
    },
    [onUpdateShow]
  );

  // Set per-cue Fade Override directly on the Cue (null = Cue Default / inherit FX, 0 = SNAP, 1 = FAST, 2 = SLOW)
  // Playback & MIDI export automatically pre-send the MIDI fade ~40ms early and restore Default on the next cue.
  const setCueFadeOverride = useCallback(
    (cueEvent: TimelineEvent | null | undefined, nextOverride: number | null) => {
      if (!cueEvent || cueEvent.type !== 'cue') return;
      const normalized = typeof nextOverride === 'number' && Number.isInteger(nextOverride) ? nextOverride : null;
      onUpdateShow({
        ...showRef.current,
        events: (showRef.current.events || []).map((ev) => {
          if (ev.id !== cueEvent.id) return ev;
          const next = { ...ev };
          if (normalized === null) delete next.fadeOverride;
          else next.fadeOverride = normalized;
          return next;
        }),
      });
      const msg =
        normalized === 0
          ? `"${cueEvent.label}" → ⚡ SNAP (0 bt) — auto pre-fired`
          : normalized === 1
          ? `"${cueEvent.label}" → FAST (0.5 bt) — auto pre-fired`
          : normalized === 2
          ? `"${cueEvent.label}" → SLOW (8 bt) — auto pre-fired`
          : `"${cueEvent.label}" → Cue Default fade`;
      onToast?.(msg);
    },
    [onUpdateShow, onToast]
  );

  // Cycle a cue's per-cue fade directly from its clickable timeline badge: Default → SNAP → FAST → SLOW → Default
  const cycleCueFadeOverride = useCallback(
    (cueEvent: TimelineEvent | null | undefined) => {
      if (!cueEvent || cueEvent.type !== 'cue') return;
      const order: Array<number | null> = [null, 0, 1, 2];
      const cur = typeof cueEvent.fadeOverride === 'number' && Number.isInteger(cueEvent.fadeOverride) ? cueEvent.fadeOverride : null;
      const next = order[(order.indexOf(cur) + 1) % order.length];
      setCueFadeOverride(cueEvent, next);
    },
    [setCueFadeOverride]
  );

  // Shift selected cue earlier by its transitionSec so the fade FINISHES right on the playhead cursor (Shortcut: E)
  const alignCueFinishToPlayhead = useCallback(() => {
    if (!selectedEventId) return;
    const ev = (showRef.current.events || []).find((x) => x.id === selectedEventId);
    if (!ev || ev.type !== 'cue') return;
    const tr = cueTransitions?.get(ev.id);
    const transSec = tr?.transitionSec || 0;
    const nextTime = Math.max(0, Number((currentTimeRef.current - transSec).toFixed(3)));
    onUpdateShow({
      ...showRef.current,
      events: (showRef.current.events || [])
        .map((item) => (item.id === ev.id ? { ...item, time: nextTime } : item))
        .sort((a, b) => a.time - b.time),
    });
    onToast?.(
      `Pre-rolled "${ev.label}" to ${formatTime(nextTime)} so it lands at ${formatTime(currentTimeRef.current)}`
    );
  }, [selectedEventId, cueTransitions, onUpdateShow, onToast]);

  // Nudge all selected events by deltaSec (e.g. -0.025, +0.025, -0.1, +0.1)
  const nudgeSelectedEvent = useCallback(
    (deltaSec: number) => {
      const idSet = new Set(selectedEventIds.length ? selectedEventIds : selectedEventId ? [selectedEventId] : []);
      if (idSet.size === 0) return;
      const next = moveEvents(showRef.current.events || [], idSet, deltaSec, stateDuration);
      onUpdateShow({ ...showRef.current, events: next.sort((a, b) => a.time - b.time) });
    },
    [selectedEventIds, selectedEventId, stateDuration, onUpdateShow]
  );

  // Scroll the timeline viewport to follow the playhead whenever hotkeys or jumps move it
  const scrollPlayheadIntoView = useCallback((targetTime: number) => {
    const el = scrollRef.current;
    if (!el) return;
    const playX = Math.max(0, targetTime) * (pxPerSecRef.current || 28);
    const margin = Math.min(120, el.clientWidth * 0.25);
    if (playX < el.scrollLeft + margin || playX > el.scrollLeft + el.clientWidth - margin) {
      el.scrollLeft = Math.max(0, playX - Math.min(160, el.clientWidth * 0.3));
    }
  }, []);

  const seekAndFollow = useCallback(
    (targetTime: number) => {
      const clamped = Math.max(0, Math.min(duration, targetTime));
      onSeek(clamped);
      scrollPlayheadIntoView(clamped);
    },
    [duration, onSeek, scrollPlayheadIntoView]
  );

  // One beat or bar along, at the tempo where the playhead is (Shortcuts: arrow keys)
  const seekByBeats = useCallback(
    (beats: number) => {
      seekAndFollow(shiftBeats(tempo.length ? tempo : tempoStretches([], 128), currentTimeRef.current, beats));
    },
    [tempo, seekAndFollow]
  );

  // Jump playhead to previous or next section (Shortcuts: [ and ])
  const jumpSection = useCallback(
    (dir: number) => {
      const sections = showRef.current.sections || [];
      if (!sections.length) return;
      const t = currentTimeRef.current;
      let target = null;
      if (dir > 0) {
        target = sections.find((s) => s.start > t + 0.15) || sections[0];
      } else {
        const prevs = sections.filter((s) => s.start < t - 0.25);
        target = prevs.length ? prevs[prevs.length - 1] : sections[sections.length - 1];
      }
      if (target) {
        setSelectedSectionId(target.id);
        onSelectEvent(null);
        setSelectedEventIds([]);
        seekAndFollow(target.start);
      }
    },
    [seekAndFollow, onSelectEvent]
  );

  // Helper to zoom anchored around a specific screen X inside the timeline viewport (or playhead/center)
  const applyZoom = useCallback((nextPxRaw: number, anchorClientX: number | null = null) => {
    const oldPx = pxPerSecRef.current || 28;
    const nextPx = Math.max(8, Math.min(300, Math.round(nextPxRaw)));
    if (nextPx === oldPx) return;

    const el = scrollRef.current;
    if (el) {
      let anchorX;
      if (anchorClientX !== null) {
        const rect = el.getBoundingClientRect();
        anchorX = Math.max(0, Math.min(el.clientWidth, anchorClientX - rect.left));
      } else {
        // Anchor to playhead if currently visible in viewport, otherwise viewport center
        const playScreenX = currentTimeRef.current * oldPx - el.scrollLeft;
        anchorX =
          playScreenX >= 0 && playScreenX <= el.clientWidth
            ? playScreenX
            : el.clientWidth * 0.5;
      }
      const timeAtAnchor = (el.scrollLeft + anchorX) / oldPx;
      pendingZoomScrollRef.current = Math.max(0, timeAtAnchor * nextPx - anchorX);
    }
    setPxPerSec(nextPx);
  }, []);

  // Fit entire song into visible timeline width
  const handleFitZoom = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !duration) return;
    const avail = Math.max(400, el.clientWidth - 90);
    const ideal = Math.max(8, Math.min(300, Math.floor(avail / duration)));
    pendingZoomScrollRef.current = 0;
    setPxPerSec(ideal);
    el.scrollLeft = 0;
  }, [duration]);

  // Instant Breakdown Snap: drops a breakdown/drop cue with built-in SNAP (0 bt) fadeOverride (Shortcut: B)
  const dropInstantBreakdownAt = useCallback(
    (targetTime?: number, kind = 'breakdown') => {
      const t = Math.max(0, Math.min(duration, Number((targetTime ?? currentTimeRef.current).toFixed(3))));
      const cueLane = tracks.some((tr) => tr.id === 'cues') ? 'cues' : tracks[0].id;
      const page0 = kohadaShow?.pages?.[0];
      const targetRow = kind === 'drop' ? 2 : 0; // DROP=2, BREAKDOWN=AMBIENT(0)
      const candidates = page0?.cues?.filter((c) => c.row === targetRow && !c.empty) || [];
      const pick = candidates[0] || page0?.cues?.[0];
      const rm = ROW_META[targetRow] || ROW_META[0];
      if (!pick) return;

      const newCue: TimelineEvent = {
        id: `evt_bcue_${Date.now()}`,
        type: 'cue',
        lane: cueLane,
        page: pick.page,
        slot: pick.slot,
        category: pick.category,
        label: pick.name,
        color: rm.color,
        time: t,
        duration: 2.0,
        fadeOverride: 0, // Built-in SNAP (0 bt) — auto pre-fired without cluttering the FX track
      };

      onUpdateShow({
        ...showRef.current,
        events: [...(showRef.current.events || []), newCue].sort((a, b) => a.time - b.time),
      });
      onSelectEvent(newCue.id);
      onToast?.(
        `⚡ Dropped Instant ${kind === 'drop' ? 'Drop' : 'Breakdown'} Snap at ${formatTime(t)}!`
      );
    },
    [duration, tracks, kohadaShow, onUpdateShow, onSelectEvent, onToast]
  );

  // Toggle looping the selected section (or the section under the playhead) (Shortcut: L)
  const toggleLoopActiveSection = useCallback(() => {
    if (loopRange) {
      onLoopRangeChange?.(null);
      onToast?.('Section loop OFF');
      return;
    }
    const sections = showRef.current.sections || [];
    const target =
      sections.find((s) => s.id === selectedSectionId) ||
      sections.find((s) => currentTimeRef.current >= s.start && currentTimeRef.current < s.end) ||
      sections[0];
    if (!target) return;
    onLoopRangeChange?.({ start: target.start, end: target.end, label: target.name });
    seekAndFollow(target.start);
    onToast?.(`Looping "${target.name}" (${formatTime(target.start)} – ${formatTime(target.end)})`);
  }, [loopRange, selectedSectionId, onLoopRangeChange, seekAndFollow, onToast]);

  // Copy / Paste / Snap actions (supports single OR multi-event groups & full sections!)
  const copySelectedEvent = useCallback(() => {
    const idSet = new Set(selectedEventIds.length ? selectedEventIds : selectedEventId ? [selectedEventId] : []);
    const picked = (showRef.current.events || [])
      .filter((e) => idSet.has(e.id))
      .sort((a, b) => a.time - b.time);
    if (!picked.length) return;
    const baseTime = picked[0].time;
    const bundle = copyWithoutCuts(showRef.current.events || [], idSet, baseTime, stateDuration);
    setClipboardEvents(bundle);
    onToast?.(
      bundle.length === 1
        ? `Copied "${bundle[0].label}" (Ctrl+V to paste at playhead)`
        : `Copied ${bundle.length} events (Ctrl+V to paste group at playhead)`
    );
  }, [selectedEventIds, selectedEventId, onToast, stateDuration]);

  const copySectionEvents = useCallback(
    (sec: SongSection | null | undefined) => {
      if (!sec) return;
      const picked = (showRef.current.events || [])
        .filter((e) => e.time >= Math.max(0, sec.start - 0.15) && e.time < sec.end - 0.05)
        .sort((a, b) => a.time - b.time);
      if (!picked.length) {
        onToast?.(`No events inside "${sec.name}" to copy.`);
        return;
      }
      const ids = new Set(picked.map((ev) => ev.id));
      const bundle = copyWithoutCuts(showRef.current.events || [], ids, sec.start, stateDuration);
      setClipboardEvents(bundle);
      onToast?.(`Copied ${bundle.length} events from "${sec.name}" — seek to another section & press Ctrl+V!`);
    },
    [onToast, stateDuration]
  );

  const pasteClipboardEvent = useCallback(() => {
    if (!clipboardEvents.length) return;
    const anchorTime = Number(currentTimeRef.current.toFixed(3));
    const { events, ids, skipped } = pasteEvents(showRef.current.events || [], clipboardEvents, anchorTime, stateDuration);
    if (skipped === clipboardEvents.length) {
      onToast?.('There is no room to paste here: it would start after the song ends');
      return;
    }
    onUpdateShow({ ...showRef.current, events });
    setSelectedEventIds(ids);
    onSelectEvent(ids[0] || null);
    onToast?.(
      clipboardEvents.length === 1
        ? `Pasted "${clipboardEvents[0].label}" at ${formatTime(anchorTime)}`
        : `Pasted ${clipboardEvents.length - skipped} events at ${formatTime(anchorTime)}` +
            (skipped ? `. ${skipped} left out: past the end of the song` : '')
    );
  }, [clipboardEvents, stateDuration, onUpdateShow, onSelectEvent, onToast]);

  const deleteSelectedEvents = useCallback(() => {
    const idSet = new Set(selectedEventIds.length ? selectedEventIds : selectedEventId ? [selectedEventId] : []);
    if (idSet.size === 0) return;
    const { events, rest } = deleteToggleParts(showRef.current.events || [], idSet);
    onUpdateShow({ ...showRef.current, events: deleteEvents(events, rest, stateDuration) });
    setSelectedEventIds([]);
    onSelectEvent(null);
    onToast?.(
      idSet.size === 1 ? 'Deleted 1 item (Ctrl+Z to undo)' : `Deleted ${idSet.size} items (Ctrl+Z to undo)`
    );
  }, [selectedEventIds, selectedEventId, stateDuration, onUpdateShow, onSelectEvent, onToast]);

  const selectAllEvents = useCallback(() => {
    const allIds = (showRef.current.events || []).map((ev) => ev.id);
    if (allIds.length === 0) return;
    setSelectedEventIds(allIds);
    onSelectEvent(allIds[0]);
    setSelectedSectionId(null);
    onToast?.(`Selected all ${allIds.length} timeline items`);
  }, [onSelectEvent, onToast]);

  const selectTrackEvents = useCallback(
    (laneId: string, laneTitle: string) => {
      const validIds = new Set(tracks.map((t) => t.id));
      const ids = (showRef.current.events || [])
        .filter((ev) => (ev.lane && validIds.has(ev.lane) ? ev.lane : tracks[0].id) === laneId)
        .map((ev) => ev.id);
      if (ids.length === 0) return;
      setSelectedEventIds(ids);
      onSelectEvent(ids[0]);
      setSelectedSectionId(null);
      onToast?.(`Selected ${ids.length} item${ids.length === 1 ? '' : 's'} on "${laneTitle}"`);
    },
    [tracks, onSelectEvent, onToast]
  );

  const duplicateSelectedEvents = useCallback(() => {
    const idSet = new Set(selectedEventIds.length ? selectedEventIds : selectedEventId ? [selectedEventId] : []);
    const picked = (showRef.current.events || [])
      .filter((x) => idSet.has(x.id))
      .sort((a, b) => a.time - b.time);
    if (!picked.length) return;
    const events = showRef.current.events || [];
    const beatSec = 60 / (tempoAt(tempo, picked[0].time)?.bpm ?? 60);
    const offset = duplicateOffset(events, idSet, stateDuration, beatSec);
    const baseTime = picked[0].time;
    const copies = copyWithoutCuts(events, idSet, baseTime, stateDuration);
    const result = pasteEvents(events, copies, baseTime + offset, stateDuration);
    if (result.skipped === copies.length) {
      onToast?.('There is no room for a copy before the song ends');
      return;
    }
    onUpdateShow({ ...showRef.current, events: result.events });
    setSelectedEventIds(result.ids);
    onSelectEvent(result.ids[0] || null);
    onToast?.(copies.length === 1 ? `Duplicated "${copies[0].label}"` : `Duplicated ${copies.length - result.skipped} items`);
  }, [selectedEventIds, selectedEventId, stateDuration, onUpdateShow, onSelectEvent, onToast]);

  const snapSelectedToPlayhead = useCallback(() => {
    if (!selectedEventId) return;
    const targetTime = Number(currentTimeRef.current.toFixed(3));
    const events = showRef.current.events || [];
    const target = events.find((ev) => ev.id === selectedEventId);
    if (!target) return;
    const next = moveEvents(events, new Set([target.id]), targetTime - target.time, stateDuration);
    onUpdateShow({ ...showRef.current, events: next.sort((a, b) => a.time - b.time) });
    onToast?.(`Snapped event to playhead (${formatTime(targetTime)})`);
  }, [selectedEventId, stateDuration, onUpdateShow, onToast]);

  // Cut the selected held values where the playhead is (Shortcut: Shift+C)
  const splitSelectedAtPlayhead = useCallback(() => {
    const ids = selectedEventIds.length ? selectedEventIds : selectedEventId ? [selectedEventId] : [];
    if (!ids.length) {
      onToast?.('Select a color, speed, BPM, master, mute or BLACKOUT / WHITE first, then split it');
      return;
    }
    const at = currentTimeRef.current;
    let events = showRef.current.events || [];
    const cutIds: string[] = [];
    let problem = '';
    for (const id of ids) {
      const ev = events.find((item) => item.id === id);
      if (!ev) continue;
      const seg = bandRows.bySource.get(id);
      if (!bandPropOf(ev)) problem = `${ev.type === 'cue' ? 'Looks' : `"${ev.label}"`} cannot be cut, only held values can`;
      else if (!seg?.on) problem = 'Nothing is held there, so there is nothing to cut';
      else if (at <= seg.start || at >= seg.end) problem = `The playhead is not inside "${ev.label}"`;
      else {
        const result = cutSpan(events, ev, seg, at);
        if (result) {
          events = result.events;
          cutIds.push(result.id);
        } else problem = 'Too close to the edge to cut here';
      }
    }
    if (!cutIds.length) {
      onToast?.(problem);
      return;
    }
    onUpdateShow({ ...showRef.current, events });
    setSelectedEventIds(cutIds);
    onSelectEvent(cutIds[0]);
    onToast?.(cutIds.length === 1 ? `Split at ${formatTime(at)}` : `Split ${cutIds.length} items at ${formatTime(at)}`);
  }, [selectedEventIds, selectedEventId, bandRows, onUpdateShow, onSelectEvent, onToast]);

  const toggleBlade = useCallback(() => setBladeOn((on) => !on), []);

  // Draw virtualized waveform + beat grid + section tints for ONLY the visible viewport slice.
  // Prevents Chromium canvas max-width blanking at high zoom (up to 300px/s) and makes zooming 10x faster.
  const drawVisibleWaveform = useCallback(() => {
    const canvas = waveCanvasRef.current;
    const scrollEl = scrollRef.current;
    if (!canvas || !scrollEl) return;

    const dpr = window.devicePixelRatio || 1;
    const viewW = Math.max(300, Math.ceil(scrollEl.clientWidth || 900));
    const height = Math.max(56, waveformHeight - 1);
    const scrollLeft = scrollEl.scrollLeft || 0;
    const viewEnd = scrollLeft + viewW;

    if (canvas.width !== viewW * dpr || canvas.height !== height * dpr) {
      canvas.width = viewW * dpr;
      canvas.height = height * dpr;
      canvas.style.width = `${viewW}px`;
      canvas.style.height = `${height}px`;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, viewW, height);

    // Sections visible in viewport
    for (const sec of show.sections || []) {
      const x0 = sec.start * pxPerSec;
      const x1 = sec.end * pxPerSec;
      if (x1 < scrollLeft || x0 > viewEnd) continue;
      const drawX = Math.max(scrollLeft, x0) - scrollLeft;
      const drawW = Math.max(1, Math.min(viewEnd, x1) - Math.max(scrollLeft, x0));
      ctx.fillStyle = `${sec.color || '#38bdf8'}16`;
      ctx.fillRect(drawX, 0, drawW, height);
      if (x0 >= scrollLeft - 1 && x0 <= viewEnd + 1) {
        ctx.strokeStyle = `${sec.color || '#38bdf8'}55`;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x0 - scrollLeft + 0.5, 0);
        ctx.lineTo(x0 - scrollLeft + 0.5, height);
        ctx.stroke();
      }
    }

    // Beat / Bar grid visible in viewport
    if (tempo.length) {
      for (const { time, bar: isBar } of gridLines(tempo, scrollLeft / pxPerSec, Math.min(duration, viewEnd / pxPerSec))) {
        const x = time * pxPerSec - scrollLeft;
        if (!isBar && pxPerSec < 16) continue;
        ctx.strokeStyle = isBar ? 'rgba(148, 163, 184, 0.18)' : 'rgba(148, 163, 184, 0.06)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x + 0.5, 0);
        ctx.lineTo(x + 0.5, height);
        ctx.stroke();
      }
    }

    const midY = height / 2;
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.14)';
    ctx.beginPath();
    ctx.moveTo(0, midY + 0.5);
    ctx.lineTo(viewW, midY + 0.5);
    ctx.stroke();

    // Waveform peaks visible in viewport
    if (peaks && peaks.length > 0 && show.duration > 0) {
      const audioWidth = show.duration * pxPerSec;
      const barStep = 2;
      const startX = Math.floor(scrollLeft / barStep) * barStep;
      const endX = Math.min(audioWidth, viewEnd);
      if (endX > startX) {
        const grad = ctx.createLinearGradient(0, 8, 0, height - 8);
        grad.addColorStop(0, '#38bdf8');
        grad.addColorStop(0.5, '#818cf8');
        grad.addColorStop(1, '#38bdf8');
        ctx.fillStyle = grad;

        for (let worldX = startX; worldX < endX; worldX += barStep) {
          const idx = Math.min(peaks.length - 1, Math.floor((worldX / audioWidth) * peaks.length));
          const amp = peaks[idx] || 0;
          const barH = Math.max(2, amp * (height - 16));
          ctx.fillRect(worldX - scrollLeft, midY - barH / 2, 1.5, barH);
        }
      }
    }

    // Active loop range highlight
    if (loopRange && loopRange.end > loopRange.start) {
      const lx0 = loopRange.start * pxPerSec;
      const lx1 = loopRange.end * pxPerSec;
      if (lx1 >= scrollLeft && lx0 <= viewEnd) {
        const drawX = lx0 - scrollLeft;
        const lw = lx1 - lx0;
        ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
        ctx.fillRect(drawX, 0, lw, height);
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.75)';
        ctx.lineWidth = 1.5;
        ctx.strokeRect(drawX + 0.5, 0.5, Math.max(1, lw - 1), height - 1);
      }
    }

    // Detected Breakdown & Drop transient markers
    if (showTransientMarkers && transients.length > 0) {
      for (const tr of transients) {
        const worldX = tr.time * pxPerSec;
        if (worldX < scrollLeft - 6 || worldX > viewEnd + 6) continue;
        const x = worldX - scrollLeft;
        const isBreakdown = tr.kind === 'breakdown';
        ctx.save();
        ctx.strokeStyle = isBreakdown ? 'rgba(20, 184, 166, 0.85)' : 'rgba(244, 63, 94, 0.55)';
        ctx.lineWidth = isBreakdown ? 1.5 : 1;
        ctx.setLineDash(isBreakdown ? [4, 3] : [2, 3]);
        ctx.beginPath();
        ctx.moveTo(x + 0.5, 0);
        ctx.lineTo(x + 0.5, height);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = isBreakdown ? '#14b8a6' : '#f43f5e';
        ctx.beginPath();
        if (isBreakdown) {
          ctx.moveTo(x - 4, 0);
          ctx.lineTo(x + 4, 0);
          ctx.lineTo(x, 7);
        } else {
          ctx.moveTo(x - 3, height);
          ctx.lineTo(x + 3, height);
          ctx.lineTo(x, height - 6);
        }
        ctx.closePath();
        ctx.fill();
        ctx.restore();
      }
    }

    // Custom user timing markers
    for (const m of show.markers || []) {
      const worldX = m.time * pxPerSec;
      if (worldX < scrollLeft - 4 || worldX > viewEnd + 4) continue;
      const x = worldX - scrollLeft;
      ctx.save();
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.8)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, height);
      ctx.stroke();
      ctx.restore();
    }
  }, [
    peaks,
    pxPerSec,
    duration,
    show.duration,
    tempo,
    show.sections,
    show.markers,
    waveformHeight,
    transients,
    showTransientMarkers,
    loopRange,
  ]);

  useEffect(() => {
    waveDrawFnRef.current = drawVisibleWaveform;
    drawVisibleWaveform();
  }, [drawVisibleWaveform]);

  // Redraw virtualized waveform smoothly on horizontal scroll or viewport resize
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    let rafId: number | null = null;
    const scheduleDraw = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(() => {
        rafId = null;
        waveDrawFnRef.current?.(currentTimeRef.current);
      });
    };
    el.addEventListener('scroll', scheduleDraw, { passive: true });
    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(scheduleDraw);
      ro.observe(el);
    }
    return () => {
      el.removeEventListener('scroll', scheduleDraw);
      if (ro) ro.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, [show.audioPath]);

  // 60/144fps GPU-composited playhead tracking + smooth auto-follow (bypasses React reconciliation)
  useEffect(() => {
    const updatePlayheadDom = (t: number) => {
      currentTimeRef.current = t;
      const px = pxPerSecRef.current || 28;
      const playX = Math.max(0, t * px);
      if (playheadLineRef.current) {
        playheadLineRef.current.style.transform = `translate3d(${playX}px, 0, 0)`;
      }
      if (isPlaying && scrollRef.current) {
        const el = scrollRef.current;
        if (playX > el.scrollLeft + el.clientWidth - 90 || playX < el.scrollLeft) {
          el.scrollLeft = Math.max(0, playX - 120);
        }
      }
    };
    updatePlayheadDom(currentTimeRef.current);
    if (!subscribePlayhead) return undefined;
    return subscribePlayhead(updatePlayheadDom);
  }, [subscribePlayhead, isPlaying, pxPerSec]);

  // Sync playhead position whenever currentTime or pxPerSec changes while paused/seeking
  useEffect(() => {
    if (playheadLineRef.current) {
      playheadLineRef.current.style.transform = `translate3d(${Math.max(0, currentTime * pxPerSec)}px, 0, 0)`;
    }
  }, [currentTime, pxPerSec]);

  // Pro-DAW Wheel navigation:
  // - Ctrl + Wheel (or trackpad pinch) / Alt + Wheel: cursor-anchored smooth zoom (8–300 px/s)
  // - Shift + Wheel: smooth horizontal scroll
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        e.preventDefault();
        const oldPx = pxPerSecRef.current || 28;
        // Scale factor gently for both notched mouse wheels and fine trackpad pinch deltas
        const normDelta = Math.max(-120, Math.min(120, e.deltaY));
        const step = Math.pow(1.0022, -normDelta);
        const rawNext = oldPx * step;
        const nextPx =
          rawNext === oldPx
            ? oldPx + (e.deltaY < 0 ? 1 : -1)
            : rawNext;
        applyZoom(nextPx, e.clientX);
        return;
      }
      if (e.shiftKey && Math.abs(e.deltaY) > 0) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [show.audioPath, applyZoom]);

  // Middle-Mouse-Button (MMB) horizontal panning like Ableton / Premiere / Reaper
  const handleScrollAreaMouseDown = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 1) return;
    const el = scrollRef.current;
    if (!el) return;
    e.preventDefault();
    const startX = e.clientX;
    const startScrollLeft = el.scrollLeft;
    setIsPanning(true);
    document.body.style.cursor = 'grabbing';
    document.body.style.userSelect = 'none';

    const onMove = (me: MouseEvent) => {
      el.scrollLeft = Math.max(0, startScrollLeft - (me.clientX - startX));
    };
    const onUp = () => {
      setIsPanning(false);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, []);

  // Keyboard shortcuts: Undo/Redo, Copy/Paste, Delete, Space, C, S, E, M, B, L, X, [, ], Escape
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Alt') {
        e.preventDefault();
        return;
      }
      const targetEl = e.target as HTMLElement | null;
      const tag = targetEl?.tagName;
      const isTextInput =
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        targetEl?.isContentEditable ||
        (tag === 'INPUT' && !['checkbox', 'radio', 'button', 'range'].includes((targetEl as HTMLInputElement).type));
      if (isTextInput) return;

      const hasSelection = selectedEventIds.length > 0 || !!selectedEventId;

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        selectAllEvents();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        onUndo?.();
      } else if (
        (e.ctrlKey || e.metaKey) &&
        (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))
      ) {
        e.preventDefault();
        onRedo?.();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && hasSelection) {
        e.preventDefault();
        copySelectedEvent();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'v' && clipboardEvents.length > 0) {
        e.preventDefault();
        pasteClipboardEvent();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && hasSelection) {
        e.preventDefault();
        duplicateSelectedEvents();
      } else if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.toLowerCase() === 'c') {
        e.preventDefault();
        if (e.shiftKey) splitSelectedAtPlayhead();
        else if (!e.repeat) toggleBlade();
      } else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 's' && selectedEventId) {
        e.preventDefault();
        snapSelectedToPlayhead();
      } else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'e' && selectedEventId) {
        e.preventDefault();
        alignCueFinishToPlayhead();
      } else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        addTimingMarkerAtPlayhead();
      } else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        dropInstantBreakdownAt(currentTimeRef.current, 'breakdown');
      } else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'l') {
        e.preventDefault();
        toggleLoopActiveSection();
      } else if (!e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'x') {
        e.preventDefault();
        splitSectionAtPlayhead();
      } else if (!e.ctrlKey && !e.metaKey && e.key === '[') {
        e.preventDefault();
        jumpSection(-1);
      } else if (!e.ctrlKey && !e.metaKey && e.key === ']') {
        e.preventDefault();
        jumpSection(1);
      } else if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        applyZoom((pxPerSecRef.current || 28) * 1.25);
      } else if (e.key === '-') {
        e.preventDefault();
        applyZoom((pxPerSecRef.current || 28) / 1.25);
      } else if (e.key === '0' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        handleFitZoom();
      } else if (e.key === 'Home') {
        e.preventDefault();
        seekAndFollow(0);
      } else if (e.key === 'Escape' && bladeOn) {
        setBladeOn(false);
      } else if (e.key === 'Escape') {
        setSelectedEventIds([]);
        onSelectEvent(null);
        setSelectedSectionId(null);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (hasSelection) {
          nudgeSelectedEvent(e.shiftKey ? -0.1 : -0.025);
        } else {
          seekByBeats(e.shiftKey ? -4 : -1);
        }
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (hasSelection) {
          nudgeSelectedEvent(e.shiftKey ? 0.1 : 0.025);
        } else {
          seekByBeats(e.shiftKey ? 4 : 1);
        }
      } else if (e.key === 'Delete' || e.key === 'Backspace') {
        if (hasSelection) {
          e.preventDefault();
          deleteSelectedEvents();
        } else if (selectedSectionId && (showRef.current.sections || []).length > 1) {
          e.preventDefault();
          deleteSection(selectedSectionId);
        }
      } else if (e.key === ' ') {
        e.preventDefault();
        onPlayPause();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    selectedEventId,
    selectedEventIds,
    selectedSectionId,
    clipboardEvents,
    duration,
    selectAllEvents,
    duplicateSelectedEvents,
    copySelectedEvent,
    pasteClipboardEvent,
    deleteSelectedEvents,
    snapSelectedToPlayhead,
    splitSelectedAtPlayhead,
    toggleBlade,
    bladeOn,
    alignCueFinishToPlayhead,
    addTimingMarkerAtPlayhead,
    dropInstantBreakdownAt,
    toggleLoopActiveSection,
    jumpSection,
    seekAndFollow,
    seekByBeats,
    nudgeSelectedEvent,
    applyZoom,
    handleFitZoom,
    onUndo,
    onRedo,
    onUpdateShow,
    onSelectEvent,
    onPlayPause,
  ]);

  // Click-and-drag playhead scrubbing on Ruler & Waveform (like Ableton / Premiere / Logic)
  const startScrubTimeline = useCallback(
    (e: React.MouseEvent) => {
      if (e.button !== 0) return;
      const el = scrollRef.current;
      if (!el) return;
      const seekFromClientX = (clientX: number, scrubbing: boolean) => {
        const rect = el.getBoundingClientRect();
        const worldX = Math.max(0, el.scrollLeft + (clientX - rect.left));
        const t = Math.max(0, Math.min(duration, worldX / (pxPerSecRef.current || 28)));
        onSeek(t, { scrubbing });
      };
      seekFromClientX(e.clientX, true);

      let rafId: number | null = null;
      let latestClientX = e.clientX;
      document.body.style.cursor = 'ew-resize';
      document.body.style.userSelect = 'none';

      const onMove = (me: MouseEvent) => {
        latestClientX = me.clientX;
        if (rafId !== null) return;
        rafId = requestAnimationFrame(() => {
          rafId = null;
          seekFromClientX(latestClientX, true);
        });
      };

      const onUp = () => {
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
          rafId = null;
        }
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
        seekFromClientX(latestClientX, false);
      };

      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    },
    [duration, onSeek]
  );

  // Drop a color chip: it holds from `t` to the next change instead of adding a lone event
  const dropColorAt = (payload: Partial<TimelineEvent>, t: number, laneId: string) => {
    const chip = payload.colorIndex ?? 11;
    const result = placeColor(show.events || [], stateDuration, chip, t, laneId);
    if (result.already) {
      onToast?.(chip === 11 ? 'The color is already released here' : `${payload.label} is already on here`);
    } else {
      onUpdateShow({ ...show, tracks, events: result.events });
    }
    setSelectedEventIds(result.selectId ? [result.selectId] : []);
    onSelectEvent(result.selectId);
    setSelectedSectionId(null);
  };

  // Drag & Drop from Palette onto ANY Track Lane (supports single events & multi-track Metal Macros!)
  const handleLaneDrop = (e: React.DragEvent<HTMLDivElement>, laneId: string) => {
    e.preventDefault();
    setDragOverLane(null);
    const raw = e.dataTransfer.getData('application/x-kohada-event');
    if (!raw) return;
    try {
      const payload = JSON.parse(raw);
      const rect = e.currentTarget.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const t = snapTime(x / pxPerSec);

      if (payload.type === 'macro') {
        const expanded = expandMetalMacro(payload.macroId, t, {
          bpm: tempoAt(tempo, t)?.bpm ?? show.bpm,
          duration: show.duration,
          kohadaShow,
        });
        if (!expanded.length) return;
        onUpdateShow({
          ...show,
          tracks,
          events: [...(show.events || []), ...expanded].sort((a, b) => a.time - b.time),
        });
        const newIds = expanded.map((ev) => ev.id);
        setSelectedEventIds(newIds);
        onSelectEvent(newIds[0]);
        setSelectedSectionId(null);
        onToast?.(`Stamped "${payload.label}" (${expanded.length} events) at ${formatTime(t)}`);
        return;
      }

      if (payload.type === 'color') {
        dropColorAt(payload, t, laneId);
        return;
      }

      const newEvt: TimelineEvent = {
        ...payload,
        id: `evt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        lane: laneId, // Respect the exact track the user dropped onto!
        time: t,
      };
      onUpdateShow({
        ...show,
        tracks,
        events: [...(show.events || []), newEvt].sort((a, b) => a.time - b.time),
      });
      setSelectedEventIds([newEvt.id]);
      onSelectEvent(newEvt.id);
      setSelectedSectionId(null);
    } catch (err) {
      console.error('Drop parse failed', err);
    }
  };

  // Drag & Drop from Palette directly onto a Section header -> snaps to section start!
  const handleSectionDrop = (e: React.DragEvent<HTMLDivElement>, sec: SongSection) => {
    e.preventDefault();
    setDragOverSectionId(null);
    const raw = e.dataTransfer.getData('application/x-kohada-event');
    if (!raw) return;
    try {
      const payload = JSON.parse(raw);
      const t = Number((sec.start || 0).toFixed(3));

      if (payload.type === 'macro') {
        const expanded = expandMetalMacro(payload.macroId, t, {
          bpm: tempoAt(tempo, t)?.bpm ?? show.bpm,
          duration: show.duration,
          kohadaShow,
        });
        if (!expanded.length) return;
        onUpdateShow({
          ...show,
          tracks,
          events: [...(show.events || []), ...expanded].sort((a, b) => a.time - b.time),
        });
        const newIds = expanded.map((ev) => ev.id);
        setSelectedEventIds(newIds);
        onSelectEvent(newIds[0]);
        setSelectedSectionId(null);
        onToast?.(`Stamped "${payload.label}" onto "${sec.name}" (${expanded.length} events)`);
        return;
      }

      const targetLane = tracks.some((tr) => tr.id === payload.lane) ? payload.lane : tracks[0].id;
      if (payload.type === 'color') {
        dropColorAt(payload, t, targetLane);
        return;
      }
      const newEvt: TimelineEvent = {
        ...payload,
        id: `evt_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        lane: targetLane,
        time: t,
      };
      onUpdateShow({
        ...show,
        tracks,
        events: [...(show.events || []), newEvt].sort((a, b) => a.time - b.time),
      });
      setSelectedEventIds([newEvt.id]);
      onSelectEvent(newEvt.id);
      setSelectedSectionId(null);
    } catch (err) {
      console.error('Section drop parse failed', err);
    }
  };

  // Marquee drag selection across empty lane space (hold Shift/Ctrl to add to existing selection)
  const startMarqueeSelect = (e: React.MouseEvent) => {
    if (e.button !== 0 || !canvasWrapRef.current) return;
    const wrapRect = canvasWrapRef.current.getBoundingClientRect();
    const startX = e.clientX - wrapRect.left;
    const startY = e.clientY - wrapRect.top;
    const additive = e.shiftKey || e.ctrlKey || e.metaKey;
    const baseSelection = additive ? [...selectedEventIds] : [];
    let moved = false;

    const onMove = (me: MouseEvent) => {
      const curX = me.clientX - wrapRect.left;
      const curY = me.clientY - wrapRect.top;
      if (!moved && Math.abs(curX - startX) < 5 && Math.abs(curY - startY) < 5) return;
      moved = true;
      suppressNextLaneClickRef.current = true;
      const x0 = Math.min(startX, curX);
      const x1 = Math.max(startX, curX);
      const y0 = Math.min(startY, curY);
      const y1 = Math.max(startY, curY);
      setMarqueeBox({ x0, y0, x1, y1 });

      // Find all events intersecting marquee box using exact DAW sub-row coordinates
      const hitIds = [];
      for (const tr of tracks) {
        const laneEl = laneRefs.current[tr.id];
        if (!laneEl) continue;
        const lr = laneEl.getBoundingClientRect();
        const ly0 = lr.top - wrapRect.top;
        const ly1 = lr.bottom - wrapRect.top;
        if (ly1 < y0 || ly0 > y1) continue;

        const layout = laneLayoutsRef.current.get(tr.id);
        for (const item of layout?.items || []) {
          const ex0 = item.left;
          const ex1 = item.left + item.width;
          const ey0 = ly0 + item.top;
          const ey1 = ey0 + item.height;
          if (ex1 >= x0 && ex0 <= x1 && ey1 >= y0 && ey0 <= y1) {
            hitIds.push(item.ev.id);
          }
        }
      }
      const combined = additive ? Array.from(new Set([...baseSelection, ...hitIds])) : hitIds;
      setSelectedEventIds(combined);
      onSelectEvent(combined[0] || null);
      if (combined.length > 0) setSelectedSectionId(null);
    };

    const onUp = () => {
      setMarqueeBox(null);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (moved) {
        setTimeout(() => {
          suppressNextLaneClickRef.current = false;
        }, 0);
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Move existing event (or entire multi-selected group!) horizontally & vertically across tracks
  // Supports Ctrl/Cmd+Click toggle and Shift+Click range/multi-select
  const startMoveEvent = (e: React.MouseEvent, evt: TimelineEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();

    if (e.ctrlKey || e.metaKey) {
      suppressNextEventClickRef.current = true;
      setSelectedEventIds((prev) => {
        const base = prev.length ? prev : selectedEventId ? [selectedEventId] : [];
        const exists = base.includes(evt.id);
        const next = exists ? base.filter((id) => id !== evt.id) : [...base, evt.id];
        onSelectEvent(next[0] || null);
        return next;
      });
      setSelectedSectionId(null);
      return;
    }

    if (e.shiftKey) {
      suppressNextEventClickRef.current = true;
      const anchorId = selectedEventId || selectedEventIds[selectedEventIds.length - 1];
      const allEvents = showRef.current.events || [];
      const anchorEv = allEvents.find((x) => x.id === anchorId);
      if (anchorEv && anchorEv.lane === evt.lane) {
        // Range-select all events on the same track between anchor and clicked event
        const tMin = Math.min(anchorEv.time, evt.time);
        const tMax = Math.max(anchorEv.time, evt.time);
        const rangeIds = allEvents
          .filter((x) => x.lane === evt.lane && x.time >= tMin - 0.001 && x.time <= tMax + 0.001)
          .map((x) => x.id);
        const merged = Array.from(new Set([...selectedEventIds, ...rangeIds]));
        setSelectedEventIds(merged);
        onSelectEvent(merged[0] || evt.id);
      } else {
        setSelectedEventIds((prev) => {
          const base = prev.length ? prev : selectedEventId ? [selectedEventId] : [];
          const exists = base.includes(evt.id);
          const next = exists ? base.filter((id) => id !== evt.id) : [...base, evt.id];
          onSelectEvent(next[0] || null);
          return next;
        });
      }
      setSelectedSectionId(null);
      return;
    }

    const isGroupDrag = selectedEventIds.length > 1 && selectedEventIds.includes(evt.id);
    const activeIds = isGroupDrag ? selectedEventIds : [evt.id];
    if (!isGroupDrag) {
      setSelectedEventIds([evt.id]);
      onSelectEvent(evt.id);
    } else {
      // Preserve multi-selection when dragging a group
      suppressNextEventClickRef.current = true;
    }
    setSelectedSectionId(null);

    const startX = e.clientX;
    const startY = e.clientY;
    const origTime = evt.time;
    // Each frame is worked out from the events as they were here, so passing over a color cannot eat it.
    const origEvents = showRef.current.events || [];
    const activeIdSet = new Set(activeIds);
    const dragGrid = tempoStretches(origEvents.filter((ev) => !activeIdSet.has(ev.id)), show.bpm);
    let lastEvents: TimelineEvent[] | null = null;
    let lastTime = origTime;
    let lastPlace = '';
    // Snapping holds the item still for many mouse moves. Those need no redraw.
    const alreadyAt = (place: string) => {
      if (place === lastPlace) return true;
      lastPlace = place;
      return false;
    };

    // Pre-cache lane vertical bounds once on mousedown (eliminates layout thrashing during drag)
    const cachedLaneBounds = tracks
      .map((tr) => {
        const el = laneRefs.current[tr.id];
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { id: tr.id, top: r.top, bottom: r.bottom };
      })
      .filter((b): b is { id: string; top: number; bottom: number } => b !== null);

    let snapshotRecorded = false;
    let rafId: number | null = null;
    let latestEvent: MouseEvent | null = null;
    document.body.style.cursor = 'grabbing';
    document.body.style.userSelect = 'none';

    const applyMoveFrame = () => {
      rafId = null;
      const me = latestEvent;
      if (!me) return;
      const dx = me.clientX - startX;
      if (!snapshotRecorded) {
        // A click that wobbles is not a drag.
        if (Math.abs(dx) <= 2 && Math.abs(me.clientY - startY) <= 4) return;
        onRecordUndoSnapshot?.(showRef.current);
        snapshotRecorded = true;
      }
      const rawTime = origTime + dx / pxPerSec;
      const snappedAnchor = me.altKey
        ? Math.max(0, Math.min(duration, Number(rawTime.toFixed(3))))
        : snapTime(rawTime, true, dragGrid);
      const dt = snappedAnchor - origTime;
      if (isGroupDrag && alreadyAt(`${snappedAnchor}`)) return;

      const place = (lane?: string) => {
        lastEvents = moveEvents(origEvents, activeIdSet, dt, stateDuration, lane);
        // It may have stopped before the mouse did, at a RELEASE ALL for one.
        lastTime = lastEvents.find((item) => item.id === evt.id)?.time ?? snappedAnchor;
        setDragIndicator({ x: lastTime * pxPerSec, label: formatTime(lastTime) });
        onUpdateShow({ ...showRef.current, events: lastEvents }, { recordHistory: false, from: origEvents });
      };
      if (isGroupDrag) return place();

      // Single event: also allow vertical drag across tracks using cached bounds
      let targetLane = evt.lane;
      for (const lb of cachedLaneBounds) {
        if (me.clientY >= lb.top && me.clientY <= lb.bottom) {
          targetLane = lb.id;
          break;
        }
      }

      if (alreadyAt(`${snappedAnchor}|${targetLane}`)) return;

      place(targetLane === evt.lane ? undefined : targetLane);
    };

    const onMove = (me: MouseEvent) => {
      latestEvent = me;
      if (rafId === null) {
        rafId = requestAnimationFrame(applyMoveFrame);
      }
    };

    const onUp = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        applyMoveFrame();
      }
      // Dropped against the same color, the two become one: select what it became part of.
      if (evt.type === 'color' && lastEvents && !lastEvents.some((item) => item.id === evt.id)) {
        const joined = colorEventAt(lastEvents, stateDuration, Math.max(0, lastTime));
        const present = new Set(lastEvents.map((item) => item.id));
        setSelectedEventIds([...new Set([...(joined ? [joined] : []), ...activeIds.filter((id) => present.has(id))])]);
        onSelectEvent(joined);
      }
      setDragIndicator(null);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Roll/trim the left or right edge of a continuous Main Cue (like a video editor cut boundary)
  const startResizeCueEdge = (e: React.MouseEvent, evt: TimelineEvent, side: 'left' | 'right') => {
    e.stopPropagation();
    const origEvents = showRef.current.events || [];
    const cueList = origEvents
      .filter((item) => item.type === 'cue' && (item.lane === 'cues' || !item.lane))
      .sort((a, b) => a.time - b.time);
    const idx = cueList.findIndex((c) => c.id === evt.id);
    if (idx < 0) return;

    let targetId = evt.id;
    let origTime = evt.time;
    let minT = 0;
    let maxT = Math.max(0.25, duration - 0.25);

    if (side === 'left') {
      minT = idx > 0 ? cueList[idx - 1].time + 0.25 : 0;
      maxT = idx + 1 < cueList.length ? cueList[idx + 1].time - 0.25 : Math.max(0.25, duration - 0.25);
    } else {
      if (idx + 1 >= cueList.length) return;
      const nextCue = cueList[idx + 1];
      targetId = nextCue.id;
      origTime = nextCue.time;
      minT = evt.time + 0.25;
      maxT = idx + 2 < cueList.length ? cueList[idx + 2].time - 0.25 : Math.max(minT, duration - 0.25);
    }

    const startX = e.clientX;
    onRecordUndoSnapshot?.(showRef.current);
    let rafId: number | null = null;
    let latestEvent: MouseEvent | null = null;
    document.body.style.cursor = 'ew-resize';
    document.body.style.userSelect = 'none';

    const applyFrame = () => {
      rafId = null;
      const me = latestEvent;
      if (!me) return;
      const dx = me.clientX - startX;
      const rawTime = origTime + dx / pxPerSec;
      const candidate = me.altKey ? rawTime : snapTime(rawTime);
      const nextTime = Math.max(minT, Math.min(maxT, Number(candidate.toFixed(3))));
      setDragIndicator({ x: nextTime * pxPerSec, label: formatTime(nextTime) });
      onUpdateShow(
        {
          ...showRef.current,
          events: origEvents.map((item) =>
            item.id === targetId ? { ...item, time: nextTime } : item
          ),
        },
        { recordHistory: false, from: origEvents }
      );
    };

    const onMove = (me: MouseEvent) => {
      latestEvent = me;
      if (rafId === null) rafId = requestAnimationFrame(applyFrame);
    };

    const onUp = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        applyFrame();
      }
      setDragIndicator(null);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Drag an edge of a state band. A color ends or starts there and what it leaves is released; the
  // other settings have no gaps, so their right edge moves the next change, as on Main Cues.
  const startResizeBand = (e: React.MouseEvent, segment: BandSegment, side: 'start' | 'end') => {
    if (e.button !== 0 || !segment.source) return;
    e.stopPropagation();
    e.preventDefault();
    const { source, prop } = segment;
    const isColor = prop === 'color';
    const target = segment.endedBy;
    if (!isColor && !target) return;
    const origEvents = showRef.current.events || [];
    const origTime = side === 'start' ? segment.start : segment.end;
    const segments = bandRows.segments.get(prop) || [];
    const following = segments.find((seg) => seg.source === target);
    const maxT = (following?.end ?? stateDuration) - MIN_COLOR_SEC;
    const movingId = side === 'start' ? source.id : target?.id;
    const dragGrid = tempoStretches(origEvents.filter((ev) => ev.id !== movingId), show.bpm);
    setSelectedEventIds([source.id]);
    onSelectEvent(source.id);
    setSelectedSectionId(null);

    const startX = e.clientX;
    let started = false;
    let lastT = -1;
    let rafId: number | null = null;
    let latestEvent: MouseEvent | null = null;
    document.body.style.cursor = 'ew-resize';
    document.body.style.userSelect = 'none';

    const applyFrame = () => {
      rafId = null;
      const me = latestEvent;
      if (!me) return;
      const dx = me.clientX - startX;
      if (!started) {
        if (Math.abs(dx) <= 2) return;
        onRecordUndoSnapshot?.(showRef.current);
        started = true;
      }
      const raw = origTime + dx / pxPerSec;
      const t = me.altKey ? Math.max(0, Math.min(duration, raw)) : snapTime(raw, true, dragGrid);
      if (t === lastT) return;
      lastT = t;
      let next: TimelineEvent[];
      let at = t;
      if (isColor) {
        next = resizeColorSpan(origEvents, stateDuration, source.id, side, t);
        const now = colorSpans(next, stateDuration).find((span) => span.startId === source.id);
        if (now) at = side === 'start' ? now.start : now.end;
      } else {
        at = Number(Math.max(segment.start + MIN_COLOR_SEC, Math.min(maxT, t)).toFixed(3));
        next = moveEvents(origEvents, new Set([(target as TimelineEvent).id]), at - origTime, stateDuration);
        at = next.find((item) => item.id === target?.id)?.time ?? at;
      }
      setDragIndicator({ x: at * pxPerSec, label: formatTime(at) });
      onUpdateShow({ ...showRef.current, events: next }, { recordHistory: false, from: origEvents });
    };

    const onMove = (me: MouseEvent) => {
      latestEvent = me;
      if (rafId === null) rafId = requestAnimationFrame(applyFrame);
    };

    const onUp = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        applyFrame();
      }
      setDragIndicator(null);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Resize event duration (for holdable HITs / STROBE)
  const startResizeEvent = (e: React.MouseEvent, evt: TimelineEvent) => {
    e.stopPropagation();
    const startX = e.clientX;
    const origDur = evt.duration || 1.0;
    onRecordUndoSnapshot?.(showRef.current);
    let rafId: number | null = null;
    let latestEvent: MouseEvent | null = null;
    document.body.style.cursor = 'ew-resize';
    document.body.style.userSelect = 'none';

    const applyFrame = () => {
      rafId = null;
      const me = latestEvent;
      if (!me) return;
      const dx = me.clientX - startX;
      const nextDur = Math.max(0.2, Number((origDur + dx / pxPerSec).toFixed(2)));
      setDragIndicator({ x: (evt.time + nextDur) * pxPerSec, label: `${nextDur.toFixed(2)}s` });
      onUpdateShow(
        {
          ...showRef.current,
          events: (showRef.current.events || []).map((item) =>
            item.id === evt.id ? { ...item, duration: nextDur } : item
          ),
        },
        { recordHistory: false }
      );
    };

    const onMove = (me: MouseEvent) => {
      latestEvent = me;
      if (rafId === null) rafId = requestAnimationFrame(applyFrame);
    };

    const onUp = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        applyFrame();
      }
      setDragIndicator(null);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Custom track management
  const addNewTrack = () => {
    const idx = tracks.length;
    const newTrack = {
      id: `track_${Date.now()}`,
      title: `Track ${idx + 1}`,
      sub: 'Custom lane',
      accent: TRACK_COLORS[idx % TRACK_COLORS.length],
    };
    onUpdateShow({ ...show, tracks: [...tracks, newTrack] });
    setEditingTrackId(newTrack.id);
    setEditingTrackName(newTrack.title);
  };

  const commitRenameTrack = (trackId: string) => {
    const clean = editingTrackName.trim();
    if (clean) {
      onUpdateShow({
        ...show,
        tracks: tracks.map((t) => (t.id === trackId ? { ...t, title: clean } : t)),
      });
    }
    setEditingTrackId(null);
  };

  const deleteTrack = (trackId: string) => {
    if (tracks.length <= 1) return;
    const remaining = tracks.filter((t) => t.id !== trackId);
    const fallbackLane = remaining[0].id;
    onUpdateShow({
      ...show,
      tracks: remaining,
      events: (show.events || []).map((ev) => (ev.lane === trackId ? { ...ev, lane: fallbackLane } : ev)),
    });
  };

  // Resize boundary between section[idx] and section[idx+1] (optionally rippling events!)
  const startResizeSection = (e: React.MouseEvent, idx: number) => {
    e.stopPropagation();
    const sections = showRef.current.sections || [];
    if (idx < 0 || idx >= sections.length - 1) return;
    const startX = e.clientX;
    const origBoundary = sections[idx].end;
    const minT = sections[idx].start + 0.5;
    const maxT = sections[idx + 1].end - 0.5;
    const origEvents = [...(showRef.current.events || [])];
    // With ripple on, everything from the boundary on moves with it, BPM events included.
    const dragGrid = tempoStretches(
      rippleSections ? origEvents.filter((ev) => ev.time < origBoundary - 0.12) : origEvents,
      show.bpm
    );
    onRecordUndoSnapshot?.(showRef.current);

    document.body.style.cursor = 'ew-resize';
    document.body.style.userSelect = 'none';

    const onMove = (me: MouseEvent) => {
      const dx = me.clientX - startX;
      const nextT = Math.max(minT, Math.min(maxT, snapTime(origBoundary + dx / pxPerSec, true, dragGrid)));
      const delta = nextT - origBoundary;
      const latest = showRef.current.sections || [];
      const updated = latest.map((s, i) => {
        if (i === idx) return { ...s, end: nextT };
        if (i === idx + 1) return { ...s, start: nextT };
        return s;
      });
      const updatedEvents = rippleSections
        ? origEvents
            .map((ev) =>
              ev.time >= origBoundary - 0.12
                ? { ...ev, time: Math.max(0, Math.min(duration, Number((ev.time + delta).toFixed(3)))) }
                : ev
            )
            .sort((a, b) => a.time - b.time)
        : showRef.current.events;
      onUpdateShow(
        { ...showRef.current, sections: updated, events: updatedEvents },
        { recordHistory: false, from: rippleSections ? origEvents : undefined }
      );
    };

    const onUp = () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const splitSectionAtPlayhead = () => {
    const t = snapTime(currentTime, false);
    const sections = show.sections || [];
    const idx = sections.findIndex((s) => t > s.start + 1 && t < s.end - 1);
    if (idx === -1) return;
    const target = sections[idx];
    const left = { ...target, end: t };
    const right = enrichSectionMetadata({
      id: `sec_${Date.now()}`,
      name: 'New Section',
      role: 'heavy-verse',
      start: t,
      end: target.end,
      color: '#818cf8',
    });
    const next = [...sections.slice(0, idx), left, right, ...sections.slice(idx + 1)];
    onUpdateShow({ ...show, sections: next });
    setSelectedSectionId(right.id);
    onSelectEvent(null);
  };

  const deleteSection = (secId: string) => {
    const sections = show.sections || [];
    if (sections.length <= 1) return;
    const idx = sections.findIndex((s) => s.id === secId);
    if (idx === -1) return;
    const next = [...sections];
    if (idx === 0) {
      next[1] = { ...next[1], start: 0 };
    } else {
      next[idx - 1] = { ...next[idx - 1], end: next[idx].end };
    }
    next.splice(idx, 1);
    onUpdateShow({ ...show, sections: next });
    setSelectedSectionId(null);
  };

  const handleApplyPastedSections = async () => {
    try {
      setSectionError('');
      // If the user pasted a full Show Plan JSON containing events, import the full plan automatically
      const trimmed = pasteText.trim();
      if (trimmed.startsWith('{')) {
        try {
          const parsedObj = JSON.parse(trimmed);
          if (Array.isArray(parsedObj.events) && parsedObj.events.length > 0 && onApplyShowPlan) {
            const plan = parseShowPlan(parsedObj, {
              kohadaShow,
              fallbackDuration: show.duration || 0,
            });
            await onApplyShowPlan(plan, { mode: 'replace' });
            setShowSectionModal(false);
            setPasteText('');
            return;
          }
        } catch {
          // Fall through to section parser error reporting
        }
      }
      const { bpm, sections } = parseExternalSections(pasteText, show.duration || 0);
      onUpdateShow({
        ...show,
        ...(bpm ? { bpm } : {}),
        sections,
      });
      setShowSectionModal(false);
      setPasteText('');
    } catch (err: unknown) {
      setSectionError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleBrowseSectionsFile = async () => {
    try {
      setSectionError('');
      const picked = await window.kohadaAPI?.openSectionsDialog();
      if (!picked) return;
      const trimmed = (picked.content || '').trim();
      if (trimmed.startsWith('{')) {
        try {
          const parsedObj = JSON.parse(trimmed);
          if (Array.isArray(parsedObj.events) && parsedObj.events.length > 0 && onApplyShowPlan) {
            const plan = parseShowPlan(parsedObj, {
              kohadaShow,
              fallbackDuration: show.duration || 0,
            });
            await onApplyShowPlan(plan, { mode: 'replace' });
            setShowSectionModal(false);
            setPasteText('');
            return;
          }
        } catch {
          // Fall through to section parser
        }
      }
      const { bpm, sections } = parseExternalSections(picked.content, show.duration || 0);
      onUpdateShow({
        ...show,
        ...(bpm ? { bpm } : {}),
        sections,
      });
      setShowSectionModal(false);
      setPasteText('');
    } catch (err: unknown) {
      setSectionError(err instanceof Error ? err.message : String(err));
    }
  };

  const planPreview = useMemo(() => {
    const trimmed = planPasteText.trim();
    if (!trimmed) return null;
    try {
      const plan = parseShowPlan(trimmed, {
        kohadaShow,
        fallbackDuration: show.duration || 0,
      });
      return { ok: true as const, plan };
    } catch (err: unknown) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
    }
  }, [planPasteText, kohadaShow, show.duration]);

  const handleApplyPastedPlan = async () => {
    try {
      setPlanError('');
      const plan = parseShowPlan(planPasteText, {
        kohadaShow,
        fallbackDuration: show.duration || 0,
      });
      await onApplyShowPlan?.(plan, { mode: planImportMode });
      setShowPlanModal(false);
      setPlanPasteText('');
    } catch (err: unknown) {
      setPlanError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleBrowsePlanFile = async () => {
    try {
      setPlanError('');
      const picked = await window.kohadaAPI?.openShowPlanDialog();
      if (!picked) return;
      const plan = parseShowPlan(picked.content, {
        kohadaShow,
        fallbackDuration: show.duration || 0,
      });
      await onApplyShowPlan?.(plan, { mode: planImportMode });
      setShowPlanModal(false);
      setPlanPasteText('');
    } catch (err: unknown) {
      setPlanError(err instanceof Error ? err.message : String(err));
    }
  };

  const planSections = useDetected && plannerAnalysis ? plannerAnalysis.sections : show.sections;
  const planBpm = useDetected && plannerAnalysis ? plannerAnalysis.bpm : show.bpm;
  const preview = useMemo(() => {
    if (!showFoundationModal || !planSections?.length || !kohadaShow?.pages?.length) return null;
    return generateMetalShowPlan({
      show: { ...storedShow, sections: planSections, bpm: planBpm },
      kohadaShow,
      themeId: plannerThemeId,
      intensity: plannerIntensity,
      layers: plannerLayers,
      replaceSelectedLayers: plannerReplace,
      seed: plannerSeed,
      music: plannerAnalysis?.music,
      transients: plannerAnalysis?.transients,
    });
  }, [showFoundationModal, storedShow, kohadaShow, plannerThemeId, plannerIntensity, plannerLayers, plannerReplace,
    plannerSeed, plannerAnalysis, planSections, planBpm]);
  const foundationPreview = preview?.summary;

  const selectedEvent = (show.events || []).find((e) => e.id === selectedEventId) || null;
  const rawSelectedSection = (show.sections || []).find((s) => s.id === selectedSectionId) || null;
  const selectedSection = rawSelectedSection ? enrichSectionMetadata(rawSelectedSection) : null;

  const selectedColorSpan =
    selectedEvent?.type === 'color'
      ? colorSpans(show.events || [], stateDuration).find(
          (span) => span.startId === selectedEvent.id || span.endId === selectedEvent.id
        ) || null
      : null;

  const commitColorEdge = (startId: string, side: 'start' | 'end', t: number) =>
    onUpdateShow({
      ...show,
      events: resizeColorSpan(show.events || [], stateDuration, startId, side, t),
    });

  // Strip click: select the event behind a value and bring it into view, playhead untouched
  const showEvent = (ev: TimelineEvent) => {
    setSelectedEventIds([ev.id]);
    onSelectEvent(ev.id);
    setSelectedSectionId(null);
    scrollPlayheadIntoView(ev.time);
    const lane = laneRefs.current[ev.lane && laneRefs.current[ev.lane] ? ev.lane : tracks[0].id];
    const outer = lane?.closest('.timeline-outer-scroll');
    if (!lane || !outer) return;
    const laneBox = lane.getBoundingClientRect();
    const view = outer.getBoundingClientRect();
    if (laneBox.bottom > view.bottom) outer.scrollTop += laneBox.bottom - view.bottom;
    if (laneBox.top < view.top) outer.scrollTop -= view.top - laneBox.top;
  };

  const updateSelectedSection = (patch: Partial<SongSection>) => {
    if (!selectedSection) return;
    onUpdateShow({
      ...show,
      sections: (show.sections || []).map((s) =>
        s.id === selectedSection.id ? enrichSectionMetadata({ ...s, ...patch }) : s
      ),
    });
  };

  const lookupEventSprite = (ev: TimelineEvent) => {
    if (!kohadaShow?.pages) return null;
    const p = kohadaShow.pages[ev.page ?? 0];
    if (!p) return null;
    if (ev.type === 'cue') return p.cues?.[ev.slot ?? 0]?.sprite || null;
    if (ev.type === 'hit') return p.hits?.[ev.hitIndex ?? 0]?.sprite || null;
    return null;
  };

  const selectOnClick = (e: React.MouseEvent, ev: TimelineEvent) => {
    e.stopPropagation();
    if (suppressNextEventClickRef.current) {
      suppressNextEventClickRef.current = false;
      return;
    }
    if (!e.shiftKey && !e.ctrlKey && !e.metaKey) {
      setSelectedEventIds([ev.id]);
      onSelectEvent(ev.id);
      setSelectedSectionId(null);
    }
  };

  const isColorStretch = (item: LaneLayoutItem) => item.shape === 'off' && item.segment?.prop === 'color';
  // Dropping a chip of the same kind near the start of a band swaps its value. Anywhere else the
  // drop goes to the lane, which adds the item where it was dropped.
  const dropSwaps = (e: React.DragEvent<HTMLDivElement>, item: LaneLayoutItem) =>
    item.shape === 'band' &&
    e.dataTransfer.types.includes(`application/x-kohada-type-${item.ev.type}`) &&
    e.clientX - e.currentTarget.getBoundingClientRect().left <= swapZonePx(item.width);

  const bandActionsRef = useRef<BandActions>(null!);
  bandActionsRef.current = {
    mouseDown: (e, item) => {
      if (!isColorStretch(item)) return startMoveEvent(e, item.ev);
      // A released stretch is empty lane: dragging on it draws a selection box.
      e.stopPropagation();
      startMarqueeSelect(e);
    },
    click: (e, item) => {
      if (isColorStretch(item) && suppressNextLaneClickRef.current) {
        suppressNextLaneClickRef.current = false;
        e.stopPropagation();
        return;
      }
      selectOnClick(e, item.ev);
    },
    doubleClick: (e, item) => {
      e.stopPropagation();
      midiEngine.triggerEvent(item.ev);
    },
    dragOver: (e, item) => {
      if (!dropSwaps(e, item)) {
        if (swapHoverEventId === item.ev.id) setSwapHoverEventId(null);
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      setSwapHoverEventId(item.ev.id);
      setDragOverLane(null);
    },
    dragLeave: (item) => {
      if (swapHoverEventId === item.ev.id) setSwapHoverEventId(null);
    },
    drop: (e, item) => {
      setSwapHoverEventId(null);
      const raw = dropSwaps(e, item) ? e.dataTransfer.getData('application/x-kohada-event') : '';
      if (!raw) return;
      e.preventDefault();
      e.stopPropagation();
      setDragOverLane(null);
      try {
        swapEventInPlace(item.ev, JSON.parse(raw));
      } catch (err) {
        console.error('Drop parse failed', err);
      }
    },
    startEdge: startResizeBand,
  };

  const renderStateItem = (item: LaneLayoutItem) => {
    const { ev, segment } = item;
    return (
      <BandItem
        key={ev.id}
        item={item}
        pxPerSec={pxPerSec}
        selected={selectedEventId === ev.id || selectedEventIds.includes(ev.id)}
        isSwapTarget={swapHoverEventId === ev.id}
        canDragEdges={
          item.shape === 'band' &&
          (segment?.prop === 'color' || (!!segment?.endedBy && bandPropOf(segment.endedBy) === segment.prop))
        }
        hint="Drag to move · Shift+Click to multi-select · Double-click to audition"
        actions={bandActionsRef}
      />
    );
  };

  /** What the blade is over: the lane row, the snapped time, and why it cannot cut there (if it cannot). */
  const bladeTarget = (e: React.MouseEvent) => {
    for (const track of tracks) {
      const box = laneRefs.current[track.id]?.getBoundingClientRect();
      if (!box || e.clientY < box.top || e.clientY >= box.bottom || e.clientX < box.left) continue;
      const x = e.clientX - box.left;
      const y = e.clientY - box.top;
      const layout = laneLayouts.get(track.id);
      const row = layout?.subRows.find((sr) => y >= sr.top - 2 && y < sr.top + sr.height + 2);
      if (!row) return null;
      const inRow = (item: { top: number; left: number; width: number }) =>
        item.top === row.top && x >= item.left && x < item.left + item.width + 1;
      const item = layout?.items.find((it) => it.shape === 'band' && inRow(it));
      const t = e.altKey ? Number(Math.max(0, Math.min(duration, x / pxPerSec)).toFixed(3)) : snapTime(x / pxPerSec);
      const segment = item?.segment;
      let problem = '';
      if (!item || !segment) {
        const behind = layout?.backdrops.find(inRow);
        if (behind?.ghost) problem = 'This value is set on another track. Cut it there';
        else if (behind) problem = 'Nothing is held here, so there is nothing to cut';
        else problem = 'Only held values can be cut: color, speed, BPM, master, mutes and BLACKOUT / WHITE';
      } else if (!canCut(segment, t)) {
        problem = e.altKey
          ? 'Too close to the edge to cut here'
          : 'The snap point is too close to the edge. Hold Alt to cut exactly where you point';
      }
      return { box, row, item, segment, t, problem };
    }
    return null;
  };

  const moveBlade = (e: React.MouseEvent) => {
    const line = bladeLineRef.current;
    const wrap = canvasWrapRef.current;
    if (!line || !wrap) return;
    const target = bladeTarget(e);
    line.hidden = !target;
    wrap.classList.toggle('no-cut', !!target?.problem);
    if (!target) return;
    const { box, row, t, problem } = target;
    const origin = wrap.getBoundingClientRect();
    line.classList.toggle('is-off', !!problem);
    line.style.transform = `translate3d(${t * pxPerSec}px, ${box.top - origin.top + row.top - 4}px, 0)`;
    line.style.height = `${row.height + 8}px`;
    (line.firstElementChild as HTMLElement).textContent = formatTime(t);
  };

  const cutAtMouse = (e: React.MouseEvent) => {
    const target = bladeTarget(e);
    if (!target) return;
    const { item, segment, t, problem } = target;
    const result = !problem && item && segment ? cutSpan(show.events || [], item.ev, segment, t) : null;
    if (!result) {
      onToast?.(problem);
      return;
    }
    onUpdateShow({ ...show, events: result.events });
    onToast?.(`Cut "${item?.ev.label}" at ${formatTime(t)}`);
  };

  /** In blade mode the lanes only cut: no selecting, dragging or auditioning. */
  const inLane = (e: React.SyntheticEvent) => bladeOn && !!(e.target as HTMLElement).closest('.daw-lane');
  const swallowInLane = (e: React.SyntheticEvent) => {
    if (inLane(e)) e.stopPropagation();
  };
  const bladeHandlers = bladeOn
    ? {
        onMouseMove: moveBlade,
        onMouseLeave: () => {
          if (bladeLineRef.current) bladeLineRef.current.hidden = true;
        },
        onMouseDownCapture: (e: React.MouseEvent) => {
          if (e.button !== 0 || !inLane(e)) return;
          e.preventDefault();
          e.stopPropagation();
          cutAtMouse(e);
        },
        onClickCapture: swallowInLane,
        onDoubleClickCapture: swallowInLane,
      }
    : undefined;

  // The cut a selected part can be rejoined at: the one it starts with, or else the one it ends with
  const selectedSegment = selectedEvent ? bandRows.bySource.get(selectedEvent.id) : undefined;
  const joinCut = selectedEvent?.cut ? selectedEvent : selectedSegment?.endedBy?.cut ? selectedSegment.endedBy : null;
  const rejoinSelected = () => {
    if (!joinCut || !selectedEvent) return;
    const into = selectedEvent.cut
      ? bandRows.segments.get(bandPropOf(selectedEvent) as BandProp)?.find((seg) => seg.endedBy === selectedEvent)?.source
      : selectedEvent;
    onUpdateShow({ ...show, events: removeCut(show.events || [], joinCut.id) });
    setSelectedEventIds(into ? [into.id] : []);
    onSelectEvent(into?.id ?? null);
    onToast?.(`Rejoined "${selectedEvent.label}"`);
  };

  const activeStageCueMeta = liveStageState?.activeCue
    ? kohadaShow?.pages?.[liveStageState.activeCue.page ?? 0]?.cues?.[liveStageState.activeCue.slot ?? 0]
    : null;

  const previewTarget = hoverPreview
    ? {
        mode: 'PALETTE PREVIEW',
        label: hoverPreview.label,
        sub: `${hoverPreview.category} · P${(hoverPreview.page ?? 0) + 1}`,
        behaviorSummary: hoverPreview.behaviorSummary || '',
        playMode: hoverPreview.playMode || null,
        sprite: hoverPreview.sprite,
        colorTint: null,
        masterPct: 100,
        blackout: false,
        whiteHouse: false,
        strobe: false,
      }
    : {
        mode: isPlaying ? 'LIVE STAGE' : 'STAGE AT PLAYHEAD',
        label: liveStageState?.activeHit?.label || liveStageState?.activeCue?.label || 'Stage Idle',
        sub: liveStageState?.activeHit
          ? 'HOLDING HIT PAD'
          : liveStageState?.activeCue
          ? `P${(liveStageState.activeCue.page ?? 0) + 1} · Cue #${(liveStageState.activeCue.slot ?? 0) + 1}`
          : 'Drop a cue onto any track',
        behaviorSummary: liveStageState?.activeHit
          ? 'Momentary HIT overlay (active while held)'
          : activeStageCueMeta?.behaviorSummary || '',
        playMode: activeStageCueMeta?.playMode || null,
        sprite: liveStageState?.activeSprite || null,
        colorTint: liveStageState?.colorTint || null,
        masterPct: liveStageState?.masterPct ?? 100,
        blackout: !!liveStageState?.blackout,
        whiteHouse: !!liveStageState?.whiteHouse,
        strobe: !!liveStageState?.strobe,
      };

  if (!show.audioPath) {
    return (
      <div className="editor-main">
        <div className="empty-stage">
          <SpotlightCard className="empty-card rb-animated-enter">
            <div
              style={{
                width: 48,
                height: 48,
                borderRadius: 10,
                background: 'var(--bg-2)',
                border: '1px solid var(--border-hi)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: 'var(--accent)',
              }}
            >
              <Music size={24} />
            </div>
            <h2 style={{ fontSize: 17, fontWeight: 700, color: 'var(--text-0)' }}>
              <ShinyText text="Add a Song to Start Building Your Show" speed={5} />
            </h2>
            <p style={{ color: 'var(--text-1)', lineHeight: 1.5, fontSize: 12.5 }}>
              Drag &amp; drop any <strong>MP3, WAV, OGG, or FLAC</strong> file anywhere onto this
              window, or pick a file below. Kohada Show Studio auto-detects BPM and song sections.
            </p>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
              <button className="btn btn-primary" style={{ padding: '8px 16px', fontSize: 12.5 }} onClick={onImportAudio}>
                <Plus size={14} />
                Add Song Audio
              </button>
              <button
                className="btn"
                style={{ padding: '8px 16px', fontSize: 12.5 }}
                onClick={onImportShowPlan}
              >
                <FileJson size={14} />
                Import Song Plan (.kplan.json)
              </button>
            </div>

            {recentShows.length > 0 && onOpenRecentShow && (
              <div
                style={{
                  width: '100%',
                  marginTop: 10,
                  paddingTop: 12,
                  borderTop: '1px solid var(--border)',
                  textAlign: 'left',
                }}
              >
                <div
                  style={{
                    fontSize: 10.5,
                    fontWeight: 700,
                    letterSpacing: '0.06em',
                    color: 'var(--text-2)',
                    marginBottom: 6,
                    textTransform: 'uppercase',
                  }}
                >
                  Recent Shows
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {recentShows.map((rs) => {
                    const songCount = (rs.items || []).filter((i) => i.kind === 'song').length || (rs.audioPath ? 1 : 0);
                    return (
                      <button
                        key={rs.id}
                        type="button"
                        className="btn"
                        style={{
                          width: '100%',
                          justifyContent: 'space-between',
                          padding: '6px 10px',
                          fontSize: 12,
                          background: 'rgba(15, 23, 42, 0.55)',
                        }}
                        onClick={() => onOpenRecentShow(rs)}
                      >
                        <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {rs.title || 'Untitled Show'}
                        </span>
                        <span style={{ fontSize: 11, color: 'var(--text-2)', flexShrink: 0 }}>
                          {songCount} {songCount === 1 ? 'song' : 'songs'} · {rs.bpm || 128} BPM
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </SpotlightCard>
        </div>
      </div>
    );
  }

  const tickStepSec =
    pxPerSec >= 180 ? 0.5 : pxPerSec >= 90 ? 1 : pxPerSec >= 40 ? 2 : pxPerSec >= 18 ? 5 : 10;
  const ticks = [];
  for (let t = 0; t <= duration; t = Number((t + tickStepSec).toFixed(3))) {
    ticks.push(t);
  }

  // Fallback mapping for events whose lane id isn't in tracks
  const trackIds = new Set(tracks.map((t) => t.id));

  return (
    <div className="editor-main">
      {/* Single-Row Native Desktop DAW Transport Bar */}
      <div className="native-transport-bar">
        <div className="transport-group">
          <div className="daw-cluster">
            <button className="daw-led-btn" style={{ padding: '0 6px' }} onClick={() => seekAndFollow(0)} title="Rewind to Start (Home)">
              <SkipBack size={12} />
            </button>
            <button
              className={`daw-led-btn ${isPlaying ? 'playing' : ''}`}
              style={{ minWidth: 56 }}
              onClick={onPlayPause}
              title="Play / Pause (Space)"
            >
              {isPlaying ? <Pause size={12} /> : <Play size={12} style={{ transform: 'translateX(1px)' }} />}
              {isPlaying ? 'PAUSE' : 'PLAY'}
            </button>
            <button className="daw-led-btn" style={{ padding: '0 6px' }} onClick={onStop} title="Stop & Release Holds">
              <Square size={11} />
            </button>
            <button
              className={`daw-led-btn ${loopRange ? 'loop-on' : ''}`}
              style={{ padding: '0 6px' }}
              onClick={toggleLoopActiveSection}
              title={loopRange ? `Looping "${loopRange.label}" (L)` : 'Loop Section (L)'}
            >
              <Repeat size={12} />
            </button>
          </div>

          <div className="daw-lcd" title="Playhead / Duration">
            <span>{formatTime(currentTime)}</span>
            <span style={{ color: 'var(--text-2)', fontSize: 10.5 }}>/ {formatTime(duration)}</span>
          </div>

          <div className="daw-cluster" title="Song Tempo (BPM)">
            <Popover open={showBpmPopover} onOpenChange={setShowBpmPopover}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  className="daw-led-btn"
                  style={{ height: 20, padding: '0 6px', fontSize: 11, fontWeight: 700 }}
                  title="Click to edit or tap BPM"
                >
                  {show.bpm || 128} <span style={{ opacity: 0.65, fontSize: 9.5, marginLeft: 3, whiteSpace: 'nowrap' }}>SONG BPM</span>
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" className="w-52 p-3 flex flex-col gap-2">
                <div className="text-[10.5px] font-bold tracking-wider text-slate-400">
                  SONG TEMPO (40–300 BPM)
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    className="input"
                    style={{ flex: 1, textAlign: 'center', fontWeight: 700, height: 26 }}
                    value={show.bpm || 128}
                    min={40}
                    max={300}
                    onChange={(e) =>
                      onUpdateShow({ ...show, bpm: Math.max(40, Math.min(300, Number(e.target.value) || 128)) })
                    }
                  />
                  <button
                    className="btn btn-sm"
                    onClick={handleTapBpm}
                    title="Tap repeatedly to the beat to set BPM"
                  >
                    TAP
                  </button>
                </div>
              </PopoverContent>
            </Popover>
            <button
              className="daw-led-btn"
              style={{ height: 20, padding: '0 5px', fontSize: 9.5, color: '#22d3ee' }}
              onClick={() => {
                const target = show.bpm || 128;
                midiEngine.sendBpmTapBurst(target, 4, `BPM ${target}`);
                onToast?.(`Syncing Kohada LX to ${target} BPM (4-tap burst)`);
              }}
              title="Send 4-tap MIDI burst to sync Kohada LX to this BPM"
            >
              SYNC
            </button>
          </div>

          <div className="volume-pill" title={`Playback Volume (${muted ? 'Muted' : `${Math.round(volume * 100)}%`})`}>
            <button
              className="btn btn-icon"
              style={{ border: 'none', background: 'transparent', width: 20, height: 20, boxShadow: 'none' }}
              onClick={onToggleMute}
              title={muted ? 'Unmute Audio' : 'Mute Audio'}
            >
              {muted || volume === 0 ? <VolumeX size={12} color="#f43f5e" /> : <Volume2 size={12} color="var(--text-1)" />}
            </button>
            <div style={{ width: 64, display: 'flex', alignItems: 'center' }}>
              <Slider
                value={[muted ? 0 : Math.round(volume * 100)]}
                min={0}
                max={100}
                step={1}
                onValueChange={([v]) => onVolumeChange(v / 100)}
              />
            </div>
          </div>

          {uiMode === 'pro' && showContext && (showContext.totalItems || 0) > 0 && (
            <button
              type="button"
              className={`daw-led-btn show-context-btn ${showContext.isPlayingShow ? 'playing' : ''}`}
              onClick={showContext.onOpenShowPanel}
              title={`Show: ${showContext.showTitle} (${(showContext.activeIndex || 0) + 1} of ${showContext.totalItems}) — Click to open Show Designer`}
            >
              <ListMusic size={11} strokeWidth={2} absoluteStrokeWidth />
              <span className="show-context-index">
                {(showContext.activeIndex || 0) + 1}/{showContext.totalItems}
              </span>
            </button>
          )}
        </div>

        <div className="transport-group">
          <div className="daw-cluster">
            <button className="daw-led-btn" style={{ padding: '0 5px' }} onClick={() => jumpSection(-1)} title="Prev Section ([)">
              <ChevronLeft size={12} />
            </button>
            <button className="daw-led-btn" style={{ padding: '0 5px' }} onClick={() => jumpSection(1)} title="Next Section (])">
              <ChevronRight size={12} />
            </button>
          </div>

          {/* Compact Preflight Indicator */}
          <button
            className="btn btn-sm"
            onClick={() => setShowPreflightModal(true)}
            title="Show Preflight Safety Check"
            style={{
              color: preflightReport.errors > 0 ? '#fda4af' : preflightReport.warnings > 0 ? '#fde68a' : '#6ee7b7',
            }}
          >
            {preflightReport.errors > 0 ? (
              <>
                <XCircle size={12} />
                {preflightReport.errors}
              </>
            ) : preflightReport.warnings > 0 ? (
              <>
                <AlertTriangle size={12} />
                {preflightReport.warnings}
              </>
            ) : (
              <ShieldCheck size={12} />
            )}
          </button>

          {onChangeUiMode && (
            <div className="daw-cluster" title="Switch between Simple (clean focus) and Pro (full DAW controls)">
              <button
                type="button"
                className={`daw-led-btn ${uiMode === 'simple' ? 'playing' : ''}`}
                style={{ height: 20, padding: '0 7px', fontSize: 10 }}
                onClick={() => onChangeUiMode('simple')}
              >
                Simple
              </button>
              <button
                type="button"
                className={`daw-led-btn ${uiMode === 'pro' ? 'playing' : ''}`}
                style={{ height: 20, padding: '0 7px', fontSize: 10 }}
                onClick={() => onChangeUiMode('pro')}
              >
                Pro
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Dedicated Editor Toolbar */}
      <div className="editor-toolbar">
        <div className="editor-toolbar-group">
          <div className="daw-cluster" title="Active Song Title">
            <span className="daw-group-label">SONG</span>
            <input
              className="native-title-input"
              style={{ height: 20, width: 140, fontSize: 11.5 }}
              value={show.title || ''}
              onChange={(e) => onUpdateShow({ ...show, title: e.target.value })}
              placeholder="Song Title"
              title="Active Song Title"
            />
          </div>

          <span className="editor-toolbar-sep" />

          <div className="daw-cluster">
            <button className="daw-led-btn" style={{ padding: '0 5px' }} disabled={!canUndo} onClick={onUndo} title="Undo (Ctrl+Z)">
              <Undo2 size={12} />
            </button>
            <button className="daw-led-btn" style={{ padding: '0 5px' }} disabled={!canRedo} onClick={onRedo} title="Redo (Ctrl+Y)">
              <Redo2 size={12} />
            </button>
          </div>

          <button
            type="button"
            className={`btn btn-sm blade-btn ${bladeOn ? 'is-on' : ''}`}
            aria-pressed={bladeOn}
            onClick={toggleBlade}
            title={
              bladeOn
                ? 'Blade is on: click a held value to cut it. Hold Alt to cut between snap points. C or Esc to stop'
                : 'Blade: cut a color, speed, BPM, master, mute or BLACKOUT / WHITE in two (C)'
            }
          >
            <Scissors size={12} />
            Blade
          </button>

          <select
            className="select"
            style={{ fontSize: 11 }}
            value={snapMode}
            onChange={(e) => setSnapMode(e.target.value)}
            title="Grid Snap"
          >
            <option value="beat">Snap: 1 Beat</option>
            <option value="half">Snap: 1/2 Beat</option>
            <option value="bar">Snap: 1 Bar</option>
            <option value="transient">Snap: Hits/Breaks</option>
            <option value="free">Snap: Free</option>
          </select>
        </div>

        <div className="editor-toolbar-group">
          <button
            className="btn btn-sm"
            onClick={() => setShowCueSheetModal(true)}
            title="Open Song Cue Sheet"
          >
            <Table2 size={12} />
            Cue Sheet
          </button>

          <button
            className="btn btn-sm btn-primary"
            onClick={() => {
              setUseDetected(!show.sections?.length);
              setShowFoundationModal(true);
            }}
            title="Auto-plan cues, HITs/strobes, color arc & FX for this song"
          >
            <Wand2 size={12} />
            Plan Song
          </button>

          {/* Native Contextual Tools Menu */}
          <div style={{ position: 'relative' }}>
            <button
              className="btn btn-sm"
              onClick={() => setShowToolsMenu((v) => !v)}
              title="Timeline Editing Tools & Imports"
            >
              <Wrench size={11} />
              Tools
              <ChevronDown size={11} style={{ opacity: 0.7 }} />
            </button>
            {showToolsMenu && (
              <>
                <div style={{ position: 'fixed', inset: 0, zIndex: 90 }} onClick={() => setShowToolsMenu(false)} />
                <div className="native-menu" style={{ right: 0, width: 225 }}>
                  <button
                    className="native-menu-item"
                    onClick={() => {
                      setShowToolsMenu(false);
                      splitSectionAtPlayhead();
                    }}
                  >
                    <Scissors size={12} />
                    <span>Split Section at Playhead</span>
                    <kbd className="native-kbd">X</kbd>
                  </button>
                  <button
                    className="native-menu-item"
                    onClick={() => {
                      setShowToolsMenu(false);
                      splitSelectedAtPlayhead();
                    }}
                  >
                    <Scissors size={12} />
                    <span>Split Selected at Playhead</span>
                    <kbd className="native-kbd">Shift+C</kbd>
                  </button>
                  <button
                    className="native-menu-item"
                    onClick={() => {
                      setShowToolsMenu(false);
                      addTimingMarkerAtPlayhead();
                    }}
                  >
                    <Flag size={12} />
                    <span>Drop Timing Marker</span>
                    <kbd className="native-kbd">M</kbd>
                  </button>
                  <button
                    className="native-menu-item"
                    onClick={() => {
                      setShowToolsMenu(false);
                      dropInstantBreakdownAt(currentTime, 'breakdown');
                    }}
                  >
                    <Zap size={12} />
                    <span>Instant Breakdown Snap</span>
                    <kbd className="native-kbd">B</kbd>
                  </button>
                  <div className="native-menu-sep" />
                  <button
                    className="native-menu-item"
                    onClick={() => {
                      onUpdateShow({ ...show, bpm: Math.max(40, Math.round((show.bpm || 128) / 2)) });
                      setShowToolsMenu(false);
                    }}
                  >
                    <span>Halve Song BPM (½x)</span>
                  </button>
                  <button
                    className="native-menu-item"
                    onClick={() => {
                      onUpdateShow({ ...show, bpm: Math.min(240, Math.round((show.bpm || 128) * 2)) });
                      setShowToolsMenu(false);
                    }}
                  >
                    <span>Double Song BPM (2x)</span>
                  </button>
                  <div className="native-menu-row">
                    <span style={{ fontSize: 11, color: 'var(--text-1)' }}>Playback Speed</span>
                    <div style={{ display: 'flex', gap: 3 }}>
                      {[0.5, 0.75, 1.0].map((r) => (
                        <button
                          key={r}
                          className={`daw-led-btn ${playbackRate === r ? 'loop-on' : ''}`}
                          style={{ height: 20, padding: '0 5px', fontSize: 10 }}
                          onClick={() => onPlaybackRateChange?.(r)}
                        >
                          {r}x
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="native-menu-sep" />
                  <button
                    className="native-menu-item"
                    onClick={() => {
                      setShowTransientMarkers((v) => !v);
                      setShowToolsMenu(false);
                    }}
                  >
                    <Activity size={12} />
                    <span>{showTransientMarkers ? 'Hide' : 'Show'} Auto-Detected Hits</span>
                  </button>
                  <button
                    className="native-menu-item"
                    onClick={() => {
                      setShowStagePreview((v) => !v);
                      setShowToolsMenu(false);
                    }}
                  >
                    {showStagePreview ? <EyeOff size={12} /> : <Eye size={12} />}
                    <span>{showStagePreview ? 'Hide' : 'Show'} Stage Monitor</span>
                  </button>
                  <div className="native-menu-sep" />
                  <button
                    className="native-menu-item"
                    onClick={() => {
                      setShowToolsMenu(false);
                      setSectionError('');
                      setShowSectionModal(true);
                    }}
                  >
                    <FileText size={12} />
                    <span>Import Sections (.json/.txt/.csv)</span>
                  </button>
                  <button
                    className="native-menu-item"
                    onClick={() => {
                      setShowToolsMenu(false);
                      setPlanError('');
                      setShowPlanModal(true);
                    }}
                  >
                    <FileJson size={12} />
                    <span>Import Show Plan JSON...</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* Collapsible Compact Stage Monitor Deck (Pro mode) */}
      {showStagePreview && uiMode === 'pro' && (
        <>
          <div
            className="stage-preview-strip"
            style={{ height: previewHeight, minHeight: previewHeight }}
          >
        <div className="stage-preview-box">
          <div className="stage-preview-frame" style={{ position: 'relative' }}>
            {(() => {
              const diagH = Math.max(58, Math.min(168, previewHeight - 22));
              const diagW = Math.round(diagH * 1.84);
              return (
                <>
                  {!hoverPreview && liveStageState?.isTransitioning && liveStageState?.prevSprite && (
                    <div style={{ position: 'absolute', inset: 3, zIndex: 1 }}>
                      <CueDiagram
                        sprite={liveStageState.prevSprite}
                        width={diagW}
                        height={diagH}
                        colorTint={previewTarget.colorTint}
                        masterPct={previewTarget.masterPct}
                        blackout={previewTarget.blackout}
                        whiteHouse={previewTarget.whiteHouse}
                      />
                    </div>
                  )}
                  <div
                    style={{
                      position: 'relative',
                      zIndex: 2,
                      opacity:
                        !hoverPreview && liveStageState?.isTransitioning && liveStageState?.prevSprite
                          ? liveStageState.transitionProgress
                          : 1,
                    }}
                  >
                    <CueDiagram
                      sprite={previewTarget.sprite}
                      width={diagW}
                      height={diagH}
                      colorTint={previewTarget.colorTint}
                      masterPct={previewTarget.masterPct}
                      blackout={previewTarget.blackout}
                      whiteHouse={previewTarget.whiteHouse}
                      strobe={previewTarget.strobe}
                    />
                  </div>
                </>
              );
            })()}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3, minWidth: 210 }}>
            <span
              style={{
                fontSize: 10,
                fontWeight: 800,
                letterSpacing: 0.9,
                color: hoverPreview
                  ? '#f59e0b'
                  : liveStageState?.isTransitioning
                  ? '#fbbf24'
                  : '#38bdf8',
              }}
            >
              {!hoverPreview && liveStageState?.isTransitioning
                ? `TRANSITIONING (${Math.round((liveStageState.transitionProgress || 0) * 100)}% · ${(liveStageState.transitionRemainingSec || 0).toFixed(1)}s left)`
                : previewTarget.mode}
            </span>
            <div style={{ fontSize: 15, fontWeight: 800, color: '#fff' }}>{previewTarget.label}</div>
            <div style={{ fontSize: 11.5, color: '#94a3b8' }}>{previewTarget.sub}</div>
            {previewTarget.behaviorSummary && (
              <div
                style={{
                  fontSize: 10.5,
                  fontWeight: 600,
                  color:
                    previewTarget.playMode === 'oneshot'
                      ? '#fde68a'
                      : previewTarget.playMode === 'loop'
                      ? '#67e8f9'
                      : '#94a3b8',
                }}
              >
                {previewTarget.playMode === 'oneshot' ? '1× ' : previewTarget.playMode === 'loop' ? '↻ ' : ''}
                {String(previewTarget.behaviorSummary)}
              </div>
            )}
            {!hoverPreview && liveStageState?.isTransitioning && (
              <div className="transition-progress-track">
                <div
                  className="transition-progress-fill"
                  style={{ width: `${Math.round((liveStageState.transitionProgress || 0) * 100)}%` }}
                />
              </div>
            )}
          </div>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {clipboardEvents.length > 0 && (
            <button
              className="btn btn-sm"
              onClick={pasteClipboardEvent}
              style={{ borderColor: 'rgba(16,185,129,0.5)', color: '#6ee7b7' }}
              title="Paste copied item(s) at current playhead (Ctrl+V)"
            >
              <ClipboardPaste size={13} />
              {clipboardEvents.length === 1
                ? `Paste "${clipboardEvents[0].label}"`
                : `Paste ${clipboardEvents.length} Events`}
            </button>
          )}
          <button
            className="btn btn-sm"
            onClick={addNewTrack}
            title="Add a new custom lighting track"
          >
            <Plus size={12} />
            Track
          </button>
          <button
            className="btn btn-icon"
            style={{ width: 24, height: 24 }}
            onClick={() => setShowStagePreview(false)}
            title="Hide Stage Monitor for maximum timeline space (re-enable in Tools ▾)"
          >
            <EyeOff size={12} />
          </button>
        </div>
      </div>

      {/* Resize handle between Stage Preview Strip and Multi-Track Timeline */}
      <ResizeHandle
        direction="vertical"
        onDelta={(d) => setPreviewHeight((h) => h + d)}
        onReset={resetPreviewHeight}
        title="Drag to resize Stage Monitor · Double-click to reset"
      />
        </>
      )}

      <StateStrip
        events={show.events || []}
        spans={stateSpans}
        songBpm={show.bpm}
        sections={show.sections || []}
        cueTransitions={cueTransitions}
        isPlaying={isPlaying}
        currentTime={currentTime}
        subscribePlayhead={subscribePlayhead}
        onShowEvent={showEvent}
      />

      {/* Workspace Row: Timeline + Flush Docked Right Inspector */}
      <div className="editor-workspace-row">
      {/* Scrollable Multi-Track Timeline (supports vertical scrolling as you add tracks) */}
      <div className="timeline-outer-scroll">
        <div className="timeline-container">
          {/* Left Track Headers (Resizable Width) */}
          <div className="track-headers" style={{ width: trackHeaderWidth }}>
            <div className="th-ruler">TIME / BEATS</div>
            <div
              className="th-sections"
              style={{ height: sectionsRowHeight, position: 'relative' }}
            >
              SECTIONS
              <ResizeHandle
                direction="vertical"
                className="row-edge-handle"
                onDelta={(d) => setSectionsRowHeight((h) => h + d)}
                onReset={resetSectionsRowHeight}
                title="Drag to resize Sections row height · Double-click to reset"
              />
            </div>
            <div
              className="th-wave"
              style={{ height: waveformHeight, position: 'relative' }}
            >
              <div style={{ fontSize: 11.5, fontWeight: 700, color: '#e2e8f0', display: 'flex', alignItems: 'center', gap: 5 }}>
                <Volume2 size={13} color="#38bdf8" />
                Audio Track
              </div>
              <div
                style={{
                  fontSize: 10,
                  color: '#64748b',
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
                title={show.audioName}
              >
                {show.audioName}
              </div>
              <ResizeHandle
                direction="vertical"
                className="row-edge-handle"
                onDelta={(d) => setWaveformHeight((h) => h + d)}
                onReset={resetWaveformHeight}
                title="Drag to resize Audio Waveform height · Double-click to reset"
              />
            </div>
            {tracks.map((lane) => {
              const layout = laneLayouts.get(lane.id);
              const laneH = layout?.totalHeight ?? getTrackHeight(lane.id);
              const subRows = layout?.subRows || [];
              const itemCount = layout?.items?.length || 0;
              return (
              <div
                key={lane.id}
                className="th-lane"
                style={{
                  height: laneH,
                  borderLeft: `3px solid ${lane.accent || '#38bdf8'}`,
                  position: 'relative',
                  justifyContent: 'flex-start',
                  paddingTop: 10,
                }}
              >
                {editingTrackId === lane.id ? (
                  <input
                    className="input"
                    style={{ width: '100%', padding: '2px 5px', fontSize: 11.5, fontWeight: 700 }}
                    autoFocus
                    value={editingTrackName}
                    onChange={(e) => setEditingTrackName(e.target.value)}
                    onBlur={() => commitRenameTrack(lane.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRenameTrack(lane.id);
                      if (e.key === 'Escape') setEditingTrackId(null);
                    }}
                  />
                ) : (
                  <div className="th-title-line">
                    <div
                      className="th-title"
                      onDoubleClick={() => {
                        setEditingTrackId(lane.id);
                        setEditingTrackName(lane.title);
                      }}
                      title={`${lane.title} · ${itemCount} item${itemCount === 1 ? '' : 's'} · Double-click to rename`}
                    >
                      {lane.title}
                    </div>
                    {subRows[0]?.label && <span className="th-subrow-tag">{subRows[0].label}</span>}
                    <div className="th-actions">
                      {itemCount > 0 && (
                        <button
                          className="track-mini-btn"
                          onClick={() => selectTrackEvents(lane.id, lane.title)}
                          title={`Select all ${itemCount} item${itemCount === 1 ? '' : 's'} on this track`}
                        >
                          <ListChecks size={11} />
                        </button>
                      )}
                      <button
                        className="track-mini-btn"
                        onClick={() => {
                          setEditingTrackId(lane.id);
                          setEditingTrackName(lane.title);
                        }}
                        title="Rename track"
                      >
                        <Edit2 size={11} />
                      </button>
                      {tracks.length > 1 && (
                        <button
                          className="track-mini-btn danger"
                          onClick={() => deleteTrack(lane.id)}
                          title="Delete track (moves items to Track 1)"
                        >
                          <Trash2 size={11} />
                        </button>
                      )}
                    </div>
                  </div>
                )}
                {/* Row labels, level with their rows. The first one is in the title line. */}
                {subRows.slice(1).map((sr) =>
                  sr.label ? (
                    <div key={sr.index} className="th-subrow-tag" style={{ top: sr.top, height: sr.height }}>
                      {sr.label}
                    </div>
                  ) : null
                )}
                <ResizeHandle
                  direction="vertical"
                  className="row-edge-handle"
                  onDelta={(d) => resizeTrackHeight(lane.id, d)}
                  onReset={() => setTrackHeights((prev) => ({ ...prev, [lane.id]: 68 }))}
                  title={`Drag to resize "${lane.title}" track height · Double-click to reset`}
                />
              </div>
              );
            })}
            <div style={{ padding: '8px 10px' }}>
              <button
                className="btn btn-sm"
                style={{ width: '100%', justifyContent: 'center' }}
                onClick={addNewTrack}
              >
                <Plus size={12} />
                Add Track
              </button>
            </div>
          </div>

          {/* Horizontal splitter between Track Headers and Timeline Canvas */}
          <ResizeHandle
            direction="horizontal"
            onDelta={(d) => setTrackHeaderWidth((w) => w + d)}
            onReset={resetTrackHeaderWidth}
            title="Drag to resize Track Headers width · Double-click to reset"
          />

          {/* Horizontal Scrollable Timeline Content */}
          <div
            className={`timeline-scroll ${isPanning ? 'is-panning' : ''}`}
            ref={scrollRef}
            onMouseDown={handleScrollAreaMouseDown}
          >
            <div
              className={`timeline-canvas-wrap ${bladeOn ? 'is-blade' : ''}`}
              ref={canvasWrapRef}
              style={{ width: totalWidth }}
              {...bladeHandlers}
            >
              {/* Time Ruler (click or drag to scrub playhead) */}
              <div className="ruler-row" onMouseDown={startScrubTimeline}>
                {ticks.map((t) => (
                  <div
                    key={t}
                    style={{
                      position: 'absolute',
                      left: t * pxPerSec,
                      top: 0,
                      bottom: 0,
                      borderLeft: '1px solid #273043',
                      paddingLeft: 4,
                      fontSize: 10,
                      color: '#64748b',
                      lineHeight: '22px',
                      pointerEvents: 'none',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {tickStepSec < 1 ? formatTime(t) : formatTime(t).replace(/\.\d$/, '')}
                  </div>
                ))}
                {/* Custom Timing Marker Pins */}
                {(show.markers || []).map((m) => (
                  <div
                    key={m.id}
                    className="timing-marker-pin"
                    style={{ left: m.time * pxPerSec }}
                    onClick={(e) => {
                      e.stopPropagation();
                      onSeek(m.time);
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      removeTimingMarker(m.id);
                    }}
                    title={`${m.label} @ ${formatTime(m.time)} · Click to seek · Right-click to delete`}
                  />
                ))}
              </div>

              {/* Song Sections Strip */}
              <div className="sections-row" style={{ height: sectionsRowHeight }}>
                {(show.sections || []).map((rawSec, idx) => {
                  const sec = enrichSectionMetadata(rawSec);
                  const left = sec.start * pxPerSec;
                  const width = Math.max(24, (sec.end - sec.start) * pxPerSec);
                  const isSel = selectedSectionId === sec.id;
                  const isOver = dragOverSectionId === sec.id;
                  const overrideChip =
                    typeof sec.colorIndex === 'number' &&
                    Number.isInteger(sec.colorIndex) &&
                    sec.colorIndex < COLOR_CHIPS.length
                      ? COLOR_CHIPS[sec.colorIndex]
                      : null;
                  const energyPct = Math.max(20, Math.min(100, (sec.energy || 3) * 20));
                  const badgeText =
                    sec.transition === 'blackout-snap'
                      ? 'BO⚡'
                      : sec.transition === 'snap'
                      ? '⚡'
                      : sec.feel === 'half'
                      ? '½x'
                      : sec.feel === 'double'
                      ? '2x'
                      : '';
                  return (
                    <div
                      key={sec.id}
                      className={`section-block ${isSel ? 'selected' : ''} ${isOver ? 'drag-over' : ''}`}
                      style={{
                        left: left + 1,
                        width: width - 2,
                        background: `${sec.color || '#38bdf8'}30`,
                        borderColor: `${sec.color || '#38bdf8'}88`,
                        color: '#f8fafc',
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        setSelectedSectionId(sec.id);
                        onSelectEvent(null);
                        onSeek(sec.start);
                      }}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragOverSectionId(sec.id);
                      }}
                      onDragLeave={() => setDragOverSectionId(null)}
                      onDrop={(e) => handleSectionDrop(e, sec)}
                      title={`${sec.name} (${formatTime(sec.start)} - ${formatTime(sec.end)}) · Energy ${sec.energy}/5 · ${sec.feel} · ${sec.transition}${sec.notes ? ` · "${sec.notes}"` : ''} • Drag edges to resize · Drop a light here to snap to section start`}
                    >
                      {idx > 0 && (
                        <div
                          className="section-resize-handle section-resize-handle-left"
                          onMouseDown={(e) => startResizeSection(e, idx - 1)}
                          title="Drag to resize section start"
                        />
                      )}
                      <div style={{ display: 'flex', alignItems: 'center', gap: 5, minWidth: 0, flex: 1 }}>
                        {overrideChip && overrideChip.index !== 11 && (
                          <span
                            style={{
                              width: 7,
                              height: 7,
                              borderRadius: '50%',
                              background: overrideChip.hex,
                              flexShrink: 0,
                            }}
                            title={`Plan Song color: ${overrideChip.name}. Does not change the lights by itself.`}
                          />
                        )}
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{sec.name}</span>
                      </div>
                      {badgeText && width >= 68 && (
                        <span className="section-mini-badge">{badgeText}</span>
                      )}
                      <div
                        className="section-energy-bar"
                        style={{ width: `${energyPct}%`, background: sec.color || '#38bdf8' }}
                      />
                      {idx < (show.sections?.length || 0) - 1 && (
                        <div
                          className="section-resize-handle section-resize-handle-right"
                          onMouseDown={(e) => startResizeSection(e, idx)}
                          title="Drag to resize section end"
                        />
                      )}
                    </div>
                  );
                })}
              </div>

              {/* Waveform Row (click or drag to scrub playhead) */}
              <div
                className="waveform-row"
                style={{ height: waveformHeight }}
                onMouseDown={startScrubTimeline}
              >
                <canvas ref={waveCanvasRef} className="waveform-sticky-canvas" />
              </div>

              {/* Dynamic Custom Lighting Tracks (DAW MIDI Grid + Overlap-Free Sub-Rows) */}
              {tracks.map((lane) => {
                const layout = laneLayouts.get(lane.id);
                const laneH = layout?.totalHeight ?? getTrackHeight(lane.id);
                const packedItems = layout?.items || [];
                const subRows = layout?.subRows || [];
                return (
                  <div
                    key={lane.id}
                    ref={(el) => {
                      laneRefs.current[lane.id] = el;
                    }}
                    className={`lane-row daw-lane ${dragOverLane === lane.id ? 'drag-over' : ''}`}
                    style={{ height: laneH, ...dawGridStyle }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragOverLane(lane.id);
                    }}
                    onDragLeave={() => setDragOverLane(null)}
                    onDrop={(e) => handleLaneDrop(e, lane.id)}
                    onMouseDown={(e) => {
                      if (e.target === e.currentTarget) startMarqueeSelect(e);
                    }}
                    onClick={(e) => {
                      if (suppressNextLaneClickRef.current) {
                        suppressNextLaneClickRef.current = false;
                        return;
                      }
                      if (e.target === e.currentTarget && !marqueeBox) {
                        setSelectedEventIds([]);
                        onSelectEvent(null);
                        setSelectedSectionId(null);
                      }
                    }}
                  >
                    {/* Subtle DAW Sub-Row Horizontal Guides */}
                    {subRows.length > 1 &&
                      subRows.map((sr) => (
                        <div
                          key={sr.index}
                          className={`daw-subrow-band ${sr.index % 2 === 1 ? 'alt' : ''}`}
                          style={{ top: sr.top - 2, height: sr.height + 4 }}
                        />
                      ))}

                    {/* Section Start Vertical Guides */}
                    {(show.sections || []).map((sec) =>
                      sec.start > 0 ? (
                        <div
                          key={sec.id}
                          className="daw-section-guide"
                          style={{
                            left: sec.start * pxPerSec,
                            borderLeftColor: `${sec.color || '#38bdf8'}44`,
                          }}
                        />
                      ) : null
                    )}

                    {layout?.backdrops.map((item) => (
                      <BandBackdrop
                        key={item.key}
                        item={item}
                        trackName={
                          item.ghost
                            ? (tracks.find((t) => t.id === item.segment.source?.lane) || tracks[0]).title
                            : undefined
                        }
                      />
                    ))}
                    {releaseLines.get(lane.id)?.map((line) => (
                      <div
                        key={line.id}
                        className="release-line"
                        style={{ left: line.time * pxPerSec, height: line.height }}
                      />
                    ))}

                    {packedItems.map((item) => {
                      const { ev, left, width, top, height } = item;
                      if (item.shape) return renderStateItem(item);
                      const tr = ev.type === 'cue' ? cueTransitions?.get(ev.id) : null;
                      const trPx = tr ? tr.transitionSec * pxPerSec : 0;
                      const isSel = selectedEventId === ev.id || selectedEventIds.includes(ev.id);
                      const isHoldable = ev.type === 'hit' || (ev.type === 'accent' && ev.accentIndex === 2);
                      const isInstant = isInstantTriggerEvent(ev);
                      const isCompact = height <= 32;
                      const trBadge = tr
                        ? tr.transitionSec <= 0.01
                          ? '⚡ SNAP'
                          : `↗ ${tr.transitionSec.toFixed(1)}s`
                        : null;
                      const modeIcon =
                        tr?.playMode === 'oneshot'
                          ? '1×'
                          : tr?.playMode === 'loop'
                          ? '↻'
                          : '';
                      const seqEndPx =
                        tr && tr.playMode === 'oneshot' && tr.sequenceSec > 0
                          ? tr.sequenceSec * pxPerSec
                          : 0;
                      const isContinuousCue = ev.type === 'cue' && lane.id === 'cues';
                      const isSwapTarget = swapHoverEventId === ev.id;
                      return (
                        <div
                          key={ev.id}
                          className={`event-block ${isContinuousCue ? 'cue-state-block' : ''} ${isSwapTarget ? 'swap-target' : ''} ${isCompact ? 'compact' : ''} ${isInstant ? 'instant-trigger' : 'midi-note'} ${isSel ? 'selected' : ''}`}
                          style={{
                            left,
                            top,
                            height,
                            width,
                            background: isContinuousCue
                              ? `linear-gradient(90deg, ${ev.color || lane.accent}44 0%, ${ev.color || lane.accent}24 100%)`
                              : isInstant
                              ? `linear-gradient(90deg, ${ev.color || lane.accent}dd, ${ev.color || lane.accent}77)`
                              : `linear-gradient(135deg, ${ev.color || lane.accent}cc, ${ev.color || lane.accent}88)`,
                            borderLeftColor: ev.color || lane.accent,
                          }}
                          onDragOver={(e) => {
                            if (!e.dataTransfer?.types?.includes('application/x-kohada-event')) return;
                            e.preventDefault();
                            e.stopPropagation();
                            setSwapHoverEventId(ev.id);
                            setDragOverLane(null);
                          }}
                          onDragLeave={(e) => {
                            if (swapHoverEventId === ev.id) setSwapHoverEventId(null);
                          }}
                          onDrop={(e) => {
                            const raw = e.dataTransfer?.getData('application/x-kohada-event');
                            if (!raw) return;
                            e.preventDefault();
                            e.stopPropagation();
                            setSwapHoverEventId(null);
                            setDragOverLane(null);
                            try {
                              const payload = JSON.parse(raw);
                              if (payload && payload.type && payload.type !== 'macro') {
                                swapEventInPlace(ev, payload);
                              }
                            } catch {}
                          }}
                          onMouseDown={(e) => startMoveEvent(e, ev)}
                          onClick={(e) => {
                            e.stopPropagation();
                            if (suppressNextEventClickRef.current) {
                              suppressNextEventClickRef.current = false;
                              return;
                            }
                            if (!e.shiftKey && !e.ctrlKey && !e.metaKey) {
                              setSelectedEventIds([ev.id]);
                              onSelectEvent(ev.id);
                              setSelectedSectionId(null);
                            }
                          }}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            midiEngine.triggerEvent(ev);
                          }}
                          title={
                            tr
                              ? `${ev.label} @ ${formatTime(ev.time)} · ${tr.behaviorSummary} · Fade: ${tr.transitionSec.toFixed(2)}s (${tr.totalBeats} bt)${tr.playMode === 'oneshot' && tr.sequenceSec > 0 ? ` · One-shot finishes @ ${formatTime(tr.sequenceEndTime)}` : ''}`
                              : `${ev.label} @ ${formatTime(ev.time)} • Drag horizontally or across tracks • Shift+Click to multi-select • Double-click to audition`
                          }
                        >
                          {isSwapTarget && (
                            <div className="swap-target-badge">⇄ SWAP</div>
                          )}
                          {/* Exact Cue Transition Fade-In Ramp & Completion Marker */}
                          {tr && trPx >= 4 && (
                            <>
                              <div
                                className="transition-ramp"
                                style={{
                                  width: Math.min(width, trPx),
                                  background: isContinuousCue
                                    ? `linear-gradient(90deg, ${ev.color || lane.accent}70, ${ev.color || lane.accent}18)`
                                    : undefined,
                                }}
                              />
                              <div
                                className="transition-end-line"
                                style={{ left: Math.min(width - 1, trPx) }}
                                title={`Fade finishes at ${formatTime(tr.endTime)} (${tr.transitionSec.toFixed(2)}s)`}
                              />
                            </>
                          )}
                          {/* Sequence Step Tick Markers & One-Shot End Bar (Pro mode) */}
                          {uiMode === 'pro' && tr && tr.stepOffsetsSec?.length > 1 && (
                            <>
                              {tr.stepOffsetsSec.slice(0, -1).map((offSec, si) => {
                                const sx = offSec * pxPerSec;
                                if (sx <= 6 || sx >= width - 4) return null;
                                return (
                                  <div
                                    key={si}
                                    className="cue-step-tick"
                                    style={{ left: sx }}
                                    title={`Step ${si + 2} @ ${formatTime(ev.time + offSec)}`}
                                  />
                                );
                              })}
                            </>
                          )}
                          {uiMode === 'pro' && tr && seqEndPx > 8 && seqEndPx <= width + 2 && (
                            <div
                              className="cue-oneshot-end"
                              style={{ left: Math.min(width - 3, seqEndPx) }}
                              title={`One-shot ends @ ${formatTime(tr.sequenceEndTime)} (holds last look)`}
                            />
                          )}
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0, position: 'relative', zIndex: 2 }}>
                            {!isCompact && width >= 88 && (ev.type === 'cue' || ev.type === 'hit') && (
                              <CueDiagram
                                sprite={lookupEventSprite(ev)}
                                width={48}
                                height={Math.max(24, Math.min(34, height - 10))}
                                style={{ border: '1px solid rgba(255,255,255,0.28)', flexShrink: 0 }}
                              />
                            )}
                            <div style={{ minWidth: 0, flex: 1 }}>
                              <div className="event-block-title" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                {uiMode === 'pro' && modeIcon && tr && (
                                  <span
                                    className={`tl-mode-tag ${tr.playMode === 'oneshot' ? 'oneshot' : 'loop'}`}
                                  >
                                    {modeIcon}
                                  </span>
                                )}
                                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{ev.label}</span>
                                {uiMode === 'pro' && (tr?.cueStrobeHz || 0) > 0 && <span style={{ fontSize: 9.5, color: '#fda4af' }}>⚡</span>}
                                {uiMode === 'pro' && tr?.hasRhythm && <span style={{ fontSize: 9.5, color: '#e9d5ff' }}>∿</span>}
                              </div>
                              {!isCompact && width >= 70 && (
                                <div className="event-block-sub" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                  {ev.type === 'cue' && tr ? (
                                    <>
                                      <button
                                        type="button"
                                        className={`cue-fade-chip ${
                                          tr.effectiveFadeIdx === 0
                                            ? 'is-snap'
                                            : tr.effectiveFadeIdx === 1
                                            ? 'is-fast'
                                            : tr.effectiveFadeIdx === 2
                                            ? 'is-slow'
                                            : ''
                                        }`}
                                        onMouseDown={(e) => e.stopPropagation()}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          cycleCueFadeOverride(ev);
                                        }}
                                        title={`Fade: ${tr.overrideLabel || 'Cue Default'} (${tr.transitionSec.toFixed(2)}s) — Click to cycle Default → Snap → Fast → Slow`}
                                      >
                                        {trBadge}
                                      </button>
                                      {uiMode === 'pro' && tr.playMode === 'oneshot' && tr.sequenceSec > 0 && (
                                        <span>· 1× {tr.sequenceSec.toFixed(1)}s</span>
                                      )}
                                      {uiMode === 'pro' && tr.playMode === 'loop' && tr.sequenceTotalBeats > 0 && (
                                        <span>· ↻ {tr.sequenceTotalBeats}bt</span>
                                      )}
                                    </>
                                  ) : ev.type === 'hit' ? (
                                    `HOLD ${(ev.duration || 1).toFixed(1)}s`
                                  ) : ev.type === 'master' ? (
                                    `CC7 · ${ev.masterValue}%`
                                  ) : ev.type === 'bpm' ? (
                                    `TAP ×4 · ${ev.bpm} BPM`
                                  ) : (
                                    formatTime(ev.time)
                                  )}
                                </div>
                              )}
                            </div>
                          </div>
                          {isContinuousCue && (
                            <>
                              <div
                                className="cue-edge-handle left"
                                onMouseDown={(e) => startResizeCueEdge(e, ev, 'left')}
                                title="Drag left edge to trim start / extend previous cue (hold Alt for free snap)"
                              />
                              <div
                                className="cue-edge-handle right"
                                onMouseDown={(e) => startResizeCueEdge(e, ev, 'right')}
                                title="Drag right edge to extend/shorten cue & shift next cue boundary (hold Alt for free snap)"
                              />
                            </>
                          )}
                          {isHoldable && (
                            <div
                              className="event-resize-handle"
                              onMouseDown={(e) => startResizeEvent(e, ev)}
                              title="Drag to adjust hold duration"
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                );
              })}

              {/* Marquee Selection Box */}
              {marqueeBox && (
                <div
                  className="marquee-box"
                  style={{
                    left: marqueeBox.x0,
                    top: marqueeBox.y0,
                    width: marqueeBox.x1 - marqueeBox.x0,
                    height: marqueeBox.y1 - marqueeBox.y0,
                  }}
                />
              )}

              {bladeOn && (
                <div ref={bladeLineRef} className="blade-line" hidden>
                  <span />
                </div>
              )}

              {/* Live Drag / Trim Snap Guide & Floating Time Readout */}
              {dragIndicator && (
                <div
                  className="drag-snap-guide"
                  style={{ transform: `translate3d(${dragIndicator.x}px, 0, 0)` }}
                >
                  <div className="drag-snap-pill">{dragIndicator.label}</div>
                </div>
              )}

              {/* Live Playhead (GPU-composited 60/144fps transform) */}
              <div
                ref={playheadLineRef}
                className="playhead-line"
                style={{ transform: `translate3d(${Math.max(0, currentTime * pxPerSec)}px, 0, 0)` }}
              >
                <div className="playhead-cap" />
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Flush Docked Right Inspector Pane */}
      {(selectedEventIds.length > 1 || selectedEvent || selectedSection) && (
        <aside className="inspector-pane" aria-label="Item Inspector">
          {selectedEventIds.length > 1 ? (
            <>
              <div className="inspector-pane-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                  <span style={{ width: 8, height: 8, borderRadius: 2, background: '#38bdf8', flexShrink: 0 }} />
                  <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-0)' }}>
                    {selectedEventIds.length} Items Selected
                  </span>
                </div>
                <button
                  type="button"
                  className="btn btn-icon"
                  style={{ width: 22, height: 22 }}
                  onClick={() => {
                    setSelectedEventIds([]);
                    onSelectEvent(null);
                  }}
                  title="Close Inspector (Esc)"
                >
                  <X size={12} />
                </button>
              </div>
              <div className="inspector-pane-body">
                <div className="inspector-group">
                  <div className="inspector-group-label">Group Timing Nudge</div>
                  <div className="inspector-seg">
                    <button className="inspector-seg-btn" onClick={() => nudgeSelectedEvent(-0.1)}>-0.1s</button>
                    <button className="inspector-seg-btn" onClick={() => nudgeSelectedEvent(-0.025)}>-25ms</button>
                    <button className="inspector-seg-btn" onClick={() => nudgeSelectedEvent(0.025)}>+25ms</button>
                    <button className="inspector-seg-btn" onClick={() => nudgeSelectedEvent(0.1)}>+0.1s</button>
                  </div>
                </div>
              </div>
              <div className="inspector-pane-footer">
                <button className="btn btn-sm" style={{ flex: 1 }} onClick={copySelectedEvent}>
                  <Copy size={12} /> Copy
                </button>
                <button className="btn btn-sm btn-danger" onClick={deleteSelectedEvents}>
                  <Trash2 size={12} /> Delete
                </button>
              </div>
            </>
          ) : selectedEvent ? (
            <>
              <div className="inspector-pane-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                  <span
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 2,
                      background: selectedEvent.color || '#38bdf8',
                      flexShrink: 0,
                    }}
                  />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 9.5, fontWeight: 700, color: 'var(--text-2)', letterSpacing: '0.07em', textTransform: 'uppercase' }}>
                      {selectedEvent.type}
                    </div>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-0)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {selectedEvent.label}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-icon"
                  style={{ width: 22, height: 22 }}
                  onClick={() => {
                    setSelectedEventIds([]);
                    onSelectEvent(null);
                  }}
                  title="Close Inspector (Esc)"
                >
                  <X size={12} />
                </button>
              </div>

              <div className="inspector-pane-body">
                {/* Compact Timing Group */}
                <div className="inspector-group">
                  <div className="inspector-group-label">
                    <span>Timing</span>
                    <span>{formatTime(selectedEvent.time)}</span>
                  </div>
                  {selectedColorSpan ? (
                    <>
                      {selectedColorSpan.startId === selectedEvent.id && (
                        <div className="inspector-kv">
                          <span className="inspector-kv-label">Start (s)</span>
                          <NumberField
                            key={`${selectedEvent.id}_start`}
                            label="Start (s)"
                            value={Number(selectedColorSpan.start.toFixed(3))}
                            onCommit={(t) => commitColorEdge(selectedColorSpan.startId, 'start', t)}
                          />
                        </div>
                      )}
                      <div className="inspector-kv">
                        <span className="inspector-kv-label">Ends (s)</span>
                        <NumberField
                          key={`${selectedEvent.id}_end`}
                          label="Ends (s)"
                          value={Number(selectedColorSpan.end.toFixed(3))}
                          onCommit={(t) => commitColorEdge(selectedColorSpan.startId, 'end', t)}
                        />
                      </div>
                    </>
                  ) : (
                  <div className="inspector-kv">
                    <span className="inspector-kv-label">Start (s)</span>
                    <NumberField
                      key={`${selectedEvent.id}_time`}
                      label="Start (s)"
                      value={selectedEvent.time}
                      onCommit={(t) =>
                        onUpdateShow({
                          ...show,
                          events: moveEvents(
                            show.events || [],
                            new Set([selectedEvent.id]),
                            Math.max(0, Math.min(duration, t)) - selectedEvent.time,
                            stateDuration
                          ),
                        })
                      }
                    />
                  </div>
                  )}
                  <div className="inspector-seg">
                    <button className="inspector-seg-btn" onClick={() => nudgeSelectedEvent(-0.1)}>-0.1s</button>
                    <button className="inspector-seg-btn" onClick={() => nudgeSelectedEvent(-0.025)}>‹</button>
                    <button className="inspector-seg-btn" onClick={() => nudgeSelectedEvent(0.025)}>›</button>
                    <button className="inspector-seg-btn" onClick={() => nudgeSelectedEvent(0.1)}>+0.1s</button>
                  </div>
                  <div className="inspector-seg">
                    <button className="inspector-seg-btn" onClick={snapSelectedToPlayhead} title="Snap Start to Playhead (S)">
                      <Magnet size={11} /> Snap Start
                    </button>
                    {selectedEvent.type === 'cue' && (
                      <button className="inspector-seg-btn" onClick={alignCueFinishToPlayhead} title="Pre-roll so fade ends at Playhead (E)">
                        <ArrowLeftToLine size={11} /> End@Playhead
                      </button>
                    )}
                  </div>
                  {selectedSegment?.on && (
                    <div className="inspector-seg">
                      <button className="inspector-seg-btn" onClick={splitSelectedAtPlayhead} title="Cut this in two at the playhead (Shift+C)">
                        <Scissors size={11} /> Split
                      </button>
                      {joinCut && (
                        <button
                          className="inspector-seg-btn"
                          onClick={rejoinSelected}
                          title={selectedEvent.cut ? 'Remove the cut this part starts at' : 'Remove the cut this part ends at'}
                        >
                          <Link2 size={11} /> Rejoin
                        </button>
                      )}
                    </div>
                  )}
                </div>

                {/* Cue-specific Transition & Behavior (Per-Cue Fade — auto pre-fired!) */}
                {selectedEvent.type === 'cue' && (
                  <div className="inspector-group">
                    <div className="inspector-group-label">
                      <span>Cue Fade</span>
                      <span style={{ fontWeight: 500, opacity: 0.75 }}>auto pre-fired</span>
                    </div>
                    <div className="inspector-seg">
                      {[
                        { val: null, label: 'Default' },
                        { val: 0, label: '⚡ Snap' },
                        { val: 1, label: 'Fast' },
                        { val: 2, label: 'Slow' },
                      ].map((opt) => {
                        const active =
                          (Number.isInteger(selectedEvent.fadeOverride) ? selectedEvent.fadeOverride : null) ===
                          opt.val;
                        return (
                          <button
                            key={String(opt.val)}
                            type="button"
                            className={`inspector-seg-btn ${active ? 'active' : ''}`}
                            onClick={() => setCueFadeOverride(selectedEvent, opt.val)}
                            title={
                              opt.val === null
                                ? 'Use this cue’s built-in fade (or active FX track fade)'
                                : `Override this cue to ${opt.label} — automatically sent before the cue and reset after`
                            }
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                    {(() => {
                      const tr = cueTransitions?.get(selectedEvent.id);
                      if (!tr) return null;
                      return (
                        <div style={{ fontSize: 10.5, color: 'var(--text-2)', lineHeight: 1.4 }}>
                          {tr.transitionSec.toFixed(2)}s fade ({tr.totalBeats}bt) → lands @ {formatTime(tr.endTime)}
                          {tr.playMode === 'oneshot' && tr.sequenceSec > 0 && (
                            <button
                              className="btn btn-sm"
                              style={{ width: '100%', marginTop: 6, height: 24, fontSize: 10.5 }}
                              onClick={() => {
                                const nextT = Math.min(duration - 0.1, Number((selectedEvent.time + tr.sequenceSec).toFixed(3)));
                                const copy = {
                                  ...selectedEvent,
                                  id: `evt_retrig_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
                                  time: nextT,
                                };
                                onUpdateShow({
                                  ...show,
                                  events: [...(show.events || []), copy].sort((a, b) => a.time - b.time),
                                });
                                setSelectedEventIds([copy.id]);
                                onSelectEvent(copy.id);
                                onToast?.(`Re-triggered "${selectedEvent.label}" at ${formatTime(nextT)}`);
                              }}
                            >
                              <Repeat size={11} /> Re-Trigger @ {formatTime(tr.sequenceEndTime)}
                            </button>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                )}

                {/* Hold Duration (HIT / Strobe) */}
                {(selectedEvent.type === 'hit' ||
                  (selectedEvent.type === 'accent' && selectedEvent.accentIndex === 2)) && (
                  <div className="inspector-group">
                    <div className="inspector-kv">
                      <span className="inspector-kv-label">Hold (s)</span>
                      <input
                        type="number"
                        step="0.1"
                        min="0.1"
                        className="input"
                        style={{ height: 24, fontSize: 11.5 }}
                        value={selectedEvent.duration || 1.0}
                        onChange={(e) => {
                          const v = Math.max(0.1, Number(e.target.value) || 0.5);
                          onUpdateShow({
                            ...show,
                            events: (show.events || []).map((ev) =>
                              ev.id === selectedEvent.id ? { ...ev, duration: v } : ev
                            ),
                          });
                        }}
                      />
                    </div>
                  </div>
                )}

                {/* Master Level */}
                {selectedEvent.type === 'master' && (
                  <div className="inspector-group">
                    <div className="inspector-group-label">
                      <span>Grand Master</span>
                      <span style={{ color: '#38bdf8' }}>{selectedEvent.masterValue ?? 100}%</span>
                    </div>
                    <Slider
                      value={[selectedEvent.masterValue ?? 100]}
                      min={0}
                      max={100}
                      step={1}
                      onValueChange={([pct]) => {
                        onUpdateShow({
                          ...show,
                          events: (show.events || []).map((ev) =>
                            ev.id === selectedEvent.id
                              ? { ...ev, masterValue: pct, label: `Master ${pct}%` }
                              : ev
                          ),
                        });
                      }}
                    />
                  </div>
                )}

                {/* BPM Sync */}
                {selectedEvent.type === 'bpm' && (
                  <div className="inspector-group">
                    <div className="inspector-group-label">
                      <span>BPM Sync</span>
                      <span style={{ color: '#22d3ee' }}>TAP ×4</span>
                    </div>
                    <div className="inspector-kv">
                      <span className="inspector-kv-label">Tempo</span>
                      <NumberField
                        key={`${selectedEvent.id}_bpm`}
                        label="Tempo"
                        value={selectedEvent.bpm ?? 128}
                        onCommit={(bpm) => {
                          const nextBpm = Math.max(40, Math.min(300, Math.round(bpm * 10) / 10));
                          onUpdateShow({
                            ...show,
                            events: (show.events || []).map((ev) =>
                              ev.id === selectedEvent.id
                                ? { ...ev, bpm: nextBpm, label: `BPM ${nextBpm}` }
                                : ev
                            ),
                          });
                        }}
                      />
                    </div>
                    <div className="inspector-seg">
                      <button
                        className="inspector-seg-btn"
                        onClick={() => {
                          const nextBpm = Math.max(40, Math.round(((selectedEvent.bpm ?? 128) / 2) * 10) / 10);
                          onUpdateShow({
                            ...show,
                            events: (show.events || []).map((ev) =>
                              ev.id === selectedEvent.id ? { ...ev, bpm: nextBpm, label: `BPM ${nextBpm}` } : ev
                            ),
                          });
                        }}
                      >
                        ½×
                      </button>
                      <button
                        className="inspector-seg-btn"
                        onClick={() => {
                          const nextBpm = Math.min(300, Math.round(((selectedEvent.bpm ?? 128) * 2) * 10) / 10);
                          onUpdateShow({
                            ...show,
                            events: (show.events || []).map((ev) =>
                              ev.id === selectedEvent.id ? { ...ev, bpm: nextBpm, label: `BPM ${nextBpm}` } : ev
                            ),
                          });
                        }}
                      >
                        2×
                      </button>
                      <button
                        className="inspector-seg-btn"
                        style={{ color: '#22d3ee' }}
                        onClick={() => {
                          const target = selectedEvent.bpm ?? 128;
                          midiEngine.sendBpmTapBurst(target, 4, `BPM ${target}`);
                          onToast?.(`Testing ${target} BPM sync`);
                        }}
                      >
                        Test
                      </button>
                    </div>
                  </div>
                )}

                {/* QUICK SWAP PICKER — swap this item for another in 1 click (or drag onto block) */}
                {selectedEvent.type === 'cue' && swapCatalog.cues.length > 0 && (
                  <div className="inspector-group fill-remaining">
                    <div className="inspector-group-label">
                      <span>Swap Look</span>
                      <span style={{ fontWeight: 500, opacity: 0.7 }}>or drag onto cue</span>
                    </div>
                    <input
                      className="input"
                      style={{ height: 24, fontSize: 11 }}
                      placeholder="Filter looks..."
                      value={swapSearch}
                      onChange={(e) => setSwapSearch(e.target.value)}
                    />
                    <div
                      ref={swapGridRef}
                      onScroll={updateSwapScrollFade}
                      className={`inspector-swap-grid ${swapScrollFade.top ? 'fade-top' : ''} ${swapScrollFade.bottom ? 'fade-bottom' : ''}`}
                    >
                      {swapCatalog.cues
                        .filter((c) => {
                          const q = swapSearch.trim().toLowerCase();
                          if (!q) return true;
                          return (
                            c.name.toLowerCase().includes(q) ||
                            c.category.toLowerCase().includes(q) ||
                            c.pageName.toLowerCase().includes(q)
                          );
                        })
                        .slice(0, 36)
                        .map((c) => {
                          const isCurrent = selectedEvent.page === c.page && selectedEvent.slot === c.slot;
                          return (
                            <button
                              key={`${c.page}_${c.slot}`}
                              type="button"
                              className={`inspector-swap-card ${isCurrent ? 'current' : ''}`}
                              onClick={() =>
                                swapEventInPlace(selectedEvent, {
                                  type: 'cue',
                                  lane: selectedEvent.lane || 'cues',
                                  page: c.page,
                                  slot: c.slot,
                                  category: c.category,
                                  label: c.name,
                                  color: c.color,
                                  fadeBeats: c.fadeBeats,
                                  delaySpread: c.delaySpread,
                                })
                              }
                              title={`Swap to ${c.name} (${c.pageName})`}
                            >
                              <CueDiagram sprite={c.sprite} width={104} height={40} />
                              <span style={{ fontSize: 10, fontWeight: 600, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {c.name}
                              </span>
                            </button>
                          );
                        })}
                    </div>
                  </div>
                )}

                {selectedEvent.type === 'hit' && swapCatalog.hits.length > 0 && (
                  <div className="inspector-group fill-remaining">
                    <div className="inspector-group-label">
                      <span>Swap HIT Pad</span>
                      <span style={{ fontWeight: 500, opacity: 0.7 }}>or drag onto block</span>
                    </div>
                    <div
                      ref={swapGridRef}
                      onScroll={updateSwapScrollFade}
                      className={`inspector-swap-grid ${swapScrollFade.top ? 'fade-top' : ''} ${swapScrollFade.bottom ? 'fade-bottom' : ''}`}
                    >
                      {swapCatalog.hits.map((h) => {
                        const isCurrent = selectedEvent.page === h.page && selectedEvent.hitIndex === h.hitIndex;
                        return (
                          <button
                            key={`${h.page}_${h.hitIndex}`}
                            type="button"
                            className={`inspector-swap-card ${isCurrent ? 'current' : ''}`}
                            onClick={() =>
                              swapEventInPlace(selectedEvent, {
                                type: 'hit',
                                lane: selectedEvent.lane || 'hits',
                                page: h.page,
                                hitIndex: h.hitIndex,
                                label: h.name,
                                color: '#06b6d4',
                              })
                            }
                          >
                            <CueDiagram sprite={h.sprite} width={104} height={36} />
                            <span style={{ fontSize: 10, fontWeight: 600, maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {h.name}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}

                {selectedEvent.type === 'color' && (
                  <div className="inspector-group">
                    <div className="inspector-group-label">Swap Color</div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 4 }}>
                      {COLOR_CHIPS.map((c) => (
                        <button
                          key={c.index}
                          type="button"
                          className={`inspector-seg-btn ${selectedEvent.colorIndex === c.index ? 'active' : ''}`}
                          style={{ height: 26, border: '1px solid var(--border)', gap: 4, padding: '0 4px' }}
                          onClick={() =>
                            swapEventInPlace(selectedEvent, {
                              type: 'color',
                              lane: selectedEvent.lane || 'colors',
                              colorIndex: c.index,
                              label: c.name,
                              color: c.hex,
                            })
                          }
                          title={c.name}
                        >
                          <span style={{ width: 9, height: 9, borderRadius: 99, background: c.hex, flexShrink: 0 }} />
                          <span style={{ fontSize: 9.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {c.name.split(' ')[0]}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {selectedEvent.type === 'fade' && (
                  <div className="inspector-group">
                    <div className="inspector-group-label">Swap Fade Preset</div>
                    <div className="inspector-seg">
                      {FADE_PRESETS.map((f) => (
                        <button
                          key={f.index}
                          type="button"
                          className={`inspector-seg-btn ${selectedEvent.fadeIndex === f.index ? 'active' : ''}`}
                          onClick={() =>
                            swapEventInPlace(selectedEvent, {
                              type: 'fade',
                              lane: selectedEvent.lane || 'fx',
                              fadeIndex: f.index,
                              label: `Fade: ${f.name}`,
                              color: '#8b5cf6',
                            })
                          }
                        >
                          {f.name.split(' ')[0]}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {selectedEvent.type === 'speed' && (
                  <div className="inspector-group">
                    <div className="inspector-group-label">Swap Speed</div>
                    <div className="inspector-seg">
                      {SPEED_PRESETS.map((s) => (
                        <button
                          key={s.index}
                          type="button"
                          className={`inspector-seg-btn ${selectedEvent.speedIndex === s.index ? 'active' : ''}`}
                          onClick={() =>
                            swapEventInPlace(selectedEvent, {
                              type: 'speed',
                              lane: selectedEvent.lane || 'fx',
                              speedIndex: s.index,
                              label: `Speed ${s.name}`,
                              color: '#6366f1',
                            })
                          }
                        >
                          {s.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}

                {selectedEvent.type === 'accent' && (
                  <div className="inspector-group">
                    <div className="inspector-group-label">Swap Accent</div>
                    <div className="inspector-seg">
                      {ACCENTS.map((a) => (
                        <button
                          key={a.index}
                          type="button"
                          className={`inspector-seg-btn ${selectedEvent.accentIndex === a.index ? 'active' : ''}`}
                          onClick={() =>
                            swapEventInPlace(selectedEvent, {
                              type: 'accent',
                              lane: selectedEvent.lane || 'hits',
                              accentIndex: a.index,
                              label: a.name,
                              color: a.color,
                            })
                          }
                        >
                          {a.id.toUpperCase()}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="inspector-pane-footer">
                <button className="btn btn-sm" style={{ flex: 1 }} onClick={() => midiEngine.triggerEvent(selectedEvent)}>
                  <Zap size={12} /> Audition
                </button>
                <button className="btn btn-sm btn-icon-sq" onClick={copySelectedEvent} title="Copy (Ctrl+C)">
                  <Copy size={12} />
                </button>
                {clipboardEvents.length > 0 && (
                  <button className="btn btn-sm btn-icon-sq" onClick={pasteClipboardEvent} title="Paste (Ctrl+V)">
                    <ClipboardPaste size={12} />
                  </button>
                )}
                <button
                  className="btn btn-sm btn-danger btn-icon-sq"
                  onClick={deleteSelectedEvents}
                  title="Delete"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </>
          ) : selectedSection ? (
            <>
              <div className="inspector-pane-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: 7, minWidth: 0 }}>
                  <span style={{ width: 8, height: 8, borderRadius: 2, background: selectedSection.color || '#38bdf8', flexShrink: 0 }} />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 9.5, fontWeight: 700, color: 'var(--text-2)', letterSpacing: '0.07em' }}>SECTION</div>
                    <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-0)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {selectedSection.name}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-icon"
                  style={{ width: 22, height: 22 }}
                  onClick={() => setSelectedSectionId(null)}
                  title="Close Inspector (Esc)"
                >
                  <X size={12} />
                </button>
              </div>

              <div className="inspector-pane-body">
                <div className="inspector-group">
                  <div className="inspector-kv">
                    <span className="inspector-kv-label">Name</span>
                    <input
                      className="input"
                      style={{ height: 24, fontSize: 11.5 }}
                      value={selectedSection.name}
                      onChange={(e) => {
                        const name = e.target.value;
                        const meta = getSectionTypeMeta(name);
                        updateSelectedSection({ name, color: meta.color });
                      }}
                    />
                  </div>
                  <div className="inspector-kv">
                    <span className="inspector-kv-label">Type</span>
                    <select
                      className="select"
                      style={{ height: 24, fontSize: 11 }}
                      value={selectedSection.role || 'heavy-verse'}
                      onChange={(e) => {
                        const meta = getSectionTypeMeta(e.target.value);
                        updateSelectedSection({
                          role: meta.id,
                          color: meta.color,
                          energy: meta.energy,
                          feel: meta.feel,
                          transition: meta.transition,
                          masterPct: meta.masterPct,
                        });
                      }}
                    >
                      {SECTION_TYPES.map((st) => (
                        <option key={st.id} value={st.id}>
                          {st.label} (E{st.energy})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="inspector-kv">
                    <span className="inspector-kv-label">Feel</span>
                    <div className="inspector-seg">
                      {[['half', '½×'], ['normal', '1×'], ['double', '2×']].map(([val, lbl]) => (
                        <button
                          key={val}
                          type="button"
                          className={`inspector-seg-btn ${(selectedSection.feel || 'normal') === val ? 'active' : ''}`}
                          onClick={() => updateSelectedSection({ feel: val })}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="inspector-kv">
                    <span className="inspector-kv-label">Entry</span>
                    <select
                      className="select"
                      style={{ height: 24, fontSize: 11 }}
                      value={selectedSection.transition || 'smooth'}
                      onChange={(e) => updateSelectedSection({ transition: e.target.value })}
                    >
                      <option value="smooth">Smooth</option>
                      <option value="fast">Fast (0.5bt)</option>
                      <option value="snap">⚡ Snap</option>
                      <option value="blackout-snap">BO + ⚡ Snap</option>
                      <option value="slow">Slow (8bt)</option>
                    </select>
                  </div>
                  <div className="inspector-kv">
                    <span className="inspector-kv-label">Color</span>
                    <select
                      className="select"
                      style={{ height: 24, fontSize: 11 }}
                      value={Number.isInteger(selectedSection.colorIndex) ? String(selectedSection.colorIndex) : 'auto'}
                      onChange={(e) =>
                        updateSelectedSection({
                          colorIndex: e.target.value === 'auto' ? null : Number(e.target.value),
                        })
                      }
                    >
                      <option value="auto">Theme Auto</option>
                      {COLOR_CHIPS.map((c) => (
                        <option key={c.index} value={String(c.index)}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="inspector-kv">
                    <span className="inspector-kv-label">BPM / GM%</span>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 4 }}>
                      <input
                        type="number"
                        className="input"
                        style={{ height: 24, fontSize: 11, textAlign: 'center' }}
                        min={40}
                        max={300}
                        step={0.5}
                        placeholder={`${show.bpm || 128}`}
                        value={selectedSection.bpm != null && Number.isFinite(Number(selectedSection.bpm)) ? selectedSection.bpm : ''}
                        onChange={(e) => {
                          const raw = e.target.value.trim();
                          updateSelectedSection({ bpm: raw ? Number(raw) : null });
                        }}
                        title="Optional BPM override"
                      />
                      <input
                        type="number"
                        className="input"
                        style={{ height: 24, fontSize: 11, textAlign: 'center' }}
                        min={0}
                        max={100}
                        step={5}
                        value={selectedSection.masterPct ?? 100}
                        onChange={(e) =>
                          updateSelectedSection({
                            masterPct: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                          })
                        }
                        title="Grand Master %"
                      />
                    </div>
                  </div>
                  <div className="inspector-kv">
                    <span className="inspector-kv-label">Note</span>
                    <input
                      className="input"
                      style={{ height: 24, fontSize: 11 }}
                      placeholder="Cue / lyric note..."
                      value={selectedSection.notes || ''}
                      onChange={(e) => updateSelectedSection({ notes: e.target.value })}
                    />
                  </div>
                </div>

                <div className="inspector-group">
                  <div className="inspector-seg">
                    <button className="inspector-seg-btn" onClick={() => copySectionEvents(selectedSection)}>
                      <Copy size={11} /> Copy Sec
                    </button>
                    <button
                      className={`inspector-seg-btn ${rippleSections ? 'active' : ''}`}
                      onClick={() => setRippleSections((v) => !v)}
                    >
                      <Link2 size={11} /> Ripple
                    </button>
                  </div>
                </div>
              </div>

              <div className="inspector-pane-footer">
                <button
                  className={`btn btn-sm ${loopRange?.start === selectedSection.start && loopRange?.end === selectedSection.end ? 'btn-primary' : ''}`}
                  style={{ flex: 1 }}
                  onClick={() => {
                    if (loopRange?.start === selectedSection.start && loopRange?.end === selectedSection.end) {
                      onLoopRangeChange?.(null);
                    } else {
                      onLoopRangeChange?.({
                        start: selectedSection.start,
                        end: selectedSection.end,
                        label: selectedSection.name,
                      });
                      onSeek(selectedSection.start);
                    }
                  }}
                >
                  <Repeat size={12} /> Loop
                </button>
                <button
                  className="btn btn-sm btn-primary"
                  style={{ flex: 1 }}
                  onClick={() =>
                    onAutoFillCues?.({
                      seed: plannerSeed,
                      themeId: plannerThemeId,
                      intensity: plannerIntensity,
                      layers: plannerLayers,
                      replaceSelectedLayers: true,
                      sectionIds: [selectedSection.id],
                    })
                  }
                >
                  <Wand2 size={12} /> Plan
                </button>
                <button
                  className="btn btn-sm btn-danger btn-icon-sq"
                  disabled={(show.sections || []).length <= 1}
                  onClick={() => deleteSection(selectedSection.id)}
                  title="Delete Section"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            </>
          ) : null}
        </aside>
      )}
      </div>

      {/* Clean Fixed Bottom Status & Zoom Bar */}
      <div className="inspector-bar">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 11.5, color: 'var(--text-2)' }}>
          <span>
            {tracks.length} tracks · {(show.sections || []).length} sections · {(storedShow.events || []).length} events
          </span>
          <button
            type="button"
            className="btn btn-sm"
            style={{ height: 22, padding: '0 8px', fontSize: 11 }}
            onClick={() => setShowShortcutsModal(true)}
            title="View Keyboard Shortcuts"
          >
            Shortcuts
          </button>
        </div>

        {/* Bottom-right Zoom Controls (always accessible) */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginLeft: 'auto', flexShrink: 0 }}>
          <div className="daw-cluster" style={{ gap: 6, padding: '2px 7px' }}>
            <button
              type="button"
              className="daw-led-btn"
              style={{ height: 18, padding: '0 3px' }}
              onClick={() => applyZoom((pxPerSecRef.current || 28) / 1.25)}
              title="Zoom Out (-)"
            >
              <ZoomOut size={11} color="var(--text-2)" />
            </button>
            <div style={{ width: 88, display: 'flex', alignItems: 'center' }}>
              <Slider
                value={[pxPerSec]}
                min={8}
                max={300}
                step={1}
                onValueChange={([v]) => applyZoom(v)}
                title="Timeline Zoom (Ctrl/Alt + Scroll Wheel, or + / -)"
              />
            </div>
            <button
              type="button"
              className="daw-led-btn"
              style={{ height: 18, padding: '0 3px' }}
              onClick={() => applyZoom((pxPerSecRef.current || 28) * 1.25)}
              title="Zoom In (+)"
            >
              <ZoomIn size={11} color="var(--text-2)" />
            </button>
            <button
              className="daw-led-btn"
              style={{ height: 18, padding: '0 5px' }}
              onClick={handleFitZoom}
              title="Fit entire song in window (0)"
            >
              <Maximize2 size={10} />
            </button>
          </div>
        </div>
      </div>

      <Dialog open={showShortcutsModal} onClose={() => setShowShortcutsModal(false)} className="w-[460px]">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <div>
            <h3 style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-0)' }}>Keyboard Shortcuts</h3>
            <p style={{ fontSize: 11.5, color: 'var(--text-1)', marginTop: 2 }}>
              Quick controls for editing and navigating the timeline.
            </p>
          </div>
          <button className="btn btn-icon" onClick={() => setShowShortcutsModal(false)}>
            <X size={14} />
          </button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', rowGap: 8, columnGap: 16, fontSize: 12 }}>
          {[
            ['Save Show', 'Ctrl+S'],
            ['Play / Pause', 'Space'],
            ['Rewind to Start', 'Home'],
            ['Undo / Redo', 'Ctrl+Z / Ctrl+Y'],
            ['Copy / Paste Selected', 'Ctrl+C / Ctrl+V'],
            ['Delete Selected', 'Delete / Backspace'],
            ['Previous / Next Section', '[ / ]'],
            ['Split Section at Playhead', 'X'],
            ['Blade Tool On / Off', 'C'],
            ['Split Selected at Playhead', 'Shift+C'],
            ['Drop Timing Marker', 'M'],
            ['Instant Breakdown Snap', 'B'],
            ['Toggle Section Loop', 'L'],
            ['Snap Selected to Playhead', 'S'],
            ['Pre-roll Cue Fade to Playhead', 'E'],
            ['Select All Items', 'Ctrl+A'],
            ['Multi-Select Items', 'Ctrl+Click · Shift+Click · Box Drag'],
            ['Duplicate Selected', 'Ctrl+D'],
            ['Zoom Timeline', 'Ctrl/Alt + Scroll · + / -'],
            ['Fit Song to View', '0'],
            ['Horizontal Scroll / Pan', 'Shift+Scroll · Middle-Drag'],
            ['Free-Snap While Dragging or Cutting', 'Hold Alt'],
          ].map(([label, keys]) => (
            <React.Fragment key={label}>
              <span style={{ color: 'var(--text-1)' }}>{label}</span>
              <kbd className="native-kbd" style={{ justifySelf: 'end' }}>{keys}</kbd>
            </React.Fragment>
          ))}
        </div>
      </Dialog>

      <Dialog open={showSectionModal} onClose={() => setShowSectionModal(false)} className="w-[560px]">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-0)' }}>Import External Song Sections</h3>
                <p style={{ fontSize: 11.5, color: 'var(--text-1)', marginTop: 2 }}>
                  Load a <code>.sections.json</code>, Audacity <code>.txt</code> label track, DAW{' '}
                  <code>.csv</code>, or paste timestamps directly below.
                </p>
              </div>
              <button className="btn btn-icon" onClick={() => setShowSectionModal(false)}>
                <X size={14} />
              </button>
            </div>

            <div style={{ display: 'flex', gap: 8 }}>
              <button className="btn btn-primary" onClick={handleBrowseSectionsFile}>
                <FileText size={14} />
                Browse Section File (.json / .txt / .csv)
              </button>
            </div>

            <textarea
              className="input"
              style={{
                width: '100%',
                height: 200,
                fontFamily: 'Cascadia Mono, Consolas, monospace',
                fontSize: 12,
                resize: 'vertical',
                padding: 10,
                lineHeight: 1.45,
              }}
              placeholder={`Paste timestamps, Audacity labels, CSV, or JSON here, e.g.:\n0:00 - 0:18 Synth Intro\n0:18 - 0:28 Intro Drop\n0:28 - 0:38 Main Riff\n0:38 - 0:57 Verse 1\n1:05 - 1:27 Chorus 1`}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
            />

            {sectionError && (
              <div style={{ color: '#fda4af', fontSize: 12, fontWeight: 600 }}>{sectionError}</div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn" onClick={() => setShowSectionModal(false)}>
                Cancel
              </button>
              <button
                className="btn btn-emerald"
                disabled={!pasteText.trim()}
                onClick={handleApplyPastedSections}
              >
                Apply Pasted Sections
              </button>
            </div>
      </Dialog>

      <Dialog open={showPlanModal} onClose={() => setShowPlanModal(false)} className="w-[620px]">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-0)' }}>Import Song Plan (.kplan.json)</h3>
                <p style={{ fontSize: 11.5, color: 'var(--text-1)', marginTop: 2 }}>
                  Load a <code>.kplan.json</code> or <code>.kshow.json</code> file (or paste JSON) with sections,
                  Kohada LX cues, HIT pads, accents, color overrides, and FX.
                </p>
              </div>
              <button className="btn btn-icon" onClick={() => setShowPlanModal(false)}>
                <X size={14} />
              </button>
            </div>

            <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <button className="btn btn-primary" onClick={handleBrowsePlanFile}>
                <FileJson size={14} />
                Browse Song Plan (.kplan.json / .json)
              </button>

              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--text-1)' }}>
                <span>Mode:</span>
                <select
                  className="select"
                  value={planImportMode}
                  onChange={(e) => setPlanImportMode(e.target.value as 'replace' | 'merge')}
                >
                  <option value="replace">Replace Sections &amp; Events</option>
                  <option value="merge">Merge Events (Keep Existing)</option>
                </select>
              </div>
            </div>

            <textarea
              className="input"
              style={{
                width: '100%',
                height: 200,
                fontFamily: 'Cascadia Mono, Consolas, monospace',
                fontSize: 12,
                resize: 'vertical',
                padding: 10,
                lineHeight: 1.45,
              }}
              placeholder={`Paste a Kohada Song Plan JSON here, e.g.:\n{\n  "title": "My Song",\n  "bpm": 140,\n  "sections": [{ "name": "Intro", "start": "0:00", "end": "0:16" }],\n  "events": [\n    { "type": "cue", "time": "0:00", "cueName": "BLUE ALCOVE" },\n    { "type": "color", "time": "0:16", "colorName": "Cyan" },\n    { "type": "accent", "time": "0:31", "duration": 1.0, "accent": "strobe" }\n  ]\n}`}
              value={planPasteText}
              onChange={(e) => {
                setPlanPasteText(e.target.value);
                setPlanError('');
              }}
            />

            {planPreview?.ok && (
              <div
                style={{
                  fontSize: 12,
                  color: '#86efac',
                  background: 'rgba(16, 185, 129, 0.12)',
                  border: '1px solid rgba(16, 185, 129, 0.35)',
                  borderRadius: 6,
                  padding: '7px 10px',
                }}
              >
                Ready to import: <strong>{planPreview.plan.summary.sections}</strong> sections ·{' '}
                <strong>{planPreview.plan.summary.counts.cue}</strong> cues ·{' '}
                <strong>{planPreview.plan.summary.counts.hit}</strong> HITs ·{' '}
                <strong>{planPreview.plan.summary.counts.accent}</strong> accents ·{' '}
                <strong>{planPreview.plan.summary.counts.color}</strong> colors ·{' '}
                <strong>
                  {planPreview.plan.summary.counts.fade +
                    planPreview.plan.summary.counts.speed +
                    planPreview.plan.summary.counts.master +
                    planPreview.plan.summary.counts.mute +
                    planPreview.plan.summary.counts.release}
                </strong>{' '}
                FX
                {planPreview.plan.bpm ? ` · ${planPreview.plan.bpm} BPM` : ''}
              </div>
            )}

            {(planError || (planPreview && !planPreview.ok)) && (
              <div style={{ color: '#fda4af', fontSize: 12, fontWeight: 600 }}>
                {planError || (planPreview && !planPreview.ok ? planPreview.error : '')}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn" onClick={() => setShowPlanModal(false)}>
                Cancel
              </button>
              <button
                className="btn btn-emerald"
                disabled={!planPreview?.ok}
                onClick={handleApplyPastedPlan}
              >
                Apply Song Plan
              </button>
            </div>
      </Dialog>

      <Dialog open={showFoundationModal} onClose={() => setShowFoundationModal(false)} className="w-[640px]">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ fontSize: 15, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 7, color: 'var(--text-0)' }}>
                  <Wand2 size={15} color="var(--accent)" />
                  Song Foundation Planner — {show.title || 'Active Song'}
                </h3>
                <p style={{ fontSize: 11.5, color: 'var(--text-1)', marginTop: 2 }}>
                  {plannerAnalysis ? 'Audio analyzed' : 'Using section settings only'} · {planSections?.length || 0} sections · {planBpm} BPM
                  {plannerAnalysis && planBpm === plannerAnalysis.bpm && plannerAnalysis.music.tempos.slice(1).map(t => ' → ' + t.bpm)}
                  {plannerAnalysis && !plannerAnalysis.music.beats.length && ' · Weak pulse, check BPM'}
                </p>
              </div>
              <button className="btn btn-icon" onClick={() => setShowFoundationModal(false)}>
                <X size={14} />
              </button>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, fontSize: 12 }}>
              {plannerAnalysis && show.sections === plannerAnalysis.sections && show.bpm === plannerAnalysis.bpm ? (
                <span style={{ color: 'var(--text-1)' }}>Using detected timing · Edit sections in Cue Sheet</span>
              ) : plannerAnalysis && (
                <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                  <input type="checkbox" checked={useDetected} onChange={e => setUseDetected(e.target.checked)} />
                  Replace sections &amp; BPM with detected map ({plannerAnalysis.sections.length} · {plannerAnalysis.bpm} BPM)
                </label>
              )}
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <label>Take <input type="number" min={1} max={99999} value={plannerSeed}
                  style={{ width: 62, border: '1px solid var(--border-hi)', borderRadius: 4, padding: '3px 5px', background: 'var(--bg-0)' }}
                  onChange={e => setPlannerSeed(Math.max(1, Math.min(99999, Math.floor(Number(e.target.value) || 1))))} /></label>
                <button className="btn btn-sm" onClick={() => setPlannerSeed(n => n % 99999 + 1)}>Re-roll</button>
              </div>
            </div>

            {/* Color Arc Theme Picker */}
            <div>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-1)', marginBottom: 6, letterSpacing: 0.5 }}>
                COLOR ARC THEME
              </div>
              <div className="planner-theme-grid">
                {METAL_THEMES.map((t) => {
                  const active = plannerThemeId === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      className={`planner-theme-card ${active ? 'active' : ''}`}
                      onClick={() => setPlannerThemeId(t.id)}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                        <span style={{ fontWeight: 700, fontSize: 12, color: 'var(--text-0)' }}>{t.name}</span>
                        <div style={{ display: 'flex', gap: 3 }}>
                          {t.swatches.map((hex, i) => (
                            <span
                              key={i}
                              style={{
                                width: 9,
                                height: 9,
                                borderRadius: '50%',
                                background: hex,
                                border: '1px solid rgba(255,255,255,0.25)',
                              }}
                            />
                          ))}
                        </div>
                      </div>
                      <span style={{ fontSize: 10.5, color: 'var(--text-1)', lineHeight: 1.35, textAlign: 'left' }}>
                        {t.desc}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Intensity Preset */}
            <div>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--text-1)', marginBottom: 6, letterSpacing: 0.5 }}>
                SONG INTENSITY
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 7 }}>
                {INTENSITY_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`planner-theme-card ${plannerIntensity === p.id ? 'active' : ''}`}
                    onClick={() => setPlannerIntensity(p.id)}
                  >
                    <span style={{ fontWeight: 700, fontSize: 12, color: 'var(--text-0)' }}>{p.label}</span>
                    <span style={{ fontSize: 10.5, color: 'var(--text-1)', lineHeight: 1.3, textAlign: 'left' }}>
                      {p.desc}
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* Selective Layers */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 12 }}>
                {([
                  ['cues', 'Main Cues'],
                  ['hits', 'HITs & Strobes'],
                  ['colors', 'Color Arc'],
                  ['fx', 'FX / Speed / GM'],
                ] as const).map(([key, label]) => (
                  <label key={key} style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer', color: 'var(--text-0)' }}>
                    <input
                      type="checkbox"
                      checked={!!plannerLayers[key]}
                      onChange={(e) => setPlannerLayers((prev) => ({ ...prev, [key]: e.target.checked }))}
                    />
                    {label}
                  </label>
                ))}
              </div>

              <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer', fontSize: 11.5, color: 'var(--text-1)' }}>
                <input
                  type="checkbox"
                  checked={plannerReplace}
                  onChange={(e) => setPlannerReplace(e.target.checked)}
                />
                Replace selected layers
              </label>
            </div>

            {(!kohadaShow?.pages?.length || kohadaShow.showName === 'Generic Kohada Grid') && (
              <p role="alert">Load your Kohada LX show asset to plan with the venue’s cues.</p>
            )}
            {foundationPreview && (
              <div
                style={{
                  fontSize: 12,
                  color: 'var(--text-0)',
                  background: 'var(--bg-0)',
                  border: '1px solid var(--border-hi)',
                  borderRadius: 6,
                  padding: '8px 11px',
                }}
              >
                {plannerAnalysis && preview && (
                  <svg width="100%" height={42} viewBox="0 0 560 42" preserveAspectRatio="none" role="img"
                    aria-label="Song energy with planned cue changes and impacts">
                    <title>Energy in blue, cue changes in their row colors, HITs and accents below</title>
                    <polygon fill="#38bdf841" points={'0,32 ' + plannerAnalysis.music.contour.map((p, i, a) =>
                      (560 * i / a.length).toFixed(1) + ',' + (32 - p.energy * 31).toFixed(1)).join(' ') + ' 560,32'} />
                    {preview.events.map(e => {
                      if (!['cue', 'hit', 'accent'].includes(e.type)) return null;
                      const x = e.time / (show.duration || 1) * 560;
                      return <line key={e.id} x1={x} x2={x} y1={e.type === 'cue' ? 3 : 35} y2={e.type === 'cue' ? 32 : 40}
                        stroke={e.color || 'currentColor'} strokeWidth={1.5}><title>{formatTime(e.time)} · {e.label}</title></line>;
                    })}
                  </svg>
                )}
                <strong>{foundationPreview.cues}</strong> cues ·{' '}
                <strong>{foundationPreview.hits}</strong> HITs &amp; accents ·{' '}
                <strong>{foundationPreview.colors}</strong> color shifts ·{' '}
                <strong>{foundationPreview.fx}</strong> FX/Master events (<strong>{foundationPreview.total}</strong> total)
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
              <button className="btn" onClick={() => setShowFoundationModal(false)}>
                Cancel
              </button>
              <button
                className="btn btn-primary"
                disabled={!foundationPreview || foundationPreview.total === 0}
                onClick={() => {
                  onAutoFillCues?.({
                    seed: plannerSeed,
                    useDetected,
                    themeId: plannerThemeId,
                    intensity: plannerIntensity,
                    layers: plannerLayers,
                    replaceSelectedLayers: plannerReplace,
                  });
                  setShowFoundationModal(false);
                }}
              >
                <Wand2 size={13} />
                Generate Song Foundation
              </button>
            </div>
      </Dialog>

      {showCueSheetModal && (
        <CueSheetModal
          show={storedShow}
          themeId={plannerThemeId}
          intensity={plannerIntensity}
          onSelectTheme={setPlannerThemeId}
          onUpdateSections={(nextSections) => onUpdateShow({ ...show, sections: nextSections })}
          onSeekAndSelect={(sec) => {
            setSelectedSectionId(sec.id);
            onSelectEvent(null);
            setSelectedEventIds([]);
            seekAndFollow(sec.start);
          }}
          onPlanSection={(secId, theme) =>
            onAutoFillCues?.({
              seed: plannerSeed,
              themeId: theme || plannerThemeId,
              intensity: plannerIntensity,
              layers: plannerLayers,
              replaceSelectedLayers: true,
              sectionIds: [secId],
            })
          }
          onPlanAll={(theme, inten) =>
            onAutoFillCues?.({
              seed: plannerSeed,
              themeId: theme || plannerThemeId,
              intensity: inten || plannerIntensity,
              layers: plannerLayers,
              replaceSelectedLayers: true,
            })
          }
          onClose={() => setShowCueSheetModal(false)}
        />
      )}

      {showPreflightModal && (
        <PreflightModal
          report={preflightReport}
          onJumpToTime={(t) => seekAndFollow(t)}
          onFixIssue={(issue) => {
            const fixedEvents = applyPreflightFix(show, issue);
            onUpdateShow({ ...show, events: fixedEvents });
            onToast?.(`Fixed: ${issue.title}`);
          }}
          onFixAll={() => {
            let current = show;
            for (const issue of preflightReport.issues) {
              if (!issue.fixable || issue.fixAlone) continue;
              current = { ...current, events: applyPreflightFix(current, issue) };
            }
            onUpdateShow(current);
            onToast?.('Applied all preflight auto-fixes!');
          }}
          onClose={() => setShowPreflightModal(false)}
        />
      )}
    </div>
  );
}
