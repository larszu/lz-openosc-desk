// Self-check for src/link.ts (framing, pipelining, late replies, identify), the Bode sweep and the
// firmware dialog, against a fake one-command-at-a-time device. Run: `npm run check`.
import { assert, near, passed } from './assert.mts';
import { blockedHeader, Link, sleep, swapChan } from '../src/link.ts';
import { ctl, link, runLoop, stopLoop } from '../src/io/core.ts';
import { answerFw, connect, consoleSend, disconnect, setMode } from '../src/io/index.ts';
import { startDmmLog } from '../src/dmmlog.ts'; // also: the store → SCPI subscription
import { bodeStop, bodeSweep } from '../src/io/bode.ts';
import { useDev } from '../src/store.ts';
import { msgText } from '../src/caps/index.ts';
// The firmware dialog's title while it shows, else null.
const asked = () => (useDev.getState().fwWarn ? msgText(useDev.getState().caps.firmwareAsk?.title) ?? null : null);
import { bodePlan, TIMEBASES } from '../src/device.ts';
import { ACQ_SETT_FIELDS, ACQ_STAT_FIELDS, type Answer, distinct, enc, fakePort, fakeSerial, grouped, IDN, tableDevice, until, asMeter } from './fake-device.mts';
import { deleteFile, gunzip, listFolder, readFile } from '../src/io/files.ts';
import { curveTrace, readArb, uploadArb } from '../src/io/gen.ts';
import { arbBlock, codesOf } from '../src/arb.ts';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { applySetup, decodeData, decodeLoop } from '../src/io/decode.ts';
import { runTool } from '../src/mcp/bridge.ts';
import { useAgent } from '../src/mcp/state.ts';
import { probePath, uploadImage } from '../src/io/firmware.ts';
import { crc32, uploadLine } from '../src/firmware/image.ts';

const dec = new TextDecoder();

// --- framing: a binary block is cut by its length, not by the 0x0a bytes inside it --------
{
  const l = new Link();
  const got: unknown[] = [];
  for (const part of ['a\r\n#', '2', '05', [1, 10], [35, 10, 2], '\n', 'next\n']) {
    l.push(typeof part === 'string' ? enc.encode(part) : Uint8Array.from(part));
    for (let r = l.take(); r; r = l.take()) got.push(r.text ?? [...r.bin!]);
  }
  assert.deepEqual(got, ['a', [1, 10, 35, 10, 2], 'next']);
}

// --- a block line (SOUR:ARB:DATA): its bytes go out untouched, whatever they look like as text. Codes 10, 59,
// 2560, 4095 are the bytes LF NUL, ';' NUL, NUL LF, 0xFF 0x0F; a swapped link changes only the header.
{
  const codes = Uint8Array.from([10, 0, 59, 0, 0, 10, 0xff, 0x0f]);
  const got: { cmd: string; block?: number[] }[] = [];
  const dev = fakePort((c, block) => { got.push({ cmd: c, block: block && [...block] }); return c === 'A?' ? 'a' : null; });
  const l = new Link();
  await l.open(dev.port);
  l.swapped = true;
  const r = await l.run(['OUTP OFF', { head: 'SOUR:ARB:DATA', block: codes }, 'CHAN1:SCAL 1', 'A?']);
  assert.deepEqual(r.map((x) => x.text), ['a'], 'the query after a block still gets its reply');
  assert.deepEqual(got.map((g) => g.cmd), ['OUTP OFF', 'SOUR:ARB:DATA #', 'CHAN2:SCAL 1', 'A?'], 'the block is one command; text lines still swap');
  assert.deepEqual(got[1].block, [...codes], 'block bytes as given');
  const before = dev.written.length;
  await assert.rejects(l.run([{ head: 'MMEM:UPL:DATA', block: codes }, 'A?']), /blocked/);
  assert.equal(dev.written.length, before, 'a block to a firmware command sends nothing');
  await l.close();
}

// --- a '#' that starts no valid block (sample bytes after a resync cleared the buffer mid-transfer, or the rest
// of a previous session's block) is read as text: no NaN position, and the replies after it still come through.
// Bench-free repro of a frozen tab: with head at NaN every take() answered '' at once and sync never yielded.
{
  for (const junk of [[0x23, 0x33, 200, 17, 99, 5, 10], [0x23, 0x20, 1, 10], [0x0a, 0x23, 0x30, 10]]) {
    const l = new Link();
    l.push(Uint8Array.from(junk));
    l.push(enc.encode(`${IDN}\n`));
    const got: string[] = [];
    for (let r = l.take(), n = 0; r && n < 20; r = l.take(), n++) got.push(r.text ?? '<bin>');
    assert.equal(got.at(-1), IDN, `a reply after junk ${junk} still arrives: ${JSON.stringify(got)}`);
  }
}

// Slow on purpose (a resync gives up only after ~4 s of silence): started here, awaited at the end of the file.
// A resync that gave up must not leave the stalled batch's late replies (and its own *IDN? answers) for the next
// queries: the next batch resyncs first.
// SLOW? is answered `after` ms late, and so is everything behind it (the fake answers in order); A? still reads 'a'.
async function lateSlow(after: number, what: string) {
  const dev = fakePort((c) => (c === 'SLOW?' ? { after, reply: 'slow' } : c === '*IDN?' ? IDN : c === 'A?' ? 'a' : null));
  const l = new Link();
  await l.open(dev.port);
  await assert.rejects(l.run(['SLOW?'], 300), /timeout/);
  assert.equal(await l.q('A?'), 'a', what);
  await l.close();
}
const lateAfterResync = lateSlow(5000, 'a late reply after a failed resync answered the next query'); // 5 s: its resync fails too
// Wireless only: a link with no answer through 4 resyncs in a row is closed, so the panel reconnects (onClose).
const deadLink = (async () => {
  const dev = fakePort(() => null);
  const l = new Link();
  let closes = 0;
  l.openTransport({ kind: 'wifi', readable: dev.port.readable!, writable: dev.port.writable!, close: () => {} });
  l.onClose = () => closes++;
  for (let i = 0; i < 5 && !l.closed; i++) await assert.rejects(l.run(['A?'], 300));
  assert.deepEqual([l.closed, closes], [true, 1], 'a dead wireless link is closed after 4 failed resyncs');
})();

// --- run: one reply per query, none for set-commands -------------------------------------
{
  const dev = fakePort((c) => ({ 'A?': 'a', 'B?': 'b' })[c] ?? null);
  const l = new Link();
  await l.open(dev.port);
  assert.deepEqual((await l.run(['X 1', 'A?', 'Y 2', 'B?'])).map((r) => r.text), ['a', 'b']);

  // tx holds the chain: a run queued meanwhile goes after both of the tx's batches.
  const t = l.tx(async (run) => { await run(['A?']); await sleep(50); await run(['B?']); });
  const r = l.run(['A?']);
  await Promise.all([t, r]);
  assert.deepEqual(dev.written.slice(-3), ['A?', 'B?', 'A?']);
  await l.close();

  // A batch queued for one connection never runs on the next: a reconnect inside a long transaction.
  const next = fakePort((c) => (c === 'A?' ? 'a' : null));
  const l2 = new Link();
  await l2.open(fakePort(() => null).port);
  const hold = l2.tx(async () => { await sleep(50); });
  const stale = l2.run(['A?']).then(() => 'ran', (e: Error) => e.message);
  await sleep(10); // the long transaction is running
  await l2.close();
  await l2.open(next.port);
  await hold;
  assert.equal(await stale, 'not connected');
  assert.deepEqual(next.written, [], "an earlier connection's batch reached the new one");
  await l2.close();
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
  await l.close();
}

// identify's mark (Link.sync) changes every try: compared as `*ESE n`
const unmark = (w: string[]) => w.map((c) => c.replace(/^\*ESE \d+$/, '*ESE n'));

// --- a reply that lands after its timeout must not answer the next query -----------------
await lateSlow(1000, 'late "slow" reply shifted the next answer');

// --- a Wi-Fi stall in the resync: the first *IDN? is answered after the next one was sent. Its late answer
// must not be taken for the second one's, or every later query reads its predecessor's answer for good. ---
{
  let idn = 0;
  const dev = fakePort((c) => (c === '*IDN?' ? (idn++ === 0 ? { after: 1500, reply: IDN } : IDN) : c === 'A?' ? 'a' : c === 'B?' ? 'b' : null));
  const l = new Link();
  await l.open(dev.port);
  await assert.rejects(l.run(['SLOW?'], 300), /timeout/);
  assert.deepEqual([await l.q('A?'), await l.q('B?'), idn], ['a', 'b', 2], 'replies in step after a stalled resync');
  await l.close();
}

// --- identify skips a stale reply from a previous session ---------------------------------
{
  const dev = fakePort((c) => (c === '*IDN?' ? enc.encode(`1.234\n${IDN}\n`) : null));
  const l = new Link();
  await l.open(dev.port);
  assert.equal(await l.identify(), IDN);
  await l.close();
}

// --- firmware guard: no spelling the firmware parser accepts reaches MMEM:UPLoad or SYSTem:RECovery ---
{
  const blocked = ['SYST:REC', ':syst:recovery', 'SYST:RECO', 'SYST:REC:INST "FW.OSC"', 'SYST:REC:INST?', 'MMEM:UPL:END?',
    'mmemory:upload:data "FW.OSC",0,#11A', 'SYST:MODE?;REC', 'MMEM:CAT? "LOGS";UPL:END?', '*IDN?;:SYST:REC', '  SYST:REC', 'SYST:REC\r', 'SYST:\rREC', 'SY\rST:REC:INST?'];
  const allowed = ['SYST:REM?', 'SYST:RECX', 'MMEM:CAT? "REC"', 'SYST:MODE?;:REC', '*IDN?', 'WAV:FRAM?', 'SYST:ERR?', 'MMEM:DATA? "LOGS/A.CSV"'];
  for (const l of blocked) assert.equal(blockedHeader(l), true, `not blocked: ${l}`);
  for (const l of allowed) assert.equal(blockedHeader(l), false, `blocked: ${l}`);

  const dev = fakePort((c) => (c.includes('?') ? '0' : null));
  const l = new Link();
  await l.open(dev.port);
  await assert.rejects(l.run(['*CLS', 'SYST:REC', 'SYST:ERR?']), /blocked/);
  await sleep(20);
  assert.deepEqual(dev.written, [], 'a refused batch writes nothing, not even a resync');
  assert.equal(await l.q('SYST:ERR?'), '0', 'the link still works after a refusal');
  await l.close();
}

// --- any byte pipe (Wi-Fi, Bluetooth), not only a serial port: same framing, same chain ----------------
{
  const dev = fakePort((c) => (c === '*IDN?' ? IDN : c === 'A?' ? 'a' : null)); // SLOW? never answers
  const l = new Link();
  l.openTransport({ kind: 'wifi', readable: dev.port.readable!, writable: dev.port.writable!, close: () => {} });
  assert.deepEqual([l.kind, l.port, l.opens], ['wifi', null, 1], 'a transport is a connection of its own kind');
  assert.equal(await l.q('A?'), 'a');

  await l.close();
}

// --- a reply still arriving does not time out; a silent one times out on time -----------------------
{
  let out!: ReadableStreamDefaultController<Uint8Array>;
  const trickle = async (bytes: Uint8Array, piece: number, gap: number) => {
    for (let i = 0; i < bytes.length; i += piece) { await sleep(gap); out.enqueue(bytes.slice(i, i + piece)); }
  };
  const block = enc.encode('#3200' + 'x'.repeat(200) + '\n');
  const l = new Link();
  l.openTransport({
    kind: 'ble',
    readable: new ReadableStream({ start(c) { out = c; } }),
    writable: new WritableStream({
      write(b) {
        const cmd = new TextDecoder().decode(b).trim();
        if (cmd === 'BIG?') void trickle(block, 20, 40);
        // the resync after NONE? is quick: *IDN?, then its mark (*ESE n, *ESE? in one write)
        const mark = /^\*ESE (\d+)$/m.exec(cmd)?.[1];
        if (cmd === '*IDN?') out.enqueue(enc.encode(`${IDN}\n`));
        if (mark) out.enqueue(enc.encode(`${mark}\n`));
      },
    }),
    close: () => {},
  });
  const t0 = performance.now();
  const [big] = await l.run(['BIG?'], 100); // 11 pieces 40 ms apart: ~440 ms, over 4× the timeout
  assert.ok(performance.now() - t0 > 300 && big.bin?.length === 200, 'a reply that keeps arriving completes');
  const t1 = performance.now();
  await assert.rejects(l.tx((run) => run(['NONE?'], 100)), /timeout/);
  const waited = performance.now() - t1;
  assert.ok(waited > 90 && waited < 400, `a silent reply times out on time (${Math.round(waited)} ms incl. resync)`);
  l.onClose = null;
  await l.close();
}

// --- Bode sweep: whole records from a fresh acquisition, slow records waited for, generator stop ---
// The generator plays 0.1 % above the request; CH2 = CH1 at −6 dB, −45°. Each CH1 WAV:PRE? is a newer
// record (the firmware's repeated PRE?), CH2's reads the same one. `nanAt`: the first two PRE? after that
// frequency set answer NAN; `stuckAt`: all of them; `outOffAt`: that OUTP? query reads 0, `muteAt`: never answers; `pairMissAt`: that CH2 read is of the next record; `amp`: volts
// peak per channel; `saved`: the V/div CHAN1:SCAL? reports before the sweep.
function fakeBode() {
  const st = { mode: 'RUNT', shortSett: false, freq: 1000, tb: 1e-3, vd: [1, 1], amp: [1, 0.5], saved: '1', src: 1, poin: 0, seq: 0, nan: 0, nanAt: 0, stuckAt: 0, outOffAt: 0, muteAt: 0, outQ: 0, ch2Seq: 0, pairMissAt: 0, freqSets: 0, star: [] as string[], levRefused: false, levLost: false, err: '', toneFlags: 0, tones: 0 };
  const xinc = () => (20 * st.tb) / 65536;
  const cfg: Record<string, string> = {
    '*IDN?': 'OpenOSC,DS1052,T,0.21.14', '*OPC?': '1', 'SYST:ERR?': '0,"No error"', 'TIM:SCAL?': '0.001', 'TIM:OFFS?': '0',
    'TRIG:SWE?': 'AUTO', 'TRIG:STAT?': 'TD', 'TRIG:EDGE:SOUR?': 'CHAN1', 'CHAN1:DISP?': '1', 'CHAN2:DISP?': '0',
    'CHAN2:SCAL?': '2', 'CHAN1:OFFS?': '0', 'CHAN2:OFFS?': '0', 'CHAN1:PROB?': '1', 'CHAN2:PROB?': '1',
    'CHAN1:COUP?': 'DC', 'CHAN2:COUP?': 'DC', 'ACQ:ROLL?': '1', 'ACQ:MDEP?': '2.58048e+5',
    'TRIG:EDGE:SLOP?': 'POS', 'TRIG:EDGE:NREJ?': '1', 'TRIG:EDGE:LEV?': '1.44375e+0',
  };
  const data = () => {
    const f = st.freq * 1.001, ch = st.src, yinc = st.vd[ch - 1] / 25, amp = st.amp[ch - 1], ph = ch === 1 ? 0 : -Math.PI / 4;
    const stride = st.poin && 65536 > st.poin ? Math.ceil(65536 / st.poin) : 1; // WAV:POIN n: every stride-th sample (STR)
    const b = Uint8Array.from({ length: Math.ceil(65536 / stride) }, (_, k) => Math.max(0, Math.min(255, 128 + Math.round((amp * Math.cos(2 * Math.PI * f * k * stride * xinc() + ph)) / yinc))));
    const len = String(b.length);
    return Uint8Array.from([...enc.encode(`#${len.length}${len}`), ...b, 10]);
  };
  const setting: Record<string, (arg: string) => void> = {
    'SOUR:FREQ': (a) => { st.freq = +a; if (++st.freqSets === st.nanAt) st.nan = 2; },
    'TIM:SCAL': (a) => (st.tb = +a), 'CHAN1:SCAL': (a) => (st.vd[0] = +a), 'CHAN2:SCAL': (a) => (st.vd[1] = +a),
    'WAV:SOUR': (a) => (st.src = +a.slice(4)), 'WAV:STAR': (a) => st.star.push(a), 'WAV:POIN': (a) => (st.poin = +a),
    'TRIG:EDGE:LEV': (a) => { if (st.levRefused && +a !== 0) st.err = '-222,"Data out of range"'; if (st.levLost && +a !== 0) st.err = 'lost'; }, '*CLS': () => (st.err = ''),
  };
  const pre = () => {
    if (st.freqSets === st.stuckAt || st.nan-- > 0) return 'NAN';
    if (st.src === 1) st.seq++;
    return `0,0,65536,1,${xinc()},0,0,${st.vd[st.src - 1] / 25},0,128`;
  };
  // WAV:TONE? <f>: a fresh record each, CH2 −6.02 dB and −45° from CH1; peaks in codes (25 a division here), a
  // peak past 4.7 divisions flagged clipped. `toneFlags` adds flags (128: no fit at all, 8: no phase).
  const tone = () => {
    st.seq++; st.tones++;
    const pk = st.amp.map((a, i) => (a / st.vd[i]) * 25), flags = st.toneFlags | pk.reduce((f, p, i) => f | (p > 4.7 * 25 ? 1 << i : 0), 0);
    return flags & 128 ? `${st.seq},NAN,NAN,NAN,${flags},NAN,NAN` : `${st.seq},-6.0206,${flags & 8 ? 'NAN' : -45},2,${flags},${pk[0]},${pk[1]}`;
  };
  const wave: Record<string, () => Answer> = {
    ...Object.fromEntries([1000, 3162.28, 10000].map((f) => [`WAV:TONE? ${f}`, tone])),
    'CHAN1:SCAL?': () => st.saved, 'TRIG:MODE?': () => st.mode, 'WAV:PRE?': pre, 'SYST:ERR?': () => (st.err === 'lost' ? ((st.err = ''), null) : st.err || '0,"No error"'),
    'ACQ:STAT?': () => grouped(ACQ_STAT_FIELDS, ask), 'ACQ:SETT?': () => grouped(ACQ_SETT_FIELDS.slice(st.shortSett ? 1 : 0), ask), 'WAV:SEQ?': () => String(st.seq + (st.src === 2 && ++st.ch2Seq === st.pairMissAt ? 1 : 0)), 'WAV:DATA?': data, 'OUTP?': () => (++st.outQ === st.outOffAt ? '0' : st.outQ === st.muteAt ? null : '1'),
  };
  const ask = (q: string) => (q === 'CHAN1:SCAL?' ? st.saved : q === 'TRIG:MODE?' ? st.mode : cfg[q]);
  const dev = tableDevice(setting, wave, cfg);
  return { dev, st };
}
async function runBode(setup: (st: ReturnType<typeof fakeBode>['st']) => void, storeTb = 15, fw = '0.21.14', kind: 'usb' | 'wifi' = 'usb', tone = false) {
  const { dev, st } = fakeBode();
  setup(st);
  useDev.setState({ ...asMeter({ model: 'DS1052', serial: 'T', fw }, 'ZT703S', tone ? 'DATA=TONE' : ''), profile: 'DS1052', error: null });
  useDev.getState().patch('scope', { tb: TIMEBASES[storeTb] });
  useDev.getState().patch('bode', { start: 1000, stop: 10_000, ppd: 2 }); // 1 k, 3.16 k, 10 k
  const ats: (number | null)[] = []; // every frequency the view was told is being measured
  const unsub = useDev.subscribe((s, prev) => void (s.bode.at !== prev.bode.at && ats.push(s.bode.at)));
  await link.open(dev.port);
  link.kind = kind;
  await bodeSweep();
  await link.close();
  unsub();
  return { sent: dev.written, st, ats, points: useDev.getState().bode.points, error: useDev.getState().error };
}
// WAV:TONE? (SYST:CAP? DATA lists TONE): one reply a point, no record read, at the requested frequency; CH2 ranged
// from its peak codes. Flag 128 (no calibration) measures from records from then on; flag 8 (weak CH2) skips.
for (const kind of ['usb', 'wifi'] as const) {
  const r = await runBode(() => {}, 15, '0.23.31', kind, true);
  assert.equal(r.points.length, 3, `${kind} tone points: ${JSON.stringify(r.points)} ${r.error}`);
  for (const p of r.points) { near(p.db, -6.02, 0.01, 'tone gain'); near(p.ph, -45, 0.01, 'tone phase'); }
  bodePlan(1000, 10_000, 2).forEach((f, i) => assert.equal(r.points[i].f, f, 'tone point at the requested (plan) frequency'));
  assert.deepEqual(useDev.getState().bode.ran.points, { start: 1000, stop: 10_000, n: bodePlan(1000, 10_000, 2).length, ppd: 2 }, 'the plan is kept with the result');
  assert.ok(!r.sent.includes('WAV:DATA?') && r.sent.includes('WAV:TONE? 1000'), `${kind}: WAV:TONE?, no WAV:DATA?`);
  assert.ok(r.sent.includes('CHAN2:SCAL 0.5'), `${kind}: CH2 (12.5 codes = 1 div p-p at 1 V/div) ranged down from the tone`);
}
{
  const r = await runBode((st) => (st.toneFlags = 128), 15, '0.23.31', 'usb', true);
  assert.equal(r.points.length, 3, `uncalibrated: ${JSON.stringify(r.points)} ${r.error}`);
  near(r.points[0].f, 1001, 0.1, 'uncalibrated: measured from records, at the played frequency');
  const tones = r.sent.filter((c) => c.startsWith('WAV:TONE?'));
  assert.ok(tones.length && tones.every((c) => c === 'WAV:TONE? 1000'), `flag 128 on the first point, then records only: ${tones.join()}`);
}
{
  const r = await runBode((st) => (st.toneFlags = 8), 15, '0.23.31', 'usb', true);
  assert.equal(r.points.length, 0, 'weak CH2 on every point: all skipped');
  assert.ok(!r.sent.includes('WAV:DATA?'), 'flag 8 skips, never falls back to records');
}
// Over Wi-Fi / Bluetooth a point reads 2048 evenly spaced samples a channel, and still fits the same tone.
{
  const r = await runBode(() => {}, 15, '0.21.14', 'wifi');
  assert.equal(r.points.length, 3, `Wi-Fi points: ${JSON.stringify(r.points)} ${r.error}`);
  for (const p of r.points) { near(p.db, -6.02, 0.1, 'Wi-Fi Bode gain'); near(p.ph, -45, 0.5, 'Wi-Fi Bode phase'); }
  const reads = r.sent.flatMap((c, i) => (c === 'WAV:DATA?' ? [r.sent.slice(0, i).findLast((x) => /^WAV:POIN \d/.test(x))] : []));
  assert.ok(reads.length >= 6 && reads.every((x) => x === 'WAV:POIN 2048'), `every Wi-Fi Bode read is 2048 samples: ${[...new Set(reads)]}`);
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

  const fast = await runBode((st) => (st.nanAt = 2), 6); // Scope screen last at 1 µs/div
  assert.deepEqual(fast.points, r.points, 'the Scope screen\'s timebase changes nothing');
  // Impedance: its own result; the Sweep result stays, and the reverse.
  useDev.setState({ workspace: { bode: 'impedance' } });
  const z = await runBode((st) => (st.nanAt = 2));
  assert.deepEqual([z.points, useDev.getState().bode.zPoints.length], [fast.points, 3], 'an Impedance sweep fills its own points only');
  useDev.setState({ workspace: { bode: 'sweep' } });
  await runBode((st) => (st.nanAt = 2));
  assert.equal(useDev.getState().bode.zPoints.length, 3, 'a Sweep sweep leaves the Impedance result');
  useDev.setState({ workspace: {} });
  useDev.getState().patch('bode', { zPoints: [] });
  // Whatever V/div the scope was left at, the sweep starts from its own and measures the same.
  for (const left of ['0.02', '10']) {
    const other = await runBode((st) => { st.nanAt = 2; st.saved = left; });
    assert.deepEqual(other.points, r.points, `scope left at ${left} V/div changes nothing`);
  }

  // 0.21.19 left in Runt: Edge before any channel change, Runt back after the channels and the level.
  const runt = await runBode((st) => (st.nanAt = 2), 15, '0.21.19');
  const setup = runt.sent.slice(0, runt.sent.indexOf('WAV:SNAP')), back = runt.sent.slice(runt.sent.lastIndexOf('WAV:SNAP'));
  const first = (list: string[], re: RegExp) => list.findIndex((c) => re.test(c));
  assert.ok(first(setup, /^TRIG:MODE EDGE$/) >= 0 && first(setup, /^TRIG:MODE EDGE$/) < first(setup, /^CHAN\d:(SCAL|OFFS) /), 'Edge before the first channel change');
  assert.ok(first(back, /^TRIG:MODE RUNT$/) > back.findLastIndex((c) => /^CHAN\d:(SCAL|OFFS) /.test(c)), 'Runt restored after the channels');
  assert.ok(back.includes('TRIG:EDGE:LEV 1.44375'), 'the edge level restored');
  assert.deepEqual(runt.points, r.points, 'same result as on 0.21.14');
  // A level the meter refuses on the way back (-222: off the restored channel's codes): a plain note, Runt and the run
  // state still restored after it.
  const off = await runBode((st) => { st.nanAt = 2; st.levRefused = true; }, 15, '0.21.19');
  const restore0 = (sent: string[]) => sent.slice(sent.lastIndexOf('WAV:SNAP'));
  const offBack = restore0(off.sent);
  assert.match(off.error ?? '', /Trigger level 1\.44375 V not restored/, 'the refused level is named');
  assert.deepEqual(off.points, r.points, 'the sweep itself unaffected');
  assert.ok(offBack.indexOf('TRIG:MODE RUNT') > offBack.indexOf('TRIG:EDGE:LEV 1.44375'), 'Runt still restored after a refused level');
  // The level's reply lost (a Wi-Fi stall, the link going): no "the meter refuses it" toast, the rest still sent.
  const lostLev = await runBode((st) => { st.nanAt = 2; st.levLost = true; }, 15, '0.21.19');
  assert.doesNotMatch(lostLev.error ?? '', /refuses/, `a lost reply is not a refusal: ${lostLev.error}`);
  assert.ok(restore0(lostLev.sent).includes('TRIG:MODE RUNT'), 'Runt still restored after a lost level reply');
  // Video set on the meter (0.22.11): the sweep runs on Edge and puts Video back.
  const video = await runBode((st) => { st.nanAt = 2; st.mode = 'VID'; }, 15, '0.21.19');
  assert.ok(video.sent.slice(video.sent.lastIndexOf('WAV:SNAP')).includes('TRIG:MODE VID'), 'Video restored after the sweep');
  // 0.22 level: the save read is WAV:SEQ?, ACQ:STAT?, ACQ:SETT?; the sweep and its restore are the same.
  const g = await runBode((st) => (st.nanAt = 2), 15, '0.22.15');
  const restore = (sent: string[]) => sent.slice(sent.lastIndexOf('WAV:SNAP'));
  assert.ok(g.sent.includes('ACQ:STAT?') && g.sent.includes('ACQ:SETT?') && !g.sent.includes('CHAN1:COUP?'), 'grouped save read');
  // The generator read after it adds the AWG rate on the 0.22 level.
  assert.deepEqual(restore(g.sent).filter((c) => c !== 'SOUR:ARB:SRAT?'), restore(runt.sent), 'same restore as from the single queries');
  assert.ok(restore(g.sent).includes('SOUR:ARB:SRAT?') && !restore(runt.sent).includes('SOUR:ARB:SRAT?'), 'AWG rate read on 0.22 only');
  assert.deepEqual(g.points, r.points, 'same result');
  // A grouped read that fails: the single-query fallback reuses its WAV:SEQ? lease, never a second one.
  const short = await runBode((st) => { st.nanAt = 2; st.shortSett = true; }, 15, '0.22.15');
  const save = short.sent.slice(0, short.sent.indexOf('TRIG:MODE EDGE'));
  assert.ok(save.includes('CHAN1:COUP?') && save.filter((c) => c === 'WAV:SEQ?').length === 1, `one WAV:SEQ? before the fallback reads: ${save.join(' ')}`);
}
{
  const r = await runBode((st) => (st.stuckAt = 3)); // SOUR:FREQ #1 is the setup, #3 the 2nd point
  assert.equal(r.points.length, 2, 'a point with no record before its deadline is skipped');
  assert.match(r.error ?? '', /1 point\(s\) skipped/);
  assert.equal(useDev.getState().bode.running, false);
}
{
  const r = await runBode((st) => (st.outOffAt = 3));
  assert.equal(r.points.length, 2, 'the point measured with the output off is dropped, earlier ones stay');
  assert.match(r.error ?? '', /generator output turned off/);
  assert.ok(r.sent.lastIndexOf('ACQ:MDEP 262144') > r.sent.lastIndexOf('WAV:DATA?'), 'restore still sent');
  assert.equal(r.ats.at(-1), null, 'generator stop: no point being measured');
  near(r.ats.at(-2) ?? NaN, 10_000, 1e-6, 'generator stop: the point with the output off was the last measured');
}

{
  // A silent channel jumps down; clipping climbs one step per record, and the longest climb (20 mV → 10 V,
  // 10 steps + the measurement) must not use up the first point.
  const silent = await runBode((st) => (st.amp[1] = 0.001)); // grounded or deep-stopband CH2: 1 V → 20 mV/div
  assert.equal(silent.points.length, 3, `silent CH2: ${silent.points.length} points, ${silent.error}`);
  const climb = await runBode((st) => (st.amp = [30, 15])); // 60 Vpp input: climbs from the 1 V/div start to 10 V/div
  assert.equal(climb.points.length, 3, `60 Vpp input: ${climb.points.length} points, ${climb.error}`);
}

{
  // Stop while a point waits for a record that never comes: the wait ends at once, nothing counts as skipped.
  // Stop only asks: the sweep owns the device (panel and mode tabs locked) until it has restored it.
  const t0 = performance.now();
  let heldAfterStop: boolean | undefined;
  const mode = useDev.getState().mode;
  let during: { lease: string | null; mode: string } | undefined;
  // Stop once a point is being measured (a fixed delay raced the sweep's setup on a slow runner).
  const stopWhenMeasuring = async () => {
    for (const end = performance.now() + 1000; useDev.getState().bode.at === null && performance.now() < end;) await sleep(5);
    void setMode(mode === 'scope' ? 'dmm' : 'scope');
    during = { lease: useDev.getState().lease, mode: useDev.getState().mode };
    bodeStop();
    heldAfterStop = useDev.getState().bode.running;
  };
  void stopWhenMeasuring();
  const r = await runBode((st) => (st.stuckAt = 2));
  assert.ok(performance.now() - t0 < 1500, `stop took ${Math.round(performance.now() - t0)} ms`);
  assert.equal(heldAfterStop, true, 'still running right after Stop');
  assert.deepEqual(during, { lease: 'bode', mode }, 'a sweep refuses a mode switch');
  assert.equal(useDev.getState().bode.running, false, 'released once the sweep ended');
  assert.equal(useDev.getState().lease, null, 'and its lease');
  assert.equal(r.error, null, 'a stopped point is not reported as skipped');
  assert.ok(r.sent.includes('ACQ:MDEP 262144'), 'restore sent after stop');
  assert.equal(r.ats.at(-1), null, 'stop: no point being measured');
  const again = await runBode(() => {});
  assert.equal(again.points.length, 3, `a stop does not carry into the next sweep: ${again.points.length} points`);
}
// The link drops while a point settles (10 Hz: 0.5 s with no link call). The lease goes with the connection;
// `back` decides what the panel's reconnect brings: the same meter, another one, or nothing.
async function dropMidSweep(back: 'same' | 'other' | 'none', stop = false) {
  const old = fakeBode();
  useDev.setState({ ...asMeter({ model: 'DS1052', serial: 'T', fw: '0.21.14' }, 'ZT703S'), profile: 'DS1052', error: null });
  useDev.getState().patch('bode', { start: 10, stop: 100, ppd: 2 });
  await link.open(old.dev.port);
  useDev.setState({ link: 'connected' });
  const sweep = bodeSweep();
  await until(() => old.st.freqSets >= 2, 'the first point is set');
  await sleep(100); // its ctl has finished: inside the 500 ms settle sleep
  useDev.setState({ link: 'reconnecting' });
  const released = useDev.getState().lease;
  await link.close();
  if (stop) bodeStop();
  const next = fakeBode();
  if (back === 'none') useDev.setState({ link: 'disconnected' });
  else {
    await link.open(next.dev.port);
    useDev.setState({ link: 'connected', ...asMeter({ model: 'DS1052', serial: back === 'same' ? 'T' : 'U', fw: '0.21.14' }) });
  }
  const t0 = performance.now();
  await sweep;
  const r = { released, sent: next.dev.written, ms: performance.now() - t0, points: useDev.getState().bode.points, error: useDev.getState().error, running: useDev.getState().bode.running, lease: useDev.getState().lease };
  await link.close();
  useDev.setState({ link: 'disconnected', lease: null });
  return r;
}
{
  // The same meter back: the sweep takes the new connection, sends its setup again, measures every point and
  // puts the meter back there (the generator off again).
  const r = await dropMidSweep('same');
  assert.equal(r.released, null, 'losing the link releases the Bode lease');
  assert.ok(r.sent.includes('OUTP ON') && r.sent.indexOf('OUTP ON') < r.sent.indexOf('WAV:DATA?'), 'the setup again before the first read');
  assert.equal(r.points.length, 3, `every point after the drop: ${r.points.length}, ${r.error}`);
  const lastRead = r.sent.lastIndexOf('WAV:DATA?'), genBack = r.sent.findLastIndex((c) => /^OUTP (ON|OFF)$/.test(c));
  assert.ok(r.sent.lastIndexOf('ACQ:MDEP 262144') > lastRead && genBack > lastRead, `restored on the new connection: ${r.sent.slice(-30).join(' ')}`);
  assert.deepEqual([r.error, r.running, r.lease], [null, false, null], 'no toast, ended, lease released');
  // Stop during the drop: no more points, but the meter is still put back once it is reconnected.
  const s = await dropMidSweep('same', true);
  assert.ok(!s.sent.includes('WAV:DATA?') && s.sent.includes('ACQ:MDEP 262144'), `stopped while dropped: restored, nothing measured: ${s.sent.join(' ')}`);
  // Another meter, or none: the old sweep sends nothing and ends without waiting out the reconnect.
  for (const back of ['other', 'none'] as const) {
    const o = await dropMidSweep(back);
    assert.deepEqual([o.sent, o.running], [[], false], `${back}: nothing sent to the next session, ended`);
    assert.ok(o.ms < 1000, `${back}: ends at once (${Math.round(o.ms)} ms)`);
  }
}
// CH2 read from another record than CH1: the pair is read again, the point not skipped.
{
  const r = await runBode((st) => (st.pairMissAt = 2));
  assert.deepEqual([r.points.length, r.error], [3, null], `a mismatched pair read again: ${r.points.length} points, ${r.error}`);
}
// A lost reply (one OUTP? never answered): the point is measured again, the sweep goes on, no toast.
{
  const r = await runBode((st) => (st.muteAt = 2));
  assert.equal(r.points.length, 3, `points after a lost reply: ${r.points.length}, ${r.error}`);
  assert.equal(r.error, null, 'a lost reply is no toast');
  assert.ok(r.st.outQ >= 4, `the point was checked again: ${r.st.outQ} OUTP?`);
}
// A USB connect to a meter on `fw` that answers `answer` (undefined: '0' to a query, nothing otherwise).
async function connectBoard(fw: string, answer: (c: string) => string | undefined) {
  const dev = fakePort((c) => (c === '*IDN?' ? `OpenOSC,DS1052,TEST0001,${fw}` : answer(c) ?? (c.includes('?') ? '0' : null)));
  fakeSerial(dev.port);
  useDev.setState({ link: 'disconnected', mode: 'gen', error: null });
  await connect();
  const model = useDev.getState().caps.board, sent = [...dev.written];
  await disconnect();
  return { model, sent };
}

// --- board probe: SOUR:VOLT? and SYST:ERR? must agree. A ZT703S answers NAN, -241; a ZT706S a number, 0. ---
{
  // `stale`: one reply left over from the module's previous client lands in front of the probe's.
  const probe = async (volt: string, err: string, stale: boolean) => {
    let left = stale;
    return (await connectBoard('0.22.20', (c) => {
      if (c === '*CLS' && left) { left = false; return '0'; }
      return c === 'SOUR:VOLT?' ? volt : c === 'SYST:ERR?' ? err : undefined;
    })).model;
  };
  assert.equal(await probe('NAN', '-241,"Hardware missing"', false), 'ZT703S', 'ZT703S');
  assert.equal(await probe('3e+0', '0,"No error"', false), 'ZT706S', 'ZT706S');
  assert.equal(await probe('NAN', '-241,"Hardware missing"', true), 'ZT703S', 'a ZT703S behind a leftover reply stays a ZT703S');
  assert.equal(await probe('3e+0', '0,"No error"', true), 'ZT706S', 'a ZT706S behind a leftover reply is still found');
}

// --- board from SYST:CAP? on the 0.23 level; the SOUR:VOLT? probe below it, or when CAP names no known board ---
{
  const probe = async (fw: string, cap: string, stale = false) => {
    let left = stale;
    const { model, sent } = await connectBoard(fw, (c) => {
      if (c === 'SYST:CAP?' && left) { left = false; return '0'; } // the previous client's reply arrives first
      if (c === 'SYST:CAP?') return cap;
      return c === 'SOUR:VOLT?' ? '3e+0' : c === 'SYST:ERR?' ? '0,"No error"' : undefined;
    });
    return { model, cap: sent.includes('SYST:CAP?'), volt: sent.includes('SOUR:VOLT?') };
  };
  assert.deepEqual(await probe('0.23.10', 'MODEL=ZT706S,FW=0.23.10,CHAN=2'), { model: 'ZT706S', cap: true, volt: false }, 'CAP names the board');
  assert.deepEqual(await probe('0.23.10', 'FW=0.23.10,CHAN=2'), { model: 'ZT706S', cap: true, volt: true }, 'no MODEL: the old probe decides');
  assert.deepEqual((await probe('0.23.10', 'MODEL=ZT706S,CHAN=2', true)).model, 'ZT706S', 'a leftover reply in front of CAP still ends on the right board');
  assert.deepEqual(await probe('0.23.6', 'MODEL=ZT706S,CHAN=2'), { model: 'ZT706S', cap: false, volt: true }, 'below the 0.23 level: no SYST:CAP?');
}

// --- the capability record is learned on each connect: a second device keeps nothing of the first ---
{
  const capsAfter = async (fw: string, cap: string, volt: string, err: string) => {
    await connectBoard(fw, (c) => (c === 'SYST:CAP?' ? cap : c === 'SOUR:VOLT?' ? volt : c === 'SYST:ERR?' ? err : undefined));
    return useDev.getState().caps;
  };
  const first = await capsAfter('0.23.31', 'MODEL=ZT706S,CHAN=2,DATA=WAVE;TONE', '3e+0', '0,"No error"');
  assert.deepEqual([first.board, first.tone, first.gen.ack, first.scope.swap], ['ZT706S', true, true, true], 'first: a ZT706S on 0.23.31 with TONE');
  const second = await capsAfter('0.21.9', '', 'NAN', '-241,"Hardware missing"');
  assert.deepEqual([second.board, second.firmware, second.tone, second.gen.ack, second.scope.swap, second.scope.trigTypes, Object.keys(second.why).sort()],
    ['ZT703S', 'OpenOSC 0.21.9', false, false, false, ['EDGE'], ['arb', 'cal', 'decoderSetup', 'panelKeys', 'qualTrig']], 'second: a ZT703S on 0.21.9, nothing left of the first');
}

// --- a part the device lacks: its instrument stays off and nothing about it is sent or checked ---
{
  const dev = fakePort((c) => (c === '*IDN?' ? 'OpenOSC,DS1052,TEST0001,0.23.31' : c.includes('?') ? '0' : null));
  fakeSerial(dev.port);
  useDev.setState({ link: 'disconnected', mode: 'scope', error: null });
  await connect();
  await sleep(300); // the connect's own generator read, made while the record still had one
  const st = useDev.getState();
  useDev.setState({ caps: { ...st.caps, gen: null, dmm: null, decoder: null } }); // as a device that reports no such parts
  const from = dev.written.length;
  await setMode('gen');
  await setMode('dmm');
  await curveTrace();
  await readArb();
  useDev.getState().patch('gen', { freq: 1234, out: true });
  useDev.getState().patch('dmm', { func: 'VAC' });
  await sleep(300);
  const sent = unmark(dev.written.slice(from)), part = /^(SOUR|OUTP|CONF|FUNC|AUTO|RANG|READ|DMM:|SYST:DMM|SYST:MODE|DEC:)/i;
  assert.equal(useDev.getState().mode, 'scope', 'no Generator or Multimeter tab to switch to');
  assert.deepEqual(sent.filter((c) => part.test(c)), [], 'no generator, meter or decoder command, query or limit check');
  await disconnect();
}

// --- Swap CH1/CH2: SCPI keeps the physical inputs, so a swapped link exchanges CHAN1 and CHAN2 on the way out, and a
// bare channel name on the way back; nothing else about a line or a reply changes ----------------------------------
{
  assert.equal(swapChan('CHAN1:SCAL 0.5'), 'CHAN2:SCAL 0.5');
  assert.equal(swapChan('CHAN2:SCAL?'), 'CHAN1:SCAL?');
  assert.equal(swapChan('WAV:SOUR CHAN1'), 'WAV:SOUR CHAN2');
  assert.equal(swapChan('DEC:THR:CHAN2 1.65'), 'DEC:THR:CHAN1 1.65');
  assert.equal(swapChan('TIM:SCAL 1e-3'), 'TIM:SCAL 1e-3', 'no channel in it');
  assert.equal(swapChan('CHAN12:X CHAN3'), 'CHAN12:X CHAN3', 'only CHAN1 and CHAN2, whole');
  const run = async (swapped: boolean) => {
    const dev = fakePort((c) => (c === 'TRIG:EDGE:SOUR?' ? 'CHAN2' : c === 'WAV:SOUR?' ? 'CHAN1' : /^CHAN[12]:SCAL\?$/.test(c) ? '0.5' : c === 'X?' ? '1,CHAN2' : null));
    const l = new Link();
    await l.open(dev.port);
    l.swapped = swapped;
    const r = await l.run(['CHAN1:SCAL 0.2', 'CHAN1:SCAL?', 'TRIG:EDGE:SOUR?', 'WAV:SOUR?', 'X?']);
    const wrote = [...dev.written];
    await l.close();
    return { wrote, got: r.map((x) => x.text) };
  };
  const plain = await run(false), swapped = await run(true);
  assert.deepEqual(plain.wrote.filter((c) => /^CHAN/.test(c)), ['CHAN1:SCAL 0.2', 'CHAN1:SCAL?'], 'unswapped: lines as given');
  assert.deepEqual(plain.got, ['0.5', 'CHAN2', 'CHAN1', '1,CHAN2']);
  assert.deepEqual(swapped.wrote.filter((c) => /^CHAN/.test(c)), ['CHAN2:SCAL 0.2', 'CHAN2:SCAL?'], 'swapped: input 2 for the screen\'s CH1');
  assert.deepEqual(swapped.got, ['0.5', 'CHAN1', 'CHAN2', '1,CHAN2'], 'a bare channel name flips; a reply with more in it is left alone');

  // connect reads display.swap_channels on 0.23.3 and later; anything but true, or older firmware, is unswapped
  const read = async (fw: string, reply?: string, model = 'ZT703S') => {
    const dev = fakePort((c) => (c === '*IDN?' ? `OpenOSC,DS1052,TEST0001,${fw}` : c === 'SYST:SET? "display.swap_channels"' ? reply
      : c === 'SYST:CAP?' ? `MODEL=${model}` : c.includes('?') ? '0' : null));
    fakeSerial(dev.port);
    link.swapped = true; // left over from a previous link: the handshake clears it
    useDev.setState({ link: 'disconnected', mode: 'gen', error: null });
    await connect();
    const out = { swapped: link.swapped, asked: dev.written.includes('SYST:SET? "display.swap_channels"') };
    await disconnect();
    return out;
  };
  assert.deepEqual(await read('0.23.16', 'true'), { swapped: true, asked: true });
  assert.deepEqual(await read('0.23.16', 'false'), { swapped: false, asked: true });
  assert.deepEqual(await read('0.23.16', 'NAN'), { swapped: false, asked: true }, 'an unreadable reply: not swapped');
  assert.deepEqual(await read('0.23.6', 'true'), { swapped: false, asked: false }, 'below the 0.23 level: not asked');
  assert.deepEqual(await read('0.23.16', 'true', 'ZT702S'), { swapped: false, asked: false }, 'one input: nothing to swap');
  link.swapped = false;
}

// --- firmware below FW.min or unreadable: nothing after identification until the user answers -----
{
  const ID_BATCH = ['*IDN?', '*ESE n', '*ESE?', '*CLS', 'SOUR:VOLT?', 'SYST:ERR?']; // *ESE: identify's mark (Link.sync)
  const meter = (fw: string) => {
    const dev = fakePort((c) => (c === '*IDN?' ? `OpenOSC,DS1052,TEST0001,${fw}` : c === 'SYST:ERR?' ? '-241,"Hardware missing"' : c === 'SOUR:VOLT?' ? 'NAN' : c.includes('?') ? '0' : null));
    (dev.port as unknown as { getInfo: () => SerialPortInfo }).getInfo = () => ({ usbVendorId: 0x0483, usbProductId: 0x572a });
    Object.defineProperty(navigator, 'serial', { configurable: true, value: { getPorts: async () => [dev.port], requestPort: async () => dev.port } });
    return dev;
  };
  // gen mode on the scope profile: connect reads the generator but starts no instrument loop.
  const connectTo = (fw: string) => {
    const dev = meter(fw);
    useDev.setState({ link: 'disconnected', mode: 'gen', fwWarn: false, error: null });
    return { dev, done: connect() };
  };
  const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await sleep(5); };
  const within = (p: Promise<unknown>, what: string) => Promise.race([p, sleep(3000).then(() => assert.fail(`${what}: connect never returned`))]);

  const old = connectTo('0.20.9');
  await until(() => useDev.getState().fwWarn);
  assert.equal(asked(), 'OpenOSC 0.20.9 is older than this panel supports', 'dialog names the firmware');
  await sleep(50);
  assert.deepEqual(unmark(old.dev.written), ID_BATCH, 'nothing sent past identification while the dialog waits');
  answerFw(true);
  await old.done;
  assert.equal(useDev.getState().link, 'connected', 'Connect anyway connects');
  assert.ok(old.dev.written.includes('SYST:REM?'), 'and starts talking to the meter');
  await disconnect();

  const declined = connectTo('');
  await until(() => useDev.getState().fwWarn);
  assert.equal(asked(), 'Could not read the firmware version', 'unreadable version asks too');
  answerFw(false);
  await declined.done;
  assert.equal(useDev.getState().link, 'disconnected', 'Disconnect closes');
  assert.deepEqual(unmark(declined.dev.written), ID_BATCH, 'Disconnect sends nothing more');

  const pulled = connectTo('0.21.3');
  await until(() => useDev.getState().fwWarn);
  pulled.dev.drop();
  await within(pulled.done, 'cable pulled at the dialog');
  assert.equal(asked(), null, 'a lost cable closes the dialog');
  assert.equal(useDev.getState().link, 'disconnected');
  answerFw(true); // a late click on a dialog that is gone
  await sleep(50);
  assert.deepEqual(unmark(pulled.dev.written), ID_BATCH, 'a late Connect anyway starts nothing');

  const fine = connectTo('0.21.19');
  await fine.done;
  assert.equal(asked(), null, 'supported firmware: no dialog');
  assert.equal(useDev.getState().link, 'connected');

  // Typed in the console: logged with the reason, nothing written, still connected.
  await consoleSend('SYST:MODE?;REC');
  assert.deepEqual(useDev.getState().consoleLog.slice(-2), ['> SYST:MODE?;REC', '<blocked: firmware commands are disabled here; use Firmware update>']);
  assert.ok(!fine.dev.written.some((c) => c.includes('REC')), 'the blocked line never reached the device');
  assert.equal(useDev.getState().link, 'connected');
  await disconnect();
}

const CONNECT_0_21_19 = [
  '*CLS', '*ESE', '*ESE?', '*IDN?', 'OUTP:STAR?', 'OUTP?', 'SOUR:FREQ?', 'SOUR:FUNC?', 'SOUR:LEV:HIGH?', 'SOUR:LEV:LOW?', 'SOUR:LEV:PROF?',
  'SOUR:PULS:DCYC?', 'SOUR:SQU:DRIV?', 'SOUR:VOLT?', 'SYST:ERR?', 'SYST:REM?',
];

// --- reconnect: the device closes the port on its own (mode switch on its keys) and comes back -------
{
  // profile: the instrument *IDN? names; serial/fw: what the new port reports.
  const device = (profile: 'DS1052' | 'XDM1041', serial = 'TEST0001', fw = '0.21.19') =>
    fakePort((c) => (c === '*IDN?' ? `OpenOSC,${profile},${serial},${fw}` : c === 'SYST:ERR?' ? '-241,"Hardware missing"' : c === 'SOUR:VOLT?' ? 'NAN' : c.includes('?') ? '0' : null));
  const links: string[] = [];
  useDev.subscribe((s, p) => { if (s.link !== p.link) links.push(s.link); });
  const waitFor = async (f: () => boolean, what: string, ms = 3000) => {
    for (const end = performance.now() + ms; !f() && performance.now() < end;) await sleep(5);
    assert.ok(f(), what);
  };
  // Connects to a first device in `mode`, then drops it; `next` (if any) appears `after` ms later.
  // `others`: more granted meters, there from the start.
  const session = async (mode: 'gen' | 'bode', next?: ReturnType<typeof device>, after = 600, others: SerialPort[] = []) => {
    const first = device('DS1052');
    const ports = fakeSerial(first.port, ...others);
    useDev.setState({ link: 'disconnected', mode, fwWarn: false, error: null });
    await connect();
    assert.equal(useDev.getState().link, 'connected');
    links.length = 0;
    first.drop();
    if (next) setTimeout(() => ports.push(next.port), after);
    return first;
  };

  // Scope-profile view, device returns as the meter: no picker, no toast, the meter view.
  const meter = device('XDM1041');
  let sentAtConnect: string[] = [];
  const unsub = useDev.subscribe((s, p) => { if (s.link === 'connected' && p.link !== 'connected') sentAtConnect = [...meter.written]; });
  await session('bode', meter);
  await waitFor(() => useDev.getState().link === 'connected', 'reconnected');
  unsub();
  assert.deepEqual(links, ['reconnecting', 'connected']);
  assert.equal(useDev.getState().error, null, 'no disconnect toast');
  assert.equal(useDev.getState().mode, 'dmm', 'the view follows the meter profile');
  assert.deepEqual(unmark(sentAtConnect), ['*IDN?', '*ESE n', '*ESE?', '*CLS', 'SOUR:VOLT?', 'SYST:ERR?', 'SYST:REM?'], 'only identification while reconnecting');
  await disconnect();

  // The Generator view works in both profiles: it stays.
  await session('gen', device('XDM1041'));
  await waitFor(() => useDev.getState().link === 'connected', 'reconnected from gen');
  assert.equal(useDev.getState().mode, 'gen');
  await disconnect();

  // The same meter back on unsupported firmware (reflashed, rebooted): the firmware dialog asks first.
  await session('gen', device('DS1052', 'TEST0001', '0.20.9'));
  await waitFor(() => asked() === 'OpenOSC 0.20.9 is older than this panel supports', 'old firmware after a reboot asks first');
  answerFw(false);
  await waitFor(() => useDev.getState().link === 'disconnected', 'Disconnect at the dialog');

  // Another granted meter is never taken over: the session waits for its own serial.
  const other = device('DS1052', 'OTHER001');
  await session('gen', device('DS1052'), 600, [other.port]);
  await waitFor(() => useDev.getState().link === 'connected', 'reconnected to its own meter');
  assert.equal(useDev.getState().idn?.serial, 'TEST0001', 'not the other meter');
  await disconnect();

  // Disconnect while reconnecting: the device coming back afterwards is left alone, and the next
  // unexpected close still reconnects (Disconnect left no expectClose behind).
  const late = device('DS1052');
  await session('gen', late, 600);
  await waitFor(() => useDev.getState().link === 'reconnecting', 'reconnecting');
  await disconnect();
  await sleep(1200);
  assert.equal(useDev.getState().link, 'disconnected', 'Disconnect ends the reconnect');
  assert.ok(!links.includes('connected'), 'and nothing reconnects later');
  assert.equal(useDev.getState().error, null, 'no toast for the user\'s own Disconnect');
  await session('gen', device('DS1052'));
  await waitFor(() => useDev.getState().link === 'connected', 'the next close reconnects again');
  assert.deepEqual(links, ['reconnecting', 'connected']);
  await disconnect();

  // The panel's own profile switch (SYST:MODE) shares the wait for the new port, without "reconnecting".
  {
    let ports: SerialPort[] = [];
    // Connected to a meter in the DMM profile whose SYST:MODE SCOPe drops the port; the scope comes back 0.4 s later.
    const connectSwitching = async () => {
      const scope = device('DS1052');
      const meter = fakePort((c) => {
        if (c === 'SYST:MODE SCOPe') setTimeout(() => { meter.drop(); setTimeout(() => ports.push(scope.port), 300); }, 100);
        return c === '*IDN?' ? 'OpenOSC,XDM1041,TEST0001,0.21.19' : c === 'SYST:ERR?' ? '-241,"Hardware missing"' : c === 'SOUR:VOLT?' ? 'NAN' : c.includes('?') ? '0' : null;
      });
      ports = fakeSerial(meter.port);
      useDev.setState({ link: 'disconnected', mode: 'gen', error: null });
      await connect();
      links.length = 0;
    };
    await connectSwitching();
    await setMode('bode');
    assert.deepEqual(links, ['switching', 'connected']);
    assert.equal(useDev.getState().profile, 'DS1052');
    assert.equal(useDev.getState().error, null);
    await disconnect();

    // Disconnect during the switch: the scope coming back is left alone, no toast.
    await connectSwitching();
    const switched = setMode('bode');
    await waitFor(() => useDev.getState().link === 'switching', 'switching');
    await disconnect();
    await switched;
    await sleep(600);
    assert.equal(useDev.getState().link, 'disconnected', 'Disconnect ends the switch');
    assert.ok(!links.includes('connected'), 'and nothing reconnects later');
    assert.equal(useDev.getState().error, null, 'no "Mode switch failed" toast');

    // Firefox hands back the same SerialPort after the re-enumeration: open() fails until the device
    // is back, then gives the port the new profile's streams.
    const scope3 = device('DS1052');
    let gone = false, back = false;
    const meter3 = fakePort((c) => {
      if (c === 'SYST:MODE SCOPe') gone = true, setTimeout(() => { meter3.drop(); setTimeout(() => { back = true; }, 300); }, 100);
      return c === '*IDN?' ? 'OpenOSC,XDM1041,TEST0001,0.21.19' : c === 'SYST:ERR?' ? '-241,"Hardware missing"' : c === 'SOUR:VOLT?' ? 'NAN' : c.includes('?') ? '0' : null;
    });
    let cur = meter3.port;
    const same = {
      get readable() { return cur.readable; },
      get writable() { return cur.writable; },
      open: async () => {
        if (back) cur = scope3.port;
        else if (gone) throw new Error('NetworkError: device not found');
      },
      close: async () => {},
      getInfo: () => ({ usbVendorId: 0x0483, usbProductId: 0x572a }),
    } as unknown as SerialPort;
    ports = fakeSerial(same);
    useDev.setState({ link: 'disconnected', mode: 'gen', error: null });
    await connect();
    links.length = 0;
    await setMode('bode');
    assert.deepEqual(links, ['switching', 'connected'], 'the same port object comes back (Firefox)');
    assert.equal(useDev.getState().profile, 'DS1052');
    assert.equal(useDev.getState().error, null);
    await disconnect();
  }

  // The Files view (a mode with no loop) stops the live loop and the next mode starts it again.
  {
    const meterDev = device('XDM1041');
    fakeSerial(meterDev.port);
    useDev.setState({ link: 'disconnected', mode: 'dmm', error: null });
    await connect();
    await sleep(300);
    assert.ok(meterDev.written.length > 5, 'the meter loop polls');
    await setMode('files');
    const opened = meterDev.written.length;
    await sleep(500);
    assert.equal(meterDev.written.length, opened, 'nothing polled while Files is shown');
    await setMode('dmm');
    await sleep(300);
    assert.ok(meterDev.written.length > opened, 'polling resumes in the next mode');
    await disconnect();
  }

  // Disconnect is the user's: no reconnect.
  const ports = fakeSerial(device('DS1052').port);
  useDev.setState({ link: 'disconnected', mode: 'gen', error: null });
  await connect();
  links.length = 0;
  ports.push(device('DS1052').port);
  await disconnect();
  await sleep(800);
  assert.deepEqual(links, ['disconnected'], 'Disconnect never reconnects');

  // Cable pulled: nothing of its own comes back within 5 s (another granted meter doesn't count), today's
  // toast.
  const t0 = performance.now();
  await session('gen', undefined, 0, [device('DS1052', 'OTHER001').port]);
  await waitFor(() => useDev.getState().link === 'reconnecting', 'reconnecting');
  await waitFor(() => useDev.getState().link === 'disconnected', 'gives up', 7000);
  const waited = performance.now() - t0;
  assert.ok(waited > 4500 && waited < 6500, `gave up after ${Math.round(waited)} ms`);
  assert.deepEqual(links, ['reconnecting', 'disconnected']);
  assert.match(useDev.getState().error ?? '', /Device disconnected/);
}

// --- 0.21.19 gets exactly the connect commands it got before 0.22 support (scope profile, Generator view:
// identify, board probe, Remote state and the generator read; no loop runs there), and 0.22.15 the same plus
// the AWG rate (no SYST:PAR? at connect). An AWG query on 0.21 would get no reply at all.
for (const fw of ['0.21.19', '0.22.15']) {
  const dev = fakePort((c) => (c === '*IDN?' ? `OpenOSC,DS1052,TEST0001,${fw}` : c === 'SYST:ERR?' ? '-241,"Hardware missing"' : c === 'SOUR:VOLT?' ? 'NAN' : c.includes('?') ? '0' : null));
  fakeSerial(dev.port);
  useDev.setState({ link: 'disconnected', mode: 'gen', fwWarn: false, error: null });
  await connect();
  await until(() => dev.written.includes('SOUR:FUNC?') && dev.written.at(-1) !== 'SOUR:FUNC?', 'generator read after connect');
  await sleep(100);
  await disconnect();
  const want = fw === '0.21.19' ? CONNECT_0_21_19 : [...CONNECT_0_21_19, 'SOUR:ARB:SRAT?'].sort();
  assert.deepEqual(distinct(dev.written), want, `connect commands on ${fw}`);
}

// --- AWG on a fake 0.22 ZT703S: the workspace reads the table once; a rate edit is one SOUR:ARB:SRAT and never a
// SOUR:FREQ; an upload is output off, rate, table, AWG; a refused table leaves the old one shown.
{
  const m = { table: [] as number[], src: 'NONE', rate: 1000, func: 'SIN', out: '0', err: [] as string[], refuse: false, probe: false };
  const block = (codes: number[]) => {
    const n = String(codes.length * 2);
    return Uint8Array.from([...enc.encode(`#${n.length}${n}`), ...arbBlock(Uint16Array.from(codes)), 10]);
  };
  const store = (data?: Uint8Array) => {
    if (m.refuse) m.err.push('-221,"Settings conflict"');
    else { m.table = [...codesOf(data!)]; m.src = 'REM'; }
  };
  const err = () => { const p = m.probe; m.probe = false; return p ? '-241,"Hardware missing"' : m.err.shift() ?? '0,"No error"'; };
  const replies: Record<string, () => Answer> = {
    '*IDN?': () => 'OpenOSC,DS1052,TEST0001,0.22.15', 'SOUR:VOLT?': () => ((m.probe = true), 'NAN'), 'SYST:ERR?': err,
    'SOUR:ARB:DATA?': () => block(m.table), 'SOUR:ARB:SOUR?': () => m.src, 'SOUR:ARB:POIN?': () => String(m.table.length),
    'SOUR:ARB:SRAT?': () => String(m.rate), 'SOUR:FUNC?': () => m.func, 'OUTP?': () => m.out,
  };
  const sets: Record<string, (arg: string) => void> = {
    'SOUR:ARB:SRAT': (a) => (m.rate = +a), 'SOUR:FUNC': (a) => (m.func = a.slice(0, 3).toUpperCase()), OUTP: (a) => (m.out = a === 'ON' ? '1' : '0'),
  };
  const dev = fakePort((c, data) => {
    if (c === 'SOUR:ARB:DATA #') return store(data), null;
    const [head, arg = ''] = c.split(' ');
    return replies[c]?.() ?? (sets[head]?.(arg), c.includes('?') ? '0' : null);
  });
  fakeSerial(dev.port);
  useDev.setState({ link: 'disconnected', mode: 'gen', fwWarn: false, error: null });
  await connect();
  await until(() => dev.written.includes('SOUR:ARB:SRAT?'), 'generator read with the AWG rate');
  await sleep(100);
  const mark = dev.written.length;
  await readArb();
  assert.deepEqual(dev.written.slice(mark), ['SOUR:ARB:SOUR?', 'SOUR:ARB:POIN?', 'SOUR:ARB:DATA?'], 'one table read');
  assert.deepEqual([useDev.getState().arb.source, useDev.getState().arb.loaded], ['NONE', null], 'empty table: #10');
  useDev.getState().patch('gen', { arbRate: Math.round(1000 * 1024) }); // 1 kHz typed on 1024 points
  const w = dev.written;
  await until(() => w.lastIndexOf('SOUR:ARB:SRAT?') > w.lastIndexOf('SOUR:ARB:SRAT 1024000') && m.rate === 1_024_000, 'rate sent and read back');
  await sleep(50);
  assert.ok(!dev.written.slice(mark).some((c) => c.startsWith('SOUR:FREQ ')), 'no SOUR:FREQ for an AWG rate');
  const codes = Uint16Array.from([10, 59, 2560, 4095]);
  const sent = dev.written.length;
  assert.equal(await uploadArb(codes), null);
  assert.deepEqual(dev.written.slice(sent, sent + 6), ['*CLS', 'OUTP OFF', 'SOUR:ARB:SRAT 1024000', 'SOUR:ARB:DATA #', 'SOUR:FUNC ARBitrary', 'SYST:ERR?'], 'one job: output off, rate, table, AWG');
  const after = useDev.getState();
  assert.deepEqual([after.arb.source, [...after.arb.loaded!], after.gen.shape, after.gen.out], ['REM', [...codes], 'ARB', false], 'read back as uploaded');
  m.refuse = true;
  assert.match((await uploadArb(Uint16Array.from([1, 2, 3]))) ?? '', /^-221/);
  assert.deepEqual([...useDev.getState().arb.loaded!], [...codes], 'a refused table leaves the old one shown');
  assert.match(useDev.getState().error ?? '', /-221/, 'and says so');
  await disconnect();
}

// --- SYST:PAR (0.22.10, set by SCPI only): one session serves scope and DMM, SYST:MODE then changes only the
// screen. The panel reads it just before a switch to the other profile, follows it and never changes it.
type Par = { profile: 'DS1052' | 'XDM1041'; par: boolean; screen: 'DS1052' | 'XDM1041'; fw: string; sent: string[]; bare: string[]; drops: number; seq: number };
const parState = (profile: Par['profile'], par: boolean, fw = '0.22.15'): Par => ({ profile, par, screen: profile, fw, sent: [], bare: [], drops: 0, seq: 0 });
// A drop comes back ~0.4 s later as the screen's profile (re-enumeration), on a new port.
function parDevice(ports: SerialPort[], m: Par): ReturnType<typeof fakePort> {
  const restart = () => setTimeout(() => {
    dev.drop();
    m.drops++;
    m.profile = m.screen;
    setTimeout(() => ports.push(parDevice(ports, m).port), 300);
  }, 100);
  const dev = fakePort((c): Answer => {
    m.sent.push(c);
    if (c === '*IDN?') return `OpenOSC,${m.profile},TEST0001,${m.fw}`;
    if (c === 'SYST:PAR?') return m.par ? '1' : '0';
    if (c === 'SYST:PAR OFF') { m.par = false; if (m.screen !== m.profile) restart(); return null; }
    if (c.startsWith('SYST:MODE ')) {
      m.screen = c.endsWith('DMM') ? 'XDM1041' : 'DS1052';
      if (!m.par && m.screen !== m.profile) restart();
      return null;
    }
    return parMeter(c, m);
  });
  return dev;
}
// Unprefixed DMM profile commands: the DMM profile only (in the scope profile -113; AUTO = Auto Setup there).
function parMeter(c: string, m: Par): Answer {
  if (/^(CONF|AUTO|RANG|FUNC|READ|MEAS)/i.test(c) && m.profile === 'DS1052') { m.bare.push(c); return c.includes('?') ? 'NAN' : null; }
  const d = c.replace(/^DMM:/, '');
  const fixed: Record<string, string> = { 'FUNC?': '"VOLT"', 'SYST:DMM:RANG:LIST?': '3,2.5,25,250', 'SYST:ERR?': '0,"No error"' };
  if (d === 'SYST:DMM:RES?') return `0,1.5,0,NAN,0,1,1,0,0,${++m.seq},0`;
  return fixed[d] ?? (d.includes('?') ? '0' : null);
}
{
  const links: string[] = [];
  useDev.subscribe((s, p) => { if (s.link !== p.link) links.push(s.link); });
  const start = async (m: Par, mode: 'scope' | 'dmm') => {
    const ports: SerialPort[] = [];
    fakeSerial(); // navigator.serial over `ports`, filled below
    Object.defineProperty(navigator, 'serial', { configurable: true, value: { getPorts: async () => [...ports], requestPort: async () => ports[0] } });
    ports.push(parDevice(ports, m).port);
    useDev.setState({ link: 'disconnected', mode, fwWarn: false, error: null, logging: false });
    await connect();
    links.length = 0;
    m.sent.length = 0;
  };
  const reading = () => useDev.getState().reading?.seq ?? 0;

  // Scope profile, PAR on: Multimeter and back without a reconnect; DMM commands carry DMM:.
  const a = parState('DS1052', true);
  await start(a, 'scope');
  await setMode('dmm');
  await until(() => reading() > 0, 'PAR: DMM readings over the scope profile', 4000);
  assert.ok(a.sent.includes('SYST:PAR?') && a.sent.includes('SYST:MODE DMM'), 'reads PAR, moves the meter\'s screen');
  assert.deepEqual([a.drops, links, a.bare, useDev.getState().par], [0, [], [], true], 'no reconnect, no bare DMM command, par known');
  // A log ends when the multimeter's readings stop (Scope), not on Generator, as with a profile switch.
  startDmmLog();
  await setMode('gen');
  assert.equal(useDev.getState().logging, true, 'PAR: Generator keeps the log');
  await setMode('dmm');
  a.sent.length = 0;
  await setMode('scope');
  assert.equal(useDev.getState().logging, false, 'PAR: Scope ends the log');
  await until(() => a.sent.includes('WAV:SEQ?'), 'PAR: the scope loop starts');
  assert.ok(a.sent.includes('SYST:MODE SCOPe') && a.drops === 0 && links.length === 0, 'Multimeter → Scope: screen only, no reconnect');
  await disconnect();

  // DMM profile, PAR on: Bode runs over it, no reconnect.
  const b = parState('XDM1041', true);
  await start(b, 'dmm');
  await setMode('bode');
  assert.ok(b.sent.includes('SYST:PAR?') && b.sent.includes('SYST:MODE SCOPe') && b.drops === 0, 'Bode: screen only');
  let leased = false;
  const unl = useDev.subscribe((s) => { if (s.lease === 'bode') leased = true; });
  const sweep = bodeSweep();
  await until(() => leased, 'PAR: a Bode sweep starts over the DMM profile');
  bodeStop();
  await sweep;
  unl();
  assert.notEqual(useDev.getState().error, 'Bode needs the scope profile.');
  await until(() => !useDev.getState().bode.running, 'sweep wound down', 8000);
  await disconnect();

  // Turned off from the console in the Multimeter view over the scope profile: the meter restarts the
  // session as its DMM profile; the panel reconnects there and readings go on.
  const c = parState('DS1052', true);
  await start(c, 'scope');
  await setMode('dmm');
  await until(() => reading() > 0, 'PAR again');
  await consoleSend('SYST:PAR OFF');
  await until(() => useDev.getState().link === 'connected' && useDev.getState().profile === 'XDM1041', 'reconnected as the DMM profile', 5000);
  const r = reading();
  await until(() => reading() > r, 'readings go on');
  assert.deepEqual([c.drops, useDev.getState().mode, useDev.getState().par], [1, 'dmm', false]);
  await disconnect();

  // PAR off, and firmware below the 0.22 level: today's switch; never SYST:PAR ON|OFF from the panel.
  for (const [fw, asks] of [['0.22.15', true], ['0.22.10', false], ['0.21.19', false]] as const) {
    const d = parState('DS1052', false, fw);
    await start(d, 'scope');
    await setMode('dmm');
    await until(() => useDev.getState().link === 'connected' && useDev.getState().profile === 'XDM1041', `${fw}: switched by reconnect`, 5000);
    assert.deepEqual([d.sent.includes('SYST:PAR?'), d.drops], [asks, 1], `${fw}: SYST:PAR? ${asks ? 'read' : 'never sent'}, USB switch`);
    await disconnect();
  }
  // Leaving the Scope's Decoder for another instrument: DEC:PROT OFF before the profile changes (also when a
  // second click supersedes the first switch while its loop stops); Disconnect too.
  for (const leave of ['dmm', 'dmm-gen', 'disconnect'] as const) {
    const m = parState('DS1052', true);
    useDev.setState({ workspace: { scope: 'decoder' } });
    await start(m, 'scope');
    await until(() => m.sent.includes('DEC:PROT?'), `${leave}: the Decoder reads the meter`);
    m.sent.length = 0;
    if (leave === 'dmm') await setMode('dmm');
    if (leave === 'dmm-gen') { void setMode('dmm'); await setMode('gen'); }
    const sent = leave === 'disconnect' ? null : [...m.sent];
    await disconnect();
    const seen = sent ?? m.sent, off = seen.indexOf('DEC:PROT OFF'), mode = seen.findIndex((c) => c.startsWith('SYST:MODE DMM'));
    assert.ok(off >= 0 && (leave !== 'dmm' || (mode > off)), `${leave}: DEC:PROT OFF first: ${seen.filter((c) => /DEC:PROT|SYST:MODE/.test(c))}`);
  }
  // An instrument tab clicked while disconnected, the Decoder saved as the Scope's workspace: nothing owed to
  // the meter connected next (it never showed that Decoder).
  {
    useDev.setState({ link: 'disconnected', mode: 'scope', workspace: { scope: 'decoder' } });
    await setMode('dmm');
    const m = parState('XDM1041', false);
    await start(m, 'dmm');
    await setMode('gen');
    await disconnect();
    assert.ok(!m.sent.includes('DEC:PROT OFF'), 'no DEC:PROT OFF owed from a click while disconnected');
  }
  useDev.setState({ workspace: {} });

  // ZT702S over USB: one serial session, so SYST:MODE switches the profile in place (no port drop to wait 5 s
  // for), and a switch on the meter's keys is followed through *IDN?, as over Wi-Fi.
  {
    const m = parState('DS1052', false, '0.23.19-702s');
    const ports: SerialPort[] = [];
    fakeSerial();
    Object.defineProperty(navigator, 'serial', { configurable: true, value: { getPorts: async () => [...ports], requestPort: async () => ports[0] } });
    ports.push(fakePort((c): Answer => {
      m.sent.push(c);
      if (c === '*IDN?') return `OpenOSC,${m.profile},TEST0001,${m.fw}`;
      if (c === 'SYST:CAP?') return 'MODEL=ZT702S,FW=0.23.19-702s,CHAN=1,REC=32768,GEN=PIN,DMM=9999,INTL=NONE';
      if (c.startsWith('SYST:MODE ')) { m.profile = c.endsWith('DMM') ? 'XDM1041' : 'DS1052'; return null; }
      return parMeter(c, m);
    }).port);
    useDev.setState({ link: 'disconnected', mode: 'scope', fwWarn: false, error: null, logging: false });
    await connect();
    assert.equal(useDev.getState().caps.board, 'ZT702S');
    links.length = 0;
    const t = performance.now();
    await setMode('dmm');
    const ms = performance.now() - t;
    assert.ok(ms < 2000, `ZT702S USB: switched in place, not after a wait for a port drop (${ms.toFixed(0)} ms)`);
    assert.deepEqual([links, useDev.getState().profile, useDev.getState().error], [['switching', 'connected'], 'XDM1041', null]);
    m.profile = 'DS1052'; // the meter's own keys
    await until(() => useDev.getState().mode === 'scope', 'ZT702S USB: a switch on the meter is followed', 4000);
    assert.ok(!m.sent.includes('SYST:WIRE:RSSI?'), 'no Wireless Module signal read over USB');
    await disconnect();
  }


  for (const m of [a, b, c]) assert.ok(!m.sent.some((x) => /^SYST:PAR (ON|OFF|1|0)/.test(x) && x !== 'SYST:PAR OFF'), 'the panel never sends SYST:PAR ON|OFF');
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
  useDev.setState({ link: 'disconnected', gen: { ...useDev.getState().gen, shape: 'SIN' } }); // an earlier check may have left ARB
  const off = await runTool('identify', {});
  assert.equal(body(off).link, 'disconnected', 'identify answers without a device');
  const none = await runTool('scpi', { command: '*IDN?' });
  assert.ok(none.isError && /not connected/.test(none.content[0].text!), 'a device tool without a device is a clear error');

  await link.open(dev.port);
  useDev.setState({ link: 'connected', profile: 'DS1052', mode: 'gen', ...asMeter({ model: 'DS1052', serial: 'T', fw: '0.21.19' }) });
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
  useDev.setState({ link: 'connected', profile: 'DS1052', mode: 'decode', ...asMeter({ model: 'DS1052', serial: 'T', fw: '0.21.19' }) });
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
  await assert.rejects(l.run(['A?', uploadLine('X.OSC', 0, nasty)]), /blocked/, 'binary lines: refused outside the firmware update');
  const r = await l.firmwareTx((run) => run(['A?', uploadLine('X.OSC', 0, nasty), 'B?', uploadLine('X.OSC', nasty.length, nasty), 'C?']));
  assert.deepEqual(r.map((x) => x.text), ['a', 'b', 'c'], 'binary lines: no reply expected, none shifted');
  assert.deepEqual(dev.written.filter((w) => w.block).map((w) => [w.cmd, [...w.block!]]), [
    ['MMEM:UPL:DATA "X.OSC",0,', [...nasty]], [`MMEM:UPL:DATA "X.OSC",${nasty.length},`, [...nasty]],
  ], 'binary lines: blocks arrive whole, in order');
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
  }

  // 0.21.19: MMEM:UPL:END? is an undefined header (NAN, then -113): path B.
  let e113 = '0,"No error"';
  const old = blockPort((c) => (c === 'MMEM:UPL:END?' ? ((e113 = '-113,"Undefined header"'), 'NAN') : c === 'SYST:ERR?' ? e113 : null));
  await link.open(old.port);
  assert.equal(await probePath(), 'B', 'probePath: -113 is path B');
  await link.close();
}

// --- an edit over Wi-Fi rides out a module stall (2–6 s measured) instead of failing at 3 s ------------------
{
  const dev = fakePort((c) => (c === 'SYST:ERR?' ? { after: 4000, reply: '0,"No error"' } : null));
  link.openTransport({ kind: 'wifi', readable: dev.port.readable!, writable: dev.port.writable!, close: () => {} });
  assert.equal(await ctl(['CHAN1:SCAL 1']), null, 'a 4 s Wi-Fi stall failed the edit');
  await link.close();
}

// --- Disconnect on a meter gone silent mid-loop (a Wi-Fi stall) closes at once: it doesn't wait out the loop's
// timeouts, resyncs and its WAV:SNAP (~20 s before) -------------------------------------------------------
{
  let mute = false;
  const dev = fakePort((c) => (mute ? null : c === '*IDN?' ? 'OpenOSC,DS1052,TEST0001,0.21.19' : c === 'SYST:ERR?' ? '-241,"Hardware missing"' : c === 'SOUR:VOLT?' ? 'NAN' : c.includes('?') ? '0' : null));
  fakeSerial(dev.port);
  useDev.setState({ link: 'disconnected', mode: 'scope', workspace: {}, fwWarn: false, error: null });
  await connect();
  await sleep(200); // the scope loop is running
  mute = true;
  await sleep(700); // its next status read (every 500 ms) now waits for a reply that never comes
  const t = performance.now();
  await Promise.race([disconnect(), sleep(6000)]);
  const took = performance.now() - t;
  assert.ok(took < 3000, `Disconnect on a silent meter took ${Math.round(took)} ms`);
  assert.equal(useDev.getState().link, 'disconnected');
}

// a large reply (MMEM:DATA? of a file) grows the receive buffer; once drained it shrinks back ----------------------
{
  const l = new Link(), size = () => (l as unknown as { buf: Uint8Array }).buf.length, base = size();
  const n = 3 << 20, data = new Uint8Array(n).map((_, i) => i & 0xff), head = enc.encode(`#7${String(n).padStart(7, '0')}`);
  l.push(head);
  for (let i = 0; i < n; i += 65536) l.push(data.subarray(i, i + 65536));
  assert.ok(size() > base, 'the buffer grew for the file');
  assert.equal(l.take(), null, 'a block without its terminator is still arriving');
  l.push(enc.encode('\n'));
  const r = l.take();
  assert.equal(r?.bin?.length, n);
  assert.equal(r!.bin![n - 1], (n - 1) & 0xff);
  assert.equal(size(), base, 'drained: back to the usual size');
  l.push(enc.encode('a\nb'));
  assert.equal(l.take()?.text, 'a');
  assert.equal(size(), base);
  assert.equal(l.take(), null, 'a part-received line is kept, not drained');
  l.push(enc.encode('c\n'));
  assert.equal(l.take()?.text, 'bc');
}

await Promise.all([lateAfterResync, deadLink]);
passed('check-link');
