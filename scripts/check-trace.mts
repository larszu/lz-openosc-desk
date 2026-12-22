// The commands the panel sends, per board and firmware level, recorded in scripts/trace.snapshot.txt: the
// connect handshake and first loop batch in each mode, and every edit path (scope, trigger, DMM, generator, Bode
// setup and restore, curve tracer). A refactor that changes what any device gets fails here.
// Intended change: `UPDATE=1 npm run check:trace`, then review the snapshot's diff. Run: `npm run check`.
import { assert, passed } from './assert.mts';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { sleep } from '../src/link.ts';
import { connect, disconnect } from '../src/io/index.ts';
import { dmmDiff } from '../src/io/dmm.ts';
import { curveTracePlan, genDiff, toSine } from '../src/io/gen.ts';
import { genRestore, scopeRestore, sweepScope, type Saved } from '../src/io/bode.ts';
import { scopeDiff, trigDiff } from '../src/io/scopeSettings.ts';
import { decDiff } from '../src/io/decoder.ts';
import { TIMEBASES } from '../src/device.ts';
import { useDev, type State } from '../src/store.ts';
import { FW, fwHas, openoscCaps, type Model } from '../src/caps/openosc.ts';
import { ACQ_SETT_FIELDS, ACQ_STAT_FIELDS, distinct, fakePort, fakeSerial, grouped } from './fake-device.mts';

const FILE = new URL('./trace.snapshot.txt', import.meta.url);
const BOARDS: Model[] = ['ZT702S', 'ZT703S', 'ZT706S'];
const LEVELS = ['0.21.9', '0.22.12', '0.23.31'];
const CAP: Record<Model, string> = {
  ZT702S: 'CHAN=1,REC=32768,GEN=PIN,DMM=9999,INTL=NONE',
  ZT703S: 'CHAN=2,REC=524288,GEN=DAC,DMM=25000,INTL=SEL,PAR=1,UPL=1,INST=1,DATA=WAVE;ENV;VIEW;MEAS;SPEC;BODE;DEC;CONT;MENU;LOOKS;BODECTL;TONE,CAL=ZERO;GAIN;INT',
  ZT706S: 'CHAN=2,REC=524288,GEN=AMP,DMM=25000,INTL=SEL,PAR=1,UPL=1,INST=1,DATA=WAVE;ENV;VIEW;MEAS;SPEC;BODE;DEC;CONT;MENU;LOOKS;BODECTL;TONE,CAL=ZERO;GAIN;INT',
};
const data = (s: State) => Object.fromEntries(Object.entries(s).filter(([, v]) => typeof v !== 'function'));
const fresh = structuredClone(data(useDev.getState()));
const reset = (model: Model, fw: string, profile = 'DS1052') =>
  useDev.setState({ ...structuredClone(fresh), idn: { model: profile, serial: 'T', fw }, caps: openoscCaps(model, fw, `MODEL=${model},${CAP[model]}`), profile, link: 'disconnected' } as Partial<State>);

// --- connect: one USB session per mode on a meter that knows its board (CAP from 0.23, the SOUR:VOLT? probe before).
async function session(model: Model, fw: string, mode: 'scope' | 'dmm' | 'gen'): Promise<string[]> {
  const profile = mode === 'dmm' ? 'XDM1041' : 'DS1052';
  const dev = fakePort((c) => {
    if (c === '*IDN?') return `OpenOSC,${profile},T,${fw}`;
    if (c === 'SYST:CAP?') return `MODEL=${model},FW=${fw},${CAP[model]}`;
    if (c === 'SOUR:VOLT?') return model === 'ZT706S' ? '3e+0' : 'NAN';
    if (c === 'SYST:ERR?') return '0,"No error"';
    if (c === 'ACQ:STAT?' || c === 'ACQ:SETT?') return grouped(c === 'ACQ:STAT?' ? ACQ_STAT_FIELDS : ACQ_SETT_FIELDS, () => '0');
    return c.includes('?') ? '0' : null;
  });
  fakeSerial(dev.port);
  reset(model, fw, profile);
  useDev.setState({ mode });
  await connect();
  await sleep(300);
  await disconnect();
  return distinct(dev.written);
}

// --- edit paths: pure, from the store as each device starts it.
function edits(model: Model, fw: string): [string, string[]][] {
  reset(model, fw);
  const s = useDev.getState(), sc = s.scope, qual = fwHas(fw, 'qualTrig'), gen = s.caps.gen;
  const ch = (i: number, p: Partial<State['scope']['ch'][0]>) => sc.ch.map((c, j) => (i === j ? { ...c, ...p } : c)) as State['scope']['ch'];
  const out: [string, string[]][] = [
    ['scope ch2 on, 1x→10x, 500 mV', scopeDiff(sc, { ...sc, ch: ch(1, { on: true, probe: 10, vdivMv: 500 }) })],
    ['scope tb, hoff, roll, depth, interleave', scopeDiff(sc, { ...sc, tb: TIMEBASES[TIMEBASES.indexOf(sc.tb) + 3], hoff: 1e-4, roll: !sc.roll, mdepth: 65536, interleave: 'CH2' as never })],
    ['scope sweep NORM, reduction', scopeDiff(sc, { ...sc, sweep: 'NORM', reduction: 'MEAN' as never })],
    ['trig edge: src, slope, level, nrej, pos', trigDiff(sc.trig, { ...sc.trig, src: 2, slope: 'NEG', level: 1.25, nrej: !sc.trig.nrej, pos: 25 } as never, qual)],
    ['trig pulse', trigDiff(sc.trig, { ...sc.trig, type: 'PULS', when: 'GT', tLow: 1e-5 } as never, qual)],
    ['trig runt band', trigDiff(sc.trig, { ...sc.trig, type: 'RUNT', lvLow: -0.5, lvHigh: 0.5 } as never, qual)],
    ['dmm func RES', dmmDiff(s.dmm, { ...s.dmm, func: 'RES' }, fwHas(fw, 'v022'))],
    ['dmm TEMP type J', dmmDiff(s.dmm, { ...s.dmm, func: 'TEMP', tcType: 'J' } as never, fwHas(fw, 'v022'))],
    ['dmm range, hold, rel, cj', dmmDiff(s.dmm, { ...s.dmm, auto: false, range: 2, hold: true, rel: true, cj: 25 } as never, fwHas(fw, 'v022'))],
    ['gen sin 1 kHz → square 10 kHz, out', genDiff(s.gen, { ...s.gen, shape: 'SQU', freq: 10_000, out: true }, gen)],
    ['gen amp, duty, levels, drive', genDiff(s.gen, { ...s.gen, amp: 2.5, duty: 25, prof: 'CUST', low: 100, high: 3000, drive: 'PWM' }, gen)],
    ['gen → ARB → TRI', genDiff({ ...s.gen, shape: 'ARB' }, { ...s.gen, shape: 'TRI', freq: 500 }, gen)],
    ['bode toSine from ARB', toSine('ARB', gen, 1000)],
    ['bode sweepScope', sweepScope(qual)],
    ['bode genRestore square', genRestore({ ...s.gen, shape: 'SQU', freq: 2e6, out: true }, gen)],
    ['bode scopeRestore', scopeRestore({ d1: '1', d2: '0', c1: 'DC', c2: 'AC', roll: '0', mdep: '131072', s1: '1', s2: '0.5', o1: '0', o2: '0', tb: '0.001', hoff: '0', src: 'CHAN1', slope: 'POS', nrej: '0', lev: '0.5', swe: 'AUTO', stat: 'TD', mode: qual ? 'EDGE' : '' } as unknown as Saved)],
    ['decoder UART → I2C', decDiff(s.dec as never, { ...(s.dec as object), prot: 'I2C' } as never)],
  ];
  const plan = curveTracePlan(useDev.getState());
  out.push(['curve tracer plan', [JSON.stringify(plan)]]);
  return out;
}

const lines: string[] = [];
for (const model of BOARDS)
  for (const fw of LEVELS) {
    for (const mode of ['scope', 'dmm', 'gen'] as const) lines.push(`${model} ${fw} | connect ${mode}: ${(await session(model, fw, mode)).join(' ; ')}`);
    for (const [what, cmds] of edits(model, fw)) lines.push(`${model} ${fw} | ${what}: ${cmds.join(' ; ')}`);
  }
assert.ok(FW.min && lines.length === BOARDS.length * LEVELS.length * 21, `every session and edit recorded (${lines.length})`);
const text = lines.join('\n') + '\n';
if (process.env.UPDATE || !existsSync(FILE)) {
  writeFileSync(FILE, text);
  console.log(`check-trace: wrote ${lines.length} lines to scripts/trace.snapshot.txt`);
} else {
  const want = readFileSync(FILE, 'utf8').trimEnd().split('\n');
  lines.forEach((l, i) => { if (l !== want[i]) console.log(`- ${want[i]}\n+ ${l}`); });
  lines.forEach((l, i) => assert.equal(l, want[i], `line ${i + 1} as in scripts/trace.snapshot.txt (UPDATE=1 to accept)`));
  assert.equal(lines.length, want.length, 'as many lines as the snapshot');
}
passed('check-trace');
process.exit(0); // the link's timers outlive the last session
