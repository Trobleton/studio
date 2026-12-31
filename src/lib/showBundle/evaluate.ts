// Reference "state at time T" for one compiled song (SPEC.md "State at time T").
import type { BreakItem, Hit, Look, Manifest, SongItem, Strobe, TileRef } from './types';

export interface SongState {
  /** The look row in force. */
  look: Look;
  musicBeat: number;
  effectBeat: number;
  /** Optical (speed-scaled) clock in milliseconds. */
  opticalMs: number;
  mode: 'base' | 'white' | 'hit';
  /** Visible cue key. For mode 'white' this is the house cue passed to the evaluator. */
  cueName: string;
  cueOriginMs: number;
  /** Music and effect beat at cueOriginMs, the origins of the phrase call. */
  originMusicBeat: number;
  originEffectBeat: number;
  fadeBeats: number;
  /** Active hit, if any. */
  hit: Hit | null;
  /** Milliseconds into the hit phrase (frozen at release when flagged), -1 without a hit. */
  hitElapsedMs: number;
  /** Active strobe burst, if any. */
  strobe: Strobe | null;
  /** Final gain: master, hit tail, strobe gate and blackout applied. */
  master: number;
}

function floorIndex(rows: readonly { startMs: number }[], t: number): number {
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 2);
    if (rows[mid].startMs <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo - 1;
}

function interval<T extends { startMs: number; endMs: number }>(rows: readonly T[], t: number): T | null {
  const row = rows[floorIndex(rows, t)];
  return row && t < row.endMs ? row : null;
}

/** Builds the clock prefix table once and returns a lookup for integer song-local milliseconds. */
export function createSongEvaluator(song: SongItem, houseCueName = ''): (t: number) => SongState {
  const { looks, hits, strobes } = song;
  const prefix = [{ music: 0, effect: 0, slow: 0, fast: 0 }];
  for (let i = 1; i < looks.length; i++) {
    const a = looks[i - 1];
    const p = prefix[i - 1];
    const d = looks[i].startMs - a.startMs;
    const q = (d * a.bpm) / 60000;
    prefix.push({
      music: p.music + q,
      effect: p.effect + q * a.speed,
      slow: p.slow + (a.speed === 0.5 ? d : 0),
      fast: p.fast + (a.speed === 2 ? d : 0),
    });
  }

  const clocks = (t: number) => {
    const i = floorIndex(looks, t);
    const look = looks[i];
    const p = prefix[i];
    const d = t - look.startMs;
    const q = (d * look.bpm) / 60000;
    return {
      look,
      musicBeat: p.music + q,
      effectBeat: p.effect + q * look.speed,
      opticalMs: look.startMs + p.fast - 0.5 * p.slow + d * look.speed,
    };
  };

  return function stateAt(t: number): SongState {
    if (!Number.isInteger(t) || t < 0 || t >= song.durationMs) {
      throw new RangeError(`Time ${t} is outside the song (0 to ${song.durationMs - 1} ms)`);
    }
    const now = clocks(t);
    const { look } = now;
    const hit = interval(hits, t);
    const strobe = interval(strobes, t);

    let mode: SongState['mode'] = 'base';
    let cueName = look.cue.name;
    let cueOriginMs = look.cueStartMs;
    let fadeBeats = look.fadeBeats;
    let master = look.master;
    let hitElapsedMs = -1;
    if (look.white) {
      mode = 'white';
      cueName = houseCueName;
      cueOriginMs = look.whiteStartMs;
      fadeBeats = 2;
    }
    if (hit) {
      mode = 'hit';
      cueName = hit.name;
      cueOriginMs = hit.startMs;
      fadeBeats = 0;
      hitElapsedMs = (hit.freezeOnRelease ? Math.min(t, hit.releaseMs) : t) - hit.startMs;
      if (t > hit.releaseMs) master *= (1 - (t - hit.releaseMs) / hit.tailMs) ** 2;
    }
    if (look.blackout || (strobe && Math.floor((t - strobe.startMs) / 50) % 2 === 1)) master = 0;

    const origin = clocks(cueOriginMs);
    return {
      ...now,
      originMusicBeat: origin.musicBeat,
      originEffectBeat: origin.effectBeat,
      mode, cueName, cueOriginMs, fadeBeats, hit, hitElapsedMs, strobe, master,
    };
  };
}

/** One-off lookup. Use createSongEvaluator when sampling many times. */
export function evaluateSongAt(song: SongItem, t: number, houseCueName = ''): SongState {
  return createSongEvaluator(song, houseCueName)(t);
}

export interface BreakState {
  /** itemBreakSourceIndex: this break, or for 'keep' the nearest earlier item that is not 'keep' (-1 none). */
  sourceItemIndex: number;
  /** itemBreakBaseIndex: the latest song or ambient break up to this item (-1 none). */
  baseItemIndex: number;
  /** The frozen persistent settings. */
  look: Look;
  musicBeat: number;
  effectBeat: number;
  opticalMs: number;
  mode: 'base' | 'white';
  cueName: string;
  cueOriginMs: number;
  originMusicBeat: number;
  originEffectBeat: number;
  fadeBeats: number;
  master: number;
}

export type ShowState =
  | { kind: 'ended'; master: 0 }
  | { kind: 'song'; itemIndex: number; localMs: number; state: SongState }
  | { kind: 'break'; itemIndex: number; localMs: number; state: BreakState };

/** Whole-run-order lookup at show-relative integer milliseconds, including SPEC.md "Break lighting by lookup". */
export function createShowEvaluator(manifest: Manifest): (showMs: number) => ShowState {
  const { items } = manifest;
  const { idleCueName, houseCueName } = manifest.kohada;
  const starts: number[] = [];
  const source: number[] = [];
  const base: number[] = [];
  let total = 0;
  let lastSource = -1;
  let lastBase = -1;
  items.forEach((item, i) => {
    starts.push(total);
    total += item.durationMs;
    const keep = item.kind === 'break' && item.lightingMode === 'keep';
    if (item.kind === 'song' || item.lightingMode === 'ambient') lastBase = i;
    source.push(item.kind === 'song' ? -1 : keep ? lastSource : i);
    base.push(item.kind === 'song' ? -1 : lastBase);
    if (!keep) lastSource = i;
  });
  const songs = items.map(item => (item.kind === 'song' ? createSongEvaluator(item, houseCueName) : null));

  /** A pose with stopped clocks: initial idle, or the ambient tile at half master. */
  function still(tile?: TileRef): Omit<BreakState, 'sourceItemIndex' | 'baseItemIndex'> {
    const look: Look = {
      startMs: 0, bpm: 128, speed: 1, cue: tile ?? { name: idleCueName, page: -1, slot: -1 }, cueStartMs: 0,
      fadeBeats: 0, colorIndex: 11, muteMask: 0, master: tile ? 64 / 127 : 0.8, white: false,
      whiteStartMs: -1, blackout: false,
    };
    return {
      look, musicBeat: 0, effectBeat: 0, opticalMs: 0, mode: 'base', cueName: look.cue.name,
      cueOriginMs: 0, originMusicBeat: 0, originEffectBeat: 0, fadeBeats: 0, master: look.master,
    };
  }

  /** The last persistent state of a song, overlays suppressed. */
  function songEnd(song: SongItem) {
    const stateAt = createSongEvaluator({ ...song, hits: [], strobes: [] }, houseCueName);
    return { stateAt, end: stateAt(song.durationMs - 1) };
  }

  function breakState(i: number): BreakState {
    const r = source[i];
    const indices = { sourceItemIndex: r, baseItemIndex: base[i] };
    if (r === -1) return { ...indices, ...still() };
    const from = items[r];
    if (from.kind === 'song') {
      const { end } = songEnd(from);
      return {
        ...indices,
        look: end.look, musicBeat: end.musicBeat, effectBeat: end.effectBeat, opticalMs: end.opticalMs,
        mode: end.look.white ? 'white' : 'base', cueName: end.cueName, cueOriginMs: end.cueOriginMs,
        originMusicBeat: end.originMusicBeat, originEffectBeat: end.originEffectBeat,
        fadeBeats: end.fadeBeats, master: end.master,
      };
    }
    if (from.lightingMode === 'ambient') return { ...indices, ...still(from.ambientCue) };

    // release or blackout: the base under this source, with release clearing applied.
    const b = base[r];
    const under = b === -1 ? null : items[b];
    let pose = still(under?.kind === 'break' ? (under as BreakItem).ambientCue : undefined);
    if (under?.kind === 'song') {
      const { stateAt, end } = songEnd(under);
      const origin = stateAt(end.look.cueStartMs);
      const look: Look = { ...end.look, speed: 1, colorIndex: 11, muteMask: 0, white: false, whiteStartMs: -1, blackout: false };
      pose = {
        look, musicBeat: end.musicBeat, effectBeat: end.effectBeat, opticalMs: end.opticalMs, mode: 'base',
        cueName: look.cue.name, cueOriginMs: look.cueStartMs, originMusicBeat: origin.musicBeat,
        originEffectBeat: origin.effectBeat, fadeBeats: look.fadeBeats, master: look.master,
      };
    }
    if (from.lightingMode === 'blackout') {
      pose = { ...pose, look: { ...pose.look, blackout: true }, master: 0 };
    }
    return { ...indices, ...pose };
  }

  return function stateAt(showMs: number): ShowState {
    if (!Number.isInteger(showMs) || showMs < 0 || showMs > total) {
      throw new RangeError(`Time ${showMs} is outside the show (0 to ${total} ms)`);
    }
    if (showMs === total) return { kind: 'ended', master: 0 };
    let itemIndex = items.length - 1;
    while (starts[itemIndex] > showMs) itemIndex--;
    const localMs = showMs - starts[itemIndex];
    const song = songs[itemIndex];
    return song
      ? { kind: 'song', itemIndex, localMs, state: song(localMs) }
      : { kind: 'break', itemIndex, localMs, state: breakState(itemIndex) };
  };
}
