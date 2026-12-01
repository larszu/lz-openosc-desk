// ASCII line protocols: the text commands of room-control RS-232 ports (Extron SIS, projectors,
// displays, matrix switchers). No one document defines them; what they share is a printable line
// cut by a terminator, a controller that speaks first and a device that answers. Pure, no SCPI.
//
// What the decoder knows: the terminator (found per wire, or picked by the user), which wire is the
// controller (it speaks after the silences, the device answers within moments), and each command's
// reply time. What it does not know is any device's command set: the command table groups lines by
// their shape (digits collapsed), which is what a reverse-engineering session wants first.
import type { SerialByte } from '../decode/bytes';
import { addMark, byLine, byteTime, gapS, limitMs, ms, packetByteTimes, toPackets, withMarks, type Draft, type Mark } from './frame';
import type { Packet, PacketKind } from './types';

// Most room-control RS-232 ports ship at 9600 8N1 (Extron, Epson, NEC, Kramer factory settings).
export const ASCII_LINE = { baud: 9600, frame: '8N1' } as const;

export const ASCII_HOOKUP =
  'RS-232 DB9: TX (pin 3 at the controller), RX (pin 2) and GND (pin 5). Probe each direction on its own channel (CH1 the controller\'s TX, CH2 the device\'s TX), both probe grounds on pin 5.';

export const TERMS = ['CR', 'LF', 'CRLF', 'ETX', '#', '!', ']'] as const;
export type Term = (typeof TERMS)[number];

const TERM_BYTES: Record<Term, number[]> = {
  CR: [0x0D], LF: [0x0A], CRLF: [0x0D, 0x0A], ETX: [0x03], '#': [0x23], '!': [0x21], ']': [0x5D],
};
// Printable characters end a line only before a pause: '#' and '!' also occur inside commands
// (Panasonic '#O1', Extron '1*2!' then CR), a control byte never does.
const GAP_TERMS: readonly Term[] = ['#', '!', ']'];

const CR = 0x0D, LF = 0x0A;
const count = (v: number[], x: number) => v.filter((b) => b === x).length;
const isPrintable = (b: number) => b >= 0x20 && b <= 0x7E;

// How many lines a terminator ends in v, 0 when it does not end them consistently. CRLF only when
// every CR is followed by LF; a printable terminator only when every one of them precedes a pause.
function termScore(t: Term, v: number[], idle: (i: number) => boolean): number {
  if (t === 'CRLF') {
    const pairs = v.filter((b, i) => b === CR && v[i + 1] === LF).length;
    return pairs === count(v, CR) ? pairs : 0;
  }
  const at = v.flatMap((b, i) => (b === TERM_BYTES[t][0] ? [i] : []));
  if (GAP_TERMS.includes(t) && !at.every((i) => idle(i) || i === v.length - 1)) return 0;
  return at.length;
}

// The terminator that ends the most lines consistently, or null when none ends any. idle(i): a pause
// follows byte i; the stream's end always counts as one. TERMS order breaks ties: CRLF sits before
// LF and CR, so a stream where every CR is followed by LF reads as CRLF.
export function detectTerminator(bytes: number[], idle: (i: number) => boolean = () => false): Term | null {
  let best: Term | null = null, bestN = 0;
  for (const t of ['CRLF', 'CR', 'LF', 'ETX', '#', '!', ']'] as const) {
    const n = termScore(t, bytes, idle);
    if (n > bestN) { best = t; bestN = n; }
  }
  return best;
}

// Characters as text, non-printables as <0D>.
export const showBytes = (v: number[]) => v.map((b) => (isPrintable(b) ? String.fromCharCode(b) : `<${b.toString(16).toUpperCase().padStart(2, '0')}>`)).join('');

// Runs of digits become '#': '1*2!' and '3*4!' are one command shape, '#*#!'.
export const collapseDigits = (text: string) => text.replace(/[0-9]+/g, '#');

// ETX-terminated lines open with STX (02 text 03): that STX frames the line, it is no stray control
// byte, so the text starts after it.
const STX = 0x02;
const textStart = (v: number[]) => (v[0] === STX ? 1 : 0);

// A line's text without its framing: a leading STX and the control terminator (CR, LF, ETX);
// printable terminators belong to the command ('1*2!').
const body = (v: number[]) => {
  let n = v.length;
  while (n > 0 && (v[n - 1] === CR || v[n - 1] === LF || v[n - 1] === 0x03)) n--;
  return v.slice(Math.min(textStart(v), n), n);
};
const asciiText = (p: Packet) => showBytes(body(p.bytes));
// The command table's key: digits collapsed before non-printables are shown, so <0D> keeps its 0.
// No spread into fromCharCode: a long unterminated line would exceed the argument limit.
const asciiPattern = (p: Packet) => showBytes([...collapseDigits(body(p.bytes).map((b) => String.fromCharCode(b)).join(''))].map((c) => c.charCodeAt(0)));

// bytes[from..i] ends with tail (checked in place: a long line without a terminator must not cost a
// copy per byte).
const endsAt = (v: SerialByte[], from: number, i: number, tail: number[]) =>
  i + 1 - from >= tail.length && tail.every((b, k) => v[i + 1 - tail.length + k].value === b);

type Seg = { from: number; to: number; termed: boolean };

// One wire's characters (no BREAKs), a pause after each where it was idle longer than gapS.
function wireOf(line: SerialByte[], byteS: number) {
  const bytes: SerialByte[] = [], idle: boolean[] = [];
  line.forEach((b, i) => {
    const next = line[i + 1];
    if (b.err === 'break') { if (idle.length) idle[idle.length - 1] = true; return; }
    bytes.push(b);
    idle.push(!next || next.err === 'break' || next.t - b.t - byteS > gapS(byteS));
  });
  return { bytes, idle };
}

// A wire cut into lines: at the terminator, or at a pause (then the line has none).
function segments(bytes: SerialByte[], idle: boolean[], term: Term | null): Seg[] {
  const out: Seg[] = [];
  let from = 0;
  bytes.forEach((_, i) => {
    const termed = !!term && endsAt(bytes, from, i, TERM_BYTES[term]);
    if (termed || idle[i]) { out.push({ from, to: i + 1, termed }); from = i + 1; }
  });
  return out;
}

// Why a line is bad: no terminator, or a non-printable byte before it (a leading STX frames an ETX
// line and is fine). Framing and parity errors are added by toPackets.
function lineErr(v: number[], seg: Seg, term: Term | null): string | undefined {
  const text = seg.termed && term ? v.slice(0, v.length - TERM_BYTES[term].length) : v;
  const from = term === 'ETX' ? textStart(text) : 0;
  const i = text.findIndex((b, k) => k >= from && !isPrintable(b));
  if (i >= 0) return `control byte <${text[i].toString(16).toUpperCase().padStart(2, '0')}> at byte ${i + 1}`;
  return seg.termed ? undefined : 'no terminator';
}

const NAME_MAX = 24;
function draftOf(v: number[], seg: Seg, term: Term | null, kind: PacketKind): Draft {
  const text = showBytes(body(v));
  const err = lineErr(v, seg, term);
  return {
    from: seg.from, to: seg.to, kind, name: text.length > NAME_MAX ? `${text.slice(0, NAME_MAX - 1)}…` : text || '(empty line)',
    detail: showBytes(v), check: err ? 'bad' : 'none', ...(err ? { err } : {}),
  };
}

// Per wire: its bytes, pauses and the terminator in force (the override, or the one found).
function wires(bytes: SerialByte[], baud: number, term?: Term) {
  const byteS = byteTime(baud, ASCII_LINE.frame);
  return byLine(bytes).map((l) => {
    const w = wireOf(l, byteS);
    return { line: l[0].line, ...w, byteS, term: term ?? detectTerminator(w.bytes.map((b) => b.value), (i) => w.idle[i]) };
  }).filter((w) => w.bytes.length);
}

// The terminator found on each wire, for the panel.
export const asciiTerms = (bytes: SerialByte[], baud: number = ASCII_LINE.baud) =>
  wires(bytes, baud).map((w) => ({ line: w.line, term: w.term }));

const median = (v: number[]) => [...v].sort((a, b) => a - b)[v.length >> 1];

// The controller: the wire that speaks after the silences. Each line's silence is the time since
// any wire last went quiet; a device answers within moments of a command, the controller after the
// pause between commands, so its median silence is the longest. null with only one wire.
export function controllerLine(lines: { line: string; t: number; end: number }[]): string | null {
  const names = [...new Set(lines.map((l) => l.line))];
  if (names.length < 2) return null;
  const silence = new Map<string, number[]>(names.map((n) => [n, []]));
  let quietSince = -Infinity;
  for (const l of [...lines].sort((a, b) => a.t - b.t)) {
    silence.get(l.line)!.push(l.t - quietSince);
    quietSince = Math.max(quietSince, l.end);
  }
  return names.reduce((a, b) => (median(silence.get(b)!) > median(silence.get(a)!) ? b : a));
}

const kindOf = (line: string, ctl: string | null): PacketKind => (ctl === null ? 'data' : line === ctl ? 'command' : 'reply');

// term: the user's override; else each wire's own (controller and device often differ: CR out,
// CRLF back). A line is check 'none' when well-formed, 'bad' with the reason otherwise.
export function parseAscii(bytes: SerialByte[], baud: number = ASCII_LINE.baud, term?: Term): Packet[] {
  const ws = wires(bytes, baud, term).map((w) => ({ ...w, segs: segments(w.bytes, w.idle, w.term) }));
  const ctl = controllerLine(ws.flatMap((w) => w.segs.map((s) => ({ line: w.line, t: w.bytes[s.from].t, end: w.bytes[s.to - 1].t + w.byteS }))));
  return ws.flatMap((w) => toPackets('ascii', w.bytes, w.segs.map((s) => draftOf(w.bytes.slice(s.from, s.to).map((b) => b.value), s, w.term, kindOf(w.line, ctl)))))
    .sort((a, b) => a.t - b.t);
}

// Identify's gate: ASCII may score only on a stream that is text. At least 90 % of the characters
// printable or a wire's terminator, and terminated lines on at least two lines of text; otherwise any
// binary protocol with a stray 0D would read as lines.
export function asciiPlausible(bytes: SerialByte[], baud: number = ASCII_LINE.baud): boolean {
  let total = 0, text = 0;
  for (const w of wires(bytes, baud)) {
    const termBytes: number[] = w.term ? TERM_BYTES[w.term] : [];
    total += w.bytes.length;
    const frame = w.term === 'ETX' ? [...termBytes, STX] : termBytes;
    text += w.bytes.filter((b) => isPrintable(b.value) || frame.includes(b.value)).length;
  }
  const lines = parseAscii(bytes, baud).filter((p) => p.check === 'none').length;
  return total > 0 && text >= 0.9 * total && lines >= 2;
}

// ---------------------------------------------------------------- pairing

// ASSUMPTION: the longest a room-control device takes to answer. No common spec; Extron answers
// within tens of ms, projectors within a few hundred (a lamp-on can take longer, the user sets it).
export const ASCII_REPLY_S = 1;

export type AsciiPair = { cmd: Packet; reply: Packet | null; replyS: number | null; state: 'answered' | 'unanswered' | 'pending' };
export type AsciiTiming = { packets: Packet[]; pairs: AsciiPair[] };

// Each command with the next line from the device: replies answer the oldest waiting command, as a
// device that takes one command at a time does. A command still waiting replyS after its end is
// unanswered; one the capture ended on before then is pending. Reply time: command end to the
// reply's first byte. Marks go into the packet table (Detail column).
export function asciiPairing(packets: Packet[], bytes: SerialByte[], { replyS = ASCII_REPLY_S, baud = ASCII_LINE.baud }: { replyS?: number; baud?: number } = {}): AsciiTiming {
  const byteS = byteTime(baud, ASCII_LINE.frame);
  const times = packetByteTimes(packets, bytes);
  const endOf = (p: Packet) => (times.get(p)?.at(-1) ?? p.t) + byteS;
  const pairs: AsciiPair[] = [], marks = new Map<Packet, Mark>();
  let queue: Packet[] = [];
  const expire = (t: number) => {
    for (const c of queue.filter((q) => endOf(q) + replyS < t)) pairs.push({ cmd: c, reply: null, replyS: null, state: 'unanswered' });
    queue = queue.filter((q) => endOf(q) + replyS >= t);
  };
  for (const p of packets) {
    expire(p.t);
    if (p.kind === 'command') queue.push(p);
    const c = p.kind === 'reply' ? queue.shift() : undefined;
    if (c) pairs.push({ cmd: c, reply: p, replyS: Math.max(0, p.t - endOf(c)), state: 'answered' });
  }
  const lastT = bytes.reduce((m, b) => Math.max(m, b.t + byteS), -Infinity);
  expire(lastT);
  for (const c of queue) pairs.push({ cmd: c, reply: null, replyS: null, state: 'pending' });
  for (const pr of pairs) markPair(marks, pr, replyS);
  return { packets: withMarks(packets, marks), pairs: pairs.sort((a, b) => a.cmd.t - b.cmd.t) };
}

function markPair(marks: Map<Packet, Mark>, pr: AsciiPair, replyS: number) {
  if (pr.state === 'answered') addMark(marks, pr.cmd, `reply ${ms(pr.replyS!)}`, `"${asciiText(pr.reply!)}" ${ms(pr.replyS!)} after the command's end`);
  else if (pr.state === 'unanswered') addMark(marks, pr.cmd, 'no reply', `no reply within ${limitMs(replyS)} of the command's end`);
  else addMark(marks, pr.cmd, 'pending', 'the capture ended before the reply was due');
}

// ---------------------------------------------------------------- command table

// Distinct reply shapes kept per command: a status poll answered with changing text would else fill
// the row.
export const REPLIES_MAX = 5;

export type AsciiRow = { pattern: string; count: number; replies: string[]; minReplyMs: number | null; maxReplyMs: number | null; unanswered: number };

// One row per command shape, most frequent first.
export function asciiCommandTable(pairs: AsciiPair[]): AsciiRow[] {
  const rows = new Map<string, AsciiRow>();
  for (const pr of pairs) {
    const pattern = asciiPattern(pr.cmd);
    const r = rows.get(pattern) ?? { pattern, count: 0, replies: [], minReplyMs: null, maxReplyMs: null, unanswered: 0 };
    r.count++;
    if (pr.state === 'unanswered') r.unanswered++;
    if (pr.reply && pr.replyS !== null) {
      const reply = asciiPattern(pr.reply), t = pr.replyS * 1000;
      if (!r.replies.includes(reply) && r.replies.length < REPLIES_MAX) r.replies.push(reply);
      r.minReplyMs = Math.min(r.minReplyMs ?? t, t);
      r.maxReplyMs = Math.max(r.maxReplyMs ?? t, t);
    }
    rows.set(pattern, r);
  }
  return [...rows.values()].sort((a, b) => b.count - a.count || a.pattern.localeCompare(b.pattern));
}

// The reply-timeout field: whole ms from 10 ms to 60 s; junk keeps the current value.
export function parseReplyMs(text: string, current: number): number {
  const v = Math.round(Number(text.trim()));
  return text.trim() && Number.isFinite(v) ? Math.min(60000, Math.max(10, v)) : current;
}
