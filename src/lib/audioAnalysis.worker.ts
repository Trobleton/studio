import { analyzeSamples } from './songAnalysis';

self.onmessage = ({ data }: MessageEvent<{ mono: Float32Array; sampleRate: number; peakCount: number }>) => {
  const { mono, sampleRate, peakCount } = data;
  self.postMessage(analyzeSamples(mono, sampleRate, peakCount));
};
