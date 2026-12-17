// Distortion of a sine on a full scope record: harmonic table, THD, THD+N, SINAD, ENOB and SFDR.
// Pure, no device access; the spectrum is the one the FFT panel draws (src/dsp.ts), not a second FFT.
import { extent, findPeak, peakIn, spectrumOf, type FftWindow, type Frame, type Spectrum } from '../dsp';

// Equivalent noise bandwidth in resolution bins: what one bin's power gathers of white noise.
// Source: F. J. Harris, "On the use of windows for harmonic analysis with the DFT", Proc. IEEE 66
// (1978), table 1 (Hanning 1.50, Hamming 1.36, Blackman 1.73, rectangle 1.00).
const ENBW: Record<FftWindow, number> = { RECT: 1, HANN: 1.5, HAMM: 1.36, BLACK: 1.73 };
// Half the main lobe in resolution bins (first zero of the window's transform), plus one for a
// component between bins: the bins summed for one component's power.
const LOBE: Record<FftWindow, number> = { RECT: 1, HANN: 2, HAMM: 2, BLACK: 3 };
const lobeBins = (win: FftWindow) => LOBE[win] + 1;

// Below this the fundamental's lobe runs into the DC leftover: no table at all.
export const minPeriods = (win: FftWindow) => 2 * lobeBins(win);
// Under 10 periods the lobes of neighbouring harmonicTable start to share bins.
const FEW_PERIODS = 10;
// An 8-bit ADC's ideal SINAD is 6.02·8 + 1.76 = 49.9 dB, 8 bits ENOB; the scope's front end and the
// ADC's own errors cost about one bit, so a reading above 7 measures the scope, not the signal.
const ADC_ENOB = 7;

type HarmonicNote = 'few-periods' | 'clipped' | 'aliased' | 'adc-floor';
// What each note tells the person at the scope (the Analyses panel and the agent's analyses tool).
export const HARMONIC_NOTE: Record<HarmonicNote, string> = {
  'few-periods': 'Fewer than 10 periods in the record: neighbouring harmonicTable share bins. Use a slower timebase.',
  clipped: 'Signal clipped: the clipping itself makes harmonicTable. Raise volts/div.',
  aliased: 'Harmonics above half the sample rate are left out. Use a faster timebase to see them.',
  'adc-floor': 'ENOB above 7 bits measures the scope, not the signal: an ideal 8-bit ADC reaches 49.9 dB SINAD.',
};
type HarmonicRow = { k: number; hz: number; amp: number; dBc: number };
export type Harmonics = {
  f0: number; a1: number; rows: HarmonicRow[];
  thdPct: number; thdDb: number; thdnPct: number; sinadDb: number; enob: number;
  sfdrDb: number; spurHz: number; notes: HarmonicNote[];
};

const db = (ratio: number) => 20 * Math.log10(ratio);

// A frame whose samples touch the ADC rails: the flag when the reader set it, else from the scale
// (a record from fetchRecord carries no flag).
export function clippedOf(f: Frame): boolean {
  if (f.clipped !== undefined) return f.clipped;
  if (!f.scale) return false;
  const { yinc, zero, yref } = f.scale, rail = (b: number) => (b - yref - zero) * yinc;
  const { mn, mx } = extent(f.volts), tol = Math.abs(yinc) / 2;
  return mn <= Math.min(rail(0), rail(255)) + tol || mx >= Math.max(rail(0), rail(255)) - tol;
}

// Sum of bin powers over lo…hi, as V² (rms). The spectrum is zero-padded, so a resolution holds
// `pad` bins and one component's lobe sums to A²·ENBW·pad; white noise of σ² sums to 2σ²·ENBW·pad.
function power(s: Spectrum, win: FftWindow, lo: number, hi: number): number {
  const pad = s.resHz / s.binHz, from = Math.max(1, Math.round(lo)), to = Math.min(s.amp.length - 1, Math.round(hi));
  let sum = 0;
  for (let k = from; k <= to; k++) sum += s.amp[k] * s.amp[k];
  return sum / (2 * ENBW[win] * pad);
}

type Lobe = { bin: number; p: number };
// The component nearest `bin`: its peak within one lobe of it, and the power of the lobe around that peak.
function lobeAt(s: Spectrum, win: FftWindow, bin: number, m: number): Lobe {
  const pk = peakIn(s.amp, bin - m, bin + m), at = pk?.bin ?? bin;
  return { bin: at, p: power(s, win, at - m, at + m) };
}

// The highest bin outside DC and the fundamental's lobe: the spur SFDR is measured to.
function largestSpur(s: Spectrum, dcEnd: number, f0: number, m: number) {
  const below = peakIn(s.amp, dcEnd + 1, f0 - m - 1), above = peakIn(s.amp, f0 + m + 1, s.amp.length - 1);
  const pick = [below, above].filter((x) => x !== null).sort((a, b) => b.amp - a.amp)[0];
  return pick ?? { bin: 0, amp: 0 };
}

function harmonicRows(s: Spectrum, win: FftWindow, f0: Lobe, n: number, m: number) {
  const rows: Lobe[] = [f0];
  let aliased = false;
  for (let k = 2; k <= n; k++) {
    if (k * f0.bin + m > s.amp.length - 1) { aliased = true; break; }
    rows.push(lobeAt(s, win, k * f0.bin, m));
  }
  return { rows, aliased };
}

// null when the record holds no sine to measure: nothing above the noise, or under minPeriods(win).
export function harmonicTable(f: Frame, win: FftWindow = 'BLACK', n = 10): Harmonics | null {
  const s = spectrumOf(f, win), pk = findPeak(s, 0, win);
  const pad = s.resHz / s.binHz, m = lobeBins(win) * pad, periods = pk.hz / s.resHz;
  if (!(pk.amp > 0) || periods < minPeriods(win)) return null;
  const fund = lobeAt(s, win, pk.hz / s.binHz, m);
  const { rows, aliased } = harmonicRows(s, win, fund, n, m);
  const p1 = fund.p, pHarm = rows.slice(1).reduce((a, r) => a + r.p, 0);
  // Everything but DC (the window's leftover of the removed mean) and the fundamental.
  const pRest = Math.max(power(s, win, m + 1, s.amp.length - 1) - p1, 1e-30);
  const thd = Math.sqrt(pHarm / p1), thdn = Math.sqrt(pRest / p1), sinadDb = -db(thdn);
  const enob = (sinadDb - 1.76) / 6.02, spur = largestSpur(s, m, fund.bin, m);
  const a1 = Math.sqrt(2 * p1);
  const notes: HarmonicNote[] = [];
  if (periods < FEW_PERIODS) notes.push('few-periods');
  if (clippedOf(f)) notes.push('clipped');
  if (aliased) notes.push('aliased');
  if (enob > ADC_ENOB) notes.push('adc-floor');
  return {
    f0: fund.bin * s.binHz, a1,
    rows: rows.map((r, i) => { const amp = Math.sqrt(2 * r.p); return { k: i + 1, hz: r.bin * s.binHz, amp, dBc: db(amp / a1) }; }),
    // No harmonic under half the sample rate: THD is unknown, not zero (0 % would read as -∞ dB).
    thdPct: rows.length > 1 ? 100 * thd : NaN, thdDb: rows.length > 1 ? db(thd) : NaN, thdnPct: 100 * thdn, sinadDb, enob,
    sfdrDb: db(pk.amp / Math.max(spur.amp, 1e-30)), spurHz: spur.bin * s.binHz, notes,
  };
}
