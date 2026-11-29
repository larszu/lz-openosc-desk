// Pelco-D (PTZ domes; RS-485, 2400 baud 8N1 by default). Source: Pelco "D Protocol" manual.
// Seven bytes: sync 0xFF, address, command 1, command 2, data 1, data 2, checksum = low byte of the
// sum of bytes 2..6 (the sync byte is left out).
import type { SerialByte } from '../decode/bytes';
import { byteTime, hx, resync, sum8, telegrams, toPackets, whyBad, type Draft } from './frame';
import { GOTO_SPECIAL } from './pelcop';
import type { Packet } from './types';

export const PELCOD_LINE = { baud: 2400, frame: '8N1' } as const;

export const CMD2_BITS: [number, string][] = [
  [0x02, 'Right'], [0x04, 'Left'], [0x08, 'Up'], [0x10, 'Down'], [0x20, 'Zoom Tele'], [0x40, 'Zoom Wide'], [0x80, 'Focus Far'],
];
export const CMD1_BITS: [number, string][] = [[0x01, 'Focus Near'], [0x02, 'Iris Open'], [0x04, 'Iris Close']];

// Command 2 with bit 0 set: an extended command, its argument in data 2 (data 1 for some). From
// the Pelco D manual's extended command table; codes not listed show as their number.
export const PELCOD_EXTENDED: Record<number, string> = {
  0x03: 'Set Preset', 0x05: 'Clear Preset', 0x07: 'Go To Preset', 0x09: 'Set Aux', 0x0B: 'Clear Aux',
  0x0F: 'Remote Reset', 0x11: 'Set Zone Start', 0x13: 'Set Zone End', 0x15: 'Write Character', 0x17: 'Clear Screen',
  0x19: 'Alarm Acknowledge', 0x1B: 'Zone Scan On', 0x1D: 'Zone Scan Off', 0x1F: 'Set Pattern Start',
  0x21: 'Set Pattern Stop', 0x23: 'Run Pattern', 0x25: 'Set Zoom Speed', 0x27: 'Set Focus Speed',
  0x29: 'Reset Camera', 0x2B: 'Auto Focus', 0x2D: 'Auto Iris', 0x2F: 'AGC', 0x31: 'Backlight Compensation',
  0x33: 'Auto White Balance',
};
const ARG: Record<number, string> = { 0x03: 'preset', 0x05: 'preset', 0x07: 'preset', 0x09: 'aux', 0x0B: 'aux', 0x23: 'pattern' };

export const PELCOD_TURBO = 0xFF;
const speed = (s: number) => (s === PELCOD_TURBO ? 'turbo' : `0x${hx(s)}`);

function describe([, addr, c1, c2, d1, d2]: number[]): { name: string; detail: string } {
  const at = `address ${addr}`;
  // Go To Preset 0x21/0x22 are Flip and Go To Zero Pan in the D manual's extended table too.
  if (c2 === 0x07 && GOTO_SPECIAL[d2]) return { name: GOTO_SPECIAL[d2], detail: at };
  if (c2 & 0x01) {
    const name = PELCOD_EXTENDED[c2] ?? `Extended 0x${hx(c2)}`;
    return { name, detail: [at, ARG[c2] ? `${ARG[c2]} ${d2}` : `data 0x${hx(d1)} 0x${hx(d2)}`].join(' · ') };
  }
  if (!c1 && !c2 && !d1 && !d2) return { name: 'Stop', detail: at };
  // Sense (command 1 bit 7) says whether bits 4 and 3 switch auto scan and the camera on or off.
  const on = c1 & 0x80 ? 'On' : 'Off';
  const acts = [
    ...CMD2_BITS.filter(([b]) => c2 & b).map(([, s]) => s),
    ...CMD1_BITS.filter(([b]) => c1 & b).map(([, s]) => s),
    ...(c1 & 0x08 ? [`Camera ${on}`] : []), ...(c1 & 0x10 ? [`Auto Scan ${on}`] : []),
  ];
  const parts = [at];
  if (c2 & 0x06) parts.push(`pan speed ${speed(d1)}`);
  if (c2 & 0x18) parts.push(`tilt speed ${speed(d2)}`);
  return { name: acts.join(' + ') || 'Stop', detail: parts.join(' · ') };
}

function draftsOf(tel: SerialByte[]): Draft[] {
  const v = tel.map((b) => b.value);
  const size = (i: number) => (v[i] === 0xFF ? 7 : null);
  return resync(v.length, size, (i) => sum8(v.slice(i + 1, i + 6)) === v[i + 6]).map(({ from, to, ok }): Draft => {
    if (ok) return { from, to, kind: 'command', check: 'ok', ...describe(v.slice(from, to)) };
    const named = size(from) !== null && to - from >= 7;
    return { from, to, kind: named ? 'command' : 'unknown', check: 'bad', err: whyBad(to - from, size(from)), ...(named ? describe(v.slice(from, from + 7)) : { name: 'Unknown', detail: '' }) };
  });
}

export function parsePelcoD(bytes: SerialByte[], baud: number = PELCOD_LINE.baud): Packet[] {
  return telegrams(bytes, byteTime(baud, PELCOD_LINE.frame)).flatMap((tel) => toPackets('pelcod', tel, draftsOf(tel)));
}
