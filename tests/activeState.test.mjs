import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';

const lib = new URL('../src/lib/', import.meta.url);
const hooks = registerHooks({
  resolve(id, context, next) {
    if (id.startsWith('./') && context.parentURL?.startsWith(lib.href) && !id.endsWith('.ts')) id += '.ts';
    return next(id, context);
  },
  load(url, context, next) {
    if (url.startsWith(lib.href) && url.endsWith('.ts')) {
      return { format: 'module-typescript', source: readFileSync(new URL(url), 'utf8'), shortCircuit: true };
    }
    return next(url, context);
  },
});

const { resolveActiveState, planPlaybackStart, computePlaybackStateAt } = await import('../src/lib/playbackState.ts');
const { KohadaMidiEngine, createDefaultMidiMap, midiEngine } = await import('../src/lib/kohadaMidi.ts');
const { SetlistPlayer } = await import('../src/lib/setlistPlayer.ts');
hooks.deregister();

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const m = createDefaultMidiMap();
const SONG = { songBpm: 120 };

// Intro 0-20s, verse 20-40s, chorus 40-60s.
const EVENTS = [
  { id: 'intro', type: 'cue', time: 0, page: 0, slot: 1, label: 'Intro' },
  { id: 'gm', type: 'master', time: 2, masterValue: 80 },
  { id: 'red', type: 'color', time: 8, colorIndex: 0 },
  { id: 'fast', type: 'speed', time: 10, speedIndex: 2 },
  { id: 'mute2', type: 'mute', time: 12, muteIndex: 1 },
  { id: 'flash', type: 'hit', time: 13, page: 0, hitIndex: 0, duration: 0.5 },
  { id: 'verse', type: 'cue', time: 20, page: 1, slot: 9, label: 'Verse' },
  { id: 'tempo', type: 'bpm', time: 40, bpm: 140 },
  { id: 'rel', type: 'release', time: 44 },
  { id: 'chorus', type: 'cue', time: 45, page: 2, slot: 17, label: 'Chorus' },
  { id: 'long', type: 'hit', time: 50, page: 2, hitIndex: 3, duration: 3, label: 'Long' },
  { id: 'cyan', type: 'color', time: 52, colorIndex: 4 },
  { id: 'str', type: 'accent', time: 55, accentIndex: 2, duration: 2 },
  { id: 'black', type: 'accent', time: 58, accentIndex: 1 },
];

const values = (s) => ({
  cue: s.cue.value?.label ?? null,
  bpm: s.bpm.value,
  speed: s.speed.value,
  color: s.color.value,
  master: s.master.value,
  mutes: s.mutes.map((x) => x.value),
  white: s.white.value,
  blackout: s.blackout.value,
});

test('play from the start: nothing has passed, only the song tempo is in effect', () => {
  const { passed, state } = planPlaybackStart(EVENTS, 0, SONG);
  assert.deepEqual(passed, []);
  assert.deepEqual(state, {
    cue: null,
    colorIndex: 11,
    speedIndex: 1,
    fadeIndex: 3,
    masterValue: 100,
    mutes: [false, false, false, false],
    white: false,
    blackout: false,
    bpm: 120,
  });
});

test('play from mid-section: every setting and the event that set it', () => {
  const s = resolveActiveState(EVENTS, 15, SONG);
  assert.deepEqual(values(s), {
    cue: 'Intro',
    bpm: 120,
    speed: 2,
    color: 0,
    master: 80,
    mutes: [false, true, false, false],
    white: false,
    blackout: false,
  });
  assert.equal(s.cue.source.id, 'intro');
  assert.equal(s.speed.source.id, 'fast');
  assert.equal(s.color.source.id, 'red');
  assert.equal(s.master.source.id, 'gm');
  assert.equal(s.mutes[1].source.id, 'mute2');
  assert.equal(s.bpm.source, null, 'song tempo has no source event');
  assert.equal(s.bpm.active, false);
  assert.equal(s.hit.value, null, 'a finished one-shot is not replayed');
  assert.equal(s.white.source, null);
});

test('play after a release: released settings are off, master, tempo and cue survive', () => {
  const s = resolveActiveState(EVENTS, 46, SONG);
  assert.deepEqual(values(s), {
    cue: 'Chorus',
    bpm: 140,
    speed: 1,
    color: 11,
    master: 80,
    mutes: [false, false, false, false],
    white: false,
    blackout: false,
  });
  assert.equal(s.color.active, false);
  assert.equal(s.color.source.id, 'rel');
  assert.equal(s.speed.source.id, 'rel');
  assert.equal(s.blackout.source, null, 'release takes no credit for what was never on');
});

test('play after a color override began, and no double toggle when starting on the chip itself', () => {
  assert.equal(resolveActiveState(EVENTS, 7.9, SONG).color.active, false);
  assert.equal(resolveActiveState(EVENTS, 8, SONG).color.value, 0);
  assert.equal(planPlaybackStart(EVENTS, 9, SONG).state.colorIndex, 0);

  // Starting exactly on (or a hair after) the chip: the scheduler sends it, the restore must not.
  for (const start of [8, 8.01, 8.02]) {
    const plan = planPlaybackStart(EVENTS, start, SONG);
    const restored = plan.state.colorIndex !== 11;
    const live = !plan.passed.some((ev) => ev.id === 'red');
    assert.equal(Number(restored) + Number(live), 1, `start ${start}`);
  }

  const twice = [...EVENTS, { id: 'red-off', type: 'color', time: 16, colorIndex: 0 }];
  const s = resolveActiveState(twice, 18, SONG);
  assert.equal(s.color.value, 11);
  assert.equal(s.color.source.id, 'red-off');
});

test('play in a later section inherits state from earlier ones', () => {
  const s = resolveActiveState(EVENTS, 30, SONG);
  assert.equal(s.cue.value.label, 'Verse');
  assert.equal(s.color.value, 0);
  assert.equal(s.speed.value, 2);
  assert.equal(s.master.value, 80);
  assert.equal(s.mutes[1].value, true);
});

test('holds still running at the playhead resume for what is left; cut or finished ones do not', () => {
  const mid = planPlaybackStart(EVENTS, 51, SONG).state;
  assert.deepEqual(mid.hit, { page: 2, hitIndex: 3, label: 'Long', remainingSec: 2 });
  assert.equal(planPlaybackStart(EVENTS, 53.5, SONG).state.hit, undefined);
  assert.equal(planPlaybackStart(EVENTS, 56, SONG).state.strobe.remainingSec, 1);
  assert.equal(planPlaybackStart(EVENTS, 57.5, SONG).state.strobe, undefined);

  const cut = [...EVENTS, { id: 'cut', type: 'cue', time: 50.5, page: 2, slot: 1 }];
  assert.equal(computePlaybackStateAt(cut, 51).hit, undefined);

  // Kohada LX drops a hold after 4s however long the event is drawn.
  const huge = [{ id: 'h', type: 'hit', time: 0, hitIndex: 0, duration: 30 }];
  assert.equal(computePlaybackStateAt(huge, 3).hit.remainingSec, 1);
  assert.equal(computePlaybackStateAt(huge, 5).hit, undefined);
});

test('a BPM event sitting on the start position taps the tempo itself', () => {
  assert.equal(planPlaybackStart(EVENTS, 40, SONG).state.bpm, undefined);
  assert.equal(planPlaybackStart(EVENTS, 41, SONG).state.bpm, 140);
});

/** Stand-in for Kohada LX: applies MIDI with the panel's toggle / release rules. */
function createPanel() {
  const panel = {
    page: 0, cue: null, speed: 1, color: 11, master: null, mutes: [false, false, false, false],
    white: false, blackout: false, held: new Set(), notes: [],
  };
  const clearAccents = () => { panel.white = false; panel.blackout = false; };
  panel.output = {
    send([status, d1, d2]) {
      const kind = status & 0xf0;
      if (kind === 0x80) return void panel.held.delete(d1);
      if (kind === 0xb0) return void (panel.master = d2);
      panel.notes.push(d1);
      if (d1 === m.pageNext) panel.page++;
      else if (d1 === m.pagePrev) panel.page--;
      else if (m.tiles.includes(d1)) { panel.cue = `${panel.page}/${d1}`; clearAccents(); }
      else if (m.hits.includes(d1)) { panel.held.add(d1); clearAccents(); }
      else if (d1 === m.releaseAll) {
        panel.speed = 1; panel.color = 11; panel.mutes = [false, false, false, false]; clearAccents();
      } else if (m.speeds.includes(d1)) panel.speed = m.speeds.indexOf(d1);
      else if (m.colors.includes(d1)) {
        const chip = m.colors.indexOf(d1);
        panel.color = panel.color === chip ? 11 : chip;
      } else if (m.mutes.includes(d1)) panel.mutes[m.mutes.indexOf(d1)] = !panel.mutes[m.mutes.indexOf(d1)];
      else if (d1 === m.accents[0]) { const on = !panel.white; clearAccents(); panel.white = on; }
      else if (d1 === m.accents[1]) { const on = !panel.blackout; clearAccents(); panel.blackout = on; }
      else if (d1 === m.accents[2]) { panel.held.add(d1); clearAccents(); }
    },
  };
  return panel;
}

function createEngine() {
  const panel = createPanel();
  const engine = new KohadaMidiEngine();
  engine.output = panel.output;
  return { engine, panel };
}

async function restore(engine, events, start) {
  const delay = engine.restorePlaybackState(planPlaybackStart(events, start, SONG).state, { stepDelayMs: 5 });
  await wait(delay + 60);
}

const look = (p) => ({
  cue: p.cue, speed: p.speed, color: p.color, master: p.master, mutes: p.mutes,
  white: p.white, blackout: p.blackout, held: [...p.held].sort(),
});

test('starting at T leaves the panel as playing from the top to T would', async (t) => {
  // Its own clock, advanced 1ms at a time so chained timers run in order whatever the machine is doing.
  mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.after(() => mock.timers.reset());
  const wait = (ms) => {
    for (let i = 0; i < ms; i++) mock.timers.tick(1);
  };
  const restore = (engine, events, start) => {
    wait(engine.restorePlaybackState(planPlaybackStart(events, start, SONG).state, { stepDelayMs: 5 }) + 60);
  };
  for (const start of [5, 15, 30, 43, 46, 51, 56, 59]) {
    // Played through: Release All / master at the top, then every event behind T, fired live.
    const played = createEngine();
    restore(played.engine, EVENTS, 0);
    const { passed } = planPlaybackStart(EVENTS, start, SONG);
    for (const ev of passed) {
      const left = ev.time + (ev.duration || 0) - start;
      // Holds that are over by T are released at once; running ones stay down.
      const fired = ev.duration ? { ...ev, duration: left > 0 ? left : 0.08 } : ev;
      played.engine.triggerEvent(fired);
      wait(ev.duration && left <= 0 ? 100 : 70);
    }

    const jumped = createEngine();
    // Leftovers from earlier testing must not survive the restore.
    for (const ev of EVENTS.filter((e) => ['color', 'mute', 'speed', 'master'].includes(e.type))) {
      jumped.engine.triggerEvent({ ...ev, masterValue: 10 });
    }
    jumped.engine.triggerEvent({ type: 'accent', accentIndex: 1 });
    restore(jumped.engine, EVENTS, start);

    assert.deepEqual(look(jumped.panel), look(played.panel), `start ${start}`);
    played.engine.releaseAllHolds();
    jumped.engine.releaseAllHolds();
  }
});

test('restore order: release, tempo taps, settings, pages, cue, held hit', async () => {
  const { engine, panel } = createEngine();
  const delay = engine.restorePlaybackState(planPlaybackStart(EVENTS, 51, SONG).state, { stepDelayMs: 5 });
  await wait(delay + 1500);
  const n = panel.notes;
  assert.equal(n[0], m.releaseAll);
  assert.equal(n[1], m.tap);
  assert.equal(n.filter((x) => x === m.tap).length, 4);
  assert.ok(n.indexOf(m.tiles[17]) > n.lastIndexOf(m.pageNext));
  assert.ok(n.indexOf(m.hits[3]) > n.indexOf(m.tiles[17]));
  assert.ok(delay < 400, 'playback does not wait for the tap burst');
  assert.equal(panel.page, 2);
  engine.releaseAllHolds();
});

test('seek during playback drops everything still queued for the old position', async () => {
  const { engine, panel } = createEngine();
  // A restore is half-way through paging to the chorus, and a live cue is waiting for its page...
  engine.restorePlaybackState(planPlaybackStart(EVENTS, 46, SONG).state, { stepDelayMs: 5 });
  await wait(20);
  engine.triggerEvent({ type: 'cue', page: 3, slot: 30 });
  // ...when the user seeks back to the intro.
  await restore(engine, EVENTS, 15);
  await wait(150);

  assert.equal(panel.cue, `0/${m.tiles[1]}`);
  assert.equal(panel.notes.includes(m.tiles[17]), false);
  assert.equal(panel.notes.includes(m.tiles[30]), false);
  assert.equal(panel.page, engine.currentPage, 'tracked page stays in step with the panel');
  assert.equal(panel.color, 0);
  assert.equal(panel.speed, 2);
});

test('seek into a held hit: the earlier release timer cannot cut the resumed hold', async () => {
  const { engine, panel } = createEngine();
  engine.triggerEvent({ type: 'hit', page: 0, hitIndex: 3, duration: 0.15 });
  const events = [{ id: 'h', type: 'hit', time: 0, page: 0, hitIndex: 3, duration: 2 }];
  await restore(engine, events, 1);
  await wait(150);
  assert.ok(panel.held.has(m.hits[3]));
  engine.releaseAllHolds();
  assert.equal(panel.held.size, 0);
});

test('a new tap burst waits out the silence Kohada LX needs to start a fresh average', async () => {
  const { engine, panel } = createEngine();
  engine.tapResetMs = 250;
  engine.sendBpmTapBurst(300, 3);
  engine.releaseAllHolds(); // seek right after the first tap
  engine.sendBpmTapBurst(300, 3);
  await wait(150);
  assert.equal(panel.notes.filter((x) => x === m.tap).length, 1);
  await wait(600);
  assert.equal(panel.notes.filter((x) => x === m.tap).length, 4);
});

test('setlist: resuming inside a song restores it; starting at the top keeps the transition look', async (t) => {
  // Just enough Web Audio / animation frame for the player to run without a browser.
  globalThis.window = {
    AudioContext: class {
      state = 'running';
      currentTime = 0;
      createGain() {
        return { gain: {}, connect() {} };
      }
    },
  };
  globalThis.requestAnimationFrame = (fn) => setTimeout(fn, 5);
  globalThis.cancelAnimationFrame = clearTimeout;
  const panel = createPanel();
  midiEngine.output = panel.output;
  const player = new SetlistPlayer();
  t.after(() => {
    player.stop();
    delete globalThis.window;
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  player.updateContext({
    setlist: { id: 's', title: 's', items: [{ id: 'i', type: 'song', showId: 'song' }] },
    savedShows: [{ id: 'song', title: 'Song', duration: 60, bpm: 120, events: EVENTS }],
  });

  await player.playFromIndex(0, 30);
  await wait(250);
  assert.equal(panel.notes[0], m.releaseAll);
  assert.equal(panel.cue, `1/${m.tiles[9]}`);
  assert.deepEqual([panel.color, panel.speed, panel.mutes[1]], [0, 2, true]);

  player.stop();
  midiEngine.lastTapAt = 0;
  panel.notes.length = 0;
  await player.playFromIndex(0, 0);
  await wait(100);
  assert.equal(panel.notes.includes(m.releaseAll), false);
  assert.equal(panel.notes[0], m.tap);
});
