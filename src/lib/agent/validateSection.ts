// Turns the items an agent sends for a section into checked values and song times. Everything wrong
// is collected, so the agent can fix it in one go. Unknown names are errors: guessing one would put a
// wrong light in the show.

import type { AgentErrorCode, AgentProblem } from '../../../electron/mcpTypes';
import type { KohadaCue, KohadaHit, KohadaShowAsset, SongSection, TimelineEvent } from '../../types/kohada';
import { COLOR_CHIPS, SPEED_PRESETS } from '../kohadaMidi';
import { MIN_COLOR_SEC } from '../stateSpans';
import type { StateSpan } from '../stateSpans';
import { round, tempoGrid } from './grid';
import type { Grid } from './grid';
import { CUE_PAGES } from './readShow';
import { FADE_NAMES, cueAt, hitAt, inSection, sectionGrid, sectionItems } from './sectionItems';
import type { AgentItem, SongTimeline } from './sectionItems';

/** One item as sent: the fields of read_section. Which ones count depends on `type`. */
export interface AgentItemInput {
  id?: string;
  type: string;
  at: PositionInput;
  until?: PositionInput | string;
  cue?: string;
  fade?: string;
  hit?: string;
  beats?: number;
  sec?: number;
  color?: string;
  speed?: string;
  percent?: number;
  bpm?: number;
  group?: number;
  what?: string;
  [readOnly: string]: unknown;
}

export interface PositionInput {
  bar?: number;
  beat?: number;
  sec?: number;
}

/** A held on-off setting: 'color', 'white', 'blackout', 'mute 1'... */
export type HeldKey = string;

export interface Wanted {
  /** Place in the agent's list, from 1. 0: added here. */
  item: number;
  kind: 'cue' | 'hit' | 'strobe' | 'color' | 'speed' | 'master' | 'bpm' | 'mute' | 'white' | 'blackout' | 'off' | 'release' | 'other';
  /** Song time. */
  at: number;
  /** Song time where a held value is switched off. null: it lasts until something else ends it. */
  until: number | null;
  /** The setting a held value or an `off` is about. */
  held?: HeldKey;
  tile?: KohadaCue | KohadaHit;
  fade?: number;
  /** Seconds a HIT or STROBE is held. */
  hold?: number;
  /** Chip, speed index, percent, BPM or mute index. */
  value?: number;
  original?: Original;
  /** It is exactly what is there now. */
  same: boolean;
}

/** An item of the section as it is now. */
export interface Original {
  item: AgentItem;
  event: TimelineEvent;
  end?: number;
  /** The event that switches it off, when that is folded into the item. */
  endEvent?: TimelineEvent;
}

/** Times this close are one moment: positions are rounded to a thousandth of a beat on the way. */
export const SAME_SEC = 0.002;
/** Kohada LX lets go of a HIT or STROBE after this long. */
const MAX_HOLD_SEC = 4;
const MIN_HOLD_SEC = 0.08;
const MAX_PROBLEMS = 12;

const near = (a: number, b: number) => Math.abs(a - b) <= SAME_SEC;

/**
 * Restoring presses go this long before the section's end, so that even their note-off (30 ticks in
 * the MIDI export) is inside it. Nothing new may start in there.
 */
export const tailSec = (songBpm: number | null | undefined) => Math.max(0.05, 2400 / (480 * Math.max(40, Math.min(300, songBpm || 128))));

/** When the last tap of a BPM item is over. Matches buildMidiFileBytes. */
export function tapsEnd(ev: { time: number; bpm?: number; taps?: number }, songBpm: number | null | undefined): number {
  const bpm = Math.max(40, Math.min(300, Number(ev.bpm) || songBpm || 128));
  const taps = Math.max(3, Math.min(8, Math.round(Number(ev.taps) || 4)));
  return ev.time + ((taps - 1) * 60) / bpm + tailSec(songBpm);
}

export function heldSpans(timeline: SongTimeline, key: HeldKey): StateSpan<unknown>[] {
  if (key === 'color') return timeline.spans.color;
  if (key === 'white' || key === 'blackout') return timeline.spans[key];
  return timeline.spans.mutes[Number(key.slice(5)) - 1];
}

/** The section's items with the events behind them. */
export function originalItems(timeline: SongTimeline, section: SongSection, palette: KohadaShowAsset | null): Original[] {
  const byHandle = new Map([...timeline.handles].map(([event, handle]) => [handle, event]));
  return sectionItems(timeline, section, palette).map((item) => {
    const event = byHandle.get(item.id) as TimelineEvent;
    const out: Original = { item, event };
    if ('until' in item && item.until) {
      const key = item.type === 'mute' ? `mute ${item.group}` : item.type;
      const span = heldSpans(timeline, key).find((s) => s.source === event);
      out.end = span?.end;
      if (typeof item.until === 'object') out.endEvent = span?.endedBy ?? undefined;
    }
    return out;
  });
}

/** Up to three names that look like `text`. */
export function closest(text: string, names: Array<{ id: string; name: string }>): string {
  const plain = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
  const want = plain(text);
  const pairs = (value: string) => new Set(Array.from({ length: Math.max(0, value.length - 1) }, (_, i) => value.slice(i, i + 2)));
  const a = pairs(want);
  const score = (value: string) => {
    const b = pairs(plain(value));
    let both = 0;
    for (const pair of a) if (b.has(pair)) both++;
    return (2 * both) / (a.size + b.size || 1);
  };
  const best = names
    .map((entry) => ({ entry, score: Math.max(score(entry.id), score(entry.name)) }))
    .filter((row) => row.score > 0.3)
    .sort((x, y) => y.score - x.score)
    .slice(0, 3);
  return best.length ? ` Closest: ${best.map(({ entry }) => `${entry.id} (${entry.name})`).join(', ')}.` : ' Call list_cues for the names.';
}

export function findTile<T extends KohadaCue | KohadaHit>(tiles: T[], text: string): T | null {
  const want = text.trim().toLowerCase();
  const byId = tiles.filter((tile) => tile.cueId.toLowerCase() === want);
  if (byId.length) return byId[0];
  const byName = tiles.filter((tile) => tile.name.trim().toLowerCase() === want);
  return byName.length === 1 ? byName[0] : null;
}

export interface CheckedItems {
  wanted: Wanted[];
  originals: Original[];
  problems: AgentProblem[];
  warnings: string[];
  /** Bars and beats with the tempo the section will have. */
  grid: Grid;
}

export function checkItems(
  timeline: SongTimeline,
  section: SongSection,
  palette: KohadaShowAsset,
  inputs: readonly AgentItemInput[]
): CheckedItems {
  const songBpm = timeline.song.bpm;
  const originals = originalItems(timeline, section, palette);
  const byId = new Map(originals.map((original) => [original.item.id, original]));
  const used = new Set<Original>();
  const problems: AgentProblem[] = [];
  const warnings: string[] = [];
  const lastSection = section.end >= timeline.duration - 1e-6;
  const tail = lastSection ? 0 : tailSec(songBpm);

  class Bad extends Error {
    readonly code: AgentErrorCode;
    constructor(code: AgentErrorCode, message: string) {
      super(message);
      this.code = code;
    }
  }
  const bad = (message: string, code: AgentErrorCode = 'bad_item') => new Bad(code, message);

  const outside = timeline.events.filter((ev) => !inSection(section)(ev));
  const tempo: TimelineEvent[] = [];
  let grid = sectionGrid({ ...timeline, events: outside }, section);

  /** `original` pulls the time onto the exact one it had. */
  const toSec = (value: unknown, what: string, original?: number): number => {
    const { bar, beat, sec } = (value ?? {}) as PositionInput;
    let time: number | null;
    if (bar !== undefined) {
      if (!Number.isInteger(bar) || bar < 1) throw bad(`"${what}.bar" must be a whole number from 1.`);
      if (!(Number(beat ?? 1) >= 1 && Number(beat ?? 1) < 5)) throw bad(`"${what}.beat" must be from 1 to 4.999.`);
      time = grid.sec(bar, beat ?? 1);
      if (time === null) throw bad(`The tempo of this song is not known, so "${what}" needs "sec" (song time) instead of bar and beat.`);
    } else if (typeof sec === 'number' && Number.isFinite(sec)) time = sec;
    else throw bad(`"${what}" needs bar and beat, or sec.`);
    if (original !== undefined && near(time, original)) return original;
    if (near(time, section.start)) return section.start;
    return time < section.start ? time : Math.max(section.start, round(time));
  };
  const length = grid.bars === null ? `${round(section.start)} s to ${round(section.end)} s` : `${grid.bars} bars`;

  const read = (input: AgentItemInput, item: number, original: Original | undefined): Wanted => {
    const at = toSec(input.at, 'at', original?.event.time);
    const out: Wanted = { item, kind: input.type as Wanted['kind'], at, until: null, original, same: false };
    const was = original?.item.type === input.type ? original.item : undefined;
    const sameTime = original?.event.time === at;
    if (at < section.start || at >= section.end) {
      throw bad(`"at" is outside the section, which is ${length} long.`);
    }

    const text = (key: 'cue' | 'hit' | 'color' | 'speed' | 'what') => {
      const value = input[key];
      if (typeof value !== 'string' || !value.trim()) throw bad(`A ${input.type} item needs "${key}".`);
      return value.trim();
    };
    const number = (key: 'percent' | 'bpm' | 'group', min: number, max: number) => {
      const value = input[key];
      if (typeof value !== 'number' || !(value >= min && value <= max)) throw bad(`A ${input.type} item needs "${key}" from ${min} to ${max}.`);
      return value;
    };
    const hold = () => {
      const old = was as { beats?: number; sec?: number } | undefined;
      const { beats, sec } = input;
      const unchanged = !!old && ((beats === undefined && sec === undefined) || (old.beats !== undefined ? beats === old.beats : sec === old.sec));
      if (unchanged && sameTime) return { hold: undefined, sameHold: true };
      if (grid.bpm === null && sec === undefined) throw bad(`The tempo is not known: give "sec", how long the ${input.type} is held.`);
      const seconds = sec !== undefined && beats === undefined ? sec : holdOf(at, beats ?? old?.beats ?? 1);
      if (!(seconds > 0)) throw bad(`"beats" must be more than 0.`);
      if (seconds > MAX_HOLD_SEC + SAME_SEC) {
        throw bad(`Held for ${round(seconds, 1)} s. Kohada LX lets go after ${MAX_HOLD_SEC} s${grid.bpm ? `, here ${round(grid.beats(at, at + MAX_HOLD_SEC), 1)} beats` : ''}.`);
      }
      const clamped = Math.max(MIN_HOLD_SEC, Math.min(MAX_HOLD_SEC, seconds));
      if (!lastSection && at + clamped > section.end + SAME_SEC) {
        throw bad(`Held past the end of the section. From here it can be held ${grid.bpm ? `${round(Math.max(0, grid.beats(at, section.end) - 0.005), 2)} beats` : `${round(section.end - at)} s`}.`);
      }
      return { hold: round(lastSection ? clamped : Math.min(clamped, section.end - at)), sameHold: false };
    };
    const holdOf = (from: number, beats: number) => {
      const total = grid.beats(section.start, from) + beats;
      return (grid.sec(Math.floor(total / 4) + 1, (total % 4) + 1) as number) - from;
    };
    /** Reads `until`. Returns whether it is where the original ends. */
    const end = (): boolean => {
      const value = input.until;
      const oldUntil = was && 'until' in was ? was.until : undefined;
      if (value === undefined || typeof value === 'string') {
        // The later part of a cut was left out, so the value ends at the cut.
        if (value === 'cut' && original?.end !== undefined && original.end < section.end) {
          out.until = original.end;
          return oldUntil === 'cut';
        }
        // An item without effect has no "until" to send back.
        return value === undefined && was ? oldUntil === undefined : typeof oldUntil === 'string';
      }
      const until = toSec(value, 'until', original?.end);
      const old = original?.end !== undefined && typeof oldUntil === 'object' && until === original.end;
      if (until <= at) throw bad('"until" must be after "at".');
      if (until > section.end + SAME_SEC && !old) {
        warnings.push(`Item ${item}: "until" is after the section, so it ends with the section.`);
      }
      if (until < section.end - tail - 1e-9 || (old && until < section.end)) out.until = until;
      return old;
    };

    let same = false;
    switch (input.type) {
      case 'cue': {
        const name = text('cue');
        const fade = input.fade === undefined ? undefined : (FADE_NAMES as readonly string[]).indexOf(input.fade.toLowerCase());
        if (fade === -1) throw bad(`No fade "${input.fade}". Fades: ${FADE_NAMES.join(', ')}.`);
        const oldCue = was as Extract<AgentItem, { type: 'cue' }> | undefined;
        const oldFade = original?.event.fadeOverride;
        const sameFade = fade === undefined ? !Number.isInteger(oldFade) : fade === (Number.isInteger(oldFade) ? oldFade : 3);
        if (oldCue && (oldCue.cue === name || oldCue.name === name)) {
          out.tile = cueAt(palette, original?.event.page, original?.event.slot) ?? undefined;
          same = sameFade;
          if (same && sameTime) break;
          if (!out.tile) throw bad(`The venue has no look "${name}" any more. Leave the item as it is, or use another cue.`, 'unknown_cue');
        } else {
          const tiles = palette.pages.flatMap((page) => page.cues).filter((cue) => !cue.empty && cue.name);
          const usable = tiles.filter((cue) => cue.page < CUE_PAGES);
          const tile = findTile(usable, name);
          if (!tile) {
            if (findTile(tiles, name)) throw bad(`"${name}" is on the BAND page, which is for the operator only. Use another cue.`, 'unknown_cue');
            throw bad(`No cue "${name}".${closest(name, usable.map((cue) => ({ id: cue.cueId, name: cue.name })))}`, 'unknown_cue');
          }
          out.tile = tile;
        }
        if (fade !== undefined) out.fade = fade;
        break;
      }
      case 'hit': {
        const name = text('hit');
        const oldHit = was as Extract<AgentItem, { type: 'hit' }> | undefined;
        const { hold: seconds, sameHold } = hold();
        out.hold = seconds;
        if (oldHit && (oldHit.hit === name || oldHit.name === name)) {
          same = sameHold;
          out.tile = hitAt(palette, original?.event.page, original?.event.hitIndex) ?? undefined;
          if (!out.tile && !(same && sameTime)) throw bad(`The venue has no HIT "${name}" any more.`, 'unknown_hit');
        } else {
          const usable = palette.pages.filter((page) => page.index < CUE_PAGES).flatMap((page) => page.hits).filter((hit) => !hit.empty && hit.name);
          const tile = findTile(usable, name);
          if (!tile) throw bad(`No HIT "${name}".${closest(name, usable.map((hit) => ({ id: hit.cueId, name: hit.name })))}`, 'unknown_hit');
          out.tile = tile;
          out.hold ??= original?.event.duration;
        }
        break;
      }
      case 'strobe': {
        const { hold: seconds, sameHold } = hold();
        out.hold = seconds;
        same = sameHold;
        break;
      }
      case 'color': {
        const name = text('color');
        const chip = COLOR_CHIPS.findIndex((entry) => entry.index < 11 && entry.name.toLowerCase() === name.toLowerCase());
        if (chip < 0) {
          throw bad(`No color "${name}". Colors: ${COLOR_CHIPS.slice(0, 11).map((entry) => entry.name).join(', ')}. To end a color, use "until", or {"type":"off","what":"color"}.`);
        }
        out.held = 'color';
        out.value = chip;
        same = end() && (was as { color?: string } | undefined)?.color === COLOR_CHIPS[chip].name;
        break;
      }
      case 'speed': {
        const name = text('speed');
        const index = SPEED_PRESETS.findIndex((entry) => entry.name === name || parseFloat(entry.name) === Number(name.replace(/x$/i, '')));
        if (index < 0) throw bad(`No speed "${name}". Speeds: ${SPEED_PRESETS.map((entry) => entry.name).join(', ')}.`);
        out.value = index;
        same = (was as { speed?: string } | undefined)?.speed === SPEED_PRESETS[index].name;
        break;
      }
      case 'master':
        out.value = number('percent', 0, 100);
        same = (was as { percent?: number } | undefined)?.percent === out.value;
        break;
      case 'bpm': {
        out.value = round(number('bpm', 40, 300), 1);
        same = (was as { bpm?: number } | undefined)?.bpm === out.value;
        const taps = tapsEnd({ time: at, bpm: out.value }, songBpm);
        if (!lastSection && taps > section.end && !(same && sameTime)) {
          throw bad(`A BPM item is tapped in over 3 beats, which must fit before the section ends. Put it at least ${round(taps - section.end, 2)} s earlier.`);
        }
        break;
      }
      case 'mute': {
        const group = number('group', 1, 4);
        if (!Number.isInteger(group)) throw bad('"group" must be 1, 2, 3 or 4.');
        out.value = group - 1;
        out.held = `mute ${group}`;
        same = end() && (was as { group?: number } | undefined)?.group === group;
        break;
      }
      case 'white':
      case 'blackout':
        out.held = input.type;
        same = end() && !!was;
        break;
      case 'off': {
        const what = text('what').toLowerCase();
        if (!/^(color|white|blackout|mute [1-4])$/.test(what)) throw bad('"what" must be color, white, blackout, or mute 1 to mute 4.');
        out.held = what;
        same = (was as { what?: string } | undefined)?.what === what;
        break;
      }
      case 'release':
        same = !!was;
        break;
      case 'other':
        if (!was || !sameTime) throw bad('An "other" item can only be sent back unchanged, or left out.');
        same = true;
        break;
      default:
        throw bad(`No item type "${String(input.type).slice(0, 40)}". Types: cue, hit, strobe, color, speed, master, bpm, mute, white, blackout, off, release.`);
    }
    out.same = same && sameTime;
    if (!out.same && at > section.end - tail) {
      throw bad(`Too close to the end of the section. The last ${Math.ceil(tail * 1000)} ms are kept free.`);
    }
    return out;
  };

  const results: Array<Wanted | undefined> = inputs.map(() => undefined);
  const readOne = (input: AgentItemInput, i: number) => {
    let original = input.id === undefined ? undefined : byId.get(input.id);
    if (original && used.has(original)) original = undefined;
    const saved = warnings.length;
    try {
      let wanted = read(input, i + 1, original);
      if (!original) {
        // Sent without its id, but it is one that is here already.
        for (const candidate of originals) {
          if (used.has(candidate) || candidate.item.type !== input.type || !near(candidate.event.time, wanted.at)) continue;
          warnings.length = saved;
          const again = read(input, i + 1, candidate);
          if (!again.same) continue;
          wanted = again;
          original = candidate;
          break;
        }
      }
      if (original) used.add(original);
      results[i] = wanted;
    } catch (error) {
      if (!(error instanceof Bad)) throw error;
      if (original) used.add(original);
      problems.push({ item: i + 1, error: error.code, message: error.message });
    }
  };

  // Tempo first: it decides where the bars after it are.
  const isTempo = (input: AgentItemInput) => input.type === 'bpm';
  const place = (input: AgentItemInput) => {
    const { bar = 1, beat = 1, sec } = input.at ?? {};
    return input.at?.bar === undefined && sec !== undefined ? grid.beats(section.start, sec) : (bar - 1) * 4 + beat - 1;
  };
  const kept = inputs.some(isTempo) ? [] : originals.filter((original) => original.item.type === 'bpm');
  const setTempo = (event: TimelineEvent) => {
    tempo.push(event);
    grid = tempoGrid([...outside, ...tempo], songBpm, timeline.duration, section);
  };
  for (const original of kept) setTempo(original.event);
  inputs
    .map((input, i) => ({ input, i, at: place(input) }))
    .filter(({ input }) => isTempo(input))
    .sort((a, b) => a.at - b.at)
    .forEach(({ input, i }) => {
      readOne(input, i);
      const wanted = results[i];
      if (wanted) setTempo(wanted.same ? wanted.original!.event : { id: `tempo_${i}`, type: 'bpm', time: wanted.at, bpm: wanted.value });
    });
  inputs.forEach((input, i) => {
    if (!isTempo(input)) readOne(input, i);
  });

  const wanted = results.filter((entry): entry is Wanted => !!entry);
  for (const original of kept) {
    used.add(original);
    wanted.push({ item: 0, kind: 'bpm', at: original.event.time, until: null, value: original.event.bpm, original, same: true });
  }
  problems.push(...overlaps(wanted, section));
  problems.sort((a, b) => (a.item ?? 0) - (b.item ?? 0));
  if (problems.length > MAX_PROBLEMS) problems.length = MAX_PROBLEMS;
  return { wanted, originals, problems, warnings, grid };
}

/** Two items of one kind that want the same moment. What is there already is left alone. */
function overlaps(wanted: readonly Wanted[], section: { end: number }): AgentProblem[] {
  const problems: AgentProblem[] = [];
  const report = (a: Wanted, b: Wanted, message: string) => {
    if (a.same && b.same) return;
    problems.push({ item: Math.max(a.item, b.item), error: 'overlap', message });
  };
  const groups = new Map<string, Wanted[]>();
  for (const entry of wanted) {
    if (entry.kind === 'other' || entry.kind === 'release') continue;
    const key = entry.held ?? (entry.kind === 'hit' ? `hit ${entry.tile?.page}/${entry.tile?.cueId}` : entry.kind);
    groups.set(key, [...(groups.get(key) ?? []), entry]);
  }
  for (const [key, list] of groups) {
    list.sort((a, b) => a.at - b.at || a.item - b.item);
    list.forEach((entry, i) => {
      const next = list[i + 1];
      if (next && near(next.at, entry.at)) {
        if (entry.kind !== 'off' && next.kind !== 'off') report(entry, next, `Items ${entry.item} and ${next.item} both set ${key} at the same moment.`);
        return;
      }
      const end = entry.until ?? (entry.hold === undefined ? null : entry.at + entry.hold);
      if (next && end !== null && end > next.at + SAME_SEC) {
        report(entry, next, `Item ${entry.item} (${key}) is still on when item ${next.item} starts. End it there, or use "until": "next".`);
      }
      const until = Math.min(entry.until ?? section.end, next?.at ?? section.end);
      if (entry.kind === 'color' && !entry.same && until - entry.at < MIN_COLOR_SEC - 1e-9) {
        problems.push({ item: entry.item, error: 'bad_item', message: `A color must last at least ${MIN_COLOR_SEC} s.` });
      }
    });
  }
  return problems;
}
