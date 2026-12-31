import React, { useState, useMemo, useEffect } from 'react';
import {
  FolderOpen,
  RefreshCw,
  Image as ImageIcon,
  X,
  Search,
  Sparkles,
  Zap,
  Palette,
  Sliders,
  VolumeX,
  RotateCcw,
  Gauge,
  SunMedium,
  Flame,
} from 'lucide-react';
import CueDiagram from './CueDiagram';
import {
  COLOR_CHIPS,
  ACCENTS,
  FADE_PRESETS,
  SPEED_PRESETS,
  GROUP_MUTES,
  ROW_META,
  midiEngine,
} from '../lib/kohadaMidi';
import { METAL_MACROS } from '../lib/metalMacros';
import type { KohadaCue, KohadaShowAsset, TimelineEvent } from '../types/kohada';

export interface LightPaletteProps {
  kohadaShow: KohadaShowAsset | null;
  uiMode?: 'simple' | 'advanced' | string;
  onImportAsset?: () => void;
  onReloadAsset?: () => void;
  onPickAtlas?: () => void;
  onClearAtlas?: () => void;
  onTogglePreferLatestAtlas?: (prefer: boolean) => void;
  isReloadingAsset?: boolean;
  onQuickAddEvent?: (payload: Record<string, unknown>) => void;
  onHoverPreview?: (payload: Record<string, unknown> | null) => void;
  width?: number;
}

const FX_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'speed', label: 'Speed' },
  { id: 'bpm', label: 'BPM' },
  { id: 'master', label: 'Master' },
  { id: 'mute', label: 'Mute' },
  { id: 'release', label: 'Release' },
];

const BPM_PRESETS = [90, 110, 120, 128, 140, 160, 180, 200];

const LightPalette = React.memo(function LightPalette({
  kohadaShow,
  uiMode = 'simple',
  onImportAsset,
  onReloadAsset,
  onPickAtlas,
  onClearAtlas,
  onTogglePreferLatestAtlas,
  isReloadingAsset = false,
  onQuickAddEvent,
  onHoverPreview,
  width,
}: LightPaletteProps) {
  const [tab, setTab] = useState('cues'); // cues | hits | colors | fx
  const [cueSortMode, setCueSortMode] = useState('group'); // group | page | az
  const [groupFilter, setGroupFilter] = useState('all'); // all | 0 | 1 | 2 | 3
  const [pageIdx, setPageIdx] = useState(0);
  const [fxFilter, setFxFilter] = useState('all');
  const [bpmInput, setBpmInput] = useState<number | string>(140);
  const [query, setQuery] = useState('');

  const pages = kohadaShow?.pages || [];
  useEffect(() => {
    if (pages.length > 0 && pageIdx >= pages.length) {
      setPageIdx(0);
    }
  }, [pages.length, pageIdx]);
  const currentPage = pages[pageIdx] || pages[0];
  const atlasInfo = kohadaShow?.atlasInfo || null;

  // Flatten all non-empty cues across pages 1-4 (exclude page 5 band spotlights)
  const allCues = useMemo(() => {
    const out: KohadaCue[] = [];
    for (const p of pages) {
      if ((p.index ?? 0) >= 4) continue;
      for (const c of p.cues || []) {
        if (!c.empty && (c.page ?? 0) < 4) out.push(c);
      }
    }
    return out;
  }, [pages]);

  const filteredCuesView = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matchesQuery = (c: KohadaCue) =>
      !q ||
      c.name.toLowerCase().includes(q) ||
      (c.cueId || '').toLowerCase().includes(q) ||
      (c.playMode || '').toLowerCase().includes(q) ||
      (c.behaviorSummary || '').toLowerCase().includes(q);

    if (cueSortMode === 'page') {
      if (!currentPage) return [];
      return ROW_META.map((rm) => ({
        key: `p${currentPage.index}_r${rm.row}`,
        label: rm.name,
        color: rm.color,
        items: (currentPage.cues || []).filter((c) => c.row === rm.row && !c.empty && matchesQuery(c)),
      })).filter((g) => g.items.length > 0);
    }

    if (cueSortMode === 'az') {
      const items = allCues
        .filter((c) => matchesQuery(c))
        .sort((a, b) => a.name.localeCompare(b.name));
      return items.length
        ? [{ key: 'az', label: 'ALL CUES (A → Z)', color: '#38bdf8', items }]
        : [];
    }

    // Default: 'group' — ALL pages grouped by AMBIENT / BUILD / DROP / GROOVE
    return ROW_META.filter((rm) => groupFilter === 'all' || String(rm.row) === groupFilter)
      .map((rm) => ({
        key: `all_r${rm.row}`,
        label: rm.name,
        color: rm.color,
        items: allCues.filter((c) => c.row === rm.row && matchesQuery(c)),
      }))
      .filter((g) => g.items.length > 0);
  }, [cueSortMode, groupFilter, currentPage, allCues, query]);

  const startDrag = (e: React.DragEvent, payload: Record<string, unknown>) => {
    e.dataTransfer.setData('application/x-kohada-event', JSON.stringify(payload));
    // Readable while dragging, unlike the payload: lets the timeline show where a drop would swap.
    e.dataTransfer.setData(`application/x-kohada-type-${payload.type}`, '1');
    e.dataTransfer.effectAllowed = 'copy';
  };

  const audition = (payload: Record<string, unknown>) => {
    midiEngine.triggerEvent(payload as Partial<TimelineEvent> & { type: TimelineEvent['type'] });
  };

  return (
    <aside className="palette-panel" style={width ? { width } : undefined}>
      <div className="palette-header">
        <div className="palette-title-row">
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--text-0)' }}>Kohada LX Palette</div>
            <div
              style={{
                fontSize: 10.5,
                color: 'var(--text-2)',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
              title={kohadaShow?.sourcePath || 'Built-in Generic Grid'}
            >
              {kohadaShow ? kohadaShow.showName : 'Generic 4-Page Grid'}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
            <button
              className="btn btn-sm"
              onClick={onReloadAsset}
              disabled={isReloadingAsset || !kohadaShow?.sourcePath}
              title="Reload active .asset & refresh CueDiagramAtlas.png previews from Unity"
              style={{ padding: '4px 6px' }}
            >
              <RefreshCw size={12} className={isReloadingAsset ? 'spin' : ''} />
            </button>
            <button
              className="btn btn-sm"
              onClick={onImportAsset}
              title="Load a different KohadaShow .asset from Unity"
            >
              <FolderOpen size={13} />
              .asset
            </button>
          </div>
        </div>

        {/* Preview Atlas Status & Override Bar */}
        {kohadaShow?.sourcePath && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 6,
              padding: '4px 7px',
              borderRadius: 5,
              background: 'var(--bg-0)',
              border: '1px solid var(--border)',
              fontSize: 10.5,
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 5,
                minWidth: 0,
                overflow: 'hidden',
              }}
              title={
                atlasInfo?.activeAtlasPath
                  ? `Active preview atlas: ${atlasInfo.activeAtlasPath}\nMatched ${atlasInfo.matchedPreferredSprites}/${atlasInfo.totalResolvedSprites} cue/HIT previews`
                  : 'Using sprite atlas references embedded in the .asset'
              }
            >
              <ImageIcon
                size={11}
                color={
                  atlasInfo?.mode === 'custom'
                    ? '#f59e0b'
                    : atlasInfo?.mode === 'latest-user'
                      ? '#10b981'
                      : '#64748b'
                }
                style={{ flexShrink: 0 }}
              />
              <span
                style={{
                  color:
                    atlasInfo?.mode === 'custom'
                      ? '#fbbf24'
                      : atlasInfo?.mode === 'latest-user'
                        ? '#34d399'
                        : '#94a3b8',
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {atlasInfo?.mode === 'custom'
                  ? 'Custom Atlas'
                  : atlasInfo?.mode === 'latest-user'
                    ? `Latest Venue Atlas (${atlasInfo.matchedPreferredSprites})`
                    : 'Asset Default Atlas'}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexShrink: 0 }}>
              {atlasInfo?.mode === 'custom' ? (
                <button
                  className="btn btn-sm"
                  onClick={onClearAtlas}
                  title="Clear custom atlas override and return to auto-detect"
                  style={{ padding: '2px 5px', fontSize: 10 }}
                >
                  <X size={10} />
                </button>
              ) : (
                atlasInfo && (atlasInfo.availableUserAtlases?.length || 0) > 0 && (
                  <button
                    className="btn btn-sm"
                    onClick={() => onTogglePreferLatestAtlas?.(!atlasInfo.preferLatestUserAtlas)}
                    title={
                      atlasInfo.preferLatestUserAtlas
                        ? 'Currently preferring newest KohadaLXUser CueDiagramAtlas.png. Click to use .asset default.'
                        : 'Currently using .asset default previews. Click to prefer newest KohadaLXUser CueDiagramAtlas.png.'
                    }
                    style={{
                      padding: '2px 5px',
                      fontSize: 10,
                      color: atlasInfo.preferLatestUserAtlas ? '#34d399' : '#94a3b8',
                    }}
                  >
                    {atlasInfo.preferLatestUserAtlas ? 'Auto' : 'Off'}
                  </button>
                )
              )}
              <button
                className="btn btn-sm"
                onClick={onPickAtlas}
                title="Pick a specific CueDiagramAtlas.png for cue previews"
                style={{ padding: '2px 6px', fontSize: 10 }}
              >
                Atlas
              </button>
            </div>
          </div>
        )}

        {/* 5 Dedicated Main Tabs */}
        <div className="palette-tabs palette-tabs-5">
          <button className={`palette-tab ${tab === 'cues' ? 'active' : ''}`} onClick={() => setTab('cues')}>
            Cues
          </button>
          <button className={`palette-tab ${tab === 'hits' ? 'active' : ''}`} onClick={() => setTab('hits')}>
            HITs
          </button>
          <button className={`palette-tab ${tab === 'colors' ? 'active' : ''}`} onClick={() => setTab('colors')}>
            Colors
          </button>
          <button className={`palette-tab ${tab === 'fx' ? 'active' : ''}`} onClick={() => setTab('fx')}>
            FX
          </button>
          <button
            className={`palette-tab ${tab === 'macros' ? 'active' : ''}`}
            onClick={() => setTab('macros')}
            style={tab === 'macros' ? { color: '#fda4af' } : undefined}
          >
            Macros
          </button>
        </div>

        {/* Cue Sorting & Filtering Controls */}
        {tab === 'cues' && (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <span style={{ fontSize: 10.5, color: '#64748b', fontWeight: 700, whiteSpace: 'nowrap' }}>
                SORT:
              </span>
              <select
                className="select"
                style={{ flex: 1, padding: '4px 6px', fontSize: 11.5 }}
                value={cueSortMode}
                onChange={(e) => setCueSortMode(e.target.value)}
              >
                <option value="group">By Group (All Pages)</option>
                <option value="page">By Page (Page 1–{pages.length || 4})</option>
                <option value="az">Alphabetical (A → Z)</option>
              </select>
            </div>

            {cueSortMode === 'group' && (
              <div className="page-pills" style={{ gridTemplateColumns: 'repeat(5, 1fr)' }}>
                <button
                  className={`page-pill ${groupFilter === 'all' ? 'active' : ''}`}
                  onClick={() => setGroupFilter('all')}
                >
                  ALL
                </button>
                {ROW_META.map((rm) => (
                  <button
                    key={rm.row}
                    className={`page-pill ${groupFilter === String(rm.row) ? 'active' : ''}`}
                    style={
                      groupFilter === String(rm.row)
                        ? { borderColor: rm.color, color: rm.color, background: rm.bg }
                        : {}
                    }
                    onClick={() => setGroupFilter(String(rm.row))}
                  >
                    {rm.name.slice(0, 3)}
                  </button>
                ))}
              </div>
            )}

            {cueSortMode === 'page' && pages.length > 0 && (
              <select
                className="select"
                style={{ width: '100%', height: 26, fontSize: 11.5 }}
                value={pageIdx}
                onChange={(e) => setPageIdx(Number(e.target.value))}
                title="Select Cue Page"
              >
                {pages.map((p, idx) => (
                  <option key={p.name + idx} value={idx}>
                    Page {idx + 1}: {p.name}
                  </option>
                ))}
              </select>
            )}

            <div style={{ position: 'relative' }}>
              <Search
                size={13}
                style={{ position: 'absolute', left: 8, top: 7, color: '#64748b', pointerEvents: 'none' }}
              />
              <input
                className="input"
                style={{ width: '100%', paddingLeft: 26 }}
                placeholder="Search cues, loop, oneshot, strobe..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          </>
        )}

        {/* Page selector for HITs */}
        {tab === 'hits' && pages.length > 0 && (
          <select
            className="select"
            style={{ width: '100%', height: 26, fontSize: 11.5 }}
            value={pageIdx}
            onChange={(e) => setPageIdx(Number(e.target.value))}
            title="Select HIT Page"
          >
            {pages.map((p, idx) => (
              <option key={p.name + idx} value={idx}>
                Page {idx + 1}: {p.name}
              </option>
            ))}
          </select>
        )}

        {/* Quick-filter pills for FX tab */}
        {tab === 'fx' && (
          <div className="page-pills" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
            {FX_FILTERS.map((f) => (
              <button
                key={f.id}
                className={`page-pill ${fxFilter === f.id ? 'active' : ''}`}
                onClick={() => setFxFilter(f.id)}
              >
                {f.label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="palette-scroll">
        {/* CUES TAB */}
        {tab === 'cues' && (
          <>
            {filteredCuesView.map((group) => (
              <div key={group.key}>
                <div className="cat-group-label" style={{ color: group.color }}>
                  <span>{group.label}</span>
                  <span style={{ opacity: 0.7 }}>{group.items.length} cues</span>
                </div>
                <div className="cue-grid">
                  {group.items.map((cue) => {
                    const rm = ROW_META[cue.row] || ROW_META[0];
                    const payload = {
                      type: 'cue',
                      lane: 'cues',
                      page: cue.page,
                      slot: cue.slot,
                      category: cue.category,
                      label: cue.name,
                      color: rm.color,
                      fadeBeats: cue.fadeBeats ?? 4,
                      delaySpread: cue.delaySpread ?? 0,
                      duration: 2.0,
                    };
                    const fadeTag = (cue.fadeBeats ?? 4) <= 0 ? 'SNAP' : `${cue.fadeBeats}bt`;
                    const modeTag =
                      cue.playMode === 'loop'
                        ? `↻ ${cue.sequenceTotalBeats}bt`
                        : cue.playMode === 'oneshot'
                        ? `1× ${cue.sequenceTotalBeats}bt`
                        : null;
                    const hasPulse = (cue.rhythm || 0) > 0 && (cue.rhythmDepth || 0) > 0;
                    return (
                      <div
                        key={`${cue.page}_${cue.slot}`}
                        className="cue-card cue-card-visual"
                        style={{ borderTop: `2px solid ${rm.color}`, position: 'relative' }}
                        draggable
                        onDragStart={(e) => startDrag(e, payload)}
                        onClick={() => audition(payload)}
                        onDoubleClick={() => onQuickAddEvent?.(payload)}
                        onMouseEnter={() =>
                          onHoverPreview?.({
                            label: cue.name,
                            category: cue.category,
                            sprite: cue.sprite,
                            page: cue.page,
                            slot: cue.slot,
                            fadeBeats: cue.fadeBeats,
                            playMode: cue.playMode,
                            sequenceTotalBeats: cue.sequenceTotalBeats,
                            cueStrobeHz: cue.cueStrobeHz,
                            behaviorSummary: cue.behaviorSummary,
                          })
                        }
                        onMouseLeave={() => onHoverPreview?.(null)}
                        title={`${cue.name} • ${cue.behaviorSummary || 'Static hold'} • Fade: ${fadeTag} • Drag onto timeline or click to audition`}
                      >
                        {/* Live Behavior Micro-Badges (Pro mode) */}
                        {uiMode === 'pro' && (modeTag || cue.cueStrobeHz > 0 || hasPulse) && (
                          <div className="cue-behavior-overlay">
                            {modeTag && (
                              <span
                                className={`cue-mode-pill ${cue.playMode === 'oneshot' ? 'oneshot' : 'loop'}`}
                                title={
                                  cue.playMode === 'oneshot'
                                    ? 'One-Shot sequence: plays once then holds last look (must re-trigger to replay)'
                                    : 'Looping sequence: repeats continuously'
                                }
                              >
                                {modeTag}
                              </span>
                            )}
                            {cue.cueStrobeHz > 0 && (
                              <span className="cue-mode-pill strobe" title={`Built-in Strobe (${cue.cueStrobeHz} Hz)`}>
                                ⚡{cue.cueStrobeHz}Hz
                              </span>
                            )}
                            {hasPulse && (
                              <span className="cue-mode-pill pulse" title={`Rhythm Pulse (${cue.rhythmBeats || 1} bt)`}>
                                ∿
                              </span>
                            )}
                          </div>
                        )}
                        <CueDiagram sprite={cue.sprite} width={136} height={74} />
                        <div className="cue-card-footer">
                          <div className="cue-card-name">{cue.name}</div>
                          <div className="cue-card-meta">
                            <span>P{cue.page + 1}·#{cue.slot + 1}</span>
                            <span style={{ color: fadeTag === 'SNAP' ? '#f59e0b' : '#7dd3fc' }}>{fadeTag}</span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
            {filteredCuesView.length === 0 && (
              <div style={{ color: '#64748b', textAlign: 'center', padding: 20 }}>
                No matching cues found.
              </div>
            )}
          </>
        )}

        {/* HITS & ACCENTS TAB */}
        {tab === 'hits' && currentPage && (
          <div>
            <div className="cat-group-label" style={{ color: '#38bdf8' }}>
              <span>
                <Zap size={11} style={{ display: 'inline', marginRight: 4 }} />
                HOLDABLE HIT PADS ({currentPage.name})
              </span>
            </div>
            <div className="cue-grid">
              {currentPage.hits.map((hit) => {
                const payload = {
                  type: 'hit',
                  lane: 'hits',
                  page: hit.page,
                  hitIndex: hit.index,
                  label: hit.name,
                  color: '#06b6d4',
                  duration: 1.0,
                };
                return (
                  <div
                    key={`${hit.page}_h_${hit.index}`}
                    className="cue-card cue-card-visual"
                    style={{ borderTop: '2px solid #06b6d4' }}
                    draggable
                    onDragStart={(e) => startDrag(e, payload)}
                    onClick={() => audition(payload)}
                    onDoubleClick={() => onQuickAddEvent?.(payload)}
                    onMouseEnter={() =>
                      onHoverPreview?.({
                        label: `HIT: ${hit.name}`,
                        category: 'HIT PAD',
                        sprite: hit.sprite,
                        page: hit.page,
                        hitIndex: hit.index,
                      })
                    }
                    onMouseLeave={() => onHoverPreview?.(null)}
                    title="Drag onto any track (resizable hold duration) • Click to audition"
                  >
                    <CueDiagram sprite={hit.sprite} width={136} height={74} />
                    <div className="cue-card-footer">
                      <div className="cue-card-name">{hit.name}</div>
                      <div className="cue-card-meta">
                        <span>HIT {hit.index + 1}</span>
                        <span>N{32 + hit.index}</span>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="cat-group-label" style={{ color: '#f43f5e', marginTop: 14 }}>
              <span>STAGE ACCENTS</span>
            </div>
            <div className="cue-grid">
              {ACCENTS.map((acc) => {
                const payload = {
                  type: 'accent',
                  lane: 'hits',
                  accentIndex: acc.index,
                  label: acc.name,
                  color: acc.index === 2 ? '#38bdf8' : acc.index === 0 ? '#cbd5e1' : '#475569',
                  duration: acc.mode === 'hold' ? 1.5 : 0.75,
                };
                return (
                  <div
                    key={acc.id}
                    className="cue-card"
                    style={{ borderLeft: `3px solid ${payload.color}` }}
                    draggable
                    onDragStart={(e) => startDrag(e, payload)}
                    onClick={() => audition(payload)}
                    onDoubleClick={() => onQuickAddEvent?.(payload)}
                  >
                    <div className="cue-card-name">{acc.name}</div>
                    <div className="cue-card-meta">
                      <span>{acc.mode.toUpperCase()}</span>
                      <span>N{48 + acc.index}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* DEDICATED COLORS TAB */}
        {tab === 'colors' && (
          <div>
            <div className="cat-group-label" style={{ color: '#ec4899' }}>
              <span>
                <Palette size={11} style={{ display: 'inline', marginRight: 4 }} />
                KOHADA COLOR OVERRIDE CHIPS
              </span>
            </div>
            <div className="color-chip-grid" style={{ gridTemplateColumns: 'repeat(2, 1fr)', gap: 7 }}>
              {COLOR_CHIPS.map((chip) => {
                const payload = {
                  type: 'color',
                  lane: 'colors',
                  colorIndex: chip.index,
                  label: chip.name,
                  color: chip.hex,
                  duration: 1.5,
                };
                return (
                  <div
                    key={chip.index}
                    className="color-chip-card"
                    style={{ padding: '9px 10px', borderLeft: `4px solid ${chip.hex}` }}
                    draggable
                    onDragStart={(e) => startDrag(e, payload)}
                    onClick={() => audition(payload)}
                    onDoubleClick={() => onQuickAddEvent?.(payload)}
                  >
                    <span className="color-swatch" style={{ background: chip.hex, width: 15, height: 15 }} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {chip.name}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* DEDICATED FX TAB — Speed, BPM, Master, Mute, Release (Fade is controlled directly on each Cue) */}
        {tab === 'fx' && (
          <>
            {(fxFilter === 'all' || fxFilter === 'speed') && (
              <div className="fx-section-box">
                <div className="cat-group-label" style={{ color: '#818cf8' }}>
                  <span>
                    <Gauge size={11} style={{ display: 'inline', marginRight: 5 }} />
                    SPEED MULTIPLIER
                  </span>
                </div>
                <div className="cue-grid" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
                  {SPEED_PRESETS.map((s) => {
                    const payload = {
                      type: 'speed',
                      lane: 'fx',
                      speedIndex: s.index,
                      label: `Speed ${s.name}`,
                      color: '#6366f1',
                      duration: 1.0,
                    };
                    return (
                      <div
                        key={s.index}
                        className="cue-card"
                        style={{ borderLeft: '3px solid #6366f1' }}
                        draggable
                        onDragStart={(e) => startDrag(e, payload)}
                        onClick={() => audition(payload)}
                        onDoubleClick={() => onQuickAddEvent?.(payload)}
                      >
                        <div className="cue-card-name">{s.name}</div>
                        <div className="cue-card-meta"><span>N{76 + s.index}</span></div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {(fxFilter === 'all' || fxFilter === 'bpm') && (() => {
              const safeBpm = Math.max(40, Math.min(300, Math.round((Number(bpmInput) || 140) * 10) / 10));
              const customPayload = {
                type: 'bpm',
                lane: 'fx',
                bpm: safeBpm,
                label: `BPM ${safeBpm}`,
                color: '#06b6d4',
                duration: 1.0,
              };
              return (
                <div className="fx-section-box">
                  <div className="cat-group-label" style={{ color: '#22d3ee' }}>
                    <span>
                      <Gauge size={11} style={{ display: 'inline', marginRight: 5 }} />
                      BPM CHANGE (TAP SYNC)
                    </span>
                  </div>
                  <div style={{ display: 'flex', gap: 4, alignItems: 'center', marginBottom: 6 }}>
                    <input
                      type="number"
                      className="input"
                      min={40}
                      max={300}
                      step={0.5}
                      value={bpmInput}
                      onChange={(e) => setBpmInput(e.target.value)}
                      style={{ width: 64, height: 24, fontSize: 11.5, textAlign: 'center', fontWeight: 700 }}
                      title="Target BPM (40–300)"
                    />
                    <button
                      className="btn btn-sm"
                      style={{ padding: '0 6px', height: 24, fontSize: 10 }}
                      onClick={() => setBpmInput(Math.max(40, Math.round((safeBpm / 2) * 10) / 10))}
                      title="Half-time BPM"
                    >
                      ½×
                    </button>
                    <button
                      className="btn btn-sm"
                      style={{ padding: '0 6px', height: 24, fontSize: 10 }}
                      onClick={() => setBpmInput(Math.min(300, Math.round((safeBpm * 2) * 10) / 10))}
                      title="Double-time BPM"
                    >
                      2×
                    </button>
                    <button
                      className="btn btn-sm"
                      style={{ flex: 1, height: 24, fontSize: 10.5 }}
                      onClick={() => onQuickAddEvent?.(customPayload)}
                      title="Add BPM change at playhead"
                    >
                      + Add
                    </button>
                  </div>
                  <div
                    className="cue-card"
                    style={{ borderLeft: '3px solid #06b6d4', marginBottom: 6 }}
                    draggable
                    onDragStart={(e) => startDrag(e, customPayload)}
                    onClick={() => audition(customPayload)}
                    onDoubleClick={() => onQuickAddEvent?.(customPayload)}
                    title="Drag onto timeline, click to send 4-tap BPM sync to Kohada LX, or double-click to add at playhead"
                  >
                    <div className="cue-card-name">Set BPM {safeBpm}</div>
                    <div className="cue-card-meta"><span>TAP ×4</span><span>N{midiEngine.midiMap.tap}</span></div>
                  </div>
                  <div className="cue-grid" style={{ gridTemplateColumns: 'repeat(4, 1fr)' }}>
                    {BPM_PRESETS.map((val) => {
                      const payload = {
                        type: 'bpm',
                        lane: 'fx',
                        bpm: val,
                        label: `BPM ${val}`,
                        color: '#06b6d4',
                        duration: 1.0,
                      };
                      return (
                        <div
                          key={val}
                          className="cue-card"
                          style={{ borderLeft: '3px solid #06b6d4', padding: '4px 6px' }}
                          draggable
                          onDragStart={(e) => startDrag(e, payload)}
                          onClick={() => {
                            setBpmInput(val);
                            audition(payload);
                          }}
                          onDoubleClick={() => onQuickAddEvent?.(payload)}
                        >
                          <div className="cue-card-name" style={{ fontSize: 11 }}>{val}</div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })()}

            {(fxFilter === 'all' || fxFilter === 'master') && (
              <div className="fx-section-box">
                <div className="cat-group-label" style={{ color: '#10b981' }}>
                  <span>
                    <SunMedium size={11} style={{ display: 'inline', marginRight: 5 }} />
                    GRAND MASTER (DIMMER)
                  </span>
                </div>
                <div className="cue-grid">
                  {[100, 75, 50, 25, 0].map((pct) => {
                    const payload = {
                      type: 'master',
                      lane: 'fx',
                      masterValue: pct,
                      label: `Master ${pct}%`,
                      color: '#10b981',
                      duration: 1.0,
                    };
                    return (
                      <div
                        key={pct}
                        className="cue-card"
                        style={{ borderLeft: '3px solid #10b981' }}
                        draggable
                        onDragStart={(e) => startDrag(e, payload)}
                        onClick={() => audition(payload)}
                        onDoubleClick={() => onQuickAddEvent?.(payload)}
                      >
                        <div className="cue-card-name">Master {pct}%</div>
                        <div className="cue-card-meta">
                          <span>CC7</span>
                          <span>{Math.round((pct / 100) * 127)}</span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {(fxFilter === 'all' || fxFilter === 'mute') && (
              <div className="fx-section-box">
                <div className="cat-group-label" style={{ color: '#f59e0b' }}>
                  <span>
                    <VolumeX size={11} style={{ display: 'inline', marginRight: 5 }} />
                    GROUP MUTES
                  </span>
                </div>
                <div className="cue-grid">
                  {GROUP_MUTES.map((g) => {
                    const payload = {
                      type: 'mute',
                      lane: 'fx',
                      muteIndex: g.index,
                      label: g.name,
                      color: '#f59e0b',
                      duration: 1.0,
                    };
                    return (
                      <div
                        key={g.index}
                        className="cue-card"
                        style={{ borderLeft: '3px solid #f59e0b' }}
                        draggable
                        onDragStart={(e) => startDrag(e, payload)}
                        onClick={() => audition(payload)}
                        onDoubleClick={() => onQuickAddEvent?.(payload)}
                      >
                        <div className="cue-card-name">{g.name}</div>
                        <div className="cue-card-meta"><span>TOGGLE</span><span>N{52 + g.index}</span></div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {(fxFilter === 'all' || fxFilter === 'release') && (
              <div className="fx-section-box">
                <div className="cat-group-label" style={{ color: '#ef4444' }}>
                  <span>
                    <RotateCcw size={11} style={{ display: 'inline', marginRight: 5 }} />
                    RELEASE / RESET
                  </span>
                </div>
                <div
                  className="cue-card"
                  style={{ borderLeft: '3px solid #ef4444' }}
                  draggable
                  onDragStart={(e) =>
                    startDrag(e, {
                      type: 'release',
                      lane: 'fx',
                      label: 'RELEASE ALL',
                      color: '#ef4444',
                      duration: 1.0,
                    })
                  }
                  onClick={() => audition({ type: 'release' })}
                  onDoubleClick={() =>
                    onQuickAddEvent?.({
                      type: 'release',
                      lane: 'fx',
                      label: 'RELEASE ALL',
                      color: '#ef4444',
                      duration: 1.0,
                    })
                  }
                >
                  <div className="cue-card-name">RELEASE ALL OVERRIDES</div>
                  <div className="cue-card-meta">
                    <span>Clears Color, Mute, Accents, Fade, Speed</span>
                    <span>N42</span>
                  </div>
                </div>
              </div>
            )}
          </>
        )}

        {/* METAL MACROS TAB — Drag or double-click to stamp multi-track beat-synced patterns */}
        {tab === 'macros' && (
          <div>
            <div className="cat-group-label" style={{ color: '#f43f5e' }}>
              <span>
                <Flame size={11} style={{ display: 'inline', marginRight: 5 }} />
                METAL MACRO STAMPS (BPM-SYNCED)
              </span>
            </div>
            <p style={{ fontSize: 10.5, color: '#64748b', marginBottom: 8, lineHeight: 1.4 }}>
              Drag onto any track or section—or double-click to stamp at the playhead. Expands automatically across Cues, HITs, Colors &amp; FX.
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {METAL_MACROS.map((m) => {
                const payload = {
                  type: 'macro',
                  macroId: m.id,
                  label: m.name,
                  color: m.color,
                };
                return (
                  <div
                    key={m.id}
                    className="cue-card"
                    style={{ borderLeft: `3px solid ${m.color}`, padding: '8px 10px' }}
                    draggable
                    onDragStart={(e) => startDrag(e, payload)}
                    onDoubleClick={() => onQuickAddEvent?.(payload)}
                    title={`Drag onto timeline or double-click to stamp "${m.name}" at playhead`}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                      <div className="cue-card-name">{m.name}</div>
                      <span
                        style={{
                          fontSize: 9.5,
                          fontWeight: 800,
                          padding: '1px 5px',
                          borderRadius: 4,
                          background: `${m.color}22`,
                          color: m.color,
                          flexShrink: 0,
                        }}
                      >
                        {m.badge}
                      </span>
                    </div>
                    <div className="cue-card-meta" style={{ marginTop: 2 }}>
                      <span>{m.sub}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
});

export default LightPalette;
