import { midiEngine, COLOR_CHIPS, type TriggerEventOptions } from './kohadaMidi';
import type {
  KohadaShowAsset,
  KohadaSprite,
  SetlistData,
  SetlistItem,
  SetlistLightAction,
  ShowData,
  TimelineEvent,
} from '../types/kohada';

export interface LiveStageState {
  activeCue: TimelineEvent | null;
  activeHit: TimelineEvent | null;
  activeSprite: KohadaSprite | null;
  colorTint: string | null;
  masterPct: number;
  blackout: boolean;
  whiteHouse: boolean;
  strobe: boolean;
}

export interface SetlistPlayerSnapshot {
  setlistId: string | null;
  isPlaying: boolean;
  isPaused: boolean;
  waitingForNext: boolean;
  isCrossfading: boolean;
  activeIndex: number;
  activeItemId: string | null;
  activeItem: SetlistItem | null;
  nextItem: SetlistItem | null;
  itemTime: number;
  itemDuration: number;
  lastTriggeredEvent: Partial<TimelineEvent> | null;
  liveStageState: LiveStageState | null;
}

/**
 * Helper to fire a Setlist lighting action (preset or specific Kohada Cue)
 */
export function triggerSetlistLightAction(
  action: SetlistLightAction | null | undefined,
  options: TriggerEventOptions = {}
): Partial<TimelineEvent> | null {
  if (!action || action.kind === 'none') return null;

  switch (action.kind) {
    case 'white':
      midiEngine.triggerEvent({ id: 'sl_white', time: 0, type: 'accent', accentIndex: 0 }, options);
      return { type: 'accent', accentIndex: 0, label: 'WHITE (House)' };
    case 'blackout':
      midiEngine.triggerEvent({ id: 'sl_bo', time: 0, type: 'accent', accentIndex: 1 }, options);
      return { type: 'accent', accentIndex: 1, label: 'BLACKOUT' };
    case 'strobe': {
      const dur = action.duration || 2.0;
      midiEngine.triggerEvent({ id: 'sl_strobe', time: 0, type: 'accent', accentIndex: 2, duration: dur }, options);
      return { type: 'accent', accentIndex: 2, duration: dur, label: 'STROBE' };
    }
    case 'release':
      midiEngine.triggerEvent({ id: 'sl_rel', time: 0, type: 'release' }, options);
      return { type: 'release', label: 'RELEASE ALL' };
    case 'fade_snap':
      midiEngine.triggerEvent({ id: 'sl_fs', time: 0, type: 'fade', fadeIndex: 0 }, options);
      return { type: 'fade', fadeIndex: 0, label: 'Fade: SNAP' };
    case 'fade_slow':
      midiEngine.triggerEvent({ id: 'sl_fsl', time: 0, type: 'fade', fadeIndex: 2 }, options);
      return { type: 'fade', fadeIndex: 2, label: 'Fade: SLOW' };
    case 'master': {
      const val = action.masterValue ?? 100;
      midiEngine.triggerEvent({ id: 'sl_gm', time: 0, type: 'master', masterValue: val }, options);
      return { type: 'master', masterValue: val, label: `Master ${val}%` };
    }
    case 'cue': {
      const ev: TimelineEvent = {
        id: 'sl_cue',
        time: 0,
        type: 'cue',
        page: action.page ?? 0,
        slot: action.slot ?? 0,
        label: action.label || `Cue ${(action.slot ?? 0) + 1}`,
      };
      midiEngine.triggerEvent(ev, options);
      return ev;
    }
    default:
      return null;
  }
}

export function computeLiveStageForEvents(
  events: TimelineEvent[] | null | undefined,
  currentTime: number,
  kohadaShow: KohadaShowAsset | null | undefined
): LiveStageState {
  const sorted = [...(events || [])].sort((a, b) => a.time - b.time);
  let activeCue: TimelineEvent | null = null;
  let activeHit: TimelineEvent | null = null;
  let colorTint: string | null = null;
  let masterPct = 100;
  let blackout = false;
  let whiteHouse = false;
  let strobe = false;

  for (const ev of sorted) {
    if (ev.time > currentTime + 0.02) break;
    if (ev.type === 'cue') {
      activeCue = ev;
    } else if (ev.type === 'hit') {
      if (currentTime <= ev.time + (ev.duration || 1.0)) {
        activeHit = ev;
      }
    } else if (ev.type === 'color') {
      colorTint = ev.colorIndex === 11 || ev.colorIndex == null ? null : COLOR_CHIPS[ev.colorIndex]?.hex || null;
    } else if (ev.type === 'master') {
      masterPct = ev.masterValue ?? 100;
    } else if (ev.type === 'accent') {
      if (ev.accentIndex === 0) {
        whiteHouse = !whiteHouse;
        if (whiteHouse) blackout = false;
      } else if (ev.accentIndex === 1) {
        blackout = !blackout;
        if (blackout) whiteHouse = false;
      } else if (ev.accentIndex === 2) {
        if (currentTime <= ev.time + (ev.duration || 1.0)) {
          strobe = true;
        }
      }
    } else if (ev.type === 'release') {
      colorTint = null;
      blackout = false;
      whiteHouse = false;
      strobe = false;
    }
  }

  const resolveSprite = (ev: TimelineEvent | null): KohadaSprite | null => {
    if (!ev || !kohadaShow?.pages) return null;
    const p = kohadaShow.pages[ev.page ?? 0];
    if (!p) return null;
    if (ev.type === 'hit') return p.hits?.[ev.hitIndex ?? 0]?.sprite || null;
    if (ev.type === 'cue') return p.cues?.[ev.slot ?? 0]?.sprite || null;
    return null;
  };

  return {
    activeCue,
    activeHit,
    activeSprite: resolveSprite(activeHit) || resolveSprite(activeCue),
    colorTint,
    masterPct,
    blackout,
    whiteHouse,
    strobe,
  };
}

/**
 * Dual-deck live Setlist Player with real Web Audio crossfading,
 * ambient/break loops, transition light actions, and synced Kohada LX MIDI playback.
 */
export class SetlistPlayer {
  ctx: AudioContext | null;
  masterGain: GainNode | null;
  bufferCache: Map<string, AudioBuffer>;
  setlist: SetlistData | null;
  showsById: Map<string, ShowData>;
  kohadaShow: KohadaShowAsset | null;
  sendGoAfterTile: boolean;
  volume: number;
  muted: boolean;
  isPlaying: boolean;
  isPaused: boolean;
  waitingForNext: boolean;
  isCrossfading: boolean;
  activeIndex: number;
  itemStartCtxTime: number;
  itemOffsetSec: number;
  itemElapsedSec: number;
  itemDurationSec: number;
  activeSource: AudioBufferSourceNode | null;
  activeGain: GainNode | null;
  outgoingNodes: Array<{ source: AudioBufferSourceNode; gain: GainNode }>;
  firedEventIds: Set<string>;
  transitionTriggered: boolean;
  fadeOutTriggered: boolean;
  lastTriggeredEvent: Partial<TimelineEvent> | null;
  currentStageState: LiveStageState | null;
  rafId: number | null;
  listeners: Set<(snapshot: SetlistPlayerSnapshot) => void>;
  playToken: number;

  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.bufferCache = new Map(); // filePath -> AudioBuffer

    this.setlist = null;
    this.showsById = new Map();
    this.kohadaShow = null;
    this.sendGoAfterTile = false;

    this.volume = 0.85;
    this.muted = false;

    this.isPlaying = false;
    this.isPaused = false;
    this.waitingForNext = false;
    this.isCrossfading = false;

    this.activeIndex = -1;
    this.itemStartCtxTime = 0;
    this.itemOffsetSec = 0;
    this.itemElapsedSec = 0;
    this.itemDurationSec = 0;

    this.activeSource = null;
    this.activeGain = null;
    this.outgoingNodes = []; // [{ source, gain }]
    this.firedEventIds = new Set();
    this.transitionTriggered = false;
    this.fadeOutTriggered = false;

    this.lastTriggeredEvent = null;
    this.currentStageState = null;

    this.rafId = null;
    this.listeners = new Set();
    this.playToken = 0;
  }

  onChange(fn: (snapshot: SetlistPlayerSnapshot) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  _emit(): void {
    const items = this.setlist?.items || [];
    const activeItem = this.activeIndex >= 0 ? items[this.activeIndex] || null : null;
    const nextItem =
      this.activeIndex >= 0 && this.activeIndex + 1 < items.length
        ? items[this.activeIndex + 1]
        : null;

    const snapshot: SetlistPlayerSnapshot = {
      setlistId: this.setlist?.id || null,
      isPlaying: this.isPlaying,
      isPaused: this.isPaused,
      waitingForNext: this.waitingForNext,
      isCrossfading: this.isCrossfading,
      activeIndex: this.activeIndex,
      activeItemId: activeItem?.id || null,
      activeItem,
      nextItem,
      itemTime: this.itemElapsedSec,
      itemDuration: this.itemDurationSec,
      lastTriggeredEvent: this.lastTriggeredEvent,
      liveStageState: this.currentStageState,
    };

    for (const fn of this.listeners) fn(snapshot);
  }

  _ensureContext(): AudioContext {
    const AudioCtx = window.AudioContext || window.webkitAudioContext!;
    if (!this.ctx || this.ctx.state === 'closed') {
      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : this.volume;
      this.masterGain.connect(this.ctx.destination);
    }
    return this.ctx;
  }

  setMasterVolume(vol: number, muted: boolean): void {
    this.volume = Math.max(0, Math.min(1, vol));
    this.muted = !!muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(
        this.muted ? 0 : this.volume,
        this.ctx.currentTime,
        0.02
      );
    }
  }

  updateContext({
    setlist,
    savedShows,
    kohadaShow,
    sendGoAfterTile,
  }: {
    setlist?: SetlistData | null;
    savedShows?: ShowData[];
    kohadaShow?: KohadaShowAsset | null;
    sendGoAfterTile?: boolean;
  }): void {
    if (setlist !== undefined) this.setlist = setlist;
    if (savedShows !== undefined) {
      this.showsById = new Map((savedShows || []).map((s) => [s.id, s]));
    }
    if (kohadaShow !== undefined) this.kohadaShow = kohadaShow;
    if (typeof sendGoAfterTile === 'boolean') this.sendGoAfterTile = sendGoAfterTile;
  }

  async _loadBuffer(filePath: string): Promise<AudioBuffer | null> {
    if (!filePath || !window.kohadaAPI) return null;
    if (this.bufferCache.has(filePath)) return this.bufferCache.get(filePath) || null;
    try {
      const raw = await window.kohadaAPI.readAudioFile(filePath);
      const ctx = this._ensureContext();
      const decoded = await ctx.decodeAudioData(raw.slice(0));
      this.bufferCache.set(filePath, decoded);
      return decoded;
    } catch (err) {
      console.error('SetlistPlayer failed to load audio:', filePath, err);
      return null;
    }
  }

  _getItemAudioPath(item: SetlistItem | null | undefined): string {
    if (!item) return '';
    if (item.type === 'song') {
      const show = item.showId ? this.showsById.get(item.showId) : undefined;
      return show?.audioPath || item.audioPath || '';
    }
    return item.audioPath || item.ambientAudioPath || '';
  }

  _getItemDuration(item: SetlistItem | null | undefined, decodedBuf: AudioBuffer | null): number {
    if (!item) return 10;
    if (item.type === 'song') {
      const show = item.showId ? this.showsById.get(item.showId) : undefined;
      return decodedBuf?.duration || show?.duration || item.duration || 60;
    }
    if (item.duration && item.duration > 0) return item.duration;
    if (decodedBuf?.duration) return decodedBuf.duration;
    return item.type === 'transition' ? 4 : 30;
  }

  _stopNode(node: AudioBufferSourceNode): void {
    try {
      node.onended = null;
      node.stop();
    } catch {
      // ignore already stopped
    }
  }

  _cleanupOutgoing() {
    for (const o of this.outgoingNodes) {
      this._stopNode(o.source);
      try {
        o.gain.disconnect();
      } catch {}
    }
    this.outgoingNodes = [];
  }

  stop() {
    this.playToken++;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.activeSource) {
      this._stopNode(this.activeSource);
      this.activeSource = null;
    }
    if (this.activeGain) {
      try {
        this.activeGain.disconnect();
      } catch {}
      this.activeGain = null;
    }
    this._cleanupOutgoing();
    midiEngine.releaseAllHolds();
    this.isPlaying = false;
    this.isPaused = false;
    this.waitingForNext = false;
    this.isCrossfading = false;
    this.itemOffsetSec = 0;
    this.itemElapsedSec = 0;
    this.firedEventIds.clear();
    this.transitionTriggered = false;
    this.fadeOutTriggered = false;
    this._emit();
  }

  pause() {
    if (!this.isPlaying) return;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.ctx) {
      this.itemOffsetSec =
        this.itemOffsetSec + (this.ctx.currentTime - this.itemStartCtxTime);
      this.itemElapsedSec = this.itemOffsetSec;
    }
    if (this.activeSource) {
      this._stopNode(this.activeSource);
      this.activeSource = null;
    }
    this._cleanupOutgoing();
    midiEngine.releaseAllHolds();
    this.isPlaying = false;
    this.isPaused = true;
    this.isCrossfading = false;
    this._emit();
  }

  async resume() {
    if (this.waitingForNext) {
      return this.next();
    }
    if (this.activeIndex < 0) {
      return this.playFromIndex(0, 0, 0);
    }
    return this.playFromIndex(this.activeIndex, this.itemOffsetSec, 0);
  }

  async playFromIndex(index: number, offsetSec = 0, fadeInSec = 0, crossfadeOutgoingSec = 0): Promise<void> {
    const items = this.setlist?.items || [];
    if (index < 0 || index >= items.length) {
      this.stop();
      return;
    }

    const token = ++this.playToken;
    const ctx = this._ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    // Handle outgoing deck: either crossfade it out smoothly, or stop immediately
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    if (crossfadeOutgoingSec > 0.05 && this.activeSource && this.activeGain) {
      const outSrc = this.activeSource;
      const outGain = this.activeGain;
      const now = ctx.currentTime;
      try {
        outGain.gain.cancelScheduledValues(now);
        outGain.gain.setValueAtTime(outGain.gain.value, now);
        outGain.gain.linearRampToValueAtTime(0.0001, now + crossfadeOutgoingSec);
      } catch {}
      const entry = { source: outSrc, gain: outGain };
      this.outgoingNodes.push(entry);
      setTimeout(() => {
        this._stopNode(outSrc);
        try {
          outGain.disconnect();
        } catch {}
        this.outgoingNodes = this.outgoingNodes.filter((x) => x !== entry);
      }, Math.ceil(crossfadeOutgoingSec * 1000) + 120);
      this.activeSource = null;
      this.activeGain = null;
      this.isCrossfading = true;
      setTimeout(() => {
        if (this.playToken === token) {
          this.isCrossfading = false;
          this._emit();
        }
      }, Math.ceil(crossfadeOutgoingSec * 1000));
    } else {
      if (this.activeSource) {
        this._stopNode(this.activeSource);
        this.activeSource = null;
      }
      if (this.activeGain) {
        try {
          this.activeGain.disconnect();
        } catch {}
        this.activeGain = null;
      }
      this._cleanupOutgoing();
      this.isCrossfading = false;
    }

    const item = items[index];
    const audioPath = this._getItemAudioPath(item);
    const decoded = audioPath ? await this._loadBuffer(audioPath) : null;
    if (this.playToken !== token) return; // superseded

    // Preload next item's audio in background so crossfade/cut is instant
    const nextItem = items[index + 1];
    if (nextItem) {
      const nextPath = this._getItemAudioPath(nextItem);
      if (nextPath && !this.bufferCache.has(nextPath)) {
        this._loadBuffer(nextPath);
      }
    }

    this.activeIndex = index;
    this.waitingForNext = false;
    this.isPaused = false;
    this.isPlaying = true;
    this.transitionTriggered = false;
    this.fadeOutTriggered = false;
    this.firedEventIds.clear();

    const duration = this._getItemDuration(item, decoded);
    this.itemDurationSec = duration;
    const clampedOffset = Math.max(0, Math.min(Math.max(0, duration - 0.05), offsetSec));
    this.itemOffsetSec = clampedOffset;
    this.itemElapsedSec = clampedOffset;
    this.itemStartCtxTime = ctx.currentTime;

    // Setup item audio if available
    if (decoded) {
      const src = ctx.createBufferSource();
      src.buffer = decoded;
      const shouldLoop =
        item.type !== 'song' && (item.loop || item.ambientLoop || item.holdUntilNext);
      src.loop = !!shouldLoop;

      const gain = ctx.createGain();
      const targetGain = Math.max(
        0,
        Math.min(1.5, item.gain ?? item.volume ?? item.ambientVolume ?? 1.0)
      );
      const now = ctx.currentTime;
      if (fadeInSec > 0.05) {
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(targetGain, now + fadeInSec);
      } else {
        gain.gain.setValueAtTime(targetGain, now);
      }

      src.connect(gain);
      if (this.masterGain) {
        gain.connect(this.masterGain);
      }
      const startAt = shouldLoop ? clampedOffset % decoded.duration : clampedOffset;
      src.start(0, startAt);

      this.activeSource = src;
      this.activeGain = gain;
    }

    // Lighting setup at item start
    if (item.type === 'song') {
      midiEngine.setTrackedPage(0);
      const show = item.showId ? this.showsById.get(item.showId) : undefined;
      for (const ev of show?.events || []) {
        if (ev.time < clampedOffset - 0.02) {
          this.firedEventIds.add(ev.id);
        }
      }
      this.currentStageState = computeLiveStageForEvents(
        show?.events || [],
        clampedOffset,
        this.kohadaShow
      );
    } else {
      // Break / Ambient / Transition lighting look
      if (clampedOffset < 0.1 && item.lightingAction) {
        const fired = triggerSetlistLightAction(item.lightingAction, {
          sendGoAfterTile: this.sendGoAfterTile,
        });
        if (fired) {
          this.lastTriggeredEvent = fired;
          this.currentStageState = computeLiveStageForEvents(
            [{ id: 'sl_act', type: fired.type || 'cue', ...fired, time: 0 } as TimelineEvent],
            0.01,
            this.kohadaShow
          );
        }
      }
      if (item.type === 'transition' && typeof item.masterTarget === 'number') {
        midiEngine.triggerEvent({ id: 'sl_tr_gm', time: 0, type: 'master', masterValue: item.masterTarget });
      }
    }

    this._emit();

    const tick = () => {
      if (!this.isPlaying || this.playToken !== token || !this.ctx) return;

      const elapsed =
        this.itemOffsetSec + (this.ctx.currentTime - this.itemStartCtxTime);
      this.itemElapsedSec = elapsed;

      const currItems = this.setlist?.items || [];
      const currItem = currItems[this.activeIndex];
      if (!currItem) {
        this.stop();
        return;
      }

      // Fire synced MIDI events for songs
      if (currItem.type === 'song') {
        const show = currItem.showId ? this.showsById.get(currItem.showId) : undefined;
        const events = show?.events || [];
        for (const ev of events) {
          if (!this.firedEventIds.has(ev.id) && ev.time <= elapsed + 0.015) {
            this.firedEventIds.add(ev.id);
            midiEngine.triggerEvent(ev, { sendGoAfterTile: this.sendGoAfterTile });
            this.lastTriggeredEvent = ev;
          }
        }
        this.currentStageState = computeLiveStageForEvents(
          events,
          elapsed,
          this.kohadaShow
        );
      }

      const hasNext = this.activeIndex + 1 < currItems.length;
      const tr = currItem.transition || { mode: 'cut', durationSec: 2, lightAction: { kind: 'none' } };
      const trDur = Math.max(0, Number(tr.durationSec) || 0);
      const isHolding = currItem.type !== 'song' && !!currItem.holdUntilNext;

      if (!isHolding) {
        const remaining = this.itemDurationSec - elapsed;

        // Crossfade into next item before current ends
        if (
          hasNext &&
          tr.mode === 'crossfade' &&
          trDur > 0.1 &&
          remaining <= trDur &&
          !this.transitionTriggered
        ) {
          this.transitionTriggered = true;
          if (tr.lightAction && tr.lightAction.kind !== 'none') {
            const fired = triggerSetlistLightAction(tr.lightAction, {
              sendGoAfterTile: this.sendGoAfterTile,
            });
            if (fired) this.lastTriggeredEvent = fired;
          }
          const fadeSec = Math.max(0.2, Math.min(trDur, remaining));
          this.playFromIndex(this.activeIndex + 1, 0, fadeSec, fadeSec);
          return;
        }

        // Fade-out-then-in: start fading out halfway through transition duration
        if (
          hasNext &&
          tr.mode === 'fade_out_in' &&
          trDur > 0.1 &&
          remaining <= trDur / 2 &&
          !this.fadeOutTriggered
        ) {
          this.fadeOutTriggered = true;
          if (this.activeGain && this.ctx) {
            const now = this.ctx.currentTime;
            this.activeGain.gain.cancelScheduledValues(now);
            this.activeGain.gain.setValueAtTime(this.activeGain.gain.value, now);
            this.activeGain.gain.linearRampToValueAtTime(0.0001, now + Math.max(0.15, remaining));
          }
        }

        // Reached end of item
        if (remaining <= 0) {
          if (!hasNext) {
            this.stop();
            return;
          }

          if (tr.lightAction && tr.lightAction.kind !== 'none') {
            const fired = triggerSetlistLightAction(tr.lightAction, {
              sendGoAfterTile: this.sendGoAfterTile,
            });
            if (fired) this.lastTriggeredEvent = fired;
          }

          if (tr.mode === 'manual') {
            // Pause and wait for operator to hit NEXT
            if (this.activeSource) {
              this._stopNode(this.activeSource);
              this.activeSource = null;
            }
            this.isPlaying = false;
            this.waitingForNext = true;
            this._emit();
            return;
          }

          const nextFadeIn = tr.mode === 'fade_out_in' ? Math.max(0.2, trDur / 2) : 0;
          this.playFromIndex(this.activeIndex + 1, 0, nextFadeIn, 0);
          return;
        }
      }

      this._emit();
      this.rafId = requestAnimationFrame(tick);
    };

    this.rafId = requestAnimationFrame(tick);
  }

  next() {
    const items = this.setlist?.items || [];
    if (!items.length) return;
    const currItem = items[this.activeIndex];
    const nextIdx = this.activeIndex + 1;
    if (nextIdx >= items.length) {
      this.stop();
      return;
    }
    const tr = currItem?.transition;
    const xfade =
      this.isPlaying && tr?.mode === 'crossfade' && (tr.durationSec || 0) > 0.2
        ? Math.min(4, tr.durationSec || 0)
        : this.isPlaying && currItem?.type !== 'song'
        ? 1.5
        : 0;
    if (tr?.lightAction && tr.lightAction.kind !== 'none') {
      triggerSetlistLightAction(tr.lightAction, { sendGoAfterTile: this.sendGoAfterTile });
    }
    this.playFromIndex(nextIdx, 0, xfade, xfade);
  }

  prev() {
    const items = this.setlist?.items || [];
    if (!items.length) return;
    const targetIdx = Math.max(0, this.activeIndex - 1);
    this.playFromIndex(targetIdx, 0, 0, 0);
  }
}

export const setlistPlayer = new SetlistPlayer();
