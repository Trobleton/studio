// Audio Decoder, Waveform Peak Extractor, BPM Estimator & Metal-Aware Song Section Auto-Detector

import type { SongSection } from '../types/kohada';
import type { SongAnalysis, analyzeSamples } from './songAnalysis';

export interface SectionTypeMeta {
  id: string;
  label: string;
  short: string;
  color: string;
  defaultRow: number;
  energy: number;
  feel: string;
  transition: string;
  masterPct: number;
}

export interface TransientMarker {
  time: number;
  kind: 'breakdown' | 'drop';
  strength: number;
}

export interface AudioAnalysisResult {
  audioBuffer: AudioBuffer;
  duration: number;
  sampleRate: number;
  peaks: number[];
  bpm: number;
  sections: SongSection[];
  transients: TransientMarker[];
  music: SongAnalysis;
}

export const SECTION_TYPES: SectionTypeMeta[] = [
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

export function getSectionTypeMeta(roleOrLabel: string | null | undefined): SectionTypeMeta {
  const lower = String(roleOrLabel || '').toLowerCase().trim();
  const byId = (id: string): SectionTypeMeta =>
    SECTION_TYPES.find((s) => s.id === id) || SECTION_TYPES[2];
  if (!lower) return SECTION_TYPES[2]; // heavy-verse fallback

  // Direct id match first
  const direct = SECTION_TYPES.find((s) => s.id === lower);
  if (direct) return direct;

  // Metal-specific keyword heuristics (order matters!)
  if (lower.includes('mega') && lower.includes('break')) return byId('mega-breakdown');
  if (lower.includes('slam') && lower.includes('break')) return byId('mega-breakdown');
  if (lower.includes('break') || lower.includes('chug') || lower.includes('blegh')) {
    return byId('breakdown');
  }
  if (lower.includes('pre-chorus') || lower.includes('pre chorus') || lower.includes('build') || lower.includes('riser')) {
    return byId('pre-chorus');
  }
  if (lower.includes('stomp') || lower.includes('hit') || lower.includes('slam')) {
    return byId('hits');
  }
  if (lower.includes('chorus') || lower.includes('drop') || lower.includes('climax')) {
    return byId('chorus');
  }
  if (lower.includes('solo') || lower.includes('lead') || lower.includes('shred')) {
    return byId('solo');
  }
  if (lower.includes('riff') || lower.includes('groove') || lower.includes('mosh')) {
    return byId('riff');
  }
  if (lower.includes('bridge') || lower.includes('reprise') || lower.includes('interlude') || lower.includes('quiet') || lower.includes('atmospheric')) {
    if (lower.includes('intro')) return byId('intro');
    if (lower.includes('outro')) return byId('outro');
    return byId('bridge');
  }
  if (lower.includes('outro') || lower.includes('fade') || lower.includes('ending')) {
    return byId('outro');
  }
  if (lower.includes('intro')) {
    return byId('intro');
  }
  if (lower.includes('verse')) {
    if (lower.includes('clean') || lower.includes('soft') || lower.includes('angelic') || lower.includes('swell') || lower.includes('acoustic')) {
      return byId('clean-verse');
    }
    return byId('heavy-verse');
  }
  return byId('heavy-verse');
}

export function getSectionColor(label: string | null | undefined): string {
  return getSectionTypeMeta(label)?.color || '#6366f1';
}

export function enrichSectionMetadata(sec: Partial<SongSection> & { id: string; name: string; start: number; end: number }): SongSection {
  const meta = getSectionTypeMeta(sec.role || sec.name);
  return {
    ...sec,
    role: sec.role || meta.id,
    color: sec.color || meta.color,
    energy: Number.isFinite(Number(sec.energy))
      ? Math.max(1, Math.min(5, Math.round(Number(sec.energy) >= 1 ? Number(sec.energy) : meta.energy)))
      : meta.energy,
    feel: sec.feel || meta.feel,
    transition: sec.transition || meta.transition,
    masterPct: Number.isFinite(Number(sec.masterPct)) ? Number(sec.masterPct) : meta.masterPct,
    colorIndex: typeof sec.colorIndex === 'number' && Number.isInteger(sec.colorIndex) ? sec.colorIndex : null,
    notes: sec.notes || '',
  };
}

/**
 * Decodes an ArrayBuffer into an AudioBuffer and extracts waveform peaks,
 * estimated BPM, and auto-detected musical sections.
 */
export async function analyzeAudioBuffer(arrayBuffer: ArrayBuffer, peakCount = 1800): Promise<AudioAnalysisResult> {
  const AudioCtx = window.AudioContext || window.webkitAudioContext!;
  // Keep analysis independent of the currently selected output device.
  // Playback has its own context and resamples the buffer as needed.
  const ctx = new AudioCtx({ sampleRate: 44100 });
  try {
    // Copy buffer because decodeAudioData detaches it
    const copy = arrayBuffer.slice(0);
    const audioBuffer = await ctx.decodeAudioData(copy);
    const mono = await mixToMono(audioBuffer);
    const sampleRate = audioBuffer.sampleRate;
    const worker = new Worker(new URL('./audioAnalysis.worker.ts', import.meta.url), { type: 'module' });
    try {
      const result = await new Promise<ReturnType<typeof analyzeSamples>>((resolve, reject) => {
        worker.onmessage = ({ data }) => resolve(data);
        worker.onerror = (err) => reject(new Error(err.message || 'Audio analysis worker failed'));
        worker.postMessage({ mono, sampleRate, peakCount }, [mono.buffer]);
      });
      return { ...result, audioBuffer, sampleRate, sections: result.sections.map(enrichSectionMetadata) };
    } finally {
      worker.terminate();
    }
  } finally {
    await ctx.close();
  }
}

// Transfer only the mix, never AudioBuffer's playback storage. Yield between
// chunks on long files so even the copy doesn't take a full frame.
async function mixToMono(audioBuffer: AudioBuffer) {
  const out = new Float32Array(audioBuffer.length);
  const channels = Array.from({ length: audioBuffer.numberOfChannels }, (_, i) => audioBuffer.getChannelData(i));
  let lastYield = performance.now();
  for (let start = 0; start < out.length; start += 131072) {
    const end = Math.min(out.length, start + 131072);
    for (const ch of channels) {
      for (let i = start; i < end; i++) out[i] += ch[i] / channels.length;
    }
    if (performance.now() - lastYield >= 8) {
      await new Promise(resolve => setTimeout(resolve, 0));
      lastYield = performance.now();
    }
  }
  return out;
}
