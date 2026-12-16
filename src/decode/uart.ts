// Host-side async serial (UART) decoder on a full scope record. Pure: no device or store access,
// so the scope record of either channel, or their difference for an RS-422/485 pair, decodes alike.
import type { SerialByte } from './bytes';

export type UartCfg = {
  baud: number;
  bits: 5 | 6 | 7 | 8 | 9;
  parity: 'N' | 'E' | 'O';
  stop: 1 | 1.5 | 2;
  inverted: boolean; // idle low (TTL behind an inverter, or a pair wired B-A)
  threshold: number; // volts
  hysteresis: number; // volts, the full band around the threshold
  lsbFirst?: boolean; // default true: every UART protocol here sends LSB first
};

// Standard rates; a measured rate within SNAP_TOL of one is that one (a crystal is never 5 % off).
export const BAUDS = [300, 600, 1200, 2400, 4800, 9600, 19200, 31250, 38400, 57600, 115200, 250000, 460800, 500000, 921600, 1000000];
const SNAP_TOL = 0.05;
// Below this the bit centre lands too close to an edge for a 2–3 % clock error (one sample of jitter).
const MIN_SPB = 5;

// Schmitt trigger: 1 = MARK (idle), 0 = SPACE. Inside the band the previous state holds, so noise
// smaller than the band never makes an edge. The first sample's side of the threshold starts it.
export function levels(v: ArrayLike<number>, threshold: number, hysteresis: number, inverted: boolean): Uint8Array {
  const out = new Uint8Array(v.length);
  if (!v.length) return out;
  const hi = threshold + hysteresis / 2, lo = threshold - hysteresis / 2;
  let high = v[0] >= threshold;
  for (let i = 0; i < v.length; i++) {
    if (v[i] > hi) high = true;
    else if (v[i] < lo) high = false;
    out[i] = high !== inverted ? 1 : 0;
  }
  return out;
}

// Threshold and band from the signal itself: the middle of the swing and 10 % of it. The extremes
// skip only the AUTO_SKIP most extreme samples at each end, so a one- or two-sample spike doesn't set
// the swing; a percentile would, on a mostly idle line, lose the SPACE level altogether (one Sony
// command in a 20 ms record is under 1 % SPACE samples), and a start bit is >= MIN_SPB samples long.
const AUTO_SKIP = 2;
export function autoLevels(v: ArrayLike<number>): { threshold: number; hysteresis: number } {
  if (!v.length) return { threshold: 0, hysteresis: 0 };
  const s = Float64Array.from(v).sort(), k = Math.min(AUTO_SKIP, Math.floor((s.length - 1) / 2));
  const lo = s[k], hi = s[s.length - 1 - k];
  return { threshold: (lo + hi) / 2, hysteresis: 0.1 * (hi - lo) };
}
// Below this swing Auto has found no traffic, only noise around the idle level: its threshold would
// sit inside the noise and every crossing would read as a character.
export const MIN_SWING = 0.2;

// A differential pair measured as two single-ended channels. Both must be the same record and
// sample interval, or the difference would subtract samples taken at different times.
type Trace = { seq: number; xinc: number; volts: Float32Array };
export function differential(a: Trace, b: Trace): Float32Array {
  if (a.seq !== b.seq) throw new Error(`differential: records differ (seq ${a.seq} vs ${b.seq})`);
  if (a.xinc !== b.xinc) throw new Error(`differential: sample intervals differ (${a.xinc} vs ${b.xinc})`);
  const n = Math.min(a.volts.length, b.volts.length), out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = a.volts[i] - b.volts[i];
  return out;
}

export const samplesPerBit = (dt: number, baud: number) => 1 / (dt * baud);

export function slowNote(spb: number): string | null {
  return spb < MIN_SPB ? `Record too slow: ${spb.toFixed(1)} samples per bit, need >= ${MIN_SPB}; use a faster timebase` : null;
}

// Bit positions in bit periods from the start edge, for one frame layout.
type Layout = { data: number; parity: number; stops: number[]; end: number; bits: number };
function layout(cfg: UartCfg): Layout {
  const parity = 1 + cfg.bits + 0.5, stop0 = 1 + cfg.bits + (cfg.parity === 'N' ? 0 : 1);
  // The second check sits in the middle of the last stop period: 1.5 stop bits end half a bit early.
  const stops = cfg.stop === 1 ? [stop0 + 0.5] : [stop0 + 0.5, stop0 + (cfg.stop === 2 ? 1.5 : 1.25)];
  return { data: 1.5, parity, stops, end: stops[stops.length - 1], bits: stop0 + cfg.stop };
}

function nextEdge(lv: Uint8Array, from: number): number {
  for (let i = Math.max(1, from); i < lv.length; i++) if (lv[i - 1] === 1 && lv[i] === 0) return i;
  return -1;
}

function nextMark(lv: Uint8Array, from: number): number {
  for (let i = from; i < lv.length; i++) if (lv[i] === 1) return i;
  return -1;
}

const ones = (x: number) => { let n = 0; for (; x; x >>= 1) n += x & 1; return n; };

type Frame = { value: number; zero: boolean; parityOk: boolean; stopOk: boolean };
// Every bit is sampled at its own centre measured from the start edge, never from the previous bit:
// rounding per bit would add up over a frame, the edge-relative position only carries the baud error.
function readFrame(at: (bitPos: number) => number, cfg: UartCfg, l: Layout): Frame {
  let value = 0, any = 0;
  for (let k = 0; k < cfg.bits; k++) {
    const bit = at(l.data + k);
    any |= bit;
    value = cfg.lsbFirst === false ? (value << 1) | bit : value | (bit << k);
  }
  let parityOk = true;
  if (cfg.parity !== 'N') {
    const p = at(l.parity);
    any |= p;
    parityOk = (ones(value) + p) % 2 === (cfg.parity === 'E' ? 0 : 1);
  }
  return { value, zero: !any, parityOk, stopOk: l.stops.every((s) => at(s) === 1) };
}

type Got = { value: number; err?: SerialByte['err'] };
type Step = { got?: Got; next: number }; // next: the sample the edge search resumes from

// A SPACE that outlasts a whole frame is a break (one, however long), and the next character can only
// start after the line returns to MARK. A shorter all-zero frame is a character with a framing error.
function breakAt(lv: Uint8Array, e: number, frame: number): Step | null {
  const mark = nextMark(lv, Math.ceil(e)), end = mark < 0 ? lv.length : mark;
  return end - e >= frame ? { got: { value: 0, err: 'break' }, next: end } : null;
}

// The frame whose start edge is sample i; null when the record end cuts it off: its missing bits
// would read as whatever the array holds past the end.
function decodeAt(lv: Uint8Array, i: number, spb: number, cfg: UartCfg, l: Layout): Step | null {
  const e = i - 0.5; // the transition lies between the last MARK and the first SPACE sample
  const pos = (bitPos: number) => Math.round(e + bitPos * spb);
  if (pos(l.end) >= lv.length) return null;
  const at = (bitPos: number) => lv[pos(bitPos)];
  if (at(0.5) !== 0) return { next: i + 1 }; // a glitch, not a start bit
  const f = readFrame(at, cfg, l);
  const brk = f.zero && at(l.stops[0]) === 0 ? breakAt(lv, e, l.bits * spb) : null;
  if (brk) return brk;
  const err = !f.stopOk ? 'framing' : !f.parityOk ? 'parity' : undefined;
  // Resume after the middle of the last stop bit: the next start edge may follow at once.
  return { got: err ? { value: f.value, err } : { value: f.value }, next: pos(l.end) + 1 };
}

// Decodes one line; t is each start edge in seconds from the record start.
export function decodeUart(lv: Uint8Array, dt: number, cfg: UartCfg, line: string): SerialByte[] {
  const out: SerialByte[] = [], spb = samplesPerBit(dt, cfg.baud), l = layout(cfg);
  for (let i = nextEdge(lv, 1); i >= 0;) {
    const r = decodeAt(lv, i, spb, cfg, l);
    if (!r) break;
    if (r.got) out.push({ t: i * dt, line, ...r.got });
    i = nextEdge(lv, r.next);
  }
  return out;
}

// Lengths of the runs between edges; the first and last are cut by the record, so left out.
function runLengths(lv: Uint8Array): number[] {
  const runs: number[] = [];
  let start = -1;
  for (let i = 1; i < lv.length; i++) {
    if (lv[i] === lv[i - 1]) continue;
    if (start >= 0) runs.push(i - start);
    start = i;
  }
  return runs;
}

// Baud from the shortest run that recurs: the 10th percentile skips single-sample glitches, the mean
// of the runs within ±30 % of it averages out the one-sample quantisation of each run.
export function autoBaud(lv: Uint8Array, dt: number): { baud: number; measured: number } | null {
  const runs = runLengths(lv).sort((a, b) => a - b);
  if (runs.length < 4) return null;
  const p10 = runs[Math.floor(0.1 * (runs.length - 1))];
  const near = runs.filter((r) => Math.abs(r - p10) <= 0.3 * p10);
  const measured = 1 / ((near.reduce((s, r) => s + r, 0) / near.length) * dt);
  const std = BAUDS.reduce((b, x) => (Math.abs(x - measured) < Math.abs(b - measured) ? x : b));
  return { baud: Math.abs(std - measured) <= SNAP_TOL * std ? std : Math.round(measured), measured };
}

// Which lines a record gives: full-duplex RS-422 has TX and RX each single-ended on its own channel;
// one pair (RS-485, or one RS-422 direction) is CH1 on A and CH2 on B, decoded as their difference.
export type SourceMode = 'duplex' | 'CH1' | 'CH2' | 'pair';

// The line choices by physical layer, each onto its SourceMode. RS-422 has one driver per pair and a pair
// per direction: one pair read differentially (CH1 on A, CH2 on B), or both directions at once with each
// line single-ended against ground (TX on CH1, RX on CH2). RS-485 is one shared pair.
export type LineChoice = 'rs422-duplex' | 'rs422-pair' | 'rs485' | 'two' | 'CH1' | 'CH2';
export const LINE_CHOICES: readonly { id: LineChoice; label: string; mode: SourceMode; rs422?: true }[] = [
  { id: 'rs422-duplex', label: 'RS-422 full duplex (CH1, CH2 each vs GND)', mode: 'duplex', rs422: true },
  { id: 'rs422-pair', label: 'RS-422 one pair (CH1 − CH2)', mode: 'pair', rs422: true },
  { id: 'rs485', label: 'RS-485 (CH1 − CH2)', mode: 'pair' },
  { id: 'two', label: 'TTL / RS-232 (CH1 + CH2)', mode: 'duplex' },
  { id: 'CH1', label: 'CH1 alone', mode: 'CH1' },
  { id: 'CH2', label: 'CH2 alone', mode: 'CH2' },
];
export const lineMode = (c: LineChoice): SourceMode => LINE_CHOICES.find((x) => x.id === c)!.mode;
// A stored or agent-given value: a choice, or a bare SourceMode from before the choices (duplex and pair
// were the RS-422 ones).
export function lineChoice(v: unknown): LineChoice | null {
  if (LINE_CHOICES.some((x) => x.id === v)) return v as LineChoice;
  return v === 'duplex' ? 'rs422-duplex' : v === 'pair' ? 'rs422-pair' : null;
}
export type LineSource = { line: string; volts: Float32Array; dt: number };
export function lineSources(frames: (Trace & { ch: 0 | 1 })[], mode: SourceMode): LineSource[] {
  const need: (0 | 1)[] = mode === 'CH1' ? [0] : mode === 'CH2' ? [1] : [0, 1];
  const missing = need.filter((c) => !frames.some((f) => f.ch === c));
  if (missing.length) throw new Error(`Turn on ${missing.map((c) => `CH${c + 1}`).join(' and ')} and decode again`);
  const of = (c: 0 | 1) => frames.find((f) => f.ch === c)!;
  if (mode === 'pair') return [{ line: 'CH1-CH2', volts: differential(of(0), of(1)), dt: of(0).xinc }];
  return need.map((c) => ({ line: `CH${c + 1}`, volts: of(c).volts, dt: of(c).xinc }));
}

export type Level = { threshold: number; hysteresis: number };
export type LineResult = {
  line: string; bytes: SerialByte[]; spb: number; note: string | null; duration: number; level: Level; auto: boolean;
  errors: { framing: number; parity: number; break: number };
};
// level null: Auto from this record (the default: a single-ended RS-422/TTL line idles at several
// volts, a pair difference around 0 V, so no fixed threshold fits both). An idle line under Auto
// decodes nothing, with a note, rather than noise.
export function decodeLine(src: LineSource, cfg: Omit<UartCfg, 'threshold' | 'hysteresis'>, level: Level | null): LineResult {
  const lv = level ?? autoLevels(src.volts), spb = samplesPerBit(src.dt, cfg.baud), duration = src.volts.length * src.dt;
  const idle = !level && lv.hysteresis < 0.1 * MIN_SWING;
  const bytes = idle ? [] : decodeUart(levels(src.volts, lv.threshold, lv.hysteresis, cfg.inverted), src.dt, { ...cfg, ...lv }, src.line);
  const errors = { framing: 0, parity: 0, break: 0 };
  for (const b of bytes) if (b.err) errors[b.err]++;
  // An idle line at a too-slow record says both: the slow note first, since it explains why even traffic would not decode.
  const note = idle ? [slowNote(spb), `No traffic: ${src.line} swings under ${MIN_SWING} V`].filter(Boolean).join('. ') : slowNote(spb);
  return { line: src.line, bytes, spb, note, duration, level: lv, auto: !level, errors };
}

// One character as the byte list shows it: hex digits for the data width, or ASCII ('.' for the rest).
export function fmtByte(value: number, bits: number, ascii: boolean): string {
  if (ascii) return value >= 0x20 && value < 0x7f ? String.fromCharCode(value) : '.';
  return value.toString(16).toUpperCase().padStart(bits > 8 ? 3 : 2, '0');
}
