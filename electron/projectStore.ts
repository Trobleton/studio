// File operations of the project folder: reading and atomically writing
// show.kshow.json, copying audio in, collecting external audio, and the
// registry of known project folders in config.json. Main-process only, no
// Electron imports (unit-tested from tests/project.test.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import {
  AUDIO_DIR,
  PROJECT_FILE,
  applyPathMap,
  collisionName,
  externalAudioRefs,
  isInsideProject,
  listAudioRefs,
  mergeLibrary,
  missingProjectEntry,
  normalizeRegistry,
  registryRemove,
  registryUpsert,
  showFromDisk,
  showToDisk,
  toProjectRelative,
  type AudioFileInfo,
  type RegistryEntry,
  type ShowLike,
} from './projectCore';
import { probeAudioFile } from './audioProbe';

const fsp = fs.promises;

export function projectFilePath(dir: string): string {
  return path.join(dir, PROJECT_FILE);
}

async function exists(target: string): Promise<boolean> {
  try {
    await fsp.access(target);
    return true;
  } catch {
    return false;
  }
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fsp.rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 5 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw error;
      await new Promise((resolve) => setTimeout(resolve, 60 * (attempt + 1)));
    }
  }
}

/** Writes via a temp file in the same folder + rename, so a crash never leaves a half-written file. */
export async function writeFileAtomic(target: string, content: string): Promise<void> {
  const tmp = `${target}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    const handle = await fsp.open(tmp, 'w');
    try {
      await handle.writeFile(content, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await renameWithRetry(tmp, target);
  } catch (error) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
}

export function hashFile(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

// ---- Per-file facts (hash, size, real sample rate / channels) -------------

interface CachedFacts {
  bytes: number;
  mtimeMs: number;
  sha256: string;
  sampleRate: number | null;
  channels: number | null;
}
const factsCache = new Map<string, CachedFacts>();

/** Hash, size and format of one file. Re-read whenever the file's size or modified time changes. */
export async function describeAudioFile(
  file: string,
  ffprobePath?: string | null
): Promise<Omit<AudioFileInfo, 'duration'>> {
  const stat = await fsp.stat(file);
  const key = path.resolve(file).toLowerCase();
  const cached = factsCache.get(key);
  if (cached && cached.bytes === stat.size && cached.mtimeMs === stat.mtimeMs) {
    return { sha256: cached.sha256, bytes: cached.bytes, sampleRate: cached.sampleRate, channels: cached.channels };
  }
  const [sha256, format] = await Promise.all([hashFile(file), probeAudioFile(file, ffprobePath)]);
  const facts = { bytes: stat.size, mtimeMs: stat.mtimeMs, sha256, ...format };
  factsCache.set(key, facts);
  return { sha256, bytes: stat.size, sampleRate: format.sampleRate, channels: format.channels };
}

/**
 * The `audioFiles` table of a project file: one entry per audio file inside
 * the project folder that the show references, keyed by its relative path.
 * A file that is missing on disk gets no entry.
 */
export async function buildAudioTable(
  dir: string,
  show: ShowLike,
  ffprobePath?: string | null
): Promise<Record<string, AudioFileInfo>> {
  const table: Record<string, AudioFileInfo> = {};
  for (const ref of listAudioRefs(show)) {
    const rel = toProjectRelative(dir, ref.path);
    if (!rel || table[rel]) continue;
    try {
      const facts = await describeAudioFile(ref.path, ffprobePath);
      const duration = ref.songs.find((song) => song.duration !== null)?.duration ?? null;
      table[rel] = { ...facts, duration };
    } catch {
      /* missing or unreadable: no entry */
    }
  }
  return table;
}

// ---- Project file ----------------------------------------------------------

export async function readProject(dir: string): Promise<ShowLike> {
  const raw = JSON.parse(await fsp.readFile(projectFilePath(dir), 'utf8'));
  return showFromDisk(raw, dir);
}

export interface WriteProjectOptions {
  ffprobePath?: string | null;
  now?: number;
}

/** Saves `show` as <dir>/show.kshow.json. Returns the in-memory (absolute-path) show that was saved. */
export async function writeProject(
  dir: string,
  show: ShowLike,
  options: WriteProjectOptions = {}
): Promise<ShowLike> {
  const root = path.resolve(dir);
  await fsp.mkdir(path.join(root, AUDIO_DIR), { recursive: true });
  const toSave: ShowLike = {
    ...show,
    id: show.id || `show_${Date.now()}`,
    updatedAt: options.now ?? Date.now(),
  };
  const table = await buildAudioTable(root, toSave, options.ffprobePath);
  const disk = showToDisk(toSave, root, table);
  await writeFileAtomic(projectFilePath(root), JSON.stringify(disk, null, 2));
  return showFromDisk(JSON.parse(JSON.stringify(disk)), root);
}

export interface FolderInspection {
  exists: boolean;
  isDirectory: boolean;
  entryCount: number;
  project: { id: string; title: string } | null;
  unreadableProject: boolean;
}

export async function inspectFolder(dir: string): Promise<FolderInspection> {
  const result: FolderInspection = {
    exists: false,
    isDirectory: false,
    entryCount: 0,
    project: null,
    unreadableProject: false,
  };
  try {
    const stat = await fsp.stat(dir);
    result.exists = true;
    result.isDirectory = stat.isDirectory();
    if (!result.isDirectory) return result;
    result.entryCount = (await fsp.readdir(dir)).length;
  } catch {
    return result;
  }
  if (await exists(projectFilePath(dir))) {
    try {
      const raw = JSON.parse(await fsp.readFile(projectFilePath(dir), 'utf8'));
      result.project = { id: String(raw?.id ?? ''), title: String(raw?.title ?? '') };
    } catch {
      result.unreadableProject = true;
    }
  }
  return result;
}

// ---- Copying audio ---------------------------------------------------------

export type CopyStatus = 'in-project' | 'copied' | 'reused';

export interface CopyResult {
  status: CopyStatus;
  /** Absolute path the show should reference. */
  path: string;
  /** True when the copy had to take a " (2)"-style name because a different file had the name. */
  renamed: boolean;
}

// One copy at a time: keeps collision checks race-free and the disk calm.
let copyQueue: Promise<unknown> = Promise.resolve();
function queued<T>(task: () => Promise<T>): Promise<T> {
  const result = copyQueue.then(task, task);
  copyQueue = result.catch(() => {});
  return result;
}

async function sameBytes(a: string, b: string): Promise<boolean> {
  const [sa, sb] = await Promise.all([fsp.stat(a), fsp.stat(b)]);
  if (!sa.isFile() || !sb.isFile() || sa.size !== sb.size) return false;
  const [ha, hb] = await Promise.all([hashFile(a), hashFile(b)]);
  return ha === hb;
}

/**
 * Copies `source` to `<destDir>/<fileName>` without ever overwriting:
 * an identical existing file is reused, a different one keeps its name and
 * the new file gets " (2)", " (3)", ... The bytes are written under a
 * temporary name and renamed when complete, so a crash cannot leave a
 * truncated file under a name a show references.
 */
async function copyNoOverwrite(source: string, destDir: string, fileName: string): Promise<CopyResult> {
  const sourceStat = await fsp.stat(source);
  if (!sourceStat.isFile()) throw new Error('Not a file');
  await fsp.mkdir(destDir, { recursive: true });
  for (let attempt = 1; attempt < 1000; attempt++) {
    const dest = path.join(destDir, collisionName(fileName, attempt));
    if (await exists(dest)) {
      if (await sameBytes(source, dest).catch(() => false)) {
        return { status: 'reused', path: dest, renamed: attempt > 1 };
      }
      continue;
    }
    const tmp = `${dest}.part-${randomBytes(4).toString('hex')}`;
    try {
      await fsp.copyFile(source, tmp);
      if ((await fsp.stat(tmp)).size !== sourceStat.size) throw new Error('The copy is incomplete');
      await renameWithRetry(tmp, dest);
    } catch (error) {
      await fsp.rm(tmp, { force: true }).catch(() => {});
      throw error;
    }
    return { status: 'copied', path: dest, renamed: attempt > 1 };
  }
  throw new Error('Too many files with the same name');
}

/**
 * Makes `source` available inside the project. A file already anywhere inside
 * the project folder is referenced in place; anything else is copied into
 * <project>/audio/. Existing files are never overwritten, renamed or deleted.
 */
export function copyIntoProject(projectDir: string, source: string): Promise<CopyResult> {
  return queued(async () => {
    const root = path.resolve(projectDir);
    const src = path.resolve(source);
    if (isInsideProject(root, src)) {
      await fsp.stat(src);
      return { status: 'in-project', path: src, renamed: false };
    }
    return copyNoOverwrite(src, path.join(root, AUDIO_DIR), path.basename(src));
  });
}

export interface ExternalScan {
  files: Array<{ path: string; exists: boolean; bytes: number; songs: string[] }>;
  totalBytes: number;
  missing: number;
}

/** What "Collect files" would copy: the external files, their sizes, and which are missing. */
export async function scanExternalAudio(projectDir: string, show: ShowLike): Promise<ExternalScan> {
  const scan: ExternalScan = { files: [], totalBytes: 0, missing: 0 };
  for (const ref of externalAudioRefs(show, projectDir)) {
    let bytes = 0;
    let found = false;
    try {
      const stat = await fsp.stat(ref.path);
      found = stat.isFile();
      bytes = found ? stat.size : 0;
    } catch {
      /* missing */
    }
    scan.files.push({ path: ref.path, exists: found, bytes, songs: ref.songs.map((song) => song.title) });
    scan.totalBytes += bytes;
    if (!found) scan.missing++;
  }
  return scan;
}

export interface CollectResultRow {
  songId: string;
  title: string;
  source: string;
  status: 'copied' | 'reused' | 'missing' | 'failed';
  dest?: string;
  renamed?: boolean;
  error?: string;
}

export interface CollectOutcome {
  /** Old absolute path -> new absolute path, for every file that is now in the project. */
  pathMap: Record<string, string>;
  /** One row per song (a file shared by two songs gives two rows, one copy). */
  results: CollectResultRow[];
}

async function transferAll(
  refs: ReturnType<typeof listAudioRefs>,
  transfer: (source: string) => Promise<CopyResult>
): Promise<CollectOutcome> {
  const outcome: CollectOutcome = { pathMap: {}, results: [] };
  for (const ref of refs) {
    let row: Omit<CollectResultRow, 'songId' | 'title'>;
    try {
      const copied = await transfer(ref.path);
      outcome.pathMap[ref.path] = copied.path;
      row = {
        source: ref.path,
        status: copied.status === 'copied' ? 'copied' : 'reused',
        dest: copied.path,
        renamed: copied.renamed,
      };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      row =
        code === 'ENOENT' || code === 'ENOTDIR'
          ? { source: ref.path, status: 'missing', error: 'The file was not found at this location.' }
          : { source: ref.path, status: 'failed', error: (error as Error).message };
    }
    for (const song of ref.songs) outcome.results.push({ songId: song.id, title: song.title, ...row });
  }
  return outcome;
}

/** Copies every external audio file of `show` into <project>/audio/. Missing or failing files are reported, not fatal. */
export function collectExternalAudio(projectDir: string, show: ShowLike): Promise<CollectOutcome> {
  return transferAll(externalAudioRefs(show, projectDir), (source) => copyIntoProject(projectDir, source));
}

/**
 * Save As of an existing project into another folder: every audio file that
 * lives inside the old project folder is copied to the same relative place in
 * the new one, so the new folder is complete. The old folder is not modified.
 */
export function copyProjectAudio(fromDir: string, toDir: string, show: ShowLike): Promise<CollectOutcome> {
  const from = path.resolve(fromDir);
  const to = path.resolve(toDir);
  const refs = listAudioRefs(show).filter(
    (ref) => isInsideProject(from, ref.path) && !isInsideProject(to, ref.path)
  );
  return transferAll(refs, (source) =>
    queued(async () => {
      const rel = toProjectRelative(from, source) as string;
      const target = path.join(to, ...rel.split('/'));
      return copyNoOverwrite(path.resolve(source), path.dirname(target), path.basename(target));
    })
  );
}

export { applyPathMap };

// ---- Registry (config.json "projects") and the launcher list ---------------

export function readConfigFile(configPath: string): Record<string, unknown> {
  try {
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    }
  } catch (error) {
    console.error('Config read error:', error);
  }
  return {};
}

let configQueue: Promise<unknown> = Promise.resolve();

/** Read-modify-write of only the `projects` key; every other setting is preserved as found on disk. */
export function updateRegistry(
  configPath: string,
  change: (list: RegistryEntry[]) => RegistryEntry[]
): Promise<RegistryEntry[]> {
  const result = configQueue.then(async () => {
    const cfg = readConfigFile(configPath);
    const next = change(normalizeRegistry(cfg.projects));
    await writeFileAtomic(configPath, JSON.stringify({ ...cfg, projects: next }, null, 2));
    return next;
  });
  configQueue = result.catch(() => {});
  return result;
}

export function readRegistry(configPath: string): RegistryEntry[] {
  return normalizeRegistry(readConfigFile(configPath).projects);
}

export function registerProject(configPath: string, show: ShowLike, dir: string): Promise<RegistryEntry[]> {
  return updateRegistry(configPath, (list) =>
    registryUpsert(list, {
      dir: path.resolve(dir),
      id: typeof show.id === 'string' ? show.id : undefined,
      title: typeof show.title === 'string' ? show.title : undefined,
      updatedAt: typeof show.updatedAt === 'number' ? show.updatedAt : undefined,
    })
  );
}

export function forgetProject(configPath: string, dir: string): Promise<RegistryEntry[]> {
  return updateRegistry(configPath, (list) => registryRemove(list, dir));
}

function readLegacyShows(showsDir: string): ShowLike[] {
  const shows: ShowLike[] = [];
  let files: string[] = [];
  try {
    files = fs.readdirSync(showsDir).filter((name) => name.endsWith('.kshow.json'));
  } catch {
    return shows;
  }
  for (const file of files) {
    try {
      shows.push(JSON.parse(fs.readFileSync(path.join(showsDir, file), 'utf8')) as ShowLike);
    } catch (error) {
      console.error('Failed reading show', file, error);
    }
  }
  return shows;
}

/**
 * Everything the launcher lists: registered projects (audio paths absolute,
 * `projectDir` set; unreachable ones flagged `projectMissing`) and the legacy
 * library shows from <data>/shows that have not become a project.
 */
export async function listLibrary(configPath: string, showsDir: string): Promise<ShowLike[]> {
  const projects: ShowLike[] = [];
  for (const entry of readRegistry(configPath)) {
    try {
      projects.push(await readProject(entry.dir));
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const problem =
        code === 'ENOENT' || code === 'ENOTDIR'
          ? 'The project folder or its show.kshow.json was not found.'
          : `show.kshow.json could not be read: ${(error as Error).message}`;
      projects.push(missingProjectEntry(entry, problem));
    }
  }
  return mergeLibrary(projects, readLegacyShows(showsDir));
}
