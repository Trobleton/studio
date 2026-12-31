// Renderer-side mirror of the main process' playlist download state.
//
// It lives at module level (not in a component) so a download that keeps
// running after its dialog is closed, or after the Setlist view is left, still
// reports progress and its result.

import { useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import type { PlaylistDownloadEvent, PlaylistDownloadState } from '../types/kohada';

export interface PlaylistDownloadSnapshot {
  ready: boolean;
  state: PlaylistDownloadState | null;
  lastDestination: string;
  toolsDir: string;
}

let snapshot: PlaylistDownloadSnapshot = {
  ready: false,
  state: null,
  lastDestination: '',
  toolsDir: '',
};
const listeners = new Set<() => void>();
let started = false;
let dialogVisible = false;

function publish(next: Partial<PlaylistDownloadSnapshot>): void {
  snapshot = { ...snapshot, ...next };
  for (const listener of listeners) listener();
}

export function isPlaylistRunActive(state: PlaylistDownloadState | null): boolean {
  return (
    !!state &&
    (state.phase === 'preparing' ||
      state.phase === 'listing' ||
      state.phase === 'downloading' ||
      state.phase === 'cancelling')
  );
}

function announceFinish(state: PlaylistDownloadState): void {
  // The open dialog already shows the result; only speak up when it is hidden.
  if (dialogVisible) return;
  const openFolder = {
    label: 'Open folder',
    onClick: () => void window.kohadaAPI?.openPlaylistDestination?.(),
  };
  if (state.phase === 'done') {
    const failed = state.tracks.filter((t) => t.status === 'failed').length;
    const text = `Playlist download — ${state.message}`;
    if (failed) toast.warning(text, { duration: 12000, action: openFolder });
    else toast.success(text, { duration: 8000, action: openFolder });
  } else if (state.phase === 'cancelled') {
    toast(`Playlist download — ${state.message}`);
  } else if (state.phase === 'error') {
    toast.error(`Playlist download failed: ${state.error || state.message}`, { duration: 12000 });
  }
}

function handleEvent(event: PlaylistDownloadEvent): void {
  if (event.type === 'state') {
    const wasActive = isPlaylistRunActive(snapshot.state);
    const sameRun = snapshot.state?.runId === event.state.runId;
    publish({ state: event.state });
    if (!isPlaylistRunActive(event.state) && (wasActive || !sameRun)) announceFinish(event.state);
  } else if (snapshot.state && snapshot.state.runId === event.runId) {
    publish({ state: { ...snapshot.state, current: event.current, tool: event.tool } });
  }
}

function ensureStarted(): void {
  if (started) return;
  started = true;
  const api = window.kohadaAPI;
  if (!api?.onPlaylistDownloadEvent || !api.getPlaylistDownloadInfo) {
    publish({ ready: true });
    return;
  }
  api.onPlaylistDownloadEvent(handleEvent);
  api
    .getPlaylistDownloadInfo()
    .then((info) => {
      publish({
        ready: true,
        // An event may already have delivered something newer than this reply.
        state: snapshot.state || info.state,
        lastDestination: info.lastDestination || '',
        toolsDir: info.toolsDir || '',
      });
    })
    .catch(() => publish({ ready: true }));
}

function subscribe(listener: () => void): () => void {
  ensureStarted();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePlaylistDownload(): PlaylistDownloadSnapshot {
  return useSyncExternalStore(subscribe, () => snapshot);
}

export function setPlaylistDialogVisible(visible: boolean): void {
  dialogVisible = visible;
}

export function rememberPlaylistDestination(destination: string): void {
  publish({ lastDestination: destination });
}

export function isPlaylistDownloadSupported(): boolean {
  return !!window.kohadaAPI?.startPlaylistDownload;
}
