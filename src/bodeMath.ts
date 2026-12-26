// Bode: one point's gain and phase from a record pair, the sweep's analysis and impedance. Pure.
// Mean removed and Hann weight applied once, so each trial frequency costs one rotation per sample.
import type { Frame } from './frame';

function hannWeighted(v: Float32Array) {
  const n = v.length, out = new Float64Array(n);
  let mean = 0;
  for (let i = 0; i < n; i++) mean += v[i];
  mean /= n;
  let sum = 0;
  for (let i = 0; i < n; i++) { const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (n - 1)); out[i] = (v[i] - mean) * w; sum += w; }
  return { x: out, sum };
}

// Complex amplitude at `cyc` cycles per sample (x = A·cos(2π·cyc·i + φ) → A·e^{jφ}).
function bin(h: { x: Float64Array; sum: number }, cyc: number) {
  const dc = Math.cos(2 * Math.PI * cyc), ds = Math.sin(2 * Math.PI * cyc);
  let c = 1, s = 0, re = 0, im = 0;
  for (let i = 0; i < h.x.length; i++) {
    re += h.x[i] * c; im -= h.x[i] * s;
    const nc = c * dc - s * ds; s = s * dc + c * ds; c = nc;
  }
  return { re: (2 * re) / h.sum, im: (2 * im) / h.sum };
}

// Bode point from one record pair: CH1's frequency found near the request (the generator plays a
// quantised one), then gain (dB) and phase (degrees, −180…180) of `out` relative to `inp` there.
// Hann over the whole record: the true frequency is never a whole number of periods.
export function bodeTone(inp: Frame, out: Frame, fReq: number) {
  const x = hannWeighted(inp.volts), y = hannWeighted(out.volts), n = x.x.length;
  const mag = (cyc: number) => { const b = bin(x, cyc); return Math.hypot(b.re, b.im); };
  // Golden-section search for the peak of the main lobe, ±1 bin (1/n cycles per sample) around the request.
  const c0 = fReq * inp.xinc, g = (Math.sqrt(5) - 1) / 2;
  let a = Math.max(c0 / 2, c0 - 1 / n), b = c0 + 1 / n;
  let p = b - g * (b - a), q = a + g * (b - a), mp = mag(p), mq = mag(q);
  while (b - a > c0 * 1e-7) {
    if (mp < mq) { a = p; p = q; mp = mq; q = a + g * (b - a); mq = mag(q); }
    else { b = q; q = p; mq = mp; p = b - g * (b - a); mp = mag(p); }
  }
  const cyc = (a + b) / 2, X = bin(x, cyc), Y = bin(y, cyc);
  const ph = ((((Math.atan2(Y.im, Y.re) - Math.atan2(X.im, X.re)) * 180) / Math.PI + 540) % 360) - 180;
  return { f: cyc / inp.xinc, db: 20 * Math.log10(Math.hypot(Y.re, Y.im) / Math.hypot(X.re, X.im)), ph };
}

// Phase continuous across points: each moved by whole turns to within 180° of the one before.
export function unwrapPhase(ph: number[]): number[] {
  const out: number[] = [];
  for (const p of ph) out.push(out.length ? p - 360 * Math.round((p - out[out.length - 1]) / 360) : p);
  return out;
}

// --- Bode analysis: the meter's own (OpenOSC acquisition/bode_analysis.cpp, 0.21.14) with one deliberate
// difference: the meter puts every −3 dB level under the peak, which is wrong for a low-pass or high-pass
// whose peak rises above its passband (Q > 0.707: f2 22 % low at Q = 2) and biased low by noise (the
// highest of many noisy points). Here a flat end of the sweep is the passband, as in the textbook.
// Points are all valid here (io/bode.ts drops the rest).
export type BodePt = { f: number; db: number; ph: number };

// Impedance of the part after a known series R (Bode Impedance): CH1 before R, CH2 at the part, so H = V2/V1 and
// Z = r·H/(1 − H). Series model: rs (ESR) + j·x; c for x < 0, l for x > 0 (else NaN); q = |x|/rs. `ok`: the range a
// ratio measures well (|Z| ≤ 10 r: 1 − H not tiny; gain ≥ −40 dB: above the ±0.5 dB / ±1° floor).
// `floor`: what the uncorrected CH2/CH1 gain (ε) and phase (δ) errors can move rs by. dZ = (ε + jδ)·Z·(r + Z)/r, so
// for Z ≈ jx: |x|·(δ + ε·|x|/r); the gain term reads rs high and grows with |x|/r. First order: within `ok` it holds
// to ~10 % (both errors at their worst, at 10 r); past 10 r it fails (5× at 37 r). `lossOk`: an `ok`
// point with rs above the floor, so rs, q and D mean something.
export const IMP_R = { min: 1, max: 1e6, initial: 100 }; // the known resistor, Ω (app limits, not the meter's)
const IMP_ERR = { tanPh: Math.tan(Math.PI / 180), gain: 0.02 }; // uncalibrated CH2/CH1 bounds on one V/div
export type ZPt = { f: number; z: number; th: number; rs: number; x: number; c: number; l: number; q: number; ok: boolean; floor: number; lossOk: boolean };
export function impedance(p: BodePt, r: number): ZPt {
  const m = 10 ** (p.db / 20), a = (p.ph * Math.PI) / 180, hr = m * Math.cos(a), hi = m * Math.sin(a);
  const dr = 1 - hr, d2 = dr * dr + hi * hi; // H / (1 − H) = H·conj(1 − H) / |1 − H|²
  const rs = (r * (hr * dr - hi * hi)) / d2, x = (r * (hi * dr + hr * hi)) / d2, w = 2 * Math.PI * p.f, z = Math.hypot(rs, x);
  const ax = Math.abs(x), floor = ax * (IMP_ERR.tanPh + (IMP_ERR.gain * ax) / r), ok = z <= 10 * r && p.db >= -40;
  return {
    f: p.f, z, th: (Math.atan2(x, rs) * 180) / Math.PI,
    rs, x, c: x < 0 ? -1 / (w * x) : NaN, l: x > 0 ? x / w : NaN, q: ax / rs,
    ok, floor, lossOk: ok && rs > floor,
  };
}

// The resistor to try instead of r: split when |Z| spans more than the `ok` window (10 r down to −40 dB ≈ r/100);
// else the median |Z| moved into [max/10, 100·min] (every point ok, R near |Z| for the loss floor), offered when r is
// outside that range or over 3× from it, to 2 digits. null: r is fine, or nothing swept.
export function rHint(zs: ZPt[], r: number): { split: true } | { r: number } | null {
  if (!zs.length) return null;
  const s = zs.map((p) => p.z).sort((a, b) => a - b), lo = s[0], hi = s[s.length - 1];
  if (hi > 1000 * lo) return { split: true };
  const min = hi / 10, max = 100 * lo, best = Math.min(max, Math.max(min, s[s.length >> 1]));
  return r < min || r > max || r > 3 * best || r < best / 3 ? { r: +best.toPrecision(2) } : null;
}

// The series resonance: the lowest f where Z's phase changes sign, found on the reactance x (same sign, but smooth
// through 0 where a high-Q phase jumps within one step), linear in log f between the two points; |Z| there is rs
// (x = 0), interpolated alike. Points in frequency order.
export function zResonance(zs: ZPt[]): { f: number; z: number } | null {
  for (let i = 1; i < zs.length; i++) {
    const a = zs[i - 1], b = zs[i];
    if (a.x * b.x > 0) continue;
    const t = a.x === b.x ? 0 : a.x / (a.x - b.x); // both 0: a
    return { f: a.f * (b.f / a.f) ** t, z: a.rs + t * (b.rs - a.rs) };
  }
  return null;
}
type BodeRef = 'passband' | 'peak' | 'notch' | 'start' | 'stop';
type At = { f: number; v: number } | null; // a crossing: its frequency and the value it reports
export type BodeResults = {
  centre: { f: number; db: number; notch: boolean } | null;
  // What f1 and f2 are 3 dB under ('notch': that side's highest gain). 'start' / 'stop': none, the reference gain is
  // that end of the sweep and it isn't flat, so the passband lies beyond it (a low-pass swept from its corner up,
  // a notch swept from inside its skirts).
  ref: [BodeRef, BodeRef];
  f1: number | null; f2: number | null; bw: number | null; gm: At; pm: At;
  slope: number | null; // dB/decade over the last decade swept (the whole sweep when shorter)
};

const NOTCH_DB = 6;
// A passband end: |slope| under 3 dB/decade over its first 0.3 decade (≥ 2 points at 5 points/decade,
// 0.5 dB/decade of slope noise at 0.1 dB per point and 10/decade), and within 20 dB of the peak: a deeper
// flat end is the noise floor. ponytail: a low-pass with Q > 10 (peak > 20 dB) is read as a band-pass,
// then f1/f2 are its resonance's half-power width, the number that matters there.
const FLAT_DB_DEC = 3, FLAT_SPAN_DEC = 0.3, PASSBAND_DB = 20;
export const wrap180 = (d: number) => d - 360 * Math.ceil((d - 180) / 360); // (-180, 180]

// `pts` minus a reference (both sorted by f, the ref's phase continuous): the ref interpolated in log f at each point,
// points outside its range dropped. Each phase difference is wrapped: the two curves were unwrapped from their own
// first points, so they can sit a whole 360° apart. Make the result continuous afterwards.
export function normalise(pts: BodePt[], ref: { f: number; v: number; ph: number }[]): BodePt[] {
  const out: BodePt[] = [], last = ref.length - 1;
  let j = 0;
  for (const p of pts) {
    if (!ref.length || p.f < ref[0].f || p.f > ref[last].f) continue;
    while (j < last - 1 && ref[j + 1].f < p.f) j++;
    const a = ref[j], b = ref[Math.min(j + 1, last)], k = b.f === a.f ? 0 : Math.log(p.f / a.f) / Math.log(b.f / a.f);
    out.push({ f: p.f, db: p.db - (a.v + (b.v - a.v) * k), ph: wrap180(p.ph - (a.ph + (b.ph - a.ph) * k)) });
  }
  return out;
}
// Where `level` lies between a and b (0 at a, 1 at b); a flat pair crosses nothing.
const between = (a: number, b: number, level: number) => (a === b || (level < a && level < b) || (level > a && level > b) ? null : (level - a) / (b - a));
const logF = (p: BodePt, q: BodePt, t: number) => p.f * (q.f / p.f) ** t; // log-f interpolation

// The highest (or lowest) gain from `at` outwards on one side, `at` included.
function extreme(pts: BodePt[], at: number, dir: 1 | -1, highest: boolean): number {
  let v = pts[at].db;
  for (let i = at + dir; i >= 0 && i < pts.length; i += dir) v = highest ? Math.max(v, pts[i].db) : Math.min(v, pts[i].db);
  return v;
}

// The −3 dB bound on one side of the centre: the first crossing of `level` outwards, interpolated; none if
// the sweep ends first (nothing is extrapolated).
function bound(pts: BodePt[], centre: number, dir: 1 | -1, level: number, notch: boolean): number | null {
  for (let i = centre, j = i + dir; j >= 0 && j < pts.length; i = j, j += dir) {
    const beyond = notch ? pts[j].db >= level : pts[j].db <= level;
    const t = beyond ? between(pts[i].db, pts[j].db, level) : null;
    if (t !== null) return logF(pts[i], pts[j], t);
  }
  return null;
}

// The smaller margin wins (equal: the lower frequency).
const worst = (kept: At, f: number, v: number): At => (!kept || v < kept.v || (v === kept.v && f < kept.f) ? { f, v } : kept);

// Gain margin at each phase crossover (−180 + k·360), phase margin at each 0 dB gain crossover.
function margins(pts: BodePt[]): { gm: At; pm: At } {
  let gm: At = null, pm: At = null;
  for (let i = 0; i + 1 < pts.length; i++) {
    const p = pts[i], q = pts[i + 1], a = p.ph, b = a + wrap180(q.ph - a);
    for (let level = Math.ceil((Math.min(a, b) - 180) / 360) * 360 + 180; level <= Math.max(a, b); level += 360) {
      const t = between(a, b, level);
      if (t !== null) gm = worst(gm, logF(p, q, t), -(p.db + t * (q.db - p.db)));
    }
    const t = between(p.db, q.db, 0);
    if (t !== null) pm = worst(pm, logF(p, q, t), wrap180(180 + a + t * (b - a)));
  }
  return { gm, pm };
}

// The gain at one end of the sweep (dir 1: low end, −1: high end) when that end is a passband, else null.
function passbandEnd(pts: BodePt[], dir: 1 | -1, peak: number): number | null {
  const e = dir === 1 ? 0 : pts.length - 1, span = (j: number) => Math.abs(Math.log10(pts[j].f / pts[e].f));
  let j = e + dir;
  while (j >= 0 && j < pts.length && span(j) < FLAT_SPAN_DEC) j += dir;
  if (j < 0 || j >= pts.length) return null; // the sweep is shorter than the span: can't tell
  // Every point of the span, not only its far one: across a notch both skirts can read the same gain.
  let flat = true;
  for (let k = e + dir; k !== j + dir; k += dir) flat &&= Math.abs(pts[k].db - pts[e].db) < FLAT_DB_DEC * span(j);
  return flat && pts[e].db >= peak - PASSBAND_DB ? pts[e].db : null;
}

// Average slope over the last decade swept: from the gain at a tenth of the last frequency (log-f
// interpolated), or from the first point when the sweep is shorter.
function rolloff(pts: BodePt[]): number | null {
  if (pts.length < 2) return null;
  const b = pts[pts.length - 1], i = pts.findIndex((p) => p.f >= b.f / 10);
  if (i < 1) return (b.db - pts[0].db) / Math.log10(b.f / pts[0].f);
  const p = pts[i - 1], q = pts[i], t = Math.log(b.f / 10 / p.f) / Math.log(q.f / p.f);
  return b.db - (p.db + t * (q.db - p.db));
}

// The end of the sweep the passband lies beyond: the highest gain is at that end, which isn't a passband.
const beyondEnd = (pts: BodePt[], high: number) => (high === 0 ? 'start' : high === pts.length - 1 ? 'stop' : null);

// A notch's f1/f2, each 3 dB under its side's highest gain. A side whose highest gain is the sweep's end, and that
// end not flat, has no passband to be under.
function notchBounds(pts: BodePt[], c: number, highs: number[], ends: (number | null)[]): Pick<BodeResults, 'ref' | 'f1' | 'f2' | 'bw'> {
  const r1: BodeRef = pts[0].db >= highs[0] && ends[0] === null ? 'start' : 'notch';
  const r2: BodeRef = pts[pts.length - 1].db >= highs[1] && ends[1] === null ? 'stop' : 'notch';
  const f1 = r1 === 'notch' ? bound(pts, c, -1, highs[0] - 3, true) : null;
  const f2 = r2 === 'notch' ? bound(pts, c, 1, highs[1] - 3, true) : null;
  return { ref: [r1, r2], f1, f2, bw: f1 !== null && f2 !== null ? f2 - f1 : null };
}

export function bodeResults(pts: BodePt[]): BodeResults {
  const { gm, pm } = margins(pts), slope = rolloff(pts);
  if (!pts.length) return { centre: null, ref: ['peak', 'peak'], f1: null, f2: null, bw: null, gm, pm, slope };
  let high = 0, low = 0;
  pts.forEach((p, i) => { if (p.db > pts[high].db) high = i; if (p.db < pts[low].db) low = i; });
  const below = extreme(pts, low, -1, true), above = extreme(pts, low, 1, true);
  const rise = Math.min(below, above) - pts[low].db;
  const drop = pts[high].db - Math.max(extreme(pts, high, -1, false), extreme(pts, high, 1, false));
  const notch = rise >= NOTCH_DB && rise > drop, c = notch ? low : high;
  const ends = [passbandEnd(pts, 1, pts[high].db), passbandEnd(pts, -1, pts[high].db)];
  if (notch) return { centre: { f: pts[c].f, db: pts[c].db, notch }, ...notchBounds(pts, c, [below, above], ends), gm, pm, slope };
  const flat = ends.filter((v) => v !== null);
  const beyond = flat.length ? null : beyondEnd(pts, high);
  if (beyond) return { centre: { f: pts[high].f, db: pts[high].db, notch }, ref: [beyond, beyond], f1: null, f2: null, bw: null, gm, pm, slope };
  const level = (flat.length ? Math.max(...flat) : pts[high].db) - 3;
  const f1 = bound(pts, c, -1, level, false);
  const f2 = bound(pts, c, 1, level, false);
  const ref = flat.length ? 'passband' : 'peak';
  return { centre: { f: pts[c].f, db: pts[c].db, notch }, ref: [ref, ref], f1, f2, bw: f1 !== null && f2 !== null ? f2 - f1 : null, gm, pm, slope };
}

