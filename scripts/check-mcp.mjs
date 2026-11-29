// Self-check for the MCP server Electron main hosts (electron/mcp-server.cjs, issue #91), in plain Node:
// token auth, 127.0.0.1 only, port fallback, the SDK client's listTools/callTool round trip, and the
// main ⇄ renderer forwarder with a fake ipcMain. Run: `npm run check`.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const require = createRequire(import.meta.url);
const { createForwarder, createMcpServer, loadConfig, prepareOpenCapture } = require('../electron/mcp-server.cjs');
let checks = 0;

const TOKEN = 'ab'.repeat(32);
const CATALOG = [
  { name: 'echo', description: 'Echo the arguments', inputSchema: { type: 'object', properties: { x: { type: 'number', description: 'x' } }, additionalProperties: false } },
  { name: 'slow', description: 'Never answers', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, _meta: { 'lz-openosc-desk/timeoutS': 0.2 } },
];
const call = async (name, args) => (name === 'echo'
  ? { content: [{ type: 'text', text: JSON.stringify({ name, args }) }] }
  : { content: [{ type: 'text', text: `no ${name}` }], isError: true });

// ---------------------------------------------------------------- config file
{
  const dir = mkdtempSync(path.join(tmpdir(), 'mcp-check-'));
  const a = loadConfig(dir), b = loadConfig(dir);
  assert.match(a.token, /^[0-9a-f]{64}$/, 'loadConfig: a 32-byte hex token');
  assert.equal(a.port, 4200, 'loadConfig: port 4200 by default');
  assert.deepEqual([b.token, b.port], [a.token, a.port], 'loadConfig: the token is made once');
  if (process.platform !== 'win32') assert.equal(statSync(a.file).mode & 0o777, 0o600, 'loadConfig: readable by the user only');
  writeFileSync(a.file, JSON.stringify({ port: 4300, token: 'short' }));
  const c = loadConfig(dir);
  assert.equal(c.port, 4300, 'loadConfig: keeps a configured port');
  assert.ok(c.token !== 'short' && /^[0-9a-f]{64}$/.test(c.token), 'loadConfig: replaces a bad token');
  assert.equal(JSON.parse(readFileSync(a.file, 'utf8')).token, c.token, 'loadConfig: saves the new token');
  writeFileSync(a.file, '{not json');
  assert.match(loadConfig(dir).token, /^[0-9a-f]{64}$/, 'loadConfig: survives a broken file');
  checks += 8;
}

// ---------------------------------------------------------------- HTTP server + SDK client
const srv = await createMcpServer({ catalog: () => CATALOG, call, token: TOKEN, port: 0, version: 'check' });
{
  assert.match(srv.url, /^http:\/\/127\.0\.0\.1:\d+\/mcp$/, 'createMcpServer: the URL is on 127.0.0.1');
  const post = (headers) => fetch(srv.url, {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
  assert.equal((await post({})).status, 401, 'auth: no token is 401');
  assert.equal((await post({ authorization: `Bearer ${'cd'.repeat(32)}` })).status, 401, 'auth: a wrong token is 401');
  assert.equal((await post({ authorization: `Bearer ${TOKEN.slice(1)}` })).status, 401, 'auth: a shorter token is 401');
  assert.equal((await post({ authorization: TOKEN })).status, 401, 'auth: a token without Bearer is 401');
  assert.equal((await post({ authorization: `Bearer ${TOKEN}`, origin: 'http://evil.example' })).status, 403, 'auth: a browser Origin is refused');
  assert.equal((await fetch(srv.url.replace('/mcp', '/other'), { headers: { authorization: `Bearer ${TOKEN}` } })).status, 404, 'auth: only /mcp');
  checks += 7;

  // Not reachable on another address of this machine: the socket is bound to loopback only.
  const other = Object.values((await import('node:os')).networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal);
  if (other) {
    const reached = await new Promise((resolve) => {
      const s = net.connect({ host: other.address, port: srv.port, timeout: 1000 }, () => { s.destroy(); resolve(true); });
      s.on('error', () => resolve(false));
      s.on('timeout', () => { s.destroy(); resolve(false); });
    });
    assert.equal(reached, false, `bind: not reachable on ${other.address}`);
    checks++;
  }

  const client = new Client({ name: 'check-mcp', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(srv.url), { requestInit: { headers: { authorization: `Bearer ${TOKEN}` } } }));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => [t.name, t.description, t.inputSchema]), CATALOG.map((t) => [t.name, t.description, t.inputSchema]), 'listTools: the catalog as registered');
  const r = await client.callTool({ name: 'echo', arguments: { x: 2 } });
  assert.deepEqual(JSON.parse(r.content[0].text), { name: 'echo', args: { x: 2 } }, 'callTool: round trip');
  const bad = await client.callTool({ name: 'other', arguments: {} });
  assert.equal(bad.isError, true, 'callTool: a tool error comes back as isError');
  await client.close();
  checks += 3;
}

// The configured port taken: the next one.
{
  const blocker = net.createServer();
  await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
  const taken = blocker.address().port;
  const s2 = await createMcpServer({ catalog: () => CATALOG, call, token: TOKEN, port: taken });
  assert.equal(s2.port, taken + 1, 'port: falls back to the next one');
  await s2.close();
  blocker.close();
  await assert.rejects(createMcpServer({ catalog: () => [], call, token: 'x', port: 0 }), /64 hex/, 'createMcpServer: refuses a bad token');
  checks += 2;
}
await srv.close();

// ---------------------------------------------------------------- forwarder (main ⇄ renderer)
{
  const handlers = {}, sent = [];
  const ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
  let windowOpen = true;
  const fwd = createForwarder({ ipcMain, send: (ch, msg) => { if (!windowOpen) return false; sent.push([ch, msg]); return true; }, isOurs: (e) => e.ours, timeoutS: 0.3 });
  const text = (r) => r.content[0].text;

  assert.match(text(await fwd.call('echo', {})), /App window not ready/, 'forwarder: no catalog yet');
  await handlers['mcp:catalog']({ ours: false }, CATALOG);
  assert.equal(fwd.catalog().length, 0, 'forwarder: a catalog from a foreign sender is ignored');
  await handlers['mcp:catalog']({ ours: true }, CATALOG);
  assert.deepEqual(fwd.catalog(), CATALOG, 'forwarder: the renderer registers its catalog');

  const p = fwd.call('echo', { x: 1 });
  assert.deepEqual(sent.at(-1), ['mcp:call', { id: 1, name: 'echo', args: { x: 1 } }], 'forwarder: the call goes to the renderer');
  await handlers['mcp:result']({ ours: false }, { id: 1, result: { content: [{ type: 'text', text: 'forged' }] } });
  await handlers['mcp:result']({ ours: true }, { id: 1, result: { content: [{ type: 'text', text: 'ok' }] } });
  assert.equal(text(await p), 'ok', 'forwarder: the answer for that id, not a foreign one');
  await handlers['mcp:result']({ ours: true }, { id: 99, result: {} }); // unknown id: ignored

  assert.match(text(await fwd.call('slow', {})), /slow timed out after 0.2 s/, 'forwarder: per-tool timeout from _meta');
  assert.match(text(await fwd.call('echo', {})), /echo timed out after 0.3 s/, 'forwarder: the default timeout');

  const pending = fwd.call('echo', {});
  fwd.reset('The app window reloaded');
  assert.equal(text(await pending), 'The app window reloaded', 'forwarder: a reload answers pending calls');
  assert.equal(fwd.catalog().length, 0, 'forwarder: and drops the catalog until it registers again');

  await handlers['mcp:catalog']({ ours: true }, CATALOG);
  windowOpen = false;
  assert.match(text(await fwd.call('echo', {})), /App window not ready/, 'forwarder: no window to send to');
  checks += 10;
}

// ---------------------------------------------------------------- open_capture: main reads the file
{
  const dir = mkdtempSync(path.join(tmpdir(), 'mcp-capture-'));
  const good = path.join(dir, 'visca.json'), body = '{"format":"lz-openosc-bytes"}';
  writeFileSync(good, body);
  const big = path.join(dir, 'big.json');
  writeFileSync(big, Buffer.alloc(8 * 1024 * 1024 + 1, 32));
  mkdirSync(path.join(dir, 'folder.json'));
  assert.deepEqual(prepareOpenCapture({ path: good, protocol: 'visca' }), { args: { protocol: 'visca', text: body, name: 'visca.json' } }, 'prepareOpenCapture: text and name instead of the path');
  assert.match(prepareOpenCapture({ path: path.join(dir, 'gone.json') }).error, /no such file/, 'prepareOpenCapture: a missing file');
  assert.match(prepareOpenCapture({ path: path.join(dir, 'notes.txt') }).error, /not a \.json byte capture/, 'prepareOpenCapture: a wrong extension');
  assert.match(prepareOpenCapture({ path: big }).error, /8388609 bytes, over the 8388608 byte limit/, 'prepareOpenCapture: too big');
  assert.match(prepareOpenCapture({ path: 'visca.json' }).error, /absolute/, 'prepareOpenCapture: a relative path');
  assert.match(prepareOpenCapture({ path: path.join(dir, 'folder.json') }).error, /is not a file/, 'prepareOpenCapture: a folder');
  const failing = { statSync: () => ({ isFile: () => true, size: 10 }), readFileSync: () => { throw new Error('EACCES: permission denied'); } };
  assert.match(prepareOpenCapture({ path: good }, failing).error, /Cannot read .*permission denied/, 'prepareOpenCapture: a read error');
  checks += 7;

  // The forwarder sends what was read; on an error the renderer never sees the call.
  const handlers = {}, sent = [];
  const fwd = createForwarder({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } }, send: (ch, msg) => { sent.push(msg); return true; }, timeoutS: 0.3 });
  await handlers['mcp:catalog']({}, CATALOG);
  const p = fwd.call('open_capture', { path: good });
  assert.deepEqual(sent.at(-1), { id: 1, name: 'open_capture', args: { text: body, name: 'visca.json' } }, 'forwarder: open_capture goes out with the file text, not the path');
  await handlers['mcp:result']({}, { id: 1, result: { content: [{ type: 'text', text: 'ok' }] } });
  assert.equal((await p).content[0].text, 'ok', 'forwarder: open_capture answers from the renderer');
  const miss = await fwd.call('open_capture', { path: path.join(dir, 'gone.json') });
  assert.ok(miss.isError && /no such file/.test(miss.content[0].text), 'forwarder: a read error is the answer');
  assert.equal(sent.length, 1, 'forwarder: and no call reaches the renderer');
  checks += 4;
}

console.log(`check-mcp: ${checks} checks passed`);
