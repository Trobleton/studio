// Bars and beats inside a section, for the agent tools. Bar 1 beat 1 is the section start and beats
// can be fractional. The tempo is the one in force there; a BPM event inside the section changes the
// length of the beats after it. The editor's grid (tempoMap.ts) counts from 0:00 and starts again on a
// tempo change, so in a section with one partway through, its lines after the change can sit between
// these beats.

import type { TimelineEvent } from '../../types/kohada';
import { buildStateSpans } from '../stateSpans';

export const BEATS_PER_BAR = 4;

/** `sec` is song time. Without a known tempo there is only `sec`. */
export type Position = { bar: number; beat: number; sec: number } | { sec: number };

export interface Grid {
  /** Tempo at the section start. null: unknown. */
  bpm: number | null;
  /** Tempo changes inside the section, after its start. */
  changes: Array<{ sec: number; bpm: number }>;
  position(sec: number): Position;
  /** Song time of a bar and beat, the reverse of `position`. null without a known tempo. */
  sec(bar: number, beat: number): number | null;
  /** Beats between two song times. */
  beats(from: number, to: number): number;
  /** Section length, to a tenth of a bar. */
  bars: number | null;
}

export const round = (value: number, digits = 3) => Number(value.toFixed(digits));

export function tempoGrid(
  events: readonly TimelineEvent[],
  songBpm: number | null | undefined,
  duration: number,
  section: { start: number; end: number }
): Grid {
  const stretches = buildStateSpans(events, { duration: Math.max(duration, section.end), songBpm }).bpm.flatMap((span) =>
    span.value !== null && span.end > span.start ? [{ start: span.start, end: span.end, bpm: span.value }] : []
  );
  const at = stretches.find((s) => section.start >= s.start && section.start < s.end) ?? stretches[stretches.length - 1];
  const known = !!at && !!stretches.length && stretches[0].start <= section.start;

  const beats = (from: number, to: number): number => {
    if (to < from) return -beats(to, from);
    let total = 0;
    stretches.forEach((s, i) => {
      // The first and last tempo go on past the song.
      const start = i === 0 ? -Infinity : s.start;
      const end = i === stretches.length - 1 ? Infinity : s.end;
      const overlap = Math.min(to, end) - Math.max(from, start);
      if (overlap > 0) total += (overlap * s.bpm) / 60;
    });
    return total;
  };

  return {
    bpm: known ? at.bpm : null,
    changes: stretches
      .filter((s, i) => i > 0 && s.start > section.start && s.start < section.end && s.bpm !== stretches[i - 1].bpm)
      .map((s) => ({ sec: round(s.start), bpm: s.bpm })),
    position(sec) {
      if (!known) return { sec: round(sec) };
      // Rounded first, so 4.9999 is beat 1 of the next bar and not beat 5.
      const total = round(beats(section.start, sec));
      const bar = Math.floor(total / BEATS_PER_BAR);
      return { bar: bar + 1, beat: round(total - bar * BEATS_PER_BAR + 1), sec: round(sec) };
    },
    sec(bar, beat) {
      if (!known) return null;
      let left = (bar - 1) * BEATS_PER_BAR + (beat - 1);
      for (const s of stretches.slice(stretches.indexOf(at), -1)) {
        const from = Math.max(s.start, section.start);
        const here = ((s.end - from) * s.bpm) / 60;
        if (left <= here) return from + (left * 60) / s.bpm;
        left -= here;
      }
      const last = stretches[stretches.length - 1];
      return Math.max(last.start, section.start) + (left * 60) / last.bpm;
    },
    beats,
    bars: known ? round(beats(section.start, section.end) / BEATS_PER_BAR, 1) : null,
  };
}
