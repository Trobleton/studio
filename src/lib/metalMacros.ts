// Metal Lighting Macro Stamps for Kohada Show Studio
// Drag-and-drop (or double-click) multi-event patterns that expand cleanly
// across Cues, HITs & Accents, Colors, and FX tracks synced to song BPM.

import { COLOR_CHIPS, ROW_META } from './kohadaMidi';
import type { KohadaCue, KohadaHit, KohadaShowAsset, TimelineEvent } from '../types/kohada';

export interface MetalMacroDef {
  id: string;
  name: string;
  sub: string;
  color: string;
  badge: string;
}

export const METAL_MACROS: MetalMacroDef[] = [
  {
    id: 'breakdown-blackout-drop',
    name: 'Breakdown Blackout Drop',
    sub: 'BO pre-cut → SNAP → DROP + HIT',
    color: '#ef4444',
    badge: '4 EVTS',
  },
  {
    id: 'stomp-cascade-4',
    name: 'Chug / Stomp Cascade (4x)',
    sub: '4 beat-synced HIT slams + strobe',
    color: '#f97316',
    badge: '5 EVTS',
  },
  {
    id: 'riser-strobe-build',
    name: 'Riser Strobe Build (2-Bar)',
    sub: 'BUILD cue → escalating STROBE',
    color: '#f59e0b',
    badge: '3 EVTS',
  },
  {
    id: 'whiteout-blinder',
    name: 'White-Out Blinder Flash',
    sub: 'Paired WHITE flash (0.35s) + SNAP',
    color: '#e2e8f0',
    badge: '3 EVTS',
  },
  {
    id: 'halftime-stomp-shift',
    name: 'Half-Time Red Breakdown',
    sub: 'SNAP + 0.5x + Red + DROP + HIT',
    color: '#dc2626',
    badge: '5 EVTS',
  },
  {
    id: 'chorus-lift',
    name: 'Anthemic Chorus Lift',
    sub: 'SNAP + 100% GM + Warm White + DROP',
    color: '#ec4899',
    badge: '5 EVTS',
  },
  {
    id: 'quiet-bridge',
    name: 'Quiet Bridge Breather',
    sub: 'SLOW + 0.5x + 65% GM + Cyan + AMBIENT',
    color: '#14b8a6',
    badge: '5 EVTS',
  },
  {
    id: 'clean-outro',
    name: 'Clean Outro Fade-Out',
    sub: 'SLOW + AMBIENT → GM 0% → RELEASE',
    color: '#64748b',
    badge: '4 EVTS',
  },
];

function pickCue(
  kohadaShow: KohadaShowAsset | null | undefined,
  row: number,
  offset = 0
): Partial<KohadaCue> & { page: number; slot: number; row: number; category: string; name: string; fadeBeats: number } {
  const pool: KohadaCue[] = [];
  for (const p of kohadaShow?.pages || []) {
    if ((p.index ?? 0) >= 4) continue;
    for (const c of p.cues || []) {
      if (!c.empty && (c.page ?? 0) < 4 && c.row === row) pool.push(c);
    }
  }
  if (pool.length) return pool[offset % pool.length];
  const fallback = kohadaShow?.pages?.[0]?.cues?.find((c) => !c.empty);
  return (
    fallback || {
      page: 0,
      slot: row * 8,
      row,
      category: ROW_META[row]?.name || 'DROP',
      name: `${ROW_META[row]?.name || 'DROP'} 1`,
      fadeBeats: 4,
    }
  );
}

function pickHit(
  kohadaShow: KohadaShowAsset | null | undefined,
  offset = 0
): Partial<KohadaHit> & { page: number; index: number; name: string } {
  const pool: KohadaHit[] = [];
  for (const p of kohadaShow?.pages || []) {
    if ((p.index ?? 0) >= 4) continue;
    for (const h of p.hits || []) {
      if (!h.empty && (h.page ?? 0) < 4) pool.push(h);
    }
  }
  if (pool.length) return pool[offset % pool.length];
  return { page: 0, index: offset % 8, name: `HIT ${(offset % 8) + 1}` };
}

/**
 * Expands a macroId at anchorTime into an array of ready-to-insert Kohada events.
 */
export function expandMetalMacro(
  macroId: string,
  anchorTime: number,
  {
    bpm = 140,
    duration = 300,
    kohadaShow = null,
  }: { bpm?: number; duration?: number; kohadaShow?: KohadaShowAsset | null } = {}
): TimelineEvent[] {
  const safeBpm = Math.max(50, Math.min(240, Number(bpm) || 140));
  const beatSec = 60 / safeBpm;
  const maxT = Math.max(10, Number(duration) || 300);
  const clamp = (t: number): number => Math.max(0, Math.min(maxT - 0.05, Number(t.toFixed(3))));
  const now = Date.now();
  const uid = (tag: string): string => `evt_mac_${now}_${tag}_${Math.random().toString(36).slice(2, 5)}`;

  const cueEvt = (
    row: number,
    time: number,
    dur = 2.2,
    offset = 0,
    fadeOverride: number | null = null
  ): TimelineEvent => {
    const c = pickCue(kohadaShow, row, offset);
    const rm = ROW_META[c.row ?? row] || ROW_META[0];
    return {
      id: uid('c'),
      type: 'cue',
      lane: 'cues',
      page: c.page ?? 0,
      slot: c.slot ?? 0,
      category: c.category || rm.name,
      label: c.name,
      color: rm.color,
      fadeBeats: c.fadeBeats ?? 4,
      delaySpread: c.delaySpread ?? 0,
      time: clamp(time),
      duration: dur,
      ...(typeof fadeOverride === 'number' && Number.isInteger(fadeOverride) && fadeOverride !== 3
        ? { fadeOverride }
        : {}),
    };
  };

  const hitEvt = (time: number, dur = 0.7, offset = 0): TimelineEvent => {
    const h = pickHit(kohadaShow, offset);
    return {
      id: uid('h'),
      type: 'hit',
      lane: 'hits',
      page: h.page ?? 0,
      hitIndex: h.index ?? 0,
      label: h.name,
      color: '#06b6d4',
      time: clamp(time),
      duration: Number(dur.toFixed(2)),
    };
  };

  const speedEvt = (speedIndex: number, time: number): TimelineEvent => {
    const names = ['0.5x', '1.0x', '2.0x'];
    return {
      id: uid('sp'),
      type: 'speed',
      lane: 'fx',
      speedIndex,
      label: `Speed ${names[speedIndex] || '1.0x'}`,
      color: '#6366f1',
      time: clamp(time),
      duration: 0.9,
    };
  };

  const masterEvt = (pct: number, time: number): TimelineEvent => ({
    id: uid('gm'),
    type: 'master',
    lane: 'fx',
    masterValue: pct,
    label: `Master ${pct}%`,
    color: '#10b981',
    time: clamp(time),
    duration: 0.9,
  });

  const colorEvt = (colorIndex: number, time: number): TimelineEvent => {
    const chip = COLOR_CHIPS[colorIndex] || COLOR_CHIPS[0];
    return {
      id: uid('col'),
      type: 'color',
      lane: 'colors',
      colorIndex: chip.index,
      label: chip.name,
      color: chip.hex,
      time: clamp(time),
      duration: 1.4,
    };
  };

  const accentEvt = (accentIndex: number, time: number, dur = 0.6): TimelineEvent => {
    const names = ['WHITE (House)', 'BLACKOUT', 'STROBE (Hold)'];
    const colors = ['#cbd5e1', '#475569', '#38bdf8'];
    return {
      id: uid('acc'),
      type: 'accent',
      lane: 'hits',
      accentIndex,
      label: names[accentIndex],
      color: colors[accentIndex],
      time: clamp(time),
      duration: Number(dur.toFixed(2)),
    };
  };

  const t = clamp(anchorTime);

  switch (macroId) {
    case 'breakdown-blackout-drop': {
      const boLead = Math.min(0.42, Math.max(0.24, beatSec * 0.75));
      const boOn = Math.max(0, t - boLead);
      const boOff = Math.max(boOn + 0.12, t - 0.04);
      return [
        accentEvt(1, boOn, 0.2),
        accentEvt(1, boOff, 0.2),
        cueEvt(2, t, 2.5, 2, 0),
        hitEvt(t, 0.85, 0),
      ];
    }
    case 'stomp-cascade-4': {
      const step = Math.max(0.35, beatSec);
      return [
        hitEvt(t, Math.min(0.5, step * 0.65), 0),
        hitEvt(t + step, Math.min(0.5, step * 0.65), 1),
        hitEvt(t + step * 2, Math.min(0.5, step * 0.65), 2),
        hitEvt(t + step * 3, Math.min(0.5, step * 0.65), 3),
        accentEvt(2, t + step * 3.5, Math.min(1.2, beatSec * 2)),
      ];
    }
    case 'riser-strobe-build': {
      const barSec = beatSec * 4;
      const strobeStart = t + barSec;
      const strobeDur = Math.min(1.6, Math.max(0.8, beatSec * 3));
      return [
        cueEvt(1, t, 2.2, 0, 1),
        accentEvt(2, strobeStart, strobeDur),
      ];
    }
    case 'whiteout-blinder': {
      return [
        accentEvt(0, t, 0.35),
        accentEvt(0, t + 0.35, 0.25),
      ];
    }
    case 'halftime-stomp-shift': {
      return [
        speedEvt(0, t),
        colorEvt(0, t), // Red
        cueEvt(2, t, 2.5, 3, 0),
        hitEvt(t, 0.85, 1),
      ];
    }
    case 'chorus-lift': {
      return [
        masterEvt(100, t),
        colorEvt(8, t), // Warm White
        cueEvt(2, t, 2.5, 0, 0),
        hitEvt(t, 0.7, 0),
      ];
    }
    case 'quiet-bridge': {
      return [
        speedEvt(0, t), // 0.5x
        masterEvt(65, t),
        colorEvt(4, t), // Cyan
        cueEvt(0, t, 2.5, 0, 2),
      ];
    }
    case 'clean-outro': {
      return [
        cueEvt(0, t, 2.5, 1, 2),
        masterEvt(0, t + 2.5),
        {
          id: uid('rel'),
          type: 'release',
          lane: 'fx',
          label: 'RELEASE ALL',
          color: '#ef4444',
          time: clamp(t + 3.5),
          duration: 0.7,
        },
      ];
    }
    default:
      return [];
  }
}
