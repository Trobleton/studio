// 100 Hz onset envelope. Keep beat phase independent of the beginning of the file.
export interface TempoRegion {
  time: number;
  bpm: number;
  confidence: number;
}

const minBpm = 70;
const count = 241; // half-BPM steps through 190
const bpmAt = (i: number) => minBpm + i / 2;
const round = (x: number) => Math.round(x * 1000) / 1000;

function periodicity(onset: Float32Array, center: number) {
  const lo = Math.max(0, center - 750);
  const hi = Math.min(onset.length, center + 750);
  let mean = 0;
  for (let i = lo; i < hi; i++) mean += onset[i];
  mean /= hi - lo;
  const acf = new Float32Array(348);
  for (let lag = 7; lag < acf.length; lag++) {
    let sum = 0, a = 0, b = 0;
    for (let i = lo; i < hi - lag; i++) {
      const x = onset[i] - mean, y = onset[i + lag] - mean;
      sum += x * y;
      a += x * x;
      b += y * y;
    }
    acf[lag] = sum / Math.sqrt(a * b + 1e-8);
  }
  const at = (x: number) => {
    const n = Math.floor(x);
    return acf[n] + (x - n) * (acf[n + 1] - acf[n]);
  };
  return Float32Array.from({ length: count }, (_, i) => {
    const lag = 6000 / bpmAt(i);
    // Reward binary subdivisions too. Triplets in a double-kick pattern
    // otherwise compete surprisingly well with the actual beat.
    const comb = at(lag) + 0.93 * at(2 * lag) + 0.68 * at(3 * lag) + 0.75 * at(4 * lag)
      + 0.75 * at(lag / 2) + 0.5 * at(lag / 4);
    return comb * (1 - 0.34 * Math.log2(bpmAt(i) / 133) ** 2);
  });
}

// A single path through overlapping windows. A tempo jump has to earn back its
// cost over several seconds. Doubling the kick rate alone shouldn't retime a song.
function trackTempos(onset: Float32Array): TempoRegion[] {
  const fallback = [{ time: 0, bpm: 128, confidence: 0 }];
  if (onset.length < 400) return fallback;
  const frames = [];
  let prev = new Float32Array(count);
  for (let center = 200; center < onset.length; center += 400) {
    const scores = periodicity(onset, center);
    const next = new Float32Array(count);
    const back = new Uint16Array(count);
    for (let i = 0; i < count; i++) {
      let best = prev[i], index = i;
      for (let j = 0; j < count; j++) {
        if (prev[j] <= best) continue;
        const ratio = Math.abs(Math.log2(bpmAt(i) / bpmAt(j)));
        const score = prev[j] - Math.min(2.65, ratio * 25) - (ratio > 0.95 && ratio < 1.05 ? 1.5 : 0);
        if (score > best) { best = score; index = j; }
      }
      next[i] = best + scores[i];
      back[i] = index;
    }
    prev = next;
    frames.push({ scores, back, index: 0 });
  }
  let index = prev.indexOf(Math.max(...prev));
  for (let i = frames.length - 1; i >= 0; i--) {
    frames[i].index = index;
    index = frames[i].back[index];
  }

  const tempos: TempoRegion[] = [];
  for (let i = 0; i < frames.length;) {
    let j = i;
    const group: number[] = [];
    let confidence = 0;
    while (j < frames.length && Math.abs(bpmAt(frames[j].index) / bpmAt(frames[i].index) - 1) < 0.035) {
      const f = frames[j++];
      confidence += Math.min(1, Math.max(0, f.scores[f.index]) / 0.65);
      group.push(bpmAt(f.index));
    }
    const bpm = group.sort((a, b) => a - b)[Math.floor(group.length / 2)];
    confidence = round(confidence / group.length);
    if (confidence >= 0.22 && (group.length >= 3 || group.length === frames.length)) {
      if (!tempos.length || Math.abs(bpm / tempos[tempos.length - 1].bpm - 1) >= 0.035) {
        tempos.push({ time: tempos.length ? i * 4 : 0, bpm, confidence });
      }
    }
    i = j;
  }
  return tempos.length ? tempos : fallback;
}

export function findBeatGrid(onset: Float32Array, accent: Float32Array) {
  const tempos = trackTempos(onset);
  const beats: number[] = [], bars: number[] = [];
  for (const [index, region] of tempos.entries()) {
    if (!region.confidence) continue;
    const from = region.time * 100, to = tempos[index + 1]?.time * 100 || onset.length;
    const period = 6000 / region.bpm;
    // Find a well-supported phase, then walk in both directions so a long
    // pad intro doesn't define the phase. Trim drift over a ±4 beat window.
    let anchor = from, best = -1;
    const evidence = (t: number) => {
      const n = Math.round(t);
      return (onset[n] || 0) + 0.55 * ((onset[n - 1] || 0) + (onset[n + 1] || 0));
    };
    for (let t = from; t < to; t += 1) {
      if (onset[t] <= 0 || onset[t] < onset[t - 1] || onset[t] < onset[t + 1]) continue;
      let score = 0;
      for (let k = -12; k <= 12; k++) score += evidence(t + k * period);
      if (score > best) { best = score; anchor = t; }
    }
    const local: number[] = [];
    for (const dir of [-1, 1]) {
      let t = anchor;
      if (dir === 1) local.reverse();
      while (t >= from && t < to) {
        if (dir === 1 || t !== anchor) local.push(t);
        t += dir * period;
        let shift = 0, max = -1;
        for (let d = -4; d <= 4; d++) {
          let score = -0.065 * d * d;
          for (let k = -4; k <= 4; k++) score += evidence(t + k * period + d);
          if (score > max) { max = score; shift = d; }
        }
        t += 0.6 * shift;
      }
    }
    const salience = [0, 0, 0, 0];
    local.forEach((t, i) => {
      let peak = 0;
      for (let d = -4; d <= 4; d++) peak = Math.max(peak, accent[Math.round(t) + d] || 0);
      salience[i % 4] += peak;
    });
    const first = salience.indexOf(Math.max(...salience));
    local.forEach((t, i) => {
      const time = round(t / 100);
      if (time - (beats.at(-1) ?? -1) > period / 200) {
        beats.push(time);
        if (i % 4 === first) bars.push(time);
      }
    });
  }
  return { tempos, beats, bars };
}
