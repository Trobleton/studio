// Reading and writing .kproject / .ksong files (see shareCore.ts), and putting
// their contents on disk. A file from someone else is untrusted: only entries
// that shareCore names are accepted, every audio file must match the checksum
// in the manifest, and nothing is written under a name taken from the zip
// before that name has been checked. No Electron imports (tests/share.test.mjs).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import yauzl from 'yauzl';
import yazl from 'yazl';
import { AUDIO_DIR, collisionName, listAudioRefs, type ShowLike } from './projectCore';
import { copyIntoProject, describeAudioFile, readProject, writeFileAtomic, writeProject } from './projectStore';
import {
  MANIFEST_NAME,
  PackageError,
  applyImport,
  buildPackage,
  checkVersion,
  classifyEntry,
  cleanPalette,
  imageEntry,
  isAudioName,
  isRecord,
  packageToShow,
  parseManifest,
  readShared,
  safeFileName,
  type ApplyResult,
  type AudioSource,
  type BuildOptions,
  type PackageManifest,
  type PackagePalette,
  type ResolvedAudio,
  type SongAction,
} from './shareCore';

const fsp = fs.promises;

const MAX_MANIFEST = 128 * 1024 * 1024;
const MAX_IMAGE = 64 * 1024 * 1024;
const MAX_ENTRIES = 5000;
const PALETTE_DIR = 'palette';
const PALETTE_FILE = 'palette.json';

const errorCode = (error: unknown) => (error as NodeJS.ErrnoException)?.code;

/** Any failure as a sentence for the user. */
export function friendlyError(error: unknown, doing: string): string {
  if (error instanceof PackageError) return error.message;
  const code = errorCode(error);
  if (code === 'ENOSPC') return `There is not enough free disk space to ${doing}.`;
  if (code === 'EACCES' || code === 'EPERM') return `Windows did not allow the app to ${doing}. Choose another folder, such as Documents.`;
  if (code === 'ENOENT') return `Could not ${doing}: a file or folder was not found. It may have been moved.`;
  return `Could not ${doing}: ${error instanceof Error ? error.message : String(error)}`;
}

// ---- Writing ----------------------------------------------------------------------

/** Facts about the audio of every song of a show, keyed by item id. */
export async function gatherAudio(show: ShowLike, ffprobePath?: string | null): Promise<Record<string, AudioSource>> {
  const out: Record<string, AudioSource> = {};
  for (const ref of listAudioRefs(show)) {
    const source: AudioSource = {
      path: ref.path,
      name: ref.path.split(/[\\/]/).pop() || 'song',
      sha256: null,
      bytes: 0,
      duration: ref.songs.find((song) => song.duration !== null)?.duration ?? null,
      exists: false,
    };
    try {
      const facts = await describeAudioFile(ref.path, ffprobePath);
      Object.assign(source, { sha256: facts.sha256, bytes: facts.bytes, exists: true });
    } catch {
      /* missing on this machine: sent by name only */
    }
    for (const song of ref.songs) if (song.id) out[song.id] = source;
  }
  return out;
}

export interface PaletteSource {
  palette: PackagePalette;
  /** guid -> png on this machine */
  files: Record<string, string>;
}

export interface WriteResult {
  path: string;
  bytes: number;
  songs: number;
  included: number;
  /** Songs whose audio does not travel in the file. */
  withoutAudio: string[];
}

export async function writePackage(
  target: string,
  options: Omit<BuildOptions, 'audio' | 'palette'> & { paletteSource?: PaletteSource | null; ffprobePath?: string | null }
): Promise<WriteResult> {
  const { paletteSource, ffprobePath, ...rest } = options;
  const items = Array.isArray(rest.show.items) ? rest.show.items : [];
  const scope = rest.kind === 'song' ? { ...rest.show, audioPath: '', items: items.filter((item) => item?.id === rest.songId) } : rest.show;
  const built = buildPackage({ ...rest, audio: await gatherAudio(scope, ffprobePath), palette: paletteSource?.palette ?? null });
  const { manifest } = built;

  const zip = new yazl.ZipFile();
  const tmp = `${target}.part-${randomBytes(4).toString('hex')}`;
  try {
    // First in the file, so a reader never has to go through the audio to judge it.
    zip.addBuffer(Buffer.from(JSON.stringify(manifest), 'utf8'), MANIFEST_NAME);
    for (const guid of manifest.palette?.images ?? []) {
      zip.addBuffer(await fsp.readFile(paletteSource!.files[guid]), imageEntry(guid), { compress: false });
    }
    // Audio is already compressed; storing it is much faster.
    for (const file of built.files) zip.addFile(file.path, file.entry, { compress: false });
    const failed = new Promise<never>((_resolve, reject) => zip.on('error', reject));
    zip.end();
    const written = pipeline(zip.outputStream, fs.createWriteStream(tmp));
    written.catch(() => {}); // when `failed` wins the race, this one still ends later
    await Promise.race([written, failed]);
    await fsp.rename(tmp, target);
  } catch (error) {
    (zip.outputStream as unknown as { destroy?: () => void }).destroy?.();
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
  const songs = manifest.show.items.filter((item) => item.kind === 'song');
  const without = songs.filter((item) => !manifest.audio[String(item.audioPath)]?.included);
  return {
    path: target,
    bytes: (await fsp.stat(target)).size,
    songs: songs.length,
    included: songs.length - without.length,
    withoutAudio: without.map((item) => item.title || 'Untitled Song'),
  };
}

// ---- Reading -----------------------------------------------------------------------

export interface OpenedPackage {
  file: string;
  manifest: PackageManifest;
  images: string[];
}

interface ZipReader {
  zip: yauzl.ZipFile;
  entries: Map<string, yauzl.Entry>;
  /** The first entry that is not part of this format version. */
  problem: PackageError | null;
}

function openZip(file: string): Promise<yauzl.ZipFile> {
  return new Promise((resolve, reject) => {
    yauzl.open(file, { lazyEntries: true, autoClose: false, validateEntrySizes: true, strictFileNames: true }, (error, zip) =>
      error || !zip ? reject(error) : resolve(zip)
    );
  });
}

/** Opens the zip and lists it. Callers must refuse it when `problem` is set. */
async function listEntries(file: string): Promise<ZipReader> {
  let zip: yauzl.ZipFile;
  try {
    zip = await openZip(file);
  } catch (error) {
    if (errorCode(error)) throw error;
    throw new PackageError(
      'This file cannot be opened. It is either not a Kohada project or song file, or it did not download completely. Ask the sender to send it again.'
    );
  }
  try {
    const entries = new Map<string, yauzl.Entry>();
    let problem: PackageError | null = null;
    if (zip.entryCount > MAX_ENTRIES) throw new PackageError('This file contains far too many entries to be a Kohada file. It was not opened.');
    await new Promise<void>((resolve, reject) => {
      const seen = new Set<string>();
      zip.on('error', () => reject(new PackageError('This file is damaged or contains unsafe file names, so it was not opened. Ask the sender to send it again.')));
      zip.on('end', () => resolve());
      zip.on('entry', (entry: yauzl.Entry) => {
        const name = entry.fileName;
        const kind = classifyEntry(name);
        const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
        if (!kind || mode === 0o120000 || entry.isEncrypted()) {
          problem ??= new PackageError(`This file contains something that does not belong in a Kohada file ("${name.slice(0, 80)}"), so it was not opened. Nothing was changed.`);
          zip.readEntry();
          return;
        }
        if (seen.has(name.toLowerCase())) {
          reject(new PackageError('This file is damaged: it contains the same file twice. Ask the sender to send it again.'));
          return;
        }
        seen.add(name.toLowerCase());
        if (kind !== 'folder') entries.set(name, entry);
        zip.readEntry();
      });
      zip.readEntry();
    });
    return { zip, entries, problem };
  } catch (error) {
    zip.close();
    throw error;
  }
}

/** The entries of a package that openPackage() has accepted before. */
async function readDirectory(file: string): Promise<ZipReader> {
  const reader = await listEntries(file);
  if (!reader.problem) return reader;
  reader.zip.close();
  throw reader.problem;
}

function entryStream(reader: ZipReader, name: string): Promise<NodeJS.ReadableStream> {
  const entry = reader.entries.get(name);
  if (!entry) return Promise.reject(new PackageError(`This file is incomplete: "${name}" is missing from it. Ask the sender to send it again.`));
  return new Promise((resolve, reject) => {
    reader.zip.openReadStream(entry, (error, stream) => (error || !stream ? reject(error) : resolve(stream)));
  });
}

async function readSmall(reader: ZipReader, name: string, limit: number): Promise<Buffer> {
  const entry = reader.entries.get(name);
  if (entry && entry.uncompressedSize > limit) throw new PackageError('This file is unreasonably large inside, so it was not opened.');
  const chunks: Buffer[] = [];
  // validateEntrySizes stops a stream that is longer than the directory claimed.
  for await (const chunk of await entryStream(reader, name)) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** Opens and checks a package. Nothing is written to disk. */
export async function openPackage(file: string): Promise<OpenedPackage> {
  const reader = await listEntries(file);
  try {
    if (!reader.entries.has(MANIFEST_NAME)) throw reader.problem ?? new PackageError('This is not a Kohada project or song file.');
    let raw: unknown;
    try {
      raw = JSON.parse((await readSmall(reader, MANIFEST_NAME, MAX_MANIFEST)).toString('utf8'));
    } catch (error) {
      if (error instanceof PackageError) throw error;
      throw new PackageError('This file is damaged or incomplete. Ask the sender to send it again.');
    }
    // Before judging the entries: a newer format may well contain other ones.
    checkVersion(raw);
    if (reader.problem) throw reader.problem;
    const manifest = parseManifest(raw);
    for (const [name, info] of Object.entries(manifest.audio)) {
      if (!info.included) continue;
      const entry = reader.entries.get(name);
      if (!entry || entry.uncompressedSize !== info.bytes) {
        throw new PackageError(`This file is incomplete: the audio "${info.name}" is missing or cut off. Ask the sender to send it again.`);
      }
    }
    const listed = new Set(Object.keys(manifest.audio).filter((name) => manifest.audio[name].included));
    for (const name of reader.entries.keys()) {
      if (classifyEntry(name) === 'audio' && !listed.has(name)) {
        throw new PackageError(`This file contains audio it does not list ("${name.slice(0, 80)}"), so it was not opened.`);
      }
    }
    const images = (manifest.palette?.images ?? []).filter((guid) => reader.entries.has(imageEntry(guid)));
    return { file, manifest, images };
  } finally {
    reader.zip.close();
  }
}

async function extractAudio(reader: ZipReader, name: string, sha256: string, dest: string): Promise<void> {
  const hash = createHash('sha256');
  const tap = new Transform({
    transform(chunk, _encoding, done) {
      hash.update(chunk);
      done(null, chunk);
    },
  });
  await pipeline(await entryStream(reader, name), tap, fs.createWriteStream(dest, { flags: 'wx' }));
  if (hash.digest('hex') !== sha256) {
    throw new PackageError(`The audio "${name.slice('audio/'.length)}" was damaged on the way. Nothing was changed. Ask the sender to send the file again.`);
  }
}

async function requireSpace(dir: string, bytes: number): Promise<void> {
  try {
    const stat = await fsp.statfs(dir);
    if (stat.bavail * stat.bsize > bytes * 1.05 + 20 * 1024 * 1024) return;
  } catch {
    return; // not reported by this drive; a full disk still fails cleanly
  }
  throw new PackageError(`There is not enough free disk space (${Math.ceil(bytes / 1024 / 1024)} MB needed). Nothing was changed.`);
}

const includedBytes = (pkg: PackageManifest, names: string[]) => names.reduce((sum, name) => sum + pkg.audio[name].bytes, 0);

async function pathExists(target: string): Promise<boolean> {
  return fsp.access(target).then(() => true, () => false);
}

// ---- Opening a package as a project of its own ---------------------------------------

/**
 * Creates `<parent>/<title>` (or "<title> (2)", never an existing folder) with
 * the show, its audio and its palette. The folder appears only when complete.
 * Audio the package does not carry is referenced at <project>/audio/<name>, so
 * dropping the file there, or "Find Missing Audio", completes the project.
 */
export async function createProjectFromPackage(opened: OpenedPackage, parent: string, now = Date.now()): Promise<ShowLike> {
  const pkg = opened.manifest;
  const included = Object.keys(pkg.audio).filter((name) => pkg.audio[name].included);
  await requireSpace(parent, includedBytes(pkg, included));
  const folder = safeFileName(pkg.show.title, 'Shared Show');
  const staging = path.join(parent, `.kohada-import-${randomBytes(6).toString('hex')}`);
  const reader = await readDirectory(opened.file);
  try {
    await fsp.mkdir(path.join(staging, AUDIO_DIR), { recursive: true });
    for (const name of included) {
      await extractAudio(reader, name, pkg.audio[name].sha256!, path.join(staging, AUDIO_DIR, pkg.audio[name].name));
    }
    if (pkg.palette) await writePalette(reader, opened, staging);
    const show = packageToShow(pkg, `show_${randomUUID()}`, (entry) => path.join(staging, AUDIO_DIR, pkg.audio[entry].name), now);
    await writeProject(staging, show, { now });
    for (let attempt = 1; attempt < 1000; attempt++) {
      const target = path.join(parent, attempt === 1 ? folder : `${folder} (${attempt})`);
      if (await pathExists(target)) continue;
      await renameFolder(staging, target);
      return await readProject(target);
    }
    throw new PackageError('Choose another folder: this one already holds too many copies of the project.');
  } catch (error) {
    await fsp.rm(staging, { recursive: true, force: true }).catch(() => {});
    throw error;
  } finally {
    reader.zip.close();
  }
}

/** Virus scanners briefly hold freshly written files on Windows. */
async function renameFolder(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fsp.rename(from, to);
    } catch (error) {
      if (attempt >= 8 || !['EPERM', 'EBUSY', 'EACCES'].includes(String(errorCode(error)))) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
}

// ---- Bringing songs into an existing project -------------------------------------------

export interface ImportChoice {
  songId: string;
  action: SongAction;
  targetId?: string | null;
}

/**
 * Copies the audio that is needed into the project and returns the changed
 * show. The project file is not written: the result goes into the editor as an
 * unsaved, undoable change. No existing audio file is overwritten.
 */
export async function importIntoShow(
  opened: OpenedPackage,
  show: ShowLike,
  projectDir: string,
  choices: ImportChoice[]
): Promise<ApplyResult> {
  const pkg = opened.manifest;
  const active = choices.filter((choice) => choice.action !== 'skip');
  const songs = new Map(pkg.show.items.map((item) => [item.id, item]));
  const local = await gatherAudio(show);
  const byHash = new Map(Object.values(local).filter((source) => source.sha256).map((source) => [source.sha256, source]));
  const need = [...new Set(active.map((choice) => String(songs.get(choice.songId)?.audioPath || '')))].filter(
    (name) => name && pkg.audio[name].included && !byHash.has(pkg.audio[name].sha256)
  );
  await requireSpace(projectDir, includedBytes(pkg, need) * 2);

  const scratch = await fsp.mkdtemp(path.join(os.tmpdir(), 'kohada-import-'));
  const copied = new Map<string, string>();
  try {
    if (need.length) {
      const reader = await readDirectory(opened.file);
      try {
        // All of them are checked before the first one enters the project.
        for (const name of need) await extractAudio(reader, name, pkg.audio[name].sha256!, path.join(scratch, pkg.audio[name].name));
      } finally {
        reader.zip.close();
      }
      for (const name of need) copied.set(name, (await copyIntoProject(projectDir, path.join(scratch, pkg.audio[name].name))).path);
    }
    const resolved: Record<string, ResolvedAudio> = {};
    for (const choice of active) {
      const theirs = songs.get(choice.songId);
      const name = String(theirs?.audioPath || '');
      if (!theirs || !name) continue;
      const info = pkg.audio[name];
      const target = choice.action === 'replace' ? local[choice.targetId ?? theirs.id] : undefined;
      const known = info.sha256 ? byHash.get(info.sha256) : undefined;
      let file: string;
      let verified = true;
      // The target's own file wins over an identical copy elsewhere in the show.
      if (target?.sha256 && target.sha256 === info.sha256) file = target.path;
      else if (known) file = known.path;
      else if (copied.has(name)) file = copied.get(name)!;
      else if (target) {
        // Their audio did not come along: keep the file that is here.
        file = target.path;
        verified = !info.sha256 || !target.sha256;
      } else file = await freeAudioPath(projectDir, info.name);
      resolved[choice.songId] = { path: file, name: path.basename(file), verified };
    }
    return applyImport(show, pkg, active, resolved, () => `song_${Date.now()}_${randomBytes(3).toString('hex')}`);
  } finally {
    await fsp.rm(scratch, { recursive: true, force: true }).catch(() => {});
  }
}

/** Where a file that is still to come belongs: a name in <project>/audio nothing else uses. */
async function freeAudioPath(projectDir: string, name: string): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    const target = path.join(path.resolve(projectDir), AUDIO_DIR, collisionName(name, attempt));
    if (!(await pathExists(target))) return target;
  }
}

// ---- Palette folder of a received project ------------------------------------------------

async function writePalette(reader: ZipReader, opened: OpenedPackage, projectDir: string): Promise<void> {
  const palette = opened.manifest.palette!;
  const dir = path.join(projectDir, PALETTE_DIR);
  await fsp.mkdir(dir, { recursive: true });
  const images: string[] = [];
  for (const guid of opened.images) {
    const png = await readSmall(reader, imageEntry(guid), MAX_IMAGE);
    if (png.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new PackageError('This file contains a preview picture that is not a PNG image, so it was not opened.');
    await fsp.writeFile(path.join(dir, `${guid}.png`), png);
    images.push(guid);
  }
  await writeFileAtomic(path.join(dir, PALETTE_FILE), JSON.stringify(cleanPalette({ ...palette, images })));
}

/** The light palette a project was received with, or null. */
export async function readProjectPalette(projectDir: string): Promise<PaletteSource | null> {
  try {
    const dir = path.join(projectDir, PALETTE_DIR);
    const palette = cleanPalette(JSON.parse(await fsp.readFile(path.join(dir, PALETTE_FILE), 'utf8')));
    if (!palette) return null;
    return { palette, files: Object.fromEntries(palette.images.map((guid) => [guid, path.join(dir, `${guid}.png`)])) };
  } catch {
    return null;
  }
}

/** Save As of a received project takes its palette along. */
export async function copyProjectPalette(fromDir: string, toDir: string): Promise<void> {
  const source = await readProjectPalette(fromDir);
  if (!source) return;
  await fsp.cp(path.join(fromDir, PALETTE_DIR), path.join(toDir, PALETTE_DIR), { recursive: true, force: false, errorOnExist: false });
}

// ---- Relinking missing audio -----------------------------------------------------------------

export interface MissingAudio {
  songId: string;
  title: string;
  /** File name to look for. */
  name: string;
  sha256: string | null;
}

export async function listMissingAudio(show: ShowLike): Promise<MissingAudio[]> {
  const shared = readShared(show);
  const out: MissingAudio[] = [];
  for (const item of Array.isArray(show.items) ? show.items : []) {
    if (!isRecord(item) || item.kind !== 'song') continue;
    const ref = typeof item.audioPath === 'string' ? item.audioPath : '';
    if (ref && (await fsp.stat(ref).then((stat) => stat.isFile(), () => false))) continue;
    const known = shared.songs[String(item.id)]?.audio;
    // The remembered checksum is only about this song if it still points at that file.
    const applies = known && (!ref || path.basename(ref) === known.name || item.audioName === known.name);
    out.push({
      songId: String(item.id),
      title: String(item.title || 'Untitled Song'),
      name: known?.name || path.basename(ref) || String(item.audioName || ''),
      sha256: applies ? known.sha256 : null,
    });
  }
  return out;
}

export interface FoundAudio {
  songId: string;
  path: string;
  name: string;
  /** Verified to be the very same file; otherwise the name matched or the user picked it. */
  exact: boolean;
}

/** Looks through a folder (and its subfolders, within reason) for the missing files. */
export async function searchAudio(missing: MissingAudio[], root: string): Promise<Array<{ songId: string; path: string; exact: boolean }>> {
  const files: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    const entries = await fsp.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (files.length >= 20000) return;
      const full = path.join(dir, entry.name);
      if (entry.isFile() && isAudioName(entry.name)) files.push(full);
      else if (entry.isDirectory() && depth < 5 && !entry.name.startsWith('.')) await walk(full, depth + 1);
    }
  };
  await walk(root, 0);
  const found = new Map<string, { path: string; exact: boolean }>();
  // Same name first: usually right, and saves reading everything else.
  const named = (want: MissingAudio) => files.filter((file) => path.basename(file).toLowerCase() === want.name.toLowerCase());
  const hashOf = async (file: string) => describeAudioFile(file).then((facts) => facts.sha256, () => null);
  for (const want of missing) {
    for (const file of named(want)) {
      if (want.sha256 && (await hashOf(file)) === want.sha256) found.set(want.songId, { path: file, exact: true });
      if (found.get(want.songId)?.exact) break;
    }
  }
  const pending = new Map(missing.filter((want) => want.sha256 && !found.has(want.songId)).map((want) => [want.sha256!, true]));
  if (pending.size) {
    for (const file of files) {
      const hash = await hashOf(file);
      if (!hash || !pending.has(hash)) continue;
      for (const want of missing) if (want.sha256 === hash && !found.has(want.songId)) found.set(want.songId, { path: file, exact: true });
      pending.delete(hash);
      if (!pending.size) break;
    }
  }
  for (const want of missing) {
    const candidate = found.has(want.songId) ? undefined : named(want)[0];
    if (candidate) found.set(want.songId, { path: candidate, exact: false });
  }
  return [...found].map(([songId, value]) => ({ songId, ...value }));
}

/** Copies found files into the project (or uses them in place when no project is open). */
export async function linkAudio(
  found: Array<{ songId: string; path: string; exact: boolean }>,
  projectDir: string | null
): Promise<FoundAudio[]> {
  const out: FoundAudio[] = [];
  for (const entry of found) {
    const file = projectDir ? (await copyIntoProject(projectDir, entry.path)).path : entry.path;
    out.push({ songId: entry.songId, path: file, name: path.basename(file), exact: entry.exact });
  }
  return out;
}

export async function hashMatches(file: string, sha256: string | null): Promise<boolean> {
  return !!sha256 && (await describeAudioFile(file)).sha256 === sha256;
}
