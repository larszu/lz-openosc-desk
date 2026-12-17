// Scope calibration without SCPI: the meter's SYST:CAL:STAT? and stored-calibration replies, which ranges a reference fits, and the
// before/after numbers (firmware 0.23.1+, its docs/SCPI_DESKTOP.md → Scope calibration).
import type { Frame } from './frame';
import { N_ } from './i18n';

// kind,state,result,percent,run[,a,b,c]: GAIN in REVIEW/COMPLETE adds proposed gain, gain in force, span (codes).
export type CalStat = { kind: string; state: string; result: string; percent: number; run: number; values: number[] };

export function parseCalStat(text: string): CalStat | null {
  const f = text.trim().split(',');
  if (f.length < 5 || !Number.isFinite(+f[3]) || !Number.isFinite(+f[4])) return null;
  return { kind: f[0], state: f[1], result: f[2], percent: +f[3], run: +f[4], values: f.slice(5).map(Number) };
}

// SYST:CAL:GAIN? <ch>,<V/div>: `gain,enabled` (1 for a range never calibrated; `enabled` is one switch for every
// range of both channels, off = factory gain in force). NAN (bad channel or range) → null.
export function parseCalGain(text: string): { gain: number; enabled: boolean } | null {
  const [g, e] = text.trim().split(',');
  return Number.isFinite(+g) && (e === '0' || e === '1') ? { gain: +g, enabled: e === '1' } : null;
}

// ADC codes a division (measured on the bench). The meter takes 40–110 codes from its factory scale; 2 codes in from each
// end so the estimate never offers a run it refuses at the edge (a -222 is still shown when it does).
const CODES_PER_DIV = 26.7;
const SPAN = [42, 108] as const;
export const spanCodes = (vref: number, probe: number, vdivMv: number) => (Math.abs(vref) / probe / (vdivMv / 1000)) * CODES_PER_DIV;
export const spanFits = (codes: number) => codes >= SPAN[0] && codes <= SPAN[1];
// The reference at the tip that fits a range: [low, high] volts.
export const refRange = (probe: number, vdivMv: number) => SPAN.map((c) => (c / CODES_PER_DIV) * (vdivMv / 1000) * probe);

// The meter's gain is reference ÷ reading at its built-in scale, so the range read gOld / gNew of the reference.
export const gainBefore = (gNew: number, gOld: number) => gOld / gNew - 1;

// A record's mean in volts; clipped when a sample sits on either end of the 8-bit range.
export function frameMean(f: Frame): { mean: number; clipped: boolean } {
  // Half a code inside each rail: the samples are Float32 and would miss the exact limit.
  const s = f.scale!, volt = (b: number) => (b - s.yref - s.zero) * s.yinc;
  const lo = Math.min(volt(0.5), volt(254.5)), hi = Math.max(volt(0.5), volt(254.5));
  let sum = 0, clipped = false;
  for (const v of f.volts) {
    sum += v;
    if (v <= lo || v >= hi) clipped = true;
  }
  return { mean: sum / f.volts.length, clipped };
}

// The meter's result word, in the panel's words (raw word for one it doesn't know).
export const CAL_RESULTS: Record<string, string> = {
  CANCELLED: N_('cancelled'), INPUT: N_('the input was not as asked (grounded? reference on the tip?)'), BUSY: N_('the meter is busy'),
  UNCALIBRATED: N_('no factory calibration'), TIMEOUT: N_('timed out'), IO: N_('calibration file not saved'), HARDWARE: N_('hardware error'),
  RESTORE: N_('settings not restored'), SHADOWED: N_('hardware zero in force'),
};

export type GainResult = { before: number; after: number | null; volts: number | null; clipped: boolean } | { error: string };
export type ZeroResult = { at: string[]; before: number[]; after: number[] | null } | { error: string };
// step: the meter's state (RUN, WAIT, RETRY, REVIEW) or the panel's after-check (CHECK, GROUND, CHECK_GND).
export type CalRun = { ch: 0 | 1 | null; vdivMv: number; vref: number; step: string; percent: number; values: number[]; note: string | null };
// What the meter holds (SYST:CAL:ZERO? HARD/SOFT/FACT, SYST:CAL:GAIN? per cellKey); null on firmware without the queries.
type CalStored = { zero: string; gain: Record<string, number>; enabled: boolean };
export type CalView = { run: CalRun | null; gain: Record<string, GainResult>; zero: ZeroResult | null; stored: CalStored | null };
export const CAL_NONE: CalView = { run: null, gain: {}, zero: null, stored: null };
export const cellKey = (ch: 0 | 1, vdivMv: number) => `${ch}:${vdivMv}`;
