import React, { useState, useMemo } from 'react';
import {
  ListMusic,
  Play,
  Pause,
  Square,
  SkipBack,
  SkipForward,
  Plus,
  Save,
  Trash2,
  Download,
  Upload,
  Music,
  Coffee,
  Waves,
  Sparkles,
  Volume2,
  VolumeX,
  Sun,
  ShieldAlert,
  RotateCcw,
  ArrowUp,
  ArrowDown,
  Copy,
  Edit3,
  Zap,
  Clock,
  FolderOpen,
  X,
  GripVertical,
  Repeat,
  Hand,
} from 'lucide-react';
import { midiEngine } from '../lib/kohadaMidi';
import { triggerSetlistLightAction, type SetlistPlayerSnapshot } from '../lib/setlistPlayer';
import CueDiagram from './CueDiagram';
import ResizeHandle, { usePersistedSize } from './ResizeHandle';
import type {
  KohadaCue,
  KohadaShowAsset,
  KohadaSprite,
  SetlistData,
  SetlistItem,
  SetlistLightAction,
  ShowData,
} from '../types/kohada';

const ITEM_META: Record<string, { label: string; color: string; icon: typeof Music }> = {
  song: { label: 'SONG', color: '#38bdf8', icon: Music },
  break: { label: 'BREAK', color: '#f59e0b', icon: Coffee },
  ambient: { label: 'AMBIENT', color: '#10b981', icon: Waves },
  transition: { label: 'TRANSITION', color: '#a855f7', icon: Sparkles },
};

const TRANSITION_MODES = [
  { id: 'crossfade', label: 'Crossfade', short: '⇄ Crossfade' },
  { id: 'fade_out_in', label: 'Fade Out → In', short: '↘↗ Fade Out/In' },
  { id: 'cut', label: 'Instant Cut', short: '⚡ Cut' },
  { id: 'manual', label: 'Manual Wait (Operator)', short: '⏸ Manual Hold' },
];

const LIGHT_ACTION_KINDS = [
  { id: 'none', label: 'No Light Change' },
  { id: 'cue', label: 'Specific Kohada Cue...' },
  { id: 'white', label: 'WHITE (House Lights)' },
  { id: 'blackout', label: 'BLACKOUT' },
  { id: 'strobe', label: 'STROBE (2s Burst)' },
  { id: 'release', label: 'RELEASE ALL' },
  { id: 'fade_slow', label: 'Set Fade: SLOW (8 bt)' },
  { id: 'fade_snap', label: 'Set Fade: SNAP (0 bt)' },
];

function fmtSec(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const total = Math.round(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function createEmptySetlist(): SetlistData {
  return {
    id: `setlist_${Date.now()}`,
    title: 'Untitled Setlist',
    description: '',
    items: [],
    updatedAt: Date.now(),
  };
}

function makeItemId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

export interface SetlistViewProps {
  setlists: SetlistData[];
  activeSetlist: SetlistData | null;
  onSelectSetlist: (sl: SetlistData) => void;
  onUpdateSetlist: (sl: SetlistData) => void;
  onSaveSetlist: (sl: SetlistData | null) => void;
  onNewSetlist: () => void;
  onDeleteSetlist: (id: string) => void;
  onExportSetlist: (sl: SetlistData | null) => void;
  onImportSetlist: () => void;
  savedShows: ShowData[];
  kohadaShow: KohadaShowAsset | null;
  playerState: SetlistPlayerSnapshot | null;
  onPlayItem: (idx: number) => void;
  onPlayPause: () => void;
  onStop: () => void;
  onNext: () => void;
  onPrev: () => void;
  onEditShow: (show: ShowData) => void;
  volume: number;
  muted: boolean;
  onVolumeChange: (vol: number) => void;
  onToggleMute: () => void;
  onToast?: (msg: string) => void;
}

export default function SetlistView({
  setlists,
  activeSetlist,
  onSelectSetlist,
  onUpdateSetlist,
  onSaveSetlist,
  onNewSetlist,
  onDeleteSetlist,
  onExportSetlist,
  onImportSetlist,
  savedShows,
  kohadaShow,
  playerState,
  onPlayItem,
  onPlayPause,
  onStop,
  onNext,
  onPrev,
  onEditShow,
  volume,
  muted,
  onVolumeChange,
  onToggleMute,
  onToast,
}: SetlistViewProps) {
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [dragOverIndex, setDragOverIndex] = useState<number | null>(null);
  const [showFilter, setShowFilter] = useState('');

  // Resizable sections (persisted)
  const [leftWidth, setLeftWidth, resetLeftWidth] = usePersistedSize('sl_left_w', 295, 220, 480);
  const [rightWidth, setRightWidth, resetRightWidth] = usePersistedSize('sl_right_w', 330, 250, 520);
  const [deckHeight, setDeckHeight, resetDeckHeight] = usePersistedSize('sl_deck_h', 142, 108, 220);

  const items: SetlistItem[] = activeSetlist?.items || [];
  const showsById = useMemo(
    () => new Map<string, ShowData>((savedShows || []).map((s) => [s.id, s])),
    [savedShows]
  );

  // Flatten all Kohada cues for the lighting action cue picker
  const allCues = useMemo(() => {
    const out: KohadaCue[] = [];
    for (const p of kohadaShow?.pages || []) {
      for (const c of p.cues || []) {
        if (!c.empty) out.push(c);
      }
    }
    return out;
  }, [kohadaShow]);

  const selectedItem = items.find((it) => it.id === selectedItemId) || items[0] || null;

  const totalRuntime = useMemo(() => {
    return items.reduce((acc, it) => {
      if (it.type === 'song') {
        const s = it.showId ? showsById.get(it.showId) : undefined;
        return acc + (s?.duration || it.duration || 0);
      }
      return acc + (it.duration || 0);
    }, 0);
  }, [items, showsById]);

  const mutateItems = (updater: (list: SetlistItem[]) => SetlistItem[]) => {
    if (!activeSetlist) return;
    const nextItems = updater(items);
    onUpdateSetlist({ ...activeSetlist, items: nextItems });
  };

  const updateSelectedItem = (patch: Partial<SetlistItem>) => {
    if (!selectedItem) return;
    mutateItems((list) =>
      list.map((it) => (it.id === selectedItem.id ? { ...it, ...patch } : it))
    );
  };

  const addSongItem = (show: ShowData) => {
    const newItem: SetlistItem = {
      id: makeItemId('song'),
      type: 'song',
      showId: show.id,
      title: show.title || 'Untitled Show',
      audioPath: show.audioPath || '',
      audioName: show.audioName || '',
      duration: show.duration || 0,
      bpm: show.bpm || 128,
      gain: 1.0,
      transition: { mode: 'crossfade', durationSec: 3, lightAction: { kind: 'none' } },
      notes: '',
    };
    mutateItems((list) => [...list, newItem]);
    setSelectedItemId(newItem.id);
  };

  const addSegment = (type: 'break' | 'ambient' | 'transition') => {
    let newItem: SetlistItem;
    if (type === 'break') {
      newItem = {
        id: makeItemId('brk'),
        type: 'break',
        title: 'Crowd Break / Intermission',
        duration: 60,
        holdUntilNext: false,
        audioPath: '',
        audioName: '',
        loop: true,
        volume: 0.55,
        lightingAction: { kind: 'white' },
        transition: { mode: 'crossfade', durationSec: 2.5, lightAction: { kind: 'none' } },
        notes: 'House lights up — crowd break before next track',
      };
    } else if (type === 'ambient') {
      newItem = {
        id: makeItemId('amb'),
        type: 'ambient',
        title: 'Ambient Atmosphere Bed',
        duration: 45,
        holdUntilNext: true,
        audioPath: '',
        audioName: '',
        loop: true,
        volume: 0.65,
        lightingAction: { kind: 'release' },
        transition: { mode: 'crossfade', durationSec: 3, lightAction: { kind: 'none' } },
        notes: 'Loops until operator triggers next song',
      };
    } else {
      newItem = {
        id: makeItemId('trn'),
        type: 'transition',
        title: 'Riser / Stage Transition',
        duration: 4,
        holdUntilNext: false,
        audioPath: '',
        audioName: '',
        loop: false,
        volume: 0.9,
        lightingAction: { kind: 'blackout' },
        transition: { mode: 'cut', durationSec: 0, lightAction: { kind: 'none' } },
        notes: 'Short stinger / lighting reset into next song',
      };
    }
    mutateItems((list) => [...list, newItem]);
    setSelectedItemId(newItem.id);
  };

  const duplicateItem = (item: SetlistItem) => {
    const copy: SetlistItem = {
      ...item,
      id: makeItemId(item.type.slice(0, 3)),
      title: `${item.title} (Copy)`,
      transition: item.transition ? { ...item.transition } : undefined,
      lightingAction: item.lightingAction ? { ...item.lightingAction } : undefined,
    };
    const idx = items.findIndex((x) => x.id === item.id);
    mutateItems((list) => [...list.slice(0, idx + 1), copy, ...list.slice(idx + 1)]);
    setSelectedItemId(copy.id);
  };

  const removeItem = (id: string) => {
    mutateItems((list) => list.filter((x) => x.id !== id));
    if (selectedItemId === id) setSelectedItemId(null);
  };

  const moveItem = (fromIdx: number, toIdx: number) => {
    if (toIdx < 0 || toIdx >= items.length || fromIdx === toIdx) return;
    mutateItems((list) => {
      const next = [...list];
      const [moved] = next.splice(fromIdx, 1);
      next.splice(toIdx, 0, moved);
      return next;
    });
  };

  const pickAudioForSelected = async () => {
    if (!selectedItem || selectedItem.type === 'song') return;
    const picked = await window.kohadaAPI?.openAudioDialog();
    if (!picked) return;
    updateSelectedItem({
      audioPath: picked.filePath,
      audioName: picked.fileName,
    });
    onToast?.(`Attached audio "${picked.fileName}"`);
  };

  const resolveCueSprite = (action: SetlistLightAction | null | undefined): KohadaSprite | null => {
    if (!action || action.kind !== 'cue' || !kohadaShow?.pages) return null;
    const p = kohadaShow.pages[action.page ?? 0];
    return p?.cues?.[action.slot ?? 0]?.sprite || null;
  };

  const filteredShows = useMemo(() => {
    const q = showFilter.trim().toLowerCase();
    if (!q) return savedShows || [];
    return (savedShows || []).filter(
      (s) =>
        (s.title || '').toLowerCase().includes(q) ||
        (s.audioName || '').toLowerCase().includes(q)
    );
  }, [savedShows, showFilter]);

  const isThisSetlistActive = playerState?.setlistId === activeSetlist?.id;
  const isPlaying = isThisSetlistActive && playerState?.isPlaying;
  const waitingForNext = isThisSetlistActive && playerState?.waitingForNext;
  const activeIdx = isThisSetlistActive ? playerState?.activeIndex ?? -1 : -1;
  const activePlayItem = isThisSetlistActive ? playerState?.activeItem : null;
  const nextPlayItem = isThisSetlistActive ? playerState?.nextItem : null;
  const itemPct =
    isThisSetlistActive && playerState && playerState.itemDuration > 0
      ? Math.min(100, (playerState.itemTime / playerState.itemDuration) * 100)
      : 0;

  return (
    <div className="setlist-shell">
      {/* LEFT PANE: Setlist Library + Add Songs & Segments */}
      <aside className="setlist-pane setlist-left" style={{ width: leftWidth }}>
        <div className="setlist-pane-header">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontWeight: 800, fontSize: 13, display: 'flex', alignItems: 'center', gap: 6 }}>
              <ListMusic size={15} color="#38bdf8" />
              Setlists ({setlists.length})
            </span>
            <div style={{ display: 'flex', gap: 4 }}>
              <button className="btn btn-sm" onClick={onImportSetlist} title="Import .ksetlist.json">
                <Upload size={12} />
              </button>
              <button className="btn btn-sm btn-primary" onClick={onNewSetlist} title="Create New Setlist">
                <Plus size={12} />
                New
              </button>
            </div>
          </div>

          <div className="setlist-saved-list">
            {setlists.length === 0 ? (
              <div style={{ fontSize: 11.5, color: '#64748b', padding: '6px 4px' }}>
                No saved setlists yet. Build one and click Save!
              </div>
            ) : (
              setlists.map((sl) => {
                const active = sl.id === activeSetlist?.id;
                return (
                  <div
                    key={sl.id}
                    className={`setlist-saved-row ${active ? 'active' : ''}`}
                    onClick={() => {
                      onSelectSetlist(sl);
                      setSelectedItemId(sl.items?.[0]?.id || null);
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div className="setlist-saved-title">{sl.title || 'Untitled Setlist'}</div>
                      <div style={{ fontSize: 10, color: '#64748b' }}>
                        {(sl.items || []).length} items
                      </div>
                    </div>
                    <button
                      className="track-mini-btn danger"
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteSetlist(sl.id);
                      }}
                      title="Delete Setlist"
                    >
                      <Trash2 size={11} />
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Add Non-Song Segments */}
        <div className="setlist-add-section">
          <div className="cat-group-label" style={{ color: '#94a3b8' }}>
            <span>Add Stage Segments</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <button className="setlist-add-btn" onClick={() => addSegment('break')}>
              <Coffee size={14} color="#f59e0b" />
              <div style={{ textAlign: 'left', flex: 1 }}>
                <div style={{ fontWeight: 700, fontSize: 12 }}>Add Break / Intermission</div>
                <div style={{ fontSize: 10, color: '#64748b' }}>Timed or manual hold + house lights</div>
              </div>
              <Plus size={13} color="#94a3b8" />
            </button>

            <button className="setlist-add-btn" onClick={() => addSegment('ambient')}>
              <Waves size={14} color="#10b981" />
              <div style={{ textAlign: 'left', flex: 1 }}>
                <div style={{ fontWeight: 700, fontSize: 12 }}>Add Ambient Sound</div>
                <div style={{ fontSize: 10, color: '#64748b' }}>Looping crowd / pad bed + mood cue</div>
              </div>
              <Plus size={13} color="#94a3b8" />
            </button>

            <button className="setlist-add-btn" onClick={() => addSegment('transition')}>
              <Sparkles size={14} color="#a855f7" />
              <div style={{ textAlign: 'left', flex: 1 }}>
                <div style={{ fontWeight: 700, fontSize: 12 }}>Add Transition / Stinger</div>
                <div style={{ fontSize: 10, color: '#64748b' }}>Riser SFX, blackout, strobe, or cue</div>
              </div>
              <Plus size={13} color="#94a3b8" />
            </button>
          </div>
        </div>

        {/* Add Saved Shows */}
        <div className="setlist-shows-picker">
          <div className="cat-group-label" style={{ color: '#38bdf8' }}>
            <span>Saved Shows ({filteredShows.length})</span>
          </div>
          <input
            className="input"
            style={{ width: '100%', marginBottom: 6 }}
            placeholder="Filter saved shows..."
            value={showFilter}
            onChange={(e) => setShowFilter(e.target.value)}
          />
          <div className="setlist-shows-scroll">
            {filteredShows.length === 0 ? (
              <div style={{ fontSize: 11.5, color: '#64748b', padding: 8, textAlign: 'center' }}>
                Save songs from the Timeline Editor to add them to a setlist.
              </div>
            ) : (
              filteredShows.map((s) => (
                <div key={s.id} className="setlist-show-pick-row">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div
                      style={{
                        fontSize: 12,
                        fontWeight: 700,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {s.title}
                    </div>
                    <div style={{ fontSize: 10, color: '#64748b' }}>
                      {fmtSec(s.duration || 0)} · {s.bpm || 128} BPM · {(s.events || []).length} cues
                    </div>
                  </div>
                  <button
                    className="btn btn-sm btn-primary"
                    onClick={() => addSongItem(s)}
                    title={`Add "${s.title}" to setlist`}
                  >
                    <Plus size={12} />
                  </button>
                </div>
              ))
            )}
          </div>
        </div>
      </aside>

      <ResizeHandle
        direction="horizontal"
        onDelta={(d) => setLeftWidth((w) => w + d)}
        onReset={resetLeftWidth}
        title="Drag to resize Setlist Library pane · Double-click to reset"
      />

      {/* CENTER PANE: Live Setlist Deck + Ordered Queue */}
      <section className="setlist-center">
        {/* Live Setlist Deck (Resizable Height) */}
        <div className="setlist-live-deck" style={{ height: deckHeight, minHeight: deckHeight }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
              <div className="stage-preview-frame" style={{ flexShrink: 0 }}>
                <CueDiagram
                  sprite={playerState?.liveStageState?.activeSprite || null}
                  width={Math.round(Math.max(54, deckHeight - 66) * 1.8)}
                  height={Math.max(54, deckHeight - 66)}
                  colorTint={playerState?.liveStageState?.colorTint || null}
                  masterPct={playerState?.liveStageState?.masterPct ?? 100}
                  blackout={!!playerState?.liveStageState?.blackout}
                  whiteHouse={!!playerState?.liveStageState?.whiteHouse}
                  strobe={!!playerState?.liveStageState?.strobe}
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                <button
                  className="btn btn-icon"
                  disabled={!items.length || activeIdx <= 0}
                  onClick={onPrev}
                  title="Previous Item"
                >
                  <SkipBack size={14} />
                </button>
                <button
                  className={`btn ${isPlaying ? 'btn-danger' : 'btn-emerald'}`}
                  style={{ height: 36, padding: '0 14px' }}
                  disabled={!items.length}
                  onClick={onPlayPause}
                >
                  {isPlaying ? <Pause size={15} /> : <Play size={15} />}
                  {isPlaying ? 'PAUSE' : waitingForNext ? 'CONTINUE' : 'PLAY SET'}
                </button>
                <button
                  className="btn btn-icon"
                  disabled={!isThisSetlistActive}
                  onClick={onStop}
                  title="Stop Setlist"
                >
                  <Square size={13} />
                </button>
                <button
                  className={`btn ${waitingForNext || activePlayItem?.holdUntilNext ? 'btn-primary pulse-next' : ''}`}
                  style={{ height: 36, padding: '0 12px' }}
                  disabled={!items.length || (activeIdx >= items.length - 1 && isThisSetlistActive)}
                  onClick={onNext}
                  title="Advance to Next Item (crossfades if configured)"
                >
                  NEXT
                  <SkipForward size={14} />
                </button>
              </div>

              <div style={{ minWidth: 0 }}>
                <div
                  style={{
                    fontSize: 14,
                    fontWeight: 800,
                    color: '#fff',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {activePlayItem ? activePlayItem.title : activeSetlist?.title || 'Setlist Ready'}
                </div>
                <div style={{ fontSize: 11.5, color: '#94a3b8', display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  {waitingForNext ? (
                    <span style={{ color: '#fbbf24', fontWeight: 700 }}>
                      ⏸ Waiting for operator — click NEXT
                    </span>
                  ) : activePlayItem?.holdUntilNext ? (
                    <span style={{ color: '#34d399', fontWeight: 700 }}>
                      ∞ Holding / Looping until NEXT
                    </span>
                  ) : playerState?.isCrossfading ? (
                    <span style={{ color: '#38bdf8', fontWeight: 700 }}>⇄ Crossfading...</span>
                  ) : (
                    <span>
                      {activePlayItem
                        ? `${ITEM_META[activePlayItem.type]?.label || 'ITEM'} (${activeIdx + 1}/${items.length})`
                        : `${items.length} items · ${fmtSec(totalRuntime)} total`}
                    </span>
                  )}
                  {nextPlayItem && (
                    <span>
                      Up Next: <strong style={{ color: '#cbd5e1' }}>{nextPlayItem.title}</strong>
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Volume + Emergency Stage Controls */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
              <div className="volume-pill" title="Master Playback Volume">
                <button
                  className="btn btn-icon"
                  style={{ border: 'none', background: 'transparent', width: 22, height: 22 }}
                  onClick={onToggleMute}
                >
                  {muted || volume === 0 ? (
                    <VolumeX size={14} color="#f43f5e" />
                  ) : (
                    <Volume2 size={14} color="#38bdf8" />
                  )}
                </button>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={muted ? 0 : volume}
                  onChange={(e) => onVolumeChange(Number(e.target.value))}
                  style={{ width: 62, accentColor: '#38bdf8' }}
                />
              </div>
              <button
                className="btn btn-sm"
                onClick={() => midiEngine.triggerEvent({ type: 'accent', accentIndex: 0 })}
                title="Toggle Kohada LX WHITE"
              >
                <Sun size={12} />
                WHITE
              </button>
              <button
                className="btn btn-sm btn-danger"
                onClick={() => midiEngine.triggerEvent({ type: 'accent', accentIndex: 1 })}
                title="Toggle Kohada LX BLACKOUT"
              >
                <ShieldAlert size={12} />
                BLACKOUT
              </button>
              <button
                className="btn btn-sm"
                onClick={() => midiEngine.triggerEvent({ type: 'release' })}
                title="RELEASE ALL"
              >
                <RotateCcw size={12} />
              </button>
            </div>
          </div>

          {/* Current Item Progress Bar */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span style={{ fontFamily: 'monospace', fontSize: 11.5, color: '#7dd3fc', width: 42 }}>
              {fmtSec(isThisSetlistActive ? playerState?.itemTime || 0 : 0)}
            </span>
            <div className="progress-track" style={{ flex: 1 }}>
              <div className="progress-fill" style={{ width: `${itemPct}%` }} />
            </div>
            <span style={{ fontFamily: 'monospace', fontSize: 11.5, color: '#64748b', width: 42 }}>
              {activePlayItem?.holdUntilNext
                ? '∞'
                : fmtSec(isThisSetlistActive ? playerState?.itemDuration || 0 : totalRuntime)}
            </span>
          </div>
        </div>

        <ResizeHandle
          direction="vertical"
          onDelta={(d) => setDeckHeight((h) => h + d)}
          onReset={resetDeckHeight}
          title="Drag to resize Live Setlist Deck · Double-click to reset"
        />

        {/* Setlist Toolbar */}
        <div className="setlist-toolbar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
            <input
              className="input"
              style={{ fontWeight: 700, fontSize: 13.5, width: 240 }}
              value={activeSetlist?.title || ''}
              onChange={(e) => activeSetlist && onUpdateSetlist({ ...activeSetlist, title: e.target.value })}
              placeholder="Setlist Title"
            />
            <span style={{ fontSize: 11.5, color: '#94a3b8', display: 'flex', alignItems: 'center', gap: 4 }}>
              <Clock size={12} />
              {items.length} items · {fmtSec(totalRuntime)}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button
              className="btn btn-sm"
              onClick={() => onExportSetlist(activeSetlist)}
              disabled={!items.length}
              title="Export Setlist (.ksetlist.json)"
            >
              <Download size={12} />
              Export
            </button>
            <button className="btn btn-sm btn-primary" onClick={() => onSaveSetlist(activeSetlist)}>
              <Save size={12} />
              Save Setlist
            </button>
          </div>
        </div>

        {/* Ordered Setlist Queue */}
        <div className="setlist-queue-scroll">
          {items.length === 0 ? (
            <div className="empty-stage">
              <div className="empty-card">
                <ListMusic size={34} color="#38bdf8" />
                <h3 style={{ fontSize: 16, fontWeight: 800 }}>Build Your Live Setlist</h3>
                <p style={{ fontSize: 12.5, color: '#94a3b8', lineHeight: 1.5 }}>
                  Add saved shows from the left panel, then insert <strong>Breaks</strong>,{' '}
                  <strong>Ambient Sounds</strong>, and <strong>Transitions</strong> between them.
                  Configure crossfades, manual holds, and Kohada LX lighting looks for each segment.
                </p>
              </div>
            </div>
          ) : (
            <div className="setlist-queue">
              {items.map((item, idx) => {
                const meta = ITEM_META[item.type] || ITEM_META.song;
                const Icon = meta.icon;
                const linkedShow = item.type === 'song' && item.showId ? showsById.get(item.showId) : null;
                const isSelected = selectedItem?.id === item.id;
                const isActive = activeIdx === idx && isThisSetlistActive;
                const tr = item.transition || { mode: 'cut', durationSec: 0 };
                const trMode = TRANSITION_MODES.find((m) => m.id === tr.mode) || TRANSITION_MODES[2];
                const dur = item.type === 'song' ? linkedShow?.duration || item.duration || 0 : item.duration || 0;

                return (
                  <React.Fragment key={item.id}>
                    <div
                      className={`setlist-item-card ${isSelected ? 'selected' : ''} ${
                        isActive ? 'playing' : ''
                      } ${dragOverIndex === idx ? 'drag-over-item' : ''}`}
                      style={{ borderLeft: `4px solid ${meta.color}` }}
                      draggable
                      onDragStart={() => setDragIndex(idx)}
                      onDragOver={(e) => {
                        e.preventDefault();
                        setDragOverIndex(idx);
                      }}
                      onDragLeave={() => setDragOverIndex(null)}
                      onDrop={(e) => {
                        e.preventDefault();
                        if (dragIndex !== null && dragIndex !== idx) {
                          moveItem(dragIndex, idx);
                        }
                        setDragIndex(null);
                        setDragOverIndex(null);
                      }}
                      onDragEnd={() => {
                        setDragIndex(null);
                        setDragOverIndex(null);
                      }}
                      onClick={() => setSelectedItemId(item.id)}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <div className="setlist-drag-grip" title="Drag to reorder">
                          <GripVertical size={14} />
                          <span className="setlist-index">{idx + 1}</span>
                        </div>

                        <button
                          className={`btn btn-icon ${isActive && isPlaying ? 'btn-emerald' : ''}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onPlayItem(idx);
                          }}
                          title="Play from this item"
                        >
                          <Play size={12} />
                        </button>

                        <div style={{ minWidth: 0, flex: 1 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                            <span
                              className="setlist-type-pill"
                              style={{
                                background: `${meta.color}22`,
                                borderColor: `${meta.color}66`,
                                color: meta.color,
                              }}
                            >
                              <Icon size={10} />
                              {meta.label}
                            </span>
                            <span
                              style={{
                                fontWeight: 700,
                                fontSize: 13,
                                color: '#f8fafc',
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                              }}
                            >
                              {item.title}
                            </span>
                            {item.type === 'song' && !linkedShow && (
                              <span style={{ fontSize: 10, color: '#fda4af' }}>(Show missing)</span>
                            )}
                          </div>

                          <div
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                              marginTop: 3,
                              fontSize: 11,
                              color: '#94a3b8',
                              flexWrap: 'wrap',
                            }}
                          >
                            <span>
                              {item.holdUntilNext ? '∞ Hold until Next' : fmtSec(dur)}
                            </span>
                            {item.type === 'song' && (
                              <>
                                <span>{linkedShow?.bpm || item.bpm || 128} BPM</span>
                                <span>{(linkedShow?.events || []).length} light cues</span>
                              </>
                            )}
                            {item.type !== 'song' && item.audioName && (
                              <span style={{ color: '#6ee7b7' }}>
                                ♪ {item.audioName} {item.loop ? '(Loop)' : ''}
                              </span>
                            )}
                            {item.type !== 'song' &&
                              item.lightingAction &&
                              item.lightingAction.kind !== 'none' && (
                                <span style={{ color: '#fde68a' }}>
                                  ✦{' '}
                                  {item.lightingAction.kind === 'cue'
                                    ? item.lightingAction.label || 'Kohada Cue'
                                    : LIGHT_ACTION_KINDS.find((k) => k.id === item.lightingAction?.kind)
                                        ?.label}
                                </span>
                              )}
                            {item.notes && (
                              <span
                                style={{
                                  color: '#64748b',
                                  fontStyle: 'italic',
                                  maxWidth: 220,
                                  whiteSpace: 'nowrap',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                }}
                              >
                                “{item.notes}”
                              </span>
                            )}
                          </div>
                        </div>

                        <div
                          style={{ display: 'flex', alignItems: 'center', gap: 3, flexShrink: 0 }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          {item.type === 'song' && linkedShow && (
                            <button
                              className="track-mini-btn"
                              onClick={() => onEditShow(linkedShow)}
                              title="Edit Song in Timeline Editor"
                            >
                              <Edit3 size={12} />
                            </button>
                          )}
                          <button
                            className="track-mini-btn"
                            disabled={idx === 0}
                            onClick={() => moveItem(idx, idx - 1)}
                            title="Move Up"
                          >
                            <ArrowUp size={12} />
                          </button>
                          <button
                            className="track-mini-btn"
                            disabled={idx === items.length - 1}
                            onClick={() => moveItem(idx, idx + 1)}
                            title="Move Down"
                          >
                            <ArrowDown size={12} />
                          </button>
                          <button
                            className="track-mini-btn"
                            onClick={() => duplicateItem(item)}
                            title="Duplicate Item"
                          >
                            <Copy size={12} />
                          </button>
                          <button
                            className="track-mini-btn danger"
                            onClick={() => removeItem(item.id)}
                            title="Remove from Setlist"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Transition Connector Pill to Next Item */}
                    {idx < items.length - 1 && (
                      <div
                        className={`setlist-connector ${isSelected ? 'selected' : ''}`}
                        onClick={() => setSelectedItemId(item.id)}
                        title="Click to edit transition into next item"
                      >
                        <div className="setlist-connector-line" />
                        <span className="setlist-connector-pill">
                          {trMode.short}
                          {tr.mode !== 'cut' && tr.mode !== 'manual' && (tr.durationSec || 0) > 0
                            ? ` · ${tr.durationSec}s`
                            : ''}
                          {tr.lightAction && tr.lightAction.kind !== 'none'
                            ? ` · ✦ ${
                                tr.lightAction.kind === 'cue'
                                  ? tr.lightAction.label || 'Cue'
                                  : tr.lightAction.kind.toUpperCase()
                              }`
                            : ''}
                        </span>
                        <div className="setlist-connector-line" />
                      </div>
                    )}
                  </React.Fragment>
                );
              })}
            </div>
          )}
        </div>
      </section>

      <ResizeHandle
        direction="horizontal"
        invert
        onDelta={(d) => setRightWidth((w) => w + d)}
        onReset={resetRightWidth}
        title="Drag to resize Item Inspector pane · Double-click to reset"
      />

      {/* RIGHT PANE: Selected Item Inspector */}
      <aside className="setlist-pane setlist-right" style={{ width: rightWidth }}>
        {!selectedItem ? (
          <div style={{ padding: 20, color: '#64748b', textAlign: 'center', fontSize: 12.5 }}>
            Select any song, break, ambient bed, or transition in the setlist to configure its
            audio, lighting, and transition settings.
          </div>
        ) : (
          <div className="setlist-inspector-scroll">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <span
                className="setlist-type-pill"
                style={{
                  background: `${ITEM_META[selectedItem.type]?.color || '#38bdf8'}22`,
                  borderColor: `${ITEM_META[selectedItem.type]?.color || '#38bdf8'}66`,
                  color: ITEM_META[selectedItem.type]?.color || '#38bdf8',
                }}
              >
                {ITEM_META[selectedItem.type]?.label || 'ITEM'} SETTINGS
              </span>
              <button
                className="btn btn-sm btn-danger"
                onClick={() => removeItem(selectedItem.id)}
              >
                <Trash2 size={12} />
                Remove
              </button>
            </div>

            {/* Title */}
            <label className="inspector-field">
              <span>Title</span>
              <input
                className="input"
                value={selectedItem.title || ''}
                onChange={(e) => updateSelectedItem({ title: e.target.value })}
              />
            </label>

            {/* Duration & Hold (Non-song segments) */}
            {selectedItem.type !== 'song' && (
              <div className="fx-section-box" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <label className="inspector-field" style={{ flex: 1 }}>
                    <span>Duration (sec)</span>
                    <input
                      type="number"
                      min={1}
                      max={3600}
                      className="input"
                      disabled={!!selectedItem.holdUntilNext}
                      value={selectedItem.duration || 30}
                      onChange={(e) =>
                        updateSelectedItem({ duration: Math.max(1, Number(e.target.value) || 1) })
                      }
                    />
                  </label>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 6,
                      fontSize: 11.5,
                      color: '#cbd5e1',
                      cursor: 'pointer',
                      marginTop: 14,
                    }}
                    title="Keep playing/holding this segment until operator clicks NEXT"
                  >
                    <input
                      type="checkbox"
                      checked={!!selectedItem.holdUntilNext}
                      onChange={(e) => updateSelectedItem({ holdUntilNext: e.target.checked })}
                    />
                    <Hand size={12} color="#fbbf24" />
                    Hold until Next
                  </label>
                </div>
              </div>
            )}

            {/* Audio / Ambient Sound (Non-song segments) */}
            {selectedItem.type !== 'song' && (
              <div className="fx-section-box" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div className="cat-group-label" style={{ color: '#10b981', marginBottom: 0 }}>
                  <span>
                    {selectedItem.type === 'transition'
                      ? 'Transition SFX / Riser Audio'
                      : 'Ambient / Background Audio'}
                  </span>
                </div>

                {selectedItem.audioName ? (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                      background: '#0a0c10',
                      border: '1px solid #273043',
                      borderRadius: 6,
                      padding: '6px 8px',
                    }}
                  >
                    <span
                      style={{
                        fontSize: 11.5,
                        color: '#6ee7b7',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                      title={selectedItem.audioPath}
                    >
                      ♪ {selectedItem.audioName}
                    </span>
                    <button
                      className="track-mini-btn danger"
                      onClick={() => updateSelectedItem({ audioPath: '', audioName: '' })}
                      title="Remove audio"
                    >
                      <X size={12} />
                    </button>
                  </div>
                ) : (
                  <div style={{ fontSize: 11, color: '#64748b' }}>
                    No audio attached (silent segment).
                  </div>
                )}

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                  <button className="btn btn-sm" onClick={pickAudioForSelected}>
                    <FolderOpen size={12} />
                    {selectedItem.audioName ? 'Change Audio' : 'Attach Audio File'}
                  </button>
                  <label
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      fontSize: 11.5,
                      color: '#cbd5e1',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={!!selectedItem.loop}
                      onChange={(e) => updateSelectedItem({ loop: e.target.checked })}
                    />
                    <Repeat size={12} />
                    Loop
                  </label>
                </div>

                <label className="inspector-field">
                  <span>Audio Level ({Math.round((selectedItem.volume ?? 0.7) * 100)}%)</span>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.02}
                    value={selectedItem.volume ?? 0.7}
                    onChange={(e) => updateSelectedItem({ volume: Number(e.target.value) })}
                    style={{ accentColor: '#10b981' }}
                  />
                </label>
              </div>
            )}

            {/* Song Volume Trim */}
            {selectedItem.type === 'song' && (
              <div className="fx-section-box" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <label className="inspector-field">
                  <span>Track Gain Trim ({Math.round((selectedItem.gain ?? 1) * 100)}%)</span>
                  <input
                    type="range"
                    min={0.2}
                    max={1.3}
                    step={0.02}
                    value={selectedItem.gain ?? 1}
                    onChange={(e) => updateSelectedItem({ gain: Number(e.target.value) })}
                    style={{ accentColor: '#38bdf8' }}
                  />
                </label>
              </div>
            )}

            {/* Lighting Look on Start (Non-song segments) */}
            {selectedItem.type !== 'song' && (
              <div className="fx-section-box" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                  <span className="cat-group-label" style={{ color: '#f59e0b', marginBottom: 0 }}>
                    Kohada LX Lighting Look
                  </span>
                  <button
                    className="btn btn-sm"
                    onClick={() => triggerSetlistLightAction(selectedItem.lightingAction)}
                    disabled={!selectedItem.lightingAction || selectedItem.lightingAction.kind === 'none'}
                    title="Audition this lighting look live on Kohada LX"
                  >
                    <Zap size={11} />
                    Test
                  </button>
                </div>

                <select
                  className="select"
                  value={selectedItem.lightingAction?.kind || 'none'}
                  onChange={(e) => {
                    const kind = e.target.value;
                    if (kind === 'cue' && allCues.length > 0) {
                      const first = allCues[0];
                      updateSelectedItem({
                        lightingAction: {
                          kind: 'cue',
                          page: first.page,
                          slot: first.slot,
                          label: first.name,
                        },
                      });
                    } else {
                      updateSelectedItem({ lightingAction: { kind } });
                    }
                  }}
                >
                  {LIGHT_ACTION_KINDS.map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.label}
                    </option>
                  ))}
                </select>

                {selectedItem.lightingAction?.kind === 'cue' && (
                  <>
                    <select
                      className="select"
                      value={`${selectedItem.lightingAction.page ?? 0}:${selectedItem.lightingAction.slot ?? 0}`}
                      onChange={(e) => {
                        const [pStr, sStr] = e.target.value.split(':');
                        const p = Number(pStr);
                        const s = Number(sStr);
                        const found = allCues.find((c) => c.page === p && c.slot === s);
                        updateSelectedItem({
                          lightingAction: {
                            kind: 'cue',
                            page: p,
                            slot: s,
                            label: found?.name || `P${p + 1} Cue ${s + 1}`,
                          },
                        });
                      }}
                    >
                      {allCues.map((c) => (
                        <option key={`${c.page}:${c.slot}`} value={`${c.page}:${c.slot}`}>
                          P{c.page + 1} · [{c.category}] {c.name}
                        </option>
                      ))}
                    </select>
                    <div className="stage-preview-frame" style={{ alignSelf: 'center' }}>
                      <CueDiagram
                        sprite={resolveCueSprite(selectedItem.lightingAction)}
                        width={220}
                        height={118}
                      />
                    </div>
                  </>
                )}
              </div>
            )}

            {/* Transition to Next Item */}
            <div className="fx-section-box" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div className="cat-group-label" style={{ color: '#a855f7', marginBottom: 0 }}>
                <span>Transition to Next Item</span>
              </div>

              <label className="inspector-field">
                <span>Transition Mode</span>
                <select
                  className="select"
                  value={selectedItem.transition?.mode || 'crossfade'}
                  onChange={(e) =>
                    updateSelectedItem({
                      transition: {
                        ...(selectedItem.transition || { durationSec: 3, lightAction: { kind: 'none' } }),
                        mode: e.target.value,
                      },
                    })
                  }
                >
                  {TRANSITION_MODES.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>

              {selectedItem.transition?.mode !== 'cut' &&
                selectedItem.transition?.mode !== 'manual' && (
                  <label className="inspector-field">
                    <span>Transition Duration ({selectedItem.transition?.durationSec ?? 3}s)</span>
                    <input
                      type="range"
                      min={0.5}
                      max={15}
                      step={0.5}
                      value={selectedItem.transition?.durationSec ?? 3}
                      onChange={(e) =>
                        updateSelectedItem({
                          transition: {
                            ...(selectedItem.transition || { mode: 'crossfade' }),
                            durationSec: Number(e.target.value),
                          },
                        })
                      }
                      style={{ accentColor: '#a855f7' }}
                    />
                  </label>
                )}

              <label className="inspector-field">
                <span>Transition Light Action</span>
                <select
                  className="select"
                  value={selectedItem.transition?.lightAction?.kind || 'none'}
                  onChange={(e) => {
                    const kind = e.target.value;
                    const nextLight =
                      kind === 'cue' && allCues.length > 0
                        ? {
                            kind: 'cue',
                            page: allCues[0].page,
                            slot: allCues[0].slot,
                            label: allCues[0].name,
                          }
                        : { kind };
                    updateSelectedItem({
                      transition: {
                        ...(selectedItem.transition || { mode: 'crossfade', durationSec: 3 }),
                        lightAction: nextLight,
                      },
                    });
                  }}
                >
                  {LIGHT_ACTION_KINDS.map((k) => (
                    <option key={k.id} value={k.id}>
                      {k.label}
                    </option>
                  ))}
                </select>
              </label>

              {selectedItem.transition?.lightAction?.kind === 'cue' && (
                <select
                  className="select"
                  value={`${selectedItem.transition.lightAction.page ?? 0}:${selectedItem.transition.lightAction.slot ?? 0}`}
                  onChange={(e) => {
                    const [pStr, sStr] = e.target.value.split(':');
                    const p = Number(pStr);
                    const s = Number(sStr);
                    const found = allCues.find((c) => c.page === p && c.slot === s);
                    updateSelectedItem({
                      transition: {
                        ...(selectedItem.transition || { mode: 'crossfade', durationSec: 3 }),
                        lightAction: {
                          kind: 'cue',
                          page: p,
                          slot: s,
                          label: found?.name || `P${p + 1} Cue ${s + 1}`,
                        },
                      },
                    });
                  }}
                >
                  {allCues.map((c) => (
                    <option key={`${c.page}:${c.slot}`} value={`${c.page}:${c.slot}`}>
                      P{c.page + 1} · [{c.category}] {c.name}
                    </option>
                  ))}
                </select>
              )}
            </div>

            {/* Operator Notes */}
            <label className="inspector-field">
              <span>Operator Notes</span>
              <textarea
                className="input"
                rows={3}
                style={{ resize: 'vertical', lineHeight: 1.4 }}
                placeholder="Cue notes, MC announcements, stage reminders..."
                value={selectedItem.notes || ''}
                onChange={(e) => updateSelectedItem({ notes: e.target.value })}
              />
            </label>
          </div>
        )}
      </aside>
    </div>
  );
}
