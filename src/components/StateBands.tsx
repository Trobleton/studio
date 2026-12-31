// The timeline's state rows: a solid band for as long as a value holds, a ring and a dashed line
// where it was released. Placement comes from computeLaneLayout; this file only draws it.
import React from 'react';
import { RotateCcw } from 'lucide-react';
import type { BandSegment, LaneBackdrop, LaneLayoutItem } from '../lib/timelineLayout';

let measureCtx: CanvasRenderingContext2D | null = null;
const measured = new Map<string, number>();

/** Width in px of `text` in the app font. */
function textWidth(text: string, size: number, weight: number): number {
  const key = `${weight}|${size}|${text}`;
  let width = measured.get(key);
  if (width === undefined) {
    measureCtx ??= document.createElement('canvas').getContext('2d');
    if (!measureCtx) return text.length * size * 0.6;
    measureCtx.font = `${weight} ${size}px ${getComputedStyle(document.body).fontFamily}`;
    width = measureCtx.measureText(text).width;
    measured.set(key, width);
  }
  return width;
}

export function formatBandTime(sec: number): string {
  const tenths = Math.floor(Math.max(0, sec) * 10 + 1e-6);
  const s = Math.floor(tenths / 10);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}.${tenths % 10}`;
}

const LIGHT_TEXT_CHIPS = new Set(['Blue', 'Magenta', 'Purple']);
const RELEASE_RING_PX = 14;
// A label that follows the view costs the browser a layer of its own, so only bands with room to slide it get one.
const STICKY_LABEL_PX = 120;

function describe(seg: BandSegment): string {
  const range = `${formatBandTime(seg.start)} – ${formatBandTime(seg.end)} (${(seg.end - seg.start).toFixed(1)}s)`;
  if (seg.on) return `${seg.label} ${range}`;
  if (seg.prop === 'color') {
    const what = seg.ring === 'repeat' ? 'Off: same color placed twice.' : 'Released';
    return `${what} ${range}. The look shows its own colors.`;
  }
  if (!seg.label) return `Off ${range}`;
  return seg.source ? `Released to ${seg.label} ${range}` : `${seg.label}, not set, ${range}`;
}

function bandLabel(seg: BandSegment, width: number): { name: string; length: string } {
  const none = { name: '', length: '' };
  if (seg.prop !== 'color') return textWidth(seg.label, 10.5, 700) + 12 <= width ? { name: seg.label, length: '' } : none;
  const name = textWidth(seg.label, 11, 700) + 16;
  if (name > width) return none;
  const length = `${(seg.end - seg.start).toFixed(1)}s`;
  return { name: seg.label, length: name + 8 + textWidth(length, 10, 600) <= width ? length : '' };
}

function bandStyle(seg: BandSegment): React.CSSProperties {
  if (seg.prop === 'color') {
    return { background: seg.color, color: LIGHT_TEXT_CHIPS.has(seg.label) ? '#fff' : '#0a0c10' };
  }
  return { '--band': seg.color, '--fill': `${Math.round(seg.fill * 100)}%` } as React.CSSProperties;
}

function BandText({ segment, width }: { segment: BandSegment; width: number }) {
  const { name, length } = bandLabel(segment, width);
  if (!name) return null;
  return (
    <span className={`state-band-label ${width >= STICKY_LABEL_PX ? 'is-sticky' : ''}`}>
      {name}
      {length && <em>{length}</em>}
    </span>
  );
}

/** Same fields, looking inside `segment`: the layout builds new objects each time, mostly with the same content. */
function sameItem(a: object, b: object): boolean {
  const x = a as Record<string, unknown>;
  const y = b as Record<string, unknown>;
  const keys = Object.keys(x);
  return (
    keys.length === Object.keys(y).length &&
    keys.every(
      (k) => Object.is(x[k], y[k]) || (k === 'segment' && !!x[k] && !!y[k] && sameItem(x[k] as object, y[k] as object))
    )
  );
}

interface BandBackdropProps {
  item: LaneBackdrop;
  trackName?: string;
}

/** A dashed stretch, or a color that another track sets. */
export const BandBackdrop = React.memo(
  DrawnBackdrop,
  (a, b) => a.trackName === b.trackName && sameItem(a.item, b.item)
);

function DrawnBackdrop({ item, trackName }: BandBackdropProps) {
  const { segment, left, width, top, height, ghost } = item;
  if (ghost) {
    return (
      <div
        className={`state-band is-ghost ${segment.prop === 'color' ? 'is-color' : ''}`}
        style={{ left, width, top, height, ...bandStyle(segment) }}
        title={`${describe(segment)}, set on ${trackName}`}
      >
        <BandText segment={segment} width={width} />
      </div>
    );
  }
  const showRing = !!segment.ring && width >= RELEASE_RING_PX;
  const room = width - (showRing ? 17 : 0);
  let label = segment.label;
  if (segment.prop === 'color') {
    if (segment.ring === 'repeat') label = textWidth(label, 10.5, 600) + 24 <= room ? label : '';
    else label = width >= 190 ? "Released · look's own colors" : width >= 74 ? 'Released' : '';
  } else if (label && textWidth(label, 10.5, 600) + 20 > room) {
    label = '';
  }
  return (
    <div
      className={`state-dash ${segment.ring === 'repeat' ? 'is-repeat' : ''} ${showRing ? 'has-ring' : ''}`}
      style={{ left, width, top, height }}
      title={describe(segment)}
    >
      {showRing && <i className="state-dash-ring" />}
      {label && <span className={width >= STICKY_LABEL_PX ? 'is-sticky' : ''}>{label}</span>}
    </div>
  );
}

/** The part of a band where dropping a chip swaps its value. Further in, the chip starts there. */
export function swapZonePx(width: number): number {
  return Math.min(48, width * 0.4);
}

export interface BandActions {
  mouseDown: (e: React.MouseEvent, item: LaneLayoutItem) => void;
  click: (e: React.MouseEvent, item: LaneLayoutItem) => void;
  doubleClick: (e: React.MouseEvent, item: LaneLayoutItem) => void;
  dragOver: (e: React.DragEvent<HTMLDivElement>, item: LaneLayoutItem) => void;
  dragLeave: (item: LaneLayoutItem) => void;
  drop: (e: React.DragEvent<HTMLDivElement>, item: LaneLayoutItem) => void;
  startEdge: (e: React.MouseEvent, segment: BandSegment, side: 'start' | 'end') => void;
}

interface BandItemProps {
  item: LaneLayoutItem;
  pxPerSec: number;
  selected: boolean;
  isSwapTarget: boolean;
  canDragEdges: boolean;
  hint: string;
  /** Read when an event fires, so a band that was not redrawn still runs the current handlers. */
  actions: React.RefObject<BandActions>;
}

/**
 * One state event: a band, the ring that ends one, a hidden event's tick, or the RELEASE ALL flag.
 * Memoized because a drag lays the whole timeline out again each frame and changes only a few bands.
 */
export const BandItem = React.memo(DrawnBand, (a, b) => {
  const { item: itemA, ...restA } = a;
  const { item: itemB, ...restB } = b;
  return sameItem(restA, restB) && sameItem(itemA, itemB);
});

function DrawnBand({ item, pxPerSec, selected, isSwapTarget, canDragEdges, hint, actions }: BandItemProps) {
  const { ev, left, width, top, height, shape, segment } = item;
  const sel = selected ? 'selected' : '';
  const events: React.HTMLAttributes<HTMLDivElement> = {
    onMouseDown: (e) => actions.current.mouseDown(e, item),
    onClick: (e) => actions.current.click(e, item),
    onDoubleClick: (e) => actions.current.doubleClick(e, item),
    onDragOver: (e) => actions.current.dragOver(e, item),
    onDragLeave: () => actions.current.dragLeave(item),
    onDrop: (e) => actions.current.drop(e, item),
  };

  if (shape === 'flag') {
    return (
      <div
        className={`release-flag ${item.iconOnly ? 'is-icon' : ''} ${sel}`}
        style={{ left, top: top + (height - 20) / 2 }}
        title={`RELEASE ALL @ ${formatBandTime(ev.time)} · ${hint}`}
        {...events}
      >
        <RotateCcw size={11} strokeWidth={2.4} />
        {!item.iconOnly && 'RELEASE ALL'}
      </div>
    );
  }
  if (shape === 'tick') {
    return (
      <div
        className={`state-tick ${sel}`}
        style={{ left: left - 6, top, height }}
        title={`${ev.label} @ ${formatBandTime(ev.time)} is overridden by another event at the same time`}
        {...events}
      />
    );
  }
  if (shape === 'restated') {
    return selected ? <div className="state-off selected" style={{ left, width, top, height }} /> : null;
  }
  if (!segment) return null;
  if (shape === 'off') {
    // A released color is picked by its whole stretch; a toggle only by its ring.
    const wide = segment.prop === 'color';
    const box = wide
      ? { left: segment.start * pxPerSec, width: Math.max(3, (segment.end - segment.start) * pxPerSec - 1) }
      : { left, width };
    return (
      <div
        className={`state-off ${wide ? 'is-stretch' : ''} ${sel}`}
        style={{ ...box, top, height }}
        title={`${describe(segment)}${wide ? ' Select it and press Delete to let the color before it run on.' : ''}`}
        {...events}
      />
    );
  }

  const thin = width < 12;
  return (
    <div
      className={`state-band ${segment.prop === 'color' ? 'is-color' : ''} ${thin ? 'is-thin' : ''} ${isSwapTarget ? 'swap-target' : ''} ${ev.cut ? 'is-cut' : ''} ${sel}`}
      style={{ left, width, top, height, ...bandStyle(segment) }}
      title={`${describe(segment)}${ev.cut ? ', cut from the part before it' : ''} · ${hint}`}
      data-event-id={ev.id}
      {...events}
    >
      {thin && <span className="state-band-hit" style={{ left: -(item.hitLeft ?? 0) }} />}
      {isSwapTarget && (
        <div className="swap-target-badge" style={{ width: Math.max(swapZonePx(width), Math.min(width, 48)), right: 'auto' }}>
          ⇄ SWAP
        </div>
      )}
      <BandText segment={segment} width={width} />
      {canDragEdges && segment.prop === 'color' && width >= 28 && (
        <div
          className="cue-edge-handle left"
          onMouseDown={(e) => actions.current.startEdge(e, segment, 'start')}
          title="Drag to change where this color starts (hold Alt for free snap)"
        />
      )}
      {canDragEdges && width >= 16 && (
        <div
          className="cue-edge-handle right"
          onMouseDown={(e) => actions.current.startEdge(e, segment, 'end')}
          title={
            segment.prop === 'color'
              ? 'Drag to change where this color ends. What it leaves is released (hold Alt for free snap)'
              : 'Drag to move the next change (hold Alt for free snap)'
          }
        />
      )}
    </div>
  );
}
