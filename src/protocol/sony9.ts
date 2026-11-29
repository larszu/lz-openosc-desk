// Sony 9-pin remote (RS-422, 38400 baud, 8 data bits, odd parity, 1 stop). Source: Sony "9-Pin
// Remote Protocol" (Protocol of Remote-1 (9-pin) Connector, as in the BVW-75 / DVW-500 manuals).
// A telegram is CMD1 (high nibble: command group, low nibble: count n of data bytes), CMD2, n data
// bytes and a checksum: the low byte of the sum of all bytes before it.
import type { SerialByte } from '../decode/bytes';
import { byteTime, hexOf, hx, resync, sum8, telegrams, toPackets, whyBad, type Draft } from './frame';
import type { Packet, PacketKind } from './types';

export const SONY9_LINE = { baud: 38400, frame: '8O1' } as const;

// Keyed by group (CMD1 >> 4) and CMD2: the data count is not part of a command's identity
// (7x 20 Status Data carries as many bytes as Status Sense asked for).
const key = (group: number, cmd2: number) => (group << 8) | cmd2;
const NAMES = new Map<number, string>([
  [key(0, 0x0C), 'Local Disable'], [key(0, 0x1D), 'Local Enable'], [key(0, 0x11), 'Device Type Request'],
  [key(1, 0x01), 'ACK'], [key(1, 0x12), 'NAK'], [key(1, 0x11), 'Device Type'],
  [key(2, 0x00), 'Stop'], [key(2, 0x01), 'Play'], [key(2, 0x02), 'Record'], [key(2, 0x04), 'Standby Off'],
  [key(2, 0x05), 'Standby On'], [key(2, 0x0F), 'Eject'], [key(2, 0x10), 'Fast Fwd'], [key(2, 0x20), 'Rewind'],
  [key(2, 0x11), 'Jog Fwd'], [key(2, 0x12), 'Var Fwd'], [key(2, 0x13), 'Shuttle Fwd'],
  [key(2, 0x21), 'Jog Rev'], [key(2, 0x22), 'Var Rev'], [key(2, 0x23), 'Shuttle Rev'],
  [key(2, 0x30), 'Preroll'], [key(2, 0x31), 'Cue Up With Data'],
  [key(4, 0x04), 'Preset Timecode'],
  [key(6, 0x0C), 'Current Time Sense'], [key(6, 0x20), 'Status Sense'],
  // 74 00 / 74 04 / 74 06 as in the Sony table (Timer-1, LTC, VITC). An earlier note had 74 06 as
  // Timer-1; the protocol document lists it as VITC Time Data.
  [key(7, 0x00), 'Timer-1 Data'], [key(7, 0x04), 'LTC Time Data'], [key(7, 0x06), 'VITC Time Data'],
  [key(7, 0x20), 'Status Data'],
]);

// Commands whose 4 data bytes are a time: BCD frames, seconds, minutes, hours. The top bits of the
// frames (drop-frame, colour-frame), seconds (field) and hours bytes are flags, not digits.
const TIME = new Set([key(2, 0x31), key(4, 0x04), key(7, 0x00), key(7, 0x04), key(7, 0x06)]);

const NAK_BITS: [number, string][] = [
  [0x01, 'unknown command'], [0x04, 'checksum error'], [0x10, 'parity error'],
  [0x20, 'overrun'], [0x40, 'framing error'], [0x80, 'time-out'],
];

const bcd = (b: number) => (b >> 4) * 10 + (b & 0x0F);
const two = (n: number) => String(n).padStart(2, '0');
const sonyTime = ([ff, ss, mm, hh]: number[]) =>
  [bcd(hh & 0x3F), bcd(mm & 0x7F), bcd(ss & 0x7F), bcd(ff & 0x3F)].map(two).join(':');

function kindOf(group: number, cmd2: number): PacketKind {
  if (group === 1) return cmd2 === 0x01 ? 'ack' : cmd2 === 0x12 ? 'nak' : 'reply';
  return group === 7 ? 'reply' : 'command';
}

function detailOf(group: number, cmd2: number, data: number[]): string {
  const k = key(group, cmd2);
  if (TIME.has(k) && data.length >= 4) return sonyTime(data);
  if (k === key(1, 0x12) && data.length) {
    const bits = NAK_BITS.filter(([b]) => data[0] & b).map(([, s]) => s);
    const rest = data[0] & ~NAK_BITS.reduce((a, [b]) => a | b, 0);
    return [...bits, ...(rest ? [`bits 0x${hx(rest)}`] : [])].join(', ') || 'no error bits';
  }
  if (k === key(6, 0x20) && data.length) {
    const start = data[0] >> 4, n = data[0] & 0x0F;
    return n ? `status bytes ${start}..${start + n - 1}` : `status from byte ${start}, none asked`;
  }
  if (k === key(1, 0x11) && data.length >= 2) return `device ID 0x${hx(data[0])}${hx(data[1])}`;
  return data.length ? `data ${hexOf(data)}` : '';
}

const nameOf = (group: number, cmd2: number) => NAMES.get(key(group, cmd2)) ?? `Group ${group} cmd 0x${hx(cmd2)}`;

function draftsOf(tel: SerialByte[]): Draft[] {
  const v = tel.map((b) => b.value);
  const size = (i: number) => 3 + (v[i] & 0x0F);
  return resync(v.length, size, (i, n) => sum8(v.slice(i, i + n - 1)) === v[i + n - 1]).map(({ from, to, ok }) => {
    const group = v[from] >> 4, cmd2 = v[from + 1];
    if (cmd2 === undefined) return { from, to, kind: 'unknown', name: 'Unknown', detail: '', check: 'bad', err: whyBad(1, 3) };
    const base = { from, to, kind: kindOf(group, cmd2), name: nameOf(group, cmd2) };
    if (ok) return { ...base, detail: detailOf(group, cmd2, v.slice(from + 2, to - 1)), check: 'ok' };
    return { ...base, detail: '', check: 'bad', err: whyBad(to - from, size(from)) };
  });
}

export function parseSony9(bytes: SerialByte[], baud: number = SONY9_LINE.baud): Packet[] {
  return telegrams(bytes, byteTime(baud, SONY9_LINE.frame)).flatMap((tel) => toPackets('sony9', tel, draftsOf(tel)));
}
