// Pure JS Standard MIDI File (SMF Format 0/1) exporter for Kohada LX shows

import { createDefaultMidiMap } from './kohadaMidi';

function writeVarLen(value) {
  let v = Math.max(0, Math.round(value));
  let bytes = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return bytes;
}

function writeUint32(val) {
  return [(val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff];
}

function writeUint16(val) {
  return [(val >>> 8) & 0xff, val & 0xff];
}

function strBytes(str) {
  return Array.from(new TextEncoder().encode(str || ''));
}

/**
 * Generates a Standard MIDI File (.mid) as an array of byte values (0..255).
 * Includes Tempo, Section Markers, automatic Page Switches, and all Kohada LX events.
 */
export function buildMidiFileBytes(show, midiMapInput) {
  const m = { ...createDefaultMidiMap(), ...(midiMapInput || {}) };
  const ppq = 480;
  const bpm = Math.max(40, Math.min(300, show.bpm || 128));
  const secToTick = (sec) => Math.max(0, Math.round((sec * bpm * ppq) / 60));
  const ch = m.channel & 0x0f;

  // Collect all MIDI events as { tick, bytes }
  const events = [];

  // Track name
  const nameBytes = strBytes(show.title || 'Kohada Show');
  events.push({ tick: 0, order: 0, bytes: [0xff, 0x03, ...writeVarLen(nameBytes.length), ...nameBytes] });

  // Tempo meta event (microseconds per quarter note)
  const mpqn = Math.round(60000000 / bpm);
  events.push({
    tick: 0,
    order: 1,
    bytes: [0xff, 0x51, 0x03, (mpqn >> 16) & 0xff, (mpqn >> 8) & 0xff, mpqn & 0xff],
  });

  // Section markers
  for (const sec of show.sections || []) {
    const label = strBytes(sec.name || 'Section');
    events.push({
      tick: secToTick(sec.start || 0),
      order: 2,
      bytes: [0xff, 0x06, ...writeVarLen(label.length), ...label],
    });
  }

  // Sort show events chronologically and inject automatic page switches
  const sorted = [...(show.events || [])].sort((a, b) => a.time - b.time);
  let currentPage = 0;

  const pushPulse = (tick, note, durTicks = 30) => {
    const n = note & 0x7f;
    events.push({ tick, order: 10, bytes: [0x90 | ch, n, 127] });
    events.push({ tick: tick + durTicks, order: 11, bytes: [0x80 | ch, n, 0] });
  };

  const ensurePageTicks = (tick, targetPage) => {
    const t = Math.max(0, Math.min(3, targetPage | 0));
    if (t === currentPage) return;
    const diff = t - currentPage;
    const note = diff > 0 ? m.pageNext : m.pagePrev;
    const steps = Math.abs(diff);
    for (let i = 0; i < steps; i++) {
      const swTick = Math.max(0, tick - (steps - i) * 20);
      pushPulse(swTick, note, 10);
    }
    currentPage = t;
  };

  for (const evt of sorted) {
    const tick = secToTick(evt.time || 0);
    switch (evt.type) {
      case 'cue': {
        ensurePageTicks(tick, evt.page ?? 0);
        pushPulse(tick, m.tiles[evt.slot ?? 0], 30);
        break;
      }
      case 'hit': {
        ensurePageTicks(tick, evt.page ?? 0);
        const dur = Math.max(40, secToTick(evt.duration || 0.5));
        pushPulse(tick, m.hits[evt.hitIndex ?? 0], dur);
        break;
      }
      case 'accent': {
        const idx = evt.accentIndex ?? 0;
        const dur = idx === 2 ? Math.max(40, secToTick(evt.duration || 0.5)) : 30;
        pushPulse(tick, m.accents[idx], dur);
        break;
      }
      case 'color': {
        pushPulse(tick, m.colors[evt.colorIndex ?? 11], 30);
        break;
      }
      case 'fade': {
        pushPulse(tick, m.fades[evt.fadeIndex ?? 3], 30);
        break;
      }
      case 'speed': {
        pushPulse(tick, m.speeds[evt.speedIndex ?? 1], 30);
        break;
      }
      case 'mute': {
        pushPulse(tick, m.mutes[evt.muteIndex ?? 0], 30);
        break;
      }
      case 'master': {
        const val = Math.round(((evt.masterValue ?? 100) / 100) * 127) & 0x7f;
        events.push({ tick, order: 10, bytes: [0xb0 | ch, m.masterCC & 0x7f, val] });
        break;
      }
      case 'release': {
        pushPulse(tick, m.releaseAll, 30);
        break;
      }
      default:
        break;
    }
  }

  events.sort((a, b) => a.tick - b.tick || a.order - b.order);

  // Encode track data
  const trackData = [];
  let lastTick = 0;
  for (const e of events) {
    const delta = Math.max(0, e.tick - lastTick);
    lastTick = e.tick;
    trackData.push(...writeVarLen(delta), ...e.bytes);
  }
  // End of Track meta event
  trackData.push(0x00, 0xff, 0x2f, 0x00);

  // Header chunk (MThd) + Track chunk (MTrk)
  const header = [
    0x4d, 0x54, 0x68, 0x64, // MThd
    ...writeUint32(6),
    ...writeUint16(0), // Format 0 (single merged track)
    ...writeUint16(1), // 1 track
    ...writeUint16(ppq),
  ];

  const track = [
    0x4d, 0x54, 0x72, 0x6b, // MTrk
    ...writeUint32(trackData.length),
    ...trackData,
  ];

  return [...header, ...track];
}
