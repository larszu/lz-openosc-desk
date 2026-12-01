// MIDI 1.0 on its serial wire. Sources, cited below:
//   [M]   MIDI 1.0 Detailed Specification, MIDI Manufacturers Association (MMA), document version 4.2.
//   [MTC] MIDI Time Code, MMA RP-004 and RP-008 (the MTC part of [M]).
//   [MSC] MIDI Show Control 1.1, MMA RP-002 and RP-014.
// What they state is paraphrased with their tables; everything else is marked ASSUMPTION.
//
// [M]: "The MIDI interface operates at 31.25 (+/- 1%) Kbaud, asynchronous, with a start bit, 8 data
// bits (D0 to D7), and a stop bit." A status byte has bit 7 set, a data byte has it clear. Messages
// are cut by status bytes, never by idle time: a sender may pause anywhere, so this decoder ignores
// the gaps the other decoders cut telegrams at.
import type { SerialByte } from '../decode/bytes';
import { byLine, hexOf, hx, toPackets, type Draft } from './frame';
import type { Packet, PacketKind } from './types';

export const MIDI_LINE = { baud: 31250, frame: '8N1' } as const;

// ---------------------------------------------------------------- names

// [M] Channel Voice messages by the status high nibble: name and number of data bytes.
const VOICE: Record<number, { name: string; n: 1 | 2 }> = {
  0x8: { name: 'Note Off', n: 2 }, 0x9: { name: 'Note On', n: 2 }, 0xA: { name: 'Poly Pressure', n: 2 },
  0xB: { name: 'Control Change', n: 2 }, 0xC: { name: 'Program Change', n: 1 }, 0xD: { name: 'Channel Pressure', n: 1 },
  0xE: { name: 'Pitch Bend', n: 2 },
};

// [M] System Common: F1 MTC quarter frame, F2 Song Position Pointer, F3 Song Select, F6 Tune
// Request; F4 and F5 are undefined. F0/F7 (System Exclusive) are handled apart.
const COMMON: Record<number, { name: string; n: number }> = {
  0xF1: { name: 'MTC Quarter Frame', n: 1 }, 0xF2: { name: 'Song Position', n: 2 }, 0xF3: { name: 'Song Select', n: 1 },
  0xF6: { name: 'Tune Request', n: 0 },
};

// [M] System Real Time: one byte each, allowed anywhere, even between the bytes of another
// message. F9 and FD are undefined.
export const REALTIME: Record<number, string> = {
  0xF8: 'Timing Clock', 0xFA: 'Start', 0xFB: 'Continue', 0xFC: 'Stop', 0xFE: 'Active Sensing', 0xFF: 'System Reset',
};
export const CLOCK = 0xF8;
export const isRealtime = (b: number) => b >= 0xF8;

// [M] controller numbers with a defined meaning that this decoder names; 0-31 MSB and 32-63 LSB
// share the controller (bank select 0/32). 120-127 are the Channel Mode messages.
const CC: Record<number, string> = {
  0: 'Bank Select MSB', 32: 'Bank Select LSB', 1: 'Modulation', 7: 'Volume', 10: 'Pan', 11: 'Expression', 64: 'Sustain',
  120: 'All Sound Off', 121: 'Reset All Controllers', 122: 'Local Control', 123: 'All Notes Off',
  124: 'Omni Off', 125: 'Omni On', 126: 'Mono On', 127: 'Poly On',
};
export const ccName = (n: number) => CC[n] ?? `CC ${n}`;

// [M]: middle C is note 60. ASSUMPTION: the octave numbering (60 = C4) is the common convention;
// [M] numbers notes, it does not name them.
const PITCH = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = (n: number) => `${PITCH[n % 12]}${Math.floor(n / 12) - 1}`;

// [M] Pitch Bend: LSB first, then MSB, 14 bits, centre 2000h.
export const pitchBend = (lsb: number, msb: number) => ((msb << 7) | lsb) - 8192;

// [MTC] the rate in bits 5-6 of the hours byte (full frame) or bits 1-2 of piece 7 (quarter frame).
export const MTC_RATES = ['24', '25', '29.97 DF', '30'] as const;
export type MtcRate = (typeof MTC_RATES)[number];

// [MSC] command_format: what kind of device a message is for.
const MSC_FORMAT: Record<number, string> = {
  0x01: 'Lighting', 0x02: 'Moving Lights', 0x03: 'Color Changers', 0x04: 'Strobes', 0x05: 'Lasers', 0x06: 'Chasers',
  0x10: 'Sound', 0x11: 'Music', 0x12: 'CD Players', 0x13: 'EPROM Playback', 0x14: 'Audio Tape Machines', 0x15: 'Intercoms',
  0x16: 'Amplifiers', 0x17: 'Audio Effects', 0x18: 'Equalizers',
  0x20: 'Machinery', 0x21: 'Rigging', 0x22: 'Flys', 0x23: 'Lifts', 0x24: 'Turntables', 0x25: 'Trusses', 0x26: 'Robots',
  0x27: 'Animation', 0x28: 'Floats', 0x29: 'Breakaways', 0x2A: 'Barges',
  0x30: 'Video', 0x31: 'Video Tape Machines', 0x32: 'Video Cassette Machines', 0x33: 'Video Disc Players', 0x34: 'Video Switchers',
  0x35: 'Video Effects', 0x36: 'Video Character Generators', 0x37: 'Video Still Stores', 0x38: 'Video Monitors',
  0x40: 'Projection', 0x41: 'Film Projectors', 0x42: 'Slide Projectors', 0x43: 'Video Projectors', 0x44: 'Dissolvers', 0x45: 'Shutter Controls',
  0x50: 'Process Control', 0x51: 'Hydraulic Oil', 0x52: 'H2O', 0x53: 'CO2', 0x54: 'Compressed Air', 0x55: 'Natural Gas',
  0x56: 'Fog', 0x57: 'Smoke', 0x58: 'Cracked Haze',
  0x60: 'Pyro', 0x61: 'Fireworks', 0x62: 'Explosions', 0x63: 'Flame', 0x64: 'Smoke Pots', 0x7F: 'All Types',
};

// [MSC] commands. The Q-field ones carry Q_number 00 Q_list 00 Q_path, each optional.
const MSC_CMD: Record<number, string> = {
  0x01: 'GO', 0x02: 'STOP', 0x03: 'RESUME', 0x04: 'TIMED_GO', 0x05: 'LOAD', 0x06: 'SET', 0x07: 'FIRE', 0x08: 'ALL_OFF',
  0x09: 'RESTORE', 0x0A: 'RESET', 0x0B: 'GO_OFF', 0x10: 'GO/JAM_CLOCK', 0x11: 'STANDBY_+', 0x12: 'STANDBY_-',
  0x13: 'SEQUENCE_+', 0x14: 'SEQUENCE_-', 0x15: 'START_CLOCK', 0x16: 'STOP_CLOCK', 0x17: 'ZERO_CLOCK', 0x18: 'SET_CLOCK',
  0x19: 'MTC_CHASE_ON', 0x1A: 'MTC_CHASE_OFF', 0x1B: 'OPEN_CUE_LIST', 0x1C: 'CLOSE_CUE_LIST', 0x1D: 'OPEN_CUE_PATH', 0x1E: 'CLOSE_CUE_PATH',
};
// [MSC] which cue fields each command carries after its fixed data. GO and its kin carry all three;
// STANDBY_+ through CLOSE_CUE_LIST only a Q_list; OPEN/CLOSE_CUE_PATH only a Q_path. Reading a
// Q_list as a Q_number would show "Q 5" for what the sender meant as list 5.
type CueField = 'number' | 'list' | 'path';
const Q_ALL: CueField[] = ['number', 'list', 'path'];
const MSC_CUE: Record<number, CueField[]> = {
  0x01: Q_ALL, 0x02: Q_ALL, 0x03: Q_ALL, 0x04: Q_ALL, 0x05: Q_ALL, 0x0B: Q_ALL, 0x10: Q_ALL,
  0x11: ['list'], 0x12: ['list'], 0x13: ['list'], 0x14: ['list'], 0x15: ['list'], 0x16: ['list'], 0x17: ['list'],
  0x18: ['list'], 0x19: ['list'], 0x1A: ['list'], 0x1B: ['list'], 0x1C: ['list'], 0x1D: ['path'], 0x1E: ['path'],
};
// [MSC] TIMED_GO and SET_CLOCK: a 5-byte time (hr mn sc fr ff) before the cue fields.
const TIMED_GO = 0x04, SET_CLOCK = 0x18;
const timeLead = (cmd: number) => (cmd === TIMED_GO || cmd === SET_CLOCK ? 5 : 0);

// ---------------------------------------------------------------- message contents

const chOf = (status: number) => (status & 0x0F) + 1;

// [M] 122 Local Control: 0 off, 127 on; 126 Mono On: the value is the number of channels (0 all).
const ccValue = (n: number, v: number) => (n === 122 ? (v ? 'on' : 'off') : n === 126 ? `${v || 'all'} channels` : String(v));

// What each Channel Voice message says after its channel, by status high nibble.
const VOICE_DETAIL: Record<number, (d: number[]) => string> = {
  0xA: (d) => `${noteName(d[0])} (${d[0]}) · pressure ${d[1]}`,
  0xB: (d) => `${ccName(d[0])} = ${ccValue(d[0], d[1])}`,
  0xC: (d) => `program ${d[0] + 1} (raw ${d[0]})`,
  0xD: (d) => `pressure ${d[0]}`,
  0xE: (d) => { const b = pitchBend(d[0], d[1]); return `${b > 0 ? '+' : ''}${b} (raw ${hx((d[1] << 7) | d[0], 4)}h)`; },
};

// One channel voice message, as the packet list shows it.
function voiceText(status: number, d: number[]): { name: string; detail: string } {
  const hi = status >> 4, ch = `ch ${chOf(status)}`;
  if (hi === 0x8 || hi === 0x9) {
    // [M]: a Note On with velocity 0 is a Note Off.
    const off = hi === 0x8 || d[1] === 0;
    return { name: off ? 'Note Off' : 'Note On', detail: `${ch} · ${noteName(d[0])} (${d[0]}) · velocity ${d[1]}${hi === 0x9 && off ? ' (Note On, velocity 0)' : ''}` };
  }
  const name = hi === 0xB ? (CC[d[0]] ? `CC ${d[0]} ${CC[d[0]]}` : `CC ${d[0]}`) : VOICE[hi].name;
  return { name, detail: `${ch} · ${VOICE_DETAIL[hi](d)}` };
}

// [MTC] quarter frame data 0nnn dddd: piece n, nibble d.
export const qfPiece = (d: number) => ({ piece: (d >> 4) & 7, nibble: d & 0x0F });
const QF_PIECE = ['frames low', 'frames high', 'seconds low', 'seconds high', 'minutes low', 'minutes high', 'hours low', 'hours high + rate'];

export type MtcTime = { h: number; m: number; s: number; f: number; rate: MtcRate };
const two = (n: number) => String(n).padStart(2, '0');
export const mtcText = (t: MtcTime) => `${two(t.h)}:${two(t.m)}:${two(t.s)}${t.rate === '29.97 DF' ? ';' : ':'}${two(t.f)}`;

// [MTC] full frame: F0 7F <dev> 01 01 hr mn sc fr F7, rate in bits 5-6 of hr.
export const isFullFrame = (v: number[]) => v.length === 10 && v[1] === 0x7F && v[3] === 0x01 && v[4] === 0x01 && v[9] === 0xF7;
export const fullFrameOf = (v: number[]): MtcTime => ({ h: v[5] & 0x1F, m: v[6], s: v[7], f: v[8], rate: MTC_RATES[(v[5] >> 5) & 3] });

// [MSC] the ASCII fields after the command, separated by 00: Q number, Q list, Q path.
export type MscCue = { number?: string; list?: string; path?: string };
function cueOf(d: number[], fields: CueField[]): MscCue {
  const parts = String.fromCharCode(...d).split('\0');
  return Object.fromEntries(fields.map((f, i) => [f, parts[i]]).filter(([, v]) => v));
}
const cueText = (q: MscCue) =>
  [q.number && `Q ${q.number}`, q.list && `list ${q.list}`, q.path && `path ${q.path}`].filter(Boolean).join(' · ');

// [MSC] the data before or instead of the Q fields: FIRE one macro number; SET a control number
// and a value, 14 bits each, LSB first; TIMED_GO and SET_CLOCK a time hr mn sc fr ff.
function mscExtra(cmd: number, d: number[]): string {
  if (cmd === 0x07 && d.length) return `macro ${d[0]}`;
  if (cmd === 0x06 && d.length >= 4) return `control ${d[0] | (d[1] << 7)} = ${d[2] | (d[3] << 7)}`;
  if (timeLead(cmd) && d.length >= 5) return `at ${two(d[0] & 0x1F)}:${two(d[1])}:${two(d[2])}:${two(d[3])}`;
  return '';
}
const mscCue = (cmd: number, d: number[]): MscCue => (MSC_CUE[cmd] ? cueOf(d.slice(timeLead(cmd)), MSC_CUE[cmd]) : {});

export type Msc = { device: number; format: string; command: string; cue: MscCue; text: string };
// [MSC] F0 7F <device_ID> 02 <command_format> <command> <data> F7. device_ID 7F is all-call.
export function mscOf(v: number[]): Msc | null {
  if (v.length < 7 || v[1] !== 0x7F || v[3] !== 0x02 || v.at(-1) !== 0xF7) return null;
  const device = v[2], fmt = v[4], cmd = v[5], d = v.slice(6, -1);
  const format = MSC_FORMAT[fmt] ?? `format ${hx(fmt)}h`, command = MSC_CMD[cmd] ?? `command ${hx(cmd)}h`;
  const cue = mscCue(cmd, d);
  const text = [command, cueText(cue), mscExtra(cmd, d)].filter(Boolean).join(' ');
  return { device, format, command, cue, text };
}

// [M] manufacturer ID: one byte, or 00 followed by two. 7D non-commercial, 7E universal
// non-real-time, 7F universal real-time.
function manufacturerOf(v: number[]): string {
  const id = v[1];
  if (id === undefined) return 'no ID';
  if (id === 0x7D) return 'non-commercial (7D)';
  if (id === 0x7E) return 'universal non-real-time (7E)';
  if (id === 0x7F) return 'universal real-time (7F)';
  return id === 0 && v.length >= 4 ? `manufacturer ${hexOf(v.slice(1, 4))}` : `manufacturer ${hx(id)}`;
}

function sysexText(v: number[]): { name: string; detail: string; kind: PacketKind } {
  if (isFullFrame(v)) {
    const t = fullFrameOf(v);
    return { name: 'MTC Full Frame', detail: `${mtcText(t)} @ ${t.rate} fps`, kind: 'data' };
  }
  const m = mscOf(v);
  if (m) return { name: `MSC ${m.command}`, detail: `${m.text} · ${m.format} · device ${m.device === 0x7F ? 'all-call' : m.device}`, kind: 'command' };
  return { name: 'SysEx', detail: `${manufacturerOf(v)} · ${v.length} bytes`, kind: 'data' };
}

// ---------------------------------------------------------------- parser

type Check = Pick<Draft, 'check' | 'err'>;
const OK: Check = { check: 'none' };
const bad = (err: string): Check => ({ check: 'bad', err });

// One message being assembled: its status, its bytes (real-time bytes taken out), how many data
// bytes it needs (Infinity: a SysEx, closed by F7), and whether it reused the running status, in
// which case the sender left the status byte out and bytes holds data only.
type Open = { status: number; bytes: SerialByte[]; need: number; running: boolean };
const dataOf = (o: Open) => o.bytes.slice(o.running ? 0 : 1).map((b) => b.value);

// Per-line parser state. qf: the piece of the last quarter frame, for the sequence check.
type LineParse = { out: Packet[]; running: number | null; open: Open | null; orphans: SerialByte[]; qf: number | null };

const emit = (s: LineParse, bytes: SerialByte[], d: Omit<Draft, 'from' | 'to'>) =>
  s.out.push(...toPackets('midi', bytes, [{ from: 0, to: bytes.length, ...d }]));

// [MTC]: pieces run 0-7 when the time runs forward and 7-0 when it runs backward; any other step
// is a lost or reordered quarter frame.
function qfCheck(s: LineParse, piece: number): Check {
  const prev = s.qf;
  s.qf = piece;
  if (prev === null || piece === (prev + 1) % 8 || piece === (prev + 7) % 8) return OK;
  return bad(`quarter frame piece ${piece} after piece ${prev}: out of sequence`);
}

function closeComplete(s: LineParse, o: Open) {
  const v = o.bytes.map((b) => b.value), st = o.status;
  if (st < 0xF0) {
    const t = voiceText(st, dataOf(o));
    emit(s, o.bytes, { kind: 'command', ...t, ...OK, ...(o.running ? { info: `running status ${hx(st)}h (left out by the sender); ${t.detail}` } : {}) });
  } else if (st === 0xF0) {
    const t = sysexText(v);
    // A full frame relocates the time: the next quarter frame may start a sequence anywhere.
    if (isFullFrame(v)) s.qf = null;
    emit(s, o.bytes, { kind: t.kind, name: t.name, detail: t.detail, ...OK });
  } else if (st === 0xF1) {
    const { piece, nibble } = qfPiece(v[1]);
    emit(s, o.bytes, { kind: 'data', name: 'MTC Quarter Frame', detail: `piece ${piece} (${QF_PIECE[piece]}) = ${hx(nibble, 1)}h`, ...qfCheck(s, piece) });
  } else if (st === 0xF2) {
    emit(s, o.bytes, { kind: 'data', name: 'Song Position', detail: `${v[1] | (v[2] << 7)} sixteenths`, ...OK });
  } else if (st === 0xF3) {
    emit(s, o.bytes, { kind: 'data', name: 'Song Select', detail: `song ${v[1]}`, ...OK });
  } else {
    emit(s, o.bytes, { kind: 'command', name: COMMON[st].name, detail: '', ...OK });
  }
}

// A message that never got all its bytes: cut by the next status byte, or by the record's end.
function closeIncomplete(s: LineParse, o: Open, why: 'status' | 'end') {
  const v = o.bytes.map((b) => b.value), st = o.status;
  if (st === 0xF0) {
    const err = why === 'end' ? 'SysEx not closed by F7 (record ends)' : 'SysEx not closed by F7 before the next status byte';
    emit(s, o.bytes, { kind: 'data', name: 'SysEx', detail: `${manufacturerOf(v)} · ${v.length} bytes, no F7`, ...bad(err) });
    return;
  }
  const name = st < 0xF0 ? VOICE[st >> 4].name : COMMON[st].name;
  const err = `incomplete: ${dataOf(o).length} of ${o.need} data bytes${why === 'end' ? ' (record ends)' : ''}`;
  emit(s, o.bytes, { kind: st < 0xF0 ? 'command' : 'data', name, detail: st < 0xF0 ? `ch ${chOf(st)}` : '', ...bad(err) });
}

function flushOrphans(s: LineParse) {
  if (!s.orphans.length) return;
  const n = s.orphans.length;
  emit(s, s.orphans, { kind: 'unknown', name: 'Data bytes', detail: hexOf(s.orphans.map((b) => b.value)), ...bad(`${n} data byte${n === 1 ? '' : 's'} with no running status`) });
  s.orphans = [];
}

// A status byte other than real time: it ends whatever was open. [M]: System Exclusive and System
// Common messages cancel the running status; Channel messages set it.
function onStatus(s: LineParse, b: SerialByte) {
  const v = b.value;
  flushOrphans(s);
  if (s.open) {
    // F7 ends a SysEx; anything else ends the open message early.
    if (v === 0xF7 && s.open.need === Infinity) { s.open.bytes.push(b); closeComplete(s, s.open); s.open = null; return; }
    closeIncomplete(s, s.open, 'status');
    s.open = null;
  }
  if (v < 0xF0) { s.running = v; s.open = { status: v, bytes: [b], need: VOICE[v >> 4].n, running: false }; return; }
  s.running = null;
  if (v === 0xF0) { s.open = { status: v, bytes: [b], need: Infinity, running: false }; return; }
  if (v === 0xF7) { emit(s, [b], { kind: 'unknown', name: 'End of SysEx', detail: '', ...bad('F7 with no SysEx open') }); return; }
  const c = COMMON[v];
  if (!c) { emit(s, [b], { kind: 'unknown', name: `Undefined ${hx(v)}h`, detail: 'undefined System Common status', ...OK }); return; }
  s.open = { status: v, bytes: [b], need: c.n, running: false };
  if (c.n === 0) { closeComplete(s, s.open); s.open = null; }
}

function onData(s: LineParse, b: SerialByte) {
  // [M] running status: a data byte after a complete Channel message starts the next one with the
  // same status, which the sender left out.
  if (!s.open && s.running !== null) s.open = { status: s.running, bytes: [], need: VOICE[s.running >> 4].n, running: true };
  if (!s.open) { s.orphans.push(b); return; }
  s.open.bytes.push(b);
  if (dataOf(s.open).length === s.open.need) { closeComplete(s, s.open); s.open = null; }
}

function parseLine(line: SerialByte[]): Packet[] {
  const s: LineParse = { out: [], running: null, open: null, orphans: [], qf: null };
  for (const b of line) {
    // A BREAK is no MIDI byte. ASSUMPTION: it ends nothing either; a held-low wire is a fault the
    // UART decode already marks.
    if (b.err === 'break') continue;
    const v = b.value;
    if (isRealtime(v)) {
      // [M]: real-time bytes may sit between the bytes of any message, SysEx included; they leave
      // the message being assembled and the running status as they were.
      const name = REALTIME[v];
      emit(s, [b], name ? { kind: 'data', name, detail: '', ...OK } : { kind: 'unknown', name: `Undefined ${hx(v)}h`, detail: 'undefined real-time status', ...OK });
    } else if (v & 0x80) onStatus(s, b);
    else onData(s, b);
  }
  flushOrphans(s);
  if (s.open) closeIncomplete(s, s.open, 'end');
  return s.out;
}

// MIDI messages of every line, in time order. A message's packet holds its own bytes only: a
// real-time byte inside it is a packet of its own, so Packet.bytes need not be contiguous on the
// wire. The rate is fixed at 31250 [M], so no baud argument.
export const parseMidi = (bytes: SerialByte[]): Packet[] => byLine(bytes).flatMap(parseLine).sort((a, b) => a.t - b.t);

// A lone real-time byte: clock and active sensing run on idle lines, so Identify counts them on
// neither side.
export const isMidiRealtime = (p: Packet) => p.proto === 'midi' && p.bytes.length === 1 && isRealtime(p.bytes[0]);
