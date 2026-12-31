// Runs a playlist download: tools -> flat listing -> plan -> one yt-dlp process
// per track. Main-process only. Everything that touches the network, the file
// system or child processes for this feature lives here and in playlistTools.

import fs from 'fs';
import path from 'path';
import { randomBytes } from 'crypto';
import { spawn, execFile, type ChildProcess } from 'child_process';
import {
  MANIFEST_NAME,
  TEMP_DIR_NAME,
  MIN_FILE_NAME,
  PROGRESS_TEMPLATE,
  POSTPROCESS_TEMPLATE,
  classifyError,
  hiddenVideosNote,
  emptyManifest,
  isReservedDeviceName,
  isValidVideoId,
  maxFileNameFor,
  occupiedReason,
  parseFlatPlaylist,
  parseManifest,
  parsePlaylistUrl,
  parseProgressLine,
  planDownloads,
  summarize,
  type ParsedPlaylist,
  type PlanItem,
  type PlaylistCheckResult,
  type PlaylistDownloadEvent,
  type PlaylistDownloadState,
  type PlaylistManifest,
  type PlaylistStartResult,
  type PlaylistTrackResult,
  type PlaylistUpdateResult,
} from './playlistCore';
import {
  CancelledError,
  ToolSetupError,
  ensureTools,
  killProcessTree,
  updateYtDlp,
  type ResolvedTools,
} from './playlistTools';

const LIST_TIMEOUT_MS = 5 * 60_000;
const TRACK_STALL_MS = 4 * 60_000;
const CONVERSION_STALL_MS = 30 * 60_000;
const IS_WIN = process.platform === 'win32';

export interface PlaylistDownloaderOptions {
  /** App-managed folder for yt-dlp / ffmpeg (outside the repo / install dir). */
  toolsDir: string;
  /** Electron's own executable; used as the JavaScript runtime yt-dlp needs. */
  electronExecPath: string;
  emit: (event: PlaylistDownloadEvent) => void;
}

export type ValidatedDestination = { ok: true; dir: string } | { ok: false; error: string };

export function validateDestinationPath(input: unknown): ValidatedDestination {
  if (typeof input !== 'string' || !input.trim()) {
    return { ok: false, error: 'Choose a folder to save the tracks in.' };
  }
  const raw = input.trim().replace(/^"(.*)"$/, '$1');
  if (raw.includes('\0') || raw.length > 400) {
    return { ok: false, error: 'That folder path is not valid.' };
  }
  if (!path.isAbsolute(raw) || (IS_WIN && !/^([A-Za-z]:[\\/]|\\\\[^\\/?.])/.test(raw))) {
    return {
      ok: false,
      error: 'Enter the full path of the folder (for example D:\\Music\\My Set), or use Browse.',
    };
  }
  if (raw.split(/[\\/]/).some(isReservedDeviceName)) {
    return { ok: false, error: 'The folder path contains a reserved Windows device name.' };
  }
  const dir = path.resolve(raw);
  if (maxFileNameFor(dir) < MIN_FILE_NAME) {
    return {
      ok: false,
      error: 'That folder path is too long for Windows file names. Pick a folder with a shorter path.',
    };
  }
  return { ok: true, dir };
}

/** Checks (and if needed creates) the folder the tracks will be written to. */
export function validateDestination(input: unknown): ValidatedDestination {
  const result = validateDestinationPath(input);
  if (!result.ok) return result;
  const { dir } = result;
  try {
    if (fs.existsSync(dir)) {
      if (!fs.statSync(dir).isDirectory()) {
        return { ok: false, error: 'That path is a file, not a folder.' };
      }
    } else {
      fs.mkdirSync(dir, { recursive: true });
    }
    // Prove we can write there before any download starts.
    const probe = path.join(dir, `.kohada-write-test-${process.pid}`);
    fs.writeFileSync(probe, '', { flag: 'wx' });
    fs.rmSync(probe, { force: true });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code || '';
    return {
      ok: false,
      error: `Cannot write to that folder${code ? ` (${code})` : ''}. Pick a different one.`,
    };
  }
  return result;
}

const STAGING_NAME = /^~kohada-rename-.*\.mp3$/i;

/** Each pass records the current and next name before moving any files. */
function reconcileManifest(
  manifest: PlaylistManifest,
  files: string[],
  playlist: ParsedPlaylist,
  source: string
): void {
  const present = new Set(files.map((file) => file.toLowerCase()));
  const claimed = new Set(Object.values(manifest.tracks).map((t) => t.file.toLowerCase()));
  const missing: string[] = [];
  for (const [key, track] of Object.entries(manifest.tracks)) {
    const target = track.target;
    delete track.target;
    if (present.has(track.file.toLowerCase())) continue;
    if (target && (STAGING_NAME.test(target) || STAGING_NAME.test(track.file))
        && present.has(target.toLowerCase()) && !claimed.has(target.toLowerCase())) {
      track.file = target;
      claimed.add(target.toLowerCase());
    } else {
      missing.push(key);
    }
  }
  // Older versions only encoded the intended playlist index in the name.
  // Require a single missing owner, a single leftover and a matching slot.
  const leftovers = files.filter((name) => STAGING_NAME.test(name) && !claimed.has(name.toLowerCase()));
  if (missing.length === 1 && leftovers.length === 1) {
    const match = /^~kohada-rename-\d+-\d+-(\d+)\.mp3$/i.exec(leftovers[0]);
    const track = manifest.tracks[missing[0]];
    if (match && (track.source ?? manifest.source) === source) {
      const slot = planDownloads(playlist.entries, manifest, [], undefined, { source }).items[Number(match[1]) - 1];
      if (slot?.key === missing[0]) {
        track.file = leftovers[0];
        missing.pop();
      }
    }
  }
  for (const key of missing) delete manifest.tracks[key];
}

interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export class PlaylistDownloader {
  private readonly toolsDir: string;
  private readonly electronExecPath: string;
  private readonly emitEvent: (event: PlaylistDownloadEvent) => void;

  private state: PlaylistDownloadState | null = null;
  private runCounter = 0;
  private running = false;
  private updating = false;
  private cancelRequested = false;
  private abort: AbortController | null = null;
  private child: ChildProcess | null = null;
  private tempDir: string | null = null;
  private lastProgressEmit = 0;
  private jsRuntime: { args: string[]; env: NodeJS.ProcessEnv } | null = null;

  constructor(options: PlaylistDownloaderOptions) {
    this.toolsDir = options.toolsDir;
    this.electronExecPath = options.electronExecPath;
    this.emitEvent = options.emit;
  }

  getState(): PlaylistDownloadState | null {
    return this.state;
  }

  getToolsDir(): string {
    return this.toolsDir;
  }

  isRunning(): boolean {
    return this.running;
  }

  /** Validates the request and starts the run in the background. */
  start(request: unknown): PlaylistStartResult & { destination?: string } {
    if (this.running) return { ok: false, error: 'A playlist download is already running.' };
    if (this.updating) return { ok: false, error: 'yt-dlp is being updated. Try again in a moment.' };
    const req = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>;
    const parsed = parsePlaylistUrl(req.url);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const dest = validateDestination(req.destination);
    if (!dest.ok) return { ok: false, error: dest.error };
    const renameExisting = req.renameExisting === true;

    this.running = true;
    this.cancelRequested = false;
    this.abort = new AbortController();
    this.state = {
      runId: ++this.runCounter,
      phase: 'preparing',
      url: parsed.canonicalUrl,
      destination: dest.dir,
      playlistTitle: '',
      total: 0,
      message: 'Checking for yt-dlp and ffmpeg…',
      tool: null,
      current: null,
      tracks: [],
      notes: [],
      error: null,
      errorHelp: [],
      staleHint: false,
      startedAt: Date.now(),
      finishedAt: null,
    };
    this.emitState();

    void this.run(parsed.canonicalUrl, dest.dir, renameExisting)
      .catch((err) => {
        // Partial files go before anyone is told the run is over.
        this.cleanTemp();
        this.finishWithError(err);
      })
      .finally(() => {
        this.running = false;
        this.child = null;
        this.abort = null;
        this.cleanTemp();
      });
    return { ok: true, destination: dest.dir };
  }

  /** Inspects the playlist against the destination folder without downloading or renaming anything. */
  async check(request: unknown): Promise<PlaylistCheckResult> {
    if (this.running) return { ok: false, error: 'A playlist download is already running.' };
    if (this.updating) return { ok: false, error: 'yt-dlp is being updated. Try again in a moment.' };
    const req = (request && typeof request === 'object' ? request : {}) as Record<string, unknown>;
    const parsed = parsePlaylistUrl(req.url);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const dest = validateDestinationPath(req.destination);
    if (!dest.ok) return { ok: false, error: dest.error };

    try {
      const tools = await ensureTools(this.toolsDir, {});
      await this.resolveJsRuntime();
      const { playlist } = await this.listWithRefresh(tools, parsed.canonicalUrl);
      if (!playlist.entries.length) {
        return {
          ok: false,
          error: 'That playlist is empty (or none of its tracks are visible without signing in).',
        };
      }

      const destination = dest.dir;
      let manifest = emptyManifest();
      const existing: string[] = [];
      if (fs.existsSync(destination) && fs.statSync(destination).isDirectory()) {
        const manifestPath = path.join(destination, MANIFEST_NAME);
        try {
          manifest = parseManifest(fs.readFileSync(manifestPath, 'utf8'));
        } catch (err) {
          if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        }
        const files = fs.readdirSync(destination, { withFileTypes: true });
        reconcileManifest(manifest, files.map((entry) => entry.name), playlist, parsed.canonicalUrl);
        for (const entry of files) {
          if (!entry.isFile() || !/\.mp3$/i.test(entry.name)) continue;
          try {
            if (fs.statSync(path.join(destination, entry.name)).size > 0) existing.push(entry.name);
          } catch {
            /* vanished */
          }
        }
      }
      const project = [destination, path.dirname(destination)].some((dir) =>
        fs.existsSync(path.join(dir, 'show.kshow.json'))
      );
      const plan = planDownloads(playlist.entries, manifest, existing, maxFileNameFor(destination), {
        source: parsed.canonicalUrl,
        project,
        renameExisting: true,
      });

      const wouldRename = plan.items
        .filter((item) => item.action === 'rename' && item.from)
        .map((item) => ({
          index: item.index,
          title: item.title,
          from: item.from!,
          to: item.fileName,
        }));
      const toDownload = plan.items.filter((item) => item.action === 'download').length;
      const alreadyPresent = plan.items.filter(
        (item) => item.action === 'skip' || item.action === 'rename'
      ).length;
      const invalid = plan.items.filter((item) => item.action === 'invalid').length;

      return {
        ok: true,
        playlistTitle: playlist.title,
        total: plan.items.length,
        toDownload,
        alreadyPresent,
        invalid,
        project,
        wouldRename,
        notes: [...(playlist.notes || []), ...plan.notes],
      };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Stops the run: kills the whole process tree and removes partial files. */
  cancel(): boolean {
    if (!this.running || !this.state) return false;
    if (this.cancelRequested) return true;
    this.cancelRequested = true;
    this.patch({ phase: 'cancelling', message: 'Cancelling…' });
    this.abort?.abort();
    killProcessTree(this.child);
    return true;
  }

  /** Synchronous teardown for window close / app quit. */
  shutdown(): void {
    this.cancelRequested = true;
    try {
      this.abort?.abort();
    } catch {
      /* ignore */
    }
    killProcessTree(this.child);
    this.cleanTemp();
  }

  async updateTool(): Promise<PlaylistUpdateResult> {
    if (this.running) {
      return { ok: false, message: 'Wait for the current download to finish (or cancel it) first.' };
    }
    if (this.updating) return { ok: false, message: 'yt-dlp is already being updated.' };
    this.updating = true;
    try {
      const outcome = await updateYtDlp(this.toolsDir);
      return {
        ok: true,
        message: outcome.updated
          ? `yt-dlp updated to ${outcome.version}${outcome.previousVersion ? ` (was ${outcome.previousVersion})` : ''}.`
          : `yt-dlp is already the latest version (${outcome.version}).`,
      };
    } catch (err) {
      const help = err instanceof ToolSetupError ? ` ${err.help[0]}` : '';
      return { ok: false, message: `${err instanceof Error ? err.message : String(err)}${help}` };
    } finally {
      this.updating = false;
    }
  }

  // ---- state plumbing ----

  private emitState(): void {
    if (this.state) this.emitEvent({ type: 'state', state: this.state });
  }

  private patch(changes: Partial<PlaylistDownloadState>): void {
    if (!this.state) return;
    this.state = { ...this.state, ...changes };
    this.emitState();
  }

  private emitProgress(force = false): void {
    if (!this.state) return;
    const now = Date.now();
    if (!force && now - this.lastProgressEmit < 150) return;
    this.lastProgressEmit = now;
    this.emitEvent({
      type: 'progress',
      runId: this.state.runId,
      current: this.state.current,
      tool: this.state.tool,
    });
  }

  private setTrack(index: number, changes: Partial<PlaylistTrackResult>): void {
    if (!this.state) return;
    this.state = {
      ...this.state,
      tracks: this.state.tracks.map((t) => (t.index === index ? { ...t, ...changes } : t)),
    };
  }

  private checkCancelled(): void {
    if (this.cancelRequested) throw new CancelledError();
  }

  private finishWithError(err: unknown): void {
    if (!this.state) return;
    if (err instanceof CancelledError || this.cancelRequested) {
      this.state = {
        ...this.state,
        tracks: this.state.tracks.map((t) =>
          t.status === 'downloading' ? { ...t, status: 'pending' as const } : t
        ),
      };
      this.patch({
        phase: 'cancelled',
        current: null,
        tool: null,
        message: this.state.tracks.length
          ? summarize(this.state.tracks, true)
          : 'Cancelled. Nothing was downloaded.',
        finishedAt: Date.now(),
      });
      return;
    }
    const message = err instanceof Error ? err.message : String(err);
    this.patch({
      phase: 'error',
      current: null,
      tool: null,
      error: message,
      errorHelp: err instanceof ToolSetupError ? err.help : [],
      message,
      finishedAt: Date.now(),
    });
  }

  private cleanTemp(): void {
    const dir = this.tempDir;
    if (!dir) return;
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
      this.tempDir = null;
    } catch (err) {
      console.error('Playlist download: could not remove temp folder', dir, err);
    }
  }

  // ---- the run ----

  private async run(url: string, destination: string, renameExisting: boolean): Promise<void> {
    const tools = await ensureTools(this.toolsDir, {
      signal: this.abort?.signal,
      onStatus: (message) => this.patch({ message }),
      onProgress: (tool) => {
        if (!this.state) return;
        this.state = { ...this.state, tool };
        this.emitProgress(tool === null);
      },
    });
    this.checkCancelled();
    await this.resolveJsRuntime();
    this.checkCancelled();

    this.patch({ phase: 'listing', tool: null, message: 'Reading the playlist…' });
    const { playlist, tools: usedTools } = await this.listWithRefresh(tools, url);
    this.checkCancelled();
    if (!playlist.entries.length) {
      throw new Error('That playlist is empty (or none of its tracks are visible without signing in).');
    }

    // ---- plan against what is already in the folder ----
    const manifestPath = path.join(destination, MANIFEST_NAME);
    let manifest = emptyManifest();
    try {
      manifest = parseManifest(fs.readFileSync(manifestPath, 'utf8'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    const project = [destination, path.dirname(destination)].some((dir) =>
      fs.existsSync(path.join(dir, 'show.kshow.json'))
    );
    const files = fs.readdirSync(destination, { withFileTypes: true });
    reconcileManifest(manifest, files.map((entry) => entry.name), playlist, url);
    const existing: string[] = [];
    for (const entry of files) {
      if (!entry.isFile() || !/\.mp3$/i.test(entry.name)) continue;
      try {
        // A zero-byte file is not a finished track.
        if (fs.statSync(path.join(destination, entry.name)).size > 0) existing.push(entry.name);
      } catch {
        /* vanished */
      }
    }
    const plan = planDownloads(playlist.entries, manifest, existing, maxFileNameFor(destination), {
      source: url, project, renameExisting,
    });

    const tracks: PlaylistTrackResult[] = plan.items.map((item) => ({
      index: item.index,
      id: item.id,
      title: item.title,
      fileName: item.keptName || item.fileName,
      status:
        item.action === 'skip' ? ('skipped' as const)
        : item.action === 'invalid' ? ('failed' as const)
        : ('pending' as const),
      reason: item.reason ?? (item.action === 'invalid' ? 'Not a downloadable YouTube track' : undefined),
    }));
    this.patch({
      playlistTitle: playlist.title,
      total: tracks.length,
      tracks,
      notes: [...(playlist.notes || []), ...plan.notes],
    });

    if (!Object.keys(manifest.tracks).length) manifest.source = url;
    if (manifest.source === url) manifest.playlistTitle = playlist.title;
    for (const item of plan.items) {
      if (item.action === 'skip' && !item.keptName) {
        manifest.tracks[item.key] = {
          file: item.fileName,
          source: url,
          title: item.title,
          index: item.index,
        };
      }
    }
    this.applyRenames(destination, plan.items, manifest);
    this.writeManifest(manifestPath, manifest);
    const leftovers = fs.readdirSync(destination).filter((file) => STAGING_NAME.test(file));
    if (leftovers.length) {
      this.patch({ notes: [...this.state!.notes, `Could not safely finish renaming ${leftovers.join(', ')}.`] });
    }

    // ---- download what is missing, one track at a time ----
    const queue = plan.items.filter((item) => {
      if (item.action !== 'download') return false;
      if (!fs.existsSync(path.join(destination, item.fileName))) return true;
      this.setTrack(item.index, { status: 'failed', reason: occupiedReason(item.fileName) });
      return false;
    });
    if (queue.length) this.tempDir = fs.mkdtempSync(path.join(destination, TEMP_DIR_NAME));
    this.patch({
      phase: 'downloading',
      message: queue.length ? 'Starting downloads…' : 'Finishing…',
    });
    let stale = false;
    let done = 0;
    let consecutiveNetwork = 0;
    for (const item of queue) {
      this.checkCancelled();
      done++;
      this.setTrack(item.index, { status: 'downloading' });
      this.patch({
        current: { index: item.index, title: item.title, stage: 'starting', percent: null },
        message: `Downloading ${done} of ${queue.length}: track ${item.index} of ${tracks.length}`,
      });
      const failure = await this.downloadTrack(usedTools, item, destination);
      this.checkCancelled();
      if (failure === null) {
        consecutiveNetwork = 0;
        manifest.tracks[item.key] = { file: item.fileName, title: item.title, index: item.index, source: url };
        this.writeManifest(manifestPath, manifest);
        this.setTrack(item.index, { status: 'downloaded', reason: undefined });
      } else {
        if (failure.stale) stale = true;
        consecutiveNetwork = failure.network ? consecutiveNetwork + 1 : 0;
        this.setTrack(item.index, { status: 'failed', reason: failure.reason });
      }
      this.patch({ current: null });
      if (consecutiveNetwork >= 3) {
        // The connection is gone: do not grind through hundreds of doomed tracks.
        const reason = 'Not attempted: the network connection was lost';
        this.state = {
          ...this.state!,
          tracks: this.state!.tracks.map((t) =>
            t.status === 'pending' ? { ...t, status: 'failed' as const, reason } : t
          ),
        };
        break;
      }
    }

    this.cleanTemp();
    const finalTracks = this.state?.tracks || [];
    this.patch({
      phase: 'done',
      current: null,
      tool: null,
      staleHint: stale,
      message: summarize(finalTracks),
      finishedAt: Date.now(),
    });
  }

  /** Lists the playlist; if that fails in a way a stale yt-dlp explains, update once and retry. */
  private async listWithRefresh(
    tools: ResolvedTools,
    url: string
  ): Promise<{ playlist: ParsedPlaylist; tools: ResolvedTools }> {
    try {
      return { playlist: await this.listPlaylist(tools, url), tools };
    } catch (err) {
      if (err instanceof CancelledError || this.cancelRequested) throw new CancelledError();
      const stale = (err as { stale?: boolean })?.stale === true;
      if (!stale) throw err;
      this.patch({ message: 'Reading the playlist failed — checking for a newer yt-dlp…' });
      let updated = false;
      try {
        const outcome = await updateYtDlp(this.toolsDir, {
          signal: this.abort?.signal,
          onStatus: (message) => this.patch({ message }),
          onProgress: (tool) => {
            if (!this.state) return;
            this.state = { ...this.state, tool };
            this.emitProgress(tool === null);
          },
        });
        updated = outcome.updated || tools.ytDlpSource !== 'managed';
      } catch (updateErr) {
        if (updateErr instanceof CancelledError) throw updateErr;
      }
      if (!updated) throw err;
      const refreshed = await ensureTools(this.toolsDir, { signal: this.abort?.signal });
      this.patch({ tool: null, message: 'Reading the playlist again with the updated yt-dlp…' });
      return { playlist: await this.listPlaylist(refreshed, url), tools: refreshed };
    }
  }

  /**
   * yt-dlp needs an external JavaScript runtime for YouTube. Electron's own
   * executable is a full Node.js when ELECTRON_RUN_AS_NODE=1, so nothing extra
   * has to be installed. Falls back to node/deno on PATH if that is disabled.
   */
  private async resolveJsRuntime(): Promise<void> {
    if (this.jsRuntime) return;
    const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
    const works = await new Promise<boolean>((resolve) => {
      try {
        const probe = execFile(
          this.electronExecPath,
          ['-e', "console.log('KSS_NODE_OK ' + process.versions.node)"],
          { env, timeout: 20_000, windowsHide: true, signal: this.abort?.signal },
          (err, stdout) => {
            const m = /KSS_NODE_OK (\d+)\./.exec(String(stdout || ''));
            resolve(!err && !!m && Number(m[1]) >= 22);
          }
        );
        probe.stdin?.end();
      } catch {
        resolve(false);
      }
    });
    this.checkCancelled();
    this.jsRuntime = works
      ? { args: ['--no-js-runtimes', '--js-runtimes', `node:${this.electronExecPath}`], env }
      : { args: ['--js-runtimes', 'node'], env: { ...process.env } };
  }

  private baseArgs(tools: ResolvedTools): string[] {
    return [
      '--ignore-config',
      '--no-plugin-dirs',
      '--color',
      'no_color',
      '--encoding',
      'utf-8',
      '--cache-dir',
      path.join(this.toolsDir, 'cache'),
      ...(this.jsRuntime?.args || []),
      '--ffmpeg-location',
      tools.ffmpegDir,
    ];
  }

  private runYtDlp(
    tools: ResolvedTools,
    args: string[],
    options: { cwd?: string; timeoutMs: number; stallMs?: () => number; onLine?: (line: string) => void }
  ): Promise<RunResult> {
    return new Promise((resolve, reject) => {
      if (this.cancelRequested) {
        reject(new CancelledError());
        return;
      }
      let child: ChildProcess;
      try {
        // Argument array, no shell: nothing in `args` is ever interpreted as a command line.
        child = spawn(tools.ytDlp, args, {
          cwd: options.cwd,
          env: { ...(this.jsRuntime?.env || process.env), PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' },
          shell: false,
          windowsHide: true,
          detached: !IS_WIN,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
      } catch (err) {
        reject(err);
        return;
      }
      this.child = child;
      let stdout = '';
      let stderr = '';
      let pending = '';
      let timedOut = false;
      let settled = false;
      const hardTimer = setTimeout(() => {
        timedOut = true;
        killProcessTree(child);
      }, options.timeoutMs);
      let stallTimer: NodeJS.Timeout | null = null;
      const touch = () => {
        if (!options.stallMs) return;
        if (stallTimer) clearTimeout(stallTimer);
        stallTimer = setTimeout(() => {
          timedOut = true;
          killProcessTree(child);
        }, options.stallMs());
      };
      touch();
      const finish = (code: number | null, err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(hardTimer);
        if (stallTimer) clearTimeout(stallTimer);
        if (this.child === child) this.child = null;
        if (pending && options.onLine) options.onLine(pending);
        if (err) reject(err);
        else resolve({ code, stdout, stderr, timedOut });
      };
      child.stdout?.setEncoding('utf8');
      child.stderr?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        if (options.onLine) {
          pending += chunk;
          const lines = pending.split(/\r?\n|\r/);
          pending = lines.pop() || '';
          for (const line of lines) options.onLine(line);
        } else if (stdout.length < 256 * 1024 * 1024) {
          stdout += chunk;
        }
        touch();
      });
      child.stderr?.on('data', (chunk: string) => {
        touch();
        if (stderr.length < 512 * 1024) stderr += chunk;
      });
      child.on('error', (err) => finish(null, err));
      child.on('close', (code) => finish(code));
    });
  }

  private async listPlaylist(tools: ResolvedTools, url: string): Promise<ParsedPlaylist> {
    const result = await this.runYtDlp(
      tools,
      [...this.baseArgs(tools), '--flat-playlist', '--yes-playlist', '--dump-single-json', '--', url],
      { timeoutMs: LIST_TIMEOUT_MS }
    );
    if (this.cancelRequested) throw new CancelledError();
    if (result.timedOut) throw new Error('Reading the playlist timed out. Check the connection and try again.');
    let playlist: ParsedPlaylist | null = null;
    if (result.stdout.trim()) {
      try {
        playlist = parseFlatPlaylist(JSON.parse(result.stdout));
      } catch {
        playlist = null;
      }
    }
    if (playlist) {
      const note = hiddenVideosNote(result.stderr);
      return note ? { ...playlist, notes: [note] } : playlist;
    }
    const classified = classifyError(result.stderr);
    const error = new Error(
      result.stderr.trim()
        ? `Could not read the playlist: ${classified.reason}.`
        : 'Could not read the playlist: yt-dlp returned nothing for that link.'
    ) as Error & { stale?: boolean };
    error.stale = classified.stale;
    throw error;
  }

  /** Downloads one track into the temp folder and moves the finished MP3 into place. */
  private async downloadTrack(
    tools: ResolvedTools,
    item: PlanItem,
    destination: string
  ): Promise<{ reason: string; stale: boolean; network: boolean } | null> {
    const tempDir = this.tempDir;
    if (!tempDir || !isValidVideoId(item.id)) {
      return { reason: 'Not a downloadable YouTube track', stale: false, network: false };
    }
    // The child runs inside the temp folder and writes "<video id>.<ext>", so the
    // user's folder path and the track title never pass through yt-dlp's output
    // template or the console code page.
    const outBase = item.id.startsWith('-') ? `_${item.id}` : item.id;
    const args = [
      ...this.baseArgs(tools),
      '--no-playlist',
      '--format',
      'bestaudio/best',
      '--extract-audio',
      '--audio-format',
      'mp3',
      '--audio-quality',
      '0',
      '--embed-metadata',
      '--retries',
      '5',
      '--socket-timeout',
      '30',
      '--newline',
      '--progress',
      '--progress-template',
      PROGRESS_TEMPLATE,
      '--progress-template',
      POSTPROCESS_TEMPLATE,
      '--output',
      `${outBase}.%(ext)s`,
      '--',
      `https://music.youtube.com/watch?v=${item.id}`,
    ];
    let result: RunResult;
    let converting = false;
    try {
      result = await this.runYtDlp(tools, args, {
        cwd: tempDir,
        timeoutMs: 45 * 60_000,
        stallMs: () => converting ? CONVERSION_STALL_MS : TRACK_STALL_MS,
        onLine: (line) => {
          const progress = parseProgressLine(line);
          if (progress?.kind === 'postprocess' || /^\[ExtractAudio\]/.test(line)) converting = true;
          if (this.cancelRequested) return;
          if (!progress || !this.state?.current || this.state.current.index !== item.index) return;
          const current = { ...this.state.current };
          if (progress.kind === 'postprocess') {
            current.stage = 'converting';
            current.percent = 100;
          } else if (current.stage !== 'converting') {
            current.stage = 'downloading';
            if (progress.percent !== null) current.percent = progress.percent;
          }
          const stageChanged = current.stage !== this.state.current.stage;
          this.state = { ...this.state, current };
          this.emitProgress(stageChanged);
        },
      });
    } catch (err) {
      if (err instanceof CancelledError) throw err;
      return {
        reason: `Could not start yt-dlp: ${err instanceof Error ? err.message : String(err)}`,
        stale: false,
        network: false,
      };
    }
    if (this.cancelRequested) throw new CancelledError();

    const produced = path.join(tempDir, `${outBase}.mp3`);
    let failure: { reason: string; stale: boolean; network: boolean } | null = null;
    if (result.timedOut) {
      failure = converting
        ? { reason: 'MP3 conversion timed out', stale: false, network: false }
        : { reason: 'Timed out (no progress for several minutes)', stale: false, network: true };
    } else if (result.code !== 0) {
      failure = classifyError(result.stderr);
    } else if (!fs.existsSync(produced) || fs.statSync(produced).size === 0) {
      failure = { reason: 'yt-dlp finished but produced no MP3 file', stale: false, network: false };
    } else {
      try {
        const target = path.join(destination, item.fileName);
        if (fs.existsSync(target)) {
          failure = { reason: occupiedReason(item.fileName), stale: false, network: false };
        } else {
          // Publish without replacing a file created after the check. The temp
          // entry is removed below. Some removable drives lack hard links.
          try {
            fs.linkSync(produced, target);
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw err;
            fs.copyFileSync(produced, target, fs.constants.COPYFILE_EXCL);
          }
        }
      } catch (err) {
        failure = {
          reason: (err as NodeJS.ErrnoException)?.code === 'EEXIST'
            ? occupiedReason(item.fileName)
            : `Could not save the file: ${(err as NodeJS.ErrnoException)?.code || String(err)}`,
          stale: false,
          network: false,
        };
      }
    }
    // Drop this track's partial / intermediate files (.part, .webm, .ytdl …).
    try {
      for (const name of fs.readdirSync(tempDir)) {
        fs.rmSync(path.join(tempDir, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    } catch {
      /* the whole temp folder is removed at the end anyway */
    }
    return failure;
  }

  /**
   * Moves earlier downloads to their new playlist position. Two passes through
   * unique temporary names, so swaps and shifted runs never overwrite each other.
   */
  private applyRenames(destination: string, items: PlanItem[], manifest: PlaylistManifest): void {
    const renames = items.filter((item) => item.action === 'rename' && item.from);
    if (!renames.length) return;
    const manifestPath = path.join(destination, MANIFEST_NAME);
    const stamp = randomBytes(6).toString('hex');
    const retryDownload = (item: PlanItem) => {
      item.action = 'download';
      delete manifest.tracks[item.key];
      this.setTrack(item.index, { status: 'pending', fileName: item.fileName, reason: undefined });
    };
    for (const item of renames) {
      manifest.tracks[item.key].target = `~kohada-rename-${stamp}-${item.index}.mp3`;
    }
    this.writeManifest(manifestPath, manifest);
    const staged: { item: PlanItem; staging: string }[] = [];
    for (const item of renames) {
      const track = manifest.tracks[item.key];
      const staging = track.target!;
      delete track.target;
      try {
        if (fs.existsSync(path.join(destination, staging))) throw new Error('staging name taken');
        fs.renameSync(path.join(destination, item.from!), path.join(destination, staging));
        track.file = staging;
        track.target = item.fileName;
        staged.push({ item, staging });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          retryDownload(item);
          continue;
        }
        this.setTrack(item.index, {
          status: 'skipped',
          fileName: item.from!,
          reason: `Already downloaded as "${item.from}" (could not rename: ${(err as NodeJS.ErrnoException)?.code || 'error'})`,
        });
      }
    }
    this.writeManifest(manifestPath, manifest);
    for (const { item, staging } of staged) {
      const track = manifest.tracks[item.key];
      let finalName = item.fileName;
      try {
        if (fs.existsSync(path.join(destination, finalName))) throw new Error('target exists');
        fs.renameSync(path.join(destination, staging), path.join(destination, finalName));
        this.setTrack(item.index, { status: 'renamed', reason: `Renamed from "${item.from}"` });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          retryDownload(item);
          continue;
        }
        // Put it back under its old name rather than lose track of it.
        finalName = item.from!;
        track.target = finalName;
        this.writeManifest(manifestPath, manifest);
        try {
          if (fs.existsSync(path.join(destination, finalName))) throw new Error('old name taken');
          fs.renameSync(path.join(destination, staging), path.join(destination, finalName));
        } catch (restoreErr) {
          if ((restoreErr as NodeJS.ErrnoException).code === 'ENOENT') {
            retryDownload(item);
            continue;
          }
          finalName = staging;
        }
        this.setTrack(item.index, {
          status: 'skipped',
          fileName: finalName,
          reason: `Already downloaded as "${finalName}" (could not rename it)`,
        });
      }
      delete track.target;
      Object.assign(track, { file: finalName, title: item.title, index: item.index });
    }
  }

  private writeManifest(manifestPath: string, manifest: PlaylistManifest): void {
    const tmp = `${manifestPath}.${randomBytes(5).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2), { encoding: 'utf8', flag: 'wx' });
    try {
      fs.renameSync(tmp, manifestPath);
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }
}
