import React, { useState } from 'react';
import {
  Music,
  Coffee,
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
} from 'lucide-react';
import SpotlightCard from './reactbits/SpotlightCard';

function fmtDur(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

const BREAK_LIGHTING_LABELS = {
  release: 'Release',
  blackout: 'Blackout',
  ambient: 'Ambient 50%',
  keep: 'Keep Look',
};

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
}) {
  const [dragIdx, setDragIdx] = useState(null);
  const [overIdx, setOverIdx] = useState(null);

  const songCount = items.filter((i) => i.kind === 'song').length;
  const breakCount = items.filter((i) => i.kind === 'break').length;
  const totalSec = items.reduce((acc, it) => acc + (Number(it.duration) || 0), 0);

  const handleDragStart = (e, idx) => {
    setDragIdx(idx);
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', String(idx));
  };

  const handleDragOver = (e, idx) => {
    if (dragIdx === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (overIdx !== idx) setOverIdx(idx);
  };

  const handleDrop = (e, idx) => {
    e.preventDefault();
    if (dragIdx !== null && dragIdx !== idx) {
      onReorderItem?.(dragIdx, idx);
    }
    setDragIdx(null);
    setOverIdx(null);
  };

  const handleDragEnd = () => {
    setDragIdx(null);
    setOverIdx(null);
  };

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
      <div className="show-panel-list">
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
              <span className="show-panel-hint">Drag to reorder</span>
            </div>
            {items.map((item, idx) => {
              const active = item.id === activeItemId;
              const isBreak = item.kind === 'break';
              const displaySongNum = isBreak ? null : ++songNumber;
              const isDragging = dragIdx === idx;
              const isDropTarget = overIdx === idx && dragIdx !== null && dragIdx !== idx;
              const cueCount = isBreak ? 0 : (item.events || []).length;

              return (
                <div
                  key={item.id}
                  draggable={items.length > 1}
                  onDragStart={(e) => handleDragStart(e, idx)}
                  onDragOver={(e) => handleDragOver(e, idx)}
                  onDrop={(e) => handleDrop(e, idx)}
                  onDragEnd={handleDragEnd}
                  onClick={() => onSelectItem(item.id)}
                  className={[
                    'show-item-card',
                    active ? 'active' : '',
                    isBreak ? 'is-break' : '',
                    isDragging ? 'is-dragging' : '',
                    isDropTarget ? 'is-drop-target' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  title={
                    isBreak
                      ? `${item.title} (${item.waitForGo ? 'Wait for GO' : `${item.duration}s`})`
                      : `${item.title} (${fmtDur(item.duration)}${item.bpm ? ` · ${item.bpm} BPM` : ''})`
                  }
                >
                  {items.length > 1 && (
                    <span className="show-item-grip" aria-hidden="true">
                      <GripVertical size={13} strokeWidth={1.75} absoluteStrokeWidth />
                    </span>
                  )}

                  <div className={`show-item-badge ${isBreak ? 'is-break' : ''}`}>
                    {isBreak ? (
                      <Coffee size={12} strokeWidth={2} absoluteStrokeWidth />
                    ) : (
                      <span>{String(displaySongNum).padStart(2, '0')}</span>
                    )}
                  </div>

                  <div className="show-item-body">
                    <div className="show-item-title-row">
                      <span className="show-item-title">{item.title || (isBreak ? 'Break' : 'Untitled Song')}</span>
                      <span className="show-item-dur">
                        {isBreak ? (item.waitForGo ? 'GO' : `${item.duration}s`) : fmtDur(item.duration)}
                      </span>
                    </div>

                    <div className="show-item-meta">
                      {isBreak ? (
                        <>
                          <span>{item.waitForGo ? 'Manual GO' : 'Timed'}</span>
                          <span className="show-stat-dot" aria-hidden="true">·</span>
                          <span>{BREAK_LIGHTING_LABELS[item.lightingMode] || 'Release'}</span>
                        </>
                      ) : (
                        <>
                          <span>{item.bpm || 140} BPM</span>
                          <span className="show-stat-dot" aria-hidden="true">·</span>
                          <span>
                            {cueCount} event{cueCount === 1 ? '' : 's'}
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
                        onClick={() => onMoveItem(item.id, -1)}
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
                        onClick={() => onMoveItem(item.id, 1)}
                        title="Move down"
                        aria-label="Move item down"
                      >
                        <ChevronDown size={12} strokeWidth={2} absoluteStrokeWidth />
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
      </div>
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
}) {
  if (!item) return null;

  return (
    <div className="break-editor-stage">
      <SpotlightCard className="break-editor-card rb-animated-enter">
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <div className="break-icon-badge">
              <Coffee size={18} strokeWidth={2} absoluteStrokeWidth />
            </div>
            <div>
              <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '0.06em', color: 'var(--accent)', textTransform: 'uppercase' }}>
                Show Break / Intermission
              </div>
              <input
                className="input"
                style={{ fontSize: 15, fontWeight: 700, marginTop: 3, width: 240 }}
                value={item.title || ''}
                onChange={(e) => onUpdate({ ...item, title: e.target.value })}
                placeholder="Break Title"
              />
            </div>
          </div>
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
          <div className="break-field">
            <label>Advance Mode</label>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className={`btn btn-sm ${!item.waitForGo ? 'btn-primary' : ''}`}
                onClick={() => onUpdate({ ...item, waitForGo: false })}
              >
                <Clock size={12} strokeWidth={2} absoluteStrokeWidth />
                <span>Timed Countdown</span>
              </button>
              <button
                type="button"
                className={`btn btn-sm ${item.waitForGo ? 'btn-primary' : ''}`}
                onClick={() => onUpdate({ ...item, waitForGo: true })}
              >
                <Hand size={12} strokeWidth={2} absoluteStrokeWidth />
                <span>Wait for Manual GO</span>
              </button>
            </div>
          </div>

          {!item.waitForGo && (
            <div className="break-field">
              <label>Break Duration (seconds)</label>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <input
                  type="number"
                  min={2}
                  max={600}
                  className="input"
                  style={{ width: 76, fontWeight: 700, textAlign: 'center', fontVariantNumeric: 'tabular-nums' }}
                  value={item.duration ?? 15}
                  onChange={(e) =>
                    onUpdate({ ...item, duration: Math.max(2, Math.min(600, Number(e.target.value) || 15)) })
                  }
                />
                {[5, 10, 15, 30, 60].map((sec) => (
                  <button
                    type="button"
                    key={sec}
                    className={`btn btn-sm ${item.duration === sec ? 'btn-primary' : ''}`}
                    onClick={() => onUpdate({ ...item, duration: sec })}
                  >
                    {sec}s
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="break-field">
            <label>Stage Lighting During Break</label>
            <select
              className="select"
              style={{ width: '100%' }}
              value={item.lightingMode || 'release'}
              onChange={(e) => onUpdate({ ...item, lightingMode: e.target.value })}
            >
              <option value="release">Release All Overrides (Clean stage)</option>
              <option value="blackout">Blackout Stage (Dramatic dark pause)</option>
              <option value="ambient">Ambient House Look (Page 1 Ambient 1 @ 50%)</option>
              <option value="keep">Keep Last Song’s Final Look</option>
            </select>
          </div>

          <div className="break-field">
            <label>Stage / Band Note</label>
            <input
              className="input"
              style={{ width: '100%' }}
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
