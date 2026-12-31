// The looks as an agent sees them: the steps read from the venue's asset, the words and the sheet.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadElectronModules } from './loadTs.mjs';

const { cueSteps } = await loadElectronModules(['mcpTypes', 'cueSteps']);
const lib = await loadElectronModules(
  [
    'transitionMath', 'kohadaMidi', 'playbackState', 'stateSpans', 'timelineLayout', 'spanCuts', 'songAnalysis', 'beatGrid',
    'audioAnalyzer', 'showValidator', 'showReadiness.mjs', 'agent/grid', 'agent/sectionItems', 'agent/readShow',
    'agent/validateSection', 'agent/viewCues', 'cueSheet',
  ],
  'src/lib'
);
const { parseCueSteps, readBakedLights, readCueSteps, colorWord } = cueSteps;
const { MAX_LOOKS, pickLooks, describeLooks, pictureNote } = lib['agent/viewCues'];
const { listCues } = lib['agent/readShow'];
const { sheetLayout, pictureHeight } = lib.cueSheet;

const dir = mkdtempSync(join(tmpdir(), 'kss-looks-'));
after(() => rmSync(dir, { recursive: true, force: true }));

// ---- A small venue asset, written as Unity writes one -------------------------------------------
const hex = (numbers) => {
  const bytes = Buffer.alloc(numbers.length * 4);
  numbers.forEach((n, i) => bytes.writeInt32LE(n, i * 4));
  return bytes.toString('hex');
};
const RED = '{r: 1, g: 0, b: 0, a: 1}';
const BLUE = '{r: 0, g: 0.2, b: 1, a: 1}';
// Zoom 0.5217 has a gain of 1, so the brightness below is what is written.
const rule = (types, groups, more = {}) => {
  const fields = {
    venueSelect: 1, types, groups, pattern: 0, from: 0, to: 1, every: 2, phase: 0, line: -1, setColor: 1, color: RED, setIntensity: 1, intensity: 0.5,
    setZoom: 1, zoom: 0.5217391, setFloor: 0, floor: 0, setFloorColor: 0, floorColor: RED, rule: 5, oscMove: 0, oscAmp: 0, oscBeats: 4, ...more,
  };
  return `    - groupTag: \n${Object.entries(fields).map(([key, value]) => `      ${key}: ${value}\n`).join('')}`;
};
const LOOKS = [
  rule('SPOT', 'ROOF', { rule: 2, oscMove: 3, oscAmp: 10 }),
  rule('SPOT', 'ROOF', { intensity: 0 }),
  rule('STROBE', 'LIP', { intensity: 0.05 }) + rule('STROBE', 'LIP', { setIntensity: 0, setColor: 0, setFloor: 1, floor: 0.2, setFloorColor: 1, floorColor: BLUE }),
  rule('STROBE', 'LIP', { setIntensity: 0, setFloor: 1, floor: 0.2 }) + rule('STROBE', 'LIP', { intensity: 0.05 }),
  rule('SPOT', 'ROOF', { line: 1 }) + rule('PAR', 'SIDE'),
  rule('BLINDER', 'LIP') + rule('PAR', 'SIDE', { pattern: 1, from: 0, to: 0.25 }),
];
const CUES = [
  { name: 'ONE', looks: [0] },
  { name: 'FALL', looks: [], steps: [0, 3], beats: [0.5, 23.5] },
  { name: 'FLOOR', looks: [2] },
  { name: 'DARK', looks: [0, 1] },
  { name: "'FLOOR: OFF'", looks: [3] },
  { name: 'GHOST ROW', looks: [4] },
  { name: 'GHOST TYPE', looks: [5] },
];
const asset = [
  'MonoBehaviour:\n  looks:',
  ...LOOKS.map((entries, i) => `  - name: L${i}\n    entries:\n${entries.trimEnd()}`),
  '  cues:',
  ...CUES.map(({ name, looks, steps = [], beats = [] }) =>
    `  - name: ${name}\n    looks: ${hex(looks)}\n    cueGain: 1\n    rhythmDepth: 0\n    cueStrobeHz: 0\n    sequenceSteps: ${hex(steps)}\n    sequenceStepBeats:${beats.length ? beats.map((b) => `\n    - ${b}`).join('') : ' []'}`),
  '  panelPages: []\n',
].join('\n');

test('steps, their length and the dark ones are read from the asset', () => {
  for (const text of [asset, asset.replace(/\n/g, '\r\n')]) {
    const read = parseCueSteps(text);
    assert.deepEqual(read('ONE'), [{ beats: 0, lights: ['spot beams (roof) red 50%, parallel, circling over 4 beats'] }]);
    assert.deepEqual(read('FALL').map(({ beats, lights }) => [beats, lights.length]), [[0.5, 1], [23.5, 0]]);
    assert.deepEqual(read('NOPE'), []);
  }
  assert.deepEqual(parseCueSteps('not an asset')('ONE'), []);
});

test('a floor lights in its own color, until a later rule sets the brightness', () => {
  const read = parseCueSteps(asset);
  assert.deepEqual(read('FLOOR')[0].lights, ['strobe panels (stage edge) blue 20%']);
  assert.deepEqual(read('FLOOR: OFF')[0].lights, ['strobe panels (stage edge) red 5%']);
});

test('lights this room does not have are not named', () => {
  const said = (baked) => ['GHOST ROW', 'GHOST TYPE', 'ONE'].map((name) => parseCueSteps(asset, baked)(name)[0].lights.map((part) => part.split(' (')[0]));
  assert.deepEqual(said(null), [['some spot beams', 'pars'], ['some pars', 'blinders'], ['spot beams']]);
  const lit = [['SPOT'], ['PAR'], ['STROBE'], [], ['STROBE'], ['PAR'], ['PAR']];
  const baked = { cues: CUES.length, has: (type) => type !== 'BLINDER', lights: (i, type) => lit[i].includes(type) };
  assert.deepEqual(said(baked), [['pars'], ['some pars'], ['spot beams']]);
  assert.deepEqual(said({ ...baked, cues: 99 }), [['some spot beams', 'pars'], ['some pars'], ['spot beams']], 'tables of another build say only which types exist');
});

test('the baked tables are read next to the atlas, and anything else there is ignored', () => {
  const [ui, build] = ['UI', 'Build'].map((name) => join(dir, 'user', name));
  for (const folder of [ui, build]) mkdirSync(folder, { recursive: true });
  const atlas = join(ui, 'Atlas.png');
  assert.equal(readBakedLights([atlas]), null);
  // Two lights, a spot and a floor bar, and two cues. 0x3c00 is 1 as a half float.
  const groups = Buffer.alloc(32);
  groups.writeFloatLE(8 / 8, 20);
  const show = Buffer.alloc(32);
  show.writeUInt16LE(0x3c00, 6);
  show.writeUInt16LE(0x3c00, 16 + 14);
  const texture = (kind, width, height, format, data) =>
    writeFileSync(join(build, `T_KohadaLX_${kind}_1.asset`), `Texture2D:\n  m_Width: ${width}\n  m_Height: ${height}\n  m_TextureFormat: ${format}\n  _typelessdata: ${data.toString('hex')}\n`);
  texture('Groups', 2, 1, 20, groups);
  texture('ShowA', 2, 2, 17, show);
  const baked = readBakedLights([join(dir, 'nowhere', 'x.png'), atlas]);
  assert.deepEqual([baked.cues, baked.has('SPOT'), baked.has('FLOORBAR'), baked.has('WASH')], [2, true, true, false]);
  assert.deepEqual([0, 1].map((i) => [baked.lights(i, 'SPOT'), baked.lights(i, 'FLOORBAR')]), [[true, false], [false, true]]);
  texture('ShowA', 2, 2, 4, show);
  assert.equal(readBakedLights([atlas]), null);
});

test('the asset is read again when it changed', () => {
  const file = join(dir, 'venue.asset');
  writeFileSync(file, asset);
  assert.equal(readCueSteps(file, ['ONE', 'NOPE']).ONE[0].lights.length, 1);
  writeFileSync(file, asset.replace('name: ONE', 'name: TWO'));
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  assert.deepEqual(Object.entries(readCueSteps(file, ['ONE', 'TWO'])).map(([id, steps]) => [id, steps.length]), [['ONE', 0], ['TWO', 1]]);
});

test('colors get the word a person would use', () => {
  const words = { '1 1 1': 'white', '1 0.9 0.75': 'warm white', '1 0 0': 'red', '1 0.4 0': 'orange', '0 0.8 0.9': 'cyan', '0 0.1 1': 'blue', '0 0 0': 'dark' };
  for (const [rgb, word] of Object.entries(words)) {
    const [r, g, b] = rgb.split(' ');
    assert.ok(colorWord(`{r: ${r}, g: ${g}, b: ${b}, a: 1}`).includes(word), rgb);
  }
});

// ---- The answer -----------------------------------------------------------------------------------
const sprite = { guid: 'private-guid', x: 0, yTop: 0, width: 176, height: 96 };
const palette = {
  sourcePath: 'C:/private/venue.asset',
  showName: 'Venue',
  pages: Array.from({ length: 5 }, (_, page) => ({
    index: page, name: `P${page + 1}`,
    cues: Array.from({ length: 32 }, (_, slot) => ({
      page, slot, row: Math.floor(slot / 8), cueId: `C${page}_${slot}`, name: `LOOK ${page}-${slot}`, empty: slot === 31, fadeBeats: 2,
      behaviorSummary: 'Static', sequenceLoop: slot === 2, sprite: slot === 5 ? null : sprite,
    })),
    hits: Array.from({ length: 8 }, (_, index) => ({ page, index, cueId: `H${page}_${index}`, name: `HIT ${page}-${index}`, empty: false, sprite })),
  })),
};
const view = { show: { items: [] }, palette, projectOpen: true, dirty: false, playing: false };
const on = (beats) => ({ beats, lights: ['spot beams (roof) red 50%'] });
const off = (beats) => ({ beats, lights: [] });
const fails = (code, pattern) => (error) => {
  assert.equal(error.failure?.error, code, error.stack);
  assert.match(error.failure.message, pattern);
  return true;
};

test('looks are found by id or name, each once, and every wrong name is told', () => {
  assert.deepEqual(pickLooks(view, ['C0_1', 'HIT 2-3', 'c0_1']).map((tile) => tile.cueId), ['C0_1', 'H2_3']);
  assert.throws(() => pickLooks(view, ['C0_1', 'LOOK 9-9', 'zzz']), (error) => fails('unknown_cue', /LOOK 9-9.*zzz/)(error) && error.failure.problems.length === 2);
  assert.throws(() => pickLooks(view, ['C4_1']), fails('unknown_cue', /C4_1/), 'the BAND page is for the operator');
  assert.throws(() => pickLooks(view, ['C0_31']), fails('unknown_cue', /C0_31/), 'an empty tile');
  assert.throws(() => pickLooks({ ...view, palette: null }, ['C0_1']), fails('palette_not_loaded', /loading/));
  assert.throws(() => pickLooks({ ...view, palette: { ...palette, sourcePath: '' } }, ['C0_1']), fails('palette_not_loaded', /owner/));
});

test('the words say what the picture cannot: steps, dark steps, no diagram', () => {
  const tiles = pickLooks(view, ['C0_1', 'C0_2', 'C0_3', 'C0_5', 'H0_1']);
  const long = Array.from({ length: 16 }, (_, i) => ({ beats: 0.5, lights: [`pars (sides) red ${i + 1}%`] }));
  const looks = describeLooks(tiles, { C0_1: [on(0)], C0_2: [on(2), on(2)], C0_3: [on(0.5), off(23.5)], H0_1: long });
  assert.deepEqual(looks.map((look) => look.n), [1, 2, 3, 4, 5]);
  assert.deepEqual([looks[0].behavior, looks[0].row, looks[0].page, looks[0].fadeBeats], ['one look that stays', 'AMBIENT', 1, 2]);
  assert.match(looks[1].behavior, /steps of 2\+2 beats, repeating/);
  assert.match(looks[2].behavior, /0\.5\+23\.5 beats, ENDS DARK, then stays dark/);
  assert.match(looks[2].steps[1], /^2 \(23\.5 beats\): all dark$/);
  assert.deepEqual([looks[3].noDiagram, looks[0].noDiagram], [true, undefined]);
  assert.equal(looks[3].behavior, 'Static', 'steps that cannot be read leave the short text');
  assert.equal(looks[4].kind, 'hit');
  assert.ok(looks[4].steps.length <= 7 && /^16 .*16%/.test(looks[4].steps.at(-1)), 'the last step is always told');
  assert.doesNotMatch(JSON.stringify(looks), /private/);
  assert.equal(pictureNote([on(0)]), '');
  assert.equal(pictureNote([on(0.5), off(23.5)]), 'step 1 of 2: 0.5 of 24 beats, ENDS DARK');
  assert.equal(pictureNote([off(1), on(3)]), 'step 1 of 2: 1 of 4 beats, STARTS DARK');
});

test('list_cues has the length of the steps and the dark ones', () => {
  const lines = listCues(view, { page: 1 }, { C0_1: [on(0)], C0_2: [on(2), on(6)], C0_3: [on(0.5), off(23.5)], C0_4: [off(1), on(3)] }).cues.AMBIENT;
  assert.match(lines[2], /steps of 2\+6 beats/);
  assert.match(lines[3], /0\.5\+23\.5 beats, ENDS DARK/);
  assert.match(lines[4], /STARTS DARK/);
  assert.doesNotMatch(lines[1], /DARK|steps/);
});

test('every look has its own place on the sheet, in a size a model can take whole', () => {
  for (let count = 1; count <= MAX_LOOKS; count++) {
    const { width, height, picture, cells } = sheetLayout(count);
    assert.equal(cells.length, count);
    assert.ok(width <= 1600 && height <= 1600, `${count}: ${width}x${height}`);
    assert.ok(cells.every(({ x, y }) => x >= 0 && y >= 0 && x + 512 <= width && y + picture <= height));
    assert.equal(new Set(cells.map(({ x, y }) => `${x},${y}`)).size, count);
  }
  assert.equal(pictureHeight(sprite), 74, 'without the timing strip');
  assert.equal(pictureHeight({ width: 200, height: 100 }), 100, 'another size is shown whole');
});
