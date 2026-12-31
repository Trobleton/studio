// The editor's beat grid and snapping follow a tempo change, and are untouched without one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadElectronModules } from './loadTs.mjs';

const lib = await loadElectronModules(
  ['transitionMath', 'kohadaMidi', 'playbackState', 'stateSpans', 'timelineLayout', 'tempoMap', 'agent/grid'],
  'src/lib'
);
const { tempoStretches, tempoAt, snapToGrid, gridLines, gridBackground, shiftBeats } = lib.tempoMap;

const bpm = (time, value, more) => ({ id: `bpm_${time}_${value}`, type: 'bpm', time, bpm: value, ...more });
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} is not ${expected}`);

// What the editor did before, from the song BPM alone.
const oldSnap = (t, songBpm, beats) => {
  const beatSec = 60 / songBpm;
  const unit = beats === 0.5 ? beatSec * 0.5 : beats === 4 ? beatSec * 4 : beatSec;
  return Math.round(t / unit) * unit;
};
const oldBackground = (songBpm, pxPerSec) => {
  const beatPx = (60 / songBpm) * pxPerSec;
  const barPx = beatPx * 4;
  if (barPx < 8) return {};
  const layers = [`repeating-linear-gradient(to right, rgba(148,163,184,0.16) 0px, rgba(148,163,184,0.16) 1px, transparent 1px, transparent ${barPx}px)`];
  if (beatPx >= 14) layers.push(`repeating-linear-gradient(to right, rgba(148,163,184,0.06) 0px, rgba(148,163,184,0.06) 1px, transparent 1px, transparent ${beatPx}px)`);
  return { backgroundImage: layers.join(', ') };
};

test('a song without a tempo change has exactly the grid it had', () => {
  for (const songBpm of [40, 80, 94, 127.66, 139.5, 153, 300]) {
    for (const events of [[], [bpm(0, songBpm)], [bpm(0, songBpm), bpm(50, songBpm), bpm(90, songBpm, { cut: true })]]) {
      const stretches = tempoStretches(events, songBpm);
      assert.deepEqual(stretches, [{ start: 0, end: Infinity, bpm: songBpm }]);
      for (let t = 0; t < 400; t += 0.0937) {
        for (const beats of [0.5, 1, 4]) assert.equal(snapToGrid(stretches, t, beats), oldSnap(t, songBpm, beats));
        for (const beats of [-4, -1, 1, 4]) assert.equal(shiftBeats(stretches, t, beats), t + beats * (60 / songBpm));
      }
      for (const pxPerSec of [4, 12, 28, 77.7, 300]) assert.deepEqual(gridBackground(stretches, pxPerSec), oldBackground(songBpm, pxPerSec));
      const beatSec = 60 / songBpm;
      for (const line of gridLines(stretches, 20, 45)) {
        const b = Math.round(line.time / beatSec);
        assert.equal(line.time, b * beatSec);
        assert.equal(line.bar, b % 4 === 0);
      }
    }
  }
});

test('the SONG BPM still sets the opening tempo, and without one there is no grid', () => {
  assert.deepEqual(tempoStretches([bpm(0, 94)], 188), [{ start: 0, end: Infinity, bpm: 188 }]);
  assert.deepEqual(tempoStretches([bpm(0, 94), bpm(100, 94)], 188), [{ start: 0, end: Infinity, bpm: 188 }], 'a re-tap changes nothing');
  assert.deepEqual(tempoStretches([bpm(60, 90)], 0), []);
  assert.equal(snapToGrid([], 12.3456, 1), null);
});

// Erase Me: 94, then 115 from 3:24.488.
const ERASE = tempoStretches([bpm(0, 94), bpm(204.488, 115)], 94);
// Filth Friends Unite: 120, 90, 120.
const FILTH = tempoStretches([bpm(0, 120), bpm(60.179, 90), bpm(168.52, 120)], 120);

test('a tempo change starts the grid again on its BPM event', () => {
  assert.deepEqual(ERASE, [{ start: 0, end: 204.488, bpm: 94 }, { start: 204.488, end: Infinity, bpm: 115 }]);
  assert.deepEqual(FILTH.map((s) => [s.start, s.end, s.bpm]), [[0, 60.179, 120], [60.179, 168.52, 90], [168.52, Infinity, 120]]);
  assert.equal(tempoAt(ERASE, 204.487).bpm, 94);
  assert.equal(tempoAt(ERASE, 204.488).bpm, 115);
  // Before the change nothing moves.
  for (const t of [0, 10.2, 100.01, 203.9]) assert.equal(snapToGrid(ERASE, t, 1), oldSnap(t, 94, 1));
  // After it, beats count from the event.
  near(snapToGrid(ERASE, 205, 1), 204.488 + 60 / 115);
  near(snapToGrid(ERASE, 210, 4), 204.488 + 3 * (240 / 115));
  near(snapToGrid(ERASE, 204.75, 0.5), 204.488 + 30 / 115);
  near(snapToGrid(FILTH, 61.5, 1), 60.179 + 2 * (60 / 90));
  near(snapToGrid(FILTH, 169.6, 1), 168.52 + 2 * 0.5);
});

test('the change itself is a grid line, and nothing snaps past it on the old tempo', () => {
  // The last 94 BPM beat before the change is at 204.255.
  near(snapToGrid(ERASE, 204.3, 1), 320 * (60 / 94));
  assert.equal(snapToGrid(ERASE, 204.45, 1), 204.488);
  assert.equal(snapToGrid(ERASE, 204.45, 4), 204.488, 'and a bar line');
  for (let t = 200; t < 210; t += 0.01) {
    const at = snapToGrid(ERASE, t, 1);
    const beats = (at - 204.488) / (60 / 115);
    assert.ok(at <= 204.488 + 1e-9 || Math.abs(beats - Math.round(beats)) < 1e-6, `${t} -> ${at}`);
  }
});

test('grid lines are the places snapping goes to', () => {
  const lines = gridLines(FILTH, 55, 175);
  assert.ok(lines.some((l) => l.time === 60.179 && l.bar));
  assert.ok(lines.some((l) => l.time === 168.52 && l.bar));
  for (let i = 1; i < lines.length; i++) assert.ok(lines[i].time > lines[i - 1].time);
  for (const line of lines) near(snapToGrid(FILTH, line.time, 1), line.time);
  for (const line of lines.filter((l) => l.bar)) near(snapToGrid(FILTH, line.time, 4), line.time);
});

test('one beat along crosses a tempo change at the tempo of each side', () => {
  near(shiftBeats(ERASE, 204.488, 1), 204.488 + 60 / 115);
  near(shiftBeats(ERASE, 204.488, -1), 204.488 - 60 / 94);
  near(shiftBeats(ERASE, 204.488 - 30 / 94, 1), 204.488 + 30 / 115);
  near(shiftBeats(FILTH, 169.52, -4), 60.179 + ((168.52 - 60.179) * 1.5 - 2) / 1.5);
  for (const t of [0, 59.9, 60.179, 100, 168.4, 200]) near(shiftBeats(FILTH, shiftBeats(FILTH, t, 7), -7), t);
});

test('the track grid is drawn in one piece per tempo', () => {
  const style = gridBackground(FILTH, 28);
  assert.equal(style.backgroundRepeat, 'no-repeat');
  const positions = style.backgroundPosition.split(', ').map((p) => parseFloat(p));
  assert.equal(style.backgroundImage.split('repeating-linear-gradient').length - 1, positions.length);
  assert.equal(style.backgroundSize.split(', ').length, positions.length);
  assert.deepEqual([...new Set(positions)], [0, 60.179 * 28, 168.52 * 28]);
  assert.match(style.backgroundImage, new RegExp(`transparent ${(60 / 90) * 28 * 4}px`));
});

test('the editor grid and the agent grid agree in a section that starts on a tempo change', () => {
  const events = [bpm(0, 94), bpm(204.488, 115)];
  const grid = lib['agent/grid'].tempoGrid(events, 94, 224.61, { start: 204.488, end: 208.662 });
  for (const [bar, beat] of [[1, 2], [2, 1], [2, 3.5]]) {
    const at = grid.sec(bar, beat);
    near(snapToGrid(ERASE, at, 0.5), at);
  }
});

test('bars are counted at the tempo in effect, with a section\'s own BPM until the next change', () => {
  const { beatsBetween, withSectionTempos } = lib.tempoMap;
  near(beatsBetween(ERASE, 204.488, 208.662), (208.662 - 204.488) * (115 / 60));
  near(beatsBetween(FILTH, 50, 70), (60.179 - 50) * 2 + (70 - 60.179) * 1.5);
  // No section BPM: the tempo map as it is.
  assert.deepEqual(withSectionTempos(FILTH, [{ start: 0 }, { start: 30, bpm: null }]), FILTH);
  const own = withSectionTempos(FILTH, [{ start: 0 }, { start: 30, bpm: 100 }, { start: 90, bpm: 140 }]);
  assert.deepEqual(own.map((s) => [s.start, s.end, s.bpm]), [[0, 30, 120], [30, 60.179, 100], [60.179, 90, 90], [90, 168.52, 140], [168.52, Infinity, 120]]);
});
