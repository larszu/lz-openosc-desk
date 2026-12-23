// The meter's 4-20 mA current loop (firmware 0.23.30, OpenOSC measurement/dmm/current_loop.*). SCPI sends only the
// current, so the panel works out the percentage, the mapped value and the span tag the way the meter's screen does.

// SYST:DMM:CONT rows, in the order the panel reads them.
export const LOOP_ROWS = ['LOOPPRESET', 'LOOPLOW', 'LOOPHIGH', 'LOOPUNIT', 'LOOPRES', 'LOOPINPUT', 'LOOPXFER', 'LOOPNAMUR', 'LOOPDIGITS'] as const;
export type LoopRow = (typeof LOOP_ROWS)[number] | 'LOOPRESET';

// As the meter keeps them: endpoints in tenths, `unit` its LoopUnit index (0 Auto, 1 %), `preset` 0 = Custom.
export type LoopSet = {
  preset: number;
  low: number;
  high: number;
  unit: number;
  whole: boolean;
  zeroBased: boolean;
  sqrt: boolean;
  namur: boolean;
  scaled: boolean;
};

// SYST:DMM:CONT:OPT? LOOPPRESET / LOOPUNIT: index 0 is Custom / Auto.
export type LoopNames = { presets: string[]; units: string[] };

export type LoopTag = 'OPEN' | 'LOW' | 'HIGH' | 'FAULT LO' | 'FAULT HI';
export type LoopValue = { tag: LoopTag | null; percent: number | null; mapped: number | null };

const TENTHS_MAX = 1_000_000; // ±100000.0 (CurrentLoopSettings::MaximumTenths)
export const ENDPOINT_MAX = TENTHS_MAX / 10;
const EPS_MA = 1e-6; // CurrentLoop::SpanEpsilonMa
const OPEN_MA = 1;
const FAULT_LOW_MA = 3.6;
const FAULT_HIGH_MA = 21;
const UNIT_PERCENT = 1;
const NONE: LoopValue = { tag: null, percent: null, mapped: null };

// A choice or toggle answers `index,"name"`, a number a bare integer; `-113,"…"` is an error, not a value.
const CHOICE = /^\d+(,|$)/;
const NUMBER = /^-?\d+$/;
const NUMBER_ROWS = new Set<LoopRow>(['LOOPLOW', 'LOOPHIGH']);

export function parseLoopSet(replies: string[]): LoopSet | null {
  if (replies.length !== LOOP_ROWS.length) return null;
  const v = LOOP_ROWS.map((row, i) => {
    const r = replies[i].trim();
    return (NUMBER_ROWS.has(row) ? NUMBER : CHOICE).test(r) ? parseInt(r, 10) : NaN;
  });
  if (!v.every(Number.isFinite)) return null;
  const [preset, low, high, unit, res, input, xfer, namur, digits] = v;
  if (Math.abs(low) > TENTHS_MAX || Math.abs(high) > TENTHS_MAX) return null;
  return { preset, low, high, unit, whole: res === 1, zeroBased: input === 1, sqrt: xfer === 1, namur: namur === 1, scaled: digits === 1 };
}

// `SYST:DMM:CONT:OPT?` → `total,count,"name",...`. The firmware sends a `"` inside a name as `'` ("WC).
export function parseOptions(reply: string): { total: number; names: string[] } | null {
  const total = parseInt(reply, 10);
  if (!/^\d+,\d+/.test(reply) || !Number.isFinite(total)) return null;
  const names = [...reply.matchAll(/"([^"]*)"/g)].map((m) => m[1].replace(/'/g, '"'));
  return { total, names };
}

const zeroMa = (s: LoopSet) => (s.zeroBased ? 0 : 4);

// CurrentLoopSettings::fraction: only the square root saturates.
function fraction(ma: number, s: LoopSet): number {
  const linear = (ma - zeroMa(s)) / (20 - zeroMa(s));
  return s.sqrt ? Math.sqrt(Math.min(Math.max(linear, 0), 1)) : linear;
}

// CurrentLoop classify, in its order: reverse current is LOW even with NAMUR on; 0-20 mA skips OPEN and NAMUR.
function spanTag(ma: number, s: LoopSet): LoopTag | null {
  if (!s.zeroBased) {
    if (Math.abs(ma) < OPEN_MA - EPS_MA) return 'OPEN';
    if (ma < 0) return 'LOW';
    if (s.namur && ma <= FAULT_LOW_MA + EPS_MA) return 'FAULT LO';
    if (s.namur && ma >= FAULT_HIGH_MA - EPS_MA) return 'FAULT HI';
  }
  if (ma < zeroMa(s) - EPS_MA) return 'LOW';
  if (ma > 20 + EPS_MA) return 'HIGH';
  return null;
}

// `amps`: the meter's current, null for OL, blank or REL Δ (the meter shows neither values nor a tag then).
export function loopValue(amps: number | null, s: LoopSet): LoopValue {
  if (amps === null || !Number.isFinite(amps)) return NONE;
  const ma = amps * 1000;
  const tag = spanTag(ma, s);
  if (tag === 'OPEN') return { ...NONE, tag };
  const f = fraction(ma, s);
  return { tag, percent: f * 100, mapped: (s.low + f * (s.high - s.low)) / 10 };
}

const isDefaultSpan = (s: LoopSet) => s.low === 0 && s.high === 1000;
// The mapped value already is the percentage: the meter doesn't show it twice.
export const percentShown = (s: LoopSet) => !((s.unit === 0 && isDefaultSpan(s)) || s.unit === UNIT_PERCENT);

// CurrentLoop::unitText. `units`: the meter's names (SYST:DMM:CONT:OPT? LOOPUNIT), index 0 is Auto.
function loopUnit(s: LoopSet, units: string[]): string {
  if (s.unit === 0) return isDefaultSpan(s) ? '%' : '';
  return units[s.unit] ?? '';
}

// "50.0%", "50.0%RH", "72.5 °F", as the meter writes them.
const withUnit = (number: string, unit: string) => (unit ? `${number}${unit.startsWith('%') ? '' : ' '}${unit}` : number);

// cleanZero: what rounds to zero shows as zero, never "-0.0".
function fixed(v: number, dp: number): string {
  return (Math.abs(v) < (dp ? 0.05 : 0.5) ? 0 : v).toFixed(dp);
}

// The mapped value as the meter writes it: number and unit apart (the large digits), or together.
export const mappedParts = (v: number, s: LoopSet, units: string[]) => ({ text: fixed(v, s.whole ? 0 : 1), unit: loopUnit(s, units) });
export function mappedText(v: number | null, s: LoopSet, units: string[]): string {
  if (v === null) return '—';
  const { text, unit } = mappedParts(v, s, units);
  return withUnit(text, unit);
}
export const percentText = (v: number | null) => (v === null ? '—' : `${fixed(v, 1)}%`);

// A typed endpoint in tenths on the resolution's step, half away from zero as the meter rounds (roundWhole);
// null outside ±100000. With whole units the meter refuses (-222), not rounds, a value off the step.
export function endpointTenths(value: number, whole: boolean): number | null {
  if (!Number.isFinite(value) || Math.abs(value) > ENDPOINT_MAX) return null;
  const step = whole ? 10 : 1;
  const units = Number(((value * 10) / step).toPrecision(12)); // 12.35 * 10 is 123.49999…: still a half
  const rounded = Math.sign(units) * Math.round(Math.abs(units)) * step;
  return rounded || 0; // no -0
}
