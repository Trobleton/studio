// Answers the agent's calls about the open show. Pure: the show, the light palette and the arguments
// go in, a small plain object comes out. File paths are never part of an answer.

import type { AgentErrorCode, AgentFailure, AgentProblem } from '../../../electron/mcpTypes';
import type { CueStep, KohadaCue, KohadaHit, KohadaShowAsset, ShowData, ShowItem, SongSection, TimelineEvent } from '../../types/kohada';
import { enrichSectionMetadata } from '../audioAnalyzer';
import { COLOR_CHIPS, ROW_META, SPEED_PRESETS } from '../kohadaMidi';
import { checkLighting } from '../showReadiness.mjs';
import { leftOnAtEnd, validateShow } from '../showValidator';
import { round } from './grid';
import type { Position } from './grid';
import { FADE_NAMES, carriedInto, cueName, inSection, sectionGrid, sectionItems, sectionRev, songTimeline } from './sectionItems';
import type { SongTimeline } from './sectionItems';

export interface AgentView {
  show: ShowData;
  /** null while the venue's asset is loading. */
  palette: KohadaShowAsset | null;
  projectOpen: boolean;
  dirty: boolean;
  playing: boolean;
}

export class AgentError extends Error {
  readonly code: AgentErrorCode;
  readonly problems?: AgentProblem[];
  constructor(code: AgentErrorCode, message: string, problems?: AgentProblem[]) {
    super(message);
    this.code = code;
    this.problems = problems;
  }
  get failure(): AgentFailure {
    return { error: this.code, message: this.message, ...(this.problems ? { problems: this.problems } : {}) };
  }
}

/** Items of a section are returned up to this many characters of JSON at a time. */
const PAGE_CHARS = 14_000;
const MAX_ISSUES = 30;
/** The BAND page is for the operator, outside the four pages of tiles (see metalShowPlanner.ts). */
export const CUE_PAGES = 4;

export const clip = (text: unknown, max: number) => {
  const value = String(text ?? '').trim();
  return value.length > max ? `${value.slice(0, max)}…` : value;
};

export function requireShow(view: AgentView): ShowItem[] {
  const items = view.show.items ?? [];
  if (!items.length && !view.projectOpen) {
    throw new AgentError('no_show_open', 'No show is open in Show Studio. Ask the owner to open one.');
  }
  return items;
}

export function findItem(view: AgentView, songId: unknown): ShowItem {
  const item = requireShow(view).find((entry) => entry.id === songId);
  if (!item) {
    throw new AgentError(
      'song_not_found',
      `No song with this id in the open show, "${clip(view.show.title, 80)}". The owner may have opened another show. Call get_show for the current ids.`
    );
  }
  return item;
}

export function findSong(view: AgentView, songId: unknown): ShowItem {
  const item = findItem(view, songId);
  if (item.kind !== 'song') {
    throw new AgentError('not_a_song', `"${clip(item.title, 80)}" is a break. It has no sections; get_show has its settings.`);
  }
  return item;
}

/**
 * Section edges this close are one edge, seconds. The app rounds a track's length to 0.01 s but not the
 * end of its last section, so those two are up to 0.005 s apart.
 */
const EDGE_SEC = 0.01;
const snapEdge = (sec: number, edge: number) => (Math.abs(edge - sec) <= EDGE_SEC ? edge : sec);

/** In song order, with a hair between two sections, or before the first and after the last, closed. */
function sectionsOf(song: ShowItem): SongSection[] {
  const sections = [...(song.sections ?? [])].sort((a, b) => a.start - b.start).map(enrichSectionMetadata);
  return sections.map((section, i) => ({
    ...section,
    start: i === 0 ? snapEdge(section.start, 0) : section.start,
    end: snapEdge(section.end, sections[i + 1]?.start ?? Math.max(section.end, Number(song.duration) || 0)),
  }));
}

export function findSection(song: ShowItem, sectionId: unknown): { section: SongSection; index: number; sections: SongSection[] } {
  const sections = sectionsOf(song);
  const index = sections.findIndex((section) => section.id === sectionId);
  if (index < 0) {
    throw new AgentError(
      'section_not_found',
      `No section with this id in "${clip(song.title, 80)}". Section ids are only valid with their own song. Call get_song.`
    );
  }
  return { section: sections[index], index, sections };
}

export function getShow(view: AgentView) {
  const items = requireShow(view);
  const active = items.find((item) => item.id === view.show.activeItemId) ?? items[0];
  return {
    title: clip(view.show.title, 120),
    unsavedChanges: view.dirty,
    playing: view.playing,
    onScreen: active?.id ?? null,
    items: items.map((item) => {
      const base = { id: item.id, kind: item.kind, title: clip(item.title, 120) };
      if (item.kind !== 'song') {
        return {
          ...base,
          ...(item.waitForGo ? { waitsForOwner: true } : { sec: Number(item.duration) || 15 }),
          lights: item.lightingMode ?? 'none',
          ...(item.notes ? { notes: clip(item.notes, 200) } : {}),
        };
      }
      return {
        ...base,
        sec: round(Number(item.duration) || 0, 1),
        bpm: item.bpm ?? null,
        sections: item.sections?.length ?? 0,
        events: item.events?.length ?? 0,
      };
    }),
  };
}

export function getSong(view: AgentView, songId: unknown) {
  const song = findSong(view, songId);
  const timeline = songTimeline(song);
  const sections = sectionsOf(song);
  const tempo = timeline.spans.bpm.filter((span) => span.source);
  const outside = timeline.events.filter((ev) => !sections.some((section) => inSection(section)(ev))).length;
  return {
    id: song.id,
    title: clip(song.title, 120),
    sec: round(timeline.duration, 1),
    bpm: song.bpm ?? null,
    ...(tempo.length ? { tempoItems: tempo.map((span) => ({ sec: round(span.start), bpm: span.value })) } : {}),
    ...(song.cuesNeedReview ? { cuesNeedReview: true } : {}),
    ...(outside ? { eventsOutsideSections: outside } : {}),
    sections: sections.map((section) => {
      const grid = sectionGrid(timeline, section);
      const counts: Record<string, number> = {};
      for (const item of sectionItems(timeline, section, view.palette, grid)) counts[item.type] = (counts[item.type] ?? 0) + 1;
      return {
        id: section.id,
        name: clip(section.name, 60),
        role: section.role,
        startSec: round(section.start),
        bars: grid.bars,
        energy: section.energy,
        feel: section.feel,
        transition: section.transition,
        ...(section.notes || section.note ? { notes: clip(section.notes || section.note, 300) } : {}),
        items: counts,
        mainCues: mainCues(timeline, section, view.palette),
      };
    }),
  };
}

/** The cues that are on longest in a section, up to three. */
function mainCues(timeline: SongTimeline, section: { start: number; end: number }, palette: KohadaShowAsset | null): string[] {
  const seconds = new Map<string, number>();
  for (const span of timeline.spans.cue) {
    const on = Math.min(span.end, section.end) - Math.max(span.start, section.start);
    if (!span.value || on <= 0) continue;
    const { cue } = cueName(palette, span.value, span.source?.cueId);
    seconds.set(cue, (seconds.get(cue) ?? 0) + on);
  }
  return [...seconds].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([cue]) => cue);
}

export function readSection(view: AgentView, songId: unknown, sectionId: unknown, from: unknown = 0) {
  const song = findSong(view, songId);
  const { section, index, sections } = findSection(song, sectionId);
  const timeline = songTimeline(song);
  const grid = sectionGrid(timeline, section);
  const all = sectionItems(timeline, section, view.palette, grid);
  const first = Math.max(0, Math.floor(Number(from) || 0));
  if (first > 0 && first >= all.length) {
    throw new AgentError('bad_argument', `"from" is past the end: this section has ${all.length} items.`);
  }

  const items: typeof all = [];
  let chars = 0;
  for (const item of all.slice(first)) {
    chars += JSON.stringify(item).length + 1;
    if (items.length && chars > PAGE_CHARS) break;
    items.push(item);
  }
  const next = first + items.length;
  const neighbour = (at: number) => (sections[at] ? { id: sections[at].id, name: clip(sections[at].name, 60) } : null);
  return {
    song: clip(song.title, 120),
    section: clip(section.name, 60),
    role: section.role,
    startSec: round(section.start),
    endSec: round(section.end),
    ...(section.notes || section.note ? { notes: clip(section.notes || section.note, 1500) } : {}),
    rev: sectionRev(timeline, section),
    grid: {
      kind: 'tempo',
      bpm: grid.bpm,
      bars: grid.bars,
      ...(grid.changes.length ? { changes: grid.changes } : {}),
    },
    previous: neighbour(index - 1),
    next: neighbour(index + 1),
    carriedIn: carriedInto(timeline, section, sections, view.palette),
    totalItems: all.length,
    ...(first ? { from: first } : {}),
    ...(next < all.length ? { nextFrom: next } : {}),
    items,
  };
}

export interface CueFilter {
  kind?: 'cue' | 'hit';
  row?: string;
  page?: number;
  search?: string;
}

/** How long each step of a look is, and which are dark. '' for a look with one step. */
export function stepsText(steps: readonly CueStep[] | undefined): string {
  if (!steps || steps.length < 2) return '';
  const dark = steps.flatMap((step, i) => (step.lights.length ? [] : [i]));
  const lengths = steps.length > 8 && new Set(steps.map((step) => step.beats)).size === 1 ? `${steps.length} x ${steps[0].beats}` : steps.map((step) => step.beats).join('+');
  const where = dark.map((i) => (i === 0 ? 'STARTS DARK' : i === steps.length - 1 ? 'ENDS DARK' : `step ${i + 1} DARK`));
  return [`steps of ${lengths} beats`, ...where].join(', ');
}

/** `steps` is what each look lights, by cue id. Without it the list has no step lengths. */
export function listCues(view: AgentView, filter: CueFilter, steps: Record<string, CueStep[]> = {}) {
  const { palette } = view;
  if (!palette) throw new AgentError('palette_not_loaded', "The venue's cues are still loading. Try again in a few seconds.");
  const search = (filter.search ?? '').trim().toLowerCase();
  const pages = palette.pages
    .filter((page) => page.index < CUE_PAGES && (!filter.page || page.index === filter.page - 1));
  const line = (tile: KohadaCue | KohadaHit) =>
    [
      tile.cueId, tile.name, `p${tile.page + 1}`,
      [...('behaviorSummary' in tile && tile.behaviorSummary ? [tile.behaviorSummary] : []), stepsText(steps[tile.cueId])].filter(Boolean).join(', ') || null,
      tile.fadeBeats ?? '?',
    ].filter((part) => part !== null).join(' | ');
  const pick = <T extends KohadaCue | KohadaHit>(tiles: T[]) =>
    tiles.filter((tile) => !tile.empty && tile.name).map((tile) => ({ tile, text: line(tile) }))
      .filter(({ text }) => !search || text.toLowerCase().includes(search));

  // Without the venue's asset the app shows a stand-in grid with made-up names.
  const note = palette.sourcePath ? {} : { note: "The venue's asset is not loaded. These are placeholder names, not real looks." };
  const pageNames = Object.fromEntries(pages.map((page) => [`p${page.index + 1}`, page.name]));
  if (filter.kind === 'hit') {
    const hits = pick(pages.flatMap((page) => page.hits)).map(({ text }) => text);
    return { ...note, count: hits.length, pages: pageNames, hits };
  }
  const found = pick(pages.flatMap((page) => page.cues)).filter(({ tile }) => !filter.row || ROW_META[tile.row]?.name === filter.row);
  const cues: Record<string, string[]> = {};
  for (const { tile, text } of found) (cues[ROW_META[tile.row]?.name ?? 'OTHER'] ??= []).push(text);
  return {
    ...note,
    count: found.length,
    pages: pageNames,
    cues,
    colors: COLOR_CHIPS.slice(0, 11).map((chip) => chip.name),
    speeds: SPEED_PRESETS.map((speed) => speed.name),
    fades: { snap: '0 beats', fast: '0.5 beats', slow: '8 beats', default: "the cue's own" } satisfies Record<(typeof FADE_NAMES)[number], string>,
  };
}

interface Finding {
  severity: 'error' | 'warning' | 'info';
  title: string;
  detail?: string;
  sec?: number;
  event?: TimelineEvent;
  fixInApp?: boolean;
}

/** WHITE, BLACKOUT and mutes that are never switched off, worded for the agent. Preflight's judgement. */
function leftOn(timeline: SongTimeline): Finding[] {
  return leftOnAtEnd(timeline.events, Number(timeline.song.duration || 0)).map(({ control, muteIndex, source }) => {
    const [name, severity, detail] =
      control === 'blackout' ? ['BLACKOUT', 'error' as const, 'The stage stays dark to the end of the song.']
      : control === 'white' ? ['WHITE', 'error' as const, 'The house lights stay on to the end of the song.']
      : [`Mute group ${muteIndex + 1}`, 'warning' as const, 'The group stays muted to the end of the song.'];
    return { severity, title: `${name} never switched off`, detail, sec: source.time, event: source, fixInApp: true };
  });
}

export function checkSong(view: AgentView, songId: unknown, maxIssues = MAX_ISSUES) {
  const item = findItem(view, songId);
  const song = item.kind === 'song';
  const timeline = songTimeline(item);
  const sections = sectionsOf(item);
  const byId = new Map(timeline.events.map((ev) => [ev.id, ev]));

  const findings: Finding[] = [];
  if (view.palette) {
    // It adds to a break's events: give it a copy.
    for (const issue of checkLighting({ ...item, events: [...(item.events ?? [])] }, view.palette) as Array<{ severity: 'error'; title: string; time?: number }>) {
      findings.push({ severity: issue.severity, title: issue.title, sec: issue.time, detail: song ? 'The venue has no look there, so nothing will change.' : undefined });
    }
  }
  if (song) {
    findings.push(...leftOn(timeline));
    for (const issue of validateShow(item as Partial<ShowData>, view.palette).issues) {
      if (issue.fixKind === 'close-toggle') continue;
      const about = issue.payload?.eventId ?? issue.payload?.cueId;
      findings.push({
        severity: issue.severity,
        title: issue.title,
        detail: issue.detail,
        sec: issue.time,
        event: typeof about === 'string' ? byId.get(about) : undefined,
        fixInApp: issue.fixable,
      });
    }
  }
  const rank = { error: 0, warning: 1, info: 2 };
  findings.sort((a, b) => rank[a.severity] - rank[b.severity] || (a.sec ?? 0) - (b.sec ?? 0));
  const count = (severity: Finding['severity']) => findings.filter((f) => f.severity === severity).length;

  return {
    title: clip(item.title, 120),
    ok: count('error') === 0 && count('warning') === 0,
    errors: count('error'),
    warnings: count('warning'),
    infos: count('info'),
    ...(view.palette ? {} : { note: "The venue's cues are still loading, so missing cues were not checked." }),
    ...(findings.length > maxIssues ? { shown: maxIssues } : {}),
    issues: findings.slice(0, maxIssues).map((finding) => {
      const section = finding.sec === undefined ? undefined : sections.find((s) => finding.sec! >= s.start && finding.sec! < s.end);
      const at: Position | undefined =
        finding.sec === undefined ? undefined : section ? sectionGrid(timeline, section).position(finding.sec) : { sec: round(finding.sec) };
      return {
        severity: finding.severity,
        title: finding.title,
        ...(finding.detail ? { detail: finding.detail } : {}),
        ...(section ? { section: section.name, sectionId: section.id } : {}),
        ...(at ? { at } : {}),
        ...(finding.event && timeline.handles.has(finding.event) ? { item: timeline.handles.get(finding.event) } : {}),
        ...(finding.fixInApp ? { ownerCanFixInPreflight: true } : {}),
      };
    }),
  };
}

/** Where show_in_app goes. */
export function placeToShow(view: AgentView, songId: unknown, sectionId: unknown) {
  const item = findItem(view, songId);
  if (sectionId === undefined) return { item, sec: 0, section: undefined };
  if (item.kind !== 'song') findSong(view, songId);
  const { section } = findSection(item, sectionId);
  return { item, sec: section.start, section: section.name };
}
