// Sending shows and songs to other people and bringing their edits back.
// Files are made, checked and unpacked in the main process (electron/shareIpc.ts);
// this holds the dialogs and the order of steps around the editor's state.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { MissingAudioDialog, ReceiveDialog, SendDialog, type ReceiveMode, type SendOptions } from '../components/ShareDialogs';
import { fileNameOf, formatBytes, splitProject, type LibraryEntry } from './projectSession';
import type {
  FoundAudio, KohadaShowAsset, MissingAudio, ShareEstimate, ShareInfo, ShowData, SongAction, SongPlan,
} from '../types/kohada';

const NAME_KEY = 'kohada_share_name';
const WARN_MS = 12000;

export interface ShareOptions {
  show: ShowData;
  showRef: React.MutableRefObject<ShowData>;
  projectDir: string | null;
  savedShows: LibraryEntry[];
  kohadaShow: KohadaShowAsset | null;
  saveProject: () => Promise<boolean>;
  /** Opens a launcher entry in the editor; false when the user kept what was open. */
  openEntry: (entry: LibraryEntry) => Promise<boolean>;
  refreshLibrary: () => Promise<unknown>;
  /** Puts a changed show in the editor as one undoable step. Returns what was put there. */
  applyEdit: (next: ShowData) => ShowData;
  undo: () => void;
}

interface Sending {
  kind: 'project' | 'song';
  show: ShowData;
  songId?: string;
  title: string;
  estimate: ShareEstimate | null;
}

interface Receiving {
  token: string;
  info: ShareInfo;
  plans: SongPlan[] | null;
  palette: string[];
  mode: ReceiveMode;
  /** Counts comparisons: the dialog's choices start over with each one. */
  round: number;
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What identifies the looks of a palette, for "is yours the same as theirs". */
const looksOf = (asset: KohadaShowAsset | null) =>
  JSON.stringify((asset?.pages ?? []).map((page) => [page.cues, page.hits].map((tiles) => (tiles ?? []).map((tile) => (tile.empty ? '' : tile.cueId)))));

export function useShare(options: ShareOptions) {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [sending, setSending] = useState<Sending | null>(null);
  const [receiving, setReceiving] = useState<Receiving | null>(null);
  const [missing, setMissing] = useState<MissingAudio[] | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const roundRef = useRef(0);

  const run = useCallback(async (action: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      await action();
    } catch (error) {
      toast.error(`Sharing failed: ${messageOf(error)}`, { duration: WARN_MS });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, []);

  /** The palette the show is programmed against, or null for the nameless generic grid. */
  const realPalette = () => {
    const asset = optionsRef.current.kohadaShow as (KohadaShowAsset & { fromShare?: boolean }) | null;
    return asset && (asset.sourcePath || asset.fromShare) ? asset : null;
  };

  // ---- Sending ----

  const send = useCallback((kind: 'project' | 'song', target: ShowData, songId?: string) => {
    const api = window.kohadaAPI;
    if (!api?.shareEstimate) return;
    const { show } = splitProject(target as LibraryEntry);
    const title = (kind === 'song' ? show.items?.find((item) => item.id === songId)?.title : show.title) || 'Untitled';
    setSending({ kind, show, songId, title, estimate: null });
    api.shareEstimate(show, songId).then(
      (estimate) => setSending((prev) => (prev?.show === show ? { ...prev, estimate } : prev)),
      (error) => {
        setSending(null);
        toast.error(`Could not read the show: ${messageOf(error)}`);
      }
    );
  }, []);

  const confirmSend = ({ includeAudio, from, note }: SendOptions) => run(async () => {
    if (!sending) return;
    try {
      localStorage.setItem(NAME_KEY, from);
    } catch {}
    const asset = realPalette();
    const res = await window.kohadaAPI!.shareExport!({
      kind: sending.kind, show: sending.show, songId: sending.songId, includeAudio, from, note,
      palette: asset ? { showName: asset.showName, pages: asset.pages } : null,
    });
    if (res.status === 'canceled') return;
    if (res.status === 'error' || !res.path) {
      toast.error(res.message || 'Could not save the file.', { duration: WARN_MS });
      return;
    }
    setSending(null);
    toast.success(`Ready to send: ${fileNameOf(res.path)} (${formatBytes(res.bytes ?? 0)})`, {
      duration: WARN_MS,
      description: includeAudio && res.withoutAudio?.length ? `Sent without audio: ${res.withoutAudio.join(', ')}` : undefined,
      action: { label: 'Show file', onClick: () => void window.kohadaAPI?.shareReveal?.() },
    });
  });

  // ---- Receiving ----

  /** Compares the opened file with the show that is in the editor right now. */
  const compare = useCallback(async (token: string, info: ShareInfo, wanted?: ReceiveMode) => {
    const { showRef } = optionsRef.current;
    const current = showRef.current;
    let plans: SongPlan[] | null = null;
    let palette: string[] = [];
    if (current.items?.length) {
      const asset = realPalette();
      const res = await window.kohadaAPI!.sharePlan!(token, current, asset ? { pages: asset.pages } : null);
      if (res.status === 'error') throw new Error(res.message);
      ({ songs: plans, palette } = res);
    }
    const belongs = info.origin.showId === current.id || !!plans?.some((plan) => plan.match?.by === 'id');
    setReceiving({ token, info, plans, palette, round: ++roundRef.current, mode: plans && (wanted === 'songs' || belongs) ? 'songs' : 'project' });
  }, []);

  /** Asks for a .kproject / .ksong file (or takes a dropped one) and shows what is in it. */
  const open = useCallback((filePath?: string) => run(async () => {
    const res = await window.kohadaAPI!.shareOpen!(filePath);
    if (res.status === 'canceled') return;
    if (res.status === 'error' || !res.token || !res.info) {
      toast.error(res.message || 'Could not open the file.', { duration: WARN_MS });
      return;
    }
    await compare(res.token, res.info);
  }), [run, compare]);

  const checkMissing = useCallback(async (always: boolean) => {
    const list = (await window.kohadaAPI?.listMissingAudio?.(optionsRef.current.showRef.current)) ?? [];
    if (!always && !list.length) return;
    // The dialog explains it better than the editor's "Failed to load audio" message.
    if (!always) toast.dismiss();
    setMissing(list);
  }, []);

  const create = () => run(async () => {
    if (!receiving) return;
    const res = await window.kohadaAPI!.shareCreateProject!(receiving.token);
    if (res.status === 'canceled') return;
    if (res.status === 'error' || !res.show) {
      toast.error(res.message || 'Could not create the project.', { duration: WARN_MS });
      return;
    }
    const entry = res.show as LibraryEntry;
    setReceiving(null);
    if (await optionsRef.current.openEntry(entry)) {
      await checkMissing(false);
      toast.success(`Opened "${entry.title}"`, { description: entry.projectDir });
    } else {
      await optionsRef.current.refreshLibrary();
      toast(`"${entry.title}" was created and is listed under Saved Shows.`);
    }
  });

  const importSongs = (choices: Array<{ songId: string; action: SongAction; targetId: string | null }>) => run(async () => {
    const { showRef, projectDir, applyEdit } = optionsRef.current;
    if (!receiving || !projectDir) return;
    const api = window.kohadaAPI!;
    const before = showRef.current;
    // The way back that survives closing the app. No checkpoint, no import.
    await api.saveVersion!(before, `Before importing ${receiving.info.title}`.slice(0, 60) + (receiving.info.from ? ` from ${receiving.info.from}`.slice(0, 40) : ''));
    const res = await api.shareApply!(receiving.token, before, projectDir, choices);
    if (res.status === 'error' || !res.show) {
      toast.error(res.message || 'Could not import the song.', { duration: WARN_MS });
      return;
    }
    if (showRef.current !== before) {
      toast.error('The show changed while importing, so nothing was imported. Try again.', { duration: WARN_MS });
      return;
    }
    const applied = applyEdit(res.show);
    setReceiving(null);
    const parts = [
      res.replaced?.length && `${res.replaced.length} replaced`,
      res.added?.length && `${res.added.length} added`,
    ].filter(Boolean).join(', ');
    toast.success(`Imported from "${receiving.info.title}": ${parts}. Press Ctrl+S to keep it.`, {
      duration: WARN_MS,
      action: {
        label: 'Undo',
        onClick: () => {
          if (optionsRef.current.showRef.current.items === applied.items) optionsRef.current.undo();
          else toast('You have edited the show since. Use Ctrl+Z, or restore the checkpoint in Show history.');
        },
      },
    });
    await checkMissing(false);
  });

  const { show, savedShows, projectDir } = options;
  const origin = receiving && receiving.info.origin.showId !== show.id && !receiving.plans?.some((plan) => plan.match?.by === 'id')
    ? savedShows.find((entry) => entry.id === receiving.info.origin.showId) ?? null
    : null;

  const openOrigin = () => run(async () => {
    if (receiving && origin && (await optionsRef.current.openEntry(origin))) await compare(receiving.token, receiving.info, 'songs');
  });

  const saveFirst = () => run(async () => {
    if (receiving && (await optionsRef.current.saveProject())) await compare(receiving.token, receiving.info, 'songs');
  });

  // ---- Missing audio ----

  const relink = (songId?: string) => run(async () => {
    const { showRef, projectDir: dir, applyEdit } = optionsRef.current;
    const res = await window.kohadaAPI!.findMissingAudio!(showRef.current, dir, songId);
    if (res.status === 'canceled') return;
    if (res.status === 'error') {
      toast.error(res.message || 'Could not link the audio.', { duration: WARN_MS });
      return;
    }
    if (!res.found.length) {
      toast('None of the missing songs were found in that folder.');
      return;
    }
    const byId = new Map<string, FoundAudio>(res.found.map((entry) => [entry.songId, entry]));
    const current = showRef.current;
    applyEdit({
      ...current,
      items: (current.items ?? []).map((item) => {
        const file = byId.get(item.id);
        if (!file) return item;
        const review = !file.exact && (item.events ?? []).length > 0;
        return { ...item, audioPath: file.path, audioName: file.name, ...(review ? { cuesNeedReview: true } : {}) };
      }),
    });
    const loose = res.found.filter((entry) => !entry.exact).length;
    toast.success(`Found the audio of ${res.found.length} song${res.found.length === 1 ? '' : 's'}. Press Ctrl+S to keep it.`, {
      duration: WARN_MS,
      description: loose ? `${loose} may be a different recording: check that the cues still line up.` : undefined,
    });
    await checkMissing(true);
  });

  // ---- Light palette of a received project ----

  const loadPalette = useCallback(async (dir: string | null): Promise<KohadaShowAsset | null> =>
    (dir && (await window.kohadaAPI?.sharePalette?.(dir))) || null, []);

  let savedName = '';
  try {
    savedName = localStorage.getItem(NAME_KEY) || '';
  } catch {}

  const dialogs = (
    <>
      {sending && (
        <SendDialog kind={sending.kind} title={sending.title} estimate={sending.estimate} initialFrom={savedName}
          busy={busy} onSend={confirmSend} onClose={() => setSending(null)} />
      )}
      {receiving && (
        <ReceiveDialog key={receiving.round} info={receiving.info} plans={receiving.plans} palette={receiving.palette}
          showTitle={show.title} hasProject={!!projectDir} originHint={origin?.title ?? null} initialMode={receiving.mode} busy={busy}
          onOpenOrigin={openOrigin} onSaveProject={saveFirst} onCreate={create} onImport={importSongs} onClose={() => setReceiving(null)} />
      )}
      {missing && (
        <MissingAudioDialog missing={missing} busy={busy} onSearch={() => relink()} onPick={(songId) => relink(songId)}
          onClose={() => setMissing(null)} />
      )}
    </>
  );

  return { send, open, findMissing: () => void checkMissing(true), loadPalette, looksOf, dialogs };
}

/** True for a file this feature opens. */
export const isSharedFile = (name: string) => /\.(kproject|ksong)$/i.test(name);
