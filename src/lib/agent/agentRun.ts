// The agent's writes: when a checkpoint is due, the last checks before a change goes in, and undoing.
// A run is everything the agent does for one request, as far as that can be told from here: it ends
// when the reason changes, the owner edits, another show is opened, or nothing was written for a
// while. No UI: the app
// gives it the open show and a way to change it.

import type { ShowData, ShowItem, SongSection, TimelineEvent } from '../../types/kohada';
import { compileSection, where } from './compileSection';
import type { CompiledSection } from './compileSection';
import { AgentError, checkSong, clip, findSection, findSong } from './readShow';
import type { AgentView } from './readShow';
import { sectionRev, songTimeline } from './sectionItems';
import type { AgentItemInput } from './validateSection';

const RUN_PAUSE_MS = 15 * 60_000;
const MAX_CHANGES = 30;
/** The name field of Show history allows this many characters. */
const MAX_NAME = 80;

export interface AgentHost {
  view(): AgentView;
  /** Throws an AgentError when the show must not be changed now: playing, dragging, loading. */
  refuseIfBusy(itemId: string): void;
  /** Saves a named version in Show history. */
  saveVersion(show: ShowData, name: string): Promise<unknown>;
  /** One undo step: shows the song and replaces its events. Returns the show before and after. */
  commit(itemId: string, sec: number, events: TimelineEvent[]): { before: ShowData; after: ShowData };
  /** Takes back the last undo step, which is in this song. */
  undo(itemId: string): void;
  now?(): number;
}

/** One write, for the Agent panel. */
export interface AgentChange {
  id: number;
  time: number;
  songId: string;
  song: string;
  section: string;
  reason: string;
  added: number;
  changed: number;
  removed: number;
  checkpoint: string;
  undone?: boolean;
  before: ShowData;
  after: ShowData;
}

export interface WriteArgs {
  songId?: unknown;
  sectionId?: unknown;
  expectedRev?: unknown;
  items?: unknown;
  reason?: unknown;
  dryRun?: unknown;
}

/** Rejects when the call must not have an effect any more. */
type StillWanted = () => Promise<void>;

const eventsOf = (show: ShowData, songId: string) => show.items?.find((item) => item.id === songId)?.events;
/** The show's content is the one it was: only what is on screen may differ. */
const sameShow = (a: ShowData, b: ShowData) => a.id === b.id && a.items === b.items && a.title === b.title;

/** Problems check_song finds now and did not find before. */
function newFindings(view: AgentView, song: ShowItem, events: TimelineEvent[]): string[] {
  const issues = (item: ShowItem) =>
    checkSong({ ...view, show: { ...view.show, items: [item] } }, item.id, 1000).issues.filter((issue) => issue.severity !== 'info');
  const seen = new Map<string, number>();
  const key = (issue: { title: string; sectionId?: string }) => `${issue.title}|${issue.sectionId ?? ''}`;
  for (const issue of issues(song)) seen.set(key(issue), (seen.get(key(issue)) ?? 0) + 1);
  return issues({ ...song, events })
    .filter((issue) => {
      const left = seen.get(key(issue)) ?? 0;
      seen.set(key(issue), left - 1);
      return left <= 0;
    })
    .slice(0, 8)
    .map((issue) => {
      const at = issue.at ? ` at ${where(issue.at)}` : '';
      return `check_song now finds: ${issue.title}${issue.section ? ` in ${issue.section}${at}` : ''}`;
    });
}

export function createAgentRun(host: AgentHost, onChanges: (changes: AgentChange[]) => void) {
  const now = () => host.now?.() ?? Date.now();
  let run: { show: ShowData; reason: string; checkpoint: string; at: number } | null = null;
  let changes: AgentChange[] = [];
  let last: { key: string; rev: string; result: Record<string, unknown> } | null = null;
  let nextId = 1;

  const publish = (next: AgentChange[]) => {
    changes = next.slice(-MAX_CHANGES);
    onChanges(changes);
  };

  const plan = (view: AgentView, args: WriteArgs) => {
    const song = findSong(view, args.songId);
    const { section, index, sections } = findSection(song, args.sectionId);
    const { palette } = view;
    if (!palette) throw new AgentError('palette_not_loaded', "The venue's cues are still loading. Try again in a few seconds.");
    if (!palette.sourcePath) {
      throw new AgentError('palette_not_loaded', "The venue's asset is not loaded, so there is no way to tell which looks exist. Ask the owner to choose it in the app.");
    }
    const rev = sectionRev(songTimeline(song), section);
    if (last && last.rev === rev && last.key === keyOf(args)) return { done: last.result };
    if (args.expectedRev !== rev) {
      throw new AgentError(
        'conflict',
        `"${clip(section.name, 60)}" is not what you read: it was edited since, by the owner or by you, or a write to an earlier section changed the tempo it starts with, and with it its bars and beats. Nothing was written. Call read_section again and work from its items, grid and rev.`
      );
    }
    const compiled = compileSection(song, section, sections[index + 1] ?? null, palette, args.items as AgentItemInput[]);
    return { song, section, compiled };
  };

  const describe = (view: AgentView, song: ShowItem, compiled: CompiledSection) => ({
    added: compiled.added,
    changed: compiled.changed,
    removed: compiled.removed,
    carry: compiled.carry,
    warnings: [...compiled.warnings, ...newFindings(view, song, compiled.events)],
  });

  async function write(args: WriteArgs, stillWanted: StillWanted): Promise<{ result: Record<string, unknown>; change?: AgentChange }> {
    const view = host.view();
    if (args.dryRun === true) {
      const planned = plan(view, args);
      if (planned.done) return { result: { ...planned.done, alreadyApplied: true } };
      return { result: { ok: true, dryRun: true, ...describe(view, planned.song, planned.compiled), note: 'Nothing was written.' } };
    }
    host.refuseIfBusy(String(args.songId));
    const planned = plan(view, args);
    if (planned.done) return { result: { ...planned.done, alreadyApplied: true } };
    const { song, section, compiled } = planned;
    const report = describe(view, song, compiled);
    if (!compiled.added && !compiled.changed && !compiled.removed) {
      return { result: { ok: true, rev: args.expectedRev, ...report, note: 'The section is already exactly this. Nothing was written.' } };
    }

    const reason = clip(String(args.reason ?? '').replace(/\s+/g, ' '), 200) || `${song.title}, ${section.name}`;
    if (!run || run.reason !== reason || !sameShow(run.show, view.show) || now() - run.at > RUN_PAUSE_MS) {
      const name = `Before agent: ${reason}`;
      const checkpoint = name.length > MAX_NAME ? `${name.slice(0, MAX_NAME - 1)}…` : name;
      try {
        await host.saveVersion(view.show, checkpoint);
      } catch (error) {
        console.error('Agent checkpoint:', error);
        throw new AgentError('checkpoint_failed', 'The checkpoint could not be saved in Show history, so nothing was written. Tell the owner.');
      }
      // Kept even if this write stops here: the retry starts from the same show.
      run = { show: view.show, reason, checkpoint, at: now() };
    }

    // Saving took a moment. Is all of it still true? From here to the commit nothing waits.
    await stillWanted();
    if (!sameShow(host.view().show, view.show)) {
      throw new AgentError('conflict', 'The owner changed the show just now. Nothing was written. Call read_section again.');
    }
    host.refuseIfBusy(song.id);
    const { before, after } = host.commit(song.id, section.start, compiled.events);

    const { checkpoint } = run;
    run = { show: after, reason, checkpoint, at: now() };
    const { added, changed, removed } = compiled;
    const change: AgentChange = {
      id: nextId++, time: now(), songId: song.id, song: song.title, section: section.name, reason, added, changed, removed, checkpoint, before, after,
    };
    publish([...changes, change]);
    const written = after.items?.find((item) => item.id === song.id) as ShowItem;
    const rev = sectionRev(songTimeline(written), findSection(written, section.id).section as SongSection);
    const result = { ok: true, rev, ...report, checkpoint };
    last = { key: keyOf(args), rev, result };
    return { result, change };
  }

  /** The change that Ctrl+Z would take back now, if it is the agent's. */
  const lastOwn = (show: ShowData) => {
    const change = [...changes].reverse().find((entry) => !entry.undone);
    return change && sameShow(change.after, show) ? change : null;
  };

  async function undo(stillWanted: StillWanted, id?: number): Promise<Record<string, unknown>> {
    await stillWanted();
    const { show } = host.view();
    const change = lastOwn(show);
    if (!change || (id !== undefined && change.id !== id)) {
      const reason = changes.some((entry) => !entry.undone)
        ? 'The last change in the show is not yours: the owner edited, undid it or opened something else. Nothing was undone. The checkpoint is in Show history.'
        : 'There is no write of yours to undo.';
      throw new AgentError('nothing_to_undo', reason);
    }
    host.refuseIfBusy(change.songId);
    host.undo(change.songId);
    // Still the same run: the show is one of its own earlier states.
    if (run) run = { ...run, show: change.before, at: now() };
    last = null;
    publish(changes.map((entry) => (entry === change ? { ...entry, undone: true } : entry)));
    return { ok: true, undone: { song: change.song, section: change.section, reason: change.reason }, note: 'The section is as it was before that write. Its rev changed back too.' };
  }

  /** Call when the show changed: notices the owner's own undo and redo. */
  function watch(show: ShowData): void {
    const next = changes.map((entry) => {
      const list = changes.filter((other) => other.songId === entry.songId);
      const events = eventsOf(show, entry.songId);
      if (!events) return entry;
      const back = list.findIndex((other) => eventsOf(other.before, other.songId) === events);
      const forth = list.findIndex((other) => eventsOf(other.after, other.songId) === events);
      if (back < 0 && forth < 0) return entry;
      const applied = forth >= 0 ? forth + 1 : back;
      const undone = list.indexOf(entry) >= applied;
      return undone === !!entry.undone ? entry : { ...entry, undone };
    });
    if (next.some((entry, i) => entry !== changes[i])) publish(next);
  }

  return { write, undo, watch };
}

const keyOf = (args: WriteArgs) => JSON.stringify([args.songId, args.sectionId, args.expectedRev, args.items]);

export type AgentRun = ReturnType<typeof createAgentRun>;
