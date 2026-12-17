// Computed traces from a full record (#142): the sum, difference, product (power with a probe or
// shunt factor), ratio, inversion, integral and derivative of the channels, with a vertical unit
// of their own, and the numbers read off any trace. Pure.
import type { Frame } from '../dsp';

export type MathTraceOp = 'add' | 'sub' | 'mul' | 'div' | 'inv' | 'int' | 'diff';
export const MATH_OPS: { id: MathTraceOp; label: string; two: boolean }[] = [
  { id: 'add', label: 'CH1 + CH2', two: true }, { id: 'sub', label: 'CH1 − CH2', two: true }, { id: 'mul', label: 'CH1 × CH2', two: true },
  { id: 'div', label: 'CH1 / CH2', two: true }, { id: 'inv', label: 'Invert', two: false }, { id: 'int', label: 'Integrate', two: false }, { id: 'diff', label: 'Differentiate', two: false },
];

type MathTrace = { volts: Float32Array; xinc: number; unit: string };

// a: the first (or only) channel, b: the second; k scales the result (shunt or probe factor, e.g. A/V
// for power); unitA/unitB are the channel units ('V'), so the result carries the right one.
export function mathTrace(op: MathTraceOp, a: Frame, b: Frame | null, k = 1, unitA = 'V', unitB = 'V'): MathTrace {
  const two = MATH_OPS.find((o) => o.id === op)!.two;
  if (two && !b) throw new Error('This operation needs both channels on');
  const n = two ? Math.min(a.volts.length, b!.volts.length) : a.volts.length, out = new Float32Array(n), dt = a.xinc;
  switch (op) {
    case 'add': for (let i = 0; i < n; i++) out[i] = k * (a.volts[i] + b!.volts[i]); break;
    case 'sub': for (let i = 0; i < n; i++) out[i] = k * (a.volts[i] - b!.volts[i]); break;
    case 'mul': for (let i = 0; i < n; i++) out[i] = k * a.volts[i] * b!.volts[i]; break;
    case 'div': for (let i = 0; i < n; i++) out[i] = b!.volts[i] === 0 ? NaN : (k * a.volts[i]) / b!.volts[i]; break;
    case 'inv': for (let i = 0; i < n; i++) out[i] = -k * a.volts[i]; break;
    case 'int': { let acc = 0; for (let i = 0; i < n; i++) { acc += k * a.volts[i] * dt; out[i] = acc; } break; }
    case 'diff': for (let i = 1; i < n - 1; i++) out[i] = (k * (a.volts[i + 1] - a.volts[i - 1])) / (2 * dt); if (n > 1) { out[0] = out[1]; out[n - 1] = out[n - 2]; } break;
  }
  const unit = { add: unitA, sub: unitA, mul: `${unitA}·${unitB}`, div: `${unitA}/${unitB}`, inv: unitA, int: `${unitA}·s`, diff: `${unitA}/s` }[op];
  return { volts: out, xinc: dt, unit };
}

// The readings on any trace (NaN samples left out).
export function traceStats(v: Float32Array): { min: number; max: number; pp: number; mean: number; rms: number } | null {
  let n = 0, mn = Infinity, mx = -Infinity, sum = 0, sq = 0;
  for (const x of v) { if (Number.isNaN(x)) continue; n++; if (x < mn) mn = x; if (x > mx) mx = x; sum += x; sq += x * x; }
  return n ? { min: mn, max: mx, pp: mx - mn, mean: sum / n, rms: Math.sqrt(sq / n) } : null;
}
