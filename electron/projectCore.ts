// Pure logic of the self-contained project folder. No file access, no Electron:
// everything here is unit-tested from tests/project.test.mjs.
//
// Layout on disk (this is an interface other tools read; see README):
//
//   <ProjectFolder>/
//     show.kshow.json   the project file (fixed name)
//     audio/            every audio file the show uses
//     exports/          reserved for export output, created on demand
//
// In the project file, audio inside the folder is referenced relative to the
// project folder with forward slashes ("audio/01 - Song.mp3"). In memory the
// app keeps absolute paths: showFromDisk() resolves, showToDisk() relativises.
import path from 'node:path';

export const PROJECT_FILE = 'show.kshow.json';
export const AUDIO_DIR = 'audio';
export const EXPORTS_DIR = 'exports';
export const PROJECT_FORMAT = 1;

/** Fields that only exist at runtime and must never be written to disk. */
export const RUNTIME_FIELDS = ['projectDir', 'projectMissing', 'projectProblem'];

export interface PathApi {
  resolve: (...parts: string[]) => string;
  relative: (from: string, to: string) => string;
  isAbsolute: (p: string) => boolean;
  join: (...parts: string[]) => string;
  basename: (p: string, ext?: string) => string;
  extname: (p: string) => string;
  dirname: (p: string) => string;
  sep: string;
}

export interface ShowLike {
  id?: string;
  title?: string;
  updatedAt?: number;
  audioPath?: unknown;
  items?: unknown;
  [key: string]: unknown;
}

export interface AudioFileInfo {
  sha256: string;
  bytes: number;
  duration: number | null;
  sampleRate: number | null;
  channels: number | null;
}

export interface RegistryEntry {
  dir: string;
  id?: string;
  title?: string;
  updatedAt?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** True for "C:\x", "C:/x", "\\server\share" and "/x" on every platform. */
export function isAbsoluteRef(ref: string): boolean {
  return /^[a-zA-Z]:[\\/]/.test(ref) || ref.startsWith('\\\\') || ref.startsWith('/');
}

/**
 * Forward-slash path of `target` relative to `root`, or null when `target` is
 * not strictly inside `root`. Drive letters and (on Windows) names compare
 * case-insensitively; "C:\Proj" is not a parent of "C:\Project2".
 */
export function toProjectRelative(root: string, target: string, p: PathApi = path): string | null {
  if (!root || !target) return null;
  const rel = p.relative(p.resolve(root), p.resolve(target));
  if (!rel || p.isAbsolute(rel) || isAbsoluteRef(rel)) return null;
  const parts = rel.split(/[\\/]/);
  if (parts[0] === '..') return null;
  return parts.join('/');
}

export function isInsideProject(root: string, target: string, p: PathApi = path): boolean {
  return toProjectRelative(root, target, p) !== null;
}

/** Absolute path for a reference stored in a project file. Absolute refs (external audio) pass through. */
export function fromProjectRelative(root: string, ref: string, p: PathApi = path): string {
  if (!ref) return ref;
  if (isAbsoluteRef(ref) || p.isAbsolute(ref)) return ref;
  return p.resolve(root, ...ref.split(/[\\/]/));
}

/** Same folder? (normalised, case-insensitive on Windows-style paths) */
export function sameDir(a: string, b: string, p: PathApi = path): boolean {
  if (!a || !b) return false;
  const ra = p.resolve(a);
  const rb = p.resolve(b);
  if (ra === rb) return true;
  const windowsLike = p.sep === '\\';
  return windowsLike && ra.toLowerCase() === rb.toLowerCase();
}

/**
 * Applies `fn` to every audio reference of a show: each item's `audioPath`
 * and the legacy top-level `audioPath` (single-song shows / active-song mirror).
 * Returns a new show; the input is not modified. Nothing else is touched, so
 * item ids, order, titles and cues pass through unchanged.
 */
export function mapShowAudioPaths<T extends ShowLike>(show: T, fn: (ref: string) => string): T {
  const next: ShowLike = { ...show };
  if (typeof show.audioPath === 'string' && show.audioPath) next.audioPath = fn(show.audioPath);
  if (Array.isArray(show.items)) {
    next.items = show.items.map((item) =>
      isRecord(item) && typeof item.audioPath === 'string' && item.audioPath
        ? { ...item, audioPath: fn(item.audioPath) }
        : item
    );
  }
  return next as T;
}

export interface AudioRef {
  /** The reference as stored on the show (absolute in memory). */
  path: string;
  /** Songs that use it. More than one song may share a file. */
  songs: Array<{ id: string; title: string; duration: number | null }>;
  /** True when only the legacy top-level field references it. */
  topLevel: boolean;
}

/** Unique audio references of a show, in run order, with the songs using each. */
export function listAudioRefs(show: ShowLike, p: PathApi = path): AudioRef[] {
  const out: AudioRef[] = [];
  const find = (ref: string) =>
    out.find((entry) => entry.path === ref || (isAbsoluteRef(ref) && sameDir(entry.path, ref, p)));
  if (Array.isArray(show.items)) {
    for (const item of show.items) {
      if (!isRecord(item) || typeof item.audioPath !== 'string' || !item.audioPath) continue;
      let entry = find(item.audioPath);
      if (!entry) {
        entry = { path: item.audioPath, songs: [], topLevel: false };
        out.push(entry);
      }
      const duration = typeof item.duration === 'number' && item.duration > 0 ? item.duration : null;
      entry.songs.push({
        id: String(item.id ?? ''),
        title: String(item.title || item.audioName || 'Untitled song'),
        duration,
      });
    }
  }
  if (typeof show.audioPath === 'string' && show.audioPath && !find(show.audioPath)) {
    const duration = typeof show.duration === 'number' && show.duration > 0 ? show.duration : null;
    out.push({
      path: show.audioPath,
      songs: [{ id: '', title: String(show.title || 'Show audio'), duration }],
      topLevel: true,
    });
  }
  return out;
}

/** Audio references that are not inside the project folder. */
export function externalAudioRefs(show: ShowLike, root: string, p: PathApi = path): AudioRef[] {
  return listAudioRefs(show, p).filter((ref) => !isInsideProject(root, ref.path, p));
}

/**
 * The object written to show.kshow.json: runtime fields removed, in-project
 * audio relative with forward slashes, external audio left absolute,
 * `projectFormat` set and the `audioFiles` table attached.
 */
export function showToDisk(
  show: ShowLike,
  root: string,
  audioFiles: Record<string, AudioFileInfo> = {},
  p: PathApi = path
): ShowLike {
  const clean: ShowLike = {};
  for (const [key, value] of Object.entries(show)) {
    if (RUNTIME_FIELDS.includes(key) || key === 'projectFormat' || key === 'audioFiles') continue;
    clean[key] = value;
  }
  const relativised = mapShowAudioPaths(clean, (ref) => {
    if (!isAbsoluteRef(ref) && !p.isAbsolute(ref)) return ref.split('\\').join('/');
    return toProjectRelative(root, ref, p) ?? ref;
  });
  return { projectFormat: PROJECT_FORMAT, ...relativised, audioFiles };
}

/**
 * The in-memory show for a parsed show.kshow.json found in `root`: audio
 * references absolute, `projectDir` attached, the on-disk-only fields dropped.
 */
export function showFromDisk(raw: unknown, root: string, p: PathApi = path): ShowLike {
  if (!isRecord(raw)) throw new Error('The project file does not contain a show.');
  const { projectFormat, audioFiles: _audioFiles, ...rest } = raw;
  if (typeof projectFormat === 'number' && projectFormat > PROJECT_FORMAT) {
    throw new Error(
      `This project was saved by a newer version of Kohada Show Studio (format ${projectFormat}).`
    );
  }
  const resolved = mapShowAudioPaths(rest as ShowLike, (ref) => fromProjectRelative(root, ref, p));
  return { ...resolved, projectDir: p.resolve(root) };
}

/** "Song.mp3" -> attempt 1 "Song.mp3", attempt 2 "Song (2).mp3", ... */
export function collisionName(fileName: string, attempt: number, p: PathApi = path): string {
  if (attempt <= 1) return fileName;
  const ext = p.extname(fileName);
  const base = ext ? fileName.slice(0, -ext.length) : fileName;
  return `${base} (${attempt})${ext}`;
}

/** Rewrites audio references through an old-path -> new-path map (exact match, then case-insensitive). */
export function applyPathMap<T extends ShowLike>(show: T, map: Record<string, string>): T {
  const keys = Object.keys(map);
  if (!keys.length) return show;
  const lower = new Map(keys.map((key) => [key.toLowerCase(), map[key]]));
  return mapShowAudioPaths(show, (ref) => map[ref] ?? lower.get(ref.toLowerCase()) ?? ref);
}

// ---- Registry of known project folders (config.json "projects") ----------

export function normalizeRegistry(raw: unknown): RegistryEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: RegistryEntry[] = [];
  for (const value of raw) {
    const entry: RegistryEntry | null =
      typeof value === 'string'
        ? { dir: value }
        : isRecord(value) && typeof value.dir === 'string'
          ? {
              dir: value.dir,
              ...(typeof value.id === 'string' ? { id: value.id } : {}),
              ...(typeof value.title === 'string' ? { title: value.title } : {}),
              ...(typeof value.updatedAt === 'number' ? { updatedAt: value.updatedAt } : {}),
            }
          : null;
    if (!entry || !entry.dir || !isAbsoluteRef(entry.dir)) continue;
    out.push(entry);
  }
  return out;
}

/** Adds or refreshes one folder. One entry per folder; other folders are kept in order. */
export function registryUpsert(
  list: RegistryEntry[],
  entry: RegistryEntry,
  p: PathApi = path
): RegistryEntry[] {
  const dir = p.resolve(entry.dir);
  const rest = list.filter((existing) => !sameDir(existing.dir, dir, p));
  const previous = list.find((existing) => sameDir(existing.dir, dir, p));
  return [{ ...previous, ...entry, dir }, ...rest];
}

export function registryRemove(list: RegistryEntry[], dir: string, p: PathApi = path): RegistryEntry[] {
  return list.filter((existing) => !sameDir(existing.dir, dir, p));
}

export function registryHas(list: RegistryEntry[], dir: string, p: PathApi = path): boolean {
  return list.some((existing) => sameDir(existing.dir, dir, p));
}

/**
 * Launcher list: every project (readable or missing) plus the legacy library
 * shows. A legacy show whose id is also a readable project is hidden: the
 * project wins. Newest first; missing projects last.
 */
export function mergeLibrary(projects: ShowLike[], legacy: ShowLike[]): ShowLike[] {
  const projectIds = new Set(
    projects.filter((entry) => !entry.projectMissing && entry.id).map((entry) => entry.id)
  );
  const shows = [...projects.filter((e) => !e.projectMissing), ...legacy.filter((e) => !projectIds.has(e.id))];
  shows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return [...shows, ...projects.filter((e) => e.projectMissing)];
}

export function missingProjectEntry(entry: RegistryEntry, problem: string, p: PathApi = path): ShowLike {
  return {
    id: `missing:${p.resolve(entry.dir).toLowerCase()}`,
    title: entry.title || p.basename(entry.dir) || 'Project',
    items: [],
    updatedAt: entry.updatedAt || 0,
    projectDir: p.resolve(entry.dir),
    projectMissing: true,
    projectProblem: problem,
  };
}
