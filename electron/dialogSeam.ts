// The one place native dialogs are opened from, so every IPC handler that
// needs a path or an answer goes through the same three functions.
//
// Test seam: when the app is NOT packaged and the environment variable
// KOHADA_TEST_DIALOG_SCRIPT names a JSON file, answers are taken from that
// file instead of showing a dialog:
//   { "open": [["C:\\path"], null], "save": ["C:\\out.mid", null], "message": [0] }
// Each call consumes the first entry of its list (null / empty list = the user
// cancelled) and appends a line describing the call to "<script>.log". The
// renderer cannot set environment variables or write files, so this is not
// reachable from page content; packaged builds ignore it entirely.
import { app, dialog, type BrowserWindow } from 'electron';
import fs from 'fs';

type Kind = 'open' | 'save' | 'message';

function scriptPath(): string | null {
  const file = process.env.KOHADA_TEST_DIALOG_SCRIPT;
  return !app.isPackaged && file ? file : null;
}

function takeScripted(kind: Kind, details: Record<string, unknown>): { value: unknown } | null {
  const file = scriptPath();
  if (!file) return null;
  let script: Record<string, unknown[]> = {};
  try {
    script = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    /* no script yet: every dialog is "cancelled" */
  }
  const queue = Array.isArray(script[kind]) ? script[kind] : [];
  const value = queue.length ? queue.shift() : null;
  try {
    fs.writeFileSync(file, JSON.stringify({ ...script, [kind]: queue }, null, 2));
    fs.appendFileSync(`${file}.log`, JSON.stringify({ kind, ...details, answer: value }) + '\n');
  } catch {
    /* logging is best effort */
  }
  return { value };
}

export interface DialogSeam {
  open: (options: Electron.OpenDialogOptions) => Promise<Electron.OpenDialogReturnValue>;
  save: (options: Electron.SaveDialogOptions) => Promise<Electron.SaveDialogReturnValue>;
  message: (options: Electron.MessageBoxOptions) => Promise<number>;
}

export function createDialogSeam(getWindow: () => BrowserWindow | null): DialogSeam {
  const liveWindow = () => {
    const win = getWindow();
    return win && !win.isDestroyed() ? win : null;
  };
  return {
    async open(options) {
      const scripted = takeScripted('open', { title: options.title, defaultPath: options.defaultPath });
      if (scripted) {
        const paths = Array.isArray(scripted.value) ? scripted.value.map(String) : [];
        return { canceled: paths.length === 0, filePaths: paths };
      }
      const win = liveWindow();
      return win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options);
    },
    async save(options) {
      const scripted = takeScripted('save', { title: options.title, defaultPath: options.defaultPath });
      if (scripted) {
        const filePath = typeof scripted.value === 'string' ? scripted.value : '';
        return { canceled: !filePath, filePath };
      }
      const win = liveWindow();
      return win ? dialog.showSaveDialog(win, options) : dialog.showSaveDialog(options);
    },
    async message(options) {
      const scripted = takeScripted('message', {
        title: options.message,
        detail: options.detail,
        buttons: options.buttons,
      });
      if (scripted) {
        return typeof scripted.value === 'number' ? scripted.value : (options.cancelId ?? 0);
      }
      const win = liveWindow();
      const result = win
        ? await dialog.showMessageBox(win, options)
        : await dialog.showMessageBox(options);
      return result.response;
    },
  };
}
