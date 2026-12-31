// The beat grid of the timeline editor: what it draws, what it snaps to and what "one beat" is.
// It counts from 0:00 at the song BPM. Where a BPM event changes the tempo, it starts again: that
// event is a downbeat, which is also where Kohada LX's tap burst starts. Without a tempo change this
// is the plain song-BPM grid. Positions of events are never changed by any of it. No UI and no I/O.

import type { TimelineEvent } from '../types/kohada';
import { createStateReducer } from './playbackState';
import { sortShowEvents } from './transitionMath';

/** One tempo from `start` to `end`, seconds. The last one has no end. */
export interface TempoStretch {
  start: number;
  end: number;
  bpm: number;
}

/** A BPM event this close to 0:00 opens the song. The SONG BPM field speaks for the opening tempo. */
const OPENING_SEC = 0.25;
const BEATS_PER_BAR = 4;

/** Empty without a song BPM: there is no grid then. */
export function tempoStretches(
  events: readonly TimelineEvent[] | null | undefined,
  songBpm: number | null | undefined
): TempoStretch[] {
  const opening = Number(songBpm);
  if (!(opening > 0)) return [];
  const reducer = createStateReducer({ songBpm: opening });
  const out: TempoStretch[] = [{ start: 0, end: Infinity, bpm: opening }];
  for (const ev of sortShowEvents(events as TimelineEvent[] | undefined)) {
    if (ev.type !== 'bpm') continue;
    const before = reducer.bpm.value;
    reducer.apply(ev);
    const bpm = reducer.bpm.value as number;
    // A repeat of the tempo in force (a re-tap, or a blade cut) does not move the grid.
    if (bpm === before || ev.time <= OPENING_SEC) continue;
    const last = out[out.length - 1];
    if (ev.time <= last.start) last.bpm = bpm;
    else {
      last.end = ev.time;
      out.push({ start: ev.time, end: Infinity, bpm });
    }
  }
  return out;
}

function indexAt(stretches: readonly TempoStretch[], t: number): number {
  let i = stretches.length - 1;
  while (i > 0 && stretches[i].start > t) i--;
  return i;
}

export function tempoAt(stretches: readonly TempoStretch[], t: number): TempoStretch | null {
  return stretches[indexAt(stretches, t)] ?? null;
}

/** The grid line nearest to `t`, lines being `beats` apart. A tempo change is one too. null without a grid. */
export function snapToGrid(stretches: readonly TempoStretch[], t: number, beats: number): number | null {
  const stretch = tempoAt(stretches, t);
  if (!stretch) return null;
  const { start, end, bpm } = stretch;
  const beatSec = 60 / bpm;
  const unit = beatSec * beats;
  let line = start + Math.round((t - start) / unit) * unit;
  if (line >= end) line = start + Math.floor((t - start) / unit) * unit;
  // The next tempo change can be nearer than the last whole beat before it.
  return end - t < Math.abs(t - line) ? end : line;
}

/** Every beat line from just before `from` to just after `to`. */
export function gridLines(
  stretches: readonly TempoStretch[],
  from: number,
  to: number
): Array<{ time: number; bar: boolean }> {
  const out: Array<{ time: number; bar: boolean }> = [];
  for (const { start, end, bpm } of stretches) {
    if (end <= from || start > to) continue;
    const beatSec = 60 / bpm;
    const first = Math.max(0, Math.floor((from - start) / beatSec));
    const last = Math.ceil((Math.min(to, end) - start) / beatSec);
    for (let b = first; b <= last; b++) {
      const time = start + b * beatSec;
      // The next tempo draws its own first line.
      if (time >= end - 1e-6) break;
      out.push({ time, bar: b % BEATS_PER_BAR === 0 });
    }
  }
  return out;
}

/** `t` moved by a number of beats, each at the tempo where it is. */
export function shiftBeats(stretches: readonly TempoStretch[], t: number, beats: number): number {
  let i = indexAt(stretches, t);
  let at = t;
  let left = beats;
  while (left > 0 && i < stretches.length - 1) {
    const here = ((stretches[i].end - at) * stretches[i].bpm) / 60;
    if (left <= here) break;
    left -= here;
    at = stretches[i].end;
    i++;
  }
  while (left < 0 && i > 0) {
    const here = ((at - stretches[i].start) * stretches[i].bpm) / 60;
    if (-left <= here) break;
    left += here;
    at = stretches[i].start;
    i--;
  }
  return at + left * (60 / stretches[i].bpm);
}

/** Beats between two times, `from` before `to`. */
export function beatsBetween(stretches: readonly TempoStretch[], from: number, to: number): number {
  return stretches.reduce(
    (total, { start, end, bpm }) => total + (Math.max(0, Math.min(to, end) - Math.max(from, start)) * bpm) / 60,
    0
  );
}

/**
 * The tempo to count bars by when sections carry their own BPM: a section's BPM holds from its start
 * until the next tempo change or the next section with one.
 */
export function withSectionTempos(
  stretches: readonly TempoStretch[],
  sections: ReadonlyArray<{ start: number; bpm?: number | null }>
): TempoStretch[] {
  const changes = [
    ...stretches.map((s) => ({ at: s.start, bpm: s.bpm, rank: 0 })),
    ...sections.flatMap((s) => {
      const bpm = Number(s.bpm);
      return bpm >= 40 && bpm <= 300 ? [{ at: s.start, bpm, rank: 1 }] : [];
    }),
  ].sort((a, b) => a.at - b.at || a.rank - b.rank);
  const out: TempoStretch[] = [];
  for (const { at, bpm } of changes) {
    const last = out[out.length - 1];
    if (last && at <= last.start) last.bpm = bpm;
    else {
      if (last) last.end = at;
      out.push({ start: at, end: Infinity, bpm });
    }
  }
  return out;
}

/** The bar and beat lines behind the track lanes, as CSS backgrounds. */
export function gridBackground(
  stretches: readonly TempoStretch[],
  pxPerSec: number
): {
  backgroundImage?: string;
  backgroundSize?: string;
  backgroundPosition?: string;
  backgroundRepeat?: string;
} {
  const line = (alpha: number, every: number) =>
    `repeating-linear-gradient(to right, rgba(148,163,184,${alpha}) 0px, rgba(148,163,184,${alpha}) 1px, transparent 1px, transparent ${every}px)`;
  const layers: Array<{ image: string; stretch: TempoStretch }> = [];
  for (const stretch of stretches) {
    const beatPx = (60 / stretch.bpm) * pxPerSec;
    const barPx = beatPx * BEATS_PER_BAR;
    if (barPx < 8) continue;
    layers.push({ image: line(0.16, barPx), stretch });
    if (beatPx >= 14) layers.push({ image: line(0.06, beatPx), stretch });
  }
  if (!layers.length) return {};
  const backgroundImage = layers.map((layer) => layer.image).join(', ');
  if (stretches.length === 1) return { backgroundImage };
  // One box per tempo, so that each pattern starts on its change and stops at the next.
  const width = ({ start, end }: TempoStretch) =>
    Number.isFinite(end) ? `${(end - start) * pxPerSec}px` : `calc(100% - ${start * pxPerSec}px)`;
  return {
    backgroundImage,
    backgroundSize: layers.map((layer) => `${width(layer.stretch)} 100%`).join(', '),
    backgroundPosition: layers.map((layer) => `${layer.stretch.start * pxPerSec}px 0`).join(', '),
    backgroundRepeat: 'no-repeat',
  };
}
