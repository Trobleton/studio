// Edits while a song is playing: exactly which MIDI goes out.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { loadElectronModules } from './loadTs.mjs';

const { kohadaMidi, livePlayback, playbackState, stateSpans, spanCuts } = await loadElectronModules(
  ['transitionMath', 'kohadaMidi', 'playbackState', 'stateSpans', 'timelineLayout', 'spanCuts', 'livePlayback'],
  'src/lib'
);
const { KohadaMidiEngine, createDefaultMidiMap } = kohadaMidi;
const { deleteEvents, moveEvents, pasteEvents, placeColor, recolorEvent, resizeColorSpan, settleEdit } = stateSpans;
const { resolveActiveState } = playbackState;

const LEN = 60;
const m = createDefaultMidiMap();
const NAMES = new Map([
  ...m.colors.map((n, i) => [n, `color${i}`]), ...m.speeds.map((n, i) => [n, `speed${i}`]), ...m.mutes.map((n, i) => [n, `mute${i}`]),
  ...m.tiles.map((n, i) => [n, `tile${i}`]), ...m.hits.map((n, i) => [n, `hit${i}`]), ...m.fades.map((n, i) => [n, `fade${i}`]),
  [m.accents[0], 'white'], [m.accents[1], 'blackout'], [m.accents[2], 'strobe'], [m.releaseAll, 'release'], [m.tap, 'tap'],
  [m.pageNext, 'page+'], [m.pagePrev, 'page-'], [m.go, 'go'],
]);

const color = (id, time, colorIndex) => ({ id, type: 'color', lane: 'colors', time, colorIndex, label: id });
const cue = (id, time, slot = 0, page = 0) => ({ id, type: 'cue', time, page, slot, label: id });
const accent = (id, time, accentIndex = 1) => ({ id, type: 'accent', time, accentIndex });
const ids = (...list) => new Set(list);

/** Plays `events` from `startSec` on a clock of its own. `run(to)` plays on; `sent` is what went out. */
function play(t, events, startSec = 0) {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.after(() => mock.timers.reset());
  const engine = new KohadaMidiEngine();
  const sent = [];
  engine.output = {
    send([status, d1, d2]) {
      if ((status & 0xf0) === 0x90) sent.push(NAMES.get(d1) ?? `note${d1}`);
      if ((status & 0xf0) === 0xb0) sent.push(`master${d2}`);
    },
  };
  const live = livePlayback.createLivePlayback({ events, songBpm: 120, startSec, engine, sendGoAfterTile: () => false });
  engine.currentPage = live.state.cue?.page ?? 0;
  let now = startSec;
  let current = events;
  return {
    engine,
    sent,
    get events() { return current; },
    run(to) {
      for (; now < to - 1e-9; now += 0.016) {
        live.tick(now, current);
        for (let i = 0; i < 16; i++) mock.timers.tick(1);
      }
      return sent.splice(0);
    },
    /** An edit made the way the editor makes it. Returns what goes out in the next half second. */
    edit(change) {
      sent.length = 0;
      const before = spanCuts.openCuts(current, LEN);
      current = spanCuts.foldCuts(settleEdit(before, change(before)), before).events;
      return this.run(now + 0.5);
    },
  };
}

// Cyan 5-15, Magenta 15-30, Blue 35-55. Playing at 40s, Blue is on.
const SONG = [
  { id: 'rel', type: 'release', time: 0 }, cue('look', 0), color('cyan', 5, 4), color('mag', 15, 6), color('off', 30, 11),
  color('blue', 35, 5), color('off2', 55, 11),
];

test('without edits every event goes out once, in order', (t) => {
  const p = play(t, SONG);
  assert.deepEqual(p.run(59), ['release', 'tile0', 'color4', 'color6', 'color11', 'color5', 'color11']);
});

test('editing a color behind the playhead sends nothing', (t) => {
  const p = play(t, SONG, 40);
  p.run(41);
  // The reported case: dragging the right edge of the earlier Cyan, a frame at a time.
  const from = p.events;
  for (const to of [14, 13, 12, 11, 10, 9, 8, 7]) {
    assert.deepEqual(p.edit(() => resizeColorSpan(from, LEN, 'cyan', 'end', to)), [], `edge at ${to}`);
  }
  assert.deepEqual(p.edit((e) => moveEvents(e, ids('mag'), 2, LEN)), []);
  assert.deepEqual(p.edit((e) => deleteEvents(e, ids('cyan'), LEN)), []);
  // The same color that is on now, placed earlier: a second press would have turned it off.
  assert.deepEqual(p.edit((e) => placeColor(e, LEN, 5, 9).events), []);
  // Blue is still released on time, once.
  assert.deepEqual(p.run(59), ['color11']);
});

test('editing the color that is on sends the one press that changes it', (t) => {
  const p = play(t, SONG, 40);
  p.run(41);
  assert.deepEqual(p.edit((e) => recolorEvent(e, LEN, 'blue', 7)), ['color7']);
  assert.deepEqual(p.edit((e) => deleteEvents(e, ids('blue'), LEN)), ['color11']);
  assert.deepEqual(p.edit((e) => placeColor(e, LEN, 3, 38).events), ['color3']);
  assert.deepEqual(p.edit((e) => resizeColorSpan(e, LEN, e.find((x) => x.colorIndex === 3).id, 'end', 39)), ['color11']);
});

test('an event moved from behind the playhead to after it is sent again when its time comes', (t) => {
  const p = play(t, SONG, 36);
  p.run(37);
  assert.deepEqual(p.edit((e) => moveEvents(e, ids('blue'), 4, LEN)), ['color11']);
  assert.deepEqual(p.run(41), ['color5']);
});

test('speed, master, tempo, mutes and blackout: only what changed at the playhead goes out', (t) => {
  const events = [
    cue('look', 0), { id: 'sp', type: 'speed', time: 5, speedIndex: 2 }, { id: 'gm', type: 'master', time: 6, masterValue: 50 },
    { id: 'tempo', type: 'bpm', time: 7, bpm: 300 }, { id: 'm1', type: 'mute', time: 8, muteIndex: 1 }, accent('on', 20),
  ];
  const set = (id, more) => (e) => e.map((ev) => (ev.id === id ? { ...ev, ...more } : ev));
  const p = play(t, events, 30);
  p.engine.tapResetMs = 0;
  p.run(31);
  assert.deepEqual(p.edit(set('sp', { time: 9 })), []);
  assert.deepEqual(p.edit(set('gm', { time: 12 })), []);
  assert.deepEqual(p.edit(set('sp', { speedIndex: 0 })), ['speed0']);
  assert.deepEqual(p.edit(set('gm', { masterValue: 100 })), ['master127']);
  assert.deepEqual(p.edit((e) => deleteEvents(e, ids('m1'), LEN)), ['mute1']);
  assert.deepEqual(p.edit((e) => deleteEvents(e, ids('on'), LEN)), ['blackout']);
  assert.deepEqual(p.edit((e) => [...e, accent('wh', 25, 0)]), ['white']);
  assert.deepEqual(p.edit(set('tempo', { time: 10 })), []);
  const taps = [...p.edit(set('tempo', { bpm: 240 })), ...p.run(39)];
  assert.deepEqual(taps, ['tap', 'tap', 'tap', 'tap']);
  assert.deepEqual(p.edit((e) => [...e, { id: 'h', type: 'hit', time: 38, page: 0, hitIndex: 2, duration: 3 }]), ['white'], 'a passed HIT is not played, but it did clear WHITE');
});

test('changing the look that is on puts the new one up, then the blackout it would clear', (t) => {
  const p = play(t, [cue('a', 0, 3), cue('b', 20, 4, 2), accent('on', 22), cue('c', 50, 6)], 30);
  p.engine.currentPage = 2;
  p.run(31);
  const swap = (e) => e.map((ev) => (ev.id === 'b' ? { ...ev, page: 0, slot: 9 } : ev));
  assert.deepEqual(p.edit(swap), ['page-', 'page-', 'tile9', 'blackout']);
  assert.deepEqual(p.edit((e) => e.map((ev) => (ev.id === 'a' ? { ...ev, slot: 8 } : ev))), [], 'an earlier look');
  assert.equal(p.engine.currentPage, 0);
});

test('a look changed right before the next one waits for it instead of mixing with it', (t) => {
  const p = play(t, [cue('a', 0, 3, 3), cue('b', 40, 5, 1), accent('on', 45)], 39);
  p.run(39.8);
  assert.deepEqual(p.edit((e) => e.map((ev) => (ev.id === 'a' ? { ...ev, page: 0, slot: 1 } : ev))), ['page-', 'page-', 'tile5']);
  assert.deepEqual(p.run(46), ['blackout']);
});

test('cutting and rejoining at the playhead sends nothing', (t) => {
  const events = [...SONG, { id: 'gm', type: 'master', time: 2, masterValue: 60 }, { id: 'mu', type: 'mute', time: 3, muteIndex: 0 }];
  const p = play(t, events, 40);
  p.run(41);
  let part;
  const cut = (id, start, end, at) => (e) => {
    const made = spanCuts.cutSpan(e, e.find((ev) => ev.id === id), { start, end }, at);
    part = made.id;
    return made.events;
  };
  assert.deepEqual(p.edit(cut('gm', 2, 60, 30)), []);
  assert.deepEqual(p.edit(cut('mu', 3, 60, 30)), []);
  assert.deepEqual(p.edit(cut('blue', 35, 55, 38)), []);
  assert.deepEqual(p.edit((e) => recolorEvent(e, LEN, part, 0)), ['color0'], 'the half that is on');
  assert.deepEqual(p.edit((e) => recolorEvent(e, LEN, part, 5)), ['color5']);
  assert.deepEqual(p.edit((e) => recolorEvent(e, LEN, 'cyan', 2)), []);
  assert.deepEqual(p.run(59), ['color11']);
});

test('after any run of edits the rig shows what the timeline says, and unaffected edits send nothing', (t) => {
  let seed = 5;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const pick = (list) => list[Math.floor(random() * list.length)];
  const look = (events, at) => {
    const s = resolveActiveState(events, at, { songBpm: 120 });
    return [s.color.value, s.speed.value, s.master.value, s.mutes.map((x) => x.value), s.white.value, s.blackout.value, s.cue.value?.slot];
  };
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.after(() => mock.timers.reset());
  for (let run = 0; run < 25; run++) {
    const make = (i, time = Math.round(random() * 220) / 4) =>
      pick([
        () => color(`e${i}`, time, pick([4, 5, 6, 11])), () => ({ id: `e${i}`, type: 'release', time }), () => accent(`e${i}`, time, pick([0, 1])),
        () => cue(`e${i}`, time, Math.floor(random() * 9)), () => ({ id: `e${i}`, type: 'mute', time, muteIndex: 1 }),
        () => ({ id: `e${i}`, type: 'speed', time, speedIndex: pick([0, 2]) }), () => ({ id: `e${i}`, type: 'master', time, masterValue: pick([20, 60]) }),
      ])();
    let events = Array.from({ length: 14 }, (_, i) => make(i)).sort((a, b) => a.time - b.time);
    // A stand-in rig with Kohada LX's toggle rules, fed by what is really sent.
    const engine = new KohadaMidiEngine();
    const rig = playbackState.createStateReducer({ songBpm: 120 });
    let messages = 0;
    engine.output = {
      send([status, d1, d2]) {
        if ((status & 0xf0) === 0x80) return;
        messages++;
        const press = (type, more) => rig.apply({ id: 'x', time: 0, type, ...more });
        if ((status & 0xf0) === 0xb0) return press('master', { masterValue: Math.round((d2 / 127) * 100) });
        const name = NAMES.get(d1) ?? '';
        const n = Number(name.match(/\d+$/)?.[0]);
        if (name.startsWith('color')) press('color', { colorIndex: n });
        else if (name.startsWith('tile')) press('cue', { page: 0, slot: n });
        else if (name.startsWith('mute')) press('mute', { muteIndex: n });
        else if (name.startsWith('speed')) press('speed', { speedIndex: n });
        else if (name === 'release') press('release');
        else if (name === 'white' || name === 'blackout') press('accent', { accentIndex: name === 'white' ? 0 : 1 });
      },
    };
    const live = livePlayback.createLivePlayback({ events, songBpm: 120, startSec: 0, engine, sendGoAfterTile: () => false });
    const step = (at) => {
      live.tick(at, events);
      for (let i = 0; i < 20; i++) mock.timers.tick(1);
    };
    let at = 0;
    for (let n = 0; n < 12; n++) {
      const until = at + 2 + random() * 3;
      for (; at < until; at += 0.02) step(at);
      const target = pick(events);
      const next = settleEdit(events, pick([
        () => moveEvents(events, ids(target.id), pick([-9, -0.1, 3, 14]), LEN), () => deleteEvents(events, ids(target.id), LEN),
        () => placeColor(events, LEN, pick([4, 5, 11]), random() * 50).events, () => [...events, make(`n${run}_${n}`)],
        () => pasteEvents(events, spanCuts.copyWithoutCuts(events, ids(target.id), target.time, LEN), random() * 50, LEN).events,
      ])());
      const quiet = String(look(events, at)) === String(look(next, at)) && !next.some((ev) => ev.time > at - 0.1 && ev.time < at + 0.2);
      events = next;
      messages = 0;
      step(at += 0.02);
      if (quiet) assert.equal(messages, 0, `run ${run} edit ${n} sent something`);
      // Give a waiting look its quiet moment, then compare.
      const busy = () => events.some((ev) => ev.time > at - 0.6 && ev.time < at + 0.4);
      for (const stop = at + 1.5; at < stop || (busy() && at < 58); at += 0.02) step(at);
      const [want, got] = [look(events, at + 0.0149 - 0.02), [rig.color.value, rig.speed.value, rig.master.value, rig.mutes.map((x) => x.value), rig.white.value, rig.blackout.value, rig.cue.value?.slot]];
      if (want[6] === undefined) want[6] = got[6]; // the last look stays up when there is none to replace it
      assert.deepEqual(got, want, `run ${run} edit ${n} at ${at}`);
      if (at > 57) break;
    }
  }
});

test('playback waits for the last restore message, however late its timers run', (t) => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.after(() => mock.timers.reset());
  const engine = new KohadaMidiEngine();
  const sent = [];
  engine.output = { send: ([status, d1]) => (status & 0xf0) === 0x90 && sent.push(NAMES.get(d1)) };
  let done = false;
  const { state } = playbackState.planPlaybackStart([cue('a', 0, 3, 2), accent('on', 5)], 10, { songBpm: 120 });
  const planned = engine.restorePlaybackState(state, { onDone: () => { done = true; } });
  // Frames of 25ms: every step of the chain is late, so the planned time passes before the blackout.
  let ms = 0;
  let early = false;
  while (!done && ms < 1000) {
    mock.timers.tick(25);
    ms += 25;
    if (ms >= planned && !sent.includes('blackout')) early = true;
  }
  assert.ok(early, 'the planned time alone would have been too soon');
  assert.ok(sent.includes('blackout'));

  // Cancelled by a stop or seek: playback must not go on.
  done = false;
  engine.restorePlaybackState(state, { onDone: () => { done = true; } });
  engine.releaseAllHolds();
  for (let i = 0; i < 40; i++) mock.timers.tick(25);
  assert.equal(done, false);
});
