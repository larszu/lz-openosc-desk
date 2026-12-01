// Self-check for the DMM loop against a fake meter: timeouts, readings, units, charge, thermocouples.
// Run: `npm run check`.
import assert from 'node:assert/strict';
import { sleep } from '../src/link.ts';
import { link, remote, runLoop, stopLoop } from '../src/io/core.ts';
import '../src/io/index.ts'; // the store → SCPI subscription, as in the app
import { dmmRec, liveReading, logMatches, setDmmFunc, setThermocouple, startDmmLog } from '../src/dmmlog.ts';
import { dmmLoop, flushDmm } from '../src/io/dmm.ts';
import { useDev } from '../src/store.ts';
import { check, distinct, dmmCsv, dmmPrefix, fakePort, freshDmm, IDN, passed, recValues, until } from './fake-device.mts';

const DMM_0_21_19 = [
  '*CLS', 'AUTO', 'AUTO?', 'FUNC2', 'FUNC?', 'RANGe', 'SYST:DMM:HOLD:MODE?', 'SYST:DMM:HOLD?', 'SYST:DMM:RANG:LIST?',
  'SYST:DMM:REL?', 'SYST:DMM:RES?', 'SYST:DMM:TEMP:CJUN?', 'SYST:DMM:TEMP:UNIT?', 'SYST:ERR?', 'SYST:REM?',
];

// --- the DMM loop keeps polling after a query times out (it used to die silently), and turns
// on the secondary reading: the firmware reports it only after FUNC2 FREQ (session flag, off at boot)
{
  let seq = 0, func2 = false;
  const res = () => `1,1.234,0,${func2 ? '50.02' : 'NAN'},${func2 ? 4 : 0},1,1,0,0,${++seq},0`;
  const cfg: Record<string, string> = {
    'FUNC?': '"VOLT AC"', 'SYST:DMM:RANG:LIST?': '3,2.5,25,250', 'AUTO?': '1', 'SYST:DMM:HOLD?': '0',
    'SYST:DMM:REL?': '0', 'SYST:DMM:HOLD:MODE?': 'MAN', '*IDN?': IDN, 'SYST:ERR?': '0,"No error"',
    'SYST:DMM:TEMP:CJUN?': '22.5', 'SYST:DMM:TEMP:UNIT?': 'C', 'SYST:REM?': '0',
  };
  const dev = fakePort((c) => {
    if (c === 'FUNC2 FREQ') func2 = true;
    return c === 'SYST:DMM:RES?' ? (seq === 2 ? { after: 3500, reply: res() } : res()) : cfg[c] ?? null;
  });
  startDmmLog();
  await link.open(dev.port);
  runLoop('dmm', dmmLoop);
  for (const end = performance.now() + 9000; (useDev.getState().reading?.seq ?? 0) < 6 && performance.now() < end;) await sleep(100);
  await stopLoop();
  await link.close();
  assert.ok((useDev.getState().reading?.seq ?? 0) >= 6, `loop stopped at seq ${useDev.getState().reading?.seq}`);
  assert.equal(useDev.getState().reading?.sec, 50.02, 'secondary (AC frequency) reaches the reading');
  assert.equal(useDev.getState().dmm.cj, 22.5, 'stored manual junction is read back');
  check(3);

  const csv = dmmCsv().trim().split('\n');
  assert.equal(csv[0], 'time,function,value,unit');
  assert.match(csv[1], /^\d{4}-\d\d-\d\dT[\d:.]+Z,AC Voltage,1\.234,V$/);
  check();
}

// --- Type K hint: set only by a refused CONF:TEMP (no cold junction), cleared by a function change
{
  let func = '"VOLT"', err = '0,"No error"', refusal = '-221,"Settings conflict"';
  const dev = fakePort((c) => {
    if (c === 'CONF:TEMP') err = refusal;
    if (c === '*CLS') err = '0,"No error"';
    const cfg: Record<string, string> = {
      'FUNC?': func, 'SYST:DMM:RANG:LIST?': '3,2.5,25,250', 'AUTO?': '1', 'SYST:DMM:HOLD?': '0', 'SYST:DMM:REL?': '0',
      'SYST:DMM:HOLD:MODE?': 'MAN', 'SYST:DMM:TEMP:CJUN?': 'NAN', 'SYST:DMM:TEMP:UNIT?': 'C', 'SYST:ERR?': err, '*IDN?': IDN, 'SYST:REM?': '0',
    };
    return cfg[c] ?? null;
  });
  await link.open(dev.port);
  const v = { ...useDev.getState().dmm, func: 'VDC' as const, cj: null };
  await flushDmm({ ...v, cj: 21 }, { ...v, func: 'TEMP', cj: 21 });
  assert.equal(useDev.getState().junctionNeeded, false, 'with a manual junction stored, -221 is not about the junction');
  dmmRec.push(1, 1.5);
  dmmRec.push(2, 1.6);
  refusal = '-200,"Execution error"';
  await flushDmm(v, { ...v, func: 'TEMP' });
  assert.equal(useDev.getState().junctionNeeded, false, 'only -221 means no junction, not any failed CONF:TEMP');
  refusal = '-221,"Settings conflict"';
  const kept = dmmRec.length;
  useDev.setState({ logging: true });
  await flushDmm(v, { ...v, func: 'TEMP' });
  assert.equal(useDev.getState().junctionNeeded, true, 'refused CONF:TEMP asks for a junction');
  assert.equal(dmmRec.length, kept, 'a refused CONF keeps the current trend');
  assert.equal(useDev.getState().logging, true, 'and keeps logging');
  func = '"RES"'; // the user turns the meter's own keys
  await flushDmm(v, { ...v, func: 'RES' });
  assert.equal(useDev.getState().junctionNeeded, false, 'any other function change clears it');
  await link.close();
  await freshDmm();
  check(6);
}

// --- an overload reading: SYST:DMM:RES? sends NAN with status 6 (not MEAS?'s 1E+9) --------
{
  let seq = 100;
  const cfg: Record<string, string> = {
    'FUNC?': '"RES"', 'SYST:DMM:RANG:LIST?': '2,250,2500', 'AUTO?': '1', 'SYST:DMM:HOLD?': '0', 'SYST:DMM:REL?': '0',
    'SYST:DMM:HOLD:MODE?': 'MAN', 'SYST:DMM:TEMP:CJUN?': 'NAN', 'SYST:DMM:TEMP:UNIT?': 'C', 'SYST:ERR?': '0,"No error"', '*IDN?': IDN, 'SYST:REM?': '0',
  };
  const dev = fakePort((c) => (c === 'SYST:DMM:RES?' ? `2,NAN,6,NAN,0,2,1,0,0,${++seq},0` : cfg[c] ?? null));
  useDev.setState({ reading: null });
  await link.open(dev.port);
  runLoop('dmm', dmmLoop);
  for (const end = performance.now() + 3000; !useDev.getState().reading && performance.now() < end;) await sleep(50);
  await stopLoop();
  await link.close();
  const r = useDev.getState().reading;
  assert.deepEqual([r?.over, r?.blank, r?.v], [true, false, null], 'overload shows OL, not ----');
  check();
}

// --- a hidden tab: READ? (answered at the meter's next reading) paces the loop, not the 100 ms timer,
// which a hidden tab runs about once a second; never while visible (an edit would wait behind it) or
// under HOLD (the meter answers -221 at once)
{
  let seq = 200, hold = '0';
  const cfg: Record<string, string> = {
    'FUNC?': '"VOLT"', 'SYST:DMM:RANG:LIST?': '3,2.5,25,250', 'AUTO?': '1', 'SYST:DMM:HOLD?': '0', 'SYST:DMM:REL?': '0',
    'SYST:DMM:HOLD:MODE?': 'MAN', 'SYST:DMM:TEMP:CJUN?': 'NAN', 'SYST:DMM:TEMP:UNIT?': 'C', 'SYST:ERR?': '0,"No error"', '*IDN?': IDN, 'SYST:REM?': '0',
  };
  const dev = fakePort((c) => {
    if (c === 'READ?') return { after: 30, reply: '1.5' };
    return c === 'SYST:DMM:RES?' ? `0,1.5,0,NAN,0,1,1,${hold},0,${++seq},0` : cfg[c] ?? null;
  });
  const page = { hidden: true };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: page });
  const passes = async (ms: number) => {
    const from = dev.written.length;
    await sleep(ms);
    const sent = dev.written.slice(from);
    return { read: sent.filter((c) => c === 'READ?').length, res: sent.filter((c) => c === 'SYST:DMM:RES?').length };
  };
  await link.open(dev.port);
  runLoop('dmm', dmmLoop);
  await until(() => dev.written.includes('SYST:DMM:RES?'), 'the config read is done, polling');
  const hidden = await passes(900);
  page.hidden = false;
  await sleep(150);
  const visible = await passes(500);
  page.hidden = true;
  hold = '1';
  await until(() => useDev.getState().dmm.hold, 'RES? reports HOLD, the store follows');
  const held = await passes(500);
  await stopLoop();
  await link.close();
  Reflect.deleteProperty(globalThis, 'document');
  assert.ok(hidden.read >= 10 && hidden.res >= hidden.read, `hidden: READ? paces the loop (${hidden.read} READ?, ${hidden.res} RES? in 0.9 s; the timer gives ~9)`);
  assert.equal(visible.read, 0, 'visible: no READ?');
  assert.ok(visible.res >= 2, 'visible: the timed poll goes on');
  assert.equal(held.read, 0, 'under HOLD: no READ?');
  check(4);
}

// --- °F: RES? stays in °C (the meter converts only its screen), so the panel converts, without the
// +32 under REL; a unit change on the meter stops logging and the data stays in °F
{
  let seq = 200, unit = 'F', rel = 0, value = 25;
  const dev = fakePort((c) => {
    const cfg: Record<string, string> = {
      'FUNC?': '"TEMP"', 'SYST:DMM:RANG:LIST?': '0', 'AUTO?': '0', 'SYST:DMM:HOLD?': '0', 'SYST:DMM:REL?': String(rel),
      'SYST:DMM:HOLD:MODE?': 'MAN', 'SYST:DMM:TEMP:CJUN?': '22.5', 'SYST:DMM:TEMP:UNIT?': unit,
      'SYST:ERR?': '0,"No error"', '*IDN?': IDN, 'SYST:REM?': '0',
    };
    return c === 'SYST:DMM:RES?' ? `12,${value},0,NAN,0,0,-1,0,${rel},${++seq},0` : cfg[c] ?? null;
  });
  const shows = async (v: number, what: string) => {
    for (const end = performance.now() + 4000; useDev.getState().reading?.v !== v && performance.now() < end;) await sleep(50);
    assert.equal(useDev.getState().reading?.v, v, what);
  };
  useDev.setState({ reading: null });
  await freshDmm();
  startDmmLog();
  await link.open(dev.port);
  runLoop('dmm', dmmLoop);
  await shows(77, '25 °C shows as 77 °F');
  assert.equal(useDev.getState().dstats.min, 77, 'statistics are in °F too');
  assert.match(dmmCsv().trim().split('\n').at(-1)!, /,Temperature,77,°F$/);
  rel = 1; value = 10;
  await shows(18, 'a REL difference converts without +32');
  rel = 0; value = 25; unit = 'C';
  await shows(25, 'back to °C after the unit changes on the meter');
  assert.equal(useDev.getState().logging, false, 'a unit change stops logging');
  assert.ok(recValues().every((v) => Number.isNaN(v) || v === 77 || v === 18) && useDev.getState().dstats.max === 77, 'no °C in the °F data');
  assert.ok(dmmCsv().trim().split('\n').slice(1).every((row) => row.endsWith(',°F')));
  assert.equal(logMatches(useDev.getState().recorded, 'TEMP', false), false, '°C does not match °F data');
  await stopLoop();
  await link.close();
  await freshDmm();
  check(9);
}

// --- charge: readings under REL (a difference, not the current) add nothing, the total stays -------
{
  let seq = 300, rel = 0;
  const dev = fakePort((c) => {
    const cfg: Record<string, string> = {
      'FUNC?': '"CURR"', 'SYST:DMM:RANG:LIST?': '2,2.5,10', 'AUTO?': '1', 'SYST:DMM:HOLD?': '0', 'SYST:DMM:REL?': String(rel),
      'SYST:DMM:HOLD:MODE?': 'MAN', 'SYST:DMM:TEMP:CJUN?': 'NAN', 'SYST:DMM:TEMP:UNIT?': 'C',
      'SYST:ERR?': '0,"No error"', '*IDN?': IDN, 'SYST:REM?': '0',
    };
    return c === 'SYST:DMM:RES?' ? `6,0.5,0,NAN,0,1,1,0,${rel},${++seq},0` : cfg[c] ?? null;
  });
  await freshDmm();
  startDmmLog();
  await link.open(dev.port);
  runLoop('dmm', dmmLoop);
  await until(() => dmmRec.coulombs > 0.1, '0.5 A counts charge');
  rel = 1;
  await until(() => useDev.getState().dmm.rel, 'REL reaches the store'); // readings before it may still add
  const kept = dmmRec.coulombs, rows = dmmRec.valid;
  await until(() => dmmRec.valid >= rows + 3, 'REL readings are still recorded');
  assert.equal(dmmRec.coulombs, kept, 'REL readings add no charge');
  await stopLoop();
  await link.close();
  await freshDmm();
  check();
}

// --- thermocouple types the app converts: DC mV + the app's junction → °C; REL blank, out of range OL;
// a type is its own function; the meter leaving DC mV drops the type ----------------------------------
{
  let seq = 400, rel = 0, value = '0.005269', id = 8, func = 'VOLT';
  const dev = fakePort((c) => {
    const cfg: Record<string, string> = {
      'FUNC?': `"${func}"`, 'SYST:DMM:RANG:LIST?': id === 8 ? '2,0.025,0.25' : '0', 'AUTO?': '1', 'SYST:DMM:HOLD?': '0', 'SYST:DMM:REL?': String(rel),
      'SYST:DMM:HOLD:MODE?': 'MAN', 'SYST:DMM:TEMP:CJUN?': 'NAN', 'SYST:DMM:TEMP:UNIT?': 'C',
      'SYST:ERR?': '0,"No error"', '*IDN?': IDN, 'SYST:REM?': '0',
    };
    return c === 'SYST:DMM:RES?' ? `${id},${value},0,NAN,0,1,1,0,${rel},${++seq},0` : cfg[c] ?? null;
  });
  const until = async (ok: () => boolean, what: string) => {
    for (const end = performance.now() + 4000; !ok() && performance.now() < end;) await sleep(50);
    assert.ok(ok(), what);
  };
  await freshDmm();
  useDev.setState({ reading: null, tc: 'J', tcCj: 0, dmm: { ...useDev.getState().dmm, func: 'MVDC' } });
  startDmmLog();
  await link.open(dev.port);
  runLoop('dmm', dmmLoop);
  await until(() => Math.abs((useDev.getState().reading?.v ?? 0) - 100) < 0.01, 'type J: 5.269 mV with the junction at 0 °C reads 100 °C');
  assert.equal(useDev.getState().reading?.sec, 0.005269, 'the measured mV is the secondary value');
  assert.deepEqual([useDev.getState().recorded?.func, useDev.getState().recorded?.tc], ['TEMP', 'J'], 'recorded as temperature of type J');
  assert.match(dmmCsv().trim().split('\n').at(-1)!, /,Temperature \(type J\),\d+\.?\d*,°C$/);
  rel = 1;
  await until(() => useDev.getState().reading?.blank === true, 'REL: a mV difference is no temperature (blank)');
  rel = 0; value = '0.1';
  await until(() => useDev.getState().reading?.over === true, '100 mV is above type J: OL');
  const n = useDev.getState().dstats.n;
  await sleep(300);
  assert.equal(useDev.getState().dstats.n, n, 'OL and blank are not counted');
  value = '0.005269';
  useDev.setState({ tc: 'T' });
  await until(() => !useDev.getState().logging, 'another type stops logging');
  assert.ok(useDev.getState().recorded?.tc === 'J' && (useDev.getState().reading?.v ?? 0) > 120, 'the data stays type J, the readout is type T');
  assert.equal(logMatches(useDev.getState().recorded, 'TEMP', false, 'T'), false, 'type T does not match type J data');
  id = 12; func = 'TEMP'; value = '21.5';
  await until(() => useDev.getState().tc === null, 'the meter leaving DC mV drops the type');
  await until(() => useDev.getState().reading?.v === 21.5, 'then the readout is the meter\'s own type K');
  await stopLoop();
  await link.close();
  useDev.setState({ tc: null, tcCj: 25 });
  await freshDmm();
  check(11);
}

// --- a meter whose CONF settles in 1 s (answered through ctl's SYST:ERR?): a type picked meanwhile is
// sent, not undone by the readback; the old function's reading never shows under the new one; °F set on
// the meter reaches an app type (independent review, 0.21.0) -----------------------------------------
{
  const CONFS: Record<string, { id: number; func: string; value: string }> = {
    'CONF:TEMP': { id: 12, func: 'TEMP', value: '21.5' }, 'CONF:MVOL:DC': { id: 8, func: 'VOLT', value: '0.005269' },
    'CONF:VOLT:DC': { id: 0, func: 'VOLT', value: '0.001' }, 'CONF:RES': { id: 2, func: 'RES', value: '1000' },
  };
  const m = { ...CONFS['CONF:RES'], unit: 'C', seq: 600, pending: null as null | (typeof CONFS)[string] };
  const dev = fakePort((c) => {
    if (CONFS[c]) { m.pending = CONFS[c]; return null; }
    if (c === 'SYST:ERR?' && m.pending) {
      const p = m.pending;
      m.pending = null;
      return { after: 1000, reply: (Object.assign(m, p), '0,"No error"') };
    }
    const cfg: Record<string, string> = {
      'FUNC?': `"${m.func}"`, 'SYST:DMM:RANG:LIST?': m.id === 8 ? '2,0.025,0.25' : m.id === 12 ? '0' : '3,250,2500,25000', 'AUTO?': '1',
      'SYST:DMM:HOLD?': '0', 'SYST:DMM:REL?': '0', 'SYST:DMM:HOLD:MODE?': 'MAN', 'SYST:DMM:TEMP:CJUN?': '25', 'SYST:DMM:TEMP:UNIT?': m.unit,
      'SYST:ERR?': '0,"No error"', '*IDN?': IDN, 'SYST:REM?': '0',
    };
    return c === 'SYST:DMM:RES?' ? `${m.id},${m.value},0,NAN,0,1,1,0,0,${++m.seq},0` : cfg[c] ?? null;
  });
  const s = () => useDev.getState();
  const until = async (ok: () => boolean, what: string) => {
    for (const end = performance.now() + 5000; !ok() && performance.now() < end;) await sleep(50);
    assert.ok(ok(), what);
  };
  await freshDmm();
  useDev.setState({ reading: null, tc: null, tcCj: 0, fahrenheit: false, link: 'connected' });
  remote('dmm', { func: 'RES' }, true); // as connect leaves it: store and lastSent agree
  await link.open(dev.port);
  runLoop('dmm', dmmLoop);
  await until(() => s().reading?.v === 1000, '1 kΩ before the click');
  setDmmFunc('VDC');
  await sleep(300);
  assert.equal(liveReading(s()), null, 'while CONF:VOLT:DC settles, the 1 kΩ reading is not shown as volts (nor warned about)');
  await until(() => liveReading(s())?.v === 0.001, 'DC V once the meter switched');
  setDmmFunc('TEMP');
  await sleep(300);
  setThermocouple('J');
  await until(() => Math.abs((liveReading(s())?.v ?? 0) - 100) < 0.01, 'type J picked while CONF:TEMP settled: sent after it, reads 100 °C');
  assert.ok(dev.written.includes('CONF:MVOL:DC') && s().tc === 'J', 'the pick survives the readback of the CONF before it');
  startDmmLog();
  await until(() => s().recorded?.tc === 'J', 'logging type J');
  m.unit = 'F';
  await until(() => Math.abs((liveReading(s())?.v ?? 0) - 212) < 0.02, '°F set on the meter: type J reads 212 °F');
  assert.equal(s().logging, false, 'and the unit change stops logging');
  await stopLoop();
  await link.close();
  useDev.setState({ tc: null, tcCj: 25, fahrenheit: false });
  await freshDmm();
  check(8);
}

// --- picking a type: K is the meter's TEMP, any other switches to DC mV; any function click drops it -----
{
  setThermocouple('E');
  assert.deepEqual([useDev.getState().dmm.func, useDev.getState().tc], ['MVDC', 'E']);
  setDmmFunc('MVDC');
  assert.deepEqual([useDev.getState().dmm.func, useDev.getState().tc], ['MVDC', null], 'the mV button drops the type');
  setThermocouple('N');
  setThermocouple('K');
  assert.deepEqual([useDev.getState().dmm.func, useDev.getState().tc], ['TEMP', null], 'K is the meter\'s own');
  useDev.setState({ dmm: { ...useDev.getState().dmm, func: 'VDC' } });
  check(3);
}

// --- 0.22 level: the meter converts every type (SYST:DMM:TEMP:TYPE) with its own junction; the panel
// follows a type changed on the meter's keys
{
  const m = { func: '"VOLT"', id: 0, type: 'K', was: 'K', cj: '22.5', nan: false }; // was: the type the next reading is of
  let seq = 0;
  const { bare, meter } = dmmPrefix();
  const dev = fakePort((sent) => {
    const c = meter(sent);
    if (c.startsWith('SYST:DMM:TEMP:TYPE ')) m.type = c.slice(19); // the reading after it is still of the old type
    if (c.startsWith('SYST:DMM:TEMP:CJUN ')) m.cj = c.slice(19);
    if (c === 'CONF:TEMP') Object.assign(m, { func: '"TEMP"', id: 12 });
    if (c === 'SYST:DMM:RES?') {
      const value = m.nan ? 'NAN' : m.id === 12 ? { J: '100', N: '200' }[m.was] ?? '25' : '0.001'; // each type its own °C
      m.was = m.type;
      return `${m.id},${value},0,NAN,0,1,1,0,0,${++seq},0`;
    }
    const cfg: Record<string, string> = {
      'FUNC?': m.func, 'SYST:DMM:RANG:LIST?': '1,1000', 'AUTO?': '1', 'SYST:DMM:HOLD?': '0', 'SYST:DMM:REL?': '0',
      'SYST:DMM:HOLD:MODE?': 'MAN', 'SYST:DMM:TEMP:CJUN?': m.cj, 'SYST:DMM:TEMP:UNIT?': 'C', 'SYST:DMM:TEMP:TYPE?': m.type,
      'SYST:REM?': '0', 'SYST:ERR?': '0,"No error"', '*IDN?': IDN,
    };
    return cfg[c] ?? null;
  });
  const s = () => useDev.getState();
  useDev.setState({ idn: { model: 'XDM1041', serial: 'T', fw: '0.22.15' }, tc: null, reading: null, link: 'connected' });
  remote('dmm', { func: 'VDC', tcType: null, cj: 22.5 }, true);
  await link.open(dev.port);
  runLoop('dmm', dmmLoop);
  await until(() => (s().reading?.seq ?? 0) >= 2, '0.22.15 meter reads');
  setThermocouple('J');
  await until(() => liveReading(s())?.tc === 'J' && liveReading(s())?.v === 100, 'type J: the meter\'s own 100 °C', 4000);
  assert.deepEqual(dev.written.filter((c) => /^(SYST:DMM:TEMP:TYPE |(DMM:)?CONF:)/.test(c)), ['SYST:DMM:TEMP:TYPE J', 'DMM:CONF:TEMP'], 'type first, then CONF:TEMP; never DC mV');
  assert.equal(liveReading(s())?.sec, null, 'no millivolt secondary');
  useDev.getState().patch('dmm', { cj: 22.4 });
  await until(() => dev.written.includes('SYST:DMM:TEMP:CJUN 22.4'), 'the junction is the meter\'s for type J too');
  startDmmLog();
  await until(() => s().recorded?.tc === 'J', 'logging type J');
  const seen: string[] = []; // every reading the panel shows: type and value
  const unseen = useDev.subscribe((st, prev) => { if (st.reading !== prev.reading && st.reading?.v != null) seen.push(`${st.reading.tc}:${st.reading.v}`); });
  m.type = 'N'; // turned on the meter's keys
  await until(() => s().tc === 'N', 'the panel follows a type set on the meter', 4000);
  await until(() => !s().logging, 'a type change stops logging at its first reading, as any function change');
  const values = recValues().filter(Number.isFinite); // NaN: a break, not a reading
  assert.ok(s().recorded?.tc === 'J' && values.length > 0 && values.every((v) => v === 100), `the J recording holds no type N reading: ${recValues()}`);
  // The type picked in the panel: the reading in flight (of the old type) is not shown under the new one.
  setThermocouple('J');
  await until(() => liveReading(s())?.v === 100, 'J again from the panel', 4000);
  assert.ok(!seen.includes('N:100') && !seen.includes('J:200'), `no reading under the other type's name: ${seen.join(' ')}`);
  unseen();
  m.nan = true; // junction outside the type's window
  await until(() => liveReading(s())?.blank === true, 'no temperature reads blank, not a value', 3000);
  const polls = dev.written.filter((c) => c === 'SYST:REM?').length;
  await until(() => dev.written.filter((c) => c === 'SYST:REM?').length > polls, 'the device-side poll (1.5 s) runs too', 4000);
  await stopLoop();
  await link.close();
  useDev.setState({ tc: null, link: 'disconnected' });
  assert.deepEqual(bare, [], 'no DMM profile command without DMM: on the 0.22 level');
  assert.ok(['DMM:FUNC?', 'DMM:FUNC2 FREQ', 'DMM:AUTO?'].every((c) => dev.written.includes(c)) && dev.written.includes('SYST:DMM:RES?'), 'config and reading reads prefixed, SYST:DMM: as it is');
  check(8);
  await freshDmm();
}

// --- 0.22.10+: a range or AUTO change holds the meter's next reply until done (up to 8 s): no timeout
{
  let ranging = false;
  const { bare, meter } = dmmPrefix();
  const dev = fakePort((sent) => {
    const c = meter(sent);
    if (c.startsWith('RANGe ')) ranging = true;
    if (c === 'SYST:ERR?' && ranging) { ranging = false; return { after: 6000, reply: '0,"No error"' }; }
    return c === 'SYST:ERR?' ? '0,"No error"' : c === 'FUNC?' ? '"RES"' : c.includes('?') ? '0' : null;
  });
  await link.open(dev.port);
  const v = { ...useDev.getState().dmm, func: 'RES' as const, auto: true, range: 0 };
  const t0 = performance.now();
  await flushDmm(v, { ...v, auto: false, range: 2 });
  assert.ok(performance.now() - t0 > 5500 && useDev.getState().error === null, 'a 6 s range change is waited for, not a timeout');
  assert.equal(await link.q('FUNC?'), '"RES"', 'the next query still pairs with its reply');
  assert.deepEqual([bare, dev.written.filter((c) => /^DMM:(AUTO|RANG)/.test(c))], [['FUNC?'], ['DMM:AUTO OFF', 'DMM:RANGe 3']], 'the panel\'s range change goes out as DMM:AUTO, DMM:RANGe (the bare FUNC? is this check\'s own)');
  check(3);
  await link.close();
}

// --- 0.21.19 gets exactly the commands it got before 0.22 support: one loop on temperature, a range change
{
  let seq = 0;
  const cfg: Record<string, string> = {
    'FUNC?': '"TEMP"', 'SYST:DMM:RANG:LIST?': '1,1000', 'AUTO?': '1', 'SYST:DMM:HOLD?': '0', 'SYST:DMM:REL?': '0',
    'SYST:DMM:HOLD:MODE?': 'MAN', 'SYST:DMM:TEMP:CJUN?': '22.5', 'SYST:DMM:TEMP:UNIT?': 'C', 'SYST:REM?': '0',
    '*IDN?': IDN, 'SYST:ERR?': '0,"No error"',
  };
  const dev = fakePort((c) => (c === 'SYST:DMM:RES?' ? `12,25.1,0,NAN,0,1,1,0,0,${++seq},0` : cfg[c] ?? null));
  useDev.setState({ idn: { model: 'XDM1041', serial: 'T', fw: '0.21.19' }, tc: null });
  remote('dmm', { func: 'TEMP' }, true); // as connect leaves it: store and lastSent agree
  await link.open(dev.port);
  runLoop('dmm', dmmLoop);
  await until(() => dev.written.includes('SYST:REM?'), 'DMM loop on 0.21.19 reaches its device-side poll (1.5 s)', 4000);
  await stopLoop();
  const v = useDev.getState().dmm;
  await flushDmm({ ...v, auto: true }, { ...v, auto: false, range: 0 });
  await link.close();
  assert.deepEqual(distinct(dev.written), DMM_0_21_19, 'DMM commands on 0.21.19 unchanged');
  check();
  await freshDmm();
}

passed('check-dmm');
