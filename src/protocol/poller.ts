// Status poller (#11): a repeating command telegram as an AWG table. The generator loops the table, so
// the line carries the same telegram over and over; one-shot commands (PLAY) must never go out this
// way. Pure: UART bits to table codes. The RS-422 driver and the loading are the user's setup.
import type { LineFrame } from './frame';

const FRAME = { '8N1': { parity: '', stop: 1 }, '8E1': { parity: 'E', stop: 1 }, '8O1': { parity: 'O', stop: 1 }, '8N2': { parity: '', stop: 2 } } as const;
const POLLER_MIN_SPB = 5; // the decoders need at least this many samples per bit

// Bits of one telegram on the line: idle high, each byte start (0), 8 data LSB first, parity, stop (1).
export function uartBits(bytes: number[], frame: LineFrame, gapBits = 0): number[] {
  const f = FRAME[frame], bits: number[] = [];
  for (const b of bytes) {
    bits.push(0);
    for (let i = 0; i < 8; i++) bits.push((b >> i) & 1);
    if (f.parity) {
      const ones = [...Array(8).keys()].reduce((n, i) => n + ((b >> i) & 1), 0);
      bits.push(f.parity === 'E' ? ones & 1 : (ones & 1) ^ 1);
    }
    for (let s = 0; s < f.stop; s++) bits.push(1);
  }
  for (let g = 0; g < gapBits; g++) bits.push(1);
  return bits;
}

type Poller = { codes: number[]; rate: number; spb: number; repeatHz: number; gapMs: number } | { error: string };

// The table for a telegram at a baud. A table holds at most maxPoints, so the idle gap after the
// telegram (the poll interval) is what fits at 8 samples per bit, down to POLLER_MIN_SPB; gapMs is the
// wish and the result says what it got. invert: a line that idles low.
export function pollerTable(bytes: number[], baud: number, frame: LineFrame, maxPoints: number, maxRate: number, gapMs = 20, invert = false): Poller {
  if (!bytes.length) return { error: 'no telegram bytes' };
  const body = uartBits(bytes, frame).length, wish = Math.round((gapMs / 1000) * baud);
  for (let spb = 8; spb >= POLLER_MIN_SPB; spb--) {
    const room = Math.floor(maxPoints / spb) - body;
    if (room < 2) continue;
    const rate = baud * spb;
    if (rate > maxRate) return { error: `${baud} baud at ${spb} samples per bit needs ${rate} S/s, above the generator's ${maxRate}` };
    const gap = Math.min(wish, room), bits = uartBits(bytes, frame, Math.max(2, gap));
    const codes = bits.flatMap((b) => Array<number>(spb).fill(b ^ (invert ? 1 : 0) ? 4095 : 0));
    return { codes, rate, spb, repeatHz: rate / codes.length, gapMs: (bits.length - body) / baud * 1000 };
  }
  return { error: `${body} bits need more than the ${maxPoints} points of the table at ${POLLER_MIN_SPB} samples per bit: shorten the telegram or use a lower baud rate` };
}
