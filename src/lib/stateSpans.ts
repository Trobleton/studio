// How long each persistent setting holds over a song, for the state strip and the timeline bands.
// Spans are recorded from the same reducer resolveActiveState runs (playbackState.ts), so what is
// drawn and what the lights do cannot disagree. The second half edits colors as spans. No UI and no I/O.

import type { TimelineEvent } from '../types/kohada';
import { COLOR_CHIPS } from './kohadaMidi';
import { colorChipOf, createStateReducer } from './playbackState';
import type { ResolveOptions, RestoredCue } from './playbackState';
import { sortShowEvents } from './transitionMath';

/**
 * 'default': no event has touched the setting. 'released': back at its reset value through Release
 * All or, for color, through any event. 'set': everything else.
 * A WHITE, BLACKOUT or mute that was toggled off (or cut by a cue) is 'set' with value false.
 */
export type SpanKind = 'set' | 'released' | 'default';

export interface StateSpan<T> {
  value: T;
  /** Seconds, inclusive. */
  start: number;
  /** Seconds, exclusive. The song duration for the last span. */
  end: number;
  kind: SpanKind;
  /** The event that started the span; through spanAt, the same event resolveActiveState reports. */
  source: TimelineEvent | null;
  /** The event that put the next span's value in place. null at the song's end. */
  endedBy: TimelineEvent | null;
  /** Color only: the span is released because the same chip was pressed again. */
  repeatedChip?: boolean;
  /**
   * Color only, on a released span: one entry per later Color OFF inside it, in time order. Such an
   * OFF changes nothing on the rig, so it does not get a span (or a second ring) of its own, but
   * resolveActiveState names it as the source from its time on. Each entry is this same span with
   * that event as `source`; `spanAt` returns the right one.
   */
  restated?: StateSpan<T>[];
}

export interface StateSpans {
  cue: StateSpan<RestoredCue | null>[];
  /** Chip 0..10, 11 = no override. */
  color: StateSpan<number>[];
  /** 0 = 0.5x, 1 = 1.0x, 2 = 2.0x. */
  speed: StateSpan<number>[];
  /** null when neither a BPM event nor the song tempo is known. */
  bpm: StateSpan<number | null>[];
  /** 0..100. */
  master: StateSpan<number>[];
  /** 0 = SNAP, 1 = FAST, 2 = SLOW, 3 = CUE DEFAULT. */
  fade: StateSpan<number>[];
  mutes: [StateSpan<boolean>[], StateSpan<boolean>[], StateSpan<boolean>[], StateSpan<boolean>[]];
  white: StateSpan<boolean>[];
  blackout: StateSpan<boolean>[];
}

export interface BuildStateSpansOptions extends ResolveOptions {
  /** Song length in seconds. Events at or past it are left out. */
  duration: number;
}

interface Track {
  /** Adds a span, or closes the open one, if the setting's source changed since the last call. */
  record(at: number): void;
  close(end: number): void;
}

function track<T>(
  spans: StateSpan<T>[],
  slot: { value: T; source: TimelineEvent | null },
  resetValue: T,
  isColor = false
): Track {
  let lastSource: TimelineEvent | null = null;

  const open = (at: number) => {
    const { value, source } = slot;
    const released = value === resetValue && (isColor || source?.type === 'release');
    const span: StateSpan<T> = {
      value,
      start: at,
      end: at,
      kind: source === null ? 'default' : released ? 'released' : 'set',
      source,
      endedBy: null,
    };
    if (isColor && released && source?.type === 'color' && colorChipOf(source) !== resetValue) {
      span.repeatedChip = true;
    }
    return span;
  };

  spans.push(open(0));

  return {
    record(at) {
      if (slot.source === lastSource) return;
      lastSource = slot.source;
      const current = spans[spans.length - 1];
      const next = open(at);
      // A change at 0:00 leaves no time for the default before it.
      if (at <= current.start) {
        spans[spans.length - 1] = next;
      } else if (isColor && current.kind === 'released' && next.kind === 'released') {
        (current.restated ??= []).push(next);
      } else {
        current.end = at;
        current.endedBy = next.source;
        spans.push(next);
      }
    },
    close(end) {
      spans[spans.length - 1].end = end;
      // Restatements are the same stretch seen from a later event: same range and ending.
      for (const span of spans) {
        for (const view of span.restated ?? []) {
          view.start = span.start;
          view.end = span.end;
          view.endedBy = span.endedBy;
        }
      }
    },
  };
}

/**
 * Every persistent setting over the whole song as back-to-back spans from 0 to `duration`. Each list
 * has at least one span. HIT and STROBE are momentary holds and have none: use resolveActiveState.
 */
export function buildStateSpans(
  events: readonly TimelineEvent[] | null | undefined,
  options: BuildStateSpansOptions
): StateSpans {
  const duration = Number.isFinite(options.duration) && options.duration > 0 ? options.duration : 0;
  const reducer = createStateReducer(options);
  const spans: StateSpans = {
    cue: [],
    color: [],
    speed: [],
    bpm: [],
    master: [],
    fade: [],
    mutes: [[], [], [], []],
    white: [],
    blackout: [],
  };
  const tracks: Track[] = [
    track(spans.cue, reducer.cue, null),
    track(spans.color, reducer.color, 11, true),
    track(spans.speed, reducer.speed, 1),
    track(spans.bpm, reducer.bpm, reducer.bpm.value),
    track(spans.master, reducer.master, 100),
    track(spans.fade, reducer.fade, 3),
    ...reducer.mutes.map((mute, i) => track(spans.mutes[i], mute, false)),
    track(spans.white, reducer.white, false),
    track(spans.blackout, reducer.blackout, false),
  ];

  const sorted = sortShowEvents(events as TimelineEvent[] | undefined).filter((ev) => (ev.time || 0) < duration);
  for (let i = 0; i < sorted.length; i++) {
    reducer.apply(sorted[i]);
    const at = sorted[i].time || 0;
    // Events at one time take effect together: only what they leave behind is a span.
    if (i + 1 < sorted.length && (sorted[i + 1].time || 0) === at) continue;
    for (const item of tracks) item.record(Math.max(0, at));
  }
  for (const item of tracks) item.close(duration);
  return spans;
}

/**
 * The span holding at time `t`: the first one before the song starts, the last one past its end.
 * Inside a restated stretch this returns that restatement (same range, later `source`), which is not
 * itself an element of `spans`: find its neighbours by `start`.
 */
export function spanAt<T>(spans: StateSpan<T>[], t: number): StateSpan<T> {
  let low = 0;
  let high = spans.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (spans[mid].start <= t) low = mid;
    else high = mid - 1;
  }
  let found = spans[low];
  for (const view of spans[low]?.restated ?? []) {
    if ((view.source?.time || 0) > t) break;
    found = view;
  }
  return found;
}

// ---- Editing colors as spans (step 6) ----------------------------------------
// The editor changes ColorSpans; applyColorSpans writes the color events that play them. An empty
// stretch is a stored Color OFF, so playback and the exports need no rule of their own for it.

/** A stretch where one color chip holds. */
export interface ColorSpan {
  chip: number;
  start: number;
  end: number;
  /** The color event that starts it. An id no event has yet makes a new event. */
  startId: string;
  /** The color event that turns it off, when there is one. */
  endId?: string;
  /** Track for the events. Left out: they stay on the track they are on. */
  lane?: string;
  /** Starts at a blade cut (spanCuts.ts): next to the same chip it stays a part of its own. */
  cut?: boolean;
  /** How long a color that is not in the song yet (a paste) was meant to be. */
  length?: number;
}

/** A color an edit trims to less than this is dropped. One that was this short already is kept. */
export const MIN_COLOR_SEC = 0.1;

/** Times closer than this are one moment. */
const SAME_TIME_SEC = 0.001;

const sameTime = (a: number, b: number) => Math.abs(a - b) <= SAME_TIME_SEC;
const roundTime = (t: number) => Number(t.toFixed(3));

let newIdCount = 0;
export function newColorEventId(): string {
  newIdCount += 1;
  return `evt_${Date.now()}_c${newIdCount}_${Math.random().toString(36).slice(2, 5)}`;
}

function heldColorSpans(events: readonly TimelineEvent[] | null | undefined, duration: number) {
  return buildStateSpans(events, { duration }).color.filter((span) => span.value !== 11 && span.source);
}

/** Every held color, in time order. */
export function colorSpans(events: readonly TimelineEvent[] | null | undefined, duration: number): ColorSpan[] {
  return heldColorSpans(events, duration).map((span) => {
    const out: ColorSpan = {
      chip: span.value,
      start: span.start,
      end: span.end,
      startId: (span.source as TimelineEvent).id,
    };
    // A next color takes over; only an event that leaves no color on is this span's own ending.
    if (span.source?.cut) out.cut = true;
    const by = span.endedBy;
    if (by?.type === 'color' && !by.cut && (colorChipOf(by) === 11 || colorChipOf(by) === span.value)) out.endId = by.id;
    return out;
  });
}

/**
 * Replaces the color events with the ones that play `spans` (which must not overlap; see
 * placeColorSpans). Everything that is not a color stays as it is, and a color event that is already
 * right is kept untouched, so an edit only changes the events it has to.
 */
export function applyColorSpans(
  events: readonly TimelineEvent[],
  spans: readonly ColorSpan[],
  duration: number
): TimelineEvent[] {
  const byId = new Map(events.filter((ev) => ev.type === 'color').map((ev) => [ev.id, ev]));
  const before = new Map(colorSpans(events, duration).map((span) => [span.startId, span]));
  const releases = events
    .filter((ev) => ev.type === 'release')
    .map((ev) => ev.time || 0)
    .sort((a, b) => a - b);

  // 1. Clip to the song, the next RELEASE ALL and the next span; drop slivers an edit left behind.
  const sorted = [...spans].sort((a, b) => a.start - b.start);
  const clipped: ColorSpan[] = [];
  sorted.forEach((span, i) => {
    const start = Math.max(0, span.start);
    let end = Math.min(duration, span.end, sorted[i + 1]?.start ?? Infinity);
    const release = releases.find((t) => t > start);
    if (release !== undefined) end = Math.min(end, release);
    const { length: placedLength, ...kept } = span;
    const old = before.get(span.startId);
    const wanted = old ? old.end - old.start : placedLength ?? MIN_COLOR_SEC;
    if (end <= start || end - start < Math.min(MIN_COLOR_SEC - 1e-9, wanted - SAME_TIME_SEC)) return;
    clipped.push({ ...kept, start, end });
  });

  // 2. One color carried on is one span: a second press of the same chip would turn it off.
  const merged: ColorSpan[] = [];
  for (const { cut, ...span } of clipped) {
    const prev = merged[merged.length - 1];
    if (prev && prev.chip === span.chip && sameTime(prev.end, span.start) && !releases.some((t) => sameTime(t, span.start))) {
      if (cut) {
        merged.push({ ...span, cut });
        continue;
      }
      prev.end = span.end;
      prev.endId = span.endId;
    } else {
      merged.push({ ...span });
    }
  }

  // 3. Write the events.
  const usedIds = new Set(merged.map((span) => span.startId));
  const colors: TimelineEvent[] = [];
  const write = (id: string, chip: number, time: number, lane: string | undefined, cutOf?: string) => {
    const old = byId.get(id);
    const at = old && sameTime(old.time || 0, time) ? old.time : roundTime(time);
    const toLane = lane ?? old?.lane;
    if (old && at === old.time && colorChipOf(old) === chip && toLane === old.lane && old.cutOf === cutOf) {
      colors.push(old);
      return;
    }
    const meta = COLOR_CHIPS[chip];
    const ev: TimelineEvent = { duration: 1.4, ...old, id, type: 'color', time: at, colorIndex: chip };
    if (toLane !== undefined) ev.lane = toLane;
    delete ev.cut;
    delete ev.cutOf;
    if (cutOf) Object.assign(ev, { cut: true, cutOf });
    if (!old || colorChipOf(old) !== chip) {
      ev.label = meta.name;
      ev.color = meta.hex;
    }
    colors.push(ev);
  };
  let rootId = '';
  merged.forEach((span, i) => {
    if (!span.cut) rootId = span.startId;
    write(span.startId, span.chip, span.start, span.lane, span.cut ? rootId : undefined);
    const next = merged[i + 1];
    if (next && sameTime(next.start, span.end)) return;
    if (span.end >= duration - SAME_TIME_SEC || releases.some((t) => sameTime(t, span.end))) return;
    const oldEnd = span.endId && !usedIds.has(span.endId) ? byId.get(span.endId) : undefined;
    if (oldEnd) usedIds.add(oldEnd.id);
    const startLane = span.lane ?? byId.get(span.startId)?.lane;
    // A second press of this chip also ends it. Left where it is, it stays the event it was.
    const keepRepeat = oldEnd && colorChipOf(oldEnd) === span.chip && sameTime(oldEnd.time || 0, span.end);
    write(oldEnd ? oldEnd.id : newColorEventId(), keepRepeat ? span.chip : 11, span.end, span.lane ?? oldEnd?.lane ?? startLane);
  });

  // Colors at or past the song's end never play and are not spans: leave them alone.
  const rest = events.filter((ev) => ev.type !== 'color' || (ev.time || 0) >= duration);
  return [...rest, ...colors].sort((a, b) => (a.time || 0) - (b.time || 0));
}

/** Clears `from`..`to`: colors there are trimmed, split or removed. */
export function clearColorRange(spans: readonly ColorSpan[], from: number, to: number): ColorSpan[] {
  if (to <= from) return [...spans];
  return spans.flatMap((span) => {
    if (span.end <= from || span.start >= to) return [span];
    const out: ColorSpan[] = [];
    const left = span.start < from;
    const right = span.end > to;
    if (left) out.push({ ...span, end: from, endId: right ? undefined : span.endId });
    // The part before keeps the event that started the color; what is left after needs its own.
    if (right) out.push({ ...span, start: to, startId: left ? newColorEventId() : span.startId, cut: left ? undefined : span.cut });
    return out;
  });
}

/** Puts `placed` on top of `spans`: they win where they land. */
export function placeColorSpans(spans: readonly ColorSpan[], placed: readonly ColorSpan[]): ColorSpan[] {
  let out = [...spans];
  for (const span of placed) out = clearColorRange(out, span.start, span.end);
  return [...out, ...placed].sort((a, b) => a.start - b.start);
}

function releaseTimes(events: readonly TimelineEvent[]): number[] {
  return events.filter((ev) => ev.type === 'release').map((ev) => ev.time || 0);
}

const nextAfter = (times: number[], t: number, fallback: number) =>
  times.reduce((min, x) => (x > t && x < min ? x : min), fallback);

/** Drags one edge of a color. Over a neighbour it wins; at a RELEASE ALL it stops. */
export function resizeColorSpan(
  events: readonly TimelineEvent[],
  duration: number,
  startId: string,
  side: 'start' | 'end',
  time: number
): TimelineEvent[] {
  const spans = colorSpans(events, duration);
  const span = spans.find((s) => s.startId === startId);
  if (!span) return [...events];
  const releases = releaseTimes(events);
  const moved = { ...span };
  if (side === 'end') {
    moved.end = Math.max(span.start + MIN_COLOR_SEC, Math.min(nextAfter(releases, span.start, duration), time));
  } else {
    const floor = releases.reduce((max, t) => (t <= span.start && t > max ? t : max), 0);
    moved.start = Math.min(span.end - MIN_COLOR_SEC, Math.max(floor, time));
  }
  return applyColorSpans(events, placeColorSpans(spans.filter((s) => s !== span), [moved]), duration);
}

/**
 * Deletes events. A deleted color releases the space it had; a deleted ending (Color OFF, a second
 * press, RELEASE ALL) lets the color before it run on to the next change.
 */
export function deleteEvents(
  events: readonly TimelineEvent[],
  ids: ReadonlySet<string>,
  duration: number
): TimelineEvent[] {
  const rest = events.filter((ev) => ev.type === 'color' || !ids.has(ev.id));
  if (!events.some((ev) => (ev.type === 'color' || ev.type === 'release') && ids.has(ev.id))) return rest;
  const held = heldColorSpans(events, duration);
  const spans = colorSpans(events, duration);
  const kept = spans.flatMap((span, i) => {
    if (ids.has(span.startId)) return [];
    const by = held[i].endedBy;
    if (!by || !ids.has(by.id) || held.some((h) => h.source === by)) return [span];
    const offs = events
      .filter((ev) => ev.type === 'color' && colorChipOf(ev) === 11 && !ids.has(ev.id))
      .map((ev) => ev.time || 0);
    const end = nextAfter([...offs, ...spans.map((s) => s.start)], span.end - SAME_TIME_SEC, duration);
    return [{ ...span, end, endId: undefined }];
  });
  // Color events past the end are no spans, so take the deleted ones out here.
  const base = rest.filter((ev) => !(ids.has(ev.id) && (ev.time || 0) >= duration));
  return applyColorSpans(base, kept, duration);
}

/** Keeps a moved selection inside the song as one group: no item is lost past the end or piles up there. */
function stayInSong(events: readonly TimelineEvent[], ids: ReadonlySet<string>, spans: ColorSpan[], dt: number, duration: number) {
  let min = -Infinity;
  let max = Infinity;
  const starts = new Map(spans.map((span) => [span.startId, span]));
  for (const ev of events) {
    const time = ev.time || 0;
    if (!ids.has(ev.id) || time >= duration) continue;
    const span = starts.get(ev.id);
    // A color that runs to the end of the song just gets shorter.
    const room = !span ? duration - time : span.end < duration - SAME_TIME_SEC ? duration - span.end : duration - MIN_COLOR_SEC - span.start;
    min = Math.max(min, -time);
    max = Math.min(max, Math.max(0, room));
  }
  return { min, max, dt: Math.max(min, Math.min(max, dt)) };
}

/** Settings other than color that start on a RELEASE ALL moved a little later: it would wipe them, so they go along. */
function startingOnRelease(events: readonly TimelineEvent[], releases: TimelineEvent[], shift: (t: number) => number, duration: number) {
  const out = new Set<string>();
  const { speed, fade, mutes, white, blackout } = buildStateSpans(events, { duration });
  for (const span of [speed, fade, ...mutes, white, blackout].flat() as StateSpan<unknown>[]) {
    if (!span.source || span.kind !== 'set' || span.value === false) continue;
    const on = releases.find((ev) => sameTime(ev.time || 0, span.start));
    if (on && shift(on.time) < (span.start + span.end) / 2) out.add(span.source.id);
  }
  return out;
}

/**
 * How far a mute, WHITE or BLACKOUT press may move when the press it belongs with stays: like the edge
 * of its band, it stops at its neighbours, and an ending stops before what clears the band by itself.
 */
function pressLimits(events: readonly TimelineEvent[], ids: ReadonlySet<string>): Map<string, [number, number]> {
  const limits = new Map<string, [number, number]>();
  if (!events.some((ev) => ids.has(ev.id) && (ev.type === 'mute' || ev.type === 'accent'))) return limits;
  const after = pressResults(events);
  const sorted = sortShowEvents([...events]);
  for (const ev of sorted) {
    const press = after.get(ev.id);
    if (!ids.has(ev.id) || !press || ev.type === 'color') continue;
    const same = sorted.filter((item) => after.get(item.id)?.key === press.key);
    const i = same.indexOf(ev);
    const [prev, next] = [same[i - 1], same[i + 1]];
    const isOn = (item?: TimelineEvent) => !!item && after.get(item.id)?.value === true;
    let lo = prev && !ids.has(prev.id) ? prev.time : 0;
    let hi = next && !ids.has(next.id) ? next.time : Infinity;
    if (press.value) {
      if (next && !isOn(next)) {
        if (ids.has(next.id)) continue;
        hi -= MIN_COLOR_SEC;
      }
    } else if (isOn(prev)) {
      if (ids.has(prev.id)) continue;
      lo += MIN_COLOR_SEC;
      const clears = sorted.find(
        (item) =>
          item.time >= ev.time && item !== ev && !ids.has(item.id) &&
          (item.type === 'release' || (ev.type === 'accent' && ['cue', 'hit', 'accent'].includes(item.type)))
      );
      if (clears) hi = Math.min(hi, clears.time - 0.01);
    }
    limits.set(ev.id, [Math.min(lo, ev.time), Math.max(hi, ev.time)]);
  }
  return limits;
}

/**
 * Moves events by `dt` seconds. A color moves whole, start and end together: it wins where it lands
 * and releases the place it left. It does not cross a RELEASE ALL half way: it stops at it, or lands
 * on the other side. `lane` moves a single dragged event to another track.
 */
export function moveEvents(
  events: readonly TimelineEvent[],
  ids: ReadonlySet<string>,
  dt: number,
  duration: number,
  lane?: string
): TimelineEvent[] {
  const spans = colorSpans(events, duration);
  const room = stayInSong(events, ids, spans, dt, duration);
  dt = room.dt;
  if (dt === 0 && lane === undefined) return [...events];
  const shift = (t: number) => Math.max(0, Math.min(duration, roundTime(t + dt)));
  const movedReleases = events.filter((ev) => ev.type === 'release' && ids.has(ev.id));
  const carried = dt > 0 && movedReleases.length ? startingOnRelease(events, movedReleases, shift, duration) : null;
  const limits = pressLimits(events, ids);
  const base = events.map((ev) => {
    if (!ids.has(ev.id)) return carried?.has(ev.id) ? { ...ev, time: shift(ev.time) } : ev;
    if (ev.type === 'color' && (ev.time || 0) < duration) return ev;
    const [lo, hi] = limits.get(ev.id) ?? [0, duration];
    return { ...ev, time: Math.max(lo, Math.min(hi, shift(ev.time))), ...(lane !== undefined ? { lane } : {}) };
  });
  const movesColor = events.some((ev) => ev.type === 'color' && ids.has(ev.id) && (ev.time || 0) < duration);
  if (!movesColor && !movedReleases.length) return base;

  const held = heldColorSpans(events, duration);
  const releases = releaseTimes(base);
  const picked = spans.filter((span) => ids.has(span.startId));
  const inside = (span: ColorSpan, by: number) =>
    releases.filter((t) => t > span.start + by + SAME_TIME_SEC && t < span.end + by - SAME_TIME_SEC);
  // The colors stay in step with each other, so all of them stop where the first one has to.
  let colorDt = dt;
  if (picked.some((span) => inside(span, dt).length)) {
    const near = Math.max(...picked.map((span) => span.end - span.start)) / 2;
    const stops = picked
      .flatMap((span) => releases.flatMap((t) => [t - span.start, t - span.end]))
      .filter((by) => Math.abs(by - dt) <= near && by >= room.min && by <= room.max)
      .sort((a, b) => Math.abs(a - dt) - Math.abs(b - dt));
    colorDt = stops.find((by) => !picked.some((span) => inside(span, by).length)) ?? dt;
  }

  // A color that starts on a release moved a little later starts with it, instead of being released.
  const starts = spans.map((span) => {
    const on = dt > 0 && !ids.has(span.startId) && movedReleases.find((ev) => sameTime(ev.time || 0, span.start));
    return on && shift(on.time) < (span.start + span.end) / 2 ? shift(on.time) : span.start;
  });
  const moved: ColorSpan[] = [];
  const still: ColorSpan[] = [];
  spans.forEach((span, i) => {
    const by = held[i].endedBy;
    const next = spans[i + 1];
    if (ids.has(span.startId)) {
      const start = Math.max(0, roundTime(span.start + colorDt));
      const whole = { ...span, start, end: start + (span.end - span.start), ...(lane !== undefined ? { lane } : {}) };
      // No room for all of it between two releases: keep the longest part.
      const edges = [start, ...inside(whole, 0).sort((a, b) => a - b), whole.end];
      const at = edges.slice(1).reduce((best, t, k) => (t - edges[k] > edges[best + 1] - edges[best] ? k : best), 0);
      moved.push({ ...whole, start: edges[at], end: edges[at + 1] });
      return;
    }
    const start = starts[i];
    let end = span.end;
    if (by && ids.has(by.id) && !held.some((h) => h.source === by)) {
      // Only the ending moves: the color gets longer or shorter, up to the next one. A release that
      // moved to before the color no longer ends it; the color keeps its place.
      const limit = next ? starts[i + 1] : duration;
      if (by.type !== 'release' || shift(end) > span.start) end = Math.max(start + MIN_COLOR_SEC, Math.min(limit, shift(end)));
    } else if (next && sameTime(end, next.start)) {
      end = Math.max(end, starts[i + 1]);
    }
    still.push({ ...span, start, end });
  });
  return applyColorSpans(base, placeColorSpans(still, moved), duration);
}

/** What each press of a color chip, mute, WHITE or BLACKOUT left its setting at. Cuts press nothing. */
function pressResults(events: readonly TimelineEvent[]): Map<string, { key: string; value: unknown }> {
  const state = createStateReducer({});
  const out = new Map<string, { key: string; value: unknown }>();
  for (const ev of sortShowEvents([...events])) {
    state.apply(ev);
    const press = pressOf(state, ev);
    if (press) out.set(ev.id, { key: press.key, value: press.slot.value });
  }
  return out;
}

function pressOf(state: ReturnType<typeof createStateReducer>, ev: TimelineEvent) {
  if (ev.cut) return null;
  const index = (value: unknown, max: number) => Math.max(0, Math.min(max, Math.floor(Number(value) || 0)));
  if (ev.type === 'color') return { key: `color${colorChipOf(ev)}`, slot: state.color };
  if (ev.type === 'mute') return { key: `mute${index(ev.muteIndex, 3)}`, slot: state.mutes[index(ev.muteIndex, 3)] };
  if (ev.type !== 'accent' || index(ev.accentIndex, 2) === 2) return null;
  return index(ev.accentIndex, 2) === 1 ? { key: 'blackout', slot: state.blackout } : { key: 'white', slot: state.white };
}

/**
 * Colors, mutes, WHITE and BLACKOUT are toggles, so an edit in one place (a cue dropped into a blackout,
 * a deleted RELEASE ALL) can turn a later press around. This makes every press that was there before the
 * edit leave its setting as it did then: one with nothing left to do is removed, and a second press that
 * ended a color becomes a Color OFF. `before` is what the edit started from.
 */
export function settleEdit(before: readonly TimelineEvent[], after: readonly TimelineEvent[]): TimelineEvent[] {
  const was = pressResults(before);
  const state = createStateReducer({});
  const written = new Map<TimelineEvent, TimelineEvent | null>();
  for (const ev of sortShowEvents([...after])) {
    const press = pressOf(state, ev);
    if (press) {
      const old = was.get(ev.id);
      const chip = ev.type === 'color' ? colorChipOf(ev) : null;
      const now = press.slot.value;
      const want = old && old.key === press.key ? old.value : chip;
      const result = chip === null ? !now : now === chip ? 11 : chip;
      if (want !== null && result !== want) {
        if (now === want) {
          written.set(ev, null);
          continue;
        }
        const off = { ...ev, colorIndex: 11, label: COLOR_CHIPS[11].name, color: COLOR_CHIPS[11].hex };
        written.set(ev, off);
        state.apply(off);
        continue;
      }
    }
    state.apply(ev);
  }
  if (!written.size) return after as TimelineEvent[];
  return after.flatMap((ev) => {
    const out = written.get(ev);
    return out === null ? [] : [out ?? ev];
  });
}

export interface PlaceColorResult {
  events: TimelineEvent[];
  /** The event to select, or null. */
  selectId: string | null;
  /** The chip was already what holds there (or, for Color OFF, nothing was on), so nothing changed. */
  already: boolean;
}

/**
 * Drops a chip (11 = Color OFF) at `time`. On a released stretch it lasts until the next color,
 * RELEASE ALL or the song's end; on a color it starts there and runs to that color's end.
 */
export function placeColor(
  events: readonly TimelineEvent[],
  duration: number,
  chip: number,
  time: number,
  lane?: string
): PlaceColorResult {
  const unchanged = { events: [...events], already: true };
  const spans = colorSpans(events, duration);
  if (!(time < duration)) return { ...unchanged, selectId: null, already: false };
  const under = spans.find((s) => time >= s.start && time < s.end);
  // This close to its start there is nothing worth keeping before the new color: replace it.
  const at = under && time - under.start < MIN_COLOR_SEC ? under.start : Math.max(0, time);
  if (chip === 11) {
    if (!under) return { ...unchanged, selectId: null };
    const next = applyColorSpans(events, clearColorRange(spans, at, under.end), duration);
    const off = next.find((ev) => ev.type === 'color' && colorChipOf(ev) === 11 && sameTime(ev.time, at));
    return { events: next, selectId: off?.id ?? null, already: false };
  }
  if (under?.chip === chip) return { ...unchanged, selectId: under.startId };
  const end = under ? under.end : nextAfter([...releaseTimes(events), ...spans.map((s) => s.start)], at, duration);
  if (end - at < MIN_COLOR_SEC) return { ...unchanged, selectId: null, already: false };
  const placed: ColorSpan = { chip, start: at, end, startId: newColorEventId(), lane };
  const next = applyColorSpans(events, placeColorSpans(spans, [placed]), duration);
  return { events: next, selectId: colorEventAt(next, duration, at), already: false };
}

/** The event that starts the color holding at `time`, or null when none is on. */
export function colorEventAt(events: readonly TimelineEvent[], duration: number, time: number): string | null {
  const span = colorSpans(events, duration).find((s) => time >= s.start - SAME_TIME_SEC && time < s.end - SAME_TIME_SEC);
  return span?.startId ?? null;
}

/**
 * Gives the span a color event stands for another chip (11 releases it). On an event that leaves the
 * lane released (Color OFF or a second press) it fills that stretch with the chip.
 */
export function recolorEvent(
  events: readonly TimelineEvent[],
  duration: number,
  id: string,
  chip: number
): TimelineEvent[] {
  const spans = colorSpans(events, duration);
  const span = spans.find((s) => s.startId === id);
  if (span) {
    if (chip === 11) return applyColorSpans(events, spans.filter((s) => s !== span), duration);
    return applyColorSpans(events, spans.map((s) => (s === span ? { ...s, chip } : s)), duration);
  }
  const gap = buildStateSpans(events, { duration }).color.find((s) => s.value === 11 && s.source?.id === id);
  if (!gap || chip === 11) return [...events];
  const filled: ColorSpan = { chip, start: gap.start, end: gap.end, startId: id };
  const others = spans.map((s) => (s.endId === id ? { ...s, endId: undefined } : s));
  return applyColorSpans(events, placeColorSpans(others, [filled]), duration);
}

/** A copied event: `_relTime` is its place in the copied group, `_len` how long its color holds. */
export type CopiedEvent = TimelineEvent & { _relTime?: number; _len?: number };

/** Copies events for pasteEvents. A color carries its length; its own ending is left out. */
export function copyEvents(
  events: readonly TimelineEvent[],
  ids: ReadonlySet<string>,
  baseTime: number,
  duration: number
): CopiedEvent[] {
  const spans = colorSpans(events, duration);
  const lengths = new Map(spans.map((s) => [s.startId, s.end - s.start]));
  const ownEnds = new Set(spans.filter((s) => ids.has(s.startId) && s.endId).map((s) => s.endId));
  return events
    .filter((ev) => ids.has(ev.id) && !ownEnds.has(ev.id))
    .sort((a, b) => a.time - b.time)
    .map((ev) => {
      const copy: CopiedEvent = { ...ev, _relTime: roundTime(ev.time - baseTime) };
      const length = lengths.get(ev.id);
      if (length !== undefined) copy._len = length;
      return copy;
    });
}

/** Pastes copied events with the group's zero at `anchor`. Returns the new events and what to select. What would start after the song is left out and counted in `skipped`. */
export function pasteEvents(
  events: readonly TimelineEvent[],
  copied: readonly CopiedEvent[],
  anchor: number,
  duration: number
): { events: TimelineEvent[]; ids: string[]; skipped: number } {
  const all = copied.map((ev) => {
    const { _relTime, _len, ...clean } = ev;
    const time = Math.max(0, roundTime(anchor + (Number(_relTime) || 0)));
    return { ev: { ...clean, id: newColorEventId(), time } as TimelineEvent, length: _len };
  });
  const pasted = all.filter((p) => p.ev.time < duration);
  const skipped = all.length - pasted.length;
  const others = pasted.filter((p) => p.ev.type !== 'color').map((p) => p.ev);
  const base = [...events, ...others].sort((a, b) => a.time - b.time);
  const colors = pasted.filter((p) => p.ev.type === 'color');
  if (!colors.length) return { events: base, ids: others.map((ev) => ev.id), skipped };

  let spans = colorSpans(events, duration);
  // A pasted ending releases from there on; the pasted colors then go on top.
  for (const { ev, length } of colors) {
    if (length !== undefined) continue;
    const under = spans.find((s) => ev.time >= s.start && ev.time < s.end);
    if (under) spans = clearColorRange(spans, ev.time, under.end);
  }
  const placed = colors
    .filter((p) => p.length !== undefined)
    .map(({ ev, length }) => ({
      chip: colorChipOf(ev),
      start: ev.time,
      end: nextAfter(releaseTimes(base), ev.time, Math.min(duration, ev.time + (length as number))),
      startId: ev.id,
      lane: ev.lane,
      length,
    }));
  const next = applyColorSpans(base, placeColorSpans(spans, placed), duration);
  // A paste that carries on the same color joins it: select the color it became part of.
  const present = new Set(next.map((ev) => ev.id));
  const ids = new Set(others.map((ev) => ev.id));
  for (const { ev } of colors) {
    const id = present.has(ev.id) ? ev.id : colorEventAt(next, duration, ev.time);
    if (id) ids.add(id);
  }
  return { events: next, ids: [...ids], skipped };
}

/** Where a duplicate of the selection goes: right after its last color, or one beat on. */
export function duplicateOffset(
  events: readonly TimelineEvent[],
  ids: ReadonlySet<string>,
  duration: number,
  beatSec: number
): number {
  const picked = colorSpans(events, duration).filter((s) => ids.has(s.startId));
  if (!picked.length) return beatSec;
  return picked[picked.length - 1].end - picked[0].start;
}
