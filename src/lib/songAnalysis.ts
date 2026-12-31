import type { TransientMarker } from './audioAnalyzer';
import { findBeatGrid, type TempoRegion } from './beatGrid';
import type { SongSection } from '../types/kohada';

export interface Contour {
  energy: number;
  bass: number;
  mids: number;
  treble: number;
  pulse: number;
}

export interface Impact {
  time: number;
  strength: number;
  lift: number;
  bass: number;
}

export interface SongAnalysis {
  tempos: TempoRegion[];
  beats: number[];
  bars: number[];
  contour: Contour[]; // 4 samples/sec, relative to the recording's loud passages
  impacts: Impact[];
}

const clamp = (v: number) => Math.max(0, Math.min(1, v));
const round = (x: number) => Math.round(x * 1000) / 1000;

function percentile(values: Float32Array, q: number) {
  return values.slice().sort()[Math.floor((values.length - 1) * q)] || 0;
}

function mean(data: Float32Array, from: number, to: number) {
  from = Math.max(0, from);
  to = Math.min(data.length, to);
  let sum = 0;
  for (let i = from; i < to; i++) sum += data[i];
  return sum / Math.max(1, to - from);
}

// Split the waveform into bass, low mids, upper mids and treble with cascaded
// low-pass filters. Measure real power and positive band flux every 10 ms.
function extract(mono: Float32Array, rate: number) {
  const n = Math.ceil(mono.length * 100 / rate);
  const bands = Array.from({ length: 5 }, () => new Float32Array(n));
  const [level, bass, lowMid, highMid, treble] = bands;
  const [a, b, c] = [155, 650, 3200].map(hz => 1 - Math.exp(-2 * Math.PI * hz / rate));
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0, z1 = 0, z2 = 0;
  let i = 0;
  for (let f = 0; f < n; f++) {
    const end = Math.min(mono.length, Math.round((f + 1) * rate / 100));
    const size = Math.max(1, end - i);
    let rms = 0, lo = 0, mid1 = 0, mid2 = 0, hi = 0;
    for (; i < end; i++) {
      const v = mono[i];
      x1 += a * (v - x1); x2 += a * (x1 - x2);
      y1 += b * (v - y1); y2 += b * (y1 - y2);
      z1 += c * (v - z1); z2 += c * (z1 - z2);
      rms += v * v;
      lo += x2 * x2;
      mid1 += (y2 - x2) ** 2;
      mid2 += (z2 - y2) ** 2;
      hi += (v - z2) ** 2;
    }
    level[f] = Math.sqrt(rms / size);
    bass[f] = Math.sqrt(lo / size);
    lowMid[f] = Math.sqrt(mid1 / size);
    highMid[f] = Math.sqrt(mid2 / size);
    treble[f] = Math.sqrt(hi / size);
  }

  const onset = new Float32Array(n), accent = new Float32Array(n);
  const reference = Math.max(0.005, percentile(level, 0.94));
  const weights = [0.9, 1.15, 0.7, 0.8, 1];
  bands.forEach((band, k) => {
    const scale = Math.max(reference * 0.045, percentile(band, 0.94));
    for (let f = 0; f < n; f++) {
      band[f] = Math.min(1.5, band[f] / scale);
      const d = band[f] - 0.6 * (band[f - 1] || 0) - 0.4 * (band[f - 2] || 0);
      onset[f] += weights[k] * Math.max(0, d);
    }
  });
  const peak = Math.max(0.08, percentile(onset, 0.99));
  const envelope = new Float32Array(n);
  for (let f = 0; f < n; f++) {
    const flux = onset[f] - mean(onset, f - 10, f) * 0.75;
    envelope[f] = Math.min(1.6, Math.max(0, flux / peak));
    const lift = mean(level, f, f + 40) - mean(level, f - 40, f);
    accent[f] = envelope[f] * (0.25 + bass[f] + Math.max(0, lift) * 4);
  }
  const contour: Contour[] = [];
  for (let f = 0; f < n; f += 25) {
    const avg = (band: Float32Array) => mean(band, f, f + 25);
    const bottom = avg(bass), top = avg(treble), mids = (avg(lowMid) + avg(highMid)) / 2;
    const energy = clamp(0.55 * avg(level) + 0.17 * bottom + 0.17 * top + 0.18 * mids);
    contour.push({
      energy: round(energy), bass: round(bottom), mids: round(mids), treble: round(top),
      pulse: round(clamp(3.8 * avg(envelope))),
    });
  }

  const impacts: Impact[] = [];
  const transients: TransientMarker[] = [];
  for (let f = 1; f < n - 1; f++) {
    if (envelope[f] < 0.3 || envelope[f] < envelope[f - 1] || envelope[f] <= envelope[f + 1]) continue;
    const after = mean(level, f, f + 18);
    const lift = after - mean(level, f - 35, f);
    const kick = mean(bass, f, f + 10);
    const strength = clamp(0.36 * envelope[f] + 0.27 * kick + 0.16 * after + 0.53 * Math.max(0, lift));
    if (after < 0.14 || strength < 0.36) continue;
    const prev = impacts.at(-1);
    if (prev && f / 100 - prev.time < 0.115) {
      if (prev.strength >= strength) continue;
      impacts.pop();
    }
    impacts.push({ time: f / 100, strength: round(strength), lift: round(lift), bass: round(kick) });
  }
  for (const hit of impacts) {
    if (hit.lift > 0.22 && hit.strength > 0.68) {
      transients.push({ time: hit.time, strength: hit.strength, kind: 'drop' });
    }
  }
  for (let f = 60; f + 50 < n; f += 2) {
    const before = mean(level, f - 60, f), after = mean(level, f, f + 60);
    if (before > 0.38 && after < before * 0.53) {
      transients.push({ time: f / 100, strength: round(clamp((before - after) * 1.7)), kind: 'breakdown' });
    }
  }
  const markers: TransientMarker[] = [];
  for (const tr of transients.sort((a, b) => b.strength - a.strength)) {
    if (!markers.some(m => m.kind === tr.kind && Math.abs(m.time - tr.time) < 1.5)) markers.push(tr);
  }
  return {
    music: { ...findBeatGrid(envelope, accent), contour, impacts },
    transients: markers.sort((a, b) => a.time - b.time),
  };
}

export function profile(contour: Contour[], start: number, end: number): Contour {
  const lo = Math.max(0, Math.round(start * 4));
  const hi = Math.min(contour.length, Math.max(lo + 1, Math.round(end * 4)));
  let energy = 0, bass = 0, mids = 0, treble = 0, pulse = 0;
  for (let i = lo; i < hi; i++) {
    const p = contour[i];
    energy += p.energy; bass += p.bass; mids += p.mids; treble += p.treble; pulse += p.pulse;
  }
  const n = Math.max(1, hi - lo);
  return { energy: energy / n, bass: bass / n, mids: mids / n, treble: treble / n, pulse: pulse / n };
}

function distance(a: Contour, b: Contour) {
  return Math.abs(a.energy - b.energy) + 0.55 * Math.abs(a.bass - b.bass) +
    0.5 * Math.abs(a.treble - b.treble) + 0.45 * Math.abs(a.mids - b.mids) + 0.4 * Math.abs(a.pulse - b.pulse);
}

function boundaries(music: SongAnalysis, duration: number, transients: TransientMarker[]) {
  const { contour, bars, impacts, tempos } = music;
  const changes: { t: number; rising: boolean; score: number }[] = [];
  for (let t = 2; t < duration - 2; t += 0.25) {
    const before = profile(contour, t - 3.5, t), after = profile(contour, t, t + 3.5);
    const immediate = distance(profile(contour, t - 1, t), profile(contour, t, t + 1));
    changes.push({ t, rising: after.energy > before.energy, score: distance(before, after) + 0.25 * immediate });
  }
  const candidates = changes.filter(({ score }, i) => score > 0.29 &&
    changes.slice(Math.max(0, i - 5), i + 6).every(p => p.score <= score));
  const times: number[] = [];
  for (const { t, rising, score } of candidates.sort((a, b) => b.score - a.score)) {
    const nearBar = bars.find(b => Math.abs(b - t) < 0.65);
    let time = nearBar ?? t, best = 0;
    const consider = (at: number, value: number) => {
      if (Math.abs(at - t) > 0.65) return;
      const rank = value - 0.65 * Math.abs(at - t) + (nearBar && Math.abs(at - nearBar) < 0.1 ? 0.24 : 0);
      if (rank > best) { time = at; best = rank; }
    };
    if (rising) {
      for (const h of impacts) consider(h.time, h.strength + Math.max(0, h.lift));
    } else {
      for (const tr of transients) if (tr.kind === 'breakdown') consider(tr.time, tr.strength);
      // A stop-start riff often begins with a big attack before the first rest.
      for (const h of impacts) if (h.lift > 0.28) consider(h.time, h.strength - 0.25);
    }
    if (time < 3 || duration - time < 3 || times.some(a => Math.abs(a - time) < (score > 0.75 ? 4 : 6))) continue;
    times.push(time);
  }
  // Lock each sustained tempo change to a nearby structural turn if possible.
  for (const tempo of tempos.slice(1)) {
    const boundary = times.filter(t => Math.abs(tempo.time - t) < 3)
      .sort((a, b) => Math.abs(tempo.time - a) - Math.abs(tempo.time - b))[0];
    if (boundary != null) tempo.time = boundary;
    else if (tempo.time > 4 && duration - tempo.time > 4) {
      tempo.time = bars.find(t => t >= tempo.time && t - tempo.time < 1) ?? tempo.time;
      times.push(tempo.time);
    }
  }
  return [0, ...times.sort((a, b) => a - b), duration];
}

// Compare the opening texture and rhythm of two passages. Use the same
// fingerprint for recognising hooks and recalling their lighting motif.
export function phraseDistance(contour: Contour[], a: number, b: number, seconds: number) {
  const lo = Math.round(a * 4), hi = Math.round(b * 4);
  const n = Math.min(32, Math.floor(seconds * 4), contour.length - Math.max(lo, hi));
  if (n < 12) return Infinity;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += distance(contour[lo + i], contour[hi + i]);
  return sum / (n * 2.9);
}

function segment(music: SongAnalysis, duration: number, transients: TransientMarker[]): SongSection[] {
  const times = boundaries(music, duration, transients);
  const spans = times.slice(0, -1).map((start, i) => {
    const end = times[i + 1];
    const p = profile(music.contour, start, end);
    const first = profile(music.contour, start, start + (end - start) / 3);
    const last = profile(music.contour, end - (end - start) / 3, end);
    const slope = last.energy - first.energy + 0.35 * (last.treble - first.treble);
    const gaps = music.contour.slice(Math.round(start * 4), Math.round(end * 4))
      .filter(v => v.energy < p.energy * 0.7).length / Math.max(1, (end - start) * 4);
    return { start, end, p, slope, gaps };
  });
  const labels: Record<string, string> = {
    intro: 'Intro', 'clean-verse': 'Clean verse', 'heavy-verse': 'Groove', riff: 'Riff',
    'pre-chorus': 'Build', chorus: 'Chorus', breakdown: 'Breakdown', bridge: 'Quiet bridge', outro: 'Outro',
  };
  const counts: Record<string, number> = {};
  const sections: SongSection[] = [];
  spans.forEach(({ start, end, p, slope, gaps }, i) => {
    const next = spans[i + 1]?.p;
    const lift = (next?.energy ?? 0) - p.energy;
    const quiet = p.energy < 0.38 || (p.energy < 0.53 && p.treble < 0.4 && p.pulse < 0.26);
    const repeats = p.energy >= 0.59 && spans.some(other => Math.abs(other.start - start) > 18 &&
      phraseDistance(music.contour, start, other.start, Math.min(end - start, other.end - other.start)) < 0.092);
    const previous = sections.at(-1);
    const sustained = previous?.role === 'chorus' && p.energy > 0.68 && p.treble > 0.68;
    const role = !i && quiet ? 'intro'
      : !next && quiet ? 'outro'
      : p.energy < 0.23 ? 'bridge'
      : gaps >= 0.1 && p.bass > 0.35 && p.energy > 0.42 ? 'breakdown'
      : next && next.energy > 0.56 && lift > 0.12 && (slope > 0.06 || end - start < 9) ? 'pre-chorus'
      : gaps > 0.18 && p.pulse > 0.17 ? 'heavy-verse'
      : quiet ? 'clean-verse'
      : (repeats || sustained || p.energy > 0.76) && p.treble > 0.55 ? 'chorus'
      : p.energy > 0.6 ? 'riff' : 'heavy-verse';
    if (previous?.role === role && end - previous.start < 50 && !music.tempos.some(t => t.time === start)) {
      previous.end = end;
      previous.energy = 1 + Math.min(4, Math.floor(profile(music.contour, previous.start, end).energy * 5));
      return;
    }
    const ordinal = counts[role] = (counts[role] || 0) + 1;
    const name = labels[role] + (['intro', 'outro'].includes(role) ? '' : ' ' + ordinal);
    sections.push({
      id: 'sec_audio_' + i, name, role, start, end,
      energy: 1 + Math.min(4, Math.floor(p.energy * 5)),
    });
  });
  return sections;
}

export function analyzeSamples(mono: Float32Array, sampleRate: number, peakCount = 1800) {
  const duration = mono.length / sampleRate;
  const peaks = new Array<number>(peakCount).fill(0);
  let max = 0.001;
  for (let i = 0; i < mono.length; i += 2) {
    const bin = Math.floor((i / mono.length) * peakCount);
    const value = Math.abs(mono[i]);
    if (value > peaks[bin]) peaks[bin] = value;
    if (value > max) max = value;
  }
  const { music, transients } = extract(mono, sampleRate);
  const sections = segment(music, duration, transients);
  return { duration, peaks: peaks.map(p => p / max), bpm: music.tempos[0].bpm, sections, transients, music };
}
