// What view_cues says about each look, next to the picture from cueSheet.ts. The diagram shows the
// first step of a look only, so what comes after it is told in words.

import type { CueStep, KohadaCue, KohadaHit } from '../../types/kohada';
import { ROW_META } from '../kohadaMidi';
import { AgentError, CUE_PAGES, stepsText } from './readShow';
import type { AgentView } from './readShow';
import { closest, findTile } from './validateSection';

type Tile = KohadaCue | KohadaHit;

/** As many as stay readable in one picture. */
export const MAX_LOOKS = 12;
/** Steps told for each look. More are cut in the middle: the last one is what a one-shot stays on. */
const MAX_STEPS = 6;

export const HOW_TO_READ =
  'Seen from the crowd towards the stage: the left of the picture is the left of the room, and the outline is the floor, with the stage edge at its top. ' +
  'Thin lines are spot beams, soft cones are wash beams, dots, bars and small ovals are fixtures that light up without a visible beam (pars, bars, lines, strobes, blinders). ' +
  'Laser beams are NOT drawn, only a few small dots where the lasers hang, so a laser look seems much emptier than it is: read "steps". ' +
  'Thin curves with an arrow show how beams move. Dim lines are dim lights: every diagram has the same exposure. ' +
  'For a look with steps, the diagram is step 1, with a very faint outline of step 2: read "steps" for the rest. The percentages there are brightness. ' +
  'A look held for less than step 1 lasts only ever shows step 1. ' +
  'The colors are the look\'s own, seen with color OFF. A color item replaces them, on HITs too. Only blinders keep their warm white. ' +
  'A HIT replaces the look under it while it is held, then fades to dark over one beat, and then the look is back.';

/** The tiles for these names, each once. Throws an AgentError with every name that is not a look. */
export function pickLooks(view: AgentView, names: unknown): Tile[] {
  const { palette } = view;
  if (!palette) throw new AgentError('palette_not_loaded', "The venue's cues are still loading. Try again in a few seconds.");
  if (!palette.sourcePath) {
    throw new AgentError('palette_not_loaded', "The venue's asset is not loaded, so there are no real looks to show. Ask the owner to choose it in the app.");
  }
  const all: Tile[] = palette.pages.filter((page) => page.index < CUE_PAGES).flatMap((page) => [...page.cues, ...page.hits]).filter((tile) => !tile.empty && tile.name);
  const out: Tile[] = [];
  const problems: string[] = [];
  for (const name of (names as string[]).map(String)) {
    const tile = findTile(all, name);
    if (!tile) problems.push(`No look "${name.slice(0, 80)}".${closest(name, all.map((entry) => ({ id: entry.cueId, name: entry.name })))}`);
    else if (!out.includes(tile)) out.push(tile);
  }
  if (problems.length) {
    throw new AgentError('unknown_cue', problems.join(' '), problems.map((message) => ({ error: 'unknown_cue', message })));
  }
  return out;
}

/** A later step in full is long and mostly the same as the one before, so only what differs is told. */
function change(before: string[], now: string[]): string {
  if (!now.length) return 'all dark';
  if (!before.length) return now.join('; ');
  const kind = (part: string) => part.replace(/^some /, '').split(/ \(|:/)[0];
  const changed = now.filter((part) => !before.includes(part));
  const gone = before.filter((part) => !now.some((other) => kind(other) === kind(part))).map((part) => `${kind(part)} off`);
  if (!changed.length && !gone.length) return 'same lights and colors, aimed or placed differently';
  return `${changed.length + gone.length < now.length ? 'as before, but ' : ''}${[...changed, ...gone].join('; ')}`;
}

const kindOf = (tile: Tile): tile is KohadaCue => 'slot' in tile;

function behaviour(tile: Tile, steps: CueStep[]): string {
  if (steps.length < 2) return kindOf(tile) ? 'one look that stays' : 'one look while it is held';
  const what = stepsText(steps);
  return kindOf(tile) && tile.sequenceLoop ? `${what}, repeating` : `${what}, then ${steps[steps.length - 1].lights.length ? 'stays on the last' : 'stays dark'}`;
}

/** On the picture itself, because a still of step 1 looks like the whole look. '' for a look with one step. */
export function pictureNote(steps: readonly CueStep[] | undefined): string {
  if (!steps || steps.length < 2) return '';
  const total = Number(steps.reduce((sum, step) => sum + step.beats, 0).toFixed(2));
  const dark = steps[0].lights.length ? (steps[steps.length - 1].lights.length ? '' : ', ENDS DARK') : ', STARTS DARK';
  return `step 1 of ${steps.length}: ${steps[0].beats} of ${total} beats${dark}`;
}

/** The words for each look, numbered as in the picture. */
export function describeLooks(tiles: readonly Tile[], steps: Record<string, CueStep[]>) {
  return tiles.map((tile, i) => {
    const own = steps[tile.cueId] ?? [];
    const told = own.map((step, k) => `${k + 1}${step.beats ? ` (${step.beats} beats)` : ''}: ${k ? change(own[k - 1].lights, step.lights) : step.lights.join('; ') || 'all dark'}`);
    const cut = told.length > MAX_STEPS ? [...told.slice(0, MAX_STEPS - 1), `... ${told.length - MAX_STEPS} more ...`, told[told.length - 1]] : told;
    return {
      n: i + 1,
      cue: tile.cueId,
      name: tile.name,
      kind: kindOf(tile) ? 'cue' : 'hit',
      page: tile.page + 1,
      ...(kindOf(tile) ? { row: ROW_META[tile.row]?.name, fadeBeats: tile.fadeBeats } : {}),
      ...(own.length ? { behavior: behaviour(tile, own), steps: cut } : kindOf(tile) ? { behavior: tile.behaviorSummary } : {}),
      ...(tile.sprite ? {} : { noDiagram: true }),
    };
  });
}
