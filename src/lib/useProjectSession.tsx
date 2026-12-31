// Save / Save As / unsaved-changes / collect-files logic for project folders.
// App wires it in with a few calls; everything that touches the disk happens
// in the main process (electron/projectIpc.ts).
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  CollectFilesDialog,
  CopyReportDialog,
  UnsavedChangesDialog,
  type UnsavedChoice,
} from '../components/ProjectDialogs';
import {
  applyPathMap,
  contentOf,
  fileNameOf,
  joinPath,
  publishProjectContext,
  splitProject,
  type LibraryEntry,
} from './projectSession';
import type { ProjectCopyRow, ProjectExternalScan, ShowData } from '../types/kohada';

interface Session {
  /** Project folder of the open show, or null for a legacy / never-saved show. */
  dir: string | null;
  /** The show this session belongs to. A different show id in the editor means "no project". */
  showId: string | null;
  /** Content as last saved or opened; null = never saved. */
  baseline: ShowData | null;
}

export interface ProjectSessionOptions {
  show: ShowData;
  showRef: React.MutableRefObject<ShowData>;
  setShow: (next: ShowData) => void;
  /** Reload the launcher list after something was saved, opened or forgotten. */
  refreshLibrary: () => Promise<unknown>;
  /** Audio references moved (Save As to another folder, collect): fix caches that key on the path. */
  onPathsRemapped?: (map: Record<string, string>) => void;
  notify: (text: string) => void;
}

interface PromptState {
  reason: string;
  resolve: (choice: UnsavedChoice) => void;
}

interface ReportState {
  heading: string;
  rows: ProjectCopyRow[];
  note?: string;
}

const EMPTY: Session = { dir: null, showId: null, baseline: null };

export function useProjectSession(options: ProjectSessionOptions) {
  const { show, showRef, setShow, notify } = options;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const [session, setSessionState] = useState<Session>(EMPTY);
  const sessionRef = useRef<Session>(EMPTY);
  const setSession = useCallback((next: Session) => {
    sessionRef.current = next;
    setSessionState(next);
  }, []);

  const [dirty, setDirty] = useState(false);
  const [prompt, setPrompt] = useState<PromptState | null>(null);
  const promptPromise = useRef<Promise<boolean> | null>(null);
  const [collectScan, setCollectScan] = useState<ProjectExternalScan | null>(null);
  const [collecting, setCollecting] = useState(false);
  const [report, setReport] = useState<ReportState | null>(null);
  const savingRef = useRef(false);
  const declinedCollect = useRef('');

  const attached = session.showId !== null && session.showId === show.id;
  const projectDir = attached ? session.dir : null;

  const currentDir = () => {
    const s = sessionRef.current;
    return s.showId !== null && s.showId === showRef.current?.id ? s.dir : null;
  };

  const isDirtyNow = useCallback((): boolean => {
    const cur = showRef.current;
    const s = sessionRef.current;
    const base = s.showId !== null && s.showId === cur?.id ? s.baseline : null;
    if (!base) return (cur?.items?.length || 0) > 0;
    if (base.items === cur.items && base.title === cur.title) return false;
    return contentOf(base) !== contentOf(cur);
  }, [showRef]);

  // Unsaved-changes indicator. Reference checks are instant; the full
  // comparison (which also notices "undone back to the saved state") is
  // debounced so that dragging cues stays cheap.
  useEffect(() => {
    const base = attached ? session.baseline : null;
    if (!base) {
      setDirty((show.items?.length || 0) > 0);
      return undefined;
    }
    if (base.items === show.items && base.title === show.title) {
      setDirty(false);
      return undefined;
    }
    setDirty(true);
    const timer = setTimeout(() => setDirty(contentOf(base) !== contentOf(show)), 300);
    return () => clearTimeout(timer);
  }, [show.id, show.title, show.items, session, attached]);

  useEffect(() => {
    window.kohadaAPI?.setProjectDirty?.(dirty);
  }, [dirty]);

  // Browse dialogs open in the project folder that is current.
  useEffect(() => {
    void window.kohadaAPI?.setCurrentProject?.(projectDir);
  }, [projectDir]);

  /** Call whenever a different show is put in the editor. */
  const attach = useCallback(
    (opened: ShowData, dir: string | null, { saved = true }: { saved?: boolean } = {}) => {
      declinedCollect.current = '';
      // An offer that belonged to the previous show must not linger over the new one.
      setCollectScan(null);
      setSession({ dir, showId: opened?.id ?? null, baseline: saved ? opened : null });
    },
    [setSession]
  );

  const remap = useCallback(
    (map: Record<string, string>, id?: string): ShowData => {
      const latest = showRef.current;
      const next = { ...applyPathMap(latest, map), ...(id ? { id } : {}) };
      showRef.current = next;
      setShow(next);
      if (Object.keys(map).length) optionsRef.current.onPathsRemapped?.(map);
      return next;
    },
    [showRef, setShow]
  );

  const offerCollect = useCallback(async (dir: string, always: boolean) => {
    const api = window.kohadaAPI;
    if (!api?.scanProjectExternal) return;
    const scan = await api.scanProjectExternal(showRef.current, dir);
    if (!scan.files.length) {
      if (always) toast.success('Every audio file of this show is already inside the project folder.');
      return;
    }
    const key = scan.files.map((file) => file.path).join('|');
    if (!always && key === declinedCollect.current) return;
    declinedCollect.current = key;
    setCollectScan(scan);
  }, [showRef]);

  const writeTo = useCallback(
    async (dir: string): Promise<boolean> => {
      const api = window.kohadaAPI;
      if (!api?.saveProject) return false;
      const cur = showRef.current;
      const res = await api.saveProject(cur, dir);
      if (res.status === 'saved' && res.show) {
        setSession({ dir, showId: cur.id, baseline: cur });
        await optionsRef.current.refreshLibrary();
        return true;
      }
      if (res.status === 'missing-folder') {
        toast.error(res.message || 'The project folder was not found.', {
          duration: 15000,
          action: { label: 'Save As…', onClick: () => void saveAsRef.current() },
        });
      } else if (res.status === 'unregistered') {
        savingRef.current = false;
        return saveAsRef.current();
      } else {
        toast.error(res.message || 'Could not save the project.', { duration: 12000 });
      }
      return false;
    },
    [showRef, setSession]
  );

  const saveAs = useCallback(async (): Promise<boolean> => {
    const api = window.kohadaAPI;
    if (!api?.saveProjectAs || savingRef.current) return false;
    savingRef.current = true;
    try {
      const cur = showRef.current;
      const res = await api.saveProjectAs(cur, currentDir());
      if (res.status === 'canceled') return false;
      if (res.status !== 'saved' || !res.show || !res.projectDir) {
        toast.error(res.message || 'Could not save the project.', { duration: 12000 });
        return false;
      }
      const map = res.pathMap || {};
      const idChanged = res.show.id !== cur.id;
      // Keep any edit made while files were being copied; only ids/paths move.
      const untouched = showRef.current === cur;
      const next = idChanged || Object.keys(map).length ? remap(map, res.show.id) : showRef.current;
      const baseline = untouched ? next : { ...applyPathMap(cur, map), id: res.show.id };
      setSession({ dir: res.projectDir, showId: res.show.id, baseline });
      declinedCollect.current = '';
      await optionsRef.current.refreshLibrary();
      notify(`Saved project "${res.show.title}" in ${res.projectDir}`);
      const problems = (res.copyResults || []).filter((r) => r.status === 'missing' || r.status === 'failed');
      if (problems.length) {
        setReport({
          heading: 'Some audio could not be copied to the new folder',
          rows: res.copyResults || [],
          note: 'The project was saved.',
        });
      } else if (res.external?.files.length) {
        declinedCollect.current = res.external.files.map((file) => file.path).join('|');
        setCollectScan(res.external);
      }
      return true;
    } finally {
      savingRef.current = false;
    }
  }, [showRef, remap, setSession, notify]);
  const saveAsRef = useRef(saveAs);
  saveAsRef.current = saveAs;

  /** Ctrl+S: write the project file, or Save As when the show has no project folder yet. */
  const save = useCallback(async (): Promise<boolean> => {
    const dir = currentDir();
    if (!dir) return saveAs();
    if (savingRef.current) return false;
    savingRef.current = true;
    let ok = false;
    try {
      ok = await writeTo(dir);
    } finally {
      savingRef.current = false;
    }
    if (ok) {
      notify(`Saved "${showRef.current.title}"`);
      void offerCollect(dir, false);
    }
    return ok;
  }, [saveAs, writeTo, notify, offerCollect, showRef]);

  const runCollect = useCallback(async () => {
    const api = window.kohadaAPI;
    const dir = currentDir();
    if (!api?.collectProjectFiles || !dir) return;
    setCollecting(true);
    try {
      const res = await api.collectProjectFiles(showRef.current, dir);
      if (res.status !== 'done') {
        toast.error(res.message || 'Could not collect the files.', { duration: 12000 });
        return;
      }
      if (Object.keys(res.pathMap).length) remap(res.pathMap);
      // What could not be collected has been reported; do not offer it again on every save.
      declinedCollect.current = [
        ...new Set(res.results.filter((r) => r.status === 'missing' || r.status === 'failed').map((r) => r.source)),
      ].join('|');
      // Missing files never block saving the rest.
      const saved = await writeTo(dir);
      setCollectScan(null);
      setReport({
        heading: 'Collect files into project',
        rows: res.results,
        note: saved ? 'The project was saved.' : 'The project could NOT be saved; press Ctrl+S to retry.',
      });
    } catch (error) {
      toast.error(`Collect failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setCollecting(false);
    }
  }, [showRef, remap, writeTo]);

  /** Explicit "Collect files into project…" action. */
  const collect = useCallback(async () => {
    let dir = currentDir();
    if (!dir) {
      // Save As offers to collect by itself once the folder exists.
      await saveAs();
      return;
    }
    await offerCollect(dir, true);
  }, [saveAs, offerCollect]);

  /**
   * A song file that is about to be added. With a project open it is copied
   * into <project>/audio (or used in place when already inside the project);
   * without one the original path is used. Resolves null when the copy failed.
   */
  const importAudio = useCallback(
    async (filePath: string): Promise<{ filePath: string; fileName: string } | null> => {
      const api = window.kohadaAPI;
      const dir = currentDir();
      if (!dir || !api?.addProjectAudio) return { filePath, fileName: fileNameOf(filePath) };
      const pending = setTimeout(() => toast.loading('Copying audio into the project…', { id: 'project-copy' }), 400);
      try {
        const res = await api.addProjectAudio(dir, filePath);
        if (res.status !== 'ok' || !res.filePath) {
          toast.error(`Could not copy the file into the project, so the song was not added: ${res.message || 'unknown error'}`, {
            duration: 12000,
          });
          return null;
        }
        if (res.renamed) {
          toast.info(
            `A different file with that name is already in the project, so this one was saved as "${res.fileName}".`,
            { duration: 9000 }
          );
        }
        return { filePath: res.filePath, fileName: res.fileName || fileNameOf(res.filePath) };
      } catch (error) {
        toast.error(`Could not copy the file into the project: ${error instanceof Error ? error.message : String(error)}`);
        return null;
      } finally {
        clearTimeout(pending);
        toast.dismiss('project-copy');
      }
    },
    []
  );

  /** Resolves true when it is fine to replace the show in the editor (saved, or the user chose to discard). */
  const confirmDiscard = useCallback(
    (reason = 'You are about to open something else.'): Promise<boolean> => {
      if (!isDirtyNow()) return Promise.resolve(true);
      if (promptPromise.current) return promptPromise.current;
      const result = new Promise<UnsavedChoice>((resolve) => setPrompt({ reason, resolve })).then(
        async (choice) => {
          setPrompt(null);
          promptPromise.current = null;
          if (choice === 'cancel') return false;
          if (choice === 'discard') return true;
          return save();
        }
      );
      promptPromise.current = result;
      return result;
    },
    [isDirtyNow, save]
  );
  const confirmDiscardRef = useRef(confirmDiscard);
  confirmDiscardRef.current = confirmDiscard;

  // Closing the window with unsaved changes asks first (the main process holds the close).
  useEffect(() => {
    const api = window.kohadaAPI;
    if (!api?.onWindowCloseRequested) return undefined;
    return api.onWindowCloseRequested(() => {
      void confirmDiscardRef.current('You are closing Kohada Show Studio.').then((ok) => {
        if (ok) void api.confirmWindowClose?.();
      });
    });
  }, []);

  /** Native "Open Project…" picker. Resolves with the launcher entry to open, or null. */
  const pickProject = useCallback(async (mode: 'folder' | 'file' = 'folder'): Promise<LibraryEntry | null> => {
    const api = window.kohadaAPI;
    if (!api?.openProject) return null;
    const res = await api.openProject(mode);
    if (res.status === 'error') toast.error(res.message || 'Could not open the project.', { duration: 12000 });
    return res.status === 'opened' && res.show ? (res.show as LibraryEntry) : null;
  }, []);

  const detach = useCallback(() => {
    const s = sessionRef.current;
    setSession({ ...s, dir: null, baseline: null });
  }, [setSession]);

  // Tell the playlist downloader where this project's audio lives.
  useEffect(() => {
    publishProjectContext({
      projectDir,
      audioDir: projectDir ? joinPath(projectDir, 'audio') : null,
      requestSaveAs: async () => {
        const ok = await saveAsRef.current();
        const dir = currentDir();
        return ok && dir ? joinPath(dir, 'audio') : null;
      },
    });
  }, [projectDir]);

  const dialogs = useMemo(
    () => (
      <>
        {prompt && (
          <UnsavedChangesDialog
            title={show.title}
            reason={prompt.reason}
            hasProject={!!projectDir}
            onChoose={prompt.resolve}
          />
        )}
        {collectScan && projectDir && (
          <CollectFilesDialog
            scan={collectScan}
            projectDir={projectDir}
            busy={collecting}
            onCollect={() => void runCollect()}
            onClose={() => setCollectScan(null)}
          />
        )}
        {report && (
          <CopyReportDialog
            heading={report.heading}
            rows={report.rows}
            note={report.note}
            onClose={() => setReport(null)}
          />
        )}
      </>
    ),
    [prompt, collectScan, collecting, report, projectDir, show.title, runCollect]
  );

  return {
    projectDir,
    dirty,
    attach,
    detach,
    save,
    saveAs,
    collect,
    importAudio,
    confirmDiscard,
    pickProject,
    splitProject,
    dialogs,
  };
}
