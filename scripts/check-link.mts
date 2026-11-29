// Self-check for src/link.ts and the DMM loop against a fake one-command-at-a-time device.
// Run: `npm run check`. Covers reply framing, the late-reply resync, tx atomicity, and a poll
// loop surviving a timeout (each of these broke or was missing before 0.5.0).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Link, sleep } from '../src/link.ts';
import { ctl, link, remote, runLoop, stopLoop } from '../src/io/core.ts';
import { answerFw, connect, disconnect, setMode } from '../src/io/index.ts'; // also: the store → SCPI subscription (drag coalescing)
import { clearDmmData, dmmCsvParts, dmmLoop, dmmRec, flushDmm, liveReading, logMatches, setDmmFunc, setThermocouple, setTrig, startDmmLog, stopDmmLog } from '../src/io/dmm.ts';
import { REC_MAX } from '../src/recording.ts';
import { emptyStats } from '../src/dsp.ts';
import { scopeData, scopeLoop, scopeRun } from '../src/io/scope.ts';
import { bodeStop, bodeSweep } from '../src/io/bode.ts';
import { applySetup, decodeData, decodeLoop } from '../src/io/decode.ts';
import { deleteFile, gunzip, listFolder, readFile } from '../src/io/files.ts';
import { gzipSync } from 'node:zlib';
import { NO_TRIG, useDev } from '../src/store.ts';
import { runTool } from '../src/mcp/bridge.ts';
import { useAgent } from '../src/mcp/state.ts';
import { probePath, uploadImage } from '../src/io/firmware.ts';
import { crc32, uploadLine } from '../src/firmware/image.ts';

const enc = new TextEncoder();
const dec = new TextDecoder();
const IDN = 'OpenOSC,DS1052,TEST0001,0.21.7';
type Answer = string | Uint8Array | { after: number; reply: string } | null;

// Answers each line in order and only after the previous answer, like the firmware. `ahead`: the most
// lines ever received past the last answered query (the firmware parser holds 4).
function fakePort(answer: (cmd: string) => Answer) {
  let out!: ReadableStreamDefaultController<Uint8Array>;
  let busy = Promise.resolve();
  let pending = '', answered = -1;
  const written: string[] = [];
  const seen = { ahead: 0 };
  const emit = (b: Uint8Array) => { try { out.enqueue(b); } catch { /* port closed */ } };
  const port = {
    readable: new ReadableStream<Uint8Array>({ start(c) { out = c; } }),
    writable: new WritableStream<Uint8Array>({
      write(chunk) {
        pending += dec.decode(chunk);
        for (let i = pending.indexOf('\n'); i >= 0; i = pending.indexOf('\n')) {
          const cmd = pending.slice(0, i), at = written.length;
          pending = pending.slice(i + 1);
          written.push(cmd);
          seen.ahead = Math.max(seen.ahead, at - answered);
          busy = busy.then(async () => {
            await sleep(0); // a real port's reads are tasks: a loop that never sleeps must not starve timers
            const a = answer(cmd);
            if (a === null) return;
            if (a instanceof Uint8Array) emit(a);
            else if (typeof a === 'string') emit(enc.encode(a + '\n'));
            else { await sleep(a.after); emit(enc.encode(a.reply + '\n')); }
            if (cmd.includes('?')) answered = at;
          });
        }
      },
    }),
    open: async () => {},
    close: async () => {},
    getInfo: () => ({}),
  };
  // drop: the cable is pulled (the reader errors, as Web Serial's does).
  return { port: port as unknown as SerialPort, written, seen, drop: () => out.error(new Error('device lost')) };
}

let checks = 0;

// Recorded data outlives a loop and a link: each DMM section starts from none.
const freshDmm = async () => { stopDmmLog(); await clearDmmData(); };
const dmmCsv = () => dmmCsvParts().join('');
// The recorded entries; NaN = a break (OL, blank or pause).
const recValues = () => Array.from({ length: dmmRec.length }, (_, i) => dmmRec.v(i));
const lastValue = () => dmmRec.v(dmmRec.length - 1);

// --- framing: a binary block is cut by its length, not by the 0x0a bytes inside it --------
{
  const l = new Link();
  const got: unknown[] = [];
  for (const part of ['a\r\n#', '2', '05', [1, 10], [35, 10, 2], '\n', 'next\n']) {
    l.push(typeof part === 'string' ? enc.encode(part) : Uint8Array.from(part));
    for (let r = l.take(); r; r = l.take()) got.push(r.text ?? [...r.bin!]);
  }
  assert.deepEqual(got, ['a', [1, 10, 35, 10, 2], 'next']);
  checks++;
}

// --- run: one reply per query, none for set-commands -------------------------------------
{
  const dev = fakePort((c) => ({ 'A?': 'a', 'B?': 'b' })[c] ?? null);
  const l = new Link();
  await l.open(dev.port);
  assert.deepEqual((await l.run(['X 1', 'A?', 'Y 2', 'B?'])).map((r) => r.text), ['a', 'b']);
  checks++;

  // tx holds the chain: a run queued meanwhile goes after both of the tx's batches.
  const t = l.tx(async (run) => { await run(['A?']); await sleep(50); await run(['B?']); });
  const r = l.run(['A?']);
  await Promise.all([t, r]);
  assert.deepEqual(dev.written.slice(-3), ['A?', 'B?', 'A?']);
  checks++;
  await l.close();
}

// --- queries go out without waiting for each reply, but never more than the parser's 4 lines past the
// last answer: behind a blocking query (a ZT706S generator setting, FRAM? waiting for a record) a line
// left half-received for 3 s resets the firmware parser (-102)
{
  const dev = fakePort((c) => (c === 'SLOW?' ? { after: 200, reply: 'slow' } : c.includes('?') ? c.slice(0, -1).toLowerCase() : null));
  const l = new Link();
  await l.open(dev.port);
  const lines = ['SLOW?', 'A?', 'X 1', 'B?', 'C?', 'Y 2', 'D?', 'E?', 'F?', 'G?'];
  assert.deepEqual((await l.run(lines)).map((r) => r.text), ['slow', 'a', 'b', 'c', 'd', 'e', 'f', 'g']);
  assert.ok(dev.seen.ahead >= 3, `queries pipelined: at most ${dev.seen.ahead} line(s) ahead of an answer`);
  assert.ok(dev.seen.ahead <= 4, `${dev.seen.ahead} lines ahead of the last answer: more than the parser holds`);
  checks += 3;
  await l.close();
}

// --- a reply that lands after its timeout must not answer the next query -----------------
{
  const dev = fakePort((c) => (c === 'SLOW?' ? { after: 1000, reply: 'slow' } : c === '*IDN?' ? IDN : c === 'A?' ? 'a' : null));
  const l = new Link();
  await l.open(dev.port);
  await assert.rejects(l.run(['SLOW?'], 300), /timeout/);
  assert.equal(await l.q('A?'), 'a', 'late "slow" reply shifted the next answer');
  checks++;
  await l.close();
}

// --- identify skips a stale reply from a previous session ---------------------------------
{
  const dev = fakePort((c) => (c === '*IDN?' ? enc.encode(`1.234\n${IDN}\n`) : null));
  const l = new Link();
  await l.open(dev.port);
  assert.equal(await l.identify(), IDN);
  checks++;
  await l.close();
}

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
  checks += 3;

  const csv = dmmCsv().trim().split('\n');
  assert.equal(csv[0], 'time,function,value,unit');
  assert.match(csv[1], /^\d{4}-\d\d-\d\dT[\d:.]+Z,AC Voltage,1\.234,V$/);
  checks++;
}

// --- Type K hint: set only by a refused CONF:TEMP (no cold junction), cleared by a function change
{
  let func = '"VOLT"', err = '0,"No error"';
  const dev = fakePort((c) => {
    if (c === 'CONF:TEMP') err = '-221,"Settings conflict"';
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
  checks += 5;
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
  checks++;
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
  await sleep(200); // the config read
  const hidden = await passes(900);
  page.hidden = false;
  await sleep(150);
  const visible = await passes(500);
  page.hidden = true;
  hold = '1';
  await sleep(300); // RES? reports HOLD, the store follows
  const held = await passes(500);
  await stopLoop();
  await link.close();
  Reflect.deleteProperty(globalThis, 'document');
  assert.ok(hidden.read >= 10 && hidden.res >= hidden.read, `hidden: READ? paces the loop (${hidden.read} READ?, ${hidden.res} RES? in 0.9 s; the timer gives ~9)`);
  assert.equal(visible.read, 0, 'visible: no READ?');
  assert.ok(visible.res >= 2, 'visible: the timed poll goes on');
  assert.equal(held.read, 0, 'under HOLD: no READ?');
  checks += 4;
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
  checks += 9;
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
  await sleep(600);
  assert.ok(dmmRec.coulombs > 0.1, `0.5 A for 0.6 s counts (${dmmRec.coulombs} A·s)`);
  rel = 1;
  await sleep(300); // a reading already on the wire may still join
  const kept = dmmRec.coulombs, rows = dmmRec.valid;
  await sleep(500);
  assert.ok(dmmRec.valid > rows, 'REL readings are still recorded');
  assert.equal(dmmRec.coulombs, kept, 'REL readings add no charge');
  await stopLoop();
  await link.close();
  await freshDmm();
  checks += 3;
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
  checks += 11;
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
  checks += 8;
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
  checks += 3;
}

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
  checks += 23;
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
  await sleep(400);
  assert.ok(sent() > armedPolls, 'an armed trigger keeps polling the meter in the generator view');
  m.value = '6';
  await until(() => dmmState().logging, 'and starts logging there');
  stopDmmLog();
  useDev.setState({ trig: NO_TRIG });
  await stopLoop();
  await link.close();
  useDev.setState({ link: 'disconnected', mode: 'scope', profile: 'DS1052' });
  await freshDmm();
  checks += 4;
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
  checks += 4;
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
  checks += 3;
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
  checks += 21;
}

// A fake from three tables: set-commands change state, `wave` queries are computed, `cfg` are fixed.
function tableDevice(setting: Record<string, (arg: string) => void>, wave: Record<string, () => Answer>, cfg: Record<string, string>) {
  return fakePort((c) => {
    const [cmd, arg] = c.split(' ');
    setting[cmd]?.(arg);
    return wave[c]?.() ?? cfg[c] ?? (c.includes('?') ? 'NAN' : null);
  });
}

// --- scope loop: 0.21.9 reads both channels with one WAV:FRAM? (PEAK when decimated) plus the device's readouts; 0.21.7 never gets a command it doesn't know (-113)
function fakeScope(samples = 65536) { // samples < ACQ:MDEP?: a Roll record still filling
  const w = { star: 1, stop: 0, poin: 0, peak: false, seq: 0, src: 'CHAN1' };
  // Full-window reads (WAV:DATA? with WAV:POIN 0): each is logged; the knobs spoil its reply.
  const reads: { at: number; src: string; star: number; stop: number }[] = [];
  const knob = { seqSkew: 0, short: 0, rail: 128 };
  const trig = 32768; // 100 MSa/s → 1e-8 s; 20 µs/div → 20 000-sample window
  const cfg: Record<string, string> = {
    '*IDN?': IDN, 'TIM:SCAL?': '2e-5', 'ACQ:SRAT?': '1e8', 'ACQ:MDEP?': String(Math.max(samples, 65536)), 'TRIG:POS?': '50',
    'CHAN1:DISP?': '1', 'CHAN2:DISP?': '1', 'CHAN1:PROB?': '1', 'CHAN2:PROB?': '1', 'CHAN1:SCAL?': '1', 'CHAN2:SCAL?': '1',
    'CHAN1:OFFS?': '0', 'CHAN2:OFFS?': '0', 'TRIG:STAT?': 'TD', 'TRIG:SWE?': 'AUTO', 'TRIG:EDGE:SOUR?': 'CHAN1',
    'CHAN1:FCNT?': '1000.5', 'CHAN2:FCNT?': 'NAN', 'ACQ:INT:STAT?': '0,12', 'ACQ:PROG?': '0,7,0,0',
    'WAV:PRE?': `0,0,${samples},1,1e-8,${samples < 65536 ? 0 : -1e-8 * trig},0,0.01,0,128`,
    'WAV:MEAS? SCR': '1000,2,0.7,0.001,0,-1,1,0.7,50,20,NAN,1000.5,2,1,-1,0,EDGE',
  };
  const block = (payload: Uint8Array) => {
    const len = String(payload.length).padStart(9, '0');
    return Uint8Array.from([...enc.encode(`#9${len}`), ...payload, 10]);
  };
  const points = () => {
    const n = (w.stop || samples) - w.star + 1, stride = w.poin && n > w.poin ? Math.ceil(n / w.poin) : 1;
    return { n: Math.ceil(n / stride), stride, peak: w.peak && w.poin > 0 };
  };
  const data = () => {
    const p = points(), bytes = new Uint8Array(p.n * (p.peak ? 2 : 1) - (w.poin ? 0 : knob.short)).fill(128);
    if (!w.poin) { bytes[7] = knob.rail; reads.push({ at: performance.now(), src: w.src, star: w.star, stop: w.stop }); }
    return block(bytes);
  };
  const frame = () => {
    const p = points(), pre = `0,${p.peak ? 1 : 0},${p.n},1,${1e-8 * p.stride},${1e-8 * (w.star - 1 - trig)},0,0.01,0,128`;
    const shown = [1, 2].filter((n) => cfg[`CHAN${n}:DISP?`] === '1');
    if (cfg['TRIG:STAT?'] !== 'STOP') w.seq++; // a held record keeps its sequence
    const head = enc.encode(`${w.seq},${shown.length}\n${shown.map((n) => `CHAN${n},${pre}\n`).join('')}`);
    return block(Uint8Array.from([...head, ...new Uint8Array(shown.length * p.n * (p.peak ? 2 : 1)).fill(128)]));
  };
  const setting: Record<string, (arg: string) => void> = {
    'WAV:SOUR': (a) => (w.src = a), 'WAV:STAR': (a) => (w.star = +a), 'WAV:STOP': (a) => (w.stop = +a),
    'WAV:POIN': (a) => (w.poin = +a), 'WAV:POIN:MODE': (a) => (w.peak = a === 'PEAK'),
  };
  const wave: Record<string, () => Answer> = {
    'WAV:SEQ?': () => String(w.seq + (w.poin ? 0 : knob.seqSkew)), 'WAV:DATA?': data, 'WAV:FRAM?': frame,
  };
  const dev = tableDevice(setting, wave, cfg);
  return { dev, cfg, reads, knob };
}

// The firmware rule a second WAV:PRE? on a channel breaks: it releases that channel's record and
// waits only 1 s for a newer one, so with slow records the data read after it never comes.
function repeatedPre(sent: string[]): number {
  let src = 'CHAN1', bad = 0;
  const pending = new Set<string>();
  for (const c of sent) {
    if (c.startsWith('WAV:SOUR ')) src = c.slice(9);
    else if (c === 'WAV:PRE?') { if (pending.has(src)) bad++; pending.add(src); }
    else if (c === 'WAV:DATA?' || c === 'WAV:FRAM?') pending.clear();
  }
  return bad;
}

async function runScope(fw: string, fft: boolean, samples?: number) {
  const { dev } = fakeScope(samples);
  useDev.setState({ idn: { model: 'DS1052', serial: 'T', fw }, fft });
  await link.open(dev.port);
  runLoop('scope', scopeLoop);
  for (const end = performance.now() + 4000; scopeData.version < 4 && performance.now() < end;) await sleep(50);
  await stopLoop();
  await link.close();
  return dev.written;
}
{
  const sent = await runScope('0.21.9', false);
  const f = scopeData.frames;
  assert.equal(f.length, 2, 'both channels from WAV:FRAM?');
  assert.ok(sent.lastIndexOf('WAV:DATA?') < sent.indexOf('WAV:FRAM?'), 'one per-channel pass for the geometry, then WAV:FRAM? only');
  assert.equal(repeatedPre(sent), 0, 'no second WAV:PRE? on a channel before its data');
  assert.ok(sent.includes('WAV:POIN:MODE PEAK') && f[0].lo && f[1].hi, 'decimated window comes as PEAK pairs');
  assert.ok(sent.includes(`WAV:STAR ${32768 - 10000 + 1}`) && sent.includes(`WAV:STOP ${32768 + 10000}`), 'window cut around the trigger');
  assert.equal(scopeData.meas[0]?.freq, 1000, "device readouts (WAV:MEAS?) reach scopeData");
  assert.deepEqual(useDev.getState().scopeStatus.fcnt.map(String), ['1000.5', 'NaN'], 'counter per channel');
  assert.deepEqual(useDev.getState().scopeStatus.interleave, { active: false, blockers: 12 });
  assert.equal(sent.at(-1), 'WAV:SNAP', 'held frame released on stop');
  assert.equal(sent[0], 'WAV:SEQ?', 'the first settings read holds a record first (cheap reads)');
  assert.ok(!sent.some((c) => /^WAV:(MODE|FORM) /.test(c)), 'no no-op WAV:MODE / WAV:FORM');
  checks += 11;

  const scale = { yinc: 0.01, zero: 0, yref: 128 }, win = { first: 22768, end: 42768, interval: 1e-8 };
  assert.deepEqual(scopeData.frames.map((x) => [x.win, x.scale]), [[win, scale], [win, scale]], 'WAV:FRAM? frames say where they sit and how they scale');

  const fftSent = await runScope('0.21.9', true);
  assert.ok(fftSent.includes('WAV:POIN 1024') && fftSent.includes('WAV:POIN:MODE PEAK') && !fftSent.includes('WAV:POIN 2048'), 'FFT leaves the trace decimation alone');
  assert.ok(scopeData.frames[0].lo && scopeData.frames[1].hi, 'trace frames keep their envelope with FFT on');
  checks += 3;

  const filling = await runScope('0.21.9', false, 788);
  assert.ok(!filling.includes('WAV:FRAM?') && filling.includes('WAV:DATA?'), 'a record short of ACQ:MDEP? never sets the WAV:FRAM? geometry');
  assert.equal(repeatedPre(filling), 0, 'no second WAV:PRE? on a channel before its data (filling record)');
  checks += 2;

  const old = await runScope('0.21.7', false);
  assert.ok(scopeData.frames.length === 2 && old.includes('WAV:DATA?'), '0.21.7: per-channel reads');
  assert.ok(!old.some((c) => /FRAM|POIN:MODE|MEAS\?/.test(c)), '0.21.7 never gets 0.21.9 commands');
  assert.equal(scopeData.meas[0], null, '0.21.7: readouts computed in the browser');
  assert.deepEqual(scopeData.frames[0].win, { first: 22768, end: 42768, interval: 1e-8 }, 'per-channel frames say where they sit');
  assert.deepEqual(scopeData.frames[0].scale, { yinc: 0.01, zero: 0, yref: 128 });
  checks += 5;

  // WAV:STAR/STOP/POIN/POIN:MODE are session variables, each a device pass while capture is paused:
  // stated once per channel on the geometry pass, then FRAM? alone while the window holds.
  const frames = sent.filter((c) => c === 'WAV:FRAM?').length, poin = sent.filter((c) => c === 'WAV:POIN 1024').length;
  assert.ok(frames >= 3 && poin <= 2, `${frames} WAV:FRAM?, ${poin} WAV:POIN 1024`);
  checks++;
}

// --- settings follow the device keys: every 500 ms while they work; under SYST:REM (keys locked) only
// the status is polled, until Remote ends on the device (MENU hold) and the settings are caught up at once
async function scopeReads(cfg: Record<string, string>, ms: number, change?: (c: Record<string, string>) => void) {
  const s = fakeScope();
  Object.assign(s.cfg, cfg);
  useDev.setState({ idn: { model: 'DS1052', serial: 'T', fw: '0.21.9' }, fft: false, remote: false });
  await link.open(s.dev.port);
  runLoop('scope', scopeLoop);
  await sleep(ms);
  const count = (q: string) => s.dev.written.filter((c) => c === q).length;
  const before = { settings: count('CHAN1:SCAL?'), status: count('TRIG:STAT?') };
  change?.(s.cfg);
  return { before, stop: async () => { await stopLoop(); await link.close(); } };
}
{
  const open = await scopeReads({ 'SYST:REM?': '0' }, 2200, (c) => (c['CHAN1:SCAL?'] = '2'));
  assert.ok(open.before.settings >= 3, `keys working: ${open.before.settings} settings reads in 2.2 s`);
  await until(() => useDev.getState().scope.ch[0].vdivMv === 2000, 'a V/div turned on the device keys reaches the app', 1500);
  await open.stop();

  const locked = await scopeReads({ 'SYST:REM?': '1' }, 2200, (c) => { c['SYST:REM?'] = '0'; c['CHAN1:SCAL?'] = '0.5'; });
  assert.equal(useDev.getState().remote, true, 'Remote seen in the status poll');
  assert.equal(locked.before.settings, 1, `locked: ${locked.before.settings} settings reads in 2.2 s, want only the first`);
  assert.ok(locked.before.status >= 3, `locked: status still polled (${locked.before.status})`);
  await until(() => useDev.getState().scope.ch[0].vdivMv === 500 && !useDev.getState().remote, 'Remote ended on the device: settings caught up', 1500);
  await locked.stop();
  checks += 4;
}

// --- FFT data: every sample of the screen window, a second read at most every 500 ms ---------
type Fake = ReturnType<typeof fakeScope>;
type Setup = { fft: boolean; fw?: string; samples?: number; cfg?: Record<string, string> };
async function withScope({ fft, fw = '0.21.9', samples, cfg }: Setup, body: (s: Fake) => Promise<void>) {
  const s = fakeScope(samples);
  Object.assign(s.cfg, cfg);
  useDev.setState({ idn: { model: 'DS1052', serial: 'T', fw }, fft, fftSrc: 0 });
  await link.open(s.dev.port);
  runLoop('scope', scopeLoop);
  try {
    await body(s);
  } finally {
    await stopLoop();
    await link.close();
  }
  assert.equal(repeatedPre(s.dev.written), 0, 'no second WAV:PRE? on a channel before its data (FFT runs)');
  checks++;
}
async function until(cond: () => boolean, what: string, ms = 2000) {
  for (const end = performance.now() + ms; !cond() && performance.now() < end;) await sleep(10);
  assert.ok(cond(), what);
  checks++;
}
const minGap = (reads: Fake['reads']) => Math.min(...reads.slice(1).map((r, i) => r.at - reads[i].at));
const MIN_GAP = 450; // 500 ms, less the fake port's jitter on a loaded CI runner (without the limit: ~15 ms)

await withScope({ fft: false }, async (s) => {
  await sleep(1600);
  assert.deepEqual([s.reads.length, scopeData.fft], [0, null], 'FFT off: no full-window read');
  checks++;
});

scopeData.fft = { ch: 0, seq: 1, xinc: 1, xorig: 0, volts: new Float32Array(1) };
await withScope({ fft: true }, async (s) => {
  assert.equal(scopeData.fft, null, 'a new loop forgets the previous spectrum data');
  await sleep(1600);
  const f = scopeData.fft!;
  assert.ok(f, 'spectrum data arrives');
  assert.ok(s.reads.length >= 3 && minGap(s.reads) >= MIN_GAP, `${s.reads.length} reads, closest ${minGap(s.reads)} ms apart`);
  assert.ok(scopeData.version > 2 * s.reads.length, 'trace frames keep coming between the reads');
  assert.deepEqual([f.ch, f.volts.length, f.screen, f.xinc, f.clipped, f.lo, f.volts[0]], [0, 20000, 20000, 1e-8, false, undefined, 0]);
  assert.ok(Math.abs(f.xorig + 1e-4) < 1e-12, `window starts 10 000 samples before the trigger: ${f.xorig}`);
  assert.ok(s.dev.written.join('|').includes('WAV:POIN 0|WAV:DATA?|WAV:SEQ?'), 'one batch, no preamble');
  let full = false, stale = 0;
  for (const c of s.dev.written) {
    if (c === 'WAV:POIN 0') full = true;
    if (c === 'WAV:POIN 1024') full = false;
    if (c === 'WAV:FRAM?' && full) stale++;
  }
  assert.equal(stale, 0, 'a trace frame after a full-window read states its WAV:POIN again');
  checks += 8;
});

await withScope({ fft: true }, async (s) => {
  await until(() => !!scopeData.fft, 'first read');
  const good = scopeData.fft;
  s.knob.seqSkew = 1; // another record answered
  await sleep(600);
  s.knob.seqSkew = 0;
  s.knob.short = 1; // another length
  await sleep(600);
  assert.equal(scopeData.fft, good, 'a wrong sequence or length is discarded');
  assert.ok(s.reads.length >= 3 && minGap(s.reads) >= MIN_GAP, `discarded reads are not retried early: ${minGap(s.reads)} ms`);
  checks += 2;
  s.knob.short = 0;
  const n = s.reads.length;
  await until(() => s.reads.length > n, 'the next regular read');
  useDev.setState({ fftSrc: 1 });
  await until(() => scopeData.fft?.ch === 1, 'a source change reads at once', 300);
  assert.equal(s.reads.at(-1)!.src, 'CHAN2');
  checks++;
  useDev.setState({ fft: false });
  await until(() => scopeData.fft === null, 'FFT off drops the data');
});

await withScope({ fft: true, cfg: { 'TRIG:STAT?': 'STOP' } }, async (s) => {
  await sleep(1600);
  assert.equal(s.reads.length, 1, 'stopped and unchanged: not read again');
  checks++;
  s.cfg['TIM:SCAL?'] = '1e-5';
  await until(() => scopeData.fft?.volts.length === 10_000, 'stopped, but the window changed: read again');
});

await withScope({ fft: true, samples: 524_288, cfg: { 'TIM:SCAL?': '1e-3' } }, async (s) => {
  await until(() => !!scopeData.fft, 'long window read');
  assert.deepEqual([s.reads[0].star, s.reads[0].stop], [229_377, 294_912], 'the middle 65 536 samples');
  assert.deepEqual([scopeData.fft!.volts.length, scopeData.fft!.screen], [65_536, 524_288]);
  checks += 2;
});

for (const rail of [0, 255]) {
  await withScope({ fft: true }, async (s) => {
    s.knob.rail = rail;
    await until(() => scopeData.fft?.clipped === true, `a byte at ${rail} marks the window clipped`);
  });
}

await withScope({ fft: true, cfg: { 'CHAN1:DISP?': '0' } }, async () => {
  await until(() => scopeData.fft?.ch === 1, 'source off: the other channel');
});

await withScope({ fft: true, fw: '0.21.7' }, async (s) => {
  await until(() => scopeData.fft?.volts.length === 20_000, '0.21.7 reads the full window too');
  assert.ok(!s.dev.written.some((c) => /FRAM|POIN:MODE|MEAS\?/.test(c)), '0.21.7 never gets 0.21.9 commands, FFT on');
  checks++;
});

// --- qualified trigger settings: read only from 0.21.19; older firmware's reads leave them alone ----
{
  const trig = () => useDev.getState().scope.trig;
  const QUAL = /TRIG:(MODE|WHEN|TIME|LEV:)|TRIG:POL/;
  const settingsRead = (s: Fake) => s.dev.written.filter((c) => c === 'TRIG:EDGE:SOUR?').length;
  useDev.setState((st) => ({ scope: { ...st.scope, trig: { ...st.scope.trig, type: 'RUNT', lvLow: 0.25 } } }));
  await withScope({ fft: false, fw: '0.21.14' }, async (s) => {
    await until(() => settingsRead(s) >= 2, '0.21.14: settings read twice');
    assert.ok(!s.dev.written.some((c) => QUAL.test(c)), '0.21.14 never gets a qualified trigger command');
    assert.deepEqual([trig().type, trig().lvLow], ['RUNT', 0.25], 'a settings read keeps the fields it does not read');
    checks += 2;
  });
  const cfg = {
    'TRIG:MODE?': 'SLOP', 'TRIG:WHEN?': 'INS', 'TRIG:TIME:LOW?': '2.5e-4', 'TRIG:TIME:UPP?': '4e-4',
    'TRIG:LEV:LOW?': '5.03974798322e-1', 'TRIG:LEV:HIGH?': '2.01589919329e+0', 'TRIG:EDGE:SLOP?': 'NEG',
  };
  await withScope({ fft: false, fw: '0.21.19', cfg }, async () => {
    await until(() => trig().type === 'SLOP', '0.21.19 reads the trigger type');
    const t = trig();
    assert.deepEqual([t.when, t.tLow, t.tUpp, t.lvLow, t.lvHigh, t.slope], ['INS', 2.5e-4, 4e-4, 0.503974798322, 2.01589919329, 'NEG']);
    checks++;
  });
}

// --- Single, then waiting for a trigger (no frames, so no full settings read): the loop still
// learns the device is in Single, and Run restores Auto first instead of re-arming another single
{
  let swe = 'AUTO'; // the device's sweep: Single is pressed once the loop is running
  const dev = fakePort((c) => ({ '*IDN?': IDN, 'TRIG:STAT?': 'WAIT', 'TRIG:SWE?': swe, 'ACQ:PROG?': '1,9,100,0', 'CHAN1:DISP?': '1', 'SYST:ERR?': '0,"No error"' })[c] ?? (c.includes('?') ? 'NAN' : null));
  useDev.setState({ idn: { model: 'DS1052', serial: 'T', fw: '0.21.9' }, fft: false });
  useDev.getState().patch('scope', { sweep: 'AUTO' });
  useDev.setState({ scopeStatus: { ...useDev.getState().scopeStatus, lastSweep: 'AUTO' } });
  await link.open(dev.port);
  runLoop('scope', scopeLoop);
  await sleep(1500); // past the loop's first full settings read
  swe = 'SING';
  for (const end = performance.now() + 5000; useDev.getState().scope.sweep !== 'SING' && performance.now() < end;) await sleep(50);
  await stopLoop();
  assert.equal(useDev.getState().scope.sweep, 'SING', 'sweep read while waiting');
  assert.equal(useDev.getState().scopeStatus.stat, 'WAIT');
  const from = dev.written.length;
  await scopeRun();
  await link.close();
  const sent = dev.written.slice(from);
  assert.ok(sent.indexOf('TRIG:SWE AUTO') >= 0 && sent.indexOf('TRIG:SWE AUTO') < sent.indexOf('RUN'), `Run after Single: ${sent.join(' | ')}`);
  checks += 3;
}

// --- a slider drag while each batch waits (behind a frame read): one batch in flight, the last value
// sent last, instead of one queued batch per 60 ms, each restarting the device's capture
{
  const dev = fakePort((c) => (c === 'SYST:ERR?' ? { after: 300, reply: '0,"No error"' } : c.includes('?') ? 'NAN' : null));
  useDev.setState({ idn: { model: 'DS1052', serial: 'T', fw: '0.21.9' }, model: 'ZT703S' });
  await link.open(dev.port);
  remote('scope', {}, true); // what the device has: the diff base
  useDev.setState({ link: 'connected' });
  for (let k = 1; k <= 30; k++) {
    useDev.getState().patch('scope', { trig: { ...useDev.getState().scope.trig, level: k / 100 } });
    await sleep(20);
  }
  await sleep(1200);
  const lev = dev.written.filter((c) => c.startsWith('TRIG:EDGE:LEV'));
  assert.ok(lev.length <= 4, `${lev.length} level batches for a 0.6 s drag`);
  assert.equal(lev.at(-1), 'TRIG:EDGE:LEV 0.3', 'the final value is sent');
  checks += 2;

  const s0 = useDev.getState().scope;
  remote('scope', { ...s0, trig: { ...s0.trig } }, true);
  assert.equal(useDev.getState().scope, s0, 'an unchanged readback keeps the slice (no re-render)');
  checks++;
  useDev.setState({ link: 'disconnected' });

  // *OPC? waits for the ZT706S module's acknowledge; the ZT703S's own DAC needs no extra round trip.
  for (const model of ['ZT706S', 'ZT703S'] as const) {
    useDev.setState({ model });
    const from = dev.written.length;
    await ctl(['SOUR:FREQ 100']);
    assert.equal(dev.written.slice(from).includes('*OPC?'), model === 'ZT706S', `${model}: *OPC? after a generator command`);
  }
  checks += 2;
  await link.close();
}

// --- Bode sweep: whole records from a fresh acquisition, slow records waited for, generator stop ---
// The generator plays 0.1 % above the request; CH2 = CH1 at −6 dB, −45°. Each CH1 WAV:PRE? is a newer
// record (the firmware's repeated PRE?), CH2's reads the same one. `nanAt`: the first two PRE? after that
// frequency set answer NAN; `stuckAt`: all of them; `outOffAt`: that OUTP? query reads 0; `amp`: volts
// peak per channel; `saved`: the V/div CHAN1:SCAL? reports before the sweep.
function fakeBode() {
  const st = { freq: 1000, tb: 1e-3, vd: [1, 1], amp: [1, 0.5], saved: '1', src: 1, seq: 0, nan: 0, nanAt: 0, stuckAt: 0, outOffAt: 0, outQ: 0, freqSets: 0, star: [] as string[] };
  const xinc = () => (20 * st.tb) / 65536;
  const cfg: Record<string, string> = {
    '*IDN?': 'OpenOSC,DS1052,T,0.21.14', '*OPC?': '1', 'SYST:ERR?': '0,"No error"', 'TIM:SCAL?': '0.001', 'TIM:OFFS?': '0',
    'TRIG:SWE?': 'AUTO', 'TRIG:STAT?': 'TD', 'TRIG:EDGE:SOUR?': 'CHAN1', 'CHAN1:DISP?': '1', 'CHAN2:DISP?': '0',
    'CHAN2:SCAL?': '2', 'CHAN1:OFFS?': '0', 'CHAN2:OFFS?': '0', 'CHAN1:PROB?': '1', 'CHAN2:PROB?': '1',
    'CHAN1:COUP?': 'DC', 'CHAN2:COUP?': 'DC', 'ACQ:ROLL?': '1', 'ACQ:MDEP?': '2.58048e+5',
    'TRIG:EDGE:SLOP?': 'POS', 'TRIG:EDGE:NREJ?': '1', 'TRIG:EDGE:LEV?': '1.44375e+0', 'TRIG:MODE?': 'RUNT',
  };
  const data = () => {
    const f = st.freq * 1.001, ch = st.src, yinc = st.vd[ch - 1] / 25, amp = st.amp[ch - 1], ph = ch === 1 ? 0 : -Math.PI / 4;
    const b = Uint8Array.from({ length: 65536 }, (_, i) => Math.max(0, Math.min(255, 128 + Math.round((amp * Math.cos(2 * Math.PI * f * i * xinc() + ph)) / yinc))));
    return Uint8Array.from([...enc.encode('#565536'), ...b, 10]);
  };
  const setting: Record<string, (arg: string) => void> = {
    'SOUR:FREQ': (a) => { st.freq = +a; if (++st.freqSets === st.nanAt) st.nan = 2; },
    'TIM:SCAL': (a) => (st.tb = +a), 'CHAN1:SCAL': (a) => (st.vd[0] = +a), 'CHAN2:SCAL': (a) => (st.vd[1] = +a),
    'WAV:SOUR': (a) => (st.src = +a.slice(4)), 'WAV:STAR': (a) => st.star.push(a),
  };
  const pre = () => {
    if (st.freqSets === st.stuckAt || st.nan-- > 0) return 'NAN';
    if (st.src === 1) st.seq++;
    return `0,0,65536,1,${xinc()},0,0,${st.vd[st.src - 1] / 25},0,128`;
  };
  const wave: Record<string, () => Answer> = {
    'CHAN1:SCAL?': () => st.saved, 'WAV:PRE?': pre, 'WAV:SEQ?': () => String(st.seq), 'WAV:DATA?': data, 'OUTP?': () => (++st.outQ === st.outOffAt ? '0' : '1'),
  };
  const dev = tableDevice(setting, wave, cfg);
  return { dev, st };
}
const near = (got: number, want: number, tol: number, what: string) => assert.ok(Math.abs(got - want) <= tol, `${what}: got ${got}, want ${want} ± ${tol}`);
async function runBode(setup: (st: ReturnType<typeof fakeBode>['st']) => void, storeTb = 15, fw = '0.21.14') {
  const { dev, st } = fakeBode();
  setup(st);
  useDev.setState({ idn: { model: 'DS1052', serial: 'T', fw }, model: 'ZT703S', profile: 'DS1052', error: null });
  useDev.getState().patch('scope', { tb: storeTb });
  useDev.getState().patch('bode', { start: 1000, stop: 10_000, ppd: 2 }); // 1 k, 3.16 k, 10 k
  const ats: (number | null)[] = []; // every frequency the view was told is being measured
  const unsub = useDev.subscribe((s, prev) => void (s.bode.at !== prev.bode.at && ats.push(s.bode.at)));
  await link.open(dev.port);
  await bodeSweep();
  await link.close();
  unsub();
  return { sent: dev.written, st, ats, points: useDev.getState().bode.points, error: useDev.getState().error };
}
{
  const r = await runBode((st) => (st.nanAt = 2)); // the 2nd point's first two PRE? answer NAN
  assert.equal(r.points.length, 3, `points: ${JSON.stringify(r.points)} ${r.error}`);
  for (const p of r.points) {
    near(p.db, -6.02, 0.1, 'Bode gain');
    near(p.ph, -45, 0.5, 'Bode phase');
  }
  [1000, 10 ** 3.5, 10_000].forEach((f, i) => near(r.points[i].f, f * 1.001, f * 1e-4, 'Bode point at the played frequency'));
  assert.ok(r.st.star.every((a) => a === '1'), `whole records only: WAV:STAR ${r.st.star.join(',')}`);
  assert.ok(r.sent.includes('CHAN2:SCAL 0.5'), 'CH2 (0.5 V on the 1 V/div start) ranged down');
  assert.ok(!r.sent.some((c) => c.startsWith('TRIG:MODE')), '0.21.14: no TRIG:MODE, setup or restore');
  const tail = r.sent.slice(r.sent.lastIndexOf('WAV:DATA?'));
  for (const c of ['ACQ:ROLL ON', 'ACQ:MDEP 262144', 'CHAN1:COUP DC', 'CHAN2:DISP OFF', 'CHAN2:SCAL 2']) assert.ok(tail.includes(c), `restored ${c}`);
  const sweep = r.sent.slice(0, r.sent.lastIndexOf('WAV:SNAP')); // before the restore
  assert.equal(sweep.filter((c) => c === 'TIM:OFFS 0').length, 1, 'TIM:OFFS once, at setup');
  assert.ok(!sweep.includes('*OPC?'), 'ZT703S: no *OPC? per point');
  assert.equal(r.ats.at(-1), null, 'no point being measured after the sweep');
  [1000, 10 ** 3.5, 10_000].forEach((f, i) => near(r.ats[i] ?? NaN, f, 1e-6, 'point being measured, in plan order'));
  checks += 7;

  const fast = await runBode((st) => (st.nanAt = 2), 6); // Scope screen last at 1 µs/div
  assert.deepEqual(fast.points, r.points, 'the Scope screen\'s timebase changes nothing');
  // Whatever V/div the scope was left at, the sweep starts from its own and measures the same.
  for (const left of ['0.02', '10']) {
    const other = await runBode((st) => { st.nanAt = 2; st.saved = left; });
    assert.deepEqual(other.points, r.points, `scope left at ${left} V/div changes nothing`);
  }
  checks += 4;

  // 0.21.19 left in Runt: Edge before any channel change, Runt back after the channels and the level.
  const runt = await runBode((st) => (st.nanAt = 2), 15, '0.21.19');
  const setup = runt.sent.slice(0, runt.sent.indexOf('WAV:SNAP')), back = runt.sent.slice(runt.sent.lastIndexOf('WAV:SNAP'));
  const first = (list: string[], re: RegExp) => list.findIndex((c) => re.test(c));
  assert.ok(first(setup, /^TRIG:MODE EDGE$/) >= 0 && first(setup, /^TRIG:MODE EDGE$/) < first(setup, /^CHAN\d:(SCAL|OFFS) /), 'Edge before the first channel change');
  assert.ok(first(back, /^TRIG:MODE RUNT$/) > back.findLastIndex((c) => /^CHAN\d:(SCAL|OFFS) /.test(c)), 'Runt restored after the channels');
  assert.ok(back.includes('TRIG:EDGE:LEV 1.44375'), 'the edge level restored');
  assert.deepEqual(runt.points, r.points, 'same result as on 0.21.14');
}
{
  const r = await runBode((st) => (st.stuckAt = 3)); // SOUR:FREQ #1 is the setup, #3 the 2nd point
  assert.equal(r.points.length, 2, 'a point with no record before its deadline is skipped');
  assert.match(r.error ?? '', /1 point\(s\) skipped/);
  assert.equal(useDev.getState().bode.running, false);
  checks += 3;
}
{
  const r = await runBode((st) => (st.outOffAt = 3));
  assert.equal(r.points.length, 2, 'the point measured with the output off is dropped, earlier ones stay');
  assert.match(r.error ?? '', /generator output turned off/);
  assert.ok(r.sent.lastIndexOf('ACQ:MDEP 262144') > r.sent.lastIndexOf('WAV:DATA?'), 'restore still sent');
  assert.equal(r.ats.at(-1), null, 'generator stop: no point being measured');
  near(r.ats.at(-2) ?? NaN, 10_000, 1e-6, 'generator stop: the point with the output off was the last measured');
  checks += 5;
}

{
  // A silent channel jumps down; clipping climbs one step per record, and the longest climb (20 mV → 10 V,
  // 10 steps + the measurement) must not use up the first point.
  const silent = await runBode((st) => (st.amp[1] = 0.001)); // grounded or deep-stopband CH2: 1 V → 20 mV/div
  assert.equal(silent.points.length, 3, `silent CH2: ${silent.points.length} points, ${silent.error}`);
  const climb = await runBode((st) => (st.amp = [30, 15])); // 60 Vpp input: climbs from the 1 V/div start to 10 V/div
  assert.equal(climb.points.length, 3, `60 Vpp input: ${climb.points.length} points, ${climb.error}`);
  checks += 2;
}

{
  // Stop while a point waits for a record that never comes: the wait ends at once, nothing counts as skipped.
  // Stop only asks: the sweep owns the device (panel and mode tabs locked) until it has restored it.
  const t0 = performance.now();
  let heldAfterStop: boolean | undefined;
  setTimeout(() => { bodeStop(); heldAfterStop = useDev.getState().bode.running; }, 300);
  const r = await runBode((st) => (st.stuckAt = 2));
  assert.ok(performance.now() - t0 < 1500, `stop took ${Math.round(performance.now() - t0)} ms`);
  assert.equal(heldAfterStop, true, 'still running right after Stop');
  assert.equal(useDev.getState().bode.running, false, 'released once the sweep ended');
  assert.equal(r.error, null, 'a stopped point is not reported as skipped');
  assert.ok(r.sent.includes('ACQ:MDEP 262144'), 'restore sent after stop');
  assert.equal(r.ats.at(-1), null, 'stop: no point being measured');
  const again = await runBode(() => {});
  assert.equal(again.points.length, 3, `a stop does not carry into the next sweep: ${again.points.length} points`);
  checks += 7;
}

// --- firmware below FW.min or unreadable: nothing after identification until the user answers -----
{
  const ID_BATCH = ['*IDN?', '*CLS', 'SOUR:VOLT?', 'SYST:ERR?'];
  const meter = (fw: string) => {
    const dev = fakePort((c) => (c === '*IDN?' ? `OpenOSC,DS1052,TEST0001,${fw}` : c === 'SYST:ERR?' ? '-241,"Hardware missing"' : c.includes('?') ? '0' : null));
    (dev.port as unknown as { getInfo: () => SerialPortInfo }).getInfo = () => ({ usbVendorId: 0x0483, usbProductId: 0x572a });
    Object.defineProperty(navigator, 'serial', { configurable: true, value: { getPorts: async () => [dev.port], requestPort: async () => dev.port } });
    return dev;
  };
  // gen mode on the scope profile: connect reads the generator but starts no instrument loop.
  const connectTo = (fw: string) => {
    const dev = meter(fw);
    useDev.setState({ link: 'disconnected', mode: 'gen', fwWarn: null, error: null });
    return { dev, done: connect() };
  };
  const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await sleep(5); };
  const within = (p: Promise<unknown>, what: string) => Promise.race([p, sleep(3000).then(() => assert.fail(`${what}: connect never returned`))]);

  const old = connectTo('0.20.9');
  await until(() => useDev.getState().fwWarn !== null);
  assert.equal(useDev.getState().fwWarn, '0.20.9', 'dialog names the firmware');
  await sleep(50);
  assert.deepEqual(old.dev.written, ID_BATCH, 'nothing sent past identification while the dialog waits');
  answerFw(true);
  await old.done;
  assert.equal(useDev.getState().link, 'connected', 'Connect anyway connects');
  assert.ok(old.dev.written.includes('SYST:REM?'), 'and starts talking to the meter');
  await disconnect();
  checks += 4;

  const declined = connectTo('');
  await until(() => useDev.getState().fwWarn !== null);
  assert.equal(useDev.getState().fwWarn, '', 'unreadable version asks too');
  answerFw(false);
  await declined.done;
  assert.equal(useDev.getState().link, 'disconnected', 'Disconnect closes');
  assert.deepEqual(declined.dev.written, ID_BATCH, 'Disconnect sends nothing more');
  checks += 3;

  const pulled = connectTo('0.21.3');
  await until(() => useDev.getState().fwWarn !== null);
  pulled.dev.drop();
  await within(pulled.done, 'cable pulled at the dialog');
  assert.equal(useDev.getState().fwWarn, null, 'a lost cable closes the dialog');
  assert.equal(useDev.getState().link, 'disconnected');
  answerFw(true); // a late click on a dialog that is gone
  await sleep(50);
  assert.deepEqual(pulled.dev.written, ID_BATCH, 'a late Connect anyway starts nothing');
  checks += 3;

  const fine = connectTo('0.21.19');
  await fine.done;
  assert.equal(useDev.getState().fwWarn, null, 'supported firmware: no dialog');
  assert.equal(useDev.getState().link, 'connected');
  await disconnect();
  checks += 2;
}

// --- no device plugged in: the desktop shell answers '' (Chromium: "No port selected"). A browser
// user cancelled the picker and hears nothing; the desktop has no picker, so it says no device ---
{
  const notFound = Object.assign(new Error('No port selected by the user.'), { name: 'NotFoundError' });
  Object.defineProperty(navigator, 'serial', { configurable: true, value: { getPorts: async () => [], requestPort: async () => { throw notFound; } } });
  const tryWith = async (ua: string) => {
    Object.defineProperty(navigator, 'userAgent', { configurable: true, value: ua });
    useDev.setState({ link: 'disconnected', error: null });
    await connect();
    return useDev.getState();
  };
  const browser = await tryWith('Mozilla/5.0 Chrome/150.0 Safari/537.36');
  assert.equal(browser.link, 'disconnected');
  assert.equal(browser.error, null, 'browser: a cancelled picker stays quiet');
  const desk = await tryWith('Mozilla/5.0 LZOpenOSCDesk/0.3.0 Chrome/156.0 Electron/45.5.0 Safari/537.36');
  assert.equal(desk.link, 'disconnected');
  assert.match(desk.error ?? '', /No ZT703S\/ZT706S found on USB/, 'desktop: says no device was found');
  delete (navigator as unknown as Record<string, unknown>).userAgent;
  useDev.setState({ error: null });
  checks += 4;
}

// --- decoder loop: NAN while there is no result (then *CLS), the CSV fetched once per result and again
// only for a new one (here: the same record re-decoded, revision 2); a busy export (-200) is asked
// again, and the CSV goes once the device has no result ---------------------------------------------
{
  const csv = enc.encode(readFileSync(new URL('../test/fixtures/DEC00001-dmx512.csv', import.meta.url), 'utf8'));
  const head = enc.encode(`#${String(csv.length).length}${csv.length}`);
  const block = new Uint8Array([...head, ...csv, 0x0a]);
  let polls = 0, revision = 1, gone = false, busy = true, lastErr = '0,"No error"';
  const res = () => (gone || polls < 2 ? 'NAN' : polls < 3 ? `decoding,DMX512,0,0,0,0,0,0,32768,2,13474,0,1072,0x834A0BE5,0x7AF1BF07,100000000,31,${revision}`
    : `done,DMX512,3,0,0,0,0,32768,32768,2,13474,1146334648,1072,0x834A0BE5,0x7AF1BF07,100000000,31,${revision}`);
  const data = () => {
    if (busy) { busy = false; lastErr = '-200,"Execution error"'; return 'NAN'; }
    lastErr = '0,"No error"';
    return block;
  };
  const dev = fakePort((c) => {
    if (c === 'DEC:STAT?') { polls++; return '1'; }
    if (c === 'SYST:ERR?') { const e = lastErr; lastErr = '0,"No error"'; return e; }
    if (c === 'DEC:UART:BAUD?') { lastErr = '-113,"Undefined header"'; return 'NAN'; } // the setup probe, as 0.21.19 answers it
    return c === 'DEC:PROT?' ? 'DMX512' : c === 'DEC:RES?' ? res() : c === 'DEC:DATA?' ? data() : null;
  });
  const fetches = () => dev.written.filter((c) => c === 'DEC:DATA?').length;
  await link.open(dev.port);
  runLoop('decode', decodeLoop);
  await until(() => decodeData.csv !== null, 'the CSV arrives once the result is done', 8000);
  assert.deepEqual([decodeData.protocol, decodeData.result?.status, decodeData.csv?.events.length, decodeData.raw.length, decodeData.error], ['DMX512', 'done', 3, csv.length, ''], 'decoder state and raw CSV');
  assert.equal(fetches(), 2, 'a busy export (-200) is asked again on the next pass');
  assert.equal(useDev.getState().decodeRev, decodeData.version, 'the store follows decodeData');
  await sleep(1500);
  assert.equal(fetches(), 2, 'one DEC:DATA? for one result');
  revision = 2;
  await until(() => fetches() === 3, 'a re-decode is fetched again', 3000);
  gone = true;
  await until(() => decodeData.csv === null, 'no result: the old CSV goes', 3000);
  await stopLoop();
  await link.close();
  const first = dev.written.indexOf('DEC:RES?');
  assert.equal(dev.written[first + 1], '*CLS', 'DEC:RES? is followed by *CLS (NAN queues -230)');
  checks += 6;
}

// --- Files: MMEM:CAT? paging with a -223 skip, a block download with gunzip, a delete refused with -221
{
  // 5 files; the third name is "too long", so the page starting at 2 comes back empty and queues -223.
  const names = ['A.PNG', 'B,1.PNG', 'LONG.PNG', 'D.PNG', 'E.PNG'];
  const gz = new Uint8Array(gzipSync(Buffer.from('# OpenOSC CSV 1\r\n')));
  let err = '0,"No error"';
  const dev = fakePort((c) => {
    if (c === '*CLS') { err = '0,"No error"'; return null; }
    if (c === 'SYST:ERR?') { const e = err; err = '0,"No error"'; return e; }
    const cat = c.match(/^MMEM:CAT\? "SCREENSHOTS",(\d+)$/);
    if (cat) {
      const start = +cat[1];
      if (start === 2) { err = '-223,"Too much data"'; return '5,0'; }
      const page = names.slice(start, Math.min(start + 2, start < 2 ? 2 : 5));
      return `5,${page.length}${page.map((n) => `,"${n}",${n.length}`).join('')}`;
    }
    if (c === 'MMEM:DATA? "CAPTURES/CAP00001.CSV.GZ"') return Uint8Array.from([...enc.encode(`#2${gz.length}`), ...gz, 10]);
    if (c.startsWith('MMEM:DATA?')) { err = '-256,"File name not found"'; return 'NAN'; }
    if (c.startsWith('MMEM:DEL')) { err = '-221,"Settings conflict"'; return null; }
    return null;
  });
  await link.open(dev.port);
  const list = await listFolder('SCREENSHOTS');
  assert.deepEqual(list?.map((e) => e.name), ['A.PNG', 'B,1.PNG', 'D.PNG', 'E.PNG'], 'listFolder pages through and skips the -223 name');
  assert.deepEqual(dev.written.filter((c) => c.startsWith('MMEM:CAT?')).map((c) => c.split(',').at(-1)), ['0', '2', '3'], 'listFolder starts: 0, then +2, the skip +1');
  const bytes = await readFile('CAPTURES', 'CAP00001.CSV.GZ', gz.length);
  assert.equal(dec.decode((await gunzip(bytes!))!), '# OpenOSC CSV 1\r\n', 'readFile returns the block; gunzip restores the CSV');
  const errsBefore = useDev.getState().errors;
  assert.equal(await readFile('CAPTURES', 'NOPE.CSV', 10), null, 'readFile: NAN reply is a failure');
  assert.equal(await deleteFile('CAPTURES', 'CAP00001.CSV.GZ'), false, 'deleteFile: -221 is a failure');
  assert.match(useDev.getState().error ?? '', /file in use/, 'deleteFile: -221 says the file is in use');
  assert.equal(useDev.getState().errors, errsBefore + 2, 'one error each');
  assert.equal(await gunzip(Uint8Array.from([1, 2, 3])), null, 'gunzip: not gzip is null');
  await link.close();
  checks += 8;
}

// --- agent tools (MCP, #91): calls run on the app's link and store, report what they sent, obey the lock
{
  let freq = '1000';
  const dev = fakePort((c) => {
    if (c === 'SYST:ERR?') return '0,"No error"';
    if (c === '*IDN?') return IDN;
    if (c.startsWith('SOUR:FREQ ')) { freq = c.slice(10); return null; }
    if (c === 'SOUR:FREQ?') return freq;
    if (c === 'SOUR:FUNC?') return 'SIN';
    if (c === 'OUTP?') return '0';
    return c.includes('?') ? 'NAN' : null;
  });
  const body = (r: { content: { type: string; text?: string }[] }) => JSON.parse(r.content[0].text!);
  useDev.setState({ link: 'disconnected' });
  const off = await runTool('identify', {});
  assert.equal(body(off).link, 'disconnected', 'identify answers without a device');
  const none = await runTool('scpi', { command: '*IDN?' });
  assert.ok(none.isError && /not connected/.test(none.content[0].text!), 'a device tool without a device is a clear error');

  await link.open(dev.port);
  useDev.setState({ link: 'connected', profile: 'DS1052', model: 'ZT703S', mode: 'gen', idn: { model: 'DS1052', serial: 'T', fw: '0.21.19' } });
  const q = await runTool('scpi', { command: '*IDN?' });
  assert.deepEqual([q.isError, body(q).sent, body(q).reply, body(q).ok], [undefined, ['*CLS', '*IDN?', 'SYST:ERR?'], IDN, true], 'scpi: a query, its exact lines and reply');
  const n = dev.written.length;
  const w = await runTool('scpi', { command: 'TIM:SCAL 0.001' });
  assert.ok(w.isError && /allow_write/.test(w.content[0].text!), 'scpi: a write needs allow_write');
  const del = await runTool('scpi', { command: '*CLS;mmem:del "LOGS/SES00001.CSV"', allow_write: true });
  assert.ok(del.isError && /refused/.test(del.content[0].text!), 'scpi: MMEM:DEL hidden after ; is refused');
  assert.equal(dev.written.length, n, 'refused calls send nothing');

  useAgent.setState({ locked: true });
  const locked = await runTool('generator_set', { freq_hz: 2000 });
  assert.ok(locked.isError && /blocked/.test(locked.content[0].text!), 'locked: a generator change fails');
  const lockedRaw = await runTool('scpi', { command: 'RUN', allow_write: true });
  assert.ok(lockedRaw.isError && /blocked/.test(lockedRaw.content[0].text!), 'locked: a raw write fails');
  const lockedRead = await runTool('scpi', { command: '*IDN?' });
  assert.equal(lockedRead.isError, undefined, 'locked: a query still works');
  useAgent.setState({ locked: false });
  const on = await runTool('generator_set', { output: true });
  assert.ok(on.isError && /confirm:true/.test(on.content[0].text!), 'generator output on needs confirm');
  assert.ok(!dev.written.slice(n).some((c) => c.startsWith('SOUR') || c.startsWith('OUTP ') || c === 'RUN'), 'nothing reached the device meanwhile');

  const g = await runTool('generator_set', { freq_hz: 2000 });
  assert.deepEqual([g.isError, body(g).sent, body(g).readback['SOUR:FREQ?'], useDev.getState().gen.freq], [undefined, ['*CLS', 'SOUR:FREQ 2000', 'SYST:ERR?'], '2000', 2000], 'generator_set: through the store diff, exact lines and readback');
  const high = await runTool('generator_set', { freq_hz: 5e6 });
  assert.ok(high.isError && /SIN on the ZT703S plays/.test(high.content[0].text!), 'generator_set: above the model limit is refused');
  const amp = await runTool('generator_set', { amp_v: 2 });
  assert.ok(amp.isError && /no amplitude/.test(amp.content[0].text!), 'generator_set: no amplitude on the ZT703S');
  const dmm = await runTool('dmm_read', {});
  assert.ok(dmm.isError && /set_mode dmm/.test(dmm.content[0].text!), 'dmm_read in the scope profile says what to do');
  const bad = await runTool('set_mode', { mode: 'bode' });
  assert.ok(bad.isError && /one of dmm, scope/.test(bad.content[0].text!), 'arguments are validated before anything runs');
  const p = await runTool('interpret', { protocol: 'visca', hex: '81 01 04 00 02 FF' });
  assert.ok(!p.isError && body(p).total === 1, 'interpret runs without the device');

  const log = useAgent.getState().log;
  assert.equal(log[0].tool, 'interpret', 'the log has the newest call first');
  assert.deepEqual(log.find((e) => e.tool === 'generator_set' && !e.error)?.sent, ['*CLS', 'SOUR:FREQ 2000', 'SYST:ERR?'], 'the log keeps what a call sent');
  assert.ok(useAgent.getState().clientSeen && useAgent.getState().lastCallAt > 0, 'a call marks the agent as seen');
  await link.close();
  useDev.setState({ link: 'disconnected' });
  checks += 21;
}

// --- decoder_setup (#104): 0.21.19 refuses DEC: settings (-113) and the tool sends none; firmware with the
// setter gets only the changed lines, the protocol last, one SYST:ERR? each; a refusal stops the batch ---
{
  const DEFAULTS: Record<string, string> = {
    'DEC:STAT': '0', 'DEC:PROT': 'OFF', 'DEC:THR:CHAN1': '1.650', 'DEC:THR:CHAN2': '1.650', 'DEC:HYST:MODE': 'AUTO', 'DEC:HYST': '0.200',
    'DEC:UART:BAUD': '115200', 'DEC:UART:BITS': '8', 'DEC:UART:PAR': 'NONE', 'DEC:UART:STOP': '1', 'DEC:UART:BITO': 'LSBF',
    'DEC:RS485:SOUR': 'DIFF', 'DEC:RS485:POL': 'NORM', 'DEC:RS485:THR': '0.000',
  };
  let setter = false, refuse = '';
  const state = { ...DEFAULTS }, OK = '0,"No error"';
  const queue: string[] = []; // the error queue, newest last; SYST:ERR? reads the oldest
  const dev = fakePort((c) => {
    switch (c) {
      case '*CLS': queue.length = 0; return null;
      case 'SYST:ERR?': return queue.shift() ?? OK;
      case 'DEC:RES?': queue.push('-230,"Data corrupt or stale"'); return 'NAN';
    }
    const [head, arg] = c.split(' ');
    if (head.endsWith('?')) {
      const k = head.slice(0, -1);
      if (k === 'DEC:STAT' || k === 'DEC:PROT') return state[k];
      if (!setter || !(k in state)) { queue.push('-113,"Undefined header"'); return 'NAN'; }
      return state[k];
    }
    if (!setter) { queue.push('-113,"Undefined header"'); return null; }
    if (head === refuse) { queue.push('-222,"Data out of range"'); return null; }
    if (head === 'DEC:PROT') Object.assign(state, arg === 'OFF' ? { 'DEC:STAT': '0', 'DEC:PROT': 'OFF' } : { 'DEC:STAT': '1', 'DEC:PROT': arg });
    else state[head] = arg;
    return null;
  });
  const body = (r: { content: { type: string; text?: string }[] }) => JSON.parse(r.content[0].text!);
  await link.open(dev.port);
  useDev.setState({ link: 'connected', profile: 'DS1052', model: 'ZT703S', mode: 'decode', idn: { model: 'DS1052', serial: 'T', fw: '0.21.19' } });
  const old = await runTool('decoder_setup', { preset: 'sony9' });
  assert.ok(old.isError && /0\.21\.19\) cannot set up the decoder/.test(old.content[0].text!), 'decoder_setup on 0.21.19: a clear refusal');
  assert.ok(!dev.written.some((c) => /^DEC:\S+ /.test(c)), 'decoder_setup on 0.21.19: no DEC: write was sent');
  assert.equal(decodeData.setup, false, 'probe on 0.21.19: read-only');

  setter = true;
  useDev.setState({ idn: { model: 'DS1052', serial: 'T', fw: '0.21.19' } }); // a new connection: probed again
  useAgent.setState({ locked: true });
  const locked = await runTool('decoder_setup', { preset: 'sony9' });
  assert.ok(locked.isError && /blocked/.test(locked.content[0].text!), 'decoder_setup: blocked by the lock');
  useAgent.setState({ locked: false });
  const n = dev.written.length;
  const sony = await runTool('decoder_setup', { preset: 'sony9' });
  assert.equal(sony.isError, undefined, `decoder_setup sony9: ${sony.content[0].text}`);
  assert.equal(decodeData.setup, true, 'probe with the setter: setup supported');
  assert.deepEqual(body(sony).sent, ['*CLS', 'DEC:UART:BAUD 38400', 'SYST:ERR?', 'DEC:UART:PAR ODD', 'SYST:ERR?', 'DEC:PROT RS485', 'SYST:ERR?'], 'decoder_setup: the exact lines, protocol last');
  assert.deepEqual([body(sony).readback.protocol, body(sony).readback.on, body(sony).readback.baud, body(sony).readback.parity], ['RS485', true, 38400, 'ODD'], 'decoder_setup: the readback');
  assert.ok(dev.written.slice(n).includes('DEC:UART:BAUD?'), 'decoder_setup reads the device before the diff');
  const same = await runTool('decoder_setup', { preset: 'sony9' });
  assert.deepEqual([same.isError, body(same).commands], [undefined, []], 'decoder_setup: nothing to send when the device has it');
  refuse = 'DEC:UART:BAUD';
  const bad = await runTool('decoder_setup', { protocol: 'RS485', baud: 9600, parity: 'EVEN', on: false });
  assert.ok(bad.isError && /DEC:UART:BAUD 9600 refused \(-222\)/.test(bad.content[0].text!), 'decoder_setup: the refused line and its error');
  assert.ok(!dev.written.includes('DEC:UART:PAR EVEN'), 'decoder_setup: nothing after a refusal');
  assert.equal(dev.written.filter((c) => c === 'DEC:PROT OFF').length, 1, 'decoder_setup: switching off went first');
  // A reconnect to 0.21.19 after a setter firmware: the old answer is dropped and nothing is written blind.
  setter = false; refuse = '';
  useDev.setState({ idn: { model: 'DS1052', serial: 'T', fw: '0.21.19' } });
  const before = dev.written.length;
  await assert.rejects(applySetup({ protocol: 'UART', on: true, baud: 9600 }), /does not take decoder settings/, 'applySetup after a reconnect: probes again and refuses');
  assert.ok(!dev.written.slice(before).some((c) => /^DEC:\S+ /.test(c)), 'applySetup after a reconnect: no DEC: write was sent');
  assert.equal(decodeData.setup, false, 'applySetup after a reconnect: the new probe answered');
  await link.close();
  useDev.setState({ link: 'disconnected' });
  checks += 15;
}

// --- binary lines (#88): a block is written verbatim and is never a query, whatever its bytes ------
// A byte-level fake: an IEEE '#<d><len>' header is followed by <len> raw bytes and the newline, as the
// firmware parser reads MMEM:UPL:DATA.
// The firmware's way: up to a newline, unless a '#' comes first, whose block is then read by length.
function takeCmd(buf: Uint8Array): { cmd: string; block?: Uint8Array; end: number } | null {
  const nl = buf.indexOf(0x0a), hash = buf.indexOf(0x23);
  if (hash < 0 || (nl >= 0 && nl < hash)) return nl < 0 ? null : { cmd: dec.decode(buf.subarray(0, nl)), end: nl + 1 };
  const start = hash + 2 + buf[hash + 1] - 48;
  const len = +dec.decode(buf.subarray(hash + 2, start));
  if (buf.length < start + len + 1) return null; // the rest of the block is still on its way
  return { cmd: dec.decode(buf.subarray(0, hash)), block: buf.slice(start, start + len), end: start + len + 1 };
}

function blockPort(answer: (cmd: string, block?: Uint8Array) => string | null) {
  let out!: ReadableStreamDefaultController<Uint8Array>;
  let buf = new Uint8Array(0);
  const written: { cmd: string; block?: Uint8Array }[] = [];
  const parse = () => {
    for (let next = takeCmd(buf); next; next = takeCmd(buf)) {
      buf = buf.slice(next.end);
      written.push(next);
      const a = answer(next.cmd, next.block);
      if (a !== null) out.enqueue(enc.encode(a + '\n'));
    }
  };
  const port = {
    readable: new ReadableStream<Uint8Array>({ start(c) { out = c; } }),
    writable: new WritableStream<Uint8Array>({
      write(chunk) { const b = new Uint8Array(buf.length + chunk.length); b.set(buf); b.set(chunk, buf.length); buf = b; parse(); },
    }),
    open: async () => {},
    close: async () => {},
    getInfo: () => ({}),
  };
  return { port: port as unknown as SerialPort, written };
}

{
  const nasty = enc.encode('?\n?#15\nA?\n'); // '?' and newlines inside the block
  const dev = blockPort((c, b) => (b ? null : c.endsWith('?') ? c.slice(0, -1).toLowerCase() : null));
  const l = new Link();
  await l.open(dev.port);
  const r = await l.run(['A?', uploadLine('X.OSC', 0, nasty), 'B?', uploadLine('X.OSC', nasty.length, nasty), 'C?']);
  assert.deepEqual(r.map((x) => x.text), ['a', 'b', 'c'], 'binary lines: no reply expected, none shifted');
  assert.deepEqual(dev.written.filter((w) => w.block).map((w) => [w.cmd, [...w.block!]]), [
    ['MMEM:UPL:DATA "X.OSC",0,', [...nasty]], [`MMEM:UPL:DATA "X.OSC",${nasty.length},`, [...nasty]],
  ], 'binary lines: blocks arrive whole, in order');
  checks += 2;
  await l.close();
}

// --- uploadImage: one round trip per block, -200 retried, END? checked against the file's CRC ---------
{
  const image = Uint8Array.from({ length: 1300 }, (_, i) => (i * 31) & 0xff);
  let file = new Uint8Array(0), busyOnce = true, err = '0,"No error"';
  const dev = blockPort((c, b) => {
    if (c === 'SYST:ERR?') { const e = err; err = '0,"No error"'; return e; }
    if (c === '*CLS') { err = '0,"No error"'; return null; }
    if (b) {
      const off = +c.match(/,(\d+),$/)![1];
      if (off === 512 && busyOnce) { busyOnce = false; err = '-200,"Execution error"'; return null; }
      if (off !== file.length) { err = '-222,"Data out of range"'; return null; }
      const f = new Uint8Array(file.length + b.length); f.set(file); f.set(b, file.length); file = f;
      return null;
    }
    if (c === 'MMEM:UPL:END?') return `${file.length},${crc32(file)}`;
    return c.endsWith('?') ? 'NAN' : null;
  });
  await link.open(dev.port);
  const steps: number[] = [];
  await uploadImage('T.OSC', image, (_s, done) => { if (done) steps.push(done); });
  assert.deepEqual([...file], [...image], 'uploadImage: the device holds the file');
  assert.deepEqual(steps, [1, 2, 3], 'uploadImage: progress per block');
  const offsets = dev.written.filter((w) => w.block).map((w) => +w.cmd.match(/,(\d+),$/)![1]);
  assert.deepEqual(offsets, [0, 512, 512, 1024], 'uploadImage: the busy block is sent again');
  await link.close();

  // A device whose END? reports another CRC: the upload fails, nothing is installed.
  const bad = blockPort((c) => (c === 'MMEM:UPL:END?' ? '1300,1' : c === 'SYST:ERR?' ? '0,"No error"' : null));
  await link.open(bad.port);
  await assert.rejects(uploadImage('T.OSC', image, () => {}), /mismatch/, 'uploadImage: CRC mismatch rejects');
  assert.ok(!bad.written.some((w) => w.cmd.startsWith('SYST:REC')), 'uploadImage: never installs');
  await link.close();

  // A failed FAT write (-200, a full volume) cancels the upload on the device: the retried block gets
  // -222, and the upload stops there instead of sending the whole image again (FirmwareUpload::write).
  {
    let open = false, at = 0, e = '0,"No error"';
    const full = blockPort((c, b) => {
      if (c === 'SYST:ERR?') { const r = e; e = '0,"No error"'; return r; }
      if (c === '*CLS') { e = '0,"No error"'; return null; }
      if (!b) return c.endsWith('?') ? 'NAN' : null;
      const off = +c.match(/,(\d+),$/)![1];
      if (off === 0) { open = true; at = 0; }
      else if (!open || off !== at) { open = false; e = '-222,"Data out of range"'; return null; }
      if (off === 512) { open = false; e = '-200,"Execution error"'; return null; } // the volume is full
      at += b.length;
      return null;
    });
    await link.open(full.port);
    await assert.rejects(uploadImage('T.OSC', image, () => {}), /full volume/, 'uploadImage: -200 then -222 stops');
    const sent = full.written.filter((w) => w.block).map((w) => +w.cmd.match(/,(\d+),$/)![1]);
    assert.deepEqual(sent, [0, 512, 512], 'uploadImage: no second whole upload after a failed write');
    await link.close();
    checks += 2;
  }

  // 0.21.19: MMEM:UPL:END? is an undefined header (NAN, then -113): path B.
  let e113 = '0,"No error"';
  const old = blockPort((c) => (c === 'MMEM:UPL:END?' ? ((e113 = '-113,"Undefined header"'), 'NAN') : c === 'SYST:ERR?' ? e113 : null));
  await link.open(old.port);
  assert.equal(await probePath(), 'B', 'probePath: -113 is path B');
  await link.close();
  checks += 6;
}

console.log(`check-link: ${checks} checks passed`);
