// Device facts for ZT703S / ZT706S on OpenOSC 0.21.x, from the SCPI reference + measurements on a
// real ZT703S. Pickers use these lists
// because the firmware rejects off-step V/div (-222) — never offer free entry for them.
import { N_, t } from './i18n';
import { dmmRangeText, dmmValueText, fmtHz, type DmmFormat } from './format';
import { tcRange, type TcType } from './thermocouple';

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

// Roll runs with Auto sweep from 200 ms/div (wiki: Oscilloscope → Roll mode), Edge trigger only
// (firmware request.hpp rolling(): a qualified type takes finite records).
export const isRolling = (s: { roll: boolean; sweep: string; tb: number; trig: { type: string } }) =>
  s.roll && s.sweep === 'AUTO' && TIMEBASES[s.tb] >= 0.2 && s.trig.type === 'EDGE';
// The meter's X-Y caps the timebase at 100 ms/div (firmware trace_move.hpp MaximumTimebaseNs: Roll starts above).
export const XY_TB_MAX = TIMEBASES.indexOf(100e-3);

// Scope persistence in ms, the meter's list (ui/scope/control_properties.cpp Persistences); its Infinite is 65535.
export const PERSIST_INFINITE = 65535;
export const PERSISTENCES = [0, 250, 500, 1000, 5000, 10000, PERSIST_INFINITE] as const;
export type Persist = (typeof PERSISTENCES)[number];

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
export const decidesHigh = (x: { type: TrigType; slope: 'POS' | 'NEG' }) => (x.type === 'SLOP') === (x.slope === 'POS');

// Per-model limits, from OpenOSC 0.21.7 source (generator/waveform.hpp, generator/capabilities.hpp,
// module_wave.cpp, acquisition/interleave.hpp) and the wiki's Supported Devices / Signal Generator.
// The boards share scope timebases, V/div steps, DMM functions and the SCPI dialects; DMM ranges
// and resolution come from the device itself. ZT706S values are the firmware's nominal ones:
// upstream marks that board "not yet run on hardware". ZT702S: the one-channel port
// (bve/OpenOSC-ZT702S, SYST:CAP? MODEL=ZT702S,CHAN=1,GEN=PIN,DMM=9999,INTL=NONE, no BODE), measured on an XE-702S.
export type Model = 'ZT702S' | 'ZT703S' | 'ZT706S';
// SYST:CAP? (0.23 level): `KEY=value` fields, MODEL the board. null: no MODEL, or one this panel doesn't know.
// SYST:CAP? DATA: the query families this firmware answers, `;`-separated (TONE: WAV:TONE?).
export const capsData = (reply: string, family: string) =>
  !!reply.split(',').find((f) => f.startsWith('DATA='))?.slice('DATA='.length).trim().split(';').includes(family);
export function capsModel(reply: string): Model | null {
  const model = reply.split(',').find((f) => f.startsWith('MODEL='))?.slice('MODEL='.length).trim();
  return model === 'ZT702S' || model === 'ZT703S' || model === 'ZT706S' ? model : null;
}
export const MODELS: Record<Model, {
  maxHz: Record<Shape, number>; // 0: the shape doesn't exist on this model
  minHz: number;
  duty: { min: number; max: number; step: number };
  levels: boolean; // ZT703S: DAC level profiles / codes / square drive
  amplitude: boolean; // ZT706S: SOUR:VOLT, 0.1 V steps
  counts: number;
  channels: 1 | 2; // scope inputs (SYST:CAP? CHAN)
  bode: boolean; // a sine generator and two channels
  interleave: boolean; // ACQ:INT (SYST:CAP? INTL)
  depths: number[]; // ACQ:MDEP choices, the whole budget (two channels share it)
  arb: { minPts: number; maxPts: number; maxRate: number } | null; // AWG table and S/s (firmware docs/AWG.md)
}> = {
  ZT702S: {
    // A logic-level square (about 3 V) on the probe terminal from a timer: SOUR:FUNC takes SQU only, 0.1 Hz to 5 MHz.
    maxHz: { SIN: 0, SQU: 5_000_000, TRI: 0, HALF: 0, POS: 0, RAMP: 0 },
    minHz: 0.1,
    duty: { min: 0, max: 100, step: 0.5 },
    levels: false, amplitude: false, counts: 9999,
    channels: 1, bode: false, interleave: false, depths: [4096, 8192, 16384, 32768], arb: null,
  },
  ZT703S: {
    // Sine at exactly 344 kHz is rejected on hardware, so the UI ceiling sits just below.
    maxHz: { SIN: 343_999, SQU: 1_000_000, TRI: 100_000, HALF: 129_000, POS: 294_000, RAMP: 100_000 },
    minHz: 0.001,
    duty: { min: 0, max: 100, step: 0.1 },
    levels: true, amplitude: false, counts: 25000,
    channels: 2, bode: true, interleave: true, depths: MEM_DEPTHS,
    // The DAC ceiling on the fastest clock: 6.25 MS/s at 200 MHz (USB), 10 MS/s at 280/360 MHz (wireless links
    // may run those). Above the running clock's ceiling the meter refuses with -222.
    arb: { minPts: 2, maxPts: 1024, maxRate: 10_000_000 },
  },
  ZT706S: {
    maxHz: { SIN: 10_000_000, SQU: 2_000_000, TRI: 2_000_000, HALF: 2_000_000, POS: 2_000_000, RAMP: 200_000 },
    minHz: 1,
    duty: { min: 1, max: 100, step: 0.1 },
    levels: false, amplitude: true, counts: 66000,
    channels: 2, bode: true, interleave: true, depths: MEM_DEPTHS,
    arb: { minPts: 20, maxPts: 255, maxRate: 200_000_000 },
  },
};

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

// Controls a model can't use stay on screen, disabled with one of these as the reason.
export const oneInput = (model: Model) => MODELS[model].channels === 1;
export const ONE_INPUT = N_('The ZT702S has one input');
export const SQUARE_ONLY = 'The ZT702S generator plays a square only';
export const NO_BODE = 'Bode needs a sine generator and CH2: the ZT702S has neither';
// AWG over SCPI: OpenOSC 0.22.1, gated at the panel's 0.22 level. null: available; else why not.
export const arbBlocker = (model: Model, fw: string | undefined): string | null =>
  !MODELS[model].arb ? SQUARE_ONLY : fwHas(fw, 'v022') ? null : `The arbitrary waveform needs OpenOSC ${FW.v022} or newer`;
// Why a workspace can't open on this meter (shown as its tooltip), or null.
export const workspaceBlocker = (id: Workspace, model: Model, fw: string | undefined) => (id === 'arb' ? arbBlocker(model, fw) : null);
// The shape with the highest frequency limit: SOUR:FUNC to it is accepted at any frequency another shape took.
export const widestShape = (model: Model): Shape => {
  const m = MODELS[model].maxHz;
  return SHAPES.map((s) => s.id).reduce((w, s) => (m[s] > m[w] ? s : w));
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
// v023: SYST:CAP? (0.23.3), SYST:WIRE:RSSI? (0.23.5), SYST:DMM:CONT? WARN* (0.23.7),
// DISP:CONT? POSITION<n> and SYST:SET? "display.swap_channels" (0.23.3); 0.23.0-0.23.6 count as 0.22.
// rcDec: decoders MAVLink, SBUS, CRSF, DShot and IR RC-5/RC-6 (0.23.20).
// cal: Scope calibration as a whole: SYST:CAL:GAIN? / SYST:CAL:ZERO? (bve#597) and a run that leaves the Wireless
// Module its SCPI slot (bve#606). Both landed after 0.23.27; 0.23.28 assumed, not yet released (bench open).
// mean: WAV:POIN:MODE MEAN (bve#609) and the Display menu's REDUCTION row over SCPI (0.23.28).
// panelKeys: SYSTem:KEY, a panel key pressed over SCPI (src/panel.ts).
export const FW = { min: '0.21.4', dacCap: '0.21.8', desktop: '0.21.9', panelKeys: '0.21.15', qualTrig: '0.21.19', v022: '0.22.12', v023: '0.23.7', rcDec: '0.23.20', cal: '0.23.28', mean: '0.23.28' } as const;
export type FwFeature = keyof typeof FW;
// Below the minimum or unreadable: no gated feature at all.
export const fwHas = (fw: string | undefined, f: FwFeature) => fwAtLeast(fw, FW.min) && fwAtLeast(fw, FW[f]);

// The meter's Display → Samples choices, in its REDUCTION row's index order (DISP:CONT:OPT? REDUCTION).
export const REDUCTIONS = ['PEAK', 'MEAN', 'AUTO'] as const;
export type Reduction = (typeof REDUCTIONS)[number];

// SYST:SET? "display.swap_channels": a JSON Boolean. Anything else (NAN, an error text) reads as not swapped.
export const parseSwap = (reply: string) => reply.trim() === 'true';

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
export function ampLimit(shape: GenFunc, hz: number): number {
  if (shape === 'SIN') return hz < 1e6 ? 5 : hz < 7e6 ? 4 : hz < 10e6 ? 3.5 : 3;
  if (shape === 'TRI' || shape === 'HALF' || shape === 'POS') return hz < 1e6 ? 5 : 4;
  return shape === 'RAMP' ? 4 : 5;
}

// ZT706S: the highest sine the module plays at an amplitude (capabilities.hpp sineMaximumMillihertz).
const sineMaxAt = (volts: number) => (volts <= 3 ? 10e6 : volts <= 3.5 ? 9.52e6 : volts <= 4 ? 6.9e6 : 995e3);

// ZT703S: the generator's DAC stream shares the bus with the capture, so the scope's maximum sample
// rate is halved while it runs (firmware bus_load.cpp); AWG plays through the same DAC. A Dedicated square on PWM (drive PWM, or from
// 1 kHz: waveform.hpp Levels::pwm) and the ZT706S module (UART) don't load the bus.
export function genHalvesScope(model: Model, g: { out: boolean; shape: GenFunc; prof: string; drive: string; freq: number }): boolean {
  const pwm = g.shape === 'SQU' && g.prof === 'DED' && (g.drive === 'PWM' || g.freq >= 1000);
  return model === 'ZT703S' && g.out && !pwm;
}
export const HALVED_NOTE = N_('Generator on: scope max sample rate is halved while it runs (the DAC shares the bus with the capture).');

// Top of a Bode sweep: the sine limit, on the ZT706S also capped by the amplitude set.
export const bodeMaxHz = (model: Model, volts: number, fw: string | undefined) =>
  Math.min(genMaxHz(model, fw).SIN, MODELS[model].amplitude ? sineMaxAt(volts) : Infinity);

// A Bode point's timebase: at least 4 periods on the 10 divisions.
export const bodeTimebase = (f: number) => TIMEBASES.find((tb) => tb * 10 >= 4 / f) ?? TIMEBASES.at(-1)!;

// Estimated sweep time (s), fitted on a ZT703S (0.21.14): per point the settle plus 3 records
// (r = 10 × the timebase at 32 768 per channel), each arriving every 2r below 1 s and r + ~1.2 s above,
// at least ~0.5 s of commands and transfer; the ZT706S module adds ~0.6 s per command.
// Wi-Fi / Bluetooth (2048-sample points, ZT703S 0.22.20): records about one apart, 2.5 records + 0.2 s after
// the settle (1 Hz 17.9 s, 13 Hz 1.7, ≥ 80 Hz 0.2–0.4; a 1 s record, 4 Hz, took 6.7 s: the meter's 1 s wait).
// `tone` (WAV:TONE?, ZT703S 0.23.31 USB): the settle, then two records ~1.25 r apart and the short replies (1 Hz
// 17.7 s, 4 Hz 3.8, 13 Hz 1.7, 30 Hz 0.77, 100 Hz 0.25), plus the panel's point commands, OUTP? and re-ranging
// (~0.07 s: owner bench 100 Hz–223 kHz at 50 a decade, 168 points, ~45 s); wireless adds its round trips.
export const bodeEta = (plan: number[], model: Model, via: LinkKind = 'usb', tone = false) => plan.reduce((s, f) => {
  const r = 10 * bodeTimebase(f), settle = Math.max(0.08, 5 / f), usb = via === 'usb';
  const point = tone ? settle + 2.5 * r + (usb ? 0.17 : 0.4) : usb ? Math.max(0.5, settle + 3 * (r + Math.min(r, 1.2))) : settle + 2.5 * r + 0.2;
  return s + point + (model === 'ZT706S' ? 0.6 : 0);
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
  | 'RES' | 'CONT' | 'DIOD' | 'CAP' | 'TEMP';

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
];
export const funcInfo = (id: DmmFunc) => DMM_FUNCS.find((x) => x.id === id)!;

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
  return [func.endsWith('DC') ? -top : 0, top];
}

// A function's base unit; temperature follows the meter's °C/°F setting.
export const dmmBase = (func: DmmFunc, fahrenheit: boolean) => (fahrenheit && func === 'TEMP' ? '°F' : funcInfo(func).base);

// How a multimeter value reads: resistance and capacitance with each value's own prefix on the 0.22 level
// (#168), as the meter's screen shows them; everything else, and older firmware, with the range's.
export const dmmFormatter = (fw: string | undefined, func: DmmFunc | undefined): DmmFormat =>
  (func === 'RES' || func === 'CAP') && fwHas(fw, 'v022') ? dmmValueText : dmmRangeText;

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
