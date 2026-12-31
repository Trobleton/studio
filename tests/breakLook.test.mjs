// What the rig is sent when a break of the run order starts.
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';
import { loadElectronModules } from './loadTs.mjs';

const { kohadaMidi, playbackState, breakLook } = await loadElectronModules(
  ['transitionMath', 'kohadaMidi', 'playbackState', 'breakLook'],
  'src/lib'
);
const { KohadaMidiEngine, createDefaultMidiMap } = kohadaMidi;
const m = createDefaultMidiMap();
const NAMES = new Map([
  ...m.tiles.map((n, i) => [n, `tile${i}`]), ...m.colors.map((n, i) => [n, `color${i}`]), ...m.accents.map((n, i) => [n, ['white', 'blackout', 'strobe'][i]]),
  [m.releaseAll, 'release'], [m.go, 'go'], [m.pagePrev, 'page-'], [m.pageNext, 'page+'],
]);

function send(t, mode, { page = 0, go = false } = {}) {
  mock.timers.enable({ apis: ['setTimeout'] });
  t.after(() => mock.timers.reset());
  const engine = new KohadaMidiEngine();
  const sent = [];
  engine.output = {
    send([status, d1, d2]) {
      if ((status & 0xf0) === 0x90) sent.push(NAMES.get(d1) ?? `note${d1}`);
      if ((status & 0xf0) === 0xb0) sent.push(`master${d2}`);
    },
  };
  engine.currentPage = page;
  breakLook.sendBreakLook(engine, mode, go);
  for (let i = 0; i < 300; i++) mock.timers.tick(1);
  return sent;
}

test('an ambient break releases what the last song left on, then puts up the ambient look', (t) => {
  assert.deepEqual(send(t, 'ambient'), ['release', 'master64', 'tile0']);
});

test('it does so from another page too, and with GO after tiles', (t) => {
  assert.deepEqual(send(t, 'ambient', { page: 2, go: true }), ['release', 'master64', 'page-', 'page-', 'tile0', 'go']);
});

test('the other break kinds send what they did', (t) => {
  assert.deepEqual(send(t, 'release'), ['release']);
});

for (const [mode, expected] of [['blackout', ['blackout']], ['keep', []], [undefined, []]]) {
  test(`a ${mode} break sends what it did`, (t) => {
    assert.deepEqual(send(t, mode), expected);
  });
}

test('after it, no color, mute or speed of the last song is on, as in the show bundle', (t) => {
  const ev = (id, type, time, more) => ({ id, type, time, ...more });
  const song = [ev('c', 'color', 1, { colorIndex: 4 }), ev('s', 'speed', 2, { speedIndex: 2 }), ev('m', 'mute', 3, { muteIndex: 1 })];
  const messages = send(t, 'ambient');
  // The rig's side of it, by the same rules playback uses.
  const rig = playbackState.createStateReducer({});
  for (const item of song) rig.apply(item);
  for (const message of messages) if (message === 'release') rig.apply(ev('r', 'release', 4));
  assert.deepEqual([rig.color.value, rig.speed.value, rig.mutes.map((mute) => mute.value)], [11, 1, [false, false, false, false]]);
});
