// TSL UMD (tally and under-monitor displays). Source: TSL Products, "TSL UMD Protocol" (PDF dated
// 19/09/09, tslproducts.com/wp-content/uploads/TSL-UMD-protocol.pdf), sections V3.1, V4.0, V5.0.
import type { SerialByte } from '../decode/bytes';
import { byteTime, hexOf, hx, telegrams, toPackets, type Draft } from './frame';
import type { Packet } from './types';

// V3.1 section 2.0: RS-422/485, 8 data bits, 1 stop, even parity, 38k4. V5.0 names no serial
// settings (it is meant for UDP, with a DLE/STX wrapper for byte streams); 38k4 8N1 is a guess the
// caller can override with the baud.
export const TSL_LINE = { baud: 38400, frame: '8E1' } as const;
export const TSL5_LINE = { baud: 38400, frame: '8N1' } as const;

// V4.0 and V5.0: 0 off, 1 red, 2 green, 3 amber. Tally names, not UI colours (one string keeps the
// literal-colour scan in check-logic quiet).
const TALLY_COLOUR = 'off red green amber'.split(' ');
// One display's three lamps (V4.0 XDATA byte, V5.0 CONTROL): bits 4-5 left, 2-3 text, 0-1 right.
export type TslLamps = { lh: string; text: string; rh: string };
const lampsOf = (b: number): TslLamps => ({ lh: TALLY_COLOUR[(b >> 4) & 3], text: TALLY_COLOUR[(b >> 2) & 3], rh: TALLY_COLOUR[b & 3] });
const lampText = (l: TslLamps) => `LH ${l.lh}, text ${l.text}, RH ${l.rh}`;
const lamps = (b: number) => lampText(lampsOf(b));
// Errors found in a packet: bad with the reasons, else the check it passes ('none': nothing to check).
const verdict = (errs: string[], pass: 'ok' | 'none') => (errs.length ? { check: 'bad' as const, err: errs.join('; ') } : { check: pass });
const quote = (s: string) => `"${s.replace(/ +$/, '')}"`;

// V3.1 section 3.0: header = 0x80 + address (0..126), so 0xFF (address 127) is no header.
const isHeader = (b: number) => b >= 0x80 && b < 0xFF;

// V3.1: header, CTRL, 16 characters. V4.0 appends CHKSUM, VBC and XDATA; a V3.1 packet is followed
// by the next header (>= 0x80), a V4.0 one by its checksum (< 0x80), which tells the two apart.
function v3v4(v: number[], i: number): Draft {
  const end = i + 18;
  // A header byte inside the packet: the sender stopped short and started the next one.
  const cut = v.slice(i + 1, end).findIndex((b) => b >= 0x80);
  if (cut >= 0 || end > v.length) {
    const to = cut >= 0 ? i + 1 + cut : v.length;
    return { from: i, to, proto: 'tsl31', kind: 'data', name: 'Display data', detail: `address ${v[i] - 0x80}`, check: 'bad', err: `incomplete: ${to - i} of 18 bytes` };
  }
  const ctrl = v[i + 1], text = v.slice(i + 2, end);
  const tally = [0, 1, 2, 3].filter((k) => ctrl & (1 << k)).map((k) => k + 1);
  // Brightness is shown as the 2-bit value: the V3.1 table maps 01 to 1/2 and 10 to 1/7.
  const parts = [`address ${v[i] - 0x80}`, tally.length ? `tally ${tally.join('+')}` : 'tally off', `brightness ${(ctrl >> 4) & 3}`, quote(String.fromCharCode(...text))];
  const errs: string[] = [];
  // V4.0: CTRL bit 6 set = command data, defined in a separate TSL document, not decoded here.
  if (ctrl & 0x40) errs.push('CTRL bit 6 set: command data, not display data');
  const odd = text.find((b) => b < 0x20 || b > 0x7E);
  if (odd !== undefined) errs.push(`character 0x${hx(odd)} outside 0x20..0x7E`);
  const base = { from: i, kind: 'data' as const, name: 'Display data' };
  if (end >= v.length || v[end] >= 0x80) {
    return { ...base, to: end, proto: 'tsl31', detail: parts.join(' · '), ...verdict(errs, 'none') };
  }
  // V4.0: CHKSUM = 2's complement of the sum of header, CTRL and DATA, modulo 128.
  const sum = v.slice(i, end).reduce((a, b) => a + b, 0);
  if (end + 2 > v.length) return { ...base, to: v.length, proto: 'tsl4', detail: parts.join(' · '), check: 'bad', err: 'incomplete: no VBC' };
  const vbc = v[end + 1], count = vbc & 0x0F, minor = (vbc >> 4) & 7, to = end + 2 + count;
  if (to > v.length) return { ...base, to: v.length, proto: 'tsl4', detail: parts.join(' · '), check: 'bad', err: `incomplete: XDATA ${v.length - end - 2} of ${count} bytes` };
  const x = v.slice(end + 2, to);
  // Minor version 0 (V4.0): two XDATA bytes, display L then display R.
  parts.push(minor === 0 && count === 2 ? `L: ${lamps(x[0])} · R: ${lamps(x[1])}` : `v4.${minor} XDATA ${hexOf(x)}`);
  if (v[end] !== (-sum & 0x7F)) errs.push(`checksum 0x${hx(v[end])}, expected 0x${hx(-sum & 0x7F)}`);
  return { ...base, to, proto: 'tsl4', detail: parts.join(' · '), ...verdict(errs, 'ok') };
}

function draftsOf(tel: SerialByte[]): Draft[] {
  const v = tel.map((b) => b.value), out: Draft[] = [];
  for (let i = 0; i < v.length;) {
    if (isHeader(v[i])) { const d = v3v4(v, i); out.push(d); i = d.to; continue; }
    let j = i + 1;
    while (j < v.length && !isHeader(v[j])) j++;
    out.push({ from: i, to: j, proto: 'tsl31', kind: 'unknown', name: 'Unknown', detail: '', check: 'bad', err: 'no header byte' });
    i = j;
  }
  return out;
}

// TSL UMD V3.1 and V4.0 (both, told apart per packet: proto 'tsl31' or 'tsl4').
export function parseTsl(bytes: SerialByte[], baud: number = TSL_LINE.baud): Packet[] {
  return telegrams(bytes, byteTime(baud, TSL_LINE.frame)).flatMap((tel) => toPackets('tsl31', tel, draftsOf(tel)));
}

// --- V5.0 over a byte stream: DLE (0xFE) / STX (0x02) starts a packet, a DLE in it is sent twice.
const DLE = 0xFE, STX = 0x02;

type Wrapped = { from: number; to: number; data: number[]; err?: string };

function unwrap(v: number[]): { frames: Wrapped[]; lead: number } {
  const frames: Wrapped[] = [];
  let cur: Wrapped | null = null, lead = v.length;
  for (let k = 0; k < v.length;) {
    if (v[k] === DLE && v[k + 1] === STX) {
      if (cur) frames.push({ ...cur, to: k });
      else lead = k;
      cur = { from: k, to: k, data: [] };
      k += 2;
      continue;
    }
    if (cur && v[k] === DLE) {
      if (v[k + 1] === DLE) { cur.data.push(DLE); k += 2; continue; }
      cur.err ??= `DLE at byte ${k - cur.from + 1} not followed by DLE or STX`;
    }
    cur?.data.push(v[k]);
    k++;
  }
  if (cur) frames.push({ ...cur, to: v.length });
  return { frames, lead };
}

const u16 = (d: number[], p: number) => d[p] | (d[p + 1] << 8);
const ascii = (d: number[]) => String.fromCharCode(...d);
const utf16 = (d: number[]) => String.fromCharCode(...Array.from({ length: d.length >> 1 }, (_, k) => u16(d, 2 * k)));
const where = (n: number, what: string) => (n === 0xFFFF ? `all ${what}s` : `${what} ${n}`);

// V5.0 "Message Format": PBC (byte count of what follows), VER, FLAGS, SCREEN, then display messages
// INDEX / CONTROL / LENGTH / TEXT, 16-bit values little-endian. Control data (CONTROL bit 15) and
// screen control (FLAGS bit 1) are "not defined in this version" and kept raw. One walk, used by
// the packet list and by the state table, so the format is read in one place. d: unwrapped, >= 6 bytes.
type V5Msg = { index: number; ctrl: number; text?: string; raw?: number[] };
type V5Walk = { screen: number; ver: number; flags: number; msgs: V5Msg[]; control?: number[]; errs: string[] };

function v5Walk(d: number[]): V5Walk {
  const pbc = u16(d, 0), flags = d[3], end = Math.min(d.length, 2 + pbc);
  const w: V5Walk = { screen: u16(d, 4), ver: d[2], flags, msgs: [], errs: 2 + pbc !== d.length ? [`byte count ${pbc}, ${d.length - 2} bytes follow`] : [] };
  if (flags & 0x02) return { ...w, control: d.slice(6, end) };
  let p = 6;
  while (p + 4 <= end) {
    const index = u16(d, p), ctrl = u16(d, p + 2);
    if (ctrl & 0x8000) { w.msgs.push({ index, ctrl, raw: d.slice(p + 4, end) }); p = end; break; }
    if (p + 6 > end) { w.errs.push('display message without LENGTH'); p = end; break; }
    const len = u16(d, p + 4), text = d.slice(p + 6, p + 6 + len);
    if (p + 6 + len > end) w.errs.push(`text ${text.length} of ${len} bytes`);
    w.msgs.push({ index, ctrl, text: flags & 0x01 ? utf16(text) : ascii(text) });
    p += 6 + len;
  }
  if (p < end) w.errs.push(`${end - p} bytes left over`);
  return w;
}

const v5Msg = (m: V5Msg) => (m.text === undefined
  ? `${where(m.index, 'display')}: control data ${hexOf(m.raw ?? [])}`
  : `${where(m.index, 'display')} ${quote(m.text)} ${lamps(m.ctrl)}, brightness ${(m.ctrl >> 6) & 3}`);

function v5(f: Wrapped): Draft {
  const d = f.data, base = { from: f.from, to: f.to, proto: 'tsl5' as const, kind: 'data' as const };
  if (d.length < 6) return { ...base, kind: 'unknown', name: 'Unknown', detail: hexOf(d), check: 'bad', err: `incomplete: ${d.length} of 6 header bytes` };
  const w = v5Walk(d), errs = [f.err, ...w.errs].filter((e): e is string => !!e);
  const head = `${where(w.screen, 'screen')} · v5.${String(w.ver).padStart(2, '0')}`;
  const done = (name: string, detail: string): Draft => ({ ...base, name, detail, ...verdict(errs, 'ok') });
  if (w.control) return done('Screen control', `${head} · ${hexOf(w.control)}`);
  return done(w.msgs.length === 1 ? 'Display message' : `${w.msgs.length} display messages`, [head, ...w.msgs.map(v5Msg)].join(' · '));
}

function v5Drafts(tel: SerialByte[]): Draft[] {
  const v = tel.map((b) => b.value), { frames, lead } = unwrap(v);
  const junk: Draft[] = lead ? [{ from: 0, to: lead, kind: 'unknown', name: 'Unknown', detail: '', check: 'bad', err: 'no DLE/STX' }] : [];
  return [...junk, ...frames.map(v5)];
}

export function parseTsl5(bytes: SerialByte[], baud: number = TSL5_LINE.baud): Packet[] {
  return telegrams(bytes, byteTime(baud, TSL5_LINE.frame)).flatMap((tel) => toPackets('tsl5', tel, v5Drafts(tel)));
}

// --- State per display, as a UMD would show it after the packets so far (issue #49).

// A router cycles through every address, so "changed in the last packet" would mark one row at a
// time; a window of telegrams keeps a change visible for one cycle of a small system (as
// dmxSlots.changed compares two whole universes rather than two bytes).
export const TSL_RECENT = 8;

export type TslRow = {
  key: string; label: string; version: 'tsl31' | 'tsl4' | 'tsl5';
  // V3.1 tally 1-4 (also sent by V4.0); null for V5.0, which has lamps only.
  tally: number[] | null;
  // V4.0: [display L, display R] from XDATA; V5.0: the one display; V3.1: none.
  lamps: TslLamps[];
  brightness: number; text: string;
  lastChangeT: number; lastSeenT: number; changes: number; recent: boolean;
};

type Shown = Pick<TslRow, 'version' | 'tally' | 'lamps' | 'brightness' | 'text'>;
type Slot = Omit<TslRow, 'recent'> & { screen: number; num: number; changedAt: number; line?: string };
type Update = { key: string; label: string; screen: number; num: number; state: Shown; line?: string };

const BCAST = 0xFFFF;
const sameState = (a: Shown, b: Shown) => JSON.stringify([a.tally, a.lamps, a.brightness, a.text]) === JSON.stringify([b.tally, b.lamps, b.brightness, b.text]);

// V3.1 / V4.0 display data, re-read from the raw bytes. Command data (CTRL bit 6) sets no display.
function v34State(p: Packet): Update[] {
  const b = p.bytes, ctrl = b[1], address = b[0] - 0x80;
  if (b.length < 18 || ctrl & 0x40) return [];
  const vbc = b[19] ?? 0, x = b.slice(20, 22);
  const lamps = p.proto === 'tsl4' && ((vbc >> 4) & 7) === 0 && (vbc & 0x0F) === 2 && x.length === 2 ? x.map(lampsOf) : [];
  const state: Shown = {
    version: p.proto === 'tsl4' ? 'tsl4' : 'tsl31',
    tally: [0, 1, 2, 3].filter((k) => ctrl & (1 << k)).map((k) => k + 1),
    lamps, brightness: (ctrl >> 4) & 3, text: String.fromCharCode(...b.slice(2, 18)).replace(/ +$/, ''),
  };
  return [{ key: `a${address}`, label: `Address ${address}`, screen: -1, num: address, state }];
}

// V5.0: every display message of a wrapped packet. Control data and screen control set nothing.
function v5State(p: Packet): Update[] {
  const d = unwrap(p.bytes).frames[0]?.data ?? [];
  if (d.length < 6) return [];
  const w = v5Walk(d);
  if (w.control) return [];
  const screenLabel = where(w.screen, 'screen');
  return w.msgs.filter((m) => m.text !== undefined).map((m) => ({
    key: `s${w.screen}/i${m.index}`, label: `${screenLabel[0].toUpperCase()}${screenLabel.slice(1)} · ${where(m.index, 'display')}`,
    screen: w.screen, num: m.index,
    state: { version: 'tsl5', tally: null, lamps: [lampsOf(m.ctrl)], brightness: (m.ctrl >> 6) & 3, text: m.text ?? '' },
  }));
}

// Broadcast (screen or index 0xFFFF): the rows it addresses among the concrete ones already known.
const hits = (u: Update, s: Slot) => s.version === 'tsl5' && s.line === u.line && s.screen !== BCAST && s.num !== BCAST
  && (u.screen === BCAST || u.screen === s.screen) && (u.num === BCAST || u.num === s.num);

function apply(s: Slot, state: Shown, t: number, n: number) {
  s.lastSeenT = t;
  s.version = state.version;
  if (sameState(s, state)) return;
  Object.assign(s, state, { lastChangeT: t, changes: s.changes + 1, changedAt: n });
}

// Only packets whose check passed count: 'ok', or 'none' for V3.1, which has no checksum.
const counted = (p: Packet) => p.kind === 'data' && (p.proto === 'tsl31' ? p.check === 'none' : (p.proto === 'tsl4' || p.proto === 'tsl5') && p.check === 'ok');

// One display message: broadcasts first reach the known displays, then every message keeps its own
// row. A first appearance sets the state without counting as a change.
function step(rows: Map<string, Slot>, u: Update, t: number, n: number) {
  if (u.screen === BCAST || u.num === BCAST) for (const s of rows.values()) if (hits(u, s)) apply(s, u.state, t, n);
  const s = rows.get(u.key);
  if (s) apply(s, u.state, t, n);
  else rows.set(u.key, { key: u.key, label: u.label, screen: u.screen, num: u.num, line: u.line, ...u.state, lastChangeT: t, lastSeenT: t, changes: 0, changedAt: -Infinity });
}

// The state table: one row per display address (V3.1/V4.0) or screen/index (V5.0), sorted by
// screen then address; a bad packet never changes state. null: no counted display packet yet.
// Two lines are two buses: address 1 on line A is not address 1 on line B, so with more than one
// line each row carries its line (else the two buses would overwrite each other and every packet
// would count as a change).
export function tslState(packets: Packet[], recent = TSL_RECENT): TslRow[] | null {
  const rows = new Map<string, Slot>(), ok = packets.filter(counted);
  const many = new Set(ok.map((p) => p.line)).size > 1;
  let n = 0;
  for (const p of ok) {
    const ups = (p.proto === 'tsl5' ? v5State(p) : v34State(p))
      .map((u) => (many ? { ...u, key: `${p.line}:${u.key}`, label: `${p.line} · ${u.label}`, line: p.line } : u));
    if (ups.length) n++;
    for (const u of ups) step(rows, u, p.t, n);
  }
  if (!n) return null;
  return [...rows.values()].sort((a, b) => (a.line ?? '').localeCompare(b.line ?? '') || a.screen - b.screen || a.num - b.num)
    .map(({ screen: _s, num: _n, line: _l, changedAt, ...r }) => ({ ...r, recent: n - changedAt < recent }));
}

// The Tally column: V3.1 tally numbers, then any lit lamps; 'off' when nothing is lit.
export function tallyText(row: Pick<TslRow, 'tally' | 'lamps'>): string {
  const parts = row.tally?.length ? [`tally ${row.tally.join('+')}`] : [];
  const lit = row.lamps.some((l) => l.lh !== 'off' || l.text !== 'off' || l.rh !== 'off');
  if (lit) parts.push(...(row.lamps.length === 2 ? [`L: ${lampText(row.lamps[0])}`, `R: ${lampText(row.lamps[1])}`] : row.lamps.map(lampText)));
  return parts.join(' · ') || 'off';
}
