// Captured frames and where they sit on screen: trigger-relative time, the column walks and interpolation that
// drawing and persistence share, X-Y, MATH and references. Pure, no device access.
// PEAK frames (WAV:POIN:MODE PEAK) carry each bucket's min and max in lo/hi; volts is then their
// midpoint, good for drawing levels but not for spectra. MEAN frames (WAV:POIN:MODE MEAN, `mean`) carry the same
// lo/hi and the meter's bucket mean in volts (its HD mean).
// `win` and `scale` say where a device frame sits in its record (samples first…end − 1, `interval`
// seconds apart) and how its bytes became volts: enough to read the same window again. The screen spans
// `len` samples from `start` (fractional on a sparse screen, see screenWindow).
import { isRolling, type Reduction } from './device';

export type RecordWindow = { first: number; end: number; interval: number; start: number; len: number };
type Scale = { yinc: number; zero: number; yref: number }; // volts = (byte − yref − zero) · yinc
export type Frame = {
  ch: 0 | 1; seq: number; xinc: number; xorig: number; volts: Float32Array; lo?: Float32Array; hi?: Float32Array; mean?: boolean;
  win?: RecordWindow; scale?: Scale;
  screen?: number; clipped?: boolean; // full-rate FFT data: samples across the screen; any on an ADC rail
};

// The frame's record has a trigger: its index (−origin0 / interval, from the frame's own window) is past 0,
// rounding dust aside (screenWindow's test). Without a window: unknown, taken as none.
export const triggered = (f: Frame) => !!f.win && Math.round((f.win.first * f.win.interval - f.xorig) / f.win.interval) > 0;

// Where an untriggered record is placed as if triggered: its pretrigger point, where the firmware puts a triggered
// record's trigger (trigger_record.cpp: (N − 1)·‰/1000, floored). `pos`: TRIG:POS in %.
export const pretrigIdx = (samples: number, pos: number) => Math.floor(((samples - 1) * Math.round(pos * 10)) / 1000);

// Seconds from frame f's time 0 to its trigger point: 0 when triggered (xorigin is trigger-relative); untriggered
// (xorigin 0, time 0 = the record's start) the pretrigger point of its `samples`-long record. References keep
// trigger-relative time, so they line up only after this shift.
export function trigShift(f: Frame, samples: number, pos: number) {
  return f.win && !triggered(f) ? f.xorig + (pretrigIdx(samples, pos) - f.win.first) * f.win.interval : 0;
}

// The time of point i: a PEAK bucket's at the centre of its samples, (stride − 1) / 2 past its first. WAV:VIEW? sends
// pairs even for 1-sample buckets: those must land on their sample, as a WAV:FRAM? sample does (stopped zoom).
export function pointTime(f: Frame, i: number) {
  const interval = f.win?.interval ?? f.xinc / 2; // no window: a 2-sample bucket, as drawn before
  return f.xorig + i * f.xinc + (f.lo || f.mean ? (f.xinc - interval) / 2 : 0);
}

// The scope settings that place a frame in time on the plot.
type TimeView = Parameters<typeof isRolling>[0] & { trig: { pos: number } };

// A rolling record has no trigger. A stopped one under Roll settings (Auto, Stop after a Single) keeps its
// trigger and is placed by it, as on the device (bench 0.30.0).
export const rolls = (s: TimeView, f: Frame, rollTb: number) => isRolling(s, rollTb) && !triggered(f);

// The time span across the plot: the frame's own window. Roll (Auto, ≥ 200 ms/div) fills from the
// right: a record still shorter than the screen ends at its right edge, at the real timebase, as on the device.
// No frame: time 0 (the trigger) at the trigger point, where a frame would put it (references still show).
// Zoomed: the zoom's window, so a step redraws the frames held at once, until its own read arrives.
export function timeWindow(s: TimeView, f0: Frame | undefined, zoom: { start: number; len: number } | null, rollTb: number) {
  const screen = 10 * s.tb;
  if (!f0) return { t0: -(s.trig.pos / 100) * screen, span: screen };
  const fspan = f0.xinc * f0.volts.length, w = f0.win;
  if (rolls(s, f0, rollTb) && fspan < screen) return { t0: f0.xorig + fspan - screen, span: screen };
  const v = zoom ?? w;
  return w && v ? { t0: f0.xorig + (v.start - w.first) * w.interval, span: v.len * w.interval } : { t0: f0.xorig, span: fspan };
}

// Samples wider apart than a column (undecimated) are joined (eachJoinedPoint); otherwise min/max of the samples
// (or PEAK buckets) per column (eachColumn). A reference keeps its points, so zoomed in past them it is joined too:
// as columns, a PEAK bucket holding an edge would fill its whole width from min to max (owner bench 0.38.0).
export const joins = (f: Frame, span: number, W: number, ref = false) =>
  (ref || (!!f.win && f.xinc < 1.5 * f.win.interval)) && (f.xinc / span) * W > 1;

// Each of W columns across t0…t0 + span: the min and max of the samples (PEAK: of lo and hi) under it.
export function eachColumn(f: Frame, W: number, t0: number, span: number, fn: (x: number, mn: number, mx: number) => void) {
  const lo = f.lo ?? f.volts, hi = f.hi ?? f.volts, n = lo.length;
  for (let x = 0; x < W; x++) {
    const i0 = Math.max(0, Math.floor((t0 + (x / W) * span - f.xorig) / f.xinc));
    const i1 = Math.min(n, Math.ceil((t0 + ((x + 1) / W) * span - f.xorig) / f.xinc));
    if (i1 <= 0 || i0 >= n) continue;
    let mn = Infinity, mx = -Infinity;
    for (let i = i0, end = Math.max(i1, i0 + 1); i < end; i++) { if (lo[i] < mn) mn = lo[i]; if (hi[i] > mx) mx = hi[i]; }
    fn(x, mn, mx);
  }
}

// The points of a joined trace in order (x in columns of W): those on screen and one past each edge, a point every
// ~2 columns between them for Sinc/Spline (interpAt). A PEAK bucket is its min then its max at its centre; WAV:VIEW?
// pairs of one sample each are samples (volts = their mean).
// ponytail: the data read ends one sample past the screen, so the edge gaps narrow to Spline/Linear where the meter
// (whole record) draws Sinc; pad the read and trim every consumer (measurements, FFT, MATH) to the screen if it shows.
export function eachJoinedPoint(f: Frame, W: number, t0: number, span: number, interp: Interp, fn: (x: number, v: number) => void) {
  const n = f.volts.length, x = (i: number) => ((pointTime(f, i) - t0) / span) * W;
  const first = Math.max(0, Math.floor((t0 - f.xorig) / f.xinc) - 1), end = Math.min(n, Math.ceil((t0 + span - f.xorig) / f.xinc) + 1);
  const { lo, hi } = f, buckets = lo && hi && !(f.win && f.xinc < 1.5 * f.win.interval);
  for (let i = first; i < end; i++) {
    if (buckets) { fn(x(i), lo[i]); fn(x(i), hi[i]); continue; }
    const x0 = x(i);
    fn(x0, f.volts[i]);
    if (interp === 'linear' || i + 1 >= end) continue;
    const dx = x(i + 1) - x0, steps = Math.ceil(dx / 2);
    for (let k = 1; k < steps; k++) fn(x0 + (dx * k) / steps, interpAt(f.volts, i, k / steps, interp));
  }
}

export function extent(v: Float32Array) {
  let mn = Infinity, mx = -Infinity;
  // Indexed: for-of over a typed array is several times slower, and this runs on 65 536 samples.
  for (let i = 0; i < v.length; i++) { const x = v[i]; if (x < mn) mn = x; if (x > mx) mx = x; }
  return { mn, mx };
}

// X-Y (the meter's ui/scope/xy.cpp): CH1 on x over 10 divisions, CH2 on y over 8, each 0 V offsetDiv from the
// centre. Position along `px` pixels = at + volts · perV (y counts up from the bottom).
export const xyAxis = (vdiv: number, offsetDiv: number, px: number, divs: number) =>
  ({ at: px / 2 + (offsetDiv * px) / divs, perV: px / divs / vdiv });

// The X-Y value at the pointer: the sample nearest (px, py) in canvas pixels (within maxPx, else null) picks the place
// on the curve, and it and its time neighbours (±k samples) are averaged. One sample flickers by ±1 ADC step (±2
// for a difference such as CH1 − CH2, owner bench 2026-12-13): neighbours in time share the place with independent
// noise, so the mean doesn't lean toward the side of the band the pointer is on (a pixel radius would). y counts
// down from the top. ponytail: a fixed ±k, ~1/128 of a sweep at 8192 points; fewer points (wireless) see more of it.
const MEAN_K = 8;
export function meanNear(vx: ArrayLike<number>, vy: ArrayLike<number>, ax: { at: number; perV: number }, ay: { at: number; perV: number }, H: number, px: number, py: number, maxPx: number, k = MEAN_K) {
  let best = -1, d2 = maxPx * maxPx;
  for (let i = 0; i < vx.length; i++) {
    const dx = ax.at + vx[i] * ax.perV - px, dy = H - (ay.at + vy[i] * ay.perV) - py, d = dx * dx + dy * dy;
    if (d <= d2) { d2 = d; best = i; }
  }
  if (best < 0) return null;
  const lo = Math.max(0, best - k), hi = Math.min(vx.length - 1, best + k), n = hi - lo + 1;
  let sx = 0, sy = 0;
  for (let i = lo; i <= hi; i++) { sx += vx[i]; sy += vy[i]; }
  return { x: sx / n, y: sy / n, n };
}
// V ÷ A at an X-Y point; NaN while |A| is under `floor` (one ADC step of current: a ratio there is noise).
export const xyRatio = (volts: number, amps: number, floor: number) => (Math.abs(amps) < floor ? NaN : volts / amps);
// ADC counts a division (WAV:PRE? yinc 37.5 mV at 1 V/div, ZT703S), for the current floor of MATH ÷ R.
export const ADC_PER_DIV = 26.7;

// CH1 and CH2 of one acquisition, sample for sample. Frames of two records never pair, nor PEAK frames (a
// bucket's midpoint is no sample: the frame read before X-Y was switched on).
export function xyPair(frames: Frame[]): [Frame, Frame] | null {
  const x = frames.find((f) => f.ch === 0), y = frames.find((f) => f.ch === 1);
  return x && y && !x.lo && !y.lo && x.seq === y.seq && x.volts.length === y.volts.length ? [x, y] : null;
}

// An X-Y axis: the values it plots, its scale a division and its offset (divisions). MATH comes from the same
// pair as the channels, so a pass that doesn't pair keeps every axis on one acquisition. null: MATH not available.
export type XySrc = 'CH1' | 'CH2' | 'MATH';
type XyAxisData = { v: Float32Array; scale: number; offsetDiv: number };
export function xySource(pair: [Frame, Frame], src: XySrc, ch: readonly { scale: number; offsetDiv: number }[],
  math: { op: MathOp; scale: number; offsetDiv: number; r: number } | null): XyAxisData | null {
  if (src !== 'MATH') { const i = src === 'CH1' ? 0 : 1; return { v: pair[i].volts, ...ch[i] }; }
  return math && { v: xyMath(pair, math.op, math.r), scale: math.scale, offsetDiv: math.offsetDiv };
}
// One slot: every redraw of a held pair (and a MATH-vs-MATH plot's second axis) reuses it.
let xyMathOf: { a: Frame; b: Frame; op: MathOp; r: number; v: Float32Array } | null = null;
function xyMath([a, b]: [Frame, Frame], op: MathOp, r: number) {
  const c = xyMathOf;
  if (c?.a !== a || c.b !== b || c.op !== op || c.r !== r) xyMathOf = { a, b, op, r, v: mathFrame(a, b, op, r).volts };
  return xyMathOf!.v;
}

// MATH (the meter's ui/scope/source.cpp combines per sample too): CH1 op CH2 on the pair's own time axis.
// Samples only (xyPair): the min of a sum is not the sum of the mins. `ch` stays CH1's: unused by draw and measure.
export type MathOp = 'ADD' | 'SUB' | 'MUL';
const COMBINE: Record<MathOp, (x: number, y: number) => number> = { ADD: (x, y) => x + y, SUB: (x, y) => x - y, MUL: (x, y) => x * y };
// r: ÷ R (Ω), so CH1−CH2 over a series resistor reads its current (A), CH1×CH2 ÷ R power (W).
export function mathFrame(a: Frame, b: Frame, op: MathOp, r = 1): Frame {
  const f = COMBINE[op], volts = new Float32Array(a.volts.length);
  for (let i = 0; i < volts.length; i++) volts[i] = f(a.volts[i], b.volts[i]) / r;
  return { ch: a.ch, seq: a.seq, xinc: a.xinc, xorig: a.xorig, win: a.win, volts };
}

// MATH scale a division: 1-2-5 over 1 µ…1 k (µ for ÷ R: 1 V ÷ 1 MΩ = 1 µA). Never sent, so not the firmware's VDIV_MV list.
export const MATH_SCALES = [...[-6, -5, -4, -3, -2, -1, 0, 1, 2].flatMap((e) => [1, 2, 5].map((m) => +(m * 10 ** e).toPrecision(1))), 1000];
export const mathUnit = (op: MathOp | 'OFF', perR: boolean) => (op === 'MUL' ? (perR ? 'W' : 'V²') : perR ? 'A' : 'V');
export const mathScaleNear = (x: number) =>
  MATH_SCALES.reduce((best, s) => (Math.abs(Math.log(s / x)) < Math.abs(Math.log(best / x)) ? s : best));

export type Refs = readonly [Frame | null, Frame | null]; // R1 (CH1's scale), R2 (CH2's)
// Drawing between samples, as the meter's ui/scope/interpolation.cpp: Sinc is an 8-tap Lanczos (a = 4, taps
// −3…+4, each phase's weights summing to 1, 65 phases), Spline a Catmull-Rom cubic (−1…+2). Where the taps run
// past the samples (the edges of the data read) Sinc narrows to Spline, Spline to Linear.
export const INTERPS = ['linear', 'sinc', 'spline'] as const;
export type Interp = (typeof INTERPS)[number];
let sincTable: Float64Array | null = null; // 65 phases × 8 taps
function sincWeights() {
  if (sincTable) return sincTable;
  sincTable = new Float64Array(65 * 8);
  for (let p = 0; p <= 64; p++) {
    let sum = 0;
    for (let k = 0; k < 8; k++) {
      const x = k - 3 - p / 64;
      sincTable[p * 8 + k] = Math.abs(x) < 1e-12 ? 1 : (Math.sin(Math.PI * x) * Math.sin((Math.PI * x) / 4)) / ((Math.PI * Math.PI * x * x) / 4);
      sum += sincTable[p * 8 + k];
    }
    for (let k = 0; k < 8; k++) sincTable[p * 8 + k] /= sum;
  }
  return sincTable;
}

// The value t (0…1) of the way from sample i to sample i + 1.
export function interpAt(v: Float32Array, i: number, t: number, mode: Interp) {
  if (mode === 'sinc' && i >= 3 && i + 4 < v.length) {
    const w = sincWeights(), p = Math.round(t * 64) * 8;
    let s = 0;
    for (let k = 0; k < 8; k++) s += w[p + k] * v[i - 3 + k];
    return s;
  }
  if (mode !== 'linear' && i >= 1 && i + 2 < v.length) {
    const t2 = t * t, t3 = t2 * t;
    return 0.5 * ((-t + 2 * t2 - t3) * v[i - 1] + (2 - 5 * t2 + 3 * t3) * v[i] + (t + 4 * t2 - 3 * t3) * v[i + 1] + (t3 - t2) * v[i + 2]);
  }
  return v[i] + (v[i + 1] - v[i]) * t;
}

// Display → Samples (FW.mean): Peak draws a MEAN frame's lo/hi, HD mean its bucket means; Auto picks per channel by
// the meter's own rule (adaptive_choice.hpp, GitHub #215), ported below.

// The frame as drawn: HD mean drops lo/hi, so the column walks draw `volts` (the means) at bucket centres.
export const shownAs = (f: Frame, r: Reduction): Frame => (f.mean && r !== 'PEAK' ? { ...f, lo: undefined, hi: undefined } : f);

// One channel's Auto choice, kept from record to record. noise: the median bucket span; band: the screen's
// high − low; excursion: the largest bucket span minus its own trend; all in ADC codes. Peak at once when a
// record fails the rule; Mean only after CLEAN records in a row pass it with a margin and `hold` ms since the last
// Peak. `hold` doubles (to MAX_HOLD) when Mean falls back to Peak soon after, so rare outliers switch rarely.
const CLEAN = 8, HOLD = 1500, MAX_HOLD = 24000;
export class AutoChoice {
  mean = false; private valid = false; private clean = 0; private peakAt = 0; private meanAt = 0; private hold = HOLD;
  reset() { this.valid = false; this.mean = false; this.clean = 0; }
  update(noise: number, band: number, excursion: number, fresh: boolean, now: number) {
    const margin = noise ? Math.max(2, Math.trunc(noise / 4)) : 0; // a flat trace has no edge to keep off
    const keep = 2 * noise <= band && excursion <= 2 * noise + 4;
    const clear = 2 * noise + margin <= band && excursion + margin <= 2 * noise + 4;
    if (!this.valid) {
      Object.assign(this, { valid: true, mean: clear, clean: 0, peakAt: now, meanAt: now, hold: HOLD });
      return this.mean;
    }
    if (!fresh) return this.mean;
    if (!keep) {
      if (this.mean) this.hold = now - this.meanAt < 8 * this.hold ? Math.min(2 * this.hold, MAX_HOLD) : HOLD;
      Object.assign(this, { mean: false, clean: 0, peakAt: now });
      return false;
    }
    if (this.mean) return true;
    this.clean = clear ? Math.min(this.clean + 1, CLEAN) : 0;
    if (this.clean >= CLEAN && now - this.peakAt >= this.hold) Object.assign(this, { mean: true, meanAt: now });
    return this.mean;
  }
}

// The rule's inputs from a MEAN frame's buckets. ponytail: the meter measures its pixel columns and each column's
// first/last sample; the panel has ~1024 buckets and no first/last, so they are taken as the neighbours' means
// clamped into the bucket (a step or ramp: its whole span, as the meter's |last − first|; a lone pulse: none of it).
// Auto can switch a little apart from the meter's screen; port the columns if that shows.
export function autoInputs(f: Frame) {
  const { lo, hi, volts: m, scale } = f;
  if (!lo || !hi || !scale) return null;
  const n = lo.length, code = (v: number) => v / scale.yinc, spans = new Float32Array(n);
  const edge = (i: number, j: number) => Math.min(hi[i], Math.max(lo[i], m[j]));
  let mn = Infinity, mx = -Infinity, excursion = 0;
  for (let i = 0; i < n; i++) {
    spans[i] = code(hi[i] - lo[i]);
    if (lo[i] < mn) mn = lo[i];
    if (hi[i] > mx) mx = hi[i];
    if (i > 0 && i < n - 1) excursion = Math.max(excursion, spans[i] - Math.abs(code(edge(i, i + 1) - edge(i, i - 1)))); // an end bucket has no neighbour to tell an edge
  }
  spans.sort();
  return { noise: Math.round(spans[n >> 1]), band: Math.round(code(mx - mn)), excursion: Math.round(excursion) };
}
