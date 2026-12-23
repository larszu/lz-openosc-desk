// Sony 9-pin remote (RS-422, 38400 baud, 8 data bits, odd parity, 1 stop). Source: Sony "9-Pin
// Remote Protocol" (Protocol of Remote-1 (9-pin) Connector, as in the BVW-75 / DVW-500 manuals).
// A telegram is CMD1 (high nibble: command group, low nibble: count n of data bytes), CMD2, n data
// bytes and a checksum: the low byte of the sum of all bytes before it.
import type { SerialByte } from '../decode/bytes';
import { byteTime, hexOf, hx, resync, sum8, telegrams, toPackets, whyBad, type Draft } from './frame';
import { sonyDeviceName } from './sony9devices';
import type { Packet, PacketKind } from './types';

export const SONY9_LINE = { baud: 38400, frame: '8O1' } as const;

// Longest pause between two bytes of one command block: "The CONTROLLER shall not interrupt
// transmission of a byte in a COMMAND block for more than 10 msec"; a deck that sees a longer one
// voids the block and answers NAK (TIME OUT). Sony 9-967-242-01 (1989), section 4 "Communication
// Protocol", item (3), page 4. A deck waits this long for the rest of a telegram, so a shorter
// pause is not the end of one.
export const SONY9_BYTE_GAP_S = 10e-3;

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
  // 20.6A FREEZE OFF, 20.6B FREEZE ON, 41.35 COLOR FRAME SELECT, 61.0A TC GEN DATA SENSE: named so
  // the device table (sony9devices.ts) can say which decks NAK them (Sony 9-967-242-01, pp. 5-6).
  [key(2, 0x6A), 'Freeze Off'], [key(2, 0x6B), 'Freeze On'],
  [key(4, 0x04), 'Preset Timecode'], [key(4, 0x35), 'Color Frame Select'],
  [key(6, 0x0A), 'TC Gen Sense'], [key(6, 0x0C), 'Current Time Sense'], [key(6, 0x20), 'Status Sense'],
  // 74 00 / 74 04 / 74 06 as in the Sony table (Timer-1, LTC, VITC). An earlier note had 74 06 as
  // Timer-1; the protocol document lists it as VITC Time Data.
  [key(7, 0x00), 'Timer-1 Data'], [key(7, 0x04), 'LTC Time Data'], [key(7, 0x06), 'VITC Time Data'],
  [key(7, 0x20), 'Status Data'],
  // What an edit controller or automation sends and polls (#98): Sony 9-967-242-01, command table
  // pp. 5-7, each described on pp. 10-17.
  [key(2, 0x40), 'Preview'], [key(2, 0x41), 'Review'], [key(2, 0x42), 'Auto Edit'], // p. 10
  [key(2, 0x54), 'Anti-Clog Timer Disable'], [key(2, 0x55), 'Anti-Clog Timer Enable'], // p. 10
  [key(2, 0x60), 'Full EE Off'], [key(2, 0x61), 'Full EE On'], [key(2, 0x63), 'Select EE On'], // p. 10
  [key(2, 0x64), 'Edit Off'], [key(2, 0x65), 'Edit On'], // pp. 10-11
  [key(4, 0x00), 'Timer-1 Preset'], [key(4, 0x05), 'User Bits Preset'], [key(4, 0x08), 'Timer-1 Reset'], // pp. 11-12
  [key(4, 0x10), 'In Entry'], [key(4, 0x11), 'Out Entry'], [key(4, 0x14), 'In Preset'], [key(4, 0x15), 'Out Preset'], // p. 12
  [key(4, 0x18), 'In Shift +'], [key(4, 0x19), 'In Shift -'], [key(4, 0x1A), 'Out Shift +'], [key(4, 0x1B), 'Out Shift -'], // p. 12
  [key(4, 0x20), 'In Reset'], [key(4, 0x21), 'Out Reset'], [key(4, 0x24), 'In Recall'], [key(4, 0x25), 'Out Recall'], // p. 13
  [key(4, 0x30), 'Edit Preset'], [key(4, 0x31), 'Preroll Time Preset'], [key(4, 0x36), 'Timer Mode Select'], // p. 13
  [key(4, 0x37), 'Input Check'], [key(4, 0x40), 'Auto Mode Off'], [key(4, 0x41), 'Auto Mode On'], // p. 14
  [key(4, 0x48), 'Video Reference Disable Off'], [key(4, 0x49), 'Video Reference Disable On'], // p. 14
  [key(6, 0x10), 'In Data Sense'], [key(6, 0x11), 'Out Data Sense'], [key(6, 0x30), 'Edit Preset Sense'], // p. 17
  [key(6, 0x31), 'Preroll Time Sense'], [key(6, 0x36), 'Timer Mode Sense'], // p. 17
  [key(7, 0x08), 'TC Gen Data'], [key(7, 0x09), 'TC Gen User Bits'], // pp. 14-15
  [key(7, 0x05), 'LTC User Bits'], [key(7, 0x0D), 'Request Time Data Missing'], [key(7, 0x14), 'LTC Interpolated Time Data'], // p. 16
  [key(7, 0x10), 'In Data'], [key(7, 0x11), 'Out Data'], [key(7, 0x30), 'Edit Preset Data'], // p. 17
  [key(7, 0x31), 'Preroll Time Data'], [key(7, 0x36), 'Timer Mode Status'], // pp. 17-18
  // Later decks (Betacam SP, digital), not in the 1989 edition: "Sony 9-Pin Remote Protocol" summary, updated
  // 6/16/96, command table and command formats (belle-nuit.com/archives/9pin.html).
  [key(2, 0x34), 'Sync Play'], [key(2, 0x38), 'Prog Speed Play +'], [key(2, 0x39), 'Prog Speed Play -'], [key(2, 0x43), 'Outpoint Preview'],
  [key(4, 0x12), 'Audio In Entry'], [key(4, 0x13), 'Audio Out Entry'], [key(4, 0x16), 'Audio In Preset'], [key(4, 0x17), 'Audio Out Preset'],
  [key(4, 0x1C), 'Audio In Shift +'], [key(4, 0x1D), 'Audio In Shift -'], [key(4, 0x1E), 'Audio Out Shift +'], [key(4, 0x1F), 'Audio Out Shift -'],
  [key(4, 0x22), 'Audio In Reset'], [key(4, 0x23), 'Audio Out Reset'], [key(4, 0x26), 'Audio In Recall'], [key(4, 0x27), 'Audio Out Recall'],
  [key(4, 0x2D), 'Lost Lock Reset'], [key(4, 0x32), 'Tape/Auto Select'], [key(4, 0x33), 'Servo Ref Select'], [key(4, 0x34), 'Head Select'],
  [key(4, 0x3A), 'Edit Field Select'], [key(4, 0x3B), 'Freeze Mode Select'], [key(4, 0x3E), 'Record Inhibit'],
  [key(4, 0x43), 'Spot Erase On'], [key(4, 0x45), 'Audio Split On'], // 40 42 and 40 44: BY_CMD1 below
  [key(6, 0x12), 'Audio In Data Sense'], [key(6, 0x13), 'Audio Out Data Sense'], [key(6, 0x21), 'Extended Status Sense'],
  [key(6, 0x2B), 'Remaining Time Sense'], [key(6, 0x2E), 'Speed Sense'], [key(6, 0x3E), 'Record Inhibit Sense'],
  [key(7, 0x01), 'Timer-2 Data'], [key(7, 0x07), 'VITC User Bits'], [key(7, 0x12), 'Audio In Data'], [key(7, 0x13), 'Audio Out Data'],
  [key(7, 0x15), 'Hold LTC User Bits'], [key(7, 0x16), 'Hold VITC Time Data'], [key(7, 0x17), 'Hold VITC User Bits'],
  [key(7, 0x21), 'Extended Status Data'], [key(7, 0x2B), 'Remaining Time Data'], [key(7, 0x2E), 'Speed Data'], [key(7, 0x3E), 'Record Inhibit Status'],
  // Disk recorders: Blackmagic "HyperDeck Disk Recorders" manual (March 2020), "Supported RS-422 Commands", pp. 31-34,
  // with its groups "Advanced Media Protocol" and "Blackmagic Extensions"; 87 04, 85 05 and 80 06 from the
  // manual of February 2026, p. 63.
  [key(2, 0x5C), 'DMC Set Fwd'], [key(2, 0x5D), 'DMC Set Rev'], [key(2, 0x29), 'Clear Playlist'],
  [key(8, 0x03), 'BMD Seek Relative Clip'], [key(8, 0x04), 'BMD Scrub Timeline Delta'], [key(8, 0x05), 'BMD Play'], [key(8, 0x06), 'BMD Clip'],
  [key(10, 0x01), 'Auto Skip'], [key(10, 0x15), 'List Next ID'],
]);

// The commands whose data count does tell them apart, by whole CMD1: the 1996 summary and the HyperDeck manual give
// 4x 42, 4x 44 and 4x 16 two meanings. 08 02 is the seek of the 2020 manual, 82 02 that of 2026.
const BY_CMD1 = new Map<number, string>([
  [0x4042, 'Spot Erase Off'], [0x4044, 'Audio Split Off'], [0x4142, 'Set Playback Loop'], [0x4144, 'Set Stop Mode'],
  [0x4F16, 'Append Preset'], [0x0802, 'BMD Seek To Timeline Position'], [0x8202, 'BMD Seek To Timeline Position'],
]);

// Commands whose first 4 data bytes are a time: BCD frames, seconds, minutes, hours. The top bits of the
// frames (drop-frame, colour-frame), seconds (field) and hours bytes are flags, not digits. The 78 xx
// forms carry the user bits in DATA-5..8 (pp. 15-16). More than 8 is no time: 4F 16 Append Preset has a clip name.
const TIME = new Set([
  key(2, 0x31), key(4, 0x00), key(4, 0x04), key(4, 0x14), key(4, 0x15), key(4, 0x16), key(4, 0x17), key(4, 0x31),
  ...[0x00, 0x01, 0x04, 0x06, 0x08, 0x10, 0x11, 0x12, 0x13, 0x14, 0x16, 0x31].map((c) => key(7, c)),
]);
const USER_BITS = new Set([key(4, 0x05), key(7, 0x05), key(7, 0x07), key(7, 0x09), key(7, 0x15), key(7, 0x17)]);

// 2X.11/12/13 forward, 2X.21/22/23 reverse: DATA-1 is the speed N, DATA-2 an optional fine part N'.
// Sony 9-967-242-01, p. 9: speed = 10^(N/32 - 2), and with N' a straight line to the next step,
// + N'/256 (10^((N+1)/32 - 2) - 10^(N/32 - 2)). N = 0 is still, 32 is 0.1x, 64 is play speed.
const SPEED = new Set([0x11, 0x12, 0x13, 0x21, 0x22, 0x23].map((c) => key(2, c)));
export function sonySpeed(n: number, fine = 0): number {
  if (!n && !fine) return 0;
  const step = (x: number) => 10 ** (x / 32 - 2);
  return step(n) + (fine / 256) * (step(n + 1) - step(n));
}
function speedOf(cmd2: number, [n, fine]: number[]): string {
  const x = sonySpeed(n, fine), raw = `speed ${n}${fine === undefined ? '' : ` + ${fine}/256`}`;
  return x ? `${cmd2 < 0x20 ? 'forward' : 'reverse'} ${x.toPrecision(3)}x play speed (${raw})` : `still (${raw})`;
}

// One-byte settings with named values: 41.35 and 41.36 p. 13, 41.37 p. 14, 71.36 p. 17; 41.32, 41.33 and 41.3A in the
// 1996 summary. That summary numbers 41.35 and 41.36 differently from the 1989 edition, and a capture doesn't tell which
// one the deck follows: both readings are shown. 41.42 and 41.44: HyperDeck manual p. 33.
const VALUES = new Map<number, Record<number, string>>([
  [key(4, 0x32), { 0x00: 'auto (tape/EE)', 0x01: 'tape', 0xFF: 'device setting' }],
  [key(4, 0x33), { 0x00: 'auto', 0x01: 'external', 0x02: 'input', 0xFF: 'device setting' }],
  [key(4, 0x35), { 0x00: '2 field', 0x01: '4 field (later decks: 2 field)', 0x02: '4 field', 0x03: '8 field', 0xFF: 'device setting' }],
  [key(4, 0x36), { 0x00: 'time code', 0x01: 'time code (later decks: Timer-1)', 0x02: 'Timer-1 (later decks: Timer-2)', 0xFF: 'device setting' }],
  [key(4, 0x37), { 0x00: 'off', 0x01: 'video and audio in EE' }],
  [key(4, 0x3A), { 0x00: 'field 1 or 2', 0x01: 'field 1', 0x02: 'field 2', 0xFF: 'device setting' }],
  [key(4, 0x42), { 0x00: 'loop off, single clip', 0x01: 'loop on, single clip', 0x02: 'loop off, timeline', 0x03: 'loop on, timeline' }],
  [key(4, 0x44), { 0x00: 'off', 0x01: 'freeze on last frame', 0x02: 'freeze on next clip', 0x03: 'show black' }],
  [key(7, 0x36), { 0x00: 'time code', 0x01: 'Timer-1' }],
]);
// A1.01 and 81.03: DATA-1 is the signed number of clips to skip (HyperDeck manual pp. 33-34).
const CLIP_SKIP = new Set([key(10, 0x01), key(8, 0x03)]);

export const NAK_BITS: [number, string][] = [
  [0x01, 'unknown command'], [0x04, 'checksum error'], [0x10, 'parity error'],
  [0x20, 'overrun'], [0x40, 'framing error'], [0x80, 'time-out'],
];

// 7x 20 Status Data: status byte, bit, name. Source: Sony "Protocol of Remote-1 (9 Pin) Connector",
// 1st edition, 9-967-242-01 (1989), table "7X.20: STATUS DATA" and the DATA No.0..8 bit notes
// (pp. 19-24). Only bits that document names are here; any other set bit shows as "byte N bit B".
// The open Sony9PinRemote library agrees on every position it shares with this table. Later decks
// add bits it lists (e.g. byte 0 bit 4 servo ref missing, byte 3 bit 6 freeze, byte 2 bit 6 TSO)
// that this document does not: those stay raw until a Sony table confirms them.
// Byte 2 bit 2 is the tape direction (0 FWD, 1 REV), so it is named for its set state.
const STATUS_BITS: [number, number, string][] = [
  [0, 5, 'CASSETTE OUT'], [0, 3, 'TAPE TROUBLE'], [0, 2, 'HARD ERROR'], [0, 0, 'LOCAL'],
  [1, 7, 'STANDBY ON'], [1, 5, 'STOP'], [1, 4, 'EJECT'], [1, 3, 'REW'], [1, 2, 'F.FWD'], [1, 1, 'REC'], [1, 0, 'PLAY'],
  [2, 7, 'SERVO LOCK'], [2, 5, 'SHUTTLE'], [2, 4, 'JOG'], [2, 3, 'VAR'], [2, 2, 'DIRECTION REV'], [2, 1, 'STILL'], [2, 0, 'CUE UP COMPLETE'],
  [3, 7, 'AUTO MODE'], [3, 1, 'OUT'], [3, 0, 'IN'],
  [4, 7, 'SELECT EE ON'], [4, 6, 'FULL EE ON'], [4, 5, 'FREEZE ON'], [4, 4, 'EDIT'], [4, 3, 'REVIEW'],
  [4, 2, 'AUTO EDIT'], [4, 1, 'PREVIEW'], [4, 0, 'PREROLL OR CUE UP'],
  [5, 6, 'INSERT'], [5, 5, 'ASSEMBLE'], [5, 4, 'VIDEO'], [5, 1, 'AUDIO CH-2'], [5, 0, 'AUDIO CH-1'],
  [7, 0, 'IN-OUT STATUS'],
  [8, 4, 'END OF TAPE'], [8, 3, 'COLOR FRAME LOCK'], [8, 0, 'REC INHIBIT'],
];
const STATUS_NAME = new Map(STATUS_BITS.map(([n, b, name]) => [n * 8 + b, name]));
const BITS = [7, 6, 5, 4, 3, 2, 1, 0];

// 41.30 EDIT PRESET (p. 13) and 71.30 EDIT PRESET DATA (p. 17): DATA-1 has the bits of status byte 5.
const EDIT_PRESET = new Set([key(4, 0x30), key(7, 0x30)]);
// Digital decks send a DATA-2 with DA1..DA4 in bits 0..3 (1996 summary, 4X 30).
const editPreset = ([first, digital = 0]: number[]) => [
  ...BITS.filter((b) => first >> b & 1).map((b) => STATUS_NAME.get(5 * 8 + b) ?? `bit ${b}`),
  ...BITS.filter((b) => digital >> b & 1).map((b) => (b < 4 ? `DA${b + 1}` : `DATA-2 bit ${b}`)),
].join(' · ') || 'nothing selected';

// Status bytes 0..3 carry the transport state, so their unnamed set bits are worth a glance in the
// short line; later bytes only add their named flags there. Every bit is in info.
const DETAIL_RAW_BYTES = 4;

// What the last valid 61 20 Status Sense asked for. One link is one controller/deck pair, so one
// slot is enough; it is used by the next 7x 20 reply only.
type Sense = { start: number; count: number };

function statusData(data: number[], sense: Sense | null): { detail: string; info: string } {
  const start = sense?.start ?? 0, end = start + data.length - 1;
  const notes = [
    ...(sense ? [] : ['start assumed 0']),
    ...(sense && sense.count !== data.length ? [`asked ${sense.count}, got ${data.length}`] : []),
  ];
  if (!data.length) return { detail: ['no status bytes', ...notes].join(' · '), info: 'no status bytes' };
  const flags: string[] = [], bytes: string[] = [];
  data.forEach((v, i) => {
    const n = start + i;
    const label = (b: number) => STATUS_NAME.get(n * 8 + b) ?? `byte ${n} bit ${b}`;
    for (const b of BITS) {
      if (v >> b & 1 && (n < DETAIL_RAW_BYTES || STATUS_NAME.has(n * 8 + b))) flags.push(label(b));
    }
    const named = BITS.filter((b) => STATUS_NAME.has(n * 8 + b)).map((b) => `${label(b)}=${v >> b & 1}`);
    const raw = BITS.filter((b) => !STATUS_NAME.has(n * 8 + b) && v >> b & 1).map((b) => `${label(b)}=1`);
    bytes.push(`byte ${n}: ${[...named, ...raw].join(' ') || 'no named bits'}`);
  });
  const none = data.some((v) => v) ? 'no named flags set' : 'no flags set';
  const head = flags.length ? flags.join(' · ') : `${none} (bytes ${start}..${end})`;
  return { detail: [head, ...notes].join(' · '), info: `${bytes.join('; ')}; raw ${hexOf(data)}` };
}

const bcd = (b: number) => (b >> 4) * 10 + (b & 0x0F);
const two = (n: number) => String(n).padStart(2, '0');

// One time value as the deck sent it: DATA-1 frames, DATA-2 seconds, DATA-3 minutes, DATA-4 hours,
// BCD (Sony 9-967-242-01 (1989), 74.04 LTC TIME DATA and the other time data replies). The flag
// bits follow the LTC bit assignment the time is taken from (SMPTE 12M, as in analysis/ltc.ts):
// frames bit 6 drop-frame, bit 7 colour-frame; seconds bit 7 field mark; hours bits 6/7 binary group
// flags. Not certain: these flag positions were not read off the Sony page nor seen from a deck, so
// beyond df/cf/field they are only masked off. badBcd: a digit over 9 after masking.
export type SonyTime = { h: number; m: number; s: number; f: number; df: boolean; cf: boolean; field: boolean; badBcd: boolean };
export function sonyTimeOf([ff, ss, mm, hh]: number[]): SonyTime {
  const digits = [ff & 0x3F, ss & 0x7F, mm & 0x7F, hh & 0x3F];
  return {
    h: bcd(digits[3]), m: bcd(digits[2]), s: bcd(digits[1]), f: bcd(digits[0]),
    df: !!(ff & 0x40), cf: !!(ff & 0x80), field: !!(ss & 0x80),
    badBcd: digits.some((d) => (d & 0x0F) > 9 || d >> 4 > 9),
  };
}
const sonyTime = (data: number[]) => {
  const t = sonyTimeOf(data);
  return [t.h, t.m, t.s, t.f].map(two).join(':') + (t.df ? ' DF' : '') + (t.cf ? ' CF' : '');
};

// 74 00 / 74 04 / 74 06: a deck reply that carries a time (Timer-1, LTC, VITC). Read from the raw
// bytes so a checker needs no second parse.
const TIME_REPLY = new Set([0x00, 0x04, 0x06]);
export const isTimeReply = (p: Packet) =>
  p.proto === 'sony9' && p.check === 'ok' && p.bytes[0] >> 4 === 7 && (p.bytes[0] & 0x0F) >= 4 && TIME_REPLY.has(p.bytes[1]);

function kindOf(group: number, cmd2: number): PacketKind {
  if (group === 1) return cmd2 === 0x01 ? 'ack' : cmd2 === 0x12 ? 'nak' : 'reply';
  return group === 7 ? 'reply' : 'command';
}

function nakDetail(v: number): string {
  const bits = NAK_BITS.filter(([b]) => v & b).map(([, s]) => s);
  const rest = v & ~NAK_BITS.reduce((a, [b]) => a | b, 0);
  return [...bits, ...(rest ? [`bits 0x${hx(rest)}`] : [])].join(', ') || 'no error bits';
}

const settingOf = (k: number, v: number) => (CLIP_SKIP.has(k) ? `${v > 0x7F ? v - 0x100 : v} clips` : VALUES.get(k)?.[v]);

function detailOf(cmd1: number, cmd2: number, data: number[]): string {
  const k = key(cmd1 >> 4, cmd2);
  if (TIME.has(k) && data.length >= 4 && data.length <= 8) return sonyTime(data) + (data.length === 8 ? ` · user bits ${hexOf(data.slice(4))}` : '');
  if (USER_BITS.has(k) && data.length) return `user bits ${hexOf(data)}`;
  if (SPEED.has(k) && data.length) return speedOf(cmd2, data);
  if (EDIT_PRESET.has(k) && data.length) return editPreset(data);
  if (k === key(1, 0x12) && data.length) return nakDetail(data[0]);
  const value = data.length === 1 && settingOf(k, data[0]);
  if (value) return value;
  if (k === key(6, 0x20) && data.length) {
    const start = data[0] >> 4, n = data[0] & 0x0F;
    return n ? `status bytes ${start}..${start + n - 1}` : `status from byte ${start}, none asked`;
  }
  // The deck's name from its ID. A reply short of the two ID bytes keeps check 'ok' here, like a
  // Status Data count that differs from its sense: paired with its request, the reply check marks
  // the wrong length; this detail says it either way.
  if (k === key(1, 0x11)) return sonyDeviceName(data).text + (data.length < 2 ? ` (${data.length} of 2 bytes)` : '');
  return data.length ? `data ${hexOf(data)}` : '';
}

const nameOf = (cmd1: number, cmd2: number) =>
  BY_CMD1.get((cmd1 << 8) | cmd2) ?? NAMES.get(key(cmd1 >> 4, cmd2)) ?? `Group ${cmd1 >> 4} cmd 0x${hx(cmd2)}`;

function draftsOf(tel: SerialByte[], sense: { last: Sense | null }): Draft[] {
  const v = tel.map((b) => b.value);
  const size = (i: number) => 3 + (v[i] & 0x0F);
  return resync(v.length, size, (i, n) => sum8(v.slice(i, i + n - 1)) === v[i + n - 1]).map(({ from, to, ok }) => {
    const group = v[from] >> 4, cmd2 = v[from + 1];
    if (cmd2 === undefined) return { from, to, kind: 'unknown', name: 'Unknown', detail: '', check: 'bad', err: whyBad(1, 3) };
    const base = { from, to, kind: kindOf(group, cmd2), name: nameOf(v[from], cmd2) };
    if (!ok) return { ...base, detail: '', check: 'bad', err: whyBad(to - from, size(from)) };
    const data = v.slice(from + 2, to - 1), k = key(group, cmd2);
    if (k === key(6, 0x20) && data.length) sense.last = { start: data[0] >> 4, count: data[0] & 0x0F };
    if (k === key(7, 0x20)) {
      const s = statusData(data, sense.last);
      sense.last = null;
      return { ...base, ...s, check: 'ok' };
    }
    return { ...base, detail: detailOf(v[from], cmd2, data), check: 'ok' };
  });
}

// True when the telegram's last frame, walked by the CMD1 data counts, asks for more bytes than are
// left: the sender paused inside a command block.
function torn(tel: SerialByte[]): boolean {
  let i = 0;
  while (i < tel.length) i += 3 + (tel[i].value & 0x0F);
  return i > tel.length;
}

// The shared gap rule cuts a line after 1 ms of idle, but a deck waits SONY9_BYTE_GAP_S for the
// next byte. A torn telegram and the next one on its line are one block when the pause between them
// is within that limit; a longer pause stays split, as the deck has timed out by then.
function joinTorn(tels: SerialByte[][], byteS: number): SerialByte[][] {
  const out: SerialByte[][] = [];
  const last = new Map<string, SerialByte[]>();
  for (const tel of tels) {
    const prev = last.get(tel[0].line);
    if (prev && torn(prev) && tel[0].t - prev[prev.length - 1].t - byteS <= SONY9_BYTE_GAP_S) {
      prev.push(...tel);
      continue;
    }
    const cur = [...tel];
    out.push(cur);
    last.set(cur[0].line, cur);
  }
  return out;
}

// Telegrams in time order across lines, so a Status Data reply reads the sense that came before it.
export function parseSony9(bytes: SerialByte[], baud: number = SONY9_LINE.baud): Packet[] {
  const sense = { last: null as Sense | null };
  const byteS = byteTime(baud, SONY9_LINE.frame);
  return joinTorn(telegrams(bytes, byteS), byteS).flatMap((tel) => toPackets('sony9', tel, draftsOf(tel, sense)));
}
