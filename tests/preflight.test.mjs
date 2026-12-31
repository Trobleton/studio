// Preflight must judge what is left on by the rules playback sends by, the same as check_song.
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
const { validateShow, applyPreflightFix } = lib.showValidator;
const { resolveActiveState } = lib.playbackState;
const { settleEdit } = lib.stateSpans;
const { checkSong } = lib['agent/readShow'];

const ev = (id, type, time, more) => ({ id, type, time, label: id, ...more });
const start = ev('rel', 'release', 0);
const white = (id, time) => ev(id, 'accent', time, { accentIndex: 0 });
const black = (id, time) => ev(id, 'accent', time, { accentIndex: 1 });
const strobe = (id, time) => ev(id, 'accent', time, { accentIndex: 2, duration: 0.5 });
const cue = (id, time, more) => ev(id, 'cue', time, { page: 0, slot: 1, fadeOverride: 0, ...more });
const hit = (id, time) => ev(id, 'hit', time, { page: 0, hitIndex: 0, duration: 0.5 });
const mute = (id, time, muteIndex = 0, more) => ev(id, 'mute', time, { muteIndex, ...more });

const DURATION = 40;
const show = (events, more) => ({ id: 'song_1', kind: 'song', title: 'Song', duration: DURATION, bpm: 120, sections: [], events: [start, ...events], ...more });
/** What Preflight says is still on, as "title @ time". */
const stillOn = (events, more) =>
  validateShow(show(events, more), null).issues.filter((i) => i.fixKind === 'close-toggle').map((i) => `${i.title} @ ${i.time}`);
const BO = 'Unclosed BLACKOUT Toggle';
const WH = 'Unclosed WHITE (House) Toggle';
const M1 = 'Unclosed Mute Grp 1';

test('a BLACKOUT or WHITE that something else cleared is not left on', () => {
  for (const clear of [cue('c', 6), hit('h', 6), strobe('s', 6)]) {
    assert.deepEqual(stillOn([black('b', 5), clear]), [], `${clear.type} clears BLACKOUT`);
    assert.deepEqual(stillOn([white('w', 5), clear]), [], `${clear.type} clears WHITE`);
  }
  assert.deepEqual(stillOn([white('w', 5), black('b', 6)]), [`${BO} @ 6`], 'BLACKOUT replaces WHITE');
});

test('a song left dark is reported, however many presses it took', () => {
  // Two presses, but the cue between them already cleared the first one.
  assert.deepEqual(stillOn([black('a', 5), cue('c', 6), black('b', 17)]), [`${BO} @ 17`]);
  assert.deepEqual(stillOn([white('a', 5), hit('h', 6), white('b', 17)]), [`${WH} @ 17`]);
});

test('a blade cut presses nothing, and co-timed events go in playback order', () => {
  const cutMute = mute('m', 5, 0, { cuts: [{ id: 'part', time: 8 }] });
  assert.deepEqual(stillOn([cutMute, mute('off', 10)]), []);
  assert.deepEqual(stillOn([cutMute]), [`${M1} @ 5`]);
  // As the editor holds it, with the cut opened into an event of its own.
  assert.deepEqual(stillOn([mute('m', 5), mute('part', 8, 0, { cut: true }), mute('off', 10)]), []);
  assert.deepEqual(stillOn([mute('m', 5), mute('part', 8, 0, { cut: true })]), [`${M1} @ 5`]);
  // RELEASE ALL goes first, so a mute on the same beat stays on.
  assert.deepEqual(stillOn([mute('m', 5), ev('r2', 'release', 5)]), [`${M1} @ 5`]);
  // A cue goes before the BLACKOUT on its beat.
  assert.deepEqual(stillOn([black('b', 5), cue('c', 5)]), [`${BO} @ 5`]);
});

test('a press past the song end never fires, so it switches nothing off', () => {
  assert.deepEqual(stillOn([black('b', 5), black('late', DURATION + 2)]), [`${BO} @ 5`]);
  assert.deepEqual(stillOn([black('b', 5), black('atEnd', DURATION)]), []);
  assert.deepEqual(stillOn([black('late', DURATION + 2)]), []);
});

test('Preflight and check_song agree on what is left on', () => {
  const cases = [
    [black('b', 5), cue('c', 6)],
    [black('a', 5), cue('c', 6), black('b', 17)],
    [white('w', 5)],
    [mute('m', 5), mute('n', 6, 2), mute('o', 7)],
    [black('b', 5), black('late', DURATION + 2)],
    [mute('m', 5, 0, { cuts: [{ id: 'part', time: 8 }] })],
  ];
  const names = { [BO]: 'BLACKOUT never switched off', [WH]: 'WHITE never switched off', [M1]: 'Mute group 1 never switched off', 'Unclosed Mute Grp 3': 'Mute group 3 never switched off' };
  for (const events of cases) {
    const item = show(events);
    const view = { show: { id: 'show', title: 'S', items: [item] }, palette: null, projectOpen: true, dirty: false, playing: false };
    const preflight = validateShow(item, null).issues.filter((i) => i.fixKind === 'close-toggle').map((i) => `${names[i.title]} ${i.time} ${i.severity}`);
    const agent = checkSong(view, 'song_1').issues.filter((i) => /never switched off/.test(i.title));
    assert.deepEqual(agent.map((i) => `${i.title} ${i.at.sec} ${i.severity}`).sort(), preflight.sort());
    assert.ok(agent.every((i) => i.ownerCanFixInPreflight), 'the owner has a Fix button for each');
  }
});

/** The editor applies the fixes and then settles the edit. */
const fixed = (events, issues) => {
  const before = show(events);
  let current = before;
  for (const issue of issues ?? validateShow(before, null).issues.filter((i) => i.fixable && !i.fixAlone)) {
    current = { ...current, events: applyPreflightFix(current, issue) };
  }
  return settleEdit(before.events, current.events);
};
const atEnd = (events) => resolveActiveState(events, DURATION + 0.05);

test('the fix for a value left on switches it off, also next to the song end', () => {
  for (const events of [[black('b', 5)], [black('a', 5), cue('c', 6), black('b', 17)], [black('b', DURATION - 0.05)], [black('b', DURATION)]]) {
    const out = fixed(events);
    assert.equal(atEnd(out).blackout.value, false, JSON.stringify(events));
    assert.deepEqual(stillOn(out.slice(1)), []);
    // The press that was there still switches it on.
    const last = events[events.length - 1];
    assert.equal(resolveActiveState(out.filter((e) => e.time <= last.time && !e.id.startsWith('evt_fix')), last.time).blackout.value, true);
  }
});

test('Auto-Fix All leaves it off when the press that would have closed it is past the song end', () => {
  const out = fixed([black('b', 5), black('late', DURATION + 2)]);
  assert.equal(atEnd(out).blackout.value, false);
});

test('a slow fade is judged on the look that is up when the section starts', () => {
  const sections = [{ id: 's', name: 'Chorus', role: 'chorus', start: 10, end: 20 }];
  const slow = (id, time) => cue(id, time, { fadeOverride: 2 });
  const slowFades = (events) => validateShow(show(events, { sections }), null).issues.filter((i) => i.fixKind === 'insert-snap').map((i) => i.payload.cueId);
  assert.deepEqual(slowFades([slow('soft', 9.8), cue('snap', 10)]), [], 'replaced before it could be seen');
  assert.deepEqual(slowFades([cue('snap', 9.8), slow('soft', 10)]), ['soft']);
  assert.deepEqual(slowFades([slow('soft', 10)]), ['soft']);
  assert.deepEqual(slowFades([slow('soft', 9)]), []);
});
