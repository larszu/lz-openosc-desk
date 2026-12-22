// Self-check for DMM recording and the logging trigger against a fake meter the test turns.
// Run: `npm run check`.
import { assert, passed } from './assert.mts';
import { sleep } from '../src/link.ts';
import { link, runLoop, stopLoop } from '../src/io/core.ts';
import { setMode } from '../src/io/index.ts'; // also: the store → SCPI subscription
import { dmmPreview, dmmRec, logMatches, setTrig, setTrigSound, startDmmLog, stopDmmLog } from '../src/dmmlog.ts';
import { clearDmmData, dmmLoop } from '../src/io/dmm.ts';
import { hideDataLost, setLostSound } from '../src/io/dmmWatch.ts';
import { Recording, REC_MAX } from '../src/recording.ts';
import { emptyStats } from '../src/stats.ts';
import { NO_TRIG, useDev } from '../src/store.ts';
import { dmmCsv, fakePort, freshDmm, IDN, lastValue, recValues, until, asMeter } from './fake-device.mts';

// A fake meter the test turns: function, ranges and reading. `seq` stands still while `held`. `buzzer`: the
// Wireless Module's (scpi/common.cpp): played, refused -221 (no module, no buzzer, link off), or -113 before 0.23.19.
function fakeMeter() {
  const m = { id: 0, func: 'VOLT', ranges: '3,2.5,25,250', value: '1.5', status: 0, seq: 1000, held: false, hold: 0, buzzer: 'plays' as 'plays' | 'none' | 'old', err: '' };
  const dev = fakePort((c) => {
    if (c === 'SYST:DMM:RES?') return `${m.id},${m.value},${m.status},NAN,0,1,1,${m.hold},0,${m.held ? m.seq : ++m.seq},0`;
    if (c.startsWith('SYST:WIRE:BUZZ ')) { m.err = { plays: '', none: '-221,"Settings conflict"', old: '-113,"Undefined header"' }[m.buzzer]; return null; }
    if (c === 'SYST:ERR?') { const e = m.err || '0,"No error"'; m.err = ''; return e; }
    const cfg: Record<string, string> = {
      'FUNC?': `"${m.func}"`, 'SYST:DMM:RANG:LIST?': m.ranges, 'AUTO?': '1', 'SYST:DMM:HOLD?': '0', 'SYST:DMM:REL?': '0',
      'SYST:DMM:HOLD:MODE?': 'MAN', 'SYST:DMM:TEMP:CJUN?': 'NAN', 'SYST:DMM:TEMP:UNIT?': 'C', '*IDN?': IDN, 'SYST:REM?': '0',
    };
    return cfg[c] ?? (c.includes('?') ? 'NAN' : null);
  });
  const VDC = { id: 0, func: 'VOLT', ranges: '3,2.5,25,250', value: '1.5', status: 0 };
  const RES = { id: 2, func: 'RES', ranges: '2,250,2500', value: '100', status: 0 };
  // At least one reading of this value has been through the loop.
  const feed = async (value: string, status = 0) => {
    Object.assign(m, { value, status });
    const to = m.seq + 2;
    await until(() => (useDev.getState().reading?.seq ?? 0) >= to, `reading ${value}`);
  };
  return { m, dev, VDC, RES, feed };
}
// The meter loop runs on V DC, on firmware with the buzzer.
async function onVolts({ m, dev, VDC, feed }: ReturnType<typeof fakeMeter>, value: string) {
  useDev.setState({ reading: null, ...asMeter({ model: 'ZT703S', serial: 'T', fw: '0.23.31' }) });
  await link.open(dev.port);
  await freshDmm();
  runLoop('dmm', dmmLoop);
  Object.assign(m, VDC);
  await feed(value);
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
}

// --- readings that stop (#152): told once while logging or armed, after 10 s and five polls, gone with the next
// reading; a lost link says why the log ended; a user's Disconnect, HOLD and an idle panel say nothing
{
  const fake = fakeMeter(), { m, dev, feed } = fake;
  const realNow = performance.now.bind(performance);
  let ahead = 0;
  performance.now = () => realNow() + ahead;
  const polls = async (n: number) => { const sent = () => dev.written.filter((c) => c === 'SYST:DMM:RES?').length, to = sent() + n; await until(() => sent() >= to, 'polls go on'); };
  const lost = () => dmmState().dataLost?.why ?? null;
  const beeps = () => dev.written.filter((c) => c.startsWith('SYST:WIRE:BUZZ')).length;
  await onVolts(fake, '1.5');

  m.held = true;
  ahead += 11_000;
  await polls(8);
  assert.equal(lost(), null, 'nothing is logged: a silent meter is no loss');
  m.held = false;
  await feed('1.5');

  setLostSound(true);
  startDmmLog();
  await feed('1.5');
  m.held = true;
  await polls(8);
  assert.equal(lost(), null, 'a few polls without news are within the 10 s');
  const before = Date.now();
  ahead += 11_000;
  await until(() => lost() === 'silent', 'the silence is told');
  assert.ok(dmmState().dataLost!.at < before - 9_000 && dmmState().logging, 'since the last reading, and logging goes on');
  await until(() => beeps() === 1, 'one Low tone');
  assert.deepEqual([Number.isNaN(lastValue()), dmmRec.last === dmmRec.t(dmmRec.length - 2)], [true, true], 'the line breaks at the last reading');
  hideDataLost();
  await polls(8);
  assert.deepEqual([lost(), beeps()], [null, 1], 'hidden: the same silence is not told twice');
  m.held = false;
  await feed('1.6');
  m.held = true;
  ahead += 11_000;
  await until(() => lost() === 'silent', 'the next silence is told again');
  m.held = false;
  await until(() => lost() === null, 'and gone with the next reading');
  Object.assign(m, { hold: 1, held: true });
  await until(() => dmmState().dmm.hold, 'HOLD on the meter');
  ahead += 11_000;
  await polls(8);
  assert.equal(lost(), null, 'a held reading stands still on purpose');
  Object.assign(m, { hold: 0, held: false });
  await until(() => !dmmState().dmm.hold, 'HOLD off');

  useDev.setState({ link: 'connected' });
  setLostSound(false);
  useDev.setState({ link: 'reconnecting' });
  assert.deepEqual([lost(), dmmState().logging], [null, false], 'a profile switch on the meter\'s keys: the link is still open, nothing was interrupted');
  useDev.setState({ link: 'connected' });
  startDmmLog();
  await stopLoop();
  await link.close();
  useDev.setState({ link: 'reconnecting' });
  assert.deepEqual([lost(), dmmState().logging], ['link', false], 'a lost link ends the log and says so');
  useDev.setState({ link: 'connected' });
  assert.equal(lost(), 'link', 'still said once the meter is back');
  startDmmLog();
  assert.equal(lost(), null, 'until logging starts again');
  useDev.setState({ link: 'disconnected' });
  assert.deepEqual([lost(), dmmState().logging], [null, false], 'Disconnect is the user\'s own: nothing to say');
  useDev.setState({ link: 'connected' });
  useDev.setState({ link: 'reconnecting' });
  assert.equal(lost(), null, 'a link lost while nothing is logged is the connection\'s matter');
  useDev.setState({ link: 'disconnected' });

  performance.now = realNow;
  await freshDmm();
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
}

// --- the logging trigger: a start condition arms, a stop condition ends any run, Repeat re-arms only
// after a reading outside the start condition, and everything that stops logging also disarms
{
  const { m, dev, VDC, RES, feed } = fakeMeter();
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
  assert.ok(dmmPreview.valid >= 2 && dmmPreview.length > dmmPreview.valid, 'armed: the readings and the OL gap go to the preview');
  await feed('1.2');
  assert.deepEqual([...state(), dmmRec.v(0)], [false, true, 1.2], 'the crossing starts logging as its first reading');
  assert.equal(dmmPreview.length, 0, 'the start ends the preview: its reading is recorded, not previewed');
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
  assert.deepEqual([dmmPreview.t(0) > dmmRec.t(dmmRec.length - 2), dmmPreview.v(dmmPreview.length - 1)], [true, 2.8], 'after a Repeat stop the preview follows the last lap');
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
  await feed('4.6');
  assert.deepEqual([dmmPreview.valid > 0, dmmRec.length, dmmState().dstats.n], [true, 0, 0], 'a long wait is previewed, never recorded');
  stopDmmLog();
  assert.equal(dmmPreview.length, 0, 'Disarm ends the preview');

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
}

// --- sessions and laps: Arm/Start to Stop/Disarm is one session, a Repeat stop ends only the lap, the CSV numbers
// both; the trigger's Sound beeps on the meter only for trigger events, quietly when it has no buzzer
{
  const fake = fakeMeter(), { m, dev, VDC, feed } = fake;
  const buzzes = () => dev.written.filter((c) => c.startsWith('SYST:WIRE:BUZZ'));
  const csvTail = () => [...new Set(dmmCsv().trim().split('\n').slice(1).map((r) => r.split(',').slice(-2).join(',')))];
  await onVolts(fake, '0.2');

  setTrig({ start: { above: true, v: 1 }, stop: { above: false, v: 0.5 }, repeat: true });
  setTrigSound(true);
  const pressed = Date.now() / 1000;
  startDmmLog();
  assert.deepEqual([dmmRec.sessions.length, dmmRec.sessionLaps(), buzzes().length], [1, 0, 0], 'Arm opens a session with no lap and no beep');
  for (const v of ['1.2', '0.4', '0.2', '1.5', '0.3']) await feed(v);
  assert.deepEqual([dmmState().armed, dmmRec.sessions.length, dmmRec.sessionLaps()], [true, 1, 2], 'Repeat: two laps in one session, still armed');
  assert.deepEqual(buzzes(), ['SYST:WIRE:BUZZ 1760,120', 'SYST:WIRE:BUZZ 330,120,0,80,330,120', 'SYST:WIRE:BUZZ 1760,120', 'SYST:WIRE:BUZZ 330,120,0,80,330,120'],
    'High on each trigger start, Low on each trigger stop');
  const t0 = dmmRec.sessions[0].t0;
  assert.ok(t0 >= pressed - 0.05 && t0 <= pressed + 1, 'the session starts at the press, not at the first reading');
  assert.equal(dmmRec.elapsed(t0 + 3600), 3600, 'armed between laps: Elapsed runs on');
  const lap1 = dmmRec.t(1) - dmmRec.t(0); // 1.2 then 0.4 (repeated readings fold into the same lap)
  assert.ok(dmmRec.longestLap(null) >= lap1 && dmmRec.longestLap(null) > 0, 'the longest lap is measured');
  stopDmmLog();
  const ended = dmmRec.elapsed(t0 + 10_000);
  assert.ok(ended !== null && ended < 60 && dmmRec.elapsed(t0 + 20_000) === ended, 'Disarm ends the session: Elapsed stops');
  assert.deepEqual(csvTail(), ['1,1', '1,2'], 'CSV: session 1, laps 1 and 2');

  startDmmLog();
  stopDmmLog();
  assert.deepEqual([dmmRec.sessions.length, buzzes().length], [2, 4], 'an Arm and Disarm without a lap is a session of its own, silent');
  setTrig({ start: null, stop: null });
  await feed('0.7');
  const manual = buzzes().length;
  startDmmLog();
  await feed('0.8');
  stopDmmLog();
  assert.deepEqual([dmmRec.sessions.length, buzzes().length], [2, manual], 'Continue drops the empty session; a manual start and stop never beep');
  assert.deepEqual(csvTail(), ['1,1', '1,2', '2,1'], 'CSV: the continued session is session 2, no number skipped');

  startDmmLog();
  await feed('NAN', 6);
  stopDmmLog();
  assert.deepEqual([dmmRec.lapN, csvTail().length], [3, 3], 'a lap of only OL is not counted');

  await feed('0.8');
  startDmmLog();
  await feed('0.9');
  const t1 = dmmRec.sessions.at(-1)!.t0;
  await clearDmmData();
  await feed('0.9');
  assert.deepEqual([dmmRec.sessions.length, dmmRec.sessionLaps(), dmmRec.sessions[0].t0 > t1], [1, 1, true], 'Clear while logging starts the session again');
  stopDmmLog();

  // No buzzer on the meter, then older firmware: the browser alone, no error, no toast.
  await freshDmm();
  setTrig({ start: { above: true, v: 1 } });
  const errors = dmmState().errors;
  m.buzzer = 'none';
  startDmmLog();
  await feed('1.2');
  await until(() => buzzes().length > manual, 'the beep is sent');
  await sleep(100);
  assert.deepEqual([dmmState().errors, dmmState().error], [errors, null], '-221 is ignored: no error, no toast');
  stopDmmLog();
  useDev.setState({ ...asMeter({ model: 'ZT703S', serial: 'T', fw: '0.23.18' }) });
  const sent = buzzes().length;
  await feed('0.2');
  startDmmLog();
  await feed('1.3');
  assert.deepEqual([dmmState().logging, buzzes().length], [true, sent], 'before 0.23.19 nothing is sent');

  setTrigSound(false);
  await stopLoop();
  await link.close();
  await freshDmm();
  useDev.setState({ trig: NO_TRIG });
}

// --- a restore: saved laps and sessions come back with the last session closed; a copy saved without them is one
// session of one lap. Many laps stay cheap: nothing a readout or a reading does scans them all.
{
  const copy = (r: Recording) => Array.from({ length: r.chunks.length }, (_, k) => r.chunk(k));
  const r = new Recording();
  r.beginSession(100);
  r.startLap();
  r.push(101, 1); r.push(105, 2); r.gap(106);
  r.startLap();
  r.push(110, 3); r.push(112, 4);
  const back = new Recording();
  back.load(copy(r));
  back.restoreLaps(r.laps.slice(0, r.lapN), r.sessions);
  assert.deepEqual([back.sessions.length, back.sessionLaps(), back.elapsed(1e9), back.longestLap(1e9)], [1, 2, 12, 4], 'restored: 2 laps, closed at the last reading, longest kept');
  back.beginSession(200);
  assert.equal(back.sessions.length, 2, 'and Continue adds session 2');

  // Continue, then only OL until the crash: the saved copy ends with a session that has no lap yet.
  const empty = new Recording();
  empty.load(copy(r));
  empty.restoreLaps(r.laps.slice(0, r.lapN), [...r.sessions, { t0: 300, lap: r.lapN, end: NaN }]);
  assert.deepEqual([empty.sessions.length, empty.sessionLaps(), empty.elapsed(1e9)], [1, 2, 12], 'a trailing session without a lap is dropped on restore');

  const old = new Recording();
  old.load(copy(r));
  old.restoreLaps(undefined, undefined);
  assert.deepEqual([old.sessions.length, old.sessionLaps(), old.elapsed(1e9)], [1, 1, 11], 'a copy without laps: one session of one lap, first to last reading');
  assert.ok(old.csvParts('DC Voltage', 'V').join('').trim().split('\n').slice(1).every((row) => row.endsWith(',1,1')), 'its CSV rows carry 1,1');

  const many = new Recording(), laps = REC_MAX / 2;
  let t = Date.now();
  many.beginSession(0);
  for (let i = 0; i < laps; i++) { many.startLap(); many.push(i, 1); many.push(i + 0.5, NaN); }
  const fill = Date.now() - t;
  t = Date.now();
  for (let i = 0; i < 10_000; i++) many.longestLap(null) + many.sessionLaps() + (many.elapsed(0) ?? 0);
  const reads = Date.now() - t;
  assert.deepEqual([many.lapN, many.sessionLaps()], [laps, laps], `${laps} laps counted`);
  assert.ok(fill < 5000 && reads < 200, `${laps} laps: filled in ${fill} ms, 10 000 readouts in ${reads} ms`);
}

passed('check-dmm-log');
