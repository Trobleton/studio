// What an agent is told about a show must be what the timeline shows and the lights do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadElectronModules } from './loadTs.mjs';

const lib = await loadElectronModules(
  [
    'transitionMath', 'kohadaMidi', 'playbackState', 'stateSpans', 'timelineLayout', 'spanCuts', 'songAnalysis', 'beatGrid',
    'audioAnalyzer', 'showValidator', 'showReadiness.mjs', 'agent/grid', 'agent/sectionItems', 'agent/readShow',
  ],
  'src/lib'
);
const { resolveActiveState } = lib.playbackState;
const { tempoGrid } = lib['agent/grid'];
const { songTimeline, sectionItems, carriedInto, sectionRev, itemHandle } = lib['agent/sectionItems'];
const { getShow, getSong, readSection, listCues, checkSong, placeToShow } = lib['agent/readShow'];

const ROWS = ['AMBIENT', 'BUILD', 'DROP', 'GROOVE'];
const palette = {
  sourcePath: 'C:/private/venue.asset',
  showName: 'Venue',
  pages: Array.from({ length: 5 }, (_, page) => ({
    index: page,
    name: page === 4 ? 'BAND' : `PAGE ${page + 1}`,
    cues: Array.from({ length: 32 }, (_, slot) => ({
      page, slot, row: Math.floor(slot / 8), col: slot % 8, category: ROWS[Math.floor(slot / 8)],
      cueId: `C${page}_${slot}`, name: `LOOK ${page}-${slot}`, empty: slot === 31, fadeBeats: 2, behaviorSummary: slot % 2 ? 'Strobe 10Hz' : 'Static',
      sprite: { guid: 'private-guid' },
    })),
    hits: Array.from({ length: 8 }, (_, index) => ({ page, index, cueId: `H${page}_${index}`, name: `HIT ${index}`, empty: false, fadeBeats: 0 })),
  })),
};
// 120 BPM: a beat is half a second and a bar two.
const VERSE = { id: 'sec_1', name: 'Verse', role: 'clean-verse', start: 0, end: 16, notes: 'keep it lonely' };
const CHORUS = { id: 'sec_2', name: 'Chorus', role: 'chorus', start: 16, end: 32 };
const OUTRO = { id: 'sec_3', name: 'Outro', role: 'outro', start: 32, end: 40 };
const ev = (id, type, time, more) => ({ id, type, time, label: id, ...more });
const song = (events, more) => ({
  id: 'song_1', kind: 'song', title: 'Song', duration: 40, bpm: 120, audioPath: 'C:/private/song.mp3', sections: [VERSE, CHORUS, OUTRO], events, ...more,
});
const view = (items, more) => ({
  show: { id: 'show', title: 'My Show', items, activeItemId: items[0]?.id }, palette, projectOpen: true, dirty: false, playing: false, ...more,
});
const items = (events, section, more) => sectionItems(songTimeline(song(events, more)), section, palette);
const only = (events, section) => {
  const list = items(events, section);
  assert.equal(list.length, 1, JSON.stringify(list));
  return list[0];
};
const code = (expected) => (error) => error.failure?.error === expected;

test('positions are bars and beats from the section start', () => {
  const grid = tempoGrid([], 120, 40, CHORUS);
  assert.deepEqual(grid.position(16), { bar: 1, beat: 1, sec: 16 });
  assert.deepEqual(grid.position(18.25), { bar: 2, beat: 1.5, sec: 18.25 });
  assert.equal(grid.bars, 8);
  // Never "beat 5".
  assert.deepEqual(grid.position(17.9999999), { bar: 2, beat: 1, sec: 18 });
  assert.equal(tempoGrid([], null, 40, CHORUS).bpm, null);
  assert.deepEqual(tempoGrid([], null, 40, CHORUS).position(20), { sec: 20 });
});

test('the grid uses the tempo in force, and a change inside the section starts a new stretch', () => {
  const events = [ev('a', 'bpm', 4, { bpm: 60 }), ev('b', 'bpm', 20, { bpm: 240 })];
  const grid = tempoGrid(events, 120, 40, CHORUS);
  assert.equal(grid.bpm, 60);
  assert.deepEqual(grid.changes, [{ sec: 20, bpm: 240 }]);
  assert.deepEqual(grid.position(20), { bar: 2, beat: 1, sec: 20 }); // 4 beats of a second
  assert.deepEqual(grid.position(21), { bar: 3, beat: 1, sec: 21 }); // 4 beats of a quarter
  for (const time of [0, 3, 4, 16, 20, 39]) {
    const at = { start: time, end: time + 0.5 };
    assert.equal(tempoGrid(events, 120, 40, at).bpm, resolveActiveState(events, time, { songBpm: 120 }).bpm.value);
  }
});

test('a color says where it ends and why', () => {
  const blue = ev('blue', 'color', 16, { colorIndex: 5 });
  assert.deepEqual(only([blue], CHORUS), {
    id: itemHandle('song_1', 'blue'), at: { bar: 1, beat: 1, sec: 16 }, type: 'color', color: 'Blue', until: 'songEnd', endSec: 40, runsOn: true,
  });
  // Color OFF is folded into the color it ends.
  let item = only([blue, ev('off', 'color', 20, { colorIndex: 11 })], CHORUS);
  assert.deepEqual([item.until, item.endSec, item.runsOn], [{ bar: 3, beat: 1, sec: 20 }, undefined, undefined]);
  // The same chip again switches it off.
  item = only([blue, ev('again', 'color', 20, { colorIndex: 5 })], CHORUS);
  assert.deepEqual([item.until.sec, item.endedBySecondPress], [20, true]);
  // Another color takes over.
  const [first, second] = items([blue, ev('red', 'color', 20, { colorIndex: 0 })], CHORUS);
  assert.deepEqual([first.until, first.endSec, second.color], ['next', 20, 'Red']);
  // RELEASE ALL is an item of its own.
  const released = items([blue, ev('rel', 'release', 20)], CHORUS);
  assert.deepEqual(released.map((i) => i.type), ['color', 'release']);
  assert.equal(released[0].until, 'release');
});

test('a value that is switched off in a later section runs on, and shows there as "off"', () => {
  const events = [ev('blue', 'color', 16, { colorIndex: 5 }), ev('off', 'color', 34, { colorIndex: 11 })];
  const item = only(events, CHORUS);
  assert.deepEqual([item.until.sec, item.runsOn], [34, true]);
  const off = only(events, OUTRO);
  assert.deepEqual([off.type, off.what, off.noEffect], ['off', 'color', undefined]);
  // With nothing on, an OFF does nothing.
  assert.equal(only([ev('off', 'color', 34, { colorIndex: 11 })], OUTRO).noEffect, true);
});

test('mutes, WHITE and BLACKOUT are spans, not presses', () => {
  const mute = [ev('m', 'mute', 17, { muteIndex: 2 }), ev('m2', 'mute', 18, { muteIndex: 2 })];
  let item = only(mute, CHORUS);
  assert.deepEqual([item.type, item.group, item.until.sec], ['mute', 3, 18]);

  const black = (time, id = `b${time}`) => ev(id, 'accent', time, { accentIndex: 1 });
  item = only([black(17), black(18)], CHORUS);
  assert.deepEqual([item.type, item.until.sec], ['blackout', 18]);
  // A cue clears it, so the next press is a new blackout that lasts.
  const three = items([black(17), ev('c', 'cue', 18, { page: 0, slot: 1 }), black(19)], CHORUS);
  assert.deepEqual(three.map((i) => [i.type, i.until]), [['blackout', 'nextCue'], ['cue', undefined], ['blackout', 'songEnd']]);
  // WHITE replaces BLACKOUT.
  const swap = items([black(17), ev('w', 'accent', 18, { accentIndex: 0 })], CHORUS);
  assert.deepEqual(swap.map((i) => [i.type, i.until]), [['blackout', 'next'], ['white', 'songEnd']]);
});

test('cues come from the page and slot that is sent; missing ones say so', () => {
  const list = items(
    [
      ev('a', 'cue', 16, { page: 1, slot: 3, cueId: 'OLD_NAME', fadeOverride: 0 }),
      ev('b', 'cue', 20, { page: 0, slot: 31, cueId: 'GONE' }),
      ev('h', 'hit', 21, { page: 0, hitIndex: 2, duration: 9 }),
      ev('s', 'accent', 26, { accentIndex: 2, duration: 1 }),
    ],
    CHORUS
  );
  assert.deepEqual([list[0].cue, list[0].name, list[0].fade, list[0].endSec], ['C1_3', 'LOOK 1-3', 'snap', 20]);
  assert.deepEqual([list[1].cue, list[1].missing, list[1].runsOn], ['GONE', true, true]);
  assert.deepEqual([list[2].hit, list[2].beats], ['H0_2', 8]); // Kohada LX ends a hold after 4 s
  assert.deepEqual([list[3].type, list[3].beats], ['strobe', 2]);
});

test('items that do nothing are marked', () => {
  const same = items([ev('a', 'speed', 16, { speedIndex: 0 }), ev('b', 'speed', 16, { speedIndex: 2 })], CHORUS);
  assert.deepEqual(same.map((i) => i.noEffect), [true, undefined]);
  const held = items([ev('h1', 'hit', 16, { duration: 2 }), ev('h2', 'hit', 17, { duration: 2 })], CHORUS);
  assert.deepEqual(held.map((i) => i.noEffect), [undefined, true]);
});

test('a cut value is shown as its parts', () => {
  const cut = (id, type, time, more, at) => ev(id, type, time, { ...more, cuts: [{ id: `${id}_cut`, time: at }] });
  const events = [
    cut('col', 'color', 16, { colorIndex: 5 }, 20), ev('off', 'color', 24, { colorIndex: 11 }),
    cut('mas', 'master', 16, { masterValue: 40 }, 34),
  ];
  const [master1, master2] = [items(events, CHORUS).find((i) => i.type === 'master'), items(events, OUTRO).find((i) => i.type === 'master')];
  assert.deepEqual([master1.endSec, master1.part, master2.part, master2.percent], [34, undefined, true, 40]);
  const parts = items(events, CHORUS).filter((i) => i.type === 'color');
  assert.deepEqual(parts.map((p) => [p.at.sec, p.until.sec ?? p.until, p.part]), [[16, 'cut', undefined], [20, 24, true]]);
  assert.notEqual(parts[0].id, parts[1].id);
});

test('carriedIn is what the resolver says just before the section, with the section it was set in', () => {
  const events = [
    ev('c', 'cue', 2, { page: 0, slot: 4 }), ev('col', 'color', 3, { colorIndex: 4 }), ev('sp', 'speed', 3, { speedIndex: 0 }),
    ev('m', 'master', 3, { masterValue: 39 }), ev('mu', 'mute', 4, { muteIndex: 1 }), ev('w', 'accent', 5, { accentIndex: 0 }),
    ev('here', 'color', 16, { colorIndex: 0 }), ev('later', 'color', 17, { colorIndex: 1 }),
  ];
  const carried = carriedInto(songTimeline(song(events)), CHORUS, [VERSE, CHORUS, OUTRO], palette);
  assert.deepEqual(carried, {
    cue: 'C0_4', color: 'Cyan', speed: '0.5x', bpm: 120, masterPercent: 39, mutes: [2], accent: 'white',
    setIn: { cue: 'Verse', color: 'Verse', speed: 'Verse', masterPercent: 'Verse', 'mute 2': 'Verse', accent: 'Verse' },
  });
  assert.deepEqual(carriedInto(songTimeline(song(events)), VERSE, [VERSE], palette), {
    cue: null, color: 'none', speed: '1.0x', bpm: 120, masterPercent: 100, setIn: {},
  });
});

test('ids shared between songs never match, and rev follows the content of its own section', () => {
  assert.notEqual(itemHandle('song_1', 'evt'), itemHandle('song_2', 'evt'));
  const a = ev('a', 'color', 16, { colorIndex: 5 });
  const rev = (events, section = CHORUS, more) => sectionRev(songTimeline(song(events, more)), section);
  const base = rev([a]);
  assert.equal(rev([{ colorIndex: 5, label: 'a', time: 16, type: 'color', id: 'a', note: undefined }]), base);
  assert.notEqual(rev([{ ...a, colorIndex: 6 }]), base);
  assert.notEqual(rev([{ ...a, cuts: [{ id: 'x', time: 20 }] }]), base);
  assert.notEqual(rev([a], { ...CHORUS, end: 31 }), base);
  assert.notEqual(rev([a], CHORUS, { bpm: 121 }), base);
  assert.equal(rev([a, ev('elsewhere', 'color', 33, { colorIndex: 1 })]), base);
});

test('reading changes nothing', () => {
  const freeze = (value) => {
    if (value && typeof value === 'object') Object.values(Object.freeze(value)).forEach(freeze);
    return value;
  };
  const events = [ev('b', 'accent', 17, { accentIndex: 1 }), ev('a', 'color', 16, { colorIndex: 5, cuts: [{ id: 'k', time: 18 }] })];
  const frozen = freeze(view([song(events), { id: 'brk', kind: 'break', title: 'Break', lightingMode: 'ambient', duration: 15 }]));
  getShow(frozen);
  getSong(frozen, 'song_1');
  readSection(frozen, 'song_1', 'sec_2');
  checkSong(frozen, 'song_1');
  checkSong(frozen, 'brk');
  listCues(frozen, {});
  placeToShow(frozen, 'song_1', 'sec_2');
});

test('get_show and get_song describe the run order without file paths', () => {
  const show = view([
    song([ev('c', 'cue', 1, { page: 0, slot: 1 }), ev('c2', 'cue', 17, { page: 0, slot: 2 }), ev('x', 'cue', 39.9, { page: 0, slot: 2 })]),
    { id: 'brk', kind: 'break', title: 'Pause', waitForGo: true, lightingMode: 'blackout', notes: 'drinks' },
  ], { dirty: true });
  assert.deepEqual(getShow(show), {
    title: 'My Show', unsavedChanges: true, playing: false, onScreen: 'song_1',
    items: [
      { id: 'song_1', kind: 'song', title: 'Song', sec: 40, bpm: 120, sections: 3, events: 3 },
      { id: 'brk', kind: 'break', title: 'Pause', waitsForOwner: true, lights: 'blackout', notes: 'drinks' },
    ],
  });
  const got = getSong(show, 'song_1');
  assert.deepEqual(got.sections[0], {
    id: 'sec_1', name: 'Verse', role: 'clean-verse', startSec: 0, bars: 8, energy: got.sections[0].energy, feel: got.sections[0].feel,
    transition: got.sections[0].transition, notes: 'keep it lonely', items: { cue: 1 }, mainCues: ['C0_1'],
  });
  assert.deepEqual(got.sections[1].mainCues, ['C0_2', 'C0_1']);
  for (const result of [getShow(show), got, readSection(show, 'song_1', 'sec_1'), listCues(show, {}), checkSong(show, 'song_1')]) {
    assert.doesNotMatch(JSON.stringify(result), /private/);
  }
});

test('errors say what is wrong and what to do', () => {
  const none = view([], { projectOpen: false });
  for (const call of [() => getShow(none), () => getSong(none, 'x'), () => checkSong(none, 'x'), () => placeToShow(none, 'x')]) {
    assert.throws(call, code('no_show_open'));
  }
  assert.deepEqual(getShow(view([])).items, [], 'an open project without songs is a show');
  const show = view([song([]), { id: 'brk', kind: 'break', title: 'Pause' }]);
  assert.throws(() => getSong(show, 'nope'), (error) => code('song_not_found')(error) && /My Show/.test(error.message));
  assert.throws(() => getSong(show, 'brk'), code('not_a_song'));
  assert.throws(() => readSection(show, 'song_1', 'nope'), code('section_not_found'));
  assert.throws(() => readSection(show, 'song_1', 'sec_1', 5), code('bad_argument'));
  assert.throws(() => placeToShow(show, 'brk', 'sec_1'), code('not_a_song'));
  assert.throws(() => listCues(view([], { palette: null, projectOpen: false }), {}), code('palette_not_loaded'));
  assert.equal(placeToShow(show, 'song_1', 'sec_2').sec, 16);
  assert.equal(placeToShow(show, 'brk').sec, 0);
});

test('a long section comes in pages that together are the whole section', () => {
  const events = Array.from({ length: 400 }, (_, i) => ev(`e${i}`, 'color', 16 + i * 0.03, { colorIndex: i % 11 }));
  const show = view([song(events)]);
  const seen = [];
  let from = 0;
  do {
    const page = readSection(show, 'song_1', 'sec_2', from);
    assert.ok(JSON.stringify(page).length < 16000);
    assert.equal(page.totalItems, 400);
    seen.push(...page.items);
    from = page.nextFrom;
  } while (from);
  assert.deepEqual(seen, items(events, CHORUS));
});

test('list_cues filters, and leaves out empty tiles and the BAND page', () => {
  const show = view([]);
  const all = listCues(show, {});
  assert.equal(all.count, 4 * 31);
  assert.deepEqual(Object.keys(all.cues), ROWS);
  assert.equal(all.cues.AMBIENT[1], 'C0_1 | LOOK 0-1 | p1 | Strobe 10Hz | 2');
  assert.equal(all.colors.length, 11);
  assert.doesNotMatch(JSON.stringify(all), /BAND|C4_/);
  assert.equal(listCues(show, { row: 'DROP', page: 2 }).count, 8);
  assert.equal(listCues(show, { search: 'look 1-3' }).count, 2);
  assert.equal(listCues(show, { page: 5 }).count, 0);
  assert.equal(listCues(show, { kind: 'hit' }).count, 32);
  assert.match(listCues(view([], { palette: { ...palette, sourcePath: '' } }), {}).note, /placeholder/);
});

test('check_song judges WHITE and BLACKOUT by what the lights do', () => {
  const start = ev('rel', 'release', 0);
  const black = (time) => ev(`b${time}`, 'accent', time, { accentIndex: 1 });
  const cue = (time, more) => ev(`c${time}`, 'cue', time, { page: 0, slot: 1, fadeOverride: 0, ...more });
  const check = (events) => checkSong(view([song([start, ...events])]), 'song_1');
  const titles = (events) => check(events).issues.map((i) => i.title);

  assert.deepEqual(titles([black(5), cue(6)]), [], 'a cue clears it');
  const dark = check([black(5), cue(6), black(17)]);
  assert.deepEqual([dark.ok, dark.errors], [false, 1]);
  assert.deepEqual(
    [dark.issues[0].title, dark.issues[0].section, dark.issues[0].at, dark.issues[0].item],
    ['BLACKOUT never switched off', 'Chorus', { bar: 1, beat: 3, sec: 17 }, itemHandle('song_1', 'b17')]
  );
  assert.deepEqual(titles([ev('m', 'mute', 5, { muteIndex: 0 })]), ['Mute group 1 never switched off']);
  assert.deepEqual(titles([ev('x', 'color', 5, { colorIndex: 0 }), ev('y', 'color', 6, { colorIndex: 0 })]), ['Red Placed Twice']);
  assert.match(titles([cue(5, { slot: 31 })])[0], /Missing cue on page 1, slot 32/);
  assert.equal(checkSong(view([{ id: 'brk', kind: 'break', title: 'P', duration: 1, lightingMode: 'x' }]), 'brk').errors, 2);
});
