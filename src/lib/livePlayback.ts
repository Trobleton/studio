// Sends a playing song's events to Kohada LX, also while the song is being edited. No UI and no audio:
// the caller reports the playhead on every frame.
//
// An edit never replays what is behind the playhead. Those events count as sent, and only if the
// state they now add up to differs from what the rig was sent, the difference goes out, once.
// HIT and STROBE are momentary: an edit neither starts a passed one nor cuts a running one short.

import type { TimelineEvent } from '../types/kohada';
import type { KohadaMidiEngine } from './kohadaMidi';
import { PLAY_BOUNDARY_SEC, createStateReducer, planPlaybackStart } from './playbackState';
import type { PlaybackState } from './playbackState';
import { sortShowEvents } from './transitionMath';

/** Events are sent this much early, to land on the beat. */
const EARLY_SEC = 0.015;
/** Fades go out before the cue they belong to. */
const FADE_EARLY_SEC = 0.04;
/**
 * Putting up another look takes a few timed steps (pages, fade, tile). It waits until no cue, HIT,
 * accent or release is due for this long, so the steps cannot mix with a live event.
 */
const QUIET_SEC = 0.3;

type Events = readonly TimelineEvent[] | null | undefined;

export interface LivePlayback {
  /** What to send before playback starts. */
  state: PlaybackState;
  /**
   * Sends what is due at `elapsed`. `events` are the song's as they are now; those from `endSec` on
   * are not sent. Returns the last event sent, or null.
   */
  tick(elapsed: number, events: Events, endSec?: number): TimelineEvent | null;
}

export function createLivePlayback(options: {
  events: Events;
  /** The song tempo playback starts with. Changing it while playing takes effect at the next start. */
  songBpm: number | null | undefined;
  startSec: number;
  engine: Pick<KohadaMidiEngine, 'triggerEvent' | 'ensureFade' | 'sendLook'>;
  sendGoAfterTile: () => boolean;
}): LivePlayback {
  const { engine, songBpm } = options;
  let source = options.events;
  let events = sortShowEvents(source as TimelineEvent[]);
  let cursor = 0;
  const sent = new Set<string>();
  const cueFadeSent = new Set<string>();
  // Events up to here have had their turn. `passed` ends just before the start position.
  let reach = options.startSec - PLAY_BOUNDARY_SEC - 1e-9;
  let fadeReach = reach;
  /** What the rig was sent. */
  const rig = createStateReducer({ songBpm });
  let edited = false;
  let lookBusyUntil = -Infinity;

  const { passed, state } = planPlaybackStart(events, options.startSec, { songBpm });
  for (const ev of passed) {
    sent.add(ev.id);
    rig.apply(ev);
  }

  const takeEdit = (nextEvents: Events) => {
    if (nextEvents === source) return;
    source = nextEvents;
    events = sortShowEvents(source as TimelineEvent[]);
    cursor = 0;
    sent.clear();
    // An event moved to after the playhead is ahead again, and is sent when its time comes.
    for (const ev of events) if ((ev.time || 0) <= (ev.type === 'fade' ? fadeReach : reach)) sent.add(ev.id);
    const soon = new Set(events.filter((ev) => ev.time > reach && ev.time <= fadeReach).map((ev) => ev.id));
    for (const id of cueFadeSent) if (!soon.has(id)) cueFadeSent.delete(id);
    edited = true;
  };

  /** Sends the difference between what is due at the playhead and what the rig was sent. */
  const correct = (elapsed: number) => {
    const due = createStateReducer({ songBpm });
    for (const ev of events) if (sent.has(ev.id)) due.apply(ev);

    const put = <T>(on: { value: T; source: TimelineEvent | null }, to: { value: T; source: TimelineEvent | null }, send?: () => void) => {
      if (on.value !== to.value) send?.();
      on.value = to.value;
      on.source = to.source;
    };
    if (due.bpm.value !== null) {
      put(rig.bpm, due.bpm, () => engine.triggerEvent({ type: 'bpm', bpm: due.bpm.value as number }));
    }
    put(rig.master, due.master, () => engine.triggerEvent({ type: 'master', masterValue: due.master.value }));
    put(rig.speed, due.speed, () => engine.triggerEvent({ type: 'speed', speedIndex: due.speed.value }));
    // The chips and mutes are toggles, and this only presses one whose state is wrong.
    put(rig.color, due.color, () => engine.triggerEvent({ type: 'color', colorIndex: due.color.value }));
    due.mutes.forEach((mute, i) => put(rig.mutes[i], mute, () => engine.triggerEvent({ type: 'mute', muteIndex: i })));
    put(rig.fade, due.fade); // sent with the next cue

    // A look cannot be taken down, only replaced: with no cue left before the playhead it stays.
    const look = due.cue.value;
    const on = rig.cue.value;
    const newLook = !!look && (look.page !== on?.page || look.slot !== on?.slot);
    const accentIndex = due.white.value ? 0 : due.blackout.value ? 1 : null;
    const accentOn = rig.white.value ? 0 : rig.blackout.value ? 1 : null;
    if (newLook || accentIndex !== accentOn) {
      if (elapsed < lookBusyUntil) return;
      if (newLook) {
        const next = events.find((ev) => !sent.has(ev.id) && ['cue', 'hit', 'accent', 'release'].includes(ev.type));
        if (next && next.time < elapsed + QUIET_SEC) return;
        const own = due.cue.source?.fadeOverride;
        engine.sendLook(look, {
          fadeIndex: Number.isInteger(own) ? (own as number) : due.fade.value,
          accentIndex,
          sendGoAfterTile: options.sendGoAfterTile(),
        });
        lookBusyUntil = elapsed + QUIET_SEC;
      } else {
        // The one that is on goes off when pressed again; the other one replaces it.
        engine.triggerEvent({ type: 'accent', accentIndex: accentIndex ?? (accentOn as number) });
      }
    }
    put(rig.cue, due.cue);
    put(rig.white, due.white);
    put(rig.blackout, due.blackout);
    edited = false;
  };

  const tick: LivePlayback['tick'] = (elapsed, nextEvents, endSec = Infinity) => {
    takeEdit(nextEvents);
    if (edited) correct(elapsed);

    let last: TimelineEvent | null = null;
    const send = (ev: TimelineEvent, desiredFadeIndex?: number) => {
      sent.add(ev.id);
      rig.apply(ev);
      engine.triggerEvent(ev, { sendGoAfterTile: options.sendGoAfterTile(), desiredFadeIndex });
      last = ev;
    };
    while (cursor < events.length && sent.has(events[cursor].id)) cursor++;
    for (let i = cursor; i < events.length; i++) {
      const ev = events[i];
      if (ev.time > elapsed + FADE_EARLY_SEC || ev.time >= endSec) break;
      if (sent.has(ev.id)) continue;
      if (ev.type === 'fade') {
        send(ev);
        continue;
      }
      const cueFade = Number.isInteger(ev.fadeOverride) ? (ev.fadeOverride as number) : rig.fade.value;
      if (ev.type === 'cue' && !cueFadeSent.has(ev.id)) {
        cueFadeSent.add(ev.id);
        engine.ensureFade(cueFade);
      }
      if (ev.time <= elapsed + EARLY_SEC) send(ev, ev.type === 'cue' ? cueFade : undefined);
    }
    reach = Math.max(reach, elapsed + EARLY_SEC);
    fadeReach = Math.max(fadeReach, elapsed + FADE_EARLY_SEC);
    return last;
  };

  return { state, tick };
}
