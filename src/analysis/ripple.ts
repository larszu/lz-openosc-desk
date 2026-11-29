// Power-supply ripple on a full scope record: the DC level and what rides on it. Pure.
import { extent, findPeak, spectrumOf, type Frame } from '../dsp';

export type Ripple = {
  mean: number; pp: number; rms: number; // rms of the AC part, mean removed
  rmsPct: number | null; // of |mean|; null on a 0 V mean or AC coupling (the mean is then not the rail)
  dominantHz: number | null; // the spectrum's peak; null under 2 periods or no ripple at all
  acHint: boolean; // DC coupled and ripple under 2 % of the screen height: AC coupling would resolve it
};

// Under 2 periods the peak's frequency is a guess (the FFT panel withholds it the same way).
const MIN_PERIODS = 2;
// 8 div of screen, 256 ADC steps: 2 % of it is about 5 steps, too few to see the ripple's shape.
const AC_HINT = 0.02;

// The note for acHint, in the Analyses panel and the agent's analyses tool.
export const RIPPLE_AC_HINT = 'Ripple under 2 % of the screen height: set the channel to AC coupling and a lower volts/div to resolve it (the mean then reads 0).';

// `ac`: the channel was AC coupled, so the mean is ~0 V and says nothing about the supply.
export function ripple(f: Frame, vdiv: number, ac = false): Ripple {
  const v = f.volts, n = v.length;
  let sum = 0;
  for (let i = 0; i < n; i++) sum += v[i];
  const mean = n ? sum / n : 0;
  let sq = 0;
  for (let i = 0; i < n; i++) sq += (v[i] - mean) ** 2;
  const rms = n ? Math.sqrt(sq / n) : 0, { mn, mx } = extent(v), pp = n ? mx - mn : 0;
  let dominantHz: number | null = null;
  if (rms > 0) {
    const s = spectrumOf(f, 'HANN'), pk = findPeak(s, 0, 'HANN');
    if (pk.hz / s.resHz >= MIN_PERIODS) dominantHz = pk.hz;
  }
  return { mean, pp, rms, rmsPct: mean && !ac ? (100 * rms) / Math.abs(mean) : null, dominantHz, acHint: !ac && pp < AC_HINT * vdiv * 8 };
}
