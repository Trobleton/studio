import React, { useState } from 'react';
import { X, Play, Wand2, Trash2, Plus, Table2, Palette } from 'lucide-react';
import { SECTION_TYPES, getSectionTypeMeta, enrichSectionMetadata } from '../lib/audioAnalyzer';
import { COLOR_CHIPS } from '../lib/kohadaMidi';
import { METAL_THEMES } from '../lib/metalShowPlanner';
import { beatsBetween, shiftBeats, tempoAt, tempoStretches, withSectionTempos } from '../lib/tempoMap';
import { Dialog } from './ui/dialog';
import { Button } from './ui/button';
import type { ShowData, ShowItem, SongSection } from '../types/kohada';

function fmtTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export interface CueSheetModalProps {
  show: ShowData | ShowItem | null;
  themeId?: string;
  intensity?: string;
  onSelectTheme?: (themeId: string) => void;
  onUpdateSections: (sections: SongSection[]) => void;
  onSeekAndSelect?: (sec: SongSection) => void;
  onPlanSection?: (secId: string, themeId?: string) => void;
  onPlanAll?: (themeId?: string, intensity?: string) => void;
  onClose: () => void;
}

export default function CueSheetModal({
  show,
  themeId,
  intensity,
  onSelectTheme,
  onUpdateSections,
  onSeekAndSelect,
  onPlanSection,
  onPlanAll,
  onClose,
}: CueSheetModalProps) {
  const [selectedTheme, setSelectedTheme] = useState(themeId || 'blood-halo');
  const sections = (show?.sections || []).map(enrichSectionMetadata);
  // Bars are counted at the tempo in effect: the song's, its BPM events, then each section's own.
  const tempo = tempoStretches(show?.events, Math.max(40, Math.min(300, Number(show?.bpm) || 140)));

  const updateRow = (secId: string, patch: Partial<SongSection>) => {
    const next = sections.map((s) => (s.id === secId ? enrichSectionMetadata({ ...s, ...patch }) : s));
    onUpdateSections(next);
  };

  const applyThemeColors = () => {
    const theme = METAL_THEMES.find((t) => t.id === selectedTheme) || METAL_THEMES[0];
    const next = sections.map((s) => ({
      ...s,
      colorIndex: theme.roleColors[s.role || ''] ?? 11,
    }));
    onUpdateSections(next);
    onSelectTheme?.(selectedTheme);
  };

  const snapSectionsToBars = () => {
    if (sections.length <= 1) return;
    const next = sections.map((s) => ({ ...s }));
    for (let i = 0; i < next.length - 1; i++) {
      const counted = withSectionTempos(tempo, next.slice(0, i + 1));
      const snappedBars = Math.max(1, Math.round(beatsBetween(counted, next[i].start, next[i].end) / 4));
      const newEnd = Number(
        Math.min(
          next[next.length - 1].end - 0.5,
          shiftBeats(counted, next[i].start, snappedBars * 4)
        ).toFixed(2)
      );
      if (newEnd > next[i].start + 0.5 && newEnd < next[i + 1].end - 0.5) {
        next[i].end = newEnd;
        next[i + 1].start = newEnd;
      }
    }
    onUpdateSections(next);
  };

  const splitSectionHalf = (idx: number) => {
    const target = sections[idx];
    if (!target || target.end - target.start < 2) return;
    const mid = Number(((target.start + target.end) / 2).toFixed(2));
    const left = { ...target, end: mid };
    const right = enrichSectionMetadata({
      id: `sec_cs_${Date.now()}`,
      name: `${target.name} B`,
      role: target.role,
      start: mid,
      end: target.end,
      color: target.color,
    });
    const next = [...sections.slice(0, idx), left, right, ...sections.slice(idx + 1)];
    onUpdateSections(next);
  };

  const deleteRow = (idx: number) => {
    if (sections.length <= 1) return;
    const next = [...sections];
    if (idx === 0) {
      next[1] = { ...next[1], start: 0 };
    } else {
      next[idx - 1] = { ...next[idx - 1], end: next[idx].end };
    }
    next.splice(idx, 1);
    onUpdateSections(next);
  };

  return (
    <Dialog open onClose={onClose} className="w-[min(1060px,94vw)]">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <div>
            <h3 style={{ fontSize: 15, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 7, color: 'var(--text-0)' }}>
              <Table2 size={16} color="var(--accent)" />
              Song Cue Sheet — {show?.title || 'Untitled Song'}
            </h3>
            <p style={{ fontSize: 11.5, color: 'var(--text-1)', marginTop: 2 }}>
              Map this song’s structure, energy, tempo feel, entry transitions, color arc &amp; lyric notes in one view, then generate the lighting foundation.
            </p>
          </div>
          <Button variant="ghost" size="icon" onClick={onClose}>
            <X size={14} />
          </Button>
        </div>

        {/* Quick Theme Bar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
            padding: '8px 10px',
            borderRadius: 6,
            background: 'var(--bg-0)',
            border: '1px solid var(--border)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Palette size={14} color="var(--accent)" />
            <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--text-0)' }}>Metal Color Arc:</span>
            <select
              className="select"
              value={selectedTheme}
              onChange={(e) => {
                setSelectedTheme(e.target.value);
                onSelectTheme?.(e.target.value);
              }}
            >
              {METAL_THEMES.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <button className="btn btn-sm" onClick={applyThemeColors} title="Lock this theme's color chips onto every section row">
              Stamp Theme Colors
            </button>
            <button
              className="btn btn-sm"
              onClick={snapSectionsToBars}
              title="Snap section boundaries to exact musical bar lengths based on BPM"
            >
              Snap to Bars
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 11.5, color: 'var(--text-2)' }}>
              {sections.length} sections · {show?.bpm || 140} BPM
            </span>
            <button
              className="btn btn-primary btn-sm"
              onClick={() => {
                onPlanAll?.(selectedTheme, intensity);
                onClose();
              }}
            >
              <Wand2 size={13} />
              Generate Song Foundation
            </button>
          </div>
        </div>

        {/* Scrollable Cue Sheet Table */}
        <div className="cuesheet-table-wrap">
          <table className="cuesheet-table">
            <thead>
              <tr>
                <th style={{ width: 32 }}>#</th>
                <th style={{ width: 96 }}>Time / Bars</th>
                <th style={{ minWidth: 145 }}>Section Name</th>
                <th style={{ width: 128 }}>Archetype</th>
                <th style={{ width: 62 }}>BPM</th>
                <th style={{ width: 70 }}>Feel</th>
                <th style={{ width: 108 }}>Entry</th>
                <th style={{ width: 110 }}>Color</th>
                <th style={{ width: 56 }}>GM%</th>
                <th style={{ minWidth: 130 }}>Cue / Lyric Note</th>
                <th style={{ width: 108, textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {(() => {
                const counted = withSectionTempos(tempo, sections);
                return sections.map((sec, idx) => {
                  // The BPM field shows the section's own value, else the tempo at its start.
                  const explicitBpm = Number(sec.bpm);
                  const hasBpm = Number.isFinite(explicitBpm) && explicitBpm >= 40 && explicitBpm <= 300;
                  const runningBpm = tempoAt(counted, sec.start)!.bpm;
                  const dur = Math.max(0, sec.end - sec.start);
                  const bars = beatsBetween(counted, sec.start, sec.end) / 4;
                  return (
                    <tr key={sec.id}>
                      <td style={{ color: '#64748b', fontWeight: 700 }}>{idx + 1}</td>
                      <td>
                        <button
                          className="cuesheet-time-btn"
                          onClick={() => {
                            onSeekAndSelect?.(sec);
                            onClose();
                          }}
                          title="Jump playhead to this section"
                        >
                          <Play size={10} />
                          {fmtTime(sec.start)}–{fmtTime(sec.end)}
                        </button>
                        <div style={{ fontSize: 9.5, color: '#64748b', marginTop: 1 }}>
                          {dur.toFixed(1)}s · {bars.toFixed(1)} bar{bars >= 1.5 ? 's' : ''}
                        </div>
                      </td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                          <span
                            style={{
                              width: 8,
                              height: 22,
                              borderRadius: 3,
                              background: sec.color || '#38bdf8',
                              flexShrink: 0,
                            }}
                          />
                          <input
                            className="input"
                            style={{ width: '100%', padding: '4px 6px', fontWeight: 600 }}
                            value={sec.name}
                            onChange={(e) => {
                              const name = e.target.value;
                              updateRow(sec.id, { name });
                            }}
                          />
                        </div>
                      </td>
                      <td>
                        <select
                          className="select"
                          style={{ width: '100%', padding: '4px 5px', fontSize: 11.5, color: sec.color, fontWeight: 600 }}
                          value={sec.role || 'heavy-verse'}
                          onChange={(e) => {
                            const meta = getSectionTypeMeta(e.target.value);
                            updateRow(sec.id, {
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
                      </td>
                      <td>
                        <input
                          type="number"
                          className="input"
                          min={40}
                          max={300}
                          step={0.5}
                          placeholder={String(runningBpm)}
                          value={hasBpm && sec.bpm != null ? sec.bpm : ''}
                          onChange={(e) => {
                            const raw = e.target.value.trim();
                            if (!raw) {
                              updateRow(sec.id, { bpm: null });
                            } else {
                              const v = Number(raw);
                              if (Number.isFinite(v)) updateRow(sec.id, { bpm: v });
                            }
                          }}
                          style={{
                            width: '100%',
                            padding: '4px 4px',
                            textAlign: 'center',
                            fontWeight: hasBpm ? 700 : 400,
                            color: hasBpm ? '#22d3ee' : undefined,
                          }}
                          title="Optional mid-song BPM change for this section (emits a 4-tap Kohada LX BPM sync)"
                        />
                      </td>
                    <td>
                      <select
                        className="select"
                        style={{ width: '100%', padding: '4px 4px', fontSize: 11.5 }}
                        value={sec.feel || 'normal'}
                        onChange={(e) => updateRow(sec.id, { feel: e.target.value })}
                      >
                        <option value="half">½x</option>
                        <option value="normal">1x</option>
                        <option value="double">2x</option>
                      </select>
                    </td>
                    <td>
                      <select
                        className="select"
                        style={{ width: '100%', padding: '4px 4px', fontSize: 11.5 }}
                        value={sec.transition || 'smooth'}
                        onChange={(e) => updateRow(sec.id, { transition: e.target.value })}
                      >
                        <option value="smooth">Smooth</option>
                        <option value="fast">Fast (0.5bt)</option>
                        <option value="snap">⚡ Snap</option>
                        <option value="blackout-snap">BO + ⚡ Snap</option>
                        <option value="slow">Slow (8bt)</option>
                      </select>
                    </td>
                    <td>
                      <select
                        className="select"
                        style={{ width: '100%', padding: '4px 4px', fontSize: 11.5 }}
                        value={Number.isInteger(sec.colorIndex) ? String(sec.colorIndex) : 'auto'}
                        onChange={(e) =>
                          updateRow(sec.id, {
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
                    </td>
                    <td>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        step={5}
                        className="input"
                        style={{ width: '100%', padding: '4px 4px', textAlign: 'center' }}
                        value={sec.masterPct ?? 100}
                        onChange={(e) =>
                          updateRow(sec.id, {
                            masterPct: Math.max(0, Math.min(100, Number(e.target.value) || 0)),
                          })
                        }
                      />
                    </td>
                    <td>
                      <input
                        className="input"
                        style={{ width: '100%', padding: '4px 6px', fontSize: 11.5 }}
                        placeholder="Lyric / cue note..."
                        value={sec.notes || ''}
                        onChange={(e) => updateRow(sec.id, { notes: e.target.value })}
                      />
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 4, justifyContent: 'flex-end' }}>
                        <button
                          className="btn btn-sm"
                          style={{ padding: '3px 6px', borderColor: 'rgba(244,63,94,0.45)', color: '#fda4af' }}
                          onClick={() => onPlanSection?.(sec.id, selectedTheme)}
                          title="Generate lighting for ONLY this section"
                        >
                          <Wand2 size={11} />
                        </button>
                        <button
                          className="btn btn-sm"
                          style={{ padding: '3px 6px' }}
                          onClick={() => splitSectionHalf(idx)}
                          title="Split this section in half"
                        >
                          <Plus size={11} />
                        </button>
                        <button
                          className="btn btn-sm btn-danger"
                          style={{ padding: '3px 6px' }}
                          disabled={sections.length <= 1}
                          onClick={() => deleteRow(idx)}
                          title="Merge / Delete section"
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              });
              })()}
            </tbody>
          </table>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <Button onClick={onClose}>Done</Button>
        </div>
    </Dialog>
  );
}
