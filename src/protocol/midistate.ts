// The MIDI line after the packets so far (issue #131): per channel the last program, the
// controller values and the notes held; the MIDI Time Code assembled from quarter frames with its
// continuity; the tempo from the Timing Clock; the last Show Control cue. Pure: reads the packets
// of parseMidi. Sources as in midi.ts ([M], [MTC], [MSC]).
import { packetsByLine } from './frame';
import { PASTE_LINE } from './hex';
import { CLOCK, ccName, fullFrameOf, isFullFrame, isRealtime, mscOf, MTC_RATES, mtcText, noteName, qfPiece, REALTIME, type MtcRate, type MtcTime } from './midi';
import { advance, realRate, type TcFps } from './sony9tc';
import type { Packet } from './types';

export type MidiChannel = { ch: number; program: number | null; cc: Record<number, number>; notes: number[] };
// One step between two assembled times that does not fit the time that passed.
export type MtcStep = { t: number; from: string; to: string; frames: number; expected: number };

export type MidiState = {
  line: string; messages: number; bad: number; errors: string[];
  channels: MidiChannel[];
  mtc: { time: MtcTime; source: 'quarter frames' | 'full frame'; direction: 'forward' | 'backward' | null } | null;
  mtcFrames: number; jumps: MtcStep[]; freezes: MtcStep[];
  tempo: { bpm: number; clocks: number } | null; clocks: number;
  transport: string | null; msc: string | null; untimed: boolean;
};

// [MTC] rate code → how sony9tc.ts counts frames (29.97 DF counts 30 a second with drops).
const COUNTING: Record<MtcRate, { fps: TcFps; df: boolean }> = {
  '24': { fps: 24, df: false }, '25': { fps: 25, df: false }, '29.97 DF': { fps: 30, df: true }, '30': { fps: 30, df: false },
};
// Off by more than this from the time that passed, an MTC step is a jump. ASSUMPTION: one frame;
// a sender times its quarter frames to a quarter of a frame, a receiver stamps them to the byte.
const TOL_FRAMES = 1;
// Clocks needed before a tempo is shown: two intervals, so one late clock cannot set it alone.
const MIN_CLOCKS = 3;

const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// A message with its status: a running-status packet carries only data bytes, so the status is
// tracked here as the receiver tracks it ([M]: Channel messages set it, System Exclusive and
// Common clear it, real time leaves it).
type Msg = { p: Packet; status: number; data: number[] };
function messages(ps: Packet[]): Msg[] {
  const out: Msg[] = [];
  let running: number | null = null;
  for (const p of ps) {
    const b0 = p.bytes[0];
    if (isRealtime(b0)) { out.push({ p, status: b0, data: [] }); continue; }
    if (b0 >= 0x80) {
      running = b0 < 0xF0 ? b0 : null;
      out.push({ p, status: b0, data: p.bytes.slice(1) });
    } else if (p.kind === 'command' && running !== null) out.push({ p, status: running, data: p.bytes });
  }
  return out;
}

// [MTC] the eight pieces as one time: frames (5 bits), seconds and minutes (6), hours (5), rate
// in bits 1-2 of piece 7.
function timeOf(n: number[]): MtcTime {
  return { f: n[0] | ((n[1] & 1) << 4), s: n[2] | ((n[3] & 3) << 4), m: n[4] | ((n[5] & 3) << 4), h: n[6] | ((n[7] & 1) << 4), rate: MTC_RATES[(n[7] >> 1) & 3] };
}

type Assembled = { t: number; time: MtcTime; direction: 'forward' | 'backward' };

// The assembly so far: the nibble of each piece seen since the cycle started, and the last piece.
type Pieces = { nib: (number | null)[]; prev: number | null };
const noPieces = (): Pieces => ({ nib: Array(8).fill(null), prev: null });

// One quarter frame into the assembly; the time it completes, if any. [MTC]: forward, pieces 0..7
// and the time is complete with piece 7; backward, 7..0 and complete with piece 0.
function addPiece(a: Pieces, t: number, data: number): Assembled | null {
  const { piece, nibble } = qfPiece(data);
  const backward = a.prev !== null && piece === (a.prev + 7) % 8;
  if (piece === (backward ? 7 : 0)) a.nib = Array(8).fill(null);
  a.nib[piece] = nibble;
  a.prev = piece;
  if (piece !== (backward ? 0 : 7) || a.nib.some((x) => x === null)) return null;
  return { t, time: timeOf(a.nib as number[]), direction: backward ? 'backward' : 'forward' };
}

// Quarter frames to times. A bad quarter frame (out of sequence) or a full frame (a locate) starts
// the assembly over.
function assemble(ms: Msg[], onFull: (m: Msg) => void): Assembled[] {
  const out: Assembled[] = [];
  let a = noPieces();
  for (const m of ms) {
    if (m.status === 0xF0 && m.p.check !== 'bad' && isFullFrame(m.p.bytes)) { a = noPieces(); onFull(m); continue; }
    if (m.status !== 0xF1) continue;
    if (m.p.check === 'bad') { a = noPieces(); continue; }
    const done = addPiece(a, m.p.t, m.data[0]);
    if (done) out.push(done);
  }
  return out;
}

// Jumps and freezes: each assembled time against the one before it and the time that passed,
// with advance() and realRate() of the Sony 9-pin continuity check.
function continuity(as: Assembled[]): { jumps: MtcStep[]; freezes: MtcStep[] } {
  const jumps: MtcStep[] = [], freezes: MtcStep[] = [];
  as.slice(1).forEach((b, i) => {
    const a = as[i];
    if (a.time.rate !== b.time.rate || a.direction !== b.direction) return;
    const c = COUNTING[b.time.rate], dt = b.t - a.t;
    const frames = advance(a.time, b.time, c.fps, c.df), expected = (b.direction === 'backward' ? -1 : 1) * dt * realRate(c.fps, c.df);
    if (Math.abs(frames - expected) <= TOL_FRAMES) return;
    (frames === 0 ? freezes : jumps).push({ t: b.t, from: mtcText(a.time), to: mtcText(b.time), frames, expected });
  });
  return { jumps, freezes };
}

// One Channel Voice message into its channel's state.
function applyVoice(c: MidiChannel, hi: number, d0: number, d1: number) {
  if (hi === 0x8 || (hi === 0x9 && d1 === 0)) c.notes = c.notes.filter((n) => n !== d0);
  else if (hi === 0x9) { if (!c.notes.includes(d0)) c.notes.push(d0); }
  else if (hi === 0xC) c.program = d0;
  else if (hi === 0xB) {
    c.cc[d0] = d1;
    // [M]: All Sound Off, All Notes Off and the Omni/Mono/Poly mode messages end every note.
    if (d0 === 120 || d0 >= 123) c.notes = [];
  }
}

function channelsOf(ms: Msg[]): MidiChannel[] {
  const chs = new Map<number, MidiChannel>();
  for (const { p, status, data } of ms) {
    if (p.check === 'bad') continue;
    // ASSUMPTION: System Reset returns every channel to its power-up state ([M] asks the receiver to).
    if (status === 0xFF) { chs.clear(); continue; }
    if (status >= 0xF0) continue;
    const ch = (status & 0x0F) + 1;
    const c = chs.get(ch) ?? { ch, program: null, cc: {}, notes: [] };
    chs.set(ch, c);
    applyVoice(c, status >> 4, data[0], data[1]);
  }
  return [...chs.values()].sort((a, b) => a.ch - b.ch);
}

// [M] Timing Clock: 24 per quarter note. BPM = 60 / (24 × the median clock interval).
function tempoOf(ms: Msg[]): { bpm: number; clocks: number } | null {
  const ts = ms.filter((m) => m.status === CLOCK && m.p.check !== 'bad').map((m) => m.p.t);
  if (ts.length < MIN_CLOCKS) return null;
  const med = median(ts.slice(1).map((t, i) => t - ts[i]));
  return med > 0 ? { bpm: 60 / (24 * med), clocks: ts.length } : null;
}

function lineState(line: string, ps: Packet[]): MidiState {
  const ms = messages(ps), untimed = line === PASTE_LINE;
  let full: { t: number; time: MtcTime } | null = null;
  const as = assemble(ms, (m) => { full = { t: m.p.t, time: fullFrameOf(m.p.bytes) }; });
  const last = as.at(-1), f = full as { t: number; time: MtcTime } | null;
  const mtc = last && (!f || last.t >= f.t) ? { time: last.time, source: 'quarter frames' as const, direction: last.direction }
    : f ? { time: f.time, source: 'full frame' as const, direction: null } : null;
  const steps = untimed ? { jumps: [], freezes: [] } : continuity(as);
  const transport = ms.filter((m) => m.status === 0xFA || m.status === 0xFB || m.status === 0xFC).at(-1);
  const msc = ms.map((m) => (m.status === 0xF0 && m.p.check !== 'bad' ? mscOf(m.p.bytes) : null)).filter((x) => x !== null).at(-1);
  const bad = ps.filter((p) => p.check === 'bad');
  return {
    line, messages: ps.filter((p) => !isRealtime(p.bytes[0])).length, bad: bad.length,
    errors: [...new Set(bad.map((p) => `${p.name}: ${p.err ?? 'bad'}`))],
    channels: channelsOf(ms), mtc, mtcFrames: as.length, ...steps,
    tempo: untimed ? null : tempoOf(ms), clocks: ms.filter((m) => m.status === CLOCK).length,
    transport: transport ? REALTIME[transport.status] : null,
    msc: msc ? `${msc.text} · ${msc.format}` : null, untimed,
  };
}

// One state per line that carries MIDI, in line order.
export const midiState = (packets: Packet[]): MidiState[] => packetsByLine(packets, 'midi').map(([line, ps]) => lineState(line, ps));

const stepText = (s: MtcStep) => `${s.from} → ${s.to}: ${s.frames > 0 ? '+' : ''}${s.frames} frames, ${s.expected.toFixed(1)} expected`;

function channelText(c: MidiChannel): string {
  const cc = Object.entries(c.cc).map(([n, v]) => `${ccName(Number(n))} ${v}`).join(', ');
  return [c.program === null ? null : `program ${c.program + 1}`, c.notes.length ? `notes held ${c.notes.map((n) => `${noteName(n)} (${n})`).join(', ')}` : 'no notes held', cc || null]
    .filter(Boolean).join(' · ');
}

const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

// The MTC continuity row: untimed, too few times to compare, continuous, or the steps that do not fit.
function continuityText(s: MidiState): string | null {
  if (s.untimed) return s.mtcFrames ? 'no timing (pasted hex)' : null;
  if (s.mtcFrames < 2) return null;
  if (!s.jumps.length && !s.freezes.length) return `${s.mtcFrames} assembled times, continuous`;
  return [s.jumps.length && `${plural(s.jumps.length, 'jump')} (${stepText(s.jumps[0])})`, s.freezes.length && `${s.freezes.length} frozen (${stepText(s.freezes[0])})`]
    .filter(Boolean).join('; ');
}

function tempoText(s: MidiState): string | null {
  if (s.tempo) return `${s.tempo.bpm.toFixed(1)} BPM (${s.tempo.clocks} clocks)`;
  if (!s.clocks) return null;
  return s.untimed ? 'no timing (pasted hex)' : `${plural(s.clocks, 'clock')}: too few for a tempo`;
}

const timecodeText = ({ mtc: m }: MidiState) =>
  m ? `${mtcText(m.time)} @ ${m.time.rate} fps (${m.source}${m.direction ? `, ${m.direction}` : ''})` : null;

// The rows the table shows: field, value, and whether the value is a finding (shown red).
export type MidiRow = { field: string; value: string; finding: boolean };
export function midiRows(s: MidiState): MidiRow[] {
  const row = (field: string, value: string | null, finding = false): MidiRow => ({ field, value: value ?? '–', finding });
  return [
    ...s.channels.map((c) => row(`Channel ${c.ch}`, channelText(c))),
    row('Time code', timecodeText(s)),
    row('MTC continuity', continuityText(s), s.jumps.length + s.freezes.length > 0),
    row('Clock tempo', tempoText(s)),
    row('Transport', s.transport),
    row('Show control', s.msc),
    row('Messages', `${s.messages} (${s.bad} bad)`, s.bad > 0),
    ...(s.errors.length ? [row('Errors', s.errors.join('; '), true)] : []),
  ];
}

// Where to probe. [M]'s receiver is an opto-isolator (its schematic: Sharp PC-900, the 6N138 is
// the common substitute, ASSUMPTION) whose output is TTL, idle high, the same polarity as a UART.
// The DIN side is a 5 mA current loop that floats against the receiver's ground: a scope ground
// clipped to it shorts the loop or the sender's supply.
export const MIDI_HOOKUP = 'Probe the receiver after the opto-coupler (6N138 output, TTL, idle high), 31250 8N1, normal polarity. Never probe the 5-pin DIN current loop against ground.';
