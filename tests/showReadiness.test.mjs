import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inspectShow, rehearsalWindow, checkLighting } from '../src/lib/showReadiness.mjs';

const asset = { pages: [{ cues: [{}, { empty: true }], hits: [{}] }] };
const songs = ['a', 'b', 'c'].map(id => ({ id, kind: 'song', audioPath: id, duration: 90 }));
const timed = { kind: 'break', duration: 12, lightingMode: 'blackout' };
const manual = { kind: 'break', waitForGo: true, lightingMode: 'ambient' };
const validate = () => ({ issues: [] });

test('runtime uses decoded audio, counts timed breaks, and excludes GO waits', async () => {
  const result = await inspectShow([songs[0], timed, manual, songs[1], songs[2]], asset,
    async () => 20, validate, new AbortController().signal, () => {});
  assert.equal(result.seconds, 72);
  assert.equal(result.holds, 1);
  assert.deepEqual(result.pairs.map(({ from, to }) => [from.id, to.id]), [['a', 'b'], ['b', 'c']]);
});

test('failed audio does not prevent checking later songs', async () => {
  const { rows } = await inspectShow(songs, asset, async path => {
    if (path === 'b') throw new Error('missing');
    return 10;
  }, validate, new AbortController().signal, () => {});
  assert.equal(rows[1].issues[0].detail, 'missing');
  assert.equal(rows[1].playable, false);
  assert.equal(rows[2].playable, true);
});

test('empty cues, missing hits and invalid breaks are flagged', () => {
  const events = [{ type: 'cue', slot: 1, time: 3 }, { type: 'hit', hitIndex: 3, time: 5 }, { type: 'hit', hitIndex: 0 }];
  assert.deepEqual(checkLighting({ ...songs[0], events }, asset).map(i => i.time), [3, 5]);
  assert.equal(checkLighting({ ...timed, duration: -1, lightingMode: 'invalid' }, asset).length, 2);
  assert.equal(checkLighting(manual, null).length, 1);
});

test('cancelled scans stop before reading the next track', async () => {
  const controller = new AbortController();
  const reads = [];
  await assert.rejects(inspectShow(songs, asset, async path => {
    reads.push(path);
    controller.abort();
    return 20;
  }, validate, controller.signal, () => {}), { name: 'AbortError' });
  assert.deepEqual(reads, ['a']);
});

test('transition windows are limited to the song and normal playback is unchanged', () => {
  const pair = { from: 'a', to: 'b' };
  assert.deepEqual(rehearsalWindow(pair, 'a', 14), { start: 4, end: 14 });
  assert.deepEqual(rehearsalWindow(pair, 'b', 14), { start: 0, end: 10 });
  assert.deepEqual(rehearsalWindow(pair, 'a', 7), { start: 0, end: 7 });
  assert.deepEqual(rehearsalWindow(pair, 'b', 7), { start: 0, end: 7 });
  assert.deepEqual(rehearsalWindow(null, 'b', 14), { start: 0, end: 14 });
});
