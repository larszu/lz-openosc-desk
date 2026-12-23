// The agent's tool catalog (MCP, issue #91) and the gates every call passes before it reaches the
// device. Pure: the catalog is defined once here and sent to Electron main (electron/mcp-server.cjs),
// which only serves it; src/mcp/bridge.ts runs the calls over the app's one Link.
import { msgText, type Caps } from '../caps';
import { DMM_FUNCS, SHAPES, TRIG_TYPES } from '../device';
import { FOLDERS } from '../files';
import { holdMs, keyCommand, needsConfirm, PANEL_KEYS, type PanelKeyId } from '../panel';
import { SETUP_PROTOCOLS, SETUP_PRESETS, setupFromArgs } from '../decode/setup';
import { BAUDS } from '../decode/uart';
import { FFT_WINDOWS } from '../dsp';
import { PROTOCOLS } from '../protocol/index';

// type left out: the enum alone says what is allowed (decode_uart's baud is a rate or 'auto').
type Prop = {
  type?: 'string' | 'number' | 'integer' | 'boolean';
  description: string;
  enum?: readonly (string | number)[];
  minimum?: number;
  maximum?: number;
  maxLength?: number;
};
type InputSchema = { type: 'object'; properties: Record<string, Prop>; required?: string[]; additionalProperties: false };
export type Tool = {
  name: string;
  description: string;
  inputSchema: InputSchema;
  annotations: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: false };
  // Read by electron/mcp-server.cjs: how long main waits for the renderer's answer.
  _meta?: { 'lz-openosc-desk/timeoutS': number };
};
export type Args = Record<string, unknown>;

// The seconds a dmm_log may run: its tool timeout in main is this plus a margin.
const DMM_LOG_MAX_S = 600;
export const DMM_LOG_MAX_N = 10000;
const CAPTURE_MAX_POINTS = 2000;
export const FILE_MAX_BYTES = 4 * 1024 * 1024;
// The record fetch of fft, analyses and decode_uart: up to 30 s a channel (fetchRecord), as scope_capture.
const RECORD_TIMEOUT_S = 90;

const obj = (properties: Record<string, Prop>, required: string[] = []): InputSchema => ({
  type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false,
});
const tool = (name: string, description: string, inputSchema: InputSchema, write: boolean, timeoutS?: number): Tool => ({
  name, description, inputSchema,
  annotations: { readOnlyHint: !write, destructiveHint: false, openWorldHint: false },
  ...(timeoutS ? { _meta: { 'lz-openosc-desk/timeoutS': timeoutS } } : {}),
});
const confirm: Prop = { type: 'boolean', description: 'Set true to confirm an action that can change what the device outputs or drop the USB link.' };
const ch: Prop = { type: 'integer', description: 'Scope channel', enum: [1, 2] };
const protocol: Prop = { type: 'string', description: 'Broadcast/AV control protocol to read the bytes as', enum: PROTOCOLS.map((p) => p.id) };
const fftWindow = (dflt: string): Prop => ({ type: 'string', description: `FFT window (default ${dflt})`, enum: FFT_WINDOWS });

export const CATALOG: readonly Tool[] = [
  tool('identify', 'The connected instrument: *IDN? fields, model, firmware, profile (DS1052 scope or XDM1041 meter), the app view, remote lock and which gated features this firmware has. Works without a device: model, serial, firmware, profile, instrument and features are then null, last_seen names the device of an earlier session and hint says what to do.', obj({}), false),
  tool('set_mode', 'Switch the instrument between multimeter and oscilloscope. A profile change re-enumerates USB (~1 s) and also switches the app view.', obj({ mode: { type: 'string', description: 'Instrument', enum: ['dmm', 'scope'] } }, ['mode']), true, 30),
  tool('dmm_read', 'The latest multimeter reading (value in the base unit, overload, function, range, hold and REL). Needs the meter (set_mode dmm).', obj({}), false),
  tool('dmm_configure', 'Set the meter function and range. range_max picks a range by its maximum in the base unit (e.g. 2.5 for the 2.5 V range) and turns autorange off; auto:true turns it back on.', obj({
    function: { type: 'string', description: 'Meter function', enum: DMM_FUNCS.map((f) => f.id) },
    auto: { type: 'boolean', description: 'Autorange' },
    range_max: { type: 'number', description: 'Range maximum in the base unit (V, A, Ω, F); nearest listed range', minimum: 0 },
  }), true, 30),
  tool('dmm_log', `Collect meter readings: either count readings or for duration_s seconds (at most ${DMM_LOG_MAX_S} s, ${DMM_LOG_MAX_N} samples; the meter gives ~3 readings/s). Returns statistics and the samples.`, obj({
    count: { type: 'integer', description: 'Readings to collect', minimum: 1, maximum: DMM_LOG_MAX_N },
    duration_s: { type: 'number', description: 'Seconds to collect', minimum: 0.5, maximum: DMM_LOG_MAX_S },
  }), false, DMM_LOG_MAX_S + 20),
  tool('scope_settings', 'Read (action get) or change (action set) the oscilloscope settings. Timebase and V/div snap to the nearest step the firmware accepts; the result says what was applied.', obj({
    action: { type: 'string', description: 'get or set', enum: ['get', 'set'] },
    timebase_s: { type: 'number', description: 'Seconds per division', minimum: 1e-9, maximum: 20 },
    offset_s: { type: 'number', description: 'Horizontal offset: time at screen centre (s)' },
    channel: { ...ch, description: 'Channel the channel_* settings apply to (default 1)' },
    channel_on: { type: 'boolean', description: 'Show the channel' },
    vdiv_v: { type: 'number', description: 'Volts per division at the probe tip', minimum: 0 },
    coupling: { type: 'string', description: 'Input coupling', enum: ['DC', 'AC'] },
    probe: { type: 'number', description: 'Probe ratio (1, 10, 50, 100, 500, 1000, 10000; 20 and 200 on OpenOSC 0.22.12+)', enum: [1, 10, 20, 50, 100, 200, 500, 1000, 10000] },
    offset_div: { type: 'number', description: 'Vertical offset in divisions', minimum: -10, maximum: 10 },
    sweep: { type: 'string', description: 'Trigger sweep', enum: ['AUTO', 'NORM'] },
    trigger_type: { type: 'string', description: 'Trigger type (all but EDGE need OpenOSC 0.21.19)', enum: TRIG_TYPES.map((t) => t.id) },
    trigger_source: { ...ch, description: 'Trigger source channel' },
    trigger_slope: { type: 'string', description: 'Trigger slope / polarity', enum: ['POS', 'NEG'] },
    trigger_level_v: { type: 'number', description: 'Edge and pulse trigger level (V)' },
    trigger_pos_pct: { type: 'number', description: 'Trigger position in the record (%)', minimum: 0, maximum: 100 },
  }, ['action']), true, 30),
  tool('scope_capture', `Fetch the whole record of every enabled channel: per channel min, max, mean, Vpp, sample interval and count, plus at most ${CAPTURE_MAX_POINTS} points (min/max per column, so peaks survive).`, obj({
    points: { type: 'integer', description: `Points per channel to return (default 1000, 0 for summary only)`, minimum: 0, maximum: CAPTURE_MAX_POINTS },
  }), false, 90),
  tool('fft', 'Spectrum of one channel over the whole record, as the app\'s FFT panel computes it: bin spacing, resolution, span, the strongest component in dBV rms, the top peaks, the panel\'s warnings and the spectrum (highest bin per column, so peaks survive).', obj({
    channel: ch,
    window: fftWindow('HANN'),
    span: { type: 'string', description: 'AUTO: 1000 resolution steps (default); FULL: up to half the sample rate', enum: ['AUTO', 'FULL'] },
    peaks: { type: 'integer', description: 'Peaks to list (default 5)', minimum: 1, maximum: 20 },
    points: { type: 'integer', description: 'Spectrum columns to return (default 500, 0 for none)', minimum: 0, maximum: CAPTURE_MAX_POINTS },
  }, ['channel']), false, RECORD_TIMEOUT_S),
  tool('analyses', "The Analyses panel on one channel's whole record: harmonics (THD, THD+N, SINAD, ENOB, SFDR and the harmonic table of a sine), ripple (DC level, pp and rms ripple, dominant frequency) or ltc (SMPTE linear timecode frames, rate and direction).", obj({
    channel: ch,
    kind: { type: 'string', description: 'Which analysis', enum: ['harmonics', 'ripple', 'ltc'] },
    window: fftWindow('BLACK; harmonics only'),
    n: { type: 'integer', description: 'Harmonics: highest harmonic to list (default 10)', minimum: 2, maximum: 20 },
  }, ['channel', 'kind']), false, RECORD_TIMEOUT_S),
  tool('decode_uart', "Decode async serial (UART, RS-232, RS-422/485) from the whole record on the host, as the app's Serial decode panel does: per line the bytes with their times, framing/parity/break counts and a note when the record is too slow; with interpret, also the protocol telegrams. When the decode looks wrong it adds a wiring diagnosis (A/B swapped, wrong baud or framing) with the settings that decode cleanly.", obj({
    source: { type: 'string', description: 'duplex (or rs422-duplex): CH1 and CH2 each a line, single-ended against ground (default; RS-422 full duplex, TTL, RS-232); CH1 or CH2 alone; pair (or rs422-pair, rs485): the difference CH1 − CH2. RS-422 = differential like RS-485; one pair per direction', enum: ['duplex', 'CH1', 'CH2', 'pair', 'rs422-duplex', 'rs422-pair', 'rs485'] },
    baud: { description: 'Baud rate, or auto to measure it from the shortest bit on the first line (default auto)', enum: ['auto', ...BAUDS] },
    bits: { type: 'integer', description: 'Data bits (default 8)', minimum: 5, maximum: 9 },
    parity: { type: 'string', description: 'Parity (default none)', enum: ['none', 'even', 'odd'] },
    stop: { type: 'number', description: 'Stop bits (default 1)', enum: [1, 1.5, 2] },
    inverted: { type: 'boolean', description: 'Idle low on the wire (default false). RS-232 measured at the connector idles low: set true' },
    threshold_v: { type: 'number', description: 'Decision threshold (V) on every line; default: the middle of the swing', minimum: -400, maximum: 400 },
    hysteresis_v: { type: 'number', description: 'Hysteresis band, total width (V); default: 10 % of the swing', minimum: 0, maximum: 100 },
    interpret: { ...protocol, description: 'Also read the bytes as this protocol' },
    max_bytes: { type: 'integer', description: 'Most bytes to return per line (default 2000)', minimum: 0, maximum: 20000 },
  }), false, RECORD_TIMEOUT_S),
  tool('open_capture', 'Open a byte capture file the app saved (.json, lz-openosc-bytes, at most 8 MB; no device needed): its header (created, firmware, lines with baud and frame), the byte count and, with a protocol (the argument, else the one the file names), the telegrams (at most 500, with the total).', obj({
    path: { type: 'string', description: 'Absolute path of the .json capture file', maxLength: 4096 },
    protocol,
  }, ['path']), false),
  tool('scope_measure', "The instrument's own measurements of one channel over the whole record (WAV:MEAS? REC): frequency, period, Vpp, RMS, mean, min, max, duty, amplitude, top, base, clipping.", obj({ channel: ch }, ['channel']), false, 30),
  tool('screenshot', 'The instrument screen as a PNG image (DISP:DATA?).', obj({}), false, 30),
  tool('files_list', 'List a folder of /openosc on the instrument (read-only).', obj({ folder: { type: 'string', description: 'Folder', enum: FOLDERS.map((f) => f.id) } }, ['folder']), false, 30),
  tool('files_get', `Read one file from the instrument (read-only, at most ${FILE_MAX_BYTES / 1024 / 1024} MB). gunzip decompresses .GZ captures; format text returns UTF-8 text instead of base64.`, obj({
    folder: { type: 'string', description: 'Folder', enum: FOLDERS.map((f) => f.id) },
    name: { type: 'string', description: 'File name as files_list gives it', maxLength: 128 },
    gunzip: { type: 'boolean', description: 'Decompress gzip data' },
    format: { type: 'string', description: 'base64 (default) or text', enum: ['base64', 'text'] },
  }, ['folder', 'name']), false, 240),
  tool('press_key', 'Press a front panel key over SYST:KEY (OpenOSC 0.21.15+). long:true holds it like a long press. MODE needs confirm:true (it can drop USB); a long REL press (power off) is refused.', obj({
    key: { type: 'string', description: 'Panel key', enum: PANEL_KEYS.map((k) => k.id) },
    long: { type: 'boolean', description: 'Long press' },
    confirm,
  }, ['key']), true, 30),
  tool('decoder_results', "The instrument's own serial decoder (Analyze → Decoder): state, protocol, the result summary and, when done, its decoded events.", obj({
    events: { type: 'integer', description: 'Most events to return (default 200, 0 for the summary only)', minimum: 0, maximum: 5000 },
  }), false, 30),
  tool('decoder_setup', "Set up the instrument's protocol decoder (DEC: settings; needs OpenOSC with decoder setup over SCPI, not 0.21.19). Give a protocol or a preset; the other arguments change only what they name, routed to the protocol's own setting. on (default true) switches the decoder on with the protocol, on:false switches it off and keeps the settings. Returns the exact lines sent, a refused one with the device's error, and the readback.", obj({
    protocol: { type: 'string', description: 'Decoder protocol; RS422 is the RS-485 decoder on CH1 − CH2 (the firmware has no separate RS-422 decoder; one pair per direction), CANFD is the CAN decoder', enum: [...SETUP_PROTOCOLS, 'RS422', 'CANFD'] },
    preset: { type: 'string', description: 'Line settings of a known protocol', enum: SETUP_PRESETS.map((p) => p.id) },
    on: { type: 'boolean', description: 'Decoder on (default true) or off' },
    baud: { type: 'integer', description: 'UART, RS232, RS485, LIN: baud', minimum: 50, maximum: 20_000_000 },
    data_bits: { type: 'integer', description: 'UART family 5 to 9; SPI bits a word 4 to 16', minimum: 4, maximum: 16 },
    parity: { type: 'string', description: 'UART family parity', enum: ['NONE', 'EVEN', 'ODD', 'MARK', 'SPAC'] },
    stop_bits: { type: 'number', description: 'UART family stop bits', enum: [1, 1.5, 2] },
    bit_order: { type: 'string', description: 'UART family or SPI bit order', enum: ['LSBF', 'MSBF'] },
    polarity: { type: 'string', description: 'UART, RS485, DMX512: idle high (NORM) or low (INV); RS232 is always inverted', enum: ['NORM', 'INV'] },
    source: { type: 'string', description: 'Input: UART/RS232/LIN CHAN1|CHAN2; RS485/DMX512 DIFF (CH1 − CH2) or a receiver RO on CHAN1|CHAN2; CAN CHAN1|CHAN2|DIFF; I2C the SDA channel; SPI the clock channel', enum: ['CHAN1', 'CHAN2', 'DIFF'] },
    threshold_v: { type: 'number', description: 'RS232 threshold (±25 V); RS485/DMX512 and CAN differential threshold (±400 V)', minimum: -400, maximum: 400 },
    threshold_ch1_v: { type: 'number', description: 'Single-ended threshold on CH1 at the probe tip (not RS232)', minimum: -400, maximum: 400 },
    threshold_ch2_v: { type: 'number', description: 'Single-ended threshold on CH2 at the probe tip (not RS232)', minimum: -400, maximum: 400 },
    hysteresis_v: { type: 'number', description: 'Manual hysteresis band (total width, V)', minimum: 0, maximum: 100 },
    hysteresis_auto: { type: 'boolean', description: 'true: hysteresis from the signal swing' },
    spi_mode: { type: 'integer', description: 'SPI mode', minimum: 0, maximum: 3 },
    checksum: { type: 'string', description: 'LIN checksum', enum: ['CLAS', 'ENH'] },
    bitrate: { type: 'integer', description: 'CAN nominal bit rate', minimum: 5000, maximum: 1_000_000 },
    sample_point_pct: { type: 'number', description: 'CAN nominal sample point (%, 0.1 steps)', minimum: 10, maximum: 90 },
    fd_bitrate: { type: 'integer', description: 'CAN FD data bit rate (not below the nominal one)', minimum: 5000, maximum: 10_000_000 },
    fd_sample_point_pct: { type: 'number', description: 'CAN FD data sample point (%, 0.1 steps)', minimum: 10, maximum: 90 },
  }), true, 30),
  tool('interpret', 'Read typed hex bytes as a broadcast/AV control protocol (no device needed). hex: "20 01 21", "0x20,0x01"; | separates telegrams; BRK is a DMX break.', obj({
    protocol: { type: 'string', description: 'Protocol', enum: PROTOCOLS.map((p) => p.id) },
    hex: { type: 'string', description: 'Bytes as hex', maxLength: 20000 },
    baud: { type: 'number', description: "Line rate (default: the protocol's)", minimum: 300, maximum: 4_000_000 },
  }, ['protocol', 'hex']), false),
  tool('generator_set', 'Set the signal generator. Switching the output on (output:true) needs confirm:true. amp_v exists on the ZT706S only. Returns the exact commands sent and the readback.', obj({
    shape: { type: 'string', description: 'Waveform', enum: SHAPES.map((s) => s.id) },
    freq_hz: { type: 'number', description: 'Frequency (Hz)', minimum: 0.001, maximum: 10_000_000 },
    amp_v: { type: 'number', description: 'Amplitude (V, ZT706S only)', minimum: 0.1, maximum: 5 },
    output: { type: 'boolean', description: 'Output on or off' },
    confirm,
  }), true, 30),
  tool('scpi', 'Send one raw SCPI command. Queries (with ?) run freely; anything else needs allow_write:true. Deleting files, recovery, calibration, reset and the commands other tools gate (SYST:MODE, SYST:KEY, OUTP) are refused.', obj({
    command: { type: 'string', description: 'One SCPI command', maxLength: 512 },
    allow_write: { type: 'boolean', description: 'Allow a command that changes the device' },
    timeout_ms: { type: 'integer', description: 'Reply timeout (default 3000)', minimum: 100, maximum: 30000 },
  }, ['command']), true, 40),
];

const byName = new Map(CATALOG.map((t) => [t.name, t]));

// Tools Electron main answers half of: it reads the file (the renderer cannot) and forwards what it read
// instead of the path (electron/mcp-server.cjs prepareOpenCapture). These schemas check what arrives.
const CAPTURE_MAX_BYTES = 8 * 1024 * 1024;
const FORWARDED: Record<string, InputSchema> = {
  open_capture: obj({
    text: { type: 'string', description: 'The file as UTF-8', maxLength: CAPTURE_MAX_BYTES },
    name: { type: 'string', description: 'Its file name', maxLength: 255 },
    protocol,
  }, ['text', 'name']),
};

const isNum = (v: unknown) => typeof v === 'number' && Number.isFinite(v);
const TYPED: Record<NonNullable<Prop['type']>, (v: unknown) => boolean> = {
  boolean: (v) => typeof v === 'boolean',
  string: (v) => typeof v === 'string',
  integer: (v) => isNum(v) && Number.isInteger(v),
  number: isNum,
};

// The first rule of the property's schema that the value breaks.
function propError(key: string, p: Prop, v: unknown): string | null {
  if (p.type && !TYPED[p.type](v)) return `${key} must be ${p.type === 'integer' ? 'an integer' : `a ${p.type}`}`;
  if (p.enum && !p.enum.includes(v as string | number)) return `${key} must be one of ${p.enum.join(', ')}`;
  const n = v as number;
  if (p.minimum !== undefined && n < p.minimum) return `${key} must be at least ${p.minimum}`;
  if (p.maximum !== undefined && n > p.maximum) return `${key} must be at most ${p.maximum}`;
  if (p.maxLength !== undefined && (v as string).length > p.maxLength) return `${key} is longer than ${p.maxLength} characters`;
  return null;
}

// Rules a flat JSON Schema cannot say.
const CROSS: Record<string, (a: Args) => string | null> = {
  dmm_log: (a) => ((a.count === undefined) === (a.duration_s === undefined) ? 'give either count or duration_s' : null),
  dmm_configure: (a) => (Object.keys(a).length ? (a.auto === true && a.range_max !== undefined ? 'auto:true and range_max exclude each other' : null) : 'nothing to configure'),
  generator_set: (a) => (Object.keys(a).some((k) => k !== 'confirm') ? null : 'nothing to set'),
  decoder_setup: (a) => { const r = setupFromArgs(a); return 'error' in r ? r.error : null; },
};

type Checked = { ok: true; args: Args } | { error: string };

// The arguments checked against the tool's schema, the way an MCP client may not have.
export function validate(name: string, args: unknown): Checked {
  const t = byName.get(name);
  return t ? against(name, t.inputSchema, args) : { error: `Unknown tool: ${name}` };
}

// The arguments as the agent log keeps them: a forwarded file's text (up to 8 MB) as its length, since
// the panel stringifies every entry's args on each render.
export function logArgs(name: string, args: unknown): unknown {
  if (!FORWARDED[name] || typeof args !== 'object' || args === null || typeof (args as Args).text !== 'string') return args;
  return { ...(args as Args), text: `<${((args as Args).text as string).length} chars>` };
}

// What the renderer receives: a forwarded tool's arguments as main rewrote them, the others as sent.
export const validateCall = (name: string, args: unknown): Checked => (FORWARDED[name] ? against(name, FORWARDED[name], args) : validate(name, args));

function against(name: string, schema: InputSchema, args: unknown): Checked {
  const a = args ?? {};
  if (typeof a !== 'object' || Array.isArray(a)) return { error: 'arguments must be an object' };
  const { properties, required = [] } = schema;
  for (const k of required) if ((a as Args)[k] === undefined) return { error: `missing argument: ${k}` };
  for (const [k, v] of Object.entries(a)) {
    const p = properties[k];
    if (!p) return { error: `unknown argument: ${k}` };
    if (v === undefined) continue;
    const e = propError(k, p, v);
    if (e) return { error: e };
  }
  const cross = CROSS[name]?.(a as Args);
  return cross ? { error: cross } : { ok: true, args: a as Args };
}

// ---------------------------------------------------------------- gates

const LOCKED_TEXT = 'Agent writes are blocked in the app (Agent access → Block agent writes).';
export const writesBlocked = (locked: boolean) => (locked ? LOCKED_TEXT : null);

// Whether a call changes the device: these fail while the lock is on.
export function isWrite(name: string, args: Args): boolean {
  if (name === 'scope_settings') return args.action === 'set';
  if (name === 'scpi') return !isQuery(String(args.command ?? ''));
  return ['set_mode', 'dmm_configure', 'press_key', 'generator_set', 'decoder_setup'].includes(name);
}

// SCPI headers in short or long form, any case, with an optional leading colon: 'MMEMory' is MMEM or
// MMEMORY (never MMEMO). `writeOnly`: the query of that header stays allowed.
type Deny = { head: string[]; why: string; writeOnly?: boolean };
const DENY: Deny[] = [
  { head: ['MMEMory', 'DELete'], why: 'deletes files on the instrument' },
  { head: ['MMEMory', 'UPLoad'], why: 'writes files on the instrument' },
  { head: ['SYSTem', 'RECovery'], why: 'reboots into Recovery' },
  { head: ['SYSTem', 'CALibration'], why: 'calibration' },
  { head: ['CALibration'], why: 'calibration' },
  { head: ['SYSTem', 'FIRMware'], why: 'firmware' },
  { head: ['SYSTem', 'UPDate'], why: 'firmware' },
  { head: ['*RST'], why: 'resets every setting' },
  { head: ['SYSTem', 'MODE'], why: 'switches profile and re-enumerates USB: use set_mode', writeOnly: true },
  { head: ['SYSTem', 'KEY'], why: 'presses a panel key: use press_key (it gates MODE and REL)', writeOnly: true },
  { head: ['OUTPut'], why: 'switches the generator output: use generator_set (output on needs confirm)', writeOnly: true },
];
const level = (m: string) => {
  const short = m.replace(/[a-z]+$/, ''), rest = m.slice(short.length);
  return rest ? `${short.replace(/\*/g, '\\*')}(?:${rest})?` : short.replace(/\*/g, '\\*');
};
// The header ends at a colon (a deeper level: SYST:CAL:FACT), ?, whitespace or the end.
const DENY_RE = DENY.map((d) => ({ ...d, re: new RegExp(`^:?${d.head.map(level).join(':')}(?=[:?\\s]|$)`, 'i') }));

// The parts of one line as the firmware's parser sees them (scpi/parser.cpp): ';' outside quotes ends a
// part, a part without a leading ':' continues the previous part's path ('SYST:REM?;KEY REL' is SYST:KEY),
// and a part is a query when its header (not its argument) ends in '?'.
type Part = { text: string; header: string; query: boolean };
export function scpiParts(cmd: string): Part[] {
  const raw: string[] = [];
  let cur = '', quote = '';
  for (const c of cmd) {
    if (!quote && c === ';') { raw.push(cur); cur = ''; continue; }
    if (c === '"' || c === "'") quote = !quote ? c : quote === c ? '' : quote;
    cur += c;
  }
  raw.push(cur);
  let path = '';
  return raw.map((r) => r.trim()).filter(Boolean).map((text) => {
    const root = text.startsWith(':'), head = (root ? text.slice(1) : text).split(/\s/)[0];
    const query = head.endsWith('?'), name = (query ? head.slice(0, -1) : head).toUpperCase();
    const header = !root && !name.startsWith('*') ? path + name : name;
    if (!name.startsWith('*')) path = header.slice(0, header.lastIndexOf(':') + 1);
    return { text, header, query };
  });
}

const isQuery = (cmd: string) => scpiParts(cmd).every((p) => p.query);

// One raw command: queries pass, writes need allow_write, the denylist always applies, also to a part
// after ';', checked both as typed and with the path it inherits. A line break or a second query would
// desync the link (one reply per line, src/link.ts).
export function scpiAllowed(cmd: string, allowWrite: boolean): { ok: true; query: boolean } | { error: string } {
  if (/[\r\n]/.test(cmd)) return { error: 'one command per call: no line breaks' };
  const parts = scpiParts(cmd);
  if (!parts.length) return { error: 'empty command' };
  for (const p of parts) {
    const asTyped = DENY_RE.find((d) => d.re.test(p.text) && !(d.writeOnly && p.query));
    const hit = asTyped ?? DENY_RE.find((d) => d.re.test(p.header) && !(d.writeOnly && p.query));
    if (hit) return { error: `refused: ${asTyped ? p.text.split(/\s/)[0] : `${p.text.split(/\s/)[0]} (= ${p.header})`} ${hit.why}` };
  }
  if (parts.filter((p) => p.query).length > 1) return { error: 'one query per call' };
  const query = parts.every((p) => p.query);
  if (!query && !allowWrite) return { error: `${cmd} changes the device: call again with allow_write:true` };
  return { ok: true, query };
}

// The generator: output on only with confirm, nothing while the lock is on.
export function generatorGate(args: Args, locked: boolean): string | null {
  if (locked) return LOCKED_TEXT;
  if (args.output === true && args.confirm !== true) return 'Switching the generator output on needs confirm:true: check what is connected to the output first.';
  return null;
}

// A panel key as the remote panel presses it (src/panel.ts), with its confirmations turned into
// confirm:true. REL's long press powers the device off: never from an agent.
export function pressKeyGate(args: Args, caps: Caps, locked: boolean): { cmd: string; key: PanelKeyId; long: boolean } | { error: string } {
  if (locked) return { error: LOCKED_TEXT };
  if (!caps.panelKeys) return { error: `Panel keys: ${msgText(caps.why.panelKeys)} (this device runs ${caps.firmware})` };
  const key = args.key as PanelKeyId, long = args.long === true;
  if (key === 'REL' && long) return { error: 'A long REL press can power the device off: refused for agents.' };
  const ask = needsConfirm(key, holdMs(key, long));
  if (ask && args.confirm !== true) return { error: `${ask} Call again with confirm:true.` };
  return { cmd: keyCommand(key, long), key, long };
}

// The tools that answer with no device (identify has its disconnected shape, interpret and open_capture
// read bytes the agent or a file supplies). Everything else needs the instrument.
const OFFLINE_TOOLS: ReadonlySet<string> = new Set(['identify', 'interpret', 'open_capture']);
export const needsDevice = (name: string) => !OFFLINE_TOOLS.has(name);
