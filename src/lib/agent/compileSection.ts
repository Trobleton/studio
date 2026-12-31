// Replaces the items of one section with the ones an agent sent, without changing the lights anywhere
// else in the song.
//
// It works on opened events and ends with settleEdit and foldCuts, as an edit in the timeline does,
// and colors are placed by the same applyColorSpans. Two things differ from an edit by hand, because
// the owner is not looking at what comes after the section:
//   - events outside the section are never touched. The timeline may tidy up a Color OFF or a second
//     press further on.
//   - a setting that would come out of the section different is set back just before the section ends.
// The result is then replayed next to the song as it was (`changedOutside`). If anything outside the
// section would differ, nothing is written.
//
// The one exception is a song with no events at all after the section. Nothing was placed there that could
// be lost, so the end of the section runs on through it, and `carry` says so. Otherwise an empty song
// could only be written from its last section back.

import type { AgentProblem } from '../../../electron/mcpTypes';
import type { KohadaShowAsset, ShowItem, SongSection, TimelineEvent } from '../../types/kohada';
import { COLOR_CHIPS, ROW_META, SPEED_PRESETS } from '../kohadaMidi';
import { createStateReducer } from '../playbackState';
import { foldCuts, openCuts } from '../spanCuts';
import { applyColorSpans, colorSpans, newColorEventId, settleEdit } from '../stateSpans';
import type { ColorSpan } from '../stateSpans';
import { sortShowEvents } from '../transitionMath';
import { exportedOutside } from './exportCheck';
import type { Position } from './grid';
import { AgentError, clip } from './readShow';
import { FADE_NAMES, inSection, sectionGrid, songTimeline } from './sectionItems';
import { SAME_SEC, checkItems, tailSec, tapsEnd } from './validateSection';
import type { AgentItemInput, Original, Wanted } from './validateSection';

type Events = readonly TimelineEvent[];
type Reducer = ReturnType<typeof createStateReducer>;
interface Range {
  start: number;
  end: number;
}

export interface CompiledSection {
  /** The song's events to save. The same array when nothing changes. */
  events: TimelineEvent[];
  added: number;
  changed: number;
  removed: number;
  /** What was set back at the end of the section so that the rest stays as it is, or that it runs on. */
  carry: string[];
  warnings: string[];
}

// ---- What the lights do outside the section -----------------------------------

const holdEnd = (ev: TimelineEvent) => ev.time + Math.min(4, Math.max(0.08, ev.duration || 0.5));

/** Every setting right after the events up to `t`. */
function readState(state: Reducer, t: number, range: Range, songBpm: number | null): Record<string, unknown> {
  const held = (ev: TimelineEvent | null) => (ev && holdEnd(ev) > t ? [ev.page ?? 0, ev.hitIndex ?? 0, holdEnd(ev)] : null);
  const look = state.cue.value;
  const from = state.cue.source;
  return {
    // A look that comes out of the section still fades and steps from when it was pressed.
    cue: look && [look.page, look.slot, ...(from && inSection(range)(from) ? [from.time, from.fadeOverride ?? null] : [])],
    // Without a BPM event the rig is at whatever it was tapped to last: that counts as the song's tempo.
    bpm: state.bpm.value ?? songBpm,
    // Going from a tapped tempo to none is a change, even when both are the song's.
    tapped: state.bpm.value !== null,
    speed: state.speed.value,
    fade: state.fade.value,
    color: state.color.value,
    master: state.master.value,
    'mute 1': state.mutes[0].value,
    'mute 2': state.mutes[1].value,
    'mute 3': state.mutes[2].value,
    'mute 4': state.mutes[3].value,
    white: state.white.value,
    blackout: state.blackout.value,
    hit: held(state.hit.value),
    strobe: held(state.strobe.value),
  };
}

const songTempo = (song: ShowItem) => createStateReducer({ songBpm: song.bpm }).bpm.value;

/** The settings at every moment outside the section where something can change. */
function statesOutside(events: Events, range: Range, songBpm: number | null): Array<Record<string, unknown>> {
  const state = createStateReducer({});
  const out: Array<Record<string, unknown>> = [];
  const sorted = sortShowEvents([...events]);
  const times = new Set([range.end, ...sorted.map((ev) => ev.time)]);
  let next = 0;
  for (const t of [...times].sort((a, b) => a - b)) {
    while (next < sorted.length && sorted[next].time <= t) state.apply(sorted[next++]);
    if (t < range.start || t >= range.end) out.push(readState(state, t, range, songBpm));
  }
  return out;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The settings that differ at some moment outside the section, and 'events' when an event there is not
 * the one it was. Empty is the promise of this file.
 */
export function changedOutside(before: Events, after: Events, range: Range, song: ShowItem): Set<string> {
  const out = new Set<string>();
  // An opened cut takes its other fields from the event it divides, which may be a new one.
  const fields = (ev: TimelineEvent) =>
    ev.cut ? [ev.id, ev.type, ev.time] : Object.entries(ev).filter(([, value]) => value !== undefined).sort(([a], [b]) => (a < b ? -1 : 1));
  const others = (events: Events) => sortShowEvents(events.filter((ev) => !inSection(range)(ev))).map(fields);
  if (!same(others(before), others(after))) out.add('events');
  const tempo = songTempo(song);
  const [was, now] = [statesOutside(before, range, tempo), statesOutside(after, range, tempo)];
  if (was.length !== now.length) out.add('events');
  was.forEach((state, i) => {
    for (const key of Object.keys(state)) {
      if (key !== 'tapped' && !same(state[key], now[i]?.[key])) out.add(key);
      if (key === 'tapped' && state.tapped && !now[i]?.tapped) out.add('bpm');
    }
  });
  return out;
}

/** Holds and tempo taps that go on past the end of the section. */
function reachesPast(ev: TimelineEvent, range: Range, songBpm: number | null | undefined): boolean {
  if (ev.type === 'hit' || (ev.type === 'accent' && ev.accentIndex === 2)) {
    return ev.time + Math.max(0.08, ev.duration || 0.5) > range.end + SAME_SEC;
  }
  return ev.type === 'bpm' && !ev.cut && tapsEnd(ev as { time: number }, songBpm) > range.end;
}

// ---- Writing events -----------------------------------------------------------

const LANES: Record<string, string> = { cue: 'cues', hit: 'hits', accent: 'hits', color: 'colors' };

/** Makes events like the palette does, on the track this song already uses for that kind. */
function eventMaker(existing: Events) {
  const lanes = new Map<string, string>();
  return (type: string, time: number, fields: Partial<TimelineEvent>): TimelineEvent => {
    if (!lanes.has(type)) {
      const count = new Map<string, number>();
      for (const ev of existing) if (ev.type === type && ev.lane) count.set(ev.lane, (count.get(ev.lane) ?? 0) + 1);
      lanes.set(type, [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? LANES[type] ?? 'fx');
    }
    return { id: newColorEventId(), type, lane: lanes.get(type), duration: 1, ...fields, time } as TimelineEvent;
  };
}
type Make = ReturnType<typeof eventMaker>;

const speedEvent = (make: Make, time: number, index: number) =>
  make('speed', time, { speedIndex: index, label: `Speed ${SPEED_PRESETS[index].name}`, color: '#6366f1' });
const masterEvent = (make: Make, time: number, percent: number) =>
  make('master', time, { masterValue: percent, label: `Master ${Math.round(percent)}%`, color: '#10b981' });
const bpmEvent = (make: Make, time: number, bpm: number) => make('bpm', time, { bpm, label: `BPM ${bpm}`, color: '#06b6d4' });
const colorEvent = (make: Make, time: number, chip: number) =>
  make('color', time, { colorIndex: chip, label: COLOR_CHIPS[chip].name, color: COLOR_CHIPS[chip].hex, duration: 1.4 });
/** One press of a mute, WHITE or BLACKOUT. */
const pressEvent = (make: Make, time: number, held: string) =>
  held.startsWith('mute')
    ? make('mute', time, { muteIndex: Number(held.slice(5)) - 1, label: `Mute Grp ${held.slice(5)}`, color: '#f59e0b' })
    : held === 'white'
      ? make('accent', time, { accentIndex: 0, label: 'WHITE (House)', color: '#cbd5e1', duration: 0.75 })
      : make('accent', time, { accentIndex: 1, label: 'BLACKOUT', color: '#475569', duration: 0.75 });

/** The event of a cue, HIT, STROBE, speed, master, BPM or RELEASE ALL. What did not change is kept. */
function instantEvent(make: Make, wanted: Wanted): TimelineEvent {
  const { original, at } = wanted;
  if (wanted.same && original) return original.event;
  const old = original?.item.type === wanted.kind && !original.event.cut ? original.event : undefined;
  switch (wanted.kind) {
    case 'cue': {
      const tile = wanted.tile as NonNullable<Wanted['tile']> & { slot: number; row: number };
      const { fadeOverride: _fade, ...kept } = old ?? ({} as TimelineEvent);
      const made = make('cue', at, {
        page: tile.page, slot: tile.slot, category: ROW_META[tile.row]?.name, cueId: tile.cueId, cueName: tile.name, label: tile.name,
        color: ROW_META[tile.row]?.color, fadeBeats: tile.fadeBeats ?? 4, delaySpread: Number((tile as { delaySpread?: number }).delaySpread) || 0,
        duration: 2, ...(old && old.page === tile.page && old.slot === tile.slot ? kept : {}), time: at,
      });
      return wanted.fade === undefined ? made : { ...made, fadeOverride: wanted.fade };
    }
    case 'hit': {
      const tile = wanted.tile as NonNullable<Wanted['tile']> & { index: number };
      return make('hit', at, {
        page: tile.page, hitIndex: tile.index, cueId: tile.cueId, hitName: tile.name, label: tile.name, color: '#06b6d4',
        duration: wanted.hold ?? old?.duration ?? 0.5,
      });
    }
    case 'strobe':
      return make('accent', at, { accentIndex: 2, label: 'STROBE (Hold)', color: '#38bdf8', duration: wanted.hold ?? old?.duration ?? 0.5 });
    case 'speed':
      return speedEvent(make, at, wanted.value as number);
    case 'master':
      return masterEvent(make, at, wanted.value as number);
    case 'bpm':
      return bpmEvent(make, at, wanted.value as number);
    default:
      return make('release', at, { label: 'RELEASE ALL', color: '#ef4444' });
  }
}

/** The section's color events, written by the timeline's own applyColorSpans. */
function placeColors(before: Events, instants: Events, wanted: readonly Wanted[], range: Range, warnings: string[]): TimelineEvent[] {
  const colors = wanted.filter((entry) => entry.held === 'color').sort((a, b) => a.at - b.at);
  // The song up to the end of the section is all it sees, so nothing after it can change.
  const spans = colorSpans(before, range.end).filter((span) => span.start < range.start);
  const carriedIn = createStateReducer({});
  for (const ev of sortShowEvents(before.filter((item) => item.time < range.start))) carriedIn.apply(ev);
  const placed: ColorSpan[] = [];
  let open: ColorSpan | undefined;
  if (carriedIn.color.value !== 11 && spans.length) {
    open = spans.pop() as ColorSpan;
    open = { ...open, end: range.end, endId: undefined };
    placed.push(open);
  }
  for (const entry of colors) {
    const ownEvent = entry.original?.event.type === 'color' ? entry.original.event : undefined;
    if (open && open.end > entry.at) {
      open.end = entry.at;
      if (entry.kind === 'off') open.endId = ownEvent?.id;
    } else if (entry.kind === 'off' && !entry.same) {
      warnings.push(`Item ${entry.item}: no color is on there, so it adds nothing.`);
    }
    if (entry.kind === 'off') continue;
    open = {
      chip: entry.value as number,
      start: entry.at,
      end: entry.until ?? range.end,
      startId: ownEvent?.id ?? newColorEventId(),
      endId: entry.original?.endEvent && inSection(range)(entry.original.endEvent) ? entry.original.endEvent.id : undefined,
      cut: entry.same && ownEvent?.cut ? true : undefined,
      // Shorter than the editor allows is fine for one that is here already.
      length: entry.same ? 0 : undefined,
    };
    placed.push(open);
  }
  const lane = eventMaker(before)('color', 0, {}).lane;
  const known = new Set(before.map((ev) => ev.id));
  for (const span of placed) if (!known.has(span.startId)) span.lane = lane;

  const others = before.filter((ev) => ev.type === 'color' || !inSection(range)(ev));
  const keep = new Set(before.filter((ev) => !inSection(range)(ev)).map((ev) => ev.id));
  return applyColorSpans([...others, ...instants], [...spans, ...placed.filter((span) => span.end > span.start)], range.end)
    .filter((ev) => ev.type === 'color' && !keep.has(ev.id) && ev.time < range.end)
    .map((ev) => (ev.time < range.start ? { ...ev, time: range.start } : ev));
}

interface Press {
  at: number;
  held: string;
  on: boolean;
  /** The event that did this until now. */
  event?: TimelineEvent;
  wanted: Wanted;
}

/** Adds the presses for mutes, WHITE and BLACKOUT to `events`: only where the setting is not already so. */
function pressToggles(events: TimelineEvent[], wanted: readonly Wanted[], make: Make, warnings: string[]): TimelineEvent[] {
  const presses: Press[] = [];
  for (const entry of wanted) {
    if (!entry.held || entry.held === 'color') continue;
    const event = entry.original?.event;
    presses.push({ at: entry.at, held: entry.held, on: entry.kind !== 'off', event: event && event.type !== 'color' ? event : undefined, wanted: entry });
    if (entry.until !== null) presses.push({ at: entry.until, held: entry.held, on: false, event: entry.original?.endEvent, wanted: entry });
  }
  if (!presses.length) return events;
  const accent = (held: string) => !held.startsWith('mute');
  // Switched off and on at one moment is just staying on; WHITE and BLACKOUT take over from each other.
  const needed = presses.filter(
    (press) =>
      press.on ||
      !presses.some((other) => other.on && Math.abs(other.at - press.at) <= SAME_SEC && (other.held === press.held || (accent(other.held) && accent(press.held))))
  );
  const marks = new Map<TimelineEvent, Press>();
  for (const press of needed) marks.set({ ...pressEvent(make, press.at, press.held) }, press);

  const state = createStateReducer({});
  const out: TimelineEvent[] = [];
  for (const ev of sortShowEvents([...events, ...marks.keys()])) {
    const press = marks.get(ev);
    if (!press) {
      state.apply(ev);
      out.push(ev);
      continue;
    }
    const slot = press.held === 'white' || press.held === 'blackout' ? state[press.held] : state.mutes[Number(press.held.slice(5)) - 1];
    const { event, wanted: entry } = press;
    if (slot.value === press.on) {
      if (event?.cut && press.on && entry.same) {
        state.apply(event);
        out.push(event);
      } else if (entry.item && press.on) {
        warnings.push(`Item ${entry.item}: ${press.held} is already on there, so it adds nothing.`);
      } else if (entry.item && !entry.same) {
        warnings.push(`Item ${entry.item}: ${press.held} is already off there${accent(press.held) && entry.kind !== 'off' ? ' because a cue, HIT or STROBE cleared it earlier' : ''}.`);
      }
      continue;
    }
    // The press that was here is used again when it is the same pad.
    const reuse = event && !event.cut && event.type === ev.type && (event.muteIndex ?? event.accentIndex) === (ev.muteIndex ?? ev.accentIndex);
    const done = !reuse ? ev : event.time === press.at ? event : { ...event, time: press.at };
    state.apply(done);
    out.push(done);
  }
  return out;
}

// ---- Setting back what would leak out -------------------------------------------

function restore(
  events: Events,
  before: Events,
  range: Range,
  leaking: ReadonlySet<string>,
  make: Make,
  song: ShowItem
): Array<{ event: TimelineEvent; text: string }> {
  const at = (list: Events) => {
    const state = createStateReducer({});
    for (const ev of sortShowEvents(list.filter((item) => item.time < range.end))) state.apply(ev);
    return state;
  };
  const want = at(before);
  const now = at(events);
  // To the thousandth, and never later than asked.
  const early = (sec: number) => Math.floor((range.end - sec) * 1000) / 1000;
  const time = early(tailSec(song.bpm));
  const out: Array<{ event: TimelineEvent; text: string }> = [];
  const add = (event: TimelineEvent, text: string) => {
    if (event.time > range.start) out.push({ event, text });
  };
  if (leaking.has('bpm')) {
    const bpm = want.bpm.value ?? songTempo(song);
    if (bpm !== null) add(bpmEvent(make, early(tapsEnd({ time: 0, bpm }, song.bpm)), bpm), `BPM ${bpm}`);
  }
  if (leaking.has('speed')) add(speedEvent(make, time, want.speed.value), `Speed ${SPEED_PRESETS[want.speed.value].name}`);
  if (leaking.has('color')) add(colorEvent(make, time, want.color.value), want.color.value === 11 ? 'Color OFF' : `Color ${COLOR_CHIPS[want.color.value].name}`);
  if (leaking.has('master')) add(masterEvent(make, time, want.master.value), `Master ${Math.round(want.master.value)}%`);
  want.mutes.forEach((mute, i) => {
    if (leaking.has(`mute ${i + 1}`)) add(pressEvent(make, time, `mute ${i + 1}`), `Mute ${i + 1} ${mute.value ? 'on' : 'off'}`);
  });
  if (leaking.has('white') || leaking.has('blackout')) {
    const held = want.blackout.value ? 'blackout' : want.white.value ? 'white' : now.blackout.value ? 'blackout' : 'white';
    const on = want[held].value;
    if (now[held].value !== on) add(pressEvent(make, time, held), `${held.toUpperCase()} ${on ? 'on' : 'off'}`);
  }
  return out;
}

// ---- The whole thing ----------------------------------------------------------

export const where = (position: Position) => ('bar' in position ? `bar ${position.bar} beat ${position.beat}` : `${position.sec} s`);

/** Throws an AgentError with everything that is wrong. */
export function compileSection(
  song: ShowItem,
  section: SongSection,
  /** The section after this one, null for the last. */
  nextSection: SongSection | null,
  palette: KohadaShowAsset,
  inputs: readonly AgentItemInput[]
): CompiledSection {
  const timeline = songTimeline(song);
  const before = openCuts(song.events ?? [], timeline.duration);
  const { wanted, originals, problems, warnings, grid } = checkItems(timeline, section, palette, inputs);
  if (problems.length) {
    throw new AgentError(problems[0].error, `${problems.length === 1 ? 'One item' : `${problems.length} items`} cannot be used, see "problems". Nothing was written.`, problems);
  }
  const used = new Set(wanted.map((entry) => entry.original));
  const counts = {
    added: wanted.filter((entry) => !entry.original).length,
    changed: wanted.filter((entry) => entry.original && !entry.same).length,
    removed: originals.filter((original) => !used.has(original)).length,
  };
  const carry = wanted
    .filter((entry) => entry.item === 0)
    .map((entry) => `BPM ${entry.value} at ${where(grid.position(entry.at))} was left out and kept: tempo items stay until you send others.`);
  if (!counts.added && !counts.changed && !counts.removed) return { events: song.events ?? [], ...counts, carry: [], warnings };

  const isIn = inSection(section);
  const make = eventMaker(before);
  const outside = before.filter((ev) => !isIn(ev));
  const instants = wanted.filter((entry) => !entry.held).map((entry) => instantEvent(make, entry));
  const colors = placeColors(before, instants, wanted, section, warnings);
  let events = pressToggles([...outside, ...instants, ...colors], wanted, make, warnings);

  const nothingAfter = section.end >= timeline.duration || !before.some((ev) => ev.time >= section.end);
  const next = nextSection ? `"${clip(nextSection.name, 60)}"` : 'the part after the last section';
  if (nothingAfter) {
    if (nextSection && changedOutside(before, events, section, song).size) {
      const was = lastCue(before, section);
      carry.push(
        `Nothing is placed after this section, so its last look and values now run on from ${next} to the end of the song.${was ? ` Until now ${was.cueId || was.label} ran on there.` : ''}`
      );
    }
  } else {
    const blocked = leftHanging(before, events, originals, section, song, nextSection);
    if (blocked.length) throw unresolved(blocked);
    for (const { event, text } of restore(events, before, section, changedOutside(before, events, section, song), make, song)) {
      events.push(event);
      carry.push(`${text} at ${where(grid.position(event.time))}, so ${next} is unchanged.`);
    }
  }
  events = foldCuts(settleEdit(before, sortByTime(events)), before).events;

  const leaks = changedOutside(before, openCuts(events, timeline.duration), section, song);
  if (nothingAfter) for (const key of [...leaks]) if (key !== 'events') leaks.delete(key);
  if (leaks.size) {
    const late = [...leaks].filter((key) => key !== 'events').join(', ');
    throw unresolved([
      late === 'bpm'
        ? `The tempo after this section would change. End the section with a bpm item of the tempo it had, at least 4 beats before the end.`
        : `${next} would look different (${late || 'its items'}). Keep the last items of the section as they are, or end held values earlier.`,
    ]);
  }
  // With nothing after the section, only what comes before it is compared.
  const range = nothingAfter ? { start: section.start, end: Infinity } : section;
  if (!same(exportedOutside(song, song.events ?? [], range), exportedOutside(song, events, range))) {
    throw unresolved([
      'The exported MIDI would play a cue or HIT outside the section differently. This happens when a release comes less than a twentieth of a second before a cue with a fade, or when the section starts on another page right after a HIT. Move the release half a beat earlier, or start with a cue on the same page.',
    ]);
  }
  if (wanted.length > 60) warnings.push(`${wanted.length} items in one section is a lot. Is every one of them seen?`);
  return { events, ...counts, carry, warnings };
}

/** The look that is on when the section ends. */
const lastCue = (events: Events, section: Range) => sortShowEvents(events.filter((ev) => ev.type === 'cue' && ev.time < section.end)).pop();

const sortByTime = (events: TimelineEvent[]) => [...events].sort((a, b) => a.time - b.time);

function unresolved(messages: string[]): AgentError {
  const problems: AgentProblem[] = messages.map((message) => ({ error: 'carry_unresolved', message }));
  return new AgentError('carry_unresolved', `This would change the lights after the section. Nothing was written. ${messages.join(' ')}`, problems);
}

/** What goes on past the section and cannot be put back by a press: the look, and holds. */
function leftHanging(
  before: Events,
  after: Events,
  originals: readonly Original[],
  section: SongSection,
  song: ShowItem,
  nextSection: SongSection | null
): string[] {
  const out: string[] = [];
  const next = nextSection ? `"${clip(nextSection.name, 60)}"` : 'the part after the last section';
  const old = songTimeline(song);
  const grid = sectionGrid(old, section);
  const isIn = inSection(section);
  const past = (events: Events) => events.filter((ev) => isIn(ev) && reachesPast(ev, section, song.bpm));
  const kept = past(after).map((ev) => ev.id);
  for (const ev of past(before)) {
    if (kept.includes(ev.id)) continue;
    const item = originals.find((original) => original.event === ev || original.event.id === ev.id)?.item;
    out.push(`${ev.label || ev.type} at ${where(grid.position(ev.time))} goes on into ${next}. Send item ${item?.id ?? ''} back unchanged.`);
  }
  const leaks = changedOutside(before, after, section, song);
  if (leaks.has('cue')) {
    const last = lastCue(before, section);
    const fade = Number.isInteger(last?.fadeOverride) ? ` with fade ${FADE_NAMES[last?.fadeOverride as number]}` : '';
    const keep = !last
      ? 'No cue was on until here, so for now this section cannot have one.'
      : isIn(last)
        ? `Keep ${last.cueId || last.label} at ${where(grid.position(last.time))}${fade} as the last cue.`
        : `Its look (${last.cueId || last.label}) comes from before this section, so for now this section cannot have cues.`;
    // Only a section that starts right here can take over the look, and only sections can be written.
    const instead =
      nextSection && nextSection.start <= section.end
        ? `Or write ${next} (section id ${nextSection.id}) first, with a cue at bar 1 beat 1, and then send this section again.`
        : 'The items after this section are in no section, so you cannot change them. To end on another look, ask the owner to put a section or a cue there.';
    out.push(`${next} does not start with a cue of its own: the look at the end of this section carries on into it. ${keep} ${instead}`);
  }
  if (leaks.has('fade')) out.push(`A fade setting goes on into ${next}. Send the "other" items back unchanged.`);
  return out;
}
