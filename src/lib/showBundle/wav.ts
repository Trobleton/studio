// Pure 48 kHz, 16-bit PCM stereo WAV writer + SHA-256 helper.
// No DOM, Electron, or Node-only imports; runs in both renderer and Node 24 tests.

export const WAV_SAMPLE_RATE = 48000;
export const WAV_CHANNELS = 2;
export const WAV_BITS_PER_SAMPLE = 16;
export const WAV_BLOCK_ALIGN = WAV_CHANNELS * (WAV_BITS_PER_SAMPLE / 8); // 4 bytes per stereo frame
export const WAV_BYTES_PER_SECOND = WAV_SAMPLE_RATE * WAV_BLOCK_ALIGN; // 192000 B/s
export const WAV_HEADER_BYTES = 44;

export interface EncodedWav {
  wavBytes: Uint8Array;
  sampleCount: number;
  sampleRate: number;
  channels: 2;
  dataByteLength: number;
  sha256: string;
}

export interface EncodeWavOptions {
  sampleRate?: number;
  /** Called periodically with 0..1 progress while encoding PCM frames. */
  onProgress?: (fraction: number) => void;
  /** Aborts chunked encoding promptly when cancelled. */
  signal?: AbortSignal;
}

/** Estimated on-disk byte size of a 48 kHz 16-bit stereo WAV for `durationSec`. */
export function estimateWavBytes(durationSec: number): number {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return WAV_HEADER_BYTES;
  return WAV_HEADER_BYTES + Math.ceil(durationSec * WAV_SAMPLE_RATE) * WAV_BLOCK_ALIGN;
}

/** Plain rounding with clipping to signed 16-bit PCM (no dither). */
export function floatToPcm16(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  const clamped = sample < -1 ? -1 : sample > 1 ? 1 : sample;
  const scaled = clamped < 0 ? clamped * 32768 : clamped * 32767;
  const rounded = Math.round(scaled);
  return rounded < -32768 ? -32768 : rounded > 32767 ? 32767 : rounded;
}

function writeWavHeader(
  view: DataView,
  sampleRate: number,
  channels: number,
  dataByteLength: number
): void {
  const blockAlign = channels * 2;
  const byteRate = sampleRate * blockAlign;
  // "RIFF"
  view.setUint8(0, 0x52);
  view.setUint8(1, 0x49);
  view.setUint8(2, 0x46);
  view.setUint8(3, 0x46);
  view.setUint32(4, 36 + dataByteLength, true);
  // "WAVEfmt "
  view.setUint8(8, 0x57);
  view.setUint8(9, 0x41);
  view.setUint8(10, 0x56);
  view.setUint8(11, 0x45);
  view.setUint8(12, 0x66);
  view.setUint8(13, 0x6d);
  view.setUint8(14, 0x74);
  view.setUint8(15, 0x20);
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // format = 1 (PCM)
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, WAV_BITS_PER_SAMPLE, true);
  // "data"
  view.setUint8(36, 0x64);
  view.setUint8(37, 0x61);
  view.setUint8(38, 0x74);
  view.setUint8(39, 0x61);
  view.setUint32(40, dataByteLength, true);
}

/** Lowercase hex SHA-256 of arbitrary binary bytes via WebCrypto SubtleCrypto. */
export async function sha256BytesHex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('WebCrypto subtle.digest is not available in this environment');
  }
  const view =
    bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
      ? (bytes.buffer as ArrayBuffer)
      : bytes.slice().buffer;
  const digest = await subtle.digest('SHA-256', view);
  const out = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < out.length; i++) {
    hex += out[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Encodes stereo (or mono, duplicated to both channels) float samples into a
 * RIFF/WAVE PCM16 little-endian buffer, yielding periodically so multi-minute
 * tracks keep the UI responsive, then hashes the complete WAV bytes.
 */
export async function encodePcm16StereoWav(
  left: Float32Array,
  right?: Float32Array | null,
  options: EncodeWavOptions = {}
): Promise<EncodedWav> {
  const sampleRate = options.sampleRate ?? WAV_SAMPLE_RATE;
  const sampleCount = left.length;
  if (sampleCount <= 0) {
    throw new Error('Decoded audio has zero samples');
  }
  const rightCh = right ?? left;
  if (rightCh.length !== sampleCount) {
    throw new Error(`Channel length mismatch: left=${sampleCount}, right=${rightCh.length}`);
  }
  const dataByteLength = sampleCount * WAV_BLOCK_ALIGN;
  if (dataByteLength + WAV_HEADER_BYTES > 0xffffffff) {
    throw new Error('WAV file exceeds 4 GiB RIFF size limit');
  }

  const buffer = new ArrayBuffer(WAV_HEADER_BYTES + dataByteLength);
  const view = new DataView(buffer);
  writeWavHeader(view, sampleRate, WAV_CHANNELS, dataByteLength);

  const CHUNK_FRAMES = 131072;
  let lastYield = typeof performance !== 'undefined' ? performance.now() : Date.now();

  for (let start = 0; start < sampleCount; start += CHUNK_FRAMES) {
    if (options.signal?.aborted) {
      throw new DOMException('Export cancelled', 'AbortError');
    }
    const end = Math.min(sampleCount, start + CHUNK_FRAMES);
    let offset = WAV_HEADER_BYTES + start * WAV_BLOCK_ALIGN;
    for (let i = start; i < end; i++) {
      view.setInt16(offset, floatToPcm16(left[i]), true);
      view.setInt16(offset + 2, floatToPcm16(rightCh[i]), true);
      offset += 4;
    }
    options.onProgress?.(end / sampleCount);
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (end < sampleCount && now - lastYield >= 12) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      lastYield = typeof performance !== 'undefined' ? performance.now() : Date.now();
    }
  }

  if (options.signal?.aborted) {
    throw new DOMException('Export cancelled', 'AbortError');
  }

  const wavBytes = new Uint8Array(buffer);
  const sha256 = await sha256BytesHex(wavBytes);
  return {
    wavBytes,
    sampleCount,
    sampleRate,
    channels: WAV_CHANNELS,
    dataByteLength,
    sha256,
  };
}
