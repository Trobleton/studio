// IPC surface of the project folder feature. All file writing and copying is
// done here in the main process. Folders are only ever chosen through a native
// dialog (electron/dialogSeam.ts): a handler that takes a project folder from
// the renderer accepts it only if that folder is already in the registry of
// known projects, i.e. was picked by the user earlier.
import { ipcMain, shell } from 'electron';
import fs from 'fs';
import path from 'path';
import type { DialogSeam } from './dialogSeam';
import { AUDIO_DIR, EXPORTS_DIR, PROJECT_FILE, applyPathMap, registryHas, registryRemove, registryUpsert, sameDir, type ShowLike } from './projectCore';
import {
  collectExternalAudio,
  copyIntoProject,
  copyProjectAudio,
  forgetProject,
  inspectFolder,
  listLibrary,
  readProject,
  readRegistry,
  registerProject,
  scanExternalAudio,
  updateRegistry,
  writeProject,
  type CollectResultRow,
} from './projectStore';
import { copyProjectPalette } from './sharePackage';

export interface ProjectIpcOptions {
  dialogs: DialogSeam;
  configPath: string;
  showsDir: string;
  /** Where the folder picker starts when there is nothing better (e.g. Documents). */
  fallbackDir: () => string;
  /** ffprobe.exe of the managed tools folder, or null. */
  ffprobePath: () => string | null;
}

export interface ProjectIpc {
  /** Folder a browse dialog should start in, or undefined when no project is open. */
  browseDir: (kind: 'audio' | 'root') => string | undefined;
  /** Default path for an export save dialog (inside <project>/exports when a project is open). */
  exportTarget: (fileName: string) => { defaultPath: string; done: () => void };
  /** True when `dir` is inside a known project folder. */
  isInsideKnownProject: (dir: string) => boolean;
}

function isShow(value: unknown): value is ShowLike {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function registerProjectIpc(options: ProjectIpcOptions): ProjectIpc {
  const { dialogs, configPath, showsDir } = options;
  let currentDir: string | null = null;

  const isRegistered = (dir: unknown): dir is string =>
    typeof dir === 'string' && !!dir && registryHas(readRegistry(configPath), dir);

  const dirExists = (dir: string) => {
    try {
      return fs.statSync(dir).isDirectory();
    } catch {
      return false;
    }
  };

  const pickerStart = (near?: string | null): string | undefined => {
    const candidates = [
      near ? path.dirname(near) : null,
      currentDir ? path.dirname(currentDir) : null,
      ...readRegistry(configPath).map((entry) => path.dirname(entry.dir)),
      options.fallbackDir(),
    ];
    return candidates.find((dir): dir is string => !!dir && dirExists(dir));
  };

  /** Opens the project in `picked` (a project folder or its show.kshow.json) and registers it. */
  async function openAt(picked: string, replaceDir?: string) {
    let dir = picked;
    try {
      if (fs.statSync(picked).isFile()) {
        if (path.basename(picked).toLowerCase() !== PROJECT_FILE) {
          return {
            status: 'error' as const,
            message: `"${path.basename(picked)}" is not a project file. Pick the project folder or its ${PROJECT_FILE}. (Use Import .kshow for a stand-alone show file.)`,
          };
        }
        dir = path.dirname(picked);
      }
    } catch {
      return { status: 'error' as const, message: `Could not find ${picked}` };
    }
    let show: ShowLike;
    try {
      show = await readProject(dir);
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
      return {
        status: 'error' as const,
        message: missing
          ? `There is no ${PROJECT_FILE} in "${dir}", so it is not a project folder.`
          : `The project in "${dir}" could not be read: ${(error as Error).message}`,
      };
    }
    await updateRegistry(configPath, (list) => {
      let next = replaceDir ? registryRemove(list, replaceDir) : list;
      // A moved folder: drop stale entries of the same project whose folder is gone.
      next = next.filter(
        (entry) =>
          sameDir(entry.dir, dir) ||
          !entry.id ||
          entry.id !== show.id ||
          fs.existsSync(path.join(entry.dir, PROJECT_FILE))
      );
      return registryUpsert(next, {
        dir: path.resolve(dir),
        id: typeof show.id === 'string' ? show.id : undefined,
        title: typeof show.title === 'string' ? show.title : undefined,
        updatedAt: typeof show.updatedAt === 'number' ? show.updatedAt : undefined,
      });
    });
    return { status: 'opened' as const, show };
  }

  ipcMain.handle('shows:list', async () => listLibrary(configPath, showsDir));

  ipcMain.handle('project:save', async (_evt, show: unknown, dir: unknown) => {
    if (!isShow(show)) return { status: 'error', message: 'Nothing to save.' };
    if (!isRegistered(dir)) return { status: 'unregistered' };
    const info = await inspectFolder(dir);
    if (!info.exists || !info.isDirectory) {
      return {
        status: 'missing-folder',
        message: `The project folder was not found: ${dir}. It may have been moved or its drive is not connected.`,
      };
    }
    if (info.project && info.project.id && show.id && info.project.id !== show.id) {
      return {
        status: 'error',
        message: `"${dir}" now contains a different project ("${info.project.title}"). Use Save As to choose a folder.`,
      };
    }
    try {
      const saved = await writeProject(dir, show, { ffprobePath: options.ffprobePath() });
      await registerProject(configPath, saved, dir);
      return { status: 'saved', show: saved, projectDir: path.resolve(dir) };
    } catch (error) {
      return { status: 'error', message: `Could not save the project: ${(error as Error).message}` };
    }
  });

  ipcMain.handle('project:saveAs', async (_evt, show: unknown, fromDirRaw: unknown) => {
    if (!isShow(show)) return { status: 'error', message: 'Nothing to save.' };
    const fromDir = isRegistered(fromDirRaw) ? path.resolve(fromDirRaw) : null;
    let target = '';
    for (;;) {
      const res = await dialogs.open({
        title: 'Save Project: choose or create the project folder',
        defaultPath: pickerStart(fromDir),
        buttonLabel: 'Save Project Here',
        properties: ['openDirectory', 'createDirectory', 'promptToCreate'],
      });
      if (res.canceled || !res.filePaths.length) return { status: 'canceled' };
      target = path.resolve(res.filePaths[0]);
      const info = await inspectFolder(target);
      if (info.exists && !info.isDirectory) {
        await dialogs.message({
          type: 'error',
          message: 'That is a file, not a folder.',
          detail: 'Choose or create a folder for the project.',
          buttons: ['OK'],
        });
        continue;
      }
      if (fromDir && sameDir(fromDir, target)) break;
      let question: { message: string; detail: string; yes: string } | null = null;
      if (info.project || info.unreadableProject) {
        const same = info.project && info.project.id && info.project.id === show.id;
        question = {
          message: same
            ? 'This folder already contains a saved copy of this project.'
            : `This folder already contains another project${info.project?.title ? `: "${info.project.title}"` : ''}.`,
          detail: `Saving here replaces its ${PROJECT_FILE}. Audio files already in the folder are left alone.\n\n${target}`,
          yes: 'Replace it',
        };
      } else if (info.entryCount > 0) {
        question = {
          message: 'This folder is not empty.',
          detail: `It contains ${info.entryCount} item${info.entryCount === 1 ? '' : 's'}. ${PROJECT_FILE} and an "${AUDIO_DIR}" folder will be added; nothing already there is changed.\n\n${target}`,
          yes: 'Use this folder',
        };
      }
      if (!question) break;
      const answer = await dialogs.message({
        type: 'question',
        title: 'Save Project',
        message: question.message,
        detail: question.detail,
        buttons: [question.yes, 'Choose another folder', 'Cancel'],
        defaultId: 1,
        cancelId: 2,
        noLink: true,
      });
      if (answer === 0) break;
      if (answer !== 1) return { status: 'canceled' };
    }

    try {
      fs.mkdirSync(target, { recursive: true });
      let toSave: ShowLike = show;
      let pathMap: Record<string, string> = {};
      let copyResults: CollectResultRow[] = [];
      if (fromDir && !sameDir(fromDir, target)) {
        // An existing project saved somewhere else becomes a separate project:
        // its audio comes along and it gets its own show id (item ids are kept).
        const outcome = await copyProjectAudio(fromDir, target, show);
        pathMap = outcome.pathMap;
        copyResults = outcome.results;
        await copyProjectPalette(fromDir, target);
        toSave = { ...applyPathMap(show, pathMap), id: `show_${Date.now()}` };
      }
      const saved = await writeProject(target, toSave, { ffprobePath: options.ffprobePath() });
      await registerProject(configPath, saved, target);
      currentDir = target;
      return {
        status: 'saved',
        show: saved,
        projectDir: target,
        pathMap,
        copyResults,
        external: await scanExternalAudio(target, saved),
      };
    } catch (error) {
      return { status: 'error', message: `Could not save the project: ${(error as Error).message}` };
    }
  });

  ipcMain.handle('project:open', async (_evt, mode: unknown) => {
    const res = await dialogs.open(
      mode === 'file'
        ? {
            title: `Open Project: pick its ${PROJECT_FILE}`,
            defaultPath: pickerStart(),
            properties: ['openFile'],
            filters: [{ name: `Kohada project (${PROJECT_FILE})`, extensions: ['json'] }],
          }
        : {
            title: 'Open Project: pick the project folder',
            defaultPath: pickerStart(),
            buttonLabel: 'Open Project',
            properties: ['openDirectory'],
          }
    );
    if (res.canceled || !res.filePaths.length) return { status: 'canceled' };
    return openAt(res.filePaths[0]);
  });

  ipcMain.handle('project:locate', async (_evt, oldDir: unknown) => {
    if (!isRegistered(oldDir)) return { status: 'error', message: 'Unknown project.' };
    const res = await dialogs.open({
      title: `Locate "${path.basename(oldDir)}": pick the folder it was moved to`,
      defaultPath: pickerStart(oldDir),
      buttonLabel: 'Use This Folder',
      properties: ['openDirectory'],
    });
    if (res.canceled || !res.filePaths.length) return { status: 'canceled' };
    return openAt(res.filePaths[0], oldDir);
  });

  ipcMain.handle('project:forget', async (_evt, dir: unknown) => {
    if (!isRegistered(dir)) return false;
    await forgetProject(configPath, dir);
    if (currentDir && sameDir(currentDir, dir)) currentDir = null;
    return true;
  });

  ipcMain.handle('project:scanExternal', async (_evt, show: unknown, dir: unknown) => {
    if (!isShow(show)) return { files: [], totalBytes: 0, missing: 0 };
    return scanExternalAudio(typeof dir === 'string' ? dir : '', show);
  });

  ipcMain.handle('project:collect', async (_evt, show: unknown, dir: unknown) => {
    if (!isShow(show) || !isRegistered(dir)) {
      return { status: 'error', message: 'Save the project first.', pathMap: {}, results: [] };
    }
    if (!dirExists(dir)) {
      return { status: 'error', message: `The project folder was not found: ${dir}`, pathMap: {}, results: [] };
    }
    const outcome = await collectExternalAudio(dir, show);
    return { status: 'done', ...outcome };
  });

  ipcMain.handle('project:addAudio', async (_evt, dir: unknown, source: unknown) => {
    if (!isRegistered(dir) || typeof source !== 'string' || !source) {
      return { status: 'error', message: 'No project is open.' };
    }
    if (!dirExists(dir)) return { status: 'error', message: `The project folder was not found: ${dir}` };
    try {
      const copied = await copyIntoProject(dir, source);
      return {
        status: 'ok',
        filePath: copied.path,
        fileName: path.basename(copied.path),
        copyStatus: copied.status,
        renamed: copied.renamed,
      };
    } catch (error) {
      const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
      return {
        status: 'error',
        message: missing ? `File not found: ${source}` : (error as Error).message,
      };
    }
  });

  ipcMain.handle('project:setCurrent', async (_evt, dir: unknown) => {
    currentDir = isRegistered(dir) ? path.resolve(dir) : null;
    return currentDir;
  });

  ipcMain.handle('project:reveal', async (_evt, dir: unknown) => {
    if (!isRegistered(dir) || !dirExists(dir)) return false;
    return (await shell.openPath(path.resolve(dir))) === '';
  });

  return {
    browseDir(kind) {
      if (!currentDir || !dirExists(currentDir)) return undefined;
      const audio = path.join(currentDir, AUDIO_DIR);
      return kind === 'audio' && dirExists(audio) ? audio : currentDir;
    },
    exportTarget(fileName) {
      if (!currentDir || !dirExists(currentDir)) return { defaultPath: fileName, done: () => {} };
      const exportsDir = path.join(currentDir, EXPORTS_DIR);
      let created = false;
      try {
        created = !fs.existsSync(exportsDir);
        fs.mkdirSync(exportsDir, { recursive: true });
      } catch {
        return { defaultPath: fileName, done: () => {} };
      }
      return {
        defaultPath: path.join(exportsDir, fileName),
        // Created on demand: if the export was cancelled, do not leave an empty folder behind.
        done: () => {
          if (!created) return;
          try {
            fs.rmdirSync(exportsDir);
          } catch {
            /* not empty: something was exported */
          }
        },
      };
    },
    isInsideKnownProject(dir) {
      const target = path.resolve(dir);
      return readRegistry(configPath).some((entry) => {
        const rel = path.relative(path.resolve(entry.dir), target);
        return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
      });
    },
  };
}
