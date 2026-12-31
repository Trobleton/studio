// Pure state-at-position evaluator for live Kohada LX playback & seek restore.
// Mirrors Kohada LX's toggle/release semantics so starting or seeking anywhere in a song
// can reset to defaults (Release All) and apply the exact persistent state in effect.

import type { TimelineEvent } from '../types/kohada';
import { sortShowEvents } from './transitionMath';

export interface RestoredCue {
  page: number;
  slot: number;
  label?: string;
}

export interface PlaybackState {
  cue: RestoredCue | null;
  /** 0..10 active color chip, 11 = Color OFF (default). */
  colorIndex: number;
  /** 0 = 0.5x, 1 = 1.0x (default), 2 = 2.0x. */
  speedIndex: number;
  /** 0 = SNAP, 1 = FAST, 2 = SLOW, 3 = CUE DEFAULT (default). */
  fadeIndex: number;
  /** Grand Master 0..100 (default 100). */
  masterValue: number;
  /** Group mutes 1..4 (default all false). */
  mutes: [boolean, boolean, boolean, boolean];
  white: boolean;
  blackout: boolean;
}

export function createDefaultPlaybackState(): PlaybackState {
  return {
    cue: null,
    colorIndex: 11,
    speedIndex: 1,
    fadeIndex: 3,
    masterValue: 100,
    mutes: [false, false, false, false],
    white: false,
    blackout: false,
  };
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, value));
}

/**
 * Computes the persistent Kohada LX lighting state in effect at `timeSec`
 * (evaluating all events with `ev.time <= timeSec` in deterministic priority order).
 *
 * Momentary events (`hit`, `strobe`) are not replayed, though they clear
 * `white` / `blackout` just as Kohada LX does when they trigger.
 */
export function computePlaybackStateAt(
  events: readonly TimelineEvent[] | null | undefined,
  timeSec: number
): PlaybackState {
  const state = createDefaultPlaybackState();
  if (!events || !events.length || !Number.isFinite(timeSec) || timeSec < 0) {
    return state;
  }

  const sorted = sortShowEvents(events as TimelineEvent[]);
  for (const ev of sorted) {
    const t = ev.time || 0;
    if (t > timeSec) break;

    switch (ev.type) {
      case 'release':
        state.colorIndex = 11;
        state.speedIndex = 1;
        state.fadeIndex = 3;
        state.mutes = [false, false, false, false];
        state.white = false;
        state.blackout = false;
        break;
      case 'fade':
        state.fadeIndex = clampInt(ev.fadeIndex, 0, 3, 3);
        break;
      case 'speed':
        state.speedIndex = clampInt(ev.speedIndex, 0, 2, 1);
        break;
      case 'color': {
        const chip = clampInt(ev.colorIndex, 0, 11, 11);
        // Kohada LX color chips toggle OFF when the same chip is pressed again.
        state.colorIndex = state.colorIndex === chip ? 11 : chip;
        break;
      }
      case 'master':
        state.masterValue = clampNumber(ev.masterValue, 0, 100, 100);
        break;
      case 'mute': {
        const idx = clampInt(ev.muteIndex, 0, 3, 0);
        state.mutes[idx] = !state.mutes[idx];
        break;
      }
      case 'cue':
        state.white = false;
        state.blackout = false;
        state.cue = {
          page: Math.max(0, Math.floor(typeof ev.page === 'number' ? ev.page : 0)),
          slot: clampInt(ev.slot, 0, 31, 0),
          label: ev.label,
        };
        break;
      case 'hit':
        // Momentary hit pads are not replayed on seek, but firing one clears white/blackout.
        state.white = false;
        state.blackout = false;
        break;
      case 'accent': {
        const idx = clampInt(ev.accentIndex, 0, 2, 0);
        if (idx === 0) {
          const next = !state.white;
          state.white = next;
          state.blackout = false;
        } else if (idx === 1) {
          const next = !state.blackout;
          state.blackout = next;
          state.white = false;
        } else {
          // Strobe is momentary; firing it clears white/blackout.
          state.white = false;
          state.blackout = false;
        }
        break;
      }
      default:
        break;
    }
  }

  return state;
}
