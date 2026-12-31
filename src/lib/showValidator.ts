// Kohada Show Studio — Preflight & Safety Validator
// Catches live-show hazards before going on stage in VRChat / Kohada LX:
// - Unclosed toggle accents (BLACKOUT, WHITE, Group Mutes)
// - Missing SNAP/FAST pre-roll before high-impact Breakdown / Chorus / Drop cues
// - Overlapping cue collisions (<150ms apart)
// - The same color placed twice in a row (the second press turns it off)
// - Events past audio duration
// - Missing clean RELEASE ALL at 0:00 (for safe setlist transitions)

import { getSectionTypeMeta } from './audioAnalyzer';
import { COLOR_CHIPS } from './kohadaMidi';
import { colorChipOf, resolveActiveState } from './playbackState';
import { buildStateSpans, settleEdit } from './stateSpans';
import { computeCueTransitions } from './transitionMath';
import type { KohadaShowAsset, ShowData, TimelineEvent } from '../types/kohada';

export interface PreflightIssue {
  id: string;
  severity: 'error' | 'warning' | 'info';
  time: number;
  title: string;
  detail: string;
  fixable: boolean;
  fixKind?: 'close-toggle' | 'insert-snap' | 'clamp-oob' | 'add-start-release' | 'remove-repeated-color';
  /** The fix changes how the show looks, so it is left out of Auto-Fix All. */
  fixAlone?: boolean;
  payload?: Record<string, unknown>;
}

export interface ValidationResult {
  issues: PreflightIssue[];
  errors: number;
  warnings: number;
  infos: number;
  ok: boolean;
}

/** Events this far past the song end are still counted as inside it. */
const PAST_END_SEC = 0.05;

/** A WHITE, BLACKOUT or group mute that is still on when the song ends. */
export interface LeftOn {
  control: 'white' | 'blackout' | 'mute';
  /** 0..3 for a mute, else 0. */
  muteIndex: number;
  /** The press that switched it on. A later blade cut of the same stretch is not a press. */
  source: TimelineEvent;
}

/**
 * What the lights are left with at the song end, by the rules playback sends by: cues and HITs clear
 * WHITE and BLACKOUT, the two replace each other, and a press past the end never fires.
 * Preflight and check_song both ask this, so they cannot disagree.
 */
export function leftOnAtEnd(events: readonly TimelineEvent[], duration: number): LeftOn[] {
  const end = duration > 0 ? duration + PAST_END_SEC : events.reduce((last, ev) => Math.max(last, ev.time || 0), 0) + 1;
  const spans = buildStateSpans(events, { duration: end });
  const controls: Array<[LeftOn['control'], number, typeof spans.white]> = [
    ['blackout', 0, spans.blackout],
    ['white', 0, spans.white],
    ...spans.mutes.map((list, i): [LeftOn['control'], number, typeof spans.white] => ['mute', i, list]),
  ];
  return controls.flatMap(([control, muteIndex, list]) => {
    let i = list.length - 1;
    if (!list[i].value) return [];
    while (i > 0 && list[i].source?.cut) i--;
    const source = list[i].source;
    return source ? [{ control, muteIndex, source }] : [];
  });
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

  // 1. WHITE, BLACKOUT and group mutes left on at the end of the song
  for (const { control, muteIndex, source } of leftOnAtEnd(events, duration)) {
    const at = source.time;
    if (control === 'blackout') {
      issues.push({
        id: `unclosed_bo_${source.id}`,
        severity: 'error',
        time: at,
        title: 'Unclosed BLACKOUT Toggle',
        detail: `BLACKOUT turned ON at ${at.toFixed(2)}s and nothing switches it off before the song ends — stage will stay dark!`,
        fixable: true,
        fixKind: 'close-toggle',
        payload: { type: 'accent', accentIndex: 1, afterTime: at },
      });
    } else if (control === 'white') {
      issues.push({
        id: `unclosed_white_${source.id}`,
        severity: 'error',
        time: at,
        title: 'Unclosed WHITE (House) Toggle',
        detail: `WHITE turned ON at ${at.toFixed(2)}s and nothing switches it off before the song ends.`,
        fixable: true,
        fixKind: 'close-toggle',
        payload: { type: 'accent', accentIndex: 0, afterTime: at },
      });
    } else {
      issues.push({
        id: `unclosed_mute_${muteIndex}_${source.id}`,
        severity: 'warning',
        time: at,
        title: `Unclosed Mute Grp ${muteIndex + 1}`,
        detail: `Group ${muteIndex + 1} muted at ${at.toFixed(2)}s and never unmuted or released.`,
        fixable: true,
        fixKind: 'close-toggle',
        payload: { type: 'mute', muteIndex, afterTime: at },
      });
    }
  }

  // 2. Check for sluggish fades on heavy sections (Breakdown, Mega Break, Chorus, Stomp Hits)
  const transitions = computeCueTransitions(events, show.bpm, kohadaShow);
  for (const sec of sections) {
    const meta = getSectionTypeMeta(sec.role || sec.name);
    const isHeavyEntry =
      sec.transition === 'snap' ||
      sec.transition === 'blackout-snap' ||
      ['breakdown', 'mega-breakdown', 'chorus', 'hits'].includes(meta.id);

    if (!isHeavyEntry) continue;

    // The look that is up once the section has started (±0.35s): an earlier cue there is already replaced.
    const entryCue = resolveActiveState(events, sec.start + 0.35).cue.source;
    if (!entryCue || entryCue.time < sec.start - 0.35) continue;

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

  // 4. The same color twice: Kohada LX chips toggle, so the second press releases the color
  const span = duration > 0 ? duration : (events[events.length - 1].time || 0) + 1;
  const repeats = buildStateSpans(events, { duration: span }).color.flatMap((s) =>
    [s, ...(s.restated ?? [])].flatMap((v) => (v.repeatedChip && v.source ? [v.source] : []))
  );
  for (const ev of repeats) {
    const name = COLOR_CHIPS[colorChipOf(ev)].name;
    issues.push({
      id: `repeated_color_${ev.id}`,
      severity: 'warning',
      time: ev.time,
      title: `${name} Placed Twice`,
      detail: `${name} is already on at ${ev.time.toFixed(2)}s, and Kohada LX turns a color off when the same one is pressed again. The fix removes this second ${name}, so the color stays on.`,
      fixable: true,
      fixKind: 'remove-repeated-color',
      fixAlone: true,
      payload: { eventId: ev.id },
    });
  }

  // 5. Out-of-bounds events past audio duration
  if (duration > 0) {
    const oob = events.filter((e) => e.time > duration + PAST_END_SEC);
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

  // 6. Clean start check (RELEASE ALL near 0:00)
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
    let closeTime = Math.min(
      duration > 0 ? Math.max(0.1, duration - 0.15) : p.afterTime + 1.0,
      Number((p.afterTime + 0.5).toFixed(3))
    );
    // Pressed this close to the end: the closing press must still come after the one that opened it.
    if (closeTime <= p.afterTime) closeTime = Number((p.afterTime + Math.max(0, duration - p.afterTime) / 2).toFixed(3));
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
  } else if (issue.fixKind === 'remove-repeated-color' && issue.payload) {
    const p = issue.payload as { eventId: string };
    // Later presses of the color count on it being off here: without this they would turn it off.
    const kept = settleEdit(events, events.filter((ev) => ev.id !== p.eventId));
    return [...kept].sort((a, b) => a.time - b.time);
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
