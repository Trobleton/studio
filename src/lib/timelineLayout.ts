// DAW-style MIDI Timeline Layout Engine
// Guarantees ZERO overlapping/stacked event blocks by:
// 1. Grouping mixed-type lanes (like FX & Master, HITs & Accents) into dedicated sub-lanes by event kind.
// 2. Running greedy horizontal interval packing within each sub-lane so close/simultaneous items
//    never cover one another at any zoom level.
// 3. Computing exact dynamic track heights so Track Headers and Track Lanes stay pixel-aligned.

import type { TimelineEvent } from '../types/kohada';
import type { TransitionInfo } from './transitionMath';
import { COLOR_CHIPS, FADE_PRESETS, SPEED_PRESETS } from './kohadaMidi';
import { spanAt } from './stateSpans';
import type { StateSpan, StateSpans } from './stateSpans';

/** A setting with its own row of bands. WHITE and BLACKOUT exclude each other, so they share one. */
export type BandProp =
  | 'color'
  | 'speed'
  | 'bpm'
  | 'master'
  | 'fade'
  | 'mute0'
  | 'mute1'
  | 'mute2'
  | 'mute3'
  | 'accent';

/** One stretch of a band row: a held value (solid), or released / never set (dashed). */
export interface BandSegment {
  prop: BandProp;
  on: boolean;
  start: number;
  end: number;
  label: string;
  /** Band color. */
  color: string;
  /** 0..1, how high the fill reaches. */
  fill: number;
  source: TimelineEvent | null;
  endedBy: TimelineEvent | null;
  /** The release ring at the start of a dashed stretch: 'repeat' = the same color placed twice. */
  ring: 'plain' | 'repeat' | null;
}

export interface BandRows {
  segments: Map<BandProp, BandSegment[]>;
  /** The segment each event put in place. */
  bySource: Map<string, BandSegment>;
  /** Color OFF events inside a stretch that was already released. They change nothing. */
  restated: Set<string>;
  /** RELEASE ALL events that changed something. */
  effectiveReleases: Set<string>;
}

const BAND_COLORS = { speed: '#6366f1', bpm: '#06b6d4', master: '#10b981', fade: '#8b5cf6', mute: '#f59e0b' };
const SPEED_FILL = [0.34, 0.62, 1];

/** The band row an event belongs to, or null for events that are drawn as blocks. */
export function bandPropOf(ev: TimelineEvent): BandProp | null {
  switch (ev.type) {
    case 'color':
    case 'speed':
    case 'bpm':
    case 'master':
    case 'fade':
      return ev.type;
    case 'mute':
      return `mute${Math.max(0, Math.min(3, Math.floor(Number(ev.muteIndex) || 0)))}` as BandProp;
    case 'accent':
      return ev.accentIndex === 2 ? null : 'accent';
    default:
      return null;
  }
}

/** Turns the state spans into rows of solid and dashed stretches. Does not depend on zoom or track. */
export function buildBandRows(spans: StateSpans): BandRows {
  const rows: BandRows = {
    segments: new Map(),
    bySource: new Map(),
    restated: new Set(),
    effectiveReleases: new Set(),
  };
  const add = (prop: BandProp, list: BandSegment[]) => {
    const out: BandSegment[] = [];
    for (const seg of list) {
      const prev = out[out.length - 1];
      // Two dashed stretches in a row look like one. The later event is the one that can be undone.
      if (prev && !prev.on && !seg.on) {
        prev.end = seg.end;
        prev.endedBy = seg.endedBy;
        prev.source = seg.source ?? prev.source;
      } else {
        out.push({ ...seg });
      }
    }
    for (const seg of out) {
      if (!seg.source) continue;
      if (seg.source.type === 'release') rows.effectiveReleases.add(seg.source.id);
      else if (bandPropOf(seg.source) === prop) rows.bySource.set(seg.source.id, seg);
    }
    rows.segments.set(prop, out);
  };
  const level = <T>(prop: BandProp, list: StateSpan<T>[], look: (value: T) => { label: string; color: string; fill?: number }) =>
    add(
      prop,
      list.map((span) => ({
        prop,
        on: span.kind === 'set',
        start: span.start,
        end: span.end,
        fill: 1,
        ...look(span.value),
        source: span.source,
        endedBy: span.endedBy,
        ring: span.kind === 'released' && span.start > 0 ? 'plain' : null,
      }))
    );

  add(
    'color',
    spans.color.map((span, i) => {
      const on = span.value !== 11;
      const wasOn = i > 0 && spans.color[i - 1].value !== 11;
      for (const view of span.restated ?? []) if (view.source) rows.restated.add(view.source.id);
      const repeat = !!span.repeatedChip;
      return {
        prop: 'color',
        on,
        start: span.start,
        end: span.end,
        label: on ? COLOR_CHIPS[span.value].name : repeat ? 'Off: same color placed twice' : 'Released',
        color: COLOR_CHIPS[span.value].hex,
        fill: 1,
        source: span.source,
        endedBy: span.endedBy,
        ring: on || !wasOn ? null : repeat ? 'repeat' : 'plain',
      };
    })
  );
  level('speed', spans.speed, (v) => ({ label: SPEED_PRESETS[v].name, color: BAND_COLORS.speed, fill: SPEED_FILL[v] }));
  level('bpm', spans.bpm, (v) => ({ label: v === null ? '' : String(v), color: BAND_COLORS.bpm }));
  level('master', spans.master, (v) => ({ label: `${Math.round(v)}%`, color: BAND_COLORS.master, fill: v / 100 }));
  level('fade', spans.fade, (v) => ({ label: FADE_PRESETS[v].name.replace(/ \(.*/, ''), color: BAND_COLORS.fade }));

  const toggle = (prop: BandProp, starts: number[], at: (t: number) => Array<{ span: StateSpan<boolean>; label: string; color: string }>) => {
    const list: BandSegment[] = [];
    starts.forEach((start, i) => {
      const states = at(start);
      const on = states.find((s) => s.span.value);
      const started = states.find((s) => s.span.start === start && s.span.source) ?? states[0];
      const { span } = on ?? started;
      const prev = list[list.length - 1];
      list.push({
        prop,
        on: !!on,
        start,
        end: starts[i + 1] ?? span.end,
        label: on?.label ?? '',
        color: on?.color ?? '',
        fill: 1,
        source: span.source,
        endedBy: on?.span.endedBy ?? null,
        ring: !on && prev?.on ? 'plain' : null,
      });
    });
    add(prop, list);
  };
  spans.mutes.forEach((list, i) => {
    toggle(`mute${i}` as BandProp, list.map((s) => s.start), (t) => [
      { span: spanAt(list, t), label: `Mute ${i + 1}`, color: BAND_COLORS.mute },
    ]);
  });
  const accentStarts = [...new Set([...spans.white, ...spans.blackout].map((s) => s.start))].sort((a, b) => a - b);
  toggle('accent', accentStarts, (t) => [
    { span: spanAt(spans.white, t), label: 'WHITE', color: '#cbd5e1' },
    { span: spanAt(spans.blackout, t), label: 'BLACKOUT', color: '#475569' },
  ]);
  return rows;
}

/**
 * How a state event is drawn. 'band': the value it set. 'off': the ring where it turned the setting
 * off. 'tick': another event of its type at the same moment overrides it. 'flag': RELEASE ALL.
 * 'restated': a Color OFF where the color was already released.
 */
export type ItemShape = 'band' | 'off' | 'tick' | 'flag' | 'restated';

/** Something drawn behind the items of a lane that stands for no event on that lane. */
export interface LaneBackdrop {
  key: string;
  segment: BandSegment;
  left: number;
  width: number;
  top: number;
  height: number;
  /** A color set on another track, shown faintly. */
  ghost?: boolean;
}

export interface LaneLayoutItem {
  ev: TimelineEvent;
  left: number;
  width: number;
  subRow: number;
  top: number;
  height: number;
  groupLabel: string;
  isContinuousCue?: boolean;
  shape?: ItemShape;
  segment?: BandSegment;
  /** Extra clickable pixels left of a thin item, so it can be hit. */
  hitLeft?: number;
  /** Flag only: no room for its text. */
  iconOnly?: boolean;
}

export interface LaneSubRow {
  index: number;
  label: string;
  top: number;
  height: number;
}

export interface LaneLayoutResult {
  items: LaneLayoutItem[];
  subRows: LaneSubRow[];
  backdrops: LaneBackdrop[];
  totalHeight: number;
}

// Row order inside a lane. Rows without a label need none: the track title says what they are.
const SUB_GROUP_ORDER: Record<string, { order: number; label: string }> = {
  color: { order: 0, label: 'COLOR' },
  default: { order: 1, label: '' },
  hit: { order: 2, label: 'HIT' },
  accent_strobe: { order: 3, label: 'STROBE' },
  accent: { order: 4, label: 'BO / WHT' },
  fade: { order: 5, label: 'FADE' },
  speed: { order: 6, label: 'SPEED' },
  bpm: { order: 7, label: 'BPM' },
  master: { order: 8, label: 'MASTER' },
  mute0: { order: 9, label: 'MUTE 1' },
  mute1: { order: 10, label: 'MUTE 2' },
  mute2: { order: 11, label: 'MUTE 3' },
  mute3: { order: 12, label: 'MUTE 4' },
  release: { order: 13, label: 'RELEASE' },
};

function getSubGroupKey(ev: TimelineEvent, laneId: string): string {
  if (ev.type === 'release') return 'release';
  const prop = bandPropOf(ev);
  if (prop) return prop;
  if (laneId === 'hits') {
    if (ev.type === 'hit') return 'hit';
    if (ev.type === 'accent') return 'accent_strobe';
  }
  return 'default';
}

/** The track that also shows where a setting is released or never set. */
const HOME_LANE: Record<string, string> = { color: 'colors', accent: 'hits' };

export function homeLaneOf(prop: BandProp, events: TimelineEvent[], laneIds: string[], laneOf: (ev: TimelineEvent) => string) {
  const usual = HOME_LANE[prop] ?? 'fx';
  if (prop === 'color' && laneIds.includes(usual)) return usual;
  const used = new Set(events.filter((ev) => bandPropOf(ev) === prop).map(laneOf));
  return used.has(usual) ? usual : laneIds.find((id) => used.has(id)) ?? usual;
}

const MIN_BAND_PX = 3;
const MIN_HIT_PX = 12;
const FLAG_PX = 94;
const FLAG_ICON_PX = 22;

/**
 * Returns the visual pixel width of an event block in DAW MIDI style:
 * - Cues: transition ramp / sequence / duration width scaling with pxPerSec
 * - Holdable HITs / STROBE: true duration width scaling with pxPerSec
 * - Instant triggers (Fade, Speed, Master, Color, BPM, Mute, Release, Toggles):
 *   scales proportionally with pxPerSec (and trims cleanly before the next event in the same sub-lane)
 */
export function getEventVisualWidth(
  ev: TimelineEvent,
  pxPerSec: number,
  cueTransitions: Map<string, TransitionInfo> | null | undefined,
  nextSameGroupTime: number | null = null
): number {
  if (ev.type === 'cue') {
    const tr = cueTransitions?.get(ev.id);
    const trPx = tr ? tr.transitionSec * pxPerSec : 0;
    // For One-Shot multi-step sequences, show the actual active motion span (capped cleanly before the next cue)
    let seqPx = 0;
    if (tr && tr.playMode === 'oneshot' && tr.sequenceSec > 0) {
      const availSec =
        nextSameGroupTime != null && nextSameGroupTime > ev.time + 0.3
          ? Math.min(tr.sequenceSec, nextSameGroupTime - ev.time - 0.05)
          : tr.sequenceSec;
      seqPx = availSec * pxPerSec;
    }
    const basePx = Math.max(44, (ev.duration || 1.5) * pxPerSec);
    return Math.max(basePx, trPx, seqPx);
  }
  if (ev.type === 'hit' || (ev.type === 'accent' && ev.accentIndex === 2)) {
    return Math.max(24, (ev.duration || 1.0) * pxPerSec);
  }
  // Instant trigger events (fade, speed, master, bpm, color, mute, release, white/blackout toggles)
  // Scale proportionally with zoom (pxPerSec) so zooming in/out always affects FX & Color clips cleanly.
  const baseDurSec = Math.max(ev.duration || 1.6, 1.6);
  let width = Math.max(28, baseDurSec * pxPerSec);
  if (nextSameGroupTime != null && nextSameGroupTime > ev.time) {
    const availPx = (nextSameGroupTime - ev.time) * pxPerSec - 3;
    if (availPx >= 24) {
      width = Math.min(width, availPx);
    }
  }
  return width;
}

export function isInstantTriggerEvent(ev: TimelineEvent): boolean {
  if (ev.type === 'cue' || ev.type === 'hit') return false;
  if (ev.type === 'accent' && ev.accentIndex === 2) return false; // STROBE is holdable
  return true;
}

export interface LaneLayoutOptions {
  pxPerSec: number;
  cueTransitions?: Map<string, TransitionInfo> | null;
  baseTrackHeight?: number;
  songDuration?: number;
  bands: BandRows;
  /** Settings whose released stretches this lane shows. See homeLaneOf. */
  homeProps: ReadonlySet<BandProp>;
  /** The lane an event is drawn on. */
  laneOf: (ev: TimelineEvent) => string;
}

/** One layout item per state event of a band row, placed by the stretch the event put in place. */
function layoutBandEvents(events: TimelineEvent[], options: LaneLayoutOptions) {
  const { pxPerSec, bands, songDuration = 0 } = options;
  const out: Array<Omit<LaneLayoutItem, 'subRow' | 'top' | 'height' | 'groupLabel'>> = [];
  let prevThin: number | null = null;
  for (const ev of [...events].sort((a, b) => a.time - b.time)) {
    const left = ev.time * pxPerSec;
    const segment = bands.bySource.get(ev.id);
    if (segment?.on) {
      const width = Math.max(MIN_BAND_PX, (segment.end - segment.start) * pxPerSec - 1);
      let hitLeft = 0;
      if (width < MIN_HIT_PX) {
        // Reach back over what comes before, but leave a thin neighbour its half.
        hitLeft = MIN_HIT_PX - width;
        if (prevThin !== null) hitLeft = Math.min(hitLeft, Math.max(0, (left - prevThin) / 2));
        prevThin = left;
      } else {
        prevThin = null;
      }
      out.push({ ev, left, width, shape: 'band', segment, hitLeft });
    } else if (segment) {
      out.push({ ev, left, width: MIN_HIT_PX + 2, shape: 'off', segment });
    } else if (songDuration > 0 && ev.time >= songDuration) {
      // Never plays, so it holds nothing: an ordinary block that can still be selected and moved.
      out.push({ ev, left, width: 28 });
    } else if (bands.restated.has(ev.id)) {
      out.push({ ev, left, width: MIN_HIT_PX, shape: 'restated' });
    } else {
      out.push({ ev, left, width: 6, shape: 'tick' });
    }
  }
  return out;
}

function layoutFlags(events: TimelineEvent[], pxPerSec: number) {
  const sorted = [...events].sort((a, b) => a.time - b.time);
  return sorted.map((ev, i) => {
    const left = ev.time * pxPerSec;
    const room = i + 1 < sorted.length ? sorted[i + 1].time * pxPerSec - left : Infinity;
    const iconOnly = room < FLAG_PX + 4;
    return { ev, left, width: iconOnly ? FLAG_ICON_PX : FLAG_PX, shape: 'flag' as const, iconOnly };
  });
}

/**
 * Computes the rows and event placement of one lane. State events (color, speed, BPM, master, fade,
 * mutes, WHITE / BLACKOUT) are placed by the stretch they hold, one row per setting; RELEASE ALL is
 * a flag; everything else is a block, packed so that blocks never cover each other.
 */
export function computeLaneLayout(
  laneId: string,
  laneEvents: TimelineEvent[] | null | undefined,
  options: LaneLayoutOptions
): LaneLayoutResult {
  const { pxPerSec, cueTransitions, baseTrackHeight = 68, songDuration = 0, bands, homeProps, laneOf } = options;
  const isCueLane = laneId === 'cues';
  const padY = 5;
  const rowGap = 4;
  const compactRowH = 28;
  const minSubRowH = isCueLane ? 48 : 26;

  const groups = new Map<string, TimelineEvent[]>();
  if (homeProps.has('color') && laneId === 'colors') groups.set('color', []);
  for (const ev of laneEvents || []) {
    const key = getSubGroupKey(ev, laneId);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(ev);
  }
  const order = (key: string) => (isCueLane && key === 'default' ? -1 : SUB_GROUP_ORDER[key]?.order ?? 99);
  const sortedGroups = [...groups.entries()].sort((a, b) => order(a[0]) - order(b[0]));

  if (sortedGroups.length === 0) {
    return {
      items: [],
      subRows: [],
      backdrops: [],
      totalHeight: Math.max(baseTrackHeight, minSubRowH + padY * 2),
    };
  }

  type Placed = Omit<LaneLayoutItem, 'top' | 'height'>;
  const placed: Placed[] = [];
  const rows: Array<{ label: string; prop?: BandProp }> = [];

  for (const [key, events] of sortedGroups) {
    const label = SUB_GROUP_ORDER[key]?.label || '';
    const base = rows.length;
    const prop = key !== 'default' && key !== 'hit' && key !== 'accent_strobe' && key !== 'release' ? (key as BandProp) : undefined;

    if (prop || key === 'release') {
      const items = prop ? layoutBandEvents(events, options) : layoutFlags(events, pxPerSec);
      for (const item of items) placed.push({ ...item, subRow: base, groupLabel: label });
      rows.push({ label, prop });
      continue;
    }

    const sorted = [...events].sort((a, b) => a.time - b.time);
    if (isCueLane) {
      // Main Cues are mutually exclusive (one look at a time): ONE continuous row, each cue
      // stretching to the next cue or the end of the song, like clips in a video editor.
      const endTrackPx = Math.max(0, songDuration * pxPerSec);
      sorted.forEach((ev, i) => {
        const nextEv = sorted[i + 1];
        const left = ev.time * pxPerSec;
        let width;
        if (nextEv) {
          width = Math.max(14, nextEv.time * pxPerSec - left - 2);
        } else {
          const toSongEnd = endTrackPx > left + 40 ? endTrackPx - left : 0;
          width = Math.max(getEventVisualWidth(ev, pxPerSec, cueTransitions, null), toSongEnd);
        }
        placed.push({ ev, left, width, subRow: base, groupLabel: '', isContinuousCue: true });
      });
      rows.push({ label: '' });
      continue;
    }

    const rowEnds: number[] = []; // rightmost px of last item placed in each local row
    sorted.forEach((ev, i) => {
      const left = ev.time * pxPerSec;
      const width = getEventVisualWidth(ev, pxPerSec, cueTransitions, sorted[i + 1]?.time ?? null);
      // Greedy first-fit row where this event doesn't overlap horizontally
      let localRow = rowEnds.findIndex((end) => end <= left);
      if (localRow === -1) localRow = rowEnds.length;
      rowEnds[localRow] = left + width + 4; // 4px breathing gap
      placed.push({ ev, left, width, subRow: base + localRow, groupLabel: label });
    });
    rowEnds.forEach((_, r) => rows.push({ label: r === 0 ? label : '' }));
  }

  // One row fills the track; several use a compact height. The look row always keeps its size.
  let top = padY;
  const subRows: LaneSubRow[] = rows.map((row, index) => {
    const isLooks = isCueLane && index === 0 && sortedGroups[0][0] === 'default';
    const height = isLooks || rows.length === 1 ? Math.max(minSubRowH, baseTrackHeight - padY * 2) : compactRowH;
    const label = laneId === 'colors' && row.prop === 'color' ? '' : row.label;
    const out = { index, label, top, height };
    top += height + rowGap;
    return out;
  });
  const totalHeight = Math.max(baseTrackHeight, top - rowGap + padY);

  // Dashed stretches, and (on a setting's own lane) what other tracks set.
  const backdrops: LaneBackdrop[] = [];
  rows.forEach((row, index) => {
    if (!row.prop) return;
    const isHome = homeProps.has(row.prop);
    const list = bands.segments.get(row.prop) ?? [];
    const isHere = (seg: BandSegment | undefined) =>
      !!seg?.source && bandPropOf(seg.source) === row.prop && laneOf(seg.source) === laneId;
    list.forEach((segment, i) => {
      if (segment.on ? !isHome || isHere(segment) : !isHome && !isHere(segment) && !isHere(list[i - 1])) return;
      backdrops.push({
        key: `${row.prop}_${i}`,
        segment,
        left: segment.start * pxPerSec,
        width: Math.max(MIN_BAND_PX, (segment.end - segment.start) * pxPerSec - 1),
        top: subRows[index].top,
        height: subRows[index].height,
        ghost: segment.on,
      });
    });
  });

  const items = placed.map((item) => ({
    ...item,
    top: subRows[item.subRow].top,
    height: subRows[item.subRow].height,
  }));

  return { items, subRows, backdrops, totalHeight };
}
