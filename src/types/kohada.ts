export type CuePlayMode = 'loop' | 'oneshot' | 'hold';

export interface KohadaSprite {
  guid: string;
  x: number;
  yTop: number;
  width: number;
  height: number;
  atlasW: number;
  atlasH: number;
  v: number;
}

export interface KohadaCue {
  page: number;
  slot: number;
  row: number;
  col: number;
  category: string;
  cueId: string;
  name: string;
  empty: boolean;
  fadeBeats: number;
  delaySpread: number;
  darkMove: boolean;
  sequenceStepBeats: number[];
  sequenceTotalBeats: number;
  sequenceLoop: boolean;
  playMode: CuePlayMode;
  cueStrobeHz: number;
  cueGain: number;
  rhythm: number;
  rhythmBeats: number;
  rhythmDepth: number;
  parBreathBeats: number;
  laserPanSwing: boolean;
  laserMulticolor: boolean;
  behaviorSummary: string;
  sprite: KohadaSprite | null;
}

export interface KohadaHit {
  page: number;
  index: number;
  cueId: string;
  name: string;
  empty: boolean;
  fadeBeats: number;
  delaySpread: number;
  sprite: KohadaSprite | null;
}

export interface KohadaPage {
  index: number;
  name: string;
  cues: KohadaCue[];
  hits: KohadaHit[];
}

export interface KohadaUserAtlasEntry {
  path: string;
  guid: string;
  mtimeMs: number;
  spriteCount: number;
  folder: string;
}

export interface KohadaAtlasInfo {
  mode: 'custom' | 'latest-user' | 'asset-default';
  activeAtlasPath: string | null;
  activeAtlasMtimeMs: number | null;
  overridePath: string | null;
  preferLatestUserAtlas: boolean;
  matchedPreferredSprites: number;
  totalResolvedSprites: number;
  availableUserAtlases: KohadaUserAtlasEntry[];
  loadedAt: number;
}

export interface KohadaShowAsset {
  sourcePath: string;
  showName: string;
  pages: KohadaPage[];
  atlases: Record<string, string>;
  atlasInfo: KohadaAtlasInfo;
}

export interface MidiMap {
  channel: number;
  tiles: number[];
  hits: number[];
  go: number;
  direct: number;
  releaseAll: number;
  pagePrev: number;
  pageNext: number;
  tap: number;
  sync: number;
  clearQueue: number;
  accents: number[];
  mutes: number[];
  colors: number[];
  fades: number[];
  speeds: number[];
  masterCC: number;
}

export interface MidiOutputInfo {
  id: string;
  name: string;
  manufacturer: string;
  state: string;
  isLoopMidi: boolean;
}

export interface MidiLogEntry {
  ts: number;
  type: string;
  detail: string;
  label: string;
  sent: boolean;
}

export type TimelineEventType =
  | 'cue'
  | 'hit'
  | 'accent'
  | 'color'
  | 'fade'
  | 'speed'
  | 'master'
  | 'mute'
  | 'release'
  | 'bpm'
  | 'sync'
  | 'marker';

/** A place where the editor divides the value an event holds. Never sent. See lib/spanCuts.ts. */
export interface SpanCut {
  id: string;
  time: number;
  /** Track of the part after the cut, when it is not the event's own. */
  lane?: string;
}

export interface TimelineEvent {
  id: string;
  type: TimelineEventType;
  time: number;
  duration?: number;
  label?: string;
  color?: string;
  page?: number;
  slot?: number;
  row?: number;
  cueId?: string;
  fadeMode?: number | null;
  fadeOverride?: number | null;
  fadeBeats?: number;
  delaySpread?: number;
  lane?: string;
  hitIndex?: number;
  accentIndex?: number;
  accentMode?: 'toggle' | 'hold' | string;
  colorIndex?: number;
  fadeIndex?: number;
  speedIndex?: number;
  value?: number;
  masterValue?: number;
  muteIndex?: number;
  bpm?: number;
  taps?: number;
  note?: string;
  cuts?: SpanCut[];
  /** The value was set on a part of a cut: setting it back joins the parts. */
  fromCut?: boolean;
  /** Only inside the editor: an opened cut, and the event it divides. */
  cut?: boolean;
  cutOf?: string;
  [key: string]: unknown;
}

export interface SongSection {
  id: string;
  name: string;
  start: number;
  end: number;
  role?: string;
  color?: string;
  energy?: number;
  feel?: string | null;
  transition?: string | null;
  colorIndex?: number | null;
  masterPct?: number;
  bpm?: number | null;
  note?: string;
  notes?: string;
  [key: string]: unknown;
}

export interface TrackDef {
  id: string;
  title: string;
  sub?: string;
  accent?: string;
}

export interface ShowMarker {
  id: string;
  time: number;
  label: string;
}

export interface ShowItem {
  id: string;
  kind: 'song' | 'break' | string;
  title: string;
  audioPath?: string;
  audioName?: string;
  duration: number;
  bpm?: number;
  sections?: SongSection[];
  events?: TimelineEvent[];
  markers?: ShowMarker[];
  tracks?: unknown[];
  lightingMode?: string;
  waitForGo?: boolean;
  autoContinue?: boolean;
  notes?: string;
  [key: string]: unknown;
}

export interface ShowData {
  id: string;
  title: string;
  artist?: string;
  items?: ShowItem[];
  activeItemId?: string | null;
  audioPath?: string;
  audioName?: string;
  audioFileName?: string;
  duration: number;
  bpm: number;
  beatOffset?: number;
  events: TimelineEvent[];
  sections?: SongSection[];
  markers?: ShowMarker[];
  tracks?: unknown[];
  peaks?: number[];
  updatedAt?: number;
  createdAt?: number;
  notes?: string;
  [key: string]: unknown;
}

export interface SetlistLightAction {
  kind: 'none' | 'white' | 'blackout' | 'strobe' | 'release' | 'fade_snap' | 'fade_slow' | 'master' | 'cue' | string;
  duration?: number;
  masterValue?: number;
  page?: number;
  slot?: number;
  label?: string;
}

export interface SetlistTransition {
  mode: 'cut' | 'crossfade' | 'fade_out_in' | 'manual' | string;
  durationSec?: number;
  lightAction?: SetlistLightAction;
}

export interface SetlistItem {
  id: string;
  type: 'song' | 'break' | 'ambient' | 'transition' | string;
  showId?: string;
  title?: string;
  audioPath?: string;
  audioName?: string;
  ambientAudioPath?: string;
  duration?: number;
  bpm?: number;
  loop?: boolean;
  ambientLoop?: boolean;
  holdUntilNext?: boolean;
  gain?: number;
  volume?: number;
  ambientVolume?: number;
  lightingAction?: SetlistLightAction;
  masterTarget?: number;
  transition?: SetlistTransition;
  notes?: string;
  [key: string]: unknown;
}

export interface SetlistData {
  id: string;
  title: string;
  description?: string;
  items?: SetlistItem[];
  entries?: SetlistItem[];
  updatedAt?: number;
  createdAt?: number;
  [key: string]: unknown;
}

export interface AppConfig {
  kohadaAssetPath?: string;
  kohadaAtlasPath?: string | null;
  preferLatestUserAtlas?: boolean;
  midiOutputId?: string | null;
  midiOutputName?: string | null;
  midiMap?: Partial<MidiMap>;
  uiTheme?: string;
  [key: string]: unknown;
}

export interface ParserOverrides {
  assetPath?: string;
  atlasOverridePath?: string | null;
  preferLatestUserAtlas?: boolean;
}

export interface AudioDialogResult {
  filePath: string;
  fileName: string;
}

export interface TextFileDialogResult {
  filePath: string;
  fileName: string;
  content: string;
}

export type {
  PlaylistDownloadState,
  PlaylistDownloadEvent,
  PlaylistDownloadInfo,
  PlaylistStartResult,
  PlaylistUpdateResult,
  PlaylistTrackResult,
  PlaylistCheckRename,
  PlaylistCheckResult,
} from '../../electron/playlistCore';
import type {
  PlaylistDownloadEvent,
  PlaylistDownloadInfo,
  PlaylistStartResult,
  PlaylistUpdateResult,
  PlaylistCheckResult,
} from '../../electron/playlistCore';

export interface KohadaAPI {
  getPathForFile: (file: File) => string;
  openAudioDialog: (defaultPath?: string) => Promise<AudioDialogResult | null>;
  openAudioFilesDialog?: (defaultPath?: string) => Promise<AudioDialogResult[]>;
  openSectionsDialog: () => Promise<TextFileDialogResult | null>;
  openShowPlanDialog: () => Promise<TextFileDialogResult | null>;
  audioExists: (filePath: string) => Promise<boolean>;
  readAudioFile: (filePath: string) => Promise<ArrayBuffer>;
  statAudioFile: (filePath: string) => Promise<{ mtimeMs: number; size: number } | null>;
  openKohadaAssetDialog: () => Promise<KohadaShowAsset | null>;
  openKohadaAtlasDialog: () => Promise<{ filePath: string } | null>;
  loadDefaultKohadaShow: () => Promise<KohadaShowAsset | null>;
  reloadKohadaShow: (overrides?: ParserOverrides) => Promise<KohadaShowAsset>;
  parseKohadaAsset: (filePath: string, overrides?: ParserOverrides) => Promise<KohadaShowAsset>;
  listShows: () => Promise<ShowData[]>;
  saveShow: (showData: Partial<ShowData>) => Promise<ShowData>;
  deleteShow: (showId: string) => Promise<boolean>;
  exportKShow: (showData: ShowData) => Promise<string | null>;
  importKShow: () => Promise<ShowData | null>;
  exportMidi: (payload: { title?: string; bytes: number[] | Uint8Array }) => Promise<string | null>;
  loadConfig: () => Promise<AppConfig>;
  saveConfig: (cfg: AppConfig) => Promise<boolean>;
  listSetlists: () => Promise<SetlistData[]>;
  saveSetlist: (data: Partial<SetlistData>) => Promise<SetlistData>;
  deleteSetlist: (id: string) => Promise<boolean>;
  exportKSetlist: (data: SetlistData) => Promise<string | null>;
  importKSetlist: () => Promise<SetlistData | null>;
  windowMinimize: () => Promise<void>;
  windowToggleMaximize: () => Promise<boolean>;
  windowClose: () => Promise<void>;
  windowIsMaximized: () => Promise<boolean>;
  onWindowMaximizedChange: (callback: (isMaximized: boolean) => void) => () => void;
  // YouTube Music playlist download (optional: absent in older preload builds)
  pickPlaylistFolder?: (current?: string) => Promise<string | null>;
  checkPlaylistDownload?: (request: { url: string; destination: string }) => Promise<PlaylistCheckResult>;
  startPlaylistDownload?: (request: {
    url: string;
    destination: string;
    renameExisting?: boolean;
  }) => Promise<PlaylistStartResult>;
  cancelPlaylistDownload?: () => Promise<boolean>;
  getPlaylistDownloadInfo?: () => Promise<PlaylistDownloadInfo>;
  openPlaylistDestination?: () => Promise<boolean>;
  openPlaylistToolsFolder?: () => Promise<boolean>;
  updatePlaylistTools?: () => Promise<PlaylistUpdateResult>;
  onPlaylistDownloadEvent?: (callback: (event: PlaylistDownloadEvent) => void) => () => void;
  // Project folders (optional: absent in older preload builds)
  saveProject?: (show: ShowData, projectDir: string) => Promise<ProjectSaveResult>;
  saveProjectAs?: (show: ShowData, fromDir?: string | null) => Promise<ProjectSaveResult>;
  openProject?: (mode?: 'folder' | 'file') => Promise<ProjectOpenResult>;
  locateProject?: (oldDir: string) => Promise<ProjectOpenResult>;
  forgetProject?: (dir: string) => Promise<boolean>;
  scanProjectExternal?: (show: ShowData, projectDir?: string | null) => Promise<ProjectExternalScan>;
  collectProjectFiles?: (show: ShowData, projectDir: string) => Promise<ProjectCollectResult>;
  addProjectAudio?: (projectDir: string, sourcePath: string) => Promise<ProjectAddAudioResult>;
  setCurrentProject?: (dir: string | null) => Promise<string | null>;
  revealProject?: (dir: string) => Promise<boolean>;
  setProjectDirty?: (dirty: boolean) => void;
  confirmWindowClose?: () => Promise<void>;
  onWindowCloseRequested?: (callback: () => void) => () => void;
  // Local version history
  listVersions?: () => Promise<ShowVersionRow[]>;
  readVersion?: (key: string) => Promise<{ name: string; time: number; show: ShowData }>;
  saveVersion?: (show: ShowData, name?: string) => Promise<string>;
  // Agent connection (MCP server)
  getMcpStatus?: () => Promise<McpStatus>;
  setMcpEnabled?: (enabled: boolean) => Promise<McpStatus>;
  setMcpPort?: (port: number) => Promise<McpStatus>;
  newMcpToken?: () => Promise<McpStatus>;
  /** Puts the connection command or JSON, with the token, on the clipboard. */
  copyMcpConnection?: (kind: 'command' | 'json') => Promise<boolean>;
  onMcpStatus?: (callback: (status: McpStatus) => void) => () => void;
  /** Starts answering agent calls. Returns how to stop. */
  answerAgent?: (onRequest: (request: AgentRequest) => void, onCancel: (id: number) => void) => () => void;
  /** Whether the agent still waits for this call. */
  isAgentCallWaiting?: (id: number) => Promise<boolean>;
  sendAgentReply?: (reply: AgentReply) => void;
  /** What each step of these looks lights, by cue id. */
  readCueSteps?: (cueIds: string[]) => Promise<Record<string, CueStep[]>>;
  // Show bundle (.kshowbundle) export
  getKohadaExportData?: (assetPathOverride?: string) => Promise<KohadaExportDataResult>;
  beginShowBundleExport?: (request: {
    showTitle?: string;
    projectDir?: string | null;
  }) => Promise<BundleBeginResult>;
  writeShowBundleWav?: (payload: {
    exportId: string;
    itemId: string;
    wavBytes: Uint8Array | ArrayBuffer;
  }) => Promise<{ ok: boolean; bytesWritten: number }>;
  finishShowBundleExport?: (payload: {
    exportId: string;
    showJson: string;
  }) => Promise<BundleFinishResult>;
  abortShowBundleExport?: (exportId: string) => Promise<boolean>;
  openLastShowBundle?: () => Promise<boolean>;
  // Sharing with other people (.kproject / .ksong)
  shareEstimate?: (show: ShowData, songId?: string) => Promise<ShareEstimate>;
  shareExport?: (request: ShareExportRequest) => Promise<ShareExportResult>;
  shareReveal?: () => Promise<boolean>;
  /** Without a path: asks for a file. */
  shareOpen?: (filePath?: string) => Promise<ShareOpenResult>;
  sharePlan?: (
    token: string,
    show: ShowData,
    palette?: { pages: KohadaPage[] } | null
  ) => Promise<{ status: 'ok' | 'error'; message?: string; songs: SongPlan[]; palette: string[] }>;
  shareCreateProject?: (token: string) => Promise<ProjectOpenResult>;
  shareApply?: (
    token: string,
    show: ShowData,
    projectDir: string,
    choices: Array<{ songId: string; action: SongAction; targetId?: string | null }>
  ) => Promise<{ status: 'ok' | 'error'; message?: string; show?: ShowData; replaced?: string[]; added?: string[] }>;
  sharePalette?: (projectDir: string) => Promise<KohadaShowAsset | null>;
  listMissingAudio?: (show: ShowData) => Promise<MissingAudio[]>;
  /** Asks for a folder to search, or with a songId for that song's file. */
  findMissingAudio?: (
    show: ShowData,
    projectDir: string | null,
    songId?: string
  ) => Promise<{ status: 'ok' | 'canceled' | 'error'; message?: string; found: FoundAudio[] }>;
}

// ---- Agent connection (MCP server) ----

export type { AgentImage, AgentLogEntry, AgentRequest, AgentReply, CueStep, McpStatus } from '../../electron/mcpTypes';
import type { AgentReply, AgentRequest, CueStep, McpStatus } from '../../electron/mcpTypes';

// ---- Sharing (.kproject / .ksong) ----

export type { SongPlan, SongAction, SongState } from '../../electron/shareCore';
export type { MissingAudio, FoundAudio } from '../../electron/sharePackage';
export type { ShareEstimate, ShareExportRequest, ShareExportResult, ShareInfo, ShareOpenResult } from '../../electron/shareIpc';
import type { SongAction, SongPlan } from '../../electron/shareCore';
import type { FoundAudio, MissingAudio } from '../../electron/sharePackage';
import type { ShareEstimate, ShareExportRequest, ShareExportResult, ShareOpenResult } from '../../electron/shareIpc';

// ---- Project folders ----

/** One row of a copy / collect report. A file shared by two songs gives two rows. */
export interface ProjectCopyRow {
  songId: string;
  title: string;
  source: string;
  status: 'copied' | 'reused' | 'missing' | 'failed';
  dest?: string;
  renamed?: boolean;
  error?: string;
}

export interface ProjectExternalScan {
  files: Array<{ path: string; exists: boolean; bytes: number; songs: string[] }>;
  totalBytes: number;
  missing: number;
}

export interface ProjectSaveResult {
  status: 'saved' | 'canceled' | 'unregistered' | 'missing-folder' | 'error';
  message?: string;
  /** The show as saved, audio paths absolute, with the runtime-only `projectDir`. */
  show?: ShowData;
  projectDir?: string;
  /** Save As from another project folder: old audio path -> path in the new folder. */
  pathMap?: Record<string, string>;
  copyResults?: ProjectCopyRow[];
  external?: ProjectExternalScan;
}

export interface ProjectOpenResult {
  status: 'opened' | 'canceled' | 'error';
  message?: string;
  show?: ShowData;
}

export interface ProjectCollectResult {
  status: 'done' | 'error';
  message?: string;
  pathMap: Record<string, string>;
  results: ProjectCopyRow[];
}

export interface ProjectAddAudioResult {
  status: 'ok' | 'error';
  message?: string;
  filePath?: string;
  fileName?: string;
  copyStatus?: 'in-project' | 'copied' | 'reused';
  renamed?: boolean;
}

export interface ShowVersionRow {
  key: string;
  name: string;
  time: number;
  id: string;
  title?: string;
}

// ---- Show bundle (.kshowbundle) export ----

export interface KohadaExportDataPayload {
  sourcePath: string;
  identity: {
    version: string;
    assetName: string;
    assetGuid: string;
    assetSha256: string;
    buildId: number | null;
    idleCueName: string;
    houseCueName: string;
  };
  pages: Array<{
    cues: Array<{ cueId: string; name: string }>;
    hits: Array<{ cueId: string; name: string }>;
  }>;
  cues: Array<{
    name: string;
    freezeEffectsOnHitRelease: boolean;
  }>;
}

export type KohadaExportDataResult =
  | {
      ok: true;
      data: KohadaExportDataPayload;
      exporter: { name: string; version: string };
    }
  | {
      ok: false;
      error: string;
    };

export type BundleBeginResult =
  | { status: 'ready'; exportId: string; destination: string }
  | { status: 'canceled' }
  | { status: 'error'; error: string };

export type BundleFinishResult =
  | { ok: true; destination: string }
  | { ok: false; error: string };
