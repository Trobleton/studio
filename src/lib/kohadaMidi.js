// Kohada LX MIDI Protocol & Web MIDI Engine
// Matches MidiOperatorInput.cs & CuePanelController.cs in Kohada LX

export const COLOR_CHIPS = [
  { index: 0, name: 'Red', hex: '#ff0501' },
  { index: 1, name: 'Orange', hex: '#ff7a1a' },
  { index: 2, name: 'Amber', hex: '#ffb020' },
  { index: 3, name: 'Green', hex: '#21c05a' },
  { index: 4, name: 'Cyan', hex: '#1fc7d8' },
  { index: 5, name: 'Blue', hex: '#2f6bff' },
  { index: 6, name: 'Magenta', hex: '#e0169b' },
  { index: 7, name: 'Purple', hex: '#7a1fe0' },
  { index: 8, name: 'Warm White', hex: '#ffc78c' },
  { index: 9, name: 'Cool White', hex: '#e6f0ff' },
  { index: 10, name: 'Pink', hex: '#ff6fb5' },
  { index: 11, name: 'Color OFF', hex: '#64748b' },
];

export const ACCENTS = [
  { index: 0, id: 'white', name: 'WHITE (House)', mode: 'toggle', color: '#f8fafc' },
  { index: 1, id: 'blackout', name: 'BLACKOUT', mode: 'toggle', color: '#1e293b' },
  { index: 2, id: 'strobe', name: 'STROBE (Hold)', mode: 'hold', color: '#38bdf8' },
];

export const FADE_PRESETS = [
  { index: 0, name: 'SNAP (0 bt)' },
  { index: 1, name: 'FAST (0.5 bt)' },
  { index: 2, name: 'SLOW (8 bt)' },
  { index: 3, name: 'CUE DEFAULT' },
];

export const SPEED_PRESETS = [
  { index: 0, name: '0.5x' },
  { index: 1, name: '1.0x' },
  { index: 2, name: '2.0x' },
];

export const GROUP_MUTES = [
  { index: 0, name: 'Mute Grp 1' },
  { index: 1, name: 'Mute Grp 2' },
  { index: 2, name: 'Mute Grp 3' },
  { index: 3, name: 'Mute Grp 4' },
];

export const ROW_META = [
  { row: 0, name: 'AMBIENT', color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.16)', border: 'rgba(56, 189, 248, 0.45)' },
  { row: 1, name: 'BUILD', color: '#f59e0b', bg: 'rgba(245, 158, 11, 0.16)', border: 'rgba(245, 158, 11, 0.45)' },
  { row: 2, name: 'DROP', color: '#f43f5e', bg: 'rgba(244, 63, 94, 0.18)', border: 'rgba(244, 63, 94, 0.5)' },
  { row: 3, name: 'GROOVE', color: '#a855f7', bg: 'rgba(168, 85, 247, 0.16)', border: 'rgba(168, 85, 247, 0.45)' },
];

/**
 * Default MIDI map (Channel 1 = 0).
 * Every control matches a learnable target in Kohada LX's MidiOperatorInput.cs.
 */
export function createDefaultMidiMap() {
  const map = {
    channel: 0, // 0-indexed (Channel 1)
    tiles: Array.from({ length: 32 }, (_, i) => i), // Notes 0..31
    hits: Array.from({ length: 8 }, (_, i) => 32 + i), // Notes 32..39 (holdable)
    go: 40,
    direct: 41,
    releaseAll: 42,
    pagePrev: 43,
    pageNext: 44,
    tap: 45,
    sync: 46,
    clearQueue: 47,
    accents: [48, 49, 50], // WHITE, BLACKOUT, STROBE (holdable)
    mutes: [52, 53, 54, 55],
    colors: Array.from({ length: 12 }, (_, i) => 60 + i), // 60..70 colors, 71 OFF
    fades: [72, 73, 74, 75],
    speeds: [76, 77, 78],
    masterCC: 7, // CC 7 = Grand Master (0..127)
  };
  return map;
}

export function formatMidiNote(note, channel = 0) {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const oct = Math.floor(note / 12) - 1;
  const ch = channel === 0 ? '' : ` CH${channel + 1}`;
  return `N${note} (${names[note % 12]}${oct})${ch}`;
}

export class KohadaMidiEngine {
  constructor() {
    this.access = null;
    this.output = null;
    this.selectedPortId = null;
    this.midiMap = createDefaultMidiMap();
    this.currentPage = 0; // Tracked 0..3 for automatic page switching
    this.listeners = new Set();
    this.logListeners = new Set();
    this.activeHolds = new Set();
  }

  async init() {
    if (!navigator.requestMIDIAccess) {
      throw new Error('Web MIDI API is not available in this environment.');
    }
    this.access = await navigator.requestMIDIAccess({ sysex: false });
    this.access.onstatechange = () => this._notifyPorts();
    this._notifyPorts();
    return this.getOutputs();
  }

  getOutputs() {
    if (!this.access) return [];
    const list = [];
    for (const out of this.access.outputs.values()) {
      list.push({
        id: out.id,
        name: out.name || 'Unnamed MIDI Output',
        manufacturer: out.manufacturer || '',
        state: out.state,
        isLoopMidi: /loopmidi|kohada|vrchat|virtual/i.test(out.name || ''),
      });
    }
    return list;
  }

  selectOutput(portId) {
    this.selectedPortId = portId;
    if (!this.access) {
      this.output = null;
      return false;
    }
    this.output = this.access.outputs.get(portId) || null;
    this._notifyPorts();
    return !!this.output;
  }

  autoSelectBestOutput(preferredName) {
    const outputs = this.getOutputs();
    if (!outputs.length) return null;
    if (preferredName) {
      const exact = outputs.find((o) => o.name === preferredName);
      if (exact) {
        this.selectOutput(exact.id);
        return exact;
      }
    }
    const loop = outputs.find((o) => o.isLoopMidi);
    const chosen = loop || outputs[0];
    this.selectOutput(chosen.id);
    return chosen;
  }

  onPortsChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onLog(fn) {
    this.logListeners.add(fn);
    return () => this.logListeners.delete(fn);
  }

  _notifyPorts() {
    const outputs = this.getOutputs();
    for (const fn of this.listeners) fn(outputs, this.selectedPortId);
  }

  _emitLog(entry) {
    for (const fn of this.logListeners) fn(entry);
  }

  setMidiMap(newMap) {
    this.midiMap = { ...createDefaultMidiMap(), ...newMap };
  }

  setTrackedPage(pageIndex) {
    this.currentPage = Math.max(0, Math.min(3, pageIndex));
  }

  sendNoteOn(note, velocity = 127, label = '') {
    const ch = this.midiMap.channel & 0x0f;
    const status = 0x90 | ch;
    const n = Math.max(0, Math.min(127, note | 0));
    const v = Math.max(1, Math.min(127, velocity | 0));
    if (this.output) {
      this.output.send([status, n, v]);
    }
    this._emitLog({
      ts: Date.now(),
      type: 'NOTE ON',
      detail: `N${n} v${v}`,
      label,
      sent: !!this.output,
    });
  }

  sendNoteOff(note, label = '') {
    const ch = this.midiMap.channel & 0x0f;
    const status = 0x80 | ch;
    const n = Math.max(0, Math.min(127, note | 0));
    if (this.output) {
      this.output.send([status, n, 0]);
    }
    this._emitLog({
      ts: Date.now(),
      type: 'NOTE OFF',
      detail: `N${n}`,
      label,
      sent: !!this.output,
    });
  }

  sendNotePulse(note, label = '', durationMs = 45) {
    this.sendNoteOn(note, 127, label);
    setTimeout(() => {
      this.sendNoteOff(note, label);
    }, durationMs);
  }

  sendCC(cc, value, label = '') {
    const ch = this.midiMap.channel & 0x0f;
    const status = 0xb0 | ch;
    const c = Math.max(0, Math.min(127, cc | 0));
    const v = Math.max(0, Math.min(127, Math.round(value)));
    if (this.output) {
      this.output.send([status, c, v]);
    }
    this._emitLog({
      ts: Date.now(),
      type: 'CC',
      detail: `CC${c} = ${v}`,
      label,
      sent: !!this.output,
    });
  }

  ensurePage(targetPage) {
    const target = Math.max(0, Math.min(3, targetPage | 0));
    let diff = target - this.currentPage;
    if (diff === 0) return 0;

    let delay = 0;
    const stepNote = diff > 0 ? this.midiMap.pageNext : this.midiMap.pagePrev;
    const steps = Math.abs(diff);
    for (let i = 0; i < steps; i++) {
      setTimeout(() => {
        this.sendNotePulse(stepNote, diff > 0 ? 'PAGE NEXT' : 'PAGE PREV', 20);
      }, delay);
      delay += 30;
    }
    this.currentPage = target;
    return delay;
  }

  /**
   * Fires a timeline event live to Kohada LX.
   */
  triggerEvent(evt, options = { sendGoAfterTile: false }) {
    const m = this.midiMap;
    switch (evt.type) {
      case 'cue': {
        const pageDelay = this.ensurePage(evt.page ?? 0);
        const note = m.tiles[evt.slot ?? 0];
        const fire = () => {
          this.sendNotePulse(note, `CUE: ${evt.label || `Slot ${evt.slot}`}`);
          if (options.sendGoAfterTile) {
            setTimeout(() => this.sendNotePulse(m.go, 'GO'), 35);
          }
        };
        if (pageDelay > 0) setTimeout(fire, pageDelay);
        else fire();
        break;
      }
      case 'hit': {
        const pageDelay = this.ensurePage(evt.page ?? 0);
        const note = m.hits[evt.hitIndex ?? 0];
        const holdMs = Math.max(80, Math.round((evt.duration || 0.5) * 1000));
        const fire = () => {
          this.activeHolds.add(note);
          this.sendNoteOn(note, 127, `HIT ON: ${evt.label || `HIT ${evt.hitIndex + 1}`}`);
          setTimeout(() => {
            this.activeHolds.delete(note);
            this.sendNoteOff(note, `HIT OFF: ${evt.label || `HIT ${evt.hitIndex + 1}`}`);
          }, holdMs);
        };
        if (pageDelay > 0) setTimeout(fire, pageDelay);
        else fire();
        break;
      }
      case 'accent': {
        const idx = evt.accentIndex ?? 0;
        const note = m.accents[idx];
        if (idx === 2) {
          // STROBE is holdable
          const holdMs = Math.max(80, Math.round((evt.duration || 0.5) * 1000));
          this.activeHolds.add(note);
          this.sendNoteOn(note, 127, 'STROBE ON');
          setTimeout(() => {
            this.activeHolds.delete(note);
            this.sendNoteOff(note, 'STROBE OFF');
          }, holdMs);
        } else {
          this.sendNotePulse(note, idx === 0 ? 'WHITE' : 'BLACKOUT');
        }
        break;
      }
      case 'color': {
        const idx = evt.colorIndex ?? 11;
        this.sendNotePulse(m.colors[idx], `COLOR: ${COLOR_CHIPS[idx]?.name || idx}`);
        break;
      }
      case 'fade': {
        const idx = evt.fadeIndex ?? 3;
        this.sendNotePulse(m.fades[idx], `FADE: ${FADE_PRESETS[idx]?.name || idx}`);
        break;
      }
      case 'speed': {
        const idx = evt.speedIndex ?? 1;
        this.sendNotePulse(m.speeds[idx], `SPEED: ${SPEED_PRESETS[idx]?.name || idx}`);
        break;
      }
      case 'mute': {
        const idx = evt.muteIndex ?? 0;
        this.sendNotePulse(m.mutes[idx], `MUTE GRP ${idx + 1}`);
        break;
      }
      case 'master': {
        const val = Math.round(((evt.masterValue ?? 100) / 100) * 127);
        this.sendCC(m.masterCC, val, `MASTER ${evt.masterValue ?? 100}%`);
        break;
      }
      case 'release': {
        this.sendNotePulse(m.releaseAll, 'RELEASE ALL');
        break;
      }
      default:
        break;
    }
  }

  releaseAllHolds() {
    for (const note of this.activeHolds) {
      this.sendNoteOff(note, 'STOP HOLD');
    }
    this.activeHolds.clear();
  }
}

export const midiEngine = new KohadaMidiEngine();
