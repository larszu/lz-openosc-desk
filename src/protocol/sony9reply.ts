// Sony 9-pin reply check: is the deck's answer the right type and length for the command it answers?
// A deck that answers Current Time Sense with an ACK, or Status Sense with fewer bytes than asked,
// is a firmware or emulation fault a controller trips over; the timing alone does not show it.
// Pure: reads the pairs sonyTiming made, so commands and replies are paired once.
// Source: Sony "Protocol of Remote-1 (9-pin) Connector", 1st edition, 9-967-242-01 (1989), command
// tables (each entry lists its "Return"), and the open Sony9PinRemote library (Types.h SenseReturn,
// CurrentTimeSenseFlag), which agrees on every code used here.
import { addMark, hx, withMarks, type Mark } from './frame';
import { NAK_BITS } from './sony9';
import type { SonyTiming } from './sony9timing';
import type { Packet } from './types';

// What a command must be answered with. fixed: one reply (CMD1 group, CMD2, data count; null: any count, the source
// gives it as "7X").
// status: 7n 20 with the n status bytes the sense asked for. time: a 74 xx (4 bytes) or 78 xx
// (8 bytes, time and user bits) reply out of the sets the request allows.
type Expect =
  | { kind: 'fixed'; group: number; cmd2: number; n: number | null; what: string }
  | { kind: 'status'; n: number }
  | { kind: 'time'; t74: number[]; t78: number[] };

const ACK: Expect = { kind: 'fixed', group: 1, cmd2: 0x01, n: 0, what: 'ACK' };
const DEVICE_TYPE: Expect = { kind: 'fixed', group: 1, cmd2: 0x11, n: 2, what: 'Device Type' };
const data7 = (cmd2: number, n: number | null, what: string): Expect => ({ kind: 'fixed', group: 7, cmd2, n, what });

// Keyed by group (CMD1 >> 4) and CMD2, as in sony9.ts: the data count is not part of the identity.
const key = (group: number, cmd2: number) => (group << 8) | cmd2;
// 00.0C LOCAL DISABLE, 00.1D LOCAL ENABLE: Return 10.01 ACK. 00.11 DEVICE TYPE REQUEST: Return
// 12.11 DEVICE TYPE (2 data bytes, the device ID).
// Group 2 transport control (20.00 STOP .. 20.6B FREEZE ON): Return 10.01 ACK.
// Group 6 edit senses (p. 7): 60.10 -> 74.10, 60.11 -> 74.11, 60.30 -> 71.30, 60.31 -> 74.31, 60.36 -> 71.36.
// Later decks: the 1996 summary (sony9.ts NAMES), command table: 20.34 .. 20.43 return ACK, 60.12 -> 74.12, 60.13 -> 74.13,
// 61.21 -> 7X.21, 60.2B -> 76.2B, 60.2E -> 7X.2E, 60.3E -> 72.3E.
// Disk recorders: HyperDeck manual pp. 31-34 (2026: pp. 60-63), commands with the reply "Acknowledge".
const FIXED = new Map<number, Expect>([
  [key(0, 0x0C), ACK], [key(0, 0x1D), ACK], [key(0, 0x11), DEVICE_TYPE],
  ...[0x00, 0x01, 0x02, 0x04, 0x05, 0x0F, 0x10, 0x20, 0x11, 0x12, 0x13, 0x21, 0x22, 0x23, 0x30, 0x31,
    0x40, 0x41, 0x42, 0x54, 0x55, 0x60, 0x61, 0x63, 0x64, 0x65, 0x6A, 0x6B,
    0x34, 0x38, 0x39, 0x43, 0x29, 0x5C, 0x5D]
    .map((c) => [key(2, c), ACK] as [number, Expect]),
  [key(6, 0x10), data7(0x10, 4, 'In Data')], [key(6, 0x11), data7(0x11, 4, 'Out Data')],
  [key(6, 0x30), data7(0x30, 1, 'Edit Preset Data')], [key(6, 0x31), data7(0x31, 4, 'Preroll Time Data')],
  [key(6, 0x36), data7(0x36, 1, 'Timer Mode Status')],
  [key(6, 0x12), data7(0x12, 4, 'Audio In Data')], [key(6, 0x13), data7(0x13, 4, 'Audio Out Data')],
  [key(6, 0x21), data7(0x21, null, 'Extended Status Data')], [key(6, 0x2B), data7(0x2B, 6, 'Remaining Time Data')],
  [key(6, 0x2E), data7(0x2E, null, 'Speed Data')], [key(6, 0x3E), data7(0x3E, 2, 'Record Inhibit Status')],
  [key(0, 0x02), ACK], [key(8, 0x02), ACK], [key(8, 0x03), ACK], [key(8, 0x04), ACK], [key(8, 0x05), ACK], [key(8, 0x06), ACK], [key(10, 0x01), ACK],
]);
// Group 4 preset/select control (44.04 PRESET TIMECODE and the other 4X presets): Return 10.01 ACK.
const PRESET_GROUP = 4;

// 61.0C CURRENT TIME SENSE, DATA-1 bits, and the 7X replies each one allows. TC: 74.04 LTC TIME
// DATA or 74.14 corrected (interpolated) LTC; 74.06 VITC TIME DATA or 74.16 hold VITC; 74.00 TIMER-1,
// 74.01 TIMER-2. UB: 74.05 / 74.15 LTC user bits, 74.07 / 74.17 VITC user bits. LTC/VITC auto is
// 01 | 02 and may come back as either. Which source a deck picks when several are asked, or when
// the one asked is unreadable, is in the Sony return chart and not encoded here: any reply out of
// the asked sources is accepted.
const SOURCES: { bit: number; tc: number[]; ub: number[] }[] = [
  { bit: 0x01, tc: [0x04, 0x14], ub: [] }, { bit: 0x02, tc: [0x06, 0x16], ub: [] },
  { bit: 0x04, tc: [0x00], ub: [] }, { bit: 0x08, tc: [0x01], ub: [] },
  { bit: 0x10, tc: [], ub: [0x05, 0x15] }, { bit: 0x20, tc: [], ub: [0x07, 0x17] },
];
// Time and user bits asked together may come back as one 78 xx reply (8 data bytes): 78.04 / 78.14
// LTC, 78.06 / 78.16 VITC (Sony9PinRemote LTC_TC_UB, VITC_TC_UB, size 8).
const TC_UB: { tc: number; ub: number; codes: number[] }[] = [
  { tc: 0x01, ub: 0x10, codes: [0x04, 0x14] }, { tc: 0x02, ub: 0x20, codes: [0x06, 0x16] },
];
const KNOWN_TIME_BITS = SOURCES.reduce((a, s) => a | s.bit, 0);

// The replies one Current Time Sense allows; null for a request this table cannot judge (no bit, or
// a bit the 1989 table does not define).
function timeExpect(d: number): Expect | null {
  if (!d || d & ~KNOWN_TIME_BITS) return null;
  const t74 = SOURCES.filter((s) => d & s.bit).flatMap((s) => [...s.tc, ...s.ub]);
  const t78 = TC_UB.filter((s) => d & s.tc && d & s.ub).flatMap((s) => s.codes);
  return { kind: 'time', t74, t78 };
}

// 61.0A TC GEN DATA SENSE, DATA-1 (p. 14): 01 the time, 10 the user bits, 11 both.
const TC_GEN: Record<number, Expect> = {
  0x01: data7(0x08, 4, 'TC Gen Data'), 0x10: data7(0x09, 4, 'TC Gen User Bits'), 0x11: data7(0x08, 8, 'TC Gen Data'),
};

// 61.20 STATUS SENSE: DATA-1 high nibble the first status byte, low nibble the count; Return 7X.20
// STATUS DATA with that many bytes.
function expectOf(cmd: Packet): Expect | null {
  const group = cmd.bytes[0] >> 4, cmd2 = cmd.bytes[1], data = cmd.bytes.slice(2, -1);
  if (group === PRESET_GROUP) return ACK;
  if (group === 6 && cmd2 === 0x20) return data.length ? { kind: 'status', n: data[0] & 0x0F } : null;
  if (group === 6 && cmd2 === 0x0C) return data.length ? timeExpect(data[0]) : null;
  if (group === 6 && cmd2 === 0x0A) return TC_GEN[data[0]] ?? null;
  // 61 30, the later decks' Edit Preset Sense: Return 7X.30, two bytes with the digital audio channels (1996 summary).
  if (cmd.bytes[0] === 0x61 && cmd2 === 0x30) return data7(0x30, null, 'Edit Preset Data');
  return FIXED.get(key(group, cmd2)) ?? null;
}

const pair = (group: number, n: number | null, cmd2: number) => `${n === null ? `${group.toString(16).toUpperCase()}X` : hx(group << 4 | n)} ${hx(cmd2)}`;
const alts = (codes: number[], n: number) => codes.map((c) => pair(7, n, c)).join(' / ');

// What the reply should have been, in the words of the error.
function wanted(e: Expect): string {
  if (e.kind === 'fixed') return `${e.what} (${pair(e.group, e.n, e.cmd2)})`;
  if (e.kind === 'status') return `status data (${pair(7, e.n, 0x20)})`;
  return `time data (${[alts(e.t74, 4), ...(e.t78.length ? [alts(e.t78, 8)] : [])].join(' / ')})`;
}

const ANY_COUNT = [...Array(16).keys()];
const countsOf = (n: number | null) => (n === null ? ANY_COUNT : [n]);

type Verdict = { what: 'type' | 'length'; err: string } | null;

// One reply against what its command expects.
function judge(e: Expect, r: Packet): Verdict {
  const group = r.bytes[0] >> 4, n = r.bytes[0] & 0x0F, cmd2 = r.bytes[1];
  const got = `${r.name} (${pair(group, n, cmd2)})`;
  const wrongType = (): Verdict => ({ what: 'type', err: `expected ${wanted(e)}, got ${got}` });
  const length = (want: string, lens: number[]): Verdict =>
    lens.includes(n) ? null : { what: 'length', err: `expected ${want} with ${lens.join(' / ')} bytes, got ${n}` };
  if (e.kind === 'fixed') {
    if (group !== e.group || cmd2 !== e.cmd2) return wrongType();
    return length(pair(e.group, e.n, e.cmd2), countsOf(e.n));
  }
  if (group !== 7) return wrongType();
  // 70.0D REQUEST TIME DATA MISSING: the deck has none of the time asked for (pp. 7 and 16).
  if (e.kind === 'time' && cmd2 === 0x0D) return length(pair(7, 0, 0x0D), [0]);
  if (e.kind === 'status') return cmd2 === 0x20 ? length(pair(7, e.n, 0x20), [e.n]) : wrongType();
  const in74 = e.t74.includes(cmd2), in78 = e.t78.includes(cmd2);
  if (!in74 && !in78) return wrongType();
  const forms = [...(in74 ? [pair(7, 4, cmd2)] : []), ...(in78 ? [pair(7, 8, cmd2)] : [])];
  return length(forms.join(' / '), [...(in74 ? [4] : []), ...(in78 ? [8] : [])]);
}

const isNak = (r: Packet) => r.bytes[0] >> 4 === 1 && r.bytes[1] === 0x12;

// The NAK reasons in DATA-1, by the names sony9.ts shows; bits it does not name stay raw.
function nakReasons(r: Packet): string[] {
  const d = r.bytes.length > 3 ? r.bytes[2] : 0;
  const named = NAK_BITS.filter(([b]) => d & b).map(([, s]) => s);
  const rest = d & ~NAK_BITS.reduce((a, [b]) => a | b, 0);
  const all = [...named, ...(rest ? [`bits 0x${hx(rest)}`] : [])];
  return all.length ? all : ['no error bits'];
}

// checked: replies judged (commands in the table, replies that framed). naks: NAK replies to any
// command, with nak the count per reason (one NAK can carry several).
type ReplySummary = { checked: number; wrongType: number; wrongLength: number; naks: number; nak: Record<string, number> };
export type ReplyCheck = { packets: Packet[]; summary: ReplySummary | null };

// One pair into the summary; the verdict when the reply is wrong. A NAK is a valid answer to any
// command (counted by reason), not a wrong one.
function tally(s: ReplySummary, c: Packet, r: Packet): Verdict {
  // A reply that did not frame says nothing reliable about its type; the row is bad already.
  if (r.check !== 'ok') return null;
  if (isNak(r)) {
    s.naks++;
    for (const why of nakReasons(r)) s.nak[why] = (s.nak[why] ?? 0) + 1;
  }
  const e = expectOf(c);
  if (!e) return null;
  s.checked++;
  const v = isNak(r) ? null : judge(e, r);
  if (v?.what === 'type') s.wrongType++;
  if (v?.what === 'length') s.wrongLength++;
  return v;
}

// packets: the list to mark, in the order sonyTiming saw (a later check that only adds marks, such
// as timecodeTrack, keeps the positions the pairs refer to). A wrong reply's row turns bad.
export function sonyReplyCheck(timing: SonyTiming, packets: Packet[] = timing.packets): ReplyCheck {
  if (!timing.summary) return { packets, summary: null };
  const s: ReplySummary = { checked: 0, wrongType: 0, wrongLength: 0, naks: 0, nak: {} };
  const marks = new Map<Packet, Mark>();
  const errs = new Map<number, string>();
  for (const { cmd, reply } of timing.pairs) {
    const c = packets[cmd], r = packets[reply];
    const v = c && r ? tally(s, c, r) : null;
    if (!v) continue;
    addMark(marks, r, `wrong reply ${v.what}`, `reply to ${c.name}: ${v.err}`);
    errs.set(reply, v.err);
  }
  const marked = withMarks(packets, marks).map((p, i) => {
    const err = errs.get(i);
    return err ? { ...p, check: 'bad' as const, err: [p.err, err].filter(Boolean).join('; ') } : p;
  });
  return { packets: marked, summary: s };
}

// The one line under the timing line; empty when the timing could not pair.
export function replyCheckLine(s: ReplySummary | null): string {
  if (!s) return '';
  const reasons = Object.entries(s.nak).map(([why, n]) => `${why} x${n}`).join(', ');
  return [`Replies checked ${s.checked}`, `${s.wrongType} wrong type`, `${s.wrongLength} wrong length`,
    `NAK ${s.naks}${reasons ? ` (${reasons})` : ''}`].join(' · ');
}

export const replyCheckBad = (s: ReplySummary | null) => !!s && s.wrongType + s.wrongLength > 0;
