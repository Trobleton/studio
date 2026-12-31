// What agents asked for: one JSON line per call in mcp.log, and the latest few in memory for the
// Agent panel. Names and results only, never the token or what was read.
import fs from 'fs';
import type { AgentLogEntry } from './mcpTypes';

const MAX_BYTES = 1024 * 1024;
const RECENT = 30;
/** A refused request is only logged again after this long, so a hostile page cannot flood the log. */
const REFUSED_QUIET_MS = 10_000;

export interface McpLog {
  add(entry: AgentLogEntry): void;
  recent(): AgentLogEntry[];
}

/** Text from outside, made safe for one line of a log. */
export function logText(value: unknown, max = 60): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .trim()
    .slice(0, max);
}

export function createMcpLog(file: string, onAdd: () => void = () => {}, maxBytes = MAX_BYTES): McpLog {
  let entries: AgentLogEntry[] = [];
  const refusedAt = new Map<string, number>();
  return {
    add(entry) {
      if (entry.tool === 'refused') {
        const last = refusedAt.get(entry.result);
        if (last !== undefined && entry.time - last < REFUSED_QUIET_MS) return;
        refusedAt.set(entry.result, entry.time);
      }
      const clean: AgentLogEntry = {
        time: entry.time,
        client: logText(entry.client) || 'unknown',
        tool: logText(entry.tool),
        result: logText(entry.result),
        ms: Math.round(entry.ms),
      };
      if (entry.song) clean.song = logText(entry.song, 80);
      entries = [clean, ...entries].slice(0, RECENT);
      try {
        const line = JSON.stringify({ ...clean, time: new Date(clean.time).toISOString() }) + '\n';
        const size = fs.existsSync(file) ? fs.statSync(file).size : 0;
        if (size + Buffer.byteLength(line) > maxBytes) fs.renameSync(file, `${file}.old`);
        fs.appendFileSync(file, line, 'utf8');
      } catch (error) {
        console.error('Agent log:', error);
      }
      onAdd();
    },
    recent: () => entries,
  };
}
