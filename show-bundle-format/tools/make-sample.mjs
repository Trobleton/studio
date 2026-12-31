/** Node 24, from any cwd. Writes only the BloodBag fixture. See SPEC.md. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import Ajv2020 from 'ajv/dist/2020.js';

const dir = resolve(import.meta.dirname, '..');
const studio = resolve(dir, '..');
const assets = resolve(studio, '../Unity/2027 Home/Assets');
const bundle = join(dir, 'samples/BloodBag.kshowbundle');
const json = path => JSON.parse(readFileSync(path, 'utf8'));
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const ms = seconds => Math.round(seconds * 1000);
const input = json(join(studio, 'shows/show_1798101971626.kshow.json'));
const [song] = input.items;
assert.equal(input.items.length, 1);
assert.equal(song.kind, 'song');
assert.match(song.id, /^[A-Za-z0-9_-]+$/);
assert.equal(song.events.length, 115);

// Load the two self-contained ESM sources without running tsc or touching dist.
async function studioModule(file) {
  const js = stripTypeScriptTypes(readFileSync(join(studio, file), 'utf8'));
  return import('data:text/javascript;base64,' + Buffer.from(js).toString('base64'));
}
const { parseKohadaShowAsset } = await studioModule('electron/kohadaParser.ts');
const { sortShowEvents } = await studioModule('src/lib/transitionMath.ts');
const asset = join(assets, 'TrobleHall/Troble Hall Band Show.asset');
const { pages } = parseKohadaShowAsset(asset);
const bytes = readFileSync(asset);
const yaml = bytes.toString('utf8');
const core = json(join(assets, 'KHDakaKohada/KohadaLX/Versions/Core.json'));
// Fixture-specific Unity text fields (all cue keys here are simple scalars).
const cues = yaml.slice(yaml.indexOf('\n  cues:'), yaml.indexOf('\n  fixedValuesRig:'));
const freeze = new Map();
for (const block of cues.split(/^  - name: /m).slice(1)) {
  const name = block.split(/\r?\n/, 1)[0].trim();
  assert.match(name, /^\w+$/);
  assert(!freeze.has(name), 'Duplicate asset cue ' + name);
  freeze.set(name, /^    freezeEffectsOnHitRelease: 1$/m.test(block));
}
assert.equal(freeze.size, 521);
const kohada = {
  version: core.version,
  assetName: yaml.match(/^  m_Name: (.+)$/m)[1],
  assetGuid: readFileSync(asset + '.meta', 'utf8').match(/^guid: (\w+)$/m)[1],
  assetSha256: sha(bytes),
  buildId: null,
  idleCueName: yaml.match(/^  idleCue: (.+)$/m)[1],
  houseCueName: yaml.match(/^  houseCue: (.+)$/m)[1],
};
assert(freeze.has(kohada.idleCueName) && freeze.has(kohada.houseCueName));
function ref(event) {
  const page = event.page ?? 0;
  const hit = event.type === 'hit';
  const index = hit ? event.hitIndex ?? 0 : event.slot ?? 0;
  const entry = hit ? pages[page].hits[index] : pages[page].cues[index];
  assert(freeze.has(entry.cueId), 'Unknown tile/pad ' + event.id);
  if (event.label && event.label !== entry.name) console.warn('Label mismatch', event.id, entry.name);
  const name = entry.cueId;
  return hit ? { name, page, hitIndex: index, freezeOnRelease: freeze.get(name) }
             : { name, page, slot: index };
}

function audioForSong() {
  const path = 'audio/' + song.id + '.wav';
  const base = { path, sampleRate: 48000 };
  const forced = process.argv.includes('--placeholder');
  const available = !forced && existsSync(song.audioPath) &&
    spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;
  if (!available) {
    console.warn('Fixture only: audio placeholder (forced, missing source, or ffmpeg unavailable).');
    return { ...base, sampleCount: null, channels: null, sha256: null, placeholder: true };
  }
  const result = spawnSync('ffmpeg', ['-v', 'error', '-nostdin', '-i', song.audioPath,
    '-map', '0:a:0', '-ar', '48000', '-ac', '2', '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1'],
    { windowsHide: true, maxBuffer: 128 * 1024 * 1024 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr.toString());
  const pcm = result.stdout;
  assert(pcm.length > 0 && pcm.length % 4 === 0);
  // Fixed RIFF header, no encoder tags.
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(48000, 24);
  header.writeUInt32LE(192000, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  const wav = Buffer.concat([header, pcm]);
  mkdirSync(join(bundle, 'audio'), { recursive: true });
  writeFileSync(join(bundle, path), wav);
  return { ...base, sampleCount: pcm.length / 4, channels: 2, sha256: sha(wav) };
}

const audio = audioForSong();
const durationMs = audio.placeholder ? ms(song.duration) : Math.ceil(audio.sampleCount / 48);
const bpm = Math.round(song.bpm * 10) / 10;
const sections = song.sections.map(({ name, start }) => ({ name, startMs: ms(start) }))
  .sort((a, b) => a.startMs - b.startMs);
const events = sortShowEvents(song.events.map(e => ({ ...e, time: ms(e.time) })));
const idle = { name: kohada.idleCueName, page: -1, slot: -1 };
const initial = { startMs: 0, bpm, speed: 1, cue: idle, cueStartMs: 0, fadeBeats: 0,
  colorIndex: 11, muteMask: 0, master: 0.8, white: false, whiteStartMs: -1, blackout: false };

function compile(events) {
  const state = { ...initial };
  const looks = [], hits = [], strobes = [];
  let modal = 3;
  const held = new Map();
  const clearAccents = () => Object.assign(state, { white: false, whiteStartMs: -1, blackout: false });
  function cut(list, t) {
    const last = list.at(-1);
    if (last?.endMs > t) {
      if (last.startMs === t) list.pop();
      else last.endMs = t;
    }
  }
  function save(t) {
    if (looks.at(-1)?.startMs === t) looks.pop();
    looks.push({ ...state, startMs: t });
  }
  save(0);
  for (const e of events) {
    const t = e.time;
    assert(t >= 0 && t < durationMs);
    const hold = Math.min(4000, Math.max(80, ms(e.duration || 0.5)));
    switch (e.type) {
      case 'sync': case 'marker': continue;
      case 'release':
        clearAccents();
        cut(hits, t);
        cut(strobes, t);
        held.clear();
        modal = 3;
        Object.assign(state, { speed: 1, colorIndex: 11, muteMask: 0 });
        break;
      case 'bpm': state.bpm = Math.round((e.bpm ?? 128) * 10) / 10; break;
      case 'speed': state.speed = [0.5, 1, 2][e.speedIndex ?? 1]; break;
      case 'fade': modal = e.fadeIndex ?? 3; break;
      case 'color': state.colorIndex = state.colorIndex === e.colorIndex ? 11 : e.colorIndex ?? 11; break;
      case 'master': state.master = Math.round((e.masterValue ?? 100) / 100 * 127) / 127; break;
      case 'mute': state.muteMask ^= 1 << (e.muteIndex ?? 0); break;
      case 'cue':
        clearAccents();
        cut(hits, t);
        state.cue = ref(e);
        state.cueStartMs = t;
        state.fadeBeats = [0, 0.5, 8, -1][e.fadeOverride ?? modal];
        break;
      case 'hit': {
        const hit = ref(e);
        const key = hit.page * 8 + hit.hitIndex;
        if (held.get(key) > t) break;
        held.set(key, t + hold);
        clearAccents();
        cut(hits, t);
        hits.push({ startMs: t, releaseMs: t + hold, endMs: durationMs, ...hit });
        break;
      }
      case 'accent':
        if (e.accentIndex === 2) {
          if (strobes.at(-1)?.endMs > t) break;
          clearAccents();
          strobes.push({ startMs: t, endMs: Math.min(durationMs, t + hold) });
        } else {
          const black = e.accentIndex === 1;
          const on = !(black ? state.blackout : state.white);
          clearAccents();
          cut(hits, t);
          state.blackout = black && on;
          state.white = !black && on;
          if (state.white) state.whiteStartMs = t;
        }
        break;
      default: throw Error('Unknown event ' + e.type);
    }
    save(t);
  }
  for (const h of hits) {
    h.releaseMs = Math.min(h.releaseMs, h.endMs);
    const rate = looks.findLast(l => l.startMs <= h.releaseMs).bpm;
    h.tailMs = h.releaseMs === h.endMs ? 0 : Math.round(60000 / rate);
    h.endMs = Math.min(h.endMs, h.releaseMs + h.tailMs);
  }
  return { looks, hits, strobes };
}

// Small cases the saved fixture lacks. Times here are already milliseconds.
const probe = compile(sortShowEvents([
  { time: 0, type: 'cue' }, { time: 0, type: 'fade', fadeIndex: 1 },
  { time: 0, type: 'color', colorIndex: 4 }, { time: 0, type: 'release' },
  { time: 10, type: 'color', colorIndex: 4 }, { time: 10, type: 'mute', muteIndex: 3 },
  { time: 20, type: 'cue', fadeOverride: 2 }, { time: 25, type: 'marker' },
  { time: 30, type: 'cue' }, { time: 35, type: 'sync' },
  { time: 40, type: 'accent', accentIndex: 0 }, { time: 50, type: 'hit', duration: 0.1 },
  { time: 150, type: 'bpm', bpm: 100 }, { time: 250, type: 'release' }
]));
assert.deepEqual(probe.looks.map(l => l.startMs), [0, 10, 20, 30, 40, 50, 150, 250]);
assert.deepEqual(probe.looks.slice(0, 4).map(l => l.fadeBeats), [0.5, 0.5, 8, 0.5]);
assert.deepEqual(probe.looks.slice(0, 2).map(l => l.colorIndex), [4, 11]);
assert.equal(probe.looks[4].whiteStartMs, 40);
assert.equal(probe.looks[5].white, false);
assert.equal(probe.looks[6].muteMask, 8);
assert.equal(probe.looks[7].muteMask, 0);
assert.equal(probe.looks[7].cueStartMs, 30);
assert.equal(probe.hits[0].tailMs, 600);
assert.equal(probe.hits[0].endMs, 250);

const item = { kind: 'song', id: song.id, title: song.title, durationMs, audio, bpm, sections,
  ...compile(events) };
const doc = { formatVersion: 1, showId: input.id, title: input.title, showHash: '0'.repeat(64),
  exporter: { name: 'Kohada Show Studio sample generator', version: '1.0.0' }, kohada, items: [item] };
const serialize = () => JSON.stringify(doc, null, 2) + '\n';
doc.showHash = sha(serialize());
const validate = new Ajv2020().compile(json(join(dir, 'show.schema.json')));
assert(validate(doc), JSON.stringify(validate.errors));
assert.equal(item.looks.length, 78);
assert.equal(item.hits.length, 26);
assert.equal(item.strobes.length, 4);
mkdirSync(bundle, { recursive: true });
writeFileSync(join(bundle, 'show.json'), serialize());
console.log('Schema OK', doc.showHash);
console.log('BPM warning: saved show uses 120, separate plan uses 140.');
