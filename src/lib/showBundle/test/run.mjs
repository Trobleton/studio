// Run from anywhere with Node 24: node src/lib/showBundle/test/run.mjs
// Needs the sibling Unity project (read only) for the Blood Bag tests. Writes nothing.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js'; // already in node_modules, used by show-bundle-format/tools
import { fileURLToPath } from 'node:url';

// The package is CommonJS and the module uses extensionless imports (for Vite and tsc).
const moduleDir = new URL('../', import.meta.url).href;
registerHooks({
  resolve(specifier, context, next) {
    if (context.parentURL?.startsWith(moduleDir) && specifier.startsWith('.') && !/\.\w+$/.test(specifier)) {
      return { url: new URL(specifier + '.ts', context.parentURL).href, format: 'module-typescript', shortCircuit: true };
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url.startsWith(moduleDir) && url.endsWith('.ts')) {
      return { format: 'module', shortCircuit: true, source: stripTypeScriptTypes(readFileSync(fileURLToPath(url), 'utf8')) };
    }
    return next(url, context);
  },
});
const {
  compileShow, serializeManifest, sha256Hex, showHashToInt32, createSongEvaluator, createShowEvaluator,
  PROBLEM_CODES, EVENT_PRIORITY,
} = await import(moduleDir + 'index.ts');

const studio = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const read = path => readFileSync(resolve(studio, path), 'utf8');
const json = path => JSON.parse(read(path));
const nodeSha = data => createHash('sha256').update(data).digest('hex');
async function studioModule(file) {
  const js = stripTypeScriptTypes(read(file));
  return import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
}

const matchesSchema = new Ajv2020().compile(json('show-bundle-format/show.schema.json'));
const assertSchema = manifest => assert(matchesSchema(manifest), JSON.stringify(matchesSchema.errors));

// ------------------------------------------------------------ synthetic fixtures

const tiles = (prefix, n) => Array.from({ length: n }, (_, i) => ({ cueId: `${prefix}${i}`, name: `${prefix}${i}` }));
function source(overrides = {}) {
  const pages = [0, 1].map(p => ({ cues: tiles(`C${p}_`, 32), hits: tiles(`H${p}_`, 8) }));
  pages[1].cues[31] = { cueId: '', name: 'label only' };
  const cues = [
    { name: 'Idle' }, { name: 'House' },
    ...pages.flatMap(p => [...p.cues, ...p.hits]).filter(t => t.cueId).map(t => ({ name: t.cueId })),
  ];
  cues.find(c => c.name === 'H0_7').freezeEffectsOnHitRelease = true;
  return {
    identity: {
      version: '2.2.0', assetName: 'Test Show', assetGuid: 'a'.repeat(32), assetSha256: 'b'.repeat(64),
      buildId: 7, idleCueName: 'Idle', houseCueName: 'House',
    },
    pages, cues, ...overrides,
  };
}
const wav = (id, ms) => ({ path: `audio/${id}.wav`, sampleRate: 48000, sampleCount: ms * 48, channels: 2, sha256: 'c'.repeat(64) });
const song = (id, events, extra = {}) => ({ id, kind: 'song', title: id, duration: 10, bpm: 120, sections: [], events, ...extra });
const ev = (time, type, extra = {}) => ({ time, type, ...extra });
function inputFor(items, extra = {}) {
  const audio = {};
  for (const item of items) if (item.kind === 'song' && item.id) audio[item.id] = wav(item.id, Math.round(item.duration * 1000));
  return { show: { id: 'show-1', title: 'Test', items }, kohada: source(), audio, exporter: { name: 'test', version: '1' }, ...extra };
}
function compileOk(items, extra) {
  const result = compileShow(inputFor(items, extra));
  assert.deepEqual(result.problems.filter(p => p.severity === 'error'), []);
  assertSchema(result.manifest);
  return result;
}
const songOk = (events, extra) => compileOk([song('s', events, extra)]).manifest.items[0];

/** Spec invariants on any compiled song. */
function checkInvariants(s) {
  assert.equal(s.looks[0].startMs, 0);
  for (const rows of [s.sections, s.looks, s.hits, s.strobes]) {
    let floor = 0;
    for (const row of rows) {
      assert(row.startMs >= floor && row.startMs < s.durationMs);
      if ('endMs' in row) assert(row.startMs < row.endMs && row.endMs <= s.durationMs);
      floor = row.endMs ?? row.startMs + 1;
    }
  }
  for (const h of s.hits) {
    assert(h.startMs < h.releaseMs && h.releaseMs <= h.endMs && h.releaseMs - h.startMs <= 4000);
    assert.equal(h.tailMs === 0, h.releaseMs === h.endMs);
    assert(h.endMs <= h.releaseMs + h.tailMs);
  }
  for (const l of s.looks) {
    assert(!(l.white && l.blackout));
    assert(l.cueStartMs <= l.startMs && l.whiteStartMs <= l.startMs);
    if (!l.white) assert.equal(l.whiteStartMs, -1);
    if (l.white || l.blackout) assert(!s.hits.some(h => h.startMs <= l.startMs && l.startMs < h.endMs));
  }
}

// ------------------------------------------------------------ Blood Bag

const samplePath = 'show-bundle-format/samples/BloodBag.kshowbundle/show.json';
const assetPath = resolve(studio, '../Unity/2027 Home/Assets/TrobleHall/Troble Hall Band Show.asset');

async function bloodBag() {
  assert(existsSync(assetPath), 'Sibling Unity show asset not found: ' + assetPath);
  const { parseKohadaShowAsset } = await studioModule('electron/kohadaParser.ts');
  const { pages } = parseKohadaShowAsset(assetPath);
  const bytes = readFileSync(assetPath);
  const yaml = bytes.toString('utf8');
  const cueBlock = yaml.slice(yaml.indexOf('\n  cues:'), yaml.indexOf('\n  fixedValuesRig:'));
  const cues = cueBlock.split(/^  - name: /m).slice(1).map(block => ({
    name: block.split(/\r?\n/, 1)[0].trim(),
    freezeEffectsOnHitRelease: /^    freezeEffectsOnHitRelease: 1$/m.test(block),
  }));
  const identity = {
    version: json('../Unity/2027 Home/Assets/KHDakaKohada/KohadaLX/Versions/Core.json').version,
    assetName: yaml.match(/^  m_Name: (.+)$/m)[1].trim(),
    assetGuid: readFileSync(assetPath + '.meta', 'utf8').match(/^guid: (\w+)$/m)[1],
    assetSha256: nodeSha(bytes),
    buildId: null,
    idleCueName: yaml.match(/^  idleCue: (.+)$/m)[1].trim(),
    houseCueName: yaml.match(/^  houseCue: (.+)$/m)[1].trim(),
  };
  const show = json('shows/show_1798101971626.kshow.json');
  const id = show.items[0].id;
  return {
    show,
    pages,
    input: {
      show,
      kohada: { identity, pages, cues },
      audio: { [id]: { path: `audio/${id}.wav`, sampleRate: 48000, sampleCount: null, channels: null, sha256: null, placeholder: true } },
      exporter: { name: 'Kohada Show Studio sample generator', version: '1.0.0' },
      testOnly: { allowPlaceholderAudio: true },
    },
  };
}

test('Blood Bag compiles to the sample byte for byte, deterministically', async () => {
  const { input, show } = await bloodBag();
  const before = JSON.stringify(show);
  const first = compileShow(input);
  assert.deepEqual(first.problems.filter(p => p.severity === 'error'), []);
  const text = serializeManifest(first.manifest);
  assert.equal(input.kohada.identity.assetSha256, JSON.parse(read(samplePath)).kohada.assetSha256,
    'The Unity show asset changed since the sample was generated');
  assert(Buffer.from(text, 'utf8').equals(readFileSync(resolve(studio, samplePath))), 'bytes differ from the sample');
  assert.equal(serializeManifest(compileShow(structuredClone(input)).manifest), text);
  assert.equal(JSON.stringify(show), before, 'input was mutated');
  checkInvariants(first.manifest.items[0]);
  assertSchema(first.manifest);
  const counts = {};
  for (const p of first.problems) counts[p.code] = (counts[p.code] ?? 0) + 1;
  console.log('Blood Bag warnings:', JSON.stringify(counts));
});

test('Blood Bag placeholder audio is rejected without the test-only option', async () => {
  const { input } = await bloodBag();
  const result = compileShow({ ...input, testOnly: undefined });
  assert.equal(result.manifest, null);
  assert(result.problems.some(p => p.code === 'AUDIO_PLACEHOLDER'));
});

test('Blood Bag evaluator agrees with a plain event replay at every millisecond', async () => {
  const { input, show, pages } = await bloodBag();
  const s = compileShow(input).manifest.items[0];
  const stateAt = createSongEvaluator(s, 'Cue_HouseWarm');
  const src = show.items[0];
  // Replay from check-sample.mjs: source events only, no compiled rows.
  const order = ['release', 'speed', 'color', 'master', 'cue', 'hit', 'accent'];
  const events = src.events.map(e => ({ ...e, t: Math.round(1000 * e.time) }))
    .sort((a, b) => a.t - b.t || order.indexOf(a.type) - order.indexOf(b.type));
  const state = { cue: 'Cue_EndIdle', cueStartMs: 0, fadeBeats: 0, colorIndex: 11, speed: 1,
    master: 0.8, blackout: false, white: false, whiteStartMs: -1, muteMask: 0, bpm: src.bpm };
  let cursor = 0, hit, strobe, effectMs = 0;
  for (let t = 0; t < s.durationMs; ++t) {
    if (hit && t >= hit.up + 500) hit = null;
    if (strobe && t >= strobe.up) strobe = null;
    while (events[cursor]?.t === t) {
      const e = events[cursor++], up = t + Math.round(1000 * e.duration);
      switch (e.type) {
        case 'release': state.blackout = false; state.speed = 1; state.colorIndex = 11; hit = strobe = null; break;
        case 'color': state.colorIndex = e.colorIndex === state.colorIndex ? 11 : e.colorIndex; break;
        case 'master': state.master = Math.round(e.masterValue * 127 / 100) / 127; break;
        case 'speed': state.speed = 2 ** (e.speedIndex - 1); break;
        case 'cue':
          state.cue = pages[e.page].cues[e.slot].cueId;
          state.cueStartMs = t;
          state.fadeBeats = [0, 0.5, 8, -1][e.fadeOverride];
          state.blackout = false;
          hit = null;
          break;
        case 'hit': hit = { name: pages[e.page].hits[e.hitIndex].cueId, t, up }; state.blackout = false; break;
        case 'accent':
          if (e.accentIndex === 1) { state.blackout = !state.blackout; hit = null; }
          else { assert.equal(e.accentIndex, 2); strobe = { t, up }; state.blackout = false; }
          break;
        default: assert.fail('Unexpected fixture event ' + e.type);
      }
    }
    const x = stateAt(t);
    for (const key of Object.keys(state)) {
      const actual = key === 'cue' ? x.look.cue.name : x.look[key];
      if (actual !== state[key]) assert.equal(actual, state[key], key + ' at ' + t);
    }
    const gain = hit && t >= hit.up ? ((hit.up + 500 - t) / 500) ** 2 : 1;
    const gated = state.blackout || (strobe && (t - strobe.t) % 100 >= 50);
    const elapsed = hit ? (hit.name === 'Cue_H25_LaserSwipe' ? Math.min(hit.up, t) : t) - hit.t : -1;
    if (Math.abs(x.master - (gated ? 0 : gain * state.master)) > 1e-10
      || x.hit?.name !== hit?.name || x.hitElapsedMs !== elapsed || x.strobe?.startMs !== strobe?.t
      || x.opticalMs !== effectMs
      || Math.abs(x.musicBeat - t / 500) > 1e-9 || Math.abs(x.effectBeat - effectMs / 500) > 1e-9) {
      assert.fail('Evaluator differs from replay at ' + t);
    }
    effectMs += state.speed;
  }
  assert.equal(cursor, src.events.length);
});

test('event priorities match Studio transitionMath', async () => {
  const { getEventPriority } = await studioModule('src/lib/transitionMath.ts');
  for (const [type, priority] of Object.entries(EVENT_PRIORITY)) assert.equal(getEventPriority({ type }), priority, type);
});

test('SHA-256 matches Node for block boundaries and non-ASCII text', () => {
  for (const text of ['', 'abc', 'é€🎸', ...[55, 56, 63, 64, 65, 1000].map(n => 'x'.repeat(n))]) {
    assert.equal(sha256Hex(text), nodeSha(text), `length ${text.length}`);
  }
});

test('world show hash: first 32 bits as a signed int, never 0', () => {
  const hash = head => head + 'f'.repeat(56);
  assert.deepEqual(['6081444f', '00000001', '7fffffff', '80000000', 'ffffffff', '00000000'].map(h => showHashToInt32(hash(h))),
    [0x6081444f, 1, 2147483647, -2147483648, -1, 1]);
  assert.equal(showHashToInt32(json(samplePath).showHash), 0x6081444f);
  assert.throws(() => showHashToInt32('abc'), RangeError);
});

test('breaks light by lookup, and the show evaluator crosses item boundaries', () => {
  const brk = (id, lightingMode) => ({ id, kind: 'break', title: id, duration: 1, lightingMode });
  const { manifest } = compileOk([
    brk('k0', 'keep'),
    song('s', [ev(1, 'cue', { slot: 2 }), ev(2, 'color', { colorIndex: 4 }), ev(3, 'speed', { speedIndex: 2 }),
      ev(4, 'accent', { accentIndex: 0 })]),
    brk('k1', 'keep'), brk('r', 'release'), brk('b', 'blackout'), brk('a', 'ambient'), brk('b2', 'blackout'), brk('k2', 'keep'),
    song('s2', [ev(1, 'cue', { slot: 3 }), ev(9.9, 'hit')]),
    brk('k3', 'keep'),
  ]);
  const at = createShowEvaluator(manifest);
  const starts = manifest.items.map((_, i) => manifest.items.slice(0, i).reduce((sum, x) => sum + x.durationMs, 0));
  const pose = i => at(starts[i] + 500).state;
  const view = i => [pose(i).sourceItemIndex, pose(i).baseItemIndex, pose(i).mode, pose(i).cueName,
    pose(i).look.colorIndex, pose(i).master];
  assert.deepEqual(view(0), [-1, -1, 'base', 'Idle', 11, 0.8]);
  assert.deepEqual(view(2), [1, 1, 'white', 'House', 4, 0.8]);   // keep: white and colour stay
  assert.deepEqual(view(3), [3, 1, 'base', 'C0_2', 11, 0.8]);    // release clears colour, white and speed
  assert.deepEqual(view(4), [4, 1, 'base', 'C0_2', 11, 0]);
  assert.deepEqual(view(5), [5, 5, 'base', 'C0_0', 11, 64 / 127]);
  assert.deepEqual(view(6), [6, 5, 'base', 'C0_0', 11, 0]);
  assert.deepEqual(view(7), [6, 5, 'base', 'C0_0', 11, 0]);
  assert.deepEqual(view(9), [8, 8, 'base', 'C0_3', 11, 0.8]);    // keep: active hit at end of s2 is dropped
  assert(Math.abs(pose(2).musicBeat - 9999 / 500) < 1e-12);     // clocks frozen at the song's last ms
  assert.equal(pose(3).originMusicBeat, 2);
  assert.equal(at(starts[8] + 9950).state.mode, 'hit');
  assert.equal(at(starts[1]).kind, 'song');
  assert.equal(at(starts[2]).kind, 'break');
  assert.deepEqual(at(starts[9] + 1000), { kind: 'ended', master: 0 });
});

test('malformed entries are reported instead of throwing', () => {
  const { problems } = compileShow(inputFor([null, song('s', [null], { sections: [null] })].filter((x, i) => i), {
    show: { id: 'x', title: 'x', items: [null, song('s', [null], { sections: [null] })] },
  }));
  for (const code of ['ITEM_KIND_INVALID', 'EVENT_TYPE_UNSUPPORTED', 'SECTION_INVALID']) {
    assert(problems.some(p => p.code === code), code);
  }
});

// ------------------------------------------------------------ run order and semantics

test('multi-song run order with a timed break and a wait-for-GO break', () => {
  const items = [
    song('one', [ev(0, 'cue', { slot: 1 })]),
    { id: 'gap', kind: 'break', title: 'Gap', duration: 15.0004, waitForGo: false, lightingMode: 'release' },
    song('two', [ev(1, 'hit', { hitIndex: 2 })], { bpm: 90.25, duration: 5, sections: [{ name: 'B', start: 2 }, { name: 'A', start: 0 }] }),
    { id: 'talk', kind: 'break', title: 'Talk', duration: 30, waitForGo: true, lightingMode: 'ambient' },
    { id: 'hold', kind: 'break', title: 'Hold', duration: 1, lightingMode: 'keep' },
  ];
  const { manifest, problems } = compileOk(items);
  assert.deepEqual(manifest.items.map(i => [i.kind, i.id, i.durationMs]), [
    ['song', 'one', 10000], ['break', 'gap', 15000], ['song', 'two', 5000], ['break', 'talk', 30000], ['break', 'hold', 1000],
  ]);
  assert.deepEqual(manifest.items[1], { kind: 'break', id: 'gap', title: 'Gap', durationMs: 15000, waitForGo: false, lightingMode: 'release' });
  assert.equal(manifest.items[3].waitForGo, true);
  assert.deepEqual(manifest.items[3].ambientCue, { name: 'C0_0', page: 0, slot: 0 });
  assert.equal(manifest.items[4].waitForGo, false);
  // Songs are independent: state does not leak from one into the next.
  assert.equal(manifest.items[2].looks[0].cue.name, 'Idle');
  assert.equal(manifest.items[2].bpm, 90.3);
  assert.deepEqual(manifest.items[2].sections, [{ name: 'A', startMs: 0 }, { name: 'B', startMs: 2000 }]);
  assert(problems.some(p => p.code === 'BPM_ROUNDED'));
  manifest.items.filter(i => i.kind === 'song').forEach(checkInvariants);
  const text = serializeManifest(manifest);
  assert.equal(nodeSha(text.replace(manifest.showHash, '0'.repeat(64))), manifest.showHash);
});

test('same-timestamp events apply in priority order, whatever the stored order', () => {
  const s = songOk([
    ev(1, 'cue', { slot: 3 }), ev(1, 'color', { colorIndex: 4 }), ev(1, 'fade', { fadeIndex: 1 }), ev(1, 'release'),
    ev(2, 'hit', { hitIndex: 1 }), ev(2, 'cue', { slot: 4 }),
  ]);
  const at1 = s.looks.find(l => l.startMs === 1000);
  assert.equal(at1.colorIndex, 4, 'release runs before colour');
  assert.equal(at1.fadeBeats, 0.5, 'fade runs before cue and after release');
  // The base is installed underneath a same-time hit.
  assert.equal(s.looks.find(l => l.startMs === 2000).cue.name, 'C0_4');
  assert.deepEqual(s.hits.map(h => [h.startMs, h.name]), [[2000, 'H0_1']]);
});

test('toggles and mutes compile to absolute state', () => {
  const s = songOk([
    ev(1, 'accent', { accentIndex: 0 }), ev(2, 'accent', { accentIndex: 1 }), ev(3, 'accent', { accentIndex: 1 }),
    ev(4, 'accent', { accentIndex: 0 }), ev(5, 'accent', { accentIndex: 0 }),
    ev(6, 'color', { colorIndex: 2 }), ev(7, 'color', { colorIndex: 2 }), ev(8, 'mute', { muteIndex: 3 }),
    ev(8.5, 'mute', { muteIndex: 1 }), ev(9, 'mute', { muteIndex: 3 }),
  ]);
  const at = ms => s.looks.find(l => l.startMs === ms);
  assert.deepEqual([1000, 2000, 3000, 4000, 5000].map(t => [at(t).white, at(t).whiteStartMs, at(t).blackout]), [
    [true, 1000, false], [false, -1, true], [false, -1, false], [true, 4000, false], [false, -1, false],
  ]);
  assert.deepEqual([at(6000).colorIndex, at(7000).colorIndex], [2, 11]);
  assert.deepEqual([8000, 8500, 9000].map(t => at(t).muteMask), [8, 10, 2]);
  checkInvariants(s);
});

test('speed segments integrate into the effect and optical clocks', () => {
  const s = songOk([
    ev(1, 'speed', { speedIndex: 0 }), ev(3, 'speed', { speedIndex: 2 }), ev(4, 'bpm', { bpm: 60 }), ev(5, 'speed', { speedIndex: 1 }),
  ]);
  const x = createSongEvaluator(s)(6000);
  assert.equal(x.musicBeat, 8 + 2);        // 4 s at 120, 2 s at 60
  assert.equal(x.effectBeat, 2 + 2 + 4 + 2 + 1);
  assert.equal(x.opticalMs, 1000 + 1000 + 4000 + 1000);
});

test('hits interrupted by another hit, a cue, an accent or a release', () => {
  const s = songOk([
    ev(1, 'hit', { hitIndex: 0 }), ev(1.2, 'hit', { hitIndex: 1 }),   // cut while held
    ev(2, 'hit', { hitIndex: 2 }), ev(2.7, 'cue'),                    // cut during the tail
    ev(3, 'hit', { hitIndex: 7 }), ev(3.6, 'bpm', { bpm: 100 }),      // tail keeps the release tempo
    ev(5, 'hit', { hitIndex: 3 }), ev(5.1, 'release'),
    ev(6, 'hit', { hitIndex: 4, duration: 1 }), ev(6.2, 'accent', { accentIndex: 1 }), ev(6.4, 'hit', { hitIndex: 4 }),
    ev(9.8, 'hit', { hitIndex: 5 }),
  ]);
  const rows = s.hits.map(h => [h.startMs, h.releaseMs, h.endMs, h.tailMs]);
  assert.deepEqual(rows, [
    [1000, 1200, 1200, 0], [1200, 1700, 2000, 500], [2000, 2500, 2700, 500], [3000, 3500, 4000, 500],
    [5000, 5100, 5100, 0], [6000, 6200, 6200, 0], [9800, 10000, 10000, 0],
  ]);
  assert.equal(s.looks.find(l => l.startMs === 6400).blackout, true, 'held pad repeat is ignored');
  checkInvariants(s);
  const stateAt = createSongEvaluator(s);
  assert.equal(stateAt(3800).hitElapsedMs, 500, 'frozen at release');
  assert(Math.abs(stateAt(3750).master - 0.8 * 0.25) < 1e-12);
});

test('strobe runs beside a hit, gates every 50 ms and ignores a second press', () => {
  const s = songOk([
    ev(1, 'accent', { accentIndex: 2, duration: 1 }), ev(1.1, 'hit'), ev(1.5, 'accent', { accentIndex: 2, duration: 3 }),
  ]);
  assert.deepEqual(s.strobes, [{ startMs: 1000, endMs: 2000 }]);
  const stateAt = createSongEvaluator(s);
  assert.equal(stateAt(1150).master, 0);
  assert.equal(stateAt(1200).master, 0.8);
  assert.equal(stateAt(1200).mode, 'hit');
});

test('unknown page or slot blocks the manifest and names the song and time', () => {
  const { manifest, problems } = compileShow(inputFor([song('s', [
    ev(1, 'cue', { id: 'e1', page: 4, slot: 0 }), ev(2, 'cue', { page: 1, slot: 31 }), ev(3, 'hit', { page: 3 }),
  ])]));
  assert.equal(manifest, null);
  const errors = problems.filter(p => p.severity === 'error');
  assert.deepEqual(errors.map(p => p.code), ['TILE_UNKNOWN', 'TILE_EMPTY', 'TILE_UNKNOWN']);
  assert.match(errors[0].message, /Song "s" at 0:01\.000/);
  assert.deepEqual(errors[0].location, { itemIndex: 0, itemId: 's', eventIndex: 0, eventId: 'e1', timeMs: 1000, value: { page: 4, index: 0 } });
});

test('an event past the end of a song is an error', () => {
  for (const time of [10, 9.9996, 25]) {
    const { manifest, problems } = compileShow(inputFor([song('s', [ev(time, 'cue')])]));
    assert.equal(manifest, null);
    assert(problems.some(p => p.code === 'EVENT_PAST_END'), String(time));
  }
});

test('one attempt reports problems from every item', () => {
  const { problems } = compileShow(inputFor([
    song('a', [ev(-1, 'cue'), ev(1, 'wobble')]),
    song('A', [], { bpm: 0 }),
  ]));
  for (const code of ['EVENT_TIME_INVALID', 'EVENT_TYPE_UNSUPPORTED', 'ITEM_ID_DUPLICATE', 'BPM_INVALID']) {
    assert(problems.some(p => p.code === code), code);
  }
});

test('every problem code can be triggered, with its declared severity', () => {
  const seen = new Set();
  const run = (input) => {
    for (const p of compileShow(input).problems) {
      assert.equal(p.severity, PROBLEM_CODES[p.code]);
      assert(p.message && p.location);
      seen.add(p.code);
    }
  };
  const one = (events, extra, inputExtra) => run(inputFor([song('s', events, extra)], inputExtra));
  const rest = (extra) => ({ id: 'b', kind: 'break', title: 'B', duration: 5, lightingMode: 'release', ...extra });

  run({ ...inputFor([]), show: { id: 'bad id', title: '', items: [] }, exporter: { name: '', version: '' } });
  run(inputFor([
    { id: 'CON', kind: 'song', title: '\ud800', duration: 1, bpm: 120 },
    { id: 'x', kind: 'video', title: 'x' },
    rest({ duration: 0, waitForGo: 'yes', lightingMode: 'disco' }),
    rest({ id: 'B', duration: 2000000, lightingMode: undefined }),
    rest({ id: 'c', duration: 2000000 }),
  ]));

  const audio = facts => ({ ...inputFor([song('s', [])]), audio: facts ? { s: facts } : {} });
  run(audio());
  run(audio({ ...wav('s', 10000), error: 'decode failed' }));
  run(audio({ ...wav('s', 10000), placeholder: true }));
  run(audio({ ...wav('s', 12000), path: 'x.wav', channels: 6 }));

  one([], { bpm: 120.04, sections: [{ name: '', start: 1 }, { name: 'a', start: 2 }, { name: 'b', start: 2 }] });
  one([], { sections: [{ name: 'x', start: 1, bpm: 90 }] });
  one([
    ev(1, 'sync', { id: 'd' }), ev(2, 'marker', { id: 'd' }), ev(3, 'speed', { speedIndex: 9 }), ev(3.0001, 'nope'),
    ev(4, 'cue'), ev(4.0001, 'color', { colorIndex: 1 }), ev(5, 'hit', { duration: 9 }), ev(5.1, 'hit'),
    ev(9.9, 'accent', { accentIndex: 2 }), ev(-1, 'cue'), ev(11, 'cue'), ev(6, 'bpm', { bpm: 500 }),
  ]);
  one([ev(1, 'cue', { page: 4 }), ev(2, 'cue', { page: 1, slot: 31 }), ev(3, 'cue', { cueId: 'Old', label: 'Old label' }), ev(4, 'hit', { hitIndex: 7 })]);

  const kohada = source({
    rendererCueNames: ['Idle'], rendererFreezeFlags: { H0_7: false }, appliedBuildId: 8, panelColors: ['#000000'],
  });
  kohada.cues = kohada.cues.filter(c => c.name !== 'C0_1').concat({ name: 'C0_2' });
  run(inputFor([song('s', [ev(1, 'cue', { slot: 1 }), ev(2, 'cue', { slot: 2 }), ev(3, 'hit', { hitIndex: 7 })])],
    { kohada, baseline: { version: '1.0.0' } }));
  const unbuilt = source();
  unbuilt.identity = { ...unbuilt.identity, buildId: null, assetGuid: 'nope' };
  one([], {}, { kohada: unbuilt });

  assert.deepEqual(Object.keys(PROBLEM_CODES).filter(code => !seen.has(code)), []);
});
