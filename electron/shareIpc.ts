// IPC surface of sharing: making and opening .kproject / .ksong files, bringing
// songs into the open project, and relinking missing audio. The logic is in
// shareCore.ts (rules) and sharePackage.ts (files).
import { ipcMain, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DialogSeam } from './dialogSeam';
import type { ProjectIpc } from './projectIpc';
import { registryHas, type ShowLike } from './projectCore';
import { readRegistry, registerProject } from './projectStore';
import {
  AUDIO_EXTENSIONS,
  PROJECT_EXT,
  SONG_EXT,
  cleanPalette,
  isRecord,
  paletteMismatches,
  planImport,
  safeFileName,
  type PackageKind,
  type SongAction,
} from './shareCore';
import {
  createProjectFromPackage,
  friendlyError,
  gatherAudio,
  hashMatches,
  importIntoShow,
  linkAudio,
  listMissingAudio,
  openPackage,
  readProjectPalette,
  searchAudio,
  writePackage,
  type FoundAudio,
  type ImportChoice,
  type OpenedPackage,
  type PaletteSource,
} from './sharePackage';

export interface ShareEstimate {
  songs: number;
  audioBytes: number;
  /** Songs whose audio is not on this computer. */
  missing: string[];
}

export interface ShareExportRequest {
  kind: PackageKind;
  show: unknown;
  songId?: string;
  includeAudio: boolean;
  from: string;
  note: string;
  /** The light palette in use (parsed Kohada asset), or null for the generic grid. */
  palette: unknown;
}

export interface ShareExportResult {
  status: 'saved' | 'canceled' | 'error';
  message?: string;
  path?: string;
  bytes?: number;
  withoutAudio?: string[];
}

export interface ShareInfo {
  kind: PackageKind;
  fileName: string;
  title: string;
  from: string;
  note: string;
  createdAt: number;
  /** The show the songs originally came from. */
  origin: { showId: string; title: string };
  songs: Array<{ id: string; title: string; duration: number; events: number; audioIncluded: boolean }>;
  breaks: number;
  audioBytes: number;
}

export interface ShareOpenResult {
  status: 'opened' | 'canceled' | 'error';
  message?: string;
  token?: string;
  info?: ShareInfo;
}

export interface ShareIpcOptions {
  dialogs: DialogSeam;
  configPath: string;
  projectIpc: ProjectIpc;
  downloadsDir: () => string;
  documentsDir: () => string;
  ffprobePath: () => string | null;
  /** Atlas guid -> png, as served by the kohada-atlas protocol. */
  atlasPaths: Map<string, string>;
  appVersion: string;
  /** File holding the random id of this copy of the app. */
  senderIdPath: string;
}

const isShow = (value: unknown): value is ShowLike => isRecord(value) && Array.isArray(value.items);

function readChoices(raw: unknown): ImportChoice[] {
  return (Array.isArray(raw) ? raw : []).filter(isRecord).map((choice) => ({
    songId: String(choice.songId),
    action: (['replace', 'add'].includes(String(choice.action)) ? choice.action : 'skip') as SongAction,
    targetId: typeof choice.targetId === 'string' ? choice.targetId : null,
  }));
}

export function registerShareIpc(options: ShareIpcOptions): void {
  const { dialogs, configPath, projectIpc, atlasPaths } = options;
  /** Only the most recently opened file can be acted on. */
  let opened: (OpenedPackage & { token: string }) | null = null;
  let lastExport: string | null = null;

  /** A random id for this copy of the app. Says nothing about the person or the computer. */
  function senderId(): string {
    try {
      const known = fs.readFileSync(options.senderIdPath, 'utf8').trim();
      if (/^[a-f0-9-]{36}$/.test(known)) return known;
    } catch {
      /* first export */
    }
    const id = randomUUID();
    try {
      fs.writeFileSync(options.senderIdPath, id, 'utf8');
    } catch {
      return ''; // an id that changes every time would be worse than none
    }
    return id;
  }

  const isKnownProject = (dir: unknown): dir is string =>
    typeof dir === 'string' && !!dir && registryHas(readRegistry(configPath), dir) && fs.existsSync(dir);
  const current = (token: unknown): OpenedPackage => {
    if (!opened || opened.token !== token) throw new Error('the file is no longer open. Open it again.');
    return opened;
  };

  /** Picture files come from the main process's own list, never from a path the page supplies. */
  function paletteSource(raw: unknown): PaletteSource | null {
    if (!isRecord(raw) || !Array.isArray(raw.pages)) return null;
    const files: Record<string, string> = {};
    for (const [guid, file] of atlasPaths) if (/^[a-f0-9]{32}$/.test(guid) && fs.existsSync(file)) files[guid] = file;
    const all = cleanPalette({ showName: raw.showName, pages: raw.pages, images: Object.keys(files) });
    if (!all) return null;
    const used = new Set<string>();
    for (const page of all.pages) {
      for (const tile of [...(page.cues as unknown[]), ...(page.hits as unknown[])]) {
        if (isRecord(tile) && isRecord(tile.sprite)) used.add(String(tile.sprite.guid));
      }
    }
    return { palette: { ...all, images: [...used] }, files };
  }

  ipcMain.handle('share:estimate', async (_evt, show: unknown, songId: unknown): Promise<ShareEstimate> => {
    if (!isShow(show)) return { songs: 0, audioBytes: 0, missing: [] };
    const items = (show.items as unknown[]).filter(
      (item) => isRecord(item) && item.kind === 'song' && (!songId || item.id === songId)
    ) as Array<Record<string, unknown>>;
    const audio = await gatherAudio({ ...show, audioPath: '', items });
    const unique = new Map(Object.values(audio).map((source) => [source.path.toLowerCase(), source.bytes]));
    return {
      songs: items.length,
      audioBytes: [...unique.values()].reduce((sum, bytes) => sum + bytes, 0),
      missing: items.filter((item) => !audio[String(item.id)]?.exists).map((item) => String(item.title || 'Untitled Song')),
    };
  });

  ipcMain.handle('share:export', async (_evt, request: ShareExportRequest): Promise<ShareExportResult> => {
    const show = request?.show;
    if (!isShow(show)) return { status: 'error', message: 'There is nothing to send yet.' };
    const kind: PackageKind = request.kind === 'song' ? 'song' : 'project';
    const song = kind === 'song' ? (show.items as unknown[]).find((item) => isRecord(item) && item.id === request.songId) : null;
    const ext = kind === 'song' ? SONG_EXT : PROJECT_EXT;
    const base = safeFileName(isRecord(song) ? song.title : show.title, kind === 'song' ? 'Song' : 'Kohada Show');
    const target = projectIpc.exportTarget(`${base}${ext}`);
    try {
      const res = await dialogs.save({
        title: kind === 'song' ? 'Save the song file to send' : 'Save the project file to send',
        defaultPath: target.defaultPath,
        filters: [{ name: kind === 'song' ? 'Kohada song' : 'Kohada project', extensions: [ext.slice(1)] }],
      });
      if (res.canceled || !res.filePath) return { status: 'canceled' };
      const file = res.filePath.toLowerCase().endsWith(ext) ? res.filePath : `${res.filePath}${ext}`;
      const result = await writePackage(file, {
        kind,
        show,
        songId: request.songId,
        includeAudio: request.includeAudio === true,
        from: request.from,
        sender: senderId(),
        note: request.note,
        app: options.appVersion,
        now: Date.now(),
        paletteSource: paletteSource(request.palette),
        ffprobePath: options.ffprobePath(),
      });
      lastExport = file;
      return { status: 'saved', path: file, bytes: result.bytes, withoutAudio: result.withoutAudio };
    } catch (error) {
      return { status: 'error', message: friendlyError(error, 'save the file') };
    } finally {
      target.done();
    }
  });

  ipcMain.handle('share:reveal', () => {
    if (!lastExport || !fs.existsSync(lastExport)) return false;
    shell.showItemInFolder(lastExport);
    return true;
  });

  ipcMain.handle('share:open', async (_evt, filePath: unknown): Promise<ShareOpenResult> => {
    let file = typeof filePath === 'string' ? filePath : '';
    if (!file) {
      const res = await dialogs.open({
        title: 'Open a shared project or song',
        defaultPath: options.downloadsDir(),
        properties: ['openFile'],
        filters: [{ name: 'Kohada project or song', extensions: [PROJECT_EXT.slice(1), SONG_EXT.slice(1)] }],
      });
      if (res.canceled || !res.filePaths.length) return { status: 'canceled' };
      file = res.filePaths[0];
    }
    try {
      const pkg = await openPackage(file);
      const token = randomUUID();
      opened = { ...pkg, token };
      const { manifest } = pkg;
      const songs = manifest.show.items.filter((item) => item.kind === 'song');
      return {
        status: 'opened',
        token,
        info: {
          kind: manifest.kohadaPackage,
          fileName: path.basename(file),
          title: String(manifest.show.title),
          from: manifest.from,
          note: manifest.note,
          createdAt: manifest.createdAt,
          origin: manifest.origin,
          songs: songs.map((item) => ({
            id: item.id,
            title: item.title || 'Untitled Song',
            duration: Number(item.duration) || 0,
            events: Array.isArray(item.events) ? item.events.length : 0,
            audioIncluded: !!manifest.audio[String(item.audioPath)]?.included,
          })),
          breaks: manifest.show.items.length - songs.length,
          audioBytes: Object.values(manifest.audio).reduce((sum, info) => sum + (info.included ? info.bytes : 0), 0),
        },
      };
    } catch (error) {
      return { status: 'error', message: friendlyError(error, 'open the file') };
    }
  });

  ipcMain.handle('share:plan', async (_evt, token: unknown, show: unknown, palette: unknown) => {
    try {
      const { manifest } = current(token);
      if (!isShow(show)) return { status: 'ok', songs: [], palette: [] };
      const audio = await gatherAudio(show);
      const hashes = Object.fromEntries(Object.entries(audio).map(([id, source]) => [id, source.sha256]));
      return {
        status: 'ok',
        songs: planImport(show, manifest, hashes),
        palette: paletteMismatches(manifest.show.items, manifest.palette, isRecord(palette) ? palette : null),
      };
    } catch (error) {
      return { status: 'error', message: friendlyError(error, 'compare the songs'), songs: [], palette: [] };
    }
  });

  ipcMain.handle('share:createProject', async (_evt, token: unknown) => {
    try {
      const pkg = current(token);
      const res = await dialogs.open({
        title: `Choose where to keep "${pkg.manifest.show.title}" (a new folder is created inside)`,
        defaultPath: options.documentsDir(),
        buttonLabel: 'Put It Here',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (res.canceled || !res.filePaths.length) return { status: 'canceled' };
      const show = await createProjectFromPackage(pkg, path.resolve(res.filePaths[0]));
      await registerProject(configPath, show, String(show.projectDir));
      return { status: 'opened', show };
    } catch (error) {
      return { status: 'error', message: friendlyError(error, 'create the project') };
    }
  });

  ipcMain.handle('share:apply', async (_evt, token: unknown, show: unknown, dir: unknown, choices: unknown) => {
    try {
      const pkg = current(token);
      if (!isShow(show) || !isKnownProject(dir)) {
        return { status: 'error', message: 'Save this show to a project folder first, then import the song.' };
      }
      return { status: 'ok', ...(await importIntoShow(pkg, show, path.resolve(dir), readChoices(choices))) };
    } catch (error) {
      return { status: 'error', message: friendlyError(error, 'import the song') };
    }
  });

  /** The palette a project was received with, in the shape of a parsed Kohada asset. */
  ipcMain.handle('share:palette', async (_evt, dir: unknown) => {
    if (!isKnownProject(dir)) return null;
    const source = await readProjectPalette(path.resolve(dir));
    if (!source) return null;
    // Pictures of this computer's own Kohada asset win; those of another received project do not.
    for (const [guid, file] of Object.entries(source.files)) {
      const known = atlasPaths.get(guid);
      if (!known || !fs.existsSync(known) || path.basename(path.dirname(known)) === 'palette') atlasPaths.set(guid, file);
    }
    return {
      sourcePath: '',
      showName: source.palette.showName,
      pages: source.palette.pages,
      atlases: {},
      atlasInfo: null,
      fromShare: true,
    };
  });

  ipcMain.handle('share:listMissing', async (_evt, show: unknown) => (isShow(show) ? listMissingAudio(show) : []));

  ipcMain.handle('share:findAudio', async (_evt, show: unknown, dir: unknown, songId: unknown) => {
    const none: FoundAudio[] = [];
    if (!isShow(show)) return { status: 'error', message: 'No show is open.', found: none };
    try {
      const projectDir = isKnownProject(dir) ? path.resolve(dir) : null;
      const missing = await listMissingAudio(show);
      if (typeof songId === 'string') {
        const want = missing.find((entry) => entry.songId === songId);
        if (!want) return { status: 'ok', found: none };
        const res = await dialogs.open({
          title: `Pick the audio file for "${want.title}"${want.name ? ` (${want.name})` : ''}`,
          defaultPath: options.downloadsDir(),
          properties: ['openFile'],
          filters: [{ name: 'Audio Files', extensions: AUDIO_EXTENSIONS }],
        });
        if (res.canceled || !res.filePaths.length) return { status: 'canceled', found: none };
        const exact = await hashMatches(res.filePaths[0], want.sha256);
        return { status: 'ok', found: await linkAudio([{ songId, path: res.filePaths[0], exact }], projectDir) };
      }
      const res = await dialogs.open({
        title: 'Pick the folder that holds your copies of the songs',
        defaultPath: options.downloadsDir(),
        buttonLabel: 'Search Here',
        properties: ['openDirectory'],
      });
      if (res.canceled || !res.filePaths.length) return { status: 'canceled', found: none };
      return { status: 'ok', found: await linkAudio(await searchAudio(missing, res.filePaths[0]), projectDir) };
    } catch (error) {
      return { status: 'error', message: friendlyError(error, 'link the audio'), found: none };
    }
  });
}
