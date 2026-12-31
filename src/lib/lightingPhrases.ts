import type { SongSection } from '../types/kohada';
import type { TransientMarker } from './audioAnalyzer';
import { profile, type Contour, type Impact, type SongAnalysis } from './songAnalysis';

export interface Phrase {
  time: number;
  row: number;
  energy: number;
  drive: number;
  slam: boolean;
  pullback: boolean;
  end: number;
}

function closest(values: number[], time: number, tolerance: number) {
  let result = time;
  for (const value of values) {
    if (value > time + tolerance) break;
    if (Math.abs(value - time) < tolerance) {
      tolerance = Math.abs(value - time);
      result = value;
    }
  }
  return result;
}

// Choose structural anchors before decorating them. A sustained change in
// texture can interrupt a phrase. A run of loud kicks cannot.
export function lightingPhrases(
  section: SongSection, row: number, bpm: number, intensity: string,
  music: SongAnalysis | undefined, grid: boolean, transients: TransientMarker[],
) {
  const { start, end } = section;
  const bar = 240 / bpm;
  const calm = row === 0;
  const restrained = intensity === 'restrained', assault = intensity === 'assault';
  const floor = Math.min(3, Math.max(1.6, bar * 1.1));
  const anchors = [start, end];
  const contour = music?.contour;
  const stats = (a: number, b: number) => contour && profile(contour, a, b);
  const average = stats(start, end);
  const changes = transients.filter(t => t.time > start + floor && t.time < end - floor)
    .sort((a, b) => b.strength - a.strength);
  for (const t of changes) {
    if (t.strength < 0.56 || anchors.some(a => Math.abs(t.time - a) < Math.max(floor, 3.4))) continue;
    const before = stats(t.time - 2, t.time), after = stats(t.time, t.time + 2);
    if (before && after) {
      const jump = (after.energy - before.energy) * (t.kind === 'drop' ? 1 : -1);
      if (jump < 0.19 || Math.min(before.energy, after.energy) > 0.42) continue;
    }
    anchors.push(t.time);
  }
  anchors.sort((a, b) => a - b);
  const times: number[] = [];
  for (let i = 0; i + 1 < anchors.length; i++) {
    const a = anchors[i], b = anchors[i + 1];
    times.push(a);
    let t = a;
    while (b - t > floor * 2) {
      const p = stats(t, Math.min(t + bar * 2, b));
      const soft = p ? p.energy < 0.33 && p.pulse < 0.18 : calm;
      if (p && p.energy < 0.09) break;
      const hot = row === 2 || (p && p.energy > 0.62) || section.role === 'riff';
      let bars = (soft || calm) && row !== 1 ? 8 : hot || (row === 1 && b - t < 6 * bar) ? 2 : 4;
      if (restrained || (music && !grid && !music.beats.length)) bars *= 2;
      if (assault && !soft && !calm) bars = Math.max(1, bars / 2);
      const step = Math.max(floor, bar * bars);
      const target = t + step;
      if (b - target < Math.max(floor, step * 0.42)) break;
      // Follow the detected bar phase if it agrees with the section. Otherwise
      // keep the section's own downbeat and refine only to a nearby pulse.
      const beat = grid && music ? closest(music.beats, target, 0.11) : target;
      const at = grid && music ? closest(music.bars, beat, Math.min(0.32, bar / 6)) : beat;
      const onset = music?.impacts.find(h => Math.abs(h.time - at) < 0.065 && h.strength > 0.55);
      const next = onset?.time ?? at;
      if (next - t < 1.25 || b - next < floor * 0.8) break;
      times.push(next);
      t = next;
    }
  }

  return times.map((time, i): Phrase => {
    const until = times[i + 1] ?? end;
    const p = stats(time, until);
    const before = stats(time - 1.5, time);
    const energy = p?.energy ?? (section.energy || 3) / 5;
    const dip = p && energy < 0.3 && p.pulse < 0.18;
    const change = before ? energy - before.energy : 0;
    const slam = time > 0 && change > 0.2 && energy > 0.53;
    const pullback = change < -0.2 && energy < 0.4;
    let nextRow = row;
    if (dip && row !== 1) nextRow = 0;
    else if (i > 0) {
      if (slam || (!p && changes.some(c => c.time === time && c.kind === 'drop'))) nextRow = 2;
      else if (pullback || (!p && changes.some(c => c.time === time && c.kind === 'breakdown'))) nextRow = 0;
      else if (average && energy < average.energy - 0.15 && row === 2) nextRow = 3;
      else if (average && energy > average.energy + 0.15 && row === 0) nextRow = 3;
    }
    const drive = p ? p.pulse + 0.45 * p.treble + 0.35 * p.bass : energy;
    return { time, end: until, row: nextRow, energy, drive, slam, pullback };
  });
}

// Rank real attacks against their neighbourhood, then thin from strongest to
// weakest. This leaves room around a drop even if the preceding fill is dense.
export function selectImpacts(
  hits: Impact[], contour: Contour[], phrases: Phrase[], intensity: string, bar: number, lastHit: number,
) {
  const restrained = intensity === 'restrained', assault = intensity === 'assault';
  const gap = restrained ? Math.max(5, 3 * bar) : assault ? Math.max(1.1, bar * 0.7) : Math.max(2.5, 1.45 * bar);
  const ranked = [];
  for (let i = 0; i < hits.length; i++) {
    const hit = hits[i];
    const phrase = phrases.find(p => hit.time >= p.time && hit.time < p.end);
    if (!phrase || phrase.row === 0 || phrase.energy < 0.31 || hit.time < lastHit + gap) continue;
    if (contour.length && profile(contour, hit.time, hit.time + 0.5).energy < 0.34) continue;
    const entry = hit.time - phrase.time < 0.13;
    const neighbours = hits.slice(Math.max(0, i - 4), i + 5);
    const typical = neighbours.reduce((sum, h) => sum + h.strength, 0) / neighbours.length;
    const rank = hit.strength + 0.45 * hit.lift + 0.4 * (hit.strength - typical)
      + (entry ? 0.14 : 0) + (phrase.row === 2 ? 0.06 : 0);
    if (rank >= (restrained ? 1.18 : assault ? 0.78 : 0.96)) {
      // Verses and riffs get wider spacing, so the peaks stay the busiest part.
      ranked.push({ hit, rank, room: phrase.row === 2 ? gap : gap * 1.6 });
    }
  }
  const chosen: { hit: Impact; room: number }[] = [];
  for (const { hit, room } of ranked.sort((a, b) => b.rank - a.rank)) {
    if (chosen.every(other => Math.abs(other.hit.time - hit.time) >= Math.min(room, other.room))) chosen.push({ hit, room });
  }
  return chosen.map(c => c.hit).sort((a, b) => a.time - b.time);
}
