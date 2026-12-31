// Shapes shared by the agent connection (MCP server) in the main process and the renderer that
// answers its calls. Types and constants only: src/ imports this file too.

export const MCP_DEFAULT_PORT = 38470;

/** How long the window has to answer one call. After that the call is dropped, not applied late. */
export const APP_REPLY_TIMEOUT_MS = 10_000;

/** No tool result may be longer than this: about 8,000 tokens of JSON. */
export const MAX_RESULT_CHARS = 24_000;

/** An image result, as base64: about 2.6 MB of PNG. The largest sheet of cue diagrams has 2,230,000. */
export const MAX_IMAGE_CHARS = 3_500_000;

export type AgentToolName =
  | 'get_show'
  | 'get_song'
  | 'read_section'
  | 'list_cues'
  | 'view_cues'
  | 'check_song'
  | 'show_in_app'
  | 'write_section'
  | 'undo_last_write';

export type AgentErrorCode =
  | 'no_show_open'
  | 'song_not_found'
  | 'section_not_found'
  | 'not_a_song'
  | 'bad_argument'
  | 'palette_not_loaded'
  | 'playing'
  | 'owner_editing'
  | 'conflict'
  | 'unknown_cue'
  | 'unknown_hit'
  | 'bad_item'
  | 'overlap'
  | 'carry_unresolved'
  | 'checkpoint_failed'
  | 'nothing_to_undo'
  | 'app_busy'
  | 'cancelled'
  | 'result_too_large'
  | 'internal_error';

export interface AgentFailure {
  error: AgentErrorCode;
  /** What went wrong and what to do about it, for the agent. */
  message: string;
  /** Everything wrong with the items of a write, at once. `item` counts from 1. */
  problems?: AgentProblem[];
}

export interface AgentProblem {
  item?: number;
  error: AgentErrorCode;
  message: string;
}

/** A picture next to the result. Only view_cues may send one. */
export interface AgentImage {
  mimeType: 'image/png';
  /** base64 */
  data: string;
}

/** What one step of a look lights (cueSteps.ts). */
export interface CueStep {
  /** 0 when the look has one step that stays. */
  beats: number;
  /** One entry for each kind of fixture that is on, and for the dimmer. Empty: all dark. */
  lights: string[];
}

/** Main process to renderer. */
export interface AgentRequest {
  id: number;
  tool: AgentToolName;
  args: Record<string, unknown>;
  /** Date.now() after which the renderer must not act on it any more. */
  deadline: number;
}

/** Renderer to main process. `song` is the title of the song it was about, for the log. */
export type AgentReply =
  | { id: number; ok: true; result: unknown; song?: string; image?: AgentImage }
  | { id: number; ok: false; failure: AgentFailure; song?: string };

export type AgentOutcome =
  | { ok: true; result: unknown; song?: string; image?: AgentImage }
  | { ok: false; failure: AgentFailure; song?: string };

/** One line of the log, also shown in the Agent panel. */
export interface AgentLogEntry {
  time: number;
  client: string;
  /** Tool name, or 'refused' for a request that was turned away before reaching a tool. */
  tool: string;
  song?: string;
  /** 'ok', or an error code. For a refused request: why. */
  result: string;
  ms: number;
}

export interface McpStatus {
  /** The switch. Remembered. */
  enabled: boolean;
  listening: boolean;
  port: number;
  /** Why it is on but not listening. */
  problem?: string;
  /** Newest first. */
  recent: AgentLogEntry[];
}
