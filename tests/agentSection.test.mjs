// Rewriting a section must never change the lights outside it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { loadElectronModules } from './loadTs.mjs';

const lib = await loadElectronModules(
  [
    'transitionMath', 'kohadaMidi', 'playbackState', 'stateSpans', 'timelineLayout', 'spanCuts', 'songAnalysis', 'beatGrid',
    'audioAnalyzer', 'showValidator', 'showReadiness.mjs', 'midiExporter', 'agent/grid', 'agent/sectionItems', 'agent/readShow',
    'agent/validateSection', 'agent/exportCheck', 'agent/compileSection',
  ],
  'src/lib'
);
const { resolveActiveState, toPlaybackState } = lib.playbackState;
const { openCuts, cutSpan, foldCuts } = lib.spanCuts;
const { buildStateSpans } = lib.stateSpans;
const { buildMidiFileBytes } = lib.midiExporter;
const { createDefaultMidiMap, COLOR_CHIPS } = lib.kohadaMidi;
const { songTimeline, sectionItems, sectionGrid } = lib['agent/sectionItems'];
const { findSection, readSection, checkSong } = lib['agent/readShow'];
const { compileSection } = lib['agent/compileSection'];

const palette = {
  sourcePath: 'venue.asset',
  pages: Array.from({ length: 5 }, (_, page) => ({
    index: page, name: `P${page + 1}`,
    cues: Array.from({ length: 32 }, (_, slot) => ({
      page, slot, row: Math.floor(slot / 8), cueId: `C${page}_${slot}`, name: `LOOK ${page}-${slot}`, empty: slot === 31, fadeBeats: 2,
    })),
    hits: Array.from({ length: 8 }, (_, index) => ({ page, index, cueId: `H${page}_${index}`, name: `HIT ${page}-${index}`, empty: false })),
  })),
};
// 120 BPM: a beat is half a second and a bar two.
const VERSE = { id: 's1', name: 'Verse', start: 0, end: 16 };
const CHORUS = { id: 's2', name: 'Chorus', start: 16, end: 32 };
const OUTRO = { id: 's3', name: 'Outro', start: 32, end: 48 };
const LANES = { cue: 'cues', hit: 'hits', accent: 'hits', color: 'colors' };
const ev = (id, type, time, more) => ({ id, type, time, lane: LANES[type] ?? 'fx', label: id, duration: 1, ...more });
const cue = (id, time, slot = 0, more) => ev(id, 'cue', time, { page: 0, slot, cueId: `C0_${slot}`, ...more });
const color = (id, time, colorIndex) => ev(id, 'color', time, { colorIndex });
const song = (events, more) => ({ id: 'song', kind: 'song', title: 'Song', duration: 48, bpm: 120, sections: [VERSE, CHORUS, OUTRO], events, ...more });
const read = (item, section) => sectionItems(songTimeline(item), section, palette);
/** As agentRun.ts does it. */
const write = (item, { id }, items) => {
  const { section, index, sections } = findSection(item, id);
  return compileSection(item, section, sections[index + 1] ?? null, palette, items);
};
/** Is there anything after the section that has to stay? */
const openEnd = (item, section) => section.end >= item.duration || !openCuts(item.events, item.duration).some((e) => e.time >= section.end);
const at = (bar, beat = 1) => ({ bar, beat });
const fails = (error, text) => (e) => {
  assert.equal(e.failure?.error, error, e.stack);
  if (text) assert.match(JSON.stringify(e.failure), text);
  return true;
};

// ---- What the exported MIDI does ------------------------------------------------

/** The file as [tick, status, note, value], with looks and HITs resolved to page + tile + fade. */
function midi(item) {
  const bytes = buildMidiFileBytes(item);
  let i = 22;
  let tick = 0;
  const raw = [];
  while (i < bytes.length) {
    let delta = 0;
    do delta = delta * 128 + (bytes[i] & 0x7f);
    while (bytes[i++] & 0x80);
    tick += delta;
    if (bytes[i] === 0xff) {
      const type = bytes[i + 1];
      let len = 0;
      i += 2;
      do len = len * 128 + (bytes[i] & 0x7f);
      while (bytes[i++] & 0x80);
      if (type !== 0x2f) raw.push([tick, 0xff, type, bytes.slice(i, i + len).join()]);
      i += len;
    } else {
      raw.push([tick, bytes[i], bytes[i + 1], bytes[i + 2]]);
      i += 3;
    }
  }
  const map = createDefaultMidiMap();
  let page = 0;
  let fade = 3;
  const done = [];
  for (const m of raw) {
    const [, status, note] = m;
    const on = (status & 0xf0) === 0x90;
    if (note === map.pageNext || note === map.pagePrev) page += on ? (note === map.pageNext ? 1 : -1) : 0;
    else if (map.fades.includes(note) && status !== 0xff && (status & 0xf0) !== 0xb0) fade = on ? map.fades.indexOf(note) : fade;
    else {
      if (on && note === map.releaseAll) fade = 3;
      done.push(on && map.tiles.includes(note) ? [...m, page, fade] : on && map.hits.includes(note) ? [...m, page] : m);
    }
  }
  return { raw, done };
}

const tickOf = (item, sec) => Math.round((sec * Math.max(40, Math.min(300, item.bpm || 128)) * 480) / 60);
/** Messages before the section, and from its end on unless `open`. */
const outsideMidi = (list, item, section, open) =>
  list.filter(([tick]) => tick < tickOf(item, section.start) || (tick >= tickOf(item, section.end) && !open));

const settings = (events, t, item) => {
  const state = toPlaybackState(resolveActiveState(events, t, { songBpm: item.bpm }));
  if (state.cue) delete state.cue.label;
  if (state.hit) delete state.hit.label;
  return state;
};

/** The promise, checked with the app's resolver and exporter and none of the code under test. */
function assertOutsideSame(before, after, raw, note = '') {
  const { section } = findSection(before, raw.id);
  const open = openEnd(before, section);
  const [a, b] = [before, after].map((item) => openCuts(item.events, item.duration));
  const outside = (events) => lib.transitionMath.sortShowEvents(events).filter((e) => e.time < section.start || e.time >= section.end).map((e) => (e.cut ? [e.id, e.type, e.time, e.lane] : e));
  assert.deepEqual(outside(b), outside(a), `${note}: an event outside the section changed`);
  const times = new Set([section.end, before.duration]);
  for (const e of [...a, ...b]) for (const d of [0, 0.6]) times.add(e.time + d);
  for (const t of times) {
    if ((t >= section.start && t < section.end) || (open && t >= section.end)) continue;
    assert.deepEqual(settings(b, t, after), settings(a, t, before), `${note}: the lights differ at ${t}`);
  }
  const [x, y] = [midi(before), midi(after)];
  assert.deepEqual(outsideMidi(y.done, after, section, open), outsideMidi(x.done, before, section, open), `${note}: the MIDI export differs`);
  return JSON.stringify(outsideMidi(x.raw, before, section, open)) === JSON.stringify(outsideMidi(y.raw, after, section, open));
}

function rewrite(item, section, items) {
  const result = write(item, section, items);
  const after = { ...item, events: result.events };
  assertOutsideSame(item, after, section);
  return { ...result, after, items: read(after, section) };
}
const short = (items) => items.map((i) => [i.type, i.at.sec, i.color ?? i.cue ?? i.speed ?? i.percent ?? i.what ?? i.hit ?? i.group, i.until?.sec ?? i.until]);

// ---- Cases ------------------------------------------------------------------------

test('writing back what was read changes nothing, with ids and without', () => {
  const events = [
    ev('rel', 'release', 0), cue('v', 0), color('c0', 4, 2), cue('c1', 16, 1, { fadeOverride: 0 }), color('blue', 16, 5), color('off', 20, 11),
    color('red', 22, 0), color('red2', 24, 0), ev('m', 'mute', 17, { muteIndex: 1 }), ev('m2', 'mute', 18, { muteIndex: 1 }),
    ev('b', 'accent', 26, { accentIndex: 1 }), cue('c2', 27, 2), ev('h', 'hit', 28, { page: 1, hitIndex: 3, duration: 0.5 }),
    ev('s', 'accent', 29, { accentIndex: 2, duration: 1 }), ev('sp', 'speed', 27, { speedIndex: 2 }), ev('ma', 'master', 27, { masterValue: 40.4 }),
    cue('o', 32, 3), color('green', 33, 3),
  ];
  const item = song(events);
  for (const section of item.sections) {
    const items = read(item, section);
    for (const sent of [items, items.map(({ id, ...rest }) => rest)]) {
      const result = write(item, section, sent);
      assert.deepEqual([result.added, result.changed, result.removed], [0, 0, 0], JSON.stringify(result));
      assert.equal(result.events, item.events);
    }
  }
});

test('one changed item leaves the events of the others alone', () => {
  const item = song([cue('c1', 16, 1), color('blue', 16, 5), color('blue2', 20, 5), cue('c2', 24, 2), cue('o', 32, 3)]);
  const items = read(item, CHORUS);
  items.find((i) => i.cue === 'C0_2').cue = 'C2_7';
  const { events, changed, added, removed } = rewrite(item, CHORUS, items);
  assert.deepEqual([added, changed, removed], [0, 1, 0]);
  for (const id of ['c1', 'blue', 'blue2', 'o']) assert.ok(events.includes(item.events.find((e) => e.id === id)), id);
  const now = events.find((e) => e.time === 24);
  assert.deepEqual([now.page, now.slot, now.cueId, now.label, now.lane], [2, 7, 'C2_7', 'LOOK 2-7', 'cues']);
});

test('held values that would leak are set back just before the end', () => {
  const item = song([cue('v', 0), color('mag', 4, 6), cue('c', 16), cue('o', 32, 3), color('off', 40, 11)]);
  const { carry, items } = rewrite(item, CHORUS, [
    { at: at(1), type: 'cue', cue: 'C1_4', fade: 'snap' },
    { at: at(1), type: 'color', color: 'Cyan', until: 'next' },
    { at: at(3), type: 'speed', speed: '2.0x' },
    { at: at(3), type: 'master', percent: 50 },
    { at: at(4), type: 'mute', group: 2 },
    { at: at(5), type: 'bpm', bpm: 90 },
    { at: at(5, 2), type: 'hit', hit: 'H0_1', beats: 1 },
  ]);
  assert.equal(carry.length, 5, carry.join());
  assert.match(carry.join('|'), /Color Magenta.*"Outro" is unchanged/);
  assert.ok(items.filter((i) => i.at.sec > 31.9).length >= 3);
});

test('nothing is set back when the next section sets it itself', () => {
  const item = song([cue('c', 16), cue('o', 32, 3), ev('sp', 'speed', 32, { speedIndex: 0 }), color('red', 32, 0)]);
  const { carry } = rewrite(item, CHORUS, [
    { at: at(1), type: 'cue', cue: 'C1_4' }, { at: at(1), type: 'speed', speed: '2x' }, { at: at(1), type: 'color', color: 'blue', until: 'next' },
  ]);
  assert.deepEqual(carry, []);
});

test('the chip the next section presses does not turn off', () => {
  const item = song([cue('c', 16), cue('o', 32, 3), color('blue', 32, 5)]);
  const { carry } = rewrite(item, CHORUS, [{ at: at(1), type: 'color', color: 'Blue', until: 'next' }, { at: at(1), type: 'cue', cue: 'C0_0' }]);
  assert.match(carry.join(), /Color OFF/);
});

test('a Color OFF or a second press folded into the span it ends', () => {
  for (const chip of [11, 5]) {
    // The end is in the section, the start is before it: nothing is said about it, so it is switched off at the end.
    let item = song([cue('v', 0), color('blue', 10, 5), color('end', 20, chip), cue('o', 32, 3), color('g', 40, 3)]);
    let result = rewrite(item, CHORUS, []);
    assert.equal(result.removed, 1);
    assert.match(result.carry.join(), /Color OFF/);
    // The start is in the section and the end after it: the end still has something to end.
    item = song([cue('c', 16), color('blue', 20, 5), cue('o', 32, 3), color('end', 36, chip), color('g', 40, 3)]);
    result = rewrite(item, CHORUS, [{ at: at(1), type: 'cue', cue: 'C0_9' }]);
    assert.match(result.carry.join(), /Color Blue/);
    result = rewrite(item, CHORUS, [{ at: at(1), type: 'cue', cue: 'C0_9' }, { at: at(2), type: 'color', color: 'Blue', until: at(3) }]);
    assert.match(result.carry.join(), /Color Blue/);
    // Both in it.
    item = song([cue('c', 16), color('blue', 20, 5), color('end', 24, chip), cue('o', 32, 3), color('g', 40, 5)]);
    result = rewrite(item, CHORUS, read(item, CHORUS).map((i) => (i.type === 'color' ? { ...i, color: 'Red' } : i)));
    assert.deepEqual(short(result.items).filter((i) => i[0] === 'color'), [['color', 20, 'Red', 24]]);
  }
});

test('a Color OFF that does nothing further on stays where it is', () => {
  const item = song([cue('c', 16), cue('o', 32, 3), color('idle', 36, 11), color('red', 38, 0), color('red2', 40, 0)]);
  const { events } = rewrite(item, CHORUS, [{ at: at(1), type: 'cue', cue: 'C0_9' }, { at: at(1), type: 'color', color: 'Pink', until: 'next' }]);
  assert.ok(events.some((e) => e.id === 'idle'));
});

test('an unchanged value that runs past the end stays one value', () => {
  const item = song([cue('c', 16), color('blue', 18, 5), cue('o', 32, 3), color('end', 40, 11), ev('m', 'mute', 20, { muteIndex: 0 }), ev('m2', 'mute', 44, { muteIndex: 0 })]);
  const items = read(item, CHORUS);
  assert.equal(items.filter((i) => i.runsOn).length, 2);
  const { events, carry } = rewrite(item, CHORUS, [...items, { at: at(5), type: 'cue', cue: 'C1_1' }]);
  assert.deepEqual(carry, []);
  assert.equal(events.length, item.events.length + 1);
});

test('cuts stored on an event in an earlier section survive, in and after the section', () => {
  for (const [type, more, change] of [
    ['color', { colorIndex: 5 }, { type: 'color', color: 'Red', until: at(4) }],
    ['speed', { speedIndex: 2 }, { type: 'speed', speed: '0.5x' }],
    ['mute', { muteIndex: 1 }, { type: 'off', what: 'mute 2' }],
  ]) {
    let events = [cue('v', 0), ev('held', type, 4, more), cue('c', 16), cue('o', 32, 3)];
    for (const time of [8, 20, 36]) events = cutSpan(events, events.find((e) => e.id === 'held'), { start: 4, end: 48 }, time).events;
    const item = song(foldCuts(events, events).events);
    assert.equal(item.events.find((e) => e.id === 'held').cuts.length, 3);
    // Untouched part: the three cuts are still on the first event.
    let result = rewrite(item, CHORUS, [...read(item, CHORUS), { at: at(7), type: 'cue', cue: 'C1_1' }]);
    assert.equal(result.events.find((e) => e.id === 'held').cuts.length, 3, type);
    // Changed in the section: the one after it is still a cut.
    result = rewrite(item, CHORUS, [{ at: at(1), type: 'cue', cue: 'C1_1' }, { at: at(2), ...change }]);
    const parts = openCuts(result.events, 48).filter((e) => e.cut).map((e) => e.time);
    assert.deepEqual([parts.includes(8), parts.includes(36)], [true, true], `${type} ${parts}`);
  }
});

test('a value cut in this section can change in one part', () => {
  let events = [cue('c', 16), color('blue', 18, 5), color('off', 26, 11), cue('o', 32, 3)];
  events = cutSpan(events, events[1], { start: 18, end: 26 }, 22).events;
  const item = song(foldCuts(events, events).events);
  const items = read(item, CHORUS);
  const result = rewrite(item, CHORUS, items.map((i) => (i.part ? { ...i, color: 'Red' } : i)));
  assert.deepEqual(short(result.items).filter((i) => i[0] === 'color'), [['color', 18, 'Blue', 'next'], ['color', 22, 'Red', 26]]);
  // Leaving the later part out ends the value at the cut.
  const half = rewrite(item, CHORUS, items.filter((i) => !i.part));
  assert.deepEqual(short(half.items).filter((i) => i[0] === 'color'), [['color', 18, 'Blue', 22]]);
});

test('WHITE, BLACKOUT and mutes become presses', () => {
  const item = song([cue('c', 16), cue('o', 32, 3), ev('b', 'accent', 36, { accentIndex: 1 }), cue('o2', 40)]);
  let result = rewrite(item, CHORUS, [
    { at: at(1), type: 'cue', cue: 'C0_9' }, { at: at(2), type: 'blackout', until: 'nextCue' }, { at: at(3), type: 'cue', cue: 'C0_8' },
    { at: at(4), type: 'white', until: at(5) }, { at: at(5), type: 'blackout', until: at(6) }, { at: at(6), type: 'mute', group: 3, until: at(7) },
  ]);
  assert.deepEqual(short(result.items).slice(1), [
    ['blackout', 18, undefined, 'nextCue'], ['cue', 20, 'C0_8', undefined], ['white', 22, undefined, 'next'], ['blackout', 24, undefined, 26], ['mute', 26, 3, 28],
  ]);
  assert.deepEqual(result.warnings, []);
  // A blackout left on is only cleared by the next section's cue, which does it anyway.
  result = rewrite(item, CHORUS, [{ at: at(1), type: 'cue', cue: 'C0_9' }, { at: at(7), type: 'blackout' }]);
  assert.deepEqual(result.carry, []);
  // The cue inside it ends it: pressing again would switch it on.
  result = rewrite(item, CHORUS, [{ at: at(1), type: 'blackout', until: at(4) }, { at: at(2), type: 'cue', cue: 'C0_9' }]);
  assert.match(result.warnings.join(), /already off/);
  assert.equal(result.events.filter((e) => e.type === 'accent').length, 2);
});

test('a next section without a cue of its own keeps the look it had', () => {
  const item = song([cue('c', 16), cue('last', 24, 6, { fadeOverride: 2 }), ev('x', 'speed', 34, { speedIndex: 0 })]);
  assert.throws(() => write(item, CHORUS, [{ at: at(1), type: 'cue', cue: 'C0_9' }]), fails('carry_unresolved', /C0_6 at bar 5 beat 1 with fade slow/));
  rewrite(item, CHORUS, [{ at: at(1), type: 'cue', cue: 'C0_9' }, { at: at(5), type: 'cue', cue: 'C0_6', fade: 'slow' }]);
  const none = song([cue('v', 0), ev('x', 'speed', 34, { speedIndex: 0 })]);
  assert.throws(() => write(none, CHORUS, [{ at: at(1), type: 'cue', cue: 'C0_9' }]), fails('carry_unresolved', /cannot have cues/));
});

test('holds and tempo taps stay inside the section', () => {
  const item = song([cue('c', 16), cue('o', 32, 3), ev('h', 'hit', 31, { page: 0, hitIndex: 0, duration: 3 }), ev('h2', 'hit', 33, { page: 0, hitIndex: 0, duration: 1 })]);
  assert.throws(() => write(item, CHORUS, [{ at: at(8, 4), type: 'hit', hit: 'H0_2', beats: 2 }]), fails('bad_item', /1 beats|0\.99/));
  assert.throws(() => write(item, CHORUS, [{ at: at(8, 3), type: 'bpm', bpm: 100 }]), fails('bad_item', /tapped/));
  assert.throws(() => write(item, CHORUS, [{ at: at(1), type: 'cue', cue: 'C0_0' }]), fails('carry_unresolved', /goes on into/));
  rewrite(item, CHORUS, read(item, CHORUS).filter((i) => i.type !== 'cue'));
});

test('a tempo item stays unless another one is sent', () => {
  const item = song([ev('t', 'bpm', 16, { bpm: 60 }), cue('c', 16), cue('o', 32, 3)]);
  let result = rewrite(item, CHORUS, [{ at: at(2), type: 'cue', cue: 'C0_9' }]);
  assert.match(result.carry.join(), /BPM 60/);
  assert.equal(result.items.find((i) => i.type === 'cue').at.sec, 20, 'bar 2 at 60 BPM');
  result = rewrite(item, CHORUS, [{ at: at(1), type: 'bpm', bpm: 120 }, { at: at(2), type: 'cue', cue: 'C0_9' }]);
  assert.equal(result.items.find((i) => i.type === 'cue').at.sec, 18);
  assert.match(result.carry.join(), /BPM 60 at bar/);
});

test('the last section of a song may end as it likes', () => {
  const item = song([cue('c', 16), cue('o', 32, 3)]);
  const result = rewrite(item, OUTRO, [{ at: at(1), type: 'cue', cue: 'C1_9' }, { at: at(2), type: 'speed', speed: '2.0x' }, { at: at(8, 4), type: 'hit', hit: 'H0_2', beats: 4 }]);
  assert.deepEqual(result.carry, []);
});

// The app stores a track's length to 0.01 s, and the end of the last section as it is.
const SHORT = [VERSE, CHORUS, { ...OUTRO, end: 47.9961 }];
/** Every section sets what it needs itself. What it leaves out is whatever runs into it. */
const DESIGN = {
  s1: [{ at: at(1), type: 'release' }, { at: at(1), type: 'cue', cue: 'C0_1' }, { at: at(1), type: 'master', percent: 30 }, { at: at(3), type: 'color', color: 'Purple' }],
  s2: [{ at: at(1), type: 'cue', cue: 'C1_2' }, { at: at(1), type: 'speed', speed: '2.0x' }, { at: at(1), type: 'color', color: 'Blue' }, { at: at(1), type: 'master', percent: 100 }, { at: at(4), type: 'mute', group: 2, until: at(6) }, { at: at(5), type: 'cue', cue: 'C1_3' }],
  s3: [{ at: at(1), type: 'cue', cue: 'C2_4' }, { at: at(1), type: 'speed', speed: '1.0x' }, { at: at(1), type: 'color', color: 'Red' }, { at: at(8), type: 'master', percent: 0 }],
};

test('an empty song can be written in any order, and ends up the same when each section sets its own values', () => {
  for (const sections of [[VERSE, CHORUS, OUTRO], SHORT]) {
    const lights = [];
    for (const order of [['s1', 's2', 's3'], ['s3', 's2', 's1'], ['s2', 's3', 's1'], ['s3', 's1', 's2']]) {
      let item = song([], { sections });
      for (const id of order) {
        // With only the last section written, the one before it has to come first.
        if (order.join() === 's3,s1,s2' && id === 's1') {
          assert.throws(() => write(item, VERSE, DESIGN.s1), fails('carry_unresolved', /Or write \\"Chorus\\" \(section id s2\) first/));
          item = rewrite(item, CHORUS, DESIGN.s2).after;
        }
        item = rewrite(item, sections.find((s) => s.id === id), DESIGN[id]).after;
      }
      lights.push([0, 1, 5, 15.9, 16, 20, 23, 31.9, 32, 40, 47, 48].map((t) => {
        const state = settings(item.events, t, item);
        return [state.cue?.page, state.cue?.slot, state.colorIndex, state.masterValue, state.speedIndex, state.mutes];
      }));
      assert.equal(checkSong({ show: { items: [item] }, palette, projectOpen: true }, 'song').errors, 0);
    }
    for (const other of lights.slice(1)) assert.deepEqual(other, lights[0]);
  }
});

test('front to back, nothing is set back and the answer says that the end runs on', () => {
  const first = rewrite(song([], { sections: SHORT }), VERSE, DESIGN.s1);
  assert.equal(first.events.length, DESIGN.s1.length);
  assert.match(first.carry.join('|'), /^Nothing is placed after this section.*from "Chorus" to the end of the song\.$/);
  const second = rewrite(first.after, CHORUS, DESIGN.s2);
  assert.match(second.carry.join('|'), /^Nothing is placed.*"Outro".*Until now C0_1 ran on there\.$/);
  assert.deepEqual(rewrite(second.after, SHORT[2], DESIGN.s3).carry, []);
});

test('one event later in the song is enough to protect it', () => {
  const colder = [{ at: at(1), type: 'cue', cue: 'C1_4' }];
  for (const late of [ev('sp', 'speed', 40, { speedIndex: 0 }), color('c', 47.5, 3)]) {
    const item = song([cue('v', 0), late]);
    assert.throws(() => write(item, VERSE, colder), fails('carry_unresolved', /Keep C0_0.*Or write \\"Chorus\\"/));
    const { carry } = rewrite(item, VERSE, [...read(item, VERSE), { at: at(2), type: 'master', percent: 20 }]);
    assert.match(carry.join(), /Master 100%.*"Chorus" is unchanged/);
  }
  // A later part of a cut value is something that was placed there too.
  let events = [cue('v', 0), ev('sp', 'speed', 4, { speedIndex: 2 })];
  events = cutSpan(events, events[1], { start: 4, end: 48 }, 36).events;
  const cut = song(foldCuts(events, events).events);
  assert.throws(() => write(cut, VERSE, colder), fails('carry_unresolved', /Keep C0_0/));
});

test('a refusal names a next step that works', () => {
  const start = song([cue('o', 40, 3)]);
  const items = [{ at: at(1), type: 'cue', cue: 'C1_4' }];
  let item = start;
  const todo = ['s1'];
  let steps = 0;
  while (todo.length) {
    assert.ok(++steps < 10);
    try {
      const section = item.sections.find((s) => s.id === todo.at(-1));
      item = rewrite(item, section, [...items, ...read(item, section)]).after;
      todo.pop();
    } catch (error) {
      if (!error.failure) throw error;
      assert.doesNotMatch(error.failure.message, /rest of the song/);
      todo.push(error.failure.message.match(/section id (\w+)\) first, with a cue at bar 1 beat 1/)[1]);
    }
  }
  assert.equal(steps, 5, 'Verse, Chorus, Outro, Chorus, Verse');
  // Events after the last section belong to none, so no tool can get at them.
  const tail = song([cue('late', 46, 2)], { sections: [VERSE, { ...CHORUS, end: 40 }] });
  assert.throws(() => write(tail, CHORUS, items), (e) => {
    assert.match(e.failure.message, /ask the owner/);
    assert.doesNotMatch(e.failure.message, /Or write|first/);
    return true;
  });
});

test('a last section a few ms off the end of the track is still the last', () => {
  for (const end of [47.9958, 47.9993, 48, 48.0033]) {
    const last = { ...OUTRO, end };
    for (const events of [[], [cue('c', 16), cue('own', 34, 5)]]) {
      const item = song(events, { sections: [VERSE, CHORUS, last] });
      // The look placed by hand stays, and the master goes down for the end: it must not come up again.
      const result = rewrite(item, last, [...read(item, last), ...(events.length ? [] : [{ at: at(1), type: 'cue', cue: 'C0_5' }]), { at: at(7), type: 'master', percent: 0 }, { at: at(8, 4), type: 'hit', hit: 'H0_2', beats: 2 }]);
      assert.deepEqual(result.carry, [], String(end));
      assert.deepEqual(result.events.filter((e) => e.type === 'master').map((e) => e.masterValue), [0]);
      assert.equal(settings(result.events, 47.999, item).masterValue, 0);
    }
  }
  // An uncovered end that is longer, with nothing in it, is no reason to set anything back either.
  const early = { ...OUTRO, end: 44 };
  assert.deepEqual(rewrite(song([cue('c', 16)], { sections: [VERSE, CHORUS, early] }), early, [{ at: at(2), type: 'master', percent: 0 }]).carry, []);
});

test('sections that miss each other by a hair are read as touching', () => {
  const sections = [{ ...VERSE, start: 0.004, end: 15.996 }, { ...CHORUS, end: 32.003 }, OUTRO];
  const item = song([cue('v', 0), color('hair', 15.998, 3), cue('c', 16), cue('o', 32, 3)], { sections });
  const view = { show: { items: [item] }, palette, projectOpen: true };
  const starts = sections.map(({ id }) => readSection(view, 'song', id)).map((s) => [s.startSec, s.endSec, s.items.filter((i) => i.type === 'cue').length]);
  assert.deepEqual(starts, [[0, 16, 1], [16, 32, 1], [32, 48, 1]]);
  assert.equal(readSection(view, 'song', 's1').totalItems, 2);
  rewrite(item, sections[0], [{ at: at(1), type: 'cue', cue: 'C1_1' }, ...read(item, findSection(item, 's1').section).filter((i) => i.type === 'color')]);
  // Anything wider is a real gap.
  const gap = song([], { sections: [{ ...VERSE, end: 15.9 }, CHORUS, OUTRO] });
  assert.equal(findSection(gap, 's1').section.end, 15.9);
});

test('everything wrong is named, and nothing is guessed', () => {
  const item = song([cue('c', 16), cue('o', 32, 3), color('col', 17, 2)]);
  const bad = [
    [{ at: at(1), type: 'cue', cue: 'LOOK 0-33' }, 'unknown_cue', /Closest: C/],
    [{ at: at(1), type: 'cue', cue: 'C0_31' }, 'unknown_cue', /No cue/],
    [{ at: at(1), type: 'cue', cue: 'C4_1' }, 'unknown_cue', /operator/],
    [{ at: at(1), type: 'cue', cue: 'C0_1', fade: 'medium' }, 'bad_item', /snap, fast, slow/],
    [{ at: at(1), type: 'hit', hit: 'BOOM' }, 'unknown_hit', /No HIT/],
    [{ at: at(1), type: 'color', color: 'Teal' }, 'bad_item', /Cyan/],
    [{ at: at(1), type: 'speed', speed: '3x' }, 'bad_item', /0\.5x/],
    [{ at: at(1), type: 'master', percent: 130 }, 'bad_item', /0 to 100/],
    [{ at: at(1), type: 'mute', group: 5 }, 'bad_item', /group/],
    [{ at: at(9), type: 'cue', cue: 'C0_1' }, 'bad_item', /8 bars/],
    [{ at: at(1, 5), type: 'cue', cue: 'C0_1' }, 'bad_item', /beat/],
    [{ at: at(1), type: 'strobe', beats: 9 }, 'bad_item', /4 s/],
    [{ at: at(2), type: 'color', color: 'Red', until: at(1) }, 'bad_item', /after/],
    [{ at: at(1), type: 'laser' }, 'bad_item', /Types:/],
    [{ at: at(1), type: 'other' }, 'bad_item', /unchanged/],
    [{ at: at(8, 4.999), type: 'speed', speed: '2x' }, 'bad_item', /Too close/],
  ];
  for (const [input, code, text] of bad) assert.throws(() => write(item, CHORUS, [input]), fails(code, text), JSON.stringify(input));
  try {
    write(item, CHORUS, bad.map(([input]) => input));
    assert.fail();
  } catch (error) {
    assert.equal(error.failure.problems.length, 12);
    assert.equal(error.failure.problems[1].item, 2);
  }
  assert.throws(
    () => write(item, CHORUS, [{ at: at(1), type: 'color', color: 'Red', until: at(4) }, { at: at(3), type: 'color', color: 'Blue', until: 'next' }]),
    fails('overlap', /still on when item 2/)
  );
  assert.throws(() => write(item, CHORUS, [{ at: at(1), type: 'cue', cue: 'C0_1' }, { at: at(1), type: 'cue', cue: 'C0_2' }]), fails('overlap'));
});

// ---- At random ----------------------------------------------------------------------

function randomFrom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

/** Some of what is there, some of it changed, some new. */
function randomItems(item, section, looks, random) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  const grid = sectionGrid(songTimeline(item), section);
  const bars = Math.max(1, Math.floor(grid.bars));
  const place = () => ({ bar: 1 + Math.floor(random() * bars), beat: 1 + Math.floor(random() * 8) / 2 });
  const until = (from) => (random() < 0.4 ? 'next' : { bar: Math.min(bars, from.bar + Math.floor(random() * 3)), beat: 4.5 });
  const make = () => {
    const from = place();
    const type = pick(['cue', 'cue', 'hit', 'color', 'color', 'speed', 'master', 'mute', 'white', 'blackout', 'strobe', 'off', 'release', 'bpm']);
    return {
      cue: () => ({ at: from, type, cue: pick(looks.cues), ...(random() < 0.5 ? { fade: pick(['snap', 'fast', 'slow', 'default']) } : {}) }),
      hit: () => ({ at: from, type, hit: pick(looks.hits), beats: pick([0.5, 1, 2]) }),
      strobe: () => ({ at: from, type, beats: 1 }),
      color: () => ({ at: from, type, color: COLOR_CHIPS[Math.floor(random() * 11)].name, until: until(from) }),
      speed: () => ({ at: from, type, speed: pick(['0.5x', '1.0x', '2.0x']) }),
      master: () => ({ at: from, type, percent: Math.floor(random() * 101) }),
      mute: () => ({ at: from, type, group: 1 + Math.floor(random() * 4), until: until(from) }),
      white: () => ({ at: from, type, until: until(from) }),
      blackout: () => ({ at: from, type, until: until(from) }),
      off: () => ({ at: from, type, what: pick(['color', 'white', 'blackout', 'mute 1', 'mute 3']) }),
      release: () => ({ at: from, type }),
      bpm: () => ({ at: { bar: 1, beat: 1 }, type, bpm: 60 + Math.floor(random() * 120) }),
    }[type]();
  };
  const keep = pick([0, 0.5, 0.9]);
  const list = read(item, section).filter(() => random() < keep).map((i) => (i.color && random() < 0.3 ? { ...i, color: 'Cyan' } : i));
  return [...list, ...Array.from({ length: Math.floor(random() * 8) }, make)];
}

/** Rewrites `rounds` times, dropping the items that are refused, as an agent would. */
function hammer(item, looks, random, rounds, chosen) {
  const tally = { written: 0, refused: 0, sameBytes: 0 };
  for (let round = 0; round < rounds; round++) {
    const section = chosen ?? item.sections[Math.floor(random() * item.sections.length)];
    let items = randomItems(item, section, looks, random);
    const frozen = JSON.stringify(item);
    for (let attempt = 0; attempt < 12; attempt++) {
      let result;
      try {
        result = write(item, section, items);
      } catch (error) {
        assert.ok(error.failure, error.stack);
        const drop = new Set((error.failure.problems ?? []).map((p) => p.item).filter(Boolean));
        if (!drop.size) {
          assert.equal(error.failure.error, 'carry_unresolved');
          tally.refused++;
          const why = error.failure.message.replace(/^.*Nothing was written\. /, '').replace(/"[^"]*"|\d[\d.]*|C\d_\d+/g, '_').slice(0, 70);
          (tally.why ??= {})[why] = (tally.why[why] ?? 0) + 1;
          break;
        }
        items = items.filter((_, i) => !drop.has(i + 1));
        continue;
      }
      assert.equal(JSON.stringify(item), frozen, 'the input was changed');
      const after = { ...item, events: result.events };
      const note = `${item.title} / ${section.name} round ${round} ${JSON.stringify(items)}`;
      if (assertOutsideSame(item, after, section, note)) tally.sameBytes++;
      const again = write(after, section, read(after, section));
      assert.deepEqual([again.added, again.changed, again.removed], [0, 0, 0], `${note}: reading it back is not what is there ${JSON.stringify(read(after, section))}`);
      tally.written++;
      item = after; // the next rewrite goes on top of this one
      break;
    }
  }
  return tally;
}
const looksOf = (from) => ({
  cues: from.pages.slice(0, 4).flatMap((page) => page.cues).filter((c) => !c.empty).map((c) => c.cueId),
  hits: from.pages.slice(0, 4).flatMap((page) => page.hits).map((h) => h.cueId),
});

test('random rewrites of a tangled song change nothing outside the section', () => {
  const total = { written: 0, refused: 0 };
  for (let seed = 1; seed <= 60; seed++) {
    const random = randomFrom(seed * 7919);
    const types = ['cue', 'color', 'color', 'speed', 'master', 'mute', 'accent', 'accent', 'hit', 'release', 'bpm'];
    let events = Array.from({ length: 30 }, (_, i) => {
      const type = types[Math.floor(random() * types.length)];
      const n = Math.floor(random() * 12);
      return ev(`e${i}`, type, Math.round(random() * 95) / 2, {
        colorIndex: n, speedIndex: n % 3, masterValue: n * 9, muteIndex: n % 4, accentIndex: n % 3, page: n % 4, slot: n, hitIndex: n % 8,
        bpm: 80 + n * 8, duration: 0.5 + (n % 3), ...(type === 'cue' ? { cueId: `C${n % 4}_${n}` } : {}),
      });
    }).sort((a, b) => a.time - b.time);
    for (let i = 0; i < 6; i++) {
      const span = Object.values(buildStateSpans(events, { duration: 48, songBpm: 120 })).flat(2).filter((s) => s.kind === 'set' && s.value !== false && s.source && !['cue', 'hit'].includes(s.source.type))[i * 2];
      const cut = span && cutSpan(events, span.source, span, (span.start + span.end) / 2);
      if (cut) events = cut.events;
    }
    const item = song(foldCuts(events, events).events, { title: `seed ${seed}` });
    const tally = hammer(item, looksOf(palette), random, 12);
    total.written += tally.written;
    total.refused += tally.refused;
  }
  assert.ok(total.written > 200, JSON.stringify(total));
});

// The owner's own show, when a copy is given: KSS_SHOW=<show.kshow.json> node --test tests/agentSection.test.mjs
const file = process.env.KSS_SHOW;
test('random rewrites of every section of the real show', { skip: !file || !existsSync(file) ? 'set KSS_SHOW' : false }, (t) => {
  const show = JSON.parse(readFileSync(file, 'utf8'));
  // KSS_PART=1/4 runs a quarter of the songs, so parts can run next to each other.
  const [part, parts] = (process.env.KSS_PART ?? '1/1').split('/').map(Number);
  const songs = show.items.filter((i) => i.kind === 'song').filter((_, i) => i % parts === part - 1);
  const total = { sections: 0, written: 0, refused: 0, sameBytes: 0 };
  songs.forEach((raw, n) => {
    const item = { ...raw, events: lib.transitionMath.migrateFadeEventsToCues(raw.events) };
    const random = randomFrom(n * 31 + part * 1009);
    for (const section of item.sections) {
      const tally = hammer(item, looksOf(palette), random, 3, section);
      total.sections++;
      for (const key of ['written', 'refused', 'sameBytes']) total[key] += tally[key];
      for (const [why, count] of Object.entries(tally.why ?? {})) total[why] = (total[why] ?? 0) + count;
    }
  });
  t.diagnostic(JSON.stringify(total));
  assert.ok(total.written > total.sections);
});
