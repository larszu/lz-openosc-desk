// Oscilloscope: status/settings reads, windowed frame fetch, the live loop, persistence, run control, export.
// Settings codec in scopeSettings.ts, shared data and history in scopeData.ts, screen/zoom windows in scopeZoom.ts.
import { isRolling, LINK_LABEL, PERSIST_INFINITE } from '../device';
import { addMeas, measureWithMarks, phaseDelay, type Meas } from '../meas';
import { AutoChoice, autoInputs, type Frame, type RecordWindow } from '../frame';
import { scopeCsvParts } from '../scopeCsv';
import { t } from '../i18n';
import { sleep, type Reply, type Run } from '../link';
import { addRecord, clearPersistence } from '../persist';
import { sigrokSession } from '../srzip';
import { mathShown, type State } from '../store';
import { enterDecoder, readDecoder } from './decoder';
import { alive, ctl, download, downloadCsv, errText, fail, get, link, now, num, slowLink, on, remote, set } from './core';
import { clamp } from '../format';
import { LIVE_PTS, heldZoom, nap, resetZoom, screenWindow } from './scopeZoom';
import { captureOf, interleaveState, readScopeReplies, scopeDiff, settingsOf, sweepOf, type StatusReply } from './scopeSettings';
import { onMeasured } from './scopeLive';
import { clearHistory, keepRecord, mathOf, scopeData, traceKey } from './scopeData';
import { adapter } from './adapter';

type Scope = State['scope'];

// X-Y needs one sample per point, not columns: 8192 read in 46 ms vs PEAK 1024's 39 ms (ZT703S 0.21.19,
// 32K window, two-DAC clock bench 2026-11-30); 16384 took 73 ms.
const XY_PTS = 8192;
// A full-window read takes 44–115 ms; one per frame cut 26 fps to 8 (ZT703S, 0.21.14).
export const FFT_MS = 500;
// ponytail: a longer screen window ("Higher sample rate" memory) uses its middle: all of 512K takes ~0.9 s a read.
export const FFT_MAX = 65536;
const MEAS_MS = 300;

// Wi-Fi / Bluetooth (Wireless Module, 0.22.20, 2 ch at 1 ms/div: 5–7.6 fps → 24): ~70 kB/s and ~13 ms a round trip.
// - A running trace takes 320 pairs over Wi-Fi (the meter's own screen width; 512 dropped a weak link) and 512 over
//   Bluetooth (22–27 fps with FFT on, ZT703S 0.23.10: the meter's time a frame bounds it, not the link). Min/max
//   pairs keep every glitch, only columns are coarser. A stopped record is read at LIVE_PTS.
// - A preview pass queues WIRELESS_VIEWS reads, so the next request already waits at the meter while a reply
//   travels: 1 → 2 → 3 queued = 61 → 44 → 35 ms a frame, every one a new record; 4 stalled. Only while records
//   flow (TD, AUTO): armed (WAIT) each waits ~1 s for a trigger and queued ones would hold Run/Stop for seconds.
// - Readouts every 500 ms, and a status/settings read due before the next one rides on that held pass: each is a
//   WAV:FRAM? (one frame) where a preview pass draws three, and drifting 300/500 ms timers made ~3 a second.
// - Running FFT from the middle 8192 samples: 62 500 took ~1 s a spectrum and the trace fell to 1 fps. Coarser bins
//   (fs / 8192). A stopped record is read once (spectrumDue), so it takes FFT_MAX like USB.
// - X-Y while running: 1024 samples a channel, WIRELESS_VIEWS WAV:FRAM? queued like the previews (2 ch: 8192 →
//   3.2 fps, 2048 → 11.6, 1024 → 20.5 queued). A figure with many periods on screen gets visibly polygonal.
const WIRELESS_PTS = 320, BLE_PTS = 512, WIRELESS_VIEWS = 3, WIRELESS_MEAS_MS = 500, WIRELESS_XY_PTS = 1024;
export const WIRELESS_FFT_MAX = 8192;
const wireless = slowLink;
const running = () => wireless() && get().scopeStatus.stat !== 'STOP';
const livePts = () => (!running() ? LIVE_PTS : link.kind === 'ble' ? BLE_PTS : WIRELESS_PTS);
const xyPts = () => (running() ? WIRELESS_XY_PTS : XY_PTS);
const queueViews = () => wireless() && /^(TD|AUTO)$/.test(get().scopeStatus.stat);
const measMs = () => (wireless() ? WIRELESS_MEAS_MS : MEAS_MS);
// WAV:FRAM? waits for a fresh record and holds the link meanwhile; longer records use the
// per-channel path, whose waits end after 1 s, so a settings change never queues behind a record.
const FRAME_MAX_MS = 1000;
const desktop = () => get().caps.scope.frames;
const dec = new TextDecoder();
// Status (run state, sample rate, counters, Remote) every 500 ms. Settings as often while the device
// keys work; under SYST:REM only the app changes them (MENU hold ends Remote, seen in the status), so
// then once 1.3 s after an edit (remote() ignores the device for 1.2 s) and every 5 s as a safety net.
const STATUS_MS = 500, SETTINGS_MS = 500, LOCKED_SETTINGS_MS = 5000, EDIT_READ_MS = 1300;
const due = { status: 0, settings: 0 }; // 0 = read on the next loop pass
let paused = 0;

// After the app's own command: status at once (sample rate, run state), settings to catch a clamp.
function readSoon() {
  due.status = 0;
  if (get().remote) due.settings = now() + EDIT_READ_MS;
}

// A panel key pressed over SCPI (io/panel.ts) may have moved any setting: status and settings on the next pass.
export function rereadScope() {
  due.status = due.settings = 0;
}

// WAV:SOUR/STAR/STOP/POIN/POIN:MODE only set session variables (scpi/waveform.cpp), yet each costs a
// device pass inside the held-frame window, where capture is paused: send only the ones that change.
// Forgotten when a batch fails and when a loop or sweep starts (a new port is a new session).
const wavSent = new Map<string, string>();
const WAV_SESSION = /^WAV:(SOUR|STAR|STOP|POIN|POIN:MODE) /;
export const forgetWav = () => wavSent.clear();

function unsent(lines: string[]) {
  return lines.filter((c) => {
    if (!WAV_SESSION.test(c)) return true;
    const [head, value] = c.split(' ');
    if (wavSent.get(head) === value) return false;
    wavSent.set(head, value);
    return true;
  });
}

// Filtered when the batch runs, not when it is queued: an earlier batch in the chain may move the
// variables. Inside link.tx pass its `run`.
export function wavRun(lines: string[], timeout: number, run?: Run, each?: (r: Reply) => void) {
  const go = async (r: Run) => {
    try {
      return await r(unsent(lines), timeout, each);
    } catch (e) {
      forgetWav();
      throw e;
    }
  };
  return run ? go(run) : link.tx(go);
}


export async function flushScope(a: Scope, b: Scope) {
  const c = scopeDiff(a, b);
  if (c.length) { await ctl(c); readSoon(); }
}

// One device pass per query: ~1 ms inside the held-frame window, ~42 ms outside it (0.21.19).
// `lease`: no frame is held (loop start, after Auto): WAV:SEQ? takes the newest record without releasing
// one and doesn't count as a repeated WAV:PRE? (waveform.cpp), so the reads after it run inside the
// window and the next frame read gets that record: 10 queries 383 → 46 ms (ZT703S, 0.21.19). With no
// newer record it waits up to 1 s (-230, cleared by the *CLS); the first frame waits for one anyway.
async function readScope(force = false, settings = true, lease = false) {
  const r = await readScopeReplies(settings, lease ? ['WAV:SEQ?'] : []);
  if (!r) return;
  const swe = r.status.swe.toUpperCase();
  if (r.settings) remote('scope', { ...settingsOf(r.settings, r.qual, r.view), sweep: sweepOf(swe) }, force);
  else if (swe !== 'NAN') remote('scope', { sweep: sweepOf(swe) }, force);
  applyStatus(r.status, swe);
}

function applyStatus(r: StatusReply, swe: string) {
  const st = get().scopeStatus;
  set({
    scopeStatus: {
      stat: r.stat, srate: adapter ? st.srate : num(r.srate), // the adapter's: from its captures
      lastSweep: swe.startsWith('NORM') ? 'NORM' : swe.startsWith('AUTO') ? 'AUTO' : st.lastSweep,
      fcnt: [num(r.fc1), num(r.fc2)], qual: r.qual.split(',')[0],
      interleave: interleaveState(r.ist), capture: captureOf(r.prog, st.capture),
    },
  });
  if (r.rem === 'NAN' || on(r.rem) === get().remote) return;
  set({ remote: on(r.rem) });
  if (!on(r.rem)) due.settings = 0; // Remote ended on the device (MENU hold): its keys may have moved things
}

// Status when due, settings with it when those are due too (see STATUS_MS).
// `ahead`: also read what falls due within that many ms (it rides on this held pass).
async function readDue(force = false, lease = false, ahead = 0) {
  const t = now() + ahead;
  if (!force && t <= due.status && t <= due.settings) return;
  const settings = force || t > due.settings;
  await readScope(force, settings, lease);
  due.status = now() + STATUS_MS;
  if (settings) due.settings = now() + (get().remote ? LOCKED_SETTINGS_MS : adapter?.settingsMs() ?? SETTINGS_MS);
}

// While a record is still filling, frame reads fail and readScope (which runs inside the
// held-frame window) doesn't run: keep the run state and capture progress current with two queries.
// The sweep too: after SING the device stays in Single, and Run must know it (scopeRun).
async function readWaiting() {
  const [stat, swe, prog] = await link.texts(['TRIG:STAT?', 'TRIG:SWE?', 'ACQ:PROG?', '*CLS']);
  const st = get().scopeStatus, sweep = sweepOf(swe.toUpperCase());
  if (swe !== 'NAN') remote('scope', { sweep });
  set({ scopeStatus: { ...st, stat, lastSweep: sweep === 'SING' ? st.lastSweep : sweep, capture: captureOf(prog, st.capture) } });
}

// Preamble: format,type,points,count,xinc,xorigin,xref,yinc,zero code,128. Type 1 = PEAK
// (min,max byte pairs, points = buckets), type 2 = MEAN (min, max, int16 mean). For the whole record (WAV:POIN 0) points = samples,
// xinc = sample interval and xorigin = −interval·triggerIndex when triggered, else 0 (waveform.cpp).
type Pre = { type: number; points: number; xinc: number; xorig: number; yinc: number; zero: number; yref: number };
function parsePre(text: string): Pre {
  const [, type, points, , xinc, xorig, , yinc, zero, yref] = text.split(',').map(Number);
  if (!(points > 0 && xinc > 0)) throw new Error(`preamble "${text}"`);
  return { type, points, xinc, xorig, yinc, zero, yref };
}

function toFrame(ch: 0 | 1, seq: number, p: Pre, b: Uint8Array): Frame {
  const volt = (x: number) => (x - p.yref - p.zero) * p.yinc;
  const head = { ch, seq, xinc: p.xinc, xorig: p.xorig, scale: { yinc: p.yinc, zero: p.zero, yref: p.yref } };
  if (p.type !== 1 && p.type !== 2) {
    // A plain loop: Float32Array.from(b, volt) takes 8 ms on a full 65 536-sample window, this 0.3 ms.
    const volts = new Float32Array(b.length);
    for (let i = 0; i < b.length; i++) volts[i] = volt(b[i]);
    return { ...head, volts };
  }
  // Type 2 (MEAN): min, max, then the bucket's mean as a signed int16 LE in ADC codes × 256 (SCPI_DESKTOP.md).
  const mean = p.type === 2, w = mean ? 4 : 2, n = Math.floor(b.length / w);
  const lo = new Float32Array(n), hi = new Float32Array(n), volts = new Float32Array(n);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < n; i++) {
    lo[i] = volt(b[w * i]);
    hi[i] = volt(b[w * i + 1]);
    volts[i] = mean ? (dv.getInt16(w * i + 2, true) / 256 - p.zero) * p.yinc : (lo[i] + hi[i]) / 2;
  }
  return { ...head, volts, lo, hi, ...(mean ? { mean } : {}) };
}

// WAV:FRAM? payload: "seq,count\n", one "CHANn,<preamble of the points sent>\n" per channel, then
// each channel's points in that order (SCPI_DESKTOP.md).
export function parseFrame(bin: Uint8Array, swapped = false): Frame[] {
  let at = 0;
  const line = () => {
    const i = bin.indexOf(0x0a, at);
    if (i < 0) throw new Error(t('WAV:FRAM? header cut short'));
    const text = dec.decode(bin.subarray(at, i));
    at = i + 1;
    return text;
  };
  const [seq, count] = line().split(',').map(Number);
  const heads: { ch: 0 | 1; pre: Pre }[] = [];
  for (let k = 0; k < count; k++) {
    const text = line(), comma = text.indexOf(',');
    const input = text.startsWith('CHAN2') ? 1 : 0;
    heads.push({ ch: swapped ? (input ? 0 : 1) : input, pre: parsePre(text.slice(comma + 1)) }); // swapped: as the screen numbers it
  }
  return heads.map(({ ch, pre }) => {
    const n = pre.points * (pre.type === 2 ? 4 : pre.type === 1 ? 2 : 1), bytes = bin.subarray(at, at + n);
    if (bytes.length < n) throw new Error(t('WAV:FRAM? data cut short'));
    at += n;
    return toFrame(ch, seq, pre, bytes);
  });
}



export const strideOf = (n: number, pts: number) => (pts && n > pts ? Math.ceil(n / pts) : 1); // the firmware's rounding

// The points mode is a session setting: always state it (Bode and CSV need samples, not pairs). STR: every
// stride-th sample; PEAK: min/max a bucket; MEAN: min/max and mean a bucket (FW.mean). Its preamble type is its index.
export type PointMode = 'STR' | 'PEAK' | 'MEAN';
const MODES: PointMode[] = ['STR', 'PEAK', 'MEAN'];
export const modeCmd = (mode: PointMode) => (desktop() ? [`WAV:POIN:MODE ${mode}`] : []);
// Only a decimated window has buckets; one sample a point is read as samples.
export const bucketMode = (mode: PointMode, stride: number) => (stride > 1 ? mode : 'STR');

// Reads the whole-record preamble (WAV:POIN 0), cuts the screen window with WAV:STAR/STOP and fetches
// at most `pts` points of it; `full` fetches the whole record (exports). `mode` PEAK/MEAN asks for buckets
// when the window is decimated (firmware ≥ 0.21.9), so narrow pulses survive.
// One transaction: a command slipped in between (WAV:SOUR, CHAN:SCAL) would mislabel the frame. `tx`: the
// caller's, when it reads more inside one.
export function fetchChannel(i: 0 | 1, pts: number, timeout: number, full = false, mode: PointMode = 'STR', tx?: Run): Promise<Frame> {
  const go = async (run: Run) => {
    const [pre] = await wavRun([`WAV:SOUR CHAN${i + 1}`, 'WAV:POIN 0', 'WAV:PRE?'], timeout, run);
    const rec = parsePre(pre.text ?? '');
    lastRecord = { samples: rec.points, interval: rec.xinc, origin0: rec.xorig };
    const w = full ? { first: 0, end: rec.points, start: 0, len: rec.points } : screenWindow(rec.points, rec.xinc, rec.xorig, get().scope, heldZoom(get()));
    const n = pts, stride = strideOf(w.end - w.first, n), m = desktop() ? bucketMode(mode, stride) : 'STR';
    const [data, seq] = await wavRun([`WAV:STAR ${w.first + 1}`, `WAV:STOP ${w.end}`, `WAV:POIN ${n}`, ...modeCmd(m), 'WAV:DATA?', 'WAV:SEQ?'], timeout, run);
    if (!data.bin) throw new Error(t('WAV:DATA? gave "{text}"', { text: data.text ?? '' }));
    const p = { ...rec, type: MODES.indexOf(m), xinc: rec.xinc * stride, xorig: rec.xorig + rec.xinc * w.first };
    return { ...toFrame(i, +(seq.text ?? 0), p, data.bin), win: { ...w, interval: rec.xinc } };
  };
  return tx ? go(tx) : link.tx(go);
}

// Record geometry for WAV:FRAM?, which describes only the points it sends. Taken from the whole-record
// preamble fetchChannel reads anyway, never from an extra WAV:PRE?: a second PRE? on a channel releases
// its record and waits only 1 s for a newer one, so slow records would never be shown (waveform.cpp).
// Then the trigger index follows each frame.
type Geo = { samples: number; interval: number; origin0: number; key: string; moved?: string }; // moved: trigKey() a misplaced record was seen under
let lastRecord: Omit<Geo, 'key'> | null = null;
export function geoKey() {
  const { scope: s, scopeStatus: t } = get();
  return JSON.stringify([s.tb, s.mdepth, s.ch[0].on, s.ch[1].on, s.roll, s.interleave, s.trig.pos, t.srate]);
}

// How long a fresh record can take: its own duration, or the screen at the timebase now set (a
// change not yet applied leaves the old record's geometry, e.g. 10 ms/div → 1 s/div).
const recordMs = (geo: Geo) => 1000 * Math.max(geo.samples * geo.interval, 10 * get().scope.tb);

// Both channels of one acquisition in one block (firmware ≥ 0.21.9). `view` (0.22.7): WAV:VIEW? sends `pts`
// min/max pairs in the same format but releases the record once staged, so the meter keeps capturing while
// the reply is sent; nothing read after it is of that record. It ignores WAV:POIN and WAV:POIN:MODE.
// `early` (wireless previews): WIRELESS_VIEWS reads queued, each but the last drawn as it arrives; the last
// is returned, and only its failure counts.
// The window is cut from the last record's trigger index: a qualified trigger in Normal or Single can sit anywhere
// in its record (trigger_record.cpp, shifted trigger), so each reply is checked against its own. A misplaced
// WAV:FRAM? is read again from the record it holds; a preview has let go of its record, so none is drawn and the
// trigger settings get WAV:FRAM? reads from then on (`geo.moved`).
async function fetchFrame(geo: Geo, pts: number, mode: PointMode, view = false, early?: (f: Frame[]) => void): Promise<Frame[]> {
  const s = get().scope, zoom = heldZoom(get());
  const w = screenWindow(geo.samples, geo.interval, geo.origin0, s, zoom);
  const origin0 = (f: Frame) => f.xorig - geo.interval * w.first; // exact preamble: origin0 + interval·first
  const windowOf = (f: Frame) => screenWindow(geo.samples, geo.interval, origin0(f), s, zoom);
  const placed = (f: Frame[]) => { const v = f.length ? windowOf(f[0]) : w; return v.first === w.first && v.end === w.end; };
  const m = bucketMode(mode, strideOf(w.end - w.first, pts));
  const timeout = 1500 + recordMs(geo); // a fresh record: the firmware waits 1 s + its duration
  const n = early ? WIRELESS_VIEWS : 1;
  const read = view ? Array<string>(n).fill(`WAV:VIEW? ${pts}`) : [`WAV:POIN ${pts}`, ...modeCmd(m), ...Array<string>(n).fill('WAV:FRAM?')];
  // The geometry is the record's, not the settings': a Single after a stopped record shown at another
  // timebase keeps the key but samples at another rate (bench 0.30.0: 620 → 40 ns). Read it again (livePass).
  const xinc = geo.interval * strideOf(w.end - w.first, pts);
  const framesOf = (r: Reply) => {
    if (!r.bin) throw new Error(t('{cmd} gave "{text}"', { cmd: String(read.at(-1)), text: r.text ?? '' }));
    const frames = parseFrame(r.bin, link.swapped);
    if (frames.some((f) => Math.abs(f.xinc / xinc - 1) > 0.01)) throw new Error(t('the record changed its sample interval'));
    return frames.map((f) => ({ ...f, win: { ...w, interval: geo.interval } }));
  };
  let left = n;
  const each = early && ((r: Reply) => {
    if (--left) try { const f = framesOf(r); if (placed(f)) early(f); } catch { /* not drawn: the last reply's read decides the pass */ }
  });
  const replies = await wavRun([`WAV:STAR ${w.first + 1}`, `WAV:STOP ${w.end}`, ...read], timeout, undefined, each);
  const got = framesOf(replies.at(-1)!);
  if (!got.length) return got;
  geo.origin0 = origin0(got[0]);
  if (placed(got)) return got;
  geo.moved = trigKey();
  return view ? [] : reread(geo, got, windowOf(got[0]), pts, mode);
}

const trigKey = () => JSON.stringify(get().scope.trig);

// The window of the record a WAV:FRAM? holds, by WAV:DATA? (it reads the held record, never a newer one).
async function reread(geo: Geo, got: Frame[], w: ReturnType<typeof screenWindow>, pts: number, mode: PointMode): Promise<Frame[]> {
  const stride = strideOf(w.end - w.first, pts), m = bucketMode(mode, stride);
  const reads = got.flatMap((f) => [`WAV:SOUR CHAN${f.ch + 1}`, 'WAV:DATA?']);
  const r = await wavRun([`WAV:STAR ${w.first + 1}`, `WAV:STOP ${w.end}`, `WAV:POIN ${pts}`, ...modeCmd(m), ...reads, 'WAV:SEQ?'], 1500);
  if (Number(r.at(-1)!.text) !== got[0].seq) return []; // not the record checked: nothing drawn this pass
  const xorig = geo.origin0 + geo.interval * w.first;
  return got.map((f, k) => {
    const bin = r[k].bin;
    if (!bin || !f.scale) throw new Error(t('WAV:DATA? gave "{text}"', { text: r[k].text ?? '' }));
    const p = { type: MODES.indexOf(m), points: bin.length, xinc: geo.interval * stride, xorig, ...f.scale };
    return { ...toFrame(f.ch, f.seq, p, bin), win: { ...w, interval: geo.interval } };
  });
}

// WAV:MEAS? fields (SCPI_DESKTOP.md): freq, Vpp, RMS, period, mean, min, max, AC RMS, duty, rising
// edges, reserved, counter, amplitude, top, bottom, clipped 0|1, frequency source. NAN = unknown.
export function parseMeas(text: string): Meas | null {
  const f = text.split(',');
  if (f.length < 17) return null;
  const n = f.map(num);
  return {
    freq: n[0], vpp: n[1], rms: n[2], period: n[3], mean: n[4], min: n[5], max: n[6], acRms: n[7], duty: n[8],
    edges: n[9], amp: n[12], top: n[13], base: n[14], rise: NaN, pwid: NaN, nwid: NaN, pt: NaN, clipped: f[15] === '1', src: f[16].trim(),
    phase: NaN, delay: NaN,
  };
}

// A stopped scope repeats its record: measured and counted once. Running, every pass counts (Roll is one
// growing record: its seq never moves). A setting change restarts the statistics without the record of
// that pass, which may predate the change, unless stopped and read under the new settings: then it is the
// only record there will be. Run/Single/Stop don't restart them.
const statsOf = { key: '', seq: [NaN, NaN] };
// A zoom step is a window of its own.
const statsKey = () => {
  const z = heldZoom(get());
  return JSON.stringify({ ...traceKey(), zoom: z && [z.start, z.len] });
};

export function resetMeasStats() {
  scopeData.stats = new Map();
  statsOf.seq = [NaN, NaN];
}

// The meter's readouts with the browser's rise time and pulse widths merged in (all the browser's without a
// reply), and where the browser measured them.
function channelMeas(f: Frame, reply: string) {
  const { meas: host, marks } = measureWithMarks(f), dev = parseMeas(reply);
  return { marks, meas: dev ? { ...dev, rise: host.rise, pwid: host.pwid, nwid: host.nwid, pt: host.pt } : host };
}

// MATH of this pass's frames (publish): the browser's readouts, clipped when either channel is.
function mathMeas(clipped: boolean) {
  if (!scopeData.math) return { meas: null, marks: null };
  const m = measureWithMarks(scopeData.math);
  return { meas: { ...m.meas, clipped }, marks: m.marks };
}

// The device's screen readouts over the window just fetched (WAV:STAR/STOP still set, the frame
// still leased), so the numbers match the device's own footer, with the browser's rise time and pulse
// widths; older firmware: all the browser's.
// `readUnder`: statsKey() when the frames were fetched.
async function measureLive(got: Frame[], readUnder: string) {
  const s = get().scope, key = statsKey(), stopped = get().scopeStatus.stat === 'STOP';
  const held = stopped && got.every((f) => f.seq === statsOf.seq[f.ch]);
  if (key === statsOf.key && held) return;
  const changed = key !== statsOf.key, skip = changed && !(stopped && readUnder === key);
  if (changed) { statsOf.key = key; resetMeasStats(); }
  const stats = scopeData.stats; // Reset pressed while WAV:MEAS? is out: its replies are of the old run
  // The channel WAV:SOUR already names first: one source change a pass, not two (each a device pass, capture paused).
  const src = wavSent.get('WAV:SOUR'), order = [...got].sort((a, b) => +(`CHAN${b.ch + 1}` === src) - +(`CHAN${a.ch + 1}` === src));
  const replies = desktop() ? await wavRun(order.flatMap((f) => [`WAV:SOUR CHAN${f.ch + 1}`, 'WAV:MEAS? SCR']), 3000) : [];
  // A channel whose frame failed keeps its last; MATH below.
  const kept = <T,>(a: (T | null)[]) => a.map((m, i) => (s.ch[i]?.on ? m : null));
  const meas = kept(scopeData.meas), marks = kept(scopeData.marks);
  const ms = order.map((f, k) => {
    const c = channelMeas(f, replies[k]?.text ?? '');
    marks[f.ch] = c.marks;
    return c.meas;
  });
  const a = order.findIndex((f) => f.ch === 0), b = order.findIndex((f) => f.ch === 1);
  if (a >= 0 && b >= 0) Object.assign(ms[b], phaseDelay(order[a], order[b]));
  order.forEach((f, k) => {
    meas[f.ch] = ms[k];
    if (skip || stats !== scopeData.stats) return; // seq stays NaN: the next pass measures again
    statsOf.seq[f.ch] = f.seq;
    // A clip on CH1 moves its edges too: CH2's phase and delay stay out of the statistics, still shown.
    addMeas(stats, f.ch, f.ch === 1 && ms[a]?.clipped ? { ...ms[k], phase: NaN, delay: NaN } : ms[k]);
  });
  const math = mathMeas(ms.some((m) => m.clipped));
  meas[2] = math.meas;
  marks[2] = math.marks;
  if (math.meas && !skip && stats === scopeData.stats) addMeas(stats, 2, math.meas);
  scopeData.meas = meas;
  scopeData.marks = marks;
  if (!skip) onMeasured(got, meas, () => void scopeStop());
}

export type Live = {
  ready: boolean; lastSeq: number; seen: number; missed: number; winN: number; winT: number; viewN: number;
  geo: Geo | null; measDue: number; how: string; preview: boolean; fftCh: number; fftDue: number;
  decoder: boolean; // the last pass was the Decoder workspace's
};

// Does this pass read anything from the record after the trace (readouts, status/settings, FFT window)?
// Then it must keep the record (WAV:FRAM?).
function readsDue(st: Live, chans: (0 | 1)[]) {
  const t = now(), { fft, fftSrc } = get();
  const fftCh = chans.includes(fftSrc) ? fftSrc : chans[0];
  return t > st.measDue || t > due.status || t > due.settings || (fft && (t >= st.fftDue || fftCh !== st.fftCh)) || overviewDue(st.lastSeq);
}

export async function scopeLoop(id: number) {
  scopeData.frames = []; // don't show a previous session's trace as live
  clearPersist();
  persistOf.passT = NaN;
  scopeData.math = null;
  scopeData.meas = [null, null, null];
  scopeData.marks = [null, null, null];
  resetMeasStats();
  scopeData.fft = null;
  scopeData.overview = null;
  scopeData.version++;
  clearHistory();
  set({ decoder: null });
  forgetWav();
  const st: Live = { ready: false, lastSeq: NaN, seen: 0, missed: 0, winN: 0, winT: now(), viewN: 0, geo: null, measDue: 0, how: '', preview: false, fftCh: -1, fftDue: 0, decoder: false };
  try {
    while (alive(id)) {
      if (paused) { await sleep(50); continue; }
      try {
        if (get().workspace.scope === 'decoder') await decoderPass(st);
        else { st.decoder = false; await livePass(st); }
      } catch {
        if (!alive(id)) break; // stopped meanwhile: no readWaiting on the way out (a stalled link takes seconds)
        st.geo = null;
        due.status = due.settings = 0;
        await readWaiting().catch(() => {});
        await sleep(50); // Single/Normal waiting for a trigger, a slow record, channel just toggled: try again
      }
      if (now() - st.winT > 1000) showStats(st);
    }
  } finally {
    // Release the held frame, or the device's capture stays paused (and its AUTO key is refused).
    if (!link.closed) await link.run(['WAV:SNAP']).catch(() => {});
  }
}

function showStats(st: Live) {
  if (st.decoder) {
    set({ stats: t('{link} · decoder {rate} checks/s · errors {errors}', { link: LINK_LABEL[link.kind], rate: ((st.winN * 1000) / (now() - st.winT)).toFixed(1), errors: get().errors }) });
    st.winN = 0;
    st.winT = now();
    return;
  }
  const pct = st.seen ? Math.round((100 * st.seen) / (st.seen + st.missed)) : 100;
  const how = st.viewN ? t('VIEW {pts} pairs/ch · {pct}% of frames', { pts: livePts(), pct: Math.round((100 * st.viewN) / st.winN) }) : st.how;
  set({ stats: t('{link} · {fps} fps · {pct}% frames seen · {how} · errors {errors}', { link: LINK_LABEL[link.kind], fps: ((st.winN * 1000) / (now() - st.winT)).toFixed(1), pct, how, errors: get().errors }) });
  st.winN = st.viewN = 0;
  st.winT = now();
}

async function livePass(st: Live) {
  // No WAV:MODE RAW / WAV:FORM BYTE: the firmware accepts only those, so they are no-ops (scpi/waveform.cpp).
  if (!st.ready) {
    await readDue(true, true);
    st.ready = true;
  }
  tickPersist();
  const s = get().scope;
  const chans = ([0, 1] as const).filter((i) => s.ch[i].on);
  st.preview = false;
  const readUnder = statsKey();
  const got = chans.length && !paused ? await fetchLive(st, chans, readsDue(st, chans)) : [];
  const complete = show(got, chans, st); // to the screen before the reads below
  // A preview released its record: whatever fell due during it waits for the next pass, which keeps it.
  if (!st.preview) await readHeld(st, got, complete, readUnder);
  if (!chans.length) await sleep(300);
  if (get().scopeStatus.stat === 'STOP') await nap(250); // nothing new is coming
  else if (hiddenOverAir()) {
    if (!st.preview) await link.run(['WAV:SNAP']); // a held record pauses the device's capture and display
    await sleep(HIDDEN_PASS_MS);
  }
}

// A hidden tab draws nothing: over Wi-Fi / BLE the loop lets the record go and leaves the module's link alone between
// passes. Readouts and statistics keep coming, slower (Chrome runs this timer about once a second when hidden). USB: full rate.
const HIDDEN_PASS_MS = 250;
const hiddenOverAir = () => wireless() && typeof document !== 'undefined' && document.hidden === true;

// The Decoder workspace reads no trace (no WAV:FRAM?, WAV:VIEW?, WAV:MEAS?): the scope's status and settings
// for the capture bar, and the decoder. Entering it drops the trace, so a return to Trace reads like after a
// setting change and never draws an old frame as live. Same loop: statistics and the held frame stay.
async function decoderPass(st: Live) {
  if (!st.decoder) {
    st.decoder = true;
    st.geo = null;
    scopeData.frames = [];
    scopeData.math = null;
    scopeData.version++;
    due.status = 0; // the read below releases the record the Trace held: capture goes on at once, not 10 s later
    enterDecoder();
  }
  const t = now();
  if (t > due.status || t > due.settings) {
    await readDue(false, true); // WAV:SEQ? first: ~1 ms a query on a held record, not ~42 (below 0.22: ~36 queries)
    await link.run(['WAV:SNAP']); // then let it go: a held record pauses capture, and the decoder needs new ones
  }
  if (await readDecoder()) st.winN++;
  await sleep(100);
}

// Still inside the held-frame window: device measurements and settings reads are cheap here, and they
// describe the record just shown.
async function readHeld(st: Live, got: Frame[], complete: boolean, readUnder: string) {
  if (got.length && now() > st.measDue) { await measureLive(got, readUnder); st.measDue = now() + measMs(); }
  if (complete) await readOverview(got[0].seq);
  await readDue(false, false, wireless() ? WIRELESS_MEAS_MS : 0);
  await readSpectrum(st, complete ? got : []);
}

// PEAK keeps glitches visible in the decimated trace (the FFT reads its own full-rate window); HD mean and Auto
// read MEAN, which has the PEAK pairs too. X-Y and MATH pair samples of both channels, so they ask for samples
// (STR): a bucket's CH1 and CH2 minima are different instants.
const samples = () => get().xy || mathShown(get());
export const howOf = (mode: PointMode) => (mode === 'STR' ? 'pts' : mode.toLowerCase());
const traceMode = (): PointMode =>
  samples() ? 'STR' : get().scope.reduction !== 'PEAK' && get().caps.scope.mean ? 'MEAN' : 'PEAK';
// `keep`: this pass reads from the record afterwards (readsDue), so it never takes the preview (0.22 level).
async function fetchLive(st: Live, chans: (0 | 1)[], keep: boolean): Promise<Frame[]> {
  const mode = traceMode(), pts = mode === 'STR' ? xyPts() : livePts();
  if (adapter) return adapter.liveFrames(st, pts, mode);
  const key = geoKey(), g = frameGeo(st.geo, key); // the settings this pass reads under, before any edit lands mid-pass
  if (g) return fetchAcquisition(st, g, chans, keep, pts, mode);
  st.how = `${pts} ${desktop() ? howOf(mode) : 'pts'}/ch`;
  const got: Frame[] = [];
  for (const i of chans) {
    if (paused) break;
    got.push(await fetchChannel(i, pts, 1500, false, mode));
  }
  st.geo = desktop() && lastRecord ? { ...lastRecord, key } : null;
  return got;
}

// Both channels of one acquisition: a preview (0.22, PEAK only: WAV:VIEW? has no mean; nothing is read after it)
// or a held WAV:FRAM?.
function fetchAcquisition(st: Live, g: Geo, chans: (0 | 1)[], keep: boolean, pts: number, mode: PointMode) {
  if (!keep && mode === 'PEAK' && g.moved !== trigKey() && get().caps.scope.preview) return fetchPreview(st, g, chans, pts);
  st.how = `FRAM ${pts} ${howOf(mode)}/ch`;
  return fetchFrame(g, pts, mode, false, mode !== 'PEAK' && !keep ? drawQueued(st, chans) : undefined); // X-Y, MATH and MEAN queue like a preview
}

// WAV:VIEW? releases the record.
function fetchPreview(st: Live, g: Geo, chans: (0 | 1)[], pts: number) {
  st.preview = true;
  return fetchFrame(g, pts, 'PEAK', true, drawQueued(st, chans));
}

// Over wireless, while records flow, queued reads are drawn as they arrive.
const drawQueued = (st: Live, chans: (0 | 1)[]) => (queueViews() ? (f: Frame[]) => show(f, chans, st) : undefined);

// The geometry for a one-acquisition read, if it holds. A record short of the configured depth isn't this
// plan's geometry: Roll right after a change grows from ~800 samples (measured 0.21.9), or it is a capture
// from before the change. Records over FRAME_MAX_MS are read per channel.
function frameGeo(g: Geo | null, key: string) {
  return desktop() && g?.key === key && g.samples === get().scope.mdepth && recordMs(g) <= FRAME_MAX_MS ? g : null;
}

function show(got: Frame[], chans: (0 | 1)[], st: Live) {
  const complete = got.length > 0 && got.length === chans.length;
  if (complete) { publish(got, st); if (st.preview) st.viewN++; }
  return complete;
}

// Auto (HD/Peak): each MEAN frame's `mean` becomes its channel's choice. A new view (settings, zoom) decides afresh,
// as the meter resets on a new transform.
const auto = { key: '', ch: [new AutoChoice(), new AutoChoice()] };
function chooseAuto(got: Frame[], fresh: boolean) {
  const key = JSON.stringify([geoKey(), get().scope.ch, get().zoom]);
  if (key !== auto.key) { auto.key = key; auto.ch.forEach((c) => c.reset()); }
  for (const f of got) {
    const x = f.mean && autoInputs(f);
    if (x) f.mean = auto.ch[f.ch].update(x.noise, x.band, x.excursion, fresh, now());
  }
}

function publish(got: Frame[], st: Live) {
  const seq = got[0].seq, rec = st.geo ?? lastRecord, fresh = adapter ? adapter.fresh(seq, st) : seq !== st.lastSeq;
  if (get().scope.reduction === 'AUTO') chooseAuto(got, fresh);
  persistRecord(got, fresh);
  if (get().zoom && get().zoom!.seq !== seq) resetZoom(); // a new record on the meter
  scopeData.record = rec && { samples: rec.samples, interval: rec.interval, origin0: rec.origin0, seq };
  keepRecord(got, fresh);
  scopeData.frames = got;
  scopeData.math = mathOf(got);
  scopeData.version++;
  if (seq !== st.lastSeq) {
    if (Number.isFinite(st.lastSeq) && seq > st.lastSeq) st.missed += seq - st.lastSeq - 1;
    st.seen++;
  }
  st.lastSeq = seq;
  st.winN++;
}

// Persistence's clock counts running time only, so a Stop ages nothing (the meter's HOLD): `runMs` advances
// once a live pass while not stopped, `at` is its value at the last record added, `key` what the image is of.
const persistOf = { key: '', runMs: 0, passT: NaN, at: 0 };

function tickPersist() {
  const t = now();
  if (get().scopeStatus.stat !== 'STOP' && Number.isFinite(persistOf.passT)) persistOf.runMs += t - persistOf.passT;
  persistOf.passT = t;
}

export function clearPersist() {
  clearPersistence(scopeData.persist);
  persistOf.at = persistOf.runMs;
}

// The image clears when traces would move on screen (statsKey without the zoom, which only hides it) or the
// setting changes; the record of that pass may predate the change, so it isn't added. Y-T only, not in Roll.
function persistRecord(got: Frame[], fresh: boolean) {
  const st = get(), key = JSON.stringify({ ...traceKey(), persist: st.persist });
  if (key !== persistOf.key) {
    persistOf.key = key;
    clearPersist();
    return;
  }
  if (!fresh || !st.persist || st.xy || heldZoom(st) || isRolling(st.scope, st.caps.scope.rollTb)) return;
  const settingMs = st.persist === PERSIST_INFINITE ? Infinity : st.persist;
  addRecord(scopeData.persist, got, st.scope, st.scopeInterp, persistOf.runMs - persistOf.at, settingMs, st.caps.scope.rollTb);
  persistOf.at = persistOf.runMs;
}

// Columns of the overview strip (its CSS width, set by the view), within what WAV:ENV? takes.
let overviewN = 1024;
export const setOverviewWidth = (px: number) => { overviewN = clamp(Math.round(px), 100, 2048); };
// ponytail: the cost of WAV:ENV? on a 512K record is not measured yet (bench); a generous wait until it is.
const OVERVIEW_MS = 5000;

// Once per stopped record and geometry, Y-T only; firmware ≥ 0.21.9.
const overviewDue = (seq: number) => {
  const st = get(), o = scopeData.overview;
  return st.scopeStatus.stat === 'STOP' && !st.xy && desktop() && (o?.seq !== seq || o.key !== geoKey());
};

// WAV:ENV? keeps the record leased like WAV:FRAM? (waveform.cpp): the next reads are of the same record. Marked
// read before it goes out, so a failure isn't repeated every pass.
async function readOverview(seq: number) {
  if (paused || !overviewDue(seq)) return;
  const o = { seq, key: geoKey(), frames: [] as Frame[] };
  scopeData.overview = o;
  const [r] = await link.run([`WAV:ENV? ${overviewN}`], OVERVIEW_MS);
  const frames = r.bin ? parseFrame(r.bin, link.swapped) : [];
  if (frames[0]?.seq === seq) scopeData.overview = { ...o, frames };
}

// The middle FFT_MAX samples of a window (WIRELESS_FFT_MAX running over wireless), or all of it.
export function fftWindow(w: RecordWindow): RecordWindow {
  const max = running() ? WIRELESS_FFT_MAX : FFT_MAX;
  const first = w.first + (Math.max(0, w.end - w.first - max) >> 1);
  return { ...w, first, end: Math.min(w.end, first + max) };
}

const readKey = (f: Frame, win: RecordWindow) => JSON.stringify([f.ch, f.seq, win, f.scale]);

// Due 500 ms after the last attempt, at once for another channel; never for a stopped, unchanged read.
function spectrumDue(st: Live, live: Frame, win: RecordWindow) {
  if (live.ch === st.fftCh && now() < st.fftDue) return false;
  const have = scopeData.fft;
  return get().scopeStatus.stat !== 'STOP' || !have?.win || readKey(have, have.win) !== readKey(live, win);
}

// The spectrum's own data, read from the record just published. Window, interval and scaling come
// from that frame, never from another WAV:PRE? (it would release the record). WAV:POIN 0 sends raw
// samples whatever the points mode. A reply from another record or of another length is dropped.
async function readSpectrum(st: Live, got: Frame[]) {
  const { fft, fftSrc, xy } = get();
  if (!fft || xy) { scopeData.fft = null; return; }
  if (adapter) return; // read with the trace
  const live = got.find((f) => f.ch === fftSrc) ?? got[0];
  if (paused || !live?.win || !live.scale) return;
  const win = fftWindow(live.win);
  if (!spectrumDue(st, live, win)) return;
  st.fftCh = live.ch;
  st.fftDue = now() + FFT_MS; // from the attempt: a dropped or failed read can't repeat every pass
  const [data, seq] = await wavRun(
    [`WAV:SOUR CHAN${live.ch + 1}`, `WAV:STAR ${win.first + 1}`, `WAV:STOP ${win.end}`, 'WAV:POIN 0', 'WAV:DATA?', 'WAV:SEQ?'], 1500);
  const bytes = data.bin, points = win.end - win.first;
  if (bytes?.length !== points || Number(seq.text) !== live.seq) return;
  const xorig = live.xorig + (win.first - live.win.first) * win.interval;
  scopeData.fft = {
    ...toFrame(live.ch, live.seq, { type: 0, points, xinc: win.interval, xorig, ...live.scale }, bytes),
    win, screen: live.win.end - live.win.first, clipped: bytes.includes(0) || bytes.includes(255),
  };
}

// Suspends live frame reads (the loop keeps running) for work that must not race them.
export async function withReadsPaused<T>(fn: () => Promise<T>): Promise<T> {
  paused++;
  try {
    return await fn();
  } finally {
    paused--;
    due.status = 0;
  }
}

export async function scopeRun() {
  resetZoom();
  const { scope, scopeStatus } = get();
  // SING makes Single the sweep mode itself; RUN alone would just re-arm another single. State the
  // sweep every time: right after Single the store may not know yet (no frames while waiting).
  await ctl([`TRIG:SWE ${scope.sweep === 'SING' ? scopeStatus.lastSweep : scope.sweep}`, 'RUN']);
  readSoon();
}
export const scopeStop = async () => { await ctl(['STOP']); readSoon(); };
export const scopeSingle = async () => { resetZoom(); await ctl(['SING']); readSoon(); };
export const scopeForce = async () => { await ctl(['TFORce']); readSoon(); };

// Auto Setup fails ("cannot apply acquisition") if frames are read meanwhile, and *OPC?
// reports success either way, so pause reads and compare settings ourselves.
export function scopeAuto(): Promise<string> {
  return withReadsPaused(async () => {
    const key = () => { const s = get().scope; return JSON.stringify([s.tb, s.ch[0].vdivMv, s.ch[1].vdivMv, s.trig.level]); };
    const before = key();
    const err = await ctl(['AUToscale', '*OPC?'], 60000);
    await readScope(true, true, true).catch(() => {});
    if (err) return t('Auto setup failed');
    return key() === before ? t('Auto found no new settings — check the device screen') : t('Auto setup applied');
  });
}

// Every enabled channel in one transaction, from one held record. In RUN the firmware serves this session only
// a record it hasn't read yet, and a repeated WAV:PRE? waits ≤ 1 s for one (NAN for slower records): so a
// running scope is stopped for the read, then started again as it was (Single re-armed). Stopped, every read is
// of the record on hold, so CH1 and CH2 match; a mismatch means the record changed on the device itself.
function recordOf(chans: (0 | 1)[]): Promise<Frame[]> {
  return link.tx(async (run) => {
    const [stat] = await run(['TRIG:STAT?'], 1500);
    const wasRunning = ['RUN', 'AUTO', 'TD', 'WAIT'].includes(stat.text ?? ''); // unknown: left as it is
    if (wasRunning) await run(['STOP'], 1500);
    try {
      if (adapter) return await adapter.wholeCapture(chans, run);
      const got: Frame[] = [];
      for (const i of chans) got.push(await fetchChannel(i, 0, 30000, true, 'STR', run));
      if (got.length > 1 && got[0].seq !== got[1].seq) throw new Error(t('channels came from different frames'));
      return got;
    } finally {
      if (wasRunning) await run([get().scope.sweep === 'SING' ? 'SING' : 'RUN'], 1500).catch(() => {});
    }
  });
}

// The record for the host-side analyses and the agent's tools (every enabled channel unless told), live reads paused.
export const fetchRecord = (chans: (0 | 1)[] = ([0, 1] as const).filter((i) => get().scope.ch[i].on)) => withReadsPaused(() => recordOf(chans));

// A pause after each part keeps the tab responsive during a long export.
async function scopeCsvChunked(got: Frame[]) {
  const parts: string[] = [];
  for (const part of scopeCsvParts(got)) { parts.push(part); await sleep(0); }
  return parts;
}

// The full record of every enabled channel as CSV or a sigrok session (.sr, PulseView). No channel on: no file.
export function exportScope(fmt: 'csv' | 'sr') {
  return withReadsPaused(async () => {
    try {
      const chans = ([0, 1] as const).filter((i) => get().scope.ch[i].on);
      if (!chans.length) return;
      const got = await recordOf(chans);
      if (fmt === 'csv') downloadCsv('scope', await scopeCsvChunked(got));
      else download(`scope-${Date.now()}.sr`, new Blob([sigrokSession(got)], { type: 'application/octet-stream' }));
    } catch (e) {
      fail(t('{format} export failed: {error}', { format: fmt === 'csv' ? 'CSV' : '.sr', error: errText(e) }));
    }
  });
}
