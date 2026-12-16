// B4 broadcast lens serial link (12-pin Hirose, Fujinon L10 style; #21). Framing as the issue states
// it: data length, function code, data (0-15 bytes), checksum, with all bytes summing to 0 mod 256,
// 38400 8N1. The function-code table of the Fujinon L10 document is NOT in the repo: no code is
// named from memory, every function shows as "unknown" with its raw data until the table is added
// to FUNCTIONS. Positions are 16 bit and scale to 0-100 % for the codes marked `pos`.
import type { SerialByte } from '../decode/bytes';
import { byteTime, hexOf, hx, resync, telegrams, toPackets, whyBad, type Draft } from './frame';
import type { Packet } from './types';

export const B4LENS_LINE = { baud: 38400, frame: '8N1' } as const;
const MAX_DATA = 15;

// code -> name; pos: the data are one 16-bit position. Fill from the Fujinon L10 protocol document.
const FUNCTIONS = new Map<number, { name: string; pos?: true }>();

// A 16-bit lens position as a percentage of full scale.
export const percent16 = (hi: number, lo: number) => ((hi << 8 | lo) / 0xFFFF) * 100;

const sum8 = (v: number[]) => v.reduce((a, b) => a + b, 0) & 0xFF;
const sizeAt = (v: number[]) => (i: number) => (v[i] <= MAX_DATA ? v[i] + 3 : null);

function describe(f: number[]): { name: string; detail: string } {
  const code = f[1], data = f.slice(2, -1), fn = FUNCTIONS.get(code);
  if (!fn) return { name: `Function 0x${hx(code)} (unknown)`, detail: data.length ? `data ${hexOf(data)}` : 'no data' };
  const pos = fn.pos && data.length === 2 ? `${percent16(data[0], data[1]).toFixed(1)} %` : null;
  return { name: fn.name, detail: pos ?? (data.length ? `data ${hexOf(data)}` : '') };
}

function draftsOf(tel: SerialByte[]): Draft[] {
  const v = tel.map((b) => b.value), size = sizeAt(v);
  return resync(v.length, size, (i, n) => sum8(v.slice(i, i + n)) === 0).map(({ from, to, ok }): Draft => {
    if (ok) return { from, to, kind: 'data', check: 'ok', ...describe(v.slice(from, to)) };
    return { from, to, kind: 'unknown', name: 'Unknown', detail: '', check: 'bad', err: whyBad(to - from, size(from)) };
  });
}

export function parseB4Lens(bytes: SerialByte[], baud: number = B4LENS_LINE.baud): Packet[] {
  return telegrams(bytes, byteTime(baud, B4LENS_LINE.frame)).flatMap((tel) => toPackets('b4lens', tel, draftsOf(tel)));
}
