// Read-only verification against a second, chronological implementation of this fixture's events.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import Ajv2020 from 'ajv/dist/2020.js';

const dir = resolve(import.meta.dirname, '..');
const read = f => readFileSync(resolve(dir, f), 'utf8');
const raw = read('samples/BloodBag.kshowbundle/show.json');
const doc = JSON.parse(raw);
const validate = new Ajv2020().compile(JSON.parse(read('show.schema.json')));
assert(validate(doc), JSON.stringify(validate.errors));
assert.equal(createHash('sha256').update(raw.replace(doc.showHash, '0'.repeat(64))).digest('hex'), doc.showHash);
const [s] = doc.items;
const source = JSON.parse(read('../shows/show_1798101971626.kshow.json')).items[0];
assert.equal(s.id, source.id);
assert.equal(s.audio.path, 'audio/' + s.id + '.wav');
if (!s.audio.placeholder) {
  const wav = readFileSync(resolve(dir, 'samples/BloodBag.kshowbundle', s.audio.path));
  assert.equal(createHash('sha256').update(wav).digest('hex'), s.audio.sha256);
  assert.equal(wav.length, 44 + 2 * s.audio.channels * s.audio.sampleCount);
  assert.equal(Math.ceil(s.audio.sampleCount / 48), s.durationMs);
}
const asset = resolve(dir, '../../Unity/2027 Home/Assets/TrobleHall/Troble Hall Band Show.asset');
assert.equal(createHash('sha256').update(readFileSync(asset)).digest('hex'), doc.kohada.assetSha256);
const parser = stripTypeScriptTypes(read('../electron/kohadaParser.ts'));
const { parseKohadaShowAsset } = await import('data:text/javascript;base64,' + Buffer.from(parser).toString('base64'));
const { pages } = parseKohadaShowAsset(asset);
for (const rows of [s.sections, s.looks, s.hits, s.strobes]) {
  let prev = -1;
  for (const row of rows) {
    assert(row.startMs > prev && row.startMs < s.durationMs);
    if ('endMs' in row) assert(row.startMs < row.endMs && row.endMs <= s.durationMs);
    prev = (row.endMs ?? (row.startMs + 1)) - 1;
  }
}
const { looks, hits, strobes } = s;
const prefix = [{ beat: 0, effect: 0, slow: 0, fast: 0 }];
for (let i = 1; i < looks.length; ++i) {
  const l = looks[i - 1], p = prefix[i - 1];
  const dt = looks[i].startMs - l.startMs;
  const db = dt * l.bpm / 60000;
  prefix.push({ beat: p.beat + db, effect: p.effect + db * l.speed,
    slow: p.slow + (l.speed === 0.5 ? dt : 0), fast: p.fast + (l.speed === 2 ? dt : 0) });
}
function floorIndex(rows, t) {
  let lo = 0, hi = rows.length;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (rows[mid].startMs <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}
function active(rows, t) {
  const row = rows[floorIndex(rows, t)];
  return row && t < row.endMs ? row : null;
}
function lookup(t) {
  const i = floorIndex(looks, t), l = looks[i], p = prefix[i];
  const dt = t - l.startMs, db = dt * l.bpm / 60000;
  const h = active(hits, t), st = active(strobes, t);
  let master = l.master;
  if (h && t > h.releaseMs) master *= (1 - (t - h.releaseMs) / h.tailMs) ** 2;
  if (l.blackout || (st && Math.floor((t - st.startMs) / 50) % 2)) master = 0;
  return { l, beat: p.beat + db, effect: p.effect + db * l.speed,
    opticalMs: l.startMs + p.fast - p.slow / 2 + dt * l.speed,
    hit: h?.name, elapsed: h ? (h.freezeOnRelease ? Math.min(t, h.releaseMs) : t) - h.startMs : -1,
    strobe: st?.startMs, master };
}

// This replay only handles the seven event types in the saved show. No compiled rows as inputs.
const order = ['release', 'speed', 'color', 'master', 'cue', 'hit', 'accent'];
const events = source.events.map(e => ({ ...e, t: Math.round(1000 * e.time) }))
  .sort((a, b) => a.t - b.t || order.indexOf(a.type) - order.indexOf(b.type));
const state = { cue: 'Cue_EndIdle', cueStartMs: 0, fadeBeats: 0, colorIndex: 11, speed: 1,
  master: 0.8, blackout: false, white: false, whiteStartMs: -1, muteMask: 0, bpm: source.bpm };
let cursor = 0, hit, strobe, effectMs = 0;
for (let t = 0; t < s.durationMs; ++t) {
  if (hit && t >= hit.up + 500) hit = null;
  if (strobe && t >= strobe.up) strobe = null;
  while (events[cursor]?.t === t) {
    const e = events[cursor++], up = t + Math.round(1000 * e.duration);
    switch (e.type) {
      case 'release':
        state.blackout = false;
        state.speed = 1;
        state.colorIndex = 11;
        hit = strobe = null;
        break;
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
      case 'hit':
        hit = { name: pages[e.page].hits[e.hitIndex].cueId, t, up };
        state.blackout = false;
        break;
      case 'accent':
        if (e.accentIndex === 1) {
          state.blackout = !state.blackout;
          hit = null;
        } else {
          assert.equal(e.accentIndex, 2);
          strobe = { t, up };
          state.blackout = false;
        }
        break;
      default: throw Error('Unexpected fixture event ' + e.type);
    }
  }
  const x = lookup(t);
  for (const key of Object.keys(state)) {
    const actual = key === 'cue' ? x.l.cue.name : x.l[key];
    if (actual !== state[key]) assert.equal(actual, state[key], key + ' at ' + t);
  }
  const gain = hit && t >= hit.up ? ((hit.up + 500 - t) / 500) ** 2 : 1;
  const gated = state.blackout || (strobe && (t - strobe.t) % 100 >= 50);
  assert(Math.abs(x.master - (gated ? 0 : gain * state.master)) < 1e-10, 'Master at ' + t);
  assert.equal(x.hit, hit?.name);
  assert.equal(x.elapsed, hit ? (hit.name === 'Cue_H25_LaserSwipe' ? Math.min(hit.up, t) : t) - hit.t : -1);
  assert.equal(x.strobe, strobe?.t);
  assert.equal(x.opticalMs, effectMs);
  assert(Math.abs(x.beat - t / 500) < 1e-9 && Math.abs(x.effect - effectMs / 500) < 1e-9);
  effectMs += state.speed;
}
assert.equal(cursor, 115);
console.log('Schema, hashes and lookup vs replay OK:', cursor, 'events,', s.durationMs, 'integer positions.');
