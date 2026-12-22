// --- DMM: running statistics and the value histogram, O(1) per reading (never a rescan) -----

// Welford. A new object, so store identity moves.
export type RunStats = { n: number; mean: number; m2: number; min: number; max: number };
export const emptyRun = (): RunStats => ({ n: 0, mean: 0, m2: 0, min: Infinity, max: -Infinity });

export function addRun(s: RunStats, v: number): RunStats {
  const n = s.n + 1, d = v - s.mean, mean = s.mean + d / n;
  return { n, mean, m2: s.m2 + d * (v - mean), min: Math.min(s.min, v), max: Math.max(s.max, v) };
}

export const stdDev = (s: RunStats) => (s.n ? Math.sqrt(s.m2 / s.n) : 0); // population σ

// `lsd` is the coarsest resolution seen (auto-range can change it); counts are keyed by the
// LSD-snapped value, so the map is bounded by distinct displayed values, not by session length.
export type DmmStats = RunStats & { lsd: number; counts: Map<number, number> };
export const emptyStats = (): DmmStats => ({ ...emptyRun(), lsd: 0, counts: new Map() });

// Shares the same counts Map.
export function addStat(s: DmmStats, v: number, lsd: number): DmmStats {
  const k = Math.round(v / lsd) * lsd;
  s.counts.set(k, (s.counts.get(k) ?? 0) + 1);
  return { ...addRun(s, v), lsd: Math.max(s.lsd, lsd), counts: s.counts };
}

type Bin = { value: number; count: number; kind: 'under' | 'in' | 'over' };

// One bin per displayable value, centred on the most-counted one (or `center` when empty).
// Shows ±10 bins at least, grows to include data within ±100 bins; anything further collects
// into edge bins one step outside (`under` = ≤ its value, `over` = ≥) so a lone outlier doesn't
// flatten the distribution. Values stay unique and ascending, as an ordinal axis needs.
export function histogram(counts: Map<number, number>, width: number, center = 0): Bin[] {
  let best = -1;
  for (const [v, n] of counts) if (n > best) { best = n; center = v; }
  const cb = Math.round(center / width);
  let lo = cb - 10, hi = cb + 10;
  for (const [v] of counts) {
    const b = Math.round(v / width);
    if (Math.abs(b - cb) <= 100) { lo = Math.min(lo, b); hi = Math.max(hi, b); }
  }
  const inRange = new Array<number>(hi - lo + 1).fill(0);
  let under = 0, over = 0;
  for (const [v, n] of counts) {
    const b = Math.round(v / width);
    if (b < lo) under += n; else if (b > hi) over += n; else inRange[b - lo] += n;
  }
  const bins: Bin[] = inRange.map((count, i) => ({ value: (lo + i) * width, count, kind: 'in' }));
  if (under) bins.unshift({ value: (lo - 1) * width, count: under, kind: 'under' });
  if (over) bins.push({ value: (hi + 1) * width, count: over, kind: 'over' });
  return bins;
}

// Axis range: the data extent widened about its middle to at least `span`, so a flat 0.1 dB Bode spread or a
// steady DMM reading's ±1-count dither doesn't fill the plot. No data → centred on 0.
export function spanAtLeast(min: number, max: number, span: number): [number, number] {
  if (!(Number.isFinite(min) && Number.isFinite(max))) return [-span / 2, span / 2];
  const pad = Math.max(0, span - (max - min)) / 2;
  return [min - pad, max + pad];
}

// The Y span a trend needs to show the trigger `levels` with its readings: the window's extent, or the current
// reading when the window shows none, widened to at least `span`. Null without levels (Auto Y then).
export function fitLevels(extent: [number, number], current: number | null, levels: number[], span: number): [number, number] | null {
  if (!levels.length) return null;
  const [lo, hi] = extent[0] <= extent[1] ? extent : current === null ? [Infinity, -Infinity] : [current, current];
  return spanAtLeast(Math.min(lo, ...levels), Math.max(hi, ...levels), span);
}

// Min/max of what a stepped trend draws inside [x0, x1]: the readings taken there and the one still held
// at x0.
export function windowExtent(t: number[], v: (number | null)[], x0: number, x1: number): [number, number] {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < t.length && t[i] <= x1; i++) {
    const x = v[i];
    if (x == null || t[i + 1] < x0) continue; // a gap, or replaced before the window starts
    lo = Math.min(lo, x);
    hi = Math.max(hi, x);
  }
  return [lo, hi];
}

// A zoom span of the stopped DMM trend: at least ZOOM_MIN s, inside the recording [first, last], never wider.
export type Span = [number, number];
const ZOOM_MIN = 1;
export function fitTrendZoom([a, b]: Span, first: number, last: number): Span {
  const len = Math.max(ZOOM_MIN, b - a);
  if (len >= last - first) return [first, Math.max(last, first + ZOOM_MIN)];
  const lo = Math.min(Math.max(first, (a + b - len) / 2), last - len);
  return [lo, lo + len];
}

// The zoom buttons: pan by half the span, halve or double it around its centre.
export type ZoomStep = 'left' | 'right' | 'in' | 'out';
export function stepTrendZoom([a, b]: Span, step: ZoomStep, first: number, last: number): Span {
  const len = b - a, mid = (a + b) / 2;
  const next: Span = step === 'left' ? [a - len / 2, b - len / 2] : step === 'right' ? [a + len / 2, b + len / 2]
    : step === 'in' ? [mid - len / 4, mid + len / 4] : [mid - len, mid + len];
  return fitTrendZoom(next, first, last);
}

// The point a stepped line draws at x: the last one at or before it (`near` is the closest one), null
// where there is no line.
export function heldIdx(t: ArrayLike<number>, near: number, x: number): number | null {
  if (x > t[t.length - 1]) return null;
  let i = near;
  while (i >= 0 && t[i] > x) i--;
  while (t[i + 1] <= x) i++;
  return i < 0 ? null : i;
}

