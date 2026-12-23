// A device on other firmware, described by its SYST:CAP? alone (COMMANDS.md): the panel connects to a fake that
// answers exactly as COMMANDS.md says, reads captures in windows placed by each WAV:FRAM? header, never sends a line
// the contract doesn't list for the reported fields, and refuses a device that doesn't describe itself.
// Run: `npm run check`.
import { assert, passed } from './assert.mts';
import { readFileSync } from 'node:fs';
import { sleep } from '../src/link.ts';
import { link, slowLink } from '../src/io/core.ts';
import { ampDp } from '../src/device.ts';
import { connect, disconnect, screenshot, setMode, setRemote } from '../src/io/index.ts';
import { exportScope } from '../src/io/scope.ts';
import { bodeSweep } from '../src/io/bode.ts';
import { scopeData } from '../src/io/scopeData.ts';
import { useDev } from '../src/store.ts';
import { contractCaps, contractCommands, headerOf } from '../src/caps/contract.ts';
import { cmdOff, memDepths } from '../src/views/screens.ts';
import { parseCaps } from '../src/caps/fields.ts';
import { enc, fakePort, fakeSerial, until, type Answer } from './fake-device.mts';

const get = useDev.getState;
const IDN = 'ACME,SC2,1234,1.0.3';
const FULL = 'MODEL=SC2X,CHAN=2,TIMEBASE=5e-9..50,VDIV=0.01..10,PROBE=1;10;100,COUP=DC;AC;GND,DEPTH=3072,ROLL=0.1,' +
  'SLOPE=POS;NEG;RFAL,TRIG=NREJ;FORCE;PULS;RUNT;SLOP,DATA=WIN;MEAS;SHOT,SCOPE=AUTO;HPOS;HOFF;FCNT,' +
  'DMMF=VDC;VAC;RES;CONT;DIOD;CAP;ADC;AAC;MVDC;MVAC;MADC;MAAC;TEMP,DMMX=RANG;HOLD;REL,MODE=1,' +
  'GENF=SIN:1..1e6;SQU:1..1e6;TRI:1..1e5;RAMP:1..1e5,DUTY=1..99:1,GENLEV=0..5:0.1,GENOFF=-2.5..2.5:0.1,REM=1';
const BASIC = 'CHAN=2,TIMEBASE=5e-9..50,VDIV=0.01..10,DATA=WIN';
// hantek2xx2-fw's own line (2D72, src/scpi.rs, 2026-12-20): no DEPTH, HPOS, NREJ or RANG.
const HANTEK = 'MODEL=2D72,FW=0.1.0,CHAN=2,GEN=AWG,DATA=WIN;SHOT;MEAS;WAVE;ENV;FRAM;SPEC,CODES=25,TIMEBASE=5e-9..500,' +
  'VDIV=0.01;0.02;0.05;0.1;0.2;0.5;1;2;5;10,PROBE=1;10;100;1000,COUP=DC;AC;GND,BWL=20M,SLOPE=POS;NEG;RFAL,ROLL=0.1,REM=1,' +
  'TRIGREC=FIXED,TRIG=FORCE,SCOPE=AUTO;HOFF,DMMF=VDC;VAC;RES;CONT;DIOD;CAP;ADC;AAC;MVDC;MADC;MAAC,DMMX=HOLD;REL,MODE=1,' +
  'GENF=SIN:1..2.5e7;SQU:1..1e7;RAMP:1..1e6,DUTY=0..100:1,GENLEV=0..5:0.002,GENOFF=-2.5..2.5:0.001';

// --- a level's decimals are its step's own: 0.25 V steps send 0.25, not 0.3
{
  const g = (step: number) => ({ amp: { min: 0, step, note: { text: '' } } }) as unknown as Parameters<typeof ampDp>[0];
  assert.deepEqual([0.1, 0.25, 0.025, 1, 0.5].map((x) => ampDp(g(x))), [1, 2, 3, 0, 1], 'decimals of the step');
}

// --- COMMANDS.md lists every command a fully described device may hear
{
  const doc = readFileSync(new URL('../COMMANDS.md', import.meta.url), 'utf8').toUpperCase();
  // A setting's query is its command with `?` ("Each has its query").
  const listed = (c: string) => doc.includes(`\`${c.toUpperCase()}`) || (c.endsWith('?') && [' ', '`'].some((e) => doc.includes(`\`${c.slice(0, -1).toUpperCase()}${e}`)));
  for (const c of contractCommands(parseCaps(FULL))) assert.ok(listed(c), `COMMANDS.md lists ${c}`);
}

// --- the record from the fields
{
  const c = contractCaps({ maker: 'ACME', model: 'SC2', fw: '1.0.3' }, FULL);
  assert.equal(c.board, 'SC2X', 'MODEL is the label');
  assert.deepEqual(c.scope.trigTypes, ['EDGE', 'PULS', 'RUNT', 'SLOP'], 'trigger types from TRIG');
  assert.equal(c.scope.rollTb, 0.1, 'Roll from ROLL');
  assert.deepEqual(c.scope.probes, [1, 10, 100], 'probes from PROBE');
  assert.equal(c.session.both, false, 'MODE=1: one instrument at a time');
  assert.equal(c.gen?.maxHz.SIN, 1e6, 'sine up to 1 MHz');
  assert.equal(c.gen?.level, 'amp', 'GENLEV: a settable level');
  const b = contractCaps({ maker: 'ACME', model: 'SC2', fw: '1.0.3' }, BASIC);
  assert.equal(b.board, 'SC2', 'no MODEL: the *IDN? model');
  assert.deepEqual(b.scope.probes, [1], 'no PROBE: 1X only');
  assert.equal(b.gen, null, 'no GENF: no generator');
  assert.equal(b.dmm, null, 'no DMMF: no meter');
  assert.equal(b.session.both, true, 'no MODE: scope and meter at once');
  assert.ok(!b.commands!.some((x) => /TIM:OFFS|TRIG:POS|SYST:REM|ACQ:/.test(x)), 'nothing optional it did not report');
}

// The fake: a capture of `record` samples per input `interval` apart, a 1 kHz square on CH1, a triangle on CH2,
// triggered at its middle. Window, points and mode stay as sent. `grow`: the capture comes in parts.
type Knobs = { cap: string; record: number; interval: number; triggered: boolean; grow: number; nanEvery: number; dmmCode: number; sine?: boolean; trigAt?: number }; // trigAt: the trigger's sample (TIM:OFFS moved it, or before 0)
function contractDevice(k: Knobs) {
  const allowed = new Set(contractCommands(parseCaps(k.cap)).map(headerOf));
  const unlisted: string[] = [], errors: string[] = [];
  const set: Record<string, string> = Object.fromEntries(Object.entries({
    'CHAN<n>:DISP': '1', 'CHAN<n>:SCAL': '1', 'CHAN<n>:OFFS': '0', 'TIM:SCAL': '1e-4', 'TRIG:EDGE:SOUR': 'CHAN1',
    'TRIG:EDGE:SLOP': 'POS', 'TRIG:EDGE:LEV': '0', 'TRIG:SWE': 'AUTO', 'SYST:MODE': 'SCOP', 'SYST:REM': '0', 'CHAN<n>:PROB': '1', 'TRIG:POS': '50',
  }).map(([key, v]) => [headerOf(key), v])); // keyed as headerOf writes them
  const w = { star: 1, stop: 3072, poin: 0, peak: false };
  let dmmSeq = 0, seq = 1, samples = k.grow ? k.grow : k.record, reads = 0;
  // sine: the generator's frequency, CH2 at half CH1's amplitude and 45° behind (Bode)
  const sine = (ch: number, i: number) => 128 + (ch ? 25 : 50) * Math.sin(2 * Math.PI * +(set['SOUR:FREQ'] ?? 1000) * i * k.interval - (ch ? Math.PI / 4 : 0));
  const value = (ch: number, i: number) => (k.sine ? Math.round(sine(ch, i)) : ch === 0 ? (Math.floor((i * k.interval) / 5e-4) % 2 ? 200 : 56) : 56 + (i % 144));
  function frame(): Answer {
    if (k.nanEvery && ++reads % k.nanEvery === 0) return 'NAN';
    const first = w.star - 1, end = Math.min(w.stop, samples);
    if (first >= samples) return 'NAN';
    const n = end - first, stride = w.poin && n > w.poin ? Math.ceil(n / w.poin) : 1, peak = w.peak;
    const pts = Math.ceil(n / stride), trig = k.triggered ? (k.trigAt ?? Math.floor((k.record - 1) / 2)) : 0;
    const xorig = (first - trig) * k.interval;
    const chans = [0, 1].filter((c) => set[`CHAN<N>:DISP#${c}`] !== '0');
    const body: number[] = [];
    const lines = [`${seq},${chans.length},${samples},${k.interval},${k.record}`];
    for (const ch of chans) {
      lines.push(`CHAN${ch + 1},0,${peak ? 1 : 0},${pts},1,${k.interval * stride},${xorig},0,0.04,0,128`);
      for (let p = 0; p < pts; p++) {
        const a = first + p * stride, b = Math.min(end, a + stride), v = Array.from({ length: b - a }, (_, j) => value(ch, a + j));
        body.push(...(peak ? [Math.min(...v), Math.max(...v)] : [v[0]]));
      }
    }
    if (k.grow && samples < k.record) samples = Math.min(k.record, samples + k.grow);
    else { seq++; if (k.grow) samples = k.grow; }
    return block(Uint8Array.from([...enc.encode(lines.join('\n') + '\n'), ...body]));
  }
  const block = (bytes: Uint8Array) => {
    const len = String(bytes.length);
    return Uint8Array.from([...enc.encode(`#${len.length}${len}`), ...bytes, 10]);
  };
  const port = fakePort((c) => {
    const [h, arg = ''] = c.split(/ (.*)/), head = headerOf(c), ch = /^CHAN([12])/.exec(c)?.[1];
    if (!allowed.has(head)) { unlisted.push(c); errors.push('-113,"Undefined header"'); return c.includes('?') ? 'NAN' : null; }
    if (c === '*IDN?') return IDN;
    if (c === 'SYST:CAP?') return k.cap;
    if (c === 'SYST:ERR?') return errors.shift() ?? '0,"No error"';
    if (c === '*CLS') { errors.length = 0; return null; }
    if (c === 'WAV:FRAM?') return frame();
    if (c === 'DISP:DATA?') return block(enc.encode('BM fake'));
    if (c === 'TRIG:STAT?') return k.triggered ? 'TD' : 'AUTO';
    if (c === 'SYST:DMM:RES?') return `${k.dmmCode},1.2345,0,0,0,2,1,0,0,${++dmmSeq}`;
    if (h === 'WAV:STAR') { w.star = +arg; return null; }
    if (h === 'WAV:STOP') { w.stop = +arg; return null; }
    if (h === 'WAV:POIN') { w.poin = +arg; return null; }
    if (h === 'WAV:POIN:MODE') { w.peak = arg === 'PEAK'; return null; }
    const key = head.replace(/\?$/, '') + (ch ? `#${+ch - 1}` : ''), base = head.replace(/\?$/, '');
    if (c.includes('?')) return set[key] ?? set[base] ?? '0';
    set[key] = arg;
    return null;
  });
  return { ...port, unlisted, set }; // set: the device's own settings, as the user changes them on it
}

async function session(k: Partial<Knobs>, run: (d: ReturnType<typeof contractDevice>) => Promise<void>) {
  const d = contractDevice({ cap: FULL, record: 3072, interval: 1e-6, triggered: true, grow: 0, nanEvery: 0, dmmCode: 0, ...k });
  fakeSerial(d.port);
  useDev.setState({ mode: 'scope', link: 'disconnected', error: null, allPorts: true }); // other firmware: the user's choice
  await connect();
  try { await run(d); } finally { await disconnect(); }
  assert.deepEqual(d.unlisted, [], 'the device heard nothing COMMANDS.md does not list for its fields');
}

// --- connect and read: the whole capture first, then the screen's window around the trigger
await session({}, async (d) => {
  assert.equal(get().link, 'connected', 'a described device connects');
  assert.equal(get().caps.board, 'SC2X', 'its label');
  await until(() => scopeData.frames.length === 2, 'two inputs drawn');
  await sleep(200);
  const stars = d.written.filter((c) => c.startsWith('WAV:STAR')).map((c) => +c.split(' ')[1]);
  assert.equal(stars[0], 1, 'the first read starts at the first sample');
  const toWindow = d.written.slice(0, d.written.indexOf('WAV:STAR 1036'));
  assert.equal(toWindow.filter((c) => c === 'WAV:FRAM?').length, 1, 'the whole capture read once, not again for its own rate');
  // 100 µs/div at 1 µs: 1000 samples on screen, the trigger (sample 1535) at its middle.
  assert.ok(stars.includes(1036), `then the screen's window: STAR 1036 (${stars.join(' ')})`);
  const f = scopeData.frames[0];
  assert.equal(f.win?.interval, 1e-6, 'the interval from the header');
  assert.equal(get().scopeStatus.srate, 1e6, 'the sample rate from the header');
  assert.ok(f.volts.length <= 1024, 'no more points than asked');
});

// --- the window: the trigger (from xorigin) plus TIM:OFFS at the screen's centre, wherever the firmware put the trigger
// (COMMANDS.md step 2). 100 µs/div at 1 µs: 1000 samples, STAR = centre − 500 + 1.
for (const [what, trigAt, hoff, star] of [
  ['a device that moves its trigger by TIM:OFFS (+500 µs)', 1035, 5e-4, 1036],
  ['a trigger kept in the middle, TIM:OFFS +500 µs', 1535, 5e-4, 1536],
  ['a trigger early in the capture (slow time bases), TIM:OFFS 0', 632, 0, 133],
  ['a trigger before the first sample, TIM:OFFS +1 ms', -200, 1e-3, 301],
] as const)
  await session({ trigAt }, async (d) => {
    await until(() => scopeData.frames.length === 2, 'two inputs drawn');
    get().patch('scope', { hoff });
    // ±1: screenWindow floors a float length (10 × tb / interval), as for OpenOSC; the rules differ by hundreds
    const near = () => d.written.some((c) => c.startsWith('WAV:STAR ') && Math.abs(+c.split(' ')[1] - star) <= 1);
    await until(near, `${what}: STAR ${star} (${d.written.filter((c) => c.startsWith('WAV:STAR')).slice(-3).join(' ')})`, 3000);
  });

// --- Roll: the newest samples (100 ms/div at 1 ms: 1000 of 3072, STAR 2073)
await session({ triggered: false, interval: 1e-3 }, async (d) => {
  await until(() => scopeData.frames.length === 2, 'two inputs drawn');
  get().patch('scope', { roll: true, tb: 0.1 });
  await until(() => d.written.includes('WAV:STAR 2073'), 'the newest window read', 4000);
});

// --- nothing new: NAN is not an error, the loop goes on
await session({ nanEvery: 2 }, async () => {
  const before = get().errors;
  await until(() => scopeData.frames.length === 2, 'drawn between NAN replies');
  await sleep(300);
  assert.equal(get().errors, before, 'NAN from WAV:FRAM? counts no error');
});

// --- a capture that grows under one sequence: history keeps it once, whole
await session({ cap: BASIC, grow: 1024, triggered: false }, async () => {
  await until(() => scopeData.frames.length === 2, 'parts drawn');
  await sleep(400);
  assert.equal(get().link, 'connected', 'still connected');
});

// --- the meter, one instrument at a time (MODE=1): SYST:MODE DMM, then readings; the function from the reading's code
await session({ dmmCode: 2 }, async (d) => {
  await setMode('dmm');
  await until(() => get().reading !== null, 'a reading', 4000);
  assert.ok(d.written.includes('SYST:MODE DMM'), 'switched with SYST:MODE DMM');
  assert.equal(get().profile, 'XDM1041', 'SYST:MODE? names the meter');
  assert.equal(get().reading?.v, 1.2345, 'the reading');
  await until(() => get().dmm.func === 'RES', 'resistance, from code 2', 3000);
  await setMode('scope');
  assert.ok(d.written.includes('SYST:MODE SCOP'), 'and back with SYST:MODE SCOP');
});

// --- other firmware only when asked for: without "Show all serial ports" another maker's *IDN? is no answer
{
  const d = contractDevice({ cap: FULL, record: 3072, interval: 1e-6, triggered: true, grow: 0, nanEvery: 0, dmmCode: 0 });
  fakeSerial(d.port);
  useDev.setState({ mode: 'scope', link: 'disconnected', error: null, allPorts: false });
  await connect();
  assert.equal(get().link, 'disconnected', 'not connected');
  assert.ok(get().error, 'a connect error, as for any device that is not OpenOSC');
  assert.ok(!d.written.includes('SYST:CAP?'), 'never treated as a described device');
}

// --- FFT: every 500 ms the screen's window in every sample, for the spectrum only; the trace stays its points
await session({}, async (d) => {
  await until(() => scopeData.frames.length === 2, 'two inputs drawn');
  useDev.setState({ fft: true, fftSrc: 1 });
  await until(() => scopeData.fft !== null, 'a spectrum', 3000);
  const fft = scopeData.fft!;
  assert.equal(fft.ch, 1, 'of the chosen input');
  assert.equal(fft.screen, 1001, 'the screen window: 100 µs/div at 1 µs, both edges');
  assert.equal(fft.volts.length, fft.screen, 'every sample of it');
  assert.equal(fft.clipped, false, 'codes 56..199: not clipped');
  assert.ok(d.written.includes('WAV:POIN 0'), 'asked with WAV:POIN 0');
  assert.ok(!d.written.some((c) => /WAV:DATA\?|WAV:SEQ\?/.test(c)), 'no held-record queries');
  useDev.setState({ fft: false });
});
await session({ record: 200_000 }, async () => {
  await until(() => scopeData.frames.length === 2, 'two inputs drawn');
  await sleep(1500); // the connect's readback applied, as before a user's edit
  useDev.getState().patch('scope', { tb: 0.01 }); // 100 000 samples on screen: the spectrum takes its middle 65 536
  await until(() => (scopeData.frames[0]?.win?.len ?? 0) > 99_000, 'the deep window drawn', 4000);
  useDev.setState({ fft: true, fftSrc: 0 });
  let most = 0;
  for (const end = performance.now() + 1500; performance.now() < end; await sleep(5)) most = Math.max(most, ...scopeData.frames.map((f) => f.volts.length));
  assert.equal(scopeData.fft?.volts.length, 65536, 'the spectrum: 65 536 samples');
  assert.ok(most <= 1024, `the trace never the spectrum's samples (${most})`);
  useDev.setState({ fft: false });
});

// --- export: the whole capture, both inputs from one WAV:FRAM?
{
  const saved: string[] = [];
  URL.createObjectURL = () => 'blob:0';
  URL.revokeObjectURL = () => {};
  (globalThis as { document?: unknown }).document = { createElement: () => ({ href: '', download: '', click(this: { download: string }) { saved.push(this.download); } }) };
  await session({}, async (d) => {
    await until(() => scopeData.frames.length === 2, 'two inputs drawn');
    const at = d.written.length;
    await exportScope('csv');
    assert.equal(get().error, null, 'no export error');
    assert.equal(saved.length, 1, 'a file');
    const sent = d.written.slice(at), last = (h: string) => d.written.filter((c) => c.startsWith(h + ' ')).at(-1);
    assert.equal(sent.filter((c) => c === 'WAV:FRAM?').length, 1, 'one capture read');
    assert.deepEqual([last('WAV:STAR'), last('WAV:STOP'), last('WAV:POIN')], ['WAV:STAR 1', 'WAV:STOP 16777216', 'WAV:POIN 0'], 'the whole capture in every sample');
  });
  delete (globalThis as { document?: unknown }).document;
}

// --- Bode: both inputs of one complete capture in one WAV:FRAM?, two sequences past the first; depth from the list
await session({ sine: true }, async (d) => {
  await until(() => scopeData.frames.length === 2, 'two inputs drawn');
  useDev.getState().patch('bode', { start: 1000, stop: 10_000, ppd: 2 }); // 1 k, 3.16 k, 10 k
  const at = d.written.length;
  await bodeSweep();
  const b = get().bode, sent = d.written.slice(at);
  assert.equal(get().error, null, 'no sweep error');
  assert.equal(b.points.length, 3, `three points: ${JSON.stringify(b.points)}`);
  for (const p of b.points) { assert.ok(Math.abs(p.db + 6.02) < 0.3, `gain ${p.db}`); assert.ok(Math.abs(p.ph + 45) < 3, `phase ${p.ph}`); }
  assert.ok(sent.includes('ACQ:MDEP 3072'), 'a depth of its list');
  assert.ok(!sent.some((c) => /WAV:(DATA|SEQ|PRE)\?/.test(c)), 'no held-record queries');
});

// --- the generator: shape, frequency, level in Vpp at GENLEV's step, the output
await session({}, async (d) => {
  await until(() => d.written.includes('SOUR:FUNC?'), 'the generator read at connect');
  await sleep(300); // its reply applied, as before a user's edit
  get().patch('gen', { shape: 'SQU', freq: 1000, amp: 2.5, offset: -1.2, out: true });
  await until(() => d.written.includes('OUTP ON'), 'generator edits sent', 3000);
  for (const c of ['SOUR:FUNC SQUare', 'SOUR:FREQ 1000', 'SOUR:VOLT 2.5', 'SOUR:VOLT:OFFS -1.2', 'OUTP ON']) assert.ok(d.written.includes(c), `sent ${c}`);
  await until(() => d.written.filter((c) => c === 'SOUR:VOLT:OFFS?').length > 1, 'the offset read back');
  await sleep(100);
  assert.equal(get().gen.offset, -1.2, 'GENOFF: the offset read back');
});

// --- hantek2xx2-fw's own SYST:CAP?: connects, draws, sweeps Bode with no DEPTH list, and every control whose command
// it doesn't list is off; RFAL is read as it is
await session({ cap: HANTEK, sine: true }, async (d) => {
  const c = get().caps;
  assert.equal(get().link, 'connected', 'the 2D72 connects');
  assert.equal(c.board, '2D72', 'its label');
  assert.deepEqual(c.scope.slopes, ['POS', 'NEG', 'RFAL'], 'both edges offered');
  assert.deepEqual(memDepths(c, get().scope.ch), [], 'no depth to pick');
  assert.deepEqual(['TRIG:POS', 'TRIG:EDGE:NREJ', 'OUTP:STAR', 'SYST:DMM:HOLD:MODE', 'ACQ:ROLL', 'TIM:OFFS', 'SYST:REM', 'DISP:DATA?', 'TFORce', 'AUToscale']
    .map((x) => !!cmdOff(c, x)), [true, true, true, true, false, false, false, false, false, false], 'off: what it lacks; on: what it lists');
  await until(() => scopeData.frames.length === 2, 'two inputs drawn');
  d.set[headerOf('TRIG:EDGE:SLOP')] = 'RFAL'; // set on the device
  await until(() => get().scope.trig.slope === 'RFAL', 'RFAL read as it is, not as POS', 4000);
  useDev.getState().patch('bode', { start: 1000, stop: 10_000, ppd: 1 });
  const at = d.written.length;
  await bodeSweep();
  assert.equal(get().error, null, 'no sweep error');
  assert.equal(get().bode.points.length, 2, 'two points');
  assert.ok(!d.written.slice(at).some((x) => x.startsWith('ACQ:MDEP')), 'no depth sent: none listed');
  assert.ok(d.written.slice(at).includes('TRIG:EDGE:SLOP RFAL'), 'the slope restored after the sweep as it was');
});

// --- Remote: a screenshot unlocks for the picture and locks again; closing the port unlocks
{
  let d!: ReturnType<typeof contractDevice>;
  await session({}, async (dev) => {
    d = dev;
    await setRemote(true);
    await until(() => get().remote, 'Remote on');
    const at = d.written.length;
    assert.ok(await screenshot(), 'a picture');
    assert.deepEqual(d.written.slice(at).filter((c) => /REM|DISP/.test(c)), ['SYST:REM OFF', 'DISP:DATA?', 'SYST:REM ON'], 'unlocked for it, then locked');
  });
  assert.equal(d.written.filter((c) => c.startsWith('SYST:REM ')).at(-1), 'SYST:REM OFF', 'keys unlocked before the port closed');
}
// --- MODE=1 device on its own generator screen (SYST:MODE? GEN): shown, not undone; opening Scope switches back
await session({}, async (d) => {
  await until(() => scopeData.frames.length === 2, 'two inputs drawn');
  d.set[headerOf('SYST:MODE')] = 'GEN'; // the user opened the generator at the device
  await until(() => get().devShows === 'GEN', 'GEN shown', 4000);
  const at = d.written.length;
  await sleep(2000); // a profile poll past it
  assert.ok(!d.written.slice(at).some((c) => c.startsWith('SYST:MODE ')), 'no switch back by itself');
  await setMode('scope');
  assert.ok(d.written.slice(at).includes('SYST:MODE SCOP'), 'opening Scope switches it back');
  await until(() => get().devShows === null, 'nothing else shown', 4000);
});

// --- a lock set at the device stays when the port closes
await session({}, async (d) => {
  d.set[headerOf('SYST:REM')] = '1'; // locked at the device
  await until(() => get().remote, 'the lock read', 4000);
  const at = d.written.length;
  await disconnect();
  assert.ok(!d.written.slice(at).includes('SYST:REM OFF'), 'not lifted: the panel did not set it');
});

// --- both at once (no MODE): no SYST:MODE ever
await session({ cap: BASIC + ',DMMF=VDC;RES' }, async (d) => {
  await setMode('dmm');
  await until(() => get().reading !== null, 'a reading without a switch', 4000);
  await setMode('scope');
  assert.ok(!d.written.some((c) => c.startsWith('SYST:MODE')), 'no SYST:MODE');
  assert.equal(get().link, 'connected', 'still connected, no switch tried');
});

// --- refusals: the port closes and the message names what is missing
for (const [cap, says] of [['', 'SYST:CAP?'], ['CHAN=2,VDIV=0.01..10,DATA=WIN', 'TIMEBASE'], ['CHAN=2,TIMEBASE=1e-3..1,VDIV=1', 'DATA=WIN']] as const) {
  const d = contractDevice({ cap: cap || 'X', record: 3072, interval: 1e-6, triggered: true, grow: 0, nanEvery: 0, dmmCode: 0 });
  fakeSerial(d.port);
  useDev.setState({ link: 'disconnected', error: null });
  await connect();
  assert.equal(get().link, 'disconnected', `refused: ${says}`);
  assert.ok(String(get().error ?? '').includes(says), `the message names ${says}: ${get().error}`);
}

// --- a typed WebSocket address on this computer reads at USB speed (COMMANDS.md "Link speed"), another address at
// Wi-Fi's; an OpenOSC meter keeps Wi-Fi's on any address (its module is Wi-Fi, a local address a proxy to it)
class BridgeWS extends EventTarget {
  readyState = 0;
  private w: WritableStreamDefaultWriter<Uint8Array>;
  constructor(_url: string, port = BridgeWS.port!) {
    super();
    this.w = port.writable.getWriter();
    void (async () => {
      const r = port.readable.getReader();
      for (;;) { const { value, done } = await r.read(); if (done) break; this.dispatchEvent(Object.assign(new Event('message'), { data: value.slice().buffer })); }
    })();
    setTimeout(() => { this.readyState = 1; this.dispatchEvent(new Event('open')); }, 2);
  }
  static port: { readable: ReadableStream<Uint8Array>; writable: WritableStream<Uint8Array> } | null = null;
  binaryType = 'arraybuffer';
  send(b: Uint8Array) { void this.w.write(b); }
  close() { if (this.readyState !== 3) { this.readyState = 3; this.dispatchEvent(new Event('close')); } }
}
Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: Object.assign(BridgeWS, { OPEN: 1 }) });
for (const [addr, pts] of [['ws://127.0.0.1:5025/scpi', 1024], ['ws://localhost:5025/scpi', 1024], ['ws://192.168.1.20:5026/scpi', 320]] as const) {
  const d = contractDevice({ cap: FULL, record: 3072, interval: 1e-6, triggered: true, grow: 0, nanEvery: 0, dmmCode: 0 });
  BridgeWS.port = d.port as never;
  useDev.setState({ mode: 'scope', link: 'disconnected', error: null, wsAddr: addr });
  await connect('wifi');
  assert.deepEqual([get().link, link.kind], ['connected', 'wifi'], `${addr}: connected as a Wi-Fi link`);
  await until(() => d.written.some((c) => c.startsWith('WAV:POIN ') && c !== 'WAV:POIN 0'), `${addr}: a live read`, 4000);
  await sleep(300);
  const asked = [...new Set(d.written.filter((c) => /^WAV:POIN [1-9]/.test(c)))];
  assert.deepEqual(asked, [`WAV:POIN ${pts}`], `${addr}: the running trace asks ${pts} points (${asked.join(' ')})`);
  await disconnect();
}
useDev.setState({ wsAddr: '' });
// OpenOSC (commands null) on a local address: still slow. Set by hand: the decision, not a meter on a socket.
link.kind = 'wifi';
(link as unknown as { local: boolean }).local = true;
useDev.setState({ caps: { ...get().caps, commands: null } });
assert.equal(slowLink(), true, 'OpenOSC on a local address keeps the Wi-Fi limits');
useDev.setState({ caps: { ...get().caps, commands: ['WAV:FRAM?'] } });
assert.equal(slowLink(), false, 'a contract device on a local address reads at USB speed');
link.kind = 'usb';
(link as unknown as { local: boolean }).local = false;

passed('check-contract');
