// Self-check for the scope loop against a fake scope: frames, settings reads, FFT, decoder, trigger,
// Single, slider drags. Run: `npm run check`.
import assert from 'node:assert/strict';
import { sleep } from '../src/link.ts';
import { ctl, link, remote, runLoop, stopLoop } from '../src/io/core.ts';
import '../src/io/index.ts'; // the store → SCPI subscription, as in the app
import { scopeData, scopeLoop, scopeRun } from '../src/io/scope.ts';
import { useDev } from '../src/store.ts';
import { ACQ_SETT_FIELDS, ACQ_STAT_FIELDS, type Answer, check, distinct, enc, fakePort, grouped, IDN, passed, tableDevice, until } from './fake-device.mts';

// --- scope loop: 0.21.9 reads both channels with one WAV:FRAM? (PEAK when decimated) plus the device's readouts; 0.21.7 never gets a command it doesn't know (-113)
function fakeScope(samples = 65536) { // samples < ACQ:MDEP?: a Roll record still filling
  const w = { star: 1, stop: 0, poin: 0, peak: false, seq: 0, src: 'CHAN1' };
  // Full-window reads (WAV:DATA? with WAV:POIN 0): each is logged; the knobs spoil its reply.
  const reads: { at: number; src: string; star: number; stop: number }[] = [];
  const knob = { seqSkew: 0, short: 0, rail: 128, roll: false, cutField: 0, extraField: false, nanOnce: false, viewBusy: 0 }; // roll: one growing record, its seq fixed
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
    return { n: Math.ceil(n / stride), stride, peak: buckets > 0 || (w.peak && w.poin > 0) };
  };
  const views: { star: number; stop: number }[] = []; // the window each WAV:VIEW? was sent with
  const data = () => {
    const p = points(), bytes = new Uint8Array(p.n * (p.peak ? 2 : 1) - (w.poin ? 0 : knob.short)).fill(128);
    if (!w.poin) { bytes[7] = knob.rail; reads.push({ at: performance.now(), src: w.src, star: w.star, stop: w.stop }); }
    return block(bytes);
  };
  const frame = (buckets = 0) => {
    const p = points(buckets), pre = `0,${p.peak ? 1 : 0},${p.n},1,${1e-8 * p.stride},${1e-8 * (w.star - 1 - trig)},0,0.01,0,128`;
    const shown = [1, 2].filter((n) => cfg[`CHAN${n}:DISP?`] === '1');
    if (cfg['TRIG:STAT?'] !== 'STOP' && !knob.roll) w.seq++; // a held record keeps its sequence
    const head = enc.encode(`${w.seq},${shown.length}\n${shown.map((n) => `CHAN${n},${pre}\n`).join('')}`);
    return block(Uint8Array.from([...head, ...new Uint8Array(shown.length * p.n * (p.peak ? 2 : 1)).fill(128)]));
  };
  const setting: Record<string, (arg: string) => void> = {
    'WAV:SOUR': (a) => (w.src = a), 'WAV:STAR': (a) => (w.star = +a), 'WAV:STOP': (a) => (w.stop = +a),
    'WAV:POIN': (a) => (w.poin = +a), 'WAV:POIN:MODE': (a) => (w.peak = a === 'PEAK'),
  };
  // The meter's decoder (scpi/decode.cpp): an error query answers NAN and queues its code.
  const decoder = { stat: '1', rev: 5, fail: false, csv: '# protocol=uart\r\nstart_s,kind,data_hex,data_ascii,flags\r\n0.001,uart_data,48,"H",\r\n' };
  const wave: Record<string, () => Answer> = {
    'WAV:SEQ?': () => String(w.seq + (w.poin ? 0 : knob.seqSkew)), 'WAV:DATA?': data, 'WAV:FRAM?': () => frame(),
    // 0.22.7: the record is released once staged; -200 (NAN) when the WAV:MEAS? workspace is busy
    'WAV:VIEW? 1024': () => (knob.viewBusy ? (knob.viewBusy--, 'NAN') : (views.push({ star: w.star, stop: w.stop }), frame(1024))),
    'DEC:STAT?': () => decoder.stat,
    'DEC:RES?': () => (decoder.stat === '1' ? `done,UART,1,0,0,0,0,10,10,1,${w.seq},1,0,0x0,0x0,1,1,${decoder.rev}` : 'NAN'),
    'DEC:DATA?': () => (decoder.fail || decoder.stat !== '1' ? 'NAN' : block(enc.encode(decoder.csv))),
    // 0.22.9 grouped reads, from the same answers (cutField / extraField: a later firmware's list)
    'ACQ:STAT?': () => grouped(ACQ_STAT_FIELDS, (q) => cfg[q]),
    'ACQ:SETT?': () => {
      if (knob.nanOnce) return (knob.nanOnce = false), 'NAN'; // the query failed this once (busy)
      const sent = knob.extraField ? [...ACQ_SETT_FIELDS, 'X'] : ACQ_SETT_FIELDS.slice(0, ACQ_SETT_FIELDS.length - knob.cutField);
      return grouped(sent, (q) => cfg[q]);
    },
  };
  const dev = tableDevice(setting, wave, cfg);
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
  check(11);

  const scale = { yinc: 0.01, zero: 0, yref: 128 }, win = { first: 22768, end: 42768, interval: 1e-8 };
  assert.deepEqual(scopeData.frames.map((x) => [x.win, x.scale]), [[win, scale], [win, scale]], 'WAV:FRAM? frames say where they sit and how they scale');

  const fftSent = await runScope('0.21.9', true);
  assert.ok(fftSent.includes('WAV:POIN 1024') && fftSent.includes('WAV:POIN:MODE PEAK') && !fftSent.includes('WAV:POIN 2048'), 'FFT leaves the trace decimation alone');
  assert.ok(scopeData.frames[0].lo && scopeData.frames[1].hi, 'trace frames keep their envelope with FFT on');
  check(3);

  const filling = await runScope('0.21.9', false, 788);
  assert.ok(!filling.includes('WAV:FRAM?') && filling.includes('WAV:DATA?'), 'a record short of ACQ:MDEP? never sets the WAV:FRAM? geometry');
  assert.equal(repeatedPre(filling), 0, 'no second WAV:PRE? on a channel before its data (filling record)');
  check(2);

  const old = await runScope('0.21.7', false);
  assert.ok(scopeData.frames.length === 2 && old.includes('WAV:DATA?'), '0.21.7: per-channel reads');
  assert.ok(!old.some((c) => /FRAM|POIN:MODE|MEAS\?/.test(c)), '0.21.7 never gets 0.21.9 commands');
  assert.equal(scopeData.meas[0]?.src, 'HOST', '0.21.7: readouts computed in the browser');
  assert.deepEqual(scopeData.frames[0].win, { first: 22768, end: 42768, interval: 1e-8 }, 'per-channel frames say where they sit');
  assert.deepEqual(scopeData.frames[0].scale, { yinc: 0.01, zero: 0, yref: 128 });
  check(5);

  // 0.21.19 gets exactly the commands it got before 0.22 support: nothing newer firmware adds.
  assert.deepEqual(distinct(await runScope('0.21.19', false)), SCOPE_0_21_19, 'scope loop commands on 0.21.19 unchanged');
  check();

  // 0.22 level: the 35 single status/settings queries become ACQ:STAT? and ACQ:SETT?, same store result.
  const single = { scope: useDev.getState().scope, status: useDev.getState().scopeStatus };
  const st0 = useDev.getState().scope;
  useDev.setState({ scope: { ...st0, tb: 3, ch: [{ ...st0.ch[0], probe: 1000 }, { ...st0.ch[1], on: false }], trig: { ...st0.trig, src: 2 } } }); // scrambled
  const v22 = await runScope('0.22.15', false);
  assert.ok(v22.includes('ACQ:STAT?') && v22.includes('ACQ:SETT?'), '0.22.15 reads grouped');
  assert.ok(!v22.some((c) => /^(CHAN\d|TIM|TRIG|ACQ:(SRAT|PROG|MDEP|ROLL|INT)|MEAS|SYST:REM)[A-Z0-9:]*\?$/.test(c)), 'and none of the single queries');
  const { lastSweep: _a, capture: _b, ...st22 } = useDev.getState().scopeStatus, { lastSweep: _c, capture: _d, ...st21 } = single.status;
  assert.deepEqual(useDev.getState().scope, single.scope, 'grouped reads give the same settings as the single queries');
  assert.deepEqual(st22, st21, 'and the same status');
  check(4);

  // WAV:STAR/STOP/POIN/POIN:MODE are session variables, each a device pass while capture is paused:
  // stated once per channel on the geometry pass, then FRAM? alone while the window holds.
  const frames = sent.filter((c) => c === 'WAV:FRAM?').length, poin = sent.filter((c) => c === 'WAV:POIN 1024').length;
  assert.ok(frames >= 3 && poin <= 2, `${frames} WAV:FRAM?, ${poin} WAV:POIN 1024`);
  check();
}

// --- grouped replies from a later firmware: an appended field is ignored; a missing one drops that read and
// the connection goes back to single queries (we can't tell which field went); a whole NAN (busy, -230) drops
// only that read. The fallback ends with the connection: the next one reads grouped again.
for (const [fw, knobs, grouped, single] of [
  ['0.22.13', { extraField: true }, true, false], ['0.22.14', { cutField: 1 }, true, true], ['0.22.14', {}, true, false], ['0.22.15', { nanOnce: true }, true, false],
] as const) {
  const { dev, knob } = fakeScope();
  Object.assign(knob, knobs);
  useDev.setState({ idn: { model: 'DS1052', serial: 'T', fw }, fft: false });
  await link.open(dev.port);
  runLoop('scope', scopeLoop);
  await until(() => dev.written.filter((c) => c === 'ACQ:SETT?' || c === 'CHAN1:SCAL?').length >= 3, `${fw}: three settings reads`, 4000);
  await stopLoop();
  await link.close();
  assert.deepEqual([dev.written.includes('ACQ:SETT?'), dev.written.includes('CHAN1:SCAL?')], [grouped, single], `${fw}: ${JSON.stringify(knobs)}`);
  const setts = dev.written.filter((c) => c === 'ACQ:SETT?').length;
  assert.ok(single ? setts === 1 : setts >= 3, `${fw}: ${setts} ACQ:SETT? (one short reply ends them; an extra field doesn't)`);
  check(2);
}

// --- settings follow the device keys: every 500 ms while they work; under SYST:REM (keys locked) only
// the status is polled, until Remote ends on the device (MENU hold) and the settings are caught up at once
async function scopeReads(cfg: Record<string, string>, ready: (count: (q: string) => number) => Promise<unknown>, change?: (c: Record<string, string>) => void) {
  const s = fakeScope();
  Object.assign(s.cfg, cfg);
  useDev.setState({ idn: { model: 'DS1052', serial: 'T', fw: '0.21.9' }, fft: false, remote: false });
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
  check(3);
}

// --- FFT data: every sample of the screen window, a second read at most every 500 ms ---------
type Fake = ReturnType<typeof fakeScope>;
type Setup = { fft: boolean; decode?: boolean; xy?: boolean; fw?: string; samples?: number; cfg?: Record<string, string> };
async function withScope({ fft, decode = false, xy = false, fw = '0.21.9', samples, cfg }: Setup, body: (s: Fake) => Promise<void>) {
  const s = fakeScope(samples);
  Object.assign(s.cfg, cfg);
  useDev.setState({ idn: { model: 'DS1052', serial: 'T', fw }, fft, fftSrc: 0, decode, xy });
  await link.open(s.dev.port);
  runLoop('scope', scopeLoop);
  try {
    await body(s);
  } finally {
    await stopLoop();
    await link.close();
  }
  assert.equal(repeatedPre(s.dev.written), 0, 'no second WAV:PRE? on a channel before its data (FFT runs)');
  check();
}
const minGap = (reads: Fake['reads']) => Math.min(...reads.slice(1).map((r, i) => r.at - reads[i].at));
const MIN_GAP = 450; // 500 ms, less the fake port's jitter on a loaded CI runner (without the limit: ~15 ms)

await withScope({ fft: false }, async (s) => {
  await sleep(1600);
  assert.deepEqual([s.reads.length, scopeData.fft], [0, null], 'FFT off: no full-window read');
  assert.ok(!s.dev.written.some((c) => c.startsWith('DEC:')), 'Decode off: no DEC: command');
  check(2);
});

// --- X-Y: evenly spaced samples (STR) at XY_PTS, never PEAK pairs; FFT and decoder stay silent ----------
await withScope({ fft: true, decode: true, xy: true }, async (s) => {
  await until(() => s.dev.written.includes('WAV:FRAM?'), 'XY frame read');
  await sleep(1600);
  const sent = s.dev.written;
  assert.ok(sent.includes('WAV:POIN:MODE STR') && sent.includes('WAV:POIN 8192'), 'XY asks for 8192 samples per channel (STR)');
  assert.ok(!sent.includes('WAV:POIN:MODE PEAK') && !scopeData.frames[0].lo, 'XY never pairs min/max buckets');
  assert.deepEqual([s.reads.length, scopeData.fft], [0, null], 'XY with FFT on: no full-window read');
  assert.ok(!sent.some((c) => c.startsWith('DEC:')), 'XY with Decode on: no DEC: command');
  check(4);
});
useDev.setState({ xy: false });

// --- 0.22 level: the trace comes from WAV:VIEW? (the record is released once staged) on passes that read
// nothing else from the record; a pass with readouts, settings, FFT or decoder due keeps it with WAV:FRAM?.
// Reads after a preview would be of another record: none may follow one before the next held read.
function readsAfterPreview(sent: string[]) {
  let preview = false;
  const bad: string[] = [];
  for (const c of sent) {
    if (c === 'WAV:VIEW? 1024') preview = true;
    else if (c === 'WAV:FRAM?' || c === 'WAV:PRE?' || c === 'WAV:SEQ?') preview = false;
    else if (preview && /^(WAV:MEAS\?|WAV:DATA\?|ACQ:STAT\?|ACQ:SETT\?|DEC:)/.test(c)) bad.push(c);
  }
  return bad;
}
const previews = (sent: string[]) => sent.filter((c) => c === 'WAV:VIEW? 1024').length;
await withScope({ fft: true, decode: true, fw: '0.22.15' }, async (s) => {
  await sleep(1600);
  const sent = s.dev.written, frams = sent.filter((c) => c === 'WAV:FRAM?').length;
  assert.ok(previews(sent) >= 3 && frams >= 2, `previews on idle passes, WAV:FRAM? when reads are due: ${previews(sent)} VIEW?, ${frams} FRAM?`);
  assert.deepEqual(readsAfterPreview(sent), [], 'readouts, settings, FFT and decoder only read a held record');
  assert.ok(scopeData.fft && scopeData.meas[0]?.freq === 1000 && useDev.getState().decoder, 'FFT, readouts and decoder still arrive');
  const n = (q: string) => sent.filter((c) => c === q).length;
  assert.ok(n('WAV:MEAS? SCR') >= 3 && n('ACQ:STAT?') >= 2 && n('DEC:STAT?') >= 2, `and keep coming: ${n('WAV:MEAS? SCR')} MEAS?, ${n('ACQ:STAT?')} STAT?, ${n('DEC:STAT?')} DEC:STAT?`);
  assert.ok(s.views.every((v) => v.star === 22769 && v.stop === 42768), `each preview over the screen window: ${JSON.stringify(s.views.slice(0, 2))}`);
  assert.match(useDev.getState().stats, /VIEW 1024 pairs\/ch · \d+% of frames/, 'status bar names the preview read');
  check(6);
});
for (const [what, setup] of [
  ['X-Y', { xy: true }], ['0.22.10', { fw: '0.22.10' }], ['Roll record still filling', { samples: 788 }],
  ['record over 1 s (200 ms/div)', { cfg: { 'TIM:SCAL?': '0.2' } }],
] as [string, Partial<Setup>][]) {
  await withScope({ fft: false, fw: '0.22.15', ...setup }, async (s) => {
    const v = scopeData.version; // counts across loops
    await until(() => scopeData.version >= v + 4, `${what}: frames`, 4000);
    assert.equal(previews(s.dev.written), 0, `${what}: no WAV:VIEW?`);
    check();
  });
}
useDev.setState({ xy: false });
await withScope({ fft: false, fw: '0.22.15' }, async (s) => {
  s.knob.viewBusy = 1; // the WAV:MEAS? workspace is busy (another session): NAN, -200
  await until(() => previews(s.dev.written) >= 3, 'previews again after a busy one', 4000);
  const v = scopeData.version;
  await until(() => scopeData.version > v + 2, 'and new traces after it');
  assert.equal(useDev.getState().error, null, 'a busy preview is no toast');
  check();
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
  check(8);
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
  check(2);
  s.knob.short = 0;
  const n = s.reads.length;
  await until(() => s.reads.length > n, 'the next regular read');
  useDev.setState({ fftSrc: 1 });
  await until(() => scopeData.fft?.ch === 1, 'a source change reads at once', 300);
  assert.equal(s.reads.at(-1)!.src, 'CHAN2');
  check();
  useDev.setState({ fft: false });
  await until(() => scopeData.fft === null, 'FFT off drops the data');
});

await withScope({ fft: true, cfg: { 'TRIG:STAT?': 'STOP' } }, async (s) => {
  await sleep(1600);
  assert.equal(s.reads.length, 1, 'stopped and unchanged: not read again');
  check();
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
  check();
});

// --- measurement statistics: a stopped scope repeats its record, counted once; a setting change restarts them
await withScope({ fft: false, cfg: { 'TRIG:STAT?': 'STOP' } }, async (s) => {
  const freq = () => scopeData.stats.get('0:freq')?.run;
  await until(() => freq()?.n === 1, 'stopped: the first record measured');
  const kept = scopeData.stats, meas = () => s.dev.written.filter((c) => c === 'WAV:MEAS? SCR').length, m0 = meas();
  const frames = () => s.dev.written.filter((c) => c === 'WAV:FRAM?').length, f0 = frames();
  await until(() => frames() >= f0 + 4, 'stopped: the held record still read');
  assert.deepEqual([meas(), scopeData.stats, freq()?.n, freq()?.mean], [m0, kept, 1, 1000], 'the held record measured and counted once, nothing reset');
  assert.equal(scopeData.meas[0]?.amp, 2, 'device readouts with the browser rise time merged in');
  const reply = s.cfg['WAV:MEAS? SCR'];
  s.cfg['WAV:MEAS? SCR'] = reply.replace(/^1000,/, '7,'); // the pass that sees the change may measure the old record
  s.cfg['TIM:SCAL?'] = '1e-5';
  await until(() => scopeData.stats !== kept, 'a setting change restarts the statistics');
  await sleep(150); // that pass's WAV:MEAS? answered; the next one is ≥ 250 ms away (stopped)
  assert.equal(freq(), undefined, 'the record of the changing pass stays out');
  s.cfg['WAV:MEAS? SCR'] = reply;
  await until(() => freq()?.n === 1 && freq()?.mean === 1000, 'the next pass measures again');
  s.cfg['TRIG:STAT?'] = 'TD';
  await until(() => (freq()?.n ?? 0) >= 3, 'running: each new record counted');
  check(3);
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
  check(2);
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
  check();
});

// --- decoder: off sends nothing (above); on, the result is checked at most every 500 ms in the held-frame
// window and its CSV downloaded once per new revision; a failed download keeps the table and retries ----
const dec_ = () => useDev.getState().decoder;
await withScope({ fft: false, decode: true }, async (s) => {
  const count = (q: string) => s.dev.written.filter((c) => c === q).length;
  await until(() => dec_()?.table?.events[0]?.ascii === 'H', 'decoded events reach the store');
  assert.deepEqual(dec_()?.res, { status: 'done', protocol: 'UART', events: 1, lost: 0, dropped: 0, revision: 5 });
  await sleep(1600);
  assert.equal(count('DEC:DATA?'), 1, 'an unchanged result is downloaded once');
  assert.ok(count('DEC:RES?') >= 3 && count('DEC:RES?') <= 5, `${count('DEC:RES?')} checks in ~2 s, 500 ms apart`);
  const lead = s.dev.written.indexOf('DEC:STAT?');
  assert.deepEqual(s.dev.written.slice(lead, lead + 3), ['DEC:STAT?', 'DEC:RES?', '*CLS'], 'one batch; *CLS clears a -230');
  check(3);

  s.decoder.rev = 6;
  await until(() => count('DEC:DATA?') === 2 && dec_()?.table?.revision === 6, 'a new revision is downloaded', 1500);

  s.decoder.fail = true;
  s.decoder.rev = 7;
  await until(() => count('DEC:DATA?') >= 3, 'revision 7 is tried', 1500);
  await sleep(100);
  assert.equal(dec_()?.table?.revision, 6, 'a failed download keeps the last table');
  s.decoder.fail = false;
  await until(() => dec_()?.table?.revision === 7, 'and is retried at the next check', 1500);

  s.decoder.stat = '0';
  const before = count('DEC:DATA?');
  await until(() => dec_()?.on === false, 'decoder off at the meter is seen', 1500);
  assert.equal(dec_()?.table, null, 'no events with the meter decoder off');
  await sleep(700);
  assert.equal(count('DEC:DATA?'), before, 'nothing downloaded with the meter decoder off');
  check(2);

  useDev.setState({ decode: false });
  await until(() => dec_() === null, 'Decode off forgets the decoder state', 1500);
  const sent = s.dev.written.length;
  await sleep(1200);
  assert.ok(!s.dev.written.slice(sent).some((c) => c.startsWith('DEC:')), 'Decode turned off: no DEC: command after');
  check();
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
    check(2);
  });
  const cfg = {
    'TRIG:MODE?': 'SLOP', 'TRIG:WHEN?': 'INS', 'TRIG:TIME:LOW?': '2.5e-4', 'TRIG:TIME:UPP?': '4e-4',
    'TRIG:LEV:LOW?': '5.03974798322e-1', 'TRIG:LEV:HIGH?': '2.01589919329e+0', 'TRIG:EDGE:SLOP?': 'NEG',
  };
  await withScope({ fft: false, fw: '0.21.19', cfg }, async () => {
    await until(() => trig().type === 'SLOP', '0.21.19 reads the trigger type');
    const t = trig();
    assert.deepEqual([t.when, t.tLow, t.tUpp, t.lvLow, t.lvHigh, t.slope], ['INS', 2.5e-4, 4e-4, 0.503974798322, 2.01589919329, 'NEG']);
    check();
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
    check();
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
  check(3);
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
  const lev = () => dev.written.filter((c) => c.startsWith('TRIG:EDGE:LEV'));
  await until(() => lev().at(-1) === 'TRIG:EDGE:LEV 0.3', 'the final value is sent');
  assert.ok(lev().length <= 4, `${lev().length} level batches for a 0.6 s drag`);
  check();

  const s0 = useDev.getState().scope;
  remote('scope', { ...s0, trig: { ...s0.trig } }, true);
  assert.equal(useDev.getState().scope, s0, 'an unchanged readback keeps the slice (no re-render)');
  check();
  useDev.setState({ link: 'disconnected' });

  // *OPC? waits for the ZT706S module's acknowledge; the ZT703S's own DAC needs no extra round trip.
  for (const model of ['ZT706S', 'ZT703S'] as const) {
    useDev.setState({ model });
    const from = dev.written.length;
    await ctl(['SOUR:FREQ 100']);
    assert.equal(dev.written.slice(from).includes('*OPC?'), model === 'ZT706S', `${model}: *OPC? after a generator command`);
  }
  check(2);
  await link.close();
}

passed('check-scope');
