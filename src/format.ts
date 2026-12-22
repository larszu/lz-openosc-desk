// Text in and out: SI formatting of readouts and parsing of typed values. No device facts here.
import { t } from './i18n';

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function fmtTime(s: number): string {
  const a = Math.abs(s);
  if (a === 0) return '0 s';
  if (a < 1e-6) return `${+(s * 1e9).toPrecision(4)} ns`;
  if (a < 1e-3) return `${+(s * 1e6).toPrecision(4)} µs`;
  if (a < 1) return `${+(s * 1e3).toPrecision(4)} ms`;
  return `${+s.toPrecision(4)} s`;
}

// A stopwatch reading: `m:ss`, `h:mm:ss`, `N d hh:mm:ss`; with `tenths`, `4.2 s` under a minute.
export function fmtDuration(s: number, tenths = false): string {
  s = Math.max(0, s); // a PC clock step back
  if (tenths && s < 59.95) return `${s.toFixed(1)} s`;
  const n = Math.round(s), d = Math.floor(n / 86400), h = Math.floor(n / 3600) % 24, m = Math.floor(n / 60) % 60, sec = n % 60;
  const p = (x: number) => String(x).padStart(2, '0');
  if (d) return `${d} d ${p(h)}:${p(m)}:${p(sec)}`;
  return h ? `${h}:${p(m)}:${p(sec)}` : `${m}:${p(sec)}`;
}

// dB levels of an AC voltage, each 20·log10(V / ref): dBm @R is 1 mW into R, so ref = √(R · 1 mW).
// dB rel's ref is the one the user captured.
export const DB_TYPES = [
  { id: 'dBm50', label: 'dBm @50Ω', unit: 'dBm', ref: Math.sqrt(0.05) },
  { id: 'dBm600', label: 'dBm @600Ω', unit: 'dBm', ref: Math.sqrt(0.6) },
  { id: 'dBu', label: 'dBu', unit: 'dBu', ref: Math.sqrt(0.6) },
  { id: 'dBV', label: 'dBV', unit: 'dBV', ref: 1 },
  { id: 'dBrel', label: 'dB rel', unit: 'dB', ref: null },
] as const;
export type DbType = (typeof DB_TYPES)[number]['id'];
export const DB_IDS = DB_TYPES.map((d) => d.id);

// null for no level: a reading that is not a positive number, or dB rel without a reference.
export function dbLevel(v: number | null, type: DbType, rel: number | null): number | null {
  const ref = DB_TYPES.find((d) => d.id === type)!.ref ?? rel;
  return v !== null && Number.isFinite(v) && v > 0 && ref !== null && ref > 0 ? 20 * Math.log10(v / ref) : null;
}

export function fmtVolt(v: number): string {
  const a = Math.abs(v);
  if (a !== 0 && a < 1) return `${+(v * 1e3).toPrecision(4)} mV`;
  return `${+v.toPrecision(4)} V`;
}

// Charge text, signed, never finer than 1 mAh (owner: no sub-mAh digits; the meter shows four
// significant digits): whole mAh below 1 Ah, Ah with three decimals from there.
export function fmtCharge(ah: number): string {
  const mah = Math.sign(ah) * Math.round(Math.abs(ah) * 1000) || 0; // halves away from zero both signs; no "-0"
  return Math.abs(mah) < 1000 ? `${mah} mAh` : `${(mah / 1000).toFixed(3)} Ah`;
}

export function fmtHz(f: number, compact = false): string {
  const [v, u] = f >= 1e6 ? [f / 1e6, 'MHz'] : f >= 1e3 ? [f / 1e3, 'kHz'] : [f, 'Hz'];
  return `${compact ? +v.toPrecision(3) : v.toPrecision(5)} ${u}`;
}

const SI_PREFIX = ['p', 'n', 'µ', 'm', '', 'k', 'M', 'G']; // 10^-12 … 10^9

// A live readout that doesn't jump: `digits` significant digits with trailing zeros kept, and a
// sticky prefix that changes only when the value leaves [0.95, 1000) of the current one, so a
// reading hovering at an edge (999.8 Hz ↔ 1.0002 kHz) keeps its unit. Pass `exp` back next time.
export function fmtStable(v: number, unit: string, digits: number, prev?: number): { text: string; exp: number } {
  if (!Number.isFinite(v)) return { text: '—', exp: prev ?? 0 };
  const a = Math.abs(v), r = prev === undefined ? NaN : a / 10 ** prev;
  const natural = a ? Math.floor(Math.log10(a) / 3) * 3 : (prev ?? 0);
  const exp = clamp((r >= 0.95 && r < 1000) || a === 0 ? (prev ?? natural) : natural, -12, 9);
  const x = v / 10 ** exp;
  const dp = x ? clamp(digits - 1 - Math.floor(Math.log10(Math.abs(x))), 0, digits - 1) : digits - 1;
  const s = x.toFixed(dp);
  if (Math.abs(+s) >= 1000 && exp < 9) return fmtStable(v, unit, digits, exp + 3); // 999.996 rounds to 1000.0
  return { text: `${s} ${SI_PREFIX[(exp + 12) / 3]}${unit}`, exp };
}

// A multimeter value as text and unit, in its view's scale (`dmmScale`), `extra` decimals more (statistics).
// Two formats, one per firmware (`dmmFormatter` in device.ts picks): release firmware's and the 0.22 level's.
type DmmScale = { div: number; unit: string; dp: number; lsd: number };
export type DmmFormat = (v: number, sc: DmmScale, extra?: number) => { text: string; unit: string };

// Release firmware: the range's prefix and decimals, for every function.
export const dmmRangeText: DmmFormat = (v, sc, extra = 0) => ({ text: (v / sc.div).toFixed(sc.dp + extra), unit: sc.unit });

// 0.22 level (upstream #168): resistance and capacitance take each value's own prefix as the meter's screen
// does (measurement/dmm/display_prefix.hpp): round to the meter's digit, then Ω/kΩ/MΩ or pF/nF/µF so
// 1 ≤ |v| < 1000 where it can (µF the largest), decimals never finer than the digit, whole zeros when the
// digit is coarser, zero in the digit's unit, never "-0". Other units, and a value wider than the meter's
// 5 digits, as the range shows them.
const PREFIX_STEPS: Record<string, [number, string][]> = {
  'Ω': [[0, 'Ω'], [3, 'kΩ'], [6, 'MΩ']],
  F: [[-12, 'pF'], [-9, 'nF'], [-6, 'µF']],
};
export const dmmValueText: DmmFormat = (v, sc, extra = 0) => {
  const steps = PREFIX_STEPS[sc.unit.at(-1)!];
  const e = Math.round(Math.log10(sc.lsd)) - extra; // the meter's digit as a power of ten
  const counts = Math.round(v / 10 ** e), magnitude = Math.abs(counts);
  if (!steps || !Number.isFinite(counts)) return dmmRangeText(v, sc, extra);
  const top = e + String(magnitude).length - 1; // the leading digit's power (zero: the digit's own)
  const [stepExp, unit] = steps.reduce((best, step) => (step[0] <= top ? step : best), steps[0]);
  const shown = e > stepExp ? magnitude * 10 ** (e - stepExp) : magnitude; // whole zeros
  if (shown >= 10 ** (5 + extra)) return dmmRangeText(v, sc, extra);
  const decimals = Math.max(0, stepExp - e);
  const digits = String(shown).padStart(decimals + 1, '0');
  const number = decimals ? `${digits.slice(0, -decimals)}.${digits.slice(-decimals)}` : digits;
  return { text: `${counts < 0 && magnitude ? '-' : ''}${number}`, unit };
};

// Powers of ten per SI prefix; both micro signs (U+00B5 micro, U+03BC Greek mu) and u.
const PREFIX_EXP = new Map(Object.entries({ p: -12, n: -9, u: -6, 'µ': -6, 'μ': -6, m: -3, k: 3, K: 3, M: 6, G: 9 }));

// A typed resistance in [lo, hi] Ω (Bode's series R, MATH ÷ R): the value, or the note refusing it.
export function parseR(text: string, lo: number, hi: number): number | string {
  const v = parseSI(text, 'Ω'), ohm = (x: number) => fmtStable(x, 'Ω', 1).text;
  if (v === null) return t('"{text}" is not a resistance: try 100, 4.7k or 1 kΩ.', { text: text.trim() });
  return v < lo || v > hi ? t('R must be {min} to {max}.', { min: ohm(lo), max: ohm(hi) }) : v;
}

// Typed number: "50us", "50 µs", "1.2ms", "2e-6", "10 kHz", "-1.5 V". The unit is optional and
// matched in any case; m is milli and M is mega (case matters only there). Null when it isn't one.
// "4k7" is 4.7k (the prefix stands for the decimal point). Null for an overflow ("1e300G").
export function parseSI(text: string, unit: string): number | null {
  const t = text.trim().replace(/^([+-]?\d+)([pnuµμmkKMG])(\d+)/, '$1.$3$2');
  const m = t.match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:[eE]([+-]?\d+))?\s*(.*)$/);
  if (!m) return null;
  let rest = m[3];
  if (unit && rest.toLowerCase().endsWith(unit.toLowerCase())) rest = rest.slice(0, -unit.length).trim();
  const p = rest === '' ? 0 : PREFIX_EXP.get(rest);
  if (p === undefined) return null;
  // Scaling the decimal exponent, not multiplying: 1.2 m is exactly 0.0012, not 0.0012000000000000001.
  const v = parseFloat(`${m[1]}e${Number(m[2] ?? 0) + p}`);
  return Number.isFinite(v) ? v : null;
}

// Typed frequency: "10k", "10 kHz", "2.5MHz", "1e3", "500 mHz". Null when it isn't a positive number.
export function parseHz(text: string): number | null {
  const f = parseSI(text, 'Hz');
  return f !== null && f > 0 ? f : null;
}

// A keystroke that begins a typed frequency. Modified digits are browser shortcuts; Shift stays
// allowed because some layouts need it for digits.
export function startsFreqEntry(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>): boolean {
  return /^[\d.]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey;
}
