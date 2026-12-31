// Project folders: path scheme, registry, copy-in / collect, audio facts, and
// the TypeScript port of the version history.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile, rename } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadElectronModules } from './loadTs.mjs';

const { projectCore: core, projectStore: store, audioProbe: probe, showHistory } =
  await loadElectronModules(['projectCore', 'audioProbe', 'projectStore', 'showHistory']);
const win = path.win32;

async function scratch(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'kss-project-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A minimal valid PCM WAV. */
function wav({ sampleRate = 22050, channels = 1, seconds = 0.05, fill = 0 } = {}) {
  const samples = Math.floor(sampleRate * seconds);
  const data = Buffer.alloc(samples * channels * 2, fill);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + data.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(channels, 22);
  head.writeUInt32LE(sampleRate, 24);
  head.writeUInt32LE(sampleRate * channels * 2, 28);
  head.writeUInt16LE(channels * 2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

// ---- Path scheme -----------------------------------------------------------

test('relativise: inside the project gives forward slashes, outside gives null', () => {
  const root = 'C:\\Shows\\Proj';
  assert.equal(core.toProjectRelative(root, 'C:\\Shows\\Proj\\audio\\01 - Song.mp3', win), 'audio/01 - Song.mp3');
  assert.equal(core.toProjectRelative(root, 'C:/Shows/Proj/audio/sub/a.wav', win), 'audio/sub/a.wav');
  assert.equal(core.toProjectRelative(root + '\\', 'C:\\Shows\\Proj\\loose.mp3', win), 'loose.mp3');
  // drive letter and folder case do not matter on Windows
  assert.equal(core.toProjectRelative('c:\\shows\\PROJ', 'C:\\Shows\\Proj\\audio\\a.mp3', win), 'audio/a.mp3');
  // a folder that merely shares a prefix is NOT inside
  assert.equal(core.toProjectRelative('C:\\Proj', 'C:\\Project2\\audio\\a.mp3', win), null);
  assert.equal(core.toProjectRelative('C:\\Proj', 'C:\\Proj2', win), null);
  assert.equal(core.toProjectRelative(root, 'C:\\Shows\\other\\a.mp3', win), null);
  assert.equal(core.toProjectRelative(root, 'D:\\Shows\\Proj\\audio\\a.mp3', win), null);
  assert.equal(core.toProjectRelative(root, root, win), null); // the folder itself is not a file in it
  assert.equal(core.toProjectRelative('', 'C:\\a.mp3', win), null);
});

test('resolve: relative refs resolve under the project, absolute refs pass through', () => {
  const root = 'D:\\Moved\\Proj';
  assert.equal(core.fromProjectRelative(root, 'audio/01 - Song.mp3', win), 'D:\\Moved\\Proj\\audio\\01 - Song.mp3');
  assert.equal(core.fromProjectRelative(root, 'audio\\a.mp3', win), 'D:\\Moved\\Proj\\audio\\a.mp3');
  assert.equal(core.fromProjectRelative(root, 'E:\\ext\\a.mp3', win), 'E:\\ext\\a.mp3');
  assert.equal(core.fromProjectRelative(root, '\\\\nas\\share\\a.mp3', win), '\\\\nas\\share\\a.mp3');
  assert.equal(core.fromProjectRelative(root, '', win), '');
});

const memoryShow = (root) => ({
  id: 'show_1',
  title: 'Set',
  activeItemId: 'song_b',
  audioPath: `${root}\\audio\\b.mp3`,
  projectDir: root,
  projectMissing: false,
  items: [
    { id: 'song_a', kind: 'song', title: 'A', audioPath: `${root}\\audio\\a.mp3`, duration: 10, events: [{ id: 'e1', time: 1.5 }] },
    { id: 'brk_1', kind: 'break', title: 'Intermission', duration: 15, waitForGo: true, lightingMode: 'blackout' },
    { id: 'song_b', kind: 'song', title: 'B', audioPath: `${root}\\audio\\b.mp3`, duration: 20, events: [] },
    { id: 'song_x', kind: 'song', title: 'X', audioPath: 'E:\\elsewhere\\x.mp3', duration: 5, events: [] },
  ],
});

test('disk shape: relative in-project audio, absolute external audio, no runtime fields, round trip after a move', () => {
  const show = memoryShow('C:\\Shows\\Proj');
  const disk = core.showToDisk(show, 'c:\\shows\\proj', {}, win);
  assert.equal(disk.projectFormat, 1);
  assert.equal(Object.keys(disk)[0], 'projectFormat');
  assert.equal('projectDir' in disk, false);
  assert.equal('projectMissing' in disk, false);
  assert.equal(disk.audioPath, 'audio/b.mp3'); // legacy top-level field too
  assert.deepEqual(disk.items.map((i) => i.audioPath), ['audio/a.mp3', undefined, 'audio/b.mp3', 'E:\\elsewhere\\x.mp3']);
  const text = JSON.stringify(disk);
  assert.equal(text.includes('C:\\\\Shows'), false, 'no absolute in-project path may be written');
  assert.equal(text.includes('..'), false);
  // ids, order, cues and break settings are untouched
  assert.deepEqual(disk.items.map((i) => i.id), show.items.map((i) => i.id));
  assert.deepEqual(disk.items[0].events, show.items[0].events);
  assert.equal(disk.items[1].waitForGo, true);
  assert.notEqual(disk.items, show.items); // input not mutated
  assert.equal(show.items[0].audioPath, 'C:\\Shows\\Proj\\audio\\a.mp3');

  const moved = core.showFromDisk(JSON.parse(text), 'D:\\Elsewhere\\Renamed', win);
  assert.equal(moved.projectDir, 'D:\\Elsewhere\\Renamed');
  assert.equal(moved.items[0].audioPath, 'D:\\Elsewhere\\Renamed\\audio\\a.mp3');
  assert.equal(moved.audioPath, 'D:\\Elsewhere\\Renamed\\audio\\b.mp3');
  assert.equal(moved.items[3].audioPath, 'E:\\elsewhere\\x.mp3');
  assert.equal('audioFiles' in moved, false);
  assert.equal('projectFormat' in moved, false);
});

test('legacy shapes: single-song show with only a top-level audioPath, and a show with no audio', () => {
  const legacy = { id: 's', title: 'Old', audioPath: 'C:\\P\\audio\\old.mp3', audioName: 'old.mp3', events: [] };
  const disk = core.showToDisk(legacy, 'C:\\P', {}, win);
  assert.equal(disk.audioPath, 'audio/old.mp3');
  assert.equal(core.showFromDisk(disk, 'C:\\Q', win).audioPath, 'C:\\Q\\audio\\old.mp3');
  assert.deepEqual(core.listAudioRefs(legacy, win).map((r) => [r.path, r.topLevel]), [['C:\\P\\audio\\old.mp3', true]]);
  const empty = core.showToDisk({ id: 'e', title: 'Empty', items: [], audioPath: '' }, 'C:\\P', {}, win);
  assert.deepEqual(empty.items, []);
  assert.equal(empty.audioPath, '');
  assert.throws(() => core.showFromDisk([], 'C:\\P', win), /does not contain a show/);
  assert.throws(() => core.showFromDisk({ projectFormat: 99 }, 'C:\\P', win), /newer version/);
});

test('audio refs: one entry per file even when two songs share it; external detection', () => {
  const show = memoryShow('C:\\Proj');
  show.items.push({ id: 'song_a2', kind: 'song', title: 'A again', audioPath: 'c:\\proj\\AUDIO\\a.mp3', duration: 10 });
  const refs = core.listAudioRefs(show, win);
  assert.equal(refs.length, 3);
  assert.deepEqual(refs[0].songs.map((s) => s.id), ['song_a', 'song_a2']);
  assert.deepEqual(core.externalAudioRefs(show, 'C:\\Proj', win).map((r) => r.path), ['E:\\elsewhere\\x.mp3']);
  // "C:\Project2" is external to "C:\Proj"
  assert.equal(core.externalAudioRefs({ items: [{ id: '1', audioPath: 'C:\\Project2\\a.mp3' }] }, 'C:\\Proj', win).length, 1);
});

test('collision names', () => {
  assert.equal(core.collisionName('Song.mp3', 1, win), 'Song.mp3');
  assert.equal(core.collisionName('Song.mp3', 2, win), 'Song (2).mp3');
  assert.equal(core.collisionName('01 - A.B.flac', 3, win), '01 - A.B (3).flac');
  assert.equal(core.collisionName('noext', 2, win), 'noext (2)');
});

test('registry: normalise, upsert by folder (case-insensitive), remove, library merge', () => {
  assert.deepEqual(core.normalizeRegistry('nope'), []);
  const list = core.normalizeRegistry([
    'C:\\A',
    { dir: 'C:\\B', id: 'b', title: 'B', updatedAt: 5, junk: 1 },
    { dir: 'relative\\path' },
    { nodir: true },
    42,
  ]);
  assert.deepEqual(list, [{ dir: 'C:\\A' }, { dir: 'C:\\B', id: 'b', title: 'B', updatedAt: 5 }]);
  const upserted = core.registryUpsert(list, { dir: 'c:\\b\\', title: 'B2' }, win);
  assert.equal(upserted.length, 2);
  assert.deepEqual(upserted[0], { dir: 'c:\\b', id: 'b', title: 'B2', updatedAt: 5 });
  assert.equal(core.registryHas(upserted, 'C:\\B', win), true);
  assert.equal(core.registryHas(upserted, 'C:\\B2', win), false);
  assert.deepEqual(core.registryRemove(upserted, 'C:\\b', win), [{ dir: 'C:\\A' }]);

  const merged = core.mergeLibrary(
    [
      { id: 'p1', title: 'Project', updatedAt: 10, projectDir: 'C:\\P1' },
      core.missingProjectEntry({ dir: 'C:\\Gone', id: 'legacyB', title: 'Gone' }, 'not found', win),
    ],
    [
      { id: 'p1', title: 'Old copy of project', updatedAt: 99 },
      { id: 'legacyB', title: 'Legacy B', updatedAt: 50 },
    ]
  );
  // project wins over the legacy show with the same id; a missing project hides nothing
  assert.deepEqual(merged.map((s) => s.title), ['Legacy B', 'Project', 'Gone']);
  assert.equal(merged[2].projectMissing, true);
});

// ---- Files -----------------------------------------------------------------

test('copy-in: copies, reuses identical, suffixes different, references in-project files in place', async (t) => {
  const dir = await scratch(t);
  const proj = path.join(dir, 'Proj');
  const outside = path.join(dir, 'outside');
  await mkdir(path.join(outside, 'other'), { recursive: true });
  await mkdir(proj);
  const a = path.join(outside, 'song.wav');
  await writeFile(a, wav({ fill: 1 }));
  const sameBytes = path.join(outside, 'other', 'song.wav');
  await writeFile(sameBytes, wav({ fill: 1 }));
  const diffDir = path.join(outside, 'diff');
  await mkdir(diffDir);
  const diff = path.join(diffDir, 'song.wav');
  await writeFile(diff, wav({ fill: 2 }));

  const first = await store.copyIntoProject(proj, a);
  assert.equal(first.status, 'copied');
  assert.equal(first.path, path.join(proj, 'audio', 'song.wav'));
  assert.deepEqual(await readFile(first.path), await readFile(a));

  const again = await store.copyIntoProject(proj, sameBytes); // same name, same bytes
  assert.deepEqual([again.status, again.path, again.renamed], ['reused', first.path, false]);

  const other = await store.copyIntoProject(proj, diff); // same name, different bytes
  assert.deepEqual([other.status, other.renamed], ['copied', true]);
  assert.equal(other.path, path.join(proj, 'audio', 'song (2).wav'));
  assert.deepEqual(await readFile(first.path), await readFile(a), 'the existing file must not be overwritten');

  const otherAgain = await store.copyIntoProject(proj, diff); // finds its own earlier copy
  assert.deepEqual([otherAgain.status, otherAgain.path], ['reused', other.path]);

  const inPlace = await store.copyIntoProject(proj, first.path); // already inside the project
  assert.deepEqual([inPlace.status, inPlace.path], ['in-project', first.path]);
  const loose = path.join(proj, 'loose.wav'); // inside the project but not under audio/
  await writeFile(loose, wav());
  assert.equal((await store.copyIntoProject(proj, loose)).path, loose);

  assert.deepEqual((await readdir(path.join(proj, 'audio'))).sort(), ['song (2).wav', 'song.wav'], 'no temp files left');
  await assert.rejects(store.copyIntoProject(proj, path.join(outside, 'nope.wav')), { code: 'ENOENT' });
});

test('save + reopen after moving the folder; audioFiles table has hash, size, real format', async (t) => {
  const dir = await scratch(t);
  const proj = path.join(dir, 'Proj');
  await mkdir(path.join(proj, 'audio'), { recursive: true });
  const bytes = wav({ sampleRate: 22050, channels: 2, fill: 3 });
  await writeFile(path.join(proj, 'audio', 'a.wav'), bytes);
  const show = {
    id: 'show_1',
    title: 'Set',
    projectDir: proj,
    items: [
      { id: 'song_1', kind: 'song', title: 'One', audioPath: path.join(proj, 'audio', 'a.wav'), duration: 0.05, events: [{ id: 'e', time: 0.01 }] },
      { id: 'song_2', kind: 'song', title: 'Same file again', audioPath: path.join(proj, 'audio', 'a.wav'), duration: 0.05, events: [] },
      { id: 'song_3', kind: 'song', title: 'Gone', audioPath: path.join(proj, 'audio', 'missing.wav'), duration: 3, events: [] },
    ],
  };
  const saved = await store.writeProject(proj, show, { now: 1234 });
  assert.equal(saved.projectDir, proj);
  assert.equal(saved.updatedAt, 1234);
  const disk = JSON.parse(await readFile(path.join(proj, 'show.kshow.json'), 'utf8'));
  assert.equal(disk.projectFormat, 1);
  assert.equal('projectDir' in disk, false);
  assert.deepEqual(disk.items.map((i) => i.audioPath), ['audio/a.wav', 'audio/a.wav', 'audio/missing.wav']);
  assert.deepEqual(disk.audioFiles, {
    'audio/a.wav': {
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes: bytes.length,
      sampleRate: 22050,
      channels: 2,
      duration: 0.05,
    },
  });
  assert.deepEqual((await readdir(proj)).sort(), ['audio', 'show.kshow.json'], 'no temp file, no exports/ created');

  // the file changes on disk -> the table follows on the next save
  const replaced = wav({ sampleRate: 48000, channels: 1, fill: 9, seconds: 0.1 });
  await writeFile(path.join(proj, 'audio', 'a.wav'), replaced);
  await store.writeProject(proj, show);
  const disk2 = JSON.parse(await readFile(path.join(proj, 'show.kshow.json'), 'utf8'));
  assert.equal(disk2.audioFiles['audio/a.wav'].sha256, createHash('sha256').update(replaced).digest('hex'));
  assert.equal(disk2.audioFiles['audio/a.wav'].sampleRate, 48000);

  const movedTo = path.join(dir, 'Renamed Elsewhere');
  await rename(proj, movedTo);
  const reopened = await store.readProject(movedTo);
  assert.equal(reopened.projectDir, movedTo);
  assert.equal(reopened.items[0].audioPath, path.join(movedTo, 'audio', 'a.wav'));
  assert.equal(JSON.stringify(reopened).includes('Proj'), false, 'nothing may reference the old location');
  assert.deepEqual(reopened.items.map((i) => i.id), ['song_1', 'song_2', 'song_3']);
});

test('collect: copies external audio once per file, reports missing per song, never blocks the rest', async (t) => {
  const dir = await scratch(t);
  const proj = path.join(dir, 'Proj');
  const ext = path.join(dir, 'ext');
  await mkdir(proj);
  await mkdir(ext);
  await writeFile(path.join(ext, 'shared.wav'), wav({ fill: 4 }));
  const show = {
    id: 's',
    title: 'T',
    audioPath: path.join(ext, 'shared.wav'),
    items: [
      { id: 'a', kind: 'song', title: 'A', audioPath: path.join(ext, 'shared.wav') },
      { id: 'b', kind: 'song', title: 'B', audioPath: path.join(ext, 'shared.wav') },
      { id: 'c', kind: 'song', title: 'C', audioPath: path.join(ext, 'not-there.mp3') },
      { id: 'k', kind: 'break', title: 'Break' },
    ],
  };
  const scan = await store.scanExternalAudio(proj, show);
  assert.equal(scan.files.length, 2);
  assert.equal(scan.missing, 1);
  assert.equal(scan.totalBytes, wav().length);
  assert.deepEqual(scan.files[0].songs, ['A', 'B']);

  const outcome = await store.collectExternalAudio(proj, show);
  assert.deepEqual(outcome.results.map((r) => [r.songId, r.status]), [['a', 'copied'], ['b', 'copied'], ['c', 'missing']]);
  assert.deepEqual(await readdir(path.join(proj, 'audio')), ['shared.wav']);
  const next = core.applyPathMap(show, outcome.pathMap);
  assert.equal(next.items[0].audioPath, path.join(proj, 'audio', 'shared.wav'));
  assert.equal(next.items[1].audioPath, next.items[0].audioPath);
  assert.equal(next.audioPath, next.items[0].audioPath);
  assert.equal(next.items[2].audioPath, path.join(ext, 'not-there.mp3'));
  assert.deepEqual(next.items.map((i) => i.id), ['a', 'b', 'c', 'k']);
  assert.equal(existsSync(path.join(ext, 'shared.wav')), true, 'the original is not moved or deleted');
  assert.equal((await store.scanExternalAudio(proj, next)).files.length, 1);
});

test('save as to another folder copies the in-project audio and leaves the old project alone', async (t) => {
  const dir = await scratch(t);
  const from = path.join(dir, 'A');
  const to = path.join(dir, 'B');
  await mkdir(path.join(from, 'audio'), { recursive: true });
  await mkdir(path.join(to, 'audio'), { recursive: true });
  await writeFile(path.join(from, 'audio', 'one.wav'), wav({ fill: 1 }));
  await writeFile(path.join(from, 'audio', 'two.wav'), wav({ fill: 2 }));
  await writeFile(path.join(to, 'audio', 'two.wav'), wav({ fill: 7 })); // a different file already there
  const show = {
    id: 's',
    items: [
      { id: '1', kind: 'song', title: 'One', audioPath: path.join(from, 'audio', 'one.wav') },
      { id: '2', kind: 'song', title: 'Two', audioPath: path.join(from, 'audio', 'two.wav') },
    ],
  };
  const outcome = await store.copyProjectAudio(from, to, show);
  const moved = core.applyPathMap(show, outcome.pathMap);
  assert.deepEqual(moved.items.map((i) => i.audioPath), [path.join(to, 'audio', 'one.wav'), path.join(to, 'audio', 'two (2).wav')]);
  assert.deepEqual(await readFile(path.join(to, 'audio', 'two.wav')), wav({ fill: 7 }));
  assert.deepEqual((await readdir(path.join(from, 'audio'))).sort(), ['one.wav', 'two.wav']);
});

test('registry in config.json is read-modify-write: other settings survive', async (t) => {
  const dir = await scratch(t);
  const config = path.join(dir, 'config.json');
  await writeFile(config, JSON.stringify({ midiPortName: 'MIDIDMX', playlistDownloadDir: 'D:\\x', midiMap: { a: 1 } }));
  const proj = path.join(dir, 'P');
  await store.writeProject(proj, { id: 'show_p', title: 'P', items: [] }); // zero songs is allowed
  await Promise.all([
    store.registerProject(config, { id: 'show_p', title: 'P', updatedAt: 1 }, proj),
    store.registerProject(config, { id: 'show_q', title: 'Q' }, path.join(dir, 'Gone')),
  ]);
  const cfg = JSON.parse(await readFile(config, 'utf8'));
  assert.equal(cfg.midiPortName, 'MIDIDMX');
  assert.equal(cfg.playlistDownloadDir, 'D:\\x');
  assert.deepEqual(cfg.midiMap, { a: 1 });
  assert.equal(cfg.projects.length, 2);

  const shows = path.join(dir, 'shows');
  await mkdir(shows);
  await writeFile(path.join(shows, 'show_p.kshow.json'), JSON.stringify({ id: 'show_p', title: 'legacy twin', updatedAt: 9 }));
  await writeFile(path.join(shows, 'old.kshow.json'), JSON.stringify({ id: 'old', title: 'Old', audioPath: 'D:\\gone.mp3', updatedAt: 2 }));
  await writeFile(path.join(shows, 'broken.kshow.json'), '{');
  const library = await store.listLibrary(config, shows);
  assert.deepEqual(library.map((s) => [s.title, !!s.projectDir, !!s.projectMissing]), [
    ['P', true, false],
    ['Old', false, false],
    ['Q', true, true],
  ]);
  await store.forgetProject(config, path.join(dir, 'Gone'));
  assert.equal((await store.listLibrary(config, shows)).length, 2);
  assert.equal(existsSync(path.join(shows, 'show_p.kshow.json')), true, 'legacy file is never deleted');
});

// ---- Audio header parse ----------------------------------------------------

test('audio format comes from the file header; unknown formats give null', () => {
  assert.deepEqual(probe.parseAudioHeader(wav({ sampleRate: 44100, channels: 2 })), { sampleRate: 44100, channels: 2 });
  // MPEG-1 Layer III, 128 kbps, 44.1 kHz, joint stereo: FF FB 90 64, frame length 417
  const frame = Buffer.alloc(417);
  Buffer.from([0xff, 0xfb, 0x90, 0x64]).copy(frame);
  assert.deepEqual(probe.parseAudioHeader(Buffer.concat([frame, frame, frame])), { sampleRate: 44100, channels: 2 });
  // MPEG-2 Layer III, 64 kbps, 24 kHz, mono: FF F3 84 C4, frame length 192
  const f2 = Buffer.alloc(192);
  Buffer.from([0xff, 0xf3, 0x84, 0xc4]).copy(f2);
  assert.deepEqual(probe.parseAudioHeader(Buffer.concat([f2, f2])), { sampleRate: 24000, channels: 1 });
  const flac = Buffer.alloc(42);
  flac.write('fLaC', 0);
  flac[8 + 10] = 0x0b; // 48000 Hz = 0x0BB80, 2 channels
  flac[8 + 11] = 0xb8;
  flac[8 + 12] = 0x02;
  assert.deepEqual(probe.parseAudioHeader(flac), { sampleRate: 48000, channels: 2 });
  const m4a = Buffer.alloc(64);
  m4a.write('ftypM4A ', 4);
  assert.deepEqual(probe.parseAudioHeader(m4a), { sampleRate: null, channels: null });
  assert.deepEqual(probe.parseAudioHeader(Buffer.from('not audio at all, just text')), { sampleRate: null, channels: null });
});

// ---- Version history (electron/showHistory.ts) -------------------------------

test('history port: ten drafts per show, all named checkpoints, survives a restart', async (t) => {
  const dir = await scratch(t);
  const show = { id: 'first', title: 'Concert', items: [{ id: 'song', title: 'Opener', audioPath: 'opener.wav', events: [{ id: 'cue', time: 5 }] }] };
  const history = showHistory.createHistory(dir);
  const checkpoint = await history.save(show, 'Opening night');
  const other = { ...show, id: 'second' };
  const first = await history.save(other);
  assert.equal(await history.save(other), first);
  await Promise.all(Array.from({ length: 12 }, (_, i) => history.save({ ...show, title: String(i) })));
  await writeFile(path.join(dir, 'interrupted.json.tmp'), '{');
  const reopened = showHistory.createHistory(dir);
  const rows = await reopened.list();
  assert.equal(rows.length, 12);
  assert.deepEqual(rows.filter((row) => row.id === show.id && !row.name).map((row) => row.title),
    ['11', '10', '9', '8', '7', '6', '5', '4', '3', '2']);
  assert.deepEqual((await reopened.read(checkpoint)).show, show);
  await assert.rejects(reopened.read('../example'), /Invalid version/);
});
