import React, { useState, useMemo } from 'react';
import { FolderOpen, Search, Sparkles, Zap, Palette, Sliders, VolumeX, RotateCcw, Gauge, SunMedium } from 'lucide-react';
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

const FX_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'fade', label: 'Fade' },
  { id: 'speed', label: 'Speed' },
  { id: 'master', label: 'Master' },
  { id: 'mute', label: 'Mute' },
  { id: 'release', label: 'Release' },
];

export default function LightPalette({ kohadaShow, onImportAsset, onQuickAddEvent, onHoverPreview }) {
  const [tab, setTab] = useState('cues'); // cues | hits | colors | fx
  const [cueSortMode, setCueSortMode] = useState('group'); // group | page | az
  const [groupFilter, setGroupFilter] = useState('all'); // all | 0 | 1 | 2 | 3
  const [pageIdx, setPageIdx] = useState(0);
  const [fxFilter, setFxFilter] = useState('all');
  const [query, setQuery] = useState('');

  const pages = kohadaShow?.pages || [];
  const currentPage = pages[pageIdx] || pages[0];

  // Flatten all non-empty cues across all 4 pages
  const allCues = useMemo(() => {
    const out = [];
    for (const p of pages) {
      for (const c of p.cues || []) {
        if (!c.empty) out.push(c);
      }
    }
    return out;
  }, [pages]);

  const filteredCuesView = useMemo(() => {
    const q = query.trim().toLowerCase();
    const matchesQuery = (c) =>
      !q || c.name.toLowerCase().includes(q) || (c.cueId || '').toLowerCase().includes(q);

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

  const startDrag = (e, payload) => {
    e.dataTransfer.setData('application/x-kohada-event', JSON.stringify(payload));
    e.dataTransfer.effectAllowed = 'copy';
  };

  const audition = (payload) => {
    midiEngine.triggerEvent(payload);
  };

  return (
    <aside className="palette-panel">
      <div className="palette-header">
        <div className="palette-title-row">
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: '#f1f5f9' }}>Kohada LX Palette</div>
            <div
              style={{
                fontSize: 10.5,
                color: '#64748b',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
              }}
              title={kohadaShow?.sourcePath || 'Built-in Generic Grid'}
            >
              {kohadaShow ? kohadaShow.showName : 'Generic 4-Page Grid'}
            </div>
          </div>
          <button className="btn btn-sm" onClick={onImportAsset} title="Load KohadaShow .asset from Unity">
            <FolderOpen size={13} />
            .asset
          </button>
        </div>

        {/* 4 Dedicated Main Tabs */}
        <div className="palette-tabs palette-tabs-4">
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
                <option value="page">By Page (Page 1–4)</option>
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
              <div className="page-pills">
                {pages.map((p, idx) => (
                  <button
                    key={p.name + idx}
                    className={`page-pill ${pageIdx === idx ? 'active' : ''}`}
                    onClick={() => setPageIdx(idx)}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            )}

            <div style={{ position: 'relative' }}>
              <Search
                size={13}
                style={{ position: 'absolute', left: 8, top: 7, color: '#64748b', pointerEvents: 'none' }}
              />
              <input
                className="input"
                style={{ width: '100%', paddingLeft: 26 }}
                placeholder="Search all cues..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          </>
        )}

        {/* Page selector for HITs */}
        {tab === 'hits' && pages.length > 0 && (
          <div className="page-pills">
            {pages.map((p, idx) => (
              <button
                key={p.name + idx}
                className={`page-pill ${pageIdx === idx ? 'active' : ''}`}
                onClick={() => setPageIdx(idx)}
              >
                {p.name}
              </button>
            ))}
          </div>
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
                    return (
                      <div
                        key={`${cue.page}_${cue.slot}`}
                        className="cue-card cue-card-visual"
                        style={{ borderTop: `2px solid ${rm.color}` }}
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
                          })
                        }
                        onMouseLeave={() => onHoverPreview?.(null)}
                        title={`Drag onto any track or section • Fade: ${fadeTag} • Click to audition live`}
                      >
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

        {/* DEDICATED FX TAB — Separate Sections for Fade, Speed, Master, Mute, Release */}
        {tab === 'fx' && (
          <>
            {(fxFilter === 'all' || fxFilter === 'fade') && (
              <div className="fx-section-box">
                <div className="cat-group-label" style={{ color: '#a78bfa' }}>
                  <span>
                    <Sliders size={11} style={{ display: 'inline', marginRight: 5 }} />
                    FADE OVERRIDES
                  </span>
                </div>
                <div className="cue-grid">
                  {FADE_PRESETS.map((f) => {
                    const payload = {
                      type: 'fade',
                      lane: 'fx',
                      fadeIndex: f.index,
                      label: `Fade: ${f.name}`,
                      color: '#8b5cf6',
                      duration: 1.0,
                    };
                    return (
                      <div
                        key={f.index}
                        className="cue-card"
                        style={{ borderLeft: '3px solid #8b5cf6' }}
                        draggable
                        onDragStart={(e) => startDrag(e, payload)}
                        onClick={() => audition(payload)}
                        onDoubleClick={() => onQuickAddEvent?.(payload)}
                      >
                        <div className="cue-card-name">{f.name}</div>
                        <div className="cue-card-meta"><span>FADE</span><span>N{72 + f.index}</span></div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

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
      </div>
    </aside>
  );
}
