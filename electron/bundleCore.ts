// Pure filesystem/path helpers for transactional `.kshowbundle` export.
// No Electron imports so this can be unit-tested directly from Node.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { AUDIO_DIR, PROJECT_FILE, isInsideProject, sameDir } from './projectCore';

const fsp = fs.promises;

const BUNDLE_EXT = '.kshowbundle';
const SAFE_ITEM_ID = /^[A-Za-z0-9_-]+$/;
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

export function isValidWavItemId(itemId: unknown): itemId is string {
  return typeof itemId === 'string' && SAFE_ITEM_ID.test(itemId) && !WINDOWS_DEVICE.test(itemId);
}

/** Turns a show title into a Windows-safe `<Name>.kshowbundle` folder name. */
export function sanitizeBundleName(title: unknown): string {
  let raw = typeof title === 'string' ? title.trim() : '';
  if (raw.toLowerCase().endsWith(BUNDLE_EXT)) {
    raw = raw.slice(0, -BUNDLE_EXT.length).trim();
  }
  let clean = raw
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 100);
  if (!clean || WINDOWS_DEVICE.test(clean)) {
    clean = clean ? `${clean}_show` : 'KohadaShow';
  }
  return `${clean}${BUNDLE_EXT}`;
}

/**
 * Resolves the actual `.kshowbundle` destination folder from what the user picked
 * in the folder dialog:
 * - If they picked a folder already named `*.kshowbundle`, export directly to it.
 * - Otherwise export to `<pickedDir>/<defaultBundleName>`.
 */
export function resolveBundleDestination(pickedDir: string, defaultBundleName: string): string {
  const resolved = path.resolve(pickedDir);
  if (path.basename(resolved).toLowerCase().endsWith(BUNDLE_EXT)) {
    return resolved;
  }
  return path.join(resolved, defaultBundleName);
}

/**
 * Safety checks before writing a bundle destination:
 * - Never write to a drive/filesystem root.
 * - Never write over a regular file.
 * - Never write inside any known project's `audio/` subfolder or overwrite a project root.
 * Returns a plain-language error string when unsafe, or null when safe.
 */
export function checkBundleDestinationSafety(
  destDir: string,
  knownProjectDirs: readonly string[]
): string | null {
  const resolved = path.resolve(destDir);
  if (path.dirname(resolved) === resolved) {
    return 'Cannot export directly to a drive root. Pick or create a folder instead.';
  }

  try {
    const stat = fs.statSync(resolved);
    if (!stat.isDirectory()) {
      return `A file already exists at "${resolved}". Choose a different folder.`;
    }
  } catch {
    // Does not exist yet — fine.
  }

  if (fs.existsSync(path.join(resolved, PROJECT_FILE))) {
    return `Cannot overwrite a Studio project folder ("${resolved}" contains ${PROJECT_FILE}). Choose another folder such as its exports subfolder.`;
  }

  for (const projectDir of knownProjectDirs) {
    if (!projectDir) continue;
    const projRoot = path.resolve(projectDir);
    if (sameDir(resolved, projRoot)) {
      return 'Cannot overwrite the open project folder. Choose its exports subfolder or another folder.';
    }
    const audioDir = path.join(projRoot, AUDIO_DIR);
    if (sameDir(resolved, audioDir) || isInsideProject(audioDir, resolved)) {
      return 'Cannot export a show bundle inside a project audio folder. Choose the project exports folder or another location.';
    }
  }

  return null;
}

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fsp.rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 6 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw error;
      await new Promise((resolve) => setTimeout(resolve, 75 * (attempt + 1)));
    }
  }
}

/**
 * Atomically moves a completed temporary sibling folder into `destDir`.
 * If `destDir` already exists, moves it aside first, puts `tmpDir` in place,
 * restores the old folder if the swap fails, and deletes the backup only on success.
 */
export async function swapDirectoryIntoPlace(tmpDir: string, destDir: string): Promise<void> {
  const dest = path.resolve(destDir);
  const tmp = path.resolve(tmpDir);
  let destExists = false;
  try {
    await fsp.access(dest);
    destExists = true;
  } catch {
    destExists = false;
  }

  if (!destExists) {
    await renameWithRetry(tmp, dest);
    return;
  }

  const backup = path.join(
    path.dirname(dest),
    `.${path.basename(dest)}.old-${process.pid}-${randomBytes(4).toString('hex')}`
  );
  await renameWithRetry(dest, backup);
  try {
    await renameWithRetry(tmp, dest);
  } catch (error) {
    // Restore previous bundle if placing the new one failed.
    await renameWithRetry(backup, dest).catch(() => {});
    throw error;
  }
  await fsp.rm(backup, { recursive: true, force: true }).catch(() => {});
}
