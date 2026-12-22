// Snapshot of every device-dependent screen decision (src/views/screens.ts, mathBlocker): for each board and
// firmware level, which controls are disabled and why, what is hidden and which lists are offered. The views
// can't be loaded here (.tsx), so they only call these functions; a change of what any board shows fails here.
// Intended change: `UPDATE=1 npm run check:screens`, then review the snapshot's diff. Run: `npm run check`.
import { assert, passed } from './assert.mts';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { SHAPES, TIMEBASES, TRIG_TYPES, WORKSPACES, type Shape } from '../src/device.ts';
import { DEC_FIELDS, type DecField } from '../src/decoder.ts';
import { MEAS_KEYS } from '../src/meas.ts';
import { mathBlocker, MEAS_PICKS, useDev, type MeasPick, type State } from '../src/store.ts';
import * as sc from '../src/views/screens.ts';
import { openoscCaps, type Model } from '../src/caps/openosc.ts';

const FILE = new URL('./screens.snapshot.txt', import.meta.url);
const BOARDS: Model[] = ['ZT702S', 'ZT703S', 'ZT706S'];
// Each firmware gate the panel knows, and below the minimum. TONE (Bode by WAV:TONE?) is reported from 0.23.30.
const LEVELS = ['0.20.9', '0.21.4', '0.21.8', '0.21.9', '0.21.19', '0.22.12', '0.23.7', '0.23.19', '0.23.20', '0.23.28', '0.23.30', '0.23.31'];
const newer = (a: string, b: string) => a.split('.').map(Number).reduce((r, x, i) => r || x - +b.split('.')[i], 0) >= 0;

const CHANNELS: [string, { on: boolean }[]][] = [['ch12', [{ on: true }, { on: true }]], ['ch1', [{ on: true }, { on: false }]], ['ch2', [{ on: false }, { on: true }]]];
const GENS: [string, Partial<State['gen']>][] = [
  ['off', { out: false, shape: 'SIN', prof: 'DED', drive: 'FACT', freq: 1000 }],
  ['sin-on', { out: true, shape: 'SIN', prof: 'DED', drive: 'FACT', freq: 1000 }],
  ['squ-pwm', { out: true, shape: 'SQU', prof: 'DED', drive: 'PWM', freq: 100 }],
  ['squ-fact-100', { out: true, shape: 'SQU', prof: 'DED', drive: 'FACT', freq: 100 }],
  ['squ-fact-5k', { out: true, shape: 'SQU', prof: 'DED', drive: 'FACT', freq: 5000 }],
  ['arb-on', { out: true, shape: 'ARB', prof: 'DED', drive: 'FACT', freq: 1000 }],
];
const choiceFields = Object.entries(DEC_FIELDS).filter((e): e is [string, DecField & { kind: 'choice' }] => e[1].kind === 'choice');
const show = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'function' ? x.name : x)) ?? 'undefined';

function linesFor(model: Model, fw: string): string[] {
  const d: sc.Device = openoscCaps(model, fw, newer(fw, '0.23.30') ? 'DATA=TONE' : '');
  const out: string[] = [];
  const add = (key: string, v: unknown) => out.push(`${model} ${fw} | ${key} = ${show(v)}`);
  add('board', [sc.boardLabel(d), sc.firmwareLabel(d)]);
  for (const mode of Object.keys(WORKSPACES) as (keyof typeof WORKSPACES)[])
    for (const w of WORKSPACES[mode]) add(`workspace ${mode}/${w.id}`, sc.workspaceOff(d, w.id));
  add('bode tab', sc.modeTabOff(d, 'bode'));
  add('mode tabs', (['dmm', 'scope', 'gen'] as const).map((m) => sc.modeTabOff(d, m)));
  add('files', sc.filesOff(d));
  add('calibration', sc.calOff(d));
  add('ch2', sc.ch2Off(d));
  add('scope channels', sc.scopeChannels(d));
  add('readout sources', sc.measSources(d));
  for (const k of MEAS_KEYS) add(`readout ${k}`, sc.measKindOff(d, MEAS_PICKS.includes(`0:${k}` as MeasPick)));
  add('probes', sc.probeChoices(d));
  add('V/div', sc.vdivSteps(d));
  add('time/div steps', [sc.timebaseSteps(d, false).length, sc.timebaseSteps(d, true).length]);
  for (const [name, ch] of CHANNELS) {
    add(`depths ${name}`, sc.memDepths(d, ch));
    add(`x-y ${name}`, sc.xyOff(d, ch));
    for (const tb of [0, 21, 22])
      add(`math ${name} tb${tb}`, mathBlocker({ caps: d, scope: { ...useDev.getState().scope, tb: TIMEBASES[tb], ch: ch.map((c, i) => ({ ...useDev.getState().scope.ch[i], ...c })) as State['scope']['ch'] } }));
  }
  add('samples', sc.samplesShown(d));
  add('overview', sc.overviewShown(d));
  add('interleave', [sc.interleaveOff(d), sc.interleaveNote(d)]);
  add('qualified triggers', sc.trigTypes(d).find((x) => x.id !== 'EDGE')?.off);
  add('trigger types', sc.trigTypes(d).map((x) => x.id));
  add('decoder setup', [sc.decoderSetup(d), sc.decoderOffText(d)]);
  add('decoder protocols', sc.decProtocolChoices(d).map((p) => [p.id, p.label, p.off ?? null]));
  for (const [k, f] of choiceFields) add(`decoder ${k}`, sc.decFieldOptions(d, f).filter((o) => o.disabled).map((o) => [o.id, o.title]));
  const spec = sc.genSpec(d);
  add('generator', { maxHz: spec.maxHz, minHz: spec.minHz, duty: spec.duty, level: sc.levelPanel(d) });
  for (const s of SHAPES) add(`shape ${s.id}`, sc.shapeOff(d, s.id as Shape));
  add('fixed level', [sc.fixedLevelLabel(d), sc.fixedLevelNote(d)]);
  add('arbitrary', [sc.arbLimits(d), sc.arbNote(d)]);
  for (const [name, g] of GENS) add(`halved ${name}`, sc.genHalved(d, { ...useDev.getState().gen, ...g }));
  for (const amp of [1, 3.5, 5]) add(`bode sine ${amp} V`, [sc.bodeSineMax(d, amp), sc.bodeSineText(d, amp)]);
  for (const via of ['usb', 'wifi', 'ble'] as const) add(`bode time ${via}`, sc.bodeTime(d, [10, 1000, 100_000], via).toFixed(2));
  for (const f of ['VDC', 'RES', 'CAP', 'TEMP', undefined] as const) add(`dmm format ${f}`, sc.dmmFormat(d, f));
  add('dmm', { nativeTc: sc.dmmNativeTc(d), loop: sc.hasLoop(d), counts: sc.dmmCounts(d) });
  return out;
}

const lines = BOARDS.flatMap((m) => LEVELS.flatMap((fw) => linesFor(m, fw)));
assert.equal(new Set(lines).size, lines.length, 'every decision is one line');
assert.ok(TRIG_TYPES.length && lines.length > 1000, `snapshot covers the decisions (${lines.length} lines)`);
const text = lines.join('\n') + '\n';
if (process.env.UPDATE || !existsSync(FILE)) {
  writeFileSync(FILE, text);
  console.log(`check-screens: wrote ${lines.length} lines to scripts/screens.snapshot.txt`);
} else {
  const want = readFileSync(FILE, 'utf8').trimEnd().split('\n');
  const gone = want.filter((l) => !lines.includes(l)), added = lines.filter((l) => !want.includes(l));
  for (const l of gone.slice(0, 20)) console.log(`- ${l}`);
  for (const l of added.slice(0, 20)) console.log(`+ ${l}`);
  assert.equal(gone.length + added.length, 0, `screens differ from scripts/screens.snapshot.txt: ${gone.length} gone, ${added.length} new (UPDATE=1 to accept)`);
  lines.forEach((l, i) => assert.equal(l, want[i], `line ${i + 1} in order`));
}
passed('check-screens');
