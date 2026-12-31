// Kohada Show Studio — Preflight & Safety Validator
// Catches live-show hazards before going on stage in VRChat / Kohada LX:
// - Unclosed toggle accents (BLACKOUT, WHITE, Group Mutes)
// - Missing SNAP/FAST pre-roll before high-impact Breakdown / Chorus / Drop cues
// - Overlapping cue collisions (<150ms apart)
// - Events past audio duration
// - Missing clean RELEASE ALL at 0:00 (for safe setlist transitions)

import { getSectionTypeMeta } from './audioAnalyzer';
import { computeCueTransitions } from './transitionMath';
import type { KohadaShowAsset, ShowData, TimelineEvent } from '../types/kohada';

export interface PreflightIssue {
  id: string;
  severity: 'error' | 'warning' | 'info';
  time: number;
  title: string;
  detail: string;
  fixable: boolean;
  fixKind?: 'close-toggle' | 'insert-snap' | 'clamp-oob' | 'add-start-release';
  payload?: Record<string, unknown>;
}

export interface ValidationResult {
  issues: PreflightIssue[];
  errors: number;
  warnings: number;
  infos: number;
  ok: boolean;
}

/**
 * Validates a show and returns { issues, errors, warnings, infos, ok }.
 * Each issue has: { id, severity: 'error'|'warning'|'info', time, title, detail, fixable, fixKind, payload }
 */
export function validateShow(
  show: Partial<ShowData> | null | undefined,
  kohadaShow: KohadaShowAsset | null | undefined
): ValidationResult {
  const issues: PreflightIssue[] = [];
  if (!show) return { issues, errors: 0, warnings: 0, infos: 0, ok: true };

  const events = [...(show.events || [])].sort((a, b) => a.time - b.time);
  const sections = show.sections || [];
  const duration = Number(show.duration || 0);

  if (events.length === 0) {
    return { issues, errors: 0, warnings: 0, infos: 0, ok: true };
  }

  // 1. Track toggle states (WHITE=0, BLACKOUT=1, Mutes 0..3)
  let whiteOn: TimelineEvent | null = null;
  let blackoutOn: TimelineEvent | null = null;
  const muteOn: Array<TimelineEvent | null> = [null, null, null, null];

  for (const ev of events) {
    if (ev.type === 'release') {
      whiteOn = null;
      blackoutOn = null;
      muteOn.fill(null);
    } else if (ev.type === 'accent') {
      if (ev.accentIndex === 0) {
        whiteOn = whiteOn ? null : ev;
      } else if (ev.accentIndex === 1) {
        blackoutOn = blackoutOn ? null : ev;
      }
    } else if (ev.type === 'mute') {
      const mIdx = ev.muteIndex ?? 0;
      if (mIdx >= 0 && mIdx < 4) {
        muteOn[mIdx] = muteOn[mIdx] ? null : ev;
      }
    }
  }

  if (blackoutOn) {
    issues.push({
      id: `unclosed_bo_${blackoutOn.id}`,
      severity: 'error',
      time: blackoutOn.time,
      title: 'Unclosed BLACKOUT Toggle',
      detail: `BLACKOUT turned ON at ${blackoutOn.time.toFixed(2)}s and is never toggled OFF or released — stage will stay dark!`,
      fixable: true,
      fixKind: 'close-toggle',
      payload: { type: 'accent', accentIndex: 1, afterTime: blackoutOn.time },
    });
  }

  if (whiteOn) {
    issues.push({
      id: `unclosed_white_${whiteOn.id}`,
      severity: 'error',
      time: whiteOn.time,
      title: 'Unclosed WHITE (House) Toggle',
      detail: `WHITE turned ON at ${whiteOn.time.toFixed(2)}s and is never turned OFF or released.`,
      fixable: true,
      fixKind: 'close-toggle',
      payload: { type: 'accent', accentIndex: 0, afterTime: whiteOn.time },
    });
  }

  muteOn.forEach((ev, idx) => {
    if (ev) {
      issues.push({
        id: `unclosed_mute_${idx}_${ev.id}`,
        severity: 'warning',
        time: ev.time,
        title: `Unclosed Mute Grp ${idx + 1}`,
        detail: `Group ${idx + 1} muted at ${ev.time.toFixed(2)}s and never unmuted or released.`,
        fixable: true,
        fixKind: 'close-toggle',
        payload: { type: 'mute', muteIndex: idx, afterTime: ev.time },
      });
    }
  });

  // 2. Check for sluggish fades on heavy sections (Breakdown, Mega Break, Chorus, Stomp Hits)
  const transitions = computeCueTransitions(events, show.bpm, kohadaShow);
  for (const sec of sections) {
    const meta = getSectionTypeMeta(sec.role || sec.name);
    const isHeavyEntry =
      sec.transition === 'snap' ||
      sec.transition === 'blackout-snap' ||
      ['breakdown', 'mega-breakdown', 'chorus', 'hits'].includes(meta.id);

    if (!isHeavyEntry) continue;

    // Find first cue near section start (±0.35s)
    const entryCue = events.find(
      (ev) => ev.type === 'cue' && Math.abs(ev.time - sec.start) <= 0.35
    );
    if (!entryCue) continue;

    const tr = transitions.get(entryCue.id);
    if (tr && tr.transitionSec > 0.6) {
      issues.push({
        id: `slow_fade_${entryCue.id}`,
        severity: 'warning',
        time: entryCue.time,
        title: `Slow Fade on "${sec.name}" (${tr.transitionSec.toFixed(1)}s)`,
        detail: `Cue "${entryCue.label}" takes ${tr.transitionSec.toFixed(1)}s (${tr.totalBeats} bt) to fade in on a high-impact section. Set this cue's Fade to ⚡ SNAP (0 bt) for instant punch.`,
        fixable: true,
        fixKind: 'insert-snap',
        payload: { cueId: entryCue.id, cueTime: entryCue.time },
      });
    }
  }

  // 3. Cue collisions (<150ms apart on cues)
  const cues = events.filter((e) => e.type === 'cue');
  for (let i = 1; i < cues.length; i++) {
    const prev = cues[i - 1];
    const curr = cues[i];
    if (curr.time - prev.time < 0.15) {
      issues.push({
        id: `collision_${prev.id}_${curr.id}`,
        severity: 'warning',
        time: curr.time,
        title: `Cue Collision (${Math.round((curr.time - prev.time) * 1000)}ms apart)`,
        detail: `"${prev.label}" and "${curr.label}" fire almost simultaneously at ${curr.time.toFixed(2)}s.`,
        fixable: false,
      });
    }
  }

  // 4. Out-of-bounds events past audio duration
  if (duration > 0) {
    const oob = events.filter((e) => e.time > duration + 0.05);
    if (oob.length > 0) {
      issues.push({
        id: 'oob_events',
        severity: 'warning',
        time: oob[0].time,
        title: `${oob.length} Event${oob.length > 1 ? 's' : ''} Past Song End`,
        detail: `Events scheduled after ${duration.toFixed(1)}s will never fire during playback.`,
        fixable: true,
        fixKind: 'clamp-oob',
        payload: { duration },
      });
    }
  }

  // 5. Clean start check (RELEASE ALL near 0:00)
  const hasStartRelease = events.some((e) => e.type === 'release' && e.time <= 0.25);
  if (!hasStartRelease && events.length >= 4) {
    issues.push({
      id: 'missing_start_release',
      severity: 'info',
      time: 0,
      title: 'No Clean-Slate RELEASE at 0:00',
      detail: 'Adding a RELEASE ALL at 0:00 prevents stuck colors or mutes carrying over from the previous song in a setlist.',
      fixable: true,
      fixKind: 'add-start-release',
    });
  }

  issues.sort((a, b) => {
    const rank: Record<PreflightIssue['severity'], number> = { error: 0, warning: 1, info: 2 };
    return (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3) || a.time - b.time;
  });

  const errors = issues.filter((i) => i.severity === 'error').length;
  const warnings = issues.filter((i) => i.severity === 'warning').length;
  const infos = issues.filter((i) => i.severity === 'info').length;

  return {
    issues,
    errors,
    warnings,
    infos,
    ok: errors === 0 && warnings === 0,
  };
}

/**
 * Applies a single auto-fix for a fixable preflight issue and returns the updated events array.
 */
export function applyPreflightFix(show: Partial<ShowData>, issue: PreflightIssue): TimelineEvent[] {
  const events = [...(show.events || [])];
  const duration = Number(show.duration || 0);
  const now = Date.now();

  if (issue.fixKind === 'close-toggle' && issue.payload) {
    const p = issue.payload as { type: string; accentIndex?: number; muteIndex?: number; afterTime: number };
    const closeTime = Math.min(
      duration > 0 ? Math.max(0.1, duration - 0.15) : p.afterTime + 1.0,
      Number((p.afterTime + 0.5).toFixed(3))
    );
    if (p.type === 'accent') {
      events.push({
        id: `evt_fix_acc_${now}`,
        type: 'accent',
        lane: 'hits',
        accentIndex: p.accentIndex ?? 0,
        label: p.accentIndex === 0 ? 'WHITE (House)' : 'BLACKOUT',
        color: p.accentIndex === 0 ? '#cbd5e1' : '#475569',
        time: closeTime,
        duration: 0.4,
      });
    } else if (p.type === 'mute') {
      const mIdx = p.muteIndex ?? 0;
      events.push({
        id: `evt_fix_mute_${now}`,
        type: 'mute',
        lane: 'fx',
        muteIndex: mIdx,
        label: `Mute Grp ${mIdx + 1}`,
        color: '#f59e0b',
        time: closeTime,
        duration: 0.5,
      });
    }
  } else if (issue.fixKind === 'insert-snap' && issue.payload) {
    const p = issue.payload as { cueId?: string; cueTime?: number };
    for (let i = 0; i < events.length; i++) {
      if (
        (p.cueId && events[i].id === p.cueId) ||
        (!p.cueId && p.cueTime != null && events[i].type === 'cue' && Math.abs(events[i].time - p.cueTime) < 0.05)
      ) {
        events[i] = { ...events[i], fadeOverride: 0 };
        break;
      }
    }
  } else if (issue.fixKind === 'clamp-oob' && issue.payload) {
    const p = issue.payload as { duration: number };
    const maxT = Math.max(0, Number((p.duration - 0.1).toFixed(2)));
    for (let i = 0; i < events.length; i++) {
      if (events[i].time > p.duration) {
        events[i] = { ...events[i], time: maxT };
      }
    }
  } else if (issue.fixKind === 'add-start-release') {
    events.push({
      id: `evt_fix_rel_${now}`,
      type: 'release',
      lane: 'fx',
      label: 'RELEASE ALL',
      color: '#ef4444',
      time: 0,
      duration: 0.7,
    });
  }

  return events.sort((a, b) => a.time - b.time);
}
