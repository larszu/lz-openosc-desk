// Self-check for the live scope comparison (#141, #143, #144): src/analysis/live.ts, and the references of
// src/io/scopeLive.ts without a device. The loop's part is in check-scope.mts. Run: `npm run check:live`.
import { assert, near, passed } from './assert.mts';
import { compare, failures, framesCsv, framesFromCsv, hasBand, isKept, limitOf, parseSaved, savedJson, trendAdd, trendCsv, TREND_MAX, values, type LiveRef, type TrendPoint } from '../src/analysis/live.ts';
import { parseSI } from '../src/format.ts';
import { pointTime, type Frame } from '../src/frame.ts';
import { measure } from '../src/meas.ts';
import { scopeCsv } from '../src/scopeCsv.ts';
import { dropRef, loadRefFile, patchRef, testBlocker, useLive } from '../src/io/scopeLive.ts';

const N = 1000, DT = 1e-6;
const frame = (v: (t: number) => number, p: Partial<Frame> = {}): Frame => {
  const n = p.volts?.length ?? N, xinc = p.xinc ?? DT, xorig = p.xorig ?? -N / 2 * DT;
  return { ch: 0, seq: 1, xinc, xorig, volts: Float32Array.from({ length: n }, (_, i) => v(xorig + i * xinc)), ...p };
};
// Peak pairs: the lowest and highest of 10 samples each, as WAV:FRAM? sends them.
const peak = (v: (t: number) => number, shift = 0): Frame => {
  const n = 100, lo = new Float32Array(n), hi = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const s = Array.from({ length: 10 }, (_, k) => v(-N / 2 * DT + shift + (i * 10 + k) * DT));
    lo[i] = Math.min(...s); hi[i] = Math.max(...s);
  }
  return { ch: 0, seq: 1, xinc: 10 * DT, xorig: -N / 2 * DT + shift, lo, hi, volts: lo.map((x, i) => (x + hi[i]) / 2), win: { first: 0, end: N, interval: DT, start: 0, len: N } };
};
const sine = (t: number) => Math.sin(2 * Math.PI * 5000 * t), square = (t: number) => (Math.sin(2 * Math.PI * 5000 * t) >= 0 ? 1 : 0);

// --- difference and RMS deviation
{
  const same = compare(frame(sine), frame(sine), 0.05);
  assert.deepEqual([same.rms, same.failed, same.points, same.bad], [0, 0, N, []], 'the same trace');
  const off = compare(frame((t) => sine(t) + 0.1), frame(sine), 0.05);
  near(off.rms!, 0.1, 1e-6, 'an offset of 0.1 V is 0.1 V RMS');
  near(off.diff!.volts[10], 0.1, 1e-6, 'live − reference, not the other way round');
  assert.deepEqual([off.failed, off.bad.length], [N - 2, 1], '0.1 V off a ±50 mV mask: outside all along, one region');
  assert.equal(compare(frame((t) => sine(t) + 0.1), frame(sine), 0.11).failed, 0, 'inside ±110 mV');
  // Another rate and another start: compared by time, only where both have a trace.
  const part = compare(frame(sine), frame(sine, { xinc: 2.5e-7, xorig: 0, volts: new Float32Array(1000) }), 0.05);
  assert.equal(part.points, 250, 'only the common time');
  const slow = compare(frame(sine), { ...frame(sine, { xinc: 2.5e-7, xorig: 0, volts: new Float32Array(1000) }), volts: Float32Array.from({ length: 1000 }, (_, i) => sine(i * 2.5e-7)) }, 0.05);
  assert.deepEqual([slow.failed, slow.points], [0, 250], 'a reference at four times the rate: same signal, passes');
  near(pointTime(slow.diff!, 0), 0, 1e-12, 'the difference starts where the reference does');
  const none = compare(frame(sine), frame(sine, { xorig: 1 }), 1);
  assert.deepEqual([none.diff, none.rms, none.points], [null, null, 0], 'no common time');
}
// --- the mask: a glitch, a missing pulse, trigger jitter
{
  const glitch = (t: number) => square(t) + (Math.abs(t - 5e-5) < 1.5e-6 ? 0.8 : 0);
  const g = compare(peak(glitch), peak(square), 0.2);
  assert.ok(g.failed >= 1 && g.failed <= 2 && g.bad.length === 1, `a 3 µs glitch in 10 µs columns fails (${g.failed})`);
  assert.ok(g.bad[0][0] <= 5e-5 && g.bad[0][1] >= 5e-5 && g.bad[0][1] - g.bad[0][0] < 4e-5, `marked where it is (${g.bad[0]})`);
  const missing = compare(peak(square), peak(glitch), 0.2);
  assert.equal(missing.bad.length, 1, 'a glitch the reference has and the live trace lacks fails too');
  assert.equal(compare(peak(square), peak(square), 0.05).failed, 0, 'the same square');
  assert.equal(compare(peak(square, 4e-6), peak(square), 0.05).failed, 0, 'less than one column of trigger jitter passes at the edges');
  assert.ok(compare(peak(square, 0), peak((t) => square(t - 4e-5)), 0.05).failed > 5, 'edges 40 µs off do not');
  const wide = (t: number) => (Math.abs(t) < 5e-5 ? 1 : 0), late = compare(frame((t) => (Math.abs(t) < 6e-5 ? 1 : 0)), frame(wide), 0.1);
  assert.equal(late.bad.length, 2, 'a wider pulse: outside on both flanks');
}

// --- limits as typed
{
  const lim = (mode: 'range' | 'tol', a: string, b: string, unit = 'V') => limitOf({ pick: '0:vpp', mode, a, b }, unit, parseSI);
  assert.deepEqual(lim('range', '4.9', '5.1 V'), { key: '0:vpp', lo: 4.9, hi: 5.1 }, 'min and max');
  assert.deepEqual(lim('range', '', '50m'), { key: '0:vpp', lo: undefined, hi: 0.05 }, 'one side only');
  assert.deepEqual(lim('tol', '1.2k', '1 %', 'Hz'), { key: '0:vpp', nominal: 1200, pct: 1 }, 'nominal ± %');
  for (const [mode, a, b] of [['range', '', ''], ['range', 'x', '1'], ['tol', '5', ''], ['tol', '', '1']] as const) assert.equal(lim(mode, a, b), null, `says nothing: ${mode} "${a}" "${b}"`);
  const v = values([measure(frame(sine)), null, null]);
  near(v['0:vpp'], 2, 0.01, 'the readouts by pick');
  assert.equal(v['1:vpp'], undefined, 'CH2 off');
  const inTol = lim('tol', '2', '1')!, over = lim('range', '', '1.5')!;
  assert.deepEqual(failures(v, [inTol], null), [], 'within 1 %');
  assert.deepEqual(failures(v, [inTol, over], null), ['0:vpp'], 'over the maximum');
  assert.deepEqual(failures(v, [{ key: '1:vpp', lo: 0 }], null), ['1:vpp'], 'a readout that is not there fails');
  assert.deepEqual(failures(v, [], compare(frame(sine), frame(square), 0.1)), ['mask'], 'the mask by name');
  assert.deepEqual(failures(v, [], compare(frame(sine), frame(sine, { xorig: 1 }), 0.1)), ['mask'], 'nothing to compare is no pass');
}

// --- trend
{
  let t: TrendPoint[] = [];
  for (let i = 0; i < TREND_MAX + 5; i++) t = trendAdd(i < 20 || i > TREND_MAX - 5 ? t : t, { t: i, v: i });
  assert.deepEqual([t.length, t[0].t, t.at(-1)!.t], [TREND_MAX, 5, TREND_MAX + 4], 'the oldest go first');
  assert.equal(trendAdd(t, { t: 1, v: NaN }), t, 'a capture without the readout leaves no point');
  assert.equal(trendCsv('CH1_vpp', [{ t: 0, v: 2 }, { t: 0.25, v: 2.01 }]), 'time_s,CH1_vpp\n0.000,2.000000\n0.250,2.010000\n', 'CSV');
}

// --- CSV of a capture and back, with the peaks behind each point
{
  const p = peak(square), csv = framesCsv([p, { ...frame(sine, { volts: p.volts }), ch: 1, lo: undefined, hi: undefined }]), got = framesFromCsv(csv);
  assert.ok(hasBand(csv) && !hasBand(scopeCsv([frame(sine)])), 'told apart from the plain export');
  assert.ok(typeof got !== 'string' && got.length === 2, 'both channels');
  const [a, b] = got as Frame[];
  assert.deepEqual([a.lo, a.hi, a.volts, b.lo], [p.lo, p.hi, p.volts, undefined], 'values, minima and maxima');
  near(pointTime(a, 7), pointTime(p, 7), 1e-10, 'at the same times');
  assert.equal(compare(p, a, 0.001).failed, 0, 'a reference loaded back is the same reference');
  const head = 'time_s,CH1_V,CH1_min,CH1_max\n';
  for (const [text, re] of [[head + '0,1,1,1\n', /fewer than two/], [head + '0,1,1,1\n1,1,1\n', /row 3/], [head + '0,1,1,1\n1,x,1,1\n', /row 3/], [head + '0,1,1,1\n1,,1,1\n', /row 3/], [head + '0,1,1,1\n0,1,1,1\n', /do not rise/], ['time_s,CH3_min\n0,1\n1,1\n', /no CH1_V/]] as const) {
    const r = framesFromCsv(text);
    assert.match(typeof r === 'string' ? r : 'read', re, `refused: ${JSON.stringify(text)}`);
  }
}

// --- storage
{
  const ref = (id: number, f: Frame): LiveRef => ({ id, name: `R${id}`, frame: f, vdiv: 0.5, offsetDiv: -1, shown: id !== 2 });
  const s = { refs: [ref(1, peak(square)), ref(2, frame(sine)), ref(3, frame(sine, { volts: new Float32Array(9000) }))], limits: [{ pick: '0:vpp', mode: 'tol' as const, a: '5', b: '1' }], tolDiv: 0.3 };
  const back = parseSaved(savedJson(s));
  assert.deepEqual([back.refs.map((r) => r.id), back.limits, back.tolDiv, isKept(s.refs[2])], [[1, 2], s.limits, 0.3, false], 'a long record is not stored, the rest is');
  assert.deepEqual([back.refs[0].vdiv, back.refs[0].offsetDiv, back.refs[1].shown], [0.5, -1, false], 'with scale, position and visibility');
  assert.equal(compare(peak(square), back.refs[0].frame, 0.001).failed, 0, 'the trace itself, time axis included');
  for (const raw of [null, '', '{', '{"schema":2}', '[]', 'null']) assert.deepEqual(parseSaved(raw), { refs: [], limits: [], tolDiv: 0.2 }, `nothing usable: ${raw}`);
  const broken = JSON.parse(savedJson(s));
  broken.refs[0].frame.volts[3] = null;
  broken.limits.push({ pick: 1 });
  broken.tolDiv = -1;
  const some = parseSaved(JSON.stringify(broken));
  assert.deepEqual([some.refs.map((r) => r.id), some.limits.length, some.tolDiv], [[2], 1, 0.2], 'a broken part is dropped, the rest stays');
}

// --- the references in the app
{
  const live = useLive.getState;
  assert.equal(loadRefFile('good board.csv', scopeCsv([frame(sine), { ...frame(sine), ch: 1 }])), 'good board.csv loaded', 'the plain export, both channels');
  assert.deepEqual(live().refs.map((r) => [r.name, r.frame.ch]), [['good board CH1', 0], ['good board CH2', 1]], 'one reference a channel');
  assert.equal(live().against, 1, 'the first is compared');
  loadRefFile('c.csv', framesCsv([peak(square)]));
  assert.ok(live().refs[2].frame.lo, 'with its peaks');
  assert.match(loadRefFile('d.csv', scopeCsv([frame(sine), { ...frame(sine), ch: 1 }])), /4 references are the most/, 'four at most');
  assert.match(loadRefFile('e.csv', 'a,b\n1,2\n'), /^e\.csv: /, 'not a scope CSV');
  patchRef(1, { name: 'golden', shown: false });
  assert.deepEqual([live().refs[0].name, live().refs[0].shown], ['golden', false], 'renamed, hidden');
  dropRef(1);
  assert.deepEqual([live().refs.length, live().against], [3, 2], 'removed: the next one is compared');
  assert.match(loadRefFile('f.csv', scopeCsv([frame(sine)])), /loaded/, 'the free place is taken again');
  assert.deepEqual(live().refs.map((r) => r.id).sort(), [1, 2, 3, 4], 'with the free colour: no two references share one');
  dropRef(1);
  assert.match(testBlocker(live())!, /Add a limit/, 'nothing to test');
  useLive.setState({ limits: [{ pick: '0:freq', mode: 'range', a: '', b: '' }] });
  assert.match(testBlocker(live())!, /no readable number/, 'an empty limit');
  useLive.setState({ limits: [], mask: true });
  assert.equal(testBlocker(live()), null, 'a mask alone is a test');
  useLive.setState({ against: null });
  assert.match(testBlocker(live())!, /needs a reference/, 'but not without a reference');
}
passed('check-live');
