// Carries one agent call at a time id to the window and its answer back. The window owns the open
// show; this side only knows who is waiting for what. No Electron imports, so it can be tested.
import { APP_REPLY_TIMEOUT_MS } from './mcpTypes';
import type { AgentOutcome, AgentReply, AgentRequest, AgentToolName } from './mcpTypes';

const BUSY: AgentOutcome = {
  ok: false,
  failure: {
    error: 'app_busy',
    message: 'Show Studio did not answer. Its window may still be loading, or be frozen. Nothing was done. Try again in a few seconds.',
  },
};
const CANCELLED: AgentOutcome = { ok: false, failure: { error: 'cancelled', message: 'The request was cancelled.' } };

export interface McpBridge {
  call(tool: AgentToolName, args: Record<string, unknown>, signal?: AbortSignal): Promise<AgentOutcome>;
  /** The window started (true) or stopped (false) answering calls. */
  setReady(ready: boolean): void;
  reply(reply: AgentReply): void;
  /** False once a call was cancelled, timed out or answered. The window asks right before a change. */
  isWaiting(id: number): boolean;
}

export function createMcpBridge(options: {
  send: (request: AgentRequest) => void;
  cancel: (id: number) => void;
  timeoutMs?: number;
}): McpBridge {
  const timeoutMs = options.timeoutMs ?? APP_REPLY_TIMEOUT_MS;
  let nextId = 1;
  let ready = false;
  /** Sent, or waiting for the window to be ready. */
  const waiting = new Map<number, { request: AgentRequest; sent: boolean; finish: (outcome: AgentOutcome) => void }>();

  const send = (id: number) => {
    const item = waiting.get(id);
    if (!item) return;
    item.sent = true;
    options.send(item.request);
  };

  return {
    call(tool, args, signal) {
      return new Promise((resolve) => {
        if (signal?.aborted) return resolve(CANCELLED);
        const id = nextId++;
        const drop = (outcome: AgentOutcome) => {
          if (waiting.get(id)?.sent) options.cancel(id);
          finish(outcome);
        };
        const onAbort = () => drop(CANCELLED);
        const timer = setTimeout(() => drop(BUSY), timeoutMs);
        const finish = (outcome: AgentOutcome) => {
          if (!waiting.delete(id)) return;
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          resolve(outcome);
        };
        waiting.set(id, { request: { id, tool, args, deadline: Date.now() + timeoutMs }, sent: false, finish });
        signal?.addEventListener('abort', onAbort);
        if (ready) send(id);
      });
    },
    setReady(value) {
      ready = value;
      for (const [id, item] of [...waiting]) {
        if (ready && !item.sent) send(id);
        // The page that was working on it is gone.
        else if (!ready && item.sent) item.finish(BUSY);
      }
    },
    reply(reply) {
      const { id, ...outcome } = reply;
      waiting.get(id)?.finish(outcome);
    },
    isWaiting: (id) => waiting.has(id),
  };
}
