// Self-check for the standalone MCP server (dist-mcp/stdio.mjs, issue #101) against the fake device in
// scripts/mcp/mock-device.mjs: the SDK's stdio client spawns it the way Claude Code does. Rebuilds it first
// (under a second), so a stale bundle from before an edit is never what gets checked.
// Run: `npm run check` (node --import ./scripts/ts-resolve.mjs scripts/check-mcp-stdio.mjs).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { CATALOG } from '../src/mcp/tools.ts'; // run with --import ./scripts/ts-resolve.mjs

const root = fileURLToPath(new URL('..', import.meta.url));
const entry = path.join(root, 'dist-mcp/stdio.mjs');
const MOCK = './scripts/mcp/mock-device.mjs';
const BUSY = "The ZT703S is in use (LZ OpenOSC Desk has it open). Use the app's MCP server (Agent access) or close the app.";
let checks = 0;

execFileSync('npm', ['run', 'mcp:build'], { cwd: root, stdio: ['ignore', 'ignore', 'inherit'], shell: process.platform === 'win32' });

async function session(env = {}) {
  const transport = new StdioClientTransport({
    command: process.execPath, args: ['--import', MOCK, entry], cwd: root,
    env: { ...process.env, ...env }, stderr: 'pipe',
  });
  let stderr = '';
  transport.stderr?.on('data', (b) => { stderr += b; });
  const client = new Client({ name: 'check-mcp-stdio', version: '1' });
  await client.connect(transport);
  return { client, stderr: () => stderr };
}
const body = (r) => JSON.parse(r.content[0].text);
const errorText = (r) => (r.isError ? r.content[0].text : null);

// ---------------------------------------------------------------- a session on the fake meter
{
  const { client, stderr } = await session();
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name), CATALOG.map((t) => t.name), 'listTools: the CATALOG of src/mcp/tools.ts');
  assert.ok(tools.length >= 20 && tools.some((t) => t.name === 'dmm_read'), `listTools: ${tools.length} tools`);

  const id = body(await client.callTool({ name: 'identify', arguments: {} }));
  assert.deepEqual([id.link, id.firmware, id.model, id.profile], ['connected', '0.21.19', 'ZT703S', 'XDM1041'], `identify: the fake ZT703S on 0.21.19 (${JSON.stringify(id)})`);

  const dmm = await client.callTool({ name: 'dmm_read', arguments: {} });
  assert.equal(dmm.isError, undefined, `dmm_read: ${errorText(dmm)}`);
  assert.ok(Number.isFinite(body(dmm).value) && body(dmm).value > 1.5, `dmm_read: a value (${body(dmm).value})`);

  const write = await client.callTool({ name: 'scpi', arguments: { command: 'FUNC VOLT' } });
  assert.match(errorText(write) ?? '', /allow_write/, 'scpi: a non-query without allow_write is refused');
  const del = await client.callTool({ name: 'scpi', arguments: { command: 'MMEM:DEL "LOGS/SES00001.CSV"', allow_write: true } });
  assert.match(errorText(del) ?? '', /refused/, 'scpi: MMEM:DEL is refused');
  const q = await client.callTool({ name: 'scpi', arguments: { command: '*IDN?' } });
  assert.equal(body(q).reply, 'OpenOSC,XDM1041,TEST0001,0.21.19', 'scpi: a query reaches the device');

  const gen = await client.callTool({ name: 'generator_set', arguments: { freq_hz: 2000 } });
  assert.equal(gen.isError, undefined, `generator_set: unlocked it runs (${errorText(gen)})`);
  assert.equal(body(gen).readback['SOUR:FREQ?'], '2000', 'generator_set: the readback');

  const key = await client.callTool({ name: 'press_key', arguments: { key: 'HOLD' } });
  assert.equal(key.isError, undefined, `press_key: SYST:KEY on 0.21.19 (${errorText(key)})`);
  assert.ok(body(key).sent.includes('SYST:KEY HOLD'), 'press_key: the exact line sent');

  // screenshot: Node has no canvas, so the BMP from DISP:DATA? becomes a PNG by hand (src/mcp/png.ts).
  const shot = await client.callTool({ name: 'screenshot', arguments: {} });
  assert.equal(shot.isError, undefined, `screenshot: ${errorText(shot)}`);
  const png = Buffer.from(shot.content[1]?.data ?? '', 'base64');
  assert.deepEqual([shot.content[1]?.mimeType, png.subarray(1, 4).toString(), png.readUInt32BE(16), png.readUInt32BE(20)], ['image/png', 'PNG', 320, 240], 'screenshot: a 320x240 PNG');

  // open_capture: the app server's file rules, applied here too.
  const dir = mkdtempSync(path.join(tmpdir(), 'mcp-stdio-'));
  const notJson = path.join(dir, 'notes.txt');
  writeFileSync(notJson, 'x');
  assert.match(errorText(await client.callTool({ name: 'open_capture', arguments: { path: notJson } })) ?? '', /not a \.json byte capture/, 'open_capture: the .json rule');
  assert.match(errorText(await client.callTool({ name: 'open_capture', arguments: { path: 'rel.json' } })) ?? '', /absolute/, 'open_capture: an absolute path');
  await client.close();
  assert.match(stderr(), /connected: ZT703S · OpenOSC 0\.21\.19 · XDM1041 profile/, 'stderr: the connected device');
  checks += 18;
}

// ---------------------------------------------------------------- read-only
{
  const { client, stderr } = await session({ LZ_OSC_MCP_READONLY: '1' });
  const gen = await client.callTool({ name: 'generator_set', arguments: { freq_hz: 2000 } });
  assert.match(errorText(gen) ?? '', /blocked/, 'LZ_OSC_MCP_READONLY=1: generator_set is refused');
  const read = await client.callTool({ name: 'dmm_read', arguments: {} });
  assert.equal(read.isError, undefined, 'LZ_OSC_MCP_READONLY=1: a read still works');
  await client.close();
  assert.match(stderr(), /read-only/, 'LZ_OSC_MCP_READONLY=1: said on stderr');
  checks += 3;
}

// ---------------------------------------------------------------- the port held by the app; bad arguments
function run(args, env = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, args, { cwd: root, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (b) => { out += b; });
    p.stderr.on('data', (b) => { err += b; });
    const timer = setTimeout(() => p.kill(), 15000);
    p.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}
{
  const busy = await run(['--import', MOCK, entry], { LZ_OSC_MOCK: 'busy' });
  assert.notEqual(busy.code, 0, 'busy: exits non-zero');
  assert.ok(busy.err.includes(BUSY), `busy: says so on stderr (${busy.err})`);
  assert.equal(busy.out, '', 'busy: nothing on stdout');
  const old = await run(['--import', MOCK, entry], { LZ_OSC_MOCK: 'oldfw' });
  assert.ok(old.code !== 0 && old.code !== null, `old firmware: exits non-zero, does not hang (${old.code}, ${old.err})`);
  assert.match(old.err, /OpenOSC 0\.21\.3 is older than this server supports/, 'old firmware: says so');
  const bad = await run(['--import', MOCK, entry, '--port']);
  assert.notEqual(bad.code, 0, '--port without a path: exits non-zero');
  assert.match(bad.err, /--port needs a path/, '--port without a path: says so');
  checks += 7;
}

console.log(`check-mcp-stdio: ${checks} checks passed`);
