// .kproject / .ksong: package round trip, bringing an edited song back,
// refusing bad or newer files, and relinking missing audio.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createWriteStream, existsSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import yazl from 'yazl';
import { loadElectronModules } from './loadTs.mjs';

const { projectStore: store, shareCore: core, sharePackage: share } = await loadElectronModules([
  'projectCore', 'audioProbe', 'projectStore', 'shareCore', 'sharePackage',
]);

async function scratch(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'kss-share-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const cue = (id, time, extra = {}) => ({ id, type: 'cue', time, page: 0, slot: 1, label: 'LOOK', color: '#38bdf8', ...extra });
const song = (id, title, audioPath, events) => ({
  id, kind: 'song', title, audioPath, audioName: path.basename(audioPath), duration: 10, bpm: 120,
  sections: [{ id: 's1', name: 'Intro', start: 0, end: 10, color: '#38bdf8' }], events, markers: [],
});
const palette = {
  showName: 'Band Show',
  images: ['a'.repeat(32)],
  pages: [{ index: 0, name: 'ONE', hits: [], cues: [
    { cueId: 'K1', name: 'FIRST', empty: false, sprite: null },
    { cueId: 'K2', name: 'SECOND', empty: false, sprite: { guid: 'a'.repeat(32), x: 0, yTop: 0, width: 8, height: 8, atlasW: 8, atlasH: 8, v: 1 } },
  ] }],
};
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(20)]);

/** The owner's project on "machine A": two songs and a break. One song's audio lives outside the project. */
async function ownerProject(dir) {
  const root = path.join(dir, 'owner', 'My Set');
  await mkdir(path.join(root, 'audio'), { recursive: true });
  await mkdir(path.join(dir, 'owner', 'music'), { recursive: true });
  const a = path.join(root, 'audio', '01 - A.mp3');
  const b = path.join(dir, 'owner', 'music', 'B.mp3');
  await writeFile(a, 'audio of song A');
  await writeFile(b, 'audio of song B, longer');
  await writeFile(path.join(dir, 'atlas.png'), PNG);
  return {
    root,
    show: await store.writeProject(root, {
      id: 'show_owner', title: 'My Set', activeItemId: 'song_b', artist: 'Band',
      items: [
        song('song_a', 'Alpha', a, [cue('e1', 1), cue('e2', 2)]),
        { id: 'brk_1', kind: 'break', title: 'Intermission', duration: 15, waitForGo: true, lightingMode: 'blackout', notes: '' },
        song('song_b', 'Beta', b, [cue('e1', 3)]),
      ],
    }),
  };
}

const send = (dir, show, options = {}) =>
  share.writePackage(path.join(dir, options.file ?? 'out.kproject'), {
    kind: 'project', includeAudio: true, app: '0.0.1', now: 1, from: 'Alex', note: 'hi', show,
    paletteSource: { palette, files: { ['a'.repeat(32)]: path.join(dir, 'atlas.png') } },
    ...options,
  });
const sendSong = (dir, show, songId, options = {}) => send(dir, show, { kind: 'song', songId, file: `${songId}.ksong`, ...options });
const receive = async (dir, file, machine = 'friend') => {
  const parent = path.join(dir, machine);
  await mkdir(parent, { recursive: true });
  return share.createProjectFromPackage(await share.openPackage(file), parent);
};
const editSong = (show, id, change) => ({ ...show, items: show.items.map((item) => (item.id === id ? change(structuredClone(item)) : item)) });
const find = (show, id) => show.items.find((item) => item.id === id);
const hashes = async (show) => Object.fromEntries(Object.entries(await share.gatherAudio(show)).map(([id, source]) => [id, source.sha256]));
const plan = async (show, pkg) => core.planImport(show, pkg.manifest, await hashes(show));

// ---- Handing over a whole project -------------------------------------------

test('a whole project round-trips to another folder with audio, breaks and palette', async (t) => {
  const dir = await scratch(t);
  const { show, root } = await ownerProject(dir);
  const result = await send(dir, show);
  assert.deepEqual([result.songs, result.included, result.withoutAudio.length], [2, 2, 0]);

  const got = await receive(dir, result.path);
  await rm(path.join(dir, 'owner'), { recursive: true }); // nothing may still depend on the sender's machine
  const folder = path.join(dir, 'friend', 'My Set');
  assert.equal(got.projectDir, folder);
  assert.notEqual(got.id, show.id); // a copy is a project of its own, like Save As
  assert.deepEqual(got.items.map((item) => item.id), ['song_a', 'brk_1', 'song_b']);
  assert.deepEqual(got.items[1], show.items[1]);
  assert.deepEqual(find(got, 'song_a').events, find(show, 'song_a').events);
  assert.equal(got.activeItemId, 'song_b');
  assert.equal(got.artist, 'Band');
  assert.equal(got.duration, 10); // the launcher card reads the top-level mirror
  assert.equal(await readFile(find(got, 'song_a').audioPath, 'utf8'), 'audio of song A');
  assert.equal(await readFile(find(got, 'song_b').audioPath, 'utf8'), 'audio of song B, longer');
  assert.ok(find(got, 'song_b').audioPath.startsWith(path.join(folder, 'audio')));
  const received = await share.readProjectPalette(folder);
  assert.equal(received.palette.pages[0].cues[1].name, 'SECOND');
  assert.deepEqual(await readFile(received.files['a'.repeat(32)]), PNG);
  assert.deepEqual((await readdir(path.join(dir, 'friend'))), ['My Set']); // no staging folder left
  assert.ok(!root.startsWith(folder));
});

test('opening the same file twice never touches the first copy', async (t) => {
  const dir = await scratch(t);
  const { show } = await ownerProject(dir);
  const { path: file } = await send(dir, show);
  const first = await receive(dir, file);
  const second = await receive(dir, file);
  assert.equal(path.basename(second.projectDir), 'My Set (2)');
  assert.notEqual(first.id, second.id);
});

test('nothing about the sender’s disk is in the file', async (t) => {
  const dir = await scratch(t);
  const { show } = await ownerProject(dir);
  const { manifest } = await share.openPackage((await send(dir, show)).path);
  const json = JSON.stringify(manifest);
  assert.ok(!json.includes(path.basename(dir)), 'no part of a local path');
  assert.ok(!/[A-Za-z]:\\\\/.test(json), 'no absolute Windows path');
  assert.ok(!json.includes('projectDir'));
});

test('without audio: the files are named, found by checksum, and copied in', async (t) => {
  const dir = await scratch(t);
  const { show } = await ownerProject(dir);
  const result = await send(dir, show, { includeAudio: false });
  assert.deepEqual(result.withoutAudio, ['Alpha', 'Beta']);
  assert.ok(result.bytes < 20000);
  const got = await receive(dir, result.path);
  assert.equal(find(got, 'song_a').audioPath, path.join(got.projectDir, 'audio', '01 - A.mp3'));
  const missing = await share.listMissingAudio(got);
  assert.deepEqual(missing.map((entry) => entry.name), ['01 - A.mp3', 'B.mp3']);

  // Their copy of A has another name; "B.mp3" is a different file with the right name.
  const music = path.join(dir, 'friend', 'music', 'deep');
  await mkdir(music, { recursive: true });
  await writeFile(path.join(music, 'renamed.mp3'), 'audio of song A');
  await writeFile(path.join(music, 'B.mp3'), 'some other recording');
  const found = await share.searchAudio(missing, path.join(dir, 'friend', 'music'));
  assert.deepEqual(found.map(({ songId, exact }) => [songId, exact]).sort(), [['song_a', true], ['song_b', false]]);
  const linked = await share.linkAudio(found, got.projectDir);
  assert.ok(linked.every((entry) => entry.path.startsWith(path.join(got.projectDir, 'audio')) && existsSync(entry.path)));
});

test('a song whose audio is missing on the sending side is sent by name and reported', async (t) => {
  const dir = await scratch(t);
  const { show } = await ownerProject(dir);
  await rm(find(show, 'song_b').audioPath);
  const result = await send(dir, show);
  assert.deepEqual(result.withoutAudio, ['Beta']);
  assert.equal((await share.listMissingAudio(await receive(dir, result.path))).length, 1);
});

// ---- One song out and back ---------------------------------------------------

test('an edited song comes back into its place; everything else is untouched', async (t) => {
  const dir = await scratch(t);
  const { show, root } = await ownerProject(dir);
  const theirs = await receive(dir, (await sendSong(dir, show, 'song_a')).path);
  assert.deepEqual(theirs.items.map((item) => item.id), ['song_a']);
  const edited = editSong(theirs, 'song_a', (item) => ({
    ...item, bpm: 128, events: [cue('e1', 1), cue('e2', 2.5), cue('e3', 4)],
  }));
  const back = await share.openPackage((await sendSong(dir, edited, 'song_a', { file: 'back.ksong' })).path);
  assert.equal(back.manifest.origin.showId, 'show_owner'); // says which set it belongs to

  const [row] = await plan(show, back);
  assert.equal(row.state, 'clean');
  assert.equal(row.action, 'replace');
  assert.equal(row.audio, 'same');
  assert.deepEqual(row.replaceChanges, ['Tempo: 120 becomes 128 BPM', 'Light cues: 1 added, 1 changed']);
  assert.deepEqual(row.yourChanges, []);

  const before = structuredClone(show);
  const result = await share.importIntoShow(back, show, root, [{ songId: 'song_a', action: 'replace', targetId: 'song_a' }]);
  assert.deepEqual(show, before, 'the show passed in is not modified, so undo has something to go back to');
  assert.deepEqual(result.show.items.map((item) => item.id), ['song_a', 'brk_1', 'song_b']);
  assert.equal(find(result.show, 'song_a').events.length, 3);
  assert.equal(find(result.show, 'song_a').audioPath, find(show, 'song_a').audioPath); // same file, no second copy
  assert.equal(find(result.show, 'song_a').cuesNeedReview, undefined);
  assert.deepEqual(find(result.show, 'song_b'), find(show, 'song_b'));
  assert.deepEqual(result.show.items[1], show.items[1]);
  assert.equal(result.show.id, 'show_owner');
  assert.deepEqual(await readdir(path.join(root, 'audio')), ['01 - A.mp3']);

  // The next round starts from the merged version, not from the first one.
  const again = await share.openPackage((await sendSong(dir, editSong(result.show, 'song_a', (i) => ({ ...i, bpm: 130 })), 'song_a')).path);
  const [second] = await plan(edited, again);
  assert.equal(second.state, 'clean');
});

test('when both sides edited the song, keeping both is the default and both edits are listed', async (t) => {
  const dir = await scratch(t);
  const { show, root } = await ownerProject(dir);
  const theirs = editSong(await receive(dir, (await sendSong(dir, show, 'song_a')).path), 'song_a', (item) => ({ ...item, title: 'Alpha v2' }));
  const back = await share.openPackage((await sendSong(dir, theirs, 'song_a', { file: 'back.ksong' })).path);
  const mine = editSong(show, 'song_a', (item) => ({ ...item, events: [...item.events, cue('mine', 7)] }));

  const [row] = await plan(mine, back);
  assert.equal(row.state, 'conflict');
  assert.equal(row.action, 'add');
  assert.deepEqual(row.theirChanges, ['Title: "Alpha" becomes "Alpha v2"']);
  assert.deepEqual(row.yourChanges, ['Light cues: 1 added']);

  const result = await share.importIntoShow(back, mine, root, [{ songId: 'song_a', action: 'add' }]);
  assert.equal(result.show.items.length, 4);
  assert.deepEqual(result.show.items[0], mine.items[0]);
  assert.equal(result.show.items[1].title, 'Alpha v2 (from Alex)');
  assert.equal(new Set(result.show.items.map((item) => item.id)).size, 4);
});

test('a second version from the same person follows the first; a third person’s edit is a conflict', async (t) => {
  const dir = await scratch(t);
  const { show, root } = await ownerProject(dir);
  const out = (await sendSong(dir, show, 'song_a', { sender: 'owner' })).path;
  const alex = await receive(dir, out, 'alex');
  const kim = await receive(dir, out, 'kim');
  const v1 = editSong(alex, 'song_a', (item) => ({ ...item, bpm: 121 }));
  const first = await share.openPackage((await sendSong(dir, v1, 'song_a', { file: 'v1.ksong', sender: 'alex', now: 10 })).path);
  const merged = (await share.importIntoShow(first, show, root, [{ songId: 'song_a', action: 'replace' }])).show;

  const v2 = editSong(v1, 'song_a', (item) => ({ ...item, bpm: 122 }));
  const second = await share.openPackage((await sendSong(dir, v2, 'song_a', { file: 'v2.ksong', sender: 'alex', now: 20 })).path);
  assert.deepEqual((await plan(merged, second)).map((row) => [row.state, row.action]), [['clean', 'replace']]);
  // ...but not when the owner worked on it in between, nor when it is somebody else's.
  const worked = editSong(merged, 'song_a', (item) => ({ ...item, title: 'Mine' }));
  assert.equal((await plan(worked, second))[0].state, 'conflict');
  const other = editSong(kim, 'song_a', (item) => ({ ...item, bpm: 90 }));
  const fromKim = await share.openPackage((await sendSong(dir, other, 'song_a', { file: 'k.ksong', sender: 'kim', now: 30 })).path);
  assert.equal((await plan(merged, fromKim))[0].state, 'conflict');
  // Opening the first file once more after moving on is recognised as old news.
  assert.equal((await plan(worked, first))[0].state, 'unchanged');
});

test('a returned project only proposes the songs that were edited', async (t) => {
  const dir = await scratch(t);
  const { show, root } = await ownerProject(dir);
  const theirs = editSong(await receive(dir, (await send(dir, show)).path), 'song_b', (item) => ({ ...item, bpm: 99 }));
  const back = await share.openPackage((await send(dir, theirs, { file: 'back.kproject' })).path);
  // Meanwhile the owner edited the other song: the untouched copy must not be offered as an edit.
  const mine = editSong(show, 'song_a', (item) => ({ ...item, events: [] }));
  const rows = await plan(mine, back);
  assert.deepEqual(rows.map((row) => [row.songId, row.state, row.action]), [['song_a', 'unchanged', 'skip'], ['song_b', 'clean', 'replace']]);
  const result = await share.importIntoShow(back, mine, root, rows.map(({ songId, action }) => ({ songId, action })));
  assert.deepEqual(find(result.show, 'song_a'), find(mine, 'song_a'));
  assert.equal(find(result.show, 'song_b').bpm, 99);
});

test('importing one’s own older export again is not mistaken for somebody’s edit', async (t) => {
  const dir = await scratch(t);
  const { show, root } = await ownerProject(dir);
  const own = await share.openPackage((await sendSong(dir, show, 'song_a')).path);
  assert.equal((await plan(show, own))[0].state, 'same');
  const newer = editSong(show, 'song_a', (item) => ({ ...item, bpm: 200 }));
  assert.equal((await plan(newer, own))[0].action, 'add'); // cannot be told apart from an edit: keep both
  await assert.rejects(share.importIntoShow(own, show, root, [{ songId: 'song_a', action: 'replace', targetId: 'song_b2' }]), /nothing to replace/);
});

test('a song made from scratch is matched to its counterpart but not replaced by default', async (t) => {
  const dir = await scratch(t);
  const { show, root } = await ownerProject(dir);
  const file = path.join(dir, 'their-copy.mp3');
  await writeFile(file, 'audio of song A');
  const pkg = await share.openPackage((await sendSong(dir, { id: 'x', title: 'X', items: [song('song_zz', 'My take', file, [cue('n', 1)])] }, 'song_zz')).path);
  const [row] = await plan(show, pkg);
  assert.deepEqual([row.state, row.match.id, row.match.by, row.action], ['similar', 'song_a', 'audio', 'add']);
  const result = await share.importIntoShow(pkg, show, root, [{ songId: 'song_zz', action: 'replace', targetId: 'song_a' }]);
  assert.equal(result.show.items[0].id, 'song_a'); // the owner's id is permanent
  assert.equal(result.show.items[0].title, 'My take');
});

test('different audio: included is copied without overwriting, not included keeps yours and flags the cues', async (t) => {
  const dir = await scratch(t);
  const { show, root } = await ownerProject(dir);
  const theirs = await receive(dir, (await sendSong(dir, show, 'song_a')).path);
  await writeFile(find(theirs, 'song_a').audioPath, 'a louder master of A');
  const withAudio = await share.openPackage((await sendSong(dir, theirs, 'song_a', { file: 'w.ksong' })).path);
  assert.ok((await plan(show, withAudio))[0].replaceChanges.includes('A different audio file'));
  assert.equal((await plan(show, withAudio))[0].state, 'clean');
  const a = await share.importIntoShow(withAudio, show, root, [{ songId: 'song_a', action: 'replace' }]);
  assert.equal(path.basename(find(a.show, 'song_a').audioPath), '01 - A (2).mp3');
  assert.equal(await readFile(path.join(root, 'audio', '01 - A.mp3'), 'utf8'), 'audio of song A');

  const without = await share.openPackage((await sendSong(dir, theirs, 'song_a', { file: 'n.ksong', includeAudio: false })).path);
  const b = await share.importIntoShow(without, show, root, [{ songId: 'song_a', action: 'replace' }]);
  assert.equal(find(b.show, 'song_a').audioPath, find(show, 'song_a').audioPath);
  assert.equal(find(b.show, 'song_a').cuesNeedReview, true);
});

test('cues that are another look in the local palette are named', () => {
  const items = [song('s', 'S', 'a.mp3', [cue('1', 0, { slot: 0 }), cue('2', 1, { slot: 1 })])];
  const mine = { pages: [{ cues: [{ cueId: 'K1', name: 'FIRST' }, { cueId: 'Z', name: 'OTHER' }], hits: [] }] };
  assert.deepEqual(core.paletteMismatches(items, palette, mine), ['SECOND is OTHER here']);
});

// ---- Refusing files ------------------------------------------------------------

async function rawZip(file, entries) {
  const zip = new yazl.ZipFile();
  for (const [name, data] of entries) zip.addBuffer(Buffer.from(data), name);
  zip.end();
  await pipeline(zip.outputStream, createWriteStream(file));
  return file;
}
/** yazl refuses to write unsafe names, so they are patched in afterwards (same length). */
async function patched(file, from, to) {
  const bytes = await readFile(file);
  for (let at = bytes.indexOf(from); at >= 0; at = bytes.indexOf(from, at + 1)) bytes.write(to, at, 'latin1');
  await writeFile(file, bytes);
  return file;
}
const minimal = (extra = {}) => ({
  kohadaPackage: 'song', packageFormat: 1, projectFormat: 1, app: '9.9.9',
  show: { title: 'S', items: [{ ...song('song_a', 'S', '', []), audioPath: '' }] }, songs: {}, audio: {}, ...extra,
});

test('newer files are refused before anything else is looked at', () => {
  assert.throws(() => core.parseManifest({ kohadaPackage: 'hologram', packageFormat: 2, app: '9.9.9' }), /newer version.*9\.9\.9.*Update/);
  assert.throws(() => core.parseManifest(minimal({ projectFormat: 2 })), /newer version/);
  assert.equal(core.parseManifest(minimal()).show.items.length, 1);
});

test('content this version does not know, or that is broken, is refused', () => {
  const withItem = (change) => minimal({ show: { title: 'S', items: [{ ...song('song_a', 'S', '', []), audioPath: '', ...change }] } });
  assert.throws(() => core.parseManifest(withItem({ events: [{ id: 'x', type: 'laser-ballet', time: 1 }] })), /does not know.*Update/);
  assert.throws(() => core.parseManifest(withItem({ events: [{ id: 'x', type: 'cue', time: 'soon' }] })), /damaged/);
  assert.throws(() => core.parseManifest(withItem({ events: 'none' })), /damaged/);
  assert.throws(() => core.parseManifest(withItem({ audioPath: '\\\\evil\\share\\a.mp3' })), /outside the file/);
  assert.throws(() => core.parseManifest(withItem({ audioPath: '../../a.mp3' })), /outside the file/);
  assert.throws(() => core.parseManifest(minimal({ audio: { 'audio/../x.mp3': {} } })), /unexpected audio/);
  assert.throws(() => core.parseManifest({ hello: 1 }), /not a Kohada/);
  const styled = core.parseManifest(withItem({ sections: [{ start: 0, end: 1, color: 'url(https://example.com/x)' }] }));
  assert.equal('color' in styled.show.items[0].sections[0], false);
});

test('only the known entries may be in the zip', async (t) => {
  const dir = await scratch(t);
  const manifest = ['kohada-package.json', JSON.stringify(minimal())];
  const at = (name) => path.join(dir, name);
  await assert.rejects(share.openPackage(await rawZip(at('1'), [manifest, ['run.bat', 'x']])), /does not belong.*run\.bat/);
  await assert.rejects(share.openPackage(await rawZip(at('2'), [manifest, ['audio/run.exe', 'x']])), /does not belong/);
  await assert.rejects(share.openPackage(await rawZip(at('3'), [manifest, ['audio/a/b.mp3', 'x']])), /does not belong/);
  await assert.rejects(share.openPackage(await rawZip(at('4'), [manifest, ['audio/a.mp3', 'x']])), /does not list/);
  await assert.rejects(share.openPackage(await patched(await rawZip(at('5'), [manifest, ['audio/aaaaa.mp3', 'x']]), 'audio/aaaaa.mp3', '../../aaaaa.mp3')), /unsafe|does not belong/);
  await assert.rejects(share.openPackage(await patched(await rawZip(at('6'), [manifest, ['audio/xx1.mp3', 'x']]), 'audio/xx1.mp3', 'C:\\ab\\xx1.mp3')), /unsafe|does not belong/);
  await assert.rejects(share.openPackage(await rawZip(at('7'), [['readme.txt', 'x']])), /does not belong/);
  await assert.rejects(share.openPackage(await rawZip(at('8'), [])), /not a Kohada/);
  // A newer file may contain new kinds of entries: say "update", not "does not belong".
  const newer = ['kohada-package.json', JSON.stringify({ ...minimal(), packageFormat: 2 })];
  await assert.rejects(share.openPackage(await rawZip(at('10'), [newer, ['video/intro.mp4', 'x']])), /newer version/);
  await writeFile(at('9'), 'not a zip at all');
  await assert.rejects(share.openPackage(at('9')), /cannot be opened/);
});

test('names Windows treats specially are never written', () => {
  for (const name of ['con.mp3', 'a.mp3:evil', '..', 'a/b.mp3', 'a\\b.mp3', 'x.mp3 ', '']) assert.equal(core.isSafeFileName(name), false, name);
  assert.equal(core.safeFileName('..\\..\\Set: "One"?', 'x'), '_.._Set_ _One_');
  assert.equal(core.safeFileName('NUL', 'Show'), 'Show');
});

test('a cut-off or altered file changes nothing on disk', async (t) => {
  const dir = await scratch(t);
  const { show, root } = await ownerProject(dir);
  const { path: file } = await send(dir, show);
  const bytes = await readFile(file);
  const cut = path.join(dir, 'cut.kproject');
  await writeFile(cut, bytes.subarray(0, bytes.length - 200));
  await assert.rejects(share.openPackage(cut), /cannot be opened/);

  const altered = await patched(file, 'audio of song A', 'AUDIO of song A');
  await assert.rejects(receive(dir, altered), /damaged/);
  assert.deepEqual(await readdir(path.join(dir, 'friend')), []);
  const opened = await share.openPackage(altered);
  const other = { ...show, items: show.items.filter((item) => item.id !== 'song_a') };
  await assert.rejects(share.importIntoShow(opened, other, root, [{ songId: 'song_a', action: 'add' }]), /damaged/);
  assert.deepEqual(await readdir(path.join(root, 'audio')), ['01 - A.mp3']);
});

test('a failed export leaves no file behind', async (t) => {
  const dir = await scratch(t);
  const { show } = await ownerProject(dir);
  await assert.rejects(send(dir, { ...show, items: [] }), /nothing in this show/);
  await assert.rejects(send(dir, show, { paletteSource: { palette, files: { ['a'.repeat(32)]: path.join(dir, 'gone.png') } } }));
  assert.equal((await readdir(dir)).filter((name) => name.includes('kproject')).length, 0);
  assert.ok((await stat(dir)).isDirectory());
});
