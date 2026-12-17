// The scope's spectrum (FFT), its peak and notes, and THD. Pure.
// --- FFT ------------------------------------------------------------------------------------
import type { Frame } from './frame';


export const FFT_WINDOWS = ['RECT', 'HANN', 'HAMM', 'BLACK'] as const;
export type FftWindow = (typeof FFT_WINDOWS)[number];
const WINDOW_FN: Record<FftWindow, (x: number) => number> = { // x = 2πi/(N−1)
  RECT: () => 1,
  HANN: (x) => 0.5 - 0.5 * Math.cos(x),
  HAMM: (x) => 0.54 - 0.46 * Math.cos(x),
  BLACK: (x) => 0.42 - 0.5 * Math.cos(x) + 0.08 * Math.cos(2 * x),
};

// One-slot caches: the view transforms one channel with one window, over and over.
let winCache = { win: 'RECT' as FftWindow, w: new Float64Array(0), sum: 0 };
function windowFor(win: FftWindow, len: number) {
  if (winCache.win !== win || winCache.w.length !== len) {
    const w = new Float64Array(len);
    let sum = 0;
    for (let i = 0; i < len; i++) {
      w[i] = WINDOW_FN[win]((2 * Math.PI * i) / (len - 1));
      sum += w[i];
    }
    winCache = { win, w, sum };
  }
  return winCache;
}

let twiddles = { cos: new Float64Array(0), sin: new Float64Array(0) };
function twiddlesFor(N: number) {
  if (twiddles.cos.length !== N / 2) {
    const cos = new Float64Array(N / 2), sin = new Float64Array(N / 2);
    for (let k = 0; k < N / 2; k++) {
      cos[k] = Math.cos((-2 * Math.PI * k) / N);
      sin[k] = Math.sin((-2 * Math.PI * k) / N);
    }
    twiddles = { cos, sin };
  }
  return twiddles;
}

// Reused per size: a 64K spectrum would otherwise allocate 1 MB on every update.
let fftBuf: { re: Float64Array; im: Float64Array } | null = null;

// Peak amplitude (V) per bin of all of `v`: mean removed, windowed, zero-padded to a power of two N.
// The result holds bins k < N/2, bin k at k / (N·dt) Hz; a sine of amplitude A reads ≈ A at its bin.
export function spectrum(v: Float32Array, win: FftWindow): Float32Array {
  const L = v.length, { w, sum } = windowFor(win, L);
  let N = 1;
  while (N < L) N *= 2;
  let mean = 0;
  for (let i = 0; i < L; i++) mean += v[i];
  mean /= L;
  if (fftBuf?.re.length !== N) fftBuf = { re: new Float64Array(N), im: new Float64Array(N) };
  const { re, im } = fftBuf;
  re.fill(0, L);
  im.fill(0);
  for (let i = 0; i < L; i++) re[i] = (v[i] - mean) * w[i];
  fftInPlace(re, im);
  const amp = new Float32Array(N / 2);
  // ×2: one-sided, not DC. Math.sqrt, as Math.hypot is several times slower.
  for (let k = 0; k < amp.length; k++) amp[k] = ((k ? 2 : 1) * Math.sqrt(re[k] * re[k] + im[k] * im[k])) / sum;
  return amp;
}

// `amp` plus what its bins mean: spacing, the resolution of the analysed samples (1 / their time,
// coarser than the zero-padded spacing) and half the sample rate.
export type Spectrum = { amp: Float32Array; binHz: number; resHz: number; topHz: number };

export function spectrumOf(f: Frame, win: FftWindow): Spectrum {
  const amp = spectrum(f.volts, win), topHz = 1 / (2 * f.xinc);
  return { amp, binHz: topHz / amp.length, resHz: 1 / (f.volts.length * f.xinc), topHz };
}

// Highest bin in lo…hi (never bin 0, the window's DC leftover) as a fractional bin and level. A local
// maximum is refined by a parabola through the logs of its three bins; null when the range is empty.
export function peakIn(amp: Float32Array, lo: number, hi: number): { bin: number; amp: number } | null {
  const from = Math.max(1, Math.round(lo)), to = Math.min(amp.length - 1, Math.round(hi));
  if (from > to) return null;
  let k = from;
  for (let i = from + 1; i <= to; i++) if (amp[i] > amp[k]) k = i;
  const a = amp[k - 1], b = amp[k], c = amp[k + 1] ?? Infinity;
  if (!(a > 0 && c > 0 && b >= a && b >= c)) return { bin: k, amp: b };
  const la = Math.log(a), lb = Math.log(b), lc = Math.log(c), curve = la - 2 * lb + lc;
  const shift = curve < 0 ? (0.5 * (la - lc)) / curve : 0;
  return { bin: k + shift, amp: Math.exp(lb - 0.25 * (la - lc) * shift) };
}

// The highest point within `reachHz` of `hz` (a marker's reading); null above half the sample rate.
export function peakNear(s: Spectrum, hz: number, reachHz: number): { hz: number; amp: number } | null {
  if (!(hz <= s.topHz)) return null;
  const found = peakIn(s.amp, (hz - reachHz) / s.binHz, (hz + reachHz) / s.binHz);
  return found && { hz: found.bin * s.binHz, amp: found.amp };
}

// Auto shows 1000 resolution steps (100 kHz at 1 ms/div), never past half the sample rate.
export type FftSpan = 'AUTO' | 'FULL';
export const fftSpanHz = (s: Spectrum, span: FftSpan) => (span === 'FULL' ? s.topHz : Math.min(s.topHz, 1000 * s.resHz));

// The strongest component and how far to trust it. Thresholds come from simulation: under 5 periods
// the level is rough, under 2 or within 2 resolutions of half the sample rate both values are.
type Peak = {
  hz: number; amp: number; withheld: 'none' | 'low' | 'limit' | null;
  fewPeriods: boolean; approxHz: boolean; approxLevel: boolean;
};

export function findPeak(s: Spectrum, vdiv: number, win: FftWindow): Peak {
  const found = peakIn(s.amp, 1, s.amp.length - 1) ?? { bin: 0, amp: 0 };
  const hz = found.bin * s.binHz, periods = hz / s.resHz;
  let withheld: Peak['withheld'] = null;
  if (found.amp < vdiv / 50) withheld = 'none';
  else if (periods < 2) withheld = 'low';
  else if (hz > s.topHz - 2 * s.resHz) withheld = 'limit';
  const rect = win === 'RECT', fewPeriods = periods < 5;
  return { hz, amp: found.amp, withheld, fewPeriods, approxHz: rect, approxLevel: rect || fewPeriods };
}

// --- THD: least-squares fit of DC + H1…H10 at the fundamental, not FFT bins (works from 2 periods, where
// Hann lobes of neighbouring harmonics overlap). Floor and minimum measured on a ZT703S, 0.23.20: the ADC's
// own harmonics read 0.17–0.44 % from 230 down to 76 codes peak-to-peak.
export const THD_MAX_H = 10, THD_FLOOR_PCT = 0.5, THD_MIN_PP_CODES = 75;
// Left over after the fit, of the fundamental's RMS: a square counted to H7 leaves ~25 %, two equal tones 100 %.
const THD_MAX_RESIDUAL = 0.5;
export type Thd = {
  hz: number; rms: number; // the fundamental
  top: number; // highest harmonic counted: under 0.9 × half the sample rate
  rel: number[]; // [h] = amplitude of Hh / H1 for 2 ≤ h ≤ top, NaN to THD_MAX_H
  pct: number; // RMS of rel[2..top], %
  why: 'periods' | 'limit' | 'clipped' | 'small' | 'aperiodic' | null; // why `pct` can't be trusted
};

// cos/sin of harmonics 1…(m − 1)/2 at angle (c0, s0) into row[1…m − 1]; row[0] stays 1 (DC).
function harmonicRow(row: Float64Array, c0: number, s0: number) {
  let c = c0, s = s0;
  for (let k = 1; k < row.length; k += 2) { row[k] = c; row[k + 1] = s; const nc = c * c0 - s * s0; s = s * c0 + c * s0; c = nc; }
}

// Normal equations of the fit (upper triangle of A) and the samples' sum of squares.
function normalEquations(v: Float32Array, cyc: number, m: number) {
  const A = Array.from({ length: m }, () => new Float64Array(m)), b = new Float64Array(m), row = new Float64Array(m);
  const c1 = Math.cos(2 * Math.PI * cyc), s1 = Math.sin(2 * Math.PI * cyc);
  let c0 = 1, s0 = 0, tot = 0;
  row[0] = 1;
  for (let i = 0; i < v.length; i++) {
    harmonicRow(row, c0, s0);
    const x = v[i];
    for (let r = 0; r < m; r++) { const rr = row[r], Ar = A[r]; b[r] += rr * x; for (let k = r; k < m; k++) Ar[k] += rr * row[k]; }
    tot += x * x;
    const n0 = c0 * c1 - s0 * s1; s0 = s0 * c1 + c0 * s1; c0 = n0;
    if ((i & 1023) === 1023) { const r = Math.hypot(c0, s0); c0 /= r; s0 /= r; } // keep the rotation on the unit circle
  }
  return { A, b, tot };
}

// Gaussian elimination of a symmetric system given as its upper triangle.
function solveSymmetric(A: Float64Array[], b: Float64Array) {
  const m = b.length, x = Array.from(b);
  for (let r = 0; r < m; r++) for (let k = 0; k < r; k++) A[r][k] = A[k][r];
  for (let i = 0; i < m; i++) for (let r = i + 1; r < m; r++) {
    const f = A[r][i] / A[i][i];
    for (let k = i; k < m; k++) A[r][k] -= f * A[i][k];
    x[r] -= f * x[i];
  }
  for (let i = m - 1; i >= 0; i--) { for (let k = i + 1; k < m; k++) x[i] -= A[i][k] * x[k]; x[i] /= A[i][i]; }
  return x;
}

// DC + harmonics 1…h at `cyc` cycles per sample: amplitudes ([0] = DC) and the residual sum of squares.
function harmonicFit(v: Float32Array, cyc: number, h: number) {
  const { A, b, tot } = normalEquations(v, cyc, 2 * h + 1), x = solveSymmetric(A, b);
  const rss = x.reduce((r, xi, i) => r - xi * b[i], tot);
  return { amp: [x[0], ...Array.from({ length: h }, (_, k) => Math.hypot(x[2 * k + 1], x[2 * k + 2]))], rss: Math.max(rss, 0) };
}

// Means of k-sample blocks: the fit on 65 536 samples took ~120 ms, on 8 192 ~20 ms. Unlike every k-th sample
// it folds no noise onto a harmonic; its known gain at each harmonic (blockGain) is divided out.
const THD_FIT_PTS = 8192;
function blockMeans(v: Float32Array, k: number) {
  if (k === 1) return v;
  const out = new Float32Array(Math.floor(v.length / k));
  for (let j = 0; j < out.length; j++) { let s = 0; for (let i = j * k; i < (j + 1) * k; i++) s += v[i]; out[j] = s / k; }
  return out;
}
// |mean of k samples of a tone at `cyc` cycles per sample| / its amplitude.
const blockGain = (cyc: number, k: number) => (k === 1 ? 1 : Math.abs(Math.sin(Math.PI * cyc * k) / (k * Math.sin(Math.PI * cyc))));

// The fundamental's exact cycles per sample: golden section within ±1 resolution of the spectrum's guess, to a
// phase error at the top harmonic under 1/100 turn over the record.
function fundamentalCycles(v: Float32Array, guess: number, top: number) {
  const n = v.length, g = (Math.sqrt(5) - 1) / 2, err = (cyc: number) => harmonicFit(v, cyc, 1).rss;
  let a = guess - 1 / n, b = guess + 1 / n, p = b - g * (b - a), q = a + g * (b - a), ep = err(p), eq = err(q);
  while (b - a > 0.01 / (n * top)) {
    if (ep > eq) { a = p; p = q; ep = eq; q = a + g * (b - a); eq = err(q); }
    else { b = q; q = p; eq = ep; p = b - g * (b - a); ep = err(p); }
  }
  return (a + b) / 2;
}

// Why the fit can't be trusted; `residual` and `h1rms` both of the fitted (block-mean) samples.
function thdWhy(f: Frame, periods: number, top: number, ppCodes: number, residual: number, h1rms: number): Thd['why'] {
  if (periods < 2) return 'periods';
  if (top < 2) return 'limit';
  if (f.clipped) return 'clipped';
  if (ppCodes < THD_MIN_PP_CODES) return 'small';
  return residual > THD_MAX_RESIDUAL * h1rms ? 'aperiodic' : null;
}

// Harmonics of the frame's periodic signal whose fundamental the spectrum found near `hz`.
export function harmonics(f: Frame, hz: number): Thd {
  const top = Math.min(THD_MAX_H, Math.floor(0.45 / (hz * f.xinc))), fitTop = Math.max(top, 1);
  // Blocks no longer than keeps the top harmonic under 0.45 cycles per block.
  const k = Math.max(1, Math.min(Math.ceil(f.volts.length / THD_FIT_PTS), Math.floor(0.45 / (fitTop * hz * f.xinc))));
  const v = blockMeans(f.volts, k), n = v.length, cyc = fundamentalCycles(v, hz * f.xinc * k, fitTop);
  const fit = harmonicFit(v, cyc, fitTop);
  const amp = fit.amp.map((x, h) => (h ? x / blockGain((h * cyc) / k, k) : x));
  const rel = Array.from({ length: THD_MAX_H + 1 }, (_, h) => (h >= 2 && h <= top ? amp[h] / amp[1] : NaN));
  const pct = 100 * Math.sqrt(rel.reduce((s, r) => (Number.isNaN(r) ? s : s + r * r), 0));
  const ppCodes = f.scale ? (2 * amp[1]) / f.scale.yinc : Infinity;
  const why = thdWhy(f, cyc * n, top, ppCodes, Math.sqrt(fit.rss / n), fit.amp[1] / Math.SQRT2);
  return { hz: cyc / (f.xinc * k), rms: amp[1] / Math.SQRT2, top, rel, pct, why };
}

// Why the spectrum may mislead, as ids in the order the panel lists them (the view holds the text).
// samples: analysed; screen: samples across the screen; swing and vdiv in volts. wireless: the read was cut
// to the link's limit (io/scope.ts WIRELESS_FFT_MAX), not the FFT_MAX a longer record setting would lift.
export const MIN_FFT_SAMPLES = 64;
type FftState = {
  samples: number; screen: number; clipped: boolean; swing: number; vdiv: number; peak: Peak | null; spanHz: number;
  wireless: boolean; thd: Thd | null;
};
export type FftNote = 'partial' | 'partialLink' | 'clipped' | 'small' | 'few' | 'low' | 'limit' | 'periods' | 'rect' | 'beyond' | 'thdSmall' | 'thdLimit';

export function fftNotes(s: FftState): FftNote[] {
  const p = s.peak;
  const active: Record<FftNote, boolean> = {
    partial: s.screen > s.samples && !s.wireless,
    partialLink: s.screen > s.samples && s.wireless,
    clipped: s.clipped,
    small: s.swing < s.vdiv,
    few: s.samples < MIN_FFT_SAMPLES,
    low: p?.withheld === 'low',
    limit: p?.withheld === 'limit',
    periods: p?.withheld === null && p.fewPeriods,
    rect: p?.approxHz === true,
    beyond: p != null && p.withheld !== 'none' && p.hz > s.spanHz,
    thdSmall: s.thd?.why === 'small',
    thdLimit: s.thd?.why === 'limit',
  };
  return (Object.keys(active) as FftNote[]).filter((id) => active[id]);
}

// Radix-2 decimation in time; N a power of two.
function fftInPlace(re: Float64Array, im: Float64Array) {
  const N = re.length, { cos, sin } = twiddlesFor(N);
  for (let i = 1, j = 0; i < N; i++) {
    let bit = N >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  // Values held in locals: about 20 % faster than re-reading the arrays.
  for (let len = 2; len <= N; len <<= 1) {
    const half = len >> 1, step = N / len;
    for (let i = 0; i < N; i += len) {
      for (let k = 0, t = 0; k < half; k++, t += step) {
        const wr = cos[t], wi = sin[t], a = i + k, b = a + half;
        const ar = re[a], ai = im[a], br = re[b], bi = im[b];
        const tr = br * wr - bi * wi, ti = br * wi + bi * wr;
        re[a] = ar + tr; im[a] = ai + ti;
        re[b] = ar - tr; im[b] = ai - ti;
      }
    }
  }
}

