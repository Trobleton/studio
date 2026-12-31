// Pure logic of the two shareable files a person can send to someone else:
//
//   <Show>.kproject   a whole show, handed over to be continued elsewhere
//   <Song>.ksong      one song, to be edited by someone and brought back
//
// Both are the same thing: a zip holding a manifest (kohada-package.json), the
// audio (optional) and the light palette the cues were programmed against.
// No file access here; electron/sharePackage.ts reads and writes the files.
//
// This is NOT the .kshowbundle venue export (electron/bundleExporter.ts), which
// is a compiled one-way format that cannot be edited again.
//
// How an edited song finds its way back: item ids are permanent, so the song is
// matched by id. The package also carries `base` (the song as the sender
// received it) and `lineage` (fingerprints of its earlier versions), so the
// receiving side can tell "only they edited this" from "both of you did"
// without having recorded anything when the song was sent.
import { createHash } from 'node:crypto';
import { PROJECT_FORMAT, RUNTIME_FIELDS, type ShowLike } from './projectCore';

export const PACKAGE_FORMAT = 1;
export const MANIFEST_NAME = 'kohada-package.json';
export const PROJECT_EXT = '.kproject';
export const SONG_EXT = '.ksong';
export const AUDIO_EXTENSIONS = ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac', 'webm', 'opus'];

const MAX_ITEMS = 2000;
const MAX_LIST = 200_000;
const MAX_DEPTH = 24;
const MAX_LINEAGE = 100;

export type PackageKind = 'project' | 'song';
type Json = Record<string, unknown>;

export interface SongItem extends Json {
  id: string;
  kind: string;
  title: string;
}

export interface PackageAudio {
  /** File name to show the user and to look for when relinking. */
  name: string;
  /** null when the sender did not have the file either. */
  sha256: string | null;
  bytes: number;
  duration: number | null;
  /** Whether the bytes travel in the package. */
  included: boolean;
}

/** What is remembered per received song, in the show's top-level `shared.songs`. */
export interface SharedSong {
  base: SongItem | null;
  lineage: string[];
  audio: { name: string; sha256: string | null; duration: number | null } | null;
  /** Which copy of the app sent it, and when: tells a second version from the same person apart from somebody else's edit. */
  by?: string;
  at?: number;
}

export interface SharedInfo {
  /** The show the songs originally came from; survives any number of hand-offs. */
  origin: { showId: string; title: string } | null;
  songs: Record<string, SharedSong>;
}

export interface PackagePalette {
  showName: string;
  pages: Json[];
  /** Atlas guids whose picture travels as palette/<guid>.png. */
  images: string[];
}

export interface PackageManifest {
  kohadaPackage: PackageKind;
  packageFormat: number;
  projectFormat: number;
  app: string;
  createdAt: number;
  from: string;
  /** Random id of the sending copy of the app; '' when unknown. */
  sender: string;
  note: string;
  source: { showId: string; title: string };
  origin: { showId: string; title: string };
  /** The show; every items[].audioPath is '' or a key of `audio`. */
  show: ShowLike & { items: SongItem[] };
  songs: Record<string, SharedSong>;
  audio: Record<string, PackageAudio>;
  palette: PackagePalette | null;
}

/** An error whose message is written for the person using the app. */
export class PackageError extends Error {}

const DAMAGED = 'This file is damaged or incomplete. Ask the sender to send it again.';
const damaged = (detail: string) => new PackageError(`${DAMAGED} (${detail})`);

export function isRecord(value: unknown): value is Json {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '';
}

const finite = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const has = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);

// ---- File names ------------------------------------------------------------

const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i;

/** A plain file name that is safe to create on Windows: no folders, streams, devices or odd endings. */
export function isSafeFileName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length <= 200 &&
    !/[<>:"/\\|?*\u0000-\u001f\u007f]/.test(name) &&
    !/^\s|[. ]$/.test(name) &&
    !WINDOWS_DEVICE.test(name)
  );
}

export function safeFileName(raw: unknown, fallback: string): string {
  const clean = String(raw ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001f\u007f]+/g, '_')
    .replace(/\s+/g, ' ')
    .slice(0, 120)
    .replace(/^[.\s]+|[.\s]+$/g, '');
  return isSafeFileName(clean) ? clean : fallback;
}

export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

export function isAudioName(name: string): boolean {
  return AUDIO_EXTENSIONS.includes(extensionOf(name));
}

const IMAGE_ENTRY = /^palette\/([a-f0-9]{32})\.png$/;
export const imageEntry = (guid: string) => `palette/${guid}.png`;

/** The only things a package may contain. Everything else in the zip is refused. */
export function classifyEntry(name: string): 'manifest' | 'audio' | 'image' | 'folder' | null {
  if (name === MANIFEST_NAME) return 'manifest';
  if (name === 'audio/' || name === 'palette/') return 'folder';
  if (IMAGE_ENTRY.test(name)) return 'image';
  if (name.startsWith('audio/')) {
    const file = name.slice('audio/'.length);
    return isSafeFileName(file) && isAudioName(file) ? 'audio' : null;
  }
  return null;
}

// ---- Cleaning untrusted content ---------------------------------------------

const EVENT_TYPES = new Set([
  'cue', 'hit', 'accent', 'color', 'fade', 'speed', 'master', 'mute', 'release', 'bpm', 'sync', 'marker',
]);
const CSS_COLOR = /^(#[0-9a-f]{3,8}|[a-z]{3,30}|(rgb|hsl)a?\([\d\s.,%/-]{1,60}\)|var\(--[\w-]{1,60}\))$/i;
const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Plain-JSON copy: no prototype tricks, no CSS that could load something, bounded nesting. */
function cleanJson(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) throw damaged('nested too deeply');
  if (Array.isArray(value)) {
    if (value.length > MAX_LIST) throw damaged('a list is too long');
    return value.map((entry) => cleanJson(entry, depth + 1) ?? null);
  }
  if (isRecord(value)) {
    const out: Json = {};
    for (const [key, entry] of Object.entries(value)) {
      if (BAD_KEYS.has(key) || entry === undefined) continue;
      if ((key === 'color' || key === 'accent') && typeof entry === 'string' && !CSS_COLOR.test(entry.trim())) continue;
      out[key] = cleanJson(entry, depth + 1);
    }
    return out;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  return typeof value === 'string' || typeof value === 'boolean' ? value : null;
}

function requireList(item: Json, field: string, title: string): Json[] {
  const list = item[field];
  if (list === undefined || list === null) return [];
  if (!Array.isArray(list) || !list.every(isRecord)) throw damaged(`"${title}" has unreadable ${field}`);
  return list;
}

/**
 * A checked copy of one song or break. Used on both sides: when a file is made
 * (so nobody can send something the other side refuses) and when it is read.
 * Machine-specific audio paths are dropped.
 */
export function cleanItem(raw: unknown): SongItem {
  if (!isRecord(raw)) throw damaged('an entry of the run order is not readable');
  const { audioPath: _path, audioFileName: _legacy, ...item } = cleanJson(raw) as Json;
  if (typeof item.id !== 'string' || !item.id || item.id.length > 200) throw damaged('a song has no id');
  if (item.kind !== 'song' && item.kind !== 'break') {
    throw new PackageError(
      `This file contains an entry of type "${text(item.kind, 40)}" that this version of Kohada Show Studio does not know. Update the app and try again.`
    );
  }
  item.title = typeof item.title === 'string' ? item.title.slice(0, 500) : '';
  const title = String(item.title || 'Untitled');
  if (item.duration !== undefined && (finite(item.duration) === null || (item.duration as number) < 0)) {
    throw damaged(`"${title}" has no valid length`);
  }
  if (item.bpm !== undefined && item.bpm !== null && !((finite(item.bpm) ?? 0) > 0)) {
    throw damaged(`"${title}" has no valid tempo`);
  }
  for (const event of requireList(item, 'events', title)) {
    if (typeof event.type !== 'string' || !EVENT_TYPES.has(event.type)) {
      throw new PackageError(
        `"${title}" contains a lighting event of type "${text(event.type, 40)}" that this version of Kohada Show Studio does not know. Update the app and try again.`
      );
    }
    if (finite(event.time) === null) throw damaged(`"${title}" has a lighting event without a time`);
  }
  for (const section of requireList(item, 'sections', title)) {
    if (finite(section.start) === null || finite(section.end) === null) {
      throw damaged(`"${title}" has a section without a time`);
    }
  }
  for (const marker of requireList(item, 'markers', title)) {
    if (finite(marker.time) === null) throw damaged(`"${title}" has a marker without a time`);
  }
  requireList(item, 'tracks', title);
  return item as SongItem;
}

// ---- Comparing versions of a song ------------------------------------------

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

/** Fields that differ between machines or copies without the song being different. */
const NOT_CONTENT = new Set(['id', 'audioPath', 'audioName', 'audioFileName', 'cuesNeedReview']);

function contentOf(item: Json): Json {
  const out: Json = {};
  for (const [key, value] of Object.entries(item)) {
    // An absent list and an empty one are the same thing to the editor.
    if (NOT_CONTENT.has(key) || value === undefined || value === null) continue;
    if (Array.isArray(value) && value.length === 0) continue;
    out[key] = value;
  }
  return out;
}

/** Identifies the authored content of a song (not its audio file, id or location). */
export function fingerprint(item: unknown): string {
  return createHash('sha256').update(canonical(contentOf(cleanJson(item) as Json))).digest('hex');
}

const EVENT_LABELS: Array<[string, string[]]> = [
  ['Light cues', ['cue']],
  ['HIT pads', ['hit']],
  ['Colors', ['color']],
  ['Accents (white / blackout / strobe)', ['accent']],
  ['FX (fade, speed, master, mute, release, tempo)', ['fade', 'speed', 'master', 'mute', 'release', 'bpm', 'sync', 'marker']],
];

function countList(before: Json[], after: Json[]): string | null {
  // Pair by id; entries sharing an id pair up in order.
  const left = new Map<string, string[]>();
  for (const entry of before) {
    const key = String(entry.id ?? '');
    left.set(key, [...(left.get(key) ?? []), canonical(entry)]);
  }
  let added = 0;
  let changed = 0;
  let removed = 0;
  for (const entry of after) {
    const candidates = left.get(String(entry.id ?? ''));
    if (!candidates?.length) {
      added++;
      continue;
    }
    const same = candidates.indexOf(canonical(entry));
    if (same < 0) changed++;
    candidates.splice(Math.max(0, same), 1);
  }
  for (const rest of left.values()) removed += rest.length;
  const parts = [added && `${added} added`, changed && `${changed} changed`, removed && `${removed} removed`];
  const line = parts.filter(Boolean).join(', ');
  return line || null;
}

const listOf = (item: Json, field: string) => (Array.isArray(item[field]) ? (item[field] as Json[]).filter(isRecord) : []);

function clock(value: unknown): string {
  const seconds = finite(value) ?? 0;
  return `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;
}

/** Plain-language list of what turns `before` into `after`. Empty = same content. */
export function describeChanges(beforeRaw: Json, afterRaw: Json): string[] {
  const before = contentOf(cleanJson(beforeRaw) as Json);
  const after = contentOf(cleanJson(afterRaw) as Json);
  const lines: string[] = [];
  if (before.title !== after.title) lines.push(`Title: "${before.title ?? ''}" becomes "${after.title ?? ''}"`);
  if (before.bpm !== after.bpm) lines.push(`Tempo: ${before.bpm ?? 'none'} becomes ${after.bpm ?? 'none'} BPM`);
  if (before.duration !== after.duration) lines.push(`Length: ${clock(before.duration)} becomes ${clock(after.duration)}`);
  for (const [label, types] of EVENT_LABELS) {
    const pick = (item: Json) => listOf(item, 'events').filter((event) => types.includes(String(event.type)));
    const line = countList(pick(before), pick(after));
    if (line) lines.push(`${label}: ${line}`);
  }
  for (const [field, label] of [['sections', 'Sections'], ['markers', 'Markers'], ['tracks', 'Tracks']]) {
    const line = countList(listOf(before, field), listOf(after, field));
    if (line) lines.push(`${label}: ${line}`);
  }
  const covered = new Set(['title', 'bpm', 'duration', 'events', 'sections', 'markers', 'tracks']);
  const others = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (key) => !covered.has(key) && canonical(before[key]) !== canonical(after[key])
  );
  if (others.length) lines.push(`Other settings: ${others.join(', ')}`);
  if (!lines.length && canonical(before) !== canonical(after)) lines.push('Order of events or sections');
  return lines;
}

// ---- `shared` bookkeeping on a show -------------------------------------------

function cleanSharedSong(raw: unknown): SharedSong | null {
  if (!isRecord(raw)) return null;
  const audio = isRecord(raw.audio)
    ? {
        name: safeFileName(raw.audio.name, 'audio'),
        sha256: typeof raw.audio.sha256 === 'string' && /^[a-f0-9]{64}$/.test(raw.audio.sha256) ? raw.audio.sha256 : null,
        duration: finite(raw.audio.duration),
      }
    : null;
  return {
    base: isRecord(raw.base) ? cleanItem(raw.base) : null,
    lineage: (Array.isArray(raw.lineage) ? raw.lineage : [])
      .filter((entry): entry is string => typeof entry === 'string' && /^[a-f0-9]{64}$/.test(entry))
      .slice(-MAX_LINEAGE),
    audio,
    by: text(raw.by, 64),
    at: finite(raw.at) ?? 0,
  };
}

function cleanRef(raw: unknown): { showId: string; title: string } | null {
  if (!isRecord(raw) || typeof raw.showId !== 'string') return null;
  return { showId: text(raw.showId, 200), title: text(raw.title, 500) };
}

export function readShared(show: ShowLike): SharedInfo {
  const raw = isRecord(show.shared) ? show.shared : {};
  const songs: Record<string, SharedSong> = {};
  if (isRecord(raw.songs)) {
    for (const [id, value] of Object.entries(raw.songs)) {
      if (BAD_KEYS.has(id)) continue;
      const entry = cleanSharedSong(value);
      if (entry) songs[id] = entry;
    }
  }
  return { origin: cleanRef(raw.origin), songs };
}

const sharedFor = (shared: SharedInfo, id: string): SharedSong | null => (has(shared.songs, id) ? shared.songs[id] : null);

// ---- Making a package -----------------------------------------------------------

export interface AudioSource {
  /** Absolute path on this machine. */
  path: string;
  name: string;
  sha256: string | null;
  bytes: number;
  duration: number | null;
  exists: boolean;
}

export interface BuildOptions {
  kind: PackageKind;
  show: ShowLike;
  /** For a song package: which item. */
  songId?: string;
  includeAudio: boolean;
  from?: string;
  sender?: string;
  note?: string;
  app: string;
  now: number;
  /** Facts per item id, for songs that reference audio. */
  audio: Record<string, AudioSource>;
  palette: PackagePalette | null;
}

export interface BuiltPackage {
  manifest: PackageManifest;
  /** Package entry -> file on this machine. */
  files: Array<{ entry: string; path: string }>;
}

/** Show-level fields that belong to one machine or are rebuilt on import. */
const NOT_SENT = new Set([
  ...RUNTIME_FIELDS, 'projectFormat', 'audioFiles', 'items', 'shared', 'audioPath', 'audioName', 'audioFileName',
  'duration', 'bpm', 'sections', 'events', 'markers', 'tracks', 'peaks',
]);

export function buildPackage(options: BuildOptions): BuiltPackage {
  const { show, kind } = options;
  const all = Array.isArray(show.items) ? show.items : [];
  const chosen = kind === 'song' ? all.filter((item) => isRecord(item) && item.id === options.songId) : all;
  if (!chosen.length) throw new PackageError(kind === 'song' ? 'That song is no longer in the show.' : 'There is nothing in this show to send yet.');
  if (kind === 'song' && (chosen[0] as Json).kind !== 'song') throw new PackageError('Only songs can be sent on their own.');

  const shared = readShared(show);
  const audio: Record<string, PackageAudio> = {};
  const files: BuiltPackage['files'] = [];
  const entryByPath = new Map<string, string>();
  const songs: Record<string, SharedSong> = {};
  const seen = new Set<string>();

  const items = chosen.map((raw) => {
    const item = cleanItem(raw);
    if (seen.has(item.id)) throw new PackageError(`Two entries of this show share the same id ("${item.title}"). Remove one of them first.`);
    seen.add(item.id);
    if (item.kind !== 'song') return item;
    const known = sharedFor(shared, item.id);
    const source = has(options.audio, item.id) ? options.audio[item.id] : null;
    let entry = '';
    if (source) {
      const key = source.path.toLowerCase();
      entry = entryByPath.get(key) ?? '';
      if (!entry) {
        const ext = isAudioName(source.name) ? extensionOf(source.name) : '';
        const stem = safeFileName(ext ? source.name.slice(0, -ext.length - 1) : source.name, 'song');
        for (let attempt = 1; ; attempt++) {
          entry = `audio/${stem}${attempt === 1 ? '' : ` (${attempt})`}.${ext || 'mp3'}`;
          if (!Object.keys(audio).some((other) => other.toLowerCase() === entry.toLowerCase())) break;
        }
        entryByPath.set(key, entry);
        const included = options.includeAudio && source.exists && isAudioName(source.name) && !!source.sha256;
        audio[entry] = {
          name: entry.slice('audio/'.length),
          // A collaborator who never had the file still knows which one it is.
          sha256: source.sha256 ?? known?.audio?.sha256 ?? null,
          bytes: source.bytes,
          duration: source.duration ?? known?.audio?.duration ?? null,
          included,
        };
        if (included) files.push({ entry, path: source.path });
      }
    }
    songs[item.id] = {
      base: known?.base ?? null,
      lineage: [...new Set([...(known?.lineage ?? []), fingerprint(item)])].slice(-MAX_LINEAGE),
      audio: known?.audio ?? null,
    };
    return { ...item, audioPath: entry };
  });

  const extra: Json = {};
  if (kind === 'project') {
    for (const [key, value] of Object.entries(show)) if (!NOT_SENT.has(key)) extra[key] = value;
  }
  const source = { showId: String(show.id ?? ''), title: text(show.title, 500) || 'Untitled Show' };
  return {
    manifest: {
      kohadaPackage: kind,
      packageFormat: PACKAGE_FORMAT,
      projectFormat: PROJECT_FORMAT,
      app: options.app,
      createdAt: options.now,
      from: text(options.from, 80),
      sender: text(options.sender, 64),
      note: text(options.note, 1000),
      source,
      origin: shared.origin ?? source,
      show: {
        ...(cleanJson(extra) as Json),
        id: source.showId,
        title: kind === 'song' ? items[0].title || 'Song' : source.title,
        activeItemId: items.some((item) => item.id === show.activeItemId) ? show.activeItemId : items[0].id,
        items,
      },
      songs,
      audio,
      palette: options.palette,
    },
    files,
  };
}

// ---- Reading a package ------------------------------------------------------------

export function cleanPalette(raw: unknown): PackagePalette | null {
  if (!isRecord(raw) || !Array.isArray(raw.pages)) return null;
  const images = (Array.isArray(raw.images) ? raw.images : []).filter(
    (guid): guid is string => typeof guid === 'string' && /^[a-f0-9]{32}$/.test(guid)
  );
  const cleanTile = (tile: unknown): Json => {
    const out = isRecord(tile) ? (cleanJson(tile) as Json) : { empty: true };
    const sprite = isRecord(out.sprite) ? out.sprite : null;
    const ok = sprite && images.includes(String(sprite.guid)) &&
      ['x', 'yTop', 'width', 'height', 'atlasW', 'atlasH'].every((key) => finite(sprite[key]) !== null);
    out.sprite = ok ? sprite : null;
    out.name = text(out.name, 200);
    out.cueId = text(out.cueId, 200);
    out.empty = out.empty === true;
    for (const key of ['sequenceStepBeats']) if (out[key] !== undefined && !Array.isArray(out[key])) out[key] = [];
    return out;
  };
  const pages = raw.pages.slice(0, 16).filter(isRecord).map((page, index) => ({
    index,
    name: text(page.name, 100) || `PAGE ${index + 1}`,
    cues: (Array.isArray(page.cues) ? page.cues : []).slice(0, 128).map(cleanTile),
    hits: (Array.isArray(page.hits) ? page.hits : []).slice(0, 64).map(cleanTile),
  }));
  return pages.length ? { showName: text(raw.showName, 200) || 'Shared light palette', pages, images } : null;
}

/** Refuses anything that is not a package, or one of a newer format. Assumes nothing else about its layout. */
export function checkVersion(raw: unknown): asserts raw is Json {
  if (!isRecord(raw) || typeof raw.kohadaPackage !== 'string') {
    throw new PackageError('This is not a Kohada project or song file.');
  }
  const format = raw.packageFormat;
  const projectFormat = raw.projectFormat;
  if (typeof format !== 'number' || !Number.isInteger(format) || format < 1) throw damaged('no format version');
  if (format > PACKAGE_FORMAT || (typeof projectFormat === 'number' && projectFormat > PROJECT_FORMAT)) {
    throw new PackageError(
      `This file was made with a newer version of Kohada Show Studio${text(raw.app, 40) ? ` (${text(raw.app, 40)})` : ''}. Update your copy of the app, then open it again. Nothing was changed.`
    );
  }
}

/** Checks a parsed manifest and returns a clean copy. Throws PackageError with a message for the user. */
export function parseManifest(raw: unknown): PackageManifest {
  checkVersion(raw);
  if (raw.kohadaPackage !== 'project' && raw.kohadaPackage !== 'song') throw damaged('unknown kind of file');
  const kind = raw.kohadaPackage;
  if (!isRecord(raw.show) || !Array.isArray(raw.show.items) || !raw.show.items.length) throw damaged('there are no songs in it');
  if (raw.show.items.length > MAX_ITEMS) throw damaged('too many songs');
  if (kind === 'song' && raw.show.items.length !== 1) throw damaged('a song file must hold one song');

  const audio: Record<string, PackageAudio> = {};
  const lower = new Set<string>();
  for (const [entry, value] of Object.entries(isRecord(raw.audio) ? raw.audio : {})) {
    if (classifyEntry(entry) !== 'audio' || !isRecord(value)) throw damaged(`unexpected audio entry "${text(entry, 80)}"`);
    if (lower.has(entry.toLowerCase())) throw damaged('two audio files have the same name');
    lower.add(entry.toLowerCase());
    const sha256 = typeof value.sha256 === 'string' && /^[a-f0-9]{64}$/.test(value.sha256) ? value.sha256 : null;
    const bytes = finite(value.bytes) ?? 0;
    const included = value.included === true;
    if (included && (!sha256 || !Number.isSafeInteger(bytes) || bytes < 0)) throw damaged(`no checksum for "${text(entry, 80)}"`);
    audio[entry] = { name: entry.slice('audio/'.length), sha256, bytes, duration: finite(value.duration), included };
  }

  const ids = new Set<string>();
  const items = raw.show.items.map((rawItem) => {
    const item = cleanItem(rawItem);
    if (ids.has(item.id) || BAD_KEYS.has(item.id)) throw damaged('two songs share the same id');
    ids.add(item.id);
    if (item.kind !== 'song') return item;
    const ref = (rawItem as Json).audioPath;
    if (ref !== undefined && ref !== '' && (typeof ref !== 'string' || !has(audio, ref))) {
      // Anything but a name from this package's own audio list, e.g. "..\\x" or "\\\\server\\x".
      throw damaged(`"${item.title}" points at audio outside the file`);
    }
    return { ...item, audioPath: ref || '' };
  });
  if (kind === 'song' && items[0].kind !== 'song') throw damaged('a song file must hold one song');

  const songs: Record<string, SharedSong> = {};
  const rawSongs = isRecord(raw.songs) ? raw.songs : {};
  for (const item of items) {
    if (item.kind !== 'song') continue;
    songs[item.id] = (has(rawSongs, item.id) ? cleanSharedSong(rawSongs[item.id]) : null) ?? { base: null, lineage: [], audio: null };
  }

  const extra: Json = {};
  for (const [key, value] of Object.entries(cleanJson(raw.show) as Json)) if (!NOT_SENT.has(key)) extra[key] = value;
  const source = cleanRef(raw.source) ?? { showId: '', title: '' };
  return {
    kohadaPackage: kind,
    packageFormat: raw.packageFormat as number,
    projectFormat: PROJECT_FORMAT,
    app: text(raw.app, 40),
    createdAt: finite(raw.createdAt) ?? 0,
    from: text(raw.from, 80),
    sender: text(raw.sender, 64),
    note: text(raw.note, 1000),
    source,
    origin: cleanRef(raw.origin) ?? source,
    show: { ...extra, title: text(raw.show.title, 500) || 'Untitled Show', items },
    songs,
    audio,
    palette: cleanPalette(raw.palette),
  };
}

// ---- Bringing songs into an open show ----------------------------------------------

export type SongState =
  /** Not in this show. */
  | 'new'
  /** Not in this show by id, but one with the same audio or title is. */
  | 'similar'
  /** Same content as here. */
  | 'same'
  /** They did not touch it; this show's version is newer. */
  | 'unchanged'
  /** Only they changed it. */
  | 'clean'
  /** Both sides changed it, or it cannot be ruled out. */
  | 'conflict';

export type SongAction = 'replace' | 'add' | 'skip';

export interface SongPlan {
  songId: string;
  title: string;
  state: SongState;
  match: { id: string; title: string; by: 'id' | 'audio' | 'title' } | null;
  action: SongAction;
  /** What replacing would change in the version that is here now. */
  replaceChanges: string[];
  /** Both-sides detail; null when the common starting point is unknown. */
  theirChanges: string[] | null;
  yourChanges: string[] | null;
  events: number;
  audio: 'same' | 'included' | 'not-included' | 'none';
  audioName: string;
}

export function planImport(
  show: ShowLike,
  pkg: PackageManifest,
  /** Checksum of the audio of each song here, null when unknown or missing. */
  localAudio: Record<string, string | null>
): SongPlan[] {
  const items = (Array.isArray(show.items) ? show.items : []).filter(
    (item): item is SongItem => isRecord(item) && item.kind === 'song' && typeof item.id === 'string'
  );
  const shared = readShared(show);
  return pkg.show.items.filter((item) => item.kind === 'song').map((theirs) => {
    const info = pkg.audio[String(theirs.audioPath)] ?? null;
    const sent = pkg.songs[theirs.id];
    const shaOf = (id: string) => (has(localAudio, id) ? localAudio[id] : null);
    const byId = items.find((item) => item.id === theirs.id);
    const byAudio = info?.sha256 ? items.find((item) => shaOf(item.id) === info.sha256) : undefined;
    const title = theirs.title.trim().toLowerCase();
    const byTitle = title ? items.find((item) => String(item.title ?? '').trim().toLowerCase() === title) : undefined;
    const mine = byId ?? byAudio ?? byTitle;
    const plan: SongPlan = {
      songId: theirs.id,
      title: theirs.title || 'Untitled Song',
      state: 'new',
      match: mine ? { id: mine.id, title: String(mine.title || 'Untitled Song'), by: byId ? 'id' : byAudio ? 'audio' : 'title' } : null,
      action: 'add',
      replaceChanges: [],
      theirChanges: null,
      yourChanges: null,
      events: listOf(theirs, 'events').length,
      audio: !info ? 'none' : mine && info.sha256 && shaOf(mine.id) === info.sha256 ? 'same' : info.included ? 'included' : 'not-included',
      audioName: info?.name ?? '',
    };
    if (!mine) return plan;

    const mySha = shaOf(mine.id);
    const audioDiffers = !!info?.sha256 && !!mySha && info.sha256 !== mySha;
    plan.replaceChanges = describeChanges(mine, theirs);
    if (audioDiffers) plan.replaceChanges.push('A different audio file');
    if (!byId) return { ...plan, state: 'similar' };

    const mineFp = fingerprint(mine);
    const theirsFp = fingerprint(theirs);
    if (mineFp === theirsFp && !audioDiffers) return { ...plan, state: 'same', action: 'skip' };

    const base = sent.base;
    const baseAudio = sent.audio?.sha256 ?? null;
    const received = sharedFor(shared, mine.id);
    // Mine is exactly what this same person sent last time, and this is their next version of it.
    const nextVersion =
      !!received?.base && !!pkg.sender && received.by === pkg.sender && pkg.createdAt > (received.at ?? 0) &&
      fingerprint(received.base) === mineFp &&
      (!mySha || !received.audio?.sha256 || received.audio.sha256 === mySha) &&
      received.lineage.slice(0, -1).every((version) => sent.lineage.includes(version));
    const iChangedAudio = audioDiffers && !!baseAudio && baseAudio !== mySha && !nextVersion;
    const theyChangedAudio = audioDiffers && !!baseAudio && baseAudio !== info?.sha256;
    if (base) {
      plan.theirChanges = describeChanges(base, theirs);
      plan.yourChanges = describeChanges(base, mine);
      if (theyChangedAudio) plan.theirChanges.push('A different audio file');
      if (iChangedAudio) plan.yourChanges.push('A different audio file');
    }
    const mineSharedLineage = received?.lineage ?? [];
    const theyEditedNothing =
      (base ? fingerprint(base) === theirsFp : false) || (mineFp !== theirsFp && mineSharedLineage.includes(theirsFp));
    if (theyEditedNothing && !theyChangedAudio) return { ...plan, state: 'unchanged', action: 'skip' };
    // Content that is one of the earlier versions of theirs has no edits of its own.
    const mineUntouched = nextVersion || mineFp === theirsFp || sent.lineage.includes(mineFp) || (base ? fingerprint(base) === mineFp : false);
    if (mineUntouched && !iChangedAudio && (nextVersion || !audioDiffers || !!baseAudio)) return { ...plan, state: 'clean', action: 'replace' };
    return { ...plan, state: 'conflict', action: 'add' };
  });
}

export interface ResolvedAudio {
  /** Absolute path the imported song should reference ('' = none). */
  path: string;
  name: string;
  /** False when the file at `path` is not the one the cues were made for. */
  verified: boolean;
}

export interface ApplyResult {
  show: ShowLike;
  replaced: string[];
  added: string[];
}

/**
 * The show with the chosen songs brought in. `show` is not modified. Replacing
 * keeps the song's id and place in the run order; adding never touches the
 * existing song. Breaks, run order and every other song stay as they are.
 */
export function applyImport(
  show: ShowLike,
  pkg: PackageManifest,
  choices: Array<{ songId: string; action: SongAction; targetId?: string | null }>,
  audio: Record<string, ResolvedAudio>,
  newId: () => string
): ApplyResult {
  let items = [...(Array.isArray(show.items) ? show.items : [])] as SongItem[];
  const shared = readShared(show);
  const replaced: string[] = [];
  const added: string[] = [];
  const touched = new Set<string>();
  for (const choice of choices) {
    if (choice.action === 'skip') continue;
    const theirs = pkg.show.items.find((item) => item.kind === 'song' && item.id === choice.songId);
    if (!theirs) throw new PackageError('That song is not in the file.');
    const targetAt = items.findIndex((item) => item.id === (choice.targetId ?? theirs.id));
    const file = has(audio, theirs.id) ? audio[theirs.id] : { path: '', name: '', verified: true };
    const { cuesNeedReview, ...content } = theirs;
    const next: SongItem = {
      ...content,
      audioPath: file.path,
      audioName: file.name || String(theirs.audioName ?? ''),
      ...(cuesNeedReview === true || !file.verified ? { cuesNeedReview: true } : {}),
    } as SongItem;
    if (choice.action === 'replace') {
      if (targetAt < 0 || items[targetAt].kind !== 'song') throw new PackageError(`"${theirs.title}" has nothing to replace in this show.`);
      next.id = items[targetAt].id;
      if (touched.has(next.id)) throw new PackageError('Two songs cannot replace the same one.');
      items = items.map((item, index) => (index === targetAt ? next : item));
      replaced.push(next.id);
    } else {
      const taken = new Set(items.map((item) => item.id));
      while (taken.has(next.id)) next.id = newId();
      if (targetAt >= 0) next.title = `${theirs.title} (from ${pkg.from || 'shared file'})`;
      items = targetAt >= 0 ? [...items.slice(0, targetAt + 1), next, ...items.slice(targetAt + 1)] : [...items, next];
      added.push(next.id);
    }
    touched.add(next.id);
    shared.songs[next.id] = receivedSong(pkg, theirs);
  }
  const first = replaced[0] ?? added[0];
  if (!first) return { show, replaced, added };
  const live = new Set(items.map((item) => item.id));
  shared.songs = Object.fromEntries(Object.entries(shared.songs).filter(([id]) => live.has(id)));
  return { show: mirrorActive({ ...show, items, shared, activeItemId: first }), replaced, added };
}

function receivedSong(pkg: PackageManifest, item: SongItem): SharedSong {
  const { audioPath, ...base } = item;
  const info = pkg.audio[String(audioPath)];
  return {
    base: base as SongItem,
    lineage: [...new Set([...pkg.songs[item.id].lineage, fingerprint(item)])].slice(-MAX_LINEAGE),
    audio: info ? { name: info.name, sha256: info.sha256, duration: info.duration } : null,
    by: pkg.sender,
    at: pkg.createdAt,
  };
}

/** The legacy top-level copy of the active song that saved shows carry. */
function mirrorActive(show: ShowLike): ShowLike {
  const items = Array.isArray(show.items) ? (show.items as SongItem[]) : [];
  const active = items.find((item) => item.id === show.activeItemId && item.kind === 'song') ?? items.find((item) => item.kind === 'song');
  if (!active) return show;
  return {
    ...show,
    audioPath: active.audioPath ?? '',
    audioName: active.audioName ?? '',
    duration: active.duration ?? 0,
    bpm: active.bpm ?? 140,
    sections: active.sections ?? [],
    events: active.events ?? [],
    markers: active.markers ?? [],
  };
}

/** A package opened as a project of its own: new show id, song ids kept so they can find their way back. */
export function packageToShow(
  pkg: PackageManifest,
  showId: string,
  audioPathFor: (entry: string) => string,
  now: number
): ShowLike {
  const songs: Record<string, SharedSong> = {};
  const items = pkg.show.items.map((item) => {
    if (item.kind !== 'song') return item;
    songs[item.id] = receivedSong(pkg, item);
    const entry = String(item.audioPath || '');
    return {
      ...item,
      audioPath: entry ? audioPathFor(entry) : '',
      audioName: entry ? pkg.audio[entry].name : String(item.audioName ?? ''),
    };
  });
  return mirrorActive({
    ...pkg.show,
    id: showId,
    updatedAt: now,
    activeItemId: items.some((item) => item.id === pkg.show.activeItemId) ? pkg.show.activeItemId : items[0].id,
    items,
    shared: { origin: pkg.origin, songs },
  });
}

/** Cues whose palette tile is a different look (or empty) in the other palette. */
export function paletteMismatches(items: SongItem[], theirs: PackagePalette | null, mine: { pages?: unknown } | null): string[] {
  if (!theirs || !mine || !Array.isArray(mine.pages)) return [];
  const tile = (pages: unknown[], event: Json): Json | null => {
    const page = pages[finite(event.page) ?? 0];
    const list = isRecord(page) ? (event.type === 'cue' ? page.cues : page.hits) : null;
    const entry = Array.isArray(list) ? list[finite(event.type === 'cue' ? event.slot : event.hitIndex) ?? 0] : null;
    return isRecord(entry) && entry.empty !== true ? entry : null;
  };
  const out = new Set<string>();
  for (const event of items.flatMap((item) => listOf(item, 'events'))) {
    if (event.type !== 'cue' && event.type !== 'hit') continue;
    const a = tile(theirs.pages, event);
    const b = tile(mine.pages, event);
    if (a && a.cueId !== b?.cueId) out.add(`${text(a.name, 80) || a.cueId} is ${b ? text(b.name, 80) || b.cueId : 'an empty tile'} here`);
  }
  return [...out];
}
