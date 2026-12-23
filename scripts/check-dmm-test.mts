// Self-check for the Multimeter's Test workspace logic (src/dmmtest.ts) and the SI entry it reads
// (format.ts parseSI). No hardware, no store. Run: `npm run check`.
import { assert, passed } from './assert.mts';
import { parseSI } from '../src/format.ts';
import {
  addRow, clearBatch, fmtEntry, judge, refMax, setTestRef, testReading, NO_TRACK, noPart, parseEntry, ROW_MAX, stepRun, summarize, TEST_CSV_HEADER, testCsvLine, tolText, track,
  type Batch, type TestRow, type Track,
} from '../src/dmmtest.ts';
import { useDev } from '../src/store.ts';
import { tone, unlockTone } from '../src/tone.ts';


// --- parseSI: infix, case, micro signs, junk, overflow
assert.equal(parseSI('4k7', ''), 4700, '4k7 is 4.7k');
assert.equal(parseSI('4k7', 'Ω'), 4700, 'infix with the unit');
assert.equal(parseSI('1M5', ''), 1.5e6, '1M5');
assert.deepEqual([parseSI('5m', ''), parseSI('5M', '')], [0.005, 5e6], 'm is milli, M is mega');
assert.deepEqual([parseSI('10µ', ''), parseSI('10μ', ''), parseSI('10u', '')], [1e-5, 1e-5, 1e-5], 'three micro spellings');
assert.equal(parseSI('4.5x', ''), null, 'junk');
assert.equal(parseSI('1e300G', ''), null, 'an overflow is not a number');
assert.equal(parseSI('4k7k', ''), null, 'two prefixes');

// --- entry: reference, tolerance, band; each field refused alone outside its limits (no verdict then)
const entry = (ref: string, tol: string, mode: 'percent' | 'absolute' = 'percent', max = Infinity, unit = '') => parseEntry({ ref, tol, mode }, unit, max);
assert.deepEqual(entry('10k', '1'), { ref: 10000, tol: 1, band: 100, refOk: true, tolOk: true }, 'percent band');
assert.equal(entry('300p', '30', 'absolute').band, 30e-12, 'a bare absolute tolerance is read in the reference\'s range');
assert.deepEqual([entry('300n', '30', 'absolute').band, entry('300n', '30p', 'absolute').band], [30e-9, 30e-12], 'a suffix wins');
assert.equal(entry('4k7', '0.47k', 'absolute').band, 470, 'absolute with a suffix');
assert.deepEqual(entry('4.7k', '200'), { ref: 4700, tol: 200, band: null, refOk: true, tolOk: false }, '200 %: refused');
assert.deepEqual([entry('4.7k', '100').tolOk, entry('4.7k', '99.9').tolOk], [false, true], 'percent under 100');
assert.deepEqual([entry('4.7k', '4.7k', 'absolute').tolOk, entry('4.7k', '4.6k', 'absolute').band], [false, 4600], 'absolute under the reference');
assert.deepEqual([entry('4.7k', '0').tolOk, entry('4.7k', '-1').tolOk], [false, false], 'zero or negative tolerance');
assert.deepEqual([entry('4.5x', '1').ref, entry('4.5x', '1').band, entry('4.5x', '1').tolOk], [null, null, true], 'junk reference: no verdict, the tolerance stays good');
assert.equal(entry('10k', '').band, null, 'no tolerance: no verdict');
// The reference: above 0, up to what the meter reads on the function (its top range), whatever range it is on now.
assert.deepEqual([entry('100', '1', 'percent', 250e6).band, entry('250M', '1', 'percent', 250e6).refOk], [1, true], 'a 100 Ω part on a 250 MΩ meter, the top inclusive');
assert.deepEqual(entry('99999M', '1', 'percent', 250e6), { ref: 99999e6, tol: 1, band: null, refOk: false, tolOk: true }, 'above the top range');
assert.deepEqual([entry('0', '1').refOk, entry('-5', '1').refOk], [false, false], 'zero or negative reference');
assert.deepEqual([refMax('RES', [250, 2500, 250e6]), refMax('DIOD', []), refMax('CAP', [])], [250e6, 3.3, Infinity], 'top: the range list, diode 3.3 V, unknown: none');
// The unit may be typed (the echo pasted back); a bare tolerance takes only a prefix the reference was typed with.
assert.deepEqual([entry('4.7kΩ', '1', 'percent', Infinity, 'Ω').ref, entry('100 nF', '5', 'percent', Infinity, 'F').ref], [4700, 100e-9], 'the unit typed');
assert.deepEqual([entry('0.6', '0.05', 'absolute', 3.3, 'V').band, entry('0.6V', '0.05V', 'absolute', 3.3, 'V').band], [0.05, 0.05], 'a diode at face value');
assert.equal(entry('4700', '50', 'absolute').band, 50, 'a reference without a prefix: the tolerance as typed');
assert.equal(entry('4.7kΩ', '0.5', 'absolute', Infinity, 'Ω').band, 500, 'a prefix with the unit still counts');

// --- judge: edge inclusive (float edges too), signed deviation by the caller
assert.equal(judge(10020, 10000, 100), 'PASS');
assert.equal(judge(10100, 10000, 100), 'PASS', 'on the edge');
assert.equal(judge(9900, 10000, 100), 'PASS', 'on the lower edge');
const ref = 0.1 + 0.2, band = entry('0.3', '10').band!; // 0.30000000000000004 and a band computed in floats
assert.equal(judge(0.33, ref, band), 'PASS', 'a float edge is still inside');
assert.equal(judge(10101, 10000, 100), 'FAIL', 'just outside');
assert.equal(judge(10400, 10000, 100), 'FAIL');

// --- no part: OL/blank, exact zero, capacitance under 1 pF
assert.deepEqual(
  [noPart('RES', null), noPart('RES', 0), noPart('DIOD', 0), noPart('CAP', 0.4e-12), noPart('CAP', 1e-12), noPart('RES', 0.02), noPart('CAP', -0.5e-12)],
  [true, true, true, true, false, false, true],
);

// --- stable run: 3 readings within 20 lsd of the run's first
const runOf = (vs: number[], lsd = 1) => vs.reduce((r, v) => stepRun(r, v, lsd), { anchor: null as number | null, n: 0 });
assert.deepEqual(runOf([4100, 4690, 4700, 4700]), { anchor: 4690, n: 3 }, 'settles at the fourth');
assert.deepEqual(runOf([4690, 4710]), { anchor: 4690, n: 2 }, '20 lsd is inside');
assert.deepEqual(runOf([4690, 4711]), { anchor: 4711, n: 1 }, 'past 20 lsd a new run starts');
assert.deepEqual(runOf([4690, 4695, 4709, 4712]), { anchor: 4712, n: 1 }, 'measured from the anchor, not the last reading');

// --- the capture latch over a reading stream: which readings capture a row
const captures = (vs: (number | null)[], judgeable = true, func: 'RES' | 'CAP' = 'RES', lsd = 1) => {
  let t: Track = NO_TRACK;
  const out: number[] = [];
  vs.forEach((v, i) => {
    const step = track(t, func, v, lsd, judgeable);
    t = step.t;
    if (step.capture) out.push(i);
  });
  return out;
};
const same = Array(20).fill(4700);
assert.deepEqual(captures([4100, 4690, 4700, 4700]), [3], 'a verdict at the stable fourth reading');
assert.deepEqual(captures(same), [2], 'a part held for 20 readings: one row');
assert.deepEqual(captures([4700, 4700, 4700, null, 4700, 4700, 4700]), [2, 6], 'the probes leave: the same value is a new part');
assert.deepEqual(captures([4700, 4700, 4700, 0, 4700, 4700, 4700]), [2, 6], 'an exact zero is the probes leaving too');
assert.deepEqual(captures([4700, 4700, 4700, 1e5, 1e5, 1e5]), [2, 5], 'swapped for 100k without a gap: a new row once stable');
assert.deepEqual(captures([4700, 4700, 4700, 6000, 6000, 6000]), [2], 'a step under half: no row');
assert.deepEqual(captures([4700, 4700, 4700, 7050, 7050, 7050]), [2, 5], 'a step of exactly half: a new row');
assert.deepEqual(captures([4700, 99999, 4700, 4700, 4700]), [4], 'a lone wrong reading never joins a run');
assert.deepEqual(captures(same, false), [], 'no reference or band: nothing captured');
assert.deepEqual(captures([1e-7, 1e-7, 1e-7, 0.4e-12, 1e-7, 1e-7, 1e-7], true, 'CAP', 1e-10), [2, 6], 'lead capacitance is no part');

// --- batch: capped rows, `captured` grows, `dropped` counts what the cap lost
const row = (v: number, verdict: 'PASS' | 'FAIL' = 'PASS', func: TestRow['func'] = 'RES'): TestRow =>
  ({ t: Date.UTC(2026, 11, 6, 12), func, v, ref: 10000, tol: '1%', verdict, dev: v - 10000 });
let b: Batch = { rows: [], captured: 0, dropped: 0 };
for (let i = 0; i < 5; i++) b = addRow(b, row(i), 3);
assert.deepEqual([b.rows.map((r) => r.v), b.captured, b.dropped], [[2, 3, 4], 5, 2], 'the oldest go at the cap');
assert.equal(ROW_MAX, 10_000);

// --- summary: yield over all rows, spread over the trailing rows of this function only
const rows = [row(1, 'PASS', 'CAP'), row(9990), row(10010), row(10020), row(10030), row(10400, 'FAIL')];
const s = summarize(rows, 'RES')!;
assert.deepEqual([s.passed, s.failed, Math.round(s.yieldPct * 100) / 100, s.n, s.min, s.max], [5, 1, 83.33, 5, 9990, 10400]);
assert.ok(Math.abs(s.mean - 10090) < 1e-9, `mean ${s.mean}`);
assert.ok(Math.abs(s.sd - Math.sqrt((100 ** 2 + 80 ** 2 + 70 ** 2 + 60 ** 2 + 310 ** 2) / 4)) < 1e-6, `sample σ ${s.sd}`);
assert.equal(summarize(rows, 'DIOD')!.n, 0, 'another function: no spread, the counts stay');
assert.equal(summarize([], 'RES'), null);

// --- CSV: header, base units, deviation without float noise, tolerance as typed
assert.equal(TEST_CSV_HEADER, 'time,function,measured,unit,reference,tolerance,deviation,verdict');
assert.equal(testCsvLine({ ...row(10000.001), dev: 999 /* ignored: recomputed from the written decimals */ }), '2026-12-06T12:00:00.000Z,Resistance,10000.001,Ω,10000,1%,0.001,PASS');
const cap: TestRow = { t: Date.UTC(2026, 11, 6, 12), func: 'CAP', v: 1.0010000000000001e-7, ref: 1e-7, tol: '30 pF', verdict: 'PASS', dev: 999 };
assert.equal(testCsvLine(cap), '2026-12-06T12:00:00.000Z,Capacitance,1.001e-7,F,1e-7,30 pF,1e-10,PASS', '12 significant digits');

// --- echo and tolerance text
assert.deepEqual([fmtEntry(4700, 'Ω'), fmtEntry(100e-9, 'F'), fmtEntry(100, 'F'), fmtEntry(0.65, 'V'), fmtEntry(4703, 'Ω')], ['4.7 kΩ', '100 nF', '100 F', '650 mV', '4.703 kΩ']);
assert.deepEqual([fmtEntry(99999, 'Ω'), tolText({ ref: '1k', tol: '0.12345k', mode: 'absolute' }, 'RES')], ['99.999 kΩ', '123.45 Ω'], 'not rounded: as typed');
assert.deepEqual([tolText({ ref: '300p', tol: '30', mode: 'absolute' }, 'CAP'), tolText({ ref: '10k', tol: '1', mode: 'percent' }, 'RES')], ['30 pF', '1%']);

// --- the store path, reading by reading (io/dmm.ts calls testReading): phase, the run restarted on return, the
// latch kept across a look at Live (no second row for a part left in the probes), reset by a link drop or a
// function change, Clear batch
{
  useDev.setState({ mode: 'dmm', workspace: { dmm: 'test' }, link: 'connected', ranges: [250, 2500, 25000], tc: null });
  useDev.setState((s) => ({ dmm: { ...s.dmm, func: 'RES', range: 2 } }));
  setTestRef('RES', { ref: '10k', tol: '1', mode: 'percent' });
  const feed = (v: number | null, n = 1, id: 'RES' | 'VDC' = 'RES') => { for (let i = 0; i < n; i++) testReading(id, v, 3); };
  const t = () => useDev.getState().test;
  const away = () => { useDev.setState({ workspace: { dmm: 'live' } }); feed(10020, 5); useDev.setState({ workspace: { dmm: 'test' } }); };
  feed(null);
  assert.equal(t().phase, 'none', 'open probes: place a part');
  feed(10020, 2);
  assert.deepEqual([t().phase, t().captured], ['settling', 0], 'measuring');
  feed(10020);
  assert.deepEqual([t().phase, t().captured, t().rows[0].verdict], ['stable', 1, 'PASS'], 'the third reading captures');
  away();
  feed(10020, 5);
  assert.equal(t().captured, 1, 'a part left in the probes while on Live: no second row');
  feed(null);
  feed(10400, 2);
  away();
  feed(10400, 2);
  assert.equal(t().captured, 1, 'the run restarts on return: 2 readings are not stable');
  feed(10400);
  assert.deepEqual([t().captured, t().rows[1].verdict], [2, 'FAIL'], 'the third after return captures');
  useDev.setState({ link: 'disconnected' });
  useDev.setState({ link: 'connected' });
  feed(10400, 3);
  assert.equal(t().captured, 3, 'after a link drop the part in the probes is new');
  feed(1.5, 1, 'VDC'); // the last reading of another function, before the switch shows
  feed(10400, 3);
  assert.equal(t().captured, 4, 'a function change starts over');
  clearBatch();
  assert.deepEqual([t().rows, t().dropped, t().captured], [[], 0, 4], 'Clear batch empties the table; the sound counter goes on');
  useDev.setState({ workspace: {}, link: 'disconnected' });
}

// --- sound: no AudioContext (Node has none) or one that throws (blocked) is silence, never an error that would
// lose the row being captured; a working one plays one High beep and two Low beeps
{
  assert.doesNotThrow(() => tone('high'), 'no AudioContext');
  const g = globalThis as { AudioContext?: unknown };
  g.AudioContext = class { constructor() { throw new Error('blocked'); } };
  assert.doesNotThrow(() => tone('low'), 'a throwing AudioContext');
  // Safari: a context runs only if started inside a click (the Sound checkbox); later it can be paused again
  // (a hidden tab): a beep then waits for the resume instead of being scheduled on a stopped clock.
  let started = 0, resumed = 0;
  let made: { state: string } | null = null;
  const node = () => ({ connect: (n: unknown) => n, start: () => started++, stop: () => {}, frequency: {}, gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} } });
  g.AudioContext = class {
    state = 'suspended'; currentTime = 0; destination = {}; createOscillator = node; createGain = node; createBuffer = () => ({});
    createBufferSource = () => ({ connect: () => {}, start: () => {} });
    constructor() { made = this; }
    resume() { resumed++; this.state = 'running'; return Promise.resolve(); }
  };
  unlockTone();
  assert.deepEqual([made !== null, resumed], [true, 1], 'the checkbox click creates and starts the context');
  tone('high');
  const pass = started;
  tone('low');
  assert.deepEqual([pass, started - pass], [1, 2], 'High one beep, Low two (the rest plays nothing)');
  made!.state = 'interrupted';
  tone('high');
  assert.equal(started, 3, 'paused: nothing scheduled on the stopped clock');
  await Promise.resolve();
  assert.deepEqual([resumed, started], [2, 4], 'it plays once resumed');
  delete g.AudioContext;
}

passed('check-dmm-test');
