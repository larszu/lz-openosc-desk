// Device facts for ZT703S / ZT706S on OpenOSC 0.21.x, from the SCPI reference + measurements on a
// real ZT703S. Pickers use these lists
// because the firmware rejects off-step V/div (-222) — never offer free entry for them.
import { N_, t } from './i18n';
import { dmmRangeText, dmmValueText, fmtHz, type DmmFormat } from './format';
import { tcRange, type TcType } from './thermocouple';
import type { Caps, GenCaps, Steps } from './caps';


export type Mode = 'dmm' | 'scope' | 'gen' | 'bode' | 'decode' | 'files';
export type Profile = 'DS1052' | 'XDM1041';

// The second row of an instrument: views over the same profile and loop, so switching them never changes
// the profile. The first is the default; an instrument with one has no row.
export const WORKSPACES = {
  dmm: [{ id: 'live', label: N_('Live') }, { id: 'test', label: 'Test' }],
  scope: [{ id: 'trace', label: N_('Trace') }, { id: 'decoder', label: 'Decoder' }],
  gen: [{ id: 'output', label: 'Output' }, { id: 'arb', label: N_('Arbitrary') }],
  bode: [{ id: 'sweep', label: 'Sweep' }, { id: 'impedance', label: N_('Impedance') }],
  decode: [{ id: 'decode', label: 'Decoder' }],
  files: [{ id: 'files', label: 'Files' }],
} as const satisfies Record<Mode, readonly { id: string; label: string }[]>;
export type Workspace = (typeof WORKSPACES)[Mode][number]['id'];
export const shownWorkspace = <T extends string>(list: readonly { id: T }[], saved: string | undefined): T =>
  list.find((w) => w.id === saved)?.id ?? list[0].id;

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

export type LinkKind = 'usb' | 'wifi' | 'ble';
export const LINK_LABEL: Record<LinkKind, string> = { usb: 'USB', wifi: 'Wi-Fi', ble: 'Bluetooth' };
// SYST:WIRE:RSSI? (0.23 level): `wifi,ble,apClients`, dBm or NAN. The level of the link in use, null without one.
export function rssiOf(reply: string, kind: LinkKind): number | null {
  const dbm = parseFloat(reply.split(',')[kind === 'ble' ? 1 : 0]); // not Number: '' would read 0 dBm
  return Number.isFinite(dbm) && dbm <= 0 && dbm > -128 ? dbm : null;
}
// As the meter's Wireless Module menu shows it (firmware companion/signal_levels.hpp signalQuality).
export const signalQuality = (dbm: number) => (dbm >= -60 ? 'Good' : dbm >= -75 ? 'Fair' : 'Weak');
export const signalText = (dbm: number) => {
  const q = signalQuality(dbm);
  return t('{dbm} dBm ({quality})', { dbm, quality: q === 'Good' ? t('Good') : q === 'Fair' ? t('Fair') : t('Weak') });
};

// The panel's own warning, not the meter's grading: at the 2026-12-04 bench -76…-80 dBm ran clean at 16.5 dBm
// TX while -85 dBm failed, so the meter's Weak alone would warn on a working link. A slow or lost poll counts
// too: RSSI is the router → module side only, and the weak side there was module → router.
const SIGNAL_RISKY_DBM = -81, SIGNAL_STALL_MS = 1000, SIGNAL_CLEAR_POLLS = 2;
// good: consecutive good polls. hidden: the user hid this episode's warning; a new episode shows again.
export type Signal = { dbm: number | null; warn: boolean; hidden: boolean; good: number };
export const SIGNAL_NONE: Signal = { dbm: null, warn: false, hidden: false, good: 0 };
// One poll: its level (null: none) and its time on the wire (Infinity: no reply).
export function nextSignal(s: Signal, dbm: number | null, ms: number): Signal {
  const stalled = !(ms <= SIGNAL_STALL_MS);
  const level = stalled && dbm === null ? s.dbm : dbm; // a lost poll keeps the last level
  if (stalled || (dbm !== null && dbm <= SIGNAL_RISKY_DBM)) return { dbm: level, warn: true, hidden: s.warn && s.hidden, good: 0 };
  const good = s.good + 1, warn = s.warn && good < SIGNAL_CLEAR_POLLS;
  return { dbm: level, warn, hidden: warn && s.hidden, good };
}

// The warning while it shows, with the remedy that fits the link (TX power is a Wi-Fi setting); null otherwise.
export function signalWarning(s: Signal, kind: LinkKind): string | null {
  if (!s.warn || s.hidden || kind === 'usb') return null;
  const fix = kind === 'wifi'
    ? t('Move the meter closer to the router, or raise Wi-Fi TX power on the meter (Settings → Wireless Module).')
    : t('Move the meter closer to this computer.');
  return s.dbm === null
    ? t('{link} link unstable: the panel may freeze or drop. {fix}', { link: LINK_LABEL[kind], fix })
    : t('{link} link unstable ({dbm} dBm): the panel may freeze or drop. {fix}', { link: LINK_LABEL[kind], dbm: s.dbm, fix });
}

// The module's WebSocket answers 409 until TCP keepalive drops a half-open client: idle 15 s + 3 × 5 s
// (OpenOSC src/esp32c3/main/scpi_websocket.cpp).
export const reconnectMs = (kind: LinkKind) => (kind === 'wifi' ? 35_000 : RECONNECT_MS);

export const TIMEBASES = [
  10e-9, 25e-9, 50e-9, 100e-9, 250e-9, 500e-9,
  1e-6, 2e-6, 5e-6, 10e-6, 20e-6, 50e-6, 100e-6, 200e-6, 500e-6,
  1e-3, 2e-3, 5e-3, 10e-3, 20e-3, 50e-3, 100e-3, 200e-3, 500e-3,
  1, 2, 5, 10, 20,
];

// Roll runs with Auto sweep from the device's roll timebase (`caps.scope.rollTb`), Edge trigger only (a qualified
// type takes finite records).
export const isRolling = (s: { roll: boolean; sweep: string; tb: number; trig: { type: string } }, rollTb: number) =>
  s.roll && s.sweep === 'AUTO' && s.tb >= rollTb && s.trig.type === 'EDGE';

// Scope persistence in ms, the meter's list (ui/scope/control_properties.cpp Persistences); its Infinite is 65535.
export const PERSIST_INFINITE = 65535;
export const PERSISTENCES = [0, 250, 500, 1000, 5000, 10000, PERSIST_INFINITE] as const;
export type Persist = (typeof PERSISTENCES)[number];

// mV/div at the input, before probe ratio.
export const VDIV_MV = [20, 40, 50, 100, 200, 500, 1000, 2000, 2500, 5000, 10000];
export const MEM_DEPTHS = [65536, 131072, 262144, 524288];

export type Shape = 'SIN' | 'SQU' | 'TRI' | 'HALF' | 'POS' | 'RAMP';
export const SHAPES: { id: Shape; label: string }[] = [
  { id: 'SIN', label: 'Sine' },
  { id: 'SQU', label: 'Square' },
  { id: 'TRI', label: N_('Triangle') },
  { id: 'HALF', label: N_('Half sine') },
  { id: 'POS', label: N_('Positive sine') },
  { id: 'RAMP', label: N_('Ramp') },
];
// The generator's function: a built-in shape, or the arbitrary waveform (AWG) loaded on the meter.
export type GenFunc = Shape | 'ARB';
export const genLabel = (f: GenFunc) => (f === 'ARB' ? 'AWG' : SHAPES.find((s) => s.id === f)!.label);
// The header's generator badge: AWG has no frequency of its own to show (its rate is on the Arbitrary workspace).
export const genSummary = (g: { shape: GenFunc; freq: number }) => (g.shape === 'ARB' ? 'AWG' : `${genLabel(g.shape)} ${fmtHz(g.freq, true)}`);

// Scope trigger types (TRIG:MODE, firmware docs/SCOPE_TRIGGERS.md); all but Edge need FW.qualTrig.
// VID (Video, 0.22.11) is a state the meter can report, never offered: its settings (standard, sync, line)
// are set on the meter only.
export type TrigType = 'EDGE' | 'PULS' | 'RUNT' | 'SLOP' | 'VID';
export const TRIG_TYPES: { id: Exclude<TrigType, 'VID'>; label: string }[] = [
  { id: 'EDGE', label: N_('Edge') },
  { id: 'PULS', label: 'Pulse' },
  { id: 'RUNT', label: N_('Runt') },
  { id: 'SLOP', label: N_('Rise/fall') },
];
// What TRIG:MODE? may answer: the offered types plus Video.
export const TRIG_READ_TYPES: TrigType[] = [...TRIG_TYPES.map((x) => x.id), 'VID'];
// TRIG:WHEN. Any is offered for Runt only; the firmware also accepts it for Pulse (measured 0.21.19).
export type TrigWhen = 'ANY' | 'LESS' | 'GRE' | 'INS' | 'OUTS';
// Runt and Rise/fall trigger on a band (TRIG:LEV:LOW/HIGH), the others on TRIG:EDGE:LEV.
export const isBand = (x: TrigType) => x === 'RUNT' || x === 'SLOP';
export const TRIG_TIME = { min: 1e-9, max: 1 }; // TRIG:TIME:LOW/UPP, seconds (TriggerSettings)
// The band level a Runt or Rise/fall trigger decides on (firmware docs/SCOPE_TRIGGERS.md): a positive runt
// its low, a negative one its high; a rise its high, a fall its low.
// RFAL: both edges (contract SLOPE), Edge only.
export type Slope = 'POS' | 'NEG' | 'RFAL';
export const slopeOf = (r: string): Slope => (['NEG', 'RFAL'] as const).find((s) => r.toUpperCase().startsWith(s)) ?? 'POS';
export const decidesHigh = (x: { type: TrigType; slope: Slope }) => (x.type === 'SLOP') === (x.slope === 'POS');

// RC servo tester: a 50 Hz square, pulse width in µs, duty = width ÷ 20 ms. The firmware keeps duty in 0.1 %
// steps (permille), so widths move in 20 µs. Angle spans: standard 1.0–2.0 ms, wide 0.5–2.5 ms (SG90-type).
export const SERVO = { hz: 50, step: 20, min: 500, max: 2500 } as const;
export const SERVO_SPANS = { std: [1000, 2000], wide: [500, 2500] } as const;
export type ServoSpan = keyof typeof SERVO_SPANS;
export const servoDuty = (us: number) => Math.round(us / SERVO.step) / 10;
export const angleWidth = (deg: number, span: ServoSpan) => {
  const [lo, hi] = SERVO_SPANS[span];
  return Math.round((lo + ((hi - lo) * deg) / 180) / SERVO.step) * SERVO.step;
};
// The width the meter plays: a square within ±1 % of 50 Hz (the timer's actual rate), else null.
export const servoWidth = (g: { shape: GenFunc; freq: number; duty: number }) =>
  g.shape === 'SQU' && Math.abs(g.freq - SERVO.hz) <= SERVO.hz / 100 ? Math.round(g.duty * 200) : null;
export const widthAngle = (us: number, span: ServoSpan) => {
  const [lo, hi] = SERVO_SPANS[span];
  return us >= lo && us <= hi ? ((us - lo) / (hi - lo)) * 180 : null;
};

// The shape with the highest frequency limit: SOUR:FUNC to it is accepted at any frequency another shape took.
export const widestShape = (m: GenCaps['maxHz']): Shape => SHAPES.map((s) => s.id).reduce((w, s) => (m[s] > m[w] ? s : w));

// The meter's Display → Samples choices, in its REDUCTION row's index order (DISP:CONT:OPT? REDUCTION).
export const REDUCTIONS = ['PEAK', 'MEAN', 'AUTO'] as const;
export type Reduction = (typeof REDUCTIONS)[number];

// SYST:SET? "display.swap_channels": a JSON Boolean. Anything else (NAN, an error text) reads as not swapped.
export const parseSwap = (reply: string) => reply.trim() === 'true';

// ACQ:INT:STAT? blocker bits: why a requested interleave is not in force.
// Names follow InterleaveConditions::Blocker (acquisition/interleave.hpp).
const INTERLEAVE_BLOCKERS: [number, string][] = [
  [1, 'board'], [2, 'performance profile'], [4, 'timebase'], [8, 'not CH1 alone'], [16, 'Roll'],
  [32, 'internal capture'], [64, 'generator DAC'], [128, 'option off'],
];
export const interleaveBlockers = (bits: number) => INTERLEAVE_BLOCKERS.filter(([b]) => bits & b).map(([, name]) => name);

// The highest amplitude (V) for a shape at a frequency: the device's bands, each up to (not at) its Hz.
// Decimals of a level shown or sent in `step`s (0.25 → 2).
export const stepDp = (step: number) => (String(step).split('.')[1] ?? '').length;
export const ampDp = (gen: GenCaps) => stepDp(gen.amp?.step ?? 0.1);

export function ampLimit(gen: GenCaps, shape: GenFunc, hz: number): number {
  const a = gen.ampMax;
  if (!a) return Infinity;
  const s = a.shapes[shape];
  return s ? (s.bands.find(([below]) => hz < below)?.[1] ?? s.rest) : a.rest;
}
// The highest sine at an amplitude: each band up to and at its V.
const sineMaxAt = (s: Steps, volts: number) => s.bands.find(([upTo]) => volts <= upTo)?.[1] ?? s.rest;

// ZT703S: the generator's DAC stream shares the bus with the capture, so the scope's maximum sample
// rate is halved while it runs (firmware bus_load.cpp); AWG plays through the same DAC. A Dedicated square on PWM (drive PWM, or from
// 1 kHz: waveform.hpp Levels::pwm) and the ZT706S module (UART) don't load the bus.
export function genHalvesScope(gen: GenCaps, g: { out: boolean; shape: GenFunc; prof: string; drive: string; freq: number }): boolean {
  const pwm = g.shape === 'SQU' && g.prof === 'DED' && (g.drive === 'PWM' || g.freq >= 1000);
  return gen.halvesScope && g.out && !pwm;
}
export const HALVED_NOTE = N_('Generator on: scope max sample rate is halved while it runs (the DAC shares the bus with the capture).');

// Top of a Bode sweep: the sine limit, on the ZT706S also capped by the amplitude set.
export const bodeMaxHz = (gen: GenCaps, volts: number) => Math.min(gen.maxHz.SIN, gen.sineByAmp ? sineMaxAt(gen.sineByAmp, volts) : Infinity);

// A Bode point's timebase: at least 4 periods on the 10 divisions.
export const bodeTimebase = (f: number, timebases: number[]) => timebases.find((tb) => tb * 10 >= 4 / f) ?? timebases.at(-1)!;

// Estimated sweep time (s), fitted on a ZT703S (0.21.14): per point the settle plus 3 records
// (r = 10 × the timebase at 32 768 per channel), each arriving every 2r below 1 s and r + ~1.2 s above,
// at least ~0.5 s of commands and transfer; the ZT706S module adds ~0.6 s per command (gen.settleS).
// Wi-Fi / Bluetooth (2048-sample points, ZT703S 0.22.20): records about one apart, 2.5 records + 0.2 s after
// the settle (1 Hz 17.9 s, 13 Hz 1.7, ≥ 80 Hz 0.2–0.4; a 1 s record, 4 Hz, took 6.7 s: the meter's 1 s wait).
// `tone` (WAV:TONE?, ZT703S 0.23.31 USB): the settle, then two records ~1.25 r apart and the short replies (1 Hz
// 17.7 s, 4 Hz 3.8, 13 Hz 1.7, 30 Hz 0.77, 100 Hz 0.25), plus the panel's point commands, OUTP? and re-ranging
// (~0.07 s: owner bench 100 Hz–223 kHz at 50 a decade, 168 points, ~45 s); wireless adds its round trips.
export const bodeEta = (plan: number[], c: Pick<Caps, 'gen' | 'scope' | 'tone'>, via: LinkKind = 'usb') => plan.reduce((s, f) => {
  const r = 10 * bodeTimebase(f, c.scope.timebases), tone = c.tone, settle = Math.max(0.08, 5 / f), usb = via === 'usb';
  const point = tone ? settle + 2.5 * r + (usb ? 0.17 : 0.4) : usb ? Math.max(0.5, settle + 3 * (r + Math.min(r, 1.2))) : settle + 2.5 * r + 0.2;
  return s + point + (c.gen?.settleS ?? 0); // shown only on the Bode tab, which needs a generator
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
  if (start < BODE_MIN_HZ) return t("Start can't go below {min}.", { min: fmtHz(BODE_MIN_HZ) });
  if (start >= stop) return t('Start ({start}) must be below Stop ({stop}).', { start: fmtHz(start), stop: fmtHz(stop) });
  if (stop < BODE_MIN_SPAN * start) return t('Stop must be at least 1 % above Start: {min} or more.', { min: fmtHz(BODE_MIN_SPAN * start) });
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
  | 'RES' | 'CONT' | 'DIOD' | 'CAP' | 'TEMP' | 'LOOP';

// Ranges come from the device (SYST:DMM:RANG:LIST?). `dp`: a function it lists none for shows one
// layout, base unit and that many decimals (measured on the ZT703S; diode also OpenOSC dmm/scale.hpp).
export const DMM_FUNCS: { id: DmmFunc; label: string; short: string; base: string; dp?: number }[] = [
  { id: 'VDC', label: N_('DC Voltage'), short: 'V⎓', base: 'V' },
  { id: 'VAC', label: N_('AC Voltage'), short: 'V~', base: 'V' },
  { id: 'MVDC', label: N_('DC Millivolts'), short: 'mV⎓', base: 'V' },
  { id: 'MVAC', label: N_('AC Millivolts'), short: 'mV~', base: 'V' },
  { id: 'ADC', label: N_('DC Current'), short: 'A⎓', base: 'A' },
  { id: 'AAC', label: N_('AC Current'), short: 'A~', base: 'A' },
  { id: 'MADC', label: N_('DC Milliamps'), short: 'mA⎓', base: 'A' },
  { id: 'MAAC', label: N_('AC Milliamps'), short: 'mA~', base: 'A' },
  { id: 'RES', label: N_('Resistance'), short: 'Ω', base: 'Ω' },
  { id: 'CONT', label: N_('Continuity'), short: '•))', base: 'Ω', dp: 2 },
  { id: 'DIOD', label: N_('Diode'), short: '→|', base: 'V', dp: 3 },
  { id: 'CAP', label: N_('Capacitance'), short: '⊣⊢', base: 'F' },
  { id: 'TEMP', label: N_('Temperature'), short: '°C', base: '°C', dp: 1 },
  // The meter's 4-20 mA loop: mA DC with the span worked out from it (loop.ts). Its ranges are the mA ones.
  { id: 'LOOP', label: N_('4-20 mA Loop'), short: '4-20', base: 'A' },
];
export const funcInfo = (id: DmmFunc) => DMM_FUNCS.find((x) => x.id === id)!;
export const DMM_FUNC_IDS = DMM_FUNCS.map((x) => x.id);

export const HOLD_MODES = ['MAN', 'DEL', 'STAB', 'AUTO'] as const;
export type HoldMode = (typeof HOLD_MODES)[number];

export const vdiv = (c: { vdivMv: number; probe: number }) => (c.vdivMv * c.probe) / 1000;

// Hazardous live voltage (common touch limits: 60 V DC, 30 V AC rms). OL on the top V range is above
// 1000 V. The firmware warns about neither (upstream #42).
// The meter's Voltage warning (0.23 level, SYST:DMM:CONT? WARNING/WARNDC/WARNAC, whole volts 10–250).
export type VoltWarn = { on: boolean; dc: number; ac: number };
const FIXED: VoltWarn = { on: true, dc: 60, ac: 30 };
const KIND = { VDC: ['dc', 'DC'], VAC: ['ac', 'AC rms'] } as const;

// `meter`: its settings (null below the 0.23 level or unread: FIXED). With them, as the meter does (firmware
// docs/SCPI_DESKTOP.md): on at the threshold, and a warning `showing` holds down to 95 % of it; FIXED is
// strictly above. OL on the top range warns even with the meter's warning off: over 1000 V is the panel's floor.
export function hazard(func: DmmFunc, v: number | null, over: boolean, topRange: boolean, meter: VoltWarn | null = null, showing = false): string | null {
  if (func !== 'VDC' && func !== 'VAC') return null;
  const w = meter ?? FIXED, [key, unit] = KIND[func], limit = w[key];
  const live = v !== null && !over && w.on && (meter ? Math.abs(v) >= (showing ? 0.95 : 1) * limit : Math.abs(v) > limit);
  return (over && topRange) || live ? t('Hazardous voltage: above {limit} V {unit}', { limit, unit }) : null;
}

const PREFIX: [number, string][] = [[1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p']];
// 5 digits: matches the firmware's range decimals on both models (dmm/ranges.cpp: ZT703S 2.5 V → 4
// decimals, 25000 counts; ZT706S 6.6 V → 4 decimals, 66000 counts).
const DIGITS = 5;
// Ranges the meter shows with one decimal where the digit rule gives two (OpenOSC dmm/ranges.cpp):
// 750 V AC and the ZT703S's 250 MΩ.
const ONE_DECIMAL = [750, 250e6];

// A function as recordings, the CSV and messages name it; an app thermocouple type in brackets.
export const dmmLabel = (func: DmmFunc, tc?: TcType | null) => funcInfo(func).label + (tc ? ` (type ${tc})` : '');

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
  return [func.endsWith('DC') || func === 'LOOP' ? -top : 0, top];
}

// A function's base unit; temperature follows the meter's °C/°F setting.
export const dmmBase = (func: DmmFunc, fahrenheit: boolean) => (fahrenheit && func === 'TEMP' ? '°F' : funcInfo(func).base);

// How a multimeter value reads: resistance and capacitance with each value's own prefix on the 0.22 level
// (#168), as the meter's screen shows them; everything else, and older firmware, with the range's.
export const dmmFormatter = (valueText: boolean, func: DmmFunc | undefined): DmmFormat =>
  (func === 'RES' || func === 'CAP') && valueText ? dmmValueText : dmmRangeText;

// A reading's unit and decimals: the function's fixed layout, else its active range's.
export function dmmScale(func: DmmFunc, rangeMax?: number, fahrenheit = false) {
  const base = dmmBase(func, fahrenheit), { dp } = funcInfo(func);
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
