const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kohadaAPI', {
  openAudioDialog: () => ipcRenderer.invoke('dialog:openAudio'),
  openSectionsDialog: () => ipcRenderer.invoke('dialog:openSections'),
  readAudioFile: (filePath) => ipcRenderer.invoke('audio:readFile', filePath),
  openKohadaAssetDialog: () => ipcRenderer.invoke('dialog:openKohadaAsset'),
  loadDefaultKohadaShow: () => ipcRenderer.invoke('kohada:loadDefault'),
  parseKohadaAsset: (filePath) => ipcRenderer.invoke('kohada:parseAsset', filePath),
  listShows: () => ipcRenderer.invoke('shows:list'),
  saveShow: (showData) => ipcRenderer.invoke('shows:save', showData),
  deleteShow: (showId) => ipcRenderer.invoke('shows:delete', showId),
  exportKShow: (showData) => ipcRenderer.invoke('export:kshow', showData),
  importKShow: () => ipcRenderer.invoke('import:kshow'),
  exportMidi: (payload) => ipcRenderer.invoke('export:midi', payload),
  loadConfig: () => ipcRenderer.invoke('config:load'),
  saveConfig: (cfg) => ipcRenderer.invoke('config:save', cfg),
});
