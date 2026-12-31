// Main-process IPC for show bundle export (.kshowbundle) and Kohada asset export data.
// Writes to a temporary sibling folder first and atomically swaps it into place at the end
// so a failed or cancelled export never leaves a half-written bundle behind.
import { ipcMain, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import type { DialogSeam } from './dialogSeam';
import type { ProjectIpc } from './projectIpc';
import type { ParserOptions } from './kohadaParser';
import { loadKohadaExportData } from './kohadaExportData';
import { readConfigFile, readRegistry, writeFileAtomic } from './projectStore';
import {
  checkBundleDestinationSafety,
  isValidWavItemId,
  resolveBundleDestination,
  sanitizeBundleName,
  swapDirectoryIntoPlace,
} from './bundleCore';

const fsp = fs.promises;

export interface BundleExportIpcOptions {
  dialogs: DialogSeam;
  configPath: string;
  projectIpc: ProjectIpc;
  fallbackDir: () => string;
  getDefaultAssetPath: () => string;
  getParserOptions: () => ParserOptions;
  appVersion: string;
}

interface ExportSession {
  exportId: string;
  destDir: string;
  tmpDir: string;
  cleanupExportTarget: () => void;
}

export interface BundleExportIpc {
  cleanup: () => void;
}

function dirExists(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

export function registerBundleExportIpc(options: BundleExportIpcOptions): BundleExportIpc {
  const { dialogs, configPath, projectIpc, fallbackDir, getDefaultAssetPath, getParserOptions, appVersion } =
    options;

  const activeSessions = new Map<string, ExportSession>();
  let lastExportedBundleDir: string | null = null;

  function removeSessionTemp(session: ExportSession): void {
    try {
      fs.rmSync(session.tmpDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
    session.cleanupExportTarget();
  }

  function cleanup(): void {
    for (const session of activeSessions.values()) {
      removeSessionTemp(session);
    }
    activeSessions.clear();
  }

  async function rememberBundleDir(parentDir: string): Promise<void> {
    try {
      if (projectIpc.isInsideKnownProject(parentDir)) return;
      const cfg = readConfigFile(configPath);
      if (cfg.bundleExportDir === parentDir) return;
      await writeFileAtomic(configPath, JSON.stringify({ ...cfg, bundleExportDir: parentDir }, null, 2));
    } catch (error) {
      console.error('Failed saving bundleExportDir:', error);
    }
  }

  ipcMain.handle('kohada:getExportData', async (_evt, assetPathOverride?: unknown) => {
    try {
      const cfg = readConfigFile(configPath);
      const override = typeof assetPathOverride === 'string' && assetPathOverride.trim()
        ? assetPathOverride.trim()
        : null;
      const configured =
        typeof cfg.kohadaAssetPath === 'string' && cfg.kohadaAssetPath && fs.existsSync(cfg.kohadaAssetPath)
          ? cfg.kohadaAssetPath
          : null;
      const targetPath = override || configured || getDefaultAssetPath();
      const data = loadKohadaExportData(targetPath, getParserOptions());
      return {
        ok: true as const,
        data,
        exporter: {
          name: 'Kohada Show Studio',
          version: appVersion || '0.0.1',
        },
      };
    } catch (error) {
      return {
        ok: false as const,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });

  ipcMain.handle(
    'bundle:beginExport',
    async (_evt, request?: { showTitle?: string; projectDir?: string | null }) => {
      const defaultBundleName = sanitizeBundleName(request?.showTitle);
      const cfg = readConfigFile(configPath);
      const knownProjects = readRegistry(configPath).map((entry) => entry.dir);
      if (typeof request?.projectDir === 'string' && request.projectDir) {
        knownProjects.push(request.projectDir);
      }

      // Default to <project>/exports when a project folder is open; otherwise last remembered export dir.
      const target = projectIpc.exportTarget(defaultBundleName);
      const projectExportsDir = path.isAbsolute(target.defaultPath)
        ? path.dirname(target.defaultPath)
        : null;

      let startDir: string | undefined;
      if (projectExportsDir && dirExists(projectExportsDir)) {
        startDir = projectExportsDir;
      } else if (typeof cfg.bundleExportDir === 'string' && dirExists(cfg.bundleExportDir)) {
        startDir = cfg.bundleExportDir;
      } else {
        startDir = fallbackDir();
      }

      let destDir = '';
      for (;;) {
        const res = await dialogs.open({
          title: `Export Show Bundle (${defaultBundleName}) — choose destination folder`,
          defaultPath: startDir,
          buttonLabel: 'Export Here',
          properties: ['openDirectory', 'createDirectory', 'promptToCreate'],
        });
        if (res.canceled || !res.filePaths.length) {
          target.done();
          return { status: 'canceled' as const };
        }

        const picked = res.filePaths[0];
        destDir = resolveBundleDestination(picked, defaultBundleName);

        const safetyError = checkBundleDestinationSafety(destDir, knownProjects);
        if (safetyError) {
          await dialogs.message({
            type: 'error',
            title: 'Export Show Bundle',
            message: 'Cannot export to this folder.',
            detail: safetyError,
            buttons: ['OK'],
          });
          startDir = path.dirname(picked);
          continue;
        }

        if (fs.existsSync(destDir)) {
          const answer = await dialogs.message({
            type: 'question',
            title: 'Replace Existing Show Bundle?',
            message: 'A show bundle already exists at this location.',
            detail: `Replacing it will overwrite show.json and the audio folder inside:\n\n${destDir}`,
            buttons: ['Replace bundle', 'Choose another folder', 'Cancel'],
            defaultId: 1,
            cancelId: 2,
            noLink: true,
          });
          if (answer === 1) {
            startDir = path.dirname(destDir);
            continue;
          }
          if (answer !== 0) {
            target.done();
            return { status: 'canceled' as const };
          }
        }
        break;
      }

      const parentDir = path.dirname(destDir);
      const exportId = `exp_${Date.now()}_${randomBytes(4).toString('hex')}`;
      const tmpDir = path.join(
        parentDir,
        `.${path.basename(destDir)}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`
      );

      try {
        await fsp.mkdir(path.join(tmpDir, 'audio'), { recursive: true });
      } catch (error) {
        target.done();
        return {
          status: 'error' as const,
          error: `Could not create export folder: ${error instanceof Error ? error.message : String(error)}`,
        };
      }

      await rememberBundleDir(parentDir);

      activeSessions.set(exportId, {
        exportId,
        destDir,
        tmpDir,
        cleanupExportTarget: target.done,
      });

      return {
        status: 'ready' as const,
        exportId,
        destination: destDir,
      };
    }
  );

  ipcMain.handle(
    'bundle:writeWav',
    async (
      _evt,
      payload: { exportId?: string; itemId?: string; wavBytes?: unknown }
    ) => {
      const session = payload?.exportId ? activeSessions.get(payload.exportId) : undefined;
      if (!session) {
        throw new Error('Export session not found or already closed.');
      }
      if (!isValidWavItemId(payload.itemId)) {
        throw new Error(`Invalid song ID for WAV file: ${String(payload.itemId)}`);
      }
      const raw = payload.wavBytes;
      let buf: Buffer;
      if (raw instanceof Uint8Array) {
        buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
      } else if (raw instanceof ArrayBuffer) {
        buf = Buffer.from(raw);
      } else if (ArrayBuffer.isView(raw)) {
        buf = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
      } else {
        throw new Error('WAV payload must be an ArrayBuffer or TypedArray.');
      }

      const wavPath = path.join(session.tmpDir, 'audio', `${payload.itemId}.wav`);
      await fsp.writeFile(wavPath, buf);
      return { ok: true as const, bytesWritten: buf.byteLength };
    }
  );

  ipcMain.handle(
    'bundle:finishExport',
    async (_evt, payload: { exportId?: string; showJson?: string }) => {
      const session = payload?.exportId ? activeSessions.get(payload.exportId) : undefined;
      if (!session) {
        return { ok: false as const, error: 'Export session not found or already closed.' };
      }
      if (typeof payload.showJson !== 'string' || !payload.showJson) {
        return { ok: false as const, error: 'Manifest show.json content is empty.' };
      }

      activeSessions.delete(session.exportId);
      try {
        const manifestPath = path.join(session.tmpDir, 'show.json');
        const handle = await fsp.open(manifestPath, 'w');
        try {
          // Exact UTF-8 bytes without BOM or newline translation.
          await handle.writeFile(Buffer.from(payload.showJson, 'utf8'));
          await handle.sync();
        } finally {
          await handle.close();
        }

        await swapDirectoryIntoPlace(session.tmpDir, session.destDir);
        lastExportedBundleDir = session.destDir;
        session.cleanupExportTarget();
        return { ok: true as const, destination: session.destDir };
      } catch (error) {
        removeSessionTemp(session);
        return {
          ok: false as const,
          error: `Could not finalize show bundle: ${error instanceof Error ? error.message : String(error)}`,
        };
      }
    }
  );

  ipcMain.handle('bundle:abortExport', async (_evt, exportId?: string) => {
    const session = exportId ? activeSessions.get(exportId) : undefined;
    if (!session) return false;
    activeSessions.delete(exportId!);
    removeSessionTemp(session);
    return true;
  });

  ipcMain.handle('bundle:openLast', async () => {
    if (!lastExportedBundleDir || !dirExists(lastExportedBundleDir)) return false;
    return (await shell.openPath(lastExportedBundleDir)) === '';
  });

  return { cleanup };
}
