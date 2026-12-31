// Kohada LX MIDI Protocol & Web MIDI Engine
// Matches MidiOperatorInput.cs & CuePanelController.cs in Kohada LX

import type { MidiLogEntry, MidiMap, MidiOutputInfo, TimelineEvent } from '../types/kohada';
import type { PlaybackState } from './playbackState';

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
export function createDefaultMidiMap(): MidiMap {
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

export function formatMidiNote(note: number, channel = 0): string {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const oct = Math.floor(note / 12) - 1;
  const ch = channel === 0 ? '' : ` CH${channel + 1}`;
  return `N${note} (${names[note % 12]}${oct})${ch}`;
}

export type PortsChangeListener = (outputs: MidiOutputInfo[], selectedPortId: string | null) => void;
export type LogListener = (entry: MidiLogEntry) => void;

export interface TriggerEventOptions {
  sendGoAfterTile?: boolean;
  desiredFadeIndex?: number | null;
}

export interface RestoreStateOptions {
  sendGoAfterTile?: boolean;
  stepDelayMs?: number;
  /** Runs once the last restore message is out. Not called when the restore is cancelled. */
  onDone?: () => void;
}

export class KohadaMidiEngine {
  access: MIDIAccess | null;
  output: MIDIOutput | null;
  selectedPortId: string | null;
  midiMap: MidiMap;
  currentPage: number;
  maxPage: number;
  activeFadeIndex: number;
  listeners: Set<PortsChangeListener>;
  logListeners: Set<LogListener>;
  activeHolds: Set<number>;
  bpmTimers: Array<ReturnType<typeof setTimeout>>;
  scheduledTimers: Array<ReturnType<typeof setTimeout>>;
  holdTimers: Map<number, ReturnType<typeof setTimeout>>;
  lastTapAt: number;
  /** Silence needed before a new TAP burst: Kohada LX keeps averaging taps less than 2s apart. */
  tapResetMs: number;

  constructor() {
    this.access = null;
    this.output = null;
    this.selectedPortId = null;
    this.midiMap = createDefaultMidiMap();
    this.currentPage = 0; // Tracked 0..maxPage for automatic page switching
    this.maxPage = 7; // Dynamically updated when a KohadaShow .asset loads
    this.activeFadeIndex = 3; // Tracked 0=SNAP, 1=FAST, 2=SLOW, 3=CUE DEFAULT
    this.listeners = new Set();
    this.logListeners = new Set();
    this.activeHolds = new Set();
    this.bpmTimers = [];
    this.scheduledTimers = [];
    this.holdTimers = new Map();
    this.lastTapAt = 0;
    this.tapResetMs = 2050;
  }

  async init(): Promise<MidiOutputInfo[]> {
    if (!navigator.requestMIDIAccess) {
      throw new Error('Web MIDI API is not available in this environment.');
    }
    this.access = await navigator.requestMIDIAccess({ sysex: false });
    this.access.onstatechange = () => this._notifyPorts();
    this._notifyPorts();
    return this.getOutputs();
  }

  getOutputs(): MidiOutputInfo[] {
    if (!this.access) return [];
    const list: MidiOutputInfo[] = [];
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

  selectOutput(portId: string | null): boolean {
    this.selectedPortId = portId;
    if (!this.access || !portId) {
      this.output = null;
      return false;
    }
    this.output = this.access.outputs.get(portId) || null;
    this._notifyPorts();
    return !!this.output;
  }

  autoSelectBestOutput(preferredName?: string | null): MidiOutputInfo | null {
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

  onPortsChange(fn: PortsChangeListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  onLog(fn: LogListener): () => void {
    this.logListeners.add(fn);
    return () => this.logListeners.delete(fn);
  }

  _notifyPorts(): void {
    const outputs = this.getOutputs();
    for (const fn of this.listeners) fn(outputs, this.selectedPortId);
  }

  _emitLog(entry: MidiLogEntry): void {
    for (const fn of this.logListeners) fn(entry);
  }

  setMidiMap(newMap?: Partial<MidiMap>): void {
    this.midiMap = { ...createDefaultMidiMap(), ...(newMap || {}) };
  }

  setPageCount(count: number): void {
    const n = Number(count) || 4;
    this.maxPage = Math.max(3, n - 1);
    this.currentPage = Math.max(0, Math.min(this.maxPage, this.currentPage));
  }

  setTrackedPage(pageIndex: number): void {
    this.currentPage = Math.max(0, Math.min(this.maxPage, pageIndex));
  }

  /**
   * Ensures Kohada LX's modal Fade Override matches targetFadeIndex (0=SNAP, 1=FAST, 2=SLOW, 3=CUE DEFAULT).
   * Returns a small delay (25ms) if a MIDI fade pulse was just sent so a subsequent cue can wait for it,
   * or 0ms if Kohada LX is already in the desired fade mode.
   */
  ensureFade(targetFadeIndex: number | null | undefined): number {
    const target =
      typeof targetFadeIndex === 'number' && Number.isInteger(targetFadeIndex)
        ? Math.max(0, Math.min(3, targetFadeIndex))
        : 3;
    if (target === this.activeFadeIndex) return 0;
    this.activeFadeIndex = target;
    this.sendNotePulse(
      this.midiMap.fades[target],
      `AUTO FADE: ${FADE_PRESETS[target]?.name || target}`,
      25
    );
    return 25;
  }

  sendNoteOn(note: number, velocity = 127, label = ''): void {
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

  sendNoteOff(note: number, label = ''): void {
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

  sendNotePulse(note: number, label = '', durationMs = 45): void {
    this.sendNoteOn(note, 127, label);
    setTimeout(() => {
      this.sendNoteOff(note, label);
    }, durationMs);
  }

  sendCC(cc: number, value: number, label = ''): void {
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

  _schedule(fn: () => void, delayMs: number): void {
    if (delayMs <= 0) {
      fn();
      return;
    }
    const id = setTimeout(() => {
      const idx = this.scheduledTimers.indexOf(id);
      if (idx >= 0) this.scheduledTimers.splice(idx, 1);
      fn();
    }, delayMs);
    this.scheduledTimers.push(id);
  }

  cancelScheduledState(): void {
    for (const id of this.scheduledTimers) {
      clearTimeout(id);
    }
    this.scheduledTimers = [];
  }

  ensurePage(targetPage: number): number {
    const target = Math.max(0, Math.min(this.maxPage, targetPage | 0));
    const diff = target - this.currentPage;
    if (diff === 0) return 0;

    let delay = 0;
    const dir = diff > 0 ? 1 : -1;
    const stepNote = dir > 0 ? this.midiMap.pageNext : this.midiMap.pagePrev;
    const steps = Math.abs(diff);
    for (let i = 0; i < steps; i++) {
      this._schedule(() => {
        this.currentPage = Math.max(0, Math.min(this.maxPage, this.currentPage + dir));
        this.sendNotePulse(stepNote, dir > 0 ? 'PAGE NEXT' : 'PAGE PREV', 20);
      }, delay);
      delay += 30;
    }
    return delay;
  }

  clearBpmTimers(): void {
    for (const id of this.bpmTimers) {
      clearTimeout(id);
    }
    this.bpmTimers = [];
  }

  /** Holds a pad down (NoteOn now, NoteOff after holdMs); releaseAllHolds ends it early. */
  _hold(note: number, holdMs: number, onLabel: string, offLabel: string): void {
    clearTimeout(this.holdTimers.get(note));
    this.activeHolds.add(note);
    this.sendNoteOn(note, 127, onLabel);
    this.holdTimers.set(
      note,
      setTimeout(() => {
        this.holdTimers.delete(note);
        this.activeHolds.delete(note);
        this.sendNoteOff(note, offLabel);
      }, holdMs)
    );
  }

  /**
   * Syncs Kohada LX's BPM by sending a precise burst of TAP MIDI pulses (K_TAP).
   * ShowSyncCoordinator.TapTempo() clamps BPM to [40, 300] (0.1 BPM precision),
   * resets its accumulator after >= 2.0s of silence, and locks BPM after >= 2 intervals (3+ taps).
   * Sending 4 taps (3 intervals) gives a clean, jitter-averaged lock.
   */
  sendBpmTapBurst(bpm: number, tapCount = 4, label = ''): void {
    const safeBpm = Math.max(40, Math.min(300, Math.round((Number(bpm) || 128) * 10) / 10));
    const count = Math.max(3, Math.min(8, Math.round(Number(tapCount) || 4)));
    const intervalMs = 60000 / safeBpm;
    const tapNote = this.midiMap.tap;
    const baseLabel = label || `BPM ${safeBpm}`;

    this.clearBpmTimers();
    const startDelayMs = Math.max(0, this.lastTapAt + this.tapResetMs - Date.now());
    for (let i = 0; i < count; i++) {
      const delayMs = startDelayMs + Math.round(i * intervalMs);
      const fire = () => {
        this.lastTapAt = Date.now();
        this.sendNotePulse(tapNote, `${baseLabel} (tap ${i + 1}/${count})`, 25);
      };
      if (delayMs === 0) {
        fire();
      } else {
        const timerId = setTimeout(fire, delayMs);
        this.bpmTimers.push(timerId);
      }
    }
  }

  /**
   * Fires a timeline event live to Kohada LX.
   */
  triggerEvent(
    evt: Partial<TimelineEvent> & { type: TimelineEvent['type'] },
    options: TriggerEventOptions = { sendGoAfterTile: false }
  ): void {
    const m = this.midiMap;
    switch (evt.type) {
      case 'cue': {
        const pageDelay = this.ensurePage(evt.page ?? 0);
        const desiredFade =
          typeof options?.desiredFadeIndex === 'number' && Number.isInteger(options.desiredFadeIndex)
            ? options.desiredFadeIndex
            : typeof evt.fadeOverride === 'number' && Number.isInteger(evt.fadeOverride)
            ? evt.fadeOverride
            : null;
        const fadeDelay = desiredFade !== null ? this.ensureFade(desiredFade) : 0;
        const totalDelay = Math.max(pageDelay, fadeDelay);
        const note = m.tiles[evt.slot ?? 0];
        const fire = () => {
          this.sendNotePulse(note, `CUE: ${evt.label || `Slot ${evt.slot}`}`);
          if (options.sendGoAfterTile) {
            this._schedule(() => this.sendNotePulse(m.go, 'GO'), 35);
          }
        };
        this._schedule(fire, totalDelay);
        break;
      }
      case 'hit': {
        const pageDelay = this.ensurePage(evt.page ?? 0);
        const hitIdx = evt.hitIndex ?? 0;
        const note = m.hits[hitIdx];
        const holdMs = Math.max(80, Math.round((evt.duration || 0.5) * 1000));
        const name = evt.label || `HIT ${hitIdx + 1}`;
        this._schedule(() => this._hold(note, holdMs, `HIT ON: ${name}`, `HIT OFF: ${name}`), pageDelay);
        break;
      }
      case 'accent': {
        const idx = evt.accentIndex ?? 0;
        const note = m.accents[idx];
        if (idx === 2) {
          // STROBE is holdable
          const holdMs = Math.max(80, Math.round((evt.duration || 0.5) * 1000));
          this._hold(note, holdMs, 'STROBE ON', 'STROBE OFF');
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
        this.activeFadeIndex = idx;
        this.sendNotePulse(m.fades[idx], `FADE: ${FADE_PRESETS[idx]?.name || idx}`);
        break;
      }
      case 'speed': {
        const idx = evt.speedIndex ?? 1;
        this.sendNotePulse(m.speeds[idx], `SPEED: ${SPEED_PRESETS[idx]?.name || idx}`);
        break;
      }
      case 'bpm': {
        this.sendBpmTapBurst(evt.bpm ?? 128, evt.taps ?? 4, evt.label || `BPM ${evt.bpm ?? 128}`);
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
        this.activeFadeIndex = 3;
        this.sendNotePulse(m.releaseAll, 'RELEASE ALL');
        break;
      }
      default:
        break;
    }
  }

  /**
   * Puts another look up mid-song, after an edit, and then WHITE (0) or BLACKOUT (1), which the look
   * would clear. The steps are chained, so they stay in order when timers run late.
   */
  sendLook(
    cue: { page: number; slot: number; label?: string },
    options: { fadeIndex: number; accentIndex: number | null; sendGoAfterTile: boolean }
  ): void {
    const m = this.midiMap;
    const { accentIndex } = options;
    const accent = () => {
      if (accentIndex !== null) this.triggerEvent({ type: 'accent', accentIndex });
    };
    const delay = Math.max(this.ensurePage(cue.page), this.ensureFade(options.fadeIndex));
    this._schedule(() => {
      this.sendNotePulse(m.tiles[cue.slot], `CUE: ${cue.label || `Slot ${cue.slot}`}`);
      this._schedule(() => {
        if (!options.sendGoAfterTile) return accent();
        this.sendNotePulse(m.go, 'GO');
        this._schedule(accent, 35);
      }, 35);
    }, delay);
  }

  /**
   * Stops live lighting output on pause/stop without risking a toggle flip:
   * sends Release All first (clearing blackout/white/mutes/color/speed/fade and holds),
   * then sends Blackout so the rig goes dark and still regardless of prior toggle state.
   */
  pauseLights(stepDelayMs = 30): number {
    const stepMs = Math.max(0, stepDelayMs);
    this.releaseAllHolds();
    this.activeFadeIndex = 3;
    this.sendNotePulse(this.midiMap.releaseAll, 'PAUSE: RELEASE ALL', 25);
    this._schedule(() => {
      this.sendNotePulse(this.midiMap.accents[1], 'PAUSE: BLACKOUT', 25);
    }, stepMs);
    return stepMs;
  }

  /**
   * Resets Kohada LX to defaults (Release All) and applies the persistent lighting state
   * in effect at a playback/seek position. Returns total delay in ms until all restore
   * messages are due. Timers run late on a busy frame, so playback waits for `onDone` instead.
   * (The TAP burst for the tempo keeps running after that; playback does not wait for it.)
   *
   * Order: Release All, tempo, master/speed/color/mutes, cue, fade mode, held HIT / STROBE,
   * then WHITE / BLACKOUT (a cue, HIT or STROBE would clear those).
   */
  restorePlaybackState(state: PlaybackState, options: RestoreStateOptions = {}): number {
    const m = this.midiMap;
    const stepMs = Math.max(0, options.stepDelayMs ?? 30);
    const sendGo = !!options.sendGoAfterTile;
    const clampPage = (page: number) => Math.max(0, Math.min(this.maxPage, page | 0));

    this.releaseAllHolds();
    this.activeFadeIndex = 3;
    this.sendNotePulse(m.releaseAll, 'RESTORE: RELEASE ALL', 25);

    const applyHoldsAndAccents = () => {
      this.ensureFade(state.fadeIndex);
      const finish = () => {
        const { hit, strobe } = state;
        if (hit) {
          const name = hit.label || `HIT ${hit.hitIndex + 1}`;
          const holdMs = Math.max(80, Math.round(hit.remainingSec * 1000));
          this._hold(m.hits[hit.hitIndex], holdMs, `RESTORE: HIT ON ${name}`, `HIT OFF: ${name}`);
        }
        if (strobe) {
          const holdMs = Math.max(80, Math.round(strobe.remainingSec * 1000));
          this._hold(m.accents[2], holdMs, 'RESTORE: STROBE ON', 'STROBE OFF');
        }
        if (state.white) {
          this.sendNotePulse(m.accents[0], 'RESTORE: WHITE', 25);
        } else if (state.blackout) {
          this.sendNotePulse(m.accents[1], 'RESTORE: BLACKOUT', 25);
        }
        options.onDone?.();
      };
      this._schedule(finish, state.hit ? this.ensurePage(state.hit.page) : 0);
    };

    const applyPersistent = () => {
      // Tempo first: cue fades and sequences run on it. Release All does not reset it.
      if (state.bpm) this.sendBpmTapBurst(state.bpm, 4, `RESTORE: BPM ${state.bpm}`);

      // Grand Master is not reset by Release All, so always restore it explicitly.
      const masterVal = Math.round(((state.masterValue ?? 100) / 100) * 127);
      this.sendCC(m.masterCC, masterVal, `RESTORE: MASTER ${state.masterValue ?? 100}%`);

      if (state.speedIndex !== 1) {
        this.sendNotePulse(
          m.speeds[state.speedIndex],
          `RESTORE: SPEED ${SPEED_PRESETS[state.speedIndex]?.name || state.speedIndex}`,
          25
        );
      }

      if (state.colorIndex !== 11) {
        this.sendNotePulse(
          m.colors[state.colorIndex],
          `RESTORE: COLOR ${COLOR_CHIPS[state.colorIndex]?.name || state.colorIndex}`,
          25
        );
      }

      for (let i = 0; i < 4; i++) {
        if (state.mutes[i]) {
          this.sendNotePulse(m.mutes[i], `RESTORE: MUTE GRP ${i + 1}`, 25);
        }
      }

      if (state.cue) {
        // Snap the restored cue in immediately; modal fade, holds and white/blackout follow it.
        const fadeDelay = this.ensureFade(0);
        const pageDelay = this.ensurePage(state.cue.page);
        const cueDelay = Math.max(fadeDelay, pageDelay);
        const cueNote = m.tiles[state.cue.slot];
        const cueLabel = state.cue.label || `Slot ${state.cue.slot}`;

        this._schedule(() => {
          this.sendNotePulse(cueNote, `RESTORE: CUE ${cueLabel}`, 25);
          if (sendGo) {
            this._schedule(() => {
              this.sendNotePulse(m.go, 'RESTORE: GO', 25);
            }, stepMs);
          }
          const postCueDelay = sendGo ? stepMs * 2 : stepMs;
          this._schedule(applyHoldsAndAccents, postCueDelay);
        }, cueDelay);
      } else {
        applyHoldsAndAccents();
      }
    };

    this._schedule(applyPersistent, stepMs);

    let totalMs = stepMs;
    let page = this.currentPage;
    if (state.cue) {
      const cuePage = clampPage(state.cue.page);
      totalMs += Math.max(25, Math.abs(cuePage - page) * 30) + (sendGo ? stepMs * 2 : stepMs);
      page = cuePage;
    }
    if (state.hit) totalMs += Math.abs(clampPage(state.hit.page) - page) * 30;
    return totalMs;
  }

  releaseAllHolds() {
    this.clearBpmTimers();
    this.cancelScheduledState();
    for (const id of this.holdTimers.values()) {
      clearTimeout(id);
    }
    this.holdTimers.clear();
    for (const note of this.activeHolds) {
      this.sendNoteOff(note, 'STOP HOLD');
    }
    this.activeHolds.clear();
  }
}

export const midiEngine = new KohadaMidiEngine();
