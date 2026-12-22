const { app, BrowserWindow, ipcMain, dialog, session, protocol, net } = require('electron');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');
const { parseKohadaShowAsset } = require('./kohadaParser.cjs');

const atlasPathMap = new Map(); // guid -> absolute pngPath

protocol.registerSchemesAsPrivileged([
  { scheme: 'kohada-atlas', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

function registerAtlases(parsed) {
  if (parsed && parsed.atlases) {
    for (const [guid, pngPath] of Object.entries(parsed.atlases)) {
      atlasPathMap.set(guid, pngPath);
    }
  }
  return parsed;
}

const APP_ROOT = path.resolve(__dirname, '..');
const SHOWS_DIR = path.join(APP_ROOT, 'shows');
const CONFIG_PATH = path.join(APP_ROOT, 'config.json');
const DEFAULT_KOHADA_ASSET = 'D:\\VRChat Projects\\Unity\\2027 Home\\Assets\\KHDakaKohada\\KohadaLX\\Core\\Presets\\KohadaLX_PresetShow.asset';

function ensureDirs() {
  if (!fs.existsSync(SHOWS_DIR)) {
    fs.mkdirSync(SHOWS_DIR, { recursive: true });
  }
}

let mainWindow = null;

function createWindow() {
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
    width: 1520,
    height: 940,
    minWidth: 1180,
    minHeight: 720,
    backgroundColor: '#0b0d12',
    title: 'Kohada Show Studio',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  const isDev = process.env.VITE_DEV_SERVER_URL;
  if (isDev) {
    mainWindow.loadURL(isDev);
  } else {
    mainWindow.loadFile(path.join(APP_ROOT, 'dist', 'index.html'));
  }
}

app.whenReady().then(() => {
  protocol.handle('kohada-atlas', (request) => {
    const url = new URL(request.url);
    const guid = (url.hostname || url.pathname.replace(/^\/+/, '')).replace(/\.png$/i, '');
    const pngPath = atlasPathMap.get(guid);
    if (!pngPath || !fs.existsSync(pngPath)) {
      return new Response('Atlas not found', { status: 404 });
    }
    return net.fetch(pathToFileURL(pngPath).toString());
  });
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ---- IPC Handlers ----

ipcMain.handle('dialog:openAudio', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Import Song Audio',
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

ipcMain.handle('dialog:openSections', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Import External Song Sections (.json, .txt, .csv)',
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

ipcMain.handle('audio:readFile', async (_evt, filePath) => {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`Audio file not found: ${filePath}`);
  }
  const buf = fs.readFileSync(filePath);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
});

ipcMain.handle('dialog:openKohadaAsset', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Import KohadaShow Unity Asset',
    properties: ['openFile'],
    filters: [
      { name: 'Unity Show Asset', extensions: ['asset'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  });
  if (res.canceled || !res.filePaths.length) return null;
  return registerAtlases(parseKohadaShowAsset(res.filePaths[0]));
});

ipcMain.handle('kohada:loadDefault', async () => {
  try {
    let targetPath = DEFAULT_KOHADA_ASSET;
    if (fs.existsSync(CONFIG_PATH)) {
      const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
      if (cfg.kohadaAssetPath && fs.existsSync(cfg.kohadaAssetPath)) {
        targetPath = cfg.kohadaAssetPath;
      }
    }
    if (fs.existsSync(targetPath)) {
      return registerAtlases(parseKohadaShowAsset(targetPath));
    }
  } catch (err) {
    console.error('Failed to load default Kohada show:', err);
  }
  return null;
});

ipcMain.handle('kohada:parseAsset', async (_evt, filePath) => {
  return registerAtlases(parseKohadaShowAsset(filePath));
});

ipcMain.handle('shows:list', async () => {
  ensureDirs();
  const files = fs.readdirSync(SHOWS_DIR).filter((f) => f.endsWith('.kshow.json'));
  const shows = [];
  for (const file of files) {
    try {
      const data = JSON.parse(fs.readFileSync(path.join(SHOWS_DIR, file), 'utf8'));
      shows.push(data);
    } catch (e) {
      console.error('Failed reading show', file, e);
    }
  }
  shows.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  return shows;
});

ipcMain.handle('shows:save', async (_evt, showData) => {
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

ipcMain.handle('shows:delete', async (_evt, showId) => {
  ensureDirs();
  const target = path.join(SHOWS_DIR, `${showId}.kshow.json`);
  if (fs.existsSync(target)) {
    fs.unlinkSync(target);
  }
  return true;
});

ipcMain.handle('export:kshow', async (_evt, showData) => {
  const safeName = (showData.title || 'KohadaShow').replace(/[<>:"/\\|?*]+/g, '_');
  const res = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Kohada Show Package (.kshow.json)',
    defaultPath: `${safeName}.kshow.json`,
    filters: [{ name: 'Kohada Show File', extensions: ['kshow.json', 'json'] }],
  });
  if (res.canceled || !res.filePath) return null;
  fs.writeFileSync(res.filePath, JSON.stringify(showData, null, 2), 'utf8');
  return res.filePath;
});

ipcMain.handle('import:kshow', async () => {
  const res = await dialog.showOpenDialog(mainWindow, {
    title: 'Import Kohada Show File',
    properties: ['openFile'],
    filters: [{ name: 'Kohada Show File', extensions: ['json', 'kshow'] }],
  });
  if (res.canceled || !res.filePaths.length) return null;
  const raw = fs.readFileSync(res.filePaths[0], 'utf8');
  return JSON.parse(raw);
});

ipcMain.handle('export:midi', async (_evt, { title, bytes }) => {
  const safeName = (title || 'KohadaShow').replace(/[<>:"/\\|?*]+/g, '_');
  const res = await dialog.showSaveDialog(mainWindow, {
    title: 'Export Standard MIDI File (.mid)',
    defaultPath: `${safeName}.mid`,
    filters: [{ name: 'Standard MIDI File', extensions: ['mid'] }],
  });
  if (res.canceled || !res.filePath) return null;
  fs.writeFileSync(res.filePath, Buffer.from(bytes));
  return res.filePath;
});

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

ipcMain.handle('config:save', async (_evt, cfg) => {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), 'utf8');
  return true;
});
