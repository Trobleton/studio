// Connects the agent connection to the app: the switch and its settings, and the channel to the
// window that answers the calls. The token never goes to the page: "Copy" puts it on the clipboard
// from here.
import { app, clipboard, ipcMain, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import path from 'path';
import { createMcpBridge } from './mcpBridge';
import { createMcpLog } from './mcpLog';
import { createAgentServer } from './mcpServer';
import { isUsablePort, newToken, readMcpSettings, writeMcpSettings } from './mcpSettings';
import type { AgentReply, McpStatus } from './mcpTypes';

export interface McpIpcOptions {
  getWindow: () => BrowserWindow | null;
  /** Folder for mcp.json and mcp.log. */
  dir: string;
}

export function connectionText(kind: 'command' | 'json', port: number, token: string): string {
  const url = `http://127.0.0.1:${port}/mcp`;
  if (kind === 'command') {
    return `claude mcp add --transport http --scope user kohada-show ${url} --header "Authorization: Bearer ${token}"`;
  }
  return JSON.stringify(
    { mcpServers: { 'kohada-show': { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } },
    null,
    2
  );
}

export function registerMcpIpc(options: McpIpcOptions): { shutdown: () => void } {
  const settingsFile = path.join(options.dir, 'mcp.json');
  let settings = readMcpSettings(settingsFile);
  let listening = false;
  let problem: string | undefined;

  const contents = () => {
    const win = options.getWindow();
    return win && !win.isDestroyed() && !win.webContents.isDestroyed() ? win.webContents : null;
  };
  const status = (): McpStatus => ({ enabled: settings.enabled, listening, port: settings.port, problem, recent: log.recent() });
  const announce = () => contents()?.send('mcp:status', status());

  const log = createMcpLog(path.join(options.dir, 'mcp.log'), announce);
  const bridge = createMcpBridge({
    send: (request) => contents()?.send('mcp:request', request),
    cancel: (id) => contents()?.send('mcp:cancel', id),
  });
  const server = createAgentServer({
    token: () => settings.token,
    callApp: bridge.call,
    log: log.add,
    version: app.getVersion(),
  });

  // One change at a time: a quick off-on must not race itself for the port.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => {});
    return next;
  };

  const apply = async () => {
    await server.stop();
    listening = false;
    problem = undefined;
    if (settings.enabled) {
      try {
        await server.start(settings.port);
        listening = true;
      } catch (error) {
        const taken = (error as NodeJS.ErrnoException).code === 'EADDRINUSE';
        problem = taken
          ? `Port ${settings.port} is in use. Is another Show Studio open? Close it, or pick another port.`
          : `Port ${settings.port} could not be opened: ${(error as Error).message}`;
      }
    }
    announce();
  };

  const change = (next: Partial<typeof settings>, restart = true) =>
    inTurn(async () => {
      const merged = { ...settings, ...next };
      writeMcpSettings(settingsFile, merged);
      settings = merged;
      if (restart) await apply();
      else announce();
      return status();
    });

  const fromWindow = (event: IpcMainEvent | IpcMainInvokeEvent) => event.sender === contents();
  const handle = (channel: string, work: (value: unknown) => unknown) =>
    ipcMain.handle(channel, (event, value: unknown) => {
      if (!fromWindow(event)) throw new Error('Not allowed');
      return work(value);
    });

  handle('mcp:getStatus', () => status());
  handle('mcp:setEnabled', (value) => change({ enabled: value === true }));
  handle('mcp:setPort', (value) => {
    if (!isUsablePort(value)) throw new Error('Choose a port from 1024 to 65535');
    return change({ port: value });
  });
  handle('mcp:newToken', () => change({ token: newToken() }, false));
  handle('mcp:copyConnection', (kind) => {
    // Written first, so the copied token is still the right one after a restart.
    writeMcpSettings(settingsFile, settings);
    clipboard.writeText(connectionText(kind === 'json' ? 'json' : 'command', settings.port, settings.token));
    return true;
  });

  handle('mcp:isWaiting', (id) => bridge.isWaiting(Number(id)));

  ipcMain.on('mcp:ready', (event, ready: unknown) => {
    if (fromWindow(event)) bridge.setReady(ready === true);
  });
  ipcMain.on('mcp:reply', (event, reply: AgentReply) => {
    if (fromWindow(event)) bridge.reply(reply);
  });
  // A page that reloads or crashes cannot say it stopped answering.
  app.on('browser-window-created', (_event, win) => {
    win.webContents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) bridge.setReady(false);
    });
    win.webContents.on('render-process-gone', () => bridge.setReady(false));
  });

  if (settings.enabled) void inTurn(apply);

  return {
    shutdown: () => void server.stop(),
  };
}
