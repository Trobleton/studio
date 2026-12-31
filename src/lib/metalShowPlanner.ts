// Metal Lighting Show Foundation Planner for Kohada LX
// Generates cohesive, arena-ready lighting foundations from song sections across
// all 4 tracks (Main Cues, HITs & Accents, Color Override, FX & Master).

import {
  COLOR_CHIPS,
  SPEED_PRESETS,
  ROW_META,
} from './kohadaMidi';
import { enrichSectionMetadata, getSectionTypeMeta, type TransientMarker } from './audioAnalyzer';
import { lightingPhrases, selectImpacts, type Phrase } from './lightingPhrases';
import { resolveActiveState } from './playbackState';
import { buildStateSpans } from './stateSpans';
import { phraseDistance, profile, type SongAnalysis } from './songAnalysis';
import type { KohadaCue, KohadaHit, KohadaShowAsset, ShowData, SongSection, TimelineEvent } from '../types/kohada';

export interface MetalTheme {
  id: string;
  name: string;
  desc: string;
  swatches: string[];
  roleColors: Record<string, number>;
}

export const METAL_THEMES: MetalTheme[] = [
  {
    id: 'blood-halo',
    name: 'Blood & Halo',
    desc: 'Warm/Cool White cleans & choruses colliding with crimson/red breakdowns',
    swatches: ['#1fc7d8', '#ffc78c', '#e6f0ff', '#ff0501'],
    roleColors: {
      intro: 4,          // Cyan
      'clean-verse': 8,  // Warm White
      'heavy-verse': 0,  // Red
      riff: 0,           // Red
      'pre-chorus': 2,   // Amber
      chorus: 9,         // Cool White
      breakdown: 0,      // Red
      'mega-breakdown': 0, // Red
      solo: 8,           // Warm White
      bridge: 4,         // Cyan
      hits: 0,           // Red
      outro: 5,          // Blue
    },
  },
  {
    id: 'industrial-cyber',
    name: 'Industrial Cyber',
    desc: 'Cold cyan/blue verses, electric magenta hooks & strobing red drops',
    swatches: ['#1fc7d8', '#2f6bff', '#e0169b', '#ff0501'],
    roleColors: {
      intro: 4,
      'clean-verse': 4,
      'heavy-verse': 5,
      riff: 6,
      'pre-chorus': 7,
      chorus: 9,
      breakdown: 6,
      'mega-breakdown': 0,
      solo: 4,
      bridge: 5,
      hits: 6,
      outro: 4,
    },
  },
  {
    id: 'abyssal-doom',
    name: 'Abyssal Doom',
    desc: 'Deep ultraviolet & indigo atmosphere with blood-red slams',
    swatches: ['#7a1fe0', '#2f6bff', '#e0169b', '#ff0501'],
    roleColors: {
      intro: 7,
      'clean-verse': 5,
      'heavy-verse': 7,
      riff: 0,
      'pre-chorus': 6,
      chorus: 6,
      breakdown: 0,
      'mega-breakdown': 0,
      solo: 7,
      bridge: 5,
      hits: 0,
      outro: 7,
    },
  },
  {
    id: 'thrash-arena',
    name: 'Thrash Arena',
    desc: 'Classic fire-and-steel amber, orange, warm white & blinding red',
    swatches: ['#2f6bff', '#ffb020', '#ff7a1a', '#ffc78c', '#ff0501'],
    roleColors: {
      intro: 5,
      'clean-verse': 8,
      'heavy-verse': 2,
      riff: 1,
      'pre-chorus': 1,
      chorus: 8,
      breakdown: 0,
      'mega-breakdown': 0,
      solo: 9,
      bridge: 5,
      hits: 1,
      outro: 5,
    },
  },
  {
    id: 'native',
    name: 'Native Cue Palettes',
    desc: 'Uses each Kohada cue’s baked Unity colors (Color OFF unless overridden)',
    swatches: ['#64748b', '#38bdf8', '#f59e0b', '#f43f5e'],
    roleColors: {
      intro: 11,
      'clean-verse': 11,
      'heavy-verse': 11,
      riff: 11,
      'pre-chorus': 11,
      chorus: 11,
      breakdown: 11,
      'mega-breakdown': 11,
      solo: 11,
      bridge: 11,
      hits: 11,
      outro: 11,
    },
  },
];

export const INTENSITY_PRESETS = [
  { id: 'restrained', label: 'Restrained', desc: 'Longer holds, fewer impacts and no strobe accents' },
  { id: 'arena', label: 'Arena Metal', desc: 'Paired looks, selected impacts and short riser strobes' },
  { id: 'assault', label: 'Full Assault', desc: 'Faster changes, more HITs and harder cuts at peaks' },
];

const FEEL_TO_SPEED: Record<string, number> = {
  half: 0,   // 0.5x
  normal: 1, // 1.0x
  double: 2, // 2.0x
};

function collectCatalog(kohadaShow: KohadaShowAsset | null | undefined) {
  const byRow: [KohadaCue[], KohadaCue[], KohadaCue[], KohadaCue[]] = [[], [], [], []];
  const hits: KohadaHit[] = [];
  for (const page of kohadaShow?.pages || []) {
    for (const cue of page.cues || []) {
      // Dedicated band spotlights are for the operator, outside LX's 128 tiles.
      if (!cue.empty && cue.name && cue.page < 4 && cue.row >= 0 && cue.row < 4) {
        byRow[cue.row].push(cue);
      }
    }
    for (const hit of page.hits || []) {
      if (!hit.empty && hit.name && hit.page < 4) hits.push(hit);
    }
  }
  const allCues = byRow.flat();
  return { byRow, allCues, hits };
}

function makeCueEvent(
  cue: Partial<KohadaCue>,
  time: number,
  duration: number,
  idSuffix: string,
  fadeOverride: number | null = null
): TimelineEvent {
  const row = cue.row ?? Math.floor((cue.slot ?? 0) / 8);
  const rm = ROW_META[row] || ROW_META[0];
  return {
    id: `evt_plan_cue_${idSuffix}`,
    type: 'cue',
    lane: 'cues',
    page: cue.page ?? 0,
    slot: cue.slot ?? 0,
    category: cue.category || rm.name,
    cueId: cue.cueId,
    cueName: cue.name,
    label: cue.name || `Cue ${(cue.slot ?? 0) + 1}`,
    color: rm.color,
    fadeBeats: cue.fadeBeats ?? 4,
    delaySpread: cue.delaySpread ?? 0,
    time: Number(time.toFixed(3)),
    duration: Number(duration.toFixed(2)),
    ...(typeof fadeOverride === 'number' && Number.isInteger(fadeOverride) && fadeOverride !== 3
      ? { fadeOverride }
      : {}),
  };
}

function makeHitEvent(hit: Partial<KohadaHit>, time: number, duration: number, idSuffix: string): TimelineEvent {
  return {
    id: `evt_plan_hit_${idSuffix}`,
    type: 'hit',
    lane: 'hits',
    page: hit.page ?? 0,
    hitIndex: hit.index ?? 0,
    cueId: hit.cueId,
    hitName: hit.name,
    label: hit.name || `HIT ${(hit.index ?? 0) + 1}`,
    color: '#06b6d4',
    time: Number(time.toFixed(3)),
    duration: Number(duration.toFixed(2)),
  };
}

function makeSpeedEvent(speedIndex: number, time: number, idSuffix: string): TimelineEvent {
  const s = SPEED_PRESETS[speedIndex] || SPEED_PRESETS[1];
  return {
    id: `evt_plan_spd_${idSuffix}`,
    type: 'speed',
    lane: 'fx',
    speedIndex,
    label: `Speed ${s.name}`,
    color: '#6366f1',
    time: Math.max(0, Number(time.toFixed(3))),
    duration: 0.9,
  };
}

function makeMasterEvent(masterValue: number, time: number, idSuffix: string): TimelineEvent {
  const pct = Math.max(0, Math.min(100, Math.round(masterValue)));
  return {
    id: `evt_plan_gm_${idSuffix}`,
    type: 'master',
    lane: 'fx',
    masterValue: pct,
    label: `Master ${pct}%`,
    color: '#10b981',
    time: Math.max(0, Number(time.toFixed(3))),
    duration: 0.9,
  };
}

function makeColorEvent(colorIndex: number, time: number, idSuffix: string): TimelineEvent {
  const chip = COLOR_CHIPS[colorIndex] || COLOR_CHIPS[11];
  return {
    id: `evt_plan_col_${idSuffix}`,
    type: 'color',
    lane: 'colors',
    colorIndex: chip.index,
    label: chip.name,
    color: chip.hex,
    time: Math.max(0, Number(time.toFixed(3))),
    duration: 1.4,
  };
}

function makeAccentEvent(accentIndex: number, time: number, duration: number, idSuffix: string): TimelineEvent {
  const names = ['WHITE (House)', 'BLACKOUT', 'STROBE (Hold)'];
  const colors = ['#cbd5e1', '#475569', '#38bdf8'];
  return {
    id: `evt_plan_acc_${idSuffix}`,
    type: 'accent',
    lane: 'hits',
    accentIndex,
    label: names[accentIndex] || 'STROBE (Hold)',
    color: colors[accentIndex] || '#38bdf8',
    time: Math.max(0, Number(time.toFixed(3))),
    duration: Number(duration.toFixed(2)),
  };
}

function makeBpmEvent(targetBpm: number, time: number, idSuffix: string): TimelineEvent {
  const safe = Math.max(40, Math.min(300, Math.round((Number(targetBpm) || 128) * 10) / 10));
  return {
    id: `evt_plan_bpm_${idSuffix}`,
    type: 'bpm',
    lane: 'fx',
    bpm: safe,
    label: `BPM ${safe}`,
    color: '#06b6d4',
    time: Number(Math.max(0, time).toFixed(3)),
    duration: 1.0,
  };
}

// Only use the seed to order similarly suitable candidates. Audio timing,
// intensity and the section's function stay the same on a re-roll.
function createLookPicker(catalog: ReturnType<typeof collectCatalog>, seed: number, intensity: string) {
  const recent = new Map<KohadaCue, number>();
  let previous: KohadaCue | undefined;
  let state = (Math.floor(seed) ^ 0x9e3779b9) >>> 0;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };

  return (phrase: Phrase, beat: number, recall?: KohadaCue, avoid?: KohadaCue) => {
    const { row, drive, energy, time, end } = phrase;
    const pool = catalog.byRow[row].length ? catalog.byRow[row] : catalog.allCues;
    const strong = energy > 0.7 && row === 2 && intensity !== 'restrained';
    let chosen: KohadaCue | undefined;
    let best = -Infinity;
    for (const cue of pool) {
      const strobe = cue.cueStrobeHz > 0;
      if (strobe && (!strong || intensity !== 'assault' || end - time > 2)) continue;
      const since = (time - (recent.get(cue) ?? -Infinity)) / beat;
      const duration = (cue.sequenceTotalBeats || 1) * beat;
      const short = cue.playMode === 'oneshot' && duration < (end - time) * 0.8;
      const motion = (cue.rhythm ? 0.35 : 0) + (cue.sequenceLoop ? 0.45 : 0)
        + (cue.laserPanSwing ? 0.2 : 0);
      let score = random() * 0.75 - Math.abs(motion - Math.min(1, drive)) * 0.7;
      if (cue.cueGain > 1.1) score += strong ? 0.45 : -0.75;
      if (short || (row === 0 && cue.playMode === 'oneshot' && time === 0)) score -= 3;
      if (cue === avoid) score -= 1.5;
      if (since < 32) score -= 2;
      if (previous === cue) score -= 10;
      if (cue === recall && cue !== previous) score += 4;
      if (previous && cue.page === previous.page) score += 0.09;
      if (score > best) { best = score; chosen = cue; }
    }
    if (chosen) { previous = chosen; recent.set(chosen, time); }
    return chosen;
  };
}

function returningLook(
  section: SongSection, memory: Map<SongSection, KohadaCue>, music?: SongAnalysis,
) {
  let best = 0.102, look: KohadaCue | undefined;
  for (const [earlier, cue] of memory) {
    if (earlier.role !== section.role || section.start - earlier.end < 6) continue;
    const length = Math.min(earlier.end - earlier.start, section.end - section.start);
    const d = music ? phraseDistance(music.contour, earlier.start, section.start, length) : Infinity;
    // A manually labelled chorus is also a useful hint on an ambiguous recording.
    if (d < best || (!look && section.role === 'chorus')) {
      look = cue;
      best = Math.min(best, d);
    }
  }
  return look;
}

export interface GenerateMetalShowPlanOptions {
  show: Partial<ShowData> | null | undefined;
  kohadaShow: KohadaShowAsset | null | undefined;
  themeId?: string;
  intensity?: 'restrained' | 'arena' | 'assault' | string;
  layers?: { cues?: boolean; hits?: boolean; colors?: boolean; fx?: boolean };
  replaceSelectedLayers?: boolean;
  sectionIds?: string[] | null;
  transients?: TransientMarker[];
  music?: SongAnalysis;
  seed?: number;
}

export function generateMetalShowPlan({
  show,
  kohadaShow,
  themeId = 'blood-halo',
  intensity = 'arena',
  layers = { cues: true, hits: true, colors: true, fx: true },
  replaceSelectedLayers = true,
  sectionIds = null, // null = all sections; array of IDs = only those sections
  transients = [],
  music,
  seed = 1,
}: GenerateMetalShowPlanOptions) {
  const baseBpm = Math.max(40, Math.min(300, Number(show?.bpm) || music?.tempos[0]?.bpm || 140));
  let manualTempo = !!show?.bpm && baseBpm !== music?.tempos[0]?.bpm;
  // A custom section can span an analyzed tempo change. Split for scheduling
  // only, retaining the original ID, editor boundaries and any manual tempo.
  const ordered = (show?.sections || []).map(enrichSectionMetadata).sort((a, b) => a.start - b.start);
  const firstOverride = ordered.find(s => Number(s.bpm) >= 40 && Number(s.bpm) <= 300)?.start ?? Infinity;
  const sections = ordered
    .flatMap(section => {
      if (!music || manualTempo || section.start >= firstOverride) return [section];
      const cuts = music.tempos.map(t => t.time).filter(t => t > section.start && t < section.end);
      return [section.start, ...cuts].map((start, i) => ({ ...section, start, end: cuts[i] ?? section.end }));
    });
  const catalog = collectCatalog(kohadaShow);
  if (!sections.length || !catalog.allCues.length || kohadaShow?.showName === 'Generic Kohada Grid') {
    return { events: show?.events || [], summary: { total: 0, cues: 0, hits: 0, colors: 0, fx: 0 } };
  }

  const theme = METAL_THEMES.find((t) => t.id === themeId) || METAL_THEMES[0];
  const targetIdSet = sectionIds?.length ? new Set(sectionIds) : null;
  const isFullSong = !targetIdSet;
  const generated: TimelineEvent[] = [];
  const memory = new Map<SongSection, KohadaCue>();
  const partners = new Map<KohadaCue, KohadaCue>();
  const existing = show?.events || [];
  const duration = Number(show?.duration) || sections[sections.length - 1].end;
  const pickLook = createLookPicker(catalog, seed ^ Math.round(duration * 100), intensity);
  const restrained = intensity === 'restrained';
  const assault = intensity === 'assault';
  const impacts = music?.impacts ?? transients.filter(t => t.kind === 'drop')
    .map(t => ({ ...t, lift: t.strength / 2, bass: t.strength }));
  let activeBpm = baseBpm, lastMaster = -1, lastSpeed = -1, lastColor = -1;
  let lastHit = -Infinity, lastStrobe = -Infinity, lastCue = -Infinity;
  let hitIndex = Math.abs(Math.floor(seed));
  let page = 0;
  // When only some sections are planned: the colors and releases that stay as they are.
  const replaces = (ev: TimelineEvent) =>
    replaceSelectedLayers && (ev.type === 'color' ? layers.colors : layers.fx) &&
    sections.some((s) => targetIdSet?.has(s.id) && ev.time >= s.start && ev.time < s.end);
  const staying = existing.filter((ev) => (ev.type === 'color' || ev.type === 'release') && !replaces(ev));

  if (isFullSong && layers.fx) {
    generated.push({
      id: 'evt_plan_rel_start', type: 'release', lane: 'fx', label: 'RELEASE ALL',
      color: '#ef4444', time: 0, duration: 0.7,
    });
  }

  for (const [index, section] of sections.entries()) {
    const start = Math.max(0, section.start), end = Math.min(duration, section.end);
    if (!(start < end)) continue;
    const previousBpm = activeBpm;
    const explicit = Number(section.bpm);
    const region = music?.tempos.filter(t => t.time <= start).at(-1);
    if (explicit >= 40 && explicit <= 300) {
      manualTempo = true;
      activeBpm = explicit;
    } else if (!manualTempo && region) activeBpm = region.bpm;

    if (targetIdSet && !targetIdSet.has(section.id)) continue;
    if (targetIdSet && layers.colors) {
      // Start from the color this section inherits: pressing that chip again would turn it off.
      const earlier = [...staying, ...generated].filter((ev) => ev.time < start || (ev.type === 'release' && ev.time <= start));
      lastColor = resolveActiveState(earlier, start).color.value;
    }
    const beat = 60 / activeBpm, bar = beat * 4;
    const meta = getSectionTypeMeta(section.role);
    const role = meta.id;
    const build = role === 'pre-chorus';
    const next = sections[index + 1];
    const nextRow = next && getSectionTypeMeta(next.role).defaultRow;
    const grid = !manualTempo && (region?.confidence ?? 0) > 0.3;
    const phrases = lightingPhrases({ ...section, start, end }, meta.defaultRow, activeBpm, intensity, music, grid, transients);
    const first = phrases[0];
    const id = String(index);
    if (layers.fx && ((index === 0 && (manualTempo || grid)) || Math.abs(previousBpm - activeBpm) >= 0.5)) {
      generated.push(makeBpmEvent(activeBpm, start, id));
    }

    // Alternate a pair over a phrase. A returning refrain inherits its opener,
    // but answers it with a new partner and the new passage's own dynamics.
    const motif = returningLook(section, memory, music);
    let pair: KohadaCue[] = [];
    let pairStart = start;
    const pages: { time: number; page: number; settle: number }[] = [];
    for (const [i, phrase] of phrases.entries()) {
      const { time, energy, row, pullback, slam } = phrase;
      const key = id + '_' + i;
      const length = phrase.end - time;
      const progress = (time - start) / (end - start);
      const quiet = row === 0;
      if (layers.cues && time - lastCue >= 0.15) {
        if (time - pairStart >= bar * 7.75 || pair[0]?.row !== row) {
          pair = [];
          pairStart = time;
        }
        const alternate = (row === 2 || row === 3) && pair.length === 2;
        const recall = !i ? motif : alternate ? pair[0] : undefined;
        const cue = pickLook(phrase, beat, recall, i === 1 && motif ? partners.get(motif) : undefined);
        if (cue) {
          if (!i) memory.set(section, cue);
          if (i === 1 && pair[0]) partners.set(pair[0], cue);
          if (alternate) pair.shift();
          pair.push(cue);
          const fade = !i ? section.transition : slam ? 'snap' : quiet && !pullback ? 'smooth' : 'fast';
          const override = fade === 'snap' || fade === 'blackout-snap' ? 0
            : fade === 'fast' ? 1 : fade === 'slow' ? 2 : null;
          generated.push(makeCueEvent(cue, time, Math.min(2, length * 0.65), key, override));
          // Studio sends page steps 30 ms apart. Let them land before a
          // simultaneous pad press, even when the player queues both at once.
          const settle = cue.page === page ? 0 : 0.035 * Math.abs(cue.page - page) + 0.02;
          page = cue.page;
          pages.push({ time, page, settle });
          lastCue = time;
        }
      }

      if (layers.colors) {
        // Reveal the native palette on the answer to a chorus, then bring the
        // signature colour back. Explicit cue-sheet colours always win.
        const native = role === 'chorus' && Math.floor((time - start + 0.12) / (bar * 4)) % 2 === 1;
        const color = section.colorIndex ?? (native ? 11 : theme.roleColors[role] ?? 11);
        if (color !== lastColor) generated.push(makeColorEvent(color, time, key));
        lastColor = color;
      }

      if (layers.fx) {
        let speed = FEEL_TO_SPEED[section.feel || meta.feel] ?? 1;
        if (i && section.feel === meta.feel) {
          if (pullback || (quiet && energy < 0.25)) speed = 0;
          else if (build && progress > 0.45 && !restrained) speed = 2;
          else if (role === 'chorus' && assault && phrase.drive > 0.85 && i % 2) speed = 2;
        }
        if (speed !== lastSpeed) generated.push(makeSpeedEvent(speed, time, key));
        lastSpeed = speed;
        const customMaster = section.masterPct !== meta.masterPct;
        let master = section.masterPct ?? meta.masterPct;
        if (music && !customMaster) {
          master = Math.round(Math.min(100, 33 + energy * 91 + (row === 2 ? 6 : 0)));
          if (build) master = Math.min(91, master + Math.round(progress * 18));
          if (restrained) master = Math.round(master * 0.88);
          if (energy < 0.06) master = 12;
        }
        if (lastMaster < 0 || Math.abs(master - lastMaster) >= (i ? 5 : 3) || (customMaster && !i)) {
          generated.push(makeMasterEvent(master, time, key));
          lastMaster = master;
        }
      }
    }

    // Let a short build climb even if it is too brief for a second look.
    if (layers.fx && build && music && next && end - start > bar * 1.4 &&
        section.masterPct === meta.masterPct && lastMaster < 84 && phrases.at(-1)!.time < end - bar - 0.5 &&
        profile(music.contour, end, end + 1.5).energy > first.energy + 0.12) {
      lastMaster += restrained ? 6 : 12;
      generated.push(makeMasterEvent(lastMaster, end - bar, id + '_lift'));
    }

    // Anticipate the next downbeat. Leave a pocket before the entry. A
    // blackout is a paired toggle, kept entirely inside the selected window.
    let accentStart = end;
    if (layers.hits && next && end - start > 2 && !restrained && Math.abs(next.start - end) < 0.05) {
      const nextLevel = music ? profile(music.contour, end, end + 1.5).energy : 1;
      const cut = next.transition === 'blackout-snap' || (assault && nextRow === 2 &&
        nextLevel > 0.55 && music && profile(music.contour, end - 0.4, end).energy < 0.2);
      if (cut && layers.fx && isFullSong) {
        accentStart = end - 0.42;
        generated.push(makeAccentEvent(1, end - 0.42, 0.16, id + '_cut'), makeAccentEvent(1, end - 0.08, 0.08, id + '_back'));
      } else if (build && nextRow !== 0 && nextLevel > 0.49 && end - lastStrobe > 14 && first.energy > 0.27) {
        const length = Math.min(assault ? 1.2 : 0.8, beat * 2);
        accentStart = end - length - 0.12;
        generated.push(makeAccentEvent(2, accentStart, length, id + '_rise'));
        lastStrobe = end;
      }
    }
    if (!layers.hits) continue;
    const candidates = impacts.filter(h => h.time >= start && h.time < end - 0.15);
    if (!music && !candidates.length && (first.row === 2 || role === 'riff')) {
      candidates.push({ time: start, strength: 0.93, lift: 0.3, bass: 0.8 });
    }
    const chosen = selectImpacts(candidates, music?.contour || [], phrases, intensity, bar, lastHit);
    for (const hit of chosen) {
      const at = hit.time;
      const current = pages.filter(p => p.time <= at).at(-1);
      const existingPage = !layers.cues ? existing.filter(e => e.type === 'cue' && e.time <= at).at(-1)?.page : undefined;
      const preferred = current?.page ?? existingPage ?? page;
      const matching = catalog.hits.filter(h => h.page === preferred);
      const pool = matching.length ? matching : catalog.hits;
      const pad = pool[hitIndex % pool.length];
      if (!pad) continue;
      const fire = current ? Math.max(at, current.time + current.settle) : at;
      const nextCue = pages.find(p => p.time > at);
      const until = Math.min(accentStart, nextCue?.time ?? end);
      const hold = Math.min(until - fire - 0.05, Math.min(0.9, Math.max(0.28, beat * (hit.bass > 0.7 ? 1.4 : 1))));
      if (hold < 0.12) continue;
      generated.push(makeHitEvent(pad, fire, hold, id + '_' + hitIndex++));
      lastHit = fire;
    }
  }

  if (isFullSong && layers.fx && duration >= 1) {
    // Only darken the tail early when the recording actually tails off.
    let out = duration - 0.08;
    if (music) {
      while (out > duration - 3 && out > 0.4 && profile(music.contour, out - 0.25, out).energy < 0.035) out -= 0.25;
    }
    const last = generated.filter(e => e.type === 'master').at(-1);
    generated.push(makeMasterEvent(0, Math.min(duration - 0.04, Math.max(out, (last?.time ?? 0) + 0.1)), 'end'));
  }

  // Only replace the requested lanes and sections.
  const laneTypesToReplace = new Set<string>();
  if (layers.cues) laneTypesToReplace.add('cue');
  if (layers.hits) {
    laneTypesToReplace.add('hit');
    laneTypesToReplace.add('accent');
  }
  if (layers.colors) laneTypesToReplace.add('color');
  if (layers.fx) {
    laneTypesToReplace.add('fade');
    laneTypesToReplace.add('speed');
    laneTypesToReplace.add('bpm');
    laneTypesToReplace.add('master');
    laneTypesToReplace.add('release');
  }

  let kept = existing;
  if (replaceSelectedLayers) {
    if (isFullSong) {
      kept = existing.filter((ev) => !laneTypesToReplace.has(ev.type));
    } else {
      const targetWindows = sections
        .filter((s) => targetIdSet.has(s.id))
        .map((s) => ({ start: s.start, end: s.end }));
      kept = existing.filter((ev) => {
        if (!laneTypesToReplace.has(ev.type)) return true;
        return !targetWindows.some((w) => ev.time >= w.start && ev.time < w.end);
      });
    }
  }

  const used = new Set(kept.map(e => e.id));
  const counts = { cues: 0, hits: 0, colors: 0, fx: 0 };
  for (const e of generated) {
    const base = e.id;
    let n = 1;
    while (used.has(e.id)) e.id = base + '_' + n++;
    used.add(e.id);
    e.duration = Math.max(0, Math.min(e.duration ?? 0, duration - e.time));
    counts[e.lane as keyof typeof counts]++;
  }
  let merged = [...kept, ...generated].sort((a, b) => a.time - b.time);
  if (targetIdSet && layers.colors) {
    // The next section may open with the color the new plan ends on. Pressing it again would turn it
    // off, so drop that second press; the color carries on through it.
    const repeatsIn = (events: TimelineEvent[]) =>
      buildStateSpans(events, { duration }).color.flatMap((s) => (s.repeatedChip && s.source ? [s.source.id] : []));
    const before = new Set(repeatsIn(existing));
    const nextRepeat = () => repeatsIn(merged).find((id) => !before.has(id));
    for (let id = nextRepeat(); id; id = nextRepeat()) merged = merged.filter((ev) => ev.id !== id);
  }

  return {
    events: merged,
    summary: {
      total: generated.length,
      cues: counts.cues,
      hits: counts.hits,
      colors: counts.colors,
      fx: counts.fx,
    },
  };
}
