// Kohada Show Plan Importer (.kplan.json / .kshow.json / .sections.json)
// Imports AI-generated or external show plans containing sections, cues, HITs,
// accents, color overrides, FX (fade, speed, master, mute, release), and markers.

import {
  COLOR_CHIPS,
  ACCENTS,
  FADE_PRESETS,
  SPEED_PRESETS,
  GROUP_MUTES,
  ROW_META,
} from './kohadaMidi';
import { migrateFadeEventsToCues } from './transitionMath';
import { getSectionColor, enrichSectionMetadata } from './audioAnalyzer';
import { parseTimestamp } from './sectionImporter';
import type { KohadaCue, KohadaHit, KohadaShowAsset, SongSection, TimelineEvent } from '../types/kohada';

interface CatalogLookup {
  cuesById: Map<string, KohadaCue>;
  cuesByName: Map<string, KohadaCue>;
  hitsById: Map<string, KohadaHit>;
  hitsByName: Map<string, KohadaHit>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type RawPlanRecord = Record<string, any>;

function normalizeKey(str: unknown): string {
  return String(str || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function buildCatalogLookup(kohadaShow: KohadaShowAsset | null | undefined): CatalogLookup {
  const cuesById = new Map<string, KohadaCue>();
  const cuesByName = new Map<string, KohadaCue>();
  const hitsById = new Map<string, KohadaHit>();
  const hitsByName = new Map<string, KohadaHit>();

  for (const page of kohadaShow?.pages || []) {
    for (const cue of page.cues || []) {
      if (cue.empty) continue;
      if (cue.cueId) cuesById.set(normalizeKey(cue.cueId), cue);
      if (cue.name) {
        const key = normalizeKey(cue.name);
        if (!cuesByName.has(key)) cuesByName.set(key, cue);
      }
    }
    for (const hit of page.hits || []) {
      if (hit.empty) continue;
      if (hit.cueId) hitsById.set(normalizeKey(hit.cueId), hit);
      if (hit.name) {
        const key = normalizeKey(hit.name);
        if (!hitsByName.has(key)) hitsByName.set(key, hit);
      }
    }
  }

  return { cuesById, cuesByName, hitsById, hitsByName };
}

function resolveCue(
  raw: RawPlanRecord,
  kohadaShow: KohadaShowAsset | null | undefined,
  lookup: CatalogLookup
): Partial<KohadaCue> {
  const pages = kohadaShow?.pages || [];

  // 1. Try explicit cueId or cueName / label first if page/slot omitted
  const hasExplicitCoords =
    Number.isInteger(raw.page) &&
    Number.isInteger(raw.slot) &&
    raw.page >= 0 &&
    raw.slot >= 0 &&
    raw.slot < 32;

  let matched = null;
  if (raw.cueId) {
    matched = lookup.cuesById.get(normalizeKey(raw.cueId)) || null;
  }
  if (!matched && (raw.cueName || (!hasExplicitCoords && raw.label))) {
    matched = lookup.cuesByName.get(normalizeKey(raw.cueName || raw.label)) || null;
  }

  if (matched) {
    return matched;
  }

  // 2. Fall back to page + slot lookup in loaded kohadaShow
  if (hasExplicitCoords) {
    const pageObj = pages[raw.page];
    const cueObj = pageObj?.cues?.[raw.slot];
    if (cueObj && !cueObj.empty) return cueObj;
    const row = Math.floor(raw.slot / 8);
    return {
      page: raw.page,
      slot: raw.slot,
      row,
      category: raw.category || ROW_META[row]?.name || 'AMBIENT',
      name: raw.cueName || raw.label || `Cue #${raw.slot + 1}`,
      fadeBeats: raw.fadeBeats ?? 4,
      delaySpread: raw.delaySpread ?? 0,
    };
  }

  // 3. Fallback by category name if provided
  if (raw.category) {
    const cat = normalizeKey(raw.category);
    const rowIdx = ROW_META.findIndex((r) => normalizeKey(r.name) === cat);
    if (rowIdx >= 0 && pages[0]) {
      const candidate = pages[0].cues?.find((c) => c.row === rowIdx && !c.empty);
      if (candidate) return candidate;
    }
  }

  // 4. Default to first non-empty cue on page 0
  return (
    pages[0]?.cues?.find((c) => !c.empty) || {
      page: 0,
      slot: 0,
      row: 0,
      category: 'AMBIENT',
      name: raw.label || 'Cue 1',
      fadeBeats: 4,
      delaySpread: 0,
    }
  );
}

function resolveHit(
  raw: RawPlanRecord,
  kohadaShow: KohadaShowAsset | null | undefined,
  lookup: CatalogLookup
): Partial<KohadaHit> {
  const pages = kohadaShow?.pages || [];
  const hasExplicitCoords =
    Number.isInteger(raw.page) &&
    Number.isInteger(raw.hitIndex) &&
    raw.page >= 0 &&
    raw.hitIndex >= 0 &&
    raw.hitIndex < 8;

  let matched = null;
  if (raw.cueId) {
    matched = lookup.hitsById.get(normalizeKey(raw.cueId)) || null;
  }
  if (!matched && (raw.hitName || (!hasExplicitCoords && raw.label))) {
    matched = lookup.hitsByName.get(normalizeKey(raw.hitName || raw.label)) || null;
  }
  if (matched) return matched;

  if (hasExplicitCoords) {
    const hitObj = pages[raw.page]?.hits?.[raw.hitIndex];
    if (hitObj && !hitObj.empty) return hitObj;
    return {
      page: raw.page,
      index: raw.hitIndex,
      name: raw.hitName || raw.label || `HIT ${raw.hitIndex + 1}`,
    };
  }

  return (
    pages[0]?.hits?.find((h) => !h.empty) || {
      page: 0,
      index: 0,
      name: raw.label || 'HIT 1',
    }
  );
}

function resolveAccentIndex(raw: RawPlanRecord): number {
  if (Number.isInteger(raw.accentIndex) && raw.accentIndex >= 0 && raw.accentIndex < ACCENTS.length) {
    return raw.accentIndex;
  }
  const key = normalizeKey(raw.accent || raw.label);
  if (key.includes('white') || key.includes('house')) return 0;
  if (key.includes('black')) return 1;
  if (key.includes('strobe')) return 2;
  return 2;
}

function resolveColorIndex(raw: RawPlanRecord): number {
  if (Number.isInteger(raw.colorIndex) && raw.colorIndex >= 0 && raw.colorIndex < COLOR_CHIPS.length) {
    return raw.colorIndex;
  }
  const key = normalizeKey(raw.colorName || raw.color || raw.label);
  if (!key || key === 'off' || key === 'none' || key.includes('color off') || key === 'clear') {
    return 11;
  }
  const exact = COLOR_CHIPS.find((c) => normalizeKey(c.name) === key);
  if (exact) return exact.index;
  const partial = COLOR_CHIPS.find(
    (c) => normalizeKey(c.name).includes(key) || key.includes(normalizeKey(c.name))
  );
  if (partial) return partial.index;
  // Common aliases
  if (key.includes('crimson') || key.includes('scarlet')) return 0;
  if (key.includes('gold') || key.includes('yellow')) return 2;
  if (key.includes('teal') || key.includes('aqua') || key.includes('ice')) return 4;
  if (key.includes('violet') || key.includes('indigo')) return 7;
  if (key.includes('white')) return key.includes('warm') ? 8 : 9;
  if (key.includes('rose') || key.includes('hot pink')) return 10;
  return 11;
}

function resolveFadeIndex(raw: RawPlanRecord): number {
  if (Number.isInteger(raw.fadeIndex) && raw.fadeIndex >= 0 && raw.fadeIndex < FADE_PRESETS.length) {
    return raw.fadeIndex;
  }
  const key = normalizeKey(raw.fade || raw.label);
  if (key.includes('snap') || key === '0' || key.includes('instant')) return 0;
  if (key.includes('fast') || key.includes('0 5')) return 1;
  if (key.includes('slow') || key.includes('8')) return 2;
  return 3; // CUE DEFAULT
}

function resolveSpeedIndex(raw: RawPlanRecord): number {
  if (Number.isInteger(raw.speedIndex) && raw.speedIndex >= 0 && raw.speedIndex < SPEED_PRESETS.length) {
    return raw.speedIndex;
  }
  const key = normalizeKey(raw.speed || raw.label);
  if (key.includes('0 5') || key.includes('half') || key.includes('slow')) return 0;
  if (key.includes('2 0') || key === '2x' || key === '2' || key.includes('double') || key.includes('fast')) {
    return 2;
  }
  return 1; // 1.0x
}

function resolveMuteIndex(raw: RawPlanRecord): number {
  if (Number.isInteger(raw.muteIndex) && raw.muteIndex >= 0 && raw.muteIndex < GROUP_MUTES.length) {
    return raw.muteIndex;
  }
  const m = String(raw.mute || raw.label || '').match(/[1-4]/);
  return m ? Number(m[0]) - 1 : 0;
}

/**
 * Parses and normalizes a Kohada Show Plan (.kplan.json / .kshow.json / JSON string)
 * into a ready-to-apply show payload with validated sections, events, markers, and summary.
 */
export function parseShowPlan(
  rawInput: string | RawPlanRecord,
  {
    kohadaShow = null,
    fallbackDuration = 0,
  }: { kohadaShow?: KohadaShowAsset | null; fallbackDuration?: number } = {}
) {
  const data =
    typeof rawInput === 'string'
      ? JSON.parse(String(rawInput).trim())
      : rawInput;

  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Show plan must be a JSON object.');
  }

  const hasSections = Array.isArray(data.sections) && data.sections.length > 0;
  const hasEvents = Array.isArray(data.events) && data.events.length > 0;
  const hasMarkers = Array.isArray(data.markers) && data.markers.length > 0;

  if (!hasSections && !hasEvents && !hasMarkers) {
    throw new Error('Show plan JSON must contain at least one of "sections", "events", or "markers".');
  }

  const now = Date.now();
  const lookup = buildCatalogLookup(kohadaShow);

  const bpmRaw = Number(data.bpm);
  const bpm = Number.isFinite(bpmRaw) && bpmRaw >= 40 && bpmRaw <= 240 ? Math.round(bpmRaw) : null;

  const durationRaw = parseTimestamp(data.duration);
  const planDuration = Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : 0;

  // Normalize sections
  let sections: SongSection[] = [];
  if (hasSections) {
    const rawSecs = (data.sections as RawPlanRecord[])
      .map((s) => ({
        name: String(s.name || s.label || 'Section').trim(),
        start: parseTimestamp(s.start ?? s.time ?? s.startTime),
        end: s.end != null ? parseTimestamp(s.end) : s.endTime != null ? parseTimestamp(s.endTime) : null,
        color: (s.color as string) || null,
        role: (s.role as string) || null,
        energy: s.energy as number | undefined,
        feel: (s.feel as string) || null,
        transition: (s.transition as string) || null,
        colorIndex: typeof s.colorIndex === 'number' && Number.isInteger(s.colorIndex) ? s.colorIndex : null,
        masterPct: s.masterPct as number | undefined,
        notes: (s.notes as string) || '',
      }))
      .filter((s) => Number.isFinite(s.start))
      .sort((a, b) => a.start - b.start);

    if (rawSecs.length > 0) {
      const maxEnd = Math.max(
        fallbackDuration || 0,
        planDuration || 0,
        rawSecs[rawSecs.length - 1].end || rawSecs[rawSecs.length - 1].start + 8
      );
      sections = rawSecs.map((item, idx) => {
        const nextStart = idx + 1 < rawSecs.length ? rawSecs[idx + 1].start : maxEnd;
        const end =
          item.end != null && item.end > item.start
            ? Math.min(maxEnd, item.end)
            : Math.max(item.start + 0.5, nextStart);
        return enrichSectionMetadata({
          id: `sec_plan_${now}_${idx}`,
          name: item.name || `Section ${idx + 1}`,
          start: Number(item.start.toFixed(2)),
          end: Number(end.toFixed(2)),
          color: item.color || getSectionColor(item.name),
          role: item.role || undefined,
          energy: item.energy,
          feel: item.feel,
          transition: item.transition,
          colorIndex: item.colorIndex,
          masterPct: item.masterPct,
          notes: item.notes,
        });
      });
    }
  }

  // Normalize events
  const events: TimelineEvent[] = [];
  const counts = {
    cue: 0,
    hit: 0,
    accent: 0,
    color: 0,
    fade: 0,
    speed: 0,
    bpm: 0,
    master: 0,
    mute: 0,
    release: 0,
  };

  if (hasEvents) {
    (data.events as RawPlanRecord[]).forEach((raw, idx) => {
      if (!raw || typeof raw !== 'object') return;
      const type = normalizeKey(raw.type);
      const time = parseTimestamp(raw.time ?? raw.start);
      if (!Number.isFinite(time)) return;
      const clampedTime = Math.max(0, Number(time.toFixed(3)));
      const id = `evt_plan_${now}_${idx}_${Math.random().toString(36).slice(2, 5)}`;

      switch (type) {
        case 'cue': {
          const resolved = resolveCue(raw, kohadaShow, lookup);
          const row = resolved.row ?? Math.floor((resolved.slot ?? 0) / 8);
          const rm = ROW_META[row] || ROW_META[0];
          events.push({
            id,
            type: 'cue',
            lane: raw.lane || 'cues',
            page: resolved.page ?? 0,
            slot: resolved.slot ?? 0,
            category: resolved.category || rm.name,
            label: resolved.name || raw.label || `Cue ${(resolved.slot ?? 0) + 1}`,
            color: rm.color,
            fadeBeats: resolved.fadeBeats ?? raw.fadeBeats ?? 4,
            delaySpread: resolved.delaySpread ?? raw.delaySpread ?? 0,
            time: clampedTime,
            duration: Math.max(0.4, Number(raw.duration) || 2.0),
          });
          counts.cue++;
          break;
        }
        case 'hit': {
          const resolved = resolveHit(raw, kohadaShow, lookup);
          events.push({
            id,
            type: 'hit',
            lane: raw.lane || 'hits',
            page: resolved.page ?? 0,
            hitIndex: resolved.index ?? 0,
            label: resolved.name || raw.label || `HIT ${(resolved.index ?? 0) + 1}`,
            color: '#06b6d4',
            time: clampedTime,
            duration: Math.max(0.15, Number(raw.duration) || 1.0),
          });
          counts.hit++;
          break;
        }
        case 'accent': {
          const accentIndex = resolveAccentIndex(raw);
          const acc = ACCENTS[accentIndex] || ACCENTS[2];
          events.push({
            id,
            type: 'accent',
            lane: raw.lane || 'hits',
            accentIndex,
            label: acc.name,
            color: accentIndex === 2 ? '#38bdf8' : accentIndex === 0 ? '#cbd5e1' : '#475569',
            time: clampedTime,
            duration: Math.max(0.15, Number(raw.duration) || (acc.mode === 'hold' ? 1.5 : 0.75)),
          });
          counts.accent++;
          break;
        }
        case 'color': {
          const colorIndex = resolveColorIndex(raw);
          const chip = COLOR_CHIPS[colorIndex] || COLOR_CHIPS[11];
          events.push({
            id,
            type: 'color',
            lane: raw.lane || 'colors',
            colorIndex,
            label: chip.name,
            color: chip.hex,
            time: clampedTime,
            duration: Math.max(0.4, Number(raw.duration) || 1.5),
          });
          counts.color++;
          break;
        }
        case 'fade': {
          const fadeIndex = resolveFadeIndex(raw);
          const f = FADE_PRESETS[fadeIndex] || FADE_PRESETS[3];
          events.push({
            id,
            type: 'fade',
            lane: raw.lane || 'fx',
            fadeIndex,
            label: `Fade: ${f.name}`,
            color: '#8b5cf6',
            time: clampedTime,
            duration: Math.max(0.3, Number(raw.duration) || 0.8),
          });
          counts.fade++;
          break;
        }
        case 'speed': {
          const speedIndex = resolveSpeedIndex(raw);
          const sp = SPEED_PRESETS[speedIndex] || SPEED_PRESETS[1];
          events.push({
            id,
            type: 'speed',
            lane: raw.lane || 'fx',
            speedIndex,
            label: `Speed ${sp.name}`,
            color: '#6366f1',
            time: clampedTime,
            duration: Math.max(0.3, Number(raw.duration) || 1.0),
          });
          counts.speed++;
          break;
        }
        case 'bpm': {
          const targetBpm = Math.max(
            40,
            Math.min(300, Math.round((Number(raw.bpm ?? raw.value ?? bpm ?? 128) || bpm || 128) * 10) / 10)
          );
          events.push({
            id,
            type: 'bpm',
            lane: raw.lane || 'fx',
            bpm: targetBpm,
            label: `BPM ${targetBpm}`,
            color: '#06b6d4',
            time: clampedTime,
            duration: Math.max(0.3, Number(raw.duration) || 1.0),
          });
          counts.bpm++;
          break;
        }
        case 'master': {
          const pct = Math.max(0, Math.min(100, Math.round(Number(raw.masterValue ?? raw.value ?? 100))));
          events.push({
            id,
            type: 'master',
            lane: raw.lane || 'fx',
            masterValue: pct,
            label: `Master ${pct}%`,
            color: '#10b981',
            time: clampedTime,
            duration: Math.max(0.3, Number(raw.duration) || 1.0),
          });
          counts.master++;
          break;
        }
        case 'mute': {
          const muteIndex = resolveMuteIndex(raw);
          const gm = GROUP_MUTES[muteIndex] || GROUP_MUTES[0];
          events.push({
            id,
            type: 'mute',
            lane: raw.lane || 'fx',
            muteIndex,
            label: gm.name,
            color: '#f59e0b',
            time: clampedTime,
            duration: Math.max(0.3, Number(raw.duration) || 1.0),
          });
          counts.mute++;
          break;
        }
        case 'release': {
          events.push({
            id,
            type: 'release',
            lane: raw.lane || 'fx',
            label: 'RELEASE ALL',
            color: '#ef4444',
            time: clampedTime,
            duration: Math.max(0.3, Number(raw.duration) || 1.0),
          });
          counts.release++;
          break;
        }
        default:
          break;
      }
    });
  }

  const migratedEvents = migrateFadeEventsToCues(events);
  migratedEvents.sort((a, b) => a.time - b.time);
  counts.fade = 0;

  // Normalize markers
  const markers = hasMarkers
    ? (data.markers as RawPlanRecord[])
        .map((m, idx) => {
          const t = parseTimestamp(m.time ?? m.start);
          if (!Number.isFinite(t)) return null;
          return {
            id: `mkr_plan_${now}_${idx}`,
            time: Math.max(0, Number(t.toFixed(3))),
            label: String(m.label || m.name || `Mark ${idx + 1}`).trim(),
          };
        })
        .filter((m): m is { id: string; time: number; label: string } => m !== null)
        .sort((a, b) => a.time - b.time)
    : [];

  const derivedDuration = Math.max(
    fallbackDuration || 0,
    planDuration || 0,
    sections.length > 0 ? sections[sections.length - 1].end : 0,
    events.length > 0 ? events[events.length - 1].time + 4 : 0
  );

  return {
    title: data.title ? String(data.title).trim() : null,
    audioPath: data.audioPath ? String(data.audioPath).trim() : '',
    audioName: data.audioName ? String(data.audioName).trim() : '',
    bpm,
    duration: derivedDuration > 0 ? Number(derivedDuration.toFixed(2)) : 0,
    tracks: Array.isArray(data.tracks) && data.tracks.length > 0 ? data.tracks : null,
    sections,
    events: migratedEvents,
    markers,
    summary: {
      sections: sections.length,
      events: migratedEvents.length,
      markers: markers.length,
      counts,
    },
  };
}
