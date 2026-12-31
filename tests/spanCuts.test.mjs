import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadElectronModules } from './loadTs.mjs';

const { playbackState, stateSpans, timelineLayout, spanCuts, midiExporter, showValidator } = await loadElectronModules(
  ['transitionMath', 'kohadaMidi', 'playbackState', 'stateSpans', 'timelineLayout', 'spanCuts', 'audioAnalyzer', 'midiExporter', 'showValidator'],
  'src/lib'
);
const { resolveActiveState } = playbackState;
const { buildStateSpans, deleteEvents, moveEvents, recolorEvent, resizeColorSpan } = stateSpans;
const { buildBandRows, bandPropOf } = timelineLayout;
const {
  copyWithoutCuts, cutMarks, cutSpan, deleteToggleParts, foldCuts, openCuts, removeCut, setAccentPart,
} = spanCuts;

const LEN = 60;
const ev = (id, type, time, more) => ({ id, type, time, label: id, lane: type === 'color' ? 'colors' : 'fx', ...more });
const PLAN = [
  ev('rel0', 'release', 0), ev('look', 'cue', 0, { page: 0, slot: 0 }),
  ev('pur', 'color', 5, { colorIndex: 7 }), ev('off', 'color', 25, { colorIndex: 11 }),
  ev('fast', 'speed', 5, { speedIndex: 2 }), ev('slow', 'speed', 25, { speedIndex: 0 }),
  ev('dim', 'master', 5, { masterValue: 40 }), ev('full', 'master', 25, { masterValue: 100 }),
  ev('tempo', 'bpm', 5, { bpm: 140 }), ev('tempo2', 'bpm', 25, { bpm: 90 }),
  ev('mute', 'mute', 5, { muteIndex: 1 }), ev('unmute', 'mute', 25, { muteIndex: 1 }),
  ev('bo', 'accent', 5, { accentIndex: 1, label: 'BLACKOUT' }), ev('boEnd', 'accent', 25, { accentIndex: 1, label: 'BLACKOUT' }),
].sort((a, b) => a.time - b.time);
const HELD = ['pur', 'fast', 'dim', 'tempo', 'mute', 'bo'];

const open = (events) => openCuts(events, LEN);
const rows = (events) => buildBandRows(buildStateSpans(events, { duration: LEN, songBpm: 120 }));
/** An edit in the editor: `change` gets the opened events; returns what is saved. */
const edit = (stored, change) => {
  const before = open(stored);
  return foldCuts(change(before), before).events;
};
const cut = (stored, id, time) => {
  let part;
  const saved = edit(stored, (events) => {
    const source = events.find((e) => e.id === id);
    const result = cutSpan(events, source, rows(events).bySource.get(id), time);
    part = result?.id;
    return result?.events ?? events;
  });
  return { saved, part };
};
const json = (events) => JSON.parse(JSON.stringify(events));
const without = (events) => events.map(({ cuts: _cuts, ...rest }) => rest);
const values = (events, t) => {
  const s = resolveActiveState(events, t, { songBpm: 120 });
  return {
    color: s.color.value, speed: s.speed.value, bpm: s.bpm.value, master: s.master.value,
    mutes: s.mutes.map((m) => m.value), white: s.white.value, blackout: s.blackout.value,
  };
};
const sameLights = (a, b, note = '', skip = () => false) => {
  for (let i = 0; i < LEN * 20; i++) {
    const t = i / 20 + 0.01;
    if (!skip(t)) assert.deepEqual(values(a, t), values(b, t), `${note} at ${t}`);
  }
};
const midi = (events) => Buffer.from(midiExporter.buildMidiFileBytes({ bpm: 120, duration: LEN, sections: [], events }));
const repeats = (events) =>
  showValidator.validateShow({ events, duration: LEN, bpm: 120, sections: [] }, null).issues.map((i) => i.id);

test('a cut of any held value changes nothing that is played or exported', () => {
  for (const id of HELD) {
    const { saved, part } = cut(PLAN, id, 12);
    assert.deepEqual(without(saved), PLAN, 'only `cuts` is added');
    assert.deepEqual(saved.find((e) => e.id === id).cuts, [{ id: part, time: 12 }]);
    sameLights(saved, PLAN, id);
    sameLights(open(saved), PLAN, `${id} opened`);
    assert.ok(midi(saved).equals(midi(PLAN)), 'MIDI is identical');
    assert.deepEqual(repeats(saved), repeats(PLAN), 'Preflight says the same');
  }
});

test('both parts are held spans of their own, also after save and reload', () => {
  for (const id of HELD) {
    const { saved, part } = cut(PLAN, id, 12);
    const { bySource } = rows(open(json(saved)));
    for (const [key, start, end] of [[id, 5, 12], [part, 12, 25]]) {
      const seg = bySource.get(key);
      assert.deepEqual([seg.on, seg.start, seg.end, seg.ring], [true, start, end, null], `${id} ${key}`);
    }
    assert.deepEqual(edit(json(saved), (e) => e.map((x) => ({ ...x }))), saved, 'a save without edits keeps it');
  }
});

test('a show without cuts goes through untouched', () => {
  assert.equal(open(PLAN), PLAN);
  assert.equal(foldCuts(PLAN, PLAN).events, PLAN);
});

test('random cuts never change the lights', () => {
  let seed = 11;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const pick = (list) => list[Math.floor(random() * list.length)];
  for (let run = 0; run < 150; run++) {
    const show = Array.from({ length: 24 }, (_, i) => {
      const time = Math.round(random() * 580) / 10;
      const type = pick(['color', 'color', 'speed', 'master', 'bpm', 'mute', 'accent', 'release', 'cue', 'hit']);
      return ev(`e${i}`, type, time, {
        colorIndex: pick([5, 7, 11]), speedIndex: pick([0, 1, 2]), masterValue: pick([20, 100]), bpm: pick([90, 140]),
        muteIndex: pick([0, 1]), accentIndex: pick([0, 1]), page: 0, slot: 1, hitIndex: 0,
      });
    }).sort((a, b) => a.time - b.time);
    let saved = show;
    for (let n = 0; n < 6; n++) {
      const segments = [...rows(open(saved)).bySource.values()].filter((s) => s.on && s.end - s.start > 0.3);
      if (!segments.length) break;
      const seg = pick(segments);
      saved = json(cut(saved, seg.source.id, seg.start + 0.1 + random() * (seg.end - seg.start - 0.2)).saved);
    }
    assert.deepEqual(without(saved), show, `run ${run}`);
    sameLights(open(saved), show, `run ${run}`);
    const ids = open(saved).map((e) => e.id);
    assert.equal(new Set(ids).size, ids.length);
  }
});

test('each color part can be recolored, deleted and moved alone', () => {
  const { saved, part } = cut(PLAN, 'pur', 12);
  const chip = (events, t) => values(events, t).color;
  const second = edit(saved, (e) => recolorEvent(e, LEN, part, 4));
  assert.deepEqual([chip(second, 8), chip(second, 15), chip(second, 26)], [7, 4, 11]);
  const first = edit(saved, (e) => recolorEvent(e, LEN, 'pur', 4));
  assert.deepEqual([chip(first, 8), chip(first, 15), chip(first, 26)], [4, 7, 11]);
  const noFirst = edit(saved, (e) => deleteEvents(e, new Set(['pur']), LEN));
  assert.deepEqual([chip(noFirst, 8), chip(noFirst, 15), chip(noFirst, 26)], [11, 7, 11]);
  const noSecond = edit(saved, (e) => deleteEvents(e, new Set([part]), LEN));
  assert.deepEqual([chip(noSecond, 8), chip(noSecond, 15)], [7, 11]);
  const moved = edit(saved, (e) => moveEvents(e, new Set([part]), 20, LEN));
  assert.deepEqual([8, 15, 33, 44, 46].map((t) => chip(moved, t)), [7, 11, 7, 7, 11]);
  const trimmed = edit(saved, (e) => resizeColorSpan(e, LEN, 'pur', 'end', 10));
  assert.deepEqual([chip(trimmed, 8), chip(trimmed, 11), chip(trimmed, 15)], [7, 11, 7]);
  for (const out of [second, first, noFirst, noSecond, moved, trimmed]) {
    assert.ok(!out.some((e) => e.cut || e.cutOf || e.cuts), 'no marks are left');
    assert.ok(!repeats(out).some((id) => id.startsWith('repeated_color')));
  }
});

test('one part of a cut speed, BPM or master takes its own value', () => {
  for (const [id, key, value, prop] of [['fast', 'speedIndex', 0, 'speed'], ['tempo', 'bpm', 100, 'bpm'], ['dim', 'masterValue', 80, 'master']]) {
    const { saved, part } = cut(PLAN, id, 12);
    const old = PLAN.find((e) => e.id === id)[key];
    const set = (target, v) => (events) => events.map((e) => (e.id === target ? { ...e, [key]: v } : e));
    for (const [target, want] of [[part, [old, value]], [id, [value, old]]]) {
      const out = edit(saved, set(target, value));
      assert.deepEqual([values(out, 8)[prop], values(out, 15)[prop]], want);
      assert.equal(out.length, PLAN.length + 1);
      // Setting it back joins the parts: no cut and no extra event.
      assert.deepEqual(edit(json(out), set(target, old)), PLAN);
    }
    const kept = saved.find((e) => e.id === id);
    const swapped = edit(saved, (events) => events.map((e) => (e.id === part ? { id: part, type: e.type, time: e.time, [key]: value, ...cutMarks(e) } : e)));
    assert.equal(values(swapped, 15)[prop], value, 'a swap from the palette');
    assert.ok(kept.cuts);
  }
});

test('setting a color part back to the same color joins the parts', () => {
  const { saved, part } = cut(PLAN, 'pur', 12);
  const blue = edit(saved, (e) => recolorEvent(e, LEN, part, 5));
  const byId = (events) => [...events].sort((a, b) => a.id.localeCompare(b.id));
  assert.deepEqual(byId(edit(blue, (e) => recolorEvent(e, LEN, part, 7))), byId(PLAN));
  const blueFirst = edit(saved, (e) => recolorEvent(e, LEN, 'pur', 5));
  assert.equal(edit(blueFirst, (e) => recolorEvent(e, LEN, 'pur', 7)).length, PLAN.length);
});

test('removing the cut restores the show exactly', () => {
  for (const id of HELD) {
    const { saved, part } = cut(PLAN, id, 12);
    assert.deepEqual(edit(saved, (e) => removeCut(e, part)), PLAN);
  }
});

test('each part of a cut toggle can be turned off alone', () => {
  for (const [id, on] of [['mute', (s) => s.mutes[1]], ['bo', (s) => s.blackout]]) {
    const one = cut(PLAN, id, 12);
    const two = cut(one.saved, one.part, 18);
    const off = (...ids) =>
      edit(two.saved, (events) => {
        const { events: next, rest } = deleteToggleParts(events, new Set(ids));
        assert.equal(rest.size, 0);
        return next;
      });
    for (let mask = 1; mask < 8; mask++) {
      const all = [id, one.part, two.part];
      const out = off(...all.filter((_, i) => mask & (1 << i)));
      const got = [8, 15, 20].map((t) => on(values(out, t)));
      assert.deepEqual(got, all.map((_, i) => !(mask & (1 << i))), `${id} ${mask}`);
      sameLights(out, PLAN, `${id} ${mask}`, (t) => t >= 5 && t < 25);
    }
  }
});

test('a part of a cut BLACKOUT can become WHITE', () => {
  const { saved, part } = cut(PLAN, 'bo', 12);
  const at = (events, t) => [values(events, t).blackout, values(events, t).white];
  const second = edit(saved, (e) => setAccentPart(e, part, 0));
  assert.deepEqual([8, 15, 26].map((t) => at(second, t)), [[true, false], [false, true], [false, false]]);
  const first = edit(saved, (e) => setAccentPart(e, 'bo', 0));
  assert.deepEqual([8, 15, 26].map((t) => at(first, t)), [[false, true], [true, false], [false, false]]);
  // Running straight into a WHITE that is already placed.
  const into = [ev('b', 'accent', 5, { accentIndex: 1 }), ev('w', 'accent', 25, { accentIndex: 0 }), ev('r', 'release', 40)];
  const c = cut(into, 'b', 12);
  const joined = edit(c.saved, (e) => setAccentPart(e, c.part, 0));
  assert.deepEqual([8, 15, 30, 45].map((t) => at(joined, t)), [[true, false], [false, true], [false, true], [false, false]]);
});

test('sliding a cut in FX & Master moves only the cut', () => {
  for (const id of ['fast', 'dim', 'tempo', 'mute', 'bo']) {
    const { saved, part } = cut(PLAN, id, 12);
    const out = edit(saved, (e) => e.map((x) => (x.id === part ? { ...x, time: 14 } : x)));
    assert.deepEqual(out.find((e) => e.id === id).cuts, [{ id: part, time: 14 }]);
    assert.deepEqual(without(out), PLAN);
  }
});

test('cuts that no longer sit in the value they divide are ignored', () => {
  const { saved } = cut(PLAN, 'pur', 12);
  const moved = saved.map((e) => (e.id === 'pur' ? { ...e, time: 20 } : e));
  assert.deepEqual(open(moved).filter((e) => e.cut), []);
  const released = [...saved, ev('r', 'release', 8)];
  assert.deepEqual(open(released).filter((e) => e.cut), []);
  const copied = [...saved, { ...saved.find((e) => e.id === 'pur'), id: 'dup', time: 30 }];
  assert.equal(open(copied).filter((e) => e.cut).length, 1, 'one id is never used twice');
  // A RELEASE ALL moved in front of the cut must not bring the value back at the cut.
  for (const id of HELD) {
    const c = cut(PLAN, id, 12);
    const add = [...PLAN, ev('r', 'release', 8)];
    sameLights(edit(c.saved, (e) => [...e, ev('r', 'release', 8)]), add, id);
  }
});

test('nothing is cut on a released stretch or next to an edge', () => {
  const source = PLAN.find((e) => e.id === 'pur');
  assert.equal(cutSpan(PLAN, source, { start: 5, end: 25 }, 5.05), null);
  assert.equal(cutSpan(PLAN, source, { start: 5, end: 25 }, 24.95), null);
  assert.equal(rows(PLAN).bySource.get('off').on, false);
});

test('copying both parts copies one value', () => {
  for (const id of HELD) {
    const { saved, part } = cut(PLAN, id, 12);
    const copies = copyWithoutCuts(open(saved), new Set([id, part]), 5, LEN);
    assert.ok(copies.every((e) => !e.cut && !e.cutOf));
    if (id !== 'pur') assert.equal(copies.length, 1);
    assert.equal(bandPropOf(copies[0]), bandPropOf(PLAN.find((e) => e.id === id)));
  }
});
