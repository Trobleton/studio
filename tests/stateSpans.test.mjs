import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadElectronModules } from './loadTs.mjs';

const { playbackState, stateSpans } = await loadElectronModules(
  ['transitionMath', 'kohadaMidi', 'playbackState', 'stateSpans'],
  'src/lib'
);
const { resolveActiveState } = playbackState;
const { buildStateSpans, spanAt } = stateSpans;

const SONG = { songBpm: 120, duration: 60 };

/** [name, span list of a StateSpans, matching setting of an ActiveState] */
const PROPERTIES = [
  ...['cue', 'color', 'speed', 'bpm', 'master', 'fade', 'white', 'blackout'].map((name) => [
    name,
    (spans) => spans[name],
    (state) => state[name],
  ]),
  ...[0, 1, 2, 3].map((i) => [`mute ${i + 1}`, (spans) => spans.mutes[i], (state) => state.mutes[i]]),
];

/** Every event time, the instant before it, and the middle of every gap, including both song ends. */
function probeTimes(events, duration) {
  const times = [...new Set([0, ...events.map((e) => e.time || 0).filter((t) => t >= 0 && t < duration)])];
  times.sort((a, b) => a - b);
  const probes = [];
  times.forEach((t, i) => {
    const next = times[i + 1] ?? duration;
    probes.push(t, (t + next) / 2, next - 1e-6);
  });
  return probes.filter((t) => t >= 0);
}

/** spanAt must say what resolveActiveState says, for every setting; the lists must tile the song. */
function assertAgrees(events, options = SONG, label = '') {
  const spans = buildStateSpans(events, options);
  for (const t of probeTimes(events, options.duration)) {
    const state = resolveActiveState(events, t, options);
    for (const [name, list, setting] of PROPERTIES) {
      const span = spanAt(list(spans), t);
      const at = `${label} ${name} at ${t}`;
      assert.deepEqual(span.value, setting(state).value, at);
      assert.equal(span.source, setting(state).source, `source of ${at}`);
      assert.ok(span.start <= t && t < span.end, `range of ${at}: ${span.start} - ${span.end}`);
    }
  }
  for (const [name, list] of PROPERTIES) {
    const items = list(spans);
    assert.equal(items[0].start, 0, `${label} ${name} starts at 0`);
    assert.equal(items.at(-1).end, options.duration, `${label} ${name} ends with the song`);
    assert.equal(items.at(-1).endedBy, null);
    items.forEach((span, i) => {
      assert.ok(span.end > span.start, `${label} ${name} span ${i} has a length`);
      if (i + 1 === items.length) return;
      assert.equal(span.end, items[i + 1].start, `${label} ${name} span ${i} meets the next`);
      assert.equal(span.endedBy, items[i + 1].source, `${label} ${name} span ${i} is ended by the next source`);
    });
  }
  return spans;
}

const brief = (list) => list.map((s) => [s.start, s.end, s.value, s.kind, s.source?.id ?? null, s.endedBy?.id ?? null]);
const color = (id, time, colorIndex, more = {}) => ({ id, type: 'color', time, colorIndex, ...more });

const EVENTS = [
  { id: 'intro', type: 'cue', time: 0, page: 0, slot: 1, label: 'Intro' },
  { id: 'gm', type: 'master', time: 2, masterValue: 80 },
  color('red', 8, 0, { duration: 1.4 }),
  { id: 'fast', type: 'speed', time: 10, speedIndex: 2 },
  { id: 'mute2', type: 'mute', time: 12, muteIndex: 1 },
  { id: 'flash', type: 'hit', time: 13, page: 0, hitIndex: 0, duration: 0.5 },
  { id: 'white', type: 'accent', time: 14, accentIndex: 0 },
  { id: 'slowfade', type: 'fade', time: 15, fadeIndex: 2 },
  { id: 'verse', type: 'cue', time: 20, page: 1, slot: 9, label: 'Verse' },
  { id: 'normal', type: 'speed', time: 30, speedIndex: 1 },
  { id: 'tempo', type: 'bpm', time: 40, bpm: 140 },
  { id: 'rel', type: 'release', time: 44 },
  { id: 'chorus', type: 'cue', time: 45, page: 2, slot: 17, label: 'Chorus' },
  color('cyan', 52, 4),
  { id: 'str', type: 'accent', time: 55, accentIndex: 2, duration: 2 },
  { id: 'black', type: 'accent', time: 58, accentIndex: 1 },
  { id: 'mark', type: 'marker', time: 59 },
];

test('spans agree with resolveActiveState at every event and in every gap', () => {
  const spans = assertAgrees(EVENTS);
  assert.deepEqual(brief(spans.color), [
    [0, 8, 11, 'default', null, 'red'],
    [8, 44, 0, 'set', 'red', 'rel'],
    [44, 52, 11, 'released', 'rel', 'cyan'],
    [52, 60, 4, 'set', 'cyan', null],
  ]);
  assert.deepEqual(brief(spans.speed), [
    [0, 10, 1, 'default', null, 'fast'],
    [10, 30, 2, 'set', 'fast', 'normal'],
    [30, 60, 1, 'set', 'normal', null], // chosen 1.0x is set, and Release All had nothing to undo
  ]);
  assert.deepEqual(brief(spans.bpm), [
    [0, 40, 120, 'default', null, 'tempo'],
    [40, 60, 140, 'set', 'tempo', null],
  ]);
  assert.deepEqual(brief(spans.master), [
    [0, 2, 100, 'default', null, 'gm'],
    [2, 60, 80, 'set', 'gm', null],
  ]);
  assert.deepEqual(brief(spans.fade), [
    [0, 15, 3, 'default', null, 'slowfade'],
    [15, 44, 2, 'set', 'slowfade', 'rel'],
    [44, 60, 3, 'released', 'rel', null],
  ]);
  assert.deepEqual(brief(spans.mutes[1]), [
    [0, 12, false, 'default', null, 'mute2'],
    [12, 44, true, 'set', 'mute2', 'rel'],
    [44, 60, false, 'released', 'rel', null],
  ]);
  // Turned off by the next look: value says off, kind stays 'set' because a cue did it.
  assert.deepEqual(brief(spans.white), [
    [0, 14, false, 'default', null, 'white'],
    [14, 20, true, 'set', 'white', 'verse'],
    [20, 60, false, 'set', 'verse', null],
  ]);
  assert.deepEqual(spans.cue.map((s) => s.value?.label ?? null), ['Intro', 'Verse', 'Chorus']);
});

test('color endings: next color, Color OFF, Release All, same chip again, cue change, song end', () => {
  const events = [
    color('red', 5, 0),
    { id: 'look', type: 'cue', time: 7, page: 0, slot: 2 },
    color('blue', 10, 6),
    color('off', 15, 11),
    color('green', 20, 3),
    { id: 'rel', type: 'release', time: 25 },
    color('pink', 30, 9),
    color('again', 35, 9),
    color('last', 40, 2),
  ];
  const spans = assertAgrees(events);
  assert.deepEqual(brief(spans.color), [
    [0, 5, 11, 'default', null, 'red'], // before the first color
    [5, 10, 0, 'set', 'red', 'blue'], // the cue at 7 does not end it
    [10, 15, 6, 'set', 'blue', 'off'],
    [15, 20, 11, 'released', 'off', 'green'],
    [20, 25, 3, 'set', 'green', 'rel'],
    [25, 30, 11, 'released', 'rel', 'pink'],
    [30, 35, 9, 'set', 'pink', 'again'],
    [35, 40, 11, 'released', 'again', 'last'],
    [40, 60, 2, 'set', 'last', null], // runs to the song's end
  ]);
  assert.deepEqual(
    spans.color.filter((s) => s.repeatedChip).map((s) => s.source.id),
    ['again'],
    'only the second press of one chip is a repeat'
  );
});

test('redundant Color OFFs stay one released stretch, with the source playback reports', () => {
  const events = [
    color('red', 5, 0),
    color('red2', 10, 0),
    color('off1', 20, 11),
    { id: 'rel', type: 'release', time: 25 }, // nothing to release: takes no credit
    color('off2', 30, 11),
    color('blue', 40, 6),
  ];
  const spans = assertAgrees(events);
  assert.deepEqual(brief(spans.color), [
    [0, 5, 11, 'default', null, 'red'],
    [5, 10, 0, 'set', 'red', 'red2'],
    [10, 40, 11, 'released', 'red2', 'blue'],
    [40, 60, 6, 'set', 'blue', null],
  ]);
  for (const [t, id, repeated] of [
    [15, 'red2', true],
    [20, 'off1', false],
    [27, 'off1', false],
    [39, 'off2', false],
  ]) {
    const span = spanAt(spans.color, t);
    assert.deepEqual([span.source.id, !!span.repeatedChip], [id, repeated], `at ${t}`);
    assert.deepEqual([span.start, span.end, span.endedBy.id, span.kind], [10, 40, 'blue', 'released']);
    assert.equal(spanAt(spans.color, t), span, 'the same object every time, so a UI can compare it');
  }
});

test('two events of one type at the same time: the last one wins and leaves no empty span', () => {
  const events = [
    color('red', 5, 0),
    color('blue', 5, 6),
    { id: 's1', type: 'speed', time: 5, speedIndex: 0 },
    { id: 's2', type: 'speed', time: 5, speedIndex: 2 },
    { id: 'm1', type: 'mute', time: 8, muteIndex: 0 },
    { id: 'm2', type: 'mute', time: 8, muteIndex: 0 }, // on and straight off again
    color('g1', 20, 3),
    color('g2', 20, 3), // the same chip twice at once: off
    color('cyan', 30, 4),
    { id: 'rel', type: 'release', time: 30 }, // fires first, whatever the file order
  ];
  const spans = assertAgrees(events);
  assert.deepEqual(brief(spans.color), [
    [0, 5, 11, 'default', null, 'blue'],
    [5, 20, 6, 'set', 'blue', 'g2'],
    [20, 30, 11, 'released', 'g2', 'cyan'],
    [30, 60, 4, 'set', 'cyan', null],
  ]);
  assert.equal(spanAt(spans.color, 20).repeatedChip, true);
  assert.deepEqual(brief(spans.speed).slice(0, 2), [
    [0, 5, 1, 'default', null, 's2'],
    [5, 30, 2, 'set', 's2', 'rel'],
  ]);
  assert.deepEqual(brief(spans.mutes[0]), [
    [0, 8, false, 'default', null, 'm2'],
    [8, 60, false, 'set', 'm2', null],
  ]);
});

test('events at 0:00 replace the default span; events at or past the song end are left out', () => {
  const events = [
    color('red', 0, 0),
    { id: 'rel', type: 'release', time: 0 },
    { id: 'gm', type: 'master', time: 60, masterValue: 10 },
    color('late', 75, 4),
  ];
  const spans = buildStateSpans(events, SONG);
  assert.deepEqual(brief(spans.color), [[0, 60, 0, 'set', 'red', null]]);
  assert.deepEqual(brief(spans.master), [[0, 60, 100, 'default', null, null]]);
  assert.equal(spanAt(spans.color, 60.02).value, 0, 'past the end: the last span');
  assert.equal(spanAt(spans.color, -1).value, 0, 'before the start: the first span');
});

test('an empty song is one default span per setting', () => {
  for (const events of [[], undefined, null]) {
    const spans = buildStateSpans(events, SONG);
    for (const [name, list] of PROPERTIES) {
      assert.equal(list(spans).length, 1, name);
      assert.deepEqual([list(spans)[0].kind, list(spans)[0].source], ['default', null], name);
    }
  }
  assertAgrees([]);
  assert.equal(spanAt(buildStateSpans([], SONG).bpm, 30).value, 120);
  assert.equal(spanAt(buildStateSpans([], { duration: 60 }).bpm, 30).value, null);
  assert.equal(spanAt(buildStateSpans([], { duration: 0 }).color, 0).value, 11);
});

test('random songs full of co-timed and redundant events never disagree with playback', () => {
  let seed = 1;
  const random = (n) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  const types = ['cue', 'hit', 'accent', 'color', 'fade', 'speed', 'master', 'mute', 'release', 'bpm', 'sync', 'marker'];
  for (let song = 0; song < 300; song++) {
    const events = Array.from({ length: 1 + random(40) }, (_, i) => {
      // Half are colors from a few chips, to hit repeats and redundant OFFs often.
      const type = random(2) ? 'color' : types[random(types.length)];
      return {
        id: `e${i}`,
        type,
        time: random(20) * 2.5, // few slots: many share a time, some reach past the end
        duration: random(3),
        slot: random(4),
        page: random(2),
        hitIndex: random(2),
        accentIndex: random(3),
        colorIndex: [0, 1, 11, 11][random(4)],
        fadeIndex: random(4),
        speedIndex: random(3),
        masterValue: random(3) * 50,
        muteIndex: random(4),
        bpm: 100 + random(3) * 20,
      };
    });
    assertAgrees(events, { songBpm: 120, duration: 45 }, `song ${song}`);
  }
});
