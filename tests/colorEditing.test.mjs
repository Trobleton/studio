import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadElectronModules } from './loadTs.mjs';

const { playbackState, stateSpans, timelineLayout } = await loadElectronModules(
  ['transitionMath', 'kohadaMidi', 'playbackState', 'stateSpans', 'timelineLayout'],
  'src/lib'
);
const { resolveActiveState } = playbackState;

// ---- Editing colors as spans -------------------------------------------------

const {
  applyColorSpans, buildStateSpans, colorSpans, copyEvents, deleteEvents, duplicateOffset, moveEvents, pasteEvents, placeColor,
  recolorEvent, resizeColorSpan,
} = stateSpans;

const LEN = 60;
const SONG = { songBpm: 120, duration: LEN };
const chipAt = (events, t) => resolveActiveState(events, t).color.value;
const color = (id, time, colorIndex, more) => ({ id, type: 'color', lane: 'colors', time, colorIndex, label: id, ...more });
const cue = (id, time) => ({ id, type: 'cue', time, page: 0, slot: 0 });
const release = (id, time) => ({ id, type: 'release', time });
/** Every event time, the instant before it, and the middle of every gap. */
const probeTimes = (events) => {
  const times = [...new Set([0, ...events.map((ev) => ev.time).filter((t) => t < LEN)])].sort((a, b) => a - b);
  return times.flatMap((t, i) => [t, (t + (times[i + 1] ?? LEN)) / 2, (times[i + 1] ?? LEN) - 1e-6]);
};
/** [chip, start, end] for every held color. */
const held = (events) => colorSpans(events, LEN).map((s) => [s.chip, Number(s.start.toFixed(3)), Number(s.end.toFixed(3))]);
/** Every 0.05s, so an edit's reach can be checked. */
const sameOutside = (before, after, from, to) => {
  for (let i = 0; i < LEN * 20; i++) {
    const t = i / 20 + 0.01;
    if (t >= from && t < to) continue;
    assert.equal(chipAt(after, t), chipAt(before, t), `color at ${t}`);
  }
};

// Blue 5-15, Magenta 15-25, OFF, Purple 35-45 ended by RELEASE ALL, Purple again 50-55 ended by a second press.
const PLAN = [
  release('rel0', 0), cue('look', 0), color('blue', 5, 5), color('mag', 15, 6), color('off', 25, 11),
  color('pur', 35, 7), release('rel', 45), color('pur2', 50, 7), color('pur2again', 55, 7),
];

test('writing the spans back unedited changes nothing', () => {
  assert.deepEqual(applyColorSpans(PLAN, colorSpans(PLAN, LEN), LEN), PLAN);
});

test('writing spans back keeps the color at every time, for random shows', () => {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  for (let run = 0; run < 300; run++) {
    const events = Array.from({ length: 14 }, (_, i) => {
      const time = Math.round(random() * 60) + (random() < 0.3 ? random() * 0.08 : 0);
      return random() < 0.2 ? release(`r${i}`, time) : color(`c${i}`, time, [5, 6, 7, 11][Math.floor(random() * 4)]);
    });
    const next = applyColorSpans(events, colorSpans(events, LEN), LEN);
    for (const t of probeTimes(events)) assert.equal(chipAt(next, t), chipAt(events, t), `run ${run} at ${t}`);
    assert.equal(new Set(next.map((ev) => ev.id)).size, next.length, 'ids stay unique');
  }
});

test('dragging a right edge left releases the rest', () => {
  const next = resizeColorSpan(PLAN, LEN, 'mag', 'end', 20);
  assert.deepEqual(held(next)[1], [6, 15, 20]);
  assert.equal(next.find((ev) => ev.id === 'off').time, 20, 'its own Color OFF moves');
  sameOutside(PLAN, next, 20, 25);
  const blue = resizeColorSpan(PLAN, LEN, 'blue', 'end', 12);
  assert.deepEqual(held(blue).slice(0, 2), [[5, 5, 12], [6, 15, 25]]);
  sameOutside(PLAN, blue, 12, 15);
});

test('dragging an edge over a neighbour trims it, and swallows it when covered', () => {
  assert.deepEqual(held(resizeColorSpan(PLAN, LEN, 'blue', 'end', 18)).slice(0, 2), [[5, 5, 18], [6, 18, 25]]);
  assert.deepEqual(held(resizeColorSpan(PLAN, LEN, 'mag', 'start', 8)).slice(0, 2), [[5, 5, 8], [6, 8, 25]]);
  assert.deepEqual(held(resizeColorSpan(PLAN, LEN, 'mag', 'start', 2))[0], [6, 2, 25]);
});

test('an edge stops at a RELEASE ALL', () => {
  assert.deepEqual(held(resizeColorSpan(PLAN, LEN, 'pur', 'end', 52)), held(PLAN));
  assert.deepEqual(held(resizeColorSpan(PLAN, LEN, 'pur2', 'start', 40))[3], [7, 45, 55]);
});

test('moving a color carries its end, wins where it lands and releases its old place', () => {
  const next = moveEvents(PLAN, new Set(['mag']), 3, LEN);
  assert.deepEqual(held(next).slice(0, 2), [[5, 5, 15], [6, 18, 28]]);
  assert.equal(chipAt(next, 16), 11);
  assert.deepEqual(held(moveEvents(PLAN, new Set(['blue']), 12, LEN)).slice(0, 2), [[6, 15, 17], [5, 17, 27]]);
  // Dropped inside a longer color, both ends of that color stay.
  const inside = [color('long', 0, 5), color('short', 40, 6), color('end', 42, 11)];
  assert.deepEqual(held(moveEvents(inside, new Set(['short']), -20, LEN)), [[5, 0, 20], [6, 20, 22], [5, 22, 40]]);
});

test('a group moves its colors and other events once, together', () => {
  const next = moveEvents(PLAN, new Set(['blue', 'mag', 'off', 'look']), 2, LEN);
  assert.deepEqual(held(next).slice(0, 2), [[5, 7, 17], [6, 17, 27]]);
  assert.equal(next.find((ev) => ev.id === 'look').time, 2);
});

test('moving to another track takes the Color OFF along', () => {
  const next = moveEvents(PLAN, new Set(['mag']), 0, LEN, 'track_5');
  assert.deepEqual(next.filter((ev) => ev.lane === 'track_5').map((ev) => ev.id), ['mag', 'off']);
});

test('deleting a color releases its stretch; deleting its ending lets it run on', () => {
  const gone = deleteEvents(PLAN, new Set(['mag']), LEN);
  assert.deepEqual(held(gone).slice(0, 2), [[5, 5, 15], [7, 35, 45]]);
  sameOutside(PLAN, gone, 15, 25);
  const runsOn = deleteEvents(PLAN, new Set(['off']), LEN);
  assert.deepEqual(held(runsOn)[1], [6, 15, 35]);
  assert.deepEqual(held(deleteEvents(PLAN, new Set(['pur2again']), LEN)).at(-1), [7, 50, 60]);
  assert.deepEqual(deleteEvents(PLAN, new Set(PLAN.map((ev) => ev.id)), LEN), []);
});

test('deleting an ending between two stretches of one color joins them', () => {
  const events = [color('a', 0, 7), color('o', 10, 11), color('b', 20, 7), color('o2', 30, 11)];
  assert.deepEqual(held(deleteEvents(events, new Set(['o']), LEN)), [[7, 0, 30]]);
});

test('dropping a chip fills a released stretch, or a color from there to its end', () => {
  assert.deepEqual(held(placeColor(PLAN, LEN, 0, 28, 'colors').events)[2], [0, 28, 35]);
  assert.deepEqual(held(placeColor(PLAN, LEN, 0, 46, 'colors').events)[3], [0, 46, 50]);
  assert.deepEqual(held(placeColor(PLAN, LEN, 0, 20, 'colors').events).slice(1, 3), [[6, 15, 20], [0, 20, 25]]);
  const off = placeColor(PLAN, LEN, 11, 20);
  assert.deepEqual(held(off.events)[1], [6, 15, 20]);
  assert.equal(chipAt(off.events, 21), 11);
  const same = placeColor(PLAN, LEN, 6, 20);
  assert.ok(same.already);
  assert.deepEqual(same.events, PLAN);
  assert.ok(placeColor(PLAN, LEN, 11, 30).already);
  assert.deepEqual(held(placeColor([], LEN, 3, 10).events), [[3, 10, 60]]);
});

test('swapping a color never toggles a neighbour', () => {
  assert.deepEqual(held(recolorEvent(PLAN, LEN, 'mag', 5))[0], [5, 5, 25]);
  assert.deepEqual(held(recolorEvent(PLAN, LEN, 'mag', 11))[0], [5, 5, 15]);
  assert.deepEqual(held(recolorEvent(PLAN, LEN, 'off', 3))[2], [3, 25, 35]);
  assert.deepEqual(held(recolorEvent(PLAN, LEN, 'pur2', 3)).at(-1), [3, 50, 55]);
});

test('duplicating and pasting keep the length', () => {
  const ids = new Set(['blue']);
  const offset = duplicateOffset(PLAN, ids, LEN, 0.5);
  assert.equal(offset, 10);
  const twice = pasteEvents(PLAN, copyEvents(PLAN, ids, 5, LEN), 5 + offset, LEN);
  assert.deepEqual(held(twice.events)[0], [5, 5, 25], 'the copy joins the original');
  assert.deepEqual(twice.ids, ['blue']);
  const pasted = pasteEvents(PLAN, copyEvents(PLAN, new Set(['mag', 'off']), 15, LEN), 26, LEN);
  assert.deepEqual(held(pasted.events).slice(1, 4), [[6, 15, 25], [6, 26, 36], [7, 36, 45]]);
  assert.equal(pasted.ids.length, 1);
  assert.equal(duplicateOffset(PLAN, new Set(['look']), LEN, 0.5), 0.5);
});

// ---- Placing them on the timeline --------------------------------------------

function layout(laneId, events, more = {}) {
  const spans = buildStateSpans(events, SONG);
  const bands = timelineLayout.buildBandRows(spans);
  const laneOf = (ev) => ev.lane;
  return timelineLayout.computeLaneLayout(laneId, events.filter((ev) => ev.lane === laneId), {
    pxPerSec: 10, songDuration: SONG.duration, bands, homeProps: new Set(['color', 'speed', 'accent']), laneOf, ...more,
  });
}

test('every event keeps one layout item, hidden ones included', () => {
  const events = [...PLAN, color('hidden', 35, 3), color('off2', 28, 11), color('late', 61, 3)]
    .filter((ev) => ev.type === 'color').sort((a, b) => a.time - b.time);
  // `hidden` comes after `pur` in the list, so it is the one that holds.
  const items = new Map(layout('colors', events).items.map((item) => [item.ev.id, item]));
  assert.deepEqual([...items.keys()].sort(), events.map((ev) => ev.id).sort());
  assert.equal(items.get('blue').width, 99);
  assert.equal(items.get('off').shape, 'off');
  assert.equal(items.get('off2').shape, 'restated');
  assert.equal(items.get('pur').shape, 'tick');
  assert.equal(items.get('late').shape, undefined);
});

test('the Color Override lane shows a dashed line before the first color, without a ring', () => {
  const [first, second] = layout('colors', [color('early', 1, 11), color('blue', 5, 5), color('off', 9, 11)]).backdrops;
  assert.deepEqual([first.left, first.segment.ring], [0, null]);
  assert.equal(second.segment.ring, 'plain');
  assert.equal(layout('colors', []).backdrops.length, 1);
});

test('a toggle is a band from on to off, and the event that ends it is a ring', () => {
  const press = (id, time) => ({ id, type: 'accent', accentIndex: 1, lane: 'hits', time });
  const { items } = layout('hits', [press('on', 10), press('off', 14)]);
  assert.deepEqual(items.map((item) => [item.shape, item.width]), [['band', 39], ['off', 14]]);
});

test('a color set on another track is a faint copy on the Color Override lane', () => {
  const events = [color('t5', 5, 5, { lane: 'track_5' })];
  const ghost = layout('colors', events).backdrops.find((item) => item.ghost);
  assert.equal(ghost.segment.label, 'Blue');
  const own = layout('track_5', events, { homeProps: new Set() });
  assert.deepEqual([own.items.length, own.backdrops.length], [1, 0]);
});
