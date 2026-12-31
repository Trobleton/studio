// An edit may only change the lights where it was made. These run the same steps the editor does:
// open the blade cuts, edit, settle what the edit left behind, fold the cuts again.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadElectronModules } from './loadTs.mjs';

const { playbackState, stateSpans, spanCuts, showValidator } = await loadElectronModules(
  ['transitionMath', 'kohadaMidi', 'playbackState', 'stateSpans', 'timelineLayout', 'spanCuts', 'audioAnalyzer', 'showValidator'],
  'src/lib'
);
const { resolveActiveState } = playbackState;
const {
  colorSpans, copyEvents, deleteEvents, moveEvents, pasteEvents, placeColor, recolorEvent, resizeColorSpan, settleEdit,
} = stateSpans;

const LEN = 60;
const color = (id, time, colorIndex) => ({ id, type: 'color', lane: 'colors', time, colorIndex, label: id });
const release = (id, time) => ({ id, type: 'release', lane: 'fx', time });
const cue = (id, time) => ({ id, type: 'cue', lane: 'cues', time, page: 0, slot: 0 });
const hit = (id, time) => ({ id, type: 'hit', lane: 'hits', time, page: 0, hitIndex: 0, duration: 0.1 });
const accent = (id, time, accentIndex = 1) => ({ id, type: 'accent', lane: 'hits', time, accentIndex });
const mute = (id, time, muteIndex = 0) => ({ id, type: 'mute', lane: 'fx', time, muteIndex });
const speed = (id, time, speedIndex) => ({ id, type: 'speed', lane: 'fx', time, speedIndex });
const ids = (...list) => new Set(list);
const held = (events) => colorSpans(events, LEN).map((s) => [s.chip, Number(s.start.toFixed(3)), Number(s.end.toFixed(3))]);
const settled = (before, after) => settleEdit(before, after);
const at = (events, t) => {
  const s = resolveActiveState(events, t);
  return { color: s.color.value, mutes: s.mutes.map((m) => m.value), white: s.white.value, blackout: s.blackout.value };
};
const dark = (events) => {
  const out = [];
  for (let i = 0; i <= LEN * 20; i++) {
    const on = at(events, i / 20 + 0.001).blackout;
    if (on && !out.at(-1)?.open) out.push({ from: i / 20, open: true });
    else if (!on && out.at(-1)?.open) Object.assign(out.at(-1), { to: i / 20, open: false });
  }
  return out.map((d) => [d.from, d.open ? LEN : d.to]);
};
const muteSpans = (events) => {
  const list = stateSpans.buildStateSpans(events, { duration: LEN }).mutes[1];
  return list.filter((s) => s.value).map((s) => ({ startId: s.source.id, start: s.start, end: s.end }));
};
const brief = (events) => events.map((ev) => `${ev.id}:${ev.type}${ev.colorIndex ?? ev.accentIndex ?? ''}@${ev.time}`).join(' ');
const byTime = (events) => [...events].sort((a, b) => a.time - b.time);

// ---- 2. A color that starts on a RELEASE ALL ---------------------------------

test('nudging a color against a RELEASE ALL stops at the release', () => {
  const plan = [release('r', 10), color('p', 10, 7), color('off', 16, 11)];
  for (const dt of [-0.025, -0.1, -0.5]) {
    assert.deepEqual(held(moveEvents(plan, ids('p'), dt, LEN)), [[7, 10, 16]], `by ${dt}`);
  }
  // The same at the other end, where the release is the ending.
  const before = [color('p', 4, 7), release('r', 10)];
  assert.deepEqual(held(moveEvents(before, ids('p'), 0.025, LEN)), [[7, 4, 10]]);
  // Well past the release it is a move to the other side.
  assert.deepEqual(held(moveEvents(plan, ids('p'), -9, LEN)), [[7, 1, 7]]);
  assert.deepEqual(held(moveEvents(plan, ids('p'), -5, LEN)), [[7, 4, 10]]);
});

test('a nudge at a release keeps a cut color whole, and a group in step', () => {
  const plan = [release('r', 10), { ...color('p', 10, 7), cuts: [{ id: 'p2', time: 13 }] }, color('off', 16, 11)];
  const open = spanCuts.openCuts(plan, LEN);
  const saved = spanCuts.foldCuts(moveEvents(open, ids('p', 'p2'), -0.025, LEN), open).events;
  assert.deepEqual(saved, plan);
  const group = [release('r', 10), color('a', 10, 5), color('b', 12, 6), color('off', 16, 11)];
  assert.deepEqual(held(moveEvents(group, ids('a', 'b'), -0.1, LEN)), [[5, 10, 12], [6, 12, 16]]);
});

// ---- 3. Fast chases and the end of the song -----------------------------------

const CHASE = [color('c1', 10, 0), color('c2', 10.08, 4), color('c3', 10.16, 6), color('c4', 10.24, 7), color('off', 10.32, 11)];

test('moving or pasting a chase of 0.08s colors keeps every one', () => {
  const moved = moveEvents(CHASE, ids('c1', 'c2', 'c3', 'c4'), 1, LEN);
  assert.deepEqual(held(moved), [[0, 11, 11.08], [4, 11.08, 11.16], [6, 11.16, 11.24], [7, 11.24, 11.32]]);
  assert.equal(held(moveEvents(CHASE, ids('c1', 'c2', 'c3', 'c4'), 0.0125, LEN)).length, 4);
  const copies = copyEvents(CHASE, ids('c1', 'c2', 'c3', 'c4'), 10, LEN);
  const pasted = pasteEvents(CHASE, copies, 20, LEN);
  assert.equal(held(pasted.events).length, 8);
  assert.equal(pasted.ids.length, 4);
});

test('a sliver an edit leaves behind is still dropped', () => {
  const plan = [color('a', 5, 5), color('b', 10, 6), color('off', 15, 11)];
  assert.deepEqual(held(moveEvents(plan, ids('b'), -4.95, LEN)), [[6, 5.05, 10.05]]);
});

test('a group stops at the end of the song and at 0:00, in one piece', () => {
  const plan = [color('a', 50, 5), cue('look', 52), color('b', 54, 6), color('off', 58, 11)];
  const right = moveEvents(plan, ids('a', 'look', 'b'), 20, LEN);
  assert.deepEqual(held(right), [[5, 52, 56], [6, 56, 60]]);
  assert.equal(right.find((ev) => ev.id === 'look').time, 54);
  const left = moveEvents([color('x', 3, 5), cue('look', 1), color('off', 6, 11)], ids('x', 'look'), -10, LEN);
  assert.deepEqual([held(left), left.find((ev) => ev.id === 'look').time], [[[5, 2, 5]], 0]);
  // A color that already runs to the end can still start later.
  assert.deepEqual(held(moveEvents([color('last', 50, 5)], ids('last'), 4, LEN)), [[5, 54, 60]]);
});

test('a paste leaves out what would start after the song, and says so', () => {
  const copies = copyEvents([color('a', 0, 5), cue('look', 4), color('b', 5, 6), color('off', 8, 11)], ids('a', 'look', 'b'), 0, LEN);
  const { events, skipped } = pasteEvents([], copies, 57, LEN);
  assert.deepEqual(held(events), [[5, 57, 60]]);
  assert.equal(skipped, 2);
  assert.ok(events.every((ev) => ev.time < LEN));
});

test('a color pasted across a RELEASE ALL does not clear what is after it', () => {
  const plan = [release('r', 10), color('blue', 12, 5), color('off', 20, 11)];
  const copies = copyEvents([color('p', 0, 7), color('o', 10, 11)], ids('p'), 0, LEN);
  assert.deepEqual(held(pasteEvents(plan, copies, 8, LEN).events), [[7, 8, 10], [5, 12, 20]]);
});

// ---- 4. The Preflight fix ------------------------------------------------------

test('the "placed twice" fix keeps the color on, as it says', () => {
  const events = [release('r', 0), color('p1', 5, 7), color('p2', 20, 7), color('p3', 30, 7)];
  const show = { events, duration: LEN, bpm: 120, sections: [] };
  const issue = showValidator.validateShow(show, null).issues.find((i) => i.fixKind === 'remove-repeated-color');
  const fixed = showValidator.applyPreflightFix(show, issue);
  assert.deepEqual(held(fixed), [[7, 5, 60]]);
  assert.equal(showValidator.validateShow({ ...show, events: fixed }, null).issues.some((i) => i.fixKind === 'remove-repeated-color'), false);
  // A later press that ends the color still ends it.
  const longer = { ...show, events: [...events, color('p4', 40, 7)] };
  assert.deepEqual(held(showValidator.applyPreflightFix(longer, issue)), [[7, 5, 40]]);
});

// ---- 5. Releases and toggles ----------------------------------------------------

test('deleting a RELEASE ALL never turns a later color, mute or blackout around', () => {
  const plan = [color('p1', 5, 7), release('r', 10), color('p2', 20, 7), color('off', 30, 11)];
  assert.deepEqual(held(deleteEvents(plan, ids('r'), LEN)), [[7, 5, 30]]);
  const toggles = [accent('b1', 5), mute('m1', 5), release('r', 10), accent('b2', 20), mute('m2', 20), accent('b3', 22), mute('m3', 22)];
  const gone = settled(toggles, deleteEvents(toggles, ids('r'), LEN));
  assert.deepEqual(dark(gone), [[5, 22]]);
  assert.equal(at(gone, 30).mutes[0], false);
});

test('moving a RELEASE ALL leaves the colors it does not reach alone', () => {
  const plan = [color('p1', 5, 7), release('r', 10), color('p2', 20, 7), color('off', 30, 11)];
  assert.deepEqual(held(moveEvents(plan, ids('r'), 2, LEN)), [[7, 5, 12], [7, 20, 30]]);
  assert.deepEqual(held(moveEvents(plan, ids('r'), -2, LEN)), [[7, 5, 8], [7, 20, 30]]);
  assert.deepEqual(held(moveEvents(plan, ids('r'), 15, LEN)), [[7, 5, 25]]);
  // From 10s to 5s, along with another color: Purple 8 to 10s was not touched.
  const mixed = [color('p', 8, 7), release('r', 10), color('blue', 20, 5), color('off', 24, 11)];
  assert.deepEqual(held(moveEvents(mixed, ids('r', 'blue'), -5, LEN)), [[7, 8, 10], [5, 15, 19]]);
  assert.deepEqual(held(moveEvents(mixed, ids('r'), -5, LEN)), [[7, 8, 10], [5, 20, 24]]);
});

test('nudging a RELEASE ALL later takes along what starts on it', () => {
  const plan = [color('b', 5, 5), release('r', 10), color('p', 10, 7), speed('s', 10, 2), mute('m', 10), mute('m2', 20), color('off', 16, 11)];
  const next = settled(plan, moveEvents(byTime(plan), ids('r'), 0.025, LEN));
  assert.deepEqual(held(next), [[5, 5, 10.025], [7, 10.025, 16]]);
  const s = resolveActiveState(next, 12);
  assert.deepEqual([s.speed.value, s.mutes[0].value, resolveActiveState(next, 21).mutes[0].value], [2, true, false]);
});

test('the end of a blackout cannot be dragged past the cue that clears it', () => {
  const plan = [accent('on', 10), accent('off', 14), cue('c', 16), accent('on2', 30), accent('off2', 32)];
  const next = settled(plan, moveEvents(plan, ids('off'), 3, LEN));
  assert.ok(next.find((ev) => ev.id === 'off').time < 16);
  assert.deepEqual(dark(next), [[10, 16], [30, 32]]);
  const withHit = plan.map((ev) => (ev.id === 'c' ? hit('c', 16) : ev));
  assert.deepEqual(dark(settled(withHit, moveEvents(withHit, ids('off'), 3, LEN))), [[10, 16], [30, 32]]);
});

test('a toggle slides between its neighbours and never flips them', () => {
  const plan = [accent('on', 10), accent('off', 14), accent('on2', 30), accent('off2', 32)];
  for (const id of ['on', 'off', 'on2', 'off2']) {
    for (const dt of [-25, -5, -0.025, 0.025, 5, 25]) {
      const next = settled(plan, moveEvents(plan, ids(id), dt, LEN));
      const spans = dark(next);
      assert.equal(at(next, 59).blackout, false, `${id} by ${dt} ends off`);
      const other = id.endsWith('2') ? [10, 14] : [30, 32];
      assert.ok(spans.some(([a, b]) => a <= other[0] && b >= other[1]) || spans.some(([a]) => a === other[0]), `${id} by ${dt}: ${JSON.stringify(spans)}`);
    }
  }
});

test('a cue or HIT added inside a blackout does not bring it back on later', () => {
  const plan = [accent('on', 10), accent('off', 20)];
  for (const add of [cue('c', 15), hit('h', 15), release('r', 15)]) {
    assert.deepEqual(dark(settled(plan, byTime([...plan, add]))), [[10, 15]]);
  }
  const colors = [color('p', 5, 7), color('p2', 20, 7)];
  assert.deepEqual(held(settled(colors, byTime([...colors, release('r', 10)]))), [[7, 5, 10]]);
});

// ---- Nothing changes outside the edit, whatever the show ------------------------

test('random edits change nothing outside the edited range', () => {
  let seed = Number(process.env.SEED) || 11;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const pick = (list) => list[Math.floor(random() * list.length)];
  const time = () => Math.round(random() * 55 * 4) / 4;
  let edits = 0;
  for (let run = 0; run < 1500; run++) {
    let plan = byTime(
      Array.from({ length: 16 }, (_, i) => {
        const make = pick([
          () => color(`e${i}`, time(), pick([5, 6, 7, 11])), () => color(`e${i}`, time(), pick([5, 7])),
          () => release(`e${i}`, time()), () => cue(`e${i}`, time()), () => hit(`e${i}`, time()),
          () => accent(`e${i}`, time(), pick([0, 1, 1])), () => mute(`e${i}`, time(), 1),
        ]);
        return make();
      })
    );
    // Some shows have blade cuts, opened as in the editor.
    for (const span of colorSpans(plan, LEN).concat(random() < 0.3 ? muteSpans(plan) : [])) {
      const made = random() < 0.4 && spanCuts.cutSpan(plan, plan.find((ev) => ev.id === span.startId), span, (span.start + span.end) / 2);
      if (made) plan = made.events;
    }
    const target = pick(plan);
    const spans = colorSpans(plan, LEN);
    const span = spans.find((s) => s.startId === target.id);
    const kind = pick(['nudge', 'move', 'delete', 'recolor', 'edge', 'paste', 'place']);
    let next;
    const touched = [target.time];
    if (kind === 'nudge' || kind === 'move') {
      const dt = kind === 'nudge' ? pick([-0.1, -0.025, 0.025, 0.1]) : pick([-12, -3, 2, 9]);
      const group = random() < 0.3 ? [target, pick(plan)] : [target];
      next = moveEvents(plan, ids(...group.map((ev) => ev.id)), dt, LEN);
      for (const ev of group) {
        const now = next.find((item) => item.id === ev.id);
        touched.push(ev.time, ev.time + dt, now ? now.time : ev.time);
        for (const s of [spans, colorSpans(next, LEN)].map((list) => list.find((x) => x.startId === ev.id))) {
          if (s) touched.push(s.start, s.end, s.start + dt, s.end + dt);
        }
      }
    } else if (kind === 'delete') {
      const { events, rest } = spanCuts.deleteToggleParts(plan, ids(target.id));
      next = deleteEvents(events, rest, LEN);
      if (span) touched.push(span.end);
    } else if (kind === 'recolor') {
      if (target.type !== 'color') continue;
      next = recolorEvent(plan, LEN, target.id, pick([5, 6, 7, 11]));
      if (span) touched.push(span.end);
    } else if (kind === 'edge') {
      if (!span) continue;
      const to = time();
      const side = pick(['start', 'end']);
      next = resizeColorSpan(plan, LEN, span.startId, side, to);
      touched.push(side === 'start' ? span.start : span.end, to);
      if (side === 'end') touched.shift();
      const after = colorSpans(next, LEN).find((s) => s.startId === span.startId);
      if (after) touched.push(side === 'start' ? after.start : after.end);
    } else if (kind === 'paste') {
      const where = time();
      next = pasteEvents(plan, spanCuts.copyWithoutCuts(plan, ids(target.id), target.time, LEN), where, LEN).events;
      touched.length = 0;
      touched.push(where, where + (span ? span.end - span.start : 0));
    } else {
      const where = time();
      next = placeColor(plan, LEN, pick([5, 6, 7, 11]), where).events;
      touched.length = 0;
      touched.push(where);
    }
    next = spanCuts.foldCuts(settled(plan, next), plan).events;
    assert.ok(!next.some((ev) => ev.cut), 'no open cut is saved');
    edits++;

    // An edit reaches from the first place it touched to the next change of that setting after the
    // last place: there every setting has to be back to what it was. 0.1s is the shortest color kept.
    const from = Math.min(...touched) - 0.11;
    const last = Math.max(...touched) + 0.11;
    const times = Array.from({ length: LEN * 10 }, (_, i) => i / 10 + 0.013);
    const [was, now] = [times.map((t) => at(plan, t)), times.map((t) => at(next, t))];
    for (const key of ['color', 'mutes', 'white', 'blackout']) {
      const same = (a, b) => String(a[key]) === String(b[key]);
      const start = times.findIndex((t) => t > last);
      let until = start < 0 ? times.length : start;
      while (until < times.length && same(was[until], was[start])) until++;
      times.forEach((t, i) => {
        if ((t >= from && i < until) || same(was[i], now[i])) return;
        assert.fail(`run ${run}: ${kind} ${target.type} ${target.id} changed ${key} at ${t}: ${was[i][key]} to ${now[i][key]}\n${brief(plan)}\n${brief(next)}`);
      });
    }
    assert.equal(new Set(next.map((ev) => ev.id)).size, next.length, 'ids stay unique');
  }
  assert.ok(edits > 1000);
});
