// Device facts for ZT703S / ZT706S on OpenOSC 0.21.x, from the SCPI reference + measurements on a
// real ZT703S. Pickers use these lists
// because the firmware rejects off-step V/div (-222) — never offer free entry for them.
import { dmmRangeText, dmmValueText, fmtHz, type DmmFormat } from './format';
import { tcRange, type TcType } from './thermocouple';

export type Mode = 'dmm' | 'scope' | 'gen' | 'bode' | 'decode' | 'files';
export type Profile = 'DS1052' | 'XDM1041';

// Generator keeps whatever profile is active (no re-enumeration); Bode and the decoder need scope capture.
export const PROFILE_OF: Record<Mode, Profile | null> = {
  dmm: 'XDM1041',
  scope: 'DS1052',
  gen: null,
  bode: 'DS1052',
  decode: 'DS1052',
  files: null, // MMEM answers in both profiles
};

export const SWITCH_MS = 760; // measured scope⇄DMM SYST:MODE → *IDN? answered
export const RECONNECT_MS = 5000; // how long a reconnect waits for the device; it returns in ~SWITCH_MS

export const TIMEBASES = [
  10e-9, 25e-9, 50e-9, 100e-9, 250e-9, 500e-9,
  1e-6, 2e-6, 5e-6, 10e-6, 20e-6, 50e-6, 100e-6, 200e-6, 500e-6,
  1e-3, 2e-3, 5e-3, 10e-3, 20e-3, 50e-3, 100e-3, 200e-3, 500e-3,
  1, 2, 5, 10, 20,
];
// The meter's X-Y caps the timebase at 100 ms/div (firmware trace_move.hpp MaximumTimebaseNs: Roll starts above).
export const XY_TB_MAX = TIMEBASES.indexOf(100e-3);

// mV/div at the input, before probe ratio.
export const VDIV_MV = [20, 40, 50, 100, 200, 500, 1000, 2000, 2500, 5000, 10000];
// Probe ratios the firmware takes (CHANn:PROB); 20 and 200 from the 0.22 level (acquisition/probe_attenuation.hpp).
const PROBES = [1, 10, 50, 100, 500, 1000, 10000];
const PROBES_V022 = [1, 10, 20, 50, 100, 200, 500, 1000, 10000];
export const probesFor = (fw: string | undefined) => (fwHas(fw, 'v022') ? PROBES_V022 : PROBES);
export const MEM_DEPTHS = [65536, 131072, 262144, 524288];

export type Shape = 'SIN' | 'SQU' | 'TRI' | 'HALF' | 'POS' | 'RAMP';
export const SHAPES: { id: Shape; label: string }[] = [
  { id: 'SIN', label: 'Sine' },
  { id: 'SQU', label: 'Square' },
  { id: 'TRI', label: 'Triangle' },
  { id: 'HALF', label: 'Half sine' },
  { id: 'POS', label: 'Positive sine' },
  { id: 'RAMP', label: 'Ramp' },
];

// Scope trigger types (TRIG:MODE, firmware docs/SCOPE_TRIGGERS.md); all but Edge need FW.qualTrig.
// VID (Video, 0.22.11) is a state the meter can report, never offered: its settings (standard, sync, line)
// are set on the meter only.
export type TrigType = 'EDGE' | 'PULS' | 'RUNT' | 'SLOP' | 'VID';
export const TRIG_TYPES: { id: Exclude<TrigType, 'VID'>; label: string }[] = [
  { id: 'EDGE', label: 'Edge' },
  { id: 'PULS', label: 'Pulse' },
  { id: 'RUNT', label: 'Runt' },
  { id: 'SLOP', label: 'Rise/fall' },
];
// What TRIG:MODE? may answer: the offered types plus Video.
export const TRIG_READ_TYPES: TrigType[] = [...TRIG_TYPES.map((t) => t.id), 'VID'];
// TRIG:WHEN. Any is offered for Runt only; the firmware also accepts it for Pulse (measured 0.21.19).
export type TrigWhen = 'ANY' | 'LESS' | 'GRE' | 'INS' | 'OUTS';
// Runt and Rise/fall trigger on a band (TRIG:LEV:LOW/HIGH), the others on TRIG:EDGE:LEV.
export const isBand = (t: TrigType) => t === 'RUNT' || t === 'SLOP';
export const TRIG_TIME = { min: 1e-9, max: 1 }; // TRIG:TIME:LOW/UPP, seconds (TriggerSettings)
// The band level a Runt or Rise/fall trigger decides on (firmware docs/SCOPE_TRIGGERS.md): a positive runt
// its low, a negative one its high; a rise its high, a fall its low.
export const decidesHigh = (t: { type: TrigType; slope: 'POS' | 'NEG' }) => (t.type === 'SLOP') === (t.slope === 'POS');

// Per-model limits, from OpenOSC 0.21.7 source (generator/waveform.hpp, generator/capabilities.hpp,
// module_wave.cpp, acquisition/interleave.hpp) and the wiki's Supported Devices / Signal Generator.
// Both boards share scope timebases, V/div steps, DMM functions and the SCPI dialects; DMM ranges
// and resolution come from the device itself. ZT706S values are the firmware's nominal ones:
// upstream marks that board "not yet run on hardware".
export type Model = 'ZT703S' | 'ZT706S';
export const MODELS: Record<Model, {
  maxHz: Record<Shape, number>;
  minHz: number;
  duty: { min: number; max: number; step: number };
  levels: boolean; // ZT703S: DAC level profiles / codes / square drive
  amplitude: boolean; // ZT706S: SOUR:VOLT, 0.1 V steps
  counts: number;
}> = {
  ZT703S: {
    // Sine at exactly 344 kHz is rejected on hardware, so the UI ceiling sits just below.
    maxHz: { SIN: 343_999, SQU: 1_000_000, TRI: 100_000, HALF: 129_000, POS: 294_000, RAMP: 100_000 },
    minHz: 0.001,
    duty: { min: 0, max: 100, step: 0.5 },
    levels: true, amplitude: false, counts: 25000,
  },
  ZT706S: {
    maxHz: { SIN: 10_000_000, SQU: 2_000_000, TRI: 2_000_000, HALF: 2_000_000, POS: 2_000_000, RAMP: 200_000 },
    minHz: 1,
    duty: { min: 1, max: 100, step: 0.1 },
    levels: false, amplitude: true, counts: 66000,
  },
};

// "0.21.9" ≥ "0.21.8"; an unknown version counts as old.
export function fwAtLeast(fw: string | undefined, min: string): boolean {
  const a = (fw ?? '').match(/\d+/g)?.map(Number) ?? [], b = min.split('.').map(Number);
  for (let i = 0; i < b.length; i++) if ((a[i] ?? -1) !== b[i]) return (a[i] ?? -1) > b[i];
  return true;
}
// The oldest firmware the panel supports and the first firmware of each gated feature.
// desktop: WAV:FRAM?, WAV:POIN:MODE PEAK, WAV:MEAS?, MMEM (firmware docs/SCPI_DESKTOP.md).
// dacCap: a limit, not a feature (genMaxHz). qualTrig: TRIG:MODE PULS/RUNT/SLOP and their settings.
// v022: everything 0.22 adds that the panel sends or formats differently (grouped ACQ:STAT?/ACQ:SETT?,
// probes 20/200, SYST:DMM:TEMP:TYPE, per-value R/C prefix). One level, not one gate per pre-release:
// 0.22.0-0.22.11 count as 0.21. Values only newer firmware reports (VID, CNT?) need no gate.
// panelKeys: SYSTem:KEY, a panel key pressed over SCPI (src/panel.ts).
export const FW = { min: '0.21.4', dacCap: '0.21.8', desktop: '0.21.9', panelKeys: '0.21.15', qualTrig: '0.21.19', v022: '0.22.12' } as const;
export type FwFeature = keyof typeof FW;
// Below the minimum or unreadable: no gated feature at all.
export const fwHas = (fw: string | undefined, f: FwFeature) => fwAtLeast(fw, FW.min) && fwAtLeast(fw, FW[f]);

// ZT703S from 0.21.8: on the 200 MHz profile (the only one with USB) a DAC update takes ≥ 32 timer
// ticks, so a DAC shape plays at most 200 MHz / 32 / 28 points = 223.2 kHz (waveform.hpp
// SlowProfileTimerTicks, maximumMillihertz). Older firmware keeps the measured 0.21.4/0.21.5 limits.
const ZT703S_DAC_MAX = 223_214;
export function genMaxHz(model: Model, fw: string | undefined): Record<Shape, number> {
  const m = MODELS[model].maxHz;
  if (model !== 'ZT703S' || !fwHas(fw, 'dacCap')) return m;
  return { ...m, SIN: Math.min(m.SIN, ZT703S_DAC_MAX), POS: Math.min(m.POS, ZT703S_DAC_MAX) };
}

// ACQ:INT:STAT? blocker bits: why a requested interleave is not in force.
// Names follow InterleaveConditions::Blocker (acquisition/interleave.hpp).
const INTERLEAVE_BLOCKERS: [number, string][] = [
  [1, 'board'], [2, 'performance profile'], [4, 'timebase'], [8, 'not CH1 alone'], [16, 'Roll'],
  [32, 'internal capture'], [64, 'generator DAC'], [128, 'option off'],
];
export const interleaveBlockers = (bits: number) => INTERLEAVE_BLOCKERS.filter(([b]) => bits & b).map(([, name]) => name);

// ZT706S module: highest amplitude (V) for a shape at a frequency (module_wave.cpp limitMillivolts).
export function ampLimit(shape: Shape, hz: number): number {
  if (shape === 'SIN') return hz < 1e6 ? 5 : hz < 7e6 ? 4 : hz < 10e6 ? 3.5 : 3;
  if (shape === 'TRI' || shape === 'HALF' || shape === 'POS') return hz < 1e6 ? 5 : 4;
  return shape === 'RAMP' ? 4 : 5;
}

// ZT706S: the highest sine the module plays at an amplitude (capabilities.hpp sineMaximumMillihertz).
const sineMaxAt = (volts: number) => (volts <= 3 ? 10e6 : volts <= 3.5 ? 9.52e6 : volts <= 4 ? 6.9e6 : 995e3);

// ZT703S: the generator's DAC stream shares the bus with the capture, so the scope's maximum sample
// rate is halved while it runs (firmware bus_load.cpp). A Dedicated square on PWM (drive PWM, or from
// 1 kHz: waveform.hpp Levels::pwm) and the ZT706S module (UART) don't load the bus.
export function genHalvesScope(model: Model, g: { out: boolean; shape: Shape; prof: string; drive: string; freq: number }): boolean {
  const pwm = g.shape === 'SQU' && g.prof === 'DED' && (g.drive === 'PWM' || g.freq >= 1000);
  return model === 'ZT703S' && g.out && !pwm;
}
export const HALVED_NOTE = 'Generator on: scope max sample rate is halved while it runs (the DAC shares the bus with the capture).';

// Top of a Bode sweep: the sine limit, on the ZT706S also capped by the amplitude set.
export const bodeMaxHz = (model: Model, volts: number, fw: string | undefined) =>
  Math.min(genMaxHz(model, fw).SIN, MODELS[model].amplitude ? sineMaxAt(volts) : Infinity);

// A Bode point's timebase: at least 4 periods on the 10 divisions.
export const bodeTimebase = (f: number) => TIMEBASES.find((t) => t * 10 >= 4 / f) ?? TIMEBASES.at(-1)!;

// Estimated sweep time (s), fitted on a ZT703S (0.21.14): per point the settle plus 3 records
// (r = 10 × the timebase at 32 768 per channel), each arriving every 2r below 1 s and r + ~1.2 s above,
// at least ~0.5 s of commands and transfer; the ZT706S module adds ~0.6 s per command.
export const bodeEta = (plan: number[], model: Model) => plan.reduce((s, f) => {
  const r = 10 * bodeTimebase(f);
  return s + Math.max(0.5, Math.max(0.08, 5 / f) + 3 * (r + Math.min(r, 1.2))) + (model === 'ZT706S' ? 0.6 : 0);
}, 0);

// The Bode view shows a "slow signal" line on these points (they take ~3.5–24 s). Rounded like the
// SOUR:FREQ that pointCmds sends: bodePlan's 10 Hz point is 10.000000000000002.
export const bodeSlow = (f: number) => +f.toPrecision(6) <= 10;

// A sweep's range, stop already capped at the sine ceiling. 1 Hz is the lowest preset (~20 s a
// point). Stop at least 1 % over Start: narrow enough to zoom on a resonance (a 40 kHz transducer),
// wide enough that the points aren't one frequency. Null when valid.
const BODE_MIN_HZ = 1;
export const BODE_STARTS = [1, 10, 100, 1000]; // preset Start (Hz)
export const BODE_PPD = [5, 10, 20, 50]; // preset points per decade
export const BODE_COUNTS = [25, 50, 100, 200]; // Custom: points in the range
const BODE_MIN_SPAN = 1.01;
export function bodeRangeError(start: number, stop: number): string | null {
  if (start < BODE_MIN_HZ) return `Start can't go below ${fmtHz(BODE_MIN_HZ)}.`;
  if (start >= stop) return `Start (${fmtHz(start)}) must be below Stop (${fmtHz(stop)}).`;
  if (stop < BODE_MIN_SPAN * start) return `Stop must be at least 1 % above Start: ${fmtHz(BODE_MIN_SPAN * start)} or more.`;
  return null;
}

// Log-spaced frequencies, n ≥ 2, both ends included.
const logSpace = (start: number, stop: number, n: number) =>
  Array.from({ length: n }, (_, i) => start * (stop / start) ** (i / (n - 1)));

// Sweep frequencies at `ppd` points a decade (the presets).
export const bodePlan = (start: number, stop: number, ppd: number) =>
  logSpace(start, stop, Math.max(2, Math.round(Math.log10(stop / start) * ppd) + 1));

// The sweep a setting runs, shared by the Bode preview and the sweep; Stop capped at the sine ceiling.
// Custom spreads a total count over its range, as network analysers do: points a decade would leave
// a narrow span nearly empty (38–76 kHz at 50 a decade is 16 points).
export function bodeSweepPlan(b: { start: number; stop: number; custom: boolean; ppd: number; count: number }, max: number) {
  const stop = Math.min(b.stop, max);
  return b.custom ? logSpace(b.start, stop, b.count) : bodePlan(b.start, stop, b.ppd);
}

export type DmmFunc =
  | 'VDC' | 'VAC' | 'MVDC' | 'MVAC' | 'ADC' | 'AAC' | 'MADC' | 'MAAC'
  | 'RES' | 'CONT' | 'DIOD' | 'CAP' | 'TEMP';

// Ranges come from the device (SYST:DMM:RANG:LIST?). `dp`: a function it lists none for shows one
// layout, base unit and that many decimals (measured on the ZT703S; diode also OpenOSC dmm/scale.hpp).
export const DMM_FUNCS: { id: DmmFunc; label: string; short: string; base: string; dp?: number }[] = [
  { id: 'VDC', label: 'DC Voltage', short: 'V⎓', base: 'V' },
  { id: 'VAC', label: 'AC Voltage', short: 'V~', base: 'V' },
  { id: 'MVDC', label: 'DC Millivolts', short: 'mV⎓', base: 'V' },
  { id: 'MVAC', label: 'AC Millivolts', short: 'mV~', base: 'V' },
  { id: 'ADC', label: 'DC Current', short: 'A⎓', base: 'A' },
  { id: 'AAC', label: 'AC Current', short: 'A~', base: 'A' },
  { id: 'MADC', label: 'DC Milliamps', short: 'mA⎓', base: 'A' },
  { id: 'MAAC', label: 'AC Milliamps', short: 'mA~', base: 'A' },
  { id: 'RES', label: 'Resistance', short: 'Ω', base: 'Ω' },
  { id: 'CONT', label: 'Continuity', short: '•))', base: 'Ω', dp: 2 },
  { id: 'DIOD', label: 'Diode', short: '→|', base: 'V', dp: 3 },
  { id: 'CAP', label: 'Capacitance', short: '⊣⊢', base: 'F' },
  { id: 'TEMP', label: 'Temperature', short: '°C', base: '°C', dp: 1 },
];

export const HOLD_MODES = ['MAN', 'DEL', 'STAB', 'AUTO'] as const;
export type HoldMode = (typeof HOLD_MODES)[number];

// A channel's volts per division at the probe tip.
export const vdiv = (c: { vdivMv: number; probe: number }) => (c.vdivMv * c.probe) / 1000;

// Hazardous live voltage (common touch limits: 60 V DC, 30 V AC rms). OL on the top V range is above
// 1000 V. The firmware warns about neither (upstream #42).
const HAZARD = { VDC: { v: 60, text: '60 V DC' }, VAC: { v: 30, text: '30 V AC rms' } } as const;

export function hazard(func: DmmFunc, v: number | null, over: boolean, topRange: boolean): string | null {
  const h = func === 'VDC' || func === 'VAC' ? HAZARD[func] : null;
  if (!h) return null;
  const above = over ? topRange : v !== null && Math.abs(v) > h.v;
  return above ? `Hazardous voltage: above ${h.text}` : null;
}

const PREFIX: [number, string][] = [[1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p']];
// 5 digits: matches the firmware's range decimals on both models (dmm/ranges.cpp: ZT703S 2.5 V → 4
// decimals, 25000 counts; ZT706S 6.6 V → 4 decimals, 66000 counts).
const DIGITS = 5;
// Ranges the meter shows with one decimal where the digit rule gives two (OpenOSC dmm/ranges.cpp):
// 750 V AC and the ZT703S's 250 MΩ.
const ONE_DECIMAL = [750, 250e6];

// A function as recordings, the CSV and messages name it; an app thermocouple type in brackets.
export const dmmLabel = (func: DmmFunc, tc?: TcType | null) => DMM_FUNCS.find((x) => x.id === func)!.label + (tc ? ` (type ${tc})` : '');

// What the meter can read in a function, base unit (°F when set), for a typed trigger or chart value.
// Ranged functions: their top range (SYST:DMM:RANG:LIST?; null = not known, no limit), DC both signs.
// Diode 0…3.3 V (firmware DiodeScale), type K −270…1372 °C (TypeK), an app type its NIST span,
// continuity the display's counts at its two decimals. REL shows a difference: ± the whole span.
export function dmmLimits(func: DmmFunc, top: number | null, counts: number, tc: TcType | null, fahrenheit: boolean, rel: boolean): [number, number] {
  const [lo, hi] = dmmSpan(func, top ?? Infinity, counts, tc, fahrenheit);
  return rel ? [lo - hi, hi - lo] : [lo, hi];
}

function dmmSpan(func: DmmFunc, top: number, counts: number, tc: TcType | null, fahrenheit: boolean): [number, number] {
  if (func === 'TEMP') {
    const c = tc ? tcRange(tc) : [-270, 1372];
    return fahrenheit ? [c[0] * 1.8 + 32, c[1] * 1.8 + 32] : [c[0], c[1]];
  }
  if (func === 'DIOD') return [0, 3.3];
  if (func === 'CONT') return [0, counts / 100];
  return [func.endsWith('DC') ? -top : 0, top];
}

// A function's base unit; temperature follows the meter's °C/°F setting.
export const dmmBase = (func: DmmFunc, fahrenheit: boolean) => (fahrenheit && func === 'TEMP' ? '°F' : DMM_FUNCS.find((x) => x.id === func)!.base);

// How a multimeter value reads: resistance and capacitance with each value's own prefix on the 0.22 level
// (#168), as the meter's screen shows them; everything else, and older firmware, with the range's.
export const dmmFormatter = (fw: string | undefined, func: DmmFunc | undefined): DmmFormat =>
  (func === 'RES' || func === 'CAP') && fwHas(fw, 'v022') ? dmmValueText : dmmRangeText;

// A reading's unit and decimals: the function's fixed layout, else its active range's.
export function dmmScale(func: DmmFunc, rangeMax?: number, fahrenheit = false) {
  const base = dmmBase(func, fahrenheit), { dp } = DMM_FUNCS.find((x) => x.id === func)!;
  return dp === undefined ? scaleFor(rangeMax ?? 1, base) : { div: 1, unit: base, dp, lsd: 10 ** -dp };
}

// DMM display prefix and decimals from a range's maximum.
export function scaleFor(ref: number, base: string) {
  const r = Math.abs(ref) || 1;
  // The meter's 1000 V range is in V; its 999.9 nF and µF ranges stay in nF and µF (just under one).
  const [div, p] = PREFIX.find(([d]) => r / d >= 1 && !(r === 1000 && d > 1)) ?? PREFIX.at(-1)!;
  const digits = base === 'F' ? 4 : DIGITS; // capacitance ranges are 4-digit (9.999 nF … 99.99 mF) on both models
  const dp = ONE_DECIMAL.includes(r) ? 1 : Math.max(0, digits - 1 - Math.floor(Math.log10(r / div) + 1e-9));
  return { div, unit: p + base, dp, lsd: div * 10 ** -dp };
}
