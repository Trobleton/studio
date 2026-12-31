// The agent's writes as a whole: checkpoints, last checks, undo.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadElectronModules } from './loadTs.mjs';

const lib = await loadElectronModules(
  [
    'transitionMath', 'kohadaMidi', 'playbackState', 'stateSpans', 'timelineLayout', 'spanCuts', 'songAnalysis', 'beatGrid',
    'audioAnalyzer', 'showValidator', 'showReadiness.mjs', 'midiExporter', 'agent/grid', 'agent/sectionItems', 'agent/readShow',
    'agent/validateSection', 'agent/exportCheck', 'agent/compileSection', 'agent/agentRun',
  ],
  'src/lib'
);
const { AgentError, readSection } = lib['agent/readShow'];
const { createAgentRun } = lib['agent/agentRun'];

const palette = {
  sourcePath: 'venue.asset',
  pages: [{
    index: 0, name: 'P1',
    cues: Array.from({ length: 32 }, (_, slot) => ({ page: 0, slot, row: Math.floor(slot / 8), cueId: `C${slot}`, name: `LOOK ${slot}`, empty: false, fadeBeats: 2 })),
    hits: Array.from({ length: 8 }, (_, index) => ({ page: 0, index, cueId: `H${index}`, name: `HIT ${index}`, empty: false })),
  }],
};
const SECTIONS = [{ id: 'a', name: 'Verse', start: 0, end: 16 }, { id: 'b', name: 'Chorus', start: 16, end: 32 }];
const cue = (id, time, slot) => ({ id, type: 'cue', lane: 'cues', time, page: 0, slot, cueId: `C${slot}`, label: id, fadeOverride: 0 });
const song = (id) => ({ id, kind: 'song', title: id, duration: 32, bpm: 120, sections: SECTIONS, events: [cue('v', 0, 1), cue('c', 16, 2)] });

/** The app as far as the agent's writes see it. */
function app() {
  let clock = 1_000_000;
  const it = {
    show: { id: 'show', title: 'Show', items: [song('one'), song('two')], activeItemId: 'one' },
    undoStack: [], versions: [], busy: null, saving: async () => {}, changes: [], playing: false,
    wait: (ms) => (clock += ms),
    edit(id = 'one') {
      it.undoStack.push(it.show);
      it.show = { ...it.show, items: it.show.items.map((i) => (i.id === id ? { ...i, events: [...i.events, cue(`own${clock++}`, 10, 5)] } : i)) };
      it.run.watch(it.show);
    },
    ctrlZ() {
      it.show = it.undoStack.pop();
      it.run.watch(it.show);
    },
  };
  it.run = createAgentRun(
    {
      now: () => clock,
      view: () => ({ show: it.show, palette, projectOpen: true, dirty: false, playing: it.playing }),
      refuseIfBusy: () => {
        if (it.busy) throw new AgentError(it.busy, 'busy');
      },
      saveVersion: async (show, name) => {
        await it.saving();
        it.versions.push({ show, name });
      },
      commit(id, _sec, events) {
        const before = { ...it.show, activeItemId: id };
        it.undoStack.push(before);
        it.show = { ...before, items: before.items.map((i) => (i.id === id ? { ...i, events } : i)) };
        return { before, after: it.show };
      },
      undo: () => it.ctrlZ(),
    },
    (changes) => (it.changes = changes)
  );
  it.rev = (id = 'one', section = 'b') => readSection({ show: it.show, palette, projectOpen: true }, id, section).rev;
  it.args = (slot, more) => ({
    songId: 'one', sectionId: 'b', expectedRev: it.rev(more?.songId, more?.sectionId), reason: 'colder', items: [{ at: { bar: 1 }, type: 'cue', cue: `C${slot}` }], ...more,
  });
  it.write = async (slot, more, still = async () => {}) => (await it.run.write(it.args(slot, more), still)).result;
  return it;
}
const code = (expected) => (error) => error.failure?.error === expected || assert.fail(error.stack);

test('one checkpoint for a request, taken before the first write, and one undo step each', async () => {
  const it = app();
  const start = it.show;
  const first = await it.write(7);
  assert.deepEqual([first.ok, first.added, first.removed, first.checkpoint, first.rev], [true, 1, 1, 'Before agent: colder', it.rev()]);
  await it.write(8, { songId: 'two' });
  await it.write(9, { sectionId: 'a' });
  assert.equal(it.versions.length, 1);
  assert.equal(it.versions[0].show, start);
  assert.equal(it.undoStack.length, 3);
  assert.equal(it.show.activeItemId, 'one');
  it.ctrlZ(); it.ctrlZ(); it.ctrlZ();
  assert.equal(it.show.items, start.items);
  assert.deepEqual(it.changes.map((c) => c.undone), [true, true, true]);
});

test('a new checkpoint for a new request, and after an edit by the owner, a pause, or another show', async () => {
  const it = app();
  await it.write(7);
  it.edit();
  await it.write(8);
  assert.equal(it.versions.length, 2, 'the owner edited');
  it.wait(16 * 60_000);
  await it.write(9);
  assert.equal(it.versions.length, 3, 'a pause');
  it.show = { ...it.show, id: 'other' };
  await it.write(10);
  assert.equal(it.versions.length, 4, 'another show');
  // Looking at another song is no edit.
  it.show = { ...it.show, activeItemId: 'two' };
  await it.write(11);
  assert.equal(it.versions.length, 4);
  const last = await it.write(12, { reason: 'blackout at the end' });
  assert.deepEqual([it.versions.length, last.checkpoint], [5, 'Before agent: blackout at the end']);
});

test('without a checkpoint nothing is written', async () => {
  const it = app();
  const start = it.show;
  it.saving = async () => { throw new Error('disk full'); };
  const error = console.error;
  console.error = () => {};
  await assert.rejects(it.write(7), code('checkpoint_failed'));
  console.error = error;
  assert.equal(it.show, start);
  assert.equal(it.undoStack.length, 0);
});

test('a dry run says the same as the write and does nothing, even while playing', async () => {
  const it = app();
  const start = it.show;
  it.busy = 'playing';
  const dry = await it.write(7, { dryRun: true });
  assert.deepEqual([it.show, it.versions.length, it.changes.length, dry.rev], [start, 0, 0, undefined]);
  it.busy = null;
  const { added, changed, removed, carry, warnings } = await it.write(7);
  assert.deepEqual({ added, changed, removed, carry, warnings }, { added: dry.added, changed: dry.changed, removed: dry.removed, carry: dry.carry, warnings: dry.warnings });
});

test('refused: stale, playing, dragging, wrong names, no venue', async () => {
  const it = app();
  const old = it.args(7);
  await it.write(8);
  const now = it.show;
  await assert.rejects(it.run.write(old, async () => {}), code('conflict'));
  await assert.rejects(it.run.write({ ...old, dryRun: true }, async () => {}), code('conflict'));
  for (const busy of ['playing', 'owner_editing']) {
    it.busy = busy;
    await assert.rejects(it.write(9), code(busy));
  }
  it.busy = null;
  await assert.rejects(it.write(99), code('unknown_cue'));
  await assert.rejects(it.write(9, { songId: 'three', expectedRev: 'x' }), code('song_not_found'));
  assert.equal(it.show, now);
  assert.equal(it.versions.length, 1);
});

test('a tempo written in one section never moves what is in a later one', async () => {
  const slower = [{ at: { bar: 1 }, type: 'bpm', bpm: 90 }, { at: { bar: 2 }, type: 'cue', cue: 'C7' }];
  const later = (it) => it.show.items[0].events.filter((e) => e.time >= 16);
  const it = app();
  let [before, rev] = [later(it), it.rev()];
  await it.write(0, { sectionId: 'a', items: slower });
  assert.deepEqual(later(it), before);
  assert.equal(it.rev(), rev, 'the tempo is set back, so its bars and beats are the same too');

  // With nothing after it the new tempo runs on, and what was read of the next section is out of date.
  const empty = app();
  empty.show = { ...empty.show, items: empty.show.items.map((i) => ({ ...i, events: i.events.slice(0, 1) })) };
  const old = empty.args(7);
  await empty.write(0, { sectionId: 'a', items: slower });
  await assert.rejects(empty.run.write({ ...old, dryRun: true }, async () => {}), (error) => {
    assert.match(error.failure.message, /tempo.*Nothing was written\. Call read_section again/);
    return code('conflict')(error);
  });
  assert.deepEqual(later(empty), []);
  await empty.write(7);
  assert.equal(later(empty).length, 1);
});

test('what changes while the checkpoint is saved stops the write', async () => {
  for (const [change, expected] of [
    [(it) => it.edit(), 'conflict'],
    [(it) => (it.busy = 'playing'), 'playing'],
    [(it) => (it.busy = 'owner_editing'), 'owner_editing'],
    [(it) => (it.show = { ...it.show, id: 'other' }), 'conflict'],
  ]) {
    const it = app();
    it.saving = async () => change(it);
    await assert.rejects(it.write(7), code(expected));
    assert.equal(it.changes.length, 0, expected);
    assert.equal(it.show.items[0].events.some((e) => e.slot === 7), false);
  }
  // Cancelled or too late. The checkpoint that was made is used for the retry.
  const it = app();
  await assert.rejects(it.write(7, {}, async () => { throw new AgentError('cancelled', 'x'); }), code('cancelled'));
  assert.deepEqual([it.versions.length, it.changes.length], [1, 0]);
  await it.write(7);
  assert.equal(it.versions.length, 1);
});

test('a write that is sent again is not done again', async () => {
  const it = app();
  const args = it.args(7);
  const { result } = await it.run.write(args, async () => {});
  const again = await it.run.write(args, async () => {});
  assert.deepEqual([again.result.alreadyApplied, again.result.rev, again.change], [true, result.rev, undefined]);
  assert.equal(it.undoStack.length, 1);
  // What is there already needs no write either.
  const same = await it.write(7, { items: readSection({ show: it.show, palette, projectOpen: true }, 'one', 'b').items });
  assert.match(same.note, /already/);
  assert.equal(it.undoStack.length, 1);
});

test("undo_last_write takes back the agent's own writes, never the owner's", async () => {
  const it = app();
  const undo = () => it.run.undo(async () => {});
  await assert.rejects(undo, code('nothing_to_undo'));
  const start = it.show;
  await it.write(7);
  await it.write(8, { sectionId: 'a' });
  assert.equal((await undo()).undone.section, 'Verse');
  assert.equal((await undo()).undone.section, 'Chorus');
  assert.equal(it.show.items, start.items);
  await assert.rejects(undo, code('nothing_to_undo'));
  // Still the same request: no second checkpoint.
  await it.write(9);
  assert.equal(it.versions.length, 1);

  it.edit();
  const owned = it.show;
  await assert.rejects(undo, code('nothing_to_undo'));
  assert.equal(it.show, owned);
  it.ctrlZ(); // the owner takes that back: the agent's is on top again
  it.busy = 'playing';
  await assert.rejects(undo, code('playing'));
  it.busy = null;
  await undo();
  assert.equal(it.show.items, start.items);
  await it.write(10);
  it.ctrlZ();
  await assert.rejects(undo, code('nothing_to_undo'), 'the owner undid it already');
});

test('warnings name what check_song finds now and did not find before', async () => {
  const it = app();
  const result = await it.write(7, { items: [{ at: { bar: 1 }, type: 'cue', cue: 'C7' }, { at: { bar: 3 }, type: 'blackout', until: 'songEnd' }] });
  assert.match(result.warnings.join(), /BLACKOUT never switched off in Chorus at bar 3 beat 1/);
  const next = await it.write(7, { items: [{ at: { bar: 1 }, type: 'cue', cue: 'C8' }, { at: { bar: 3 }, type: 'blackout', until: 'songEnd' }] });
  assert.doesNotMatch(next.warnings.join(), /BLACKOUT/, 'an old problem is not reported again');
});
