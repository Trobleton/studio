import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// The song generator skill's scripts run under plain node and load the app's own asset parser,
// so they are run here the way the skill runs them, against a tiny made-up show asset.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scripts = path.join(root, '.agents', 'skills', 'kohada-song-show-generator', 'scripts');

const ASSET = `%YAML 1.1
--- !u!114 &11400000
MonoBehaviour:
  m_Name: Fixture Show
  panelPages:
  - name: PAGE ONE
    slots:
    - I01_Fixture
    slotNames:
    - FIXTURE ALCOVE
    hits:
    - H01_Fixture
    hitNames:
    - FIXTURE STRIKE
`;

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kss-skill-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const asset = path.join(dir, 'show.asset');
  fs.writeFileSync(asset, ASSET);
  return { dir, asset };
}

const run = (script, ...args) =>
  spawnSync(process.execPath, [path.join(scripts, script), ...args], { encoding: 'utf8' });

function validate(t, events) {
  const { dir, asset } = scratch(t);
  const plan = path.join(dir, 'song.kplan.json');
  fs.writeFileSync(
    plan,
    JSON.stringify({ title: 'Fixture', bpm: 120, sections: [{ name: 'All', start: 0, end: 60 }], events })
  );
  return run('validate_plan.cjs', plan, asset);
}

test('the catalog script lists the cues and HITs of a show asset', (t) => {
  const result = run('dump_kohada_catalog.cjs', scratch(t).asset);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /FIXTURE ALCOVE/);
  assert.match(result.stdout, /FIXTURE STRIKE/);
});

test('the validator checks cue names against the asset', (t) => {
  const result = validate(t, [
    { type: 'cue', time: 0, page: 0, slot: 0, cueName: 'FIXTURE ALCOVE' },
    { type: 'cue', time: 4, page: 0, slot: 1, cueName: 'NO SUCH CUE' },
  ]);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /"NO SUCH CUE" not found/);
  assert.doesNotMatch(result.stdout, /"FIXTURE ALCOVE" not found/);
});

test('the validator accepts every event type the importer reads, BPM changes included', (t) => {
  const result = validate(t, [{ type: 'bpm', time: 10, bpm: 90 }]);
  const importer = fs.readFileSync(path.join(root, 'src', 'lib', 'showPlanImporter.ts'), 'utf8');
  const types = [...importer.matchAll(/^ {8}case '([a-z]+)': \{$/gm)].map((m) => m[1]);
  assert.ok(types.includes('bpm') && types.includes('cue'), 'found the importer event types');
  assert.equal(result.status, 0, result.stdout);
  const all = validate(t, types.map((type, i) => ({ type, time: i })));
  assert.doesNotMatch(all.stdout, /unsupported type/);
});

test('the validator does not report a BLACKOUT that a later cue or HIT switches off', (t) => {
  // Following that warning with a second toggle would turn the stage dark.
  for (const clear of [{ type: 'cue', page: 0, slot: 0 }, { type: 'hit', page: 0, hitIndex: 0 }]) {
    const result = validate(t, [
      { type: 'accent', time: 5, accent: 'blackout' },
      { ...clear, time: 8 },
    ]);
    assert.match(result.stdout, /Validation PASSED/);
    assert.doesNotMatch(result.stdout, /left ON/);
  }
});

test('the validator still reports a BLACKOUT or WHITE that nothing switches off', (t) => {
  for (const accent of ['blackout', 'white']) {
    // A cue at the same moment is sent before the accent, so the accent wins.
    const result = validate(t, [
      { type: 'accent', time: 5, accent },
      { type: 'cue', time: 5, page: 0, slot: 0 },
    ]);
    assert.match(result.stdout, new RegExp(`${accent}.*left ON`, 'i'));
  }
});

test('the validator accepts every page the asset has, and no more', (t) => {
  const { dir, asset } = scratch(t);
  const page = ASSET.slice(ASSET.indexOf('  - name:'));
  fs.writeFileSync(asset, ASSET + page.repeat(4)); // five pages
  const plan = path.join(dir, 'song.kplan.json');
  const check = (index) => {
    fs.writeFileSync(
      plan,
      JSON.stringify({
        title: 'Fixture',
        bpm: 120,
        sections: [{ name: 'All', start: 0, end: 60 }],
        events: [
          { type: 'cue', time: 0, page: index, slot: 0 },
          { type: 'hit', time: 1, page: index, hitIndex: 0 },
        ],
      })
    );
    return run('validate_plan.cjs', plan, asset);
  };
  assert.match(check(4).stdout, /Validation PASSED/);
  assert.match(check(5).stdout, /out-of-range page/);
});
