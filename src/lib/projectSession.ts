// Renderer-side helpers for project folders, and a tiny store that tells
// self-contained components (the playlist downloader) which project is open.
import { useSyncExternalStore } from 'react';
import type { ShowData } from '../types/kohada';

/** Fields the main process attaches to launcher entries; never part of the edited show. */
const RUNTIME_FIELDS = ['projectDir', 'projectMissing', 'projectProblem'] as const;

export interface LibraryEntry extends ShowData {
  projectDir?: string;
  projectMissing?: boolean;
  projectProblem?: string;
}

/** Splits a launcher entry into the plain show and the folder it was loaded from. */
export function splitProject(entry: LibraryEntry): { show: ShowData; projectDir: string | null } {
  const show: Record<string, unknown> = { ...entry };
  for (const field of RUNTIME_FIELDS) delete show[field];
  return {
    show: show as ShowData,
    projectDir: typeof entry.projectDir === 'string' && entry.projectDir ? entry.projectDir : null,
  };
}

/** What "unsaved changes" compares: the same content the version history looks at. */
export function contentOf(show: ShowData | null | undefined): string {
  return JSON.stringify({ title: show?.title ?? '', items: show?.items ?? [] });
}

/** Rewrites audio references through an old-path -> new-path map. Ids, order and cues are untouched. */
export function applyPathMap<T extends ShowData>(show: T, map: Record<string, string>): T {
  const keys = Object.keys(map);
  if (!keys.length || !show) return show;
  const lower = new Map(keys.map((key) => [key.toLowerCase(), map[key]]));
  const swap = (ref: unknown) =>
    typeof ref === 'string' && ref ? (map[ref] ?? lower.get(ref.toLowerCase()) ?? ref) : ref;
  return {
    ...show,
    audioPath: swap(show.audioPath) as string | undefined,
    items: Array.isArray(show.items)
      ? show.items.map((item) =>
          item && typeof (item as { audioPath?: unknown }).audioPath === 'string'
            ? { ...item, audioPath: swap((item as { audioPath?: unknown }).audioPath) }
            : item
        )
      : show.items,
  } as T;
}

export function fileNameOf(filePath: string): string {
  return filePath.split(/[\\/]/).pop() || filePath;
}

export function joinPath(dir: string, name: string): string {
  const sep = dir.includes('\\') || /^[a-zA-Z]:/.test(dir) ? '\\' : '/';
  return dir.replace(/[\\/]+$/, '') + sep + name;
}

export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

// ---- Which project is open (for components outside the App tree's props) ----

export interface ProjectContextSnapshot {
  projectDir: string | null;
  /** <project>/audio, or null when no project is open. */
  audioDir: string | null;
  /** Runs Save As; resolves with the new project's audio folder, or null if cancelled. */
  requestSaveAs: (() => Promise<string | null>) | null;
}

let snapshot: ProjectContextSnapshot = { projectDir: null, audioDir: null, requestSaveAs: null };
const listeners = new Set<() => void>();

export function publishProjectContext(next: ProjectContextSnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useProjectContext(): ProjectContextSnapshot {
  return useSyncExternalStore(subscribe, () => snapshot);
}
