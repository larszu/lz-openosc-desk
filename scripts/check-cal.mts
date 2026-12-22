// Self-check for the Scope calibration dialog: the STAT? parser, span window and before/after maths, then the flow
// against a fake meter (fakeCal + a small scope): Remote, run following, Save/Cancel, refusals, the after-reading
// and the scope put back. Run: `npm run check`.
import { assert, passed } from './assert.mts';
import { cellKey, frameMean, gainBefore, parseCalGain, parseCalStat, refRange, spanCodes, spanFits, type GainResult, type ZeroResult } from '../src/cal.ts';
import { link } from '../src/io/core.ts';
import { calCancel, calCheck, calProceed, calSave, closeCal, openCal, startGain, startZero } from '../src/io/index.ts';
import { useDev } from '../src/store.ts';
import { enc, fakeCal, fakePort, until, asMeter } from './fake-device.mts';

// --- STAT? replies, as SCPI_DESKTOP.md gives them
assert.deepEqual(parseCalStat('NONE,IDLE,NONE,0,0'), { kind: 'NONE', state: 'IDLE', result: 'NONE', percent: 0, run: 0, values: [] }, 'nothing since power-on');
assert.deepEqual(parseCalStat('GAIN,REVIEW,RUN,100,3,0.982,1,88.2')?.values, [0.982, 1, 88.2], 'REVIEW: proposed, in force, span');
assert.equal(parseCalStat('GAIN,RETRY,RUN,40,2')?.state, 'RETRY', 'ground refused');
assert.ok(Number.isNaN(parseCalStat('GAIN,COMPLETE,COMPLETE,100,4,NAN,1,80')!.values[0]), 'NAN stays NaN');
assert.equal(parseCalStat('-230,"Data unavailable"'), null, 'an error text is no status');
assert.equal(parseCalStat(''), null, 'no reply');

// --- SYST:CAL:GAIN? replies (SCPI_DESKTOP.md → Read the current calibration)
assert.deepEqual(parseCalGain('0.98750001,0'), { gain: 0.98750001, enabled: false }, 'stored factor, factory gain in force');
assert.deepEqual(parseCalGain('1.00000000,1\n'), { gain: 1, enabled: true }, 'never calibrated, user gain on');
assert.equal(parseCalGain('NAN'), null, 'bad channel or range');
assert.equal(parseCalGain('-222,"Data out of range"'), null, 'an error text is no gain');

// --- span window: 26.7 codes a division, 42–108 offered
assert.ok(Math.abs(spanCodes(3.3, 1, 1000) - 88.1) < 0.1 && spanFits(spanCodes(3.3, 1, 1000)), '3.3 V x1 at 1 V/div: ~88 codes, offered');
assert.ok(spanFits(spanCodes(3.3, 1, 2000)), '3.3 V x1 at 2 V/div: ~44 codes, offered');
assert.ok(!spanFits(spanCodes(3.3, 1, 500)), '3.3 V x1 at 500 mV/div: ~176 codes, not offered');
assert.ok(spanFits(spanCodes(3.3, 10, 100)) && !spanFits(spanCodes(3.3, 10, 1000)), 'x10 probe: the reference is divided by it');
assert.ok(spanFits(spanCodes(-3.3, 1, 1000)), 'a negative reference counts by its size');
assert.ok(spanFits(42) && spanFits(108) && !spanFits(41.9) && !spanFits(108.1), 'the 42/108 edges');
const [lo, hi] = refRange(1, 1000);
assert.ok(spanFits(spanCodes(lo, 1, 1000)) && spanFits(spanCodes(hi, 1, 1000)) && !spanFits(spanCodes(lo * 0.99, 1, 1000)), 'refRange holds exactly the offered window');

// --- before: the range read gOld/gNew of the reference
assert.ok(Math.abs(gainBefore(0.982, 1) - 0.01833) < 1e-4, 'gain 0.982 proposed over 1.000: read 1.8 % high');
assert.ok(Math.abs(gainBefore(1.01, 1.01)) < 1e-12, 'no change: 0 %');

// --- frame mean and clipping (volts = (byte − yref − zero) · yinc)
const frame = (bytes: number[]) => ({ ch: 0 as const, seq: 1, xinc: 1, xorig: 0, scale: { yinc: 0.01, zero: 0, yref: 128 }, volts: Float32Array.from(bytes, (b) => (b - 128) * 0.01) });
assert.ok(Math.abs(frameMean(frame([138, 140])).mean - 0.11) < 1e-6 && !frameMean(frame([138, 140])).clipped, 'mean of an unclipped record');
assert.ok(frameMean(frame([138, 255])).clipped && frameMean(frame([0, 140])).clipped, 'a sample on either end clips');

// --- the flow against a fake meter: SYST:CAL from fakeCal, the rest a scope whose settings read back as set.
const cal = fakeCal();
const scope: Record<string, string> = {
  'TIM:SCAL': '1', 'TIM:OFFS': '0', 'TRIG:EDGE:SOUR': 'CHAN1', 'TRIG:EDGE:SLOP': 'POS', 'TRIG:EDGE:LEV': '0.5', 'TRIG:EDGE:NREJ': '0',
  'TRIG:POS': '50', 'ACQ:MDEP': '65536', 'ACQ:ROLL': '0', 'ACQ:INT': '0', 'CHAN1:DISP': '1', 'CHAN1:COUP': 'AC', 'CHAN1:PROB': '1',
  'CHAN1:SCAL': '0.5', 'CHAN1:OFFS': '0.25', 'CHAN2:DISP': '0', 'CHAN2:COUP': 'DC', 'CHAN2:PROB': '1', 'CHAN2:SCAL': '1', 'CHAN2:OFFS': '0',
  'TRIG:SWE': 'NORM', 'TRIG:STAT': 'STOP',
};
const level = [3.297, 0.0031]; // volts at each tip
let zeroErr = 0; // the input's own offset: in every reading, absent from the preamble
let seq = 0, src = 1, during = 0;
const yinc = (n: number) => +scope[`CHAN${n}:SCAL`] / 26.7;
const block = (b: Uint8Array) => Uint8Array.from([...enc.encode(`#9${String(b.length).padStart(9, '0')}`), ...b, 10]);
// 1000 samples dithered over two codes, so their mean is the level to well under a code.
const data = () => {
  const x = 128 + (level[src - 1] + zeroErr + +scope[`CHAN${src}:OFFS`]) / yinc(src);
  return block(Uint8Array.from({ length: 1000 }, (_, i) => Math.max(0, Math.min(255, Math.floor(x + (i % 10) / 10)))));
};
const scopeAnswer = (cmd: string): string | Uint8Array | null => {
  if (cmd.startsWith('WAV:') && cal.c.state !== 'IDLE') during++; // no waveform read while a run holds the scope
  if (cmd === 'SYST:ERR?') return '0,"No error"';
  if (cmd === 'WAV:PRE?') { seq++; return `0,0,1000,1,1e-6,0,0,${yinc(src)},${+scope[`CHAN${src}:OFFS`] / yinc(src)},128`; }
  if (cmd === 'WAV:SEQ?') return String(seq);
  if (cmd === 'WAV:DATA?') return data();
  if (cmd.startsWith('WAV:SOUR ')) { src = cmd.endsWith('2') ? 2 : 1; return null; }
  if (cmd === 'RUN' || cmd === 'STOP') { scope['TRIG:STAT'] = cmd === 'RUN' ? 'TD' : 'STOP'; return null; }
  const [head, arg] = cmd.split(' ');
  if (head.endsWith('?')) return scope[head.slice(0, -1)] ?? 'NAN';
  if (arg !== undefined && head in scope) scope[head] = arg === 'ON' ? '1' : arg === 'OFF' ? '0' : arg; // reads back as the meter does
  return null;
};
let stallMs = 0; // STAT? during a run answers this late (the meter busy with a calibration record)
const dev = fakePort((cmd) => {
  const a = cal.answer(cmd) ?? scopeAnswer(cmd);
  return stallMs && cmd === 'SYST:CAL:STAT?' && cal.c.state !== 'IDLE' && typeof a === 'string' ? { reply: a, after: stallMs } : a;
});
useDev.setState({ ...asMeter({ model: 'DS1052', serial: 'T', fw: '0.23.28' }, 'ZT703S'), link: 'connected', mode: 'gen', lease: null });
await link.open(dev.port);
const st = () => useDev.getState();
const gain = (ch: 0 | 1, mv: number) => st().cal.gain[cellKey(ch, mv)] as (GainResult & { error?: string }) | undefined;
const saved0 = { ...scope };

// Remote off while open, back on at close; a whole gain run with the after-reading, scope put back.
cal.c.remote = true;
await openCal();
assert.ok(!cal.c.remote && st().lease === 'cal', 'open: Remote off, lease held');
assert.equal(st().cal.stored?.zero, 'FACT', 'open: the zero in force read');
assert.equal(st().cal.stored?.gain[cellKey(0, 20)], 1, 'open: a range never calibrated reads 1');
let mark = dev.written.length;
startGain(0, 1000, 3.3);
await until(() => st().cal.run?.step === 'WAIT', 'gain: ground measured, waits for the reference', 4000);
calProceed();
await until(() => st().cal.run?.step === 'REVIEW', 'gain: reference measured, review', 4000);
assert.deepEqual(st().cal.run?.values, [0.982, 1, 88.1], 'review values reach the dialog');
zeroErr = 0.03; // ~1 % of the reference: a single reading would carry it
await calSave();
await until(() => st().cal.run?.step === 'GROUND', 'gain: reference read, asks for the grounded tip', 8000);
level[0] = 0;
calCheck(true);
await until(() => !!gain(0, 1000) && !st().cal.run, 'gain: result after the ground check', 8000);
level[0] = 3.297; zeroErr = 0;
const r = gain(0, 1000) as { before: number; after: number; volts: number; clipped: boolean };
assert.ok(Math.abs(r.before - 0.01833) < 1e-4, `before +1.8 % (${r.before})`);
assert.ok(r.volts !== null && Math.abs(r.volts - 3.297) < 0.003 && Math.abs(r.after - (3.297 / 3.3 - 1)) < 0.001, `after: reference minus ground cancels the zero error (${r.volts} V)`);
assert.ok(dev.written.slice(mark).includes('SYST:CAL:GAIN 1,1,3.3'), 'start: channel, V/div at the input, reference');
assert.ok(dev.written.slice(mark).includes('CHAN1:SCAL 1') && dev.written.slice(mark).includes('CHAN1:OFFS 0'), 'after-read at 1 V/div, centred');
assert.equal(during, 0, 'no waveform read while a run held the scope');
for (const k of ['CHAN1:SCAL', 'CHAN1:COUP', 'CHAN1:OFFS', 'TIM:SCAL', 'TRIG:SWE', 'TRIG:STAT', 'CHAN2:DISP']) assert.equal(scope[k], saved0[k], `scope put back: ${k}`);
// ACQ:STAT? is not in the list: on 0.22+ it is also the after-check's own grouped settings read (readSaved).
assert.ok(!dev.written.slice(mark).some((c) => /^(WAV:FRAM|WAV:VIEW|WAV:MEAS|\*IDN|SYST:WIRE)/.test(c)), 'no live-view or watch reads while open');

// Ground check skipped: saved, no after number.
startGain(0, 1000, 3.3);
await until(() => st().cal.run?.step === 'WAIT', 'skip: waits', 4000);
calProceed();
await until(() => st().cal.run?.step === 'REVIEW', 'skip: review', 4000);
await calSave();
await until(() => st().cal.run?.step === 'GROUND', 'skip: asks for the ground', 8000);
calCheck(false);
await until(() => !st().cal.run, 'skip: done', 8000);
assert.ok((gain(0, 1000) as { after: null }).after === null && !('error' in gain(0, 1000)!), 'skipped check: saved, no after number');

// Off the code window: the meter's -222 in the cell, nothing run.
const run0 = cal.c.run;
startGain(0, 500, 3.3);
await until(() => !!gain(0, 500) && !st().cal.run, 'refused start: a result');
assert.match(gain(0, 500)!.error ?? '', /does not fit/, '-222: the reference does not fit');
assert.equal(cal.c.run, run0, '-222: no run on the meter');

// A menu open on the meter: every start -221, the user told to close it; nothing run.
cal.c.menu = true;
startGain(0, 1000, 3.3);
await until(() => !!gain(0, 1000) && !st().cal.run, 'menu open: a result');
assert.match(gain(0, 1000)!.error ?? '', /close menus/, '-221 on a gain start: close the menus');
const zero0 = st().cal.zero;
startZero();
await until(() => st().cal.zero !== zero0 && !st().cal.run, 'menu open: zero result');
assert.match((st().cal.zero as { error?: string }).error ?? '', /close menus/, '-221 on a zero start: close the menus');
assert.equal(cal.c.run, run0, '-221: no run on the meter');
cal.c.menu = false;
useDev.setState({ cal: { ...st().cal, zero: zero0 } });

// Save refused (factory gain in use): note, then Cancel → nothing saved.
cal.c.refuseSave = true;
startGain(0, 2000, 3.3);
await until(() => st().cal.run?.step === 'WAIT', 'refused save: waits', 4000);
calProceed();
await until(() => st().cal.run?.step === 'REVIEW', 'refused save: review', 4000);
await calSave();
assert.ok(st().cal.run?.note, 'Save refused: a note in the run');
calCancel();
await until(() => !!gain(0, 2000) && !st().cal.run, 'refused save: result after Cancel', 4000);
assert.match(gain(0, 2000)!.error ?? '', /refused Save/, 'refused Save: nothing saved');
cal.c.refuseSave = false;

// Ground refused once: RETRY, measure again.
cal.c.retry = true;
startGain(0, 1000, 3.3);
await until(() => st().cal.run?.step === 'RETRY', 'ground refused: RETRY', 4000);
calProceed();
await until(() => st().cal.run?.step === 'WAIT', 'ground measured again', 4000);
calCancel();
await until(() => !st().cal.run, 'cancelled', 4000);

// Clipped after-reading: no number.
level[0] = 10;
startGain(0, 1000, 3.3);
await until(() => st().cal.run?.step === 'WAIT', 'clip: waits', 4000);
calProceed();
calProceed(); // a double tap: the second reaches a meter already measuring (-221)
await until(() => st().cal.run?.step === 'REVIEW', 'clip: review', 4000);
assert.equal(st().cal.run?.note, null, 'PROC -221 is no menu: no note');
await calSave();
await until(() => !st().cal.run, 'clip: done', 8000);
assert.ok((gain(0, 1000) as { clipped: boolean }).clipped && (gain(0, 1000) as { after: null }).after === null, 'a clipped after-reading gives no number');
level[0] = 3.297;

// Hardware zero: grounded means before and after (31 mV off, then 2 mV).
level[0] = 0.031;
startZero();
await until(() => st().cal.run?.percent !== undefined && cal.c.state === 'RUN', 'zero runs', 4000);
level[0] = 0.002;
await until(() => !!st().cal.zero && !st().cal.run, 'zero: result', 8000);
const z = st().cal.zero as { at: string[]; before: number[]; after: number[] };
assert.ok(Math.abs(z.before[0] - 0.031) < 0.002 && Math.abs(z.after[0] - 0.002) < 0.002, `zero before/after (${z.before[0]}, ${z.after[0]})`);
assert.equal(z.at[0], '500 mV/div', 'labelled with the V/div read at');
cal.c.zeroResult = 'INPUT';
startZero();
await until(() => !st().cal.run && !!(st().cal.zero as ZeroResult & { error?: string })?.error, 'zero refused: result', 8000);
assert.match((st().cal.zero as { error: string }).error, /not as asked/, 'zero refused: the meter\'s reason');

// Swap CH1/CH2: the panel's CH1 is the meter's input 2.
link.swapped = true;
mark = dev.written.length;
startGain(0, 1000, 3.3);
await until(() => st().cal.run?.step === 'WAIT', 'swap: waits', 4000);
assert.ok(dev.written.slice(mark).includes('SYST:CAL:GAIN 2,1,3.3'), 'swap: the physical input');

// Close during WAIT: cancelled on the meter, nothing saved, Remote back.
const inForce = cal.c.inForce;
await closeCal();
assert.equal(cal.c.result, 'CANCELLED', 'close: the run cancelled');
assert.equal(cal.c.inForce, inForce, 'close: no gain saved');
assert.ok(cal.c.remote && st().lease === null, 'close: Remote back on, lease released');

// Stored state: read at open (physical input under swap) and again after a run.
cal.c.gains = { '2,1000': 0.9875, '1,1000': 1.0125 };
cal.c.enabled = false;
mark = dev.written.length;
await openCal();
const stored = () => st().cal.stored!;
assert.equal(stored().zero, 'HARD', 'stored: the zero in force (after the zero run above)');
assert.equal(stored().enabled, false, 'stored: user gain off');
assert.equal(stored().gain[cellKey(0, 1000)], 0.9875, 'stored under swap: the panel\'s CH1 reads the meter\'s input 2');
assert.equal(stored().gain[cellKey(1, 1000)], 1.0125, 'stored under swap: the panel\'s CH2 reads input 1');
assert.equal(Object.keys(stored().gain).length, 22, 'stored: all 11 ranges of both channels');
assert.ok(dev.written.slice(mark).includes('SYST:CAL:GAIN? 2,2.5') && dev.written.slice(mark).includes('SYST:CAL:GAIN? 1,0.02'), 'ranges sent as V/div at the input');
link.swapped = false;
cal.c.enabled = true;
cal.c.proposed = 0.991;
mark = dev.written.length;
startGain(1, 2000, 3.3);
await until(() => st().cal.run?.step === 'WAIT', 'stored: waits', 4000);
calProceed();
await until(() => st().cal.run?.step === 'REVIEW', 'stored: review', 4000);
await calSave();
await until(() => st().cal.run?.step === 'GROUND', 'stored: asks for the ground', 8000);
calCheck(false);
await until(() => !st().cal.run, 'stored: done', 8000);
assert.equal(stored().gain[cellKey(1, 2000)], 0.991, 'stored: re-read after a saved run');
assert.equal(stored().enabled, true, 'stored: re-read picks up the switch');
assert.equal(dev.written.slice(mark).filter((c) => c.startsWith('SYST:CAL:GAIN?')).length, 1, 'stored: a gain run re-reads only its cell');

// Over Wi-Fi with every STAT? of the run 2 s late: the run, its readings and the link all hold.
const kind = link.kind;
link.kind = 'wifi';
stallMs = 2000;
cal.c.zeroResult = 'COMPLETE';
mark = dev.written.length;
startZero();
await until(() => !st().cal.run, 'wireless zero: done through late replies', 20000);
stallMs = 0;
link.kind = kind;
assert.ok(!link.closed && st().cal.zero && !('error' in st().cal.zero), 'wireless: late STAT? replies keep the link and the run');
const at = dev.written.indexOf('SYST:CAL:ZERO HARD', mark);
assert.deepEqual(dev.written.slice(at - 2, at + 3), ['SYST:CAL:STAT?', '*CLS', 'SYST:CAL:ZERO HARD', 'SYST:ERR?', 'SYST:CAL:STAT?'], 'start: one exchange');
assert.equal(dev.written.slice(mark).filter((c) => c === 'TIM:SCAL 0.001').length, 1, 'zero: one setup for both readings');
assert.ok(dev.written.slice(mark).includes('SYST:CAL:ZERO?') && !dev.written.slice(mark).some((c) => c.startsWith('SYST:CAL:GAIN?')), 'zero: re-reads only the zero');
await closeCal();

await link.close();
passed('check-cal');
