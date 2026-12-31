import React, { useState } from 'react';
import {
  RotateCcw,
  Moon,
  Sun,
  Lock,
  Coffee,
  Check,
  Zap,
  Plus,
  Play,
  Square,
  ChevronUp,
  ChevronDown,
  Trash2,
  SkipForward,
  Hand,
  Clock,
  GripVertical,
  Sparkles,
  Upload,
  Package,
  Send,
  Inbox,
} from 'lucide-react';
import SpotlightCard from './reactbits/SpotlightCard';
import type { ShowItem } from '../types/kohada';
import PlaylistDownloadButton from './PlaylistDownloader';
import { useRunOrderSort } from './useRunOrderSort';

export type ShowStripItem = ShowItem;

export interface LiveBreakState {
  remainingSec: number;
  waitingForGo: boolean;
  itemIndex?: number;
}

function fmtDur(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

const BREAK_LOOKS = [
  { mode: 'release', label: 'Release', detail: 'Clear all overrides', Icon: RotateCcw },
  { mode: 'blackout', label: 'Blackout', detail: 'Darken the stage', Icon: Moon },
  { mode: 'ambient', label: 'Ambient 50%', detail: 'Page 1 · Ambient 1 at 50%', Icon: Sun },
  { mode: 'keep', label: 'Keep look', detail: 'Hold the last song’s final look', Icon: Lock },
];

export interface ShowPanelProps {
  showTitle?: string;
  onChangeShowTitle: (title: string) => void;
  items: ShowStripItem[];
  activeItemId: string | null;
  onSelectItem: (id: string) => void;
  onAddSong: () => void;
  onAddBreak: () => void;
  onMoveItem?: (id: string, dir: number) => void;
  onReorderItem?: (fromIdx: number, toIdx: number) => void;
  onRemoveItem: (id: string) => void;
  isPlayingShow: boolean;
  onPlayWholeShow: () => void;
  onStopShow: () => void;
  onExportBundle?: () => void;
  /** Make a .ksong file of one song. */
  onSendSong?: (id: string) => void;
  /** Make a .kproject file of the whole show. */
  onSendProject?: () => void;
  /** Open a .kproject / .ksong file. */
  onOpenShared?: () => void;
}

export function ShowPanel({
  showTitle,
  onChangeShowTitle,
  items,
  activeItemId,
  onSelectItem,
  onAddSong,
  onAddBreak,
  onMoveItem,
  onReorderItem,
  onRemoveItem,
  isPlayingShow,
  onPlayWholeShow,
  onStopShow,
  onExportBundle,
  onSendSong,
  onSendProject,
  onOpenShared,
}: ShowPanelProps) {
  const sort = useRunOrderSort(items, onReorderItem);

  const songCount = items.filter((i) => i.kind === 'song').length;
  const breakCount = items.filter((i) => i.kind === 'break').length;
  const totalSec = items.reduce((acc, it) => acc + (Number(it.duration) || 0), 0);

  // Precompute 1-based song numbers (so breaks don't shift song numbering)
  let songNumber = 0;

  return (
    <div className="show-panel">
      {/* Show Header: Title, Summary Stats, Run Show */}
      <div className="show-panel-header">
        <div className="show-panel-title-wrap">
          <label className="show-panel-eyebrow" htmlFor="show-title-input">
            Show Name
          </label>
          <input
            id="show-title-input"
            className="show-panel-title-input"
            value={showTitle || ''}
            onChange={(e) => onChangeShowTitle(e.target.value)}
            placeholder="Untitled Show"
          />
        </div>

        <div className="show-panel-stats" title="Show summary">
          <span>
            {songCount} song{songCount === 1 ? '' : 's'}
          </span>
          {breakCount > 0 && (
            <>
              <span className="show-stat-dot" aria-hidden="true">·</span>
              <span>
                {breakCount} break{breakCount === 1 ? '' : 's'}
              </span>
            </>
          )}
          <span className="show-stat-dot" aria-hidden="true">·</span>
          <span className="show-stat-time">{fmtDur(totalSec)}</span>
        </div>

        {items.length > 0 && (
          <button
            type="button"
            className={`btn show-run-btn ${isPlayingShow ? 'btn-danger' : 'btn-primary'}`}
            onClick={isPlayingShow ? onStopShow : onPlayWholeShow}
            title={isPlayingShow ? 'Stop Show Playback' : 'Play entire show in order (songs + breaks)'}
          >
            {isPlayingShow ? (
              <Square size={12} strokeWidth={2} absoluteStrokeWidth />
            ) : (
              <Play
                size={12}
                strokeWidth={2}
                absoluteStrokeWidth
                style={{ transform: 'translateX(1px)' }}
              />
            )}
            <span>{isPlayingShow ? 'Stop Show' : 'Run Show'}</span>
          </button>
        )}
      </div>

      {/* Vertical Run-of-Show List */}
      <div className="show-panel-list" ref={sort.listRef}>
        <span className="sr-only" role="status">{sort.announcement}</span>
        {items.length === 0 ? (
          <div className="show-panel-empty">
            <div className="show-panel-empty-icon">
              <Sparkles size={18} strokeWidth={1.75} absoluteStrokeWidth />
            </div>
            <div className="show-panel-empty-title">Build your run of show</div>
            <p className="show-panel-empty-desc">
              Add songs and intermissions here, drag to reorder, then switch to Lights to program cues on each timeline.
            </p>
            <button type="button" className="btn btn-primary show-empty-cta" onClick={onAddSong}>
              <Upload size={13} strokeWidth={2} absoluteStrokeWidth />
              <span>Add First Song</span>
            </button>
          </div>
        ) : (
          <div className="show-item-stack">
            <div className="show-panel-section-label">
              <span>Run Order</span>
              {items.length > 1 && <span className="show-panel-hint">Drag or use ↑ ↓ on grip</span>}
            </div>
            {items.map((item, idx) => {
              const active = item.id === activeItemId;
              const isBreak = item.kind === 'break';
              const displaySongNum = isBreak ? null : ++songNumber;
              const look = BREAK_LOOKS.find(l => l.mode === item.lightingMode) ?? BREAK_LOOKS[0];
              const cueCount = isBreak ? 0 : (item.events || []).length;

              return (
                <div
                  key={item.id}
                  onPointerDown={e => sort.onPointerDown(e, idx)}
                  onClick={e => {
                    if (!e.detail || !sort.didDrag.current) onSelectItem(item.id);
                  }}
                  className={[
                    'show-item-card',
                    active ? 'active' : '',
                    isBreak ? 'is-break' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  title={
                    isBreak
                      ? `${item.title} (${item.waitForGo ? 'Wait for GO' : `${item.duration}s`})`
                      : `${item.title} (${fmtDur(item.duration ?? 0)}${item.bpm ? ` · ${item.bpm} BPM` : ''})`
                  }
                >
                  {items.length > 1 && (
                    <button type="button" className="show-item-grip"
                      aria-label={`Reorder ${item.title}, position ${idx + 1} of ${items.length}`}
                      aria-keyshortcuts="ArrowUp ArrowDown"
                      title="Drag or use ↑ ↓ to reorder"
                      onKeyDown={e => sort.onGripKeyDown(e, idx)}>
                      <GripVertical size={15} strokeWidth={1.75} absoluteStrokeWidth />
                    </button>
                  )}

                  <div className={`show-item-badge ${isBreak ? 'is-break' : ''}`}>
                    {isBreak ? (
                      <Coffee size={15} strokeWidth={1.75} absoluteStrokeWidth />
                    ) : (
                      <span>{String(displaySongNum).padStart(2, '0')}</span>
                    )}
                  </div>

                  <div className="show-item-body">
                    <div className="show-item-title-row">
                      <span className="show-item-title">{item.title || (isBreak ? 'Break' : 'Untitled Song')}</span>
                      <span className="show-item-dur">
                        {isBreak ? (item.waitForGo
                          ? <><Hand size={11} /> Wait for GO</>
                          : <><Clock size={11} /> {item.duration}s</>
                        ) : fmtDur(item.duration ?? 0)}
                      </span>
                    </div>

                    <div className="show-item-meta">
                      {isBreak ? (
                        <>
                          <look.Icon size={12} />
                          <span>{look.label}</span>
                        </>
                      ) : (
                        <>
                          <span>{item.bpm || 140} BPM</span>
                          <span className="show-stat-dot" aria-hidden="true">·</span>
                          <span className="show-item-events" title={`${cueCount} event${cueCount === 1 ? '' : 's'}`}>
                            <Zap size={10} aria-hidden="true" />
                            {cueCount}<span> event{cueCount === 1 ? '' : 's'}</span>
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  <div className="show-item-actions" onClick={(e) => e.stopPropagation()}>
                    {idx > 0 && (
                      <button
                        type="button"
                        className="show-item-action-btn"
                        onClick={() => onMoveItem?.(item.id, -1)}
                        title="Move up"
                        aria-label="Move item up"
                      >
                        <ChevronUp size={12} strokeWidth={2} absoluteStrokeWidth />
                      </button>
                    )}
                    {idx < items.length - 1 && (
                      <button
                        type="button"
                        className="show-item-action-btn"
                        onClick={() => onMoveItem?.(item.id, 1)}
                        title="Move down"
                        aria-label="Move item down"
                      >
                        <ChevronDown size={12} strokeWidth={2} absoluteStrokeWidth />
                      </button>
                    )}
                    {!isBreak && onSendSong && (
                      <button
                        type="button"
                        className="show-item-action-btn"
                        onClick={() => onSendSong(item.id)}
                        title="Send this song to someone (.ksong)"
                        aria-label={`Send ${item.title} to someone`}
                        data-testid="send-song"
                      >
                        <Send size={12} strokeWidth={2} absoluteStrokeWidth />
                      </button>
                    )}
                    <button
                      type="button"
                      className="show-item-action-btn danger"
                      onClick={() => onRemoveItem(item.id)}
                      title="Remove from show"
                      aria-label="Remove item from show"
                    >
                      <Trash2 size={12} strokeWidth={2} absoluteStrokeWidth />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Docked Footer Actions */}
      <div className="show-panel-footer">
        <button
          type="button"
          className="btn btn-sm btn-primary show-footer-btn"
          onClick={onAddSong}
          title="Add a song (MP3/WAV/FLAC) to this show"
        >
          <Plus size={12} strokeWidth={2} absoluteStrokeWidth />
          <span>Add Song</span>
        </button>
        <button
          type="button"
          className="btn btn-sm show-footer-btn"
          onClick={onAddBreak}
          title="Add a break / intermission between songs"
        >
          <Coffee size={12} strokeWidth={2} absoluteStrokeWidth />
          <span>Add Break</span>
        </button>
        {onSendProject && (
          <button
            type="button"
            className="btn btn-sm show-footer-btn"
            onClick={onSendProject}
            disabled={items.length === 0}
            title="Send the whole project to someone as one file (.kproject)"
          >
            <Send size={12} strokeWidth={2} absoluteStrokeWidth />
            <span>Send Project</span>
          </button>
        )}
        {onOpenShared && (
          <button
            type="button"
            className="btn btn-sm show-footer-btn"
            onClick={onOpenShared}
            title="Open a project or song someone sent you (.kproject / .ksong)"
          >
            <Inbox size={12} strokeWidth={2} absoluteStrokeWidth />
            <span>Open Shared</span>
          </button>
        )}
        <PlaylistDownloadButton className="show-footer-btn" style={{ gridColumn: '1 / -1' }} />
        {onExportBundle && (
          <button
            type="button"
            className="btn btn-sm show-footer-btn"
            style={{ gridColumn: '1 / -1' }}
            disabled={items.length === 0}
            onClick={onExportBundle}
            title="Export show bundle (.kshowbundle) for Unity ShowPlayer"
            data-testid="export-show-bundle-btn"
          >
            <Package size={12} strokeWidth={2} absoluteStrokeWidth />
            <span>Export Show…</span>
          </button>
        )}
      </div>
    </div>
  );
}

export interface BreakEditorPanelProps {
  item: ShowStripItem | null;
  onUpdate: (item: ShowStripItem) => void;
  onRemove: () => void;
  canRemove: boolean;
  liveBreakState: LiveBreakState | null;
  onContinueNow?: () => void;
}

function BreakDuration({ seconds, onChange }: { seconds: number; onChange: (seconds: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="break-duration">
      <label htmlFor="break-duration">Seconds</label>
      <input
        id="break-duration"
        type="number"
        min={2}
        max={600}
        className="input"
        value={draft ?? seconds}
        onChange={e => {
          // Allow partial input (e.g. the first digit of 15) without replacing it with 2.
          setDraft(e.target.value);
          const value = e.target.valueAsNumber;
          if (value >= 2 && value <= 600) onChange(value);
        }}
        onBlur={() => {
          const value = Math.max(2, Math.min(600, Number(draft) || 15));
          if (draft !== null && value !== seconds) onChange(value);
          setDraft(null);
        }}
        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
      />
      {[5, 10, 15, 30, 60].map(sec => (
        <button key={sec} type="button" className="btn btn-sm" aria-pressed={seconds === sec}
          onClick={() => onChange(sec)}>
          {sec}s
        </button>
      ))}
    </div>
  );
}

export function BreakEditorPanel({
  item,
  onUpdate,
  onRemove,
  canRemove,
  liveBreakState, // { remainingSec, waitingForGo } | null
  onContinueNow,
}: BreakEditorPanelProps) {
  if (!item) return null;

  return (
    <div className="break-editor-stage">
      <SpotlightCard className="break-editor-card rb-animated-enter">
        <div className="break-editor-header">
          <div className="break-icon-badge">
            <Coffee size={19} strokeWidth={1.75} />
          </div>
          <label className="break-title">
            Intermission
            <input
              className="input"
              value={item.title || ''}
              onChange={(e) => onUpdate({ ...item, title: e.target.value })}
              placeholder="Break title"
            />
          </label>
          {canRemove && (
            <button type="button" className="btn btn-sm btn-danger" onClick={onRemove}>
              <Trash2 size={12} strokeWidth={2} absoluteStrokeWidth />
              <span>Remove</span>
            </button>
          )}
        </div>

        {/* Live Break Countdown Banner when Show is Running */}
        {liveBreakState && (
          <div className="break-live-banner">
            <div>
              <div style={{ fontSize: 10.5, fontWeight: 700, color: '#fde68a', letterSpacing: '0.05em' }}>
                {liveBreakState.waitingForGo ? 'WAITING FOR MANUAL GO' : 'LIVE BREAK COUNTDOWN'}
              </div>
              <div
                style={{
                  fontSize: 28,
                  fontWeight: 800,
                  fontFamily: 'Cascadia Mono, Consolas, monospace',
                  fontVariantNumeric: 'tabular-nums',
                  color: '#fff',
                }}
              >
                {liveBreakState.waitingForGo ? 'HOLDING' : `${Math.max(0, liveBreakState.remainingSec).toFixed(1)}s`}
              </div>
            </div>
            <button type="button" className="btn btn-primary" onClick={onContinueNow}>
              <SkipForward size={14} strokeWidth={2} absoluteStrokeWidth />
              <span>Start Next Song Now</span>
            </button>
          </div>
        )}

        <div className="break-form-grid">
          <div className="break-field" role="group" aria-labelledby="break-advance-label">
            <span id="break-advance-label">Advance</span>
            <div className="break-options">
              <button
                type="button"
                className="btn"
                aria-pressed={!item.waitForGo}
                onClick={() => onUpdate({ ...item, waitForGo: false })}
              >
                <Clock size={14} />
                Timed countdown
              </button>
              <button
                type="button"
                className="btn"
                aria-pressed={!!item.waitForGo}
                onClick={() => onUpdate({ ...item, waitForGo: true })}
              >
                <Hand size={14} />
                Wait for GO
              </button>
            </div>
            {item.waitForGo ? (
              <p className="break-hold-note">The show holds here until you start the next song.</p>
            ) : (
              <BreakDuration key={item.id} seconds={item.duration ?? 15}
                onChange={duration => onUpdate({ ...item, duration })} />
            )}
          </div>

          <div className="break-field" role="group" aria-labelledby="break-look-label">
            <span id="break-look-label">Stage lighting</span>
            <div className="break-options">
              {BREAK_LOOKS.map(({ mode, label, detail, Icon }) => {
                const selected = mode === (item.lightingMode || 'release');
                return (
                  <button type="button" className="btn break-look" key={mode}
                    aria-pressed={selected} onClick={() => onUpdate({ ...item, lightingMode: mode })}>
                    <Icon size={16} />
                    <span>{label}<small>{detail}</small></span>
                    {selected && <Check size={14} />}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="break-field">
            <label htmlFor="break-note">Stage / band note</label>
            <input
              id="break-note"
              className="input"
              placeholder="e.g. Crowd banter, guitar swap, wait for drummer count-in..."
              value={item.notes || ''}
              onChange={(e) => onUpdate({ ...item, notes: e.target.value })}
            />
          </div>
        </div>
      </SpotlightCard>
    </div>
  );
}
