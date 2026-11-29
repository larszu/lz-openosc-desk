// Pelco-P (PTZ domes and heads; RS-485, 4800 baud 8N1 recommended, 2400 and 9600 also in use).
// Source: Pelco "P" Protocol manual (Intercept Dome), "Message format", "Pan and tilt commands" and
// "Extended command set" tables. Eight bytes: STX 0xA0, address, data 1..4, ETX 0xAF, checksum =
// XOR of bytes 1..7 (STX through ETX). The address is zero indexed: 0x00 is receiver 1.
import type { SerialByte } from '../decode/bytes';
import { byLine, byteTime, hx, resync, telegrams, toPackets, whyBad, type Draft } from './frame';
import { parsePelcoD } from './pelcod';
import type { Packet } from './types';

export const PELCOP_LINE = { baud: 4800, frame: '8N1' } as const;

const STX = 0xA0;
const ETX = 0xAF;
const SIZE = 8;

const DATA2_BITS: [number, string][] = [
  [0x02, 'Pan Right'], [0x04, 'Pan Left'], [0x08, 'Tilt Up'], [0x10, 'Tilt Down'], [0x20, 'Zoom Tele'], [0x40, 'Zoom Wide'],
];
// The manual names bit 4 "Camera on/off" and bit 6 "Camera On" without saying how they combine,
// so both are shown by their own name rather than guessed into one state.
const DATA1_BITS: [number, string][] = [
  [0x01, 'Focus Far'], [0x02, 'Focus Near'], [0x04, 'Iris Open'], [0x08, 'Iris Close'],
  [0x10, 'Camera On/Off'], [0x20, 'Auto Scan On'], [0x40, 'Camera On'],
];

// Data 2 with bit 0 set: an extended command, its argument in data 4 (write char: column in data 3).
// Only the codes in the manual's table; others show as their number. Unlike Pelco-D, 0x09 and 0x0B
// are auto scan here, not aux.
const EXTENDED: Record<number, string> = {
  0x03: 'Set Preset', 0x05: 'Clear Preset', 0x07: 'Go To Preset', 0x09: 'Auto Scan', 0x0B: 'Stop Auto Scan',
  0x0F: 'Remote Reset', 0x11: 'Zone Start', 0x13: 'Zone End', 0x15: 'Write Char', 0x17: 'Clear Screen',
  0x19: 'Alarm Ack', 0x1B: 'Zone Scan On', 0x1D: 'Zone Scan Off', 0x1F: 'Pattern Start', 0x21: 'Pattern Stop',
  0x23: 'Run Pattern', 0x25: 'Zoom Lens Speed', 0x27: 'Focus Lens Speed',
};
const ARG: Record<number, string> = {
  0x03: 'preset', 0x05: 'preset', 0x07: 'preset', 0x11: 'zone', 0x13: 'zone', 0x19: 'alarm', 0x25: 'speed', 0x27: 'speed',
};
// Go To Preset with these numbers is a fixed function, per the manual's extended table.
const GOTO_SPECIAL: Record<number, string> = { 0x21: 'Flip', 0x22: 'Zero Pan Position' };

const speed = (s: number) => (s === 0x40 ? 'turbo' : `0x${hx(s)}`);

const xor8 = (v: number[]) => v.reduce((a, b) => a ^ b, 0);

function extended(d2: number, d3: number, d4: number): { name: string; arg: string } {
  if (d2 === 0x07 && GOTO_SPECIAL[d4]) return { name: GOTO_SPECIAL[d4], arg: '' };
  if (d2 === 0x15) return { name: EXTENDED[d2], arg: `column ${d3} · char 0x${hx(d4)}` };
  const name = EXTENDED[d2] ?? `Extended 0x${hx(d2)}`;
  if (ARG[d2]) return { name, arg: `${ARG[d2]} ${d4}` };
  return { name, arg: EXTENDED[d2] && !d3 && !d4 ? '' : `data 0x${hx(d3)} 0x${hx(d4)}` };
}

function describe([, addr, d1, d2, d3, d4]: number[]): { name: string; detail: string } {
  // Camera N as the dome's DIP switch shows it; the raw value as it is on the wire.
  const at = `camera ${addr + 1} (address ${addr})`;
  if (d2 & 0x01) {
    const { name, arg } = extended(d2, d3, d4);
    return { name, detail: [at, arg].filter(Boolean).join(' · ') };
  }
  const acts = [...DATA2_BITS.filter(([b]) => d2 & b), ...DATA1_BITS.filter(([b]) => d1 & b)].map(([, s]) => s);
  const parts = [at];
  if (d2 & 0x06) parts.push(`pan speed ${speed(d3)}`);
  if (d2 & 0x18) parts.push(`tilt speed 0x${hx(d4)}`);
  return { name: acts.join(' + ') || 'Stop', detail: parts.join(' · ') };
}

// The frames of one telegram, as resync() cuts them: a frame starts at 0xA0 and holds when its byte
// 6 is the ETX and the XOR matches.
function frames(v: number[]) {
  const size = (i: number) => (v[i] === STX ? SIZE : null);
  const valid = (i: number) => v[i + 6] === ETX && xor8(v.slice(i, i + 7)) === v[i + 7];
  return { size, cuts: resync(v.length, size, valid) };
}

function draftsOf(tel: SerialByte[]): Draft[] {
  const v = tel.map((b) => b.value);
  const { size, cuts } = frames(v);
  return cuts.map(({ from, to, ok }): Draft => {
    if (ok) return { from, to, kind: 'command', check: 'ok', ...describe(v.slice(from, to)) };
    const named = size(from) !== null && to - from >= SIZE;
    const noEtx = named && v[from + 6] !== ETX;
    return {
      from, to, kind: named ? 'command' : 'unknown', check: 'bad', err: noEtx ? 'no ETX' : whyBad(to - from, size(from)),
      ...(named ? describe(v.slice(from, from + SIZE)) : { name: 'Unknown', detail: '' }),
    };
  });
}

export function parsePelcoP(bytes: SerialByte[], baud: number = PELCOP_LINE.baud): Packet[] {
  return telegrams(bytes, byteTime(baud, PELCOP_LINE.frame)).flatMap((tel) => toPackets('pelcop', tel, draftsOf(tel)));
}

// Pelco-D and Pelco-P domes share wiring and rates, so a capture read with the wrong one is a
// common mistake: not one valid Pelco-D frame, but at least two valid A0 … AF frames. A stray 0xFF
// alone proves nothing (a Pelco-P checksum or preset can be 0xFF), so the test is a whole frame.
export function pelcoPHint(bytes: SerialByte[], baud?: number): boolean {
  if (parsePelcoD(bytes, baud).some((p) => p.check === 'ok')) return false;
  const ok = byLine(bytes).reduce((n, l) => n + frames(l.map((b) => b.value)).cuts.filter((c) => c.ok).length, 0);
  return ok >= 2;
}
