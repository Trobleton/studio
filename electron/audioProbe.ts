// Real sample rate / channel count of an audio file, read from the file itself
// (never from a Web Audio context, which resamples to its own rate).
//
// ffprobe from the app's managed tools folder is used when present. Otherwise a
// header parse covers WAV, MP3, FLAC, Ogg Vorbis and Ogg Opus. Anything else
// (M4A/AAC, WebM, ...) reports null rather than a guess.
import fs from 'node:fs';
import { execFile } from 'node:child_process';

export interface AudioFormatInfo {
  sampleRate: number | null;
  channels: number | null;
}

const UNKNOWN: AudioFormatInfo = { sampleRate: null, channels: null };

function id3v2Size(buf: Buffer): number {
  if (buf.length < 10 || buf.toString('latin1', 0, 3) !== 'ID3') return 0;
  const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
  return 10 + size + (buf[5] & 0x10 ? 10 : 0);
}

interface Mp3Frame {
  sampleRate: number;
  channels: number;
  length: number;
  version: number;
}

const MP3_RATES = [44100, 48000, 32000];
const MP3_BITRATES_V1_L3 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MP3_BITRATES_V1_L2 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384];
const MP3_BITRATES_V1_L1 = [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448];
const MP3_BITRATES_V2_L1 = [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256];
const MP3_BITRATES_V2_L23 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];

function mp3FrameAt(buf: Buffer, at: number): Mp3Frame | null {
  if (at + 4 > buf.length) return null;
  if (buf[at] !== 0xff || (buf[at + 1] & 0xe0) !== 0xe0) return null;
  const versionBits = (buf[at + 1] >> 3) & 3; // 0 = 2.5, 2 = 2, 3 = 1
  const layerBits = (buf[at + 1] >> 1) & 3; // 1 = III, 2 = II, 3 = I
  const bitrateIdx = buf[at + 2] >> 4;
  const rateIdx = (buf[at + 2] >> 2) & 3;
  const padding = (buf[at + 2] >> 1) & 1;
  if (versionBits === 1 || layerBits === 0 || bitrateIdx === 0 || bitrateIdx === 15 || rateIdx === 3) {
    return null;
  }
  const v1 = versionBits === 3;
  const sampleRate = MP3_RATES[rateIdx] / (v1 ? 1 : versionBits === 2 ? 2 : 4);
  const table =
    layerBits === 3
      ? v1 ? MP3_BITRATES_V1_L1 : MP3_BITRATES_V2_L1
      : v1
        ? layerBits === 2 ? MP3_BITRATES_V1_L2 : MP3_BITRATES_V1_L3
        : MP3_BITRATES_V2_L23;
  const bitrate = table[bitrateIdx] * 1000;
  const length =
    layerBits === 3
      ? (Math.floor((12 * bitrate) / sampleRate) + padding) * 4
      : Math.floor(((layerBits === 1 && !v1 ? 72 : 144) * bitrate) / sampleRate) + padding;
  if (length < 24) return null;
  return { sampleRate, channels: buf[at + 3] >> 6 === 3 ? 1 : 2, length, version: versionBits };
}

/** Parses an MPEG audio stream that starts at (or shortly after) offset 0 of `buf`. */
export function parseMp3(buf: Buffer): AudioFormatInfo {
  for (let at = 0; at + 4 <= buf.length; at++) {
    const frame = mp3FrameAt(buf, at);
    if (!frame) continue;
    // A real frame is followed by another one with the same version and rate.
    const next = mp3FrameAt(buf, at + frame.length);
    if (next && next.sampleRate === frame.sampleRate && next.version === frame.version) {
      return { sampleRate: frame.sampleRate, channels: frame.channels };
    }
  }
  return UNKNOWN;
}

export function parseWav(buf: Buffer): AudioFormatInfo {
  if (buf.length < 12 || buf.toString('latin1', 0, 4) !== 'RIFF' || buf.toString('latin1', 8, 12) !== 'WAVE') {
    return UNKNOWN;
  }
  let at = 12;
  while (at + 8 <= buf.length) {
    const id = buf.toString('latin1', at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    if (id === 'fmt ' && at + 16 <= buf.length) {
      const channels = buf.readUInt16LE(at + 10);
      const sampleRate = buf.readUInt32LE(at + 12);
      return channels > 0 && sampleRate > 0 ? { sampleRate, channels } : UNKNOWN;
    }
    at += 8 + size + (size % 2);
  }
  return UNKNOWN;
}

export function parseFlac(buf: Buffer): AudioFormatInfo {
  if (buf.length < 8 + 18 || buf.toString('latin1', 0, 4) !== 'fLaC') return UNKNOWN;
  if ((buf[4] & 0x7f) !== 0) return UNKNOWN; // first block must be STREAMINFO
  const d = 8;
  const sampleRate = (buf[d + 10] << 12) | (buf[d + 11] << 4) | (buf[d + 12] >> 4);
  const channels = ((buf[d + 12] >> 1) & 7) + 1;
  return sampleRate > 0 ? { sampleRate, channels } : UNKNOWN;
}

export function parseOgg(buf: Buffer): AudioFormatInfo {
  if (buf.length < 28 || buf.toString('latin1', 0, 4) !== 'OggS') return UNKNOWN;
  const start = 27 + buf[26];
  if (start + 19 > buf.length) return UNKNOWN;
  if (buf[start] === 1 && buf.toString('latin1', start + 1, start + 7) === 'vorbis' && start + 16 <= buf.length) {
    const channels = buf[start + 11];
    const sampleRate = buf.readUInt32LE(start + 12);
    return channels > 0 && sampleRate > 0 ? { sampleRate, channels } : UNKNOWN;
  }
  if (buf.toString('latin1', start, start + 8) === 'OpusHead') {
    // Opus always decodes at 48 kHz; the header's "input rate" is informational only.
    const channels = buf[start + 9];
    return channels > 0 ? { sampleRate: 48000, channels } : UNKNOWN;
  }
  return UNKNOWN;
}

/** Header parse of the bytes at the start of the audio stream (after any ID3v2 tag). */
export function parseAudioHeader(buf: Buffer): AudioFormatInfo {
  const magic = buf.toString('latin1', 0, 4);
  if (magic === 'RIFF') return parseWav(buf);
  if (magic === 'fLaC') return parseFlac(buf);
  if (magic === 'OggS') return parseOgg(buf);
  if (buf.toString('latin1', 4, 8) === 'ftyp') return UNKNOWN; // MP4/M4A: not parsed
  if (buf.length > 1 && buf[0] === 0xff && (buf[1] & 0xf6) === 0xf0) return UNKNOWN; // ADTS AAC: not parsed
  return parseMp3(buf);
}

async function readAt(handle: fs.promises.FileHandle, position: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  const { bytesRead } = await handle.read(buf, 0, length, position);
  return buf.subarray(0, bytesRead);
}

export async function probeHeader(file: string): Promise<AudioFormatInfo> {
  let handle: fs.promises.FileHandle | null = null;
  try {
    handle = await fs.promises.open(file, 'r');
    const head = await readAt(handle, 0, 10);
    const skip = id3v2Size(head);
    return parseAudioHeader(await readAt(handle, skip, 64 * 1024));
  } catch {
    return UNKNOWN;
  } finally {
    await handle?.close().catch(() => {});
  }
}

function probeWithFfprobe(ffprobe: string, file: string): Promise<AudioFormatInfo | null> {
  return new Promise((resolve) => {
    execFile(
      ffprobe,
      ['-v', 'error', '-select_streams', 'a:0', '-show_entries', 'stream=sample_rate,channels', '-of', 'json', file],
      { timeout: 15000, windowsHide: true },
      (error, stdout) => {
        if (error) return resolve(null);
        try {
          const stream = JSON.parse(String(stdout)).streams?.[0];
          const sampleRate = Number(stream?.sample_rate);
          const channels = Number(stream?.channels);
          if (sampleRate > 0 && channels > 0) return resolve({ sampleRate, channels });
        } catch {
          /* fall through */
        }
        resolve(null);
      }
    );
  });
}

/** ffprobe when available, otherwise the header parse. Never throws. */
export async function probeAudioFile(file: string, ffprobePath?: string | null): Promise<AudioFormatInfo> {
  if (ffprobePath && fs.existsSync(ffprobePath)) {
    const viaTool = await probeWithFfprobe(ffprobePath, file);
    if (viaTool) return viaTool;
  }
  return probeHeader(file);
}
