import { app, BrowserWindow, ipcMain, dialog, session, protocol, net, Menu, shell } from 'electron';
import path from 'path';
import fs from 'fs';
import { pathToFileURL } from 'url';
import { parseKohadaShowAsset, type ParserOptions } from './kohadaParser';
import { readCueSteps } from './cueSteps';
import { PlaylistDownloader } from './playlistDownloader';
import { createDialogSeam } from './dialogSeam';
import { installCloseGuard } from './closeGuard';
import { registerProjectIpc } from './projectIpc';
import { showFromDisk } from './projectCore';
import { readRegistry } from './projectStore';
import { createHistory, type VersionedShow } from './showHistory';
import { registerBundleExportIpc } from './bundleExporter';
import { registerShareIpc } from './shareIpc';
import { registerMcpIpc } from './mcpIpc';

interface StoredConfig {
  kohadaAssetPath?: string;
  kohadaAtlasPath?: string | null;
  preferLatestUserAtlas?: boolean;
  [key: string]: unknown;
}

interface ReloadOverrides extends ParserOptions {
  assetPath?: string;
}

interface StoredRecord {
  id?: string;
  title?: string;
  updatedAt?: number;
  [key: string]: unknown;
}

const atlasPathMap = new Map<string, string>(); // guid -> absolute pngPath
let loadedAssetPath: string | null = null; // the venue asset the window shows

protocol.registerSchemesAsPrivileged([
  { scheme: 'kohada-atlas', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
]);

function registerAtlases<T extends { sourcePath?: string; atlases?: Record<string, string> } | null>(parsed: T): T {
  if (parsed?.sourcePath) loadedAssetPath = parsed.sourcePath;
  if (parsed && parsed.atlases) {
    for (const [guid, pngPath] of Object.entries(parsed.atlases)) {
      atlasPathMap.set(guid, pngPath);
    }
  }
  return parsed;
}

const APP_ROOT = path.resolve(__dirname, '..');
// KOHADA_DATA_DIR (absolute path) moves shows/, config.json etc. somewhere else,
// e.g. so a test instance never touches the real library.
const DATA_ROOT =
  process.env.KOHADA_DATA_DIR && path.isAbsolute(process.env.KOHADA_DATA_DIR)
    ? path.resolve(process.env.KOHADA_DATA_DIR)
    : app.isPackaged
      ? process.env.PORTABLE_EXECUTABLE_DIR || app.getPath('userData')
      : APP_ROOT;
const SHOWS_DIR = path.join(DATA_ROOT, 'shows');
const SETLISTS_DIR = path.join(DATA_ROOT, 'setlists');
const SECTIONS_DIR = path.join(DATA_ROOT, 'sections');
const CONFIG_PATH = path.join(DATA_ROOT, 'config.json');
const DEFAULT_KOHADA_ASSET =
  'D:\\VRChat Projects\\Unity\\2027 Home\\Assets\\KHDakaKohada\\KohadaLX\\Core\\Presets\\KohadaLX_PresetShow.asset';

function ensureDirs(): void {
  for (const dir of [DATA_ROOT, SHOWS_DIR, SETLISTS_DIR, SECTIONS_DIR]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
}

// Window / taskbar icon. Packaged builds keep a copy outside app.asar, because
// Windows cannot load an .ico from inside the archive.
const APP_ICON = app.isPackaged
  ? path.join(process.resourcesPath, 'icon.ico')
  : path.join(APP_ROOT, 'build', 'icon.ico');

let mainWindow: BrowserWindow | null = null;

function createWindow(): void {
  ensureDirs();

  // Automatically grant Web MIDI permissions for native Windows MIDI (loopMIDI, hardware, etc.)
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    if (permission === 'midi' || permission === 'midiSysex') {
      return callback(true);
    }
    callback(true);
  });

  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
    if (permission === 'midi' || permission === 'midiSysex') {
      return true;
    }
    return true;
  });

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 640,
    minHeight: 480,
    backgroundColor: '#0a0c10',
    title: 'Kohada Show Studio',
    icon: APP_ICON,
    titleBarStyle: 'hidden',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  closeGuard.attach(mainWindow);

  mainWindow.on('maximize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window:maximized-changed', true);
    }
  });

  mainWindow.on('unmaximize', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window:maximized-changed', false);
    }
  });

  // Remove the native menu bar completely so pressing Alt (e.g. Alt + Scroll zoom)
  // never pops up the Windows File/Edit/View menu bar.
  Menu.setApplicationMenu(null);
  mainWindow.setMenu(null);
  mainWindow.removeMenu();

  const isDev = process.env.VITE_DEV_SERVER_URL;
  if (isDev) {
    mainWindow.loadURL(isDev);
  } else {
    mainWindow.loadFile(path.join(APP_ROOT, 'dist', 'index.html'));
  }
}

app.whenReady().then(() => {
  protocol.handle('kohada-atlas', async (request) => {
    const url = new URL(request.url);
    const guid = (url.hostname || url.pathname.replace(/^\/+/, '')).replace(/\.png$/i, '');
    const pngPath = atlasPathMap.get(guid);
    if (!pngPath || !fs.existsSync(pngPath)) {
      return new Response('Atlas not found', { status: 404 });
    }
    const { body } = await net.fetch(pathToFileURL(pngPath).toString());
    // The header lets the window read the pixels, which it needs to draw the agent's cue sheet.
    return new Response(body, { headers: { 'Content-Type': 'image/png', 'Access-Control-Allow-Origin': '*' } });
  });
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// Every native dialog goes through this seam (see electron/dialogSeam.ts).
const dialogs = createDialogSeam(() => mainWindow);
const closeGuard = installCloseGuard(() => mainWindow, dialogs);

function showOpenDialogWithWindow(options: Electron.OpenDialogOptions) {
  return dialogs.open(options);
}

function showSaveDialogWithWindow(options: Electron.SaveDialogOptions) {
  return dialogs.save(options);
}

// Project folders: save / save as / open / collect, and the launcher list (shows:list).
const projectIpc = registerProjectIpc({
  dialogs,
  configPath: CONFIG_PATH,
  showsDir: SHOWS_DIR,
  fallbackDir: () => app.getPath('documents'),
  ffprobePath: () => path.join(PLAYLIST_TOOLS_DIR, 'ffmpeg', 'ffprobe.exe'),
});

// Show bundle (.kshowbundle) export + Kohada asset export data.
const bundleExportIpc = registerBundleExportIpc({
  dialogs,
  configPath: CONFIG_PATH,
  projectIpc,
  fallbackDir: () => app.getPath('documents'),
  getDefaultAssetPath: () => DEFAULT_KOHADA_ASSET,
  getParserOptions: () => getParserOptionsFromConfig(),
  appVersion: app.getVersion(),
});

// Sharing with other people: .kproject / .ksong files, and finding missing audio.
registerShareIpc({
  dialogs,
  configPath: CONFIG_PATH,
  projectIpc,
  downloadsDir: () => app.getPath('downloads'),
  documentsDir: () => app.getPath('documents'),
  ffprobePath: () => path.join(PLAYLIST_TOOLS_DIR, 'ffmpeg', 'ffprobe.exe'),
  atlasPaths: atlasPathMap,
  appVersion: app.getVersion(),
  senderIdPath: path.join(SHOWS_DIR, '.share-id'),
});

// Agent connection (MCP server): off until the owner turns it on. See electron/mcpServer.ts.
const mcpIpc = registerMcpIpc({
  getWindow: () => mainWindow,
  dir: path.isAbsolute(process.env.KOHADA_DATA_DIR || '') ? DATA_ROOT : app.getPath('userData'),
});
// Not before-quit: the unsaved-changes prompt can still cancel the quit after that.
app.on('will-quit', () => mcpIpc.shutdown());

// Local version history (autosave drafts + named checkpoints), keyed by show id.
const showHistory = createHistory(path.join(SHOWS_DIR, '.history'));
ipcMain.handle('versions:list', () => showHistory.list());
ipcMain.handle('versions:read', (_evt, key: string) => showHistory.read(key));
ipcMain.handle('versions:save', (_evt, show: VersionedShow, name?: string) =>
  showHistory.save(show, name)
);

// ---- IPC Handlers ----

ipcMain.handle('window:minimize', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.minimize();
  }
});

ipcMain.handle('window:toggleMaximize', () => {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  if (mainWindow.isMaximized()) {
    mainWindow.unmaximize();
  } else {
    mainWindow.maximize();
  }
  return mainWindow.isMaximized();
});

ipcMain.handle('window:close', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.close();
  }
});

ipcMain.handle('window:isMaximized', () => {
  return Boolean(mainWindow && !mainWindow.isDestroyed() && mainWindow.isMaximized());
});

function resolveAudioDialogDefaultPath(hintPath: unknown): string | undefined {
  if (typeof hintPath === 'string' && hintPath.trim()) {
    const resolved = path.resolve(hintPath.trim());
    try {
      const st = fs.statSync(resolved);
      return st.isDirectory() ? resolved : path.dirname(resolved);
    } catch {
      const parent = path.dirname(resolved);
      try {
        if (fs.statSync(parent).isDirectory()) return parent;
      } catch {
        // fall through to project browseDir
      }
    }
  }
  return projectIpc.browseDir('audio');
}

ipcMain.handle('dialog:openAudio', async (_evt, hintPath?: unknown) => {
  const res = await showOpenDialogWithWindow({
    title: 'Import Song Audio',
    defaultPath: resolveAudioDialogDefaultPath(hintPath),
    properties: ['openFile'],
    filters: [
      { name: 'Audio Files', extensions: ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (res.canceled || !res.filePaths.length) return null;
  const filePath = res.filePaths[0];
  return {
    filePath,
    fileName: path.basename(filePath),
  };
});

ipcMain.handle('dialog:openAudioMultiple', async (_evt, hintPath?: unknown) => {
  const res = await showOpenDialogWithWindow({
    title: 'Import Song Audio (Select One or More)',
    defaultPath: resolveAudioDialogDefaultPath(hintPath),
    properties: ['openFile', 'multiSelections'],
    filters: [
      { name: 'Audio Files', extensions: ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (res.canceled || !res.filePaths.length) return [];
  const sorted = [...res.filePaths].sort((a, b) =>
    path.basename(a).localeCompare(path.basename(b), undefined, { numeric: true, sensitivity: 'base' })
  );
  return sorted.map((filePath) => ({
    filePath,
    fileName: path.basename(filePath),
  }));
});

ipcMain.handle('dialog:openSections', async () => {
  const res = await showOpenDialogWithWindow({
    title: 'Import External Song Sections (.json, .txt, .csv)',
    defaultPath: projectIpc.browseDir('root'),
    properties: ['openFile'],
    filters: [
      { name: 'Section Files', extensions: ['json', 'txt', 'csv'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (res.canceled || !res.filePaths.length) return null;
  const filePath = res.filePaths[0];
  return {
    filePath,
    fileName: path.basename(filePath),
    content: fs.readFileSync(filePath, 'utf8'),
  };
});

ipcMain.handle('dialog:openShowPlan', async () => {
  const res = await showOpenDialogWithWindow({
    title: 'Import Kohada Show Plan (.kplan.json / .kshow.json)',
    defaultPath: projectIpc.browseDir('root'),
    properties: ['openFile'],
    filters: [
      { name: 'Kohada Show Plan / Show', extensions: ['json', 'kplan', 'kshow'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (res.canceled || !res.filePaths.length) return null;
  const filePath = res.filePaths[0];
  return {
    filePath,
    fileName: path.basename(filePath),
    content: fs.readFileSync(filePath, 'utf8'),
  };
});

ipcMain.handle('audio:exists', async (_evt, filePath: string) => {
  return !!(filePath && fs.existsSync(filePath));
});

// Modified time + size: how the renderer's track cache notices an edited or replaced file.
ipcMain.handle('audio:stat', async (_evt, filePath: string) => {
  try {
    const stats = await fs.promises.stat(filePath);
    return stats.isFile() ? { mtimeMs: stats.mtimeMs, size: stats.size } : null;
  } catch {
    return null;
  }
});

ipcMain.handle('audio:readFile',async (_evt, filePath: string) => {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`Audio file not found: ${filePath}`);
  }
  const buf = fs.readFileSync(filePath);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
});

function readConfigSafe(): StoredConfig {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')) as StoredConfig;
    }
  } catch (e) {
    console.error('Config read error:', e);
  }
  return {};
}

function getParserOptionsFromConfig(overrides: ParserOptions = {}): ParserOptions {
  const cfg = readConfigSafe();
  return {
    atlasOverridePath:
      overrides.atlasOverridePath !== undefined
        ? overrides.atlasOverridePath
        : cfg.kohadaAtlasPath || null,
    preferLatestUserAtlas:
      overrides.preferLatestUserAtlas !== undefined
        ? overrides.preferLatestUserAtlas
        : cfg.preferLatestUserAtlas !== false,
  };
}

ipcMain.handle('dialog:openKohadaAsset', async () => {
  // The venue asset lives in the Unity project, so start next to the one in use;
  // only fall back to the project folder when none is configured.
  const assetPath = readConfigSafe().kohadaAssetPath;
  const assetDir =
    assetPath && fs.existsSync(path.dirname(assetPath)) ? path.dirname(assetPath) : undefined;
  const res = await showOpenDialogWithWindow({
    title: 'Import KohadaShow Unity Asset',
    defaultPath: assetDir || projectIpc.browseDir('root'),
    properties: ['openFile'],
    filters: [
      { name: 'Unity Show Asset', extensions: ['asset'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (res.canceled || !res.filePaths.length) return null;
  return registerAtlases(parseKohadaShowAsset(res.filePaths[0], getParserOptionsFromConfig()));
});

ipcMain.handle('dialog:openKohadaAtlas', async () => {
  const cfg = readConfigSafe();
  const defaultDir =
    (cfg.kohadaAtlasPath && fs.existsSync(path.dirname(cfg.kohadaAtlasPath))
      ? path.dirname(cfg.kohadaAtlasPath)
      : null) ||
    (cfg.kohadaAssetPath && fs.existsSync(path.dirname(cfg.kohadaAssetPath))
      ? path.dirname(cfg.kohadaAssetPath)
      : projectIpc.browseDir('root'));

  const res = await showOpenDialogWithWindow({
    title: 'Select CueDiagramAtlas.png (Custom Preview Atlas)',
    defaultPath: defaultDir,
    properties: ['openFile'],
    filters: [
      { name: 'Cue Diagram Atlas PNG', extensions: ['png'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (res.canceled || !res.filePaths.length) return null;
  return { filePath: res.filePaths[0] };
});

ipcMain.handle('kohada:loadDefault', async () => {
  try {
    const cfg = readConfigSafe();
    let targetPath = DEFAULT_KOHADA_ASSET;
    if (cfg.kohadaAssetPath && fs.existsSync(cfg.kohadaAssetPath)) {
      targetPath = cfg.kohadaAssetPath;
    }
    if (fs.existsSync(targetPath)) {
      return registerAtlases(parseKohadaShowAsset(targetPath, getParserOptionsFromConfig()));
    }
  } catch (err) {
    console.error('Failed to load default Kohada show:', err);
  }
  return null;
});

// What the looks light, for the agent's view_cues. Only ever reads the asset that is loaded.
ipcMain.handle('kohada:cueSteps', (_evt, cueIds: unknown) =>
  loadedAssetPath && Array.isArray(cueIds) ? readCueSteps(loadedAssetPath, cueIds.slice(0, 400).map(String), [...atlasPathMap.values()]) : {}
);

ipcMain.handle('kohada:reload', async (_evt, overrides: ReloadOverrides = {}) => {
  const cfg = readConfigSafe();
  const targetPath =
    overrides.assetPath ||
    (cfg.kohadaAssetPath && fs.existsSync(cfg.kohadaAssetPath)
      ? cfg.kohadaAssetPath
      : DEFAULT_KOHADA_ASSET);
  if (!targetPath || !fs.existsSync(targetPath)) {
    throw new Error(`Kohada .asset not found: ${targetPath}`);
  }
  return registerAtlases(parseKohadaShowAsset(targetPath, getParserOptionsFromConfig(overrides)));
});

ipcMain.handle('kohada:parseAsset', async (_evt, filePath: string, overrides: ParserOptions = {}) => {
  return registerAtlases(parseKohadaShowAsset(filePath, getParserOptionsFromConfig(overrides)));
});

// 'shows:list' is registered by registerProjectIpc: it returns the registered
// project folders together with the legacy shows in SHOWS_DIR.

ipcMain.handle('shows:save', async (_evt, showData: StoredRecord) => {
  ensureDirs();
  const id = showData.id || `show_${Date.now()}`;
  const toSave = {
    ...showData,
    id,
    updatedAt: Date.now(),
  };
  const outPath = path.join(SHOWS_DIR, `${id}.kshow.json`);
  fs.writeFileSync(outPath, JSON.stringify(toSave, null, 2), 'utf8');
  return toSave;
});

ipcMain.handle('shows:delete', async (_evt, showId: string) => {
  ensureDirs();
  const target = path.join(SHOWS_DIR, `${showId}.kshow.json`);
  if (fs.existsSync(target)) {
    fs.unlinkSync(target);
  }
  return true;
});

ipcMain.handle('export:kshow', async (_evt, showData: StoredRecord) => {
  const safeName = (showData.title || 'KohadaShow').replace(/[<>:"/\\|?*]+/g, '_');
  const target = projectIpc.exportTarget(`${safeName}.kshow.json`);
  const res = await showSaveDialogWithWindow({
    title: 'Export Kohada Show Package (.kshow.json)',
    defaultPath: target.defaultPath,
    filters: [{ name: 'Kohada Show File', extensions: ['kshow.json', 'json'] }],
  });
  try {
    if (res.canceled || !res.filePath) return null;
    fs.writeFileSync(res.filePath, JSON.stringify(showData, null, 2), 'utf8');
  } finally {
    target.done(); // removes exports/ again only if it was created just now and is still empty
  }
  return res.filePath;
});

ipcMain.handle('import:kshow', async () => {
  const res = await showOpenDialogWithWindow({
    title: 'Import Kohada Show File',
    defaultPath: projectIpc.browseDir('root'),
    properties: ['openFile'],
    filters: [{ name: 'Kohada Show File', extensions: ['json', 'kshow'] }],
  });
  if (res.canceled || !res.filePaths.length) return null;
  const raw = fs.readFileSync(res.filePaths[0], 'utf8');
  const parsed = JSON.parse(raw);
  if (parsed && typeof parsed === 'object' && parsed.projectFormat) {
    // A project file imported as a stand-alone copy: make its relative audio
    // references absolute, but do not attach it to that project folder.
    const { projectDir: _dir, ...show } = showFromDisk(parsed, path.dirname(res.filePaths[0]));
    return show;
  }
  return parsed;
});

ipcMain.handle(
  'export:midi',
  async (_evt, { title, bytes }: { title?: string; bytes: number[] | Uint8Array }) => {
    const safeName = (title || 'KohadaShow').replace(/[<>:"/\\|?*]+/g, '_');
    const target = projectIpc.exportTarget(`${safeName}.mid`);
    const res = await showSaveDialogWithWindow({
      title: 'Export Standard MIDI File (.mid)',
      defaultPath: target.defaultPath,
      filters: [{ name: 'Standard MIDI File', extensions: ['mid'] }],
    });
    try {
      if (res.canceled || !res.filePath) return null;
      fs.writeFileSync(res.filePath, Buffer.from(bytes));
    } finally {
      target.done();
    }
    return res.filePath;
  }
);

ipcMain.handle('config:load', async () => {
  try {
    if (fs.existsSync(CONFIG_PATH)) {
      return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    }
  } catch (e) {
    console.error('Config load error:', e);
  }
  return {};
});

ipcMain.handle('config:save', async (_evt, cfg: StoredConfig) => {
  // The list of known project folders is owned by the main process: a settings
  // save from the renderer (which may hold an older copy) must never drop it.
  const projects = readRegistry(CONFIG_PATH);
  const next: StoredConfig = { ...cfg };
  if (projects.length) next.projects = projects;
  else delete next.projects;
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2), 'utf8');
  return true;
});

// ---- Setlist IPC Handlers ----

ipcMain.handle('setlists:list', async () => {
  ensureDirs();
  const files = fs.readdirSync(SETLISTS_DIR).filter((f) => f.endsWith('.ksetlist.json'));
  const setlists: StoredRecord[] = [];
  for (const file of files) {
    try {
      const data = JSON.parse(
        fs.readFileSync(path.join(SETLISTS_DIR, file), 'utf8')
      ) as StoredRecord;
      setlists.push(data);
    } catch (e) {
      console.error('Failed reading setlist', file, e);
    }
  }
  setlists.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return setlists;
});

ipcMain.handle('setlists:save', async (_evt, setlistData: StoredRecord) => {
  ensureDirs();
  const id = setlistData.id || `setlist_${Date.now()}`;
  const toSave = {
    ...setlistData,
    id,
    updatedAt: Date.now(),
  };
  const outPath = path.join(SETLISTS_DIR, `${id}.ksetlist.json`);
  fs.writeFileSync(outPath, JSON.stringify(toSave, null, 2), 'utf8');
  return toSave;
});

ipcMain.handle('setlists:delete', async (_evt, setlistId: string) => {
  ensureDirs();
  const target = path.join(SETLISTS_DIR, `${setlistId}.ksetlist.json`);
  if (fs.existsSync(target)) {
    fs.unlinkSync(target);
  }
  return true;
});

ipcMain.handle('export:ksetlist', async (_evt, setlistData: StoredRecord) => {
  const safeName = (setlistData.title || 'KohadaSetlist').replace(/[<>:"/\\|?*]+/g, '_');
  const target = projectIpc.exportTarget(`${safeName}.ksetlist.json`);
  const res = await showSaveDialogWithWindow({
    title: 'Export Kohada Setlist (.ksetlist.json)',
    defaultPath: target.defaultPath,
    filters: [{ name: 'Kohada Setlist File', extensions: ['ksetlist.json', 'json'] }],
  });
  try {
    if (res.canceled || !res.filePath) return null;
    fs.writeFileSync(res.filePath, JSON.stringify(setlistData, null, 2), 'utf8');
  } finally {
    target.done();
  }
  return res.filePath;
});

ipcMain.handle('import:ksetlist', async () => {
  const res = await showOpenDialogWithWindow({
    title: 'Import Kohada Setlist File',
    defaultPath: projectIpc.browseDir('root'),
    properties: ['openFile'],
    filters: [{ name: 'Kohada Setlist File', extensions: ['json', 'ksetlist'] }],
  });
  if (res.canceled || !res.filePaths.length) return null;
  const raw = fs.readFileSync(res.filePaths[0], 'utf8');
  return JSON.parse(raw);
});

// ---- YouTube Music playlist download (yt-dlp) ----
// All process spawning and file writing for this feature happens in the main
// process (electron/playlistDownloader.ts); the renderer only gets these calls.

// Tools live in the per-user app data folder, never in the repo / install dir.
const PLAYLIST_TOOLS_DIR =
  process.env.KOHADA_TOOLS_DIR && path.isAbsolute(process.env.KOHADA_TOOLS_DIR)
    ? path.resolve(process.env.KOHADA_TOOLS_DIR)
    : path.join(app.getPath('userData'), 'tools');

const playlistDownloader = new PlaylistDownloader({
  toolsDir: PLAYLIST_TOOLS_DIR,
  electronExecPath: process.execPath,
  emit: (event) => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('playlist:event', event);
    }
  },
});

// Never leave yt-dlp / ffmpeg running (or partial files behind) once the app is gone.
app.on('before-quit', () => {
  playlistDownloader.shutdown();
  bundleExportIpc.cleanup();
});
app.on('window-all-closed', () => {
  playlistDownloader.shutdown();
  bundleExportIpc.cleanup();
});
process.on('exit', () => {
  playlistDownloader.shutdown();
  bundleExportIpc.cleanup();
});

ipcMain.handle('playlist:getInfo', async () => {
  const cfg = readConfigSafe();
  return {
    state: playlistDownloader.getState(),
    lastDestination: typeof cfg.playlistDownloadDir === 'string' ? cfg.playlistDownloadDir : '',
    toolsDir: playlistDownloader.getToolsDir(),
  };
});

ipcMain.handle('playlist:pickFolder', async (_evt, current: unknown) => {
  const cfg = readConfigSafe();
  const candidates = [current, cfg.playlistDownloadDir, app.getPath('music')];
  const defaultPath = candidates.find(
    (p): p is string => typeof p === 'string' && path.isAbsolute(p) && fs.existsSync(p)
  );
  const res = await showOpenDialogWithWindow({
    title: 'Choose where to save the playlist',
    defaultPath,
    properties: ['openDirectory', 'createDirectory'],
  });
  if (res.canceled || !res.filePaths.length) return null;
  return res.filePaths[0];
});

ipcMain.handle('playlist:check', async (_evt, request: unknown) => playlistDownloader.check(request));

ipcMain.handle('playlist:start', async (_evt, request: unknown) => {
  const result = playlistDownloader.start(request);
  if (result.ok && result.destination) {
    try {
      // Remember the folder for next time (read-modify-write keeps other settings).
      // A project's own folder is that project's default already; it must not
      // become the any-folder default used when no project is open.
      const cfg = readConfigSafe();
      if (
        cfg.playlistDownloadDir !== result.destination &&
        !projectIpc.isInsideKnownProject(result.destination)
      ) {
        fs.writeFileSync(
          CONFIG_PATH,
          JSON.stringify({ ...cfg, playlistDownloadDir: result.destination }, null, 2),
          'utf8'
        );
      }
    } catch (e) {
      console.error('Config save error:', e);
    }
  }
  return { ok: result.ok, error: result.error };
});

ipcMain.handle('playlist:cancel', async () => playlistDownloader.cancel());

ipcMain.handle('playlist:updateTools', async () => playlistDownloader.updateTool());

ipcMain.handle('playlist:openDestination', async () => {
  // Only ever opens the folder of the current / last run, never a renderer-supplied path.
  const dir = playlistDownloader.getState()?.destination;
  if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return false;
  return (await shell.openPath(dir)) === '';
});

ipcMain.handle('playlist:openToolsFolder', async () => {
  fs.mkdirSync(PLAYLIST_TOOLS_DIR, { recursive: true });
  return (await shell.openPath(PLAYLIST_TOOLS_DIR)) === '';
});
