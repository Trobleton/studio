// Studio show -> show.json manifest. Rules: show-bundle-format/SPEC.md.
// No React, Electron, DOM or Node dependencies, and no file access.
import { PROBLEM_CODES } from './problems';
import type { ProblemCode } from './problems';
import { serializeManifest, sha256Hex } from './serialize';
import type {
  AudioRef, BreakItem, BreakLightingMode, CompileInput, CompileResult, Hit, Look, Manifest,
  Problem, ProblemLocation, Section, SongAudioFacts, SongItem, StudioEventInput, StudioItemInput,
  Strobe, TileRef,
} from './types';

/** Studio's COLOR_CHIPS bytes as pinned by the spec. Index 11 is "off". */
export const COLOR_CHIP_HEX: readonly string[] = [
  'ff0501', 'ff7a1a', 'ffb020', '21c05a', '1fc7d8', '2f6bff',
  'e0169b', '7a1fe0', 'ffc78c', 'e6f0ff', 'ff6fb5',
];

/** Same-timestamp order (SPEC.md, matching transitionMath.sortShowEvents). */
export const EVENT_PRIORITY: Readonly<Record<string, number>> = {
  release: 0, bpm: 1, fade: 2, speed: 3, color: 4, master: 5, mute: 6,
  cue: 10, hit: 11, accent: 12, sync: 20, marker: 20,
};

const INT32_MAX = 2147483647;
const ID = /^[A-Za-z0-9_-]+$/;
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;
const HEX64 = /^[0-9a-f]{64}$/;
const UNPAIRED_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const BREAK_MODES: readonly string[] = ['release', 'blackout', 'ambient', 'keep'];

const toMs = (seconds: number) => Math.floor(seconds * 1000 + 0.5);
const tenth = (bpm: number) => Math.floor(bpm * 10 + 0.5) / 10;
const isSeconds = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const isIndex = (v: unknown, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= max;
const own = <T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined =>
  record && Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;

export function formatTime(ms: number): string {
  const sign = ms < 0 ? '-' : '';
  const a = Math.abs(Math.round(ms));
  const s = String(Math.floor(a / 1000) % 60).padStart(2, '0');
  return `${sign}${Math.floor(a / 60000)}:${s}.${String(a % 1000).padStart(3, '0')}`;
}

type Report = (code: ProblemCode, text: string, location?: ProblemLocation) => void;

function countNames(names: readonly string[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return counts;
}

/** Cue lookup by exact key. Reports every failure at the location that referenced it. */
function createResolver(input: CompileInput, report: Report) {
  const { pages, cues, rendererCueNames, rendererFreezeFlags } = input.kohada;
  const source = countNames(cues.map(c => c.name));
  const renderer = rendererCueNames ? countNames(rendererCueNames) : null;
  const freeze = new Map(cues.map(c => [c.name, c.freezeEffectsOnHitRelease === true]));
  const checkedFreeze = new Set<string>();

  function name(cue: string, where: ProblemLocation): boolean {
    const count = source.get(cue) ?? 0;
    if (count === 0) {
      report('CUE_NAME_UNKNOWN', `cue "${cue}" is not in the Kohada show asset`, { ...where, value: cue });
    } else if (count > 1) {
      report('CUE_NAME_AMBIGUOUS', `cue "${cue}" appears ${count} times in the Kohada show asset`, { ...where, value: cue });
    }
    const baked = renderer ? renderer.get(cue) ?? 0 : 1;
    if (baked !== 1) {
      report('RENDERER_CUE_UNRESOLVED', `cue "${cue}" appears ${baked} times in the applied renderer, expected once`, { ...where, value: cue });
    }
    return count === 1 && baked === 1;
  }

  /** Returns the cue key on the tile, or '' when the tile cannot supply one. */
  function tile(kind: 'cues' | 'hits', page: number, index: number, where: ProblemLocation): string {
    const label = kind === 'hits' ? 'hit pad' : 'tile';
    const entry = pages[page]?.[kind]?.[index];
    if (!entry) {
      report('TILE_UNKNOWN', `page ${page + 1} ${label} ${index + 1} does not exist in the Kohada show asset`, { ...where, value: { page, index } });
      return '';
    }
    if (!entry.cueId) {
      report('TILE_EMPTY', `page ${page + 1} ${label} ${index + 1} is empty`, { ...where, value: { page, index } });
      return '';
    }
    name(entry.cueId, where);
    return entry.cueId;
  }

  function freezes(cue: string, where: ProblemLocation): boolean {
    const flag = freeze.get(cue) ?? false;
    if (!checkedFreeze.has(cue)) {
      checkedFreeze.add(cue);
      const applied = own(rendererFreezeFlags, cue);
      const before = own(input.baseline?.freezeFlags, cue);
      if ((applied !== undefined && applied !== flag) || (before !== undefined && before !== flag)) {
        report('FREEZE_FLAG_CHANGED', `freeze-on-release of "${cue}" differs from the applied renderer or the last export`, { ...where, value: cue });
      }
    }
    return flag;
  }

  return { name, tile, freezes, pages };
}

type Resolver = ReturnType<typeof createResolver>;

function checkSource(input: CompileInput, report: Report, resolver: Resolver): void {
  const { identity, appliedBuildId, panelColors } = input.kohada;
  const bad = (field: string, value: unknown) =>
    report('KOHADA_SOURCE_INVALID', `Kohada source ${field} is missing or invalid`, { field, value });
  if (!identity.version) bad('version', identity.version);
  if (!identity.assetName) bad('assetName', identity.assetName);
  if (!/^[0-9a-f]{32}$/.test(identity.assetGuid ?? '')) bad('assetGuid', identity.assetGuid);
  if (!HEX64.test(identity.assetSha256 ?? '')) bad('assetSha256', identity.assetSha256);
  const { buildId } = identity;
  if (buildId !== null && !(Number.isInteger(buildId) && buildId >= -INT32_MAX - 1 && buildId <= INT32_MAX)) {
    bad('buildId', buildId);
  }
  for (const field of ['idleCueName', 'houseCueName'] as const) {
    if (!identity[field]) bad(field, identity[field]);
    else resolver.name(identity[field], { field });
  }
  if (buildId === null) {
    report('BUILD_ID_MISSING', 'no applied Kohada build ID is known, so the scene cannot be checked against this export', { field: 'buildId' });
  } else if (appliedBuildId != null && appliedBuildId !== buildId) {
    report('BUILD_ID_MISMATCH', `applied scene build ID ${appliedBuildId} differs from ${buildId}`, { field: 'buildId', value: appliedBuildId });
  }
  for (const field of ['version', 'assetName', 'assetGuid', 'assetSha256'] as const) {
    const before = input.baseline?.[field];
    if (before !== undefined && before !== identity[field]) {
      report('SOURCE_CHANGED', `Kohada ${field} changed since the last export, review the show`, { field, value: identity[field] });
    }
  }
  panelColors?.forEach((color, i) => {
    const expected = COLOR_CHIP_HEX[i];
    if (expected && color.replace(/^#/, '').toLowerCase() !== expected) {
      report('PANEL_COLOR_CHANGED', `scene colour chip ${i} is ${color}, the bundle uses #${expected}`, { field: 'panelColors', value: { index: i, color } });
    }
  });
}

function checkText(value: unknown, what: string, where: ProblemLocation, report: Report): string {
  const text = typeof value === 'string' ? value : '';
  if (!text) report('TITLE_MISSING', `${what} is missing`, where);
  else if (UNPAIRED_SURROGATE.test(text)) report('TEXT_INVALID', `${what} contains an unpaired surrogate`, where);
  return text;
}

function compileAudio(input: CompileInput, id: string, idValid: boolean, report: Report, where: ProblemLocation):
  { audio: AudioRef; durationMs: number | null; referenceBpm: number | null } {
  const facts: SongAudioFacts | undefined = idValid ? own(input.audio, id) : undefined;
  const path = `audio/${id}.wav`;
  const none = { audio: { path, sampleRate: 48000, sampleCount: null, channels: null, sha256: null }, durationMs: null, referenceBpm: null };
  if (!facts) {
    if (idValid) report('AUDIO_MISSING', 'no audio was supplied', { ...where, field: 'audio' });
    return none;
  }
  const referenceBpm = facts.referenceBpm ?? null;
  if (facts.error) {
    report('AUDIO_UNREADABLE', `audio could not be read: ${facts.error}`, { ...where, field: 'audio', value: facts.error });
    return { ...none, referenceBpm };
  }
  if (facts.path !== path) {
    report('AUDIO_PATH_INVALID', `audio path must be "${path}"`, { ...where, field: 'audio.path', value: facts.path });
  }
  const format = (field: string, value: unknown) =>
    report('AUDIO_FORMAT_INVALID', `audio ${field} is invalid (${String(value)})`, { ...where, field: `audio.${field}`, value });
  if (facts.sampleRate !== 48000) format('sampleRate', facts.sampleRate);
  if (facts.placeholder) {
    if (!input.testOnly?.allowPlaceholderAudio) {
      report('AUDIO_PLACEHOLDER', 'audio is a placeholder, export the real WAV first', { ...where, field: 'audio.placeholder' });
    }
    return { audio: { ...none.audio, placeholder: true }, durationMs: null, referenceBpm };
  }
  const { sampleCount, channels, sha256, dataByteLength } = facts;
  const countValid = typeof sampleCount === 'number' && Number.isInteger(sampleCount) && sampleCount > 0 && sampleCount <= INT32_MAX;
  if (!countValid) format('sampleCount', sampleCount);
  if (channels !== 1 && channels !== 2) format('channels', channels);
  if (!HEX64.test(sha256 ?? '')) format('sha256', sha256);
  if (countValid && dataByteLength !== undefined && dataByteLength !== sampleCount * 2 * (channels ?? 0)) {
    format('dataByteLength', dataByteLength);
  }
  return {
    audio: { path, sampleRate: 48000, sampleCount, channels, sha256 },
    durationMs: countValid ? Math.ceil(sampleCount / 48) : null,
    referenceBpm,
  };
}

function compileSections(item: StudioItemInput, durationMs: number | null, report: Report, where: ProblemLocation): Section[] {
  const rows: (Section & { sectionIndex: number })[] = [];
  (item.sections ?? []).forEach((section, sectionIndex) => {
    const at = { ...where, sectionIndex };
    if (!section || typeof section !== 'object') {
      report('SECTION_INVALID', `section ${sectionIndex + 1} is not an object`, { ...at, value: section });
      return;
    }
    if (!isSeconds(section.start)) {
      report('SECTION_INVALID', `section ${sectionIndex + 1} has an invalid start`, { ...at, field: 'start', value: section.start });
      return;
    }
    const startMs = toMs(section.start);
    if (durationMs !== null && startMs >= durationMs) {
      report('SECTION_INVALID', `section ${sectionIndex + 1} starts at or after the end of the song`, { ...at, timeMs: startMs, field: 'start', value: section.start });
    }
    if (!section.name || UNPAIRED_SURROGATE.test(section.name)) {
      report('SECTION_INVALID', `section ${sectionIndex + 1} needs a name`, { ...at, timeMs: startMs, field: 'name', value: section.name });
    }
    rows.push({ name: section.name, startMs, sectionIndex });
  });
  rows.sort((a, b) => a.startMs - b.startMs || a.sectionIndex - b.sectionIndex);
  rows.forEach((row, i) => {
    if (i && rows[i - 1].startMs === row.startMs) {
      report('SECTION_DUPLICATE', `two sections start at ${formatTime(row.startMs)}`, { ...where, sectionIndex: row.sectionIndex, timeMs: row.startMs });
    }
  });
  return rows.map(({ name, startMs }) => ({ name, startMs }));
}

interface QueuedEvent {
  event: StudioEventInput;
  index: number;
  ms: number;
}

/** Validates every event, quantizes it and returns the playable ones in dispatch order. */
function queueEvents(events: readonly StudioEventInput[], durationMs: number | null, report: Report, where: ProblemLocation): QueuedEvent[] {
  const queue: QueuedEvent[] = [];
  const ids = new Set<string>();
  events.forEach((event, index) => {
    if (!event || typeof event !== 'object') {
      report('EVENT_TYPE_UNSUPPORTED', `event ${index + 1} is not an object`, { ...where, eventIndex: index, value: event });
      return;
    }
    const at: ProblemLocation = { ...where, eventIndex: index, eventId: event.id };
    const timed = isSeconds(event.time);
    const ms = timed ? toMs(event.time) : 0;
    if (timed) at.timeMs = ms;
    if (event.id !== undefined) {
      if (ids.has(event.id)) report('EVENT_ID_DUPLICATE', `event ID "${event.id}" is used twice`, { ...at, field: 'id', value: event.id });
      ids.add(event.id);
    }
    const type = event.type;
    const known = Object.prototype.hasOwnProperty.call(EVENT_PRIORITY, type);
    if (!known) report('EVENT_TYPE_UNSUPPORTED', `unsupported event type "${type}"`, { ...at, field: 'type', value: type });

    const invalid = (field: string, value: unknown) =>
      report('EVENT_VALUE_INVALID', `${type} event has an invalid ${field} (${String(value)})`, { ...at, field, value });
    const index_ = (field: keyof StudioEventInput, max: number) => {
      const value = event[field];
      if (value != null && !isIndex(value, max)) invalid(field, value);
    };
    switch (type) {
      case 'speed': index_('speedIndex', 2); break;
      case 'fade': index_('fadeIndex', 3); break;
      case 'color': index_('colorIndex', 11); break;
      case 'mute': index_('muteIndex', 3); break;
      case 'master': {
        const v = event.masterValue;
        if (v != null && !(typeof v === 'number' && v >= 0 && v <= 100)) invalid('masterValue', v);
        break;
      }
      case 'bpm': {
        const v = event.bpm ?? 128;
        if (!(typeof v === 'number' && tenth(v) >= 40 && tenth(v) <= 300)) {
          report('BPM_INVALID', `tempo change to ${String(v)} BPM is outside 40-300`, { ...at, field: 'bpm', value: v });
        } else if (tenth(v) !== v) {
          report('BPM_ROUNDED', `tempo ${v} BPM is rounded to ${tenth(v)}`, { ...at, field: 'bpm', value: v });
        }
        break;
      }
      case 'cue': index_('page', 4); index_('slot', 31); index_('fadeOverride', 3); break;
      case 'hit': index_('page', 4); index_('hitIndex', 7); break;
      case 'accent': index_('accentIndex', 2); break;
    }
    if (type === 'hit' || (type === 'accent' && event.accentIndex === 2)) {
      const d = event.duration;
      if (d != null && !isSeconds(d)) invalid('duration', d);
      else if (d && (toMs(d) < 80 || toMs(d) > 4000)) {
        report('HOLD_CAPPED', `hold of ${d}s is limited to 0.08-4s`, { ...at, field: 'duration', value: d });
      }
    }

    if (!timed) {
      report('EVENT_TIME_INVALID', `${type} event has an invalid time`, { ...at, field: 'time', value: event.time });
      return;
    }
    if (durationMs !== null && ms >= durationMs) {
      report('EVENT_PAST_END', `${type} event starts at or after the end of the song (${formatTime(durationMs)})`, { ...at, field: 'time', value: event.time });
      return;
    }
    if (known) queue.push({ event, index, ms });
  });

  queue.sort((a, b) => a.ms - b.ms || EVENT_PRIORITY[a.event.type] - EVENT_PRIORITY[b.event.type] || a.index - b.index);

  // Different authored times that quantize to one millisecond are now ordered by priority.
  const rawByMs = new Map<number, number>();
  const warned = new Set<number>();
  for (const { event, index, ms } of queue) {
    if (event.type === 'sync' || event.type === 'marker') continue;
    const raw = rawByMs.get(ms);
    if (raw === undefined) rawByMs.set(ms, event.time);
    else if (Math.abs(raw - event.time) > 1e-9 && !warned.has(ms)) {
      warned.add(ms);
      report('STARTS_MERGED', 'events less than 1 ms apart are merged into one start', { ...where, eventIndex: index, eventId: event.id, timeMs: ms });
    }
  }
  return queue;
}

function compileEvents(
  queue: readonly QueuedEvent[], durationMs: number, initialBpm: number,
  resolver: Resolver, idleCueName: string, report: Report, where: ProblemLocation,
): { looks: Look[]; hits: Hit[]; strobes: Strobe[] } {
  const state: Look = {
    startMs: 0, bpm: initialBpm, speed: 1, cue: { name: idleCueName, page: -1, slot: -1 }, cueStartMs: 0,
    fadeBeats: 0, colorIndex: 11, muteMask: 0, master: 0.8, white: false, whiteStartMs: -1, blackout: false,
  };
  const looks: Look[] = [];
  const hits: Hit[] = [];
  const strobes: Strobe[] = [];
  const hitLocations = new Map<Hit, ProblemLocation>();
  const held = new Map<string, number>();
  let modalFade = 3;

  const clearAccents = () => {
    state.white = false;
    state.whiteStartMs = -1;
    state.blackout = false;
  };
  const cut = (list: { startMs: number; endMs: number }[], t: number) => {
    const last = list[list.length - 1];
    if (last && last.endMs > t) {
      if (last.startMs === t) list.pop();
      else last.endMs = t;
    }
  };
  const save = (t: number) => {
    if (looks.length && looks[looks.length - 1].startMs === t) looks.pop();
    looks.push({ ...state, cue: { ...state.cue }, startMs: t });
  };
  const holdOf = (e: StudioEventInput) => Math.min(4000, Math.max(80, toMs(e.duration || 0.5)));

  save(0);
  for (const { event: e, index, ms: t } of queue) {
    const at: ProblemLocation = { ...where, eventIndex: index, eventId: e.id, timeMs: t };
    // Resolves the tile and warns when Studio's cached key or label no longer matches it.
    const resolve = (kind: 'cues' | 'hits', page: number, i: number): string => {
      const name = resolver.tile(kind, page, i, at);
      if (!name) return name;
      if (e.cueId && e.cueId !== name) {
        report('TILE_CHANGED', `tile now holds "${name}", the event was placed with "${e.cueId}"`, { ...at, field: 'cueId', value: e.cueId });
      }
      const label = resolver.pages[page]?.[kind]?.[i]?.name;
      if (e.label && label && e.label !== label) {
        report('LABEL_STALE', `event label "${e.label}" differs from the tile label "${label}"`, { ...at, field: 'label', value: e.label });
      }
      return name;
    };

    switch (e.type) {
      case 'sync':
      case 'marker':
        continue;
      case 'release':
        clearAccents();
        cut(hits, t);
        cut(strobes, t);
        held.clear();
        modalFade = 3;
        state.speed = 1;
        state.colorIndex = 11;
        state.muteMask = 0;
        break;
      case 'bpm':
        state.bpm = tenth(e.bpm ?? 128);
        break;
      case 'fade':
        modalFade = e.fadeIndex ?? 3;
        break;
      case 'speed':
        state.speed = [0.5, 1, 2][e.speedIndex ?? 1];
        break;
      case 'color': {
        const chip = e.colorIndex ?? 11;
        state.colorIndex = state.colorIndex === chip ? 11 : chip;
        break;
      }
      case 'master':
        state.master = Math.floor(((e.masterValue ?? 100) / 100) * 127 + 0.5) / 127;
        break;
      case 'mute':
        state.muteMask ^= 1 << (e.muteIndex ?? 0);
        break;
      case 'cue': {
        const page = e.page ?? 0;
        const slot = e.slot ?? 0;
        clearAccents();
        cut(hits, t);
        state.cue = { name: resolve('cues', page, slot), page, slot };
        state.cueStartMs = t;
        state.fadeBeats = [0, 0.5, 8, -1][e.fadeOverride ?? modalFade];
        break;
      }
      case 'hit': {
        const page = e.page ?? 0;
        const hitIndex = e.hitIndex ?? 0;
        const pad = `${page}/${hitIndex}`;
        const name = resolve('hits', page, hitIndex);
        const freezeOnRelease = name ? resolver.freezes(name, at) : false;
        if ((held.get(pad) ?? 0) > t) {
          report('HOLD_IGNORED', 'hit is ignored because the same pad is still held', at);
          break;
        }
        const releaseMs = t + holdOf(e);
        held.set(pad, releaseMs);
        clearAccents();
        cut(hits, t);
        const hit: Hit = { startMs: t, releaseMs, endMs: durationMs, name, page, hitIndex, freezeOnRelease, tailMs: 0 };
        hits.push(hit);
        hitLocations.set(hit, at);
        break;
      }
      case 'accent': {
        if (e.accentIndex === 2) {
          const last = strobes[strobes.length - 1];
          if (last && last.endMs > t) {
            report('HOLD_IGNORED', 'strobe is ignored because a strobe is already running', at);
            break;
          }
          clearAccents();
          const end = t + holdOf(e);
          if (end > durationMs) report('OVERLAY_CLIPPED', 'strobe hold is clipped at the end of the song', at);
          strobes.push({ startMs: t, endMs: Math.min(durationMs, end) });
        } else {
          const black = e.accentIndex === 1;
          const on = !(black ? state.blackout : state.white);
          clearAccents();
          cut(hits, t);
          state.blackout = black && on;
          state.white = !black && on;
          if (state.white) state.whiteStartMs = t;
        }
        break;
      }
    }
    save(t);
  }

  // Release and tail need the final tempo map, so they are filled in afterwards.
  for (const hit of hits) {
    const hold = hit.releaseMs;
    const cutAt = hit.endMs;
    hit.releaseMs = Math.min(hold, cutAt);
    let rate = initialBpm;
    for (const look of looks) {
      if (look.startMs > hit.releaseMs) break;
      rate = look.bpm;
    }
    hit.tailMs = hit.releaseMs === cutAt ? 0 : Math.floor(60000 / rate + 0.5);
    hit.endMs = Math.min(cutAt, hit.releaseMs + hit.tailMs);
    if (cutAt === durationMs && (hold > durationMs || (hit.tailMs && hit.releaseMs + hit.tailMs > durationMs))) {
      report('OVERLAY_CLIPPED', 'hit hold or tail is clipped at the end of the song', hitLocations.get(hit));
    }
  }
  return { looks, hits, strobes };
}

export function compileShow(input: CompileInput): CompileResult {
  const problems: Problem[] = [];
  let context = '';
  const report: Report = (code, text, location = {}) => {
    const time = location.timeMs === undefined ? '' : ` at ${formatTime(location.timeMs)}`;
    const prefix = context ? `${context}${time}: ` : time ? `${time.trim()}: ` : '';
    problems.push({ code, severity: PROBLEM_CODES[code], message: prefix + text, location });
  };

  const { show, exporter } = input;
  const resolver = createResolver(input, report);
  checkSource(input, report, resolver);
  if (!exporter?.name || !exporter?.version) report('EXPORTER_INVALID', 'exporter name and version are required', { field: 'exporter' });
  if (!ID.test(show.id ?? '')) report('SHOW_ID_INVALID', 'the show has no valid permanent ID', { field: 'id', value: show.id });
  const title = checkText(show.title, 'show title', { field: 'title' }, report);
  if (!show.items?.length) report('NO_ITEMS', 'the run order is empty', { field: 'items' });

  const items: (SongItem | BreakItem)[] = [];
  const seenIds = new Set<string>();
  let totalMs = 0;
  let overflowed = false;

  (show.items ?? []).forEach((item, itemIndex) => {
    if (!item || typeof item !== 'object') {
      context = '';
      report('ITEM_KIND_INVALID', `run order entry ${itemIndex + 1} is not an object`, { itemIndex, value: item });
      return;
    }
    const id = typeof item.id === 'string' ? item.id : '';
    const where: ProblemLocation = { itemIndex, itemId: id || undefined };
    context = `${item.kind === 'break' ? 'Break' : 'Song'} "${item.title || id || `#${itemIndex + 1}`}"`;

    const idValid = ID.test(id) && !WINDOWS_DEVICE.test(id);
    if (!idValid) {
      report('ITEM_ID_INVALID', 'item ID is missing or not usable (letters, digits, "_" and "-" only)', { ...where, field: 'id', value: item.id });
    } else {
      if (seenIds.has(id.toLowerCase())) report('ITEM_ID_DUPLICATE', `item ID "${id}" is used twice (ignoring case)`, { ...where, field: 'id', value: id });
      seenIds.add(id.toLowerCase());
    }
    if (item.kind !== 'song' && item.kind !== 'break') {
      report('ITEM_KIND_INVALID', `unknown item kind "${item.kind}"`, { ...where, field: 'kind', value: item.kind });
      return;
    }
    const itemTitle = checkText(item.title, 'title', { ...where, field: 'title' }, report);
    const authoredMs = isSeconds(item.duration) ? toMs(item.duration) : null;
    const badDuration = () => report('DURATION_INVALID', 'duration must be a positive number of seconds', { ...where, field: 'duration', value: item.duration });
    let durationMs: number | null = null;

    if (item.kind === 'break') {
      if (authoredMs && authoredMs <= INT32_MAX) durationMs = authoredMs;
      else badDuration();
      if (item.waitForGo !== undefined && typeof item.waitForGo !== 'boolean') {
        report('BREAK_WAIT_INVALID', 'wait-for-GO must be true or false', { ...where, field: 'waitForGo', value: item.waitForGo });
      }
      let mode = item.lightingMode;
      if (!mode) {
        mode = 'release';
        report('BREAK_LOOK_DEFAULTED', 'no break lighting was chosen, using "release"', { ...where, field: 'lightingMode' });
      } else if (!BREAK_MODES.includes(mode)) {
        report('BREAK_LOOK_INVALID', `unknown break lighting "${mode}"`, { ...where, field: 'lightingMode', value: mode });
      }
      const row: BreakItem = {
        kind: 'break', id, title: itemTitle, durationMs: durationMs ?? 0,
        waitForGo: item.waitForGo === true, lightingMode: mode as BreakLightingMode,
      };
      if (mode === 'ambient') {
        const tile: TileRef = { name: resolver.tile('cues', 0, 0, { ...where, field: 'ambientCue' }), page: 0, slot: 0 };
        row.ambientCue = tile;
      }
      items.push(row);
    } else {
      const { audio, durationMs: decodedMs, referenceBpm } = compileAudio(input, id, idValid, report, where);
      // Without usable audio facts, keep checking events against the saved duration.
      durationMs = decodedMs ?? (authoredMs && authoredMs <= INT32_MAX ? authoredMs : null);
      if (durationMs === null) badDuration();
      else if (decodedMs !== null && authoredMs !== null && Math.abs(decodedMs - authoredMs) > 1) {
        report('AUDIO_DURATION_DRIFT', `decoded audio is ${formatTime(decodedMs)}, the song says ${formatTime(authoredMs)}`, { ...where, field: 'duration', value: item.duration });
      }

      const rawBpm = item.bpm;
      const bpmValid = typeof rawBpm === 'number' && tenth(rawBpm) >= 40 && tenth(rawBpm) <= 300;
      const bpm = bpmValid ? tenth(rawBpm) : 128;
      if (!bpmValid) {
        report('BPM_INVALID', 'the song needs a BPM between 40 and 300', { ...where, field: 'bpm', value: rawBpm });
      } else {
        if (bpm !== rawBpm) report('BPM_ROUNDED', `tempo ${rawBpm} BPM is rounded to ${bpm}`, { ...where, field: 'bpm', value: rawBpm });
        const sectionsList = Array.isArray(item.sections) ? item.sections : [];
        const other = referenceBpm ?? sectionsList.find(s => s && typeof s === 'object' && s.bpm && Math.abs(s.bpm - bpm) > 0.5)?.bpm;
        if (other && Math.abs(other - bpm) > 0.5) {
          report('BPM_DOUBTFUL', `song BPM ${bpm} disagrees with ${other} from analysis or sections`, { ...where, field: 'bpm', value: other });
        }
      }

      const sections = compileSections(item, durationMs, report, where);
      const queue = queueEvents(Array.isArray(item.events) ? item.events : [], durationMs, report, where);
      const compiled = durationMs === null
        ? { looks: [], hits: [], strobes: [] }
        : compileEvents(queue, durationMs, bpm, resolver, input.kohada.identity.idleCueName, report, where);
      items.push({ kind: 'song', id, title: itemTitle, durationMs: durationMs ?? 0, audio, bpm, sections, ...compiled });
    }

    totalMs += durationMs ?? 0;
    if (totalMs > INT32_MAX && !overflowed) {
      overflowed = true;
      report('TIMELINE_OVERFLOW', 'the run order is longer than the format can represent', { ...where, value: totalMs });
    }
  });

  if (problems.some(p => p.severity === 'error')) return { manifest: null, problems };

  const k = input.kohada.identity;
  const manifest: Manifest = {
    formatVersion: 1,
    showId: show.id!,
    title,
    showHash: '0'.repeat(64),
    exporter: { name: exporter.name, version: exporter.version },
    kohada: {
      version: k.version, assetName: k.assetName, assetGuid: k.assetGuid, assetSha256: k.assetSha256,
      buildId: k.buildId, idleCueName: k.idleCueName, houseCueName: k.houseCueName,
    },
    items,
  };
  manifest.showHash = sha256Hex(serializeManifest(manifest));
  return { manifest, problems };
}
