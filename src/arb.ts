// AWG tables (codes 0–4095): the meter's CSV format, built-in presets, a scope trace, and the
// SOUR:ARB:DATA block payload (little-endian int16, firmware docs/AWG.md).
import type { Model, MODELS } from './device';
import { N_, t } from './i18n';

export const CODE_MAX = 4095;
export type ArbLimits = NonNullable<(typeof MODELS)[Model]['arb']>;

export const pointsError = (n: number, lim: ArbLimits) =>
  n < lim.minPts || n > lim.maxPts ? t('{n} points: this meter takes {min} to {max}', { n, min: lim.minPts, max: lim.maxPts }) : null;
export const rateError = (sps: number, lim: ArbLimits) =>
  Number.isInteger(sps) && sps >= 1 && sps <= lim.maxRate ? null : t('The sample rate is a whole number from 1 to {max} S/s', { max: lim.maxRate });

// The meter's own rules: one whole code a line, the first non-comment line may be a heading, blank lines and
// `#` comments, LF or CRLF, a UTF-8 BOM. Codes are used as they are.
export function parseArbCsv(text: string, lim: ArbLimits): { codes: Uint16Array } | { error: string } {
  const codes: number[] = [];
  const lines = text.replace(/^﻿/, '').split('\n');
  let first = true;
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i].replace(/\r$/, '').trim();
    if (!s || s.startsWith('#')) continue;
    const heading = first && !/^[-+.\d]/.test(s);
    first = false;
    if (heading) continue;
    if (!/^\d+$/.test(s) || +s > CODE_MAX) return { error: t('Line {line}: "{text}" is not a whole code from 0 to {max}', { line: i + 1, text: s.slice(0, 24), max: CODE_MAX }) };
    codes.push(+s);
  }
  const bad = pointsError(codes.length, lim);
  return bad ? { error: bad } : { codes: Uint16Array.from(codes) };
}

// Lowest sample → `low`, highest → `high`. null for a flat input (nothing to scale).
function toCodes(v: ArrayLike<number>, low: number, high: number): Uint16Array | null {
  let mn = Infinity, mx = -Infinity;
  for (let i = 0; i < v.length; i++) { mn = Math.min(mn, v[i]); mx = Math.max(mx, v[i]); }
  if (!(mx > mn)) return null;
  return Uint16Array.from(v, (x) => Math.round(low + ((x - mn) / (mx - mn)) * (high - low)));
}

const bump = (p: number, at: number, width: number) => Math.exp(-(((p - at) / width) ** 2));
// For fun: a filled shape. Even samples trace its top outline, odd ones its bottom, and a scope's vectors join
// each pair, so it shows solid. The output swings full height at half the rate: above ~100 kS/s the ZT703S output
// can't follow and shows the pair's average instead (owner bench: 200 points at ~6.9 MS/s drew a V for the heart).
const silhouette = (top: (p: number) => number, bottom: (p: number) => number) => (p: number, i: number) => (i % 2 ? bottom(p) : top(p));
// [x, y] keypoints in x order, straight between; a repeated x is a vertical step.
const along = (pts: number[][]) => (x: number) => {
  const k = pts.findIndex(([px]) => px > x);
  if (k <= 0) return pts[k < 0 ? pts.length - 1 : 0][1];
  const [[x0, y0], [x1, y1]] = [pts[k - 1], pts[k]];
  return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
};
// The classic heart: upper lobes √(1 − (|x| − 1)²), lower point acos(1 − |x|) − π, over |x| ≤ 2; flat outside.
const heartX = (p: number) => Math.abs((p - 0.5) * 5);
const heart = silhouette(
  (p) => (heartX(p) <= 2 ? Math.sqrt(1 - (heartX(p) - 1) ** 2) : 0),
  (p) => (heartX(p) <= 2 ? Math.acos(1 - heartX(p)) - Math.PI : 0),
);
// A duck facing left, as the classic scope duck: a line rises into the beak, head, neck, a full body, legs below,
// and the tail slopes back down to where the next period starts.
const duck = silhouette(
  along([[0, 0], [0.14, 0.62], [0.19, 0.66], [0.2, 0.74], [0.24, 0.8], [0.28, 0.74], [0.3, 0.6], [0.34, 0.42], [0.4, 0.48], [0.5, 0.5], [0.6, 0.48], [0.7, 0.42], [0.78, 0.5], [0.8, 0.52], [1, 0]]),
  along([[0, 0], [0.14, 0.6], [0.19, 0.58], [0.2, 0.52], [0.24, 0.5], [0.28, 0.52], [0.3, 0.44], [0.34, 0.2], [0.38, 0.1], [0.44, 0.04], [0.46, 0.03], [0.465, -0.3], [0.475, -0.3], [0.48, 0.02], [0.56, 0.02], [0.565, -0.3], [0.575, -0.3], [0.58, 0.03], [0.64, 0.06], [0.7, 0.12], [0.78, 0.3], [0.8, 0.5], [1, 0]]),
);
// A shark swimming right: long tail with its lower lobe, a narrow stalk, dorsal fin, pelvic fin, pectoral fin.
const shark = silhouette(
  along([[0, 0.72], [0.05, 0.71], [0.09, 0.675], [0.17, 0.58], [0.225, 0.55], [0.315, 0.55], [0.45, 0.625], [0.626, 0.705], [0.626, 0.845], [0.646, 0.845], [0.702, 0.75], [0.787, 0.69], [0.876, 0.61], [0.955, 0.54], [1, 0.49]]),
  along([[0, 0.71], [0.08, 0.55], [0.085, 0.36], [0.1, 0.36], [0.17, 0.39], [0.29, 0.41], [0.34, 0.4], [0.433, 0.375], [0.433, 0.275], [0.494, 0.275], [0.51, 0.29], [0.6, 0.265], [0.8, 0.27], [0.885, 0.15], [0.89, 0.31], [0.92, 0.33], [0.955, 0.38], [0.99, 0.46], [1, 0.49]]),
);
const sin = (cycles: number) => Math.sin(2 * Math.PI * cycles);
// One period each, p in [0, 1); any scale (toCodes spans low..high). `i` seeds the noise, so a table is stable.
// `fine`: several cycles a period, so it needs enough points to show.
export const PRESETS: { id: string; label: string; at: (p: number, i: number) => number; filled?: boolean; fine?: boolean }[] = [
  { id: 'sine', label: N_('Sine'), at: (p) => -Math.cos(2 * Math.PI * p) },
  { id: 'square', label: N_('Square'), at: (p) => (p < 0.5 ? 1 : 0) },
  { id: 'sinc', label: N_('Sinc'), at: (p) => { const x = (p - 0.5) * 8 * Math.PI; return x ? Math.sin(x) / x : 1; } },
  { id: 'decay', label: N_('Exp. decay'), at: (p) => Math.exp(-5 * p) },
  { id: 'stairs', label: N_('Staircase'), at: (p) => Math.floor(p * 8) },
  { id: 'noise', label: N_('Noise'), at: (_, i) => { const s = Math.sin(i * 12.9898 + 78.233) * 43758.5453; return s - Math.floor(s); } },
  { id: 'pulse', label: N_('Pulse'), at: (p) => (p < 0.1 ? 1 : 0) },
  { id: 'dc', label: 'DC', at: () => 0 }, // flat: presetTable holds the high code
  { id: 'burst', label: N_('Burst'), at: (p) => (p < 0.5 ? sin(8 * p) : 0), fine: true },
  { id: 'chirp', label: N_('Chirp'), at: (p) => sin(p + 5 * p * p), fine: true }, // 1 → 11 cycles: 6 whole, so the wrap joins
  { id: 'am', label: 'AM', at: (p) => (1 + 0.5 * sin(p)) * sin(10 * p), fine: true },
  { id: 'harm', label: N_('Harmonics'), at: (p) => sin(p) + 0.1 * sin(2 * p) + 0.05 * sin(3 * p) }, // THD √(0.1² + 0.05²) = 11.2 %
  { id: 'ecg', label: N_('Cardiac'), at: (p) => 0.15 * bump(p, 0.2, 0.025) - 0.12 * bump(p, 0.36, 0.008) + bump(p, 0.38, 0.01) - 0.25 * bump(p, 0.4, 0.008) + 0.3 * bump(p, 0.65, 0.05) },
  { id: 'heart', label: N_('Heart'), at: heart, filled: true },
  { id: 'duck', label: N_('Duck'), at: duck, filled: true },
  { id: 'shark', label: N_('Shark'), at: shark, filled: true },
];

export const presetTable = (id: string, n: number, low: number, high: number) => {
  const p = PRESETS.find((x) => x.id === id) ?? PRESETS[0];
  return toCodes(Array.from({ length: n }, (_, i) => p.at(i / n, i)), low, high) ?? new Uint16Array(n).fill(high);
};

// The whole trace resampled (linear) to n points, one period's worth: sample i sits at i·len/n, so the last point
// doesn't repeat the first. null for a flat trace.
export function fromTrace(v: Float32Array, n: number, low: number, high: number): Uint16Array | null {
  const out = Array.from({ length: n }, (_, i) => {
    const x = (i * v.length) / n, j = Math.floor(x), k = Math.min(j + 1, v.length - 1);
    return v[j] + (v[k] - v[j]) * (x - j);
  });
  return toCodes(out, low, high);
}

export function arbBlock(codes: Uint16Array): Uint8Array {
  const out = new Uint8Array(codes.length * 2), view = new DataView(out.buffer);
  codes.forEach((c, i) => view.setInt16(i * 2, c, true));
  return out;
}
export function codesOf(block: Uint8Array): Uint16Array {
  const view = new DataView(block.buffer, block.byteOffset, block.byteLength);
  return Uint16Array.from({ length: block.length >> 1 }, (_, i) => view.getInt16(i * 2, true));
}
