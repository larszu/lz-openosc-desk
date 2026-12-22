// The agent side of the desktop app (issue #91): Electron main hosts the MCP server
// (electron/mcp-server.cjs) and forwards each tool call here over the preload's window.openoscMcp.
// Calls run on the app's one Link (src/io/core.ts), so the UI and the agent share the FIFO chain and the
// store: a setting an agent changes shows in the UI, and goes out as the same diff the UI's edit would.
// Every write reports the exact SCPI lines it sent and a readback. In a browser this module does nothing.
import { harmonicTable, minPeriods } from '../analysis/harmonics';
import { decodeLtc } from '../analysis/ltc';
import { ripple } from '../analysis/ripple';
import { msgText, type Caps } from '../caps';
import { modeOff } from '../caps/derive';
import { ampLimit, dmmBase, DMM_FUNCS, PROFILE_OF, vdiv, type Mode, type Profile } from '../device';
import { parseDecodeCsv, parseDecodeResult } from '../decode/devcsv';
import { setupFromArgs } from '../decode/setup';
import { decodeLine, lineChoice, lineMode, lineSources, type LineSource } from '../decode/uart';
import type { FftSpan, FftWindow, Frame } from '../dsp';
import type { Folder } from '../files';
import { applySetup, decodeData, ensureSetupProbe, fetchRecord, gunzip, listFolder, pressKey, readFile, setMode } from '../io';
import { ctlText, errText, get, lastSent, link, type Key } from '../io/core';
import { dmmDiff } from '../io/dmm';
import { genDiff } from '../io/gen';
import { readScreen } from '../io/panel';
import { forgetWav, parseMeas, rereadScope, wavRun, withReadsPaused } from '../io/scope';
import { scopeData } from '../io/scopeData';
import { scopeDiff } from '../io/scopeSettings';
import { sleep } from '../link';
import { parseHex } from '../protocol/hex';
import { interpret as interpretBytes } from '../protocol/index';
import type { ProtoId } from '../protocol/types';
import { useDev, type State } from '../store';
import {
  captureView, fftView, frameSummary, harmonicsView, identifyResult, lineLevel, lineView, logDone, logStats, ltcView, measView, packetsView,
  diagnosisView, rangeIndex, rippleView, SCOPE_READBACK, scopeEdit, scopeView, toBase64, uartBaud, uartCfgFromArgs, type Sample,
} from './shape';
import { bmpToPngBytes } from './png';
import { logCall, useAgent, type McpInfo } from './state';
import { CATALOG, DMM_LOG_MAX_N, FILE_MAX_BYTES, generatorGate, isWrite, logArgs, pressKeyGate, scpiAllowed, validateCall, writesBlocked, type Args, type Tool } from './tools';

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
export type ToolResult = { content: Content[]; isError?: boolean };
type McpCall = { id: number; name: string; args: unknown };

// Exposed by electron/preload.cjs (contextBridge); absent in a browser.
type OpenoscMcp = {
  info: () => Promise<McpInfo | null>;
  setCatalog: (tools: readonly Tool[]) => Promise<void>;
  onCall: (cb: (call: McpCall) => void) => () => void;
  result: (id: number, r: ToolResult) => Promise<void>;
};
declare global {
  interface Window { openoscMcp?: OpenoscMcp }
}

// A refusal or failure the agent should read as the tool's answer, not as a crash.
class ToolError extends Error {}
type Out = { data: unknown; image?: string };
type Handler = (a: Args, sent: string[]) => Promise<Out>;

// ---------------------------------------------------------------- preconditions

function needLink() {
  const l = get().link;
  if (l === 'switching') throw new ToolError('The device is switching profile (USB re-enumerates): retry in a few seconds.');
  if (l !== 'connected' || link.closed) throw new ToolError('Device not connected: connect it in the app (Connect button) first.');
}

function needProfile(p: Profile) {
  needLink();
  if (get().profile !== p) throw new ToolError(`The device is in its ${get().profile === 'DS1052' ? 'oscilloscope' : 'multimeter'} profile: call set_mode ${p === 'DS1052' ? 'scope' : 'dmm'} first.`);
}

// WAV:FRAM?, WAV:MEAS? and MMEM came with one firmware level: the device's reason for files is the one for all.
function needCap(has: boolean, what: string) {
  const { why, firmware } = get().caps;
  if (!has) throw new ToolError(`${what} is not available on this device (${firmware}): ${msgText(why.files) ?? 'its firmware has no such command'}.`);
}

// The multimeter is read by the app's DMM loop, which runs while its view is open.
function needMeter() {
  needProfile('XDM1041');
  if (get().mode !== 'dmm') throw new ToolError('The multimeter is read while its view is open: call set_mode dmm first.');
}

async function waitFor(ok: () => boolean, ms: number): Promise<boolean> {
  for (const end = performance.now() + ms; !ok();) {
    if (performance.now() > end) return false;
    await sleep(25);
  }
  return true;
}

// ---------------------------------------------------------------- writes through the store

// Patches the slice the way a UI edit does; src/io/index.ts diffs it into SCPI 60 ms later. Returns once
// that flush has taken the edit, so its commands are in the link's chain before any readback.
async function applyPatch<K extends Key>(k: K, next: State[K]) {
  get().patch(k, next as never);
  const cur = get()[k];
  await waitFor(() => lastSent[k] === cur, 3000);
}

async function readback(queries: string[]): Promise<Record<string, string>> {
  const replies = await link.texts(queries);
  return Object.fromEntries(queries.map((q, i) => [q, replies[i]]));
}

// The device's refusal, if a command of this call failed (ctl reports through the store's error).
const deviceError = (errorsBefore: number) => (get().errors > errorsBefore ? get().error : null);

// ---------------------------------------------------------------- tools

async function identify(): Promise<Out> {
  const s = get(), connected = s.link === 'connected' && !link.closed;
  const idn = connected ? await link.q('*IDN?').catch(() => null) : null;
  return { data: identifyResult(s, connected, idn) };
}

async function setModeTool(a: Args, sent: string[]): Promise<Out> {
  needLink();
  if (get().bode.running) throw new ToolError('A Bode sweep is running in the app: stop it first.');
  const mode = a.mode as Mode, off = modeOff(get().caps, mode), want = PROFILE_OF[mode]!, before = get().profile;
  if (off) throw new ToolError(msgText(off)!);
  if (before !== want) sent.push(`SYST:MODE ${want === 'DS1052' ? 'SCOPe' : 'DMM'}`);
  await setMode(mode);
  if (!(await waitFor(() => get().link === 'connected' && get().profile === want, 15000))) throw new ToolError(`The device did not come back in the ${want} profile: ${get().error ?? 'check the app'}`);
  return { data: { mode, profile: get().profile, switched: before !== want, readback: await readback(['SYST:MODE?']) } };
}

function meterView() {
  const s = get(), f = DMM_FUNCS.find((x) => x.id === s.dmm.func)!;
  return {
    function: s.dmm.func, label: f.label, unit: dmmBase(s.dmm.func, s.fahrenheit), auto: s.dmm.auto,
    range_max: s.ranges[s.dmm.range] ?? null, ranges: s.ranges, hold: s.dmm.hold, rel: s.dmm.rel,
  };
}

async function dmmRead(): Promise<Out> {
  needMeter();
  const seq = get().reading?.seq;
  await waitFor(() => get().reading !== null && get().reading!.seq !== seq, 3000); // a fresh one, not the last shown
  const r = get().reading;
  return { data: { ...meterView(), value: r?.v ?? null, overload: r?.over ?? false, blank: r?.blank ?? r === null, secondary: r?.sec ?? null } };
}

async function dmmConfigure(a: Args, sent: string[]): Promise<Out> {
  needProfile('XDM1041');
  const errors = get().errors;
  let cur = get().dmm, ranges = get().ranges;
  if (a.function !== undefined && a.function !== cur.func) {
    const next = { ...cur, func: a.function as State['dmm']['func'] };
    sent.push(...ctlText(dmmDiff(cur, next)));
    await applyPatch('dmm', next);
    // The new function's ranges, read here: the flush reads them only after its CONF has settled.
    const [list] = await link.texts(['SYST:DMM:RANG:LIST?'], 12000);
    ranges = list.split(',').slice(1).map(Number).filter(Number.isFinite);
    cur = get().dmm;
  }
  if (a.auto !== undefined || a.range_max !== undefined) {
    const idx = a.range_max !== undefined ? rangeIndex(ranges, a.range_max as number) : cur.range;
    if (idx === null) throw new ToolError(`No ranges listed for ${cur.func}: it has one fixed range.`);
    const next = { ...cur, auto: a.range_max !== undefined ? false : (a.auto as boolean), range: idx };
    sent.push(...ctlText(dmmDiff(cur, next)));
    await applyPatch('dmm', next);
  }
  const rb = await readback(['FUNC?', 'AUTO?', 'SYST:DMM:RES?']);
  return { data: { applied: meterView(), device_error: deviceError(errors), readback: rb } };
}

function dmmLog(a: Args): Promise<Out> {
  needMeter();
  const func = get().dmm.func, unit = dmmBase(func, get().fahrenheit), samples: Sample[] = [], t0 = performance.now();
  let seq = get().reading?.seq;
  return new Promise((resolve) => {
    const finish = (complete: boolean, note?: string) => {
      unsub();
      clearInterval(timer);
      resolve({ data: { function: func, unit, complete, ...(note ? { note } : {}), stats: logStats(samples), samples } });
    };
    const check = () => {
      const s = get(), elapsed = (performance.now() - t0) / 1000;
      if (s.link !== 'connected' || s.mode !== 'dmm') return finish(false, 'stopped: the meter left the Multimeter view or the link dropped');
      if (s.dmm.func !== func) return finish(false, 'stopped: the meter function changed');
      if (logDone(a, samples.length, elapsed) || samples.length >= DMM_LOG_MAX_N) finish(true);
    };
    const unsub = useDev.subscribe((s) => {
      if (!s.reading || s.reading.seq === seq) return;
      seq = s.reading.seq;
      samples.push({ t: +((performance.now() - t0) / 1000).toFixed(3), v: s.reading.v });
      check();
    });
    const timer = setInterval(check, 200);
  });
}

async function scopeSettings(a: Args, sent: string[]): Promise<Out> {
  needProfile('DS1052');
  if (a.action === 'get') return { data: scopeView(get().scope, get().scopeStatus, get().caps) };
  const before = get().scope, errors = get().errors;
  const edit = scopeEdit(before, a, get().caps);
  if ('error' in edit) throw new ToolError(edit.error);
  const cmds = scopeDiff(before, edit.scope);
  if (cmds.length) sent.push(...ctlText(cmds));
  await applyPatch('scope', edit.scope);
  const rb = await readback(SCOPE_READBACK);
  return { data: { applied: scopeView(get().scope, get().scopeStatus, get().caps), notes: edit.notes, device_error: deviceError(errors), readback: rb } };
}

async function scopeCapture(a: Args): Promise<Out> {
  needProfile('DS1052');
  const frames = await fetchRecord();
  if (!frames.length) throw new ToolError('No channel is on: switch one on with scope_settings.');
  const per = Math.floor(((a.points as number | undefined) ?? 1000) / frames.length);
  return { data: { sample_rate: get().scopeStatus.srate, channels: frames.map((f) => frameSummary(f, per)) } };
}

// One channel of a fresh record: what fft and analyses read.
async function recordChannel(channel: number): Promise<Frame> {
  needProfile('DS1052');
  const frames = await fetchRecord();
  const f = frames.find((x) => x.ch === channel - 1);
  if (!f) throw new ToolError(`CH${channel} is off: switch it on with scope_settings.`);
  return f;
}

const chSettings = (f: Frame) => get().scope.ch[f.ch];

async function fftTool(a: Args): Promise<Out> {
  const f = await recordChannel(a.channel as number);
  const win = (a.window as FftWindow | undefined) ?? 'HANN';
  const r = fftView(f, {
    win, span: (a.span as FftSpan | undefined) ?? 'AUTO', vdiv: vdiv(chSettings(f)),
    peaks: (a.peaks as number | undefined) ?? 5, points: (a.points as number | undefined) ?? 500,
  });
  if ('error' in r) throw new ToolError(r.error!);
  return { data: r };
}

async function analysesTool(a: Args): Promise<Out> {
  const f = await recordChannel(a.channel as number), c = chSettings(f);
  const base = { channel: f.ch + 1, kind: a.kind, samples: f.volts.length, sample_rate: 1 / f.xinc, record_s: f.volts.length * f.xinc };
  if (a.kind === 'ripple') return { data: { ...base, ...rippleView(ripple(f, vdiv(c), c.coup === 'AC'), c.coup === 'AC') } };
  if (a.kind === 'ltc') return { data: { ...base, ...ltcView(decodeLtc(f)) } };
  const win = (a.window as FftWindow | undefined) ?? 'BLACK';
  const h = harmonicTable(f, win, (a.n as number | undefined) ?? 10);
  if (!h) throw new ToolError(`No fundamental: needs a sine with at least ${minPeriods(win)} periods in the record (a slower timebase, or check the channel).`);
  return { data: { ...base, window: win, ...harmonicsView(h) } };
}

async function decodeUartTool(a: Args): Promise<Out> {
  needProfile('DS1052');
  const frames = await fetchRecord();
  let sources: LineSource[];
  try { sources = lineSources(frames, lineMode(lineChoice(a.source) ?? 'rs422-duplex')); } catch (e) { throw new ToolError(errText(e)); }
  const rate = uartBaud(a, sources);
  if ('error' in rate) throw new ToolError(rate.error);
  const cfg = uartCfgFromArgs(a, rate.baud);
  const lv = Object.fromEntries(sources.map((src) => [src.line, lineLevel(src.volts, a)]));
  const lines = sources.map((src) => decodeLine(src, cfg, lv[src.line]));
  const max = (a.max_bytes as number | undefined) ?? 2000;
  const out = {
    baud: rate.baud, ...('measured' in rate ? { measured_baud: rate.measured, measured_on: rate.measured_on } : {}), frame: `${cfg.bits}${cfg.parity}${cfg.stop}`, inverted: cfg.inverted,
    lines: lines.map((l) => lineView(l, cfg.bits, max)), ...diagnosisView(lines, sources, cfg, lv),
  };
  if (a.interpret === undefined) return { data: out };
  const bytes = lines.flatMap((l) => l.bytes);
  return { data: { ...out, interpret: { protocol: a.interpret, ...packetsView(interpretBytes(a.interpret as ProtoId, bytes, rate.baud), 2000) } } };
}

// main has read the file already (electron/mcp-server.cjs): text and name arrive instead of the path.
async function openCaptureTool(a: Args): Promise<Out> {
  const r = captureView(a.text as string, a.name as string, a.protocol as string | undefined);
  if ('error' in r) throw new ToolError(`${a.name}: ${r.error}`);
  return { data: r };
}

async function scopeMeasure(a: Args, sent: string[]): Promise<Out> {
  needProfile('DS1052');
  needCap(get().caps.scope.frames, 'WAV:MEAS?');
  // WAV:SNAP asks for a fresh acquisition (SCPI_DESKTOP.md); MEAS? waits for it, up to a record's length.
  const lines = [`WAV:SOUR CHAN${a.channel}`, 'WAV:SNAP', 'WAV:MEAS? REC'];
  sent.push(...lines);
  const timeout = Math.min(25000, 4000 + 20 * 1000 * get().caps.scope.timebases[get().scope.tb]);
  const [r] = await withReadsPaused(() => wavRun(lines, timeout));
  const m = parseMeas(r?.text ?? '');
  if (!m) throw new ToolError(`WAV:MEAS? answered ${JSON.stringify(r?.text ?? '')}`);
  const live = scopeData.meas[(a.channel as number) - 1];
  return { data: { channel: a.channel, record: measView(m), ...(live ? { live_screen: measView(live) } : {}) } };
}

// The stdio server runs in Node, which has no canvas: there the BMP is converted by hand (./png).
async function bmpToPng(bmp: Blob): Promise<string> {
  if (typeof createImageBitmap === 'undefined') return toBase64(await bmpToPngBytes(new Uint8Array(await bmp.arrayBuffer())));
  const img = await createImageBitmap(bmp);
  const c = new OffscreenCanvas(img.width, img.height);
  c.getContext('2d')!.drawImage(img, 0, 0);
  const png = await c.convertToBlob({ type: 'image/png' });
  return toBase64(new Uint8Array(await png.arrayBuffer()));
}

async function screenshot(_a: Args, sent: string[]): Promise<Out> {
  needLink();
  sent.push('DISP:DATA?');
  const bmp = await withReadsPaused(readScreen);
  return { data: { format: 'png', source: '320x240 BMP from DISP:DATA?' }, image: await bmpToPng(bmp) };
}

// listFolder/readFile report a failure through the store's error (the UI toast) and return null.
const ioError = (what: string) => new ToolError(`${what}: ${get().error ?? 'failed'}`);

async function filesList(a: Args): Promise<Out> {
  needLink();
  needCap(get().caps.files, 'File access (MMEM)');
  const entries = await listFolder(a.folder as Folder);
  if (!entries) throw ioError(`Listing ${a.folder}`);
  return { data: { folder: a.folder, files: entries } };
}

async function filesGet(a: Args): Promise<Out> {
  needLink();
  needCap(get().caps.files, 'File access (MMEM)');
  const folder = a.folder as Folder, name = a.name as string;
  const entries = await listFolder(folder);
  if (!entries) throw ioError(`Listing ${folder}`);
  const entry = entries.find((e) => e.name === name);
  if (!entry) throw new ToolError(`${folder}/${name} not found (files_list shows the names)`);
  if (entry.bytes > FILE_MAX_BYTES) throw new ToolError(`${name} has ${entry.bytes} bytes, over the ${FILE_MAX_BYTES} byte limit`);
  let bytes = await readFile(folder, name, entry.bytes);
  if (!bytes) throw ioError(`Reading ${name}`);
  if (a.gunzip === true) {
    bytes = await gunzip(bytes);
    if (!bytes) throw ioError(`Decompressing ${name}`);
    if (bytes.length > FILE_MAX_BYTES) throw new ToolError(`${name} decompresses to ${bytes.length} bytes, over the ${FILE_MAX_BYTES} byte limit`);
  }
  const body = a.format === 'text' ? { text: new TextDecoder().decode(bytes) } : { base64: toBase64(bytes) };
  return { data: { folder, name, bytes: bytes.length, gunzipped: a.gunzip === true, ...body } };
}

async function pressKeyTool(a: Args, sent: string[]): Promise<Out> {
  needLink();
  const gate = pressKeyGate(a, get().caps, useAgent.getState().locked);
  if ('error' in gate) throw new ToolError(gate.error);
  const scope = get().profile === 'DS1052', errors = get().errors;
  sent.push(...(gate.key === 'MODE' ? [...(scope ? ['WAV:SNAP'] : []), gate.cmd] : ctlText([...(scope ? ['WAV:SNAP'] : []), gate.cmd, '*OPC?'])));
  const ok = await pressKey(gate.key, gate.long);
  if (!ok) throw new ToolError(`${gate.cmd} failed: ${deviceError(errors) ?? 'no reply'}`);
  return { data: { pressed: gate.key, long: gate.long, note: gate.key === 'MODE' ? 'MODE may re-enumerate USB: call identify before the next tool' : undefined } };
}

async function decoderResults(a: Args): Promise<Out> {
  needProfile('DS1052');
  // *CLS: DEC:RES? answers NAN and queues -230 while there is no result.
  const [stat, protocol, res] = await link.texts(['DEC:STAT?', 'DEC:PROT?', 'DEC:RES?', '*CLS']);
  const result = parseDecodeResult(res), want = (a.events as number | undefined) ?? 200;
  const base = { enabled: stat === 'NAN' ? null : stat === '1', protocol, result };
  if (!result || result.status !== 'done' || want === 0) return { data: base };
  const [r, err] = await link.run(['DEC:DATA?', 'SYST:ERR?', '*CLS'], 5000);
  if (!r.bin) return { data: { ...base, events_error: `DEC:DATA? answered ${r.text} (${err.text ?? 'no error'})` } };
  const csv = parseDecodeCsv(new TextDecoder().decode(r.bin));
  const events = csv.events.slice(0, want).map((e) => ({
    index: e.index, kind: e.kind, status: e.status, start_s: e.startS, end_s: e.endS, flags: e.flags,
    data_hex: e.data.map((b) => b.toString(16).padStart(2, '0')).join(' '), ...(e.dmxSlots !== null ? { dmx_slots: e.dmxSlots } : {}),
  }));
  return { data: { ...base, fs_hz: csv.fsHz, total_events: csv.events.length, events } };
}

// The decoder set up over DEC: (io/decode.ts applySetup): the lines exactly as sent, the refused one and
// the readback. 0.21.19 has no setter: the probe says so before anything is sent.
async function decoderSetup(a: Args, sent: string[]): Promise<Out> {
  needProfile('DS1052');
  if (useAgent.getState().locked) throw new ToolError(writesBlocked(true)!);
  const r = setupFromArgs(a);
  if ('error' in r) throw new ToolError(r.error);
  await ensureSetupProbe();
  if (decodeData.setup === null) throw new ToolError('Could not tell whether this firmware takes decoder settings (no reply to DEC:UART:BAUD?): retry.');
  if (!decodeData.setup) throw new ToolError(`This firmware (${get().caps.firmware}) cannot set up the decoder over SCPI: every DEC: setting is refused (-113). Set it up on the instrument (Analyze → Decoder), or update to a firmware with decoder setup (bve/OpenOSC a9afd46).`);
  const report = await applySetup(r.edits);
  sent.push(...report.sent);
  if (report.invalid.length) throw new ToolError(`Not sent: ${report.invalid.join('; ')}`);
  const out = { commands: report.commands, refused: report.refused, readback: report.readback };
  if (report.refused) throw new ToolError(`${report.refused.command} refused (${report.refused.code}): ${report.refused.text}. Nothing after it was sent. ${JSON.stringify({ sent: report.sent, readback: report.readback })}`);
  return { data: out };
}

async function interpretTool(a: Args): Promise<Out> {
  const p = parseHex(a.hex as string);
  if ('error' in p) throw new ToolError(p.error);
  const packets = interpretBytes(a.protocol as ProtoId, p.bytes, a.baud as number | undefined);
  return {
    data: {
      protocol: a.protocol, total: packets.length,
      packets: packets.slice(0, 2000).map((k) => ({ kind: k.kind, name: k.name, detail: k.detail, check: k.check, ...(k.err ? { error: k.err } : {}), ...(k.info ? { info: k.info } : {}), bytes: k.bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ') })),
    },
  };
}

function needGen(): NonNullable<Caps['gen']> {
  const { caps } = get();
  if (!caps.gen) throw new ToolError(`The ${caps.board} has no signal generator.`);
  return caps.gen;
}

function genNext(a: Args): State['gen'] {
  const { gen, caps } = get(), m = needGen(), device = caps.board, amplitude = m.level === 'amp';
  const next = { ...gen };
  if (a.shape !== undefined) next.shape = a.shape as State['gen']['shape'];
  if (a.freq_hz !== undefined) next.freq = a.freq_hz as number;
  if (a.output !== undefined) next.out = a.output as boolean;
  if (a.amp_v !== undefined) {
    if (!amplitude) throw new ToolError(`The ${device} has no amplitude setting${m.level === 'dac' ? ' (its levels are DAC profiles, set in the app)' : ''}.`);
    next.amp = +(a.amp_v as number).toFixed(1);
  }
  if (next.shape === 'ARB') { // the arbitrary waveform plays: its table and rate are set in the app, the output switch is the agent's
    if (a.freq_hz !== undefined || a.amp_v !== undefined) throw new ToolError('The arbitrary waveform is playing: its table and rate are set in the app (Generator, Arbitrary); choose a shape first.');
    return next;
  }
  const max = m.maxHz[next.shape];
  if (!max) throw new ToolError(`The ${device} plays no ${next.shape}.`);
  if (next.freq < m.minHz || next.freq > max) throw new ToolError(`${next.shape} on the ${device} plays ${m.minHz} Hz to ${max} Hz, not ${next.freq} Hz`);
  if (amplitude && next.amp > ampLimit(m, next.shape, next.freq)) throw new ToolError(`At most ${ampLimit(m, next.shape, next.freq)} V for ${next.shape} at ${next.freq} Hz`);
  return next;
}

async function generatorSet(a: Args, sent: string[]): Promise<Out> {
  needLink();
  const gate = generatorGate(a, useAgent.getState().locked);
  if (gate) throw new ToolError(gate);
  const before = get().gen, errors = get().errors, spec = needGen(), amplitude = spec.level === 'amp';
  const next = genNext(a), cmds = genDiff(before, next, spec);
  if (cmds.length) sent.push(...ctlText(cmds));
  await applyPatch('gen', next);
  const rb = await readback(['SOUR:FUNC?', 'SOUR:FREQ?', 'OUTP?', ...(amplitude ? ['SOUR:VOLT?'] : [])]);
  return { data: { applied: { shape: next.shape, freq_hz: next.freq, output: next.out, ...(amplitude ? { amp_v: next.amp } : {}) }, device_error: deviceError(errors), readback: rb } };
}

async function scpi(a: Args, sent: string[]): Promise<Out> {
  needLink();
  const cmd = (a.command as string).trim(), allowed = scpiAllowed(cmd, a.allow_write === true);
  if ('error' in allowed) throw new ToolError(allowed.error);
  const lines = ['*CLS', cmd, 'SYST:ERR?'];
  sent.push(...lines);
  // It may move WAV:SOUR/STAR/STOP/POIN under the frame reads: forgotten after it, as the console does.
  const replies = await link.tx(async (run) => {
    try { return await run(lines, (a.timeout_ms as number | undefined) ?? 3000); } finally { forgetWav(); }
  });
  if (!allowed.query) rereadScope(); // a raw write may have moved any setting behind the store
  const err = replies.at(-1)?.text ?? '';
  const r = allowed.query ? replies[0] : null;
  const reply = !r ? null : r.bin ? { binary_bytes: r.bin.length, ...(r.bin.length <= FILE_MAX_BYTES ? { base64: toBase64(r.bin) } : {}) } : r.text;
  return { data: { reply, error_queue: err, ok: err.startsWith('0,') } };
}

const HANDLERS: Record<string, Handler> = {
  identify, set_mode: setModeTool, dmm_read: dmmRead, dmm_configure: dmmConfigure, dmm_log: dmmLog,
  scope_settings: scopeSettings, scope_capture: scopeCapture, scope_measure: scopeMeasure, screenshot,
  files_list: filesList, files_get: filesGet, press_key: pressKeyTool, decoder_results: decoderResults, decoder_setup: decoderSetup,
  interpret: interpretTool, generator_set: generatorSet, scpi,
  fft: fftTool, analyses: analysesTool, decode_uart: decodeUartTool, open_capture: openCaptureTool,
};

// ---------------------------------------------------------------- dispatch

const text = (t: string): Content => ({ type: 'text', text: t });
// The log keeps a short form: a screenshot or 2000 points would bloat the table.
const brief = (v: unknown) => { const s = JSON.stringify(v) ?? ''; return s.length > 300 ? `${s.slice(0, 300)}…` : s; };

// Exported for scripts/check-link.mts, which drives it against a fake device.
export async function runTool(name: string, rawArgs: unknown): Promise<ToolResult> {
  const at = Date.now(), sent: string[] = [];
  const fail = (error: string): ToolResult => {
    logCall({ at, tool: name, args: logArgs(name, rawArgs), sent, error });
    return { content: [text(error)], isError: true };
  };
  const v = validateCall(name, rawArgs);
  if ('error' in v) return fail(v.error);
  const blocked = isWrite(name, v.args) && writesBlocked(useAgent.getState().locked);
  if (blocked) return fail(blocked);
  try {
    const out = await HANDLERS[name](v.args, sent);
    const data = sent.length ? { sent, ...(out.data as object) } : out.data;
    logCall({ at, tool: name, args: logArgs(name, v.args), sent, result: brief(data) });
    return { content: [text(JSON.stringify(data)), ...(out.image ? [{ type: 'image' as const, data: out.image, mimeType: 'image/png' }] : [])] };
  } catch (e) {
    return fail(e instanceof ToolError ? e.message : `${name} failed: ${errText(e)}`);
  }
}

// Main starts the server once the window has loaded, so the first asks may come back null.
async function fetchInfo(a: OpenoscMcp) {
  for (let i = 0; i < 120; i++) {
    const info = await a.info().catch(() => null);
    if (info) return useAgent.setState({ info });
    await sleep(500);
  }
  useAgent.setState({ info: { error: 'The MCP server did not start' } });
}

const api = typeof window === 'undefined' ? undefined : window.openoscMcp;
if (api) {
  useAgent.setState({ available: true });
  void api.setCatalog(CATALOG);
  void fetchInfo(api);
  api.onCall(({ id, name, args }) => void runTool(name, args).then((r) => api.result(id, r)));
}
