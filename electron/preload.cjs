const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('kohadaAPI', {
  getPathForFile: (file) => {
    try {
      return webUtils && typeof webUtils.getPathForFile === 'function'
        ? webUtils.getPathForFile(file)
        : file?.path || '';
    } catch {
      return file?.path || '';
    }
  },
  openAudioDialog: () => ipcRenderer.invoke('dialog:openAudio'),
  openSectionsDialog: () => ipcRenderer.invoke('dialog:openSections'),
  openShowPlanDialog: () => ipcRenderer.invoke('dialog:openShowPlan'),
  audioExists: (filePath) => ipcRenderer.invoke('audio:exists', filePath),
  readAudioFile: (filePath) => ipcRenderer.invoke('audio:readFile', filePath),
  openKohadaAssetDialog: () => ipcRenderer.invoke('dialog:openKohadaAsset'),
  openKohadaAtlasDialog: () => ipcRenderer.invoke('dialog:openKohadaAtlas'),
  loadDefaultKohadaShow: () => ipcRenderer.invoke('kohada:loadDefault'),
  reloadKohadaShow: (overrides) => ipcRenderer.invoke('kohada:reload', overrides),
  parseKohadaAsset: (filePath, overrides) => ipcRenderer.invoke('kohada:parseAsset', filePath, overrides),
  listVersions: () => ipcRenderer.invoke('versions:list'),
  readVersion: (key) => ipcRenderer.invoke('versions:read', key),
  saveVersion: (show, name) => ipcRenderer.invoke('versions:save', show, name),
  listShows: () => ipcRenderer.invoke('shows:list'),
  saveShow: (showData) => ipcRenderer.invoke('shows:save', showData),
  deleteShow: (showId) => ipcRenderer.invoke('shows:delete', showId),
  exportKShow: (showData) => ipcRenderer.invoke('export:kshow', showData),
  importKShow: () => ipcRenderer.invoke('import:kshow'),
  exportMidi: (payload) => ipcRenderer.invoke('export:midi', payload),
  loadConfig: () => ipcRenderer.invoke('config:load'),
  saveConfig: (cfg) => ipcRenderer.invoke('config:save', cfg),
  listSetlists: () => ipcRenderer.invoke('setlists:list'),
  saveSetlist: (data) => ipcRenderer.invoke('setlists:save', data),
  deleteSetlist: (id) => ipcRenderer.invoke('setlists:delete', id),
  exportKSetlist: (data) => ipcRenderer.invoke('export:ksetlist', data),
  importKSetlist: () => ipcRenderer.invoke('import:ksetlist'),
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowToggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  windowIsMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  onWindowMaximizedChange: (callback) => {
    const handler = (_evt, isMaximized) => callback(Boolean(isMaximized));
    ipcRenderer.on('window:maximized-changed', handler);
    return () => ipcRenderer.removeListener('window:maximized-changed', handler);
  },
});
