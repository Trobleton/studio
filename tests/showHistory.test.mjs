import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadElectronModules } from './loadTs.mjs';
import { changes, sameContent, restoredCopy } from '../src/lib/showVersions.mjs';

const { showHistory: { createHistory } } = await loadElectronModules(['showHistory']);

const show = { id: 'first', title: 'Concert', items: [
  { id: 'song', title: 'Opener', audioPath: 'opener.wav', events: [{ id: 'cue', time: 5 }] }
] };

test('recovery after restart keeps ten drafts per show plus all named snapshots', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'show-history-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const history = createHistory(dir);
  const checkpoint = await history.save(show, 'Opening night');
  const other = { ...show, id: 'second' };
  const first = await history.save(other);
  assert.equal(await history.save(other), first);
  await Promise.all(Array.from({ length: 12 }, (_, i) => history.save({ ...show, title: String(i) })));
  await writeFile(join(dir, 'interrupted.json.tmp'), '{');
  const reopened = createHistory(dir);
  const rows = await reopened.list();
  assert.equal(rows.length, 12);
  assert.deepEqual(rows.filter((row) => row.id === show.id && !row.name).map((row) => row.title),
    ['11','10','9','8','7','6','5','4','3','2']);
  assert.deepEqual((await reopened.read(checkpoint)).show, show);
  await assert.rejects(reopened.read('../example'), /Invalid version/);
});

test('preview catches a retimed cue, skips playback selection, and restores independently', () => {
  const modified = structuredClone(show);
  modified.activeItemId = 'song';
  assert.equal(sameContent(show, modified), true);
  modified.items[0].events[0].time = 7;
  assert.equal(sameContent(show, modified), false);
  assert.deepEqual(changes(show, modified), ['Opener events: 0 added, 1 changed, 0 removed']);
  const copy = restoredCopy(modified);
  assert.notEqual(copy.id, show.id);
  assert.equal(copy.items[0].audioPath, 'opener.wav');
  assert.equal(copy.items[0].events[0].time, 7);
  assert.equal(show.items[0].events[0].time, 5);
});
