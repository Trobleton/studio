// DAW-style MIDI Timeline Layout Engine
// Guarantees ZERO overlapping/stacked event blocks by:
// 1. Grouping mixed-type lanes (like FX & Master, HITs & Accents) into dedicated sub-lanes by event kind.
// 2. Running greedy horizontal interval packing within each sub-lane so close/simultaneous items
//    never cover one another at any zoom level.
// 3. Computing exact dynamic track heights so Track Headers and Track Lanes stay pixel-aligned.

import type { TimelineEvent } from '../types/kohada';
import type { TransitionInfo } from './transitionMath';

export interface LaneLayoutItem {
  ev: TimelineEvent;
  left: number;
  width: number;
  subRow: number;
  top: number;
  height: number;
  groupLabel: string;
  isContinuousCue?: boolean;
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
  totalHeight: number;
}

const SUB_GROUP_ORDER: Record<string, { order: number; label: string }> = {
  // HITs & Accents lane
  hit: { order: 0, label: 'HIT' },
  accent_strobe: { order: 1, label: 'STROBE' },
  accent_toggle: { order: 2, label: 'BO / WHT' },
  // FX & Master lane
  fade: { order: 0, label: 'FADE' },
  speed: { order: 1, label: 'SPEED' },
  bpm: { order: 2, label: 'BPM' },
  master: { order: 3, label: 'MASTER' },
  mute: { order: 4, label: 'MUTE' },
  release: { order: 5, label: 'RELEASE' },
};

function getSubGroupKey(ev: TimelineEvent, laneId: string): string {
  if (laneId === 'hits') {
    if (ev.type === 'hit') return 'hit';
    if (ev.type === 'accent') return ev.accentIndex === 2 ? 'accent_strobe' : 'accent_toggle';
  }
  if (laneId === 'fx') {
    if (['fade', 'speed', 'bpm', 'master', 'mute', 'release'].includes(ev.type)) return ev.type;
  }
  return 'default';
}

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

/**
 * Computes DAW sub-row placement for all events in a lane.
 * Returns:
 *   {
 *     items: [{ ev, left, width, subRow, top, height, groupLabel }],
 *     subRows: [{ index, label, top, height }],
 *     totalHeight: number,
 *   }
 */
export function computeLaneLayout(
  laneId: string,
  laneEvents: TimelineEvent[] | null | undefined,
  {
    pxPerSec,
    cueTransitions,
    baseTrackHeight = 68,
    songDuration = 0,
  }: {
    pxPerSec: number;
    cueTransitions?: Map<string, TransitionInfo> | null;
    baseTrackHeight?: number;
    songDuration?: number;
  }
): LaneLayoutResult {
  const isCueLane = laneId === 'cues';
  const padY = 5;
  const rowGap = 4;
  const minSubRowH = isCueLane ? 48 : 26;

  if (!laneEvents || laneEvents.length === 0) {
    return {
      items: [],
      subRows: [],
      totalHeight: Math.max(baseTrackHeight, minSubRowH + padY * 2),
    };
  }

  // Main Cues are mutually exclusive states in Kohada LX (one active look at a time).
  // Lay them out on ONE continuous horizontal row — each cue stretches all the way to the next cue
  // (or end of song) like clips in a video editor, eliminating gaps and confusing multi-row stacking.
  if (isCueLane) {
    const sorted = [...laneEvents].sort((a, b) => a.time - b.time);
    const totalHeight = Math.max(baseTrackHeight, minSubRowH + padY * 2);
    const rowH = totalHeight - padY * 2;
    const endTrackPx = Math.max(0, (songDuration || 0) * pxPerSec);

    const items = sorted.map((ev, i) => {
      const nextEv = i + 1 < sorted.length ? sorted[i + 1] : null;
      const left = ev.time * pxPerSec;
      let width;
      if (nextEv) {
        width = Math.max(14, nextEv.time * pxPerSec - left - 2);
      } else {
        const toSongEnd = endTrackPx > left + 40 ? endTrackPx - left : 0;
        const fallbackW = getEventVisualWidth(ev, pxPerSec, cueTransitions, null);
        width = Math.max(fallbackW, toSongEnd);
      }
      return {
        ev,
        left,
        width,
        subRow: 0,
        top: padY,
        height: rowH,
        groupLabel: '',
        isContinuousCue: true,
      };
    });

    return {
      items,
      subRows: [{ index: 0, label: '', top: padY, height: rowH }],
      totalHeight,
    };
  }

  // Group events by logical sub-lane (e.g., FADE / SPEED / MASTER in FX lane)
  const groups = new Map<string, TimelineEvent[]>();
  for (const ev of laneEvents) {
    const key = getSubGroupKey(ev, laneId);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(ev);
  }

  // Order groups deterministically
  const sortedGroupEntries = [...groups.entries()].sort((a, b) => {
    const oa = SUB_GROUP_ORDER[a[0]]?.order ?? 99;
    const ob = SUB_GROUP_ORDER[b[0]]?.order ?? 99;
    return oa - ob;
  });

  const packedItems: Array<{
    ev: TimelineEvent;
    left: number;
    width: number;
    subRow: number;
    groupLabel: string;
  }> = [];
  const subRowMeta: Array<{ index: number; label: string }> = [];
  let globalRowOffset = 0;

  for (const [groupKey, groupEvents] of sortedGroupEntries) {
    const sorted = [...groupEvents].sort((a, b) => a.time - b.time);
    const rowEnds: number[] = []; // rightmost px of last item placed in each local row
    const groupLabel = SUB_GROUP_ORDER[groupKey]?.label || '';

    for (let i = 0; i < sorted.length; i++) {
      const ev = sorted[i];
      const nextEv = i + 1 < sorted.length ? sorted[i + 1] : null;
      const left = ev.time * pxPerSec;
      const width = getEventVisualWidth(
        ev,
        pxPerSec,
        cueTransitions,
        nextEv ? nextEv.time : null
      );
      const right = left + width + 4; // 4px breathing gap

      // Greedy first-fit row where this event doesn't overlap horizontally
      let localRow = -1;
      for (let r = 0; r < rowEnds.length; r++) {
        if (rowEnds[r] <= left) {
          localRow = r;
          rowEnds[r] = right;
          break;
        }
      }
      if (localRow === -1) {
        localRow = rowEnds.length;
        rowEnds.push(right);
      }

      packedItems.push({
        ev,
        left,
        width,
        subRow: globalRowOffset + localRow,
        groupLabel,
      });
    }

    for (let r = 0; r < rowEnds.length; r++) {
      subRowMeta.push({
        index: globalRowOffset + r,
        label: r === 0 ? groupLabel : '',
      });
    }
    globalRowOffset += rowEnds.length;
  }

  const totalSubRows = Math.max(1, globalRowOffset);

  // Determine sub-row height:
  // If 1 sub-row, fill nicely up to baseTrackHeight; if multiple, use compact DAW MIDI row height
  const compactRowH = isCueLane ? 46 : 28;
  const subRowH =
    totalSubRows === 1
      ? Math.max(minSubRowH, baseTrackHeight - padY * 2)
      : compactRowH;

  const totalHeight = Math.max(
    baseTrackHeight,
    padY * 2 + totalSubRows * subRowH + (totalSubRows - 1) * rowGap
  );

  const subRows = subRowMeta.map((m) => ({
    ...m,
    top: padY + m.index * (subRowH + rowGap),
    height: subRowH,
  }));

  const items = packedItems.map((item) => ({
    ...item,
    top: padY + item.subRow * (subRowH + rowGap),
    height: subRowH,
  }));

  return { items, subRows, totalHeight };
}
