// Reference waveforms and pass/fail tests on a record (#141, #144): a saved trace to compare against,
// the difference and its RMS deviation, a mask built from the reference plus a tolerance, and limits
// on measurements. Pure.

export type RecordRef = { name: string; xinc: number; volts: Float32Array };

// The reference at the live trace's sample times (nearest sample; outside the reference: NaN), so two
// records of different length or rate still compare.
export function alignRef(ref: RecordRef, n: number, xinc: number): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const j = Math.round((i * xinc) / ref.xinc);
    out[i] = j >= 0 && j < ref.volts.length ? ref.volts[j] : NaN;
  }
  return out;
}

// live − ref over the samples both have, and the RMS of that difference (null: no common samples).
export function diffTrace(live: Float32Array, xinc: number, ref: RecordRef): { diff: Float32Array; rms: number | null } {
  const r = alignRef(ref, live.length, xinc), diff = new Float32Array(live.length);
  let n = 0, sq = 0;
  for (let i = 0; i < live.length; i++) {
    diff[i] = live[i] - r[i];
    if (!Number.isNaN(diff[i])) { n++; sq += diff[i] * diff[i]; }
  }
  return { diff, rms: n ? Math.sqrt(sq / n) : null };
}

// A mask: the reference ± tol volts. fail: sample ranges outside it; stepping the live trace inside
// the tolerance on both sides passes. Samples without a reference are skipped.
type MaskResult = { pass: boolean; failed: number; compared: number; regions: [from: number, to: number][] };
export function maskCheck(live: Float32Array, xinc: number, ref: RecordRef, tolV: number): MaskResult {
  const r = alignRef(ref, live.length, xinc), regions: [number, number][] = [];
  let failed = 0, compared = 0, open = -1;
  for (let i = 0; i < live.length; i++) {
    if (Number.isNaN(r[i])) { if (open >= 0) { regions.push([open, i]); open = -1; } continue; }
    compared++;
    const bad = Math.abs(live[i] - r[i]) > tolV;
    if (bad) { failed++; if (open < 0) open = i; } else if (open >= 0) { regions.push([open, i]); open = -1; }
  }
  if (open >= 0) regions.push([open, live.length]);
  return { pass: compared > 0 && failed === 0, failed, compared, regions };
}

// Limits on measurements: lo < value < hi (either bound may be missing), or value within ±pct of nominal.
export type Limit = { key: string; lo?: number; hi?: number; nominal?: number; pct?: number };
export function checkLimits(values: Record<string, number>, limits: Limit[]): { key: string; value: number; pass: boolean }[] {
  return limits.map((l) => {
    const v = values[l.key] ?? NaN;
    const lo = l.nominal !== undefined && l.pct !== undefined ? l.nominal - Math.abs(l.nominal) * l.pct / 100 : l.lo;
    const hi = l.nominal !== undefined && l.pct !== undefined ? l.nominal + Math.abs(l.nominal) * l.pct / 100 : l.hi;
    return { key: l.key, value: v, pass: Number.isFinite(v) && (lo === undefined || v >= lo) && (hi === undefined || v <= hi) };
  });
}

// Counters over successive tests.
export type Tally = { tested: number; passed: number; failed: number };
export const tallyAdd = (t: Tally, pass: boolean): Tally => ({ tested: t.tested + 1, passed: t.passed + (pass ? 1 : 0), failed: t.failed + (pass ? 0 : 1) });

// Running statistics of one measurement over successive captures (Welford), for drift and jitter (#143).
type RunStat = { n: number; mean: number; m2: number; min: number; max: number };
export const runEmpty = (): RunStat => ({ n: 0, mean: 0, m2: 0, min: Infinity, max: -Infinity });
export function runAdd(r: RunStat, x: number): RunStat {
  if (!Number.isFinite(x)) return r;
  const n = r.n + 1, d = x - r.mean, mean = r.mean + d / n;
  return { n, mean, m2: r.m2 + d * (x - mean), min: Math.min(r.min, x), max: Math.max(r.max, x) };
}
export const runSigma = (r: RunStat) => (r.n > 1 ? Math.sqrt(r.m2 / (r.n - 1)) : 0);
