// Self-check for DMM recording and the logging trigger against a fake meter the test turns.
// Run: `npm run check`.
import assert from 'node:assert/strict';
import { sleep } from '../src/link.ts';
import { link, runLoop, stopLoop } from '../src/io/core.ts';
import { setMode } from '../src/io/index.ts'; // also: the store → SCPI subscription
import { dmmRec, logMatches, setTrig, startDmmLog, stopDmmLog } from '../src/dmmlog.ts';
import { clearDmmData, dmmLoop } from '../src/io/dmm.ts';
import { REC_MAX } from '../src/recording.ts';
import { emptyStats } from '../src/dsp.ts';
import { NO_TRIG, useDev } from '../src/store.ts';
import { check, dmmCsv, fakePort, freshDmm, IDN, lastValue, passed, recValues, until } from './fake-device.mts';

// A fake meter the test turns: function, ranges and reading. `seq` stands still while `held`.
function fakeMeter() {
  const m = { id: 0, func: 'VOLT', ranges: '3,2.5,25,250', value: '1.5', status: 0, seq: 1000, held: false };
  const dev = fakePort((c) => {
    if (c === 'SYST:DMM:RES?') return `${m.id},${m.value},${m.status},NAN,0,1,1,0,0,${m.held ? m.seq : ++m.seq},0`;
    const cfg: Record<string, string> = {
      'FUNC?': `"${m.func}"`, 'SYST:DMM:RANG:LIST?': m.ranges, 'AUTO?': '1', 'SYST:DMM:HOLD?': '0', 'SYST:DMM:REL?': '0',
      'SYST:DMM:HOLD:MODE?': 'MAN', 'SYST:DMM:TEMP:CJUN?': 'NAN', 'SYST:DMM:TEMP:UNIT?': 'C', 'SYST:ERR?': '0,"No error"', '*IDN?': IDN, 'SYST:REM?': '0',
    };
    return cfg[c] ?? (c.includes('?') ? 'NAN' : null);
  });
  const VDC = { id: 0, func: 'VOLT', ranges: '3,2.5,25,250', value: '1.5', status: 0 };
  const RES = { id: 2, func: 'RES', ranges: '2,250,2500', value: '100', status: 0 };
  return { m, dev, VDC, RES };
}
const dmmState = () => useDev.getState();
const nulls = () => recValues().filter(Number.isNaN).length;

// --- recording: only while logging; stop pauses; a function change stops it; Clear is the only reset
{
  const { m, dev, VDC, RES } = fakeMeter();
  // Three more readings have been through the loop.
  const polled = async () => { const to = m.seq + 3; await until(() => (dmmState().reading?.seq ?? 0) >= to, 'readings keep coming'); };
  const recorded = () => [dmmState().dstats.n, dmmRec.valid, dmmRec.length];
  const rows = () => dmmCsv().trim().split('\n').slice(1);
  useDev.setState({ reading: null });
  await link.open(dev.port);
  await freshDmm();
  runLoop('dmm', dmmLoop);
  await polled();
  assert.deepEqual(recorded(), [0, 0, 0], 'nothing is recorded before logging starts');
  assert.equal(dmmState().reading?.v, 1.5, 'the readout is live without logging');

  startDmmLog();
  await until(() => dmmState().dstats.n >= 3, 'logging records');
  assert.deepEqual([dmmRec.valid, rows().length], [dmmState().dstats.n, dmmState().dstats.n], 'statistics, recording and CSV hold the same readings');
  assert.deepEqual(dmmState().recorded, { func: 'VDC', fahrenheit: false, rangeMax: 2.5 }, 'what the data is');

  Object.assign(m, { value: 'NAN', status: 6 });
  await until(() => dmmState().reading?.over === true, 'OL');
  let n = dmmState().dstats.n;
  await polled();
  assert.deepEqual([dmmState().dstats.n, dmmRec.valid, Number.isNaN(lastValue())], [n, n, true], 'OL breaks the line and is not counted');
  Object.assign(m, VDC);
  await until(() => lastValue() === 1.5, 'recording again after OL');
  assert.equal(rows().length, dmmState().dstats.n, 'one CSV row per counted reading, none for the break');

  stopDmmLog();
  const [rows0, , points] = recorded();
  assert.deepEqual([dmmState().logging, Number.isNaN(lastValue())], [false, true], 'stop breaks the line');
  await polled();
  assert.deepEqual([dmmState().dstats.n, dmmRec.length], [rows0, points], 'stopped: nothing is added');
  startDmmLog();
  await until(() => dmmState().dstats.n > rows0, 'starting again adds to the data');
  assert.ok(Number.isNaN(dmmRec.v(points - 1)), 'the break stays between the two runs');

  m.id = 13; // dmm::Function::Unknown
  await polled();
  n = dmmState().dstats.n;
  await polled();
  assert.deepEqual([dmmState().logging, dmmState().dstats.n], [true, n], 'an unknown function is neither recorded nor a change');
  m.id = 0;
  await until(() => dmmState().dstats.n > n, 'recording goes on');

  Object.assign(m, RES);
  await until(() => !dmmState().logging, 'a function change stops logging');
  await until(() => dmmState().dmm.func === 'RES', 'the panel follows');
  n = dmmState().dstats.n;
  await polled();
  assert.equal(dmmState().dstats.n, n);
  assert.ok(rows().every((r) => r.includes(',DC Voltage,')) && !recValues().includes(100), 'no reading of the new function in the data');
  assert.equal(logMatches(dmmState().recorded, dmmState().dmm.func, false), false, 'resistance does not match volt data');
  Object.assign(m, VDC);
  await until(() => dmmState().dmm.func === 'VDC', 'switched back');
  assert.equal(logMatches(dmmState().recorded, 'VDC', false), true);

  startDmmLog();
  await until(() => dmmState().dstats.n > n, 'resumed on the same function');
  Object.assign(m, { id: 8, ranges: '2,0.025,0.25', value: '0.0012' }); // FUNC? still says VOLT
  await until(() => !dmmState().logging && dmmState().dmm.func === 'MVDC', 'V → mV on the meter keys stops logging and is followed');
  assert.ok(!recValues().includes(0.0012));

  await clearDmmData();
  assert.deepEqual([...recorded(), dmmState().recorded, rows().filter(Boolean).length], [0, 0, 0, null, 0], 'Clear data empties everything');
  assert.equal(dmmState().logging, false);
  assert.ok(dev.written.includes('SYST:DMM:STAT:RES'), 'and resets the meter statistics');

  Object.assign(m, VDC);
  await until(() => dmmState().dmm.func === 'VDC', 'back on V');
  startDmmLog();
  await until(() => dmmState().dstats.n >= 3, 'logging');
  n = dmmState().dstats.n;
  const cleared = clearDmmData();
  assert.equal(dmmState().dstats.n, 0);
  await cleared;
  await until(() => dmmState().dstats.n >= 1, 'Clear while logging keeps logging');
  assert.deepEqual([dmmState().logging, dmmRec.valid], [true, dmmState().dstats.n]);

  await freshDmm();
  Object.assign(m, RES, { value: 'NAN', status: 6 });
  await until(() => dmmState().dmm.func === 'RES' && dmmState().reading?.over === true, 'open probes');
  startDmmLog();
  await polled();
  Object.assign(m, { id: 5, func: 'CAP', ranges: '1,0.000001' });
  await until(() => !dmmState().logging, 'a change stops logging with nothing recorded yet');
  startDmmLog();
  await polled();
  assert.deepEqual([dmmState().logging, dmmState().dstats.n], [true, 0], 'with no data, any function can be logged');

  // The meter goes away: a profile switch or a lost link.
  for (const gone of ['switching', 'disconnected'] as const) {
    await freshDmm();
    Object.assign(m, VDC);
    await until(() => dmmState().dmm.func === 'VDC' && dmmState().reading?.v === 1.5, 'back on V');
    useDev.setState({ link: 'connected' });
    startDmmLog();
    await until(() => dmmState().dstats.n >= 1, 'logging');
    useDev.setState({ link: gone });
    assert.deepEqual([dmmState().logging, dmmState().dstats.n > 0, Number.isNaN(lastValue())], [false, true, true], `link ${gone}: logging stops, data kept`);
  }

  await stopLoop();
  await link.close();
  check(23);
}

// --- the generator view keeps the meter profile: logging goes on there, each reading once, no break
{
  const { m, dev } = fakeMeter();
  const sent = () => dev.written.filter((c) => c === 'SYST:DMM:RES?').length;
  await link.open(dev.port);
  await freshDmm();
  useDev.setState({ link: 'connected', profile: 'XDM1041', mode: 'dmm', reading: null });
  await setMode('dmm');
  startDmmLog();
  await until(() => dmmState().dstats.n >= 2, 'logging in the multimeter view');
  m.held = true; // no new reading across the view change
  await sleep(300);
  const n = dmmState().dstats.n, breaks = nulls();
  await setMode('gen');
  await sleep(400);
  assert.equal(dmmState().dstats.n, n, 'a view change records no reading twice');
  m.held = false;
  await until(() => dmmState().dstats.n > n + 2, 'the generator view keeps recording');
  await setMode('dmm');
  await until(() => dmmState().dstats.n > n + 4, 'and back');
  assert.deepEqual([dmmState().logging, nulls()], [true, breaks], 'no break from switching views');
  stopDmmLog();
  await setMode('gen');
  const polls = sent();
  await sleep(400);
  assert.equal(sent(), polls, 'no meter polling in the generator view without logging');
  await setMode('dmm');
  setTrig({ start: { above: true, v: 5 } });
  startDmmLog();
  await setMode('gen');
  const armedPolls = sent();
  await until(() => sent() > armedPolls, 'an armed trigger keeps polling the meter in the generator view');
  m.value = '6';
  await until(() => dmmState().logging, 'and starts logging there');
  stopDmmLog();
  useDev.setState({ trig: NO_TRIG });
  await stopLoop();
  await link.close();
  useDev.setState({ link: 'disconnected', mode: 'scope', profile: 'DS1052' });
  await freshDmm();
  check(3);
}

// --- the reading limit: logging stops at REC_MAX with the data kept, and starts again only after Clear
{
  const { dev } = fakeMeter();
  await link.open(dev.port);
  await freshDmm();
  for (let i = 0; i < REC_MAX - 2; i++) dmmRec.push(i / 3, 1.5);
  useDev.setState({ dstats: { ...emptyStats(), n: dmmRec.valid }, recorded: { func: 'VDC', fahrenheit: false, rangeMax: 2.5 }, reading: null });
  runLoop('dmm', dmmLoop);
  startDmmLog();
  await until(() => !dmmState().logging, 'logging stops at the limit');
  assert.deepEqual([dmmState().dstats.n, dmmRec.valid], [REC_MAX, REC_MAX], 'exactly the limit is recorded');
  startDmmLog();
  assert.equal(dmmState().logging, false, 'Start is refused at the limit');
  await clearDmmData();
  startDmmLog();
  assert.equal(dmmState().logging, true, 'after Clear data logging starts');
  await stopLoop();
  await link.close();
  await freshDmm();
  check(4);
}

// --- a saved recording on offer is never overwritten: Start is refused until Restore or Discard.
// Under Node there is no IndexedDB, so saving reports itself unavailable and nothing else changes.
{
  await freshDmm();
  assert.deepEqual(dmmState().saveState, { kind: 'off', why: 'unavailable' }, 'no storage under Node');
  useDev.setState({ savedOffer: { func: 'VDC', fahrenheit: false, valid: 10, last: 1, known: true } });
  startDmmLog();
  assert.equal(dmmState().logging, false, 'Start is refused while a saved recording is offered');
  useDev.setState({ savedOffer: null });
  startDmmLog();
  assert.equal(dmmState().logging, true, 'and works once it is gone');
  await freshDmm();
  check(3);
}

// --- the logging trigger: a start condition arms, a stop condition ends any run, Repeat re-arms only
// after a reading outside the start condition, and everything that stops logging also disarms
{
  const { m, dev, VDC, RES } = fakeMeter();
  // At least one reading of this value has been through the loop.
  const feed = async (value: string, status = 0) => {
    Object.assign(m, { value, status });
    const to = m.seq + 2;
    await until(() => (dmmState().reading?.seq ?? 0) >= to, `reading ${value}`);
  };
  // The recording with repeated values folded: one entry per value per run, NaN between runs.
  const runs = () => recValues().filter((v, i, a) => i === 0 || !Object.is(v, a[i - 1]));
  const idle = async () => { stopDmmLog(); useDev.setState({ trig: NO_TRIG }); await clearDmmData(); };
  const state = () => [dmmState().armed, dmmState().logging];
  useDev.setState({ reading: null });
  await link.open(dev.port);
  await freshDmm();
  runLoop('dmm', dmmLoop);
  await feed('0.2');

  // The reset writes NO_TRIG, the very object already there: only counting writes sees it.
  const setState = useDev.setState;
  let trigWrites = 0;
  useDev.setState = (...a: Parameters<typeof setState>) => { if (typeof a[0] === 'object' && 'trig' in a[0]) trigWrites++; return setState(...a); };
  await feed('0.3');
  useDev.setState = setState;
  assert.deepEqual([trigWrites, dmmState().armed], [0, false], 'no condition: readings never write the trigger');

  setTrig({ start: { above: true, v: 1 } });
  startDmmLog();
  assert.deepEqual(state(), [true, false], 'a start condition arms instead of logging');
  setTrig({ start: { above: true, v: 5 } });
  assert.equal(dmmState().trig.start?.v, 1, 'the start condition is locked while armed');
  await feed('0.2');
  await feed('NAN', 6);
  assert.deepEqual([...state(), dmmRec.length], [true, false, 0], 'a reading below the value and OL start nothing');
  await feed('1.2');
  assert.deepEqual([...state(), dmmRec.v(0)], [false, true, 1.2], 'the crossing starts logging as its first reading');
  setTrig({ start: null });
  assert.ok(dmmState().trig.start, 'the start condition is locked while logging');
  stopDmmLog();
  assert.deepEqual(state(), [false, false], 'a manual stop disarms');
  startDmmLog();
  stopDmmLog();
  const n = dmmRec.length;
  await feed('1.3');
  assert.deepEqual([...state(), dmmRec.length], [false, false, n], 'Disarm: a reading past the value starts nothing');
  startDmmLog();
  await feed('1.3');
  assert.deepEqual(state(), [false, true], 'a value already past when arming starts logging');

  await idle();
  await feed('1.5');
  setTrig({ stop: { above: false, v: 1 } });
  startDmmLog();
  assert.deepEqual(state(), [false, true], 'with only a stop condition Start logs at once');
  await feed('1.5');
  setTrig({ stop: { above: false, v: 1.2 } });
  await feed('1.1');
  assert.deepEqual([...state(), runs()], [false, false, [1.5, 1.1, NaN]], 'a cut-off moved during the run stops it, its reading recorded');

  await idle();
  await feed('0.2');
  setTrig({ start: { above: true, v: 1 }, stop: { above: false, v: 0.5 }, repeat: true });
  startDmmLog();
  for (const v of ['1.2', '0.4', '0.2', '1.5']) await feed(v);
  assert.deepEqual([dmmState().logging, runs()], [true, [1.2, 0.4, NaN, 1.5]], 'Repeat: two runs, a gap between them');

  await idle();
  await feed('3.5');
  setTrig({ start: { above: false, v: 4.1 }, stop: { above: false, v: 3 }, repeat: true });
  startDmmLog();
  await feed('3.5');
  await feed('2.9');
  await feed('2.8');
  assert.deepEqual(state(), [true, false], 'Repeat re-arms but waits: still past the start value');
  await feed('4.2');
  await feed('4.0');
  assert.deepEqual([dmmState().logging, runs()], [true, [3.5, 2.9, NaN, 4.0]], 'the next run starts after a reading outside');

  stopDmmLog();
  setTrig({ repeat: false });
  startDmmLog();
  await feed('3.5');
  await feed('2.9');
  assert.deepEqual(state(), [false, false], 'one-shot: an automatic stop leaves the trigger idle');
  const one = dmmRec.length;
  await feed('3.5');
  assert.equal(dmmRec.length, one, 'and a reading meeting the start condition starts nothing');

  await feed('4.5');
  startDmmLog();
  await clearDmmData();
  assert.deepEqual([...state(), dmmRec.length], [true, false, 0], 'Clear data keeps the trigger armed');

  useDev.setState({ savedOffer: { func: 'VDC', fahrenheit: false, valid: 10, last: 1, known: true } });
  stopDmmLog();
  startDmmLog();
  assert.equal(dmmState().armed, false, 'arming is refused while a saved recording is offered');
  useDev.setState({ savedOffer: null, dstats: { ...emptyStats(), n: REC_MAX } });
  startDmmLog();
  assert.equal(dmmState().armed, false, 'and at the limit');
  useDev.setState({ dstats: { ...emptyStats(), n: REC_MAX - 1 }, recorded: { func: 'VDC', fahrenheit: false, rangeMax: 25 } });
  setTrig({ repeat: true });
  startDmmLog();
  await feed('3.5');
  assert.deepEqual(state(), [false, false], 'the limit reached in a triggered run disarms, Repeat or not');

  await idle();
  setTrig({ start: { above: true, v: 1 } });
  startDmmLog();
  useDev.setState({ link: 'connected' });
  useDev.setState({ link: 'disconnected' });
  assert.equal(dmmState().armed, false, 'a lost connection disarms');

  startDmmLog();
  Object.assign(m, RES);
  await until(() => !dmmState().armed, 'a reading of another function disarms');
  assert.deepEqual(dmmState().trig, NO_TRIG, 'and clears the conditions');
  Object.assign(m, VDC);
  await until(() => dmmState().dmm.func === 'VDC', 'back on V DC');

  await stopLoop();
  await link.close();
  await idle();
  check(21);
}

passed('check-dmm-log');
