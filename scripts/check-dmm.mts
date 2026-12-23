// Self-check for the DMM loop against a fake meter: timeouts, readings, units, charge, thermocouples.
// Run: `npm run check`.
import { assert, passed } from './assert.mts';
import { sleep } from '../src/link.ts';
import { link, remote, runLoop, stopLoop } from '../src/io/core.ts';
import '../src/io/index.ts'; // the store → SCPI subscription, as in the app
import { dmmRec, liveReading, logMatches, setDmmFunc, setThermocouple, startDmmLog } from '../src/dmmlog.ts';
import { dmmLoop, flushDmm, setLoop } from '../src/io/dmm.ts';
import { clearBatch, setTestRef } from '../src/dmmtest.ts';
import { useDev } from '../src/store.ts';
import { distinct, dmmCsv, dmmPrefix, fakePort, freshDmm, IDN, recValues, until, asMeter } from './fake-device.mts';

const DMM_0_21_19 = [
  '*CLS', 'AUTO', 'AUTO?', 'FUNC2', 'FUNC?', 'RANGe', 'SYST:DMM:HOLD:MODE?', 'SYST:DMM:HOLD?', 'SYST:DMM:RANG:LIST?',
  'SYST:DMM:REL?', 'SYST:DMM:RES?', 'SYST:DMM:TEMP:CJUN?', 'SYST:DMM:TEMP:UNIT?', 'SYST:ERR?', 'SYST:REM?',
];

// The fake meter's replies to the DMM loop's reads; each test overrides what it is about.
const dmmCfg = (over: Record<string, string>): Record<string, string> => ({
  'FUNC?': '"VOLT"', 'SYST:DMM:RANG:LIST?': '0', 'AUTO?': '1', 'SYST:DMM:HOLD?': '0', 'SYST:DMM:REL?': '0', 'SYST:DMM:HOLD:MODE?': 'MAN',
  'SYST:DMM:TEMP:CJUN?': 'NAN', 'SYST:DMM:TEMP:UNIT?': 'C', 'SYST:ERR?': '0,"No error"', '*IDN?': IDN, 'SYST:REM?': '0', ...over,
});

// The meter's 4-20 mA loop settings at their defaults (firmware 0.23.30 SYST:DMM:CONT? replies).
const LOOP_CFG: Record<string, string> = {
  'SYST:DMM:CONT? LOOPPRESET': '1,"0..100%"', 'SYST:DMM:CONT? LOOPLOW': '0', 'SYST:DMM:CONT? LOOPHIGH': '1000',
  'SYST:DMM:CONT? LOOPUNIT': '0,"Auto"', 'SYST:DMM:CONT? LOOPRES': '0,"0.1"', 'SYST:DMM:CONT? LOOPINPUT': '0,"4-20 mA"',
  'SYST:DMM:CONT? LOOPXFER': '0,"Linear"', 'SYST:DMM:CONT? LOOPNAMUR': '0,"Off"', 'SYST:DMM:CONT? LOOPDIGITS': '0,"mA"',
};

// --- the DMM loop keeps polling after a query times out (it used to die silently), and turns
// on the secondary reading: the firmware reports it only after FUNC2 FREQ (session flag, off at boot)
{
  let seq = 0, func2 = false;
  const res = () => `1,1.234,0,${func2 ? '50.02' : 'NAN'},${func2 ? 4 : 0},1,1,0,0,${++seq},0`;
  const cfg = dmmCfg({ 'FUNC?': '"VOLT AC"', 'SYST:DMM:RANG:LIST?': '3,2.5,25,250', 'SYST:DMM:TEMP:CJUN?': '22.5' });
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

  const csv = dmmCsv().trim().split('\n');
  assert.equal(csv[0], 'time,function,value,unit,session,lap');
  assert.match(csv[1], /^\d{4}-\d\d-\d\dT[\d:.]+Z,AC Voltage,1\.234,V,1,1$/);
}

// --- Type K hint: set only by a refused CONF:TEMP (no cold junction), cleared by a function change
{
  let func = '"VOLT"', err = '0,"No error"', refusal = '-221,"Settings conflict"';
  const dev = fakePort((c) => {
    if (c === 'CONF:TEMP') err = refusal;
    if (c === '*CLS') err = '0,"No error"';
    const cfg = dmmCfg({ 'FUNC?': func, 'SYST:DMM:RANG:LIST?': '3,2.5,25,250', 'SYST:ERR?': err });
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
}

// --- an overload reading: SYST:DMM:RES? sends NAN with status 6 (not MEAS?'s 1E+9) --------
{
  let seq = 100;
  const cfg = dmmCfg({ 'FUNC?': '"RES"', 'SYST:DMM:RANG:LIST?': '2,250,2500' });
  const dev = fakePort((c) => (c === 'SYST:DMM:RES?' ? `2,NAN,6,NAN,0,2,1,0,0,${++seq},0` : cfg[c] ?? null));
  useDev.setState({ reading: null });
  await link.open(dev.port);
  runLoop('dmm', dmmLoop);
  for (const end = performance.now() + 3000; !useDev.getState().reading && performance.now() < end;) await sleep(50);
  await stopLoop();
  await link.close();
  const r = useDev.getState().reading;
  assert.deepEqual([r?.over, r?.blank, r?.v], [true, false, null], 'overload shows OL, not ----');
}

// --- a hidden tab: READ? (answered at the meter's next reading) paces the loop, not the 100 ms timer,
// which a hidden tab runs about once a second; never while visible (an edit would wait behind it) or
// under HOLD (the meter answers -221 at once)
{
  let seq = 200, hold = '0';
  const cfg = dmmCfg({ 'SYST:DMM:RANG:LIST?': '3,2.5,25,250' });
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
}

// --- °F: RES? stays in °C (the meter converts only its screen), so the panel converts, without the
// +32 under REL; a unit change on the meter stops logging and the data stays in °F
{
  let seq = 200, unit = 'F', rel = 0, value = 25;
  const dev = fakePort((c) => {
    const cfg = dmmCfg({ 'FUNC?': '"TEMP"', 'AUTO?': '0', 'SYST:DMM:REL?': String(rel), 'SYST:DMM:TEMP:CJUN?': '22.5', 'SYST:DMM:TEMP:UNIT?': unit });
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
  assert.match(dmmCsv().trim().split('\n').at(-1)!, /,Temperature,77,°F,\d+,\d+$/);
  rel = 1; value = 10;
  await shows(18, 'a REL difference converts without +32');
  rel = 0; value = 25; unit = 'C';
  await shows(25, 'back to °C after the unit changes on the meter');
  assert.equal(useDev.getState().logging, false, 'a unit change stops logging');
  assert.ok(recValues().every((v) => Number.isNaN(v) || v === 77 || v === 18) && useDev.getState().dstats.max === 77, 'no °C in the °F data');
  assert.ok(dmmCsv().trim().split('\n').slice(1).every((row) => /,°F,\d+,\d+$/.test(row)));
  assert.equal(logMatches(useDev.getState().recorded, 'TEMP', false), false, '°C does not match °F data');
  await stopLoop();
  await link.close();
  await freshDmm();
}

// --- charge: readings under REL (a difference, not the current) add nothing, the total stays -------
{
  let seq = 300, rel = 0;
  const dev = fakePort((c) => {
    const cfg = dmmCfg({ 'FUNC?': '"CURR"', 'SYST:DMM:RANG:LIST?': '2,2.5,10', 'SYST:DMM:REL?': String(rel) });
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
}

// --- thermocouple types the app converts: DC mV + the app's junction → °C; REL blank, out of range OL;
// a type is its own function; the meter leaving DC mV drops the type ----------------------------------
{
  let seq = 400, rel = 0, value = '0.005269', id = 8, func = 'VOLT';
  const dev = fakePort((c) => {
    const cfg = dmmCfg({ 'FUNC?': `"${func}"`, 'SYST:DMM:RANG:LIST?': id === 8 ? '2,0.025,0.25' : '0', 'SYST:DMM:REL?': String(rel) });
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
  assert.match(dmmCsv().trim().split('\n').at(-1)!, /,Temperature \(type J\),\d+\.?\d*,°C,\d+,\d+$/);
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
    const cfg = dmmCfg({ 'FUNC?': `"${m.func}"`, 'SYST:DMM:RANG:LIST?': m.id === 8 ? '2,0.025,0.25' : m.id === 12 ? '0' : '3,250,2500,25000', 'SYST:DMM:TEMP:CJUN?': '25', 'SYST:DMM:TEMP:UNIT?': m.unit });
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
    const cfg = dmmCfg({ 'FUNC?': m.func, 'SYST:DMM:RANG:LIST?': '1,1000', 'SYST:DMM:TEMP:CJUN?': m.cj, 'SYST:DMM:TEMP:TYPE?': m.type });
    return cfg[c] ?? null;
  });
  const s = () => useDev.getState();
  useDev.setState({ ...asMeter({ model: 'XDM1041', serial: 'T', fw: '0.22.15' }), tc: null, reading: null, link: 'connected' });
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
  await link.close();
}

// --- 0.21.19 gets exactly the commands it got before 0.22 support: one loop on temperature, a range change
{
  let seq = 0;
  const cfg = dmmCfg({ 'FUNC?': '"TEMP"', 'SYST:DMM:RANG:LIST?': '1,1000', 'SYST:DMM:TEMP:CJUN?': '22.5' });
  const dev = fakePort((c) => (c === 'SYST:DMM:RES?' ? `12,25.1,0,NAN,0,1,1,0,0,${++seq},0` : cfg[c] ?? null));
  useDev.setState({ ...asMeter({ model: 'XDM1041', serial: 'T', fw: '0.21.19' }), tc: null });
  remote('dmm', { func: 'TEMP' }, true); // as connect leaves it: store and lastSent agree
  await link.open(dev.port);
  runLoop('dmm', dmmLoop);
  await until(() => dev.written.includes('SYST:REM?'), 'DMM loop on 0.21.19 reaches its device-side poll (1.5 s)', 4000);
  await stopLoop();
  const v = useDev.getState().dmm;
  await flushDmm({ ...v, auto: true }, { ...v, auto: false, range: 0 });
  await link.close();
  assert.deepEqual(distinct(dev.written), DMM_0_21_19, 'DMM commands on 0.21.19 unchanged');
  await freshDmm();
}

// --- 0.23 level: the meter's Voltage warning settings (on/off, DC and AC threshold) are read with the config and
// followed when changed on its keys; an unreadable one leaves the panel's fixed 60 V DC / 30 V AC
{
  let seq = 0;
  const w = { on: '1,"On"', dc: '24', ac: '30' };
  const { meter } = dmmPrefix();
  const dev = fakePort((sent) => {
    const c = meter(sent);
    if (c === 'SYST:DMM:RES?') return `1,1.234,0,NAN,0,1,1,0,0,${++seq},0`;
    const cfg = dmmCfg({ 'SYST:DMM:RANG:LIST?': '1,1000', 'SYST:DMM:TEMP:TYPE?': 'K', 'SYST:DMM:CONT? WARNING': w.on, 'SYST:DMM:CONT? WARNDC': w.dc, 'SYST:DMM:CONT? WARNAC': w.ac });
    return cfg[c] ?? null;
  });
  const s = () => useDev.getState();
  useDev.setState({ ...asMeter({ model: 'XDM1041', serial: 'T', fw: '0.23.10' }), tc: null, voltWarn: null });
  remote('dmm', { func: 'VDC' }, true);
  await link.open(dev.port);
  runLoop('dmm', dmmLoop);
  await until(() => s().voltWarn !== null, '0.23.10: the warning settings are read', 4000);
  assert.deepEqual(s().voltWarn, { on: true, dc: 24, ac: 30 });
  Object.assign(w, { on: '0,"Off"', dc: '48' }); // changed on the meter's keys
  await until(() => s().voltWarn?.on === false && s().voltWarn?.dc === 48, 'a change on the meter is followed', 4000);
  w.dc = '-113,"Undefined header"';
  await until(() => s().voltWarn === null, 'an unreadable setting: the fixed thresholds', 4000);
  await stopLoop();
  await link.close();
  await freshDmm();
}

// --- 0.23.30: the 4-20 mA loop is function code 14 / FUNC? "LOOP": a live reading in amps, logged and charged
// like mA DC (code 14 used to leave the readout blank); its settings are read only in it, followed, written and
// read back; a code the panel doesn't know shows nothing and logs nothing
{
  const m = { id: 10, func: '"CURR"', seq: 600, err: '0,"No error"' };
  const rows: Record<string, string> = { ...LOOP_CFG };
  const presets = ['Custom', '0..100%', '0..60 Hz', '0..2000 ppm', '0..100%RH', '32..212 °F', '-40..100 °C', "0..5 'WC", '0..100 psi', '0..16 bar', '0..1000 A', '0..500 kW'];
  const units = ['Auto', '%', '°F', '°C', 'psi', 'bar', 'Pa', 'kPa', "'WC", 'CFM', 'GPM', 'ppm', '%RH', 'Hz', 'A', 'kW'];
  // OPT? in pages of 7: the panel asks again from the count it has
  const opt = (names: string[], from: number) => `${names.length},${Math.min(7, names.length - from)},${names.slice(from, from + 7).map((n) => `"${n}"`).join(',')}`;
  const { meter } = dmmPrefix();
  const dev = fakePort((sent) => {
    const c = meter(sent);
    if (c === 'SYST:DMM:RES?') return `${m.id},0.012,0,NAN,0,1,1,0,0,${++m.seq},0`;
    const o = /^SYST:DMM:CONT:OPT\? (LOOPPRESET|LOOPUNIT)(?:,(\d+))?$/.exec(c);
    if (o) return opt(o[1] === 'LOOPPRESET' ? presets : units, +(o[2] ?? 0));
    if (c === 'CONF:LOOP') Object.assign(m, { id: 14, func: '"LOOP"' });
    const w = /^SYST:DMM:CONT (LOOP\w+),(-?\d+)$/.exec(c);
    if (w && m.err.startsWith('0,')) {
      rows[`SYST:DMM:CONT? ${w[1]}`] = w[1] === 'LOOPPRESET' || w[1] === 'LOOPUNIT' ? `${w[2]},"x"` : w[2];
      if (w[1] === 'LOOPPRESET' && w[2] === '6') Object.assign(rows, { 'SYST:DMM:CONT? LOOPLOW': '-400', 'SYST:DMM:CONT? LOOPUNIT': '3,"°C"' });
    }
    if (w) return null;
    const cfg = dmmCfg({ 'FUNC?': m.func, 'SYST:DMM:RANG:LIST?': '2,0.025,0.25', 'SYST:DMM:TEMP:TYPE?': 'K', 'SYST:ERR?': m.err, ...rows });
    return cfg[c] ?? null;
  });
  const s = () => useDev.getState();
  const loopQueries = () => dev.written.filter((c) => c.includes('LOOP')).length;
  // Reads of the rows outside the device-side poll (there they follow SYST:REM?): entering, a write
  const ownReads = () => dev.written.filter((c, i) => c === 'SYST:DMM:CONT? LOOPPRESET' && dev.written[i - 1] !== 'SYST:REM?').length;
  await freshDmm();
  useDev.setState({ ...asMeter({ model: 'XDM1041', serial: 'T', fw: '0.23.31' }), tc: null, reading: null, loopSet: null, loopNames: null, link: 'connected' });
  remote('dmm', { func: 'MADC' }, true);
  startDmmLog();
  await link.open(dev.port);
  runLoop('dmm', dmmLoop);
  await until(() => liveReading(s())?.v === 0.012, 'mA DC reads', 4000);
  await sleep(1700); // past one device-side read
  assert.equal(loopQueries(), 0, 'no loop setting is read outside the loop');
  setDmmFunc('LOOP'); // the panel's mA button: CONF:LOOP
  await until(() => s().dmm.func === 'LOOP' && m.id === 14, 'CONF:LOOP switches the meter', 4000);
  await until(() => liveReading(s())?.v === 0.012, 'a code-14 reading is live, in amps', 4000);
  await until(() => s().loopSet !== null, 'the loop settings are read on entering it', 4000);
  assert.deepEqual(s().loopSet, { preset: 1, low: 0, high: 1000, unit: 0, whole: false, zeroBased: false, sqrt: false, namur: false, scaled: false });
  await until(() => (s().reading?.seq ?? 0) > m.seq - 1 && dmmRec.valid >= 2, 'the poll has seen code 14', 4000);
  assert.equal(ownReads(), 1, 'entering the loop reads its rows once (after CONF, not again when the poll sees code 14)');
  await until(() => s().loopNames !== null, 'and the names', 4000);
  assert.deepEqual(s().loopNames?.presets, presets.map((n) => n.replace("'", '"')), 'every page, with "WC');
  assert.equal(s().loopNames?.units.length, 16);
  await until(() => dmmRec.valid >= 3, 'the loop is logged', 4000);
  assert.ok(dmmRec.coulombs > 0, 'and charged');
  rows['SYST:DMM:CONT? LOOPUNIT'] = '4,"psi"'; // changed in the meter's menu
  await until(() => s().loopSet?.unit === 4, 'a change on the meter is followed', 4000);
  assert.equal(await setLoop('LOOPPRESET', 6), null);
  assert.deepEqual([s().loopSet?.preset, s().loopSet?.low, s().loopSet?.unit], [6, -400, 3], 'a write is read back with the rows it changed');
  assert.ok(dev.written.includes('SYST:DMM:CONT LOOPPRESET,6'));
  m.err = '-222,"Data out of range"';
  const before = s().loopSet;
  assert.match((await setLoop('LOOPHIGH', 5)) ?? '', /^-222/, 'a refusal comes back');
  assert.deepEqual(s().loopSet, before, 'and leaves the settings as the meter has them');
  m.err = '0,"No error"';
  Object.assign(m, { id: 10, func: '"CURR"' }); // F4 on the meter: back to mA DC
  await until(() => s().dmm.func === 'MADC', 'the meter leaving the loop is followed', 4000);
  assert.equal(s().loopSet, null, 'leaving drops the settings: a return reads them again');
  Object.assign(m, { id: 14, func: '"LOOP"' }); // and F4 to the loop again
  await until(() => s().loopSet !== null, 'a return to the loop reads them again', 4000);
  Object.assign(m, { id: 15, func: '"WHAT"' }); // a function newer than this panel
  const logged = dmmRec.valid;
  await until(() => s().reading?.func === undefined && (s().reading?.seq ?? 0) > m.seq - 2, 'an unknown code has no function', 4000);
  await sleep(700);
  assert.equal(liveReading(s()), null, 'so no view shows it');
  assert.equal(dmmRec.valid, logged, 'and nothing logs it');
  await stopLoop();
  await link.close();
  await freshDmm();
}

// --- the Test workspace: one row per part against the reference in force, judged on the shown value (REL
// too), nothing on Live or another function, a run restarted on return or a link drop, no command of its own,
// and a running log goes on
{
  const m = { id: 2, func: '"RES"', value: 'NAN', status: 6, rel: 0, seq: 500 };
  const cfg = () => dmmCfg({ 'FUNC?': m.func, 'SYST:DMM:RANG:LIST?': '3,250,2500,25000', 'SYST:DMM:REL?': String(m.rel) });
  const dev = fakePort((c) => {
    return c === 'SYST:DMM:RES?' ? `${m.id},${m.value},${m.status},NAN,0,3,1,0,${m.rel},${++m.seq},0` : cfg()[c] ?? null;
  });
  const part = (v: string) => Object.assign(m, { value: v, status: 0 });
  const lift = () => Object.assign(m, { value: 'NAN', status: 6 });
  const t = () => useDev.getState().test;
  const readings = async (n: number) => { const at = m.seq; await until(() => m.seq >= at + n, `${n} readings`, Math.max(4000, n * 300)); };
  clearBatch();
  setTestRef('RES', { ref: '10k', tol: '1', mode: 'percent' });
  useDev.setState({ mode: 'dmm', workspace: { dmm: 'test' }, link: 'connected', reading: null, ...asMeter({ model: 'ZT703S', serial: 'T', fw: '0.21.19' }), voltWarn: null });
  await link.open(dev.port);
  runLoop('dmm', dmmLoop);
  await until(() => useDev.getState().dmm.func === 'RES', 'the meter is on resistance');
  startDmmLog();

  part('10020');
  await until(() => t().captured === 1, 'a settled part is captured');
  const first = t().rows[0];
  assert.deepEqual([first.v, first.ref, first.tol, first.verdict, first.dev], [10020, 10000, '1%', 'PASS', 20]);
  await readings(20);
  assert.equal(t().captured, 1, 'a part held for 20 readings: one row');
  setTestRef('RES', { ref: '22k', tol: '1', mode: 'percent' });
  await readings(3);
  assert.deepEqual([t().rows[0].ref, t().rows[0].verdict, t().captured], [10000, 'PASS', 1], 'a later edit leaves the row');

  setTestRef('RES', { ref: '10k', tol: '1', mode: 'percent' });
  lift();
  await readings(2);
  part('10400');
  await until(() => t().captured === 2, 'the next part');
  assert.deepEqual([t().rows[1].verdict, t().rows[1].dev], ['FAIL', 400]);

  // REL: the shown (relative) value is judged; a REL zero is no part.
  setTestRef('RES', { ref: '10', tol: '1', mode: 'percent' });
  Object.assign(m, { rel: 1 });
  part('0');
  await readings(6);
  assert.equal(t().captured, 2, 'REL nulled probes (0): no part');
  part('10.02');
  await until(() => t().captured === 3, 'REL: the relative value is a part');
  assert.deepEqual([t().rows[2].v, t().rows[2].verdict], [10.02, 'PASS'], 'the shown relative value is judged');
  Object.assign(m, { rel: 0 });

  // Live: nothing captured; back on Test the run starts again (3 readings) and the part counts once.
  setTestRef('RES', { ref: '10k', tol: '1', mode: 'percent' });
  lift();
  await readings(2);
  useDev.setState({ workspace: { dmm: 'live' } });
  part('10010');
  await readings(6);
  assert.equal(t().captured, 3, 'a part measured on Live is not captured');
  useDev.setState({ workspace: { dmm: 'test' } });
  await until(() => t().captured === 4, 'back on Test: captured'); // the run restart itself: check-dmm-test
  // (before the link drop and the function change below: both end a log, by the logging rules)
  assert.ok(useDev.getState().logging && dmmRec.length > 40, `the log kept recording through all of it (${dmmRec.length})`);

  // A link drop resets the run: the held part counts again after it.
  useDev.setState({ link: 'disconnected' });
  useDev.setState({ link: 'connected' });
  await until(() => t().captured === 5, 'after a link drop the run starts again');

  // Another function: no row.
  Object.assign(m, { id: 0, func: '"VOLT"' });
  part('1.5');
  await readings(6);
  assert.equal(t().captured, 5, 'voltage: no row');

  // No command of its own: the same distinct commands on Test as on Live, and the log recorded throughout.
  Object.assign(m, { id: 2, func: '"RES"' });
  part('4700');
  await readings(4);
  const sentOn = async (ws: 'test' | 'live') => {
    useDev.setState({ workspace: { dmm: ws } });
    const at = dev.written.length;
    await sleep(3200); // past two of the 1.5 s device-side reads (FUNC?, SYST:REM?)
    return distinct(dev.written.slice(at));
  };
  assert.deepEqual(await sentOn('test'), await sentOn('live'), 'Test sends what Live sends');

  await stopLoop();
  await link.close();
  useDev.setState({ workspace: {}, link: 'disconnected', idn: null, test: { refs: {}, rows: [], captured: 0, dropped: 0, sound: false, phase: 'none' } });
  await freshDmm();
}

passed('check-dmm');
