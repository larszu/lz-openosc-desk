// Panasonic PTZ serial control (AW-HE / AW-UE / AW-HR integrated cameras and AW-RP controllers;
// RS-422, 9600 baud 8N1, issue #118). Source: Panasonic "PROTOCOL of CONVERTIBLE CAMERA and
// PAN/TILT SYSTEM" Ver3.05 (27 Apr 2020), the RS-422 spec that Panasonic's "Summary of PTZ Camera
// Control Protocol" rev 1.01 (§2.1) names for the AW-UE150, AW-HE130 and AW-HE70 series. Values and
// examples are checked against the "HD/4K Integrated Camera Interface Specifications" v1.12 (IP),
// which uses the same command words.
//
// Two command groups share the link, and the spec frames them differently:
// - Camera Control Protocol (Convertible Protocol pp. 1-3): [STX 02h] command [ETX 03h], ASCII in
//   between, ':' (3Ah) before data. The camera answers ACK (06h) first, then the reply (Command')
//   or an error [STX]ER1/ER2/ER3:<command>[ETX]. Example: QID, answered OID:AW-HE130.
// - P/T Control Protocol (p. 29): '#' command [CR 0Dh], no STX. Replies drop the '#' and start
//   lower case (#PTS5050 -> pTS5050, #O1 -> p1); errors are eR1/eR2/eR3:<command>[CR]. "In most
//   P/T commands, there is no reply": a control command may go unanswered.
// There is no checksum in either group: a well-formed, recognised telegram gets check 'none'.
import type { SerialByte } from '../decode/bytes';
import { byteTime, hx, telegrams, toPackets, type Draft } from './frame';
import type { Packet, PacketKind } from './types';

// Convertible Protocol p. 1 (camera) and p. 29 (P/T): half duplex, 9600 bps, 8 data bits, 1 stop
// bit, no parity, no flow control.
export const PANAPTZ_LINE = { baud: 9600, frame: '8N1' } as const;

const STX = 0x02, ETX = 0x03, ACK = 0x06, CR = 0x0D;
// Commands are printable ASCII (Convertible Protocol p. 2 lists 0-9, A-Z, '/' for camera commands;
// replies add lower case, ':', '-' and '.'): anything outside 20h..7Eh is not this protocol.
const printable = (b: number) => b >= 0x20 && b <= 0x7E;
const ascii = (v: number[]) => String.fromCharCode(...v);

// ---------------------------------------------------------------- P/T commands ('#' … CR)

type Cmd = {
  op: string; name: string;
  // shape: the data that makes a telegram this command (null: no control form); a shape that fits
  // with a value outside the spec's range is this command, out of range (bad).
  shape?: RegExp; range?: (d: string) => string | null; detail?: (d: string) => string;
  query?: boolean; reply: string;
};

const dec = (d: string) => parseInt(d, 10);
const hex = (d: string) => parseInt(d, 16);
// The spec prints hex data in upper case; reading it either way loses nothing.
const H = '[0-9A-Fa-f]';

// Speeds 01..99, 50 = stop (Convertible Protocol p. 29, IP spec §3.1.3/§3.1.5): below 50 one way,
// above 50 the other, faster away from 50.
const speedRange = (d: string) => (dec(d) >= 1 ? null : `speed ${d} out of range 01..99`);
export const speedText = (n: number, low: string, high: string) =>
  (n === 50 ? 'stop' : `${n < 50 ? low : high} ${Math.abs(n - 50)}/49`);
const speed = (low: string, high: string) => (d: string) => speedText(dec(d), low, high);
// Lens positions 555h..FFFh (p. 29 #AXZ/#AXF/#AXI, IP spec §3.1.5).
const LENS_MIN = 0x555, LENS_MAX = 0xFFF;
const lensRange = (d: string) => (hex(d) >= LENS_MIN ? null : `position ${d.toUpperCase()}h out of range 555h..FFFh`);
const lens = (low: string, high: string) => (d: string) => {
  const v = hex(d);
  return `${hx(v, 3)}h${v === LENS_MIN ? ` (${low})` : v === LENS_MAX ? ` (${high})` : ''}`;
};
// #AYZ/#AYF/#AYI: the same positions in decimal 001..999 (p. 29).
const decLensRange = (d: string) => (dec(d) >= 1 ? null : `position ${d} out of range 001..999`);
// Pan/tilt positions 0000h..FFFFh, 8000h = center (p. 31 #APC, IP spec §3.1.3): every value is valid.
const ptPos = (v: number) => `${hx(v, 4)}h${v === 0x8000 ? ' (center)' : ''}`;
export const panTiltOf = (d: string) => ({ pan: hex(d.slice(0, 4)), tilt: hex(d.slice(4, 8)) });
const ptText = (d: string) => { const p = panTiltOf(d); return `pan ${ptPos(p.pan)} · tilt ${ptPos(p.tilt)}`; };
// #APS/#RPS: preset speed 00h..1Dh (1..30) and speed table (p. 32: #APS 0 SLOW, 2 FAST; #RPS also 1 MID).
const TABLE: Record<string, string> = { 0: 'SLOW', 1: 'MID', 2: 'FAST' };
const withSpeedRange = (tables: string) => (d: string) =>
  (hex(d.slice(8, 10)) > 0x1D ? `preset speed ${d.slice(8, 10).toUpperCase()}h out of range 00h..1Dh`
    : tables.includes(d[10]) ? null : `speed table ${d[10]} not one of ${[...tables].join(', ')}`);
const withSpeed = (d: string) => `${ptText(d)} · preset speed ${hex(d.slice(8, 10)) + 1}/30 · ${TABLE[d[10]]}`;
// Presets on the wire 00..99 are presets 1..100 (p. 30 "00 Preset001 … 99 Preset100", IP spec §3.1.7).
export const presetOf = (d: string) => dec(d) + 1;
const preset = (d: string) => `preset ${presetOf(d)}`;
const onOff = (on: string, off: string) => (d: string) => (d === '1' ? on : off);
const POWER_SET: Record<string, string> = { 0: 'standby', f: 'standby', 1: 'power on', n: 'power on' };

// Every value of a one-character switch is in range; the shape alone lists them.
const P_COMMANDS: Cmd[] = ([
  { op: 'O', name: 'Power', shape: /^[01fn]$/, detail: (d) => POWER_SET[d], query: true, reply: 'p' },
  { op: 'P', name: 'Pan Speed', shape: /^\d\d$/, range: speedRange, detail: speed('left', 'right'), reply: 'pS' },
  { op: 'T', name: 'Tilt Speed', shape: /^\d\d$/, range: speedRange, detail: speed('down', 'up'), reply: 'tS' },
  {
    op: 'PTS', name: 'Pan-Tilt Speed', shape: /^\d{4}$/, reply: 'pTS',
    range: (d) => speedRange(d.slice(0, 2)) ?? speedRange(d.slice(2)),
    detail: (d) => (d === '5050' ? 'stop' : `pan ${speedText(dec(d.slice(0, 2)), 'left', 'right')} · tilt ${speedText(dec(d.slice(2)), 'down', 'up')}`),
  },
  { op: 'Z', name: 'Zoom Speed', shape: /^\d\d$/, range: speedRange, detail: speed('wide', 'tele'), reply: 'zS' },
  { op: 'F', name: 'Focus Speed', shape: /^\d\d$/, range: speedRange, detail: speed('near', 'far'), reply: 'fS' },
  // #I is an iris position 01 (close) .. 99 (open), not a speed (p. 29, IP spec §3.1.5.3).
  { op: 'I', name: 'Iris', shape: /^\d\d$/, range: (d) => (dec(d) >= 1 ? null : `iris ${d} out of range 01..99`), detail: (d) => `iris ${dec(d)}/99`, reply: 'iC' },
  { op: 'AXZ', name: 'Zoom Position', shape: new RegExp(`^${H}{3}$`), range: lensRange, detail: lens('wide', 'tele'), query: true, reply: 'axz' },
  { op: 'AXF', name: 'Focus Position', shape: new RegExp(`^${H}{3}$`), range: lensRange, detail: lens('near', 'far'), query: true, reply: 'axf' },
  { op: 'AXI', name: 'Iris Position', shape: new RegExp(`^${H}{3}$`), range: lensRange, detail: lens('close', 'open'), query: true, reply: 'axi' },
  { op: 'AYZ', name: 'Zoom Position (decimal)', shape: /^\d{3}$/, range: decLensRange, detail: (d) => `${dec(d)}/999`, reply: 'axz' },
  { op: 'AYF', name: 'Focus Position (decimal)', shape: /^\d{3}$/, range: decLensRange, detail: (d) => `${dec(d)}/999`, reply: 'axf' },
  { op: 'AYI', name: 'Iris Position (decimal)', shape: /^\d{3}$/, range: decLensRange, detail: (d) => `${dec(d)}/999`, reply: 'axi' },
  { op: 'APC', name: 'Pan-Tilt Absolute', shape: new RegExp(`^${H}{8}$`), detail: ptText, query: true, reply: 'aPC' },
  { op: 'APS', name: 'Pan-Tilt Absolute w/ Speed', shape: new RegExp(`^${H}{10}\\d$`), range: withSpeedRange('02'), detail: withSpeed, reply: 'aPS' },
  { op: 'RPC', name: 'Pan-Tilt Relative', shape: new RegExp(`^${H}{8}$`), detail: ptText, reply: 'rPC' },
  { op: 'RPS', name: 'Pan-Tilt Relative w/ Speed', shape: new RegExp(`^${H}{10}\\d$`), range: withSpeedRange('012'), detail: withSpeed, reply: 'rPS' },
  { op: 'R', name: 'Preset Recall', shape: /^\d\d$/, detail: preset, reply: 's' },
  { op: 'M', name: 'Preset Store', shape: /^\d\d$/, detail: preset, reply: 's' },
  { op: 'S', name: 'Last Preset', query: true, reply: 's' },
  { op: 'DA', name: 'Red Tally', shape: /^[01]$/, detail: onOff('on', 'off'), query: true, reply: 'dA' },
  { op: 'TAE', name: 'Tally Input', shape: /^[01]$/, detail: onOff('enabled', 'disabled'), query: true, reply: 'tAE' },
  { op: 'D1', name: 'Extender/AF', shape: /^[01]$/, detail: onOff('on', 'off'), query: true, reply: 'd1' },
  { op: 'D2', name: 'ND', shape: /^[01]$/, detail: onOff('on', 'off'), query: true, reply: 'd2' },
  { op: 'D3', name: 'Iris Auto/Manual', shape: /^[01]$/, detail: onOff('auto iris', 'manual iris'), query: true, reply: 'd3' },
  { op: 'INS', name: 'Install Position', shape: /^[01]$/, detail: onOff('hanging', 'desktop'), query: true, reply: 'iNS' },
  { op: 'LPC', name: 'Lens Info Notify', shape: /^[01]$/, detail: onOff('on', 'off'), query: true, reply: 'lPC' },
  { op: 'GZ', name: 'Zoom Position', query: true, reply: 'gz' },
  { op: 'GF', name: 'Focus Position', query: true, reply: 'gf' },
  { op: 'GI', name: 'Iris Position', query: true, reply: 'gi' },
  { op: 'LPI', name: 'Lens Position', query: true, reply: 'lPI' },
  { op: 'RER', name: 'Error Status', query: true, reply: 'rER' },
] satisfies Cmd[]).sort((a, b) => b.op.length - a.op.length);

// ---------------------------------------------------------------- P/T replies (lower case … CR)

type Reply = { key: string; name: string; shape: RegExp; detail: (d: string) => string };
const lensOrStandby = (low: string, high: string) => (d: string) => (d === '---' ? 'standby' : lens(low, high)(d));
const POWER_STATE: Record<string, string> = { 0: 'standby', 1: 'power on', 2: 'power on (no camera TX)', 3: 'starting' };
const P_REPLIES: Reply[] = ([
  { key: 'p', name: 'Power', shape: /^[0-3]$/, detail: (d) => POWER_STATE[d] },
  { key: 'pS', name: 'Pan Speed', shape: /^\d\d$/, detail: speed('left', 'right') },
  { key: 'tS', name: 'Tilt Speed', shape: /^\d\d$/, detail: speed('down', 'up') },
  { key: 'pTS', name: 'Pan-Tilt Speed', shape: /^\d{4}$/, detail: (d) => P_COMMANDS.find((c) => c.op === 'PTS')!.detail!(d) },
  { key: 'zS', name: 'Zoom Speed', shape: /^\d\d$/, detail: speed('wide', 'tele') },
  { key: 'fS', name: 'Focus Speed', shape: /^\d\d$/, detail: speed('near', 'far') },
  { key: 'iC', name: 'Iris', shape: /^\d\d$/, detail: (d) => `iris ${dec(d)}/99` },
  { key: 'axz', name: 'Zoom Position', shape: new RegExp(`^${H}{3}$`), detail: lens('wide', 'tele') },
  { key: 'axf', name: 'Focus Position', shape: new RegExp(`^${H}{3}$`), detail: lens('near', 'far') },
  { key: 'axi', name: 'Iris Position', shape: new RegExp(`^${H}{3}$`), detail: lens('close', 'open') },
  { key: 'aPC', name: 'Pan-Tilt Absolute', shape: new RegExp(`^${H}{8}$`), detail: ptText },
  { key: 'aPS', name: 'Pan-Tilt Absolute w/ Speed', shape: new RegExp(`^${H}{10}\\d$`), detail: withSpeed },
  { key: 'rPC', name: 'Pan-Tilt Relative', shape: new RegExp(`^${H}{8}$`), detail: ptText },
  { key: 'rPS', name: 'Pan-Tilt Relative w/ Speed', shape: new RegExp(`^${H}{10}\\d$`), detail: withSpeed },
  { key: 's', name: 'Preset', shape: /^\d\d$/, detail: preset },
  // Sent by the camera on its own when a preset move ends (p. 30 "Preset completion notification").
  { key: 'q', name: 'Preset Reached', shape: /^\d\d$/, detail: preset },
  { key: 'dA', name: 'Red Tally', shape: /^[01]$/, detail: onOff('on', 'off') },
  { key: 'tAE', name: 'Tally Input', shape: /^[01]$/, detail: onOff('enabled', 'disabled') },
  { key: 'd1', name: 'Extender/AF', shape: /^[01]$/, detail: onOff('on', 'off') },
  { key: 'd2', name: 'ND', shape: /^[01]$/, detail: onOff('on', 'off') },
  { key: 'd3', name: 'Iris Auto/Manual', shape: /^[01]$/, detail: onOff('auto iris', 'manual iris') },
  { key: 'iNS', name: 'Install Position', shape: /^[01]$/, detail: onOff('hanging', 'desktop') },
  { key: 'lPC', name: 'Lens Info Notify', shape: /^[01]$/, detail: onOff('on', 'off') },
  { key: 'gz', name: 'Zoom Position', shape: new RegExp(`^(${H}{3}|---)$`), detail: lensOrStandby('wide', 'tele') },
  { key: 'gf', name: 'Focus Position', shape: new RegExp(`^(${H}{3}|---)$`), detail: lensOrStandby('near', 'far') },
  { key: 'gi', name: 'Iris Position', shape: new RegExp(`^(${H}{3}|---)[01]$`), detail: (d) => `${lensOrStandby('close', 'open')(d.slice(0, 3))} · ${d[3] === '1' ? 'auto' : 'manual'} iris` },
  // Zoom, focus, iris (p. 31 #LPI; sent on its own while #LPC1 is on).
  { key: 'lPI', name: 'Lens Position', shape: new RegExp(`^${H}{9}$`), detail: (d) => `zoom ${lens('wide', 'tele')(d.slice(0, 3))} · focus ${lens('near', 'far')(d.slice(3, 6))} · iris ${lens('close', 'open')(d.slice(6))}` },
  { key: 'rER', name: 'Error Status', shape: new RegExp(`^${H}{2}$`), detail: (d) => (hex(d) ? `error ${hex(d)}` : 'normal') },
] satisfies Reply[]).sort((a, b) => b.key.length - a.key.length);

// Error replies. The serial spec prints the P/T ones as eR1:… (p. 29) and the camera ones as
// ER1:… (p. 1); the IP spec (§6) prints ER1:… for both. Both spellings are read in both groups.
const ERROR = /^[eE]R([123]):([!-~]{1,3})$/;
export const ERROR_NAME: Record<string, string> = { 1: 'Unsupported', 2: 'System busy', 3: 'Out of range' };

// ---------------------------------------------------------------- camera commands (STX … ETX)

// Command words are three characters (p. 2, "maximum 3 letters" in the error code), then
// ':' and data. Query Q?? is answered by O?? (pattern 6/7, p. 3).
const CAM = /^([A-Z0-9/]{3})(?::([!-~]+))?$/;
const CAM_NAME: Record<string, string> = {
  QID: 'Model Inquiry', OID: 'Model', QSV: 'Software Version Inquiry', OSV: 'Software Version',
  TLR: 'Red Tally', QLR: 'Red Tally Inquiry', OLR: 'Red Tally', TLG: 'Green Tally', QLG: 'Green Tally Inquiry', OLG: 'Green Tally',
};

// ---------------------------------------------------------------- reading one telegram

// What a decoded packet says, read again from its bytes, for the timing check and the state table.
export type PanaMsg =
  | { kind: 'ack' }
  | { kind: 'command'; group: 'pt' | 'cam'; op: string; data: string; query: boolean; reply: string }
  | { kind: 'reply'; group: 'pt' | 'cam'; key: string; data: string }
  | { kind: 'error'; group: 'pt' | 'cam'; code: string; cmd: string };

type Read = { kind: PacketKind; name: string; detail: string; err?: string };
const UNKNOWN = (text: string): Read => ({ kind: 'unknown', name: 'Unknown', detail: text });

// A P/T command after its '#': the longest op whose data shape fits (#PTS5050 is not #P).
function ptCommand(body: string): { c: Cmd; data: string } | null {
  for (const c of P_COMMANDS) {
    if (!body.startsWith(c.op)) continue;
    const data = body.slice(c.op.length);
    if (data === '' ? c.query : c.shape?.test(data)) return { c, data };
  }
  return null;
}

function ptReply(text: string): { r: Reply; data: string } | null {
  for (const r of P_REPLIES) {
    if (text.startsWith(r.key) && r.shape.test(text.slice(r.key.length))) return { r, data: text.slice(r.key.length) };
  }
  return null;
}

function readPt(text: string): Read {
  const e = ERROR.exec(text);
  if (e) return { kind: 'error', name: `${text.slice(0, 3)} ${ERROR_NAME[e[1]]}`, detail: `command ${e[2]}` };
  if (text.startsWith('#')) {
    const m = ptCommand(text.slice(1));
    if (!m) return UNKNOWN(text);
    const what = `#${m.c.op}`;
    if (m.data === '') return { kind: 'command', name: `${m.c.name} Inquiry`, detail: what };
    const bad = m.c.range?.(m.data);
    return { kind: 'command', name: m.c.name, detail: `${what} · ${bad ?? m.c.detail?.(m.data) ?? m.data}`, ...(bad ? { err: bad } : {}) };
  }
  const r = ptReply(text);
  return r ? { kind: 'reply', name: r.r.name, detail: `${r.r.key} · ${r.r.detail(r.data)}` } : UNKNOWN(text);
}

// cmdLine: the line of the last camera command, or null. A camera frame is a reply when it follows
// the camera's ACK on its own line, or comes on the other line than that command (CH1/CH2 capture
// of the two RS-422 pairs). OID/OSV only ever come from the camera.
function readCam(text: string, afterAck: boolean, otherLine: boolean): Read {
  const e = ERROR.exec(text);
  if (e) return { kind: 'error', name: `${text.slice(0, 3)} ${ERROR_NAME[e[1]]}`, detail: `command ${e[2]}` };
  const m = CAM.exec(text);
  if (!m) return UNKNOWN(text);
  const [, word, data] = m;
  const reply = word === 'OID' || word === 'OSV' || afterAck || (otherLine && word[0] === 'O');
  const name = CAM_NAME[word] ?? `Camera ${reply ? 'reply' : word[0] === 'Q' ? 'query' : 'command'} ${word}`;
  const detail = data === undefined ? word : `${word} · ${word.endsWith('LR') || word.endsWith('LG') ? onOff('on', 'off')(data) : data}`;
  return { kind: reply ? 'reply' : 'command', name, detail };
}

export function panaMsg(p: Packet): PanaMsg | null {
  if (p.proto !== 'panaptz' || p.check === 'bad' || p.kind === 'unknown') return null;
  if (p.kind === 'ack') return { kind: 'ack' };
  const cam = p.bytes[0] === STX, text = ascii(cam ? p.bytes.slice(1, -1) : p.bytes.slice(0, -1)), group = cam ? 'cam' : 'pt';
  const e = ERROR.exec(text);
  if (e) return { kind: 'error', group, code: e[1], cmd: e[2] };
  if (cam) {
    const [, word = '', data = ''] = CAM.exec(text) ?? [];
    return p.kind === 'command' ? { kind: 'command', group, op: word, data, query: word[0] === 'Q', reply: '' } : { kind: 'reply', group, key: word, data };
  }
  if (p.kind === 'command') {
    const m = ptCommand(text.slice(1));
    return m && { kind: 'command', group, op: m.c.op, data: m.data, query: m.data === '', reply: m.c.reply };
  }
  const r = ptReply(text);
  return r && { kind: 'reply', group, key: r.r.key, data: r.data };
}

// ---------------------------------------------------------------- framing

type LineCtx = { lastAck: boolean };
type Ctx = { lines: Map<string, LineCtx>; camCmdLine: string | null };

// Where the bytes from i are not printable: the first such index before end, or -1.
const firstJunk = (v: number[], i: number, end: number) => { for (let k = i; k < end; k++) if (!printable(v[k])) return k; return -1; };
const junkErr = (v: number[], k: number, from: number) => `non-printable byte 0x${hx(v[k])} at byte ${k - from + 1}`;

const bad = (from: number, to: number, detail: string, err: string): Draft => ({ from, to, kind: 'unknown', name: 'Unknown', detail, check: 'bad', err });

// STX at i: the camera telegram up to its ETX. Another STX before the ETX starts the next one.
function camFrame(v: number[], i: number, afterAck: boolean, ctx: Ctx, lineName: string): Draft {
  let end = i + 1;
  while (end < v.length && v[end] !== ETX && v[end] !== STX) end++;
  if (v[end] !== ETX) return bad(i, end, ascii(v.slice(i + 1, end).filter(printable)), 'no ETX terminator');
  const junk = firstJunk(v, i + 1, end);
  if (junk >= 0) return bad(i, end + 1, '', junkErr(v, junk, i));
  const r = readCam(ascii(v.slice(i + 1, end)), afterAck, ctx.camCmdLine !== null && ctx.camCmdLine !== lineName);
  if (r.kind === 'command') ctx.camCmdLine = lineName;
  return { from: i, to: end + 1, ...r, check: 'none' };
}

// Anything else at i: a P/T telegram up to its CR. An STX or ACK before the CR ends it unterminated.
function ptFrame(v: number[], i: number): Draft {
  let end = i;
  while (end < v.length && v[end] !== CR && v[end] !== STX && v[end] !== ACK) end++;
  const junk = firstJunk(v, i, end);
  if (v[end] !== CR) return bad(i, end, ascii(v.slice(i, end).filter(printable)), junk >= 0 ? junkErr(v, junk, i) : 'no CR terminator');
  if (junk >= 0) return bad(i, end + 1, '', junkErr(v, junk, i));
  const r = readPt(ascii(v.slice(i, end)));
  return { from: i, to: end + 1, ...r, check: r.err ? 'bad' : 'none' };
}

// One frame from i: an ACK byte, an STX … ETX camera telegram or a … CR P/T telegram.
function frameAt(v: number[], i: number, line: LineCtx, ctx: Ctx, lineName: string): Draft {
  if (v[i] === ACK) return { from: i, to: i + 1, kind: 'ack', name: 'ACK', detail: 'camera accepted the command', check: 'none' };
  return v[i] === STX ? camFrame(v, i, line.lastAck, ctx, lineName) : ptFrame(v, i);
}

function draftsOf(tel: SerialByte[], ctx: Ctx): Draft[] {
  const v = tel.map((b) => b.value), name = tel[0].line, out: Draft[] = [];
  const line = ctx.lines.get(name) ?? ctx.lines.set(name, { lastAck: false }).get(name)!;
  for (let i = 0; i < v.length;) {
    const d = frameAt(v, i, line, ctx, name);
    line.lastAck = d.kind === 'ack';
    out.push(d);
    i = d.to;
  }
  return out;
}

// Telegrams (idle gaps, so unterminated junk ends at a pause) in time order across lines, so a
// camera reply reads the ACK and the command before it.
export function parsePanaPtz(bytes: SerialByte[], baud: number = PANAPTZ_LINE.baud): Packet[] {
  const ctx: Ctx = { lines: new Map(), camCmdLine: null };
  return telegrams(bytes, byteTime(baud, PANAPTZ_LINE.frame)).flatMap((tel) => toPackets('panaptz', tel, draftsOf(tel, ctx)));
}
