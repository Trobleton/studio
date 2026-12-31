// Blade cuts: dividing a held value into parts that can be edited on their own.
//
// A cut sends nothing. Pressing a color chip, a mute or WHITE / BLACKOUT a second time turns it off,
// and a repeated BPM re-taps the tempo, so a cut cannot be an event. It is saved as `cuts` on the
// event that starts the held value, a field playback, the exports and older builds do not read.
//
// The editor works on opened cuts instead: openCuts turns each into an event marked `cut` that
// restates the value, so it can be selected and edited like any other. foldCuts puts the ones that
// still change nothing back into `cuts`. A part whose value was changed is saved as a normal event.
// Events marked `cut` never leave the editor.

import type { SpanCut, TimelineEvent } from '../types/kohada';
import { colorChipOf, createStateReducer } from './playbackState';
import { copyEvents, newColorEventId } from './stateSpans';
import type { CopiedEvent } from './stateSpans';
import { bandPropOf } from './timelineLayout';
import { sortShowEvents } from './transitionMath';

type Reducer = ReturnType<typeof createStateReducer>;
type Events = readonly TimelineEvent[];

/** Neither side of a cut may be shorter than this. */
export const MIN_PART_SEC = 0.1;

const isToggle = (ev: TimelineEvent) => ev.type === 'mute' || ev.type === 'accent';
const indexOf = (ev: TimelineEvent) => Math.floor(Number(ev.type === 'mute' ? ev.muteIndex : ev.accentIndex) || 0);

/** The setting an event with a band row changes. */
function slotOf(state: Reducer, ev: TimelineEvent): { value: unknown; source: TimelineEvent | null } {
  switch (ev.type) {
    case 'mute':
      return state.mutes[Math.max(0, Math.min(3, indexOf(ev)))];
    case 'accent':
      return indexOf(ev) === 1 ? state.blackout : state.white;
    default:
      return state[ev.type as 'color' | 'speed' | 'bpm' | 'master' | 'fade'];
  }
}

/** The value an event asks for, as its setting stores it. */
function valueOf(ev: TimelineEvent): unknown {
  if (isToggle(ev)) return true;
  if (ev.type === 'color') return colorChipOf(ev);
  const state = createStateReducer({});
  state.apply(ev);
  return slotOf(state, ev).value;
}

/** The event holding a setting on, or null when it is released, off or never set. */
function holder(slot: { value: unknown; source: TimelineEvent | null }, ev: TimelineEvent): TimelineEvent | null {
  if (!slot.source || slot.source.type === 'release') return null;
  if (isToggle(ev)) return slot.value === true ? slot.source : null;
  return ev.type === 'color' && slot.value === 11 ? null : slot.source;
}

const cutsOf = (ev: TimelineEvent): SpanCut[] => (Array.isArray(ev.cuts) && bandPropOf(ev) ? ev.cuts : []);

/** `ev` without the editor's marks. */
function plain<T extends TimelineEvent>(ev: T): T {
  const { cut: _cut, cutOf: _cutOf, fromCut: _fromCut, ...rest } = ev;
  return rest as T;
}

/**
 * Turns saved cuts into events the editor can select. Cuts where the value no longer holds (an older
 * build moved something, or the song got shorter) are left out. Without cuts it returns `events`.
 */
export function openCuts(events: Events, duration: number): TimelineEvent[] {
  if (!events.some((ev) => cutsOf(ev).length)) return events as TimelineEvent[];
  const owners = new Map<TimelineEvent, TimelineEvent>();
  const ids = new Set(events.map((ev) => ev.id));
  for (const ev of events) {
    const { cuts: _cuts, ...base } = ev;
    for (const cut of cutsOf(ev)) {
      if (!cut || typeof cut.id !== 'string' || !(cut.time > ev.time && cut.time < duration) || ids.has(cut.id)) continue;
      ids.add(cut.id);
      const part: TimelineEvent = { ...plain(base as TimelineEvent), id: cut.id, time: cut.time, cut: true, cutOf: ev.id };
      if (cut.lane !== undefined) part.lane = cut.lane;
      owners.set(part, ev);
    }
  }
  // At one time the real events go first, so a cut that sits exactly on a change is left out.
  const state = createStateReducer({});
  const parts: TimelineEvent[] = [];
  for (const ev of sortShowEvents([...events, ...owners.keys()])) {
    const owner = owners.get(ev);
    if (!owner) state.apply(ev);
    else if (holder(slotOf(state, ev), ev) === owner) parts.push(ev);
  }
  const whole = events.map((ev) => {
    if (!('cuts' in ev)) return ev;
    const { cuts: _cuts, ...rest } = ev;
    return rest as TimelineEvent;
  });
  return [...whole, ...parts].sort((a, b) => a.time - b.time);
}

export interface FoldedCuts {
  events: TimelineEvent[];
  /** Parts that joined the one before them because both now have the same value: id to the id they joined. */
  joined: Map<string, string>;
}

/**
 * The events to save. `before` is what the editor showed until this edit: it tells which parts just
 * got the same value again.
 */
export function foldCuts(events: Events, before: Events): FoldedCuts {
  const joined = new Map<string, string>();
  const was = new Map(before.map((ev) => [ev.id, ev]));
  const marks = new Map<TimelineEvent, 'cut' | 'fromCut'>();
  for (const ev of events) {
    if (bandPropOf(ev) && (ev.cut || ev.fromCut)) marks.set(ev, ev.cut ? 'cut' : 'fromCut');
  }
  if (!marks.size) return { events: events as TimelineEvent[], joined };

  const present = new Map(events.map((ev) => [ev.id, ev]));
  const changed = (ev: TimelineEvent) => {
    const old = was.get(ev.id);
    return !!old && valueOf(old) !== valueOf(ev);
  };
  const state = createStateReducer({});
  const dropped = new Set<TimelineEvent>();
  const replaced = new Map<TimelineEvent, TimelineEvent>();
  const cuts = new Map<string, SpanCut[]>();
  for (const ev of sortShowEvents([...events])) {
    const mark = marks.get(ev);
    if (!mark) {
      state.apply(ev);
      continue;
    }
    const slot = slotOf(state, ev);
    const source = holder(slot, ev);
    const same = !!source && slot.value === valueOf(ev);
    if (mark === 'cut') {
      dropped.add(ev);
      if (same) {
        const cut: SpanCut = { id: ev.id, time: ev.time };
        if (ev.lane !== source.lane) cut.lane = ev.lane;
        cuts.set(source.id, [...(cuts.get(source.id) ?? []), cut]);
        continue;
      }
      // Turning a color or a toggle on again takes more than this event: stateSpans and setParts do it.
      if (ev.type === 'color' || isToggle(ev)) continue;
      // The value it divided is gone from here: it moved past the cut, or a RELEASE ALL came first.
      const owner = present.get(String(ev.cutOf));
      if (owner && (owner.time >= ev.time || !source)) continue;
      dropped.delete(ev);
    } else if (same && (changed(ev) || changed(source))) {
      dropped.add(ev);
      joined.set(ev.id, source.id);
      continue;
    }
    const own = ev.type === 'color' ? plain(ev) : { ...plain(ev), fromCut: true };
    replaced.set(ev, own);
    state.apply(own);
  }
  return {
    events: events
      .filter((ev) => !dropped.has(ev))
      .map((ev) => {
        const out = replaced.get(ev) ?? ev;
        const list = cuts.get(ev.id);
        return list ? { ...out, cuts: list } : out;
      }),
    joined,
  };
}

/** The marks an event that replaces `ev` in place has to keep. */
export function cutMarks(ev: TimelineEvent): Partial<TimelineEvent> {
  if (ev.cut) return { cut: true, cutOf: ev.cutOf };
  return ev.fromCut ? { fromCut: true } : {};
}

/** Whether both parts of a cut at `time` would be long enough. */
export function canCut(span: { start: number; end: number }, time: number): boolean {
  return time - span.start >= MIN_PART_SEC - 1e-9 && span.end - time >= MIN_PART_SEC - 1e-9;
}

/** Divides the value `source` holds over `span` at `time`. Null when a part would be too short. */
export function cutSpan(
  events: Events,
  source: TimelineEvent,
  span: { start: number; end: number },
  time: number
): { events: TimelineEvent[]; id: string } | null {
  const at = Number(time.toFixed(3));
  if (!canCut(span, at)) return null;
  const part: TimelineEvent = {
    ...plain(source),
    id: newColorEventId(),
    time: at,
    cut: true,
    cutOf: String(source.cutOf ?? source.id),
  };
  return { events: [...events, part].sort((a, b) => a.time - b.time), id: part.id };
}

/** Removes a cut. */
export function removeCut(events: Events, id: string): TimelineEvent[] {
  return events.filter((ev) => !(ev.cut && ev.id === id));
}

/** The parts a mute, WHITE or BLACKOUT is cut into, in time order. Null when it is not cut. */
function togglePartsOf(events: Events, id: string): TimelineEvent[] | null {
  const ev = events.find((item) => item.id === id);
  if (!ev || !isToggle(ev) || !bandPropOf(ev)) return null;
  const rootId = ev.cutOf ?? ev.id;
  const parts = events.filter((item) => item.id === rootId || (item.cut && item.cutOf === rootId));
  return parts.length > 1 ? parts.sort((a, b) => a.time - b.time) : null;
}

export const isTogglePart = (events: Events, id: string) => togglePartsOf(events, id) !== null;

/**
 * Sets the parts of a cut mute, WHITE or BLACKOUT: `want` gives each part its accent or mute index, or
 * null for off. Writes the presses that takes, including the one that turned the last part off.
 */
function setParts(events: Events, parts: TimelineEvent[], want: Array<number | null>): TimelineEvent[] {
  const root = parts[0];
  const last = parts[parts.length - 1];
  const held = indexOf(root);
  const state = createStateReducer({});
  let ending: TimelineEvent | null = null;
  for (const ev of sortShowEvents([...events])) {
    if (ev.cut) continue;
    const on = slotOf(state, root).value === true && ev.time > last.time;
    state.apply(ev);
    if (on && slotOf(state, root).value !== true) {
      if (ev.type === root.type) ending = ev;
      break;
    }
  }
  const press = (ev: TimelineEvent, index: number): TimelineEvent => {
    const base = plain(ev);
    if (index === indexOf(ev)) return base;
    const [label, color] = index === 1 ? ['BLACKOUT', '#475569'] : ['WHITE (House)', '#cbd5e1'];
    return { ...base, accentIndex: index, label, color };
  };
  const written = new Map<TimelineEvent, TimelineEvent | null>();
  let now: number | null = null;
  parts.forEach((part, i) => {
    const next = want[i];
    if (next !== now) written.set(part, press(part, (next ?? now) as number));
    else if (next === null) written.set(part, null);
    else written.set(part, { ...press(part, next), cut: true, cutOf: part.cutOf });
    now = next;
  });
  if (ending && indexOf(ending) === held) written.set(ending, now === null ? null : press(ending, now));
  // The other accent took over here. If the last part is that one already, a press would turn it off.
  else if (ending && now === indexOf(ending)) written.set(ending, { ...ending, cut: true, cutOf: root.id });
  return events.flatMap((ev) => {
    const out = written.get(ev);
    return out === null ? [] : [out ?? ev];
  });
}

/** Turns off the selected parts of cut toggles. Everything else selected is left for deleteEvents. */
export function deleteToggleParts(events: Events, ids: ReadonlySet<string>): { events: TimelineEvent[]; rest: Set<string> } {
  let next = [...events];
  const rest = new Set(ids);
  for (const id of ids) {
    if (!rest.has(id)) continue;
    const parts = togglePartsOf(next, id);
    if (!parts) continue;
    next = setParts(next, parts, parts.map((part) => (ids.has(part.id) ? null : indexOf(part))));
    for (const part of parts) rest.delete(part.id);
  }
  return { events: next, rest };
}

/** Changes a WHITE to BLACKOUT or back, or one part of a cut one. The press that ends it changes too. */
export function setAccentPart(events: Events, id: string, accentIndex: number): TimelineEvent[] {
  const parts = togglePartsOf(events, id) ?? events.filter((ev) => ev.id === id && ev.type === 'accent');
  if (!parts.length) return [...events];
  return setParts(events, parts, parts.map((part) => (part.id === id ? accentIndex : indexOf(part))));
}

/** copyEvents for the opened events: parts copied together are one value again, and no marks are copied. */
export function copyWithoutCuts(events: Events, ids: ReadonlySet<string>, baseTime: number, duration: number): CopiedEvent[] {
  const whole = new Set(
    events.filter((ev) => ids.has(ev.id) && !(ev.cut && ev.type !== 'color' && ids.has(String(ev.cutOf)))).map((ev) => ev.id)
  );
  return copyEvents(events, whole, baseTime, duration).map((ev) => plain(ev));
}
