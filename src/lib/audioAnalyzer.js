// Audio Decoder, Waveform Peak Extractor, BPM Estimator & Song Section Auto-Detector

export const SECTION_TYPES = [
  { id: 'intro', label: 'Intro', color: '#38bdf8' },
  { id: 'verse', label: 'Verse', color: '#818cf8' },
  { id: 'build', label: 'Build', color: '#f59e0b' },
  { id: 'drop', label: 'Drop', color: '#f43f5e' },
  { id: 'chorus', label: 'Chorus', color: '#ec4899' },
  { id: 'breakdown', label: 'Breakdown', color: '#14b8a6' },
  { id: 'bridge', label: 'Bridge', color: '#a855f7' },
  { id: 'outro', label: 'Outro', color: '#64748b' },
];

export function getSectionColor(label) {
  const lower = (label || '').toLowerCase();
  const found = SECTION_TYPES.find((s) => lower.includes(s.id));
  return found ? found.color : '#6366f1';
}

/**
 * Decodes an ArrayBuffer into an AudioBuffer and extracts waveform peaks,
 * estimated BPM, and auto-detected musical sections.
 */
export async function analyzeAudioBuffer(arrayBuffer, peakCount = 1800) {
  const AudioCtx = window.AudioContext || window.webkitAudioContext;
  const ctx = new AudioCtx();
  try {
    // Copy buffer because decodeAudioData detaches it
    const copy = arrayBuffer.slice(0);
    const audioBuffer = await ctx.decodeAudioData(copy);
    const mono = mixToMono(audioBuffer);
    const sampleRate = audioBuffer.sampleRate;
    const duration = audioBuffer.duration;

    const peaks = computePeaks(mono, peakCount);
    const bpm = estimateBPM(mono, sampleRate);
    const sections = detectSections(mono, sampleRate, duration, bpm);

    return {
      audioBuffer,
      duration,
      sampleRate,
      peaks,
      bpm,
      sections,
    };
  } finally {
    await ctx.close();
  }
}

function mixToMono(audioBuffer) {
  const len = audioBuffer.length;
  const chCount = audioBuffer.numberOfChannels;
  if (chCount === 1) return audioBuffer.getChannelData(0);
  const out = new Float32Array(len);
  const inv = 1 / chCount;
  for (let c = 0; c < chCount; c++) {
    const ch = audioBuffer.getChannelData(c);
    for (let i = 0; i < len; i++) {
      out[i] += ch[i] * inv;
    }
  }
  return out;
}

function computePeaks(mono, bins) {
  const step = Math.max(1, Math.floor(mono.length / bins));
  const peaks = new Float32Array(bins);
  let maxPeak = 0.001;
  for (let b = 0; b < bins; b++) {
    const start = b * step;
    const end = Math.min(mono.length, start + step);
    let maxVal = 0;
    for (let i = start; i < end; i += 2) {
      const a = Math.abs(mono[i]);
      if (a > maxVal) maxVal = a;
    }
    peaks[b] = maxVal;
    if (maxVal > maxPeak) maxPeak = maxVal;
  }
  const norm = 1 / maxPeak;
  for (let b = 0; b < bins; b++) peaks[b] *= norm;
  return Array.from(peaks);
}

/**
 * Estimates BPM via onset energy envelope + autocorrelation in [75, 175] BPM.
 */
function estimateBPM(mono, sampleRate) {
  const hop = Math.floor(sampleRate * 0.01); // 10ms frames (100 fps)
  const frameRate = sampleRate / hop;
  const numFrames = Math.floor(mono.length / hop);
  if (numFrames < 400) return 128;

  // Analyze up to middle 90 seconds for speed & accuracy
  const maxFrames = Math.min(numFrames, 9000);
  const startFrame = Math.floor((numFrames - maxFrames) / 2);

  const energy = new Float32Array(maxFrames);
  for (let f = 0; f < maxFrames; f++) {
    const s = (startFrame + f) * hop;
    let sum = 0;
    for (let i = 0; i < hop; i += 2) {
      const v = mono[s + i];
      sum += v * v;
    }
    energy[f] = Math.sqrt(sum / (hop / 2));
  }

  // Positive first-order difference (onset flux)
  const flux = new Float32Array(maxFrames);
  for (let f = 1; f < maxFrames; f++) {
    const diff = energy[f] - energy[f - 1];
    flux[f] = diff > 0 ? diff : 0;
  }

  const minLag = Math.floor((60 / 175) * frameRate);
  const maxLag = Math.ceil((60 / 75) * frameRate);

  let bestLag = Math.round((60 / 128) * frameRate);
  let bestScore = -1;

  for (let lag = minLag; lag <= maxLag; lag++) {
    let score = 0;
    for (let f = 0; f < maxFrames - lag; f++) {
      score += flux[f] * flux[f + lag];
    }
    // Slight preference for typical club/stage tempos (115-150 BPM)
    const candBpm = (60 * frameRate) / lag;
    const weight = candBpm >= 105 && candBpm <= 155 ? 1.08 : 1.0;
    if (score * weight > bestScore) {
      bestScore = score * weight;
      bestLag = lag;
    }
  }

  let bpm = Math.round((60 * frameRate) / bestLag);
  while (bpm < 80) bpm *= 2;
  while (bpm > 175) bpm = Math.round(bpm / 2);
  return bpm;
}

/**
 * Detects structural song sections using RMS energy contrast over 0.5s windows,
 * snapped to musical 4-bar / 8-bar boundaries based on BPM.
 */
function detectSections(mono, sampleRate, duration, bpm) {
  if (duration < 12) {
    return [
      { id: 'sec_0', name: 'Full Track', start: 0, end: duration, color: '#38bdf8' },
    ];
  }

  const winSec = 0.5;
  const winSamples = Math.floor(sampleRate * winSec);
  const winCount = Math.floor(mono.length / winSamples);
  const rms = new Float32Array(winCount);
  let maxRms = 0.0001;

  for (let w = 0; w < winCount; w++) {
    const s = w * winSamples;
    let sum = 0;
    for (let i = 0; i < winSamples; i += 4) {
      const v = mono[s + i];
      sum += v * v;
    }
    rms[w] = Math.sqrt(sum / (winSamples / 4));
    if (rms[w] > maxRms) maxRms = rms[w];
  }
  for (let w = 0; w < winCount; w++) rms[w] /= maxRms;

  // Smooth RMS with 3-second moving average
  const smooth = new Float32Array(winCount);
  const rad = 3;
  for (let w = 0; w < winCount; w++) {
    let acc = 0;
    let cnt = 0;
    for (let k = Math.max(0, w - rad); k <= Math.min(winCount - 1, w + rad); k++) {
      acc += rms[k];
      cnt++;
    }
    smooth[w] = acc / cnt;
  }

  // Novelty curve: difference between 6s lookback and 6s lookahead mean energy
  const look = 12; // 6 seconds
  const novelty = new Float32Array(winCount);
  for (let w = look; w < winCount - look; w++) {
    let before = 0;
    let after = 0;
    for (let k = 1; k <= look; k++) {
      before += smooth[w - k];
      after += smooth[w + k];
    }
    novelty[w] = Math.abs(after - before) / look;
  }

  // Pick peaks spaced at least 10 seconds apart
  const minGapWins = Math.max(16, Math.round(10 / winSec));
  const candidates = [];
  for (let w = look + 2; w < winCount - look - 2; w++) {
    if (
      novelty[w] > 0.08 &&
      novelty[w] >= novelty[w - 1] &&
      novelty[w] >= novelty[w + 1] &&
      novelty[w] >= novelty[w - 2] &&
      novelty[w] >= novelty[w + 2]
    ) {
      candidates.push({ w, score: novelty[w] });
    }
  }
  candidates.sort((a, b) => b.score - a.score);

  const chosenWins = [];
  const targetMaxBoundaries = Math.max(3, Math.min(9, Math.floor(duration / 24)));
  for (const c of candidates) {
    if (chosenWins.length >= targetMaxBoundaries) break;
    if (chosenWins.every((cw) => Math.abs(cw - c.w) >= minGapWins)) {
      chosenWins.push(c.w);
    }
  }
  chosenWins.sort((a, b) => a - b);

  // Snap boundaries to nearest 4-bar phrase boundary for musicality
  const barSec = (60 / bpm) * 4;
  const phraseSec = barSec * 4;
  const boundaries = [0];
  for (const w of chosenWins) {
    const rawSec = w * winSec;
    const snapped = Math.round(rawSec / phraseSec) * phraseSec;
    const clamped = Math.max(barSec * 2, Math.min(duration - barSec * 2, snapped || rawSec));
    if (clamped - boundaries[boundaries.length - 1] >= 6) {
      boundaries.push(Number(clamped.toFixed(2)));
    }
  }
  // Fallback if song was flat energy
  if (boundaries.length <= 2 && duration >= 30) {
    boundaries.length = 0;
    const parts = Math.min(6, Math.max(3, Math.round(duration / 32)));
    for (let i = 0; i < parts; i++) {
      boundaries.push(Number(((duration * i) / parts).toFixed(2)));
    }
  }
  boundaries.push(Number(duration.toFixed(2)));

  // Compute average energy per section to classify intelligently
  const segEnergies = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    const w0 = Math.floor(boundaries[i] / winSec);
    const w1 = Math.min(winCount, Math.ceil(boundaries[i + 1] / winSec));
    let sum = 0;
    let cnt = 0;
    for (let w = w0; w < w1; w++) {
      sum += smooth[w];
      cnt++;
    }
    segEnergies.push(cnt > 0 ? sum / cnt : 0.5);
  }

  const avgEnergy = segEnergies.reduce((a, b) => a + b, 0) / segEnergies.length;
  let dropCount = 0;
  let verseCount = 0;

  return segEnergies.map((energy, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === segEnergies.length - 1;
    const nextEnergy = idx + 1 < segEnergies.length ? segEnergies[idx + 1] : energy;

    let name = 'Verse';
    if (isFirst && energy < avgEnergy * 1.05) {
      name = 'Intro';
    } else if (isLast && energy < avgEnergy * 1.05) {
      name = 'Outro';
    } else if (energy >= avgEnergy * 1.12) {
      dropCount++;
      name = dropCount === 1 ? 'Drop 1' : `Drop ${dropCount}`;
    } else if (nextEnergy >= avgEnergy * 1.12 && energy < nextEnergy * 0.92) {
      name = 'Build';
    } else if (energy < avgEnergy * 0.78) {
      name = 'Breakdown';
    } else {
      verseCount++;
      name = verseCount === 1 ? 'Verse 1' : `Verse ${verseCount}`;
    }

    return {
      id: `sec_${idx}_${Date.now()}`,
      name,
      start: boundaries[idx],
      end: boundaries[idx + 1],
      color: getSectionColor(name),
      energy: Number(energy.toFixed(2)),
    };
  });
}
