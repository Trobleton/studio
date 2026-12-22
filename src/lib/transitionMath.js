// Computes exact Kohada LX cue transition durations (in beats and seconds)
// accounting for each cue's baked fadeBeats + delaySpread, song BPM,
// and any active Fade Override (SNAP/FAST/SLOW/CUE) or Speed Override (0.5x/1x/2x).

const FADE_OVERRIDE_BEATS = {
  0: 0,    // SNAP
  1: 0.5,  // FAST
  2: 8,    // SLOW
  3: null, // CUE DEFAULT
};

const FADE_OVERRIDE_NAMES = {
  0: 'SNAP',
  1: 'FAST',
  2: 'SLOW',
  3: null,
};

const SPEED_MULT = {
  0: 0.5,
  1: 1.0,
  2: 2.0,
};

/**
 * Returns a Map<eventId, TransitionInfo> for all cue events in a show.
 * TransitionInfo: { startTime, endTime, transitionSec, fadeBeats, delaySpread, totalBeats, overrideLabel, speedMult }
 */
export function computeCueTransitions(events, bpm, kohadaShow) {
  const safeBpm = Math.max(40, Math.min(300, bpm || 128));
  const sorted = [...(events || [])].sort((a, b) => a.time - b.time);

  let activeFadeIdx = 3; // CUE DEFAULT
  let activeSpeedIdx = 1; // 1.0x
  const result = new Map();

  for (const ev of sorted) {
    if (ev.type === 'fade') {
      activeFadeIdx = ev.fadeIndex ?? 3;
      continue;
    }
    if (ev.type === 'speed') {
      activeSpeedIdx = ev.speedIndex ?? 1;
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

      const overrideBeats = FADE_OVERRIDE_BEATS[activeFadeIdx];
      const effectiveFadeBeats = overrideBeats !== null && overrideBeats !== undefined ? overrideBeats : baseFadeBeats;
      const effectiveSpread = overrideBeats === 0 ? 0 : delaySpread;
      const totalBeats = Math.max(0, effectiveFadeBeats + effectiveSpread);
      const speedMult = SPEED_MULT[activeSpeedIdx] ?? 1.0;
      const transitionSec = totalBeats > 0 ? (totalBeats / (safeBpm * speedMult)) * 60 : 0;

      result.set(ev.id, {
        startTime: ev.time,
        endTime: Number((ev.time + transitionSec).toFixed(3)),
        transitionSec: Number(transitionSec.toFixed(2)),
        fadeBeats: effectiveFadeBeats,
        delaySpread: effectiveSpread,
        totalBeats: Number(totalBeats.toFixed(2)),
        overrideLabel: FADE_OVERRIDE_NAMES[activeFadeIdx],
        speedMult,
      });
    }
  }

  return result;
}
