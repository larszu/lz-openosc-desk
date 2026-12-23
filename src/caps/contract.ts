// The contract adapter: a device that is not OpenOSC, described by its SYST:CAP? fields alone (COMMANDS.md). A field
// it doesn't report is a capability it doesn't have; nothing is guessed from its model or version.
import { DMM_FUNC_IDS, TRIG_TYPES, type DmmFunc, type Profile, type Shape } from '../device';
import { N_ } from '../i18n';
import { nums, parseCaps, words, type Fields } from './fields';
import type { Caps, GenCaps, Link, Msg } from '.';

const msg = (text: string, values?: Msg['values']): Msg => ({ text, values });
export const NOT_REPORTED = msg(N_("Not reported by this device's firmware"));
const OPENOSC_ONLY = msg('Only for devices on OpenOSC firmware');

// A device the panel can't drive: the connect fails with this text.
export class Refused extends Error {
  why: Msg;
  constructor(why: Msg) { super(why.text); this.why = why; }
}
const refuse = (text: string, values?: Msg['values']) => new Refused(msg(text, values));

// Commands as COMMANDS.md writes them: `CHAN<n>` for either input, case as written (compared in capitals).
const both = (h: string) => [h, `${h}?`];
const CORE = ['*IDN?', '*ESE', '*ESE?', '*CLS', 'SYST:ERR?', 'SYST:CAP?'];
const SCOPE = [
  ...['CHAN<n>:DISP', 'CHAN<n>:SCAL', 'CHAN<n>:OFFS', 'TIM:SCAL', 'TRIG:EDGE:SOUR', 'TRIG:EDGE:SLOP', 'TRIG:EDGE:LEV', 'TRIG:SWE'].flatMap(both),
  'RUN', 'STOP', 'SING', 'TRIG:STAT?', 'WAV:FRAM?', 'WAV:STAR', 'WAV:STOP', 'WAV:POIN', 'WAV:POIN:MODE',
];
const QUAL = ['TRIG:MODE', 'TRIG:WHEN', 'TRIG:TIME:LOW', 'TRIG:TIME:UPP', 'TRIG:LEV:LOW', 'TRIG:LEV:HIGH'].flatMap(both);
// Each optional word and the commands it allows.
const BY_WORD: Record<string, string[]> = {
  PROBE: both('CHAN<n>:PROB'), COUP: both('CHAN<n>:COUP'), DEPTH: both('ACQ:MDEP'), ROLL: both('ACQ:ROLL'),
  NREJ: both('TRIG:EDGE:NREJ'), FORCE: ['TFORce'], PULS: QUAL, RUNT: QUAL, SLOP: QUAL,
  MEAS: ['WAV:SOUR', 'WAV:MEAS?'], SHOT: ['DISP:DATA?'],
  AUTO: ['AUToscale', '*OPC?'], HPOS: both('TRIG:POS'), HOFF: both('TIM:OFFS'), FCNT: ['CHAN<n>:FCNT?'],
  RANG: ['SYST:DMM:RANG:LIST?', ...both('AUTO'), 'RANGe'], HOLD: both('SYST:DMM:HOLD'), REL: both('SYST:DMM:REL'),
};
const CONF: Record<string, string> = {
  VDC: 'CONF:VOLT:DC', VAC: 'CONF:VOLT:AC', RES: 'CONF:RES', CONT: 'CONF:CONT', DIOD: 'CONF:DIOD', CAP: 'CONF:CAP',
  ADC: 'CONF:CURR:DC', AAC: 'CONF:CURR:AC', MVDC: 'CONF:MVOL:DC', MVAC: 'CONF:MVOL:AC', MADC: 'CONF:MCUR:DC',
  MAAC: 'CONF:MCUR:AC', TEMP: 'CONF:TEMP',
};
const GEN = ['SOUR:FUNC', 'SOUR:FREQ', 'OUTP'].flatMap(both);

// What the device's fields allow it to hear (Link.allow).
export function contractCommands(f: Fields): string[] {
  const has = (k: keyof Fields) => !!f[k]?.length;
  const listed = (k: keyof Fields) => (f[k] ?? []).flatMap((w) => BY_WORD[w] ?? []);
  return [
    ...CORE,
    ...(has('CHAN') ? [...SCOPE, ...(['PROBE', 'COUP', 'DEPTH', 'ROLL'] as const).filter(has).flatMap((k) => BY_WORD[k]), ...listed('TRIG'), ...listed('DATA'), ...listed('SCOPE')] : []),
    ...(has('DMMF') ? ['SYST:DMM:RES?', ...(f.DMMF ?? []).flatMap((x) => (CONF[x] ? [CONF[x]] : [])), ...listed('DMMX')] : []),
    ...(f.MODE?.[0] === '1' ? both('SYST:MODE') : []),
    ...(has('GENF') ? [...GEN, ...(has('DUTY') ? both('SOUR:PULS:DCYC') : []), ...(has('GENLEV') ? both('SOUR:VOLT') : []), ...(has('GENOFF') ? both('SOUR:VOLT:OFFS') : [])] : []),
    ...(f.REM?.[0] === '1' ? both('SYST:REM') : []),
  ];
}

// A line's header as the allow list writes it: the first word, either input as CHAN<n>, in capitals.
export const headerOf = (line: string) => line.trim().split(/\s/, 1)[0].replace(/^CHAN[12]:/i, 'CHAN<n>:').toUpperCase();

// One filter per capabilities record: Link.allow and the views' cmdOff share it.
const allowed = new WeakMap<string[], (line: string) => boolean>();
export function allowOf(commands: string[]): (line: string) => boolean {
  let f = allowed.get(commands);
  if (!f) {
    const ok = new Set(commands.map(headerOf));
    allowed.set(commands, (f = (line) => ok.has(headerOf(line))));
  }
  return f;
}

// `<min>..<max>:<step>`.
function range(v: string | undefined): { min: number; max: number; step: number } | null {
  const m = /^([-+\d.eE]+)\.\.([-+\d.eE]+):([-+\d.eE]+)$/.exec(v ?? '');
  if (!m) return null;
  const [min, max, step] = m.slice(1).map(Number);
  return Number.isFinite(min) && max >= min && step > 0 ? { min, max, step } : null;
}

const GEN_SHAPES: Shape[] = ['SIN', 'SQU', 'TRI', 'RAMP'];

// GENF `<shape>:<min Hz>..<max Hz>` items: each shape's top frequency, and the lowest any of them takes.
function shapesOf(f: Fields) {
  const maxHz: Record<Shape, number> = { SIN: 0, SQU: 0, TRI: 0, HALF: 0, POS: 0, RAMP: 0 };
  let minHz = Infinity;
  for (const item of f.GENF ?? []) {
    const [shape, hz = ''] = item.split(':'), [lo, hi] = hz.split('..').map(Number);
    if (!GEN_SHAPES.includes(shape as Shape) || !(lo > 0 && hi >= lo)) continue;
    maxHz[shape as Shape] = hi;
    minHz = Math.min(minHz, lo);
  }
  return { maxHz, minHz };
}

function genOf(f: Fields): Caps['gen'] {
  const { maxHz, minHz } = shapesOf(f);
  if (!Number.isFinite(minHz)) return null;
  const level = range(f.GENLEV?.[0]);
  return {
    maxHz, minHz,
    duty: range(f.DUTY?.[0]) ?? { min: 50, max: 50, step: 1 },
    level: level ? 'amp' : 'fixed',
    fixedLabel: level ? null : msg(N_('Fixed level')),
    fixedNote: level ? null : msg(N_("This device's firmware reports no level setting for its generator.")),
    ack: false, settleS: 0, halvesScope: false, sineByAmp: null,
    ampMax: level ? { shapes: {}, rest: level.max } : null,
    amp: level ? { min: level.min, step: level.step, note: msg(N_('Volts peak to peak, up to {cap} V.')) } : null,
    dacTopV: null, arb: null, arbNote: null, offset: range(f.GENOFF?.[0]),
  };
}

function dmmOf(f: Fields): Caps['dmm'] {
  const funcs = words(f, 'DMMF', DMM_FUNC_IDS).filter((x) => x !== 'LOOP') as DmmFunc[];
  if (!funcs.length) return null;
  return { counts: Infinity /* not reported: no limit */, prefix: false, nativeTc: false, valueText: false, loop: false, warn: false, funcs };
}

// The time base Roll starts at, Infinity without Roll; X-Y and MATH stop below it.
function rollOf(f: Fields) {
  const roll = Number(f.ROLL?.[0]);
  return Number.isFinite(roll) && roll > 0 ? roll : Infinity;
}

// The fields the panel can't work without; refused with the first one missing.
function required(reply: string) {
  const f = parseCaps(reply);
  if (!reply.includes('=')) throw refuse(N_("This device's firmware doesn't describe itself (SYST:CAP?). The panel works with firmware that follows its device contract: COMMANDS.md."));
  if (!f.CHAN) throw refuse(N_('Its SYST:CAP? reply reports no oscilloscope (CHAN). The panel needs one for now: COMMANDS.md.'));
  const channels = Number(f.CHAN[0]) as 1 | 2, timebases = nums(f, 'TIMEBASE'), vdiv = nums(f, 'VDIV');
  const missing = channels !== 1 && channels !== 2 ? 'CHAN' : !timebases.length ? 'TIMEBASE' : !vdiv.length ? 'VDIV' : !f.DATA?.includes('WIN') ? 'DATA=WIN' : null;
  if (missing) throw refuse(N_('Its SYST:CAP? reply has no valid {field}, which the panel needs: COMMANDS.md.'), { field: missing });
  return { f, channels, timebases, vdiv };
}

function whyOf(channels: number, trig: unknown[], gen: GenCaps | null): Caps['why'] {
  const why: Caps['why'] = { files: NOT_REPORTED, cal: NOT_REPORTED, arb: NOT_REPORTED, decoderSetup: NOT_REPORTED, panelKeys: NOT_REPORTED, install: OPENOSC_ONLY };
  if (channels === 1) why.ch2 = msg(N_('This device has one input'));
  if (!trig.length) why.qualTrig = NOT_REPORTED;
  if (gen && !gen.maxHz.SIN) why.shapes = NOT_REPORTED;
  return why;
}

export function contractCaps(idn: { maker: string; model: string; fw: string }, reply: string): Caps {
  const { f, channels, timebases, vdiv } = required(reply);
  const rollTb = rollOf(f), trig = words(f, 'TRIG', ['PULS', 'RUNT', 'SLOP'] as const), gen = genOf(f);
  return {
    board: f.MODEL?.join(';') ?? idn.model,
    firmware: `${idn.maker} ${idn.fw}`,
    firmwareAsk: null,
    channels,
    scope: {
      timebases, xyMaxTb: timebases.filter((tb) => tb < rollTb).at(-1) ?? timebases[0], rollTb,
      vdivMv: vdiv.map((v) => +(v * 1000).toPrecision(6)),
      probes: f.PROBE ? nums(f, 'PROBE') : [1],
      depths: nums(f, 'DEPTH'), depthShared: false, slopes: f.SLOPE ? words(f, 'SLOPE', ['POS', 'NEG', 'RFAL'] as const) : ['POS', 'NEG'],
      trigTypes: ['EDGE', ...TRIG_TYPES.map((x) => x.id).filter((id) => (trig as string[]).includes(id))],
      interleave: false, interleaveNote: NOT_REPORTED,
      frames: true, preview: false, grouped: false, mean: false, view: false, swap: false, calibration: false,
    },
    gen,
    dmm: dmmOf(f),
    session: { oneSession: true, par: false, prof: false, both: f.MODE?.[0] !== '1' },
    decoder: null,
    files: false, signal: false, buzzer: false, tone: false, panelKeys: false, features: {}, install: null,
    commands: contractCommands(f),
    why: whyOf(channels, trig, gen),
  };
}

export async function learnContract(link: Link, idn: { maker: string; model: string; fw: string }): Promise<Caps> {
  return contractCaps(idn, await link.q('SYST:CAP?').catch(() => ''));
}

// MODE=1: the instrument shown, from SYST:MODE?; another word (GEN) keeps the one before. Both at once: the scope's.
export async function contractProfile(link: Link, c: Caps, other?: (word: string | null) => void): Promise<Profile | null> {
  if (c.session.both) return 'DS1052';
  const r = (await link.q('SYST:MODE?').catch(() => '')).trim().toUpperCase();
  const p = r.startsWith('SCOP') ? 'DS1052' : r.startsWith('DMM') ? 'XDM1041' : null;
  if (p || (/^[A-Z]+$/.test(r) && r !== 'NAN')) other?.(p ? null : r); // a word: what it shows; NAN or no reply: unknown, kept
  return p;
}
