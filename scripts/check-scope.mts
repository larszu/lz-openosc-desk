// Self-check for the scope loop against a fake scope: frames, settings reads, FFT, decoder, trigger,
// Single, slider drags. Run: `npm run check`.
import { assert, passed } from './assert.mts';
import { sleep } from '../src/link.ts';
import { ctl, link, remote, runLoop, stopLoop } from '../src/io/core.ts';
import '../src/io/index.ts'; // the store → SCPI subscription, as in the app
import { curveTrace } from '../src/io/gen.ts';
import { clearHistory, clearRef, freezeRef, scopeData, showHistory, shownMarks, shownMeas, stepHistory } from '../src/io/scopeData.ts';
import { keepRef, startTest, startTrend, useLive } from '../src/io/scopeLive.ts';
import { exportScope, scopeLoop, scopeRun, scopeSingle } from '../src/io/scope.ts';
import { heldZoom, nextZoom, screenWindow, zoomScope } from '../src/io/scopeZoom.ts';
import { scopeDiff, swapGrouped } from '../src/io/scopeSettings.ts';
import { setWorkspace, useDev } from '../src/store.ts';
import { openoscCaps } from '../src/caps/openosc.ts';
import { PERSIST_INFINITE, TIMEBASES } from '../src/device.ts';
import { ACQ_SETT_FIELDS, ACQ_STAT_FIELDS, type Answer, distinct, enc, fakeDecoder, fakePort, grouped, IDN, tableDevice, until, asMeter } from './fake-device.mts';

// --- record zoom: the window of a stopped record in the screenWindow shape; 1-2-5 steps around the pointer, an
// unsnapped Fit, clamps at the record's ends, at 10 samples and at the normal screen when that is longer
{
  const s = { tb: 2e-5, trig: { pos: 50 } } as const; // 20 µs/div at 10 ns: 20 000 samples on screen
  const rec = { samples: 65536, interval: 1e-8, origin0: -1e-8 * 32768 };
  const win = (start: number, len: number) => screenWindow(rec.samples, rec.interval, rec.origin0, s, { start, len });
  assert.deepEqual(win(1000.3, 100), { first: 1000, end: 1102, start: 1000.3, len: 100 }, 'a sparse zoom: its exact place, one sample past each edge');
  assert.deepEqual(win(5000.4, 4000.6), { first: 5000, end: 9001, start: 5000, len: 4001 }, 'a zoom wider than LIVE_PTS: whole samples');
  assert.deepEqual(win(65000, 4000), { first: 61536, end: 65536, start: 61536, len: 4000 }, 'a window past the end stays on the record');
  const tdiv = (z: { len: number } | null, interval = rec.interval) => (z ? (z.len * interval) / 10 : NaN);
  const near = (a: number, b: number) => Math.abs(a / b - 1) < 1e-9;
  const zin = nextZoom(rec, s, null, { step: -1, at: 0.5 });
  assert.ok(zin && near(tdiv(zin), 1e-5) && near(zin.start + zin.len / 2, 32768), `one step in from 20 µs/div: 10 µs/div around the pointer (${JSON.stringify(zin)})`);
  assert.deepEqual(nextZoom(rec, s, { start: 60000, len: 4000 }, { pan: 1 }), { start: 61536, len: 4000 }, 'pan stops at the last sample');
  assert.deepEqual(nextZoom(rec, s, { start: 100, len: 4000 }, { pan: -1 }), { start: 0, len: 4000 }, 'pan stops at the first sample');
  let deep = zin;
  for (let i = 0; i < 30; i++) deep = nextZoom(rec, s, deep, { step: -1, at: 0.5 });
  assert.equal(deep?.len, 10, 'zoom in stops at 10 samples');
  let out = zin;
  for (let i = 0; i < 30; i++) out = nextZoom(rec, s, out, { step: 1, at: 0.5 });
  assert.deepEqual(out, { start: 0, len: 65536 }, 'zoom out stops at the whole record');
  // A record shorter than the screen (a stopped 1000-sample record viewed at 20 µs/div): out never narrows the screen.
  const short = { samples: 1000, interval: 1e-8, origin0: 0 };
  const one = nextZoom(short, s, null, { step: -1, at: 0.5 });
  assert.ok(one && near(tdiv(one), 1e-5), 'short record: one step in');
  assert.equal(nextZoom(short, s, one, { step: 1, at: 0.5 }), null, 'short record: back out is the normal screen window');
  assert.equal(nextZoom(short, s, null, { step: 1, at: 0.5 }), null, 'short record: and out stops there');
  // 5.243 ms at 500 µs/div: Fit is the whole record (≈ 524 µs/div), the next step in a 1-2-5 value inside it.
  const big = { samples: 524288, interval: 1e-8, origin0: -1e-8 * 262144 }, s500 = { ...s, tb: 5e-4 };
  const fit = nextZoom(big, s500, null, { fit: true });
  assert.deepEqual(fit, { start: 0, len: 524288 }, 'Fit: the whole record, unsnapped');
  const fin = nextZoom(big, s500, fit, { step: -1, at: 0.5 });
  assert.ok(fin && near(tdiv(fin), 5e-4), `from Fit one step in: 500 µs/div (${tdiv(fin)})`);
  const z = { start: 10, len: 100, seq: 3, samples: 65536 };
  assert.equal(heldZoom({ zoom: z, scopeStatus: { stat: 'TD' } }), null, 'a running scope ignores the zoom');
  assert.equal(heldZoom({ zoom: z, scopeStatus: { stat: 'STOP' } }), z, 'a stopped one honours it');
}

// --- scope loop: 0.21.9 reads both channels with one WAV:FRAM? (PEAK when decimated) plus the device's readouts; 0.21.7 never gets a command it doesn't know (-113)
function fakeScope(samples = 65536) { // samples < ACQ:MDEP?: a Roll record still filling
  const w = { star: 1, stop: 0, poin: 0, peak: false, mean: false, seq: 0, src: 'CHAN1' };
  // Full-window reads (WAV:DATA? with WAV:POIN 0): each is logged; the knobs spoil its reply.
  const reads: { at: number; src: string; star: number; stop: number }[] = [];
  const knob = { seqSkew: 0, drift: false, short: 0, rail: 128, roll: false, cutField: 0, extraField: false, nanOnce: false, viewBusy: 0, xinc: 1e-8, pulse: false, shift: false, mixed: false, meas2: '', clip1: false, chSeq: false }; // chSeq: CH2's per-channel reads come from another record; clip1: CH1's readouts report a clip; meas2: CH2's readout frequency, when it differs; roll: one growing record, its seq fixed; pulse: 1 V high over the 2nd quarter; drift: each full read is of a newer record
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
  // `buckets`: WAV:VIEW? n, always min/max pairs, WAV:POIN and WAV:POIN:MODE aside (waveform.cpp span()).
  const points = (buckets = 0) => {
    const poin = buckets || w.poin, n = (w.stop || samples) - w.star + 1, stride = poin && n > poin ? Math.ceil(n / poin) : 1;
    return { n: Math.ceil(n / stride), stride, peak: buckets > 0 || (w.peak && w.poin > 0), mean: !buckets && w.mean && w.poin > 0 };
  };
  const views: { star: number; stop: number; n: number }[] = []; // the window each WAV:VIEW? was sent with
  const data = () => {
    const p = points(), bytes = new Uint8Array(p.n * (p.peak ? 2 : 1) - (w.poin ? 0 : knob.short)).fill(128);
    if (knob.pulse) bytes.fill(228, (p.n >> 2) * (p.peak ? 2 : 1), (p.n >> 1) * (p.peak ? 2 : 1));
    if (!w.poin) { bytes[7] = knob.rail; reads.push({ at: performance.now(), src: w.src, star: w.star, stop: w.stop }); }
    return block(bytes);
  };
  const frame = (buckets = 0) => {
    if (cfg['TRIG:STAT?'] !== 'STOP' && !knob.roll) w.seq++; // a held record keeps its sequence
    // shift: a qualified trigger, elsewhere in every other record. mixed: Auto, every other record untriggered (origin
    // 0), the rest triggered at the firmware's pretrigger point ((65536 − 1)·500/1000, floored).
    const at = knob.mixed ? (w.seq % 2) * 32767 : trig + (knob.shift ? (w.seq % 2) * 3000 : 0);
    const p = points(buckets), pre = `0,${p.mean ? 2 : p.peak ? 1 : 0},${p.n},1,${knob.xinc * p.stride},${knob.xinc * (w.star - 1 - at)},0,0.01,0,128`;
    const shown = [1, 2].filter((n) => cfg[`CHAN${n}:DISP?`] === '1');
    const head = enc.encode(`${w.seq},${shown.length}\n${shown.map((n) => `CHAN${n},${pre}\n`).join('')}`);
    const pt = p.mean ? 4 : p.peak ? 2 : 1, one = new Uint8Array(p.n * pt).fill(128);
    if (p.mean) for (let i = 0; i < p.n; i++) one[4 * i + 2] = one[4 * i + 3] = 0; // MEAN: a 0-code mean after min, max
    if (knob.pulse) one.fill(228, (p.n >> 2) * pt, (p.n >> 1) * pt);
    return block(Uint8Array.from([...head, ...shown.flatMap(() => [...one])]));
  };
  const setting: Record<string, (arg: string) => void> = {
    'WAV:SOUR': (a) => (w.src = a), 'WAV:STAR': (a) => (w.star = +a), 'WAV:STOP': (a) => (w.stop = +a),
    'WAV:POIN': (a) => (w.poin = +a), 'WAV:POIN:MODE': (a) => { w.peak = a === 'PEAK'; w.mean = a === 'MEAN'; },
    STOP: () => (cfg['TRIG:STAT?'] = 'STOP'), RUN: () => (cfg['TRIG:STAT?'] = 'TD'), SING: () => (cfg['TRIG:STAT?'] = 'WAIT'),
  };
  const { d: decoder, answer: decAnswer } = fakeDecoder(block);
  decoder.prot = 'UART'; // on at the meter, set up on its menu
  decoder.on = true;
  const wave: Record<string, () => Answer> = {
    'WAV:SEQ?': () => String(w.seq + (w.poin ? 0 : knob.seqSkew + (knob.drift ? reads.length : 0)) + (knob.chSeq && w.src === 'CHAN2' ? 1 : 0)), 'WAV:DATA?': data, 'WAV:FRAM?': () => frame(),
    'WAV:MEAS? SCR': () => {
      const r = knob.meas2 && w.src === 'CHAN2' ? cfg['WAV:MEAS? SCR'].replace(/^[^,]*/, knob.meas2) : cfg['WAV:MEAS? SCR'];
      return knob.clip1 && w.src === 'CHAN1' ? r.replace(/,0,(\w+)$/, ',1,$1') : r;
    },
    // 0.22.7: the record is released once staged; -200 (NAN) when the WAV:MEAS? workspace is busy
    ...Object.fromEntries([320, 512, 1024].map((n) => [`WAV:VIEW? ${n}`, () => (knob.viewBusy ? (knob.viewBusy--, 'NAN') : (views.push({ star: w.star, stop: w.stop, n }), frame(n)))])),
    // 0.21.9: the whole record as n min/max pairs, WAV:STAR/STOP aside
    'WAV:ENV? 1024': () => {
      const { star, stop } = w;
      Object.assign(w, { star: 1, stop: 0 });
      try { return frame(1024); } finally { Object.assign(w, { star, stop }); }
    },
    // 0.22.9 grouped reads, from the same answers (cutField / extraField: a later firmware's list)
    'ACQ:STAT?': () => grouped(ACQ_STAT_FIELDS, (q) => cfg[q]),
    'ACQ:SETT?': () => {
      if (knob.nanOnce) return (knob.nanOnce = false), 'NAN'; // the query failed this once (busy)
      const sent = knob.extraField ? [...ACQ_SETT_FIELDS, 'X'] : ACQ_SETT_FIELDS.slice(0, ACQ_SETT_FIELDS.length - knob.cutField);
      return grouped(sent, (q) => cfg[q]);
    },
  };
  const dev = tableDevice(setting, wave, cfg, decAnswer);
  return { dev, cfg, reads, knob, decoder, views };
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

const SCOPE_0_21_19 = [
  '*CLS', 'ACQ:INT:STAT?', 'ACQ:INT?', 'ACQ:MDEP?', 'ACQ:PROG?', 'ACQ:ROLL?', 'ACQ:SRAT?', 'CHAN1:COUP?',
  'CHAN1:DISP?', 'CHAN1:FCNT?', 'CHAN1:OFFS?', 'CHAN1:PROB?', 'CHAN1:SCAL?', 'CHAN2:COUP?', 'CHAN2:DISP?',
  'CHAN2:FCNT?', 'CHAN2:OFFS?', 'CHAN2:PROB?', 'CHAN2:SCAL?', 'MEAS:FCNT:QUAL?', 'SYST:REM?', 'TIM:OFFS?',
  'TIM:SCAL?', 'TRIG:EDGE:LEV?', 'TRIG:EDGE:NREJ?', 'TRIG:EDGE:SLOP?', 'TRIG:EDGE:SOUR?', 'TRIG:LEV:HIGH?',
  'TRIG:LEV:LOW?', 'TRIG:MODE?', 'TRIG:POS?', 'TRIG:STAT?', 'TRIG:SWE?', 'TRIG:TIME:LOW?', 'TRIG:TIME:UPP?',
  'TRIG:WHEN?', 'WAV:DATA?', 'WAV:MEAS? SCR', 'WAV:POIN', 'WAV:POIN:MODE', 'WAV:PRE?', 'WAV:SEQ?',
  'WAV:SNAP', 'WAV:SOUR', 'WAV:STAR', 'WAV:STOP',
];

async function runScope(fw: string, fft: boolean, samples?: number, enough = (_sent: string[]) => true) {
  const { dev } = fakeScope(samples);
  useDev.setState({ ...asMeter({ model: 'DS1052', serial: 'T', fw }), fft });
  await link.open(dev.port);
  runLoop('scope', scopeLoop);
  await until(() => scopeData.version >= 4 && enough(dev.written), `fw ${fw}: scope frames`, 15000); // loud: CI once ran out of a silent 4 s
  await stopLoop();
  await link.close();
  return dev.written;
}
{
  const sent = await runScope('0.21.9', false, undefined, (w) => w.filter((c) => c === 'WAV:FRAM?').length >= 3);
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

  // A workspace switch keeps the running loop (Trace -> Decoder -> Trace): statistics not reset, frames again.
  {
    const { dev } = fakeScope();
    useDev.setState({ ...asMeter({ model: 'DS1052', serial: 'T', fw: '0.21.9' }), fft: false });
    await link.open(dev.port);
    runLoop('scope', scopeLoop);
    await until(() => scopeData.version >= 4, 'workspace: scope frames');
    const stats = scopeData.stats;
    setWorkspace('scope', 'decoder');
    await until(() => !scopeData.frames.length, 'workspace: the Decoder shows no trace');
    setWorkspace('scope', 'trace');
    await until(() => scopeData.frames.length > 0, 'workspace: frames again on the Trace');
    await stopLoop();
    await link.close();
    assert.equal(scopeData.stats, stats, 'workspace: measurement statistics kept (no loop restart)');
    useDev.setState({ workspace: {} });
  }

  const scale = { yinc: 0.01, zero: 0, yref: 128 }, win ={ first: 22768, end: 42768, interval: 1e-8, start: 22768, len: 20000 };
  assert.deepEqual(scopeData.frames.map((x) => [x.win, x.scale]), [[win, scale], [win, scale]], 'WAV:FRAM? frames say where they sit and how they scale');

  const fftSent = await runScope('0.21.9', true);
  assert.ok(fftSent.includes('WAV:POIN 1024') && fftSent.includes('WAV:POIN:MODE PEAK') && !fftSent.includes('WAV:POIN 2048'), 'FFT leaves the trace decimation alone');
  assert.ok(scopeData.frames[0].lo && scopeData.frames[1].hi, 'trace frames keep their envelope with FFT on');

  const filling = await runScope('0.21.9', false, 788);
  assert.ok(!filling.includes('WAV:FRAM?') && filling.includes('WAV:DATA?'), 'a record short of ACQ:MDEP? never sets the WAV:FRAM? geometry');
  assert.equal(repeatedPre(filling), 0, 'no second WAV:PRE? on a channel before its data (filling record)');

  const old = await runScope('0.21.7', false);
  assert.ok(scopeData.frames.length === 2 && old.includes('WAV:DATA?'), '0.21.7: per-channel reads');
  assert.ok(!old.some((c) => /FRAM|POIN:MODE|MEAS\?/.test(c)), '0.21.7 never gets 0.21.9 commands');
  assert.equal(scopeData.meas[0]?.src, 'HOST', '0.21.7: readouts computed in the browser');
  assert.deepEqual(scopeData.frames[0].win, { first: 22768, end: 42768, interval: 1e-8, start: 22768, len: 20000 }, 'per-channel frames say where they sit');
  assert.deepEqual(scopeData.frames[0].scale, { yinc: 0.01, zero: 0, yref: 128 });

  // 0.21.19 gets exactly the commands it got before 0.22 support: nothing newer firmware adds.
  assert.deepEqual(distinct(await runScope('0.21.19', false)), SCOPE_0_21_19, 'scope loop commands on 0.21.19 unchanged');

  // 0.22 level: the 35 single status/settings queries become ACQ:STAT? and ACQ:SETT?, same store result.
  const single = { scope: useDev.getState().scope, status: useDev.getState().scopeStatus };
  const st0 = useDev.getState().scope;
  useDev.setState({ scope: { ...st0, tb: TIMEBASES[3], ch: [{ ...st0.ch[0], probe: 1000 }, { ...st0.ch[1], on: false }], trig: { ...st0.trig, src: 2 } } }); // scrambled
  const v22 = await runScope('0.22.15', false);
  assert.ok(v22.includes('ACQ:STAT?') && v22.includes('ACQ:SETT?'), '0.22.15 reads grouped');
  assert.ok(!v22.some((c) => /^(CHAN\d|TIM|TRIG|ACQ:(SRAT|PROG|MDEP|ROLL|INT)|MEAS|SYST:REM)[A-Z0-9:]*\?$/.test(c)), 'and none of the single queries');
  const { lastSweep: _a, capture: _b, ...st22 } = useDev.getState().scopeStatus, { lastSweep: _c, capture: _d, ...st21 } = single.status;
  assert.deepEqual(useDev.getState().scope, single.scope, 'grouped reads give the same settings as the single queries');
  assert.deepEqual(st22, st21, 'and the same status');

  // WAV:STAR/STOP/POIN/POIN:MODE are session variables, each a device pass while capture is paused:
  // stated once per channel on the geometry pass, then FRAM? alone while the window holds.
  const frames = sent.filter((c) => c === 'WAV:FRAM?').length, poin = sent.filter((c) => c === 'WAV:POIN 1024').length;
  assert.ok(frames >= 3 && poin <= 2, `${frames} WAV:FRAM?, ${poin} WAV:POIN 1024`);
}

// --- grouped replies from a later firmware: an appended field is ignored; a missing one drops that read and
// the connection goes back to single queries (we can't tell which field went); a whole NAN (busy, -230) drops
// only that read. The fallback ends with the connection: the next one reads grouped again.
for (const [fw, knobs, grouped, single] of [
  ['0.22.13', { extraField: true }, true, false], ['0.22.14', { cutField: 1 }, true, true], ['0.22.14', {}, true, false], ['0.22.15', { nanOnce: true }, true, false],
] as const) {
  const { dev, knob } = fakeScope();
  Object.assign(knob, knobs);
  useDev.setState({ ...asMeter({ model: 'DS1052', serial: 'T', fw }), fft: false });
  await link.open(dev.port);
  runLoop('scope', scopeLoop);
  await until(() => dev.written.filter((c) => c === 'ACQ:SETT?' || c === 'CHAN1:SCAL?').length >= 3, `${fw}: three settings reads`, 4000);
  await stopLoop();
  await link.close();
  assert.deepEqual([dev.written.includes('ACQ:SETT?'), dev.written.includes('CHAN1:SCAL?')], [grouped, single], `${fw}: ${JSON.stringify(knobs)}`);
  const setts = dev.written.filter((c) => c === 'ACQ:SETT?').length;
  assert.ok(single ? setts === 1 : setts >= 3, `${fw}: ${setts} ACQ:SETT? (one short reply ends them; an extra field doesn't)`);
}

// --- Swap CH1/CH2 (Link.swapped): the store numbers channels as the screen does, so the meter's input 2 fills ch[0]
// (settings, counter, trigger source) whether the settings come grouped or as single queries, and the panel's own
// ch[0] edits go to the meter's CHAN2. The meter has input 1 at 1 V/div ×1 and input 2 at 0.2 V/div ×10 (20 mV on the
// probe tip), offset 0.4 V = 2 div.
for (const [what, knobs] of [['grouped', {}], ['single queries', { cutField: 1 }]] as const) {
  const { dev, cfg, knob } = fakeScope();
  Object.assign(knob, knobs);
  Object.assign(cfg, {
    'CHAN2:SCAL?': '0.2', 'CHAN2:PROB?': '10', 'CHAN2:OFFS?': '0.4', 'CHAN2:FCNT?': '250', 'TRIG:EDGE:SOUR?': 'CHAN2',
  });
  const st0 = useDev.getState().scope; // scrambled, so what it ends as came from the meter
  useDev.setState({ ...asMeter({ model: 'DS1052', serial: 'T', fw: '0.22.15' }), fft: false, scope: { ...st0, ch: [{ ...st0.ch[0], probe: 100, vdivMv: 500 }, { ...st0.ch[1], probe: 100, vdivMv: 500 }], trig: { ...st0.trig, src: 2 } } });
  await link.open(dev.port);
  link.swapped = true;
  runLoop('scope', scopeLoop);
  await until(() => scopeData.version >= 4 && (what === 'grouped' || dev.written.includes('CHAN2:SCAL?')), `swapped ${what}: frames`);
  await stopLoop();
  const s = useDev.getState().scope, fcnt = useDev.getState().scopeStatus.fcnt.map(String);
  assert.deepEqual([s.ch[0].vdivMv, s.ch[0].probe, s.ch[0].offsetDiv], [20, 10, 2], `swapped ${what}: ch[0] is the meter's input 2`);
  assert.deepEqual([s.ch[1].vdivMv, s.ch[1].probe], [1000, 1], `swapped ${what}: ch[1] is the meter's input 1`);
  assert.equal(s.trig.src, 1, `swapped ${what}: a trigger on the meter's input 2 is the screen's CH1`);
  assert.deepEqual(fcnt, ['250', '1000.5'], `swapped ${what}: the counters follow`);
  assert.deepEqual(scopeData.frames.map((f) => f.ch).sort(), [0, 1], `swapped ${what}: both frames present`);
  if (what !== 'grouped') assert.ok(dev.written.includes('CHAN2:SCAL?'), 'the screen\'s CH1 settings are asked of CHAN2');
  await link.close();
  link.swapped = false;
}
{
  // the overview strip's WAV:ENV? frames are named by the meter's inputs too: with only its input 2 shown, they are ch 0
  const { dev, cfg } = fakeScope();
  Object.assign(cfg, { 'TRIG:STAT?': 'STOP', 'CHAN1:DISP?': '0', 'CHAN2:DISP?': '1' });
  useDev.setState({ ...asMeter({ model: 'DS1052', serial: 'T', fw: '0.22.15' }), fft: false, xy: false, workspace: { scope: 'trace' } });
  await link.open(dev.port);
  link.swapped = true;
  runLoop('scope', scopeLoop);
  await until(() => (scopeData.overview?.frames.length ?? 0) > 0, 'swapped: the overview read');
  await stopLoop();
  assert.deepEqual(scopeData.overview!.frames.map((f) => f.ch), [0], 'swapped overview: the meter\'s input 2 is the screen\'s CH1');
  await link.close();
  link.swapped = false;
}
{
  // the grouped permutation on its own: fields of input 1 and 2 trade places, and the trigger source names the other
  const st = { stat: 'TD', swe: 'AUTO', srate: '1e8', ist: '0,12', prog: '0,7,0,0', fc1: '1', fc2: '2', qual: 'NAN', rem: '0' };
  const se = { tb: '2e-5', hoff: '0', src: 'CHAN2', slope: 'POS', lev: '0', nrej: '0', pos: '50', mdep: '65536', roll: '0', int: '0',
    d1: '1', c1: 'DC', p1: '1', s1: '1', o1: '0', d2: '0', c2: 'AC', p2: '10', s2: '0.2', o2: '0.4' };
  const r = swapGrouped({ status: st, settings: se, qual: null });
  assert.deepEqual([r.status.fc1, r.status.fc2], ['2', '1']);
  assert.deepEqual([r.settings!.d1, r.settings!.c1, r.settings!.p1, r.settings!.s1, r.settings!.o1], ['0', 'AC', '10', '0.2', '0.4']);
  assert.deepEqual([r.settings!.d2, r.settings!.c2, r.settings!.p2, r.settings!.s2, r.settings!.o2], ['1', 'DC', '1', '1', '0']);
  assert.equal(r.settings!.src, 'CHAN1');
  assert.deepEqual([r.status.stat, r.settings!.tb, r.settings!.mdep], ['TD', '2e-5', '65536'], 'shared fields untouched');
}

// --- settings follow the device keys: every 500 ms while they work; under SYST:REM (keys locked) only
// the status is polled, until Remote ends on the device (MENU hold) and the settings are caught up at once
async function scopeReads(cfg: Record<string, string>, ready: (count: (q: string) => number) => Promise<unknown>, change?: (c: Record<string, string>) => void) {
  const s = fakeScope();
  Object.assign(s.cfg, cfg);
  useDev.setState({ ...asMeter({ model: 'DS1052', serial: 'T', fw: '0.21.9' }), fft: false, remote: false });
  await link.open(s.dev.port);
  runLoop('scope', scopeLoop);
  const count = (q: string) => s.dev.written.filter((c) => c === q).length;
  await ready(count);
  const before = { settings: count('CHAN1:SCAL?'), status: count('TRIG:STAT?') };
  change?.(s.cfg);
  return { before, stop: async () => { await stopLoop(); await link.close(); } };
}
{
  const open = await scopeReads({ 'SYST:REM?': '0' }, (n) => until(() => n('CHAN1:SCAL?') >= 3, 'keys working: settings read again and again'), (c) => (c['CHAN1:SCAL?'] = '2'));
  await until(() => useDev.getState().scope.ch[0].vdivMv === 2000, 'a V/div turned on the device keys reaches the app', 1500);
  await open.stop();

  const locked = await scopeReads({ 'SYST:REM?': '1' }, () => sleep(2200), (c) => { c['SYST:REM?'] = '0'; c['CHAN1:SCAL?'] = '0.5'; });
  assert.equal(useDev.getState().remote, true, 'Remote seen in the status poll');
  assert.equal(locked.before.settings, 1, `locked: ${locked.before.settings} settings reads in 2.2 s, want only the first`);
  assert.ok(locked.before.status >= 3, `locked: status still polled (${locked.before.status})`);
  await until(() => useDev.getState().scope.ch[0].vdivMv === 500 && !useDev.getState().remote, 'Remote ended on the device: settings caught up', 1500);
  await locked.stop();
}

// --- issue #64: the meter draws a channel at CHAN:OFFS plus its own Display -> Position (permille, 500 = none),
// which CHAN:OFFS? leaves out. offsetDiv is where the meter draws it; a moved channel lands where the panel says.
{
  const view = { 'CHAN2:OFFS?': '0.5', 'DISP:CONT? POSITION1': '625', 'DISP:CONT? POSITION2': '375' };
  for (const fw of ['0.23.7', '0.22.15', '0.23.6']) {
    const s = fakeScope();
    Object.assign(s.cfg, view);
    useDev.setState({ ...asMeter({ model: 'DS1052', serial: 'T', fw }), fft: false });
    await link.open(s.dev.port);
    runLoop('scope', scopeLoop);
    const asked = () => s.dev.written.filter((c) => c.startsWith('DISP:CONT'));
    await until(() => s.dev.written.includes('WAV:FRAM?'), `${fw}: settings read`);
    await stopLoop();
    await link.close();
    if (fw !== '0.23.7') { assert.deepEqual(asked(), [], `${fw} never gets DISP:CONT?`); continue; }
    const ch = useDev.getState().scope.ch;
    assert.deepEqual(ch.map((c) => [c.offsetDiv, c.shiftDiv]), [[-1, -1], [1.5, 1]], 'screen position = analog offset + view shift');
  }
  const was = useDev.getState().scope, moved = { ...was, ch: [{ ...was.ch[0], offsetDiv: 2 }, was.ch[1]] as typeof was.ch };
  const sent = scopeDiff(was, moved);
  const offs = Number(sent.find((c) => c.startsWith('CHAN1:OFFS '))?.split(' ')[1]);
  assert.deepEqual([offs, sent.some((c) => c.startsWith('DISP:'))], [3, false], `+2 div on screen = 3 div analog under a -1 div view shift, the shift left alone: ${sent.join('; ')}`); // 1 V/div
  { // Swap CH1/CH2: POSITION<n> names the meter's input, so the screen's CH1 takes input 2's shift (and its CHAN2 offset)
    const s = fakeScope();
    Object.assign(s.cfg, view);
    useDev.setState({ ...asMeter({ model: 'DS1052', serial: 'T', fw: '0.23.7' }), fft: false });
    await link.open(s.dev.port);
    link.swapped = true;
    runLoop('scope', scopeLoop);
    await until(() => s.dev.written.includes('WAV:FRAM?'), 'swapped: settings read');
    await stopLoop();
    await link.close();
    link.swapped = false;
    assert.deepEqual(useDev.getState().scope.ch.map((c) => [c.offsetDiv, c.shiftDiv]), [[1.5, 1], [-1, -1]], 'swapped: each channel keeps its own input\'s shift');
  }
}

// --- FFT data: every sample of the screen window, a second read at most every 500 ms ---------
type Fake = ReturnType<typeof fakeScope>;
type Setup = { fft: boolean; decoder?: boolean; xy?: boolean; fw?: string; samples?: number; pulse?: boolean; mixed?: boolean; cfg?: Record<string, string> };
async function withScope({ fft, decoder = false, xy = false, fw = '0.21.9', samples, pulse = false, mixed = false, cfg }: Setup, body: (s: Fake) => Promise<void>) {
  const s = fakeScope(samples);
  Object.assign(s.knob, { pulse, mixed });
  Object.assign(s.cfg, cfg);
  useDev.setState({ ...asMeter({ model: 'DS1052', serial: 'T', fw }), fft, fftSrc: 0, xy, workspace: { scope: decoder ? 'decoder' : 'trace' } });
  await link.open(s.dev.port);
  runLoop('scope', scopeLoop);
  try {
    await body(s);
  } finally {
    await stopLoop();
    await link.close();
  }
  assert.equal(repeatedPre(s.dev.written), 0, 'no second WAV:PRE? on a channel before its data (FFT runs)');
}
const minGap = (reads: Fake['reads']) => Math.min(...reads.slice(1).map((r, i) => r.at - reads[i].at));
const MIN_GAP = 450; // 500 ms, less the fake port's jitter on a loaded CI runner (without the limit: ~15 ms)

await withScope({ fft: false }, async (s) => {
  await sleep(1600);
  assert.deepEqual([s.reads.length, scopeData.fft], [0, null], 'FFT off: no full-window read');
  assert.ok(!s.dev.written.some((c) => c.startsWith('WAV:ENV?')), 'running: no overview read');
  assert.ok(!s.dev.written.some((c) => c.startsWith('DEC:')), 'Trace, decoder on at the meter: no DEC: command');
});

// --- overview: WAV:ENV? once per stopped record (Y-T, 0.21.9 and later), its whole record per channel
await withScope({ fft: false, cfg: { 'TRIG:STAT?': 'STOP' } }, async (s) => {
  const envs = () => s.dev.written.filter((c) => c.startsWith('WAV:ENV?')).length;
  await until(() => scopeData.overview?.frames.length === 2, 'stopped: the overview read');
  const f0 = s.dev.written.filter((c) => c === 'WAV:FRAM?').length;
  await until(() => s.dev.written.filter((c) => c === 'WAV:FRAM?').length >= f0 + 4, 'stopped: the record read again');
  assert.equal(envs(), 1, 'one overview a record');
  const o = scopeData.overview!.frames[0];
  assert.ok(o.lo && o.hi && o.volts.length === 1024 && o.seq === scopeData.frames[0].seq, 'min/max columns of the record shown');
  s.cfg['TIM:SCAL?'] = '1e-5';
  await until(() => envs() === 2, 'a new geometry: read again');
});
await withScope({ fft: false, fw: '0.21.7', cfg: { 'TRIG:STAT?': 'STOP' } }, async (s) => {
  await until(() => s.dev.written.filter((c) => c === 'WAV:DATA?').length >= 8, '0.21.7 stopped: records read');
  assert.ok(!s.dev.written.some((c) => c.startsWith('WAV:ENV?')) && scopeData.overview === null, '0.21.7 never gets WAV:ENV?');
});

// --- X-Y: evenly spaced samples (STR) at XY_PTS, never PEAK pairs; FFT and decoder stay silent ----------
await withScope({ fft: true, xy: true }, async (s) => {
  await until(() => s.dev.written.includes('WAV:FRAM?'), 'XY frame read');
  await sleep(1600);
  const sent = s.dev.written;
  assert.ok(sent.includes('WAV:POIN:MODE STR') && sent.includes('WAV:POIN 8192'), 'XY asks for 8192 samples per channel (STR)');
  assert.ok(!sent.includes('WAV:POIN:MODE PEAK') && !scopeData.frames[0].lo, 'XY never pairs min/max buckets');
  assert.deepEqual([s.reads.length, scopeData.fft], [0, null], 'XY with FFT on: no full-window read');
  assert.ok(!sent.some((c) => c.startsWith('DEC:')), 'XY: no DEC: command');
});
useDev.setState({ xy: false });

// --- 0.22 level: the trace comes from WAV:VIEW? (the record is released once staged) on passes that read
// nothing else from the record; a pass with readouts, settings or FFT due keeps it with WAV:FRAM?.
// Reads after a preview would be of another record: none may follow one before the next held read.
function readsAfterPreview(sent: string[]) {
  let preview = false;
  const bad: string[] = [];
  for (const c of sent) {
    if (c.startsWith('WAV:VIEW? ')) preview = true;
    else if (c === 'WAV:FRAM?' || c === 'WAV:PRE?' || c === 'WAV:SEQ?') preview = false;
    else if (preview && /^(WAV:MEAS\?|WAV:DATA\?|ACQ:STAT\?|ACQ:SETT\?|DEC:)/.test(c)) bad.push(c);
  }
  return bad;
}
const previews = (sent: string[]) => sent.filter((c) => c.startsWith('WAV:VIEW? ')).length;
await withScope({ fft: true, fw: '0.22.15' }, async (s) => {
  await sleep(1600);
  const sent = s.dev.written, frams = sent.filter((c) => c === 'WAV:FRAM?').length;
  assert.ok(previews(sent) >= 3 && frams >= 2, `previews on idle passes, WAV:FRAM? when reads are due: ${previews(sent)} VIEW?, ${frams} FRAM?`);
  assert.deepEqual(readsAfterPreview(sent), [], 'readouts, settings and FFT only read a held record');
  assert.ok(scopeData.fft && scopeData.meas[0]?.freq === 1000, 'FFT and readouts still arrive');
  const n = (q: string) => sent.filter((c) => c === q).length;
  assert.ok(n('WAV:MEAS? SCR') >= 3 && n('ACQ:STAT?') >= 2, `and keep coming: ${n('WAV:MEAS? SCR')} MEAS?, ${n('ACQ:STAT?')} STAT?`);
  assert.ok(s.views.every((v) => v.star === 22769 && v.stop === 42768 && v.n === 1024), `each preview over the screen window, 1024 pairs over USB: ${JSON.stringify(s.views.slice(0, 2))}`);
  assert.match(useDev.getState().stats, /VIEW 1024 pairs\/ch · \d+% of frames/, 'status bar names the preview read');
});
// A qualified trigger's index moves from record to record (shifted trigger): every frame drawn sits with its own
// trigger at the screen centre (20 µs/div, 50 %: xorig −100 µs), a misplaced WAV:FRAM? read again from its record by
// WAV:DATA?, and a misplaced preview is dropped for WAV:FRAM? reads under those trigger settings.
for (const fw of ['0.21.9', '0.22.15']) {
  await withScope({ fft: false, fw }, async (s) => {
    s.knob.shift = true;
    const v0 = scopeData.version, off: number[] = [];
    for (let seen = scopeData.frames; scopeData.version < v0 + 12;) {
      await sleep(1);
      if (scopeData.frames !== seen) off.push(...(seen = scopeData.frames).map((f) => f.xorig));
    }
    assert.ok(off.length && off.every((x) => Math.abs(x + 1e-4) < 1e-9), `${fw}: each trace placed by its own trigger (${[...new Set(off)]})`);
    const after = s.dev.written.slice(s.dev.written.indexOf('WAV:FRAM?'));
    assert.ok(after.includes('WAV:DATA?') && after.includes(`WAV:STAR ${32768 + 3000 - 10000 + 1}`), `${fw}: the moved window read from the held record`);
    const n = s.views.length;
    await until(() => scopeData.version >= v0 + 20, `${fw}: frames go on`, 4000);
    assert.equal(s.views.length, n, `${fw}: no preview once a record moved`);
  });
}
// Auto with a trigger that comes and goes: an untriggered record sits where a triggered one does, nothing is read
// twice and the previews go on.
await withScope({ fft: false, fw: '0.22.15', mixed: true, cfg: { 'WAV:PRE?': '0,0,65536,1,1e-8,0,0,0.01,0,128' } }, async (s) => {
  await sleep(1500);
  const sent = s.dev.written.slice(s.dev.written.indexOf('WAV:FRAM?'));
  assert.ok(!sent.includes('WAV:DATA?') && s.views.length >= 10, `mixed records: no re-read, previews go on (${s.views.length} VIEW?)`);
});
for (const [what, setup] of [
  ['X-Y', { xy: true }], ['0.22.10', { fw: '0.22.10' }], ['Roll record still filling', { samples: 788 }],
  ['record over 1 s (200 ms/div)', { cfg: { 'TIM:SCAL?': '0.2' } }],
] as [string, Partial<Setup>][]) {
  await withScope({ fft: false, fw: '0.22.15', ...setup }, async (s) => {
    const v = scopeData.version; // counts across loops
    await until(() => scopeData.version >= v + 4, `${what}: frames`, 4000);
    assert.equal(previews(s.dev.written), 0, `${what}: no WAV:VIEW?`);
  });
}
useDev.setState({ xy: false });
// 0.23.28: Samples follows the meter's REDUCTION row; HD mean reads WAV:FRAM? in MEAN, never the PEAK-only preview,
// and a change in the panel is written back.
await withScope({ fft: false, fw: '0.23.31', cfg: { 'DISP:CONT? REDUCTION': '1,"HD mean"' } }, async (s) => {
  await until(() => useDev.getState().scope.reduction === 'MEAN', 'the meter\'s HD mean read', 4000);
  const v = scopeData.version;
  await until(() => scopeData.version >= v + 4 && scopeData.frames[0]?.mean === true, 'HD mean frames', 4000);
  const after = s.dev.written.slice(s.dev.written.lastIndexOf('WAV:POIN:MODE MEAN'));
  assert.ok(s.dev.written.includes('WAV:POIN:MODE MEAN') && previews(after) === 0, 'MEAN frame reads, no WAV:VIEW? under HD mean');
  useDev.setState({ link: 'connected' }); // edits reach the meter only on a connected link
  useDev.getState().patch('scope', { reduction: 'PEAK' });
  await until(() => s.dev.written.includes('DISP:CONT REDUCTION,0'), 'Peak written to the meter', 3000);
  useDev.setState({ link: 'disconnected' });
});
await withScope({ fft: false, fw: '0.23.27', cfg: { 'DISP:CONT? REDUCTION': '1,"HD mean"' } }, async (s) => {
  const v = scopeData.version;
  await until(() => scopeData.version >= v + 4, '0.23.27 frames', 4000);
  assert.ok(!s.dev.written.some((c) => c.includes('REDUCTION') || c === 'WAV:POIN:MODE MEAN'), '0.23.27: no REDUCTION, no MEAN');
  assert.equal(useDev.getState().scope.reduction, 'PEAK');
});
// Over Wi-Fi a running trace is 320 pairs, over Bluetooth 512; a stopped record is read at 1024 on any link.
await withScope({ fft: false, fw: '0.22.15' }, async (s) => {
  link.kind = 'wifi';
  await until(() => s.views.length >= 3, 'wireless previews', 4000);
  const frams = s.dev.written.filter((c) => /^WAV:POIN \d/.test(c));
  assert.ok(s.views.every((v) => v.n === 320) && !frams.includes('WAV:POIN 1024'), `running over Wi-Fi: 320 pairs (${frams.join()})`);
  await until(() => /^Wi-Fi .*VIEW 320 pairs\/ch/.test(useDev.getState().stats), 'status bar says 320', 3000);
  s.cfg['TRIG:STAT?'] = 'STOP';
  const at = s.dev.written.length;
  await until(() => s.dev.written.slice(at).includes('WAV:POIN 1024'), 'stopped: the held record is read at 1024 pairs', 4000);
});
await withScope({ fft: false, fw: '0.22.15' }, async (s) => {
  link.kind = 'ble';
  await until(() => s.views.length >= 3, 'Bluetooth previews', 4000);
  assert.ok(s.views.every((v) => v.n === 512), `running over Bluetooth: 512 pairs (${s.views.map((v) => v.n)})`);
});
// Wireless while records flow: three WAV:VIEW? queued a preview pass, each drawn as it arrives; armed (WAIT): one.
// FFT from the middle 8192 samples of the 20 000-sample window.
const queued = (writes: string[][]) => Math.max(0, ...writes.map((w) => w.filter((c) => c.startsWith('WAV:VIEW? ')).length));
await withScope({ fft: true, fw: '0.22.15' }, async (s) => {
  link.kind = 'wifi';
  await sleep(300);
  const v0 = scopeData.version, n0 = s.views.length;
  await sleep(1500);
  const drawn = scopeData.version - v0, views = s.views.length - n0;
  assert.equal(queued(s.dev.writes), 3, 'three previews queued');
  assert.ok(views > 6 && drawn >= views - 3, `each queued preview drawn: ${drawn} traces for ${views} previews`);
  const fft = s.reads.map((r) => r.stop - r.star + 1);
  assert.ok(fft.length && fft.every((n) => n === 8192), `FFT reads 8192 samples: ${fft}`);
  s.cfg['TRIG:STAT?'] = 'WAIT';
  await until(() => useDev.getState().scopeStatus.stat === 'WAIT', 'armed', 3000);
  const at = s.dev.written.length, w = s.dev.writes.length;
  await until(() => previews(s.dev.written.slice(at)) >= 4, 'previews while armed', 3000);
  assert.equal(queued(s.dev.writes.slice(w)), 1, 'armed: one preview at a time');
  // Stopped: the held record's whole window, read once (USB's limit, not the running wireless one).
  const r0 = s.reads.length;
  s.cfg['TRIG:STAT?'] = 'STOP';
  await until(() => s.reads.length > r0, 'stopped: FFT read', 4000);
  await sleep(1200);
  const stopped = s.reads.slice(r0).map((r) => r.stop - r.star + 1);
  assert.deepEqual(stopped, [20000], `stopped over Wi-Fi: one FFT read of the whole window: ${stopped}`);
});
// --- MATH: samples of one WAV:FRAM? (never PEAK pairs or a WAV:VIEW? preview), one MATH frame per pair shown;
// off again: the preview; slower than 100 ms/div: not shown, read as without it -------------------------------
const MATH_ON = { op: 'SUB', scale: 1, offsetDiv: 0 } as const, MATH_OFF = { ...MATH_ON, op: 'OFF' } as const;
await withScope({ fft: false, fw: '0.22.15' }, async (s) => {
  await until(() => previews(s.dev.written) >= 2, 'MATH off: previews');
  useDev.setState({ math: MATH_ON });
  await until(() => !!scopeData.math, 'MATH on: a MATH frame');
  let at = s.dev.written.length;
  await sleep(1200);
  const sent = s.dev.written.slice(at);
  assert.ok(previews(sent) === 0 && !sent.includes('WAV:POIN:MODE PEAK') && sent.includes('WAV:FRAM?'), 'MATH on: samples from WAV:FRAM?, no preview, no PEAK');
  const [a] = scopeData.frames, m = scopeData.math!;
  assert.ok(!a.lo && m.seq === a.seq && m.volts.length === a.volts.length, 'MATH of the sample pair on screen');
  useDev.setState({ math: MATH_OFF });
  at = s.dev.written.length;
  await until(() => previews(s.dev.written.slice(at)) >= 2 && !scopeData.math, 'MATH off: previews again, no MATH frame');
  useDev.setState({ math: MATH_ON });
  s.cfg['TIM:SCAL?'] = '0.2';
  await until(() => useDev.getState().scope.tb > useDev.getState().caps.scope.xyMaxTb, '200 ms/div read back');
  await sleep(1200);
  const mode = s.dev.written.filter((c) => c.startsWith('WAV:POIN:MODE')).at(-1); // sent only when it changes
  assert.ok(scopeData.math === null && mode === 'WAV:POIN:MODE PEAK', `MATH at 200 ms/div: not shown, PEAK reads as without it (${mode})`);
});
// Per-channel reads (a record shorter than the depth): a pair of two records draws no MATH, never the last good one.
await withScope({ fft: false, samples: 32768 }, async (s) => {
  useDev.setState({ math: MATH_ON });
  await until(() => !!scopeData.math, 'one record: MATH');
  s.knob.chSeq = true;
  await until(() => scopeData.frames.length === 2 && scopeData.frames[0].seq !== scopeData.frames[1].seq, 'two records');
  assert.equal(scopeData.math, null, 'two records: no MATH frame');
});
// MATH readouts (meas[2]): the browser's levels of the MATH frame, counted like a channel's; a clip on either
// channel keeps them out of the statistics.
await withScope({ fft: false, cfg: { 'TRIG:STAT?': 'STOP' } }, async (s) => {
  useDev.setState({ math: MATH_ON });
  const vpp = () => scopeData.stats.get('2:vpp');
  await until(() => vpp()?.run.n === 1, 'MATH Vpp counted');
  assert.ok(scopeData.meas[2] && Number.isFinite(scopeData.meas[2].mean), 'MATH readouts in meas[2]');
  s.knob.clip1 = true;
  s.cfg['TIM:SCAL?'] = '1e-5'; // a new window: statistics restart, measured again
  await until(() => (vpp()?.skipped ?? 0) >= 1, 'CH1 clipped: the MATH reading left out');
  assert.deepEqual([vpp()?.run.n, scopeData.meas[2]?.clipped], [0, true], 'a CH1 clip keeps MATH out of the statistics');
});
useDev.setState({ math: MATH_OFF });
// Wireless X-Y while records flow: 1024 samples a channel, three WAV:FRAM? queued and each drawn; stopped: 8192.
await withScope({ fft: false, xy: true, fw: '0.22.15' }, async (s) => {
  link.kind = 'wifi';
  await sleep(300);
  const v0 = scopeData.version, w0 = s.dev.writes.length;
  await sleep(1500);
  const writes = s.dev.writes.slice(w0), sent = writes.flat(), frams = sent.filter((c) => c === 'WAV:FRAM?').length;
  const poin = s.dev.written.filter((c) => /^WAV:POIN \d/.test(c)); // a session variable: sent when it changes
  assert.ok(poin.at(-1) === 'WAV:POIN 1024' && !sent.includes('WAV:POIN:MODE PEAK'), `running X-Y over Wi-Fi: 1024 samples (${poin.join()})`);
  assert.equal(Math.max(0, ...writes.map((w) => w.filter((c) => c === 'WAV:FRAM?').length)), 3, 'three X-Y frames queued');
  assert.ok(frams > 6 && scopeData.version - v0 >= frams - 3, `each queued X-Y frame drawn: ${scopeData.version - v0} for ${frams}`);
  s.cfg['TRIG:STAT?'] = 'STOP';
  const at = s.dev.written.length;
  await until(() => s.dev.written.slice(at).includes('WAV:POIN 8192'), 'stopped X-Y: 8192 samples', 4000);
});
useDev.setState({ xy: false });
// Wireless: each held pass carries the readouts and the status, every 500 ms (USB: 300 / 500 ms timers apart).
await withScope({ fft: false, fw: '0.22.15' }, async (s) => {
  link.kind = 'wifi';
  await sleep(300);
  const at = s.dev.written.length;
  await sleep(2600);
  const sent = s.dev.written.slice(at), n = (q: string) => sent.filter((c) => c === q).length;
  const held = n('WAV:FRAM?'), measured = n('WAV:MEAS? SCR') / 2;
  assert.ok(held >= 3 && held <= 6 && measured >= held - 1 && n('ACQ:STAT?') >= held - 1,
    `held passes ${held} in 2.6 s, ${measured} measured, ${n('ACQ:STAT?')} status reads`);
});
await withScope({ fft: false, fw: '0.22.15' }, async (s) => {
  s.knob.viewBusy = 1; // the WAV:MEAS? workspace is busy (another session): NAN, -200
  await until(() => previews(s.dev.written) >= 3, 'previews again after a busy one', 4000);
  const v = scopeData.version;
  await until(() => scopeData.version > v + 2, 'and new traces after it');
  assert.equal(useDev.getState().error, null, 'a busy preview is no toast');
});

scopeData.fft = { ch: 0, seq: 1, xinc: 1, xorig: 0, volts: new Float32Array(1) };
await withScope({ fft: true }, async (s) => {
  assert.equal(scopeData.fft, null, 'a new loop forgets the previous spectrum data');
  await until(() => s.reads.length >= 3, 'three full-window reads');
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
  s.knob.short = 0;
  const n = s.reads.length;
  await until(() => s.reads.length > n, 'the next regular read');
  useDev.setState({ fftSrc: 1 });
  await until(() => scopeData.fft?.ch === 1, 'a source change reads at once', 300);
  assert.equal(s.reads.at(-1)!.src, 'CHAN2');
  useDev.setState({ fft: false });
  await until(() => scopeData.fft === null, 'FFT off drops the data');
});

await withScope({ fft: true, cfg: { 'TRIG:STAT?': 'STOP' } }, async (s) => {
  await sleep(1600);
  assert.equal(s.reads.length, 1, 'stopped and unchanged: not read again');
  s.cfg['TIM:SCAL?'] = '1e-5';
  await until(() => scopeData.fft?.volts.length === 10_000, 'stopped, but the window changed: read again');
});

// 0.22 level: a stopped record read by previews and frames alike still counts once.
await withScope({ fft: false, fw: '0.22.15', cfg: { 'TRIG:STAT?': 'STOP' } }, async (s) => {
  const freq = () => scopeData.stats.get('0:freq')?.run;
  await until(() => freq()?.n === 1, '0.22, stopped: the first record measured');
  await until(() => previews(s.dev.written) >= 2 && s.dev.written.filter((c) => c === 'WAV:MEAS? SCR').length >= 1, '0.22, stopped: previews of the held record', 4000);
  await sleep(600); // more FRAM? passes with readouts due
  assert.equal(freq()?.n, 1, '0.22, stopped: counted once');
});

// --- full-record export (CSV, .sr): every channel in one transaction from one held record. A running scope is
// stopped for it and started again as it was (Single re-armed), with nothing else sent in between; channels of
// two records save no file and name the export.
const saved: { name: string; blob: Blob }[] = [];
{
  const blobs = new Map<string, Blob>();
  URL.createObjectURL = (b: Blob) => { const u = `blob:${blobs.size}`; blobs.set(u, b); return u; };
  URL.revokeObjectURL = () => {};
  (globalThis as { document?: unknown }).document = {
    createElement: () => ({ href: '', download: '', click(this: { href: string; download: string }) { saved.push({ name: this.download, blob: blobs.get(this.href)! }); } }),
  };
}
const EXPORT_READ = /^WAV:(SOUR CHAN[12]|POIN 0|POIN:MODE STR|PRE\?|STAR \d+|STOP \d+|DATA\?|SEQ\?)$/;
async function exported(s: Fake, fmt: 'csv' | 'sr') {
  await until(() => scopeData.frames.length === 2, 'live frames');
  const from = s.dev.written.length, files = saved.length;
  useDev.setState({ error: null });
  await exportScope(fmt);
  return { sent: s.dev.written.slice(from), file: saved.length > files ? saved.at(-1)! : null };
}

await withScope({ fft: false }, async (s) => {
  const { sent, file } = await exported(s, 'sr');
  const stop = sent.indexOf('STOP'), run = sent.indexOf('RUN');
  assert.ok(stop > 0 && sent[stop - 1] === 'TRIG:STAT?' && run > stop, `RUN: stopped, then started again: ${sent.join(' | ')}`);
  const inside = sent.slice(stop + 1, run);
  assert.deepEqual(inside.filter((c) => !EXPORT_READ.test(c)), [], 'only the export\'s reads while stopped');
  assert.equal(inside.filter((c) => c === 'WAV:DATA?').length, 2, 'both channels read while stopped');
  assert.ok(file?.name.endsWith('.sr') && file.blob.type === 'application/octet-stream', `a .sr file: ${file?.name}`);
  const bytes = Buffer.from(await file!.blob.arrayBuffer());
  assert.ok(bytes.subarray(0, 4).equals(Buffer.from('PK\x03\x04')) && bytes.includes('total analog=2\nanalog1=CH1\nanalog2=CH2'), 'a session of both channels');
  assert.equal(bytes.length > 2 * 65536 * 4, true, 'every sample of both records');
});

await withScope({ fft: false, cfg: { 'TRIG:STAT?': 'STOP' } }, async (s) => {
  const { sent, file } = await exported(s, 'csv');
  assert.deepEqual(sent.filter((c) => ['STOP', 'RUN', 'SING'].includes(c)), [], 'a stopped scope is left as it is');
  const rows = (await file!.blob.text()).trim().split('\n');
  assert.deepEqual([file!.name.endsWith('.csv'), rows[0], rows.length], [true, 'time_s,CH1_V,CH2_V', 65537], 'CSV: header and every sample');
});

await withScope({ fft: false, cfg: { 'TRIG:STAT?': 'WAIT', 'TRIG:SWE?': 'SING' } }, async (s) => {
  await until(() => useDev.getState().scope.sweep === 'SING', 'Single read');
  const { sent } = await exported(s, 'csv');
  assert.deepEqual(sent.filter((c) => ['STOP', 'RUN', 'SING'].includes(c)), ['STOP', 'SING'], 'an armed Single is re-armed, not run');
});

await withScope({ fft: false }, async (s) => {
  s.knob.drift = true; // the record changes on the device between the two reads
  const { file } = await exported(s, 'csv');
  assert.equal(file, null, 'channels of two records: no file');
  assert.match(useDev.getState().error ?? '', /^CSV export failed: channels came from different frames/);
});

// --- measurement statistics: a stopped scope repeats its record, counted once; a setting change restarts them
await withScope({ fft: false, pulse: true, cfg: { 'TRIG:STAT?': 'STOP' } }, async (s) => {
  const freq = () => scopeData.stats.get('0:freq')?.run;
  await until(() => freq()?.n === 1, 'stopped: the first record measured');
  const kept = scopeData.stats, meas = () => s.dev.written.filter((c) => c === 'WAV:MEAS? SCR').length, m0 = meas();
  const frames = () => s.dev.written.filter((c) => c === 'WAV:FRAM?').length, f0 = frames();
  await until(() => frames() >= f0 + 4, 'stopped: the held record still read');
  assert.deepEqual([meas(), scopeData.stats, freq()?.n, freq()?.mean], [m0, kept, 1, 1000], 'the held record measured and counted once, nothing reset');
  assert.equal(scopeData.meas[0]?.amp, 2, 'device readouts with the browser rise time merged in');
  const f = scopeData.frames[0], n = f.volts.length, wid = scopeData.meas[0]?.pwid ?? NaN;
  assert.ok(Math.abs(wid - ((n >> 1) - (n >> 2)) * f.xinc) < f.xinc / 100, `the browser's +Width merged into the device readouts: ${wid}`);
  assert.equal(scopeData.stats.get('0:pwid')?.run.n, 1, 'stopped: +Width counted once for the held record');
  const pm = scopeData.marks[0]?.pwid;
  assert.ok(pm && Math.abs(pm.t1 - pm.t0 - wid) < f.xinc / 100 && pm.t0 > f.xorig, `+Width markers of the measured record, on its time axis: ${JSON.stringify(pm)}`);
  assert.equal(scopeData.meas[0]?.pt, f.xinc, "the measured frame's time per point merged in");
  const m1 = meas();
  s.cfg['TIM:SCAL?'] = '1e-5';
  await until(() => scopeData.stats !== kept && freq()?.n === 1, 'stopped: a setting change restarts the statistics');
  const onePass = useDev.getState().scope.ch.filter((c) => c.on).length; // a WAV:MEAS? per channel
  assert.equal(meas(), m1 + onePass, 'stopped: the held record read under the new settings counts at once');
  s.cfg['TRIG:STAT?'] = 'TD';
  await until(() => (freq()?.n ?? 0) >= 3, 'running: each new record counted');
  const reply = s.cfg['WAV:MEAS? SCR'], running = scopeData.stats;
  s.cfg['WAV:MEAS? SCR'] = reply.replace(/^1000,/, '7,'); // the pass that sees the change may measure the old record
  s.cfg['TIM:SCAL?'] = '2e-5';
  await until(() => scopeData.stats !== running, 'running: a setting change restarts the statistics');
  await sleep(150); // that pass's WAV:MEAS? answered; the next one is ≥ 300 ms away
  assert.equal(freq(), undefined, 'running: the record of the changing pass stays out');
  s.cfg['WAV:MEAS? SCR'] = reply;
  await until(() => freq()?.n === 1 && freq()?.mean === 1000, 'running: the next pass measures again');
});

// --- record zoom on the fake: the zoomed window is read from the held record, measured once under a fresh key;
// a setting change, a new record, Run and Single each end it
await withScope({ fft: false, cfg: { 'TRIG:STAT?': 'STOP' } }, async (s) => {
  const freq = () => scopeData.stats.get('0:freq')?.run, zoomed = () => useDev.getState().zoom;
  const meas = () => s.dev.written.filter((c) => c === 'WAV:MEAS? SCR').length;
  const frames = () => s.dev.written.filter((c) => c === 'WAV:FRAM?').length;
  await until(() => freq()?.n === 1 && scopeData.record !== null, 'stopped: measured');
  const kept = scopeData.stats;
  zoomScope({ step: -1, at: 0.5 }); // 20 → 10 µs/div around the trigger at 32768
  assert.deepEqual(zoomed() && [zoomed()!.start, zoomed()!.len], [27768, 10000], 'one step in around the trigger');
  await until(() => scopeData.frames[0]?.win?.len === 10000, 'the zoomed window read');
  assert.ok(s.dev.written.includes('WAV:STAR 27769') && s.dev.written.includes('WAV:STOP 37768'), 'WAV:STAR/STOP of the zoomed window');
  await until(() => scopeData.stats !== kept && freq()?.n === 1, 'a zoom step restarts the statistics, the window counted');
  const m0 = meas(), f0 = frames();
  await until(() => frames() >= f0 + 4, 'zoomed: the held record still read');
  assert.deepEqual([meas(), freq()?.n], [m0, 1], 'the zoomed window measured once');
  s.cfg['TIM:SCAL?'] = '1e-5';
  await until(() => zoomed() === null, 'a timebase change on the meter ends the zoom');
  await until(() => useDev.getState().scope.tb === 1e-5 && scopeData.frames[0]?.win?.len === 10000, 'the new timebase shown as before');
  zoomScope({ step: -1, at: 0.5 });
  assert.ok(zoomed(), 'zoomed again');
  s.cfg['TRIG:STAT?'] = 'TD'; // the meter runs: new records
  await until(() => zoomed() === null, 'a new record ends the zoom');
  s.cfg['TRIG:STAT?'] = 'STOP';
  await until(() => useDev.getState().scopeStatus.stat === 'STOP', 'stopped again');
  for (const [name, act] of [['Run', scopeRun], ['Single', scopeSingle]] as const) {
    await until(() => { zoomScope({ step: -1, at: 0.5 }); return zoomed() !== null; }, `zoom before ${name}`);
    const done = act();
    assert.equal(zoomed(), null, `${name} ends the zoom`);
    await done;
    s.cfg['TRIG:STAT?'] = 'STOP';
    await until(() => useDev.getState().scopeStatus.stat === 'STOP', `stopped after ${name}`);
  }
});

// --- persistence: each new record adds once, a held one never; Stop, Run and a record zoom keep the image, a setting
// change and a new loop (reconnect) clear it
await withScope({ fft: false }, async (s) => {
  const p = scopeData.persist, stat = () => useDev.getState().scopeStatus.stat;
  let low = Infinity; // the lowest count seen since `watch` reset it: a clear shows as a drop
  const watch = setInterval(() => { low = Math.min(low, p.records); }, 1);
  try {
    useDev.setState({ persist: PERSIST_INFINITE });
    await until(() => p.records >= 3, 'running: records added');
    s.cfg['TRIG:STAT?'] = 'STOP';
    await until(() => stat() === 'STOP', 'stopped');
    await sleep(100);
    const held = p.records, frames = () => s.dev.written.filter((c) => c === 'WAV:FRAM?').length, f0 = frames();
    low = held;
    await until(() => frames() >= f0 + 3, 'stopped: the held record read again');
    zoomScope({ step: -1, at: 0.5 });
    await until(() => scopeData.frames[0]?.win?.len === 10000, 'the zoomed window read');
    assert.deepEqual([p.records, low], [held, held], 'a held record and a zoom add nothing, clear nothing');
    s.cfg['TRIG:STAT?'] = 'TD';
    await until(() => p.records >= held + 3, 'running again: records added');
    assert.equal(low, held, 'Stop, zoom and Run kept the image');
    s.cfg['CHAN1:SCAL?'] = '2';
    await until(() => low === 0 && p.records >= 2, 'a V/div change on the meter clears, then it fills again');
    const before = p.records;
    low = before;
    await stopLoop();
    runLoop('scope', scopeLoop);
    await until(() => low === 0, 'a new loop (reconnect) clears the image');
    assert.ok(p.grids[0].length === 1024 * 256 && before > 0, 'the grid stays its fixed size');
  } finally {
    clearInterval(watch);
    useDev.setState({ persist: 0 });
  }
});

// --- frame history: each new record kept once (a held one never), capped at 100; stepping shows older ones with the
// browser's readouts, sends nothing, counts nothing; V/div keeps it, a channel off, Run and a reconnect end it
await withScope({ fft: false }, async (s) => {
  const h = () => scopeData.history, k = () => useDev.getState().scopeHistory, stat = () => useDev.getState().scopeStatus.stat;
  await until(() => h().length === 100 && scopeData.frames[0]?.seq > 100, 'running: 100 records kept', 15000);
  const seqs = h().map((e) => e[0].seq);
  assert.ok(seqs.every((q, i) => !i || q > seqs[i - 1]) && seqs.at(-1)! - seqs[0] >= 99, `capped at the newest 100, oldest first (${seqs[0]}…${seqs.at(-1)})`);
  s.knob.pulse = true; // the newest records hold a 1 V pulse, the older ones a flat line
  await until(() => (scopeData.meas[0]?.vpp ?? 0) > 0.5, 'the pulse measured');
  s.cfg['TRIG:STAT?'] = 'STOP';
  await until(() => stat() === 'STOP', 'stopped');
  const n = h().length, newest = h().at(-1), frams = () => s.dev.written.filter((c) => c === 'WAV:FRAM?').length, f0 = frams();
  await until(() => frams() >= f0 + 3, 'stopped: the held record read again');
  assert.equal(h().at(-1), newest, 'a held record read again adds nothing');
  assert.equal(h().at(-1)![0].seq, scopeData.frames[0].seq, "the history's newest is the held record");
  const stats = scopeData.stats.get('0:vpp')?.run.n, run = link.run, tx = link.tx;
  let calls = 0;
  link.run = (...a: Parameters<typeof run>) => (calls++, run.apply(link, a));
  link.tx = (...a: Parameters<typeof tx>) => (calls++, tx.apply(link, a));
  try {
    stepHistory(1);
    assert.deepEqual([k(), scopeData.hist?.frames], [1, h().at(-2)], 'one back: the record before the held one');
    showHistory(Infinity);
    assert.deepEqual([k(), scopeData.hist?.frames], [n - 1, h()[0]], 'Home: the oldest');
    stepHistory(5);
    assert.equal(k(), n - 1, 'past the oldest: stays');
    assert.ok(shownMarks() === scopeData.hist?.marks && shownMarks()[0]?.pwid === null && scopeData.marks[0]?.pwid, "the oldest's markers are its own (flat: none)");
    assert.ok(shownMeas()[0]!.vpp < 0.1 && scopeData.meas[0]!.vpp > 0.5, `the oldest's readouts are its own (${shownMeas()[0]!.vpp} V, held ${scopeData.meas[0]!.vpp} V)`);
    for (let i = 0; i < 20; i++) stepHistory(i % 2 ? 1 : -1);
    showHistory(0);
    assert.deepEqual([k(), scopeData.hist, shownMeas(), shownMarks()], [0, null, scopeData.meas, scopeData.marks], 'End: the held record, its readouts and markers');
    stepHistory(-1);
    assert.equal(k(), 0, 'past the held record: stays');
    assert.equal(calls, 0, 'stepping sends nothing');
  } finally {
    link.run = run;
    link.tx = tx;
  }
  assert.equal(scopeData.stats.get('0:vpp')?.run.n, stats, 'stepping adds nothing to the statistics');
  stepHistory(3);
  s.cfg['CHAN1:SCAL?'] = '2';
  await until(() => useDev.getState().scope.ch[0].vdivMv === 2000, 'a V/div change on the meter read');
  await sleep(600); // passes after it
  assert.deepEqual([k(), h().length], [3, n], 'V/div while stopped keeps the history and the frame shown');
  const before = useDev.getState().scope; // Roll (store only, put back at once): no history to step
  useDev.setState({ scope: { ...before, roll: true, sweep: 'AUTO', tb: 0.5, trig: { ...before.trig, type: 'EDGE' } } });
  assert.equal(k(), 0, 'Roll: back to the held record');
  useDev.setState({ scope: before });
  stepHistory(3);
  assert.equal(k(), 3, 'out of Roll: steppable again');
  await scopeRun();
  await until(() => k() === 0 && stat() !== 'STOP', 'Run: back to live');
  await until(() => h().length === 100 && h().at(-1)![0].seq > newest![0].seq, 'running: new records kept');
  s.cfg['CHAN2:DISP?'] = '0';
  await until(() => !useDev.getState().scope.ch[1].on, 'CH2 off read');
  await until(() => h().length > 0 && h().every((e) => e.length === 1), 'CH2 off: the history starts again with CH1 only');
  assert.ok(h().length < 100, `CH2 off emptied it (${h().length} since)`);
  await stopLoop();
  runLoop('scope', scopeLoop);
  assert.equal(h().length, 0, 'a new loop (reconnect) empties it');
  s.cfg['CHAN2:DISP?'] = '1';
});
// Auto, every other record untriggered: kept trigger-relative, so all lie where the triggered ones do, as freezeRef puts them
await withScope({ fft: false, fw: '0.22.15', mixed: true, cfg: { 'WAV:PRE?': '0,0,65536,1,1e-8,0,0,0.01,0,128' } }, async () => {
  await until(() => scopeData.history.length >= 6, 'mixed records kept');
  const at = scopeData.history.map((e) => e[0].xorig); // raw: triggered and untriggered 32 767 samples apart
  assert.ok(at.every((x) => Math.abs(x - at[0]) < 1e-8), `kept at one trigger-relative place (${[...new Set(at)].join(', ')})`);
  freezeRef(0);
  assert.ok(Math.abs(scopeData.refs[0]!.xorig - at[0]) < 1e-8, `where freezeRef puts the trace (${scopeData.refs[0]!.xorig} vs ${at[0]})`);
  clearHistory();
  clearRef(0);
});

// --- phase/delay (CH2 vs CH1): on CH2's readouts, from one held record, counted once; a CH1 clip keeps them out of
// the statistics (CH2's own clip does already: they aren't clip safe)
await withScope({ fft: false, pulse: true, cfg: { 'TRIG:STAT?': 'STOP' } }, async (s) => {
  const delay = () => scopeData.stats.get('1:delay');
  await until(() => delay()?.run.n === 1, 'stopped: the pair measured');
  assert.equal(scopeData.meas[1]?.delay, 0, 'the same edge on both channels: delay 0');
  assert.ok(Number.isNaN(scopeData.meas[0]?.delay ?? 0), "CH1's readouts carry no delay");
  const frames = () => s.dev.written.filter((c) => c === 'WAV:FRAM?').length, f0 = frames();
  await until(() => frames() >= f0 + 3, 'stopped: the held record still read');
  assert.equal(delay()?.run.n, 1, 'stopped: the pair counted once');
  s.knob.clip1 = true;
  s.cfg['TIM:SCAL?'] = '1e-5'; // a new window: statistics restart, measured again
  await until(() => (delay()?.skipped ?? 0) >= 1, 'CH1 clipped: the delay reading left out');
  assert.deepEqual([delay()?.run.n, scopeData.meas[0]?.clipped, Number.isFinite(scopeData.meas[1]?.delay)], [0, true, true], 'a CH1 clip keeps the delay out of the statistics, still shown');
});

// Bench 0.30.0: Single after a stopped record shown at another timebase. The settings (the geometry key) stay,
// the record's sample interval moves (here 10 → 40 ns): the frames must cover the 200 µs screen again.
await withScope({ fft: false }, async (s) => {
  const covers = () => { const f = scopeData.frames[0]; return f ? f.xinc * f.volts.length : 0; };
  await until(() => Math.abs(covers() - 2e-4) < 1e-6 && s.dev.written.includes('WAV:FRAM?'), 'one-acquisition frames cover the screen');
  s.knob.xinc = 4e-8;
  s.cfg['WAV:PRE?'] = `0,0,65536,1,4e-8,${-4e-8 * 32768},0,0.01,0,128`;
  await until(() => scopeData.frames[0]?.win?.interval === 4e-8 && Math.abs(covers() - 2e-4) < 1e-6, 'a new sample interval: the geometry read again, the screen covered');
});

await withScope({ fft: false }, async (s) => {
  s.knob.roll = true;
  const n = () => scopeData.stats.get('0:freq')?.run.n ?? 0;
  await until(() => n() >= 1, 'Roll: measured');
  const n0 = n();
  await until(() => n() >= n0 + 2, 'Roll: one record whose seq never moves is still measured while running');
});

await withScope({ fft: true, samples: 524_288, cfg: { 'TIM:SCAL?': '1e-3' } }, async (s) => {
  await until(() => !!scopeData.fft, 'long window read');
  assert.deepEqual([s.reads[0].star, s.reads[0].stop], [229_377, 294_912], 'the middle 65 536 samples');
  assert.deepEqual([scopeData.fft!.volts.length, scopeData.fft!.screen], [65_536, 524_288]);
});

for (const rail of [0, 255]) {
  await withScope({ fft: true }, async (s) => {
    s.knob.rail = rail;
    await until(() => scopeData.fft?.clipped === true, `a byte at ${rail} marks the window clipped`);
  });
}

// Reference waveforms: a frozen copy of the trace on screen, kept when the loop restarts (a reconnect does).
await withScope({ fft: false, cfg: { 'CHAN2:DISP?': '0' } }, async () => {
  await until(() => scopeData.frames.some((f) => f.ch === 0), 'refs: a CH1 frame arrives');
  assert.equal(freezeRef(1), false, 'refs: CH2 off, no trace to freeze');
  assert.equal(freezeRef(0), true, 'refs: CH1 frozen');
  const r1 = scopeData.refs[0], live = scopeData.frames.find((f) => f.ch === 0)!;
  assert.ok(r1 && r1.volts !== live.volts && r1.lo !== live.lo && r1.volts.length === live.volts.length, 'refs: a copy, not the live buffers');
  assert.equal(scopeData.refs[1], null, 'refs: R2 still empty');
  await stopLoop();
  runLoop('scope', scopeLoop);
  assert.deepEqual([scopeData.frames.length, scopeData.refs[0]], [0, r1], 'refs: a loop restart clears the trace, keeps R1');
  clearRef(0);
  assert.deepEqual(scopeData.refs, [null, null], 'refs: R1 cleared');
});

// --- live tests (io/scopeLive.ts): every measured capture against a kept reference, a trend, limits with Stop on fail
await withScope({ fft: false, cfg: { 'CHAN2:DISP?': '0' } }, async (s) => {
  const live = useLive.getState, stops = () => s.dev.written.filter((c) => c === 'STOP').length;
  await until(() => scopeData.stats.size > 0, 'live: measured');
  assert.equal(keepRef(1), 'No CH2 trace yet', 'live: CH2 off, nothing to keep');
  assert.equal(keepRef(0), null, 'live: CH1 kept');
  const ref = live().refs[0], ch = useDev.getState().scope.ch[0];
  assert.deepEqual([ref.vdiv, ref.offsetDiv, live().against], [(ch.vdivMv * ch.probe) / 1000, ch.offsetDiv, ref.id], 'live: with its scale, and compared at once');
  await until(() => live().result !== null, 'live: the next capture is compared');
  assert.deepEqual([live().result!.rms, live().result!.failed], [0, 0], 'live: the same signal, no deviation');
  startTrend('0:vpp');
  useLive.setState({ limits: [{ pick: '0:vpp', mode: 'range', a: '1', b: '3' }], mask: true, stop: true });
  startTest();
  await until(() => live().test.tally.passed >= 2 && live().trend.length >= 2, 'live: captures pass, the trend grows');
  assert.deepEqual([live().trend[0].v, live().test.tally.failed, stops()], [2, 0, 0], 'live: the readout of the capture; nothing stopped');
  // A limit being retyped says nothing yet: no capture may pass by it.
  useLive.setState({ limits: [{ pick: '0:vpp', mode: 'range', a: '', b: '' }], mask: false });
  const held = live().test.tally.tested, seen = live().trend.length;
  await until(() => live().trend.length >= seen + 2, 'live: captures go on');
  assert.equal(live().test.tally.tested, held, 'live: without a criterion nothing is counted');
  useLive.setState({ trendPick: null });
  assert.equal(live().trendOf, '0:vpp', 'live: a stopped trend still knows its readout');
  useLive.setState({ limits: [{ pick: '0:vpp', mode: 'range', a: '', b: '1.5' }], mask: true });
  await until(() => live().test.tally.failed === 1, 'live: over the limit');
  assert.deepEqual([live().test.on, live().test.last?.why], [false, ['0:vpp']], 'live: Stop on fail ends the test, with the reason');
  await until(() => stops() === 1, 'live: and stops the scope');
  useLive.setState({ refs: [], against: null, result: null, limits: [], mask: false, stop: false, trendPick: null, trendOf: null, trend: [] });
});

await withScope({ fft: true, cfg: { 'CHAN1:DISP?': '0' } }, async () => {
  await until(() => scopeData.fft?.ch === 1, 'source off: the other channel');
});

await withScope({ fft: true, fw: '0.21.7' }, async (s) => {
  await until(() => scopeData.fft?.volts.length === 20_000, '0.21.7 reads the full window too');
  assert.ok(!s.dev.written.some((c) => /FRAM|POIN:MODE|MEAS\?/.test(c)), '0.21.7 never gets 0.21.9 commands, FFT on');
});

// --- Decoder workspace: no trace read; DEC:STAT?/DEC:RES? every 500 ms, the CSV once per new revision; a
// failed download keeps the table and retries; X-Y left on changes nothing here ----
const dec_ = () => useDev.getState().decoder;
const decSent = (s: Fake, from = 0) => s.dev.written.slice(from).filter((c) => c.startsWith('DEC:'));
await withScope({ fft: true, decoder: true, xy: true, fw: '0.21.19' }, async (s) => {
  const count = (q: string) => s.dev.written.filter((c) => c === q).length;
  await until(() => dec_()?.table?.events[0]?.ascii === 'H', 'decoded events reach the store');
  assert.deepEqual(dec_()?.res, { status: 'done', protocol: 'UART', events: 1, lost: 0, dropped: 0, hash: '0x1', revision: 5 });
  assert.equal(dec_()?.table?.csv, s.decoder.csv, 'the meter\'s CSV text kept as sent, for the CSV button');
  await sleep(1600);
  assert.ok(!s.dev.written.some((c) => /^WAV:(FRAM\?|VIEW\?|MEAS\?|DATA\?)/.test(c)), 'no trace, readout or FFT read');
  assert.equal(count('DEC:DATA?'), 1, 'an unchanged result is downloaded once');
  assert.ok(count('DEC:RES?') >= 3 && count('DEC:RES?') <= 5, `${count('DEC:RES?')} checks in ~2 s, 500 ms apart`);
  const lead = s.dev.written.indexOf('DEC:STAT?');
  assert.deepEqual(s.dev.written.slice(lead, lead + 3), ['DEC:STAT?', 'DEC:RES?', '*CLS'], 'one batch; *CLS clears a -230');
  assert.ok(!decSent(s).some((c) => !c.includes('?')), 'below 0.22.12: read only, nothing set');
  assert.match(useDev.getState().stats, /decoder [\d.]+ checks\/s/, 'status bar: decoder checks, not fps');

  s.decoder.rev = 6;
  await until(() => count('DEC:DATA?') === 2 && dec_()?.table?.revision === 6, 'a new revision is downloaded', 1500);

  s.decoder.fail = true;
  s.decoder.rev = 7;
  await until(() => count('DEC:DATA?') >= 3, 'revision 7 is tried', 1500);
  await sleep(100);
  assert.equal(dec_()?.table?.revision, 6, 'a failed download keeps the last table');
  s.decoder.fail = false;
  await until(() => dec_()?.table?.revision === 7, 'and is retried at the next check', 1500);

  s.decoder.on = false;
  const before = count('DEC:DATA?');
  await until(() => dec_()?.on === false, 'decoder off at the meter is seen', 1500);
  assert.equal(dec_()?.table, null, 'no events with the meter decoder off');
  await sleep(700);
  assert.equal(count('DEC:DATA?'), before, 'nothing downloaded with the meter decoder off');
});
useDev.setState({ xy: false });

// Trace → Decoder → Trace: same loop (statistics kept), no trace drawn from before; entering releases the
// record the Trace held (WAV:SNAP before the first decoder check: capture goes on, not 10 s later), its status
// read rides a lease (WAV:SEQ? first); the first trace pass reads its geometry again (WAV:PRE?), and nothing
// of the decoder is sent on the Trace.
await withScope({ fft: false, fw: '0.21.9' }, async (s) => {
  await until(() => scopeData.version >= 4, 'trace frames');
  const stats = scopeData.stats, mark = s.dev.written.length;
  useDev.setState({ workspace: { scope: 'decoder' } });
  await until(() => s.dev.written.slice(mark).includes('DEC:RES?'), 'the decoder is read');
  assert.equal(scopeData.frames.length, 0, 'entering the Decoder drops the trace');
  const entry = s.dev.written.slice(mark, mark + s.dev.written.slice(mark).indexOf('DEC:STAT?'));
  const seq = entry.lastIndexOf('WAV:SEQ?'), snap = entry.lastIndexOf('WAV:SNAP');
  assert.ok(seq >= 0 && snap > seq && entry.slice(seq).includes('TRIG:STAT?'), `entry: status on a lease, then the record released: ${entry.slice(-8)}`);
  const back = s.dev.written.length;
  useDev.setState({ workspace: { scope: 'trace' } });
  await until(() => scopeData.frames.length > 0, 'the trace comes back');
  await sleep(600);
  const after = s.dev.written.slice(back);
  assert.equal(scopeData.stats, stats, 'no loop restart, statistics kept');
  assert.ok(after.includes('WAV:PRE?'), 'the first trace pass reads like after a setting change');
  assert.ok(!after.slice(after.indexOf('WAV:PRE?')).some((c) => c.startsWith('DEC:')), 'no DEC: on the Trace');
  assert.ok(!s.dev.written.some((c) => c.startsWith('DEC:PROT')), 'below 0.22.12 leaving sends nothing (no setup there)');
});

// Setup (0.22.12+): opening changes nothing at the meter; a protocol click is the only thing that switches it
// on; Off and leaving switch it off; the meter's own changes are adopted.
const dec = () => useDev.getState().dec;
const writes = (s: Fake, from = 0) => decSent(s, from).filter((c) => !c.includes('?'));
await withScope({ fft: false, decoder: true, fw: '0.22.15' }, async (s) => {
  useDev.setState({ link: 'connected' }); // edits reach the meter only on a connected link
  s.decoder.vals['DEC:UART:BAUD'] = '9600';
  await until(() => dec().prot === 'UART' && dec().baud === 9600, 'a protocol on at the meter is shown as chosen, with its settings');
  assert.deepEqual(writes(s), [], 'opening sends no DEC: setting');

  let mark = s.dev.written.length;
  s.decoder.vals['DEC:I2C:SDA'] = 'CHAN2'; // not the panel's default
  useDev.getState().patch('dec', { prot: 'I2C' });
  await until(() => s.decoder.prot === 'I2C', 'a click switches the protocol');
  // The new settings hash brings the readback forward, once past the settle time (not dropped inside it)
  await until(() => dec().i2cSda === 'CHAN2', 'the protocol\'s own settings are the meter\'s within ~2 s, not the defaults', 2500);
  assert.deepEqual(writes(s, mark), ['DEC:PROT I2C'], 'a click sends DEC:PROT once, no setting');

  mark = s.dev.written.length;
  useDev.getState().patch('dec', { thr1: 3.3 });
  await until(() => s.decoder.vals['DEC:THR:CHAN1'] === '3.300', 'a setting is sent on the meter\'s step');
  s.decoder.refuse['DEC:THR:CHAN2'] = '-222,"Data out of range"';
  s.decoder.vals['DEC:THR:CHAN2'] = '1.650';
  const errors = useDev.getState().errors;
  useDev.getState().patch('dec', { thr2: 5 });
  await until(() => useDev.getState().errors === errors + 1 && dec().thr2 === 1.65, 'a refusal: one toast, the field back to the meter\'s value');

  // The meter's menu changes a setting: shown after the next readback; a local edit isn't overwritten by one.
  s.decoder.vals['DEC:THR:CHAN1'] = '2.500';
  s.decoder.hash++;
  await until(() => dec().thr1 === 2.5, 'a change on the meter shows within ~5 s', 6000);
  useDev.getState().patch('dec', { thr1: 1.2 });
  await sleep(300);
  assert.equal(dec().thr1, 1.2, 'a readback right after an edit leaves it');

  mark = s.dev.written.length;
  useDev.getState().patch('dec', { prot: 'OFF' });
  await until(() => !s.decoder.on, 'Off switches the decoder off');
  assert.deepEqual(writes(s, mark), ['DEC:PROT OFF'], 'Off sends DEC:PROT OFF only');

  // Turned on at the meter while shown: adopted, nothing written.
  await sleep(1600);
  mark = s.dev.written.length;
  s.decoder.prot = 'SPI';
  s.decoder.on = true;
  await until(() => dec().prot === 'SPI', 'turned on at the meter: adopted', 6000);
  assert.deepEqual(writes(s, mark), [], 'adopting writes nothing');

  // Another protocol chosen on the meter's menu: shown within about a second (the result names it), not at
  // the next 5 s readback (the readbacks after the step above have run by then).
  await sleep(1600);
  s.decoder.prot = 'UART';
  await until(() => dec().prot === 'UART', 'a protocol changed at the meter shows within ~1 s', 1500);

  // Turned off at the meter while shown: the message, the list, nothing sent.
  mark = s.dev.written.length;
  s.decoder.on = false;
  await until(() => dec().prot === 'OFF' && dec_()?.offAtMeter === true, 'turned off at the meter: said so');
  assert.deepEqual(writes(s, mark), [], 'no command to turn it back on');

  // A click, then Trace before its flush ran, on a link slower than the flush delay: the OFF is the last word.
  s.decoder.lag = 150;
  useDev.getState().patch('dec', { prot: 'SPI' });
  useDev.setState({ workspace: { scope: 'trace' } });
  await sleep(500);
  s.decoder.lag = 0;
  assert.equal(s.decoder.on, false, 'a protocol click just before leaving does not follow the OFF');
  useDev.setState({ workspace: { scope: 'decoder' } });
  await until(() => dec_() !== null, 'back on the Decoder');

  // Leaving (owner decision): DEC:PROT OFF once, no protocol kept in the panel; then no DEC: on the Trace, even
  // when the meter turns it on meanwhile; back on the Decoder, the list (the meter's own state read again).
  useDev.getState().patch('dec', { prot: 'UART' });
  await until(() => s.decoder.on, 'chosen again');
  await sleep(1600);
  mark = s.dev.written.length;
  useDev.setState({ workspace: { scope: 'trace' } });
  await until(() => !s.decoder.on, 'leaving switches the meter\'s decoder off');
  assert.deepEqual([writes(s, mark), dec().prot], [['DEC:PROT OFF'], 'OFF'], 'one DEC:PROT OFF, no protocol kept');
  mark = s.dev.written.length;
  s.decoder.on = true;
  await sleep(1200);
  assert.deepEqual(decSent(s, mark), [], 'Trace: no DEC: command');
  s.decoder.on = false;
  useDev.setState({ workspace: { scope: 'decoder' } });
  await until(() => dec_() !== null, 'back on the Decoder');
  assert.equal(dec().prot, 'OFF', 'reopens on the list');
  useDev.setState({ link: 'disconnected' });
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
  });
  const cfg = {
    'TRIG:MODE?': 'SLOP', 'TRIG:WHEN?': 'INS', 'TRIG:TIME:LOW?': '2.5e-4', 'TRIG:TIME:UPP?': '4e-4',
    'TRIG:LEV:LOW?': '5.03974798322e-1', 'TRIG:LEV:HIGH?': '2.01589919329e+0', 'TRIG:EDGE:SLOP?': 'NEG',
  };
  await withScope({ fft: false, fw: '0.21.19', cfg }, async () => {
    await until(() => trig().type === 'SLOP', '0.21.19 reads the trigger type');
    const t = trig();
    assert.deepEqual([t.when, t.tLow, t.tUpp, t.lvLow, t.lvHigh, t.slope], ['INS', 2.5e-4, 4e-4, 0.503974798322, 2.01589919329, 'NEG']);
  });
  // Video (0.22.11) set on the meter: shown as it is, nothing sent for it, until the user picks a type.
  // No gate: older firmware never answers VID.
  await withScope({ fft: false, fw: '0.21.19', cfg: { 'TRIG:MODE?': 'VID' } }, async (s) => {
    await until(() => trig().type === 'VID', 'a Video trigger set on the meter is shown');
    await sleep(200);
    assert.ok(!s.dev.written.some((c) => c.startsWith('TRIG:MODE ')), 'nothing is sent for a Video trigger');
    useDev.setState({ link: 'connected' }); // edits reach the meter only on a connected link
    useDev.getState().patch('scope', { trig: { ...trig(), type: 'EDGE' } });
    await until(() => s.dev.written.includes('TRIG:MODE EDGE'), 'picking Edge leaves Video on the meter');
    useDev.setState({ link: 'disconnected' });
  });
}

// --- Single, then waiting for a trigger (no frames, so no full settings read): the loop still
// learns the device is in Single, and Run restores Auto first instead of re-arming another single
{
  let swe = 'AUTO'; // the device's sweep: Single is pressed once the loop is running
  const dev = fakePort((c) => ({ '*IDN?': IDN, 'TRIG:STAT?': 'WAIT', 'TRIG:SWE?': swe, 'ACQ:PROG?': '1,9,100,0', 'CHAN1:DISP?': '1', 'SYST:ERR?': '0,"No error"' })[c] ?? (c.includes('?') ? 'NAN' : null));
  useDev.setState({ ...asMeter({ model: 'DS1052', serial: 'T', fw: '0.21.9' }), fft: false });
  useDev.getState().patch('scope', { sweep: 'AUTO' });
  useDev.setState({ scopeStatus: { ...useDev.getState().scopeStatus, lastSweep: 'AUTO' } });
  await link.open(dev.port);
  runLoop('scope', scopeLoop);
  const polledAfterSettings = () => dev.written.slice(dev.written.indexOf('TRIG:EDGE:SOUR?') + 1).filter((c) => c === 'TRIG:STAT?').length;
  await until(() => dev.written.includes('TRIG:EDGE:SOUR?') && polledAfterSettings() >= 2, 'past the first full settings read', 3000);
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
}

// --- a slider drag while each batch waits (behind a frame read): one batch in flight, the last value
// sent last, instead of one queued batch per 60 ms, each restarting the device's capture
{
  const dev = fakePort((c) => (c === 'SYST:ERR?' ? { after: 300, reply: '0,"No error"' } : c.includes('?') ? 'NAN' : null));
  useDev.setState({ ...asMeter({ model: 'DS1052', serial: 'T', fw: '0.21.9' }, 'ZT703S') });
  await link.open(dev.port);
  remote('scope', {}, true); // what the device has: the diff base
  useDev.setState({ link: 'connected' });
  for (let k = 1; k <= 30; k++) {
    useDev.getState().patch('scope', { trig: { ...useDev.getState().scope.trig, level: k / 100 } });
    await sleep(20);
  }
  const lev = () => dev.written.filter((c) => c.startsWith('TRIG:EDGE:LEV'));
  await until(() => lev().at(-1) === 'TRIG:EDGE:LEV 0.3', 'the final value is sent');
  assert.ok(lev().length <= 4, `${lev().length} level batches for a 0.6 s drag`);

  const s0 = useDev.getState().scope;
  remote('scope', { ...s0, trig: { ...s0.trig } }, true);
  assert.equal(useDev.getState().scope, s0, 'an unchanged readback keeps the slice (no re-render)');
  useDev.setState({ link: 'disconnected' });

  // *OPC? waits for the ZT706S module's acknowledge; the ZT703S's own DAC needs no extra round trip.
  for (const model of ['ZT706S', 'ZT703S'] as const) {
    useDev.setState({ model, caps: openoscCaps(model, '0.21.9') });
    const from = dev.written.length;
    await ctl(['SOUR:FREQ 100']);
    assert.equal(dev.written.slice(from).includes('*OPC?'), model === 'ZT706S', `${model}: *OPC? after a generator command`);
  }
  await link.close();
}

// --- both channels' readouts: one WAV:SOUR a pass, from the source already set (each is a device pass while the
// record is held), and each channel still gets its own readout -----------------------------------------------
await withScope({ fft: false }, async (s) => {
  s.knob.meas2 = '2000';
  await until(() => scopeData.meas[1]?.freq === 2000, 'CH2 readout', 3000);
  const from = s.dev.written.length;
  await sleep(1500);
  const sent = s.dev.written.slice(from), passes = sent.filter((c) => c === 'WAV:MEAS? SCR').length / 2;
  const sours = sent.filter((c) => c.startsWith('WAV:SOUR ')).length;
  assert.ok(passes >= 3 && sours <= passes + 1, `${sours} WAV:SOUR for ${passes} readout passes`);
  assert.deepEqual([scopeData.meas[0]?.freq, scopeData.meas[1]?.freq], [1000, 2000], 'each channel its own readout');
});

// --- a hidden tab over Wi-Fi paces the live loop and releases each record (a held one pauses the device's display) -
{
  const doc = globalThis as { document?: { hidden?: boolean } };
  const rate = async (hidden: boolean) => {
    let n = 0, snaps = 0;
    await withScope({ fft: false, fw: '0.22.15' }, async (s) => {
      link.kind = 'wifi';
      doc.document!.hidden = hidden;
      await sleep(300);
      const v0 = s.views.length, w0 = s.dev.written.length;
      await sleep(1500);
      n = s.views.length - v0;
      snaps = s.dev.written.slice(w0).filter((c) => c === 'WAV:SNAP').length;
    });
    doc.document!.hidden = false;
    return [n, snaps];
  };
  const [shown] = await rate(false), [hidden, snaps] = await rate(true);
  assert.ok(hidden > 0 && hidden <= 20 && shown > 2 * hidden, `previews in 1.5 s: ${shown} shown, ${hidden} hidden`);
  assert.ok(snaps > 0, `hidden: passes let their record go (${snaps} WAV:SNAP, ${hidden} previews)`);
}

// --- Curve trace: the generator is read first, so a shape changed on the meter's keys (store still TRI from an
// earlier read) still ends on the triangle; output on/off is never sent
{
  const dev = fakePort((c) => ({ 'SOUR:FUNC?': 'SINusoid', 'SOUR:FREQ?': '1000', 'SOUR:PULS:DCYC?': '50', 'OUTP?': '0', 'OUTP:STAR?': 'OFF',
    'SOUR:LEV:PROF?': 'Dedicated', 'SOUR:LEV:LOW?': '0', 'SOUR:LEV:HIGH?': '4095', 'SOUR:SQU:DRIV?': 'FACT', 'SYST:ERR?': '0,"No error"' })[c] ?? (c.includes('?') ? 'NAN' : null));
  useDev.setState({ ...asMeter({ model: 'DS1052', serial: 'T', fw: '0.21.9' }, 'ZT703S') });
  await link.open(dev.port);
  const g0 = useDev.getState().gen;
  remote('gen', { ...g0, shape: 'TRI', freq: 20, prof: 'CUST', low: 0, high: 4095 }, true); // a stale read: the meter moved since
  useDev.setState({ link: 'connected' });
  const from = dev.written.length;
  await curveTrace();
  await until(() => dev.written.slice(from).includes('SOUR:FUNC TRIangle'), 'the triangle is sent although the store said TRI');
  const sent = dev.written.slice(from);
  assert.ok(sent.indexOf('SOUR:FUNC?') < sent.indexOf('SOUR:FUNC TRIangle'), `read before set: ${sent.join(' | ')}`);
  assert.ok(sent.includes('SOUR:LEV:PROF CUSTom') && sent.includes('SOUR:FREQ 20'), `custom levels at 20 Hz: ${sent.join(' | ')}`);
  assert.ok(!sent.some((c) => c.startsWith('OUTP ')), 'output on/off untouched');
  assert.deepEqual([useDev.getState().xyAxes, useDev.getState().math.perR], [{ x: 'CH2', y: 'MATH' }, true], 'X CH2, Y MATH ÷ R');
  useDev.setState({ link: 'disconnected' });
  await link.close();
}

passed('check-scope');
