/** Every stable problem code and its severity. Never rename a code once a UI depends on it. */
export const PROBLEM_CODES = {
  // show and run order
  SHOW_ID_INVALID: 'error',
  NO_ITEMS: 'error',
  ITEM_ID_INVALID: 'error',
  ITEM_ID_DUPLICATE: 'error',
  ITEM_KIND_INVALID: 'error',
  TITLE_MISSING: 'error',
  TEXT_INVALID: 'error',
  DURATION_INVALID: 'error',
  TIMELINE_OVERFLOW: 'error',
  EXPORTER_INVALID: 'error',
  // audio
  AUDIO_MISSING: 'error',
  AUDIO_UNREADABLE: 'error',
  AUDIO_PLACEHOLDER: 'error',
  AUDIO_PATH_INVALID: 'error',
  AUDIO_FORMAT_INVALID: 'error',
  AUDIO_DURATION_DRIFT: 'warning',
  // tempo and sections
  BPM_INVALID: 'error',
  BPM_ROUNDED: 'warning',
  BPM_DOUBTFUL: 'warning',
  SECTION_INVALID: 'error',
  SECTION_DUPLICATE: 'error',
  // events
  EVENT_TYPE_UNSUPPORTED: 'error',
  EVENT_TIME_INVALID: 'error',
  EVENT_PAST_END: 'error',
  EVENT_ID_DUPLICATE: 'error',
  EVENT_VALUE_INVALID: 'error',
  STARTS_MERGED: 'warning',
  HOLD_CAPPED: 'warning',
  HOLD_IGNORED: 'warning',
  OVERLAY_CLIPPED: 'warning',
  // breaks
  BREAK_LOOK_INVALID: 'error',
  BREAK_WAIT_INVALID: 'error',
  BREAK_LOOK_DEFAULTED: 'warning',
  // cue resolution and Kohada source
  KOHADA_SOURCE_INVALID: 'error',
  TILE_UNKNOWN: 'error',
  TILE_EMPTY: 'error',
  CUE_NAME_UNKNOWN: 'error',
  CUE_NAME_AMBIGUOUS: 'error',
  RENDERER_CUE_UNRESOLVED: 'error',
  TILE_CHANGED: 'warning',
  LABEL_STALE: 'warning',
  SOURCE_CHANGED: 'warning',
  FREEZE_FLAG_CHANGED: 'warning',
  PANEL_COLOR_CHANGED: 'warning',
  BUILD_ID_MISSING: 'warning',
  BUILD_ID_MISMATCH: 'warning',
} as const satisfies Record<string, 'error' | 'warning'>;

export type ProblemCode = keyof typeof PROBLEM_CODES;
