// Renderer-only audio decoding for show bundle export.
// Decodes through an OfflineAudioContext at 48000 Hz so output is independent
// of the PC's audio output device rate while using the exact same Chromium
// BaseAudioContext.decodeAudioData pipeline as Studio's timeline (audioAnalyzer.ts).
import { encodePcm16StereoWav, WAV_SAMPLE_RATE, type EncodedWav } from './wav';

export interface DecodeWavOptions {
  onProgress?: (fraction: number) => void;
  signal?: AbortSignal;
}

/**
 * Decodes raw encoded audio bytes (MP3/WAV/FLAC/OGG/M4A/AAC) to a 48 kHz,
 * 16-bit PCM stereo WAV. Mono sources are duplicated to both channels.
 * Multi-channel (>2) sources are downmixed to stereo via OfflineAudioContext.
 */
export async function decodeAudioToWav48k(
  rawAudioBytes: ArrayBuffer,
  options: DecodeWavOptions = {}
): Promise<EncodedWav> {
  if (options.signal?.aborted) {
    throw new DOMException('Export cancelled', 'AbortError');
  }

  const OfflineCtx = window.OfflineAudioContext;
  if (!OfflineCtx) {
    throw new Error('OfflineAudioContext is not available in this environment');
  }

  // Copy because decodeAudioData detaches the passed ArrayBuffer.
  const decodeCopy = rawAudioBytes.slice(0);
  const decodeCtx = new OfflineCtx(2, 1, WAV_SAMPLE_RATE);
  let decoded = await decodeCtx.decodeAudioData(decodeCopy);

  if (options.signal?.aborted) {
    throw new DOMException('Export cancelled', 'AbortError');
  }

  // Chromium's OfflineAudioContext.decodeAudioData resamples directly to 48000 Hz.
  // If a runtime leaves it at another rate or the file has >2 channels, render
  // through an OfflineAudioContext at 48000 Hz stereo so output always matches spec.
  if (decoded.sampleRate !== WAV_SAMPLE_RATE || decoded.numberOfChannels > 2) {
    const targetFrames = Math.max(1, Math.round(decoded.duration * WAV_SAMPLE_RATE));
    const renderCtx = new OfflineCtx(2, targetFrames, WAV_SAMPLE_RATE);
    const src = renderCtx.createBufferSource();
    src.buffer = decoded;
    src.connect(renderCtx.destination);
    src.start(0);
    decoded = await renderCtx.startRendering();
  }

  if (options.signal?.aborted) {
    throw new DOMException('Export cancelled', 'AbortError');
  }

  const left = decoded.getChannelData(0);
  const right = decoded.numberOfChannels >= 2 ? decoded.getChannelData(1) : null;
  return encodePcm16StereoWav(left, right, {
    sampleRate: WAV_SAMPLE_RATE,
    onProgress: options.onProgress,
    signal: options.signal,
  });
}
