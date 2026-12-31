// Types for the show bundle compiler. Manifest shapes follow show-bundle-format/SPEC.md (v1).
// Input types are deliberately narrow and local: Studio's ShowData / ShowItem / TimelineEvent
// (src/types/kohada.ts) and the Kohada asset parser's pages are assignable to them.
import type { ProblemCode } from './problems';

export type { ProblemCode };

// ---------------------------------------------------------------- input

export interface StudioEventInput {
  id?: string;
  type: string;
  /** Seconds from the start of the song. */
  time: number;
  /** Seconds. Only hits and strobes use it. */
  duration?: number | null;
  /** Cached display text. Never used to resolve a cue. */
  label?: string;
  /** Cached cue key, if Studio stored one. Never used to resolve a cue. */
  cueId?: string;
  page?: number | null;
  slot?: number | null;
  hitIndex?: number | null;
  accentIndex?: number | null;
  colorIndex?: number | null;
  fadeIndex?: number | null;
  fadeOverride?: number | null;
  speedIndex?: number | null;
  masterValue?: number | null;
  muteIndex?: number | null;
  bpm?: number | null;
}

export interface StudioSectionInput {
  name: string;
  /** Seconds. */
  start: number;
  bpm?: number | null;
}

export interface StudioItemInput {
  id?: string;
  /** 'song' or 'break'. */
  kind: string;
  title?: string;
  /** Seconds. */
  duration?: number;
  bpm?: number;
  sections?: readonly StudioSectionInput[];
  events?: readonly StudioEventInput[];
  lightingMode?: string;
  waitForGo?: boolean;
}

export interface StudioShowInput {
  id?: string;
  title?: string;
  /** The run order. Root-level editor projections (events, sections, ...) are ignored. */
  items?: readonly StudioItemInput[];
}

export interface KohadaTileInput {
  /** The asset's panelPages slot / hit string. Empty means an empty tile. */
  cueId: string;
  /** Display label, used only to warn about stale event labels. */
  name?: string;
}

export interface KohadaPageInput {
  cues: readonly KohadaTileInput[];
  hits: readonly KohadaTileInput[];
}

export interface KohadaCueInput {
  name: string;
  freezeEffectsOnHitRelease?: boolean;
}

export interface KohadaIdentity {
  version: string;
  assetName: string;
  assetGuid: string;
  assetSha256: string;
  buildId: number | null;
  idleCueName: string;
  houseCueName: string;
}

export interface KohadaSourceInput {
  identity: KohadaIdentity;
  /** `parseKohadaShowAsset(...).pages`, indexed by page, slot and hit index. */
  pages: readonly KohadaPageInput[];
  /** The asset's whole `cues:` list (the parser does not return it today). */
  cues: readonly KohadaCueInput[];
  /** VrslCueShowPlayer.cueNames of the applied build, when known. */
  rendererCueNames?: readonly string[];
  /** Freeze flags baked into the applied renderer, when known. */
  rendererFreezeFlags?: Readonly<Record<string, boolean>>;
  /** buildId of the applied scene, when known. */
  appliedBuildId?: number | null;
  /** Scene panel colour chips 0..10 as 'rrggbb', when known. */
  panelColors?: readonly string[];
}

/** What an earlier export recorded, for source drift warnings. */
export interface SourceBaseline {
  version?: string;
  assetName?: string;
  assetGuid?: string;
  assetSha256?: string;
  freezeFlags?: Readonly<Record<string, boolean>>;
}

export interface SongAudioFacts {
  /** Bundle-relative, must be `audio/<item id>.wav`. */
  path: string;
  sampleRate: number;
  /** Frames per channel. */
  sampleCount: number | null;
  channels: number | null;
  /** Lowercase hex SHA-256 of the whole WAV file. */
  sha256: string | null;
  /** Size of the WAV data chunk, checked against sampleCount when given. */
  dataByteLength?: number;
  /** Set when the caller could not read or decode the file. */
  error?: string;
  /** Tempo from audio analysis or a plan, only used to warn about a doubtful BPM. */
  referenceBpm?: number | null;
  /** Documentation fixtures only. Rejected unless testOnly.allowPlaceholderAudio. */
  placeholder?: boolean;
}

export interface CompileInput {
  show: StudioShowInput;
  kohada: KohadaSourceInput;
  /** Keyed by song item id. */
  audio: Readonly<Record<string, SongAudioFacts | undefined>>;
  exporter: { name: string; version: string };
  baseline?: SourceBaseline;
  testOnly?: { allowPlaceholderAudio?: boolean };
}

// ---------------------------------------------------------------- problems

export type ProblemSeverity = 'error' | 'warning';

export interface ProblemLocation {
  itemIndex?: number;
  itemId?: string;
  eventIndex?: number;
  eventId?: string;
  sectionIndex?: number;
  timeMs?: number;
  field?: string;
  value?: unknown;
}

export interface Problem {
  code: ProblemCode;
  severity: ProblemSeverity;
  message: string;
  location: ProblemLocation;
}

// ---------------------------------------------------------------- manifest

export interface TileRef {
  name: string;
  page: number;
  slot: number;
}

export interface Look {
  startMs: number;
  bpm: number;
  speed: number;
  cue: TileRef;
  cueStartMs: number;
  fadeBeats: number;
  colorIndex: number;
  muteMask: number;
  master: number;
  white: boolean;
  whiteStartMs: number;
  blackout: boolean;
}

export interface Hit {
  startMs: number;
  releaseMs: number;
  endMs: number;
  name: string;
  page: number;
  hitIndex: number;
  freezeOnRelease: boolean;
  tailMs: number;
}

export interface Strobe {
  startMs: number;
  endMs: number;
}

export interface Section {
  name: string;
  startMs: number;
}

export interface AudioRef {
  path: string;
  sampleRate: number;
  sampleCount: number | null;
  channels: number | null;
  sha256: string | null;
  placeholder?: boolean;
}

export interface SongItem {
  kind: 'song';
  id: string;
  title: string;
  durationMs: number;
  audio: AudioRef;
  bpm: number;
  sections: Section[];
  looks: Look[];
  hits: Hit[];
  strobes: Strobe[];
}

export type BreakLightingMode = 'release' | 'blackout' | 'ambient' | 'keep';

export interface BreakItem {
  kind: 'break';
  id: string;
  title: string;
  durationMs: number;
  waitForGo: boolean;
  lightingMode: BreakLightingMode;
  ambientCue?: TileRef;
}

export interface Manifest {
  formatVersion: 1;
  showId: string;
  title: string;
  showHash: string;
  exporter: { name: string; version: string };
  kohada: KohadaIdentity;
  items: (SongItem | BreakItem)[];
}

export interface CompileResult {
  /** null when any problem has severity 'error'. */
  manifest: Manifest | null;
  problems: Problem[];
}
