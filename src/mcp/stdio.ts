/// <reference types="node" />
// Standalone MCP server over stdio (issue #101): the agent tools of the desktop app without the app.
// It opens the ZT703S itself with `serialport` and runs the app's own code in Node: the SCPI link
// (src/link.ts), the connect/identify path and instrument loops (src/io), the store, and the tools
// (src/mcp/bridge.ts runTool, catalog from ./tools). Built to dist-mcp/stdio.mjs (vite.mcp.config.ts).
// stdout carries the MCP protocol, so everything else goes to stderr.
// The USB port is exclusive: while the app has the device, this exits with BUSY_TEXT.
import { realpathSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { answerFw, connect, disconnect } from '../io';
import { errText, get } from '../io/core';
import { sleep } from '../link';
import { useDev } from '../store';
import { runTool, type ToolResult } from './bridge';
import { busyMessage, nodeSerial, portArg, type NodeSerial, type Opener, type PortListing } from './nodeport';
import { useAgent } from './state';
import { CATALOG } from './tools';

declare global {
  // Test hooks, set by a --import preload (scripts/mcp/mock-device.mjs): a fake device instead of serialport.
  var __lzOscOpenPort: Opener | undefined;
  var __lzOscListPorts: (() => Promise<PortListing[]>) | undefined;
}

// The same catalog the app's HTTP server serves.
export const stdioTools = () => CATALOG;

const log = (...a: unknown[]) => console.error('[lz-openosc-desk-mcp]', ...a);
const toolError = (text: string): ToolResult => ({ content: [{ type: 'text', text }], isError: true });

function die(message: string, code = 1): never {
  log(message);
  process.exit(code);
}

// serialport loads only here: it is an optional dependency the Electron app never needs.
async function serialportIo(): Promise<{ list: () => Promise<PortListing[]>; opener: Opener }> {
  if (globalThis.__lzOscOpenPort) return { opener: globalThis.__lzOscOpenPort, list: globalThis.__lzOscListPorts ?? (async () => []) };
  let mod: typeof import('serialport');
  try { mod = await import('serialport'); } catch (e) {
    die(`The serialport package is missing (${errText(e)}). Run npm install in the lz-openosc-desk folder.`);
  }
  const { SerialPort } = mod;
  return {
    list: () => SerialPort.list(),
    // hupcl:false: closing must not drop DTR (a DTR change resets the SCPI session); lock:true: one owner.
    opener: (path, baudRate) => new SerialPort({ path, baudRate, autoOpen: false, hupcl: false, lock: true }) as unknown as NodeSerial,
  };
}

// The firmware dialog of the app has no one to ask here: below FW.min the connect is declined.
// Deferred: askFw() sets fwWarn before it stores the resolver, so answering inside the listener
// would find no resolver and leave connect() waiting forever.
function declineOldFirmware(): { reason: string | null } {
  const out = { reason: null as string | null };
  useDev.subscribe((s, prev) => {
    if (!s.fwWarn || prev.fwWarn) return;
    const version = s.caps.install?.version;
    out.reason = version ? `OpenOSC ${version} is older than this server supports. Update the firmware (the app's Firmware view does it).` : 'The firmware version could not be read from *IDN?.';
    queueMicrotask(() => answerFw(false));
  });
  return out;
}

// The app's toasts, on stderr.
function logErrors() {
  useDev.subscribe((s, prev) => { if (s.errors !== prev.errors && s.error) log(s.error); });
}

// A pulled cable, a MODE key re-enumerating USB or a failed profile switch (switching → disconnected):
// connect again, as long as the server runs.
let stopping = false;
function keepConnected() {
  let retrying = false;
  useDev.subscribe((s, prev) => {
    if (stopping || retrying || (prev.link !== 'connected' && prev.link !== 'switching') || s.link !== 'disconnected') return;
    retrying = true;
    log('device lost: reconnecting');
    void (async () => {
      while (!stopping && get().link !== 'connected') {
        await sleep(2000);
        if (get().link === 'disconnected') await connect();
      }
      if (get().link === 'connected') log(`reconnected: ${describe()}`);
      retrying = false;
    })();
  });
}

const describe = () => { const { caps, profile } = get(); return `${caps.board} · ${caps.firmware} · ${profile} profile`; };

// The package folder: the built file is dist-mcp/stdio.mjs.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function call(name: string, rawArgs: Record<string, unknown>, require: NodeJS.Require): Promise<ToolResult> {
  if (name !== 'open_capture') return runTool(name, rawArgs);
  // The same path rules, .json check and 8 MB limit as the app's server: it reads the file, the tool gets its text.
  const { prepareOpenCapture } = require(path.join(ROOT, 'electron', 'mcp-server.cjs')) as { prepareOpenCapture: (a: unknown) => { error?: string; args?: unknown } };
  const prep = prepareOpenCapture(rawArgs);
  return prep.error ? toolError(prep.error) : runTool(name, prep.args);
}

async function main() {
  console.log = console.info = console.debug = console.error; // nothing but the protocol on stdout
  const require = createRequire(import.meta.url);
  const port = portArg(process.argv.slice(2));
  if (typeof port === 'object') die(port.error, 2);
  if (process.env.LZ_OSC_MCP_READONLY === '1') { useAgent.setState({ locked: true }); log('read-only: every tool that changes the device is refused (LZ_OSC_MCP_READONLY=1)'); }

  const io = await serialportIo();
  const serial = nodeSerial(io.list, io.opener, port);
  Object.defineProperty(navigator, 'serial', { configurable: true, value: serial });
  if (!(await serial.getPorts()).length) die('No ZT703S/ZT706S found on USB (VID 0483, PID 572A). Check the cable and Settings → Files & USB on the device, or pass --port <path>.', 2);

  const fw = declineOldFirmware();
  await connect();
  if (get().link !== 'connected') {
    const busy = serial.ports.map((p) => busyMessage(p.lastError)).find(Boolean);
    die(busy ?? fw.reason ?? get().error ?? 'Connect failed.', busy ? 3 : 1);
  }
  log(`connected: ${describe()}`);
  logErrors(); // from here on: a failed connect is reported once, by die()
  keepConnected();

  const { version } = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8')) as { version: string };
  const server = new Server({ name: 'lz-openosc-desk', version }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [...stdioTools()] }));
  server.setRequestHandler(CallToolRequestSchema, async (r) => {
    const name = r.params.name, t0 = performance.now();
    const res = await call(name, r.params.arguments ?? {}, require);
    log(`${name}: ${res.isError ? `refused/failed: ${res.content[0]?.type === 'text' ? res.content[0].text : ''}` : 'ok'} (${Math.round(performance.now() - t0)} ms)`);
    return res;
  });

  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await Promise.race([disconnect(), sleep(2000)]);
    process.exit(0);
  };
  process.stdin.on('end', () => void stop());
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void stop());
  await server.connect(new StdioServerTransport());
}

// Run as the program (node dist-mcp/stdio.mjs, or the bin link), not when a check imports it.
const entry = process.argv[1] ? (() => { try { return pathToFileURL(realpathSync(process.argv[1])).href; } catch { return ''; } })() : '';
if (entry === import.meta.url) main().catch((e) => die(`failed: ${errText(e)}`));
