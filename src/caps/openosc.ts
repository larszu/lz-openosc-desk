// The OpenOSC adapter: its SYST:CAP? fields (0.23 level) or the SOUR:VOLT? probe name the board; the board table and
// the firmware level fill in what OpenOSC doesn't report.
import { DMM_FUNC_IDS, MEM_DEPTHS, TIMEBASES, TRIG_TYPES, VDIV_MV, type Profile, type Shape } from '../device';
import { DEC_PROTOCOLS } from '../decoder';
import { N_ } from '../i18n';
import { parseCaps, text, words } from './fields';
import type { Caps, Feature, Link, Msg } from '.';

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
// buzz: SYST:WIRE:BUZZ, the Wireless Module's buzzer (0.23.19); -221 without one, so it is sent quietly.
// panelKeys: SYSTem:KEY, a panel key pressed over SCPI (src/panel.ts).
// loop: the DMM's 4-20 mA current loop, CONF:LOOP / RES? code 14 and SYST:DMM:CONT LOOP* (0.23.30, bve#276).
export const FW = { min: '0.21.4', dacCap: '0.21.8', desktop: '0.21.9', panelKeys: '0.21.15', qualTrig: '0.21.19', v022: '0.22.12', v023: '0.23.7', rcDec: '0.23.20', cal: '0.23.28', mean: '0.23.28', buzz: '0.23.19', loop: '0.23.30' } as const;
type FwFeature = keyof typeof FW;
// Below the minimum or unreadable: no gated feature at all.
export const fwHas = (fw: string | undefined, f: FwFeature) => fwAtLeast(fw, FW.min) && fwAtLeast(fw, FW[f]);


// Per-model limits, from OpenOSC 0.21.7 source (generator/waveform.hpp, generator/capabilities.hpp,
// module_wave.cpp, acquisition/interleave.hpp) and the wiki's Supported Devices / Signal Generator.
// The boards share scope timebases, V/div steps, DMM functions and the SCPI dialects; DMM ranges
// and resolution come from the device itself. ZT706S values are the firmware's nominal ones:
// upstream marks that board "not yet run on hardware". ZT702S: the one-channel port
// (bve/OpenOSC-ZT702S, SYST:CAP? MODEL=ZT702S,CHAN=1,GEN=PIN,DMM=9999,INTL=NONE, no BODE), measured on an XE-702S.
export type Model = 'ZT702S' | 'ZT703S' | 'ZT706S';
// SYST:CAP? (0.23 level): `KEY=value` fields, MODEL the board. null: no MODEL, or one this panel doesn't know.
export function capsModel(reply: string): Model | null {
  const model = text(parseCaps(reply), 'MODEL');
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


// Controls a model can't use stay on screen, disabled with one of these as the reason.
export const ONE_INPUT = N_('The ZT702S has one input');
export const SQUARE_ONLY = 'The ZT702S generator plays a square only';
const NO_BODE = 'Bode needs a sine generator and CH2: the ZT702S has neither';

// Probe ratios the firmware takes (CHANn:PROB); 20 and 200 from the 0.22 level (acquisition/probe_attenuation.hpp).
const PROBES = [1, 10, 50, 100, 500, 1000, 10000];
const PROBES_V022 = [1, 10, 20, 50, 100, 200, 500, 1000, 10000];
export const probesFor = (fw: string | undefined) => (fwHas(fw, 'v022') ? PROBES_V022 : PROBES);

// ZT703S from 0.21.8: on the 200 MHz profile (the only one with USB) a DAC update takes ≥ 32 timer
// ticks, so a DAC shape plays at most 200 MHz / 32 / 28 points = 223.2 kHz (waveform.hpp
// SlowProfileTimerTicks, maximumMillihertz). Older firmware keeps the measured 0.21.4/0.21.5 limits.
const ZT703S_DAC_MAX = 223_214;
export function genMaxHz(model: Model, fw: string | undefined): Record<Shape, number> {
  const m = MODELS[model].maxHz;
  if (model !== 'ZT703S' || !fwHas(fw, 'dacCap')) return m;
  return { ...m, SIN: Math.min(m.SIN, ZT703S_DAC_MAX), POS: Math.min(m.POS, ZT703S_DAC_MAX) };
}

// The firmware level each decoder protocol came with.
const DEC_FW: Record<string, FwFeature> = { UART: 'v022', I2C: 'v022', SPI: 'v022', LIN: 'v022', CAN: 'v022', RS232: 'v022', RS485: 'v022', DMX512: 'v022', ONEWIRE: 'v023', MODBUS: 'v023', WS2812: 'v023', IR: 'v023', MDIO: 'v023', MAVLINK: 'rcDec', SBUS: 'rcDec', CRSF: 'rcDec', DSHOT: 'rcDec' };

const msg = (text: string, values?: Msg['values']): Msg => ({ text, values });

export const OPENOSC_CONNECT = { title: msg(N_('Connect your ZT702S, ZT703S or ZT706S')), firmware: msg(N_('OpenOSC firmware {fw} or newer'), { fw: FW.min }) };

type Board = (typeof MODELS)[Model];
type Has = (f: keyof typeof FW) => boolean;

function reasons(m: Board, has: Has): Partial<Record<Feature, Msg>> {
  const one = m.channels === 1, why: Partial<Record<Feature, Msg>> = {};
  const off = (f: Feature, on: boolean, reason: Msg) => { if (!on) why[f] = reason; };
  off('ch2', !one, msg(ONE_INPUT));
  off('bode', m.bode, msg(NO_BODE));
  off('files', has('desktop'), msg(N_('Files: needs firmware {fw}'), { fw: FW.desktop }));
  off('cal', has('cal'), msg(N_('Scope calibration: needs firmware {fw}'), { fw: FW.cal }));
  off('qualTrig', has('qualTrig'), msg(N_('Needs OpenOSC {fw} or newer'), { fw: FW.qualTrig }));
  off('xy', has('desktop'), msg(N_('X-Y needs firmware 0.21.9 or newer (both channels from one acquisition)')));
  off('math', has('desktop'), msg(N_('MATH needs firmware 0.21.9 or newer (both channels from one acquisition)')));
  off('arb', !!m.arb && has('v022'), msg(!m.arb ? SQUARE_ONLY : `The arbitrary waveform needs OpenOSC ${FW.v022} or newer`));
  off('shapes', m.maxHz.SIN > 0, msg(SQUARE_ONLY));
  off('decoderSetup', has('v022'), msg(N_('The decoder is off at the meter: turn it on there under Analyze → Decoder (setting it up here needs OpenOSC {fw}).'), { fw: FW.v022 }));
  off('panelKeys', has('panelKeys'), msg('Panel keys need OpenOSC {fw} or newer (SYST:KEY)', { fw: FW.panelKeys }));
  return why;
}

const interleaveNote = (model: Model, m: Board) =>
  !m.interleave ? msg(N_('{why}: no interleave.'), { why: ONE_INPUT })
    : model === 'ZT703S' ? msg(N_('On: CH1 at 200 MSa/s with CH2 off (experimental on the ZT703S). Auto: CH1 alone at 10 or 25 ns/div.'))
    : msg(N_('On: CH1 at 200 MSa/s with CH2 off. Auto: CH1 alone at 10 or 25 ns/div.'));

const scopeOf = (model: Model, m: Board, fw: string | undefined, has: Has): Caps['scope'] => ({
  timebases: TIMEBASES,
  rollTb: 0.2, // wiki: Oscilloscope → Roll mode; firmware request.hpp rolling()
  xyMaxTb: 100e-3, // firmware trace_move.hpp MaximumTimebaseNs: Roll starts above
  vdivMv: VDIV_MV,
  probes: probesFor(fw),
  depths: m.depths, depthShared: true, slopes: ['POS', 'NEG'],
  trigTypes: has('qualTrig') ? TRIG_TYPES.map((x) => x.id) : ['EDGE'],
  interleave: m.interleave,
  interleaveNote: interleaveNote(model, m),
  frames: has('desktop'),
  preview: has('v022'),
  grouped: has('v022'),
  mean: has('mean'),
  view: has('v023'),
  swap: has('v023') && m.channels === 2,
  calibration: has('cal'),
});

function genOf(model: Model, m: Board, fw: string | undefined): Caps['gen'] {
  const fixed = !m.levels && !m.amplitude, module = model === 'ZT706S';
  return {
    maxHz: genMaxHz(model, fw),
    minHz: m.minHz,
    duty: m.duty,
    level: m.levels ? 'dac' : m.amplitude ? 'amp' : 'fixed',
    fixedLabel: fixed ? msg(N_('Logic level, about 3 V')) : null,
    fixedNote: fixed ? msg(N_("The ZT702S generator puts out a square wave at a fixed logic level of about 3 V. Its level can't be set.")) : null,
    ack: module,
    settleS: module ? 0.6 : 0,
    halvesScope: model === 'ZT703S',
    // ZT706S module (module_wave.cpp limitMillivolts, capabilities.hpp sineMaximumMillihertz)
    sineByAmp: m.amplitude ? { bands: [[3, 10e6], [3.5, 9.52e6], [4, 6.9e6]], rest: 995e3 } : null,
    ampMax: m.amplitude ? {
      shapes: {
        SIN: { bands: [[1e6, 5], [7e6, 4], [10e6, 3.5]], rest: 3 },
        TRI: { bands: [[1e6, 5]], rest: 4 }, HALF: { bands: [[1e6, 5]], rest: 4 }, POS: { bands: [[1e6, 5]], rest: 4 },
        RAMP: { bands: [], rest: 4 },
      },
      rest: 5,
    } : null,
    amp: m.amplitude ? { min: 0, step: 0.1, note: msg(N_('Nominal module amplitude, not measured. Up to {cap} V for this shape and frequency.')) } : null,
    offset: null, dacTopV: m.levels ? 2.6 : null, // ZT703S codes 0–4095 unloaded, owner bench 2026-12-13
    arb: fwHas(fw, 'v022') ? m.arb : null, // AWG over SCPI from the 0.22 level
    arbNote: module ? msg(N_('ZT706S: AWG has not run on hardware upstream yet; levels are nominal.')) : null,
  };
}

export function openoscCaps(model: Model, fw: string | undefined, capReply = ''): Caps {
  const m = MODELS[model], has: Has = (f) => fwHas(fw, f);
  return {
    board: model,
    firmware: `OpenOSC ${fw ?? '?'}`,
    firmwareAsk: has('min') ? null : {
      title: fw ? msg(N_('OpenOSC {fw} is older than this panel supports'), { fw }) : msg(N_('Could not read the firmware version')),
      body: msg(N_('This panel needs OpenOSC {fw} or newer. Some features may not work at all, or the whole panel may misbehave. Features that need a newer firmware stay off.'), { fw: FW.min }),
    },
    channels: m.channels,
    scope: scopeOf(model, m, fw, has),
    gen: genOf(model, m, fw),
    dmm: { counts: m.counts, prefix: has('v022'), nativeTc: has('v022'), valueText: has('v022'), loop: has('loop'), warn: has('v023'), funcs: DMM_FUNC_IDS.filter((x) => x !== 'LOOP' || has('loop')) },
    session: { oneSession: model === 'ZT702S', par: has('v022'), prof: words(parseCaps(capReply), 'DATA', ['PROF'] as const).length > 0, both: false },
    decoder: { setup: has('v022'), protocols: DEC_PROTOCOLS.map((p) => p.id).filter((id) => has(DEC_FW[id])), irRc: has('rcDec') },
    files: has('desktop'),
    signal: has('v023'),
    buzzer: has('buzz'),
    tone: words(parseCaps(capReply), 'DATA', ['TONE'] as const).length > 0,
    panelKeys: has('panelKeys'),
    features: Object.fromEntries((Object.keys(FW) as FwFeature[]).filter((f) => f !== 'min').map((f) => [f, has(f)])),
    install: { board: model, version: fw },
    commands: null,
    why: reasons(m, has),
  };
}

// *IDN? names only the emulated instrument. On the 0.23 level SYST:CAP? names the board; a reply without a known
// MODEL (a leftover one too) falls back to the probe: SOUR:VOLT (module amplitude) exists on the ZT706S only, which
// answers a number and no error, the ZT703S NAN and -241 "Hardware missing". Both replies must agree: one left over
// from the module's previous client shifts them, and a NAN read as the error made a ZT703S a ZT706S (Bode offered
// 10 MHz). Otherwise resync and ask again; never clear, the ZT703S, whose limits are the lower ones.
async function probeBoard(link: Link): Promise<Model> {
  for (let i = 0; i < 3; i++) {
    const [volt, err] = await link.texts(['*CLS', 'SOUR:VOLT?', 'SYST:ERR?']).catch(() => ['', '']);
    const amplitude = Number.isFinite(parseFloat(volt));
    if (amplitude ? err.startsWith('0,') : err.startsWith('-241')) return amplitude ? 'ZT706S' : 'ZT703S';
    await link.identify(3).catch(() => null);
  }
  return 'ZT703S';
}

// The profile the unprefixed commands follow. *IDN? names it unless usb.legacy_identity is OFF (then the board,
// bve#551); SYST:PROF? (PROF in SYST:CAP? DATA) always does. idn: a reply already in hand saves the query, and is
// the answer when SYST:PROF? fails (a timeout right after enumeration would otherwise open the scope on a meter).
export async function openoscProfile(link: Link, c: Caps, idn?: string): Promise<Profile | null> {
  const fromIdn = (r: string) => profileOf(r.split(',')[1]);
  if (!c.session.prof) return fromIdn(idn ?? (await link.q('*IDN?').catch(() => '')));
  return profileOf(await link.q('SYST:PROF?').catch(() => '')) ?? (idn ? fromIdn(idn) : null);
}
const profileOf = (name: string | undefined) => {
  const p = name?.trim();
  return p === 'DS1052' || p === 'XDM1041' ? p : null;
};

export async function learnOpenosc(link: Link, fw: string | undefined): Promise<Caps> {
  const cap = fwHas(fw, 'v023') ? await link.q('SYST:CAP?').catch(() => '') : '';
  return openoscCaps(capsModel(cap) ?? (await probeBoard(link)), fw, cap);
}
