// Meter checks on top of the reading (#145): nominal value with tolerance (PASS/FAIL), sorting parts
// into E-series bins, and dB readouts from AC volts. Pure; the DMM view owns the inputs and the sound.

type Limits = { lo: number; hi: number };

// Nominal ± percent, or an explicit min/max window.
export const tolLimits = (nominal: number, pct: number): Limits => {
  const d = Math.abs(nominal) * pct / 100;
  return { lo: nominal - d, hi: nominal + d };
};

export const inLimits = (v: number | null, l: Limits): boolean | null => (v === null || !Number.isFinite(v) ? null : v >= l.lo && v <= l.hi);

// A number with an SI suffix: "4.7k", "100n", "2M2" is not supported (plain suffix only). null if not a number.
const SUFFIX: Record<string, number> = { p: 1e-12, n: 1e-9, u: 1e-6, µ: 1e-6, m: 1e-3, k: 1e3, K: 1e3, M: 1e6, G: 1e9 };
export function parseSi(text: string): number | null {
  const m = text.trim().replace(',', '.').match(/^([+-]?\d*\.?\d+(?:e[+-]?\d+)?)\s*([pnuµmkKMG]?)\s*[A-Za-zΩ]*$/);
  if (!m) return null;
  const v = Number(m[1]) * (m[2] ? SUFFIX[m[2]] : 1);
  return Number.isFinite(v) ? v : null;
}

// Preferred values per decade; the E24 series, E12 is every second one.
const E24 = [1.0, 1.1, 1.2, 1.3, 1.5, 1.6, 1.8, 2.0, 2.2, 2.4, 2.7, 3.0, 3.3, 3.6, 3.9, 4.3, 4.7, 5.1, 5.6, 6.2, 6.8, 7.5, 8.2, 9.1];
export type Series = 'E24' | 'E12';
const seriesValues = (s: Series) => (s === 'E24' ? E24 : E24.filter((_, i) => i % 2 === 0));

// The series value nearest a reading (by ratio) and whether the reading sits within the tolerance of it.
export function sortPart(v: number, series: Series, tolPct: number): { nominal: number; ok: boolean } | null {
  if (!(v > 0) || !Number.isFinite(v)) return null;
  const decade = 10 ** Math.floor(Math.log10(v));
  let best = 0, bestErr = Infinity;
  for (const base of [decade / 10, decade, decade * 10]) {
    for (const x of seriesValues(series)) {
      const n = x * base, err = Math.abs(Math.log(v / n));
      if (err < bestErr) { best = n; bestErr = err; }
    }
  }
  const { lo, hi } = tolLimits(best, tolPct);
  return { nominal: best, ok: v >= lo && v <= hi };
}

// Bin counts keyed by nominal value; a part outside its tolerance counts under 'reject'.
export type Bins = { reject: number; by: Map<number, number> };
export const emptyBins = (): Bins => ({ reject: 0, by: new Map() });
export function addPart(b: Bins, v: number, series: Series, tolPct: number): Bins {
  const p = sortPart(v, series, tolPct);
  if (!p || !p.ok) return { ...b, reject: b.reject + 1 };
  const by = new Map(b.by);
  by.set(p.nominal, (by.get(p.nominal) ?? 0) + 1);
  return { ...b, by };
}

// dBV re 1 V, dBu re 0.7746 V, dBm re 1 mW into the given load. null for v <= 0 (log of zero).
export const dBV = (v: number): number | null => (v > 0 ? 20 * Math.log10(v) : null);
export const dBu = (v: number): number | null => (v > 0 ? 20 * Math.log10(v / Math.sqrt(0.6)) : null);
export const dBm = (v: number, ohms: number): number | null => (v > 0 && ohms > 0 ? 10 * Math.log10((v * v) / ohms / 1e-3) : null);
