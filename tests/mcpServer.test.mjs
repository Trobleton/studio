// The agent connection over real HTTP: a real server on a free port, called by the MCP library's own
// client and, for what a well-behaved client never sends, by hand.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { loadElectronModules } from './loadTs.mjs';

const { mcpServer, mcpTools, mcpBridge, mcpLog, mcpSettings, mcpTypes } = await loadElectronModules([
  'mcpTypes', 'mcpTools', 'mcpSettings', 'mcpLog', 'mcpBridge', 'mcpServer',
]);

const dir = mkdtempSync(join(tmpdir(), 'kss-mcp-test-'));
const logFile = join(dir, 'mcp.log');
let token = mcpSettings.newToken();
let calls = [];
let answer = async () => ({ ok: true, result: { hello: 'world' }, song: 'Song A' });
const log = mcpLog.createMcpLog(logFile);
const server = mcpServer.createAgentServer({
  token: () => token,
  callApp: (tool, args, signal) => {
    calls.push({ tool, args, signal });
    return answer(tool, args, signal);
  },
  log: log.add,
  version: '1.2.3',
});
let port;
before(async () => {
  port = await server.start(0);
});
after(async () => {
  await server.stop();
  rmSync(dir, { recursive: true, force: true });
});

const LIST = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
/** One request by hand. `headers` replace the good ones; undefined leaves one out. */
function raw({ method = 'POST', path = '/mcp', body = LIST, host = '127.0.0.1', to = port, headers = {} } = {}) {
  const all = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    Authorization: `Bearer ${token}`,
    ...headers,
  };
  for (const key of Object.keys(all)) if (all[key] === undefined) delete all[key];
  return new Promise((resolve, reject) => {
    const req = http.request({ host, port: to, method, path, headers: all, timeout: 5000, agent: false }, (res) => {
      let text = '';
      res.on('data', (part) => (text += part));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(body);
  });
}

async function connect(name = 'test-client', options = {}, bearer = token) {
  const client = new Client({ name, version: '1' }, options);
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
      requestInit: { headers: { Authorization: `Bearer ${bearer}` } },
    })
  );
  return client;
}
const MODERN = { versionNegotiation: { mode: { pin: '2026-07-28' } } };
const json = (result) => JSON.parse(result.content[0].text);

for (const [era, options] of [['2025', {}], ['2026-07-28', MODERN]]) {
  test(`a real ${era} client lists the tools and calls one`, async () => {
    calls = [];
    const client = await connect(`client-${era}`, options);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map((t) => t.name), ['get_show', 'get_song', 'read_section', 'list_cues', 'view_cues', 'check_song', 'show_in_app', 'write_section', 'undo_last_write']);
    assert.match(client.getInstructions(), /cannot play, save, export or delete/);
    const result = await client.callTool({ name: 'read_section', arguments: { songId: 's', sectionId: 'x' } });
    assert.deepEqual(json(result), { hello: 'world' });
    assert.deepEqual(calls.map(({ tool, args }) => ({ tool, args })), [{ tool: 'read_section', args: { songId: 's', sectionId: 'x' } }]);
    await client.close();
  });
}

test('the tools say which of them write, and none can save, export, delete or play', async () => {
  const client = await connect();
  const hints = Object.fromEntries((await client.listTools()).tools.map((t) => [t.name, t.annotations]));
  await client.close();
  for (const def of mcpTools.AGENT_TOOLS) {
    const writes = ['write_section', 'undo_last_write'].includes(def.name);
    assert.equal(def.readOnly, !writes && def.name !== 'show_in_app');
    assert.deepEqual([hints[def.name].readOnlyHint, hints[def.name].destructiveHint], [def.readOnly, writes]);
    assert.doesNotMatch(def.name, /save|export|share|play|delete|open|close|restore|midi/);
  }
  assert.ok(mcpTools.SERVER_INSTRUCTIONS.length < 4096, 'Claude Code cuts them there');
});

test('unknown tools and bad arguments never reach the app', async () => {
  calls = [];
  const client = await connect();
  for (const request of [
    { name: 'delete_show', arguments: {} },
    { name: 'get_song', arguments: {} },
    { name: 'get_song', arguments: { songId: 7 } },
    { name: 'get_show', arguments: { path: 'C:/secret' } },
    { name: 'list_cues', arguments: { page: 99 } },
    { name: 'view_cues', arguments: {} },
    { name: 'view_cues', arguments: { cues: [] } },
    { name: 'view_cues', arguments: { cues: Array(13).fill('A') } },
    { name: 'view_cues', arguments: { cues: ['x'.repeat(101)] } },
    { name: 'view_cues', arguments: { cues: ['A'], path: 'C:/secret.png' } },
    { name: 'write_section', arguments: { songId: 's', sectionId: 'x', items: [], reason: 'r' } },
    { name: 'write_section', arguments: { songId: 's', sectionId: 'x', expectedRev: 'r', reason: 'r', items: [{ type: 'color', at: { bar: 1 }, colour: 'Red' }] } },
    { name: 'write_section', arguments: { songId: 's', sectionId: 'x', expectedRev: 'r', reason: 'r', items: [{ type: 'laser', at: { bar: 1 } }] } },
  ]) {
    const refused = await client.callTool(request).then((r) => r.isError === true, () => true);
    assert.ok(refused, JSON.stringify(request));
  }
  assert.equal(calls.length, 0);
  await client.close();
});

test('two clients at once each get their own answers', async () => {
  answer = async (_tool, args) => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { ok: true, result: { songId: args.songId } };
  };
  const [a, b] = await Promise.all([connect('one', MODERN), connect('two')]);
  const got = await Promise.all(
    Array.from({ length: 20 }, (_, i) => (i % 2 ? a : b).callTool({ name: 'get_song', arguments: { songId: `s${i}` } }))
  );
  got.forEach((result, i) => assert.equal(json(result).songId, `s${i}`));
  await Promise.all([a.close(), b.close()]);
  const names = new Set(log.recent().map((entry) => entry.client));
  assert.ok(names.has('one'));
  answer = async () => ({ ok: true, result: { hello: 'world' }, song: 'Song A' });
});

test('without the right token: 401', async () => {
  calls = [];
  for (const Authorization of [undefined, '', 'Bearer', 'Bearer ', 'Bearer wrong', `Basic ${token}`, `Bearer ${token}x`, `Bearer ${token.slice(1)}`, token]) {
    const res = await raw({ headers: { Authorization } });
    assert.equal(res.status, 401, String(Authorization));
    assert.equal(res.headers['www-authenticate'], 'Bearer');
  }
  await assert.rejects(connect('stranger', {}, 'wrong'));
  assert.equal(calls.length, 0);
  assert.equal(mcpServer.isRightToken('Bearer ', ''), false);
});

test('a new token makes the old one useless at once', async () => {
  const client = await connect();
  const old = token;
  token = mcpSettings.newToken();
  await assert.rejects(client.callTool({ name: 'get_show', arguments: {} }));
  assert.equal((await raw({ headers: { Authorization: `Bearer ${old}` } })).status, 401);
  assert.equal((await raw()).status, 200);
});

test('a host name that is not this computer: 403 (DNS rebinding)', async () => {
  for (const Host of ['evil.example', `evil.example:${port}`, '127.0.0.1.evil.example', 'localhost.evil.example', '192.168.1.5', '0.0.0.0', '127.0.0.1@evil.example']) {
    assert.equal((await raw({ headers: { Host } })).status, 403, Host);
  }
  // An empty one, and none at all, which only HTTP/1.0 allows.
  for (const head of ['POST /mcp HTTP/1.1\r\nHost:\r\n', 'POST /mcp HTTP/1.0\r\n']) {
    const reply = await new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1', () => {
        socket.write(`${head}Authorization: Bearer ${token}\r\nContent-Type: application/json\r\nContent-Length: ${LIST.length}\r\n\r\n${LIST}`);
      });
      socket.once('data', (data) => (socket.destroy(), resolve(String(data)))).once('error', reject);
    });
    assert.match(reply, /^HTTP\/1\.1 403/, head);
  }
  for (const Host of [`127.0.0.1:${port}`, `localhost:${port}`, 'LOCALHOST', `[::1]:${port}`]) {
    assert.equal((await raw({ headers: { Host } })).status, 200, Host);
  }
  assert.equal(mcpServer.isLocalHost(undefined), false);
});

test('any request from a web page: 403, even with the token, and no CORS headers', async () => {
  for (const Origin of ['https://evil.example', `http://127.0.0.1:${port}`, 'http://localhost', 'null', '']) {
    const res = await raw({ headers: { Origin } });
    assert.equal(res.status, 403, Origin);
    assert.ok(!Object.keys(res.headers).some((name) => name.startsWith('access-control')));
  }
  const preflight = await raw({ method: 'OPTIONS', body: '', headers: { Origin: 'https://evil.example', Authorization: undefined, 'Access-Control-Request-Method': 'POST' } });
  assert.equal(preflight.status, 403);
});

test('only POST to /mcp, only JSON, at most 1 MB', async () => {
  for (const method of ['GET', 'DELETE', 'PUT', 'HEAD']) assert.equal((await raw({ method, body: '' })).status, 405, method);
  for (const path of ['/', '/mcp/', '/mcp?x=1', '/.well-known/oauth-protected-resource', '//mcp']) assert.equal((await raw({ path })).status, 404, path);
  for (const type of ['text/plain', 'application/x-www-form-urlencoded', undefined, 'application/jsonx']) {
    assert.equal((await raw({ headers: { 'Content-Type': type } })).status, 415, String(type));
  }
  assert.equal((await raw({ body: '{nope' })).status, 400);

  const big = JSON.stringify({ pad: 'x'.repeat(mcpServer.MAX_BODY_BYTES) });
  const tooBig = (headers) => raw({ body: big, headers }).then((r) => r.status, (error) => error.code);
  assert.ok([413, 'ECONNRESET', 'EPIPE', 'ECONNABORTED'].includes(await tooBig({ 'Content-Length': Buffer.byteLength(big) })));
  assert.ok([413, 'ECONNRESET', 'EPIPE', 'ECONNABORTED'].includes(await tooBig({ 'Transfer-Encoding': 'chunked' })));
  assert.equal((await raw()).status, 200, 'still serving');
});

test('it listens on 127.0.0.1 only', async (t) => {
  const others = Object.values(networkInterfaces()).flat().filter((a) => a.family === 'IPv4' && !a.internal);
  if (!others.length) return t.skip('this computer has no network address');
  for (const { address } of others) {
    const connected = await new Promise((resolve) => {
      const socket = net.connect({ host: address, port, timeout: 1500 });
      const done = (value) => () => (socket.destroy(), resolve(value));
      socket.on('connect', done(true)).on('error', done(false)).on('timeout', done(false));
    });
    assert.equal(connected, false, address);
  }
});

test('when it is stopped nothing is listening, and a taken port is reported', async () => {
  const make = () => mcpServer.createAgentServer({ token: () => token, callApp: answer, log: () => {}, version: '1' });
  const first = make();
  const at = await first.start(0);
  assert.equal((await raw({ to: at })).status, 200);
  const second = make();
  await assert.rejects(second.start(at), { code: 'EADDRINUSE' });
  await first.stop();
  await assert.rejects(raw({ to: at }), { code: 'ECONNREFUSED' });
  assert.equal(await second.start(at), at, 'a failed start can be tried again');
  await second.stop();
});

test('an answer from the app that failed, is too long or never came is an error for the agent', async () => {
  const client = await connect();
  const call = () => client.callTool({ name: 'get_show', arguments: {} });

  answer = async () => ({ ok: false, failure: { error: 'no_show_open', message: 'Ask the owner to open one.' } });
  let result = await call();
  assert.equal(result.isError, true);
  assert.deepEqual(json(result), { ok: false, error: 'no_show_open', message: 'Ask the owner to open one.' });

  answer = async () => ({ ok: true, result: 'x'.repeat(mcpTypes.MAX_RESULT_CHARS) });
  assert.equal(json(await call()).error, 'result_too_large');

  answer = async () => {
    throw new Error('C:/private/path');
  };
  const { error, message } = json(await call());
  assert.equal(error, 'internal_error');
  assert.doesNotMatch(message, /private/);

  const silent = mcpBridge.createMcpBridge({ send: () => {}, cancel: () => {}, timeoutMs: 50 });
  silent.setReady(true);
  answer = silent.call;
  assert.equal(json(await call()).error, 'app_busy');
  answer = async () => ({ ok: true, result: { hello: 'world' }, song: 'Song A' });
  await client.close();
});

test('only view_cues may answer with an image, and only with a PNG of a sane size', async () => {
  const client = await connect();
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(60)]).toString('base64');
  const call = async (image, name = 'view_cues') => {
    answer = async () => ({ ok: true, result: { looks: [] }, image });
    return client.callTool({ name, arguments: name === 'view_cues' ? { cues: ['A'] } : {} });
  };
  assert.deepEqual((await call({ mimeType: 'image/png', data: png })).content, [
    { type: 'image', mimeType: 'image/png', data: png },
    { type: 'text', text: '{"looks":[]}' },
  ]);
  assert.deepEqual((await call(undefined)).content.map((part) => part.type), ['text'], 'no diagram at all');
  assert.deepEqual((await call({ mimeType: 'image/png', data: png }, 'get_show')).content.map((part) => part.type), ['text']);
  for (const image of [
    { mimeType: 'image/svg+xml', data: png },
    { mimeType: 'image/png', data: Buffer.from('MZ not a picture').toString('base64') },
    { mimeType: 'image/png', data: `${png.slice(0, 40)}<script>` },
    { mimeType: 'image/png', data: 7 },
  ]) {
    const result = await call(image);
    assert.deepEqual([result.isError, result.content.length, JSON.parse(result.content[0].text).error], [true, 1, 'internal_error']);
  }
  const huge = await call({ mimeType: 'image/png', data: png.slice(0, 40).padEnd(mcpTypes.MAX_IMAGE_CHARS + 4, 'A') });
  assert.deepEqual([huge.isError, huge.content.length, JSON.parse(huge.content[0].text).error], [true, 1, 'result_too_large']);
  answer = async () => ({ ok: true, result: { hello: 'world' }, song: 'Song A' });
  await client.close();
});

for (const [era, body, headers] of [
  ['2025', { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_show', arguments: {} } }, {}],
  [
    '2026-07-28',
    {
      jsonrpc: '2.0', id: 5, method: 'tools/call',
      params: {
        name: 'get_show', arguments: {},
        _meta: {
          'io.modelcontextprotocol/protocolVersion': '2026-07-28',
          'io.modelcontextprotocol/clientInfo': { name: 'raw', version: '1' },
          'io.modelcontextprotocol/clientCapabilities': {},
        },
      },
    },
    { 'MCP-Protocol-Version': '2026-07-28', 'Mcp-Method': 'tools/call', 'Mcp-Name': 'get_show' },
  ],
]) {
  test(`a ${era} client that hangs up cancels its call`, async () => {
    let aborted;
    const wasAborted = new Promise((resolve) => (aborted = resolve));
    let arrived;
    const hasArrived = new Promise((resolve) => (arrived = resolve));
    answer = (_tool, _args, signal) => {
      arrived();
      signal.addEventListener('abort', () => aborted(true));
      return new Promise(() => {});
    };
    const text = JSON.stringify(body);
    const req = http.request({
      host: '127.0.0.1', port, method: 'POST', path: '/mcp',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}`, ...headers },
    });
    req.on('error', () => {});
    req.end(text);
    await hasArrived;
    req.destroy();
    const result = await Promise.race([wasAborted, new Promise((resolve) => setTimeout(resolve, 2000, false))]);
    assert.equal(result, true);
    answer = async () => ({ ok: true, result: { hello: 'world' }, song: 'Song A' });
  });
}

test('the bridge waits for the window, drops late work and forgets a page that is gone', async () => {
  const sent = [];
  const cancelled = [];
  const bridge = mcpBridge.createMcpBridge({ send: (r) => sent.push(r), cancel: (id) => cancelled.push(id), timeoutMs: 80 });

  // Not ready yet (the app is starting): held, then sent.
  const early = bridge.call('get_show', {});
  assert.equal(sent.length, 0);
  bridge.setReady(true);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].deadline <= Date.now() + 80);
  bridge.reply({ id: sent[0].id, ok: true, result: 1 });
  assert.deepEqual(await early, { ok: true, result: 1 });

  // No answer in time.
  assert.equal((await bridge.call('get_show', {})).failure.error, 'app_busy');
  assert.deepEqual(cancelled, [sent[1].id]);
  assert.equal(bridge.isWaiting(sent[1].id), false, 'the window must not act on it any more');
  bridge.reply({ id: sent[1].id, ok: true, result: 'late' });

  // The client hung up.
  const stop = new AbortController();
  const hung = bridge.call('get_show', {}, stop.signal);
  stop.abort();
  assert.equal((await hung).failure.error, 'cancelled');
  assert.deepEqual(cancelled, [sent[1].id, sent[2].id]);
  assert.equal((await bridge.call('get_show', {}, stop.signal)).failure.error, 'cancelled');

  // The window reloaded while it was working.
  const lost = bridge.call('get_show', {});
  bridge.setReady(false);
  assert.equal((await lost).failure.error, 'app_busy');
  // Never ready.
  assert.equal((await bridge.call('get_show', {})).failure.error, 'app_busy');
  assert.equal(sent.length, 4);
});

test('the log has who, what and the result, but never the token or contents', async () => {
  answer = async () => ({ ok: true, result: { secret: 'section contents' }, song: 'Song\nB' });
  const client = await connect('logged-client', MODERN);
  await client.callTool({ name: 'get_song', arguments: { songId: 'id-in-args' } });
  await client.close();
  const [entry] = log.recent();
  assert.equal(entry.client, 'logged-client');
  assert.equal(entry.tool, 'get_song');
  assert.equal(entry.song, 'Song B');
  assert.equal(entry.result, 'ok');
  const text = readFileSync(logFile, 'utf8');
  assert.ok(text.trim().split('\n').every((line) => JSON.parse(line).time));
  assert.match(text, /"refused".*401 Missing or wrong token/);
  assert.match(text, /403 Requests from web pages/);
  assert.match(text, /403 Host not allowed/);
  assert.doesNotMatch(text, /section contents|id-in-args/);
  assert.ok(!text.includes(token));
});

test('the log keeps one older file and is not flooded by refused requests', () => {
  const file = join(dir, 'small.log');
  const small = mcpLog.createMcpLog(file, () => {}, 400);
  const entry = (time, more) => ({ time, client: 'c', tool: 'get_show', result: 'ok', ms: 1, ...more });
  for (let i = 0; i < 20; i++) small.add(entry(i));
  assert.ok(existsSync(`${file}.old`));
  assert.ok(readFileSync(file, 'utf8').length <= 400);
  const before = small.recent().length;
  for (let i = 0; i < 50; i++) small.add(entry(100 + i, { tool: 'refused', result: '401' }));
  assert.equal(small.recent().length, before + 1);
});

test('settings: off by default, remembered, and safe when damaged', () => {
  const file = join(dir, 'sub', 'mcp.json');
  const first = mcpSettings.readMcpSettings(file);
  assert.deepEqual([first.enabled, first.port], [false, 38470]);
  assert.equal(Buffer.from(first.token, 'base64url').length, 32);
  assert.notEqual(first.token, mcpSettings.readMcpSettings(file).token);

  mcpSettings.writeMcpSettings(file, { ...first, enabled: true, port: 40001 });
  assert.deepEqual(mcpSettings.readMcpSettings(file), { ...first, enabled: true, port: 40001 });

  for (const text of ['', 'null', '{', '{"enabled":true}', '{"enabled":"yes","token":""}', JSON.stringify({ enabled: true, port: 80, token: 'short' })]) {
    writeFileSync(file, text);
    const read = mcpSettings.readMcpSettings(file);
    assert.deepEqual([read.enabled, read.port, read.token.length], [false, 38470, 43], text);
  }
});
