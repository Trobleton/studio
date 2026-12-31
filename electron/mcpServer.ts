// The agent connection: an MCP server on 127.0.0.1 that lets an AI agent such as Claude Code read
// and change the open show. This file has the protocol and the security checks. It holds no show data: every
// tool call goes through `callApp` to the window. No Electron imports, so it can be tested.
//
// The MCP library checks neither Host, Origin nor a token, so that is done here, before a request
// reaches it.
import http from 'http';
import { createHash, timingSafeEqual } from 'crypto';
import { AsyncLocalStorage } from 'async_hooks';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { AGENT_TOOLS, SERVER_INSTRUCTIONS } from './mcpTools';
import type { AgentToolDef } from './mcpTools';
import { MAX_IMAGE_CHARS, MAX_RESULT_CHARS } from './mcpTypes';
import type { AgentFailure, AgentImage, AgentLogEntry, AgentOutcome, AgentToolName } from './mcpTypes';

const LOOPBACK = '127.0.0.1';
const MCP_PATH = '/mcp';
export const MAX_BODY_BYTES = 1024 * 1024;

export interface AgentServerOptions {
  /** Read for every request, so a new token makes the old one useless at once. */
  token: () => string;
  callApp: (tool: AgentToolName, args: Record<string, unknown>, signal?: AbortSignal) => Promise<AgentOutcome>;
  log: (entry: AgentLogEntry) => void;
  version: string;
}

export interface AgentServer {
  /** Rejects when the port cannot be opened (EADDRINUSE when it is taken). */
  start(port: number): Promise<number>;
  stop(): Promise<void>;
}

/** Only names of this computer. A web page that points its own name at 127.0.0.1 sends that name. */
export function isLocalHost(host: string | undefined): boolean {
  return /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/i.test(host ?? '');
}

/** Hashing first gives both sides one length, which the constant-time comparison needs. */
export function isRightToken(authorization: string | undefined, token: string): boolean {
  const sent = /^Bearer ([^\s]+)$/i.exec(authorization ?? '')?.[1];
  if (!sent || !token) return false;
  const digest = (text: string) => createHash('sha256').update(text).digest();
  return timingSafeEqual(digest(sent), digest(token));
}

class Refused extends Error {
  readonly status: number;
  readonly headers: Record<string, string>;
  constructor(status: number, message: string, headers: Record<string, string> = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}

/** Everything that can be decided from the request line and headers. Throws Refused. */
function checkRequest(req: http.IncomingMessage, token: string): void {
  if (!isLocalHost(req.headers.host)) throw new Refused(403, 'Host not allowed');
  // No supported client is a browser, and only browsers send Origin.
  if (req.headers.origin !== undefined) throw new Refused(403, 'Requests from web pages are not allowed');
  if (req.url !== MCP_PATH) throw new Refused(404, 'Not found');
  if (!isRightToken(req.headers.authorization, token)) {
    throw new Refused(401, 'Missing or wrong token', { 'WWW-Authenticate': 'Bearer' });
  }
  if (req.method !== 'POST') throw new Refused(405, 'Only POST is supported', { Allow: 'POST' });
  if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new Refused(415, 'Only application/json is supported');
  }
  if (Number(req.headers['content-length']) > MAX_BODY_BYTES) throw new Refused(413, 'Request too large');
}

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Refused(413, 'Request too large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new Refused(400, 'Not valid JSON');
  }
}

/** Who is calling: newer clients say so in every request, older ones only in the User-Agent. */
function clientName(req: http.IncomingMessage, body: unknown): string {
  const params = (body as { params?: { clientInfo?: { name?: unknown }; _meta?: Record<string, { name?: unknown }> } } | null)?.params;
  const name = params?._meta?.['io.modelcontextprotocol/clientInfo']?.name ?? params?.clientInfo?.name;
  return typeof name === 'string' && name ? name : (req.headers['user-agent'] ?? '').split(/[/\s]/)[0] || 'unknown';
}

/** Nothing but a PNG leaves here, whatever the window sent. The base64 is that of the PNG signature. */
const isPng = ({ mimeType, data }: AgentImage) =>
  mimeType === 'image/png' && typeof data === 'string' && data.startsWith('iVBORw0KGgo') && /^[A-Za-z0-9+/]+={0,2}$/.test(data);

const failed = (failure: AgentFailure) => ({
  isError: true,
  content: [{ type: 'text' as const, text: JSON.stringify({ ok: false, ...failure }) }],
});

export function createAgentServer(options: AgentServerOptions): AgentServer {
  const caller = new AsyncLocalStorage<string>();
  let running: { server: http.Server; close: () => Promise<void> } | null = null;

  const runTool = async ({ name: tool, image: mayHaveImage }: AgentToolDef, args: Record<string, unknown>, signal: AbortSignal) => {
    const started = Date.now();
    let outcome: AgentOutcome;
    try {
      outcome = await options.callApp(tool, args, signal);
    } catch (error) {
      console.error('Agent call:', error);
      outcome = { ok: false, failure: { error: 'internal_error', message: 'Show Studio could not answer this call.' } };
    }
    const text = outcome.ok ? JSON.stringify(outcome.result) : '';
    const image = outcome.ok && mayHaveImage ? outcome.image : undefined;
    if (outcome.ok && (text.length > MAX_RESULT_CHARS || (image && String(image.data).length > MAX_IMAGE_CHARS))) {
      outcome = {
        ok: false,
        song: outcome.song,
        failure: { error: 'result_too_large', message: 'The answer is too long. Ask for a smaller part.' },
      };
    }
    if (outcome.ok && image && !isPng(image)) {
      outcome = { ok: false, song: outcome.song, failure: { error: 'internal_error', message: 'Show Studio could not make the image.' } };
    }
    options.log({
      time: started,
      client: caller.getStore() ?? 'unknown',
      tool,
      song: outcome.song,
      result: outcome.ok ? 'ok' : outcome.failure.error,
      ms: Date.now() - started,
    });
    if (!outcome.ok) return failed(outcome.failure);
    const words = { type: 'text' as const, text };
    return { content: image ? [{ type: 'image' as const, data: image.data, mimeType: image.mimeType }, words] : [words] };
  };

  /** The library wants a fresh server object for every request. Nothing is kept between requests. */
  const buildServer = () => {
    const server = new McpServer(
      { name: 'kohada-show', title: 'Kohada Show Studio', version: options.version },
      { instructions: SERVER_INSTRUCTIONS }
    );
    for (const def of AGENT_TOOLS) {
      server.registerTool(
        def.name,
        {
          title: def.title,
          description: def.description,
          inputSchema: def.input,
          annotations: {
            readOnlyHint: def.readOnly,
            destructiveHint: def.destructive ?? false,
            idempotentHint: def.idempotent ?? true,
            openWorldHint: false,
          },
        },
        async (args, ctx) => runTool(def, args as Record<string, unknown>, ctx.mcpReq.signal)
      );
    }
    return server;
  };

  const refuse = (req: http.IncomingMessage, res: http.ServerResponse, error: Refused) => {
    options.log({
      time: Date.now(),
      client: (req.headers['user-agent'] ?? '').split(/[/\s]/)[0] || 'unknown',
      tool: 'refused',
      result: `${error.status} ${error.message}`,
      ms: 0,
    });
    if (res.headersSent) return void res.destroy();
    res.writeHead(error.status, { 'Content-Type': 'application/json', Connection: 'close', ...error.headers });
    res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32000, message: error.message } }));
  };

  return {
    async start(port) {
      if (running) throw new Error('Already running');
      const handler = createMcpHandler(buildServer, {
        responseMode: 'json',
        onerror: (error) => console.error('Agent connection:', error.message),
      });
      const answer = toNodeHandler(handler);
      const server = http.createServer((req, res) => {
        void (async () => {
          checkRequest(req, options.token());
          const body = await readBody(req);
          await caller.run(clientName(req, body), () => answer(req, res, body));
        })().catch((error) => {
          if (error instanceof Refused) return refuse(req, res, error);
          if (!req.destroyed) console.error('Agent connection:', error);
          if (res.headersSent) res.destroy();
          else res.writeHead(500).end();
        });
      });
      server.requestTimeout = 30_000;
      server.headersTimeout = 10_000;
      server.maxConnections = 64;
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen({ port, host: LOOPBACK, exclusive: true }, () => {
          server.off('error', reject);
          server.on('error', (error) => console.error('Agent connection:', error));
          resolve();
        });
      });
      running = {
        server,
        close: async () => {
          const closed = new Promise<void>((resolve) => server.close(() => resolve()));
          await handler.close().catch(() => {});
          server.closeAllConnections();
          await closed;
        },
      };
      return (server.address() as { port: number }).port;
    },
    async stop() {
      const stopping = running;
      running = null;
      await stopping?.close();
    },
  };
}
