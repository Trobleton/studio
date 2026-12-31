// The agent connection's own settings file (mcp.json): switch, port and token. It is not part of
// config.json, because the renderer rewrites that file as a whole and must not hold the token.
import fs from 'fs';
import path from 'path';
import { randomBytes } from 'crypto';
import { MCP_DEFAULT_PORT } from './mcpTypes';

export interface McpSettings {
  enabled: boolean;
  port: number;
  token: string;
}

export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

export function isUsablePort(port: unknown): port is number {
  return typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65535;
}

/** Off unless the file clearly says on. A missing or damaged file gives the defaults and a new token. */
export function readMcpSettings(file: string): McpSettings {
  let raw: Partial<McpSettings> | null = null;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<McpSettings> | null;
  } catch {
    /* first run, or unreadable */
  }
  const token = typeof raw?.token === 'string' && /^[\w-]{43}$/.test(raw.token) ? raw.token : null;
  return {
    enabled: raw?.enabled === true && token !== null,
    port: isUsablePort(raw?.port) ? raw.port : MCP_DEFAULT_PORT,
    token: token ?? newToken(),
  };
}

export function writeMcpSettings(file: string, settings: McpSettings): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(settings, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(temp, file);
}
