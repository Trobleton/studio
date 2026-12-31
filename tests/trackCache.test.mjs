import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadElectronModules } from './loadTs.mjs';

const { trackCache } = await loadElectronModules(['trackCache'], 'src/lib');
const { createTrackCache, TRACK_CACHE_MAX_BYTES } = trackCache;

// A tiny "disk": stat() and load() read from it, and loads can be held back.
function setup({ maxBytes } = {}) {
  const files = new Map();
  const loads = [];
  const held = new Map(); // path -> release functions, for slow loads
  const slow = new Set();
  const broken = new Set(); // stat works, decoding does not
  const write = (path, { mtimeMs = 1, size = 10, samples = 100 } = {}) =>
    files.set(path, { mtimeMs, size, samples });
  const cache = createTrackCache({
    maxBytes,
    stat: async (path) => {
      const file = files.get(path);
      return file ? { mtimeMs: file.mtimeMs, size: file.size } : null;
    },
    load: async (path) => {
      loads.push(path);
      const file = files.get(path);
      if (slow.has(path)) {
        await new Promise((resolve) => held.set(path, [...(held.get(path) ?? []), resolve]));
      }
      if (!file) throw new Error(`Audio file not found: ${path}`);
      if (broken.has(path)) throw new Error('decode failed');
      return { path, mtimeMs: file.mtimeMs, audioBuffer: { length: file.samples, numberOfChannels: 2 } };
    },
  });
  const release = (path) => held.get(path).splice(0).forEach((resolve) => resolve());
  // Reports whether the caller had to wait (the app shows "preparing" only then).
  const open = async (path) => {
    let missed = false;
    const value = await cache.get(path, () => { missed = true; });
    return { value, missed };
  };
  const tick = () => new Promise((resolve) => setImmediate(resolve));
  return { cache, write, files, loads, slow, broken, release, open, tick };
}

test('a revisit reuses the prepared track without loading or reporting a miss', async () => {
  const { write, loads, open } = setup();
  write('a.mp3');
  const first = await open('a.mp3');
  const second = await open('a.mp3');
  assert.equal(first.missed, true);
  assert.equal(second.missed, false);
  assert.equal(second.value, first.value);
  assert.deepEqual(loads, ['a.mp3']);
});

test('an edited or replaced file is prepared again (modified time or size)', async () => {
  const { write, loads, open } = setup();
  write('a.mp3', { mtimeMs: 1, size: 10 });
  await open('a.mp3');

  write('a.mp3', { mtimeMs: 2, size: 10 });
  const touched = await open('a.mp3');
  assert.equal(touched.missed, true);
  assert.equal(touched.value.mtimeMs, 2);

  write('a.mp3', { mtimeMs: 2, size: 11 });
  assert.equal((await open('a.mp3')).missed, true);
  assert.equal((await open('a.mp3')).missed, false);
  assert.equal(loads.length, 3);
});

test('a file that cannot be checked keeps playing from memory', async () => {
  const { write, files, loads, open } = setup();
  write('a.mp3');
  const first = await open('a.mp3');
  files.delete('a.mp3'); // the drive dropped out
  const again = await open('a.mp3');
  assert.equal(again.value, first.value);
  assert.equal(again.missed, false, 'no "preparing", and nothing is unloaded');
  assert.deepEqual(loads, ['a.mp3']);

  // Back, and changed in the meantime: loaded again. Back unchanged would be a plain revisit.
  write('a.mp3', { mtimeMs: 2 });
  assert.equal((await open('a.mp3')).value.mtimeMs, 2);
});

test('the loaded track is used when it is no longer in the cache and cannot be checked', async () => {
  const { cache, write, files, open } = setup({ maxBytes: 100 }); // too small to keep anything
  write('a.mp3');
  const { value } = await open('a.mp3');
  files.delete('a.mp3');
  let missed = false;
  assert.equal(await cache.get('a.mp3', () => { missed = true; }, value), value);
  assert.equal(missed, false);
});

test('a file that cannot be checked and was never loaded reports the error', async () => {
  const { open } = setup();
  await assert.rejects(open('gone.mp3'), /not found/);
});

test('the default limit is 2 GiB of decoded audio', () => {
  assert.equal(TRACK_CACHE_MAX_BYTES, 2 * 1024 ** 3);
});

test('over the byte limit, the least recently used track is evicted', async () => {
  // 100 samples x 2 channels x 4 bytes = 800 bytes each: room for two.
  const { write, loads, open } = setup({ maxBytes: 1600 });
  for (const path of ['a', 'b', 'c']) write(path);
  await open('a');
  await open('b');
  await open('a'); // a is now more recent than b
  await open('c'); // evicts b
  assert.equal((await open('a')).missed, false);
  assert.equal((await open('c')).missed, false);
  assert.equal((await open('b')).missed, true);
  assert.deepEqual(loads, ['a', 'b', 'c', 'b']);
});

test('a track bigger than the whole limit is returned but not kept, and evicts nothing', async () => {
  const { write, open } = setup({ maxBytes: 1600 });
  write('small');
  write('huge', { samples: 1000 });
  await open('small');
  assert.equal((await open('huge')).value.path, 'huge');
  assert.equal((await open('huge')).missed, true);
  assert.equal((await open('small')).missed, false);
});

test('a slow earlier load resolves to its own track and never replaces a later one', async () => {
  const { write, slow, release, loads, open, tick } = setup();
  write('slow');
  write('fast');
  slow.add('slow');
  const order = [];
  const earlier = open('slow').then((r) => { order.push(r.value.path); return r; });
  const later = open('fast').then((r) => { order.push(r.value.path); return r; });
  await later;
  release('slow');
  assert.equal((await earlier).value.path, 'slow');
  assert.deepEqual(order, ['fast', 'slow']);
  assert.equal((await open('fast')).value.path, 'fast');
  assert.equal((await open('slow')).value.path, 'slow');
  assert.deepEqual(loads, ['slow', 'fast']);
});

test('clicking back to a track that is still loading joins that load', async () => {
  const { write, slow, release, loads, open, tick } = setup();
  write('a');
  slow.add('a');
  const first = open('a');
  await tick();
  const second = open('a');
  await tick();
  release('a');
  assert.equal((await first).value, (await second).value);
  assert.equal((await second).missed, true);
  assert.deepEqual(loads, ['a']);
});

test('a load started before the file changed cannot overwrite the newer version', async () => {
  const { write, slow, release, open, tick } = setup();
  write('a', { mtimeMs: 1 });
  slow.add('a');
  const stale = open('a');
  await tick();
  slow.delete('a');
  write('a', { mtimeMs: 2 });
  assert.equal((await open('a')).value.mtimeMs, 2);
  release('a');
  assert.equal((await stale).value.mtimeMs, 1);
  const after = await open('a');
  assert.equal(after.missed, false);
  assert.equal(after.value.mtimeMs, 2);
});

test('a failed load is not remembered', async () => {
  const { write, broken, loads, open } = setup();
  write('a');
  broken.add('a');
  await assert.rejects(open('a'), /decode failed/);
  broken.delete('a');
  assert.equal((await open('a')).missed, true);
  assert.equal((await open('a')).missed, false);
  assert.deepEqual(loads, ['a', 'a']);
});

test('opening a different show forgets tracks it does not use', async () => {
  const { cache, write, open } = setup();
  for (const path of ['a', 'b', 'shared']) write(path);
  cache.openShow('show1', ['a', 'b', 'shared']);
  await open('a');
  await open('b');
  await open('shared');

  cache.openShow('show1', ['a']); // same show edited: nothing is forgotten
  assert.equal((await open('b')).missed, false);

  cache.openShow('show2', ['shared']);
  assert.equal((await open('shared')).missed, false);
  assert.equal((await open('a')).missed, true);
  assert.equal((await open('b')).missed, true);
});

test('a load still running for the previous show is not kept', async () => {
  const { cache, write, slow, release, open, tick } = setup();
  write('old');
  cache.openShow('show1', ['old']);
  slow.add('old');
  const pending = open('old');
  await tick();
  cache.openShow('show2', []);
  release('old');
  await pending;
  slow.delete('old');
  assert.equal((await open('old')).missed, true);
});
