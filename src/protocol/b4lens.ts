// Fujinon L10 lens link (#21): 38400 8N1; data length, function code, data (0-15 bytes), checksum,
// with all bytes summing to 0 mod 256. The host leads, the lens answers each command with the same
// function code, and with no data when it only acknowledges.
// Source: Fujinon "DIGI POWER TV Lens System, Protocol L10 Specifications", Ver. 1.40, 416B10443504:
// frame p. 5, link rules pp. 5-8, function code table pp. 9-10, data formats pp. 10-20. It covers the
// lens's own RS-232 port, not the serial lines of the 12-pin B4 connector: frames there have the same
// shape, but no Fujinon document at hand says the codes mean the same. Codes not in the table stay
// "unknown" with their raw data. Canon's serial link: no public table found, so it reads as unknown too.
import type { SerialByte } from '../decode/bytes';
import { byteTime, hexOf, hx, resync, telegrams, toPackets, whyBad, type Draft } from './frame';
import type { LinkLimits } from './sony9timing';
import type { Packet, PacketKind } from './types';

export const B4LENS_LINE = { baud: 38400, frame: '8N1' } as const;
const MAX_DATA = 15;
// "An error if the lens does not respond within 10 msec", "byte intervals must not be 1 msec or
// more": rules 9 and 10, p. 7.
export const B4LENS_LIMITS: LinkLimits = { frame: B4LENS_LINE.frame, replyS: 10e-3, byteGapS: 1e-3, who: 'lens' };

// A 16-bit lens position as a percentage of full scale.
export const percent16 = (hi: number, lo: number) => ((hi << 8 | lo) / 0xFFFF) * 100;

// 0000 is closed / wide / near (MOD), FFFF open / tele / infinity (p. 12).
const position = (ends: string) => ([hi, lo]: number[]) => `${percent16(hi, lo).toFixed(1)} % (${ends})`;
const iris = position('0 closed, 100 open'), zoom = position('0 wide, 100 tele'), focus = position('0 near, 100 infinity');

const text = (d: number[]) => JSON.stringify(String.fromCharCode(...d.map((c) => (c >= 0x20 && c < 0x7F ? c : 0x2E))));
// 13H (p. 11): 10000H is F1.0, 1000H per stop.
const fNumber = ([hi, lo]: number[]) => `F${(2 ** (8 * (1 - (hi << 8 | lo) / 0x10000))).toFixed(1)}`;
// 14H-16H (p. 11): a x 10^b metres, b the signed top 4 bits, a the lower 12.
const metres = ([hi, lo]: number[]) => {
  const b = hi >> 4;
  return ((hi & 0x0F) << 8 | lo) * 10 ** (b > 7 ? b - 16 : b);
};
const focal = (d: number[]) => `${+(metres(d) * 1000).toPrecision(4)} mm`;
const distance = (d: number[]) => `${+metres(d).toPrecision(4)} m`;

// Switch bytes: each defined bit with its meaning at 0 and at 1; undefined bits are sent as 1.
const bits = (...defs: [number, string, string][]) => ([v]: number[]) => defs.map(([b, zero, one]) => (v >> b & 1 ? one : zero)).join(' · ');
const switch2 = bits([5, 'forced iris servo off', 'forced iris servo on'], [4, 'iris auto', 'iris remote']);
const switch4 = bits([2, 'iris host', 'iris camera'], [1, 'zoom host', 'zoom local'], [0, 'focus host', 'focus local']);
const switch6 = bits([0, 'stabilizer on', 'stabilizer off']);
const pfSwitch0 = bits([0, 'PF on', 'PF off']);
const pfSwitch2 = bits([1, 'PF area host', 'PF area local'], [0, 'PF host', 'PF local']);
// Extender table (p. 15). In 4:3 mode the ratio converter changes what the same code means. The control
// code does not carry that mode, so it names both.
const EXTENDER: Record<number, [string, string]> = { 0xF: ['x1.0', 'x1.0'], 0xE: ['x2.0', 'x2.4'], 0x1: ['x0.8', ''], 0x0: ['', 'x1.2'] };
const extender = (v: number, wide43: boolean) => EXTENDER[v & 0x0F]?.[wide43 ? 1 : 0] || `code ${hx(v & 0x0F, 1)}`;
const switch3Control = ([v]: number[]) => {
  if ((v & 0x0F) === 1) return 'extender code 1'; // x0.8 is only reported, never set (note 1)
  const a = extender(v, false), b = extender(v, true);
  return `extender ${a === b ? a : `${a} (4:3 mode: ${b})`}`;
};
const switch3 = ([v]: number[]) => {
  if (!(v & 0x80)) return 'projector on'; // the extender bits are invalid then (p. 14)
  const wide43 = !(v & 0x10);
  return `extender ${extender(v, wide43)}${wide43 ? ' · 4:3 mode' : ''}`;
};
// B6H (p. 19), bits 2-0.
const FOCUS_INFO: Record<number, string> = { 3: 'focus on the near side, small gap', 4: 'best focus', 5: 'focus on the infinity side, small gap', 7: 'off' };
const pfSwitch1 = ([v]: number[]) => FOCUS_INFO[v & 7] ?? `focus display ${v & 7}`;
const area = (d: number[]) => {
  const [x1, x2, y1, y2] = [0, 2, 4, 6].map((i) => percent16(d[i], d[i + 1]).toFixed(1));
  return `x ${x1}..${x2} % · y ${y1}..${y2} %`;
};

// control: the host sends the data, the lens acknowledges. request: the host sends none, the lens
// answers with the data. n: the data length the table gives (null: it varies).
type Fn = { name: string; dir: 'control' | 'request'; n: number | null; read: (d: number[]) => string };
const fn = (name: string, dir: Fn['dir'], n: number | null, read: Fn['read']): Fn => ({ name, dir, n, read });
const raw = (d: number[]) => `data ${hexOf(d)}`;
const CONNECT = 0x01, MULTI = 0x60, MULTI_SET = 0x70;
const FUNCTIONS = new Map<number, Fn>([
  [0x11, fn('Lens name 1', 'request', null, text)], [0x12, fn('Lens name 2', 'request', null, text)],
  [0x13, fn('Open F number', 'request', 2, fNumber)],
  [0x14, fn('Tele-end focal length', 'request', 2, focal)], [0x15, fn('Wide-end focal length', 'request', 2, focal)],
  [0x16, fn('MOD', 'request', 2, distance)],
  [0x20, fn('Iris control', 'control', 2, iris)], [0x21, fn('Zoom control', 'control', 2, zoom)], [0x22, fn('Focus control', 'control', 2, focus)],
  [0x30, fn('Iris position', 'request', 2, iris)], [0x31, fn('Zoom position', 'request', 2, zoom)], [0x32, fn('Focus position', 'request', 2, focus)],
  [0x42, fn('Switch 2 control', 'control', 1, switch2)], [0x43, fn('Switch 3 control', 'control', 1, switch3Control)],
  [0x44, fn('Switch 4 control', 'control', 1, switch4)], [0x46, fn('Switch 6 control', 'control', 1, switch6)],
  [0x52, fn('Switch 2 position', 'request', 1, switch2)], [0x53, fn('Switch 3 position', 'request', 1, switch3)],
  [0x54, fn('Switch 4 position', 'request', 1, switch4)], [0x56, fn('Switch 6 position', 'request', 1, switch6)],
  // PF: Precision Focus. The table gives PF speed one byte, its text (p. 20) a 16-bit range: raw.
  [0xA1, fn('PF evaluation area control', 'control', 8, area)], [0xA5, fn('PF switch 0 control', 'control', 1, pfSwitch0)],
  [0xA7, fn('PF switch 2 control', 'control', 1, pfSwitch2)], [0xAF, fn('PF speed control', 'control', null, raw)],
  [0xB1, fn('PF evaluation area position', 'request', 8, area)], [0xB5, fn('PF switch 0 position', 'request', 1, pfSwitch0)],
  [0xB6, fn('PF switch 1 position', 'request', 1, pfSwitch1)], [0xB7, fn('PF switch 2 position', 'request', 1, pfSwitch2)],
  [0xBF, fn('PF speed position', 'request', null, raw)],
]);

type Side = 'host' | 'lens' | null;
// Who sent a frame, as far as its own bytes tell: Connect and Multiple data setting look the same both ways.
function sideOf(code: number, n: number): Side {
  if (code === MULTI) return n ? 'lens' : 'host';
  const f = FUNCTIONS.get(code);
  return f ? ((f.dir === 'control') === n > 0 ? 'host' : 'lens') : null;
}

// Two lines captured, one per direction: the line most of whose frames only the host sends is the
// host's. That settles the frames that look the same both ways, and an acknowledged request the lens
// does not support. Null for one shared line.
function lineSides(good: Packet[]): Map<string, Side> | null {
  const score = new Map<string, number>();
  for (const p of good) {
    const s = sideOf(p.bytes[1], p.bytes.length - 3);
    score.set(p.line, (score.get(p.line) ?? 0) + (s === 'host' ? 1 : s === 'lens' ? -1 : 0));
  }
  const lines = [...score];
  if (lines.length !== 2 || Math.sign(lines[0][1]) * Math.sign(lines[1][1]) !== -1) return null;
  return new Map(lines.map(([l, n]) => [l, n > 0 ? 'host' : 'lens']));
}

// 60H (p. 17): the positions in the order the last 70H set.
function multiple(data: number[], order: number[]): string {
  const fns = order.map((c) => FUNCTIONS.get(c));
  if (!order.length || fns.reduce((s, f) => s + (f?.n ?? NaN), 0) !== data.length) return raw(data);
  let at = 0;
  return fns.map((f) => { const d = data.slice(at, at += f!.n!); return `${f!.name} ${f!.read(d)}`; }).join(' · ');
}

const nameOf = (code: number) => (code === CONNECT ? 'Connect' : code === MULTI ? 'Multiple data' : code === MULTI_SET ? 'Multiple data setting' : FUNCTIONS.get(code)?.name);

function connectText(n: number, side: Side): string {
  if (side === 'host') return n ? 'lens reset request' : 'request';
  if (side === 'lens') return n ? 'the lens is resetting' : 'connected';
  return n ? 'reset request, or the lens is resetting' : 'request or response';
}

function detailOf(code: number, data: number[], side: Side, order: number[]): string {
  if (code === CONNECT) return connectText(data.length, side);
  const f = FUNCTIONS.get(code);
  if (!data.length) return side === 'host' ? 'request' : side === 'lens' ? 'acknowledged' : 'no data';
  if (code === MULTI_SET) return data.map((c) => nameOf(c) ?? `0x${hx(c)}`).join(', ');
  if (code === MULTI) return multiple(data, order);
  return f && (f.n === null || f.n === data.length) ? f.read(data) : raw(data);
}

const kindOf = (side: Side, n: number): PacketKind => (side === 'host' ? 'command' : side === 'lens' ? (n ? 'reply' : 'ack') : 'data');

const sum8 = (v: number[]) => v.reduce((a, b) => a + b, 0) & 0xFF;
const sizeAt = (v: number[]) => (i: number) => (v[i] <= MAX_DATA ? v[i] + 3 : null);

function draftsOf(tel: SerialByte[]): Draft[] {
  const v = tel.map((b) => b.value), size = sizeAt(v);
  return resync(v.length, size, (i, n) => sum8(v.slice(i, i + n)) === 0).map(({ from, to, ok }): Draft => {
    if (ok) return { from, to, kind: 'data', name: nameOf(v[from + 1]) ?? `Function 0x${hx(v[from + 1])} (unknown)`, detail: '', check: 'ok' };
    return { from, to, kind: 'unknown', name: 'Unknown', detail: '', check: 'bad', err: whyBad(to - from, size(from)) };
  });
}

// Telegrams in time order across lines, so a Multiple data reply reads the setting that came before it.
export function parseB4Lens(bytes: SerialByte[], baud: number = B4LENS_LINE.baud): Packet[] {
  const packets = telegrams(bytes, byteTime(baud, B4LENS_LINE.frame)).flatMap((tel) => toPackets('b4lens', tel, draftsOf(tel)));
  const sides = lineSides(packets.filter((p) => p.check === 'ok'));
  let order: number[] = [];
  return packets.map((p) => {
    if (p.check !== 'ok') return p;
    const code = p.bytes[1], data = p.bytes.slice(2, -1), side = sides?.get(p.line) ?? sideOf(code, data.length);
    if (code === MULTI_SET) order = data;
    return { ...p, kind: kindOf(side, data.length), detail: detailOf(code, data, side, order) };
  });
}
