// Locates, downloads, verifies and updates the external tools the playlist
// downloader needs (yt-dlp + ffmpeg/ffprobe). Main-process only; no Electron
// imports so it can also be exercised from plain Node.

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import zlib from 'zlib';
import { execFile, spawnSync, type ChildProcess } from 'child_process';
import { once } from 'events';
import { Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { findChecksum } from './playlistCore';

export const YTDLP_RELEASE_PAGE = 'https://github.com/yt-dlp/yt-dlp/releases/latest';
export const FFMPEG_RELEASE_PAGE = 'https://github.com/yt-dlp/FFmpeg-Builds/releases/latest';
const YTDLP_ASSET = 'yt-dlp.exe';
const YTDLP_URL = `${YTDLP_RELEASE_PAGE}/download/${YTDLP_ASSET}`;
const YTDLP_SUMS_URL = `${YTDLP_RELEASE_PAGE}/download/SHA2-256SUMS`;
const FFMPEG_ASSET = 'ffmpeg-master-latest-win64-gpl-shared.zip';
const FFMPEG_URL = `${FFMPEG_RELEASE_PAGE}/download/${FFMPEG_ASSET}`;
const FFMPEG_SUMS_URL = `${FFMPEG_RELEASE_PAGE}/download/checksums.sha256`;

const IS_WIN = process.platform === 'win32';
const EXE = IS_WIN ? '.exe' : '';
const STALL_MS = 45_000;

export type ToolSource = 'managed' | 'path';

export interface ResolvedTools {
  ytDlp: string;
  ytDlpSource: ToolSource;
  ytDlpVersion: string;
  ffmpegDir: string;
  ffmpegSource: ToolSource;
}

export interface ToolProgress {
  label: string;
  received: number;
  total: number | null;
}

export interface ToolCallbacks {
  onStatus?: (message: string) => void;
  onProgress?: (progress: ToolProgress | null) => void;
  signal?: AbortSignal;
}

/** Raised when a required tool is missing and could not be fetched automatically. */
export class ToolSetupError extends Error {
  help: string[];
  constructor(message: string, help: string[]) {
    super(message);
    this.name = 'ToolSetupError';
    this.help = help;
  }
}

export class CancelledError extends Error {
  constructor() {
    super('Cancelled');
    this.name = 'CancelledError';
  }
}

export function managedYtDlpPath(toolsDir: string): string {
  return path.join(toolsDir, `yt-dlp${EXE}`);
}

export function managedFfmpegDir(toolsDir: string): string {
  return path.join(toolsDir, 'ffmpeg');
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Looks a program up on PATH without involving a shell. */
export function findOnPath(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const pathVar = env.PATH || env.Path || env.path || '';
  const file = `${name}${EXE}`;
  for (const raw of pathVar.split(path.delimiter)) {
    const dir = raw.trim().replace(/^"(.*)"$/, '$1');
    if (!dir || !path.isAbsolute(dir)) continue;
    const candidate = path.join(dir, file);
    if (isFile(candidate)) return candidate;
  }
  return null;
}

async function run(
  file: string,
  args: string[],
  timeoutMs: number,
  signal?: AbortSignal
): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  throwIfAborted(signal);
  const result = await new Promise<{ ok: boolean; stdout: string; stderr: string }>((resolve) => {
    let child: ChildProcess;
    try {
      child = execFile(
        file,
        args,
        { timeout: timeoutMs, windowsHide: true, signal, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout, stderr) => {
          resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || '') });
        }
      );
      child.stdin?.end();
    } catch (err) {
      resolve({ ok: false, stdout: '', stderr: String(err) });
    }
  });
  throwIfAborted(signal);
  return result;
}

export async function ytDlpVersion(exePath: string, signal?: AbortSignal): Promise<string | null> {
  throwIfAborted(signal);
  if (!isFile(exePath)) return null;
  // The one-file build unpacks itself on first start, which can be slow under AV scanning.
  const res = await run(exePath, ['--ignore-config', '--version'], 90_000, signal);
  const version = res.stdout.trim().split(/\s+/)[0] || '';
  return res.ok && /^\d{4}\.\d{1,2}\.\d{1,2}/.test(version) ? version : null;
}

async function ffmpegWorks(dir: string, signal?: AbortSignal): Promise<boolean> {
  throwIfAborted(signal);
  const exe = path.join(dir, `ffmpeg${EXE}`);
  if (!isFile(exe)) return false;
  const res = await run(exe, ['-hide_banner', '-version'], 30_000, signal);
  return res.ok && /ffmpeg version/i.test(res.stdout);
}

// ---------------------------------------------------------------------------
// HTTP download with SHA-256 verification
// ---------------------------------------------------------------------------

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw new CancelledError();
}

async function fetchWithStallGuard(
  url: string,
  signal: AbortSignal | undefined
): Promise<{ response: Response; touch: () => void; done: () => void; stalled: () => boolean }> {
  throwIfAborted(signal);
  const controller = new AbortController();
  let stalled = false;
  let timer: NodeJS.Timeout | null = null;
  const touch = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      stalled = true;
      controller.abort();
    }, STALL_MS);
  };
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  const done = () => {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  };
  touch();
  try {
    const response = await fetch(url, {
      redirect: 'follow',
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`the server answered HTTP ${response.status}`);
    }
    return { response, touch, done, stalled: () => stalled };
  } catch (err) {
    done();
    if (signal?.aborted) throw new CancelledError();
    if (stalled) throw new Error('the connection timed out');
    throw err;
  }
}

function describeNetworkError(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as Error & { cause?: { code?: string; message?: string } }).cause;
    const code = cause?.code ? ` (${cause.code})` : '';
    if (err.message === 'fetch failed') {
      return `could not connect${code}${cause?.message ? `: ${cause.message}` : ''}`;
    }
    return err.message;
  }
  return String(err);
}

async function fetchText(url: string, signal?: AbortSignal): Promise<string> {
  const { response, done, stalled } = await fetchWithStallGuard(url, signal);
  try {
    return await response.text();
  } catch (err) {
    if (signal?.aborted) throw new CancelledError();
    if (stalled()) throw new Error('the connection timed out');
    throw err;
  } finally {
    done();
  }
}

/** Streams `url` to `destFile` and returns the SHA-256 of what was written. */
async function downloadFile(
  url: string,
  destFile: string,
  label: string,
  cb: ToolCallbacks
): Promise<string> {
  const { response, touch, done, stalled } = await fetchWithStallGuard(url, cb.signal);
  const totalHeader = Number(response.headers.get('content-length'));
  const total = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : null;
  const hash = crypto.createHash('sha256');
  let received = 0;
  let lastEmit = 0;
  const out = fs.createWriteStream(destFile);
  out.on('error', () => {
    /* surfaced through once() below; this keeps a late error from being unhandled */
  });
  try {
    if (!response.body) throw new Error('the server sent an empty response');
    cb.onProgress?.({ label, received: 0, total });
    const reader = response.body.getReader();
    for (;;) {
      const { done: finished, value } = await reader.read();
      if (finished) break;
      touch();
      hash.update(value);
      received += value.byteLength;
      // events.once() rejects on 'error' and removes its listeners either way.
      if (!out.write(value)) await once(out, 'drain');
      const now = Date.now();
      if (now - lastEmit > 200) {
        lastEmit = now;
        cb.onProgress?.({ label, received, total });
      }
    }
    out.end();
    await once(out, 'finish');
    if (total !== null && received !== total) {
      throw new Error(`the download was cut short (${received} of ${total} bytes)`);
    }
    cb.onProgress?.({ label, received, total });
    return hash.digest('hex');
  } catch (err) {
    out.destroy();
    fs.rmSync(destFile, { force: true });
    if (cb.signal?.aborted) throw new CancelledError();
    if (stalled()) throw new Error('the connection timed out');
    throw err;
  } finally {
    done();
  }
}

// ---------------------------------------------------------------------------
// Minimal ZIP reader (stored + deflate, no zip64/encryption) with CRC checks
// ---------------------------------------------------------------------------

interface ZipEntry {
  name: string;
  method: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

async function readZipEntries(handle: fs.promises.FileHandle): Promise<ZipEntry[]> {
  const { size } = await handle.stat();
  const tailLen = Math.min(size, 65_557);
  const tail = Buffer.alloc(tailLen);
  await handle.read(tail, 0, tailLen, size - tailLen);
  let eocd = -1;
  for (let i = tailLen - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('not a ZIP archive');
  const count = tail.readUInt16LE(eocd + 10);
  const cdSize = tail.readUInt32LE(eocd + 12);
  const cdOffset = tail.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('unsupported ZIP archive (zip64)');
  }
  if (cdOffset + cdSize > size) throw new Error('damaged ZIP archive');
  const cd = Buffer.alloc(cdSize);
  await handle.read(cd, 0, cdSize, cdOffset);
  const entries: ZipEntry[] = [];
  let pos = 0;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > cd.length || cd.readUInt32LE(pos) !== 0x02014b50) {
      throw new Error('damaged ZIP archive');
    }
    const flags = cd.readUInt16LE(pos + 8);
    const nameLen = cd.readUInt16LE(pos + 28);
    const extraLen = cd.readUInt16LE(pos + 30);
    const commentLen = cd.readUInt16LE(pos + 32);
    const name = cd.toString('utf8', pos + 46, pos + 46 + nameLen);
    if (flags & 0x1) throw new Error('unsupported ZIP archive (encrypted)');
    entries.push({
      name,
      method: cd.readUInt16LE(pos + 10),
      crc: cd.readUInt32LE(pos + 16),
      compressedSize: cd.readUInt32LE(pos + 20),
      size: cd.readUInt32LE(pos + 24),
      localOffset: cd.readUInt32LE(pos + 42),
    });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

/**
 * Extracts the entries for which `pick` returns an output file name (a plain
 * name, written directly inside `destDir`). Returns the names written.
 */
export async function extractZip(
  zipPath: string,
  destDir: string,
  pick: (entryName: string) => string | null,
  signal?: AbortSignal
): Promise<string[]> {
  const handle = await fs.promises.open(zipPath, 'r');
  const written: string[] = [];
  try {
    const entries = await readZipEntries(handle);
    for (const entry of entries) {
      if (entry.name.endsWith('/')) continue;
      const outName = pick(entry.name);
      if (!outName) continue;
      if (outName !== path.basename(outName) || outName === '.' || outName === '..') {
        throw new Error(`unsafe file name in archive: ${entry.name}`);
      }
      throwIfAborted(signal);
      if (entry.method !== 0 && entry.method !== 8) {
        throw new Error(`unsupported compression in archive: ${entry.name}`);
      }
      const header = Buffer.alloc(30);
      await handle.read(header, 0, 30, entry.localOffset);
      if (header.readUInt32LE(0) !== 0x04034b50) throw new Error('damaged ZIP archive');
      const dataStart =
        entry.localOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);

      let crc = 0;
      let size = 0;
      const check = new Transform({
        transform(chunk: Buffer, _enc, done) {
          size += chunk.length;
          if (size > entry.size) {
            done(new Error(`archive entry exceeds its declared size: ${entry.name}`));
            return;
          }
          crc = zlib.crc32(chunk, crc);
          done(null, chunk);
        },
      });
      const outPath = path.join(destDir, outName);
      if (entry.compressedSize === 0) {
        fs.writeFileSync(outPath, Buffer.alloc(0));
      } else {
        const source = fs.createReadStream(zipPath, {
          start: dataStart,
          end: dataStart + entry.compressedSize - 1,
        });
        const sink = fs.createWriteStream(outPath);
        if (entry.method === 8) {
          await pipeline(source, zlib.createInflateRaw(), check, sink, { signal });
        } else {
          await pipeline(source, check, sink, { signal });
        }
      }
      if (size !== entry.size || crc >>> 0 !== entry.crc >>> 0) {
        throw new Error(`archive entry failed its integrity check: ${entry.name}`);
      }
      written.push(outName);
    }
  } catch (err) {
    if (signal?.aborted) throw new CancelledError();
    throw err;
  } finally {
    await handle.close();
  }
  return written;
}

// ---------------------------------------------------------------------------
// Install / update
// ---------------------------------------------------------------------------

function sha256OfFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')));
  });
}

function requireWindows(what: string): void {
  if (!IS_WIN) {
    throw new Error(
      `automatic download of ${what} is only available on Windows; install it with your package manager so it is on PATH`
    );
  }
}

async function installYtDlp(toolsDir: string, cb: ToolCallbacks, expected?: string): Promise<void> {
  requireWindows('yt-dlp');
  fs.mkdirSync(toolsDir, { recursive: true });
  cb.onStatus?.(
    expected
      ? 'Downloading the latest yt-dlp (about 24 MB) from github.com/yt-dlp/yt-dlp…'
      : 'Downloading yt-dlp (about 24 MB, one-time) from github.com/yt-dlp/yt-dlp…'
  );
  const wanted = expected || findChecksum(await fetchText(YTDLP_SUMS_URL, cb.signal), YTDLP_ASSET);
  if (!wanted) throw new Error('the published checksum list does not mention yt-dlp.exe');
  const tmp = path.join(toolsDir, `yt-dlp${EXE}.download`);
  try {
    const actual = await downloadFile(YTDLP_URL, tmp, YTDLP_ASSET, cb);
    if (actual !== wanted) {
      throw new Error('the downloaded yt-dlp.exe did not match its published SHA-256 checksum');
    }
    throwIfAborted(cb.signal);
    fs.renameSync(tmp, managedYtDlpPath(toolsDir));
  } finally {
    fs.rmSync(tmp, { force: true });
    cb.onProgress?.(null);
  }
}

const FFMPEG_MARKER = '.kohada-managed-ffmpeg';
const MARKER_CONTENT = 'Kohada Show Studio\n';

/** Returns true for an existing managed install, false for an unused path. */
export function checkFfmpegDestination(dir: string): boolean {
  const existing = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!existing) return false;
  const marker = path.join(dir, FFMPEG_MARKER);
  if (
    !existing.isDirectory() ||
    !fs.lstatSync(marker, { throwIfNoEntry: false })?.isFile() ||
    fs.readFileSync(marker, 'utf8') !== MARKER_CONTENT
  ) {
    throw new Error(`cannot replace "${dir}" because it is not marked as installed by Kohada Show Studio. Choose a different tools folder or install ffmpeg on PATH`);
  }
  return true;
}

async function installFfmpeg(toolsDir: string, cb: ToolCallbacks): Promise<void> {
  requireWindows('ffmpeg');
  fs.mkdirSync(toolsDir, { recursive: true });
  const finalDir = managedFfmpegDir(toolsDir);
  checkFfmpegDestination(finalDir);
  cb.onStatus?.(
    'Downloading ffmpeg (about 95 MB, one-time, needed for MP3 conversion) from github.com/yt-dlp/FFmpeg-Builds…'
  );
  const scratch = fs.mkdtempSync(path.join(toolsDir, '.kohada-ffmpeg-'));
  const zipPath = path.join(scratch, 'ffmpeg.zip');
  const stageDir = path.join(scratch, 'bin');
  try {
    const wanted = findChecksum(await fetchText(FFMPEG_SUMS_URL, cb.signal), FFMPEG_ASSET);
    if (!wanted) throw new Error(`the published checksum list does not mention ${FFMPEG_ASSET}`);
    const actual = await downloadFile(FFMPEG_URL, zipPath, 'ffmpeg', cb);
    if (actual !== wanted) {
      throw new Error('the downloaded ffmpeg archive did not match its published SHA-256 checksum');
    }
    cb.onProgress?.(null);
    cb.onStatus?.('Unpacking ffmpeg…');
    fs.mkdirSync(stageDir);
    // Only the runtime files from bin/ are needed: ffmpeg.exe, ffprobe.exe and their DLLs.
    const names = await extractZip(
      zipPath,
      stageDir,
      (entryName) => {
        const m = /^[^/\\]+\/bin\/([^/\\]+\.(?:exe|dll))$/i.exec(entryName);
        if (!m || /^ffplay\.exe$/i.test(m[1])) return null;
        return m[1];
      },
      cb.signal
    );
    const lower = names.map((n) => n.toLowerCase());
    if (!lower.includes('ffmpeg.exe') || !lower.includes('ffprobe.exe')) {
      throw new Error('the ffmpeg archive did not contain ffmpeg.exe and ffprobe.exe');
    }
    throwIfAborted(cb.signal);
    fs.writeFileSync(path.join(stageDir, FFMPEG_MARKER), MARKER_CONTENT, { flag: 'wx' });
    if (checkFfmpegDestination(finalDir)) {
      fs.rmSync(finalDir, { recursive: true, maxRetries: 5, retryDelay: 200 });
    }
    fs.renameSync(stageDir, finalDir);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
    cb.onProgress?.(null);
  }
}

function ytDlpHelp(toolsDir: string): string[] {
  return [
    `Download yt-dlp.exe from ${YTDLP_RELEASE_PAGE} and put it in: ${toolsDir}`,
    'Or install it so it is on PATH (for example: winget install yt-dlp.yt-dlp), then restart Kohada Show Studio.',
  ];
}

function ffmpegHelp(toolsDir: string): string[] {
  return [
    `Download ${FFMPEG_ASSET} from ${FFMPEG_RELEASE_PAGE} and copy everything inside its "bin" folder into: ${managedFfmpegDir(toolsDir)}`,
    'Or install ffmpeg so it is on PATH (for example: winget install Gyan.FFmpeg), then restart Kohada Show Studio.',
  ];
}

/**
 * Returns usable yt-dlp + ffmpeg, preferring the app-managed tools folder, then
 * PATH, and downloading whatever is still missing into the tools folder.
 */
export async function ensureTools(toolsDir: string, cb: ToolCallbacks = {}): Promise<ResolvedTools> {
  cb.onStatus?.('Checking for yt-dlp and ffmpeg…');
  throwIfAborted(cb.signal);

  // ---- yt-dlp ----
  let ytDlp = managedYtDlpPath(toolsDir);
  let ytDlpSource: ToolSource = 'managed';
  let version = await ytDlpVersion(ytDlp, cb.signal);
  if (!version) {
    const onPath = findOnPath('yt-dlp');
    const pathVersion = onPath ? await ytDlpVersion(onPath, cb.signal) : null;
    if (onPath && pathVersion) {
      ytDlp = onPath;
      ytDlpSource = 'path';
      version = pathVersion;
    }
  }
  if (!version) {
    try {
      await installYtDlp(toolsDir, cb);
    } catch (err) {
      if (err instanceof CancelledError) throw err;
      throw new ToolSetupError(
        `yt-dlp is missing and could not be downloaded automatically: ${describeNetworkError(err)}.`,
        ytDlpHelp(toolsDir)
      );
    }
    ytDlp = managedYtDlpPath(toolsDir);
    ytDlpSource = 'managed';
    cb.onStatus?.('Starting yt-dlp for the first time…');
    version = await ytDlpVersion(ytDlp, cb.signal);
    if (!version) {
      throw new ToolSetupError(
        'yt-dlp was downloaded but would not start (it may be blocked by antivirus software).',
        ytDlpHelp(toolsDir)
      );
    }
  }
  throwIfAborted(cb.signal);

  // ---- ffmpeg ----
  let ffmpegDir = managedFfmpegDir(toolsDir);
  let ffmpegSource: ToolSource = 'managed';
  let haveFfmpeg = await ffmpegWorks(ffmpegDir, cb.signal);
  if (!haveFfmpeg) {
    const onPath = findOnPath('ffmpeg');
    if (onPath && (await ffmpegWorks(path.dirname(onPath), cb.signal))) {
      ffmpegDir = path.dirname(onPath);
      ffmpegSource = 'path';
      haveFfmpeg = true;
    }
  }
  if (!haveFfmpeg) {
    try {
      await installFfmpeg(toolsDir, cb);
    } catch (err) {
      if (err instanceof CancelledError) throw err;
      throw new ToolSetupError(
        `ffmpeg (needed to convert tracks to MP3) is missing and could not be downloaded automatically: ${describeNetworkError(err)}.`,
        ffmpegHelp(toolsDir)
      );
    }
    ffmpegDir = managedFfmpegDir(toolsDir);
    ffmpegSource = 'managed';
    if (!(await ffmpegWorks(ffmpegDir, cb.signal))) {
      throw new ToolSetupError(
        'ffmpeg was downloaded but would not start (it may be blocked by antivirus software).',
        ffmpegHelp(toolsDir)
      );
    }
  }
  throwIfAborted(cb.signal);
  return { ytDlp, ytDlpSource, ytDlpVersion: version, ffmpegDir, ffmpegSource };
}

export interface UpdateOutcome {
  updated: boolean;
  version: string;
  previousVersion: string | null;
}

/**
 * Makes the app-managed yt-dlp the latest official release. Compares the local
 * file's SHA-256 with the published one, so no version parsing or API is needed.
 */
export async function updateYtDlp(toolsDir: string, cb: ToolCallbacks = {}): Promise<UpdateOutcome> {
  cb.onStatus?.('Checking for a newer yt-dlp…');
  const target = managedYtDlpPath(toolsDir);
  try {
    const wanted = findChecksum(await fetchText(YTDLP_SUMS_URL, cb.signal), YTDLP_ASSET);
    if (!wanted) throw new Error('the published checksum list does not mention yt-dlp.exe');
    const previousVersion = await ytDlpVersion(target, cb.signal);
    if (previousVersion && (await sha256OfFile(target)) === wanted) {
      return { updated: false, version: previousVersion, previousVersion };
    }
    await installYtDlp(toolsDir, cb, wanted);
    const version = await ytDlpVersion(target, cb.signal);
    if (!version) throw new Error('the new yt-dlp.exe would not start');
    return { updated: true, version, previousVersion };
  } catch (err) {
    if (err instanceof CancelledError) throw err;
    throw new ToolSetupError(
      `Could not update yt-dlp: ${describeNetworkError(err)}.`,
      ytDlpHelp(toolsDir)
    );
  }
}

// ---------------------------------------------------------------------------
// Process tree control
// ---------------------------------------------------------------------------

function taskkillPath(): string {
  const root = process.env.SystemRoot || process.env.windir || 'C:\\Windows';
  return path.join(root, 'System32', 'taskkill.exe');
}

/**
 * Kills a child and everything it started (yt-dlp's one-file launcher, its real
 * process, ffmpeg, the JS runtime). Synchronous so it also works during quit.
 */
export function killProcessTree(child: ChildProcess | null | undefined): void {
  if (!child || child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  if (IS_WIN) {
    try {
      spawnSync(taskkillPath(), ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
        timeout: 10_000,
      });
    } catch {
      /* fall through to kill() */
    }
  } else {
    try {
      process.kill(-child.pid, 'SIGKILL'); // spawned detached => own process group
    } catch {
      /* fall through */
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    /* already gone */
  }
}
