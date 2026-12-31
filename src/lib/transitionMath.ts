// Computes exact Kohada LX cue transition durations (in beats and seconds)
// accounting for each cue's baked fadeBeats + delaySpread, song BPM,
// and any active Fade Override (SNAP/FAST/SLOW/CUE) or Speed Override (0.5x/1x/2x).

import type { CuePlayMode, KohadaShowAsset, TimelineEvent } from '../types/kohada';

export interface TransitionInfo {
  startTime: number;
  endTime: number;
  transitionSec: number;
  fadeBeats: number;
  delaySpread: number;
  totalBeats: number;
  overrideLabel: string | null;
  fadeOverride: number | null;
  effectiveFadeIdx: number;
  speedMult: number;
  playMode: CuePlayMode;
  sequenceStepBeats: number[];
  sequenceTotalBeats: number;
  sequenceSec: number;
  sequenceEndTime: number;
  stepOffsetsSec: number[];
  cueStrobeHz: number;
  hasRhythm: boolean;
  rhythmBeats: number;
  parBreathBeats: number;
  darkMove: boolean;
  behaviorSummary: string;
}

const FADE_OVERRIDE_BEATS: Record<number, number | null> = {
  0: 0,    // SNAP
  1: 0.5,  // FAST
  2: 8,    // SLOW
  3: null, // CUE DEFAULT
};

const FADE_OVERRIDE_NAMES: Record<number, string | null> = {
  0: 'SNAP',
  1: 'FAST',
  2: 'SLOW',
  3: null,
};

const SPEED_MULT: Record<number, number> = {
  0: 0.5,
  1: 1.0,
  2: 2.0,
};

const EVENT_PRIORITY: Record<string, number> = {
  release: 0,
  bpm: 1,
  fade: 2,
  speed: 3,
  color: 4,
  master: 5,
  mute: 6,
  cue: 10,
  hit: 11,
  accent: 12,
};

/**
 * Deterministic ordering for co-timed events so state modifiers (fade, speed, color, master)
 * always evaluate and fire BEFORE cues/hits placed on the exact same beat.
 */
export function getEventPriority(ev: TimelineEvent | null | undefined): number {
  return (ev?.type ? EVENT_PRIORITY[ev.type] : undefined) ?? 20;
}

export function sortShowEvents(events: TimelineEvent[] | null | undefined): TimelineEvent[] {
  return [...(events || [])].sort(
    (a, b) => (a.time || 0) - (b.time || 0) || getEventPriority(a) - getEventPriority(b)
  );
}

/**
 * Folds any legacy standalone FX-track `fade` events directly into each Cue's `fadeOverride`
 * property and strips the redundant `fade` events from the timeline.
 * Keeps existing .kshow.json and .kplan.json files 100% compatible without cluttering the FX lane.
 */
export function migrateFadeEventsToCues(events: TimelineEvent[]): TimelineEvent[] {
  if (!Array.isArray(events) || !events.some((ev) => ev?.type === 'fade')) {
    return events;
  }
  const sorted = sortShowEvents(events);
  let activeFadeIdx = 3; // 3 = CUE DEFAULT
  const result: TimelineEvent[] = [];

  for (const ev of sorted) {
    if (ev.type === 'fade') {
      activeFadeIdx = typeof ev.fadeIndex === 'number' && Number.isInteger(ev.fadeIndex) ? ev.fadeIndex : 3;
      continue; // Folded onto cues; remove standalone FX block
    }
    if (ev.type === 'release') {
      activeFadeIdx = 3;
      result.push(ev);
      continue;
    }
    if (ev.type === 'cue') {
      if (typeof ev.fadeOverride === 'number' && Number.isInteger(ev.fadeOverride)) {
        result.push(ev);
      } else if (activeFadeIdx !== 3) {
        result.push({ ...ev, fadeOverride: activeFadeIdx });
      } else {
        result.push(ev);
      }
      continue;
    }
    result.push(ev);
  }
  return result;
}

/**
 * Returns a Map<eventId, TransitionInfo> for all cue events in a show.
 * TransitionInfo: { startTime, endTime, transitionSec, fadeBeats, delaySpread, totalBeats, overrideLabel, fadeOverride, effectiveFadeIdx, speedMult }
 */
export function computeCueTransitions(
  events: TimelineEvent[] | null | undefined,
  bpm: number | null | undefined,
  kohadaShow: KohadaShowAsset | null | undefined
): Map<string, TransitionInfo> {
  const safeBpm = Math.max(40, Math.min(300, bpm || 128));
  const sorted = sortShowEvents(events);

  let activeFadeIdx = 3; // CUE DEFAULT
  let activeSpeedIdx = 1; // 1.0x
  let activeBpm = safeBpm;
  const result = new Map<string, TransitionInfo>();

  for (const ev of sorted) {
    if (ev.type === 'fade') {
      activeFadeIdx = ev.fadeIndex ?? 3;
      continue;
    }
    if (ev.type === 'speed') {
      activeSpeedIdx = ev.speedIndex ?? 1;
      continue;
    }
    if (ev.type === 'bpm') {
      const nextBpm = Number(ev.bpm);
      if (Number.isFinite(nextBpm) && nextBpm >= 40 && nextBpm <= 300) {
        activeBpm = nextBpm;
      }
      continue;
    }
    if (ev.type === 'release') {
      activeFadeIdx = 3;
      activeSpeedIdx = 1;
      continue;
    }

    if (ev.type === 'cue') {
      const pageObj = kohadaShow?.pages?.[ev.page ?? 0];
      const cueMeta = pageObj?.cues?.[ev.slot ?? 0];
      const baseFadeBeats =
        ev.fadeBeats != null
          ? ev.fadeBeats
          : cueMeta?.fadeBeats != null
          ? cueMeta.fadeBeats
          : 4;
      const delaySpread =
        ev.delaySpread != null
          ? ev.delaySpread
          : cueMeta?.delaySpread != null
          ? cueMeta.delaySpread
          : 0;

      const perCueFade =
        typeof ev.fadeOverride === 'number' && Number.isInteger(ev.fadeOverride)
          ? ev.fadeOverride
          : null;
      const effectiveFadeIdx = perCueFade !== null ? perCueFade : activeFadeIdx;
      const overrideBeats = FADE_OVERRIDE_BEATS[effectiveFadeIdx];
      const effectiveFadeBeats = overrideBeats !== null && overrideBeats !== undefined ? overrideBeats : baseFadeBeats;
      const effectiveSpread = overrideBeats === 0 ? 0 : delaySpread;
      const totalBeats = Math.max(0, effectiveFadeBeats + effectiveSpread);
      const speedMult = SPEED_MULT[activeSpeedIdx] ?? 1.0;
      // In Kohada LX (VrslCueShowPlayer.cs), cue fades and sequence step timings run on
      // sharedProgressBeat (BPM / 60), NOT multiplied by SPEED (which only scales sharedEffectBeat).
      const transitionSec = totalBeats > 0 ? (totalBeats / activeBpm) * 60 : 0;

      // Sequence & behavior metadata from the loaded KohadaShow .asset
      const sequenceStepBeats = cueMeta?.sequenceStepBeats || [];
      const sequenceTotalBeats =
        cueMeta?.sequenceTotalBeats ??
        Number(sequenceStepBeats.reduce((a, b) => a + b, 0).toFixed(2));
      const playMode =
        cueMeta?.playMode ||
        (sequenceStepBeats.length > 0 && sequenceTotalBeats > 0
          ? cueMeta?.sequenceLoop === false
            ? 'oneshot'
            : 'loop'
          : 'hold');

      const sequenceSec =
        sequenceTotalBeats > 0 ? Number(((sequenceTotalBeats / activeBpm) * 60).toFixed(2)) : 0;

      const stepOffsetsSec: number[] = [];
      let accBeats = 0;
      for (let i = 0; i < sequenceStepBeats.length; i++) {
        accBeats += sequenceStepBeats[i];
        stepOffsetsSec.push(Number(((accBeats / activeBpm) * 60).toFixed(3)));
      }

      result.set(ev.id, {
        startTime: ev.time,
        endTime: Number((ev.time + transitionSec).toFixed(3)),
        transitionSec: Number(transitionSec.toFixed(2)),
        fadeBeats: effectiveFadeBeats,
        delaySpread: effectiveSpread,
        totalBeats: Number(totalBeats.toFixed(2)),
        overrideLabel: FADE_OVERRIDE_NAMES[effectiveFadeIdx],
        fadeOverride: perCueFade,
        effectiveFadeIdx,
        speedMult,
        playMode,
        sequenceStepBeats,
        sequenceTotalBeats,
        sequenceSec,
        sequenceEndTime: sequenceSec > 0 ? Number((ev.time + sequenceSec).toFixed(3)) : ev.time,
        stepOffsetsSec,
        cueStrobeHz: cueMeta?.cueStrobeHz || 0,
        hasRhythm: (cueMeta?.rhythm || 0) > 0 && (cueMeta?.rhythmDepth || 0) > 0,
        rhythmBeats: cueMeta?.rhythmBeats || 0,
        parBreathBeats: cueMeta?.parBreathBeats || 0,
        darkMove: !!cueMeta?.darkMove,
        behaviorSummary: cueMeta?.behaviorSummary || 'Static hold look',
      });
    }
  }

  return result;
}
