// What is in effect at the playhead: look, color, master, speed and tempo, and from when to when.
// Reads the same spans the timeline draws, so the two cannot disagree. Time, fade and hold readouts
// are written straight to the DOM; React only renders when a value or a "changing now" flag changes.
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ACCENTS, COLOR_CHIPS, FADE_PRESETS, SPEED_PRESETS } from '../lib/kohadaMidi';
import { PLAY_BOUNDARY_SEC, resolveActiveState } from '../lib/playbackState';
import { spanAt } from '../lib/stateSpans';
import type { StateSpan, StateSpans } from '../lib/stateSpans';
import type { TransitionInfo } from '../lib/transitionMath';
import type { SongSection, TimelineEvent } from '../types/kohada';

/** Longest a HIT or STROBE can hold (Kohada LX's own limit). */
const HOLD_WINDOW_SEC = 4;

function formatTime(sec: number): string {
  const tenths = Math.floor(Math.max(0, sec) * 10 + 1e-6);
  const s = Math.floor(tenths / 10);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}.${tenths % 10}`;
}

export interface StateStripProps {
  events: TimelineEvent[];
  spans: StateSpans;
  songBpm?: number | null;
  sections?: SongSection[];
  cueTransitions?: Map<string, TransitionInfo> | null;
  isPlaying: boolean;
  currentTime: number;
  subscribePlayhead?: (fn: (t: number) => void) => () => void;
  /** Select an event and scroll to it. The playhead stays where it is. */
  onShowEvent: (ev: TimelineEvent) => void;
}

interface Moment {
  /** Everything that decides what is rendered. A new key means a new render. */
  key: string;
  time: number;
  cue: StateSpan<StateSpans['cue'][number]['value']>;
  color: StateSpan<number>;
  master: StateSpan<number>;
  speed: StateSpan<number>;
  bpm: StateSpan<number | null>;
  fade: StateSpan<number>;
  white: StateSpan<boolean>;
  blackout: StateSpan<boolean>;
  mutes: StateSpan<boolean>[];
  now: Record<'cue' | 'color' | 'master' | 'speed' | 'bpm', boolean>;
  fading: TransitionInfo | null;
  hit: TimelineEvent | null;
  strobe: TimelineEvent | null;
  hitLeft: number;
  strobeLeft: number;
}

const beforeSpan = <T,>(list: StateSpan<T>[], span: StateSpan<T>) =>
  span.start > 0 ? spanAt(list, span.start - 1e-6) : null;

export default function StateStrip({
  events,
  spans,
  songBpm,
  sections = [],
  cueTransitions,
  isPlaying,
  currentTime,
  subscribePlayhead,
  onShowEvent,
}: StateStripProps) {
  const holds = useMemo(
    () => events.filter((ev) => ev.type === 'hit' || (ev.type === 'accent' && ev.accentIndex === 2)),
    [events]
  );

  const read = useCallback(
    (t: number): Moment => {
      // Play fires events this close to the playhead at once, so they already count.
      const at = t + PLAY_BOUNDARY_SEC;
      const cue = spanAt(spans.cue, at);
      const color = spanAt(spans.color, at);
      const master = spanAt(spans.master, at);
      const speed = spanAt(spans.speed, at);
      const bpm = spanAt(spans.bpm, at);
      const fade = spanAt(spans.fade, at);
      const white = spanAt(spans.white, at);
      const blackout = spanAt(spans.blackout, at);
      const mutes = spans.mutes.map((list) => spanAt(list, at));

      const nowFor = isPlaying ? Math.max(0.6, 60 / (bpm.value || 120)) : PLAY_BOUNDARY_SEC + 1e-6;
      const changing = <T,>(list: StateSpan<T>[], span: StateSpan<T>, same: (a: T, b: T) => boolean) => {
        const prev = beforeSpan(list, span);
        return !!prev && t - span.start <= nowFor && !same(prev.value, span.value);
      };
      const same = (a: unknown, b: unknown) => a === b;
      const now = {
        cue: changing(spans.cue, cue, (a, b) => a?.page === b?.page && a?.slot === b?.slot),
        color: changing(spans.color, color, same),
        master: changing(spans.master, master, same),
        speed: changing(spans.speed, speed, same),
        bpm: changing(spans.bpm, bpm, same),
      };

      const tr = cue.source ? cueTransitions?.get(cue.source.id) : null;
      const fading = tr && tr.transitionSec > 0.05 && t < tr.startTime + tr.transitionSec ? tr : null;

      // HIT and STROBE hold for a moment and have no spans. Only ask when one could be down.
      const held = holds.some((ev) => ev.time <= at && ev.time > at - HOLD_WINDOW_SEC)
        ? resolveActiveState(events, at, { songBpm })
        : null;
      const hit = held?.hit.active ? held.hit.source : null;
      const strobe = held?.strobe.active ? held.strobe.source : null;

      const settings: StateSpan<unknown>[] = [cue, color, master, speed, bpm, fade, white, blackout, ...mutes];
      const key = [
        ...settings.map((s) => `${s.source?.id ?? ''}@${s.start}`),
        ...Object.values(now),
        fading ? 'f' : '',
        hit?.id ?? '',
        strobe?.id ?? '',
      ].join('|');
      return {
        key, time: t, cue, color, master, speed, bpm, fade, white, blackout, mutes, now, fading, hit, strobe,
        hitLeft: held?.hit.value?.remainingSec ?? 0,
        strobeLeft: held?.strobe.value?.remainingSec ?? 0,
      };
    },
    [spans, events, holds, songBpm, cueTransitions, isPlaying]
  );

  const timeRef = useRef<HTMLDivElement | null>(null);
  const fadeTextRef = useRef<HTMLSpanElement | null>(null);
  const fadeBarRef = useRef<HTMLElement | null>(null);
  const hitRef = useRef<HTMLSpanElement | null>(null);
  const strobeRef = useRef<HTMLSpanElement | null>(null);
  const playheadRef = useRef(currentTime);
  const [, rerender] = useState('');

  const write = useCallback((m: Moment) => {
    if (timeRef.current) timeRef.current.textContent = formatTime(m.time);
    if (m.fading) {
      const done = Math.max(0, Math.min(1, (m.time - m.fading.startTime) / m.fading.transitionSec));
      if (fadeBarRef.current) fadeBarRef.current.style.width = `${done * 100}%`;
      if (fadeTextRef.current) {
        const left = Math.max(0, m.fading.startTime + m.fading.transitionSec - m.time);
        fadeTextRef.current.textContent = `fading in, ${left.toFixed(1)}s`;
      }
    }
    if (hitRef.current) hitRef.current.textContent = `${m.hitLeft.toFixed(1)}s`;
    if (strobeRef.current) strobeRef.current.textContent = `${m.strobeLeft.toFixed(1)}s`;
  }, []);

  // While playing the subscription is ahead of the currentTime prop.
  if (!isPlaying) playheadRef.current = currentTime;
  const moment = read(playheadRef.current);
  const shownKey = useRef('');
  useEffect(() => {
    shownKey.current = moment.key;
    write(moment);
  });

  useEffect(() => {
    if (!subscribePlayhead) return undefined;
    return subscribePlayhead((t) => {
      playheadRef.current = t;
      const next = read(t);
      if (next.key !== shownKey.current) rerender(next.key + t);
      else write(next);
    });
  }, [subscribePlayhead, read, write]);

  const { cue, color, master, speed, bpm, fade, white, blackout, mutes, now, fading, hit, strobe } = moment;

  const sectionAt = (t: number) => sections.find((s) => t >= s.start && t < s.end);
  const setIn = (span: StateSpan<unknown>) => {
    if (!span.source) return '';
    const from = sectionAt(span.start);
    return from && from !== sectionAt(playheadRef.current + PLAY_BOUNDARY_SEC) ? `, set in ${from.name}` : '';
  };
  const endText = (span: StateSpan<unknown>) => (span.endedBy ? formatTime(span.end) : 'end');

  const cell = <T,>(opts: {
    id: string;
    label: string;
    span: StateSpan<T>;
    prev: StateSpan<T> | null;
    changing: boolean;
    text: (value: T) => string;
    /** Drawn before the value: a swatch or a level bar. */
    mark?: (value: T) => React.ReactNode;
    fixedMark?: boolean;
    unset?: string;
    children?: React.ReactNode;
    range?: React.ReactNode;
  }) => {
    const { id, label, span, prev, changing, text, mark, fixedMark, unset = 'not set', children, range } = opts;
    const held = span.kind === 'set';
    const when =
      held ? `${formatTime(span.start)} – ${endText(span)}` : span.kind === 'released' ? `released ${formatTime(span.start)}` : unset;
    const spoken = held
      ? `${formatTime(span.start)} to ${endText(span)}`
      : when;
    const name = `${label[0]}${label.slice(1).toLowerCase()}`;
    const full = `${id === 'bpm' ? 'BPM' : name}: ${text(span.value)}, ${spoken}${
      'repeatedChip' in span && span.repeatedChip ? ', same color placed twice' : ''
    }${setIn(span)}`;
    return (
      <button
        type="button"
        className={`state-cell is-${id} ${held ? '' : 'is-off'} ${changing ? 'is-now' : ''}`}
        aria-label={full}
        title={full}
        onClick={() => span.source && onShowEvent(span.source)}
      >
        <span className="state-cell-top">
          <b>{label}</b>
          <span className="state-cell-range">{range ?? (changing ? 'now' : when)}</span>
        </span>
        <span className="state-cell-value">
          {fixedMark && mark?.(span.value)}
          {changing && prev && (
            <span className="state-cell-old">
              {!fixedMark && mark?.(prev.value)}
              <span>{text(prev.value)}</span>→
            </span>
          )}
          {!fixedMark && held && mark?.(span.value)}
          {span.kind === 'released' && !changing && <i className="state-ring" />}
          <span className="state-cell-text">{text(span.value)}</span>
        </span>
        {children}
      </button>
    );
  };

  const swatch = (chip: number) =>
    chip === 11 ? null : <i className="state-swatch" style={{ background: COLOR_CHIPS[chip].hex }} />;
  const muted = mutes.flatMap((m, i) => (m.value ? [i + 1] : []));
  const tag = (key: string, source: TimelineEvent | null, body: React.ReactNode, strong = false) => (
    <button
      key={key}
      type="button"
      className={`state-tag ${strong ? 'is-strong' : ''}`}
      onClick={() => source && onShowEvent(source)}
    >
      {body}
    </button>
  );

  return (
    <div className={`state-strip ${blackout.value ? 'is-dark' : ''}`} role="group" aria-label={isPlaying ? 'Live state' : 'State at the playhead'}>
      <div className="state-cells">
        <div
          className={`state-cell is-time ${isPlaying ? 'is-live' : ''}`}
          title={isPlaying ? undefined : 'The rig is dark while paused. These values apply when you press Play.'}
        >
          <span className="state-cell-top">
            <b>{isPlaying ? '● LIVE' : 'AT PLAYHEAD'}</b>
          </span>
          <div className="state-cell-value" ref={timeRef} />
        </div>
        {cell({
          id: 'look',
          label: 'LOOK',
          span: cue,
          prev: beforeSpan(spans.cue, cue),
          changing: now.cue && !fading,
          text: (v) => (v ? v.label || `Cue ${v.slot + 1}` : 'No look'),
          range: fading ? <span ref={fadeTextRef} /> : undefined,
          children: fading && (
            <span className="state-fade">
              <i ref={fadeBarRef} />
            </span>
          ),
        })}
        {cell({
          id: 'color',
          label: 'COLOR',
          span: color,
          prev: beforeSpan(spans.color, color),
          changing: now.color,
          text: (v) => (v === 11 ? 'Look colors' : COLOR_CHIPS[v].name),
          mark: swatch,
        })}
        {cell({
          id: 'master',
          label: 'MASTER',
          span: master,
          prev: beforeSpan(spans.master, master),
          changing: now.master,
          text: (v) => `${Math.round(v)}%`,
          fixedMark: true,
          mark: (v) => (
            <span className="state-level">
              <i style={{ width: `${v}%` }} />
            </span>
          ),
        })}
        {cell({
          id: 'speed',
          label: 'SPEED',
          span: speed,
          prev: beforeSpan(spans.speed, speed),
          changing: now.speed,
          text: (v) => SPEED_PRESETS[v].name,
        })}
        {cell({
          id: 'bpm',
          label: 'BPM',
          span: bpm,
          prev: beforeSpan(spans.bpm, bpm),
          changing: now.bpm,
          text: (v) => (v === null ? '–' : String(v)),
          unset: 'song BPM',
        })}
      </div>
      <div className="state-tags">
        {blackout.value && tag('bo', blackout.source, 'BLACKOUT', true)}
        {white.value && tag('wh', white.source, 'WHITE')}
        {strobe && tag('st', strobe, <>{ACCENTS[2].name.split(' ')[0]} <span ref={strobeRef} /></>)}
        {hit && tag('hit', hit, <><span className="state-tag-name">HIT {hit.label}</span> <span ref={hitRef} /></>)}
        {muted.length > 0 && tag('mu', mutes[muted[0] - 1].source, `MUTE ${muted.join(' · ')}`)}
        {fade.value !== 3 && tag('fa', fade.source, `FADE ${FADE_PRESETS[fade.value].name.split(' ')[0]}`)}
      </div>
    </div>
  );
}
