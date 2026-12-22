// The scope's browser-side measurements (the fallback before firmware 0.21.9's WAV:MEAS?, plus rise time,
// pulse widths and CH2-vs-CH1 phase) and the readout statistics. Pure.
// The device's readout set (WAV:MEAS? order, SCPI_DESKTOP.md) plus rise time and pulse widths, which only
// the browser computes. NaN = not measured. pt: the measured frame's time per point, what a width is
// precise to (a PEAK column holding an edge reads 50 % wherever in it the edge is). src: EDGE/SPEC/CNT/CNT? from the device, HOST when computed here.
// phase, delay: CH2 against CH1 (phaseDelay), only on CH2's.
import { extent, type Frame } from './frame';
import { wrap180 } from './bodeMath';
import { addRun, emptyRun, type RunStats } from './stats';

export type Meas = {
  freq: number; period: number; vpp: number; amp: number; top: number; base: number; max: number; min: number;
  mean: number; rms: number; acRms: number; duty: number; edges: number; rise: number; pwid: number; nwid: number;
  pt: number; clipped: boolean; src: string; phase: number; delay: number;
};

// Where a readout was measured, on its frame's time axis (s, as xorig) and in its volts: rise from its 10 % to its
// 90 % crossing (v0/v1 those levels), a width over the first complete pulse of its level (v0 = v1 = 50 %). null:
// not measured. Level readouts need none: their value is their place (LEVEL_LINES).
type MarkSpan = { t0: number; t1: number; v0: number; v1: number };
export type Marks = Record<'rise' | 'pwid' | 'nwid', MarkSpan | null>;
// The readouts with markers on the trace: these at the lines of their values, rise and widths at their Marks.
// Frequency, period and duty have none: the meter doesn't say which edges it used.
export const LEVEL_LINES: Partial<Record<MeasKey, ('max' | 'min' | 'top' | 'base' | 'mean' | 'rms')[]>> = {
  vpp: ['max', 'min'], amp: ['top', 'base'], top: ['top'], base: ['base'], mean: ['mean'], rms: ['rms'], max: ['max'], min: ['min'],
};
export const hasMarks = (k: string): k is MeasKey => k in LEVEL_LINES || k === 'rise' || k === 'pwid' || k === 'nwid';

// SPEC: estimated from the spectrum; CNT?: an approximate hardware count (0.22.0, upstream #171). CNT is exact.
export const approxFreq = (src: string) => src === 'SPEC' || src === 'CNT?';

export const MEAS_KEYS = ['freq', 'period', 'vpp', 'max', 'min', 'amp', 'top', 'base', 'mean', 'rms', 'acRms', 'duty', 'edges', 'rise', 'pwid', 'nwid', 'phase', 'delay'] as const;
export type MeasKey = (typeof MEAS_KEYS)[number];

// Statistics per `${ch}:${key}` (ch 2: MATH). `skipped`: readings left out, not measured (NaN) or read while the ADC
// clipped; frequency, period, duty and edges stand through a clip, as the device marks them.
export type MeasStat = { run: RunStats; skipped: number };
const CLIP_SAFE: ReadonlySet<MeasKey> = new Set(['freq', 'period', 'duty', 'edges']);

export function addMeas(stats: Map<string, MeasStat>, ch: 0 | 1 | 2, m: Meas) {
  for (const k of MEAS_KEYS) {
    const id = `${ch}:${k}`, s = stats.get(id) ?? { run: emptyRun(), skipped: 0 }, v = m[k];
    const ok = Number.isFinite(v) && (!m.clipped || CLIP_SAFE.has(k));
    stats.set(id, ok ? { run: addRun(s.run, v), skipped: s.skipped } : { run: s.run, skipped: s.skipped + 1 });
  }
}

// Rising crossings of `mid`, with hysteresis so noise on a slow edge counts once.
function risingEdges(v: Float32Array, mid: number, hyst: number): number[] {
  const rises: number[] = [];
  let armed = false;
  for (let i = 0; i < v.length; i++) {
    if (v[i] < mid - hyst) armed = true;
    else if (armed && v[i] > mid + hyst) { armed = false; rises.push(i); }
  }
  return rises;
}

// Where the edge at index a crosses `lo` and `hi` (10–90 % rise), in samples, both interpolated (whole samples
// read about one sample long). null when the window cuts the edge.
function riseSpan(v: Float32Array, a: number, lo: number, hi: number): [number, number] | null {
  let i0 = a, i1 = a;
  while (i0 > 0 && v[i0] > lo) i0--;
  while (i1 < v.length - 1 && v[i1] < hi) i1++;
  if (v[i0] > lo || v[i1] < hi) return null;
  const at = (i: number, level: number) => i + (level - v[i]) / (v[i + 1] - v[i]);
  return [at(i0, lo), at(i1 - 1, hi)];
}

// Where the trace crossed `mid` before sample i, interpolated: back to the last sample on the other side
// (bounded by the sample that set the previous level).
function crossing(v: Float32Array, i: number, mid: number, up: boolean): number {
  let j = i;
  while (up ? v[j - 1] > mid : v[j - 1] < mid) j--;
  return j - 1 + (mid - v[j - 1]) / (v[j] - v[j - 1]);
}

// Mean +Width and −Width in samples between `mid` crossings, complete pulses only: a level counts once the
// trace leaves the hysteresis band, so a pulse cut by the frame edge has no opening crossing. Index 1 = high
// (last rise, +Width), 0 = low (last fall, −Width). first: each level's first complete pulse, its two crossings.
function pulseWidths(v: Float32Array, mid: number, hyst: number) {
  const since = [NaN, NaN], sum = [0, 0], count = [0, 0], first: ([number, number] | null)[] = [null, null];
  let level = -1; // not yet out of the band
  for (let i = 0; i < v.length; i++) {
    const now = v[i] > mid + hyst ? 1 : v[i] < mid - hyst ? 0 : level;
    if (now === level) continue;
    if (level >= 0) {
      const x = crossing(v, i, mid, now === 1);
      if (!Number.isNaN(since[level])) { sum[level] += x - since[level]; count[level]++; first[level] ??= [since[level], x]; }
      since[now] = x;
    }
    level = now;
  }
  return { pos: sum[1] / count[1], neg: sum[0] / count[0], first }; // 0/0 = NaN: none complete
}

// The 50 % level and 10 % hysteresis of the real envelope: a PEAK column holding a pulse narrower than itself
// reads that 50 %, so it never counts as high (the midpoints' own extent would make it the top). null under
// 12 ADC counts: a flat line's noise (±3 counts) never makes edges.
function edgeLevel(f: Frame, mn: number, mx: number) {
  const lo = f.lo ? extent(f.lo).mn : mn, hi = f.hi ? extent(f.hi).mx : mx, span = hi - lo;
  return span > Math.max(1e-6, 12 * (f.scale?.yinc ?? 0)) ? { mid: (lo + hi) / 2, hyst: span * 0.1 } : null;
}

function frameWidths(f: Frame, mn: number, mx: number) {
  const l = edgeLevel(f, mn, mx);
  return l ? { ...pulseWidths(f.volts, l.mid, l.hyst), mid: l.mid } : { pos: NaN, neg: NaN, first: [null, null], mid: NaN };
}

// Rising 50 % crossings in seconds, interpolated; null for a flat trace.
function riseTimes(f: Frame): number[] | null {
  const { mn, mx } = extent(f.volts), l = edgeLevel(f, mn, mx);
  return l && risingEdges(f.volts, l.mid, l.hyst).map((i) => f.xorig + crossing(f.volts, i, l.mid, true) * f.xinc);
}

// CH2 (`b`) against CH1 (`a`): delay = mean of (nearest b rise − a rise), positive when b is later; phase =
// −delay / T · 360 (lag negative, as bodeTone), T from a's rises. Each delay is taken within half a period of
// the first, so a lag near ±180° stays one cluster instead of averaging to 0. NaN without edges; phase NaN
// with one a rise (no period), and both NaN for frames of two records. A PEAK column's midpoint places an edge
// to about one column.
export function phaseDelay(a: Frame, b: Frame) {
  if (a.seq !== b.seq) return { phase: NaN, delay: NaN };
  const ra = riseTimes(a), rb = riseTimes(b);
  if (!ra?.length || !rb?.length) return { phase: NaN, delay: NaN };
  const T = ra.length > 1 ? (ra[ra.length - 1] - ra[0]) / (ra.length - 1) : NaN;
  let d0 = NaN, sum = 0, j = 0;
  for (const t of ra) {
    // Both in time order: the nearest b rise only moves forward (the earlier of two as near).
    while (j + 1 < rb.length && Math.abs(rb[j + 1] - t) < Math.abs(rb[j] - t)) j++;
    let d = rb[j] - t;
    if (Number.isNaN(d0)) d0 = d;
    else if (T) d -= T * Math.round((d - d0) / T);
    sum += d;
  }
  const delay = sum / ra.length;
  return { delay, phase: wrap180((-delay / T) * 360) };
}

export const measure = (f: Frame): Meas => measureWithMarks(f).meas;

// The readouts and where the browser measured them (Marks), from one pass over the frame.
export function measureWithMarks(f: Frame): { meas: Meas; marks: Marks } {
  const v = f.volts, n = v.length, { mn, mx } = extent(v), span = mx - mn, mid = (mn + mx) / 2;
  let s = 0, s2 = 0;
  for (let i = 0; i < n; i++) { const x = v[i]; s += x; s2 += x * x; }
  const rises = risingEdges(v, mid, span * 0.1);
  // One edge is enough for rise time (fast timebases show a single edge); period/duty need two.
  const v10 = mn + 0.1 * span, v90 = mn + 0.9 * span;
  const r = rises.length && span > 1e-6 ? riseSpan(v, rises[0], v10, v90) : null;
  const rise = r ? (r[1] - r[0]) * f.xinc : NaN;
  let freq = NaN, duty = NaN;
  if (rises.length >= 2) {
    const a = rises[0], b = rises.at(-1)!;
    freq = (rises.length - 1) / ((b - a) * f.xinc);
    let high = 0;
    for (let i = a; i < b; i++) if (v[i] > mid) high++;
    duty = (100 * high) / (b - a);
  }
  const widths = frameWidths(f, mn, mx);
  const mean = s / n, rms = Math.sqrt(s2 / n);
  const time = (x: number) => f.xorig + x * f.xinc;
  const spanOf = (x: [number, number] | null, v0: number, v1: number): MarkSpan | null => x && { t0: time(x[0]), t1: time(x[1]), v0, v1 };
  return {
    meas: {
      freq, period: 1 / freq, vpp: span, amp: NaN, top: NaN, base: NaN, max: mx, min: mn, mean, rms,
      acRms: Math.sqrt(Math.max(0, rms * rms - mean * mean)), duty, edges: rises.length, rise,
      pwid: widths.pos * f.xinc, nwid: widths.neg * f.xinc, pt: f.xinc, clipped: false, src: 'HOST', phase: NaN, delay: NaN,
    },
    marks: { rise: spanOf(r, v10, v90), pwid: spanOf(widths.first[1], widths.mid, widths.mid), nwid: spanOf(widths.first[0], widths.mid, widths.mid) },
  };
}

