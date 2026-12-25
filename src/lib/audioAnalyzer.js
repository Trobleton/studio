// Audio Decoder, Waveform Peak Extractor, BPM Estimator & Metal-Aware Song Section Auto-Detector

export const SECTION_TYPES = [
  { id: 'intro', label: 'Intro', short: 'Intro', color: '#38bdf8', defaultRow: 0, energy: 1, feel: 'half', transition: 'slow', masterPct: 65 },
  { id: 'clean-verse', label: 'Clean Verse', short: 'Clean', color: '#93c5fd', defaultRow: 0, energy: 2, feel: 'normal', transition: 'smooth', masterPct: 78 },
  { id: 'heavy-verse', label: 'Heavy Verse', short: 'Heavy V', color: '#818cf8', defaultRow: 3, energy: 3, feel: 'normal', transition: 'fast', masterPct: 90 },
  { id: 'riff', label: 'Main Riff', short: 'Riff', color: '#f97316', defaultRow: 3, energy: 4, feel: 'double', transition: 'snap', masterPct: 95 },
  { id: 'pre-chorus', label: 'Pre-Chorus', short: 'Build', color: '#f59e0b', defaultRow: 1, energy: 3, feel: 'normal', transition: 'fast', masterPct: 92 },
  { id: 'chorus', label: 'Chorus', short: 'Chorus', color: '#ec4899', defaultRow: 2, energy: 4, feel: 'normal', transition: 'snap', masterPct: 100 },
  { id: 'breakdown', label: 'Breakdown', short: 'Break', color: '#ef4444', defaultRow: 2, energy: 5, feel: 'half', transition: 'snap', masterPct: 100 },
  { id: 'mega-breakdown', label: 'Mega Break', short: 'Mega Brk', color: '#b91c1c', defaultRow: 2, energy: 5, feel: 'half', transition: 'blackout-snap', masterPct: 100 },
  { id: 'solo', label: 'Solo', short: 'Solo', color: '#a855f7', defaultRow: 3, energy: 4, feel: 'double', transition: 'fast', masterPct: 95 },
  { id: 'bridge', label: 'Quiet Bridge', short: 'Bridge', color: '#14b8a6', defaultRow: 0, energy: 1, feel: 'half', transition: 'smooth', masterPct: 65 },
  { id: 'hits', label: 'Stomp Hits', short: 'Hits', color: '#fb923c', defaultRow: 2, energy: 4, feel: 'normal', transition: 'snap', masterPct: 100 },
  { id: 'outro', label: 'Outro', short: 'Outro', color: '#64748b', defaultRow: 0, energy: 1, feel: 'half', transition: 'slow', masterPct: 55 },
];

export function getSectionTypeMeta(roleOrLabel) {
  const lower = String(roleOrLabel || '').toLowerCase().trim();
  if (!lower) return SECTION_TYPES[2]; // heavy-verse fallback

  // Direct id match first
  const direct = SECTION_TYPES.find((s) => s.id === lower);
  if (direct) return direct;

  // Metal-specific keyword heuristics (order matters!)
  if (lower.includes('mega') && lower.includes('break')) return SECTION_TYPES.find((s) => s.id === 'mega-breakdown');
  if (lower.includes('slam') && lower.includes('break')) return SECTION_TYPES.find((s) => s.id === 'mega-breakdown');
  if (lower.includes('break') || lower.includes('chug') || lower.includes('blegh')) {
    return SECTION_TYPES.find((s) => s.id === 'breakdown');
  }
  if (lower.includes('pre-chorus') || lower.includes('pre chorus') || lower.includes('build') || lower.includes('riser')) {
    return SECTION_TYPES.find((s) => s.id === 'pre-chorus');
  }
  if (lower.includes('stomp') || lower.includes('hit') || lower.includes('slam')) {
    return SECTION_TYPES.find((s) => s.id === 'hits');
  }
  if (lower.includes('chorus') || lower.includes('drop') || lower.includes('climax')) {
    return SECTION_TYPES.find((s) => s.id === 'chorus');
  }
  if (lower.includes('solo') || lower.includes('lead') || lower.includes('shred')) {
    return SECTION_TYPES.find((s) => s.id === 'solo');
  }
  if (lower.includes('riff') || lower.includes('groove') || lower.includes('mosh')) {
    return SECTION_TYPES.find((s) => s.id === 'riff');
  }
  if (lower.includes('bridge') || lower.includes('reprise') || lower.includes('interlude') || lower.includes('quiet') || lower.includes('atmospheric')) {
    if (lower.includes('intro')) return SECTION_TYPES.find((s) => s.id === 'intro');
    if (lower.includes('outro')) return SECTION_TYPES.find((s) => s.id === 'outro');
    return SECTION_TYPES.find((s) => s.id === 'bridge');
  }
  if (lower.includes('outro') || lower.includes('fade') || lower.includes('ending')) {
    return SECTION_TYPES.find((s) => s.id === 'outro');
  }
  if (lower.includes('intro')) {
    return SECTION_TYPES.find((s) => s.id === 'intro');
  }
  if (lower.includes('verse')) {
    if (lower.includes('clean') || lower.includes('soft') || lower.includes('angelic') || lower.includes('swell') || lower.includes('acoustic')) {
      return SECTION_TYPES.find((s) => s.id === 'clean-verse');
    }
    return SECTION_TYPES.find((s) => s.id === 'heavy-verse');
  }
  return SECTION_TYPES.find((s) => s.id === 'heavy-verse');
}

export function getSectionColor(label) {
  return getSectionTypeMeta(label)?.color || '#6366f1';
}

export function enrichSectionMetadata(sec) {
  const meta = getSectionTypeMeta(sec.role || sec.name);
  return {
    ...sec,
    role: sec.role || meta.id,
    color: sec.color || meta.color,
    energy: Number.isFinite(Number(sec.energy))
      ? Math.max(1, Math.min(5, Math.round(Number(sec.energy) > 1 ? Number(sec.energy) : meta.energy)))
      : meta.energy,
    feel: sec.feel || meta.feel,
    transition: sec.transition || meta.transition,
    masterPct: Number.isFinite(Number(sec.masterPct)) ? Number(sec.masterPct) : meta.masterPct,
    colorIndex: Number.isInteger(sec.colorIndex) ? sec.colorIndex : null,
    notes: sec.notes || '',
  };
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
    const transients = detectTransientsAndBreakdowns(mono, sampleRate, duration);

    return {
      audioBuffer,
      duration,
      sampleRate,
      peaks,
      bpm,
      sections,
      transients,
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
  const zcr = new Float32Array(winCount); // High-frequency / guitar distortion density proxy
  let maxRms = 0.0001;
  let maxZcr = 0.0001;

  for (let w = 0; w < winCount; w++) {
    const s = w * winSamples;
    let sum = 0;
    let crossings = 0;
    let prev = mono[s] || 0;
    for (let i = 0; i < winSamples; i += 4) {
      const v = mono[s + i];
      sum += v * v;
      if ((v >= 0 && prev < 0) || (v < 0 && prev >= 0)) crossings++;
      prev = v;
    }
    rms[w] = Math.sqrt(sum / (winSamples / 4));
    zcr[w] = crossings / (winSamples / 4);
    if (rms[w] > maxRms) maxRms = rms[w];
    if (zcr[w] > maxZcr) maxZcr = zcr[w];
  }
  for (let w = 0; w < winCount; w++) {
    rms[w] /= maxRms;
    zcr[w] /= maxZcr;
  }

  // Smooth RMS & ZCR with 3-second moving average
  const smooth = new Float32Array(winCount);
  const smoothZcr = new Float32Array(winCount);
  const rad = 3;
  for (let w = 0; w < winCount; w++) {
    let acc = 0;
    let accZ = 0;
    let cnt = 0;
    for (let k = Math.max(0, w - rad); k <= Math.min(winCount - 1, w + rad); k++) {
      acc += rms[k];
      accZ += zcr[k];
      cnt++;
    }
    smooth[w] = acc / cnt;
    smoothZcr[w] = accZ / cnt;
  }

  // Combined novelty curve: RMS contrast + spectral texture contrast (essential for compressed metal mixes!)
  const look = 12; // 6 seconds
  const novelty = new Float32Array(winCount);
  for (let w = look; w < winCount - look; w++) {
    let beforeE = 0;
    let afterE = 0;
    let beforeZ = 0;
    let afterZ = 0;
    for (let k = 1; k <= look; k++) {
      beforeE += smooth[w - k];
      afterE += smooth[w + k];
      beforeZ += smoothZcr[w - k];
      afterZ += smoothZcr[w + k];
    }
    const dE = Math.abs(afterE - beforeE) / look;
    const dZ = Math.abs(afterZ - beforeZ) / look;
    novelty[w] = dE * 0.72 + dZ * 0.28;
  }

  // Pick peaks spaced at least 10 seconds apart
  const minGapWins = Math.max(16, Math.round(10 / winSec));
  const candidates = [];
  for (let w = look + 2; w < winCount - look - 2; w++) {
    if (
      novelty[w] > 0.075 &&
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
  const targetMaxBoundaries = Math.max(4, Math.min(11, Math.floor(duration / 20)));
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
    const parts = Math.min(7, Math.max(4, Math.round(duration / 28)));
    for (let i = 0; i < parts; i++) {
      boundaries.push(Number(((duration * i) / parts).toFixed(2)));
    }
  }
  boundaries.push(Number(duration.toFixed(2)));

  // Compute average energy & spectral density per section to classify with metal song structure
  const segStats = [];
  for (let i = 0; i < boundaries.length - 1; i++) {
    const w0 = Math.floor(boundaries[i] / winSec);
    const w1 = Math.min(winCount, Math.ceil(boundaries[i + 1] / winSec));
    let sumE = 0;
    let sumZ = 0;
    let cnt = 0;
    for (let w = w0; w < w1; w++) {
      sumE += smooth[w];
      sumZ += smoothZcr[w];
      cnt++;
    }
    segStats.push({
      energy: cnt > 0 ? sumE / cnt : 0.5,
      zcr: cnt > 0 ? sumZ / cnt : 0.5,
    });
  }

  const avgEnergy = segStats.reduce((a, b) => a + b.energy, 0) / segStats.length;
  const avgZcr = segStats.reduce((a, b) => a + b.zcr, 0) / segStats.length;
  let chorusCount = 0;
  let verseCount = 0;
  let breakdownCount = 0;

  return segStats.map(({ energy, zcr: segZcr }, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === segStats.length - 1;
    const posRatio = idx / Math.max(1, segStats.length - 1);
    const nextEnergy = idx + 1 < segStats.length ? segStats[idx + 1].energy : energy;

    let role = 'heavy-verse';
    let name = 'Heavy Verse';

    if (isFirst && energy < avgEnergy * 1.05) {
      role = 'intro';
      name = 'Intro';
    } else if (isLast && energy < avgEnergy * 1.02) {
      role = 'outro';
      name = 'Outro';
    } else if (posRatio >= 0.58 && energy >= avgEnergy * 1.1 && breakdownCount === 0 && chorusCount >= 1) {
      breakdownCount++;
      role = 'breakdown';
      name = 'Breakdown';
    } else if (energy >= avgEnergy * 1.1) {
      chorusCount++;
      role = 'chorus';
      name = chorusCount === 1 ? 'Chorus 1' : `Chorus ${chorusCount}`;
    } else if (nextEnergy >= avgEnergy * 1.1 && energy < nextEnergy * 0.93) {
      role = 'pre-chorus';
      name = 'Pre-Chorus';
    } else if (energy < avgEnergy * 0.76 && posRatio > 0.45) {
      role = 'bridge';
      name = 'Quiet Bridge';
    } else if (energy < avgEnergy * 0.92 && segZcr < avgZcr * 0.95) {
      verseCount++;
      role = 'clean-verse';
      name = `Clean Verse ${verseCount}`;
    } else {
      verseCount++;
      role = 'heavy-verse';
      name = `Heavy Verse ${verseCount}`;
    }

    const meta = getSectionTypeMeta(role);
    return enrichSectionMetadata({
      id: `sec_${idx}_${Date.now()}`,
      name,
      role,
      start: boundaries[idx],
      end: boundaries[idx + 1],
      color: meta.color,
      energy: meta.energy,
      feel: meta.feel,
      transition: meta.transition,
      masterPct: meta.masterPct,
    });
  });
}

/**
 * Detects sharp breakdowns (sudden energy drops) and impact drops/hits
 * on a fine 50ms grid so operators can snap cues directly to musical impacts.
 */
function detectTransientsAndBreakdowns(mono, sampleRate, duration) {
  if (duration < 4) return [];
  const winSec = 0.05; // 50ms resolution
  const winSamples = Math.max(1, Math.floor(sampleRate * winSec));
  const winCount = Math.floor(mono.length / winSamples);
  if (winCount < 40) return [];

  const rms = new Float32Array(winCount);
  let maxRms = 0.0001;
  for (let w = 0; w < winCount; w++) {
    const s = w * winSamples;
    let sum = 0;
    for (let i = 0; i < winSamples; i += 2) {
      const v = mono[s + i];
      sum += v * v;
    }
    rms[w] = Math.sqrt(sum / Math.max(1, winSamples / 2));
    if (rms[w] > maxRms) maxRms = rms[w];
  }
  for (let w = 0; w < winCount; w++) rms[w] /= maxRms;

  const markers = [];

  // 1) Sharp Breakdowns: high energy over prior 0.8s dropping sharply over next 0.8s
  const look = 16; // 0.8s
  const breakdownCandidates = [];
  for (let w = look; w < winCount - look; w++) {
    let before = 0;
    let after = 0;
    for (let k = 1; k <= look; k++) {
      before += rms[w - k];
      after += rms[w + k];
    }
    before /= look;
    after /= look;
    const drop = before - after;
    if (before > 0.35 && after < before * 0.58 && drop > 0.22) {
      breakdownCandidates.push({ w, score: drop });
    }
  }
  breakdownCandidates.sort((a, b) => b.score - a.score);
  const chosenBreakdowns = [];
  for (const c of breakdownCandidates) {
    if (chosenBreakdowns.length >= 16) break;
    if (chosenBreakdowns.every((cw) => Math.abs(cw.w - c.w) >= 40)) {
      chosenBreakdowns.push(c);
      markers.push({
        time: Number((c.w * winSec).toFixed(2)),
        kind: 'breakdown',
        strength: Number(Math.min(1, c.score * 2).toFixed(2)),
      });
    }
  }

  // 2) Sharp Drops / Impact Hits: low-to-high jump over 0.4s
  const hitLook = 8; // 0.4s
  const dropCandidates = [];
  for (let w = hitLook; w < winCount - hitLook; w++) {
    let before = 0;
    let after = 0;
    for (let k = 1; k <= hitLook; k++) {
      before += rms[w - k];
      after += rms[w + k];
    }
    before /= hitLook;
    after /= hitLook;
    const rise = after - before;
    if (after > 0.48 && rise > 0.24) {
      dropCandidates.push({ w, score: rise });
    }
  }
  dropCandidates.sort((a, b) => b.score - a.score);
  const chosenDrops = [];
  for (const c of dropCandidates) {
    if (chosenDrops.length >= 24) break;
    if (chosenDrops.every((cw) => Math.abs(cw.w - c.w) >= 24)) {
      chosenDrops.push(c);
      markers.push({
        time: Number((c.w * winSec).toFixed(2)),
        kind: 'drop',
        strength: Number(Math.min(1, c.score * 2).toFixed(2)),
      });
    }
  }

  markers.sort((a, b) => a.time - b.time);
  return markers;
}
