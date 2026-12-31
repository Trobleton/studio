// Pure logic for the YouTube Music playlist downloader.
// No Electron, filesystem, process or network access in this file, and no local
// imports, so it can be unit-tested directly with `node --test` (see tests/).

export const MANIFEST_NAME = '.kohada-playlist.json';
export const TEMP_DIR_NAME = '.kohada-tmp-'; // mkdtemp appends six unique characters
export const PROGRESS_PREFIX = 'KSSP|';
export const POSTPROCESS_PREFIX = 'KSSPP|';
export const PROGRESS_TEMPLATE =
  `download:${PROGRESS_PREFIX}%(progress.status)s|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|%(progress.total_bytes_estimate)s`;
export const POSTPROCESS_TEMPLATE =
  `postprocess:${POSTPROCESS_PREFIX}%(progress.status)s|%(progress.postprocessor)s`;

// ---------------------------------------------------------------------------
// Shared types (also re-exported to the renderer through src/types/kohada.ts)
// ---------------------------------------------------------------------------

export type PlaylistPhase =
  | 'preparing' // locating / fetching yt-dlp + ffmpeg
  | 'listing' // reading the playlist
  | 'downloading'
  | 'cancelling'
  | 'done'
  | 'cancelled'
  | 'error';

export type PlaylistTrackStatus =
  | 'pending'
  | 'downloading'
  | 'downloaded'
  | 'skipped' // already in the folder under the right name
  | 'renamed' // already in the folder, renamed to its new playlist position
  | 'failed';

export interface PlaylistTrackResult {
  index: number; // true 1-based playlist position
  id: string;
  title: string;
  fileName: string;
  status: PlaylistTrackStatus;
  reason?: string;
}

export interface PlaylistCurrentTrack {
  index: number;
  title: string;
  stage: 'starting' | 'downloading' | 'converting';
  percent: number | null;
}

export interface PlaylistToolProgress {
  label: string; // e.g. "yt-dlp.exe"
  received: number;
  total: number | null;
}

export interface PlaylistDownloadState {
  runId: number;
  phase: PlaylistPhase;
  url: string;
  destination: string;
  playlistTitle: string;
  total: number;
  message: string;
  tool: PlaylistToolProgress | null;
  current: PlaylistCurrentTrack | null;
  tracks: PlaylistTrackResult[];
  // Extra facts worth showing with the summary (e.g. videos YouTube hides).
  notes: string[];
  error: string | null;
  errorHelp: string[];
  // True when failures look like YouTube changed something and yt-dlp is stale.
  staleHint: boolean;
  startedAt: number;
  finishedAt: number | null;
}

export type PlaylistDownloadEvent =
  | { type: 'state'; state: PlaylistDownloadState }
  | {
      type: 'progress';
      runId: number;
      current: PlaylistCurrentTrack | null;
      tool: PlaylistToolProgress | null;
    };

export interface PlaylistDownloadInfo {
  state: PlaylistDownloadState | null;
  lastDestination: string;
  toolsDir: string;
}

export interface PlaylistStartResult {
  ok: boolean;
  error?: string;
}

export interface PlaylistUpdateResult {
  ok: boolean;
  message: string;
}

export interface PlaylistCheckRename {
  index: number;
  title: string;
  from: string;
  to: string;
}

export interface PlaylistCheckResult {
  ok: boolean;
  error?: string;
  playlistTitle?: string;
  total?: number;
  toDownload?: number;
  alreadyPresent?: number;
  invalid?: number;
  project?: boolean;
  wouldRename?: PlaylistCheckRename[];
  notes?: string[];
}

// ---------------------------------------------------------------------------
// URL validation
// ---------------------------------------------------------------------------

const YOUTUBE_HOSTS = new Set([
  'music.youtube.com',
  'www.youtube.com',
  'youtube.com',
  'm.youtube.com',
  'youtu.be',
]);

export type ParsedPlaylistUrl =
  | { ok: true; listId: string; canonicalUrl: string }
  | { ok: false; error: string };

const NOT_A_PLAYLIST =
  'That link does not point to a playlist. Open the playlist or album on music.youtube.com and copy its link — it should contain "list=" (for example https://music.youtube.com/playlist?list=…).';

/**
 * Validates a pasted link and rebuilds a canonical playlist URL from the
 * validated id, so no free-form user text ever reaches the yt-dlp command line.
 */
export function parsePlaylistUrl(input: unknown): ParsedPlaylistUrl {
  if (typeof input !== 'string' || !input.trim()) {
    return { ok: false, error: 'Paste a YouTube Music playlist link first.' };
  }
  const text = input.trim();
  if (text.length > 2000) return { ok: false, error: 'That link is too long to be a playlist link.' };

  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return {
      ok: false,
      error: 'That is not a valid link. It should look like https://music.youtube.com/playlist?list=…',
    };
  }
  if (url.protocol !== 'https:') {
    return { ok: false, error: 'Only https:// links are accepted.' };
  }
  if (url.username || url.password || url.port) {
    return { ok: false, error: 'That is not a plain YouTube Music link.' };
  }
  const host = url.hostname.toLowerCase();
  if (!YOUTUBE_HOSTS.has(host)) {
    return {
      ok: false,
      error: `Only YouTube Music / YouTube playlist links are supported (got "${host}").`,
    };
  }

  let listId = url.searchParams.get('list') || '';

  // Album pages show https://music.youtube.com/browse/MPREb_… in the address bar,
  // and playlists can appear as /browse/VL<playlist id>.
  if (!listId && host === 'music.youtube.com') {
    const m = /^\/browse\/([A-Za-z0-9_-]{6,120})\/?$/.exec(url.pathname);
    if (m) {
      const browseId = m[1];
      if (browseId.startsWith('MPREb_')) {
        return {
          ok: true,
          listId: browseId,
          canonicalUrl: `https://music.youtube.com/browse/${browseId}`,
        };
      }
      if (browseId.startsWith('VL')) listId = browseId.slice(2);
    }
  }

  if (!listId) return { ok: false, error: NOT_A_PLAYLIST };
  if (!/^[A-Za-z0-9_-]{2,120}$/.test(listId)) {
    return { ok: false, error: 'The playlist id in that link (list=…) is not valid.' };
  }
  if (listId === 'LM' || listId === 'LL' || listId === 'WL') {
    return {
      ok: false,
      error:
        'That is a private account list (Liked / Watch Later), which cannot be read without signing in. Add the songs to a public or unlisted playlist and paste that link instead.',
    };
  }
  if (listId.startsWith('RD')) {
    return {
      ok: false,
      error:
        'That link is an auto-generated radio / mix, not a saved playlist. Open the playlist or album itself and copy its link.',
    };
  }
  return {
    ok: true,
    listId,
    canonicalUrl: `https://www.youtube.com/playlist?list=${listId}`,
  };
}

export function isValidVideoId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{11}$/.test(id);
}

// ---------------------------------------------------------------------------
// File names
// ---------------------------------------------------------------------------

const RESERVED_NAMES = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/i;

export function isReservedDeviceName(segment: string): boolean {
  return RESERVED_NAMES.test(segment.split(/[.:]/)[0].trim());
}

function stripEnds(text: string): string {
  // Windows silently drops trailing dots/spaces; leading spaces are just ugly.
  return text.replace(/[. ]+$/g, '').replace(/^\s+/g, '');
}

/** Makes a track title safe to use inside a Windows file name. */
export function sanitizeTitle(title: unknown): string {
  let text = typeof title === 'string' ? title : '';
  try {
    text = text.normalize('NFC');
  } catch {
    /* keep as is */
  }
  text = text
    // control characters, DEL, and invisible bidi / zero-width formatting marks
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, ' ')
    .replace(/"/g, "'")
    .replace(/:/g, ' - ')
    .replace(/[/\\|]/g, '-')
    .replace(/</g, '(')
    .replace(/>/g, ')')
    .replace(/[?*]/g, '')
    .replace(/\s+/g, ' ');
  text = stripEnds(text);
  if (!text) return 'Untitled';
  // Reserved device names are reserved with any extension too ("NUL.txt").
  const base = text.split('.')[0].trim();
  if (RESERVED_NAMES.test(base)) {
    text = `${base}_${text.slice(text.split('.')[0].length)}`;
    text = stripEnds(text);
  }
  return text;
}

/** Truncates to a number of UTF-16 units without cutting a surrogate pair. */
export function truncateText(text: string, maxUnits: number): string {
  if (text.length <= maxUnits) return text;
  let out = '';
  for (const ch of text) {
    if (out.length + ch.length > maxUnits) break;
    out += ch;
  }
  return out;
}

export function padWidth(count: number): number {
  return Math.max(2, String(Math.max(0, Math.floor(count) || 0)).length);
}

export const DEFAULT_MAX_FILE_NAME = 150;
// Also leaves room for the temp folder's "<video id>.temp.mp3" working files.
export const MIN_FILE_NAME = 45;

/**
 * Longest file name we may create in `destination` while keeping the full path
 * inside the classic Windows MAX_PATH limit (259 usable characters). Returns a
 * value below MIN_FILE_NAME when the folder path itself is too long.
 */
export function maxFileNameFor(destination: string): number {
  return Math.min(DEFAULT_MAX_FILE_NAME, 259 - destination.length - 1);
}

export function buildFileName(
  index: number,
  width: number,
  title: unknown,
  maxLength: number = DEFAULT_MAX_FILE_NAME
): string {
  const prefix = `${String(index).padStart(width, '0')} - `;
  const ext = '.mp3';
  const room = Math.max(1, maxLength - prefix.length - ext.length);
  let safe = sanitizeTitle(title);
  if (safe.length > room) {
    safe = stripEnds(truncateText(safe, room)) || 'Untitled'.slice(0, room);
  }
  return `${prefix}${safe}${ext}`;
}

// ---------------------------------------------------------------------------
// Playlist listing (yt-dlp --flat-playlist -J)
// ---------------------------------------------------------------------------

export interface PlaylistEntry {
  index: number; // 1-based playlist position
  id: string;
  title: string;
}

export interface ParsedPlaylist {
  title: string;
  entries: PlaylistEntry[];
  notes?: string[];
}

/**
 * YouTube drops unavailable videos from some playlists before yt-dlp sees them
 * and only reports how many. They get no number, so say so.
 */
export function hiddenVideosNote(stderr: string): string | null {
  const m = /(\d+) unavailable videos? (?:is|are) hidden/i.exec(stderr || '');
  if (!m) return null;
  const n = Number(m[1]);
  return n === 1
    ? 'YouTube hides 1 unavailable video in this playlist; it is not listed or numbered.'
    : `YouTube hides ${n} unavailable videos in this playlist; they are not listed or numbered.`;
}

export function parseFlatPlaylist(data: unknown): ParsedPlaylist {
  const root = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const rawEntries = Array.isArray(root.entries) ? root.entries : null;
  if (!rawEntries) {
    throw new Error('yt-dlp did not return a playlist for that link.');
  }
  let title = typeof root.title === 'string' ? root.title.trim() : '';
  title = title.replace(/^Album - /, '');
  const entries: PlaylistEntry[] = rawEntries.map((raw, i) => {
    const entry = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const id = typeof entry.id === 'string' ? entry.id : '';
    const entryTitle =
      typeof entry.title === 'string' && entry.title.trim() ? entry.title.trim() : '';
    // Unavailable entries still occupy their slot: the index is the array position.
    return { index: i + 1, id, title: entryTitle || (id ? `Track ${id}` : `Track ${i + 1}`) };
  });
  return { title: title || 'Playlist', entries };
}

// ---------------------------------------------------------------------------
// Manifest + plan (skip / rename / download decisions)
// ---------------------------------------------------------------------------

export interface ManifestTrack {
  file: string;
  title: string;
  index: number;
  source?: string; // defaults to the folder's original playlist (v1 manifests)
  target?: string; // next name during either rename pass
}

export interface PlaylistManifest {
  version: 1;
  playlistTitle?: string;
  source?: string;
  tracks: Record<string, ManifestTrack>;
}

export function emptyManifest(): PlaylistManifest {
  return { version: 1, tracks: Object.create(null) };
}

/** Tolerant reader: a damaged or foreign manifest is treated as empty. */
export function parseManifest(text: string | null | undefined): PlaylistManifest {
  const manifest = emptyManifest();
  if (!text) return manifest;
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\ufeff/, ''));
  } catch {
    return manifest;
  }
  const data = raw as Partial<PlaylistManifest> | null;
  const tracks = data?.tracks;
  if (!tracks || typeof tracks !== 'object') return manifest;
  if (typeof data?.source === 'string') manifest.source = data.source;
  if (typeof data?.playlistTitle === 'string') manifest.playlistTitle = data.playlistTitle;
  const owned = new Set<string>();
  for (const [key, value] of Object.entries(tracks as Record<string, unknown>)) {
    const t = value as Partial<ManifestTrack> | null;
    if (!t || typeof t.file !== 'string' || !isPlainFileName(t.file)) continue;
    const name = t.file.toLowerCase();
    if (owned.has(name)) continue;
    owned.add(name);
    manifest.tracks[key] = {
      file: t.file,
      title: typeof t.title === 'string' ? t.title : '',
      index: typeof t.index === 'number' ? t.index : 0,
      ...(typeof t.source === 'string' && { source: t.source }),
      ...(typeof t.target === 'string' && isPlainFileName(t.target) && { target: t.target }),
    };
  }
  return manifest;
}

/** A manifest may only ever point at a plain .mp3 file directly inside the folder. */
export function isPlainFileName(name: string): boolean {
  return (
    name.length > 0 &&
    name.length < 256 &&
    !isReservedDeviceName(name) &&
    !/[<>:"/\\|?*\u0000-\u001f]/.test(name) &&
    name !== '.' &&
    name !== '..' &&
    /\.mp3$/i.test(name)
  );
}

export type PlanAction = 'download' | 'skip' | 'rename' | 'invalid';

export interface PlanItem {
  index: number;
  id: string;
  title: string;
  key: string; // manifest key: video id, or "id#2" for a repeated video
  fileName: string; // the name this track should have
  action: PlanAction;
  from?: string; // rename: the existing file name
  keptName?: string; // skip: stays under this older name
  reason?: string;
}

export interface DownloadPlan {
  width: number;
  items: PlanItem[];
  notes: string[];
}

export function occupiedReason(file: string): string {
  return `Cannot save "${file}" because another file already uses that name. Nothing was overwritten.`;
}

/** Normalizes a file name or track title for fuzzy matching against existing audio files. */
export function normalizeTrackTitle(input: string): string {
  return String(input || '')
    .replace(/\.mp3$/i, '')
    .replace(/^\s*\d{1,4}\s*[-._)]\s*/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Decides, for every playlist entry, whether to download it, leave it, or rename
 * an earlier download to its new position.
 *
 * `existingFiles` are the names of complete (non-empty) files in the folder.
 * Windows file names are case-insensitive, so comparisons are too.
 */
export function planDownloads(
  entries: PlaylistEntry[],
  manifest: PlaylistManifest,
  existingFiles: Iterable<string>,
  maxNameLength: number = DEFAULT_MAX_FILE_NAME,
  {
    source = manifest.source,
    project = false,
    renameExisting,
  }: { source?: string; project?: boolean; renameExisting?: boolean } = {}
): DownloadPlan {
  const width = padWidth(entries.length);
  const existing = new Map<string, string>();
  for (const name of existingFiles) existing.set(name.toLowerCase(), name);
  const owners = new Map<string, string>();
  for (const [key, track] of Object.entries(manifest.tracks)) {
    owners.set(track.file.toLowerCase(), key);
  }
  // Map unowned existing files by normalized title so songs already in the project
  // (e.g. added manually or under a different track number) are recognized.
  // Ambiguous duplicates are marked null and never auto-matched.
  const byTitle = new Map<string, string | null>();
  for (const [lower, original] of existing) {
    if (owners.has(lower)) continue;
    const norm = normalizeTrackTitle(original);
    if (!norm) continue;
    if (byTitle.has(norm)) byTitle.set(norm, null);
    else byTitle.set(norm, original);
  }
  const claimedByTitle = new Set<string>();
  const allowProjectRename = renameExisting === true;
  const sameSource = (track: ManifestTrack) => !!source && (track.source ?? manifest.source) === source;
  let protectedCount = 0;
  const notes: string[] = [];

  const seen = new Map<string, number>();
  const items: PlanItem[] = entries.map((entry) => {
    const fileName = buildFileName(entry.index, width, entry.title, maxNameLength);
    const base = { index: entry.index, id: entry.id, title: entry.title, fileName };
    if (!isValidVideoId(entry.id)) {
      return { ...base, key: '', action: 'invalid' as const };
    }
    const n = (seen.get(entry.id) || 0) + 1;
    seen.set(entry.id, n);
    const key = n > 1 ? `${entry.id}#${n}` : entry.id;

    const known = Object.hasOwn(manifest.tracks, key) ? manifest.tracks[key] : undefined;
    const knownFile = known ? existing.get(known.file.toLowerCase()) : undefined;
    if (known && knownFile !== undefined) {
      const matches = knownFile.toLowerCase() === fileName.toLowerCase();
      if (matches) {
        return { ...base, key, fileName: knownFile, action: 'skip' };
      }
      if ((project && !allowProjectRename) || (!sameSource(known) && !allowProjectRename)) {
        protectedCount++;
        return { ...base, key, action: 'skip', keptName: knownFile };
      }
      return { ...base, key, action: 'rename' as const, from: knownFile };
    }
    const unowned = existing.get(fileName.toLowerCase());
    if (unowned && !owners.has(fileName.toLowerCase())) {
      claimedByTitle.add(unowned.toLowerCase());
      return { ...base, key, fileName: unowned, action: 'skip' };
    }
    const normTitle = normalizeTrackTitle(sanitizeTitle(entry.title));
    const titleMatch = normTitle ? byTitle.get(normTitle) : undefined;
    if (titleMatch && !claimedByTitle.has(titleMatch.toLowerCase())) {
      claimedByTitle.add(titleMatch.toLowerCase());
      if (titleMatch.toLowerCase() === fileName.toLowerCase()) {
        return { ...base, key, fileName: titleMatch, action: 'skip' };
      }
      if (allowProjectRename) {
        return { ...base, key, action: 'rename' as const, from: titleMatch };
      }
      protectedCount++;
      return { ...base, key, action: 'skip', keptName: titleMatch };
    }
    return { ...base, key, action: 'download' as const };
  });

  if (protectedCount) {
    const kept = protectedCount === 1
      ? '1 existing file kept its name'
      : `${protectedCount} existing files kept their names`;
    const why = project ? 'this folder belongs to a project' : 'the original playlist is different or unknown';
    notes.push(`${kept} because ${why}.`);
  }
  const current = new Set(items.map((item) => item.key));
  for (const [name, key] of owners) {
    if (!current.has(key) && sameSource(manifest.tracks[key]) && existing.has(name)) {
      notes.push(`"${existing.get(name)}" is no longer in this playlist. The file is still in the folder.`);
    }
  }

  // A rename may only take a name that is free, or that another rename is about
  // to vacate. Otherwise the file keeps its old name (never overwrite anything).
  // Demoting a rename un-vacates its source, which can block another rename, so
  // repeat until nothing changes.
  for (let guard = 0; guard <= items.length; guard++) {
    const vacating = new Set<string>();
    for (const item of items) {
      if (item.action === 'rename' && item.from) vacating.add(item.from.toLowerCase());
    }
    let changed = false;
    for (const item of items) {
      if (item.action !== 'rename') continue;
      const target = item.fileName.toLowerCase();
      if (existing.has(target) && !vacating.has(target)) {
        item.action = 'skip';
        item.keptName = item.from;
        item.reason = `Already downloaded as "${item.from}" (its new name is taken by another file)`;
        delete item.from;
        changed = true;
      }
    }
    if (!changed) break;
  }

  // An owned name is available only if its owner really plans to move.
  const vacated = new Set<string>();
  for (const item of items) {
    if (item.action === 'rename' && item.from) vacated.add(item.from.toLowerCase());
  }
  for (const item of items) {
    const target = item.fileName.toLowerCase();
    if (item.action === 'download' && existing.has(target) && !vacated.has(target)) {
      item.action = 'invalid';
      item.reason = occupiedReason(item.fileName);
    }
  }
  return { width, items, notes };
}

// ---------------------------------------------------------------------------
// yt-dlp output parsing
// ---------------------------------------------------------------------------

function parseNumber(text: string | undefined): number | null {
  if (text === undefined || text === '' || text === 'NA' || text === 'None') return null;
  const n = Number(text);
  return Number.isFinite(n) ? n : null;
}

export interface ParsedProgress {
  kind: 'download' | 'postprocess';
  status: string;
  percent: number | null;
  postprocessor?: string;
}

/** Parses one line produced by PROGRESS_TEMPLATE / POSTPROCESS_TEMPLATE. */
export function parseProgressLine(line: string): ParsedProgress | null {
  const text = line.trim();
  if (text.startsWith(POSTPROCESS_PREFIX)) {
    const [status = '', postprocessor = ''] = text.slice(POSTPROCESS_PREFIX.length).split('|');
    return { kind: 'postprocess', status, percent: null, postprocessor };
  }
  if (!text.startsWith(PROGRESS_PREFIX)) return null;
  const [status = '', downloadedRaw, totalRaw, estimateRaw] = text
    .slice(PROGRESS_PREFIX.length)
    .split('|');
  const downloaded = parseNumber(downloadedRaw);
  const total = parseNumber(totalRaw) ?? parseNumber(estimateRaw);
  let percent: number | null = null;
  if (status === 'finished') percent = 100;
  else if (downloaded !== null && total !== null && total > 0) {
    percent = Math.max(0, Math.min(100, (downloaded / total) * 100));
  }
  return { kind: 'download', status, percent };
}

export interface ClassifiedError {
  reason: string;
  stale: boolean; // looks like yt-dlp needs updating
  network: boolean;
}

function lastErrorLine(output: string): string {
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const errors = lines.filter((l) => /^ERROR:/i.test(l));
  let line = errors.length ? errors[errors.length - 1] : lines[lines.length - 1] || '';
  line = line
    .replace(/^ERROR:\s*/i, '')
    .replace(/^\[[^\]]+\]\s*/, '')
    .replace(/^[A-Za-z0-9_-]{11}:\s*/, '')
    .replace(/\s+/g, ' ');
  return truncateText(line, 220);
}

/** Turns yt-dlp's stderr into a short reason a person can act on. */
export function classifyError(output: string): ClassifiedError {
  const text = output || '';
  const t = text.toLowerCase();
  const plain = (reason: string): ClassifiedError => ({ reason, stale: false, network: false });

  if (/private video|video is private/.test(t)) return plain('Private video');
  if (/confirm your age|age[- ]restricted|inappropriate for some users/.test(t)) {
    return plain('Age-restricted (YouTube requires a signed-in account)');
  }
  if (/in your country|geo[- ]?restrict|not available in your region|from your location/.test(t)) {
    return plain('Not available in your region');
  }
  if (/members[- ]only|join this channel/.test(t)) return plain('Members-only video');
  if (/music premium|requires payment|premium members|purchase/.test(t)) {
    return plain('Requires YouTube Music Premium or a purchase');
  }
  if (/copyright/.test(t)) return plain('Blocked by a copyright claim');
  if (/premieres in|live event will begin|this live event/.test(t)) {
    return plain('Not released yet (upcoming premiere or live event)');
  }
  if (/not a bot|sign in to confirm/.test(t)) {
    return plain('YouTube asked for a sign-in (bot check). Wait a while and try again');
  }
  if (/http error 429|too many requests/.test(t)) {
    return plain('YouTube is rate-limiting this connection. Wait a while and try again');
  }
  if (/playlist does not exist|playlist type is unviewable/.test(t)) {
    return plain('The playlist does not exist or is private');
  }
  if (
    /video unavailable|video is unavailable|video is not available|video isn.t available|content is not available|has been removed|no longer available|been terminated|deleted video/.test(
      t
    )
  ) {
    return plain('Video unavailable (removed, deleted or hidden)');
  }
  if (
    /getaddrinfo|name resolution|failed to resolve|timed out|connection (reset|refused|aborted)|network is unreachable|no route to host|ssl:|winerror 100|unable to connect|transporterror/.test(
      t
    )
  ) {
    return {
      reason: 'Network problem (could not reach YouTube). Check the connection and try again',
      stale: false,
      network: true,
    };
  }
  if (/no space left|not enough space|errno 28/.test(t)) return plain('The disk is full');
  if (/no such option|unrecognized arguments|invalid js runtime/.test(t)) {
    // An old yt-dlp that predates options this app relies on.
    return { reason: 'This yt-dlp is too old for the app', stale: true, network: false };
  }
  if (
    /unable to extract|nsig|signature extraction|failed to extract|failed to parse|requested format is not available|http error 403|only images are available|confirm you are on the latest version|challenge solving failed|no video formats found/.test(
      t
    )
  ) {
    return {
      reason: 'YouTube extraction failed — yt-dlp is probably out of date',
      stale: true,
      network: false,
    };
  }
  if (/ffmpeg|ffprobe|postprocessing/.test(t)) {
    const detail = lastErrorLine(text);
    return plain(`MP3 conversion failed${detail ? `: ${detail}` : ''}`);
  }
  return plain(lastErrorLine(text) || 'yt-dlp failed without an error message');
}

// ---------------------------------------------------------------------------
// Checksums + summary
// ---------------------------------------------------------------------------

/** Finds the SHA-256 for `fileName` in a `sha256sum`-style listing. */
export function findChecksum(listing: string, fileName: string): string | null {
  for (const line of listing.split(/\r?\n/)) {
    const m = /^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$/.exec(line);
    if (m && m[2] === fileName) return m[1].toLowerCase();
  }
  return null;
}

export interface PlaylistCounts {
  downloaded: number;
  skipped: number;
  renamed: number;
  failed: number;
  pending: number;
}

export function countTracks(tracks: PlaylistTrackResult[]): PlaylistCounts {
  const counts: PlaylistCounts = { downloaded: 0, skipped: 0, renamed: 0, failed: 0, pending: 0 };
  for (const t of tracks) {
    if (t.status === 'downloaded') counts.downloaded++;
    else if (t.status === 'skipped') counts.skipped++;
    else if (t.status === 'renamed') counts.renamed++;
    else if (t.status === 'failed') counts.failed++;
    else counts.pending++;
  }
  return counts;
}

export function summarize(tracks: PlaylistTrackResult[], cancelled = false): string {
  const c = countTracks(tracks);
  const parts = [`${c.downloaded} downloaded`];
  if (c.skipped) parts.push(`${c.skipped} already in the folder`);
  if (c.renamed) parts.push(`${c.renamed} renamed to the new order`);
  parts.push(`${c.failed} failed`);
  if (c.pending) parts.push(`${c.pending} not attempted`);
  return `${cancelled ? 'Cancelled' : 'Finished'}: ${parts.join(', ')}.`;
}
