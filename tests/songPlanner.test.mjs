import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';

// Exercise the same TS modules as Vite in this CommonJS package, without an
// Electron process, external songs, or access to the owner's venue files.
const lib = new URL('../src/lib/', import.meta.url);
const hooks = registerHooks({
  resolve(id, context, next) {
    if (id.startsWith('./') && context.parentURL?.startsWith(lib.href) && !id.endsWith('.ts')) id += '.ts';
    return next(id, context);
  },
  load(url, context, next) {
    if (url.startsWith(lib.href) && url.endsWith('.ts')) {
      return { format: 'module-typescript', source: readFileSync(new URL(url), 'utf8'), shortCircuit: true };
    }
    return next(url, context);
  },
});
const { analyzeSamples } = await import('../src/lib/songAnalysis.ts');
const { generateMetalShowPlan } = await import('../src/lib/metalShowPlanner.ts');
const { validateShow, applyPreflightFix } = await import('../src/lib/showValidator.ts');
hooks.deregister();

const kohadaShow = {
  pages: [0, 1].map(page => ({
    index: page,
    cues: Array.from({ length: 32 }, (_, slot) => ({
      page, slot, row: Math.floor(slot / 8), name: 'Look ' + page + '/' + slot,
      cueId: 'cue-' + page + '-' + slot, empty: slot % 8 === 0, playMode: 'loop',
      cueStrobeHz: slot % 8 === 1 ? 10 : 0, sequenceLoop: slot % 2 === 1, fadeBeats: 1,
    })),
    hits: [0, 1, 2].map(index => ({ page, index, name: 'Pad ' + page + '/' + index, cueId: 'pad-' + page + '-' + index })),
  })),
};

function section(role, start, end, overrides = {}) {
  return { id: role + start, name: role, role, start, end, ...overrides };
}

function plan(overrides = {}) {
  const show = {
    duration: 64, bpm: 120, events: [],
    sections: [
      section('intro', 0, 8), section('pre-chorus', 8, 16), section('chorus', 16, 32),
      section('bridge', 32, 44), section('chorus', 44, 60), section('outro', 60, 64),
    ],
  };
  const music = {
    beats: [], bars: [], tempos: [{ time: 0, bpm: 120, confidence: 1 }],
    contour: Array.from({ length: 256 }, (_, i) => {
      const t = i / 4;
      const energy = t >= 16 && t < 32 || t >= 44 && t < 60 ? 0.8 : t >= 8 && t < 16 ? 0.45 : 0.1;
      return { energy, bass: energy, mids: energy, treble: energy, pulse: energy };
    }),
    impacts: Array.from({ length: 128 }, (_, i) => ({
      time: i / 2, strength: i % 8 === 0 ? 1 : 0.52, bass: 0.8, lift: i % 8 === 0 ? 0.4 : 0.02,
    })),
  };
  return generateMetalShowPlan({ show, music, kohadaShow, ...overrides });
}

test('pulse phase, downbeats and a sustained tempo change survive a leading offset', () => {
  const rate = 12000;
  const pcm = new Float32Array(rate * 68);
  for (const [start, end, bpm] of [[0.32, 32.32, 120], [32.32, 67.9, 150]]) {
    for (let i = 0; start + i * 60 / bpm < end; i++) {
      const at = Math.round(rate * (start + i * 60 / bpm));
      for (let j = 0; j < 2000; j++) pcm[at + j] = Math.sin(j * 0.05) * Math.exp(-j / 600) * (i % 4 ? 0.34 : 0.95);
    }
  }
  const result = analyzeSamples(pcm, rate);
  const { music, sections, duration, bpm } = result;
  assert.deepEqual(music.tempos.map(t => t.bpm), [120, 150]);
  assert.ok(Math.abs(music.tempos[1].time - 32.32) < 1);
  assert.deepEqual(music.bars.slice(0, 3), [0.32, 2.32, 4.32]);
  assert.ok(music.beats.every((t, i) => !i || t > music.beats[i - 1]));
  assert.ok(sections.every((s, i) => s.start === (sections[i - 1]?.end ?? 0) && s.end > s.start));
  assert.equal(sections.at(-1).end, duration);
  const { events } = plan({ show: { sections, duration, bpm }, music });
  assert.deepEqual(events.filter(e => e.type === 'bpm').map(e => e.bpm), [120, 150]);
});

test('silence and tiny clips stay bounded without fabricated strikes or tap sync', () => {
  for (const samples of [400, 360000]) {
    const { music, sections, duration, bpm } = analyzeSamples(new Float32Array(samples), 12000);
    assert.deepEqual(music.beats, []);
    assert.equal(music.tempos[0].confidence, 0);
    const { events } = plan({ show: { sections, duration, bpm }, music });
    assert.ok(events.every(e => e.time >= 0 && e.time + e.duration <= duration + 1e-6));
    assert.ok(!events.some(e => ['hit', 'accent', 'bpm'].includes(e.type)));
  }
});

test('deterministic takes use named catalogue entries, real impacts, quiet holds and a varied reprise', () => {
  const { events, summary } = plan();
  assert.deepEqual(plan(), { events, summary });
  assert.notDeepEqual(plan({ seed: 2 }).events, events);
  const cues = events.filter(e => e.type === 'cue');
  const hits = events.filter(e => e.type === 'hit');
  assert.ok(hits.length >= 2 && hits.length < 12);
  assert.equal(new Set(events.map(e => e.id)).size, events.length);
  assert.ok(events.every((e, i) => !i || e.time >= events[i - 1].time));
  assert.ok(events.every(e => e.time + e.duration <= 64.0001));
  assert.equal(summary.total, events.length);
  assert.ok(hits.every(h => (h.time >= 8 && h.time < 32 || h.time >= 44 && h.time < 60) && h.time % 4 < 0.14));
  assert.ok(hits.some(h => h.time >= 16 && h.time < 16.14));
  for (const e of cues) {
    const cue = kohadaShow.pages[e.page].cues[e.slot];
    assert.ok(!cue.empty && !cue.cueStrobeHz);
    assert.equal(e.cueName, cue.name);
    assert.equal(e.cueId, cue.cueId);
  }
  for (const h of hits) {
    assert.equal(h.hitName, kohadaShow.pages[h.page].hits[h.hitIndex].name);
    assert.equal(h.page, cues.filter(e => e.time <= h.time).at(-1).page);
  }
  const chorus = t => cues.filter(e => e.time >= t && e.time < t + 16).map(e => e.label);
  assert.equal(chorus(16)[0], chorus(44)[0]);
  assert.notEqual(chorus(16)[1], chorus(44)[1]);
  assert.equal(chorus(16)[0], chorus(16)[2]);
  assert.ok(events.find(e => e.type === 'master' && e.time === 16).masterValue >
    events.find(e => e.type === 'master' && e.time === 32).masterValue);
  assert.ok(validateShow({ duration: 64, events }, kohadaShow).ok);
  const soft = plan({ intensity: 'restrained' });
  assert.ok(soft.summary.cues < cues.length && soft.summary.hits < hits.length);
  assert.ok(!soft.events.some(e => e.type === 'accent'));
});

test('manual tempo, section overrides and exact lane boundaries take precedence', () => {
  const sections = [section('intro', 0, 8), section('chorus', 8, 24, {
    bpm: 100, transition: 'fast', colorIndex: 7, masterPct: 71, feel: 'half',
  }), section('outro', 24, 40)];
  const events = [
    { type: 'cue', time: 7.96, id: 'earlier' }, { type: 'cue', time: 23.99, id: 'replace' },
    { type: 'cue', time: 24, id: 'later' }, { type: 'marker', time: 10, id: 'keep' },
  ];
  const show = { duration: 40, sections, bpm: 136, events };
  const all = plan({ show }).events;
  assert.deepEqual(all.filter(e => e.type === 'bpm').map(e => e.bpm), [136, 100]);
  assert.ok(all.some(e => e.time === 8 && e.fadeOverride === 1));
  assert.ok(all.some(e => e.time === 8 && e.colorIndex === 7));
  assert.ok(all.some(e => e.time === 8 && e.masterValue === 71));
  const selected = plan({ show, sectionIds: [sections[1].id], layers: { cues: true } }).events;
  assert.deepEqual(selected.filter(e => events.includes(e)).map(e => e.id), ['earlier', 'keep', 'later']);
  assert.ok(selected.filter(e => !events.includes(e)).every(e => e.type === 'cue' && e.time >= 8 && e.time < 24));
  const appended = plan({ show: { ...show, events: all }, replaceSelectedLayers: false }).events;
  assert.equal(new Set(appended.map(e => e.id)).size, appended.length);
  assert.deepEqual(plan({ show, kohadaShow: { ...kohadaShow, showName: 'Generic Kohada Grid' } }).events, events);
});

test('equally strong attacks get more room in a verse than in a chorus', () => {
  const level = { energy: 0.7, bass: 0.7, mids: 0.7, treble: 0.7, pulse: 0.7 };
  const music = {
    beats: [], bars: [], tempos: [{ time: 0, bpm: 120, confidence: 1 }],
    contour: Array.from({ length: 256 }, () => level),
    impacts: Array.from({ length: 64 }, (_, i) => ({ time: i, strength: 1, bass: 0.8, lift: 0.4 })),
  };
  const show = { duration: 64, bpm: 120, events: [], sections: [section('heavy-verse', 0, 32), section('chorus', 32, 64)] };
  const hits = plan({ show, music }).events.filter(e => e.type === 'hit');
  const verse = hits.filter(h => h.time < 32).length;
  assert.ok(verse > 0 && verse < hits.length - verse);
});

test('the same color twice is a warning, and its fix keeps the color on', () => {
  const chip = (id, time, colorIndex) => ({ id, type: 'color', time, colorIndex, label: id });
  const show = { duration: 40, events: [chip('a', 5, 7), chip('b', 20, 7), chip('c', 30, 6)] };
  const issues = validateShow(show, kohadaShow).issues.filter(i => i.fixKind === 'remove-repeated-color');
  assert.deepEqual(issues.map(i => [i.time, i.severity, i.fixAlone]), [[20, 'warning', true]]);
  assert.deepEqual(applyPreflightFix(show, issues[0]).map(e => e.id), ['a', 'c']);
  const between = { duration: 40, events: [chip('a', 5, 7), { id: 'r', type: 'release', time: 10 }, chip('b', 20, 7)] };
  assert.ok(!validateShow(between, kohadaShow).issues.some(i => i.fixKind === 'remove-repeated-color'));
});

test('re-planning one section never presses the color of its neighbours again', () => {
  const same = { colorIndex: 7 };
  const sections = [section('verse', 0, 16, same), section('riff', 16, 32, same), section('outro', 32, 48, same)];
  const chip = (id, time) => ({ id, type: 'color', time, colorIndex: 7, label: 'Purple', lane: 'colors' });
  const color = { colors: true };
  const repeats = events => validateShow({ duration: 48, events }, kohadaShow).issues.filter(i => i.fixKind === 'remove-repeated-color');
  const run = (events, id) => plan({ show: { duration: 48, bpm: 120, sections, events }, sectionIds: [id], layers: color }).events;
  // The section before already has Purple on: no second press.
  assert.deepEqual(run([chip('first', 0)], sections[1].id).map(e => e.id), ['first']);
  // The section after opens with Purple: it must stay on through it.
  const before = run([chip('last', 32)], sections[1].id);
  assert.deepEqual(before.map(e => [e.time, e.colorIndex]), [[16, 7]]);
  assert.deepEqual(repeats(before), []);
  // A RELEASE ALL at the start clears the color, so the section has to set it again.
  const released = run([chip('first', 0), { id: 'rel', type: 'release', time: 16 }], sections[1].id);
  assert.deepEqual(released.filter(e => e.type === 'color').map(e => e.time), [0, 16]);
});
