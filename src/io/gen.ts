// Signal generator: settings diff (order matters, see genDiff) and readback.
import { ampDp, stepDp, bodeTimebase, SHAPES, vdiv, widestShape, type GenFunc, type Shape } from '../device';
import { need, type GenCaps } from '../caps';
import { mathScaleNear } from '../frame';
import type { State } from '../store';
import { arbBlock, codesOf } from '../arb';
import { ctl, fail, finite, get, link, on, onOff, remote, set } from './core';
import { t } from '../i18n';

type Gen = State['gen'];
const PROF = { DED: 'DEDicated', LOW: 'LOW', HIGH: 'HIGH', CUST: 'CUSTom' } as const;
export const SHAPE_CMD = { SIN: 'SINusoid', SQU: 'SQUare', TRI: 'TRIangle', HALF: 'HALF', POS: 'POSitive', RAMP: 'RAMP' } as const;
const funcCmd = (f: GenFunc) => `SOUR:FUNC ${f === 'ARB' ? 'ARBitrary' : SHAPE_CMD[f]}`;

// Leaving AWG for a shape at `freq`. Under AWG, SOUR:FREQ sets AWG's rate, and the built-in frequency the meter
// kept is unknown (SOUR:FREQ? answers AWG's repetition), so SOUR:FUNC to the shape could be refused (-221)
// over its limit: go through the widest shape, which takes any frequency another shape did, then set both.
function leaveArb(gen: GenCaps, shape: Shape, freq: number): string[] {
  const wide = widestShape(gen.maxHz);
  return [funcCmd(wide), `SOUR:FREQ ${freq}`, ...(shape === wide ? [] : [funcCmd(shape)])];
}
// A sine at `freq` from whatever plays now (a Bode sweep's start).
export const toSine = (from: GenFunc, gen: GenCaps, freq: number) =>
  from === 'ARB' ? leaveArb(gen, 'SIN', freq) : [`SOUR:FREQ ${freq}`, 'SOUR:FUNC SINusoid'];

// Sent in this order when the field changed. `levels`: ZT703S DAC level commands (-241 on ZT706S).
const GEN_SETTERS: [keyof Gen, (g: Gen) => string, 'levels'?][] = [
  ['duty', (g) => `SOUR:PULS:DCYC ${g.duty}`],
  ['prof', (g) => `SOUR:LEV:PROF ${PROF[g.prof]}`, 'levels'],
  ['low', (g) => `SOUR:LEV:LOW ${g.low}`, 'levels'],
  ['high', (g) => `SOUR:LEV:HIGH ${g.high}`, 'levels'],
  ['drive', (g) => `SOUR:SQU:DRIV ${g.drive === 'FACT' ? 'FACTory' : 'PWM'}`, 'levels'],
  ['arbRate', (g) => `SOUR:ARB:SRAT ${g.arbRate}`], // only the Arbitrary workspace changes it
  ['out', (g) => `OUTP ${onOff(g.out)}`],
  ['startup', (g) => `OUTP:STAR ${g.startup ? 'RESTore' : 'OFF'}`],
];

// Under AWG `freq` is the built-in shapes' frequency, kept for leaving it: never sent while AWG plays.
function shapeAndFreq(a: Gen, b: Gen, gen: GenCaps): string[] {
  if (b.shape === 'ARB') return a.shape === 'ARB' ? [] : [funcCmd('ARB')];
  if (a.shape === 'ARB') return leaveArb(gen, b.shape, b.freq);
  const freq = a.freq !== b.freq ? [`SOUR:FREQ ${b.freq}`] : [];
  if (a.shape === b.shape) return freq;
  const func = funcCmd(b.shape);
  // SOUR:FUNC is refused (-221) while the frequency is above the new shape's limit: lower first.
  return b.freq < a.freq ? [...freq, func] : [func, ...freq];
}

export function genDiff(a: Gen, b: Gen, gen: GenCaps): string[] {
  const levels = gen.level === 'dac', amplitude = gen.level === 'amp';
  // ZT706S: the amplitude cap depends on shape and frequency, so a lower amplitude goes first
  // and a higher one last (the firmware refuses a combination over the cap with -221/-222).
  const amp = amplitude && a.amp !== b.amp ? [`SOUR:VOLT ${b.amp.toFixed(ampDp(gen))}`] : [];
  const rest = GEN_SETTERS.filter(([k, , only]) => a[k] !== b[k] && (!only || levels)).map(([, cmd]) => cmd(b));
  const offs = gen.offset && a.offset !== b.offset ? [`SOUR:VOLT:OFFS ${b.offset.toFixed(stepDp(gen.offset.step))}`] : [];
  return [...(b.amp < a.amp ? amp : []), ...shapeAndFreq(a, b, gen), ...(b.amp > a.amp ? amp : []), ...offs, ...rest];
}

export async function flushGen(a: Gen, b: Gen) {
  const gen = get().caps.gen;
  if (!gen) return;
  const c = genDiff(a, b, gen);
  if (c.length) { await ctl(c); await readGen(); }
}

const profOf = (s: string) => (['DED', 'LOW', 'HIGH', 'CUST'] as const).find((p) => s.toUpperCase().startsWith(p.slice(0, 3)));

// ZT703S: SOUR:LEV:PROF? answers the full name ("Dedicated"), SOUR:SQU:DRIV? "FACT" or "PWM".
function parseLevels([prof, low, high, drive]: string[], g: Gen): Partial<Gen> {
  return { prof: profOf(prof) ?? g.prof, low: finite(low, g.low), high: finite(high, g.high), drive: drive.toUpperCase().startsWith('PWM') ? 'PWM' : 'FACT' };
}

// Never throws: a failed read leaves the store as it is. AWG queries only where the meter has AWG: an unknown
// query gets no reply at all (a timeout and a resync).
export async function readGen() {
  const { gen } = get().caps;
  if (!gen) return;
  const levels = gen.level === 'dac', amplitude = gen.level === 'amp';
  const extra = levels ? ['SOUR:LEV:PROF?', 'SOUR:LEV:LOW?', 'SOUR:LEV:HIGH?', 'SOUR:SQU:DRIV?'] : amplitude ? ['SOUR:VOLT?'] : [];
  const arb = gen.arb ? ['SOUR:ARB:SRAT?'] : [], offs = gen.offset ? ['SOUR:VOLT:OFFS?'] : [];
  const r = await link.texts(['SOUR:FUNC?', 'SOUR:FREQ?', 'SOUR:PULS:DCYC?', 'OUTP?', 'OUTP:STAR?', ...extra, ...offs, ...arb]).catch(() => null);
  if (!r) return;
  remote('gen', parseGen(r, get().gen, gen, arb.length > 0), true);
}

// Under AWG, SOUR:FREQ? is AWG's repetition (NAN with no table): `freq` keeps the built-in frequency.
export function parseGen(r: string[], g: Gen, gen: GenCaps, arb: boolean): Gen {
  const levels = gen.level === 'dac', amplitude = gen.level === 'amp';
  const [func, freq, duty, out, star] = r;
  const isArb = func.toUpperCase().startsWith('ARB');
  const shape = isArb ? 'ARB' : (SHAPES.find((s) => func.toUpperCase().startsWith(s.id))?.id ?? g.shape);
  const extra = levels ? parseLevels(r.slice(5), g) : amplitude ? { amp: finite(r[5], g.amp) } : {};
  return {
    ...g, ...extra, shape, freq: isArb ? g.freq : finite(freq, g.freq), duty: finite(duty, g.duty), out: on(out),
    startup: star.toUpperCase().startsWith('REST'), arbRate: arb ? finite(r.at(-1)!, g.arbRate) : g.arbRate,
    offset: gen.offset ? finite(r[5 + (levels ? 4 : amplitude ? 1 : 0)], g.offset) : g.offset,
  };
}

// The meter's AWG table (Arbitrary workspace): on entering it and after an upload. Never throws.
export async function readArb() {
  if (!get().caps.gen?.arb) return;
  const r = await link.run(['SOUR:ARB:SOUR?', 'SOUR:ARB:POIN?', 'SOUR:ARB:DATA?']).catch(() => null);
  if (!r) return;
  const [src, pts, data] = r, source = src.text?.toUpperCase();
  set({ arb: {
    ...get().arb, source: source === 'FILE' || source === 'REM' ? source : 'NONE',
    points: finite(pts.text ?? '', 0), loaded: data.bin?.length ? codesOf(data.bin) : null,
  } });
}

// Output off, rate, table, AWG selected: one job (the FIFO keeps it whole; no lease). The rate goes first: a
// table the ZT703S can't play at the current rate is refused (-221). A refused table leaves the old one, which
// the read after shows. Returns the meter's error, or null.
export async function uploadArb(codes: Uint16Array): Promise<string | null> {
  if (get().lease) { fail(t('Close the Files dialog first.')); return 'busy'; }
  const err = await ctl(['OUTP OFF', `SOUR:ARB:SRAT ${get().gen.arbRate}`, { head: 'SOUR:ARB:DATA', block: arbBlock(codes) }, 'SOUR:FUNC ARBitrary']);
  await readGen();
  await readArb();
  return err;
}

// X-Y curve tracer (generator → CH1 → R → CH2 → part → ground): X = CH2, Y = MATH (CH1 − CH2) ÷ R. Both channels DC on
// one V/div, probe and offset, so their offset and gain errors cancel in CH1 − CH2 (AC would drop the sweep's DC).
// A 20 Hz triangle over the generator's full range: slow enough that a part's capacitance doesn't open the curve
// into a loop; 0 V three divisions below the centre, since the bare generator sweeps one direction only.
const TRACE = { hz: 20, zeroDiv: -3, divs: 7 };
export function curveTracePlan(st: Pick<State, 'caps' | 'scope' | 'gen' | 'mathR'>) {
  const { vdivMv: steps, timebases } = st.caps.scope, gen = need(st.caps, 'gen'), levels = gen.level === 'dac', peak = gen.dacTopV ?? st.gen.amp;
  const probe = st.scope.ch[0].probe, vdivMv = steps.find((mv) => (mv * probe / 1000) * TRACE.divs >= peak) ?? steps.at(-1)!;
  const ch = st.scope.ch.map((c) => ({ ...c, coup: 'DC' as const, probe, vdivMv, offsetDiv: TRACE.zeroDiv })) as State['scope']['ch'];
  return {
    xyAxes: { x: 'CH2', y: 'MATH' } as const,
    math: { op: 'SUB' as const, perR: true, scale: mathScaleNear(vdiv(ch[0]) / st.mathR), offsetDiv: TRACE.zeroDiv },
    gen: { shape: 'TRI' as const, freq: TRACE.hz, ...(levels && { prof: 'CUST' as const, low: 0, high: 4095 }) },
    scope: { ch, tb: bodeTimebase(TRACE.hz, timebases) },
  };
}
// The generator isn't polled in Scope and genDiff sends only a change: read it first, so a shape changed on the
// meter's keys still ends on the triangle. Output on/off is left as it is.
export async function curveTrace() {
  if (!get().caps.gen) return;
  await readGen();
  const p = curveTracePlan(get());
  set({ xyAxes: p.xyAxes, math: p.math });
  get().patch('gen', p.gen);
  get().patch('scope', p.scope);
}
