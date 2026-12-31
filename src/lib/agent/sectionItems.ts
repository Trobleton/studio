// The timeline of one song as an agent reads it: items from here to there instead of button presses.
// Every "what is in force" answer comes from the state resolver (playbackState.ts, stateSpans.ts);
// this file only words it.

import type { KohadaCue, KohadaHit, KohadaShowAsset, ShowItem, SongSection, TimelineEvent } from '../../types/kohada';
import { COLOR_CHIPS, FADE_PRESETS, GROUP_MUTES, SPEED_PRESETS } from '../kohadaMidi';
import { createStateReducer, resolveActiveState } from '../playbackState';
import { openCuts } from '../spanCuts';
import { buildStateSpans } from '../stateSpans';
import type { StateSpan, StateSpans } from '../stateSpans';
import { sortShowEvents } from '../transitionMath';
import { round, tempoGrid } from './grid';
import type { Grid, Position } from './grid';

export const FADE_NAMES = ['snap', 'fast', 'slow', 'default'] as const;

type Until = Position | 'next' | 'nextCue' | 'release' | 'songEnd' | 'cut';

interface ItemBase {
  /** Short handle made from song id and event id, so an item never matches one of another song. */
  id: string;
  at: Position;
  /** A later part of a value the owner cut. It sends nothing. */
  part?: true;
  noEffect?: true;
}

/** Where a held value ends. `endSec` is left out when `until` is a position. */
interface Held {
  until: Until;
  endSec?: number;
  runsOn?: true;
}

interface HeldLevel {
  endSec?: number;
  runsOn?: true;
}

export type AgentItem = ItemBase &
  (
    | ({ type: 'cue'; cue: string; name: string; fade?: string; missing?: true } & HeldLevel)
    | { type: 'hit'; hit: string; name: string; beats?: number; sec?: number; missing?: true }
    | { type: 'strobe'; beats?: number; sec?: number }
    | ({ type: 'color'; color: string; endedBySecondPress?: true } & Partial<Held>)
    | ({ type: 'speed'; speed: string } & HeldLevel)
    | ({ type: 'master'; percent: number } & HeldLevel)
    | ({ type: 'bpm'; bpm: number } & HeldLevel)
    | ({ type: 'mute'; group: number } & Partial<Held>)
    | ({ type: 'white' | 'blackout' } & Partial<Held>)
    | { type: 'off'; what: string }
    | { type: 'release' }
    | { type: 'other'; label: string }
  );

export interface SongTimeline {
  song: ShowItem;
  duration: number;
  /** In playback order, with cuts opened into parts, as the timeline shows them. */
  events: TimelineEvent[];
  spans: StateSpans;
  /** Events that do nothing because the pad they press is still down. */
  ignored: Set<TimelineEvent>;
  handles: Map<TimelineEvent, string>;
}

/** 53-bit string hash (cyrb53). Not for security. */
export function shortHash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export function itemHandle(songId: string, eventId: string): string {
  return shortHash(JSON.stringify([songId, eventId])).slice(-7);
}

export function songTimeline(song: ShowItem): SongTimeline {
  // The length the editor assumes for a song without one.
  const duration = Number(song.duration) || 10;
  const events = sortShowEvents(openCuts(song.events ?? [], duration));
  const spans = buildStateSpans(events, { duration, songBpm: song.bpm });

  const ignored = new Set<TimelineEvent>();
  const reducer = createStateReducer({ songBpm: song.bpm });
  const handles = new Map<TimelineEvent, string>();
  const used = new Map<string, number>();
  for (const ev of events) {
    reducer.apply(ev);
    if (ev.type === 'hit' && reducer.hit.source !== ev) ignored.add(ev);
    if (ev.type === 'accent' && ev.accentIndex === 2 && reducer.strobe.source !== ev) ignored.add(ev);
    const handle = itemHandle(song.id, ev.id);
    const seen = used.get(handle) ?? 0;
    used.set(handle, seen + 1);
    handles.set(ev, seen ? `${handle}~${seen + 1}` : handle);
  }
  return { song, duration, events, spans, ignored, handles };
}

export const inSection = (section: { start: number; end: number }) => (ev: TimelineEvent) =>
  (ev.time || 0) >= section.start && (ev.time || 0) < section.end;

export function sectionGrid(timeline: SongTimeline, section: { start: number; end: number }): Grid {
  return tempoGrid(timeline.events, timeline.song.bpm, timeline.duration, section);
}

/** The tile an event plays: by page and slot, because that is what is sent. */
export function cueAt(palette: KohadaShowAsset | null, page = 0, slot = 0): KohadaCue | null {
  const cue = palette?.pages?.[page]?.cues?.[slot];
  return cue && !cue.empty ? cue : null;
}

export function hitAt(palette: KohadaShowAsset | null, page = 0, index = 0): KohadaHit | null {
  const hit = palette?.pages?.[page]?.hits?.[index];
  return hit && !hit.empty ? hit : null;
}

/** What to call a cue, with a fallback for one the venue does not have. */
export function cueName(palette: KohadaShowAsset | null, look: { page?: number; slot?: number; label?: string }, eventCueId?: string) {
  const cue = cueAt(palette, look.page, look.slot);
  if (cue) return { cue: cue.cueId, name: cue.name };
  return {
    cue: eventCueId || `page ${(look.page ?? 0) + 1} slot ${(look.slot ?? 0) + 1}`,
    name: look.label ?? '',
    missing: true as const,
  };
}

/** The items of one section, in playback order. */
export function sectionItems(
  timeline: SongTimeline,
  section: { start: number; end: number },
  palette: KohadaShowAsset | null,
  grid: Grid = sectionGrid(timeline, section)
): AgentItem[] {
  const { spans } = timeline;
  const startsHere = (ev: TimelineEvent | null) => !!ev && inSection(section)(ev);
  const runsOn = (end: number) => (end > section.end + 1e-6 ? ({ runsOn: true } as const) : {});

  /** A value that lasts until the next one of its kind. */
  const level = <T>(list: StateSpan<T>[], ev: TimelineEvent): HeldLevel & { noEffect?: true } => {
    const span = list.find((s) => s.source === ev);
    // Another item at the same moment sets something else.
    if (!span) return { noEffect: true };
    return { endSec: round(span.end), ...runsOn(span.end) };
  };

  /**
   * A color, mute, WHITE or BLACKOUT. `on` says whether a span's value is one. `own` says whether the
   * event that ended it was there to switch it off: then `until` is that position and the event is no
   * item of its own. Returns null for such an event, and 'off' when what it ended began earlier.
   */
  const held = <T>(
    list: StateSpan<T>[],
    ev: TimelineEvent,
    on: (value: T) => boolean,
    own: (by: TimelineEvent) => boolean
  ): (Partial<Held> & { noEffect?: true; endedBySecondPress?: true }) | 'off' | 'offNoEffect' | null => {
    const i = list.findIndex((s) => s.source === ev || !!s.restated?.some((v) => v.source === ev));
    if (i < 0) return { noEffect: true };
    const span = list[i];
    if (on(span.value)) {
      const by = span.endedBy;
      const end = { endSec: round(span.end), ...runsOn(span.end) };
      if (!by) return { until: 'songEnd', ...end };
      if (by.cut) return { until: 'cut', ...end };
      if (by.type === 'release') return { until: 'release', ...end };
      if (own(by)) {
        const second = list[i + 1]?.repeatedChip ? ({ endedBySecondPress: true } as const) : {};
        return { until: grid.position(span.end), ...runsOn(span.end), ...second };
      }
      return { until: by.type === 'cue' ? 'nextCue' : 'next', ...end };
    }
    const before = i > 0 && span.source === ev ? list[i - 1] : null;
    if (!before || !on(before.value)) return 'offNoEffect';
    return startsHere(before.source) ? null : 'off';
  };

  const describe = (ev: TimelineEvent): AgentItem | null => {
    const base: ItemBase = { id: timeline.handles.get(ev) as string, at: grid.position(ev.time || 0) };
    if (ev.cut) base.part = true;
    const heldItem = <T>(
      list: StateSpan<T>[],
      on: (value: T) => boolean,
      own: (by: TimelineEvent) => boolean,
      what: string,
      fields: { type: 'color'; color: string } | { type: 'mute'; group: number } | { type: 'white' | 'blackout' }
    ): AgentItem | null => {
      const state = held(list, ev, on, own);
      if (state === null) return null;
      if (state === 'off') return { ...base, type: 'off', what };
      if (state === 'offNoEffect') return { ...base, type: 'off', what, noEffect: true };
      return { ...base, ...fields, ...state } as AgentItem;
    };
    const press = () => {
      // The hold as the rig sees it (0.08 to 4 seconds).
      const at = ev.time || 0;
      const state = resolveActiveState([ev], at);
      const sec = (state.hit.value ?? state.strobe.value)?.remainingSec ?? 0;
      return {
        ...(grid.bpm === null ? { sec: round(sec) } : { beats: round(grid.beats(at, at + sec), 2) }),
        ...(timeline.ignored.has(ev) ? ({ noEffect: true } as const) : {}),
      };
    };

    // Values as the rig takes them, out of range or missing ones included.
    const own = createStateReducer({});
    own.apply(ev.cut ? { ...ev, cut: undefined } : ev);

    switch (ev.type) {
      case 'cue': {
        const look = own.cue.value ?? {};
        const fade = Number.isInteger(ev.fadeOverride) ? FADE_NAMES[ev.fadeOverride as number] : undefined;
        return { ...base, type: 'cue', ...cueName(palette, { ...look, label: ev.label }, ev.cueId), ...(fade ? { fade } : {}), ...level(spans.cue, ev) };
      }
      case 'hit': {
        const hit = hitAt(palette, ev.page, ev.hitIndex);
        const name = hit
          ? { hit: hit.cueId, name: hit.name }
          : { hit: ev.cueId || `page ${(ev.page ?? 0) + 1} HIT ${(ev.hitIndex ?? 0) + 1}`, name: ev.label ?? '', missing: true as const };
        return { ...base, type: 'hit', ...name, ...press() };
      }
      case 'color': {
        const chip = own.color.value;
        return heldItem(spans.color, (v) => v !== 11, (by) => by.type === 'color' && !spans.color.some((s) => s.source === by && s.value !== 11), 'color', {
          type: 'color',
          color: COLOR_CHIPS[chip].name,
        });
      }
      case 'mute': {
        const group = own.mutes.findIndex((m) => m.value);
        return heldItem(spans.mutes[group], (v) => v, (by) => by.type === 'mute', `mute ${group + 1}`, { type: 'mute', group: group + 1 });
      }
      case 'accent': {
        if (own.strobe.value) return { ...base, type: 'strobe', ...press() };
        const what = own.blackout.value ? 'blackout' : 'white';
        const same = (by: TimelineEvent) => by.type === 'accent' && (by.accentIndex === 1) === (ev.accentIndex === 1) && by.accentIndex !== 2;
        return heldItem(spans[what], (v) => v, same, what, { type: what });
      }
      case 'speed':
        return { ...base, type: 'speed', speed: SPEED_PRESETS[own.speed.value].name, ...level(spans.speed, ev) };
      case 'master':
        return { ...base, type: 'master', percent: round(own.master.value, 1), ...level(spans.master, ev) };
      case 'bpm':
        return { ...base, type: 'bpm', bpm: own.bpm.value as number, ...level(spans.bpm, ev) };
      case 'release':
        return { ...base, type: 'release' };
      case 'fade':
        return { ...base, type: 'other', label: `FADE ${FADE_PRESETS[own.fade.value].name}` };
      default:
        return { ...base, type: 'other', label: String(ev.label || ev.type).slice(0, 80) };
    }
  };

  return timeline.events.filter(inSection(section)).flatMap((ev) => describe(ev) ?? []);
}

export interface CarriedIn {
  cue: string | null;
  color: string;
  speed: string;
  bpm: number | null;
  masterPercent: number;
  mutes?: number[];
  accent?: 'white' | 'blackout';
  fade?: string;
  /** Name of the section each value comes from. Values not named here are the defaults. */
  setIn: Record<string, string>;
}

/** What is in force when a section starts, before its own items. */
export function carriedInto(
  timeline: SongTimeline,
  section: { start: number; end: number },
  sections: readonly SongSection[],
  palette: KohadaShowAsset | null
): CarriedIn {
  const earlier = timeline.events.filter((ev) => (ev.time || 0) < section.start);
  const state = resolveActiveState(earlier, section.start, { songBpm: timeline.song.bpm });
  const setIn: Record<string, string> = {};
  const note = (key: string, source: TimelineEvent | null) => {
    if (source) setIn[key] = sections.find((s) => inSection(s)(source))?.name ?? `${round(source.time || 0)}s`;
  };
  note('cue', state.cue.source);
  note('color', state.color.source);
  note('speed', state.speed.source);
  note('bpm', state.bpm.source);
  note('masterPercent', state.master.source);

  const look = state.cue.value;
  const out: CarriedIn = {
    cue: look ? cueName(palette, look, state.cue.source?.cueId).cue : null,
    color: state.color.value === 11 ? 'none' : COLOR_CHIPS[state.color.value].name,
    speed: SPEED_PRESETS[state.speed.value].name,
    bpm: state.bpm.value,
    masterPercent: round(state.master.value, 1),
    setIn,
  };
  const mutes = GROUP_MUTES.flatMap((_, i) => (state.mutes[i].value ? [i + 1] : []));
  if (mutes.length) {
    out.mutes = mutes;
    for (const group of mutes) note(`mute ${group}`, state.mutes[group - 1].source);
  }
  if (state.white.value || state.blackout.value) {
    out.accent = state.white.value ? 'white' : 'blackout';
    note('accent', state[out.accent].source);
  }
  if (state.fade.active) {
    out.fade = FADE_NAMES[state.fade.value];
    note('fade', state.fade.source);
  }
  return out;
}

/** The same text for the same content, whatever order the fields are in. */
function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join()}]`;
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    return `{${entries.sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join()}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Changes when the section's events, cuts, bounds or tempo do. */
export function sectionRev(timeline: SongTimeline, section: { start: number; end: number }): string {
  return shortHash(
    stable([section.start, section.end, timeline.song.bpm, sectionGrid(timeline, section).bpm, timeline.events.filter(inSection(section))])
  );
}
