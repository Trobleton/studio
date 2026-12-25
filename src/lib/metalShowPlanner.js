// Metal Lighting Show Foundation Planner for Kohada LX
// Generates cohesive, arena-ready lighting foundations from song sections across
// all 4 tracks (Main Cues, HITs & Accents, Color Override, FX & Master).

import {
  COLOR_CHIPS,
  FADE_PRESETS,
  SPEED_PRESETS,
  ROW_META,
} from './kohadaMidi';
import { enrichSectionMetadata, getSectionTypeMeta } from './audioAnalyzer';

export const METAL_THEMES = [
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
  { id: 'restrained', label: 'Restrained', desc: 'Clean cues, color arc & master dynamics; minimal strobes' },
  { id: 'arena', label: 'Arena Metal', desc: 'Balanced touring show: impact HITs, riser strobes & mid-section shifts' },
  { id: 'assault', label: 'Full Assault', desc: 'Aggressive metalcore: extra stomp HITs, heavy breakdown strobes & blackout cuts' },
];

const FEEL_TO_SPEED = {
  half: 0,   // 0.5x
  normal: 1, // 1.0x
  double: 2, // 2.0x
};

function collectCatalog(kohadaShow) {
  const byRow = [[], [], [], []];
  const hits = [];
  for (const page of kohadaShow?.pages || []) {
    for (const cue of page.cues || []) {
      if (!cue.empty && cue.row >= 0 && cue.row < 4) {
        byRow[cue.row].push(cue);
      }
    }
    for (const hit of page.hits || []) {
      if (!hit.empty) hits.push(hit);
    }
  }
  const allCues = byRow.flat();
  return { byRow, allCues, hits };
}

function makeCueEvent(cue, time, duration, idSuffix, fadeOverride = null) {
  const row = cue.row ?? Math.floor((cue.slot ?? 0) / 8);
  const rm = ROW_META[row] || ROW_META[0];
  return {
    id: `evt_plan_cue_${idSuffix}`,
    type: 'cue',
    lane: 'cues',
    page: cue.page ?? 0,
    slot: cue.slot ?? 0,
    category: cue.category || rm.name,
    label: cue.name || `Cue ${(cue.slot ?? 0) + 1}`,
    color: rm.color,
    fadeBeats: cue.fadeBeats ?? 4,
    delaySpread: cue.delaySpread ?? 0,
    time: Number(time.toFixed(3)),
    duration: Number(duration.toFixed(2)),
    ...(Number.isInteger(fadeOverride) && fadeOverride !== 3 ? { fadeOverride } : {}),
  };
}

function makeHitEvent(hit, time, duration, idSuffix) {
  return {
    id: `evt_plan_hit_${idSuffix}`,
    type: 'hit',
    lane: 'hits',
    page: hit.page ?? 0,
    hitIndex: hit.index ?? 0,
    label: hit.name || `HIT ${(hit.index ?? 0) + 1}`,
    color: '#06b6d4',
    time: Number(time.toFixed(3)),
    duration: Number(duration.toFixed(2)),
  };
}

function makeFadeEvent(fadeIndex, time, idSuffix) {
  const f = FADE_PRESETS[fadeIndex] || FADE_PRESETS[3];
  return {
    id: `evt_plan_fade_${idSuffix}`,
    type: 'fade',
    lane: 'fx',
    fadeIndex,
    label: `Fade: ${f.name}`,
    color: '#8b5cf6',
    time: Math.max(0, Number(time.toFixed(3))),
    duration: 0.75,
  };
}

function makeSpeedEvent(speedIndex, time, idSuffix) {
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

function makeMasterEvent(masterValue, time, idSuffix) {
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

function makeColorEvent(colorIndex, time, idSuffix) {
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

function makeAccentEvent(accentIndex, time, duration, idSuffix) {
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

/**
 * Generates a full or partial metal lighting foundation for a show.
 * Returns { events, summary } where events is the merged/replaced sorted event list.
 */
function makeBpmEvent(targetBpm, time, idSuffix) {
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

function snapToTransient(targetTime, transients, maxDeltaSec = 0.22) {
  if (!Array.isArray(transients) || transients.length === 0) return targetTime;
  let bestTime = targetTime;
  let bestScore = -1;
  for (const tr of transients) {
    const t = typeof tr === 'number' ? tr : tr?.time;
    if (!Number.isFinite(t)) continue;
    const dist = Math.abs(t - targetTime);
    if (dist <= maxDeltaSec) {
      const strength = typeof tr === 'object' && Number.isFinite(tr.strength) ? tr.strength : 1;
      const score = strength * (1 - dist / (maxDeltaSec + 0.05));
      if (score > bestScore) {
        bestScore = score;
        bestTime = t;
      }
    }
  }
  return Number(Math.max(0, bestTime).toFixed(3));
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
}) {
  const sections = (show?.sections || []).map(enrichSectionMetadata);
  if (!sections.length) {
    return { events: show?.events || [], summary: { total: 0, cues: 0, hits: 0, colors: 0, fx: 0 } };
  }

  const catalog = collectCatalog(kohadaShow);
  const theme = METAL_THEMES.find((t) => t.id === themeId) || METAL_THEMES[0];
  const baseBpm = Math.max(40, Math.min(300, Number(show?.bpm) || 140));
  const now = Date.now();

  const targetIdSet = Array.isArray(sectionIds) && sectionIds.length > 0 ? new Set(sectionIds) : null;
  const isFullSong = !targetIdSet;

  // Row rotation cursors across ALL pages
  const rowCursors = [0, 0, 0, 0];
  let hitCursor = 0;
  let lastCueKey = null;

  // Pick a signature Chorus look so Choruses feel cohesive across the song
  const dropPool = catalog.byRow[2].length ? catalog.byRow[2] : catalog.allCues;
  const chorusSignatureCue = dropPool[0] || null;
  const chorusMidCue = dropPool[Math.min(1, Math.max(0, dropPool.length - 1))] || chorusSignatureCue;
  if (dropPool.length > 2) rowCursors[2] = 2; // Reserve first 2 DROP cues for choruses, rest for breakdowns

  const pickCueForRow = (row, preferSignatureChorus = false, isMidShift = false, avoidOneshot = false) => {
    if (preferSignatureChorus && chorusSignatureCue) {
      const chosen = isMidShift ? chorusMidCue : chorusSignatureCue;
      lastCueKey = `${chosen.page}:${chosen.slot}`;
      return chosen;
    }
    const rawPool = catalog.byRow[row]?.length ? catalog.byRow[row] : catalog.allCues;
    if (!rawPool.length) return null;
    const nonOneshot = avoidOneshot ? rawPool.filter((c) => c.playMode !== 'oneshot') : rawPool;
    const pool = nonOneshot.length ? nonOneshot : rawPool;
    let cue = pool[rowCursors[row] % pool.length];
    rowCursors[row]++;
    // Avoid picking the exact same cue back-to-back across adjacent sections
    if (pool.length > 1 && `${cue.page}:${cue.slot}` === lastCueKey) {
      cue = pool[rowCursors[row] % pool.length];
      rowCursors[row]++;
    }
    lastCueKey = `${cue.page}:${cue.slot}`;
    return cue;
  };

  const pickHit = () => {
    if (!catalog.hits.length) return null;
    const h = catalog.hits[hitCursor % catalog.hits.length];
    hitCursor++;
    return h;
  };

  const generated = [];
  const counts = { cues: 0, hits: 0, colors: 0, fx: 0 };
  const placedHitTimes = [];
  const placedCueTimes = [];

  const isNearTime = (list, t, minGap) => list.some((x) => Math.abs(x - t) < minGap);

  const normalizedTransients = (Array.isArray(transients) ? transients : [])
    .filter((tr) => tr && Number.isFinite(tr.time))
    .sort((a, b) => a.time - b.time);

  let lastSpeedIdx = null;
  let lastMasterPct = null;
  let lastColorIdx = null;
  let lastFadeIdx = null;
  let activeBpm = baseBpm;
  let lastCueTime = -1;

  // Clean slate RELEASE at 0:00 for full-song FX plans
  if (isFullSong && layers.fx) {
    generated.push({
      id: `evt_plan_rel_${now}_0`,
      type: 'release',
      lane: 'fx',
      label: 'RELEASE ALL',
      color: '#ef4444',
      time: 0,
      duration: 0.7,
    });
    counts.fx++;
  }

  sections.forEach((sec, idx) => {
    // Track per-section BPM even if we skip non-targeted sections
    const rawSecBpm = Number(sec.bpm);
    const hasExplicitBpm = Number.isFinite(rawSecBpm) && rawSecBpm >= 40 && rawSecBpm <= 300;
    const prevBpm = activeBpm;
    if (hasExplicitBpm) {
      activeBpm = Math.round(rawSecBpm * 10) / 10;
    }
    const beatSec = 60 / activeBpm;
    const barSec = beatSec * 4;

    if (targetIdSet && !targetIdSet.has(sec.id)) return;

    const meta = getSectionTypeMeta(sec.role || sec.name);
    const role = sec.role || meta.id;
    const secStart = Math.max(0, Number(sec.start || 0));
    const secEnd = Math.max(secStart + 0.5, Number(sec.end || secStart + 8));
    const secDur = secEnd - secStart;
    const nextSec = idx + 1 < sections.length ? sections[idx + 1] : null;
    const nextRole = nextSec ? nextSec.role || getSectionTypeMeta(nextSec.name).id : null;
    const isLast = idx === sections.length - 1;
    const transition = sec.transition || meta.transition;

    // For slow transitions (8 beats), pre-roll cue slightly (up to 2 beats before section start)
    // so the lighting swell peaks cleanly as the new section lands, without colliding with prior cues.
    let cueStart = secStart === 0 && isFullSong && layers.fx ? 0.08 : secStart;
    if (transition === 'slow' && secStart >= beatSec * 2.5) {
      const preRoll = Math.min(beatSec * 2, secStart - (lastCueTime + 1.0));
      if (preRoll > 0.2) {
        cueStart = Number((secStart - preRoll).toFixed(3));
      }
    }

    // 1) FX LAYER: Mid-song BPM tap-sync, Fade entry, Blackout pre-cut, Speed, Grand Master
    if (layers.fx) {
      if (hasExplicitBpm && Math.abs(activeBpm - prevBpm) >= 0.5) {
        generated.push(makeBpmEvent(activeBpm, secStart, `${now}_${idx}`));
        counts.fx++;
      }

      let targetFadeIdx = 3; // CUE DEFAULT
      if (transition === 'snap' || transition === 'blackout-snap') targetFadeIdx = 0;
      else if (transition === 'fast') targetFadeIdx = 1;
      else if (transition === 'slow') targetFadeIdx = 2;

      // Dramatic paired BLACKOUT pre-cut before Mega Breakdown (or Breakdown in assault mode)
      const useBlackoutPreCut =
        secStart >= 0.6 &&
        (transition === 'blackout-snap' ||
          (intensity === 'assault' && role === 'breakdown' && secStart >= 2));

      if (useBlackoutPreCut && layers.hits) {
        const boLead = Math.min(0.45, Math.max(0.22, beatSec * 0.75));
        const boOnTime = Math.max(0.05, secStart - boLead);
        const boOffTime = Math.max(boOnTime + 0.12, secStart - 0.08);
        generated.push(makeAccentEvent(1, boOnTime, 0.2, `${now}_${idx}_bo_on`));
        generated.push(makeAccentEvent(1, boOffTime, 0.2, `${now}_${idx}_bo_off`));
        counts.hits += 2;
      }

      // Speed override based on section feel
      const speedIdx = FEEL_TO_SPEED[sec.feel || meta.feel] ?? 1;
      if (speedIdx !== lastSpeedIdx) {
        generated.push(makeSpeedEvent(speedIdx, cueStart, `${now}_${idx}`));
        lastSpeedIdx = speedIdx;
        counts.fx++;
      }

      // Grand Master dynamics
      const masterPct = Number.isFinite(Number(sec.masterPct)) ? Number(sec.masterPct) : meta.masterPct;
      if (masterPct !== lastMasterPct) {
        generated.push(makeMasterEvent(masterPct, cueStart, `${now}_${idx}`));
        lastMasterPct = masterPct;
        counts.fx++;
      }
    }

    // 2) COLOR LAYER: Respect per-section manual override, otherwise use Metal Theme arc
    if (layers.colors) {
      const resolvedColorIdx = Number.isInteger(sec.colorIndex)
        ? sec.colorIndex
        : (theme.roleColors[role] ?? 11);

      if (resolvedColorIdx !== lastColorIdx || idx === 0) {
        generated.push(makeColorEvent(resolvedColorIdx, cueStart, `${now}_${idx}`));
        lastColorIdx = resolvedColorIdx;
        counts.colors++;
      }
    }

    // 3) CUES LAYER: Multi-page category-matched cue (with built-in per-cue fadeOverride) + mid-section progression
    if (layers.cues && catalog.allCues.length > 0) {
      const transition = sec.transition || meta.transition || 'smooth';
      const sectionFadeOverride =
        transition === 'snap' || transition === 'blackout-snap'
          ? 0
          : transition === 'fast'
          ? 1
          : transition === 'slow'
          ? 2
          : null;
      const row = meta.defaultRow ?? 3;
      const isChorus = role === 'chorus';
      const primaryCue = pickCueForRow(row, isChorus, false, secDur >= 12);
      if (primaryCue) {
        generated.push(
          makeCueEvent(
            primaryCue,
            cueStart,
            Math.min(2.5, Math.max(1.0, secDur * 0.3)),
            `${now}_${idx}_a`,
            sectionFadeOverride
          )
        );
        lastCueTime = cueStart;
        placedCueTimes.push(cueStart);
        counts.cues++;
      }

      // Look for real detected red 'drop' & teal 'breakdown' markers inside this section
      const innerTransients = normalizedTransients.filter(
        (tr) => tr.time > secStart + 2.2 && tr.time < secEnd - 2.2
      );
      const strongestInnerDrop = innerTransients
        .filter((tr) => tr.kind === 'drop')
        .sort((a, b) => (b.strength || 0) - (a.strength || 0))[0];
      const strongestInnerBreakdown = innerTransients
        .filter((tr) => tr.kind === 'breakdown')
        .sort((a, b) => (b.strength || 0) - (a.strength || 0))[0];

      // 1) React directly to a strong teal 'breakdown' dip inside a section (pull back to Ambient + FAST)
      if (
        strongestInnerBreakdown &&
        (strongestInnerBreakdown.strength || 0) >= 0.45 &&
        !isNearTime(placedCueTimes, strongestInnerBreakdown.time, 2.5)
      ) {
        const pullBackCue = pickCueForRow(0, false, false, true);
        if (pullBackCue) {
          generated.push(makeCueEvent(pullBackCue, strongestInnerBreakdown.time, 2.0, `${now}_${idx}_tr_brk`, 1));
          lastCueTime = strongestInnerBreakdown.time;
          placedCueTimes.push(strongestInnerBreakdown.time);
          counts.cues++;
        }
      }

      // 2) React directly to a strong red 'drop' impact inside a section (SNAP into a high-energy DROP/section look)
      if (
        strongestInnerDrop &&
        (strongestInnerDrop.strength || 0) >= 0.5 &&
        !isNearTime(placedCueTimes, strongestInnerDrop.time, 2.5)
      ) {
        const dropRow = role === 'intro' || role === 'clean-verse' ? row : 2;
        const dropCue = pickCueForRow(dropRow, isChorus, true, secEnd - strongestInnerDrop.time >= 10);
        if (dropCue && (!primaryCue || dropCue.slot !== primaryCue.slot || dropCue.page !== primaryCue.page)) {
          generated.push(makeCueEvent(dropCue, strongestInnerDrop.time, 2.2, `${now}_${idx}_tr_drp`, 0));
          lastCueTime = strongestInnerDrop.time;
          placedCueTimes.push(strongestInnerDrop.time);
          counts.cues++;
        }
      }

      // 3) Phrase-based Max Cue Hold: prevent any generated cue from running static for too long.
      //    High-energy sections evolve every ~4 bars (6–9s); verses/builds every ~4–8 bars (8–11s);
      //    ambient/outro sections every ~8 bars (10–14s).
      if (role !== 'hits') {
        const isHighEnergy =
          role === 'chorus' ||
          role === 'breakdown' ||
          role === 'mega-breakdown' ||
          role === 'riff' ||
          role === 'solo';
        const isCalm = role === 'intro' || role === 'clean-verse' || role === 'bridge' || role === 'outro';

        const idealPhraseSec = isHighEnergy
          ? Math.max(5.0, Math.min(9.0, barSec * (intensity === 'assault' ? 2 : 4)))
          : isCalm
          ? Math.max(9.5, Math.min(14.0, barSec * 8))
          : Math.max(7.0, Math.min(11.0, barSec * 4));

        const maxHoldSec =
          intensity === 'restrained' ? idealPhraseSec * 1.25 : intensity === 'assault' ? idealPhraseSec * 0.85 : idealPhraseSec;

        // Gather all cue anchors already placed in this section, sorted chronologically
        const sectionCueTimes = placedCueTimes
          .filter((t) => t >= secStart - 0.5 && t < secEnd)
          .sort((a, b) => a - b);
        if (sectionCueTimes.length === 0) sectionCueTimes.push(cueStart);

        const boundaries = [...sectionCueTimes, secEnd];
        let phraseIdx = 0;

        for (let b = 0; b < boundaries.length - 1; b++) {
          let cursor = boundaries[b];
          const gapEnd = boundaries[b + 1];

          while (gapEnd - cursor > maxHoldSec * 1.12) {
            // Advance by musical bars closest to idealPhraseSec
            const stepBars = Math.max(2, Math.round(maxHoldSec / barSec));
            const rawNext = cursor + stepBars * barSec;
            // Don't leave a tiny sliver (< 3.2s) before the next cue or section end
            if (gapEnd - rawNext < 3.2) break;

            const nextTime = snapToTransient(rawNext, innerTransients, 0.35);
            if (nextTime <= cursor + 2.5 || gapEnd - nextTime < 3.0) break;

            const nextCue = pickCueForRow(row, false, true, gapEnd - nextTime >= 8);
            if (nextCue) {
              // Flow naturally on mid-section evolutions (FAST on high-energy, Cue Default on calmer parts)
              const phraseFade = isHighEnergy ? 1 : null;
              generated.push(makeCueEvent(nextCue, nextTime, 2.0, `${now}_${idx}_ph_${phraseIdx}`, phraseFade));
              lastCueTime = nextTime;
              placedCueTimes.push(nextTime);
              counts.cues++;
              phraseIdx++;
            }
            cursor = nextTime;
          }
        }
      }
    }

    // 4) HITS & ACCENTS LAYER: Impact HIT pads, Stomp bursts, Pre-Chorus riser strobes, Breakdown assault
    if (layers.hits) {
      const isHighImpact =
        role === 'chorus' ||
        role === 'breakdown' ||
        role === 'mega-breakdown' ||
        role === 'riff';

      // Section entry impact HIT pad (snapped to nearest strong audio transient)
      if (isHighImpact && intensity !== 'restrained') {
        const hit = pickHit();
        if (hit) {
          const hitDur = role === 'mega-breakdown' ? 0.95 : role === 'breakdown' ? 0.8 : 0.65;
          const hitTime = snapToTransient(secStart, transients, 0.22);
          generated.push(makeHitEvent(hit, hitTime, hitDur, `${now}_${idx}_imp`));
          placedHitTimes.push(hitTime);
          counts.hits++;
        }
      }

      // Transient-driven impact HITs on detected red 'drop' lines inside this section
      const dropThreshold = intensity === 'assault' ? 0.42 : intensity === 'arena' ? 0.52 : 0.72;
      const minHitGap = intensity === 'assault' ? 1.8 : intensity === 'arena' ? 2.6 : 4.0;
      const maxTransientHits = intensity === 'assault' ? 4 : intensity === 'arena' ? 2 : 1;
      const sectionDrops = normalizedTransients
        .filter(
          (tr) =>
            tr.kind === 'drop' &&
            (tr.strength || 0) >= dropThreshold &&
            tr.time >= secStart + 0.6 &&
            tr.time <= secEnd - 0.6
        )
        .sort((a, b) => (b.strength || 0) - (a.strength || 0));

      let placedTrHits = 0;
      for (const tr of sectionDrops) {
        if (placedTrHits >= maxTransientHits) break;
        if (isNearTime(placedHitTimes, tr.time, minHitGap)) continue;
        const hit = pickHit();
        if (!hit) break;
        const hitDur = Math.min(0.85, Math.max(0.45, beatSec * 1.25));
        generated.push(makeHitEvent(hit, tr.time, hitDur, `${now}_${idx}_tdrp_${placedTrHits}`));
        placedHitTimes.push(tr.time);
        placedTrHits++;
        counts.hits++;
      }

      // Stomp Hits / Transition Hits section: rhythmic beat-synced HIT cascade (snapped to transients)
      if (role === 'hits') {
        const step = Math.max(0.5, beatSec * 2);
        const maxHits = intensity === 'assault' ? 5 : 3;
        for (let k = 0; k < maxHits; k++) {
          const t = snapToTransient(secStart + k * step, transients, 0.18);
          if (t >= secEnd - 0.4) break;
          const hit = pickHit();
          if (hit) {
            generated.push(makeHitEvent(hit, t, Math.min(0.55, step * 0.65), `${now}_${idx}_stomp_${k}`));
            counts.hits++;
          }
        }
        // Tail strobe into next section
        if (secDur >= 2.2 && intensity !== 'restrained') {
          const stDur = Math.min(1.1, beatSec * 2);
          generated.push(makeAccentEvent(2, Math.max(secStart + 0.5, secEnd - stDur - 0.1), stDur, `${now}_${idx}_hst`));
          counts.hits++;
        }
      }

      // Pre-Chorus / Build riser strobe right before Chorus / Breakdown / Riff
      const leadsIntoHeavy =
        nextRole === 'chorus' ||
        nextRole === 'breakdown' ||
        nextRole === 'mega-breakdown' ||
        nextRole === 'riff';

      if (role === 'pre-chorus' && leadsIntoHeavy && secDur >= 3.0) {
        if (intensity !== 'restrained') {
          const strobeDur = Math.min(1.4, Math.max(0.8, beatSec * (intensity === 'assault' ? 3 : 2)));
          const strobeStart = Math.max(secStart + 0.5, secEnd - strobeDur - 0.12);
          generated.push(makeAccentEvent(2, strobeStart, strobeDur, `${now}_${idx}_riser`));
          counts.hits++;
        }
      }

      // Breakdown & Mega Breakdown strobe slams
      if ((role === 'mega-breakdown' || (role === 'breakdown' && intensity === 'assault')) && secDur >= 6) {
        const slamDur = intensity === 'assault' ? 1.8 : 1.25;
        generated.push(
          makeAccentEvent(2, Math.min(secEnd - slamDur - 0.3, cueStart + 0.25), slamDur, `${now}_${idx}_bslam1`)
        );
        counts.hits++;

        if (secDur >= 14 && intensity !== 'restrained') {
          const secondSlamTime = secStart + secDur * 0.5;
          generated.push(makeAccentEvent(2, secondSlamTime, slamDur, `${now}_${idx}_bslam2`));
          counts.hits++;
          const hit2 = pickHit();
          if (hit2) {
            generated.push(makeHitEvent(hit2, secondSlamTime, 0.8, `${now}_${idx}_bhit2`));
            counts.hits++;
          }
        }
      }
    }

    // Clean outro fade-down on the final section
    if (isLast && isFullSong && layers.fx && secDur >= 4) {
      const fadeOutTime = Math.max(secStart + 1, secEnd - Math.min(3.5, secDur * 0.35));
      generated.push(makeMasterEvent(0, fadeOutTime, `${now}_outro_gm`));
      counts.fx++;
    }
  });

  // Merge or replace events depending on options
  const existing = show?.events || [];
  const laneTypesToReplace = new Set();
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
      // Only clear events inside the targeted section time windows (including 0.5s pre-roll)
      const targetWindows = sections
        .filter((s) => targetIdSet.has(s.id))
        .map((s) => ({ start: Math.max(0, s.start - 0.5), end: s.end - 0.05 }));
      kept = existing.filter((ev) => {
        if (!laneTypesToReplace.has(ev.type)) return true;
        return !targetWindows.some((w) => ev.time >= w.start && ev.time <= w.end);
      });
    }
  }

  const merged = [...kept, ...generated].sort((a, b) => a.time - b.time);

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
