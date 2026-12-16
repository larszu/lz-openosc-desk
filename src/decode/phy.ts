// Physical-layer check of a DMX512 or RS-422/485 line on a full scope record: E1.11 timing, the
// measured bit rate, and the pair's levels and edges, each graded against its standard. Pure: no
// device or store access. Thresholds come from the same Schmitt trigger the serial decoder uses.
import type { Frame } from '../dsp';
import { autoLevels, decodeUart, differential, levels, MIN_SWING, samplesPerBit, slowNote } from './uart';

export type Grade = 'pass' | 'warn' | 'fail' | 'na';
export type PhyRow = { id: string; label: string; value: number | null; unit: string; limit: string; grade: Grade; note?: string };

// ANSI E1.11-2008 (DMX512-A), table 6 "Timing diagram values": receiver minimums, the stricter
// transmitter minimums where they differ, and the packet limits.
const DMX = {
  baud: 250000,
  bit: 4e-6, // 250 kbit/s
  bitTol: 0.02, // 3.92–4.08 µs
  breakRx: 88e-6, // a receiver must accept a BREAK this short
  breakTx: 92e-6, // a transmitter must send at least this
  mabRx: 8e-6,
  mabTx: 12e-6,
  packetMin: 1204e-6, // break-to-break minimum: BREAK + MAB + 513 slots would be longer, this is the floor
  linkLoss: 1, // s: no BREAK for a second is a lost link; MBB and inter-slot time are capped by it too
  slotsMax: 512,
};
// A SPACE longer than a whole 8N2 frame (11 bits) is no character, so it is a BREAK, short or not.
const BREAK_DETECT_BITS = 11;
const DMX_FRAME_BITS = 11; // start + 8 data + 2 stop

// UART receivers sample each bit at its middle from the start edge, so the drift over a 10-bit
// frame must stay under half a bit: about 5 % shared by both ends. 2 % per end is the usual budget,
// beyond 3 % a receiver at the other end of its own tolerance starts to misread.
const BAUD_WARN = 0.02;
const BAUD_FAIL = 0.03;

// TIA/EIA-485-A: |Vdiff| at a receiver >= 200 mV; a driver into its test load >= 1.5 V; the
// receiver's common-mode range is -7 to +12 V.
const RX_MIN_V = 0.2;
const TX_MIN_V = 1.5;
const CM_MIN = -7;
const CM_MAX = 12;
// Transition time at most 30 % of a bit (TIA-485-A driver spec, the common rule of thumb for a line).
const EDGE_MAX_UI = 0.3;
const EDGE_MIN_SAMPLES = 3;
// Under this the scope's ~30 MHz bandwidth sets the edge (docs/MOEGLICHKEITEN.md), not the line.
const SCOPE_EDGE_NS = 50;
// Median inputs are thinned to this many samples: a 512K record sorts in a few ms instead of 50.
const MEDIAN_MAX = 100_000;

// The bit time is fitted over whole characters, never read from one bit: at 10 MSa/s an edge is
// only known to ±0.1 µs, 2.5 % of a 4 µs bit, so a single bit cannot grade a 2 % limit. Within a
// character every edge lies a whole number of bits after the start edge; the least-squares slope
// through those (k, time) points divides the quantisation by the span, ~0.3 % over 9 bits. Edges
// past FIT_WINDOW_BITS may already belong to the next character after a gap, so they are left out;
// a character whose last edge is under FIT_MIN_BITS from its start (0xFF: one edge, after one bit)
// says too little and is skipped. The median over characters then drops the odd glitch.
const FIT_WINDOW_BITS = 9.5;
const FIT_MIN_BITS = 6;

type Run = { start: number; end: number; state: number };
// Every run of equal samples; the first and last are cut by the record.
function runs(lv: Uint8Array): Run[] {
  const out: Run[] = [];
  for (let s = 0, i = 1; i <= lv.length; i++) {
    if (i < lv.length && lv[i] === lv[s]) continue;
    out.push({ start: s, end: i, state: lv[s] });
    s = i;
  }
  return out;
}

function median(xs: ArrayLike<number>): number {
  const step = Math.max(1, Math.ceil(xs.length / MEDIAN_MAX)), s: number[] = [];
  for (let i = 0; i < xs.length; i += step) s.push(xs[i]);
  s.sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// One character's bit period in samples, from the edges after its start edge (first SPACE sample s).
function fitChar(lv: Uint8Array, s: number, nb: number): number | null {
  let kd = 0, kk = 0, kmax = 0;
  for (let i = s + 1; i < lv.length && i - s < FIT_WINDOW_BITS * nb; i++) {
    if (lv[i] === lv[i - 1]) continue;
    const d = i - s, k = Math.round(d / nb); // both edges sit half a sample before their first sample
    if (k < 1) continue;
    kd += k * d; kk += k * k; kmax = Math.max(kmax, k);
  }
  return kmax >= FIT_MIN_BITS ? kd / kk : null;
}

// Median bit time in seconds over the characters starting at `starts` (n of them fitted), or null
// if none spans enough.
type Fit = { bit: number; n: number };
function fitBit(lv: Uint8Array, starts: number[], dt: number, bit: number): Fit | null {
  const nb = bit / dt, fits = starts.map((s) => fitChar(lv, s, nb)).filter((x): x is number => x !== null);
  return fits.length ? { bit: median(fits) * dt, n: fits.length } : null;
}

const row = (id: string, label: string, value: number | null, unit: string, limit: string, grade: Grade, note?: string): PhyRow =>
  note === undefined ? { id, label, value, unit, limit, grade } : { id, label, value, unit, limit, grade, note };
const us = (s: number) => s * 1e6;
const hex = (c: number) => `0x${c.toString(16).toUpperCase().padStart(2, '0')}`;
const na = (id: string, label: string, unit: string, limit: string, note: string) => row(id, label, null, unit, limit, 'na', note);

function slowRow(spb: number): PhyRow[] | null {
  const note = slowNote(spb);
  return note ? [row('slow', 'Record too slow', spb, 'samples/bit', '≥ 5 samples/bit', 'fail', note)] : null;
}

// A minimum with a receiver limit (fail) and a stricter transmitter limit (warn).
function rxTx(id: string, label: string, v: number | null, rx: number, tx: number): PhyRow {
  const limit = `≥ ${us(rx)} µs (TX ≥ ${us(tx)} µs)`;
  if (v === null) return na(id, label, 'µs', limit, 'none complete in the record');
  const grade = v < rx ? 'fail' : v < tx ? 'warn' : 'pass';
  const note = grade === 'warn' ? `receivers accept it; a transmitter should send ≥ ${us(tx)} µs` : undefined;
  return row(id, label, us(v), 'µs', limit, grade, note);
}

type Packet = { bStart: number; bEnd: number | null; mabEnd: number | null; slots: number[]; codes: number[]; errs: number };

// BREAKs and their MABs: a SPACE of at least a frame that the record does not cut at its start.
function findPackets(lv: Uint8Array, dt: number): Packet[] {
  const rs = runs(lv), min = (BREAK_DETECT_BITS * DMX.bit) / dt, out: Packet[] = [];
  rs.forEach((r, k) => {
    if (r.state !== 0 || r.start === 0 || r.end - r.start < min) return;
    const cut = r.end === lv.length, mab = rs[k + 1];
    const mabEnd = !cut && mab && mab.end < lv.length ? mab.end : null;
    out.push({ bStart: r.start, bEnd: cut ? null : r.end, mabEnd, slots: [], codes: [], errs: 0 });
  });
  return out;
}

// Characters of each packet, from the 250 kbit/s 8N2 decoder: those between its MAB and the next
// BREAK. The decoder's own break entries, and anything inside a BREAK or MAB, are left out.
function fillSlots(lv: Uint8Array, dt: number, ps: Packet[]) {
  const cfg = { baud: DMX.baud, bits: 8, parity: 'N', stop: 2, inverted: false, threshold: 0, hysteresis: 0 } as const;
  for (const b of decodeUart(lv, dt, cfg, 'dmx')) {
    const i = Math.round(b.t / dt), p = ps.findLast((x) => i >= x.bStart);
    if (!p || p.mabEnd === null || i < p.mabEnd || b.err === 'break') continue;
    p.slots.push(i); p.codes.push(b.value);
    if (b.err) p.errs++;
  }
}

function startRow(ps: Packet[]): PhyRow {
  const codes = [...new Set(ps.filter((p) => p.codes.length).map((p) => p.codes[0]))];
  const limit = '0x00 dimmer, 0xCC RDM';
  if (!codes.length) return na('start', 'START code', 'hex', limit, 'no slot after a MAB');
  const odd = codes.filter((c) => c !== 0x00 && c !== 0xcc);
  if (odd.length) return row('start', 'START code', odd[0], 'hex', limit, 'warn', `alternate START code ${odd.map(hex).join(', ')}`);
  const note = codes.length > 1 ? 'dimmer data and RDM' : codes[0] === 0xcc ? 'RDM' : 'dimmer data';
  return row('start', 'START code', codes[0], 'hex', limit, 'pass', note);
}

// Slot counts of the packets a next BREAK closes; the last one may be cut by the record end.
function slotRow(ps: Packet[]): PhyRow {
  const n = ps.slice(0, -1).filter((p) => p.codes.length).map((p) => p.codes.length - 1), limit = `1–${DMX.slotsMax}`;
  if (!n.length) return na('slots', 'Slots per packet', '', limit, 'no complete packet in the record');
  const lo = Math.min(...n), hi = Math.max(...n), errs = ps.reduce((s, p) => s + p.errs, 0);
  const grade = lo < 1 || hi > DMX.slotsMax ? 'fail' : errs ? 'warn' : 'pass';
  const note = `min ${lo}, max ${hi}${errs ? `; ${errs} framing errors` : ''}`;
  return row('slots', 'Slots per packet', hi, '', limit, grade, note);
}

function bitRow(fit: Fit | null): PhyRow {
  const limit = `${us(DMX.bit * (1 - DMX.bitTol)).toFixed(2)}–${us(DMX.bit * (1 + DMX.bitTol)).toFixed(2)} µs`;
  if (!fit) return na('bit', 'Bit time', 'µs', limit, 'no slot spans enough bits to fit the bit time');
  const dev = fit.bit / DMX.bit - 1, grade = Math.abs(dev) > DMX.bitTol ? 'fail' : 'pass';
  return row('bit', 'Bit time', us(fit.bit), 'µs', limit, grade, `${(dev * 100).toFixed(2)} % from 4 µs; median of ${fit.n} slots, each fitted over its whole frame`);
}

function refreshRow(ps: Packet[], dt: number): PhyRow {
  const limit = `break-to-break ≥ ${us(DMX.packetMin)} µs, ≤ ${DMX.linkLoss} s`;
  if (ps.length < 2) return na('refresh', 'Refresh rate', 'Hz', limit, 'record holds fewer than two packets: use a slower timebase');
  const per = ps.slice(1).map((p, k) => (p.bStart - ps[k].bStart) * dt);
  const lo = Math.min(...per), hi = Math.max(...per), mean = per.reduce((s, x) => s + x, 0) / per.length;
  const grade = lo < DMX.packetMin || hi > DMX.linkLoss ? 'fail' : 'pass';
  return row('refresh', 'Refresh rate', 1 / mean, 'Hz', limit, grade, `period ${us(lo).toFixed(0)}–${us(hi).toFixed(0)} µs`);
}

// MARK time after each character's stop bits: before the next slot, and before the next BREAK.
function gapRows(ps: Packet[], dt: number, bit: number): PhyRow[] {
  const frame = DMX_FRAME_BITS * bit, slot: number[] = [], mbb: number[] = [];
  ps.forEach((p, k) => {
    p.slots.slice(1).forEach((s, j) => slot.push(Math.max(0, (s - p.slots[j]) * dt - frame)));
    const next = ps[k + 1], last = p.slots.at(-1);
    if (next && last !== undefined) mbb.push(Math.max(0, (next.bStart - last) * dt - frame));
  });
  const limit = `< ${DMX.linkLoss} s`;
  const max = (id: string, label: string, xs: number[], none: string) => {
    if (!xs.length) return na(id, label, 'µs', limit, none);
    const m = Math.max(...xs);
    return row(id, label, us(m), 'µs', limit, m < DMX.linkLoss ? 'pass' : 'fail', 'longest in the record');
  };
  return [max('mbb', 'Mark before break', mbb, 'no complete packet in the record'), max('interslot', 'Inter-slot time', slot, 'fewer than two slots in a packet')];
}

// DMX512 timing per ANSI E1.11 on one line's Schmitt levels (1 = MARK).
export function dmxTiming(lv: Uint8Array, dt: number): { rows: PhyRow[]; packets: number } {
  const slow = slowRow(samplesPerBit(dt, DMX.baud));
  if (slow) return { rows: slow, packets: 0 };
  const ps = findPackets(lv, dt);
  if (!ps.length) {
    return { rows: [na('break', 'BREAK', 'µs', `≥ ${us(DMX.breakRx)} µs`, 'no BREAK in the record: is this DMX512? A packet repeats within 1 s, usually every ~23 ms')], packets: 0 };
  }
  fillSlots(lv, dt, ps);
  const minOf = (xs: number[]) => (xs.length ? Math.min(...xs) * dt : null);
  const brk = minOf(ps.filter((p) => p.bEnd !== null).map((p) => p.bEnd! - p.bStart));
  const mab = minOf(ps.filter((p) => p.mabEnd !== null).map((p) => p.mabEnd! - p.bEnd!));
  const fit = fitBit(lv, ps.flatMap((p) => p.slots), dt, DMX.bit);
  const rows = [
    rxTx('break', 'BREAK', brk, DMX.breakRx, DMX.breakTx), rxTx('mab', 'Mark after break', mab, DMX.mabRx, DMX.mabTx),
    bitRow(fit), startRow(ps), slotRow(ps), refreshRow(ps, dt), ...gapRows(ps, dt, fit?.bit ?? DMX.bit),
  ];
  return { rows, packets: ps.length };
}

// Start edges of characters on a line whose frame layout is unknown: a falling edge, then the next
// one searched from FIT_WINDOW_BITS on, so data edges inside a character never count as starts.
function charStarts(lv: Uint8Array, nb: number): number[] {
  const out: number[] = [];
  for (let i = 1; i < lv.length; i++) {
    if (lv[i - 1] !== 1 || lv[i] !== 0) continue;
    out.push(i);
    i += Math.ceil(FIT_WINDOW_BITS * nb) - 1;
  }
  return out;
}

// The line's bit rate against the nominal one, fitted like the DMX bit time.
export function serialLine(lv: Uint8Array, dt: number, nominalBaud: number): PhyRow[] {
  const slow = slowRow(samplesPerBit(dt, nominalBaud));
  if (slow) return slow;
  const limit = `±${BAUD_WARN * 100} % (fail beyond ±${BAUD_FAIL * 100} %)`;
  const fit = fitBit(lv, charStarts(lv, 1 / (nominalBaud * dt)), dt, 1 / nominalBaud);
  if (!fit) return [na('baud', 'Bit rate', 'baud', limit, 'no character spans enough bits to fit the bit rate')];
  const baud = 1 / fit.bit, dev = baud / nominalBaud - 1, a = Math.abs(dev);
  const grade = a > BAUD_FAIL ? 'fail' : a > BAUD_WARN ? 'warn' : 'pass';
  return [row('baud', 'Bit rate', baud, 'baud', limit, grade, `${dev >= 0 ? '+' : ''}${(dev * 100).toFixed(2)} % from ${nominalBaud}, median of ${fit.n} characters`)];
}

// Level of each Schmitt state: the median of the middle half of its runs, away from the edges.
function stateLevels(v: Float32Array, rs: Run[]): [low: number, high: number] {
  const by: number[][] = [[], []];
  for (const r of rs) {
    const q = (r.end - r.start) >> 2;
    for (let i = r.start + q; i < r.end - q; i++) by[r.state].push(v[i]);
  }
  return [by[0].length ? median(by[0]) : NaN, by[1].length ? median(by[1]) : NaN];
}

// 10–90 % time of one edge in samples (interpolated), or null when a crossing lies beyond w samples.
function edgeTime(v: Float32Array, i: number, from: number, to: number, w: number): number | null {
  const s = to > from ? 1 : -1, p10 = s * (from + 0.1 * (to - from)), p90 = s * (from + 0.9 * (to - from)), u = (k: number) => s * v[k];
  let k90 = i;
  while (k90 < Math.min(v.length, i + w) && u(k90) < p90) k90++;
  let k10 = i - 1;
  while (k10 > Math.max(0, i - w) && u(k10) > p10) k10--;
  if (k90 >= v.length || u(k90) < p90 || k10 < 0 || u(k10) > p10) return null;
  const t90 = k90 > 0 && u(k90 - 1) < p90 ? k90 - 1 + (p90 - u(k90 - 1)) / (u(k90) - u(k90 - 1)) : k90;
  const t10 = k10 + 1 < v.length && u(k10 + 1) > p10 ? k10 + (p10 - u(k10)) / (u(k10 + 1) - u(k10)) : k10;
  return t90 - t10;
}

function edgeRow(id: string, label: string, ts: number[], dt: number, bitS?: number): PhyRow {
  const limit = bitS ? `≤ ${(EDGE_MAX_UI * 100).toFixed(0)} % of a bit (${(EDGE_MAX_UI * bitS * 1e9).toFixed(0)} ns)` : '—';
  if (!ts.length) return na(id, label, 'ns', limit, 'no edge in the record');
  const t = median(ts);
  if (t < EDGE_MIN_SAMPLES) return na(id, label, 'ns', limit, 'edge faster than the sample rate');
  const ns = t * dt * 1e9, grade = bitS && t * dt > EDGE_MAX_UI * bitS ? 'warn' : 'pass';
  const note = ns < SCOPE_EDGE_NS ? 'under ~50 ns this is the scope\'s ~30 MHz bandwidth, not the line' : grade === 'warn' ? 'slow edges: long cable, heavy load or a slew-limited driver' : `median of ${ts.length} edges`;
  return row(id, label, ns, 'ns', limit, grade, note);
}

function edgeRows(v: Float32Array, rs: Run[], lvl: [number, number], dt: number, bitS?: number): PhyRow[] {
  const rise: number[] = [], fall: number[] = [];
  for (let k = 1; k < rs.length; k++) {
    const a = rs[k - 1], b = rs[k], w = Math.min(a.end - a.start, b.end - b.start) >> 1;
    const t = edgeTime(v, b.start, lvl[a.state], lvl[b.state], w);
    if (t !== null) (b.state ? rise : fall).push(t);
  }
  return [edgeRow('rise', 'Rise time 10–90 %', rise, dt, bitS), edgeRow('fall', 'Fall time 90–10 %', fall, dt, bitS)];
}

function swingRow(id: string, label: string, v: number): PhyRow {
  const a = Math.abs(v), limit = `≥ ${RX_MIN_V * 1000} mV (TX ≥ ${TX_MIN_V} V)`;
  if (!Number.isFinite(a)) return na(id, label, 'V', limit, 'state not seen in the record');
  const grade = a < RX_MIN_V ? 'fail' : a < TX_MIN_V ? 'warn' : 'pass';
  return row(id, label, a, 'V', limit, grade, grade === 'warn' ? 'below driver minimum, long cable or weak driver' : undefined);
}

// Levels and edges of the pair (a = Data+/A, b = Data−/B), or of one wire when b is null.
// bitS: the bit time, for grading the edges; without it they are only reported.
export function pairLevels(a: Float32Array, b: Float32Array | null, dt: number, bitS?: number): PhyRow[] {
  const v = b ? differential({ seq: 0, xinc: dt, volts: a }, { seq: 0, xinc: dt, volts: b }) : a;
  const th = autoLevels(v), rs = runs(levels(v, th.threshold, th.hysteresis, false)), lvl = stateLevels(v, rs);
  const edges = edgeRows(v, rs, lvl, dt, bitS);
  if (!b) {
    const note = 'single wire: the differential needs CH1 = Data+/A and CH2 = Data−/B';
    return [row('high', 'Level high', lvl[1], 'V', '—', 'na', note), row('low', 'Level low', lvl[0], 'V', '—', 'na', note), ...edges];
  }
  const cm = median(Float32Array.from(a.subarray(0, v.length), (x, i) => (x + b[i]) / 2));
  const cmRow = row('cm', 'Common mode', cm, 'V', `−${-CM_MIN}…+${CM_MAX} V`, cm >= CM_MIN && cm <= CM_MAX ? 'pass' : 'fail');
  return [swingRow('vmark', 'Vdiff MARK (A−B)', lvl[1]), swingRow('vspace', 'Vdiff SPACE (A−B)', lvl[0]), cmRow, ...edges];
}

export type PhyMode = 'dmx' | 'rs422' | 'rs232' | 'video';
export type PhyResult = { line: string; rows: PhyRow[] };

type Source = { line: string; v: Float32Array; dt: number; inverted: boolean; a: Float32Array; b: Float32Array | null };
// Both channels on: the pair CH1 − CH2. One on: that wire alone, CH2 taken as Data−/B (inverted).
function source(frames: Frame[]): Source {
  const a = frames.find((f) => f.ch === 0), b = frames.find((f) => f.ch === 1);
  if (a && b) return { line: 'CH1−CH2', v: differential(a, b), dt: a.xinc, inverted: false, a: a.volts, b: b.volts };
  const one = a ?? b;
  if (!one) throw new Error('No channel is on');
  return { line: a ? 'CH1 (A only)' : 'CH2 (B only, inverted)', v: one.volts, dt: one.xinc, inverted: !a, a: one.volts, b: null };
}

// Valid (error-free) 8N2 characters at 250 kbit/s: a line read with the wrong polarity has its stop
// bits as SPACE, so nearly every character is a framing error.
const dmxValid = (lv: Uint8Array, dt: number) =>
  decodeUart(lv, dt, { baud: DMX.baud, bits: 8, parity: 'N', stop: 2, inverted: false, threshold: 0, hysteresis: 0 }, 'pol').filter((x) => !x.err).length;

// Longest run of each state, the record-cut first and last runs included (that is where idle sits).
function longestRuns(lv: Uint8Array): [space: number, mark: number] {
  const m = [0, 0];
  for (const r of runs(lv)) m[r.state] = Math.max(m[r.state], r.end - r.start);
  return [m[0], m[1]];
}

// A swapped pair (A and B crossed, or the probe on B) reads every bit inverted. DMX: the other
// polarity decodes clearly more valid slots. Async serial: no character holds SPACE for more than
// start + 8 data + parity = 10 bits, so a SPACE run past SERIAL_SPACE_BITS that outlasts every MARK
// run is the idle line upside down (or a BREAK, which RS-422 deck and camera protocols never send).
const SERIAL_SPACE_BITS = 12;
const POL_MIN_CHARS = 4;
function reversed(lv: Uint8Array, dt: number, mode: PhyMode, baud: number): boolean {
  const flip = lv.map((x) => 1 - x);
  if (mode === 'dmx') {
    const ok = dmxValid(lv, dt), alt = dmxValid(flip, dt);
    return alt >= POL_MIN_CHARS && alt > 2 * ok;
  }
  const [space, mark] = longestRuns(lv);
  return space > (SERIAL_SPACE_BITS / baud) / dt && space > mark;
}

// The BREAK and MAB of each packet on a full record, for the RDM timing check (rdmtiming.ts): the
// protocol layer sees a BREAK as one byte with no length. t: the BREAK's start, on the record's
// time axis the serial decoder also uses. Read like phyCheck (pair or one wire, polarity fixed).
// null when the line is idle or the record too slow to time a BREAK.
export type DmxBreak = { t: number; breakS: number; mabS: number };
export function dmxBreaks(frames: Frame[]): DmxBreak[] | null {
  const { v, dt, inverted } = source(frames), th = autoLevels(v);
  if (th.hysteresis < 0.1 * MIN_SWING || slowNote(samplesPerBit(dt, DMX.baud))) return null;
  let lv = levels(v, th.threshold, th.hysteresis, inverted);
  if (reversed(lv, dt, 'dmx', DMX.baud)) lv = lv.map((x) => 1 - x);
  return findPackets(lv, dt).flatMap((p) =>
    (p.bEnd !== null && p.mabEnd !== null ? [{ t: p.bStart * dt, breakS: (p.bEnd - p.bStart) * dt, mabS: (p.mabEnd - p.bEnd) * dt }] : []));
}

// TIA-232-F: a driver gives ±5…±15 V, a receiver switches at ±3 V; slew at most 30 V/µs.
const RS232_DRV_MIN = 5, RS232_DRV_MAX = 15, RS232_THR = 3, RS232_SLEW_MAX = 30e6;

// Median time of the −3 V…+3 V transitions (either direction), in seconds; null if there is none.
function rs232Transit(v: Float32Array, dt: number): { t: number; n: number } | null {
  const ts: number[] = [];
  let lastLow = -1, lastHigh = -1;
  for (let i = 0; i < v.length; i++) {
    if (v[i] <= -RS232_THR) { lastLow = i; if (lastHigh >= 0) { ts.push((i - lastHigh) * dt); lastHigh = -1; } }
    else if (v[i] >= RS232_THR) { lastHigh = i; if (lastLow >= 0) { ts.push((i - lastLow) * dt); lastLow = -1; } }
  }
  return ts.length ? { t: median(ts), n: ts.length } : null;
}

// One wire against signal ground: MARK is negative, SPACE positive (an inverted UART). Pure rows; the
// TTL verdict comes first, since a 0/3.3/5 V UART is the usual field fault.
function rs232Rows(v: Float32Array, dt: number, baud: number): PhyRow[] {
  const { mn, mx } = (() => { let a = Infinity, b = -Infinity; for (const x of v) { if (x < a) a = x; if (x > b) b = x; } return { mn: a, mx: b }; })();
  if (mn >= -0.5 && mx <= 5.5) {
    const mid = (mn + mx) / 2;
    const hint = mid > 1.5 && mid < 3.5 && mx - mn > 2 ? ' One wire swinging around 2.5 V looks like one side of an RS-422/485 pair: use the RS-422 check with both probes.' : '';
    return [row('ttl', 'Line type', null, '', 'RS-232: ±5…±15 V', 'fail', `This is a TTL/CMOS UART, not RS-232: both levels lie in 0…5.5 V (MARK = high).${hint}`)];
  }
  const slow = slowRow(samplesPerBit(dt, baud));
  if (slow) return slow;
  const th = { threshold: 0, hysteresis: 2 * RS232_THR };
  let lv = levels(v, th.threshold, th.hysteresis, true); // MARK (negative) reads as 1
  const rows: PhyRow[] = [];
  if (reversed(lv, dt, 'rs422', baud)) {
    lv = lv.map((x) => 1 - x);
    rows.push(row('polarity', 'Polarity', null, '', 'MARK = negative', 'fail', 'line idles positive: TxD and RxD swapped, or an inverting driver in the path'));
  }
  const pos = Float32Array.from(v.filter((x) => x > 0)), neg = Float32Array.from(v.filter((x) => x < 0));
  const level = (id: string, label: string, x: number, sign: 1 | -1) => {
    const a = Math.abs(x), okSign = x * sign > 0;
    const grade: Grade = !okSign || a < RS232_DRV_MIN || a > RS232_DRV_MAX ? 'fail' : 'pass';
    return row(id, label, x, 'V', `${sign > 0 ? '+' : '−'}${RS232_DRV_MIN}…${sign > 0 ? '+' : '−'}${RS232_DRV_MAX} V`, grade,
      grade === 'fail' ? (a >= RS232_THR && a < RS232_DRV_MIN ? 'below the driver minimum, though a receiver still switches at ±3 V' : a > RS232_DRV_MAX ? 'above ±15 V: out of range' : undefined) : undefined);
  };
  rows.push(level('vmark', 'V MARK', neg.length ? median(neg) : NaN, -1), level('vspace', 'V SPACE', pos.length ? median(pos) : NaN, 1));
  const tr = rs232Transit(v, dt);
  if (tr) {
    const slew = 2 * RS232_THR / tr.t, bit = 1 / baud, lim = Math.min(0.04 * bit, 1e-3);
    rows.push(row('slew', 'Slew rate', slew / 1e6, 'V/µs', '≤ 30 V/µs', slew > RS232_SLEW_MAX ? 'fail' : 'pass', `${(tr.t * 1e6).toFixed(2)} µs between −3 V and +3 V, median of ${tr.n} edges`));
    rows.push(row('transit', 'Transition time', tr.t * 1e6, 'µs', `≤ 4 % of a bit (${(lim * 1e6).toFixed(1)} µs)`, tr.t > lim ? 'fail' : 'pass'));
  } else rows.push(na('slew', 'Slew rate', 'V/µs', '≤ 30 V/µs', 'no −3 V…+3 V transition in the record'));
  return rows;
}

// Analog composite sync (#10): sync width, line period and sync amplitude against SD standards. The
// scope's ~30 MHz bandwidth cannot judge tri-level edges, burst phase, SCH or jitter, and says so.
const SD_LINES: [name: string, periodS: number][] = [['625/50 (PAL)', 64e-6], ['525/60 (NTSC)', 1 / 15734.264]];
const percentile = (v: Float32Array, q: number) => { const s = Float32Array.from(v).sort(); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

function videoRows(v: Float32Array, dt: number): PhyRow[] {
  const caveat = na('bandwidth', 'Not checked', '', '', 'The scope bandwidth (~30 MHz) cannot judge tri-level edges, burst phase, SCH or jitter; this is the SD sync timing and amplitude only');
  const tip = percentile(v, 0.01);
  const near = v.filter((x) => x >= tip + 0.15 && x <= tip + 0.45);
  if (!near.length) return [na('sync', 'Sync', '', '', 'no sync tip and blanking level found: is a composite video signal connected (75 Ω)?'), caveat];
  const blank = median(near), amp = blank - tip, th = (blank + tip) / 2;
  // Runs below the half-amplitude line: normal sync pulses are 2…8 µs; broad pulses and the video are skipped.
  const widths: number[] = [], starts: number[] = [];
  for (let i = 1, from = -1; i < v.length; i++) {
    if (v[i] < th && v[i - 1] >= th) from = i;
    else if (v[i] >= th && v[i - 1] < th && from >= 0) {
      const w = (i - from) * dt;
      if (w > 2e-6 && w < 8e-6) { widths.push(w); starts.push(from * dt); }
      from = -1;
    }
  }
  if (widths.length < 3) return [na('sync', 'Sync', '', '', 'fewer than three sync pulses in the record: use a longer timebase (about 3 lines or more)'), caveat];
  const periods = starts.slice(1).map((t, i) => t - starts[i]).filter((p) => p > 10e-6 && p < 100e-6);
  const rows: PhyRow[] = [];
  const w = median(widths), wErr = Math.abs(w - 4.7e-6);
  rows.push(row('syncw', 'Sync width (50 %)', w * 1e6, 'µs', '4.7 ± 0.2 µs', wErr <= 0.2e-6 + dt ? 'pass' : wErr <= 0.5e-6 + dt ? 'warn' : 'fail'));
  if (periods.length) {
    const hp = median(periods), [std, nom] = SD_LINES.reduce((a, b) => (Math.abs(b[1] - hp) < Math.abs(a[1] - hp) ? b : a));
    const rel = Math.abs(hp - nom) / nom, tol = Math.max(0.002, 2 * dt / nom);
    rows.push(row('hperiod', 'Line period', hp * 1e6, 'µs', `${(nom * 1e6).toFixed(3)} µs (${std})`, rel <= tol ? 'pass' : rel <= 0.01 ? 'warn' : 'fail', `nearest standard: ${std}, ${(100 * (hp / nom - 1)).toFixed(2)} % off, median of ${periods.length} lines`));
  }
  rows.push(row('syncamp', 'Sync amplitude', amp * 1000, 'mV', '300 mV (PAL) / 286 mV (NTSC), ±10 %', Math.abs(amp - 0.3) <= 0.03 ? 'pass' : Math.abs(amp - 0.3) <= 0.06 ? 'warn' : 'fail', 'terminate the line with 75 Ω: an unterminated source reads double'));
  return [...rows, caveat];
}

export function phyCheck(frames: Frame[], mode: PhyMode, baud = 38400): PhyResult {
  if (mode === 'video') {
    const one = frames.find((f) => f.ch === 0) ?? frames.find((f) => f.ch === 1);
    if (!one) throw new Error('No channel is on');
    return { line: `CH${one.ch + 1} (composite)`, rows: videoRows(one.volts, one.xinc) };
  }
  if (mode === 'rs232') {
    const one = frames.find((f) => f.ch === 0) ?? frames.find((f) => f.ch === 1);
    if (!one) throw new Error('No channel is on');
    return { line: `CH${one.ch + 1} (vs GND)`, rows: rs232Rows(one.volts, one.xinc, baud) };
  }
  const { line, v, dt, inverted, a, b } = source(frames), th = autoLevels(v);
  // Under RS-485's 200 mV receiver threshold a real line fails anyway; the decoder can't read it either.
  if (th.hysteresis < 0.1 * MIN_SWING) return { line, rows: [na('idle', 'No traffic', '', '—', `${line} swings under ${MIN_SWING} V: idle, unconnected, or below the RS-485 receiver threshold`)] };
  let lv = levels(v, th.threshold, th.hysteresis, inverted);
  const pol: PhyRow[] = [];
  if (reversed(lv, dt, mode, baud)) {
    // Grade the timing as the receiver would see it after fixing the wiring.
    lv = lv.map((x) => 1 - x);
    pol.push(row('polarity', 'Polarity', null, '', 'MARK = A > B', 'fail', b ? 'line reads inverted: A and B are swapped (at the probes or in the cable)' : 'line reads inverted: is the probe on B (Data−)?'));
  }
  const timing = mode === 'dmx' ? dmxTiming(lv, dt).rows : serialLine(lv, dt, baud);
  if (timing[0]?.id === 'slow') return { line, rows: timing };
  return { line, rows: [...pol, ...timing, ...pairLevels(a, b, dt, mode === 'dmx' ? DMX.bit : 1 / baud)] };
}

// The measured value as the table shows it: four significant digits, whole numbers from 1000 up.
export function phyValue(r: PhyRow): string {
  if (r.value === null) return '—';
  if (r.unit === 'hex') return hex(r.value);
  const n = Math.abs(r.value) >= 1000 ? r.value.toFixed(0) : r.value.toPrecision(4);
  return r.unit ? `${n} ${r.unit}` : n;
}
