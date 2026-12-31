// Pure "state in effect at a time" resolver for live Kohada LX playback, seek restore and UI readouts.
// Mirrors Kohada LX's toggle/release semantics, so starting or seeking anywhere in a song can reset
// (Release All) and apply exactly what playing from the beginning would have left on the rig.
// No UI and no I/O.

import type { TimelineEvent } from '../types/kohada';
import { sortShowEvents } from './transitionMath';

/** Events closer to the start position than this are left for the live scheduler to fire. */
export const PLAY_BOUNDARY_SEC = 0.02;

/** Kohada LX ends any physical HIT / STROBE hold after this long. */
const HOLD_LIMIT_SEC = 4;

export interface RestoredCue {
  page: number;
  slot: number;
  label?: string;
}

/** A HIT pad that is still held down at the resolved time. */
export interface HeldHit {
  page: number;
  hitIndex: number;
  label?: string;
  /** Seconds of hold left after the resolved time. */
  remainingSec: number;
}

/** A STROBE that is still held down at the resolved time. */
export interface HeldStrobe {
  remainingSec: number;
}

/** One persistent setting as it stands at the resolved time. */
export interface ActiveSetting<T> {
  value: T;
  /**
   * The timeline event that put `value` in place, including the Release All, cue or repeated chip
   * that cleared it. null when no event has touched the setting.
   */
  source: TimelineEvent | null;
  /** True when the setting is doing something: it differs from its reset value (bpm: an event overrides the song tempo). */
  active: boolean;
}

export interface ActiveState {
  timeSec: number;
  cue: ActiveSetting<RestoredCue | null>;
  /** Tempo in BPM: the last BPM event, else the song tempo (source null), else null when neither is known. */
  bpm: ActiveSetting<number | null>;
  /** 0 = 0.5x, 1 = 1.0x (reset), 2 = 2.0x. */
  speed: ActiveSetting<number>;
  /** Modal fade: 0 = SNAP, 1 = FAST, 2 = SLOW, 3 = CUE DEFAULT (reset). Per-cue overrides are not included. */
  fade: ActiveSetting<number>;
  /** Color override chip 0..10, 11 = Color OFF (reset). */
  color: ActiveSetting<number>;
  /** Grand Master 0..100 (reset 100). Release All does not change it. */
  master: ActiveSetting<number>;
  /** Group mutes 1..4, true = muted. */
  mutes: [ActiveSetting<boolean>, ActiveSetting<boolean>, ActiveSetting<boolean>, ActiveSetting<boolean>];
  white: ActiveSetting<boolean>;
  blackout: ActiveSetting<boolean>;
  hit: ActiveSetting<HeldHit | null>;
  strobe: ActiveSetting<HeldStrobe | null>;
}

export interface ResolveOptions {
  /** Song tempo, in effect until a BPM event replaces it. */
  songBpm?: number | null;
}

/** Flat form of ActiveState that KohadaMidiEngine.restorePlaybackState sends. */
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
  /** Tempo to tap in; absent when unknown (or when a BPM event is about to fire anyway). */
  bpm?: number;
  hit?: HeldHit;
  strobe?: HeldStrobe;
}

export interface PlaybackStart {
  /** Events already behind the start position, in playback order. The scheduler must not fire these. */
  passed: TimelineEvent[];
  /** What to send before scheduling continues. */
  state: PlaybackState;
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

function clampBpm(value: unknown): number {
  return Math.max(40, Math.min(300, Math.round((Number(value) || 128) * 10) / 10));
}

/** How long the pad stays down after a HIT / STROBE event fires. */
function holdSeconds(ev: TimelineEvent): number {
  return Math.min(HOLD_LIMIT_SEC, Math.max(0.08, ev.duration || 0.5));
}

function holdEnd(ev: TimelineEvent): number {
  return (ev.time || 0) + holdSeconds(ev);
}

/** The chip a color event presses: 0..10, or 11 for Color OFF. */
export function colorChipOf(ev: TimelineEvent): number {
  return clampInt(ev.colorIndex, 0, 11, 11);
}

interface Slot<T> {
  value: T;
  source: TimelineEvent | null;
}

function slot<T>(value: T): Slot<T> {
  return { value, source: null };
}

function set<T>(target: Slot<T>, value: T, by: TimelineEvent): void {
  target.value = value;
  target.source = by;
}

/** Implicit clearing (Release All, a new cue, ...): only takes credit if something was actually on. */
function clear<T>(target: Slot<T>, resetValue: T, by: TimelineEvent): void {
  if (target.value !== resetValue) set(target, resetValue, by);
}

/**
 * The rules for what each event changes. resolveActiveState and buildStateSpans (stateSpans.ts) both
 * drive this, so they cannot disagree: apply events in playback order and read the slots at any point.
 */
export function createStateReducer(options: ResolveOptions) {
  const songBpm = Number(options.songBpm);
  const cue = slot<RestoredCue | null>(null);
  const bpm = slot<number | null>(Number.isFinite(songBpm) && songBpm > 0 ? clampBpm(songBpm) : null);
  const speed = slot(1);
  const fade = slot(3);
  const color = slot(11);
  const master = slot(100);
  const mutes = [slot(false), slot(false), slot(false), slot(false)] as const;
  const white = slot(false);
  const blackout = slot(false);
  const hit = slot<TimelineEvent | null>(null);
  const strobe = slot<TimelineEvent | null>(null);
  const pad = (ev: TimelineEvent) => `${ev.page ?? 0}/${ev.hitIndex ?? 0}`;
  // Pads still physically down: a second press of one is ignored until the first ends.
  const padsDown = new Map<string, number>();

  const clearAccents = (by: TimelineEvent) => {
    clear(white, false, by);
    clear(blackout, false, by);
  };

  const apply = (ev: TimelineEvent): void => {
    const t = ev.time || 0;
    // An opened cut (spanCuts.ts) presses nothing: what is on stays on, from here in its name.
    if (ev.cut && (ev.type === 'color' || ev.type === 'mute' || ev.type === 'accent')) {
      const held =
        ev.type === 'color' ? color : ev.type === 'mute' ? mutes[clampInt(ev.muteIndex, 0, 3, 0)] : ev.accentIndex === 1 ? blackout : white;
      if (held.value === (ev.type === 'color' ? colorChipOf(ev) : true)) held.source = ev;
      return;
    }
    switch (ev.type) {
      case 'release':
        clear(color, 11, ev);
        clear(speed, 1, ev);
        clear(fade, 3, ev);
        for (const mute of mutes) clear(mute, false, ev);
        clearAccents(ev);
        clear(hit, null, ev);
        clear(strobe, null, ev);
        padsDown.clear();
        break;
      case 'bpm':
        set(bpm, clampBpm(ev.bpm ?? 128), ev);
        break;
      case 'fade':
        set(fade, clampInt(ev.fadeIndex, 0, 3, 3), ev);
        break;
      case 'speed':
        set(speed, clampInt(ev.speedIndex, 0, 2, 1), ev);
        break;
      // The one place that decides whether a color override is in force: a color chip stays on until
      // the same chip is pressed again, another chip (or OFF) replaces it, or Release All. Event length
      // and empty stretches of the Color Override lane do not release it.
      case 'color': {
        const chip = colorChipOf(ev);
        // Kohada LX color chips toggle OFF when the same chip is pressed again.
        set(color, color.value === chip ? 11 : chip, ev);
        break;
      }
      case 'master':
        set(master, clampNumber(ev.masterValue, 0, 100, 100), ev);
        break;
      case 'mute': {
        const mute = mutes[clampInt(ev.muteIndex, 0, 3, 0)];
        set(mute, !mute.value, ev);
        break;
      }
      case 'cue':
        clearAccents(ev);
        clear(hit, null, ev);
        set(
          cue,
          {
            page: Math.max(0, Math.floor(typeof ev.page === 'number' ? ev.page : 0)),
            slot: clampInt(ev.slot, 0, 31, 0),
            label: ev.label,
          },
          ev
        );
        break;
      case 'hit':
        if ((padsDown.get(pad(ev)) ?? 0) > t) break;
        padsDown.set(pad(ev), holdEnd(ev));
        clearAccents(ev);
        set(hit, ev, ev);
        break;
      case 'accent': {
        const idx = clampInt(ev.accentIndex, 0, 2, 0);
        if (idx === 2) {
          if (strobe.value && holdEnd(strobe.value) > t) break;
          clearAccents(ev);
          set(strobe, ev, ev);
        } else {
          // WHITE and BLACKOUT toggle, exclude each other and cut a running HIT.
          const [mine, other] = idx === 0 ? [white, blackout] : [blackout, white];
          set(mine, !mine.value, ev);
          clear(other, false, ev);
          clear(hit, null, ev);
        }
        break;
      }
      default:
        // sync / marker carry no persistent state.
        break;
    }
  };

  return { apply, cue, bpm, speed, fade, color, master, mutes, white, blackout, hit, strobe };
}

/** `passed` must be in playback order; `timeSec` is only used to measure what is left of holds. */
function resolvePassed(
  passed: readonly TimelineEvent[],
  timeSec: number,
  options: ResolveOptions
): ActiveState {
  const reducer = createStateReducer(options);
  for (const ev of passed) reducer.apply(ev);
  const { cue, bpm, speed, fade, color, master, mutes, white, blackout, hit, strobe } = reducer;

  const setting = <T>(s: Slot<T>, resetValue: T): ActiveSetting<T> => ({
    value: s.value,
    source: s.source,
    active: s.value !== resetValue,
  });
  const held = <T>(
    s: Slot<TimelineEvent | null>,
    describe: (ev: TimelineEvent, remainingSec: number) => T
  ): ActiveSetting<T | null> => {
    const ev = s.value;
    const remainingSec = ev ? holdEnd(ev) - timeSec : 0;
    // A hold that ran out before the resolved time is over: it is not replayed.
    if (!ev || remainingSec <= 0) return { value: null, source: s.source === ev ? null : s.source, active: false };
    return { value: describe(ev, remainingSec), source: ev, active: true };
  };

  return {
    timeSec,
    cue: setting(cue, null),
    bpm: { value: bpm.value, source: bpm.source, active: bpm.source !== null },
    speed: setting(speed, 1),
    fade: setting(fade, 3),
    color: setting(color, 11),
    master: setting(master, 100),
    mutes: [setting(mutes[0], false), setting(mutes[1], false), setting(mutes[2], false), setting(mutes[3], false)],
    white: setting(white, false),
    blackout: setting(blackout, false),
    hit: held(hit, (ev, remainingSec) => ({
      page: Math.max(0, Math.floor(ev.page ?? 0)),
      hitIndex: clampInt(ev.hitIndex, 0, 7, 0),
      label: ev.label,
      remainingSec,
    })),
    strobe: held(strobe, (_ev, remainingSec) => ({ remainingSec })),
  };
}

/**
 * Everything in effect at `timeSec`, counting all events with `time <= timeSec` in playback order,
 * with the event that set each value. Use this for "what is on at the playhead".
 */
export function resolveActiveState(
  events: readonly TimelineEvent[] | null | undefined,
  timeSec: number,
  options: ResolveOptions = {}
): ActiveState {
  const at = Number.isFinite(timeSec) ? timeSec : -1;
  const passed = sortShowEvents(events as TimelineEvent[] | undefined).filter((ev) => (ev.time || 0) <= at);
  return resolvePassed(passed, at, options);
}

export function toPlaybackState(active: ActiveState): PlaybackState {
  const state: PlaybackState = {
    cue: active.cue.value,
    colorIndex: active.color.value,
    speedIndex: active.speed.value,
    fadeIndex: active.fade.value,
    masterValue: active.master.value,
    mutes: [active.mutes[0].value, active.mutes[1].value, active.mutes[2].value, active.mutes[3].value],
    white: active.white.value,
    blackout: active.blackout.value,
  };
  if (active.bpm.value !== null) state.bpm = active.bpm.value;
  if (active.hit.value) state.hit = active.hit.value;
  if (active.strobe.value) state.strobe = active.strobe.value;
  return state;
}

export function computePlaybackStateAt(
  events: readonly TimelineEvent[] | null | undefined,
  timeSec: number,
  options: ResolveOptions = {}
): PlaybackState {
  return toPlaybackState(resolveActiveState(events, timeSec, options));
}

/**
 * Splits a song at a play / seek position: what is already behind it (and the state that leaves
 * in effect) and what the scheduler still has to fire. Events at the position itself are fired live.
 */
export function planPlaybackStart(
  events: readonly TimelineEvent[] | null | undefined,
  startSec: number,
  options: ResolveOptions = {}
): PlaybackStart {
  const sorted = sortShowEvents(events as TimelineEvent[] | undefined);
  const firstLive = sorted.findIndex((ev) => (ev.time || 0) >= startSec - PLAY_BOUNDARY_SEC);
  const passed = firstLive < 0 ? sorted : sorted.slice(0, firstLive);
  const state = toPlaybackState(resolvePassed(passed, startSec, options));
  // A BPM event right on the start position taps its own tempo; two bursts would blur into one.
  const tapsNow = sorted.slice(passed.length).some((ev) => ev.type === 'bpm' && (ev.time || 0) <= startSec + 0.05);
  if (tapsNow) delete state.bpm;
  return { passed, state };
}
