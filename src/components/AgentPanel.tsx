import React, { useEffect, useState } from 'react';
import { Bot, Copy } from 'lucide-react';
import { toast } from 'sonner';
import type { AgentChange } from '../lib/agent/agentRun';
import { changeCounts } from '../lib/useAgentBridge';
import type { AgentLogEntry, McpStatus } from '../types/kohada';

const TOOL_LABELS: Record<string, string> = {
  get_show: 'Read the show',
  get_song: 'Read a song',
  read_section: 'Read a section',
  list_cues: 'Read the cue list',
  check_song: 'Checked a song',
  show_in_app: 'Moved the editor',
  write_section: 'Rewrote a section',
  undo_last_write: 'Undid its last change',
  refused: 'Refused a request',
};

const report = (error: unknown) => toast.error(`Agent connection: ${(error as Error).message}`);

function callLine(entry: AgentLogEntry): string {
  return [TOOL_LABELS[entry.tool] ?? entry.tool, entry.song, entry.result === 'ok' ? '' : entry.result]
    .filter(Boolean)
    .join(' · ');
}

/** Rail button and panel for the agent connection. The lamp is lit while an agent can connect. */
export default function AgentPanel({ changes }: { changes: AgentChange[] }) {
  const api = window.kohadaAPI;
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [port, setPort] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmToken, setConfirmToken] = useState(false);

  useEffect(() => {
    api?.getMcpStatus?.().then(setStatus).catch(report);
    return api?.onMcpStatus?.(setStatus);
  }, [api]);

  const savedPort = status?.port;
  useEffect(() => {
    if (savedPort) setPort(String(savedPort));
  }, [savedPort]);

  if (!api?.getMcpStatus || !status) return null;

  const run = async (action: () => Promise<unknown> | undefined) => {
    setBusy(true);
    try {
      await action();
    } catch (error) {
      report(error);
    } finally {
      setBusy(false);
    }
  };
  const copy = (kind: 'command' | 'json') =>
    run(async () => {
      await api.copyMcpConnection?.(kind);
      toast.success(kind === 'command' ? 'Command copied. Paste it into a terminal.' : 'Settings copied.');
    });

  const { enabled, listening, problem, recent } = status;
  const state = listening ? 'On' : enabled ? 'Problem' : 'Off';
  const portNumber = Number(port);
  const portOk = Number.isInteger(portNumber) && portNumber >= 1024 && portNumber <= 65535;

  return (
    <div style={{ position: 'relative' }}>
      <button
        className={`rail-btn ${open ? 'active' : ''}`}
        data-testid="agent-button"
        onClick={() => setOpen((v) => !v)}
        title={`Agent Connection (${state})`}
        aria-label={`Agent Connection (${state})`}
      >
        <Bot size={16} />
        <span className={`rail-led ${listening ? 'on' : enabled ? 'problem' : ''}`} />
      </button>
      {open && (
        <>
          <div style={{ position: 'fixed', inset: 0, zIndex: 90 }} onClick={() => setOpen(false)} />
          {/* Keys stay in the panel: Space would otherwise start playback in the editor. */}
          <div
            className="native-menu agent-panel"
            role="dialog"
            aria-label="Agent connection"
            data-testid="agent-panel"
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === 'Escape') setOpen(false);
            }}
          >
            <label className="agent-switch">
              <span>
                <strong>Agent connection</strong>
                <span>Lets an AI agent on this PC, such as Claude Code, read and edit the open show.</span>
              </span>
              <input
                type="checkbox"
                role="switch"
                data-testid="agent-switch"
                checked={enabled}
                disabled={busy}
                onChange={(event) => {
                  const next = event.target.checked;
                  void run(() => api.setMcpEnabled?.(next));
                }}
              />
            </label>

            <div className={`agent-state ${listening ? 'on' : problem ? 'problem' : ''}`} role="status">
              {listening ? `On, at 127.0.0.1:${status.port}` : problem || 'Off. Nothing can connect.'}
              {problem && (
                <button className="btn btn-sm" disabled={busy} onClick={() => run(() => api.setMcpEnabled?.(true))}>
                  Try again
                </button>
              )}
            </div>

            <p>
              It can read the show, rewrite one section at a time and move the playhead. It cannot save, play, export or
              delete anything, and it cannot write while the show is playing.
            </p>

            {changes.length > 0 && (
              <>
                <div className="native-menu-sep" />
                <strong className="agent-heading">Changes by the agent</strong>
                <ul className="agent-calls agent-changes" data-testid="agent-changes">
                  {[...changes].reverse().map((change) => (
                    <li key={change.id} className={change.undone ? 'undone' : ''}>
                      <time>{new Date(change.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time>
                      <span>
                        {change.song} · {change.section}: {changeCounts(change)}
                        {change.undone && ' (undone)'}
                        <em>{change.reason}</em>
                      </span>
                    </li>
                  ))}
                </ul>
                <p>
                  Ctrl+Z takes back one change at a time. To take back the whole last request at once, open Show history
                  and restore “{changes[changes.length - 1].checkpoint}”.
                </p>
                <div className="native-menu-sep" />
              </>
            )}

            <div className="agent-row">
              <button className="btn btn-primary btn-sm" disabled={busy || !listening} onClick={() => copy('command')} data-testid="agent-copy">
                <Copy size={12} /> Copy command
              </button>
              <button className="btn btn-sm" disabled={busy || !listening} onClick={() => copy('json')}>
                Copy JSON
              </button>
            </div>
            <p>
              Paste the command into a terminal once to connect Claude Code. It contains a secret token: do not share it.
            </p>

            <div className="native-menu-sep" />
            <form
              className="agent-row"
              onSubmit={(event) => {
                event.preventDefault();
                if (portOk && portNumber !== status.port) void run(() => api.setMcpPort?.(portNumber));
              }}
            >
              <label htmlFor="agent-port">Port</label>
              <input id="agent-port" className="input" inputMode="numeric" value={port} onChange={(event) => setPort(event.target.value)} />
              <button className="btn btn-sm" disabled={busy || !portOk || portNumber === status.port}>
                Change
              </button>
              <span style={{ flex: 1 }} />
              {confirmToken ? (
                <>
                  <button type="button" className="btn btn-sm" onClick={() => setConfirmToken(false)}>
                    Cancel
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={busy}
                    onClick={() =>
                      run(async () => {
                        await api.newMcpToken?.();
                        setConfirmToken(false);
                        toast.success('New token made. Copy the command again to reconnect.');
                      })
                    }
                  >
                    Disconnect all
                  </button>
                </>
              ) : (
                <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setConfirmToken(true)} title="Makes the old token useless">
                  New token…
                </button>
              )}
            </form>
            {confirmToken && <p>Agents that use the old token stop working until you copy the command to them again.</p>}

            <div className="native-menu-sep" />
            <strong className="agent-heading">Recent calls</strong>
            {recent.length ? (
              <ul className="agent-calls" data-testid="agent-calls">
                {recent.map((entry, i) => (
                  <li key={`${entry.time}-${i}`} className={entry.result === 'ok' ? '' : 'failed'} title={`${entry.client} · ${entry.ms} ms`}>
                    <time>{new Date(entry.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</time>
                    <span>{callLine(entry)}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p>None yet.</p>
            )}
          </div>
        </>
      )}
    </div>
  );
}
