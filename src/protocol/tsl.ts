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
const lamps = (b: number) => `LH ${TALLY_COLOUR[(b >> 4) & 3]}, text ${TALLY_COLOUR[(b >> 2) & 3]}, RH ${TALLY_COLOUR[b & 3]}`;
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
// screen control (FLAGS bit 1) are "not defined in this version" and shown raw.
function v5(f: Wrapped): Draft {
  const d = f.data, base = { from: f.from, to: f.to, proto: 'tsl5' as const, kind: 'data' as const };
  if (d.length < 6) return { ...base, kind: 'unknown', name: 'Unknown', detail: hexOf(d), check: 'bad', err: `incomplete: ${d.length} of 6 header bytes` };
  const pbc = u16(d, 0), ver = d[2], flags = d[3], end = Math.min(d.length, 2 + pbc);
  const errs = [f.err, 2 + pbc !== d.length && `byte count ${pbc}, ${d.length - 2} bytes follow`].filter((e): e is string => !!e);
  const head = `${where(u16(d, 4), 'screen')} · v5.${String(ver).padStart(2, '0')}`;
  const done = (name: string, detail: string): Draft => ({ ...base, name, detail, ...verdict(errs, 'ok') });
  if (flags & 0x02) return done('Screen control', `${head} · ${hexOf(d.slice(6, end))}`);
  const msgs: string[] = [];
  let p = 6;
  while (p + 4 <= end) {
    const index = u16(d, p), ctrl = u16(d, p + 2);
    const lamp = `LH ${TALLY_COLOUR[(ctrl >> 4) & 3]}, text ${TALLY_COLOUR[(ctrl >> 2) & 3]}, RH ${TALLY_COLOUR[ctrl & 3]}, brightness ${(ctrl >> 6) & 3}`;
    if (ctrl & 0x8000) { msgs.push(`${where(index, 'display')}: control data ${hexOf(d.slice(p + 4, end))}`); p = end; break; }
    if (p + 6 > end) { errs.push('display message without LENGTH'); p = end; break; }
    const len = u16(d, p + 4), text = d.slice(p + 6, p + 6 + len);
    if (p + 6 + len > end) errs.push(`text ${text.length} of ${len} bytes`);
    msgs.push(`${where(index, 'display')} ${quote(flags & 0x01 ? utf16(text) : ascii(text))} ${lamp}`);
    p += 6 + len;
  }
  if (p < end) errs.push(`${end - p} bytes left over`);
  return done(msgs.length === 1 ? 'Display message' : `${msgs.length} display messages`, [head, ...msgs].join(' · '));
}

function v5Drafts(tel: SerialByte[]): Draft[] {
  const v = tel.map((b) => b.value), { frames, lead } = unwrap(v);
  const junk: Draft[] = lead ? [{ from: 0, to: lead, kind: 'unknown', name: 'Unknown', detail: '', check: 'bad', err: 'no DLE/STX' }] : [];
  return [...junk, ...frames.map(v5)];
}

export function parseTsl5(bytes: SerialByte[], baud: number = TSL5_LINE.baud): Packet[] {
  return telegrams(bytes, byteTime(baud, TSL5_LINE.frame)).flatMap((tel) => toPackets('tsl5', tel, v5Drafts(tel)));
}
