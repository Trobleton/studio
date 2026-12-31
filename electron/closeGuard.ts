// Asks the renderer before closing a window that has unsaved changes.
//
// The renderer reports its dirty state as it changes. When the window is asked
// to close while dirty, the close is held and the renderer shows its
// Save / Don't save / Cancel prompt; it then calls confirmClose() to really
// close. The prompt can never trap the user: if the renderer does not
// acknowledge the request within a moment (hung, crashed, or never loaded),
// a native "close anyway?" box is shown by the main process instead.
import { ipcMain, type BrowserWindow } from 'electron';
import type { DialogSeam } from './dialogSeam';

const ACK_TIMEOUT_MS = 2500;

export interface CloseGuard {
  attach: (win: BrowserWindow) => void;
}

export function installCloseGuard(getWindow: () => BrowserWindow | null, dialogs: DialogSeam): CloseGuard {
  let dirty = false;
  let allowClose = false;
  let ackTimer: NodeJS.Timeout | null = null;
  let nativePromptOpen = false;

  const clearAck = () => {
    if (ackTimer) clearTimeout(ackTimer);
    ackTimer = null;
  };

  const forceClose = () => {
    clearAck();
    allowClose = true;
    const win = getWindow();
    if (win && !win.isDestroyed()) win.close();
  };

  const askNatively = async () => {
    if (nativePromptOpen) return;
    nativePromptOpen = true;
    try {
      const answer = await dialogs.message({
        type: 'warning',
        title: 'Kohada Show Studio',
        message: 'The window is not responding.',
        detail: 'There are unsaved changes that will be lost if you close now.',
        buttons: ['Close anyway', 'Keep waiting'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      });
      if (answer === 0) forceClose();
    } finally {
      nativePromptOpen = false;
    }
  };

  ipcMain.on('project:dirty', (_evt, value: unknown) => {
    dirty = value === true;
  });
  ipcMain.on('app:close-ack', () => clearAck());
  ipcMain.handle('app:confirmClose', () => forceClose());

  return {
    attach(win) {
      allowClose = false;
      dirty = false;
      win.on('close', (event) => {
        if (allowClose || !dirty) return;
        if (win.webContents.isDestroyed() || win.webContents.isCrashed()) return;
        event.preventDefault();
        win.webContents.send('app:close-requested');
        clearAck();
        ackTimer = setTimeout(() => void askNatively(), ACK_TIMEOUT_MS);
      });
      // A dead renderer cannot answer and has nothing left to save.
      win.webContents.on('render-process-gone', () => {
        dirty = false;
      });
      win.on('closed', () => clearAck());
    },
  };
}
