import { contextBridge, ipcRenderer, webUtils } from 'electron';

interface FileWithLegacyPath extends File {
  path?: string;
}

contextBridge.exposeInMainWorld('kohadaAPI', {
  getPathForFile: (file: FileWithLegacyPath) => {
    try {
      return webUtils && typeof webUtils.getPathForFile === 'function'
        ? webUtils.getPathForFile(file)
        : file?.path || '';
    } catch {
      return file?.path || '';
    }
  },
  openAudioDialog: (defaultPath?: string) => ipcRenderer.invoke('dialog:openAudio', defaultPath),
  openAudioFilesDialog: (defaultPath?: string) => ipcRenderer.invoke('dialog:openAudioMultiple', defaultPath),
  openSectionsDialog: () => ipcRenderer.invoke('dialog:openSections'),
  openShowPlanDialog: () => ipcRenderer.invoke('dialog:openShowPlan'),
  audioExists: (filePath: string) => ipcRenderer.invoke('audio:exists', filePath),
  readAudioFile: (filePath: string) => ipcRenderer.invoke('audio:readFile', filePath),
  statAudioFile: (filePath: string) => ipcRenderer.invoke('audio:stat', filePath),
  openKohadaAssetDialog: () => ipcRenderer.invoke('dialog:openKohadaAsset'),
  openKohadaAtlasDialog: () => ipcRenderer.invoke('dialog:openKohadaAtlas'),
  loadDefaultKohadaShow: () => ipcRenderer.invoke('kohada:loadDefault'),
  reloadKohadaShow: (overrides?: unknown) => ipcRenderer.invoke('kohada:reload', overrides),
  parseKohadaAsset: (filePath: string, overrides?: unknown) =>
    ipcRenderer.invoke('kohada:parseAsset', filePath, overrides),
  listShows: () => ipcRenderer.invoke('shows:list'),
  saveShow: (showData: unknown) => ipcRenderer.invoke('shows:save', showData),
  deleteShow: (showId: string) => ipcRenderer.invoke('shows:delete', showId),
  exportKShow: (showData: unknown) => ipcRenderer.invoke('export:kshow', showData),
  importKShow: () => ipcRenderer.invoke('import:kshow'),
  exportMidi: (payload: unknown) => ipcRenderer.invoke('export:midi', payload),
  loadConfig: () => ipcRenderer.invoke('config:load'),
  saveConfig: (cfg: unknown) => ipcRenderer.invoke('config:save', cfg),
  listSetlists: () => ipcRenderer.invoke('setlists:list'),
  saveSetlist: (data: unknown) => ipcRenderer.invoke('setlists:save', data),
  deleteSetlist: (id: string) => ipcRenderer.invoke('setlists:delete', id),
  exportKSetlist: (data: unknown) => ipcRenderer.invoke('export:ksetlist', data),
  importKSetlist: () => ipcRenderer.invoke('import:ksetlist'),
  windowMinimize: () => ipcRenderer.invoke('window:minimize'),
  windowToggleMaximize: () => ipcRenderer.invoke('window:toggleMaximize'),
  windowClose: () => ipcRenderer.invoke('window:close'),
  windowIsMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  pickPlaylistFolder: (current?: string) => ipcRenderer.invoke('playlist:pickFolder', current),
  checkPlaylistDownload: (request: unknown) => ipcRenderer.invoke('playlist:check', request),
  startPlaylistDownload: (request: unknown) => ipcRenderer.invoke('playlist:start', request),
  cancelPlaylistDownload: () => ipcRenderer.invoke('playlist:cancel'),
  getPlaylistDownloadInfo: () => ipcRenderer.invoke('playlist:getInfo'),
  openPlaylistDestination: () => ipcRenderer.invoke('playlist:openDestination'),
  openPlaylistToolsFolder: () => ipcRenderer.invoke('playlist:openToolsFolder'),
  updatePlaylistTools: () => ipcRenderer.invoke('playlist:updateTools'),
  onPlaylistDownloadEvent: (callback: (event: unknown) => void) => {
    const handler = (_evt: Electron.IpcRendererEvent, event: unknown) => callback(event);
    ipcRenderer.on('playlist:event', handler);
    return () => ipcRenderer.removeListener('playlist:event', handler);
  },
  // Project folders (electron/projectIpc.ts)
  saveProject: (show: unknown, projectDir: string) => ipcRenderer.invoke('project:save', show, projectDir),
  saveProjectAs: (show: unknown, fromDir?: string | null) =>
    ipcRenderer.invoke('project:saveAs', show, fromDir),
  openProject: (mode?: 'folder' | 'file') => ipcRenderer.invoke('project:open', mode),
  locateProject: (oldDir: string) => ipcRenderer.invoke('project:locate', oldDir),
  forgetProject: (dir: string) => ipcRenderer.invoke('project:forget', dir),
  scanProjectExternal: (show: unknown, projectDir?: string | null) =>
    ipcRenderer.invoke('project:scanExternal', show, projectDir),
  collectProjectFiles: (show: unknown, projectDir: string) =>
    ipcRenderer.invoke('project:collect', show, projectDir),
  addProjectAudio: (projectDir: string, sourcePath: string) =>
    ipcRenderer.invoke('project:addAudio', projectDir, sourcePath),
  setCurrentProject: (dir: string | null) => ipcRenderer.invoke('project:setCurrent', dir),
  revealProject: (dir: string) => ipcRenderer.invoke('project:reveal', dir),
  setProjectDirty: (dirty: boolean) => ipcRenderer.send('project:dirty', dirty === true),
  confirmWindowClose: () => ipcRenderer.invoke('app:confirmClose'),
  onWindowCloseRequested: (callback: () => void) => {
    const handler = () => {
      // Tells the main process this page is alive and showing its own prompt.
      ipcRenderer.send('app:close-ack');
      callback();
    };
    ipcRenderer.on('app:close-requested', handler);
    return () => ipcRenderer.removeListener('app:close-requested', handler);
  },
  // Local version history (electron/showHistory.ts)
  listVersions: () => ipcRenderer.invoke('versions:list'),
  readVersion: (key: string) => ipcRenderer.invoke('versions:read', key),
  saveVersion: (show: unknown, name?: string) => ipcRenderer.invoke('versions:save', show, name),
  // Agent connection (electron/mcpIpc.ts)
  getMcpStatus: () => ipcRenderer.invoke('mcp:getStatus'),
  setMcpEnabled: (enabled: boolean) => ipcRenderer.invoke('mcp:setEnabled', enabled),
  setMcpPort: (port: number) => ipcRenderer.invoke('mcp:setPort', port),
  newMcpToken: () => ipcRenderer.invoke('mcp:newToken'),
  copyMcpConnection: (kind: 'command' | 'json') => ipcRenderer.invoke('mcp:copyConnection', kind),
  onMcpStatus: (callback: (status: unknown) => void) => {
    const handler = (_evt: Electron.IpcRendererEvent, status: unknown) => callback(status);
    ipcRenderer.on('mcp:status', handler);
    return () => ipcRenderer.removeListener('mcp:status', handler);
  },
  answerAgent: (onRequest: (request: unknown) => void, onCancel: (id: number) => void) => {
    const request = (_evt: Electron.IpcRendererEvent, value: unknown) => onRequest(value);
    const cancel = (_evt: Electron.IpcRendererEvent, id: number) => onCancel(id);
    ipcRenderer.on('mcp:request', request);
    ipcRenderer.on('mcp:cancel', cancel);
    ipcRenderer.send('mcp:ready', true);
    return () => {
      ipcRenderer.send('mcp:ready', false);
      ipcRenderer.removeListener('mcp:request', request);
      ipcRenderer.removeListener('mcp:cancel', cancel);
    };
  },
  isAgentCallWaiting: (id: number) => ipcRenderer.invoke('mcp:isWaiting', id),
  sendAgentReply: (reply: unknown) => ipcRenderer.send('mcp:reply', reply),
  readCueSteps: (cueIds: string[]) => ipcRenderer.invoke('kohada:cueSteps', cueIds),
  // Show bundle (.kshowbundle) export (electron/bundleExporter.ts)
  getKohadaExportData: (assetPathOverride?: string) =>
    ipcRenderer.invoke('kohada:getExportData', assetPathOverride),
  beginShowBundleExport: (request: { showTitle?: string; projectDir?: string | null }) =>
    ipcRenderer.invoke('bundle:beginExport', request),
  writeShowBundleWav: (payload: { exportId: string; itemId: string; wavBytes: Uint8Array | ArrayBuffer }) =>
    ipcRenderer.invoke('bundle:writeWav', payload),
  finishShowBundleExport: (payload: { exportId: string; showJson: string }) =>
    ipcRenderer.invoke('bundle:finishExport', payload),
  abortShowBundleExport: (exportId: string) =>
    ipcRenderer.invoke('bundle:abortExport', exportId),
  openLastShowBundle: () => ipcRenderer.invoke('bundle:openLast'),
  // Sharing with other people (electron/shareIpc.ts)
  shareEstimate: (show: unknown, songId?: string) => ipcRenderer.invoke('share:estimate', show, songId),
  shareExport: (request: unknown) => ipcRenderer.invoke('share:export', request),
  shareReveal: () => ipcRenderer.invoke('share:reveal'),
  shareOpen: (filePath?: string) => ipcRenderer.invoke('share:open', filePath),
  sharePlan: (token: string, show: unknown, palette?: unknown) =>
    ipcRenderer.invoke('share:plan', token, show, palette),
  shareCreateProject: (token: string) => ipcRenderer.invoke('share:createProject', token),
  shareApply: (token: string, show: unknown, projectDir: string, choices: unknown) =>
    ipcRenderer.invoke('share:apply', token, show, projectDir, choices),
  sharePalette: (projectDir: string) => ipcRenderer.invoke('share:palette', projectDir),
  listMissingAudio: (show: unknown) => ipcRenderer.invoke('share:listMissing', show),
  findMissingAudio: (show: unknown, projectDir: string | null, songId?: string) =>
    ipcRenderer.invoke('share:findAudio', show, projectDir, songId),
  onWindowMaximizedChange: (callback: (isMaximized: boolean) => void) => {
    const handler = (_evt: Electron.IpcRendererEvent, isMaximized: unknown) =>
      callback(Boolean(isMaximized));
    ipcRenderer.on('window:maximized-changed', handler);
    return () => ipcRenderer.removeListener('window:maximized-changed', handler);
  },
});
