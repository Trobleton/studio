import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';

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

const { computePlaybackStateAt } = await import('../src/lib/playbackState.ts');
const { KohadaMidiEngine, createDefaultMidiMap } = await import('../src/lib/kohadaMidi.ts');
hooks.deregister();

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function createFakeOutput() {
  const sent = [];
  return {
    sent,
    output: {
      send(bytes) {
        sent.push(Array.from(bytes));
      },
    },
    /** Returns only NoteOn (0x90) and CC (0xB0) messages in send order for clear assertions. */
    actions() {
      return sent
        .filter(([status]) => (status & 0xf0) === 0x90 || (status & 0xf0) === 0xb0)
        .map(([status, d1, d2]) =>
          (status & 0xf0) === 0xb0 ? `CC${d1}=${d2}` : `N${d1}`
        );
    },
  };
}

test('computePlaybackStateAt returns clean defaults before any events', () => {
  const state = computePlaybackStateAt([], 10);
  assert.deepEqual(state, {
    cue: null,
    colorIndex: 11,
    speedIndex: 1,
    fadeIndex: 3,
    masterValue: 100,
    mutes: [false, false, false, false],
    white: false,
    blackout: false,
  });
});

test('computePlaybackStateAt tracks persistent settings, toggles, releases, and ignores ended momentary events', () => {
  const events = [
    { id: 'c1', type: 'cue', time: 1, page: 1, slot: 4, label: 'Verse' },
    { id: 'col1', type: 'color', time: 2, colorIndex: 0 }, // Red ON
    { id: 'col2', type: 'color', time: 3, colorIndex: 0 }, // Red toggled OFF
    { id: 'col3', type: 'color', time: 4, colorIndex: 4 }, // Cyan ON
    { id: 'm1', type: 'mute', time: 5, muteIndex: 0 }, // Grp 1 muted
    { id: 'm2', type: 'mute', time: 6, muteIndex: 2 }, // Grp 3 muted
    { id: 'm3', type: 'mute', time: 7, muteIndex: 0 }, // Grp 1 unmuted
    { id: 'mst', type: 'master', time: 8, masterValue: 65 },
    { id: 'spd', type: 'speed', time: 9, speedIndex: 2 }, // 2.0x
    { id: 'fad', type: 'fade', time: 10, fadeIndex: 1 }, // FAST
    { id: 'hit', type: 'hit', time: 11, page: 1, hitIndex: 2, duration: 0.5 }, // momentary
    { id: 'str', type: 'accent', time: 12, accentIndex: 2, duration: 1.0 }, // momentary strobe
    { id: 'wht', type: 'accent', time: 14, accentIndex: 0 }, // WHITE ON
    { id: 'blk', type: 'accent', time: 15, accentIndex: 1 }, // BLACKOUT ON (clears WHITE)
    { id: 'rel', type: 'release', time: 20 }, // clears overrides, keeps cue & master
    { id: 'c2', type: 'cue', time: 25, page: 2, slot: 10, label: 'Chorus' },
  ];

  // Mid-song at t=16: before release, after blackout
  const at16 = computePlaybackStateAt(events, 16);
  assert.deepEqual(at16, {
    cue: { page: 1, slot: 4, label: 'Verse' },
    colorIndex: 4,
    speedIndex: 2,
    fadeIndex: 1,
    masterValue: 65,
    mutes: [false, false, true, false],
    white: false,
    blackout: true,
  });

  // After release at t=21: overrides cleared, cue & master preserved
  const at21 = computePlaybackStateAt(events, 21);
  assert.deepEqual(at21, {
    cue: { page: 1, slot: 4, label: 'Verse' },
    colorIndex: 11,
    speedIndex: 1,
    fadeIndex: 3,
    masterValue: 65,
    mutes: [false, false, false, false],
    white: false,
    blackout: false,
  });

  // At t=26: new cue active
  const at26 = computePlaybackStateAt(events, 26);
  assert.deepEqual(at26.cue, { page: 2, slot: 10, label: 'Chorus' });
});

test('computePlaybackStateAt clears white/blackout when a subsequent cue fires and honors co-timed priority', () => {
  const events = [
    { id: 'a1', type: 'accent', time: 10, accentIndex: 1 }, // blackout at t=10
    { id: 'c1', type: 'cue', time: 10, page: 0, slot: 2 }, // cue at t=10 (priority 10 < accent 12 -> blackout wins)
    { id: 'c2', type: 'cue', time: 15, page: 0, slot: 3 }, // cue at t=15 clears blackout
  ];

  const at10 = computePlaybackStateAt(events, 10);
  assert.equal(at10.blackout, true);
  assert.equal(at10.cue?.slot, 2);

  const at15 = computePlaybackStateAt(events, 15);
  assert.equal(at15.blackout, false);
  assert.equal(at15.cue?.slot, 3);
});

test('KohadaMidiEngine.restorePlaybackState sends Release All first, steps pages one at a time, then cue, then accents', async () => {
  const engine = new KohadaMidiEngine();
  const fake = createFakeOutput();
  engine.output = fake.output;
  const m = createDefaultMidiMap();

  const state = {
    cue: { page: 2, slot: 5, label: 'Drop' },
    colorIndex: 0, // Red (N60)
    speedIndex: 2, // 2.0x (N78)
    fadeIndex: 2,  // SLOW (N74)
    masterValue: 50, // CC7 = 64
    mutes: [true, false, true, false], // N52, N54
    white: false,
    blackout: true, // N49
  };

  const delayMs = engine.restorePlaybackState(state, { stepDelayMs: 10 });
  await wait(delayMs + 40);

  const actions = fake.actions();
  // 1. Release All must be first
  assert.equal(actions[0], `N${m.releaseAll}`);
  // 2. Persistent settings follow Release All
  assert.ok(actions.includes(`CC${m.masterCC}=64`));
  assert.ok(actions.includes(`N${m.speeds[2]}`));
  assert.ok(actions.includes(`N${m.colors[0]}`));
  assert.ok(actions.includes(`N${m.mutes[0]}`));
  assert.ok(actions.includes(`N${m.mutes[2]}`));
  // 3. Page steps happen one at a time (0 -> 1 -> 2 = two pageNext pulses) before the cue tile
  const pageSteps = actions.filter((a) => a === `N${m.pageNext}`);
  assert.equal(pageSteps.length, 2);
  assert.equal(engine.currentPage, 2);

  const lastPageStepIdx = actions.lastIndexOf(`N${m.pageNext}`);
  const cueIdx = actions.indexOf(`N${m.tiles[5]}`);
  const blackoutIdx = actions.indexOf(`N${m.accents[1]}`);
  const restoreFadeIdx = actions.indexOf(`N${m.fades[2]}`);

  assert.ok(cueIdx > lastPageStepIdx, 'cue tile must fire after page stepping completes');
  assert.ok(blackoutIdx > cueIdx, 'blackout must fire after cue tile so cue does not clear it');
  assert.ok(restoreFadeIdx > cueIdx, 'modal fade must be restored after cue snaps in');
});

test('KohadaMidiEngine.pauseLights stops holds and sends Release All then Blackout idempotently', async () => {
  const engine = new KohadaMidiEngine();
  const fake = createFakeOutput();
  engine.output = fake.output;
  const m = createDefaultMidiMap();

  // Simulate an active held hit note
  engine.activeHolds.add(m.hits[0]);
  engine.pauseLights(10);
  await wait(50);

  // Should have sent NoteOff for the active hold
  assert.ok(
    fake.sent.some(([status, note]) => (status & 0xf0) === 0x80 && note === m.hits[0]),
    'active hold should receive NoteOff on pause'
  );

  // Sequence: Release All (N42) then Blackout (N49)
  assert.deepEqual(fake.actions(), [`N${m.releaseAll}`, `N${m.accents[1]}`]);

  // Calling pauseLights a second time sends Release All then Blackout again (never flips blackout off)
  fake.sent.length = 0;
  engine.pauseLights(10);
  await wait(50);
  assert.deepEqual(fake.actions(), [`N${m.releaseAll}`, `N${m.accents[1]}`]);
});

test('resuming immediately after pause cancels pending pause blackout and restores cleanly', async () => {
  const engine = new KohadaMidiEngine();
  const fake = createFakeOutput();
  engine.output = fake.output;
  const m = createDefaultMidiMap();

  // Pause with a 40ms delay, then immediately resume at t=0 before blackout fires
  engine.pauseLights(40);
  const delayMs = engine.restorePlaybackState(computePlaybackStateAt([], 0), { stepDelayMs: 10 });
  await wait(delayMs + 60);

  const actions = fake.actions();
  // Blackout from the cancelled pause must never have fired
  assert.equal(actions.includes(`N${m.accents[1]}`), false);
  // Restore sent Release All and Master 100% (CC7=127)
  assert.ok(actions.includes(`N${m.releaseAll}`));
  assert.ok(actions.includes(`CC${m.masterCC}=127`));
});
