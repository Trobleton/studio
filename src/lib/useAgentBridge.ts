// Answers agent calls (electron/mcpServer.ts) from the show that is open in the editor.
//
// Most calls are reads. show_in_app moves the editor; write_section and undo_last_write change the
// open show, as the owner's own edits do (agent/agentRun.ts). None may start playback or send MIDI, so
// they are refused while anything is playing or being dragged. Nothing is saved to the project.

import { useEffect, useRef, useState } from 'react';
import type { MutableRefObject } from 'react';
import { toast } from 'sonner';
import type { AgentImage, AgentReply, AgentRequest, CueStep, KohadaShowAsset, ShowData, TimelineEvent } from '../types/kohada';
import { createAgentRun } from './agent/agentRun';
import type { AgentChange, AgentRun } from './agent/agentRun';
import { AgentError, checkSong, findItem, getShow, getSong, listCues, placeToShow, readSection } from './agent/readShow';
import type { AgentView, CueFilter } from './agent/readShow';
import { HOW_TO_READ, describeLooks, pickLooks, pictureNote } from './agent/viewCues';
import { drawCueSheet } from './cueSheet';

export interface AgentBridgeOptions {
  /** False until the app has finished opening the last show. Calls wait for it. */
  ready: boolean;
  show: ShowData;
  showRef: MutableRefObject<ShowData>;
  palette: KohadaShowAsset | null;
  projectOpen: boolean;
  dirty: boolean;
  /** Anything that has the rig: a song, the whole show, a break, or a paused rehearsal. */
  isPlaying: () => boolean;
  /** The playhead is being dragged. */
  isScrubbing: () => boolean;
  /** A song's audio is being prepared. Switching songs now would drop it. */
  isLoading: boolean;
  /** Shows an item with the playhead at `sec`. Must not stop, start or send anything. */
  showPlace: (itemId: string, sec: number) => void;
  /** Shows a song and replaces its events as one undo step. Returns the show before and after. */
  applyEdit: (itemId: string, sec: number, events: TimelineEvent[]) => { before: ShowData; after: ShowData };
  /** Ctrl+Z. */
  undo: () => void;
}

/** The show must be changed this long before the agent is told that the app did not answer. */
const COMMIT_MARGIN_MS = 500;

/** True while a mouse button or a drag is down anywhere in the window. */
function watchPointer(): { down: () => boolean; stop: () => void } {
  let down = false;
  const set = (value: boolean) => () => {
    down = value;
  };
  const listeners: Array<[string, () => void]> = [
    ['pointerdown', set(true)],
    ['pointerup', set(false)],
    // A drag of a cue from the palette cancels the pointer and goes on as a drag.
    ['pointercancel', set(false)],
    ['dragstart', set(true)],
    ['dragend', set(false)],
    ['drop', set(false)],
    ['blur', set(false)],
  ];
  for (const [type, listener] of listeners) window.addEventListener(type, listener, true);
  return {
    down: () => down,
    stop: () => {
      for (const [type, listener] of listeners) window.removeEventListener(type, listener, true);
    },
  };
}

/** For everything that moves the editor or changes the show. */
function refuseIfBusy(options: AgentBridgeOptions, itemId: string, dragging: boolean) {
  if (options.isPlaying()) {
    throw new AgentError('playing', 'Something is playing in the app. Nothing was done. Try again when it has stopped, or ask the owner to stop it.');
  }
  if (dragging || options.isScrubbing()) {
    throw new AgentError('owner_editing', 'The owner is dragging something in the editor. Nothing was done. Try again in a few seconds.');
  }
  if (options.isLoading && options.showRef.current.activeItemId !== itemId) {
    throw new AgentError('app_busy', 'The app is preparing a song. Nothing was done. Try again in a few seconds.');
  }
}

/** Once the editor has drawn it. The timeline only follows the playhead by itself while playing. */
function scrollToPlayhead() {
  setTimeout(() => {
    document.querySelector('.playhead-line')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, 100);
}

function showInApp(options: AgentBridgeOptions, view: AgentView, args: Record<string, unknown>, dragging: boolean) {
  const { item, sec, section } = placeToShow(view, args.songId, args.sectionId);
  refuseIfBusy(options, item.id, dragging);
  options.showPlace(item.id, sec);
  scrollToPlayhead();
  return { shown: item.title, ...(section ? { section } : {}), sec, playing: false };
}

/** What these looks light, step by step. Extra: without it the lists and pictures still help. */
async function cueSteps(ids: string[]): Promise<Record<string, CueStep[]>> {
  try {
    return (await window.kohadaAPI?.readCueSteps?.(ids)) ?? {};
  } catch (error) {
    console.error('Cue steps:', error);
    return {};
  }
}

async function viewCues(view: AgentView, names: unknown): Promise<{ result: unknown; image?: AgentImage }> {
  const looks = pickLooks(view, names);
  const steps = await cueSteps(looks.map((look) => look.cueId));
  const sheet = await drawCueSheet(looks.map((look) => ({ cueId: look.cueId, name: look.name, sprite: look.sprite, note: pictureNote(steps[look.cueId]) })));
  const drawn = looks.map((look) => (sheet && !sheet.missing.includes(look.cueId) ? look : { ...look, sprite: null }));
  return {
    result: { howToRead: sheet ? HOW_TO_READ : 'The app has no diagrams for these looks, so there is no picture. Go by the words.', looks: describeLooks(drawn, steps) },
    image: sheet?.image,
  };
}

const count = (n: number, word: string) => (n ? [`${n} ${word}`] : []);
/** "3 added, 7 removed" */
export const changeCounts = (change: AgentChange) =>
  [...count(change.added, 'added'), ...count(change.changed, 'changed'), ...count(change.removed, 'removed')].join(', ');

/** Returns what the agent changed since the app started, oldest first. */
export function useAgentBridge(options: AgentBridgeOptions): AgentChange[] {
  const [changes, setChanges] = useState<AgentChange[]>([]);
  const runRef = useRef<AgentRun | null>(null);
  const { show } = options;
  useEffect(() => runRef.current?.watch(show), [show]);

  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  const { ready } = options;
  useEffect(() => {
    const api = window.kohadaAPI;
    if (!ready || !api?.answerAgent || !api.sendAgentReply) return undefined;
    const pointer = watchPointer();
    const cancelled = new Set<number>();
    const getView = (): AgentView => {
      const now = latest.current;
      return {
        show: now.showRef.current,
        palette: now.palette,
        projectOpen: now.projectOpen,
        dirty: now.dirty,
        playing: now.isPlaying(),
      };
    };
    const run = createAgentRun(
      {
        view: getView,
        refuseIfBusy: (itemId) => refuseIfBusy(latest.current, itemId, pointer.down()),
        saveVersion: async (version, name) => {
          if (!api.saveVersion) throw new Error('No Show history');
          await api.saveVersion(version, name);
        },
        commit: (itemId, sec, events) => {
          const shows = latest.current.applyEdit(itemId, sec, events);
          scrollToPlayhead();
          return shows;
        },
        undo: (itemId) => {
          const now = latest.current;
          // On its song first: undoing across songs stops playback, which sends MIDI.
          if (now.showRef.current.activeItemId !== itemId) now.showPlace(itemId, 0);
          now.undo();
        },
      },
      setChanges
    );
    runRef.current = run;

    const announce = (change: AgentChange) =>
      toast(`The agent changed ${change.section} in ${change.song}: ${changeCounts(change)}`, {
        id: `agent-${change.id}`,
        duration: 10_000,
        action: {
          label: 'Undo',
          onClick: () => {
            run.undo(async () => {}, change.id).catch((error) => {
              toast.error(error instanceof AgentError && error.code !== 'nothing_to_undo' ? 'Stop playback first, then undo.' : 'Something else changed since. Use Ctrl+Z.');
            });
          },
        },
      });

    const answer = async (request: AgentRequest): Promise<AgentReply | null> => {
      const { id, tool, args } = request;
      // Too late: the agent was told that nothing happened.
      if (cancelled.has(id) || Date.now() > request.deadline) return null;
      // The main process knows for certain: its cancellation can arrive just after our timer.
      const stillWanted = async () => {
        const waiting = await api.isAgentCallWaiting?.(id);
        if (cancelled.has(id) || waiting === false) throw new AgentError('cancelled', 'The request was cancelled. Nothing was written.');
        if (Date.now() > request.deadline - COMMIT_MARGIN_MS) throw new AgentError('app_busy', 'This took too long. Nothing was written. Try again.');
      };
      const view = getView();
      let song: string | undefined;
      let image: AgentImage | undefined;
      try {
        if (args.songId !== undefined) song = findItem(view, args.songId).title;
        const act = async () => {
          switch (tool) {
            case 'get_show':
              return getShow(view);
            case 'get_song':
              return getSong(view, args.songId);
            case 'read_section':
              return readSection(view, args.songId, args.sectionId, args.from);
            case 'list_cues':
              return listCues(view, args as CueFilter, await cueSteps(view.palette?.pages.flatMap((page) => [...page.cues, ...page.hits]).map((tile) => tile.cueId) ?? []));
            case 'view_cues': {
              const seen = await viewCues(view, args.cues);
              image = seen.image;
              return seen.result;
            }
            case 'check_song':
              return checkSong(view, args.songId);
            case 'show_in_app':
              await stillWanted();
              return showInApp(latest.current, getView(), args, pointer.down());
            case 'write_section': {
              const { result, change } = await run.write(args, stillWanted);
              if (change) announce(change);
              return result;
            }
            case 'undo_last_write':
              return run.undo(stillWanted);
          }
        };
        const result = await act();
        return { id, ok: true, result, song, ...(image ? { image } : {}) };
      } catch (error) {
        if (error instanceof AgentError) return { id, ok: false, failure: error.failure, song };
        console.error('Agent call:', error);
        return { id, ok: false, failure: { error: 'internal_error', message: 'Show Studio could not answer this call.' }, song };
      }
    };

    // One call at a time, so a read never sees half of a write. Each waits a turn first, so that
    // React has put the last change on screen.
    let queue: Promise<void> = Promise.resolve();
    const stop = api.answerAgent(
      (request) => {
        queue = queue
          .then(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
          .then(() => answer(request))
          .then((reply) => {
            if (reply) api.sendAgentReply?.(reply);
          });
      },
      (id) => {
        cancelled.add(id);
        setTimeout(() => cancelled.delete(id), 60_000);
      }
    );
    return () => {
      stop();
      runRef.current = null;
      pointer.stop();
    };
  }, [ready]);

  return changes;
}
