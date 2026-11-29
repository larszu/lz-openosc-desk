// MCP server for agents (Claude Code, Claude Desktop; issue #91). Electron main hosts it; the tools run
// in the renderer, which owns the serial port and the SCPI link, so this file only serves: the catalog
// (names, descriptions, JSON Schemas) comes from src/mcp/tools.ts over IPC, and every call is forwarded
// there. Streamable HTTP on 127.0.0.1 only, every request with a bearer token.
// CommonJS without Electron imports: scripts/check-mcp.mjs runs it in plain Node.
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { CallToolRequestSchema, ListToolsRequestSchema } = require('@modelcontextprotocol/sdk/types.js');

const HOST = '127.0.0.1';
const DEFAULT_PORT = 4200; // the dev server's 4199 + 1
const PORT_TRIES = 10; // 4200..4209
const TOKEN_RE = /^[0-9a-f]{64}$/;
const CALL_TIMEOUT_S = 60;

const toolError = (text) => ({ content: [{ type: 'text', text }], isError: true });

// open_capture names a file on this machine; the renderer cannot read files, so main reads it and
// forwards its text and name instead of the path (src/mcp/tools.ts FORWARDED checks what arrives).
// Only a .json byte capture of at most CAPTURE_MAX_BYTES: the tool is not a general file reader.
const CAPTURE_MAX_BYTES = 8 * 1024 * 1024;
function prepareOpenCapture(args, fsys = fs) {
  const p = args?.path;
  if (typeof p !== 'string' || !path.isAbsolute(p)) return { error: 'path must be an absolute file path' };
  if (path.extname(p).toLowerCase() !== '.json') return { error: `${path.basename(p)} is not a .json byte capture` };
  let st;
  try { st = fsys.statSync(p); } catch (e) { return { error: `Cannot open ${p}: ${e.code === 'ENOENT' ? 'no such file' : e.message}` }; }
  if (!st.isFile()) return { error: `${p} is not a file` };
  if (st.size > CAPTURE_MAX_BYTES) return { error: `${path.basename(p)} has ${st.size} bytes, over the ${CAPTURE_MAX_BYTES} byte limit` };
  try {
    const rest = { ...args };
    delete rest.path;
    return { args: { ...rest, text: fsys.readFileSync(p, 'utf8'), name: path.basename(p) } };
  } catch (e) {
    return { error: `Cannot read ${p}: ${e.message}` };
  }
}

// {port, token} in <userData>/mcp.json: the token is made once, so a client configured with it keeps
// working across restarts. Readable by the user only.
function loadConfig(dir) {
  const file = path.join(dir, 'mcp.json');
  let cfg = {};
  try { cfg = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* first start or unreadable: make a new one */ }
  const port = Number.isInteger(cfg.port) && cfg.port > 0 && cfg.port < 65536 ? cfg.port : DEFAULT_PORT;
  const token = typeof cfg.token === 'string' && TOKEN_RE.test(cfg.token) ? cfg.token : crypto.randomBytes(32).toString('hex');
  if (port !== cfg.port || token !== cfg.token) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ port, token }, null, 2), { mode: 0o600 });
  }
  return { port, token, file };
}

// Constant time, so the token can't be guessed a byte at a time from response timing.
function authorized(req, token) {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.authorization ?? '');
  if (!m) return false;
  const a = Buffer.from(m[1]), b = Buffer.from(token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function deny(res, status, text) {
  res.writeHead(status, { 'content-type': 'text/plain', ...(status === 401 ? { 'www-authenticate': 'Bearer' } : {}) });
  res.end(text);
}

// Stateless: one MCP Server and transport per request (the SDK's stateless pattern). A tool call is a
// single POST, so there is nothing to keep between requests.
async function serve(req, res, opts) {
  const server = new Server({ name: 'lz-openosc-desk', version: opts.version ?? '0' }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: opts.catalog() }));
  server.setRequestHandler(CallToolRequestSchema, async (r) => opts.call(r.params.name, r.params.arguments ?? {}));
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { void transport.close(); void server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res);
}

function listen(srv, port) {
  return new Promise((resolve, reject) => {
    const onError = (e) => { srv.off('listening', onListening); reject(e); };
    const onListening = () => { srv.off('error', onError); resolve(srv.address().port); };
    srv.once('error', onError);
    srv.once('listening', onListening);
    srv.listen(port, HOST);
  });
}

// opts: { catalog(): Tool[], call(name, args): Promise<CallToolResult>, token, port, version? }.
// Port 0 takes any free port (the check script); otherwise port..port+9, the first one free.
async function createMcpServer(opts) {
  if (!TOKEN_RE.test(opts.token)) throw new Error('MCP token must be 64 hex characters');
  const srv = http.createServer((req, res) => {
    // A browser page can't send this request without a CORS preflight this server never answers; an Origin
    // header means a browser sent it anyway (DNS rebinding): no.
    if (req.headers.origin) return deny(res, 403, 'Forbidden');
    if (!authorized(req, opts.token)) return deny(res, 401, 'Unauthorized: send Authorization: Bearer <token> (shown in the app under Agent access)');
    if (new URL(req.url ?? '/', 'http://localhost').pathname !== '/mcp') return deny(res, 404, 'Not found: the endpoint is /mcp');
    serve(req, res, opts).catch((e) => { if (!res.headersSent) deny(res, 500, String(e?.message ?? e)); });
  });
  const tries = opts.port === 0 ? 1 : PORT_TRIES;
  for (let i = 0; i < tries; i++) {
    try {
      const port = await listen(srv, opts.port + i);
      return { port, url: `http://${HOST}:${port}/mcp`, close: () => new Promise((r) => srv.close(() => r())) };
    } catch (e) {
      if (e.code !== 'EADDRINUSE' || i === tries - 1) throw e;
    }
  }
  throw new Error('unreachable');
}

// Main ⇄ renderer: a call goes out as 'mcp:call' {id, name, args}, its answer comes back through
// 'mcp:result'. The renderer registers the catalog ('mcp:catalog') once it has loaded. `send` returns
// false while there is no window to send to. Electron objects are passed in, so this runs in plain Node too.
// fsys: the file system open_capture reads (the check passes a fake one to test a read error).
function createForwarder({ ipcMain, send, isOurs = () => true, timeoutS = CALL_TIMEOUT_S, fsys = fs }) {
  let catalog = [], next = 0;
  const pending = new Map();
  const timeoutOf = (name) => catalog.find((t) => t.name === name)?._meta?.['lz-openosc-desk/timeoutS'] ?? timeoutS;

  ipcMain.handle('mcp:catalog', (e, tools) => {
    if (isOurs(e) && Array.isArray(tools)) catalog = tools;
  });
  ipcMain.handle('mcp:result', (e, msg) => {
    const p = isOurs(e) && pending.get(msg?.id);
    if (!p) return;
    pending.delete(msg.id);
    clearTimeout(p.timer);
    p.resolve(msg.result);
  });

  function call(name, rawArgs) {
    if (!catalog.length) return Promise.resolve(toolError('App window not ready: open LZ OpenOSC Desk and wait for it to load.'));
    let args = rawArgs;
    if (name === 'open_capture') {
      const prep = prepareOpenCapture(rawArgs, fsys);
      if (prep.error) return Promise.resolve(toolError(prep.error));
      args = prep.args;
    }
    const id = ++next;
    return new Promise((resolve) => {
      const timer = setTimeout(() => { pending.delete(id); resolve(toolError(`${name} timed out after ${timeoutOf(name)} s in the app`)); }, timeoutOf(name) * 1000);
      pending.set(id, { resolve, timer });
      if (!send('mcp:call', { id, name, args })) {
        pending.delete(id);
        clearTimeout(timer);
        resolve(toolError('App window not ready: open LZ OpenOSC Desk and wait for it to load.'));
      }
    });
  }

  // The window reloaded or closed: its calls will never be answered, and its catalog is gone until it
  // registers again.
  function reset(why) {
    catalog = [];
    for (const [id, p] of pending) { clearTimeout(p.timer); p.resolve(toolError(why)); pending.delete(id); }
  }

  return { call, catalog: () => catalog, reset };
}

module.exports = { createMcpServer, createForwarder, loadConfig, prepareOpenCapture };
