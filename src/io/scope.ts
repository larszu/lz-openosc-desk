// Oscilloscope: settings read/write, windowed frame fetch, the live loop, run control, CSV.
import { fwHas, isBand, TIMEBASES, TRIG_READ_TYPES, VDIV_MV, type TrigWhen } from '../device';
import { addMeas, measure, type Frame, type Meas, type MeasStat, type RecordWindow } from '../dsp';
import { sleep, type Run } from '../link';
import type { DecEvent, Decoder, DecRes, DecTable, State } from '../store';
import { alive, ctl, download, errText, fail, finite, get, link, nearest, now, num, on, onOff, remote, set } from './core';

type Scope = State['scope'];
type Status = State['scopeStatus'];

// meas: the readouts per channel (null: off), the device's own (WAV:MEAS?, firmware ≥ 0.21.9) with the
// browser's rise time, all the browser's before that. stats: theirs since the last reset (dsp addMeas).
// fft: every sample of one channel's screen window, for the spectrum; null with FFT off.
export const scopeData = {
  frames: [] as Frame[], meas: [null, null] as (Meas | null)[], stats: new Map<string, MeasStat>(), fft: null as Frame | null, version: 0,
};
const LIVE_PTS = 1024; // ~screen width
// X-Y needs one sample per point, not columns: 8192 read in 46 ms vs PEAK 1024's 39 ms (ZT703S 0.21.19,
// 32K window, two-DAC clock bench 2026-11-30); 16384 took 73 ms.
const XY_PTS = 8192;
// A full-window read takes 44–115 ms; one per frame cut 26 fps to 8 (ZT703S, 0.21.14).
const FFT_MS = 500;
// ponytail: a longer screen window ("Higher sample rate" memory) uses its middle: all of 512K takes ~0.9 s a read.
const FFT_MAX = 65536;
const MEAS_MS = 300;
const DEC_MS = 500, DEC_DATA_MS = 5000; // a long capture's CSV is hundreds of KB
// WAV:FRAM? waits for a fresh record and holds the link meanwhile; longer records use the
// per-channel path, whose waits end after 1 s, so a settings change never queues behind a record.
const FRAME_MAX_MS = 1000;
const desktop = () => fwHas(get().idn?.fw, 'desktop');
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
export function wavRun(lines: string[], timeout: number, run?: Run) {
  const go = async (r: Run) => {
    try {
      return await r(unsent(lines), timeout);
    } catch (e) {
      forgetWav();
      throw e;
    }
  };
  return run ? go(run) : link.tx(go);
}

export function scopeDiff(a: Scope, b: Scope): string[] {
  const c: string[] = [];
  b.ch.forEach((B, i) => {
    const A = a.ch[i], n = `CHAN${i + 1}`, vd = (B.vdivMv * B.probe) / 1000;
    if (A.on !== B.on) c.push(`${n}:DISP ${onOff(B.on)}`);
    if (A.coup !== B.coup) c.push(`${n}:COUP ${B.coup}`);
    if (A.probe !== B.probe) c.push(`${n}:PROB ${B.probe}`);
    const scal = A.vdivMv !== B.vdivMv || A.probe !== B.probe;
    if (scal) c.push(`${n}:SCAL ${vd}`);
    // ponytail: Rigol sign convention assumed (shown = v + offset); flip here if traces move the wrong way.
    if (scal || A.offsetDiv !== B.offsetDiv) c.push(`${n}:OFFS ${+(B.offsetDiv * vd).toPrecision(4)}`);
  });
  if (a.tb !== b.tb) c.push(`TIM:SCAL ${TIMEBASES[b.tb]}`);
  if (a.hoff !== b.hoff) c.push(`TIM:OFFS ${+b.hoff.toPrecision(4)}`);
  c.push(...trigDiff(a.trig, b.trig, qualTrig()));
  if (a.sweep !== b.sweep && b.sweep !== 'SING') c.push(`TRIG:SWE ${b.sweep}`);
  if (a.mdepth !== b.mdepth) c.push(`ACQ:MDEP ${b.mdepth}`);
  if (a.roll !== b.roll) c.push(`ACQ:ROLL ${onOff(b.roll)}`);
  if (a.interleave !== b.interleave) c.push(`ACQ:INT ${b.interleave}`);
  return c;
}

type Trig = Scope['trig'];
const volts = (v: number) => +v.toPrecision(4);

// qual: the firmware has the qualified types (FW.qualTrig); without it only Edge settings go out.
// TRIG:MODE goes first: the meter may move the levels on a type change (measured 0.21.19), and
// flushScope's readSoon reads them back. TRIG:EDGE:LEV in a band type writes a raw band end, so the
// band types set their levels with LEV:LOW/HIGH only.
export function trigDiff(t: Trig, u: Trig, qual: boolean): string[] {
  const c: string[] = [];
  const band = qual && isBand(u.type);
  if (qual && t.type !== u.type) c.push(`TRIG:MODE ${u.type}`);
  if (t.src !== u.src) c.push(`TRIG:EDGE:SOUR CHAN${u.src}`);
  if (t.slope !== u.slope) c.push(`TRIG:EDGE:SLOP ${u.slope}`); // also TRIG:POL: one firmware field
  if (qual) c.push(...qualDiff(t, u));
  if (band) c.push(...bandCmds(t, u));
  else if (t.level !== u.level) c.push(`TRIG:EDGE:LEV ${volts(u.level)}`);
  if (t.nrej !== u.nrej) c.push(`TRIG:EDGE:NREJ ${onOff(u.nrej)}`);
  if (t.pos !== u.pos) c.push(`TRIG:POS ${u.pos}`);
  return c;
}

function qualDiff(t: Trig, u: Trig): string[] {
  const c: string[] = [];
  if (t.when !== u.when) c.push(`TRIG:WHEN ${u.when}`);
  if (t.tLow !== u.tLow) c.push(`TRIG:TIME:LOW ${u.tLow}`);
  if (t.tUpp !== u.tUpp) c.push(`TRIG:TIME:UPP ${u.tUpp}`);
  return c;
}

// The band's changed ends as `TRIG:LEV:LOW <v>` / `TRIG:LEV:HIGH <v>` (volts via `volts()`).
// The meter refuses (-222) a HIGH below its current LOW, or a LOW above its current HIGH (measured
// 0.21.19), so the order must keep every intermediate band valid, for a move up, a move down, a widen
// and a narrow. `t` is what the meter has now, `u` what we want.
function bandCmds(t: Pick<Trig, 'lvLow' | 'lvHigh'>, u: Pick<Trig, 'lvLow' | 'lvHigh'>): string[] {
  const low = t.lvLow !== u.lvLow ? [`TRIG:LEV:LOW ${volts(u.lvLow)}`] : [];
  const high = t.lvHigh !== u.lvHigh ? [`TRIG:LEV:HIGH ${volts(u.lvHigh)}`] : [];
  // Rising, the new high is above the old low; otherwise the new low goes first, below the old high.
  return u.lvHigh > t.lvHigh ? [...high, ...low] : [...low, ...high];
}

export async function flushScope(a: Scope, b: Scope) {
  const c = scopeDiff(a, b);
  if (c.length) { await ctl(c); readSoon(); }
}

export const STATUS_Q = {
  stat: 'TRIG:STAT?', swe: 'TRIG:SWE?', srate: 'ACQ:SRAT?', ist: 'ACQ:INT:STAT?', prog: 'ACQ:PROG?',
  fc1: 'CHAN1:FCNT?', fc2: 'CHAN2:FCNT?', qual: 'MEAS:FCNT:QUAL?', rem: 'SYST:REM?',
};
export const SETTINGS_Q = {
  tb: 'TIM:SCAL?', hoff: 'TIM:OFFS?', src: 'TRIG:EDGE:SOUR?', slope: 'TRIG:EDGE:SLOP?', lev: 'TRIG:EDGE:LEV?',
  nrej: 'TRIG:EDGE:NREJ?', pos: 'TRIG:POS?', mdep: 'ACQ:MDEP?', roll: 'ACQ:ROLL?', int: 'ACQ:INT?',
  d1: 'CHAN1:DISP?', c1: 'CHAN1:COUP?', p1: 'CHAN1:PROB?', s1: 'CHAN1:SCAL?', o1: 'CHAN1:OFFS?',
  d2: 'CHAN2:DISP?', c2: 'CHAN2:COUP?', p2: 'CHAN2:PROB?', s2: 'CHAN2:SCAL?', o2: 'CHAN2:OFFS?',
};
// Qualified trigger settings (FW.qualTrig): never sent to older firmware, which answers -113. No TRIG:POL?:
// it is TRIG:EDGE:SLOP? (one field). LEV:LOW/HIGH answer in every type (measured 0.21.19).
export const QUAL_Q = {
  type: 'TRIG:MODE?', when: 'TRIG:WHEN?', tLow: 'TRIG:TIME:LOW?', tUpp: 'TRIG:TIME:UPP?', lvLow: 'TRIG:LEV:LOW?', lvHigh: 'TRIG:LEV:HIGH?',
};
type Settings = Record<keyof typeof SETTINGS_Q, string>;
type QualReply = Record<keyof typeof QUAL_Q, string>;
type StatusReply = Record<keyof typeof STATUS_Q, string>;
const qualTrig = () => fwHas(get().idn?.fw, 'qualTrig');

export const byKey = <K extends string>(q: Record<K, string>, vals: string[]) =>
  Object.fromEntries(Object.keys(q).map((k, i) => [k, vals[i]])) as Record<K, string>;

// ACQ:INT? answers 1, 0 or AUTO. The wiki says AUTO is ZT706S-only; the firmware offers it on both
// boards (backend.cpp interleave(), since ≤ 0.21.4; a ZT703S on 0.21.9 answers AUTO).
const interleaveOf = (r: string) => (r.toUpperCase() === 'AUTO' ? 'AUTO' : on(r) ? 'ON' : 'OFF');

// ACQ:INT:STAT? = "<active>,<blocker bits>".
function interleaveState(r: string): Status['interleave'] {
  const [active, blockers] = r.split(',').map(Number);
  return Number.isFinite(active) ? { active: active === 1, blockers: blockers || 0 } : null;
}

// ACQ:PROG? = "<active>,<sequence>,<words>,<status>"; active while a slow (gated) or Roll record
// fills. The sequence moves with each new record (Roll: one endless record), so `since` = when this
// record started, in host time. A record takes longer than its length (1 s/div: ~22 s, measured 0.21.9).
function captureOf(r: string, prev: Status['capture']): Status['capture'] {
  const [a, seq] = r.split(',').map(Number), active = a === 1;
  return { active, seq, since: active && prev.active && seq === prev.seq ? prev.since : now() };
}

const sweepOf = (r: string): Scope['sweep'] => (r.startsWith('SING') ? 'SING' : r.startsWith('NORM') ? 'NORM' : 'AUTO');

// One device pass per query: ~1 ms inside the held-frame window, ~42 ms outside it (0.21.19).
// `lease`: no frame is held (loop start, after Auto): WAV:SEQ? takes the newest record without releasing
// one and doesn't count as a repeated WAV:PRE? (waveform.cpp), so the reads after it run inside the
// window and the next frame read gets that record: 10 queries 383 → 46 ms (ZT703S, 0.21.19). With no
// newer record it waits up to 1 s (-230, cleared by the *CLS); the first frame waits for one anyway.
async function readScope(force = false, settings = true, lease = false) {
  const r = await readScopeReplies(settings, lease ? ['WAV:SEQ?'] : []);
  if (!r) return;
  const swe = r.status.swe.toUpperCase();
  if (r.settings) remote('scope', { ...settingsOf(r.settings, r.qual), sweep: sweepOf(swe) }, force);
  else if (swe !== 'NAN') remote('scope', { sweep: sweepOf(swe) }, force);
  applyStatus(r.status, swe);
}

// The status, settings and qualified-trigger replies by key, after the `head` queries. On the 0.22 level
// the meter's grouped ACQ:STAT? / ACQ:SETT? (0.22.9) answer the same fields in the same order, `|` between
// them, one device pass each instead of 35 (scpi/scope.cpp StatusFields / SettingFields). null: a grouped
// reply too short to trust; that read is dropped and the session goes back to single queries.
type ScopeReplies = { status: StatusReply; settings: Settings | null; qual: QualReply | null };
export async function readScopeReplies(settings: boolean, head: string[] = []): Promise<ScopeReplies | null> {
  if (groupedReads()) return readGrouped(settings, head);
  const qual = settings && qualTrig();
  const more = settings ? [...Object.values(SETTINGS_Q), ...(qual ? Object.values(QUAL_Q) : [])] : [];
  // *CLS: the counter queues -230 when there's no signal; don't let the queue fill.
  const vals = (await link.texts([...head, ...Object.values(STATUS_Q), ...more, '*CLS'])).slice(head.length);
  return splitReplies(vals, settings, qual);
}

const STATUS_N = Object.keys(STATUS_Q).length, SETTINGS_N = Object.keys(SETTINGS_Q).length, QUAL_N = Object.keys(QUAL_Q).length;

function splitReplies(vals: string[], settings: boolean, qual: boolean): ScopeReplies {
  const at = STATUS_N + SETTINGS_N;
  return {
    status: byKey(STATUS_Q, vals),
    settings: settings ? byKey(SETTINGS_Q, vals.slice(STATUS_N, at)) : null,
    qual: settings && qual ? byKey(QUAL_Q, vals.slice(at)) : null,
  };
}

// The connection (`link.opens`) whose grouped reply came back short: single queries until the next one.
let groupedOff = -1;
const groupedReads = () => fwHas(get().idn?.fw, 'v022') && link.opens !== groupedOff;

async function readGrouped(settings: boolean, head: string[]): Promise<ScopeReplies | null> {
  const [stat, sett] = (await link.texts([...head, 'ACQ:STAT?', ...(settings ? ['ACQ:SETT?'] : []), '*CLS'])).slice(head.length);
  const status = fields(stat, STATUS_N), rest = settings ? fields(sett, SETTINGS_N + QUAL_N) : [];
  if (status && rest) return splitReplies([...status, ...rest], settings, true); // ACQ:SETT? always carries the qualified fields
  // A whole NAN is a query that failed this once (busy, -230): drop the read. Too few fields: the format moved.
  if (stat !== 'NAN' && sett !== 'NAN') {
    groupedOff = link.opens;
    console.warn('[openosc] grouped scope reply too short; single queries for this connection', { stat, sett });
  }
  return null;
}

// The first `n` fields of a grouped reply; fields a later firmware appends are ignored. Commas stay inside
// a field (ACQ:INT:STAT?, ACQ:PROG?, MEAS:FCNT:QUAL?).
function fields(reply: string, n: number): string[] | null {
  const f = reply.split('|');
  return f.length >= n ? f.slice(0, n) : null;
}

function applyStatus(r: StatusReply, swe: string) {
  const st = get().scopeStatus;
  set({
    scopeStatus: {
      stat: r.stat, srate: num(r.srate),
      lastSweep: swe.startsWith('NORM') ? 'NORM' : swe.startsWith('AUTO') ? 'AUTO' : st.lastSweep,
      fcnt: [num(r.fc1), num(r.fc2)], qual: r.qual.split(',')[0],
      interleave: interleaveState(r.ist), capture: captureOf(r.prog, st.capture),
    },
  });
  if (r.rem === 'NAN' || on(r.rem) === get().remote) return;
  set({ remote: on(r.rem) });
  if (!on(r.rem)) due.settings = 0; // Remote ended on the device (MENU hold): its keys may have moved things
}

const TRIG_WHENS: TrigWhen[] = ['ANY', 'LESS', 'GRE', 'INS', 'OUTS'];
const oneOf = <T extends string>(r: string, all: readonly T[], cur: T) => all.find((x) => x === r.toUpperCase()) ?? cur;

function qualOf(r: QualReply, t: Scope['trig']): Partial<Scope['trig']> {
  return {
    type: oneOf(r.type, TRIG_READ_TYPES, t.type), when: oneOf(r.when, TRIG_WHENS, t.when),
    tLow: finite(r.tLow, t.tLow), tUpp: finite(r.tUpp, t.tUpp), lvLow: finite(r.lvLow, t.lvLow), lvHigh: finite(r.lvHigh, t.lvHigh),
  };
}

// q: the qualified trigger replies, null on firmware without them (the fields then keep their value).
function settingsOf(r: Settings, q: QualReply | null): Partial<Scope> {
  const cur = get().scope;
  const ch = (i: 0 | 1) => {
    const n = i + 1, probe = num(r[`p${n}` as 'p1']), vd = num(r[`s${n}` as 's1']), offs = num(r[`o${n}` as 'o1']);
    const c = cur.ch[i];
    return {
      on: on(r[`d${n}` as 'd1']),
      coup: r[`c${n}` as 'c1'] === 'AC' ? 'AC' as const : 'DC' as const,
      probe: Number.isFinite(probe) ? probe : c.probe,
      vdivMv: Number.isFinite(vd) && Number.isFinite(probe) ? nearest(VDIV_MV, (vd / probe) * 1000) : c.vdivMv,
      offsetDiv: Number.isFinite(offs) && vd > 0 ? +(offs / vd).toFixed(2) : c.offsetDiv,
    };
  };
  const tb = num(r.tb);
  return {
    ch: [ch(0), ch(1)],
    ...(Number.isFinite(tb) ? { tb: TIMEBASES.indexOf(nearest(TIMEBASES, tb)) } : {}),
    ...(Number.isFinite(num(r.hoff)) ? { hoff: num(r.hoff) } : {}),
    trig: {
      ...cur.trig,
      ...(q ? qualOf(q, cur.trig) : {}),
      src: r.src.endsWith('2') ? 2 : 1,
      slope: r.slope.startsWith('NEG') ? 'NEG' : 'POS',
      level: Number.isFinite(num(r.lev)) ? num(r.lev) : cur.trig.level,
      nrej: r.nrej === 'NAN' ? cur.trig.nrej : on(r.nrej),
      pos: Number.isFinite(num(r.pos)) ? num(r.pos) : cur.trig.pos,
    },
    ...(Number.isFinite(num(r.mdep)) ? { mdepth: num(r.mdep) } : {}),
    roll: on(r.roll),
    interleave: interleaveOf(r.int),
  };
}

// Status when due, settings with it when those are due too (see STATUS_MS).
async function readDue(force = false, lease = false) {
  const t = now();
  if (!force && t <= due.status && t <= due.settings) return;
  const settings = force || t > due.settings;
  await readScope(force, settings, lease);
  due.status = now() + STATUS_MS;
  if (settings) due.settings = now() + (get().remote ? LOCKED_SETTINGS_MS : SETTINGS_MS);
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
// (min,max byte pairs, points = buckets). For the whole record (WAV:POIN 0) points = samples,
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
  if (p.type !== 1) {
    // A plain loop: Float32Array.from(b, volt) takes 8 ms on a full 65 536-sample window, this 0.3 ms.
    const volts = new Float32Array(b.length);
    for (let i = 0; i < b.length; i++) volts[i] = volt(b[i]);
    return { ...head, volts };
  }
  const n = b.length >> 1, lo = new Float32Array(n), hi = new Float32Array(n), volts = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    lo[i] = volt(b[2 * i]);
    hi[i] = volt(b[2 * i + 1]);
    volts[i] = (lo[i] + hi[i]) / 2;
  }
  return { ...head, volts, lo, hi };
}

// WAV:FRAM? payload: "seq,count\n", one "CHANn,<preamble of the points sent>\n" per channel, then
// each channel's points in that order (SCPI_DESKTOP.md).
export function parseFrame(bin: Uint8Array): Frame[] {
  let at = 0;
  const line = () => {
    const i = bin.indexOf(0x0a, at);
    if (i < 0) throw new Error('WAV:FRAM? header cut short');
    const text = dec.decode(bin.subarray(at, i));
    at = i + 1;
    return text;
  };
  const [seq, count] = line().split(',').map(Number);
  const heads: { ch: 0 | 1; pre: Pre }[] = [];
  for (let k = 0; k < count; k++) {
    const text = line(), comma = text.indexOf(',');
    heads.push({ ch: text.startsWith('CHAN2') ? 1 : 0, pre: parsePre(text.slice(comma + 1)) });
  }
  return heads.map(({ ch, pre }) => {
    const n = pre.points * (pre.type === 1 ? 2 : 1), bytes = bin.subarray(at, at + n);
    if (bytes.length < n) throw new Error('WAV:FRAM? data cut short');
    at += n;
    return toFrame(ch, seq, pre, bytes);
  });
}

// The record is longer than the screen at fast timebases (the sample rate tops out, e.g. 128K
// points at 100 MSa/s = 1.3 ms vs 10 µs on screen at 1 µs/div): the 10-div window [first, end)
// around the trigger. Untriggered: assume the trigger at TRIG:POS of the record.
export function screenWindow(samples: number, interval: number, origin0: number, s: Pick<Scope, 'tb' | 'trig'>) {
  const pos = s.trig.pos / 100, S = Math.round((10 * TIMEBASES[s.tb]) / interval);
  if (S >= samples) return { first: 0, end: samples };
  const idx = Math.round(-origin0 / interval), trig = idx > 0 ? idx : pos * samples;
  const first = Math.round(Math.min(samples - S, Math.max(0, trig - pos * S)));
  return { first, end: first + S };
}

const strideOf = (n: number, pts: number) => (pts && n > pts ? Math.ceil(n / pts) : 1); // the firmware's rounding

// The points mode is a session setting: always state it (Bode and CSV need samples, not pairs).
const modeCmd = (peak: boolean) => (desktop() ? [`WAV:POIN:MODE ${peak ? 'PEAK' : 'STR'}`] : []);

// Reads the whole-record preamble (WAV:POIN 0), cuts the screen window with WAV:STAR/STOP and fetches
// at most `pts` points of it; `full` fetches the whole record (CSV). `peak` asks for min/max pairs
// when the window is decimated (firmware ≥ 0.21.9), so narrow pulses survive.
// One transaction: a command slipped in between (WAV:SOUR, CHAN:SCAL) would mislabel the frame.
export function fetchChannel(i: 0 | 1, pts: number, timeout: number, full = false, peak = false): Promise<Frame> {
  return link.tx(async (run) => {
    const [pre] = await wavRun([`WAV:SOUR CHAN${i + 1}`, 'WAV:POIN 0', 'WAV:PRE?'], timeout, run);
    const rec = parsePre(pre.text ?? '');
    lastRecord = { samples: rec.points, interval: rec.xinc, origin0: rec.xorig };
    const w = full ? { first: 0, end: rec.points } : screenWindow(rec.points, rec.xinc, rec.xorig, get().scope);
    const n = full ? 0 : pts, stride = strideOf(w.end - w.first, n), pk = peak && desktop() && stride > 1;
    const [data, seq] = await wavRun([`WAV:STAR ${w.first + 1}`, `WAV:STOP ${w.end}`, `WAV:POIN ${n}`, ...modeCmd(pk), 'WAV:DATA?', 'WAV:SEQ?'], timeout, run);
    if (!data.bin) throw new Error(`WAV:DATA? gave "${data.text}"`);
    const p = { ...rec, type: pk ? 1 : 0, xinc: rec.xinc * stride, xorig: rec.xorig + rec.xinc * w.first };
    return { ...toFrame(i, +(seq.text ?? 0), p, data.bin), win: { ...w, interval: rec.xinc } };
  });
}

// Record geometry for WAV:FRAM?, which describes only the points it sends. Taken from the whole-record
// preamble fetchChannel reads anyway, never from an extra WAV:PRE?: a second PRE? on a channel releases
// its record and waits only 1 s for a newer one, so slow records would never be shown (waveform.cpp).
// Then the trigger index follows each frame.
type Geo = { samples: number; interval: number; origin0: number; key: string };
let lastRecord: Omit<Geo, 'key'> | null = null;
function geoKey() {
  const { scope: s, scopeStatus: t } = get();
  return JSON.stringify([s.tb, s.mdepth, s.ch[0].on, s.ch[1].on, s.roll, s.interleave, s.trig.pos, t.srate]);
}

// How long a fresh record can take: its own duration, or the screen at the timebase now set (a
// change not yet applied leaves the old record's geometry, e.g. 10 ms/div → 1 s/div).
const recordMs = (geo: Geo) => 1000 * Math.max(geo.samples * geo.interval, 10 * TIMEBASES[get().scope.tb]);

// Both channels of one acquisition in one block (firmware ≥ 0.21.9). `view` (0.22.7): WAV:VIEW? sends `pts`
// min/max pairs in the same format but releases the record once staged, so the meter keeps capturing while
// the reply is sent; nothing read after it is of that record. It ignores WAV:POIN and WAV:POIN:MODE.
async function fetchFrame(geo: Geo, pts: number, peak: boolean, view = false): Promise<Frame[]> {
  const w = screenWindow(geo.samples, geo.interval, geo.origin0, get().scope);
  const pk = peak && strideOf(w.end - w.first, pts) > 1;
  const timeout = 1500 + recordMs(geo); // a fresh record: the firmware waits 1 s + its duration
  const read = view ? [`WAV:VIEW? ${pts}`] : [`WAV:POIN ${pts}`, ...modeCmd(pk), 'WAV:FRAM?'];
  const [r] = await wavRun([`WAV:STAR ${w.first + 1}`, `WAV:STOP ${w.end}`, ...read], timeout);
  if (!r.bin) throw new Error(`${read.at(-1)} gave "${r.text}"`);
  const frames = parseFrame(r.bin);
  if (frames.length) geo.origin0 = frames[0].xorig - geo.interval * w.first; // exact preamble: origin0 + interval·first
  return frames.map((f) => ({ ...f, win: { ...w, interval: geo.interval } }));
}

// DEC:RES? (scpi/decode.cpp): status, protocol, events, lost, dropped, overflows, clipped, processed,
// samples, then the record key, settings hash, Fs, revision. Anything else (-230: no result) is none.
export function parseDecRes(text: string): DecRes | null {
  const f = text.split(',');
  if (f.length !== 18) return null;
  return { status: f[0], protocol: f[1], events: +f[2], lost: +f[3], dropped: +f[4], revision: +f[17] };
}

// DEC:DATA? CSV: `# key=value` lines, a header row, one row per event. Columns by name: v3 (DMX512) adds
// more. Only data_ascii is quoted (RFC 4180 doubled quotes); its \xHH escapes are the meter's, kept.
const CELL = /("(?:[^"]|"")*"|[^,]*)(?:,|$)/g;
const cells = (line: string) => Array.from(line.matchAll(CELL), ([, c]) => (c.startsWith('"') ? c.slice(1, -1).replaceAll('""', '"') : c));
export function parseDecCsv(text: string): DecEvent[] {
  const events: DecEvent[] = [];
  let col: Map<string, number> | null = null;
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const c = cells(line);
    if (!col) { col = new Map(c.map((name, i) => [name, i])); continue; }
    const head = col, at = (name: string) => c[head.get(name) ?? -1] ?? '';
    events.push({ start: parseFloat(at('start_s')), kind: at('kind'), hex: at('data_hex'), ascii: at('data_ascii'), flags: at('flags') });
  }
  return events;
}

// WAV:MEAS? fields (SCPI_DESKTOP.md): freq, Vpp, RMS, period, mean, min, max, AC RMS, duty, rising
// edges, reserved, counter, amplitude, top, bottom, clipped 0|1, frequency source. NAN = unknown.
export function parseMeas(text: string): Meas | null {
  const f = text.split(',');
  if (f.length < 17) return null;
  const n = f.map(num);
  return {
    freq: n[0], vpp: n[1], rms: n[2], period: n[3], mean: n[4], min: n[5], max: n[6], acRms: n[7], duty: n[8],
    edges: n[9], amp: n[12], top: n[13], base: n[14], rise: NaN, clipped: f[15] === '1', src: f[16].trim(),
  };
}

// A stopped scope repeats its record: measured and counted once. Running, every pass counts (Roll is one
// growing record: its seq never moves). A setting change restarts the statistics without the record of
// that pass, which may predate the change; Run/Single/Stop don't restart them.
const statsOf = { key: '', seq: [NaN, NaN] };

export function resetMeasStats() {
  scopeData.stats = new Map();
  statsOf.seq = [NaN, NaN];
}

// The device's screen readouts over the window just fetched (WAV:STAR/STOP still set, the frame
// still leased), so the numbers match the device's own footer; older firmware: the browser's.
async function measureLive(got: Frame[]) {
  const s = get().scope, key = JSON.stringify({ ...s, sweep: '', xy: get().xy }); // X-Y reads samples, not PEAK pairs
  const held = get().scopeStatus.stat === 'STOP' && got.every((f) => f.seq === statsOf.seq[f.ch]);
  if (key === statsOf.key && held) return;
  const changed = key !== statsOf.key;
  if (changed) { statsOf.key = key; resetMeasStats(); }
  const stats = scopeData.stats; // Reset pressed while WAV:MEAS? is out: its replies are of the old run
  const replies = desktop() ? await wavRun(got.flatMap((f) => [`WAV:SOUR CHAN${f.ch + 1}`, 'WAV:MEAS? SCR']), 3000) : [];
  const meas = scopeData.meas.map((m, i) => (s.ch[i].on ? m : null)); // a channel whose frame failed keeps its last
  got.forEach((f, k) => {
    const host = measure(f), dev = parseMeas(replies[k]?.text ?? '');
    const m = dev ? { ...dev, rise: host.rise } : host;
    meas[f.ch] = m;
    if (changed || stats !== scopeData.stats) return; // seq stays NaN: the next pass measures again
    statsOf.seq[f.ch] = f.seq;
    addMeas(stats, f.ch, m);
  });
  scopeData.meas = meas;
}

type Live = {
  ready: boolean; lastSeq: number; seen: number; missed: number; winN: number; winT: number; viewN: number;
  geo: Geo | null; measDue: number; how: string; preview: boolean; fftCh: number; fftDue: number; decDue: number;
};

// Does this pass read anything from the record after the trace (readouts, status/settings, FFT window,
// decoder)? Then it must keep the record (WAV:FRAM?). The decoder needs only the cheap held-record reads.
function readsDue(st: Live, chans: (0 | 1)[]) {
  const t = now(), { fft, fftSrc, decode } = get();
  const fftCh = chans.includes(fftSrc) ? fftSrc : chans[0];
  return t > st.measDue || t > due.status || t > due.settings
    || (fft && (t >= st.fftDue || fftCh !== st.fftCh)) || (decode && t >= st.decDue);
}

export async function scopeLoop(id: number) {
  scopeData.frames = []; // don't show a previous session's trace as live
  scopeData.meas = [null, null];
  resetMeasStats();
  scopeData.fft = null;
  scopeData.version++;
  set({ decoder: null });
  forgetWav();
  const st: Live = { ready: false, lastSeq: NaN, seen: 0, missed: 0, winN: 0, winT: now(), viewN: 0, geo: null, measDue: 0, how: '', preview: false, fftCh: -1, fftDue: 0, decDue: 0 };
  try {
    while (alive(id)) {
      if (paused) { await sleep(50); continue; }
      try {
        await livePass(st);
      } catch {
        if (link.closed) break;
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
  const pct = st.seen ? Math.round((100 * st.seen) / (st.seen + st.missed)) : 100;
  const how = st.viewN ? `VIEW ${LIVE_PTS} pairs/ch · ${Math.round((100 * st.viewN) / st.winN)}% of frames` : st.how;
  set({ stats: `CDC · ${((st.winN * 1000) / (now() - st.winT)).toFixed(1)} fps · ${pct}% frames seen · ${how} · errors ${get().errors}` });
  st.winN = st.viewN = 0;
  st.winT = now();
}

async function livePass(st: Live) {
  // No WAV:MODE RAW / WAV:FORM BYTE: the firmware accepts only those, so they are no-ops (scpi/waveform.cpp).
  if (!st.ready) {
    await readDue(true, true);
    st.ready = true;
  }
  const s = get().scope;
  const chans = ([0, 1] as const).filter((i) => s.ch[i].on);
  st.preview = false;
  const got = chans.length && !paused ? await fetchLive(st, chans, readsDue(st, chans)) : [];
  const complete = got.length > 0 && got.length === chans.length;
  if (complete) { publish(got, st); if (st.preview) st.viewN++; } // to the screen before the reads below
  // A preview released its record: whatever fell due during it waits for the next pass, which keeps it.
  if (!st.preview) await readHeld(st, got, complete);
  if (!chans.length) await sleep(300);
  if (get().scopeStatus.stat === 'STOP') await sleep(250); // nothing new is coming
}

// Still inside the held-frame window: device measurements and settings reads are cheap here, and they
// describe the record just shown.
async function readHeld(st: Live, got: Frame[], complete: boolean) {
  if (got.length && now() > st.measDue) { await measureLive(got); st.measDue = now() + MEAS_MS; }
  await readDue();
  await readSpectrum(st, complete ? got : []);
  await readDecode(st, got);
}

// PEAK keeps glitches visible in the decimated trace (the FFT reads its own full-rate window). X-Y pairs
// samples of both channels, so it asks for samples (STR): a bucket's CH1 and CH2 minima are different instants.
// `keep`: this pass reads from the record afterwards (readsDue), so it never takes the preview (0.22 level).
async function fetchLive(st: Live, chans: (0 | 1)[], keep: boolean): Promise<Frame[]> {
  const xy = get().xy, pts = xy ? XY_PTS : LIVE_PTS, peak = !xy;
  const key = geoKey(), g = frameGeo(st.geo, key); // the settings this pass reads under, before any edit lands mid-pass
  if (g) {
    if (!keep && !xy && fwHas(get().idn?.fw, 'v022')) {
      st.preview = true;
      return fetchFrame(g, LIVE_PTS, true, true);
    }
    st.how = `FRAM ${pts} ${peak ? 'peak' : 'pts'}/ch`;
    return fetchFrame(g, pts, peak);
  }
  st.how = `${pts} ${desktop() && peak ? 'peak' : 'pts'}/ch`;
  const got: Frame[] = [];
  for (const i of chans) {
    if (paused) break;
    got.push(await fetchChannel(i, pts, 1500, false, peak));
  }
  st.geo = desktop() && lastRecord ? { ...lastRecord, key } : null;
  return got;
}

// The geometry for a one-acquisition read, if it holds. A record short of the configured depth isn't this
// plan's geometry: Roll right after a change grows from ~800 samples (measured 0.21.9), or it is a capture
// from before the change. Records over FRAME_MAX_MS are read per channel.
function frameGeo(g: Geo | null, key: string) {
  return desktop() && g?.key === key && g.samples === get().scope.mdepth && recordMs(g) <= FRAME_MAX_MS ? g : null;
}

function publish(got: Frame[], st: Live) {
  scopeData.frames = got;
  scopeData.version++;
  const seq = got[0].seq;
  if (seq !== st.lastSeq) {
    if (Number.isFinite(st.lastSeq) && seq > st.lastSeq) st.missed += seq - st.lastSeq - 1;
    st.seen++;
  }
  st.lastSeq = seq;
  st.winN++;
}

// The middle FFT_MAX samples of a window, or all of it.
function fftWindow(w: RecordWindow): RecordWindow {
  const first = w.first + (Math.max(0, w.end - w.first - FFT_MAX) >> 1);
  return { ...w, first, end: Math.min(w.end, first + FFT_MAX) };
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

// The meter decodes (DEC:* is read-only, set up on its Analyze → Decoder menu). Checked right after a frame
// read (held window: ~1 ms a query) at most every DEC_MS; the CSV only for a new revision. A failed
// download (-200 busy, -230 gone: NAN) keeps the table and the next check retries it.
async function readDecode(st: Live, got: Frame[]) {
  if (!get().decode || get().xy) { if (get().decoder) set({ decoder: null }); return; }
  if (paused || !got.length || now() < st.decDue) return;
  st.decDue = now() + DEC_MS;
  const [stat, text] = await link.texts(['DEC:STAT?', 'DEC:RES?', '*CLS']); // *CLS: RES? queues -230 with no result
  const res = parseDecRes(text), prev = get().decoder;
  const next: Decoder = { on: on(stat), res, table: await decodeTable(res, prev?.table ?? null) };
  if (get().decode && !sameDecoder(prev, next)) set({ decoder: next });
}

// The events of `res`: the table held when it is that revision, else downloaded (the held one on failure).
async function decodeTable(res: DecRes | null, held: DecTable | null): Promise<DecTable | null> {
  if (!res) return null;
  if (res.status !== 'done' || res.revision === held?.revision) return held;
  const [data] = await link.run(['DEC:DATA?'], DEC_DATA_MS);
  return data.bin ? { revision: res.revision, events: parseDecCsv(dec.decode(data.bin)) } : held;
}

const sameDecoder = (a: Decoder | null, b: Decoder) =>
  a?.on === b.on && a.table === b.table && JSON.stringify(a.res) === JSON.stringify(b.res);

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
  const { scope, scopeStatus } = get();
  // SING makes Single the sweep mode itself; RUN alone would just re-arm another single. State the
  // sweep every time: right after Single the store may not know yet (no frames while waiting).
  await ctl([`TRIG:SWE ${scope.sweep === 'SING' ? scopeStatus.lastSweep : scope.sweep}`, 'RUN']);
  readSoon();
}
export const scopeStop = async () => { await ctl(['STOP']); readSoon(); };
export const scopeSingle = async () => { await ctl(['SING']); readSoon(); };
export const scopeForce = async () => { await ctl(['TFORce']); readSoon(); };

// Auto Setup fails ("cannot apply acquisition") if frames are read meanwhile, and *OPC?
// reports success either way, so pause reads and compare settings ourselves.
export function scopeAuto(): Promise<string> {
  return withReadsPaused(async () => {
    const key = () => { const s = get().scope; return JSON.stringify([s.tb, s.ch[0].vdivMv, s.ch[1].vdivMv, s.trig.level]); };
    const before = key();
    const err = await ctl(['AUToscale', '*OPC?'], 60000);
    await readScope(true, true, true).catch(() => {});
    if (err) return 'Auto setup failed';
    return key() === before ? 'Auto found no new settings — check the device screen' : 'Auto setup applied';
  });
}

// The whole record of every enabled channel (CSV, host-side decoding), with live reads paused so
// both channels come from one capture; a newer record between the two reads is refused.
export function fetchRecord(): Promise<Frame[]> {
  return withReadsPaused(async () => {
    const s = get().scope;
    const got: Frame[] = [];
    for (const i of [0, 1] as const) if (s.ch[i].on) got.push(await fetchChannel(i, 0, 30000, true));
    if (got.length > 1 && got[0].seq !== got[1].seq) throw new Error('channels came from different frames');
    return got;
  });
}

export async function exportScopeCsv() {
  try {
    const got = await fetchRecord();
    if (!got.length) return;
    const n = Math.min(...got.map((f) => f.volts.length)), f0 = got[0];
    const head = ['time_s', ...got.map((f) => `CH${f.ch + 1}_V`)].join(',');
    const lines = new Array<string>(n);
    for (let i = 0; i < n; i++) lines[i] = [(f0.xorig + i * f0.xinc).toExponential(6), ...got.map((f) => f.volts[i].toPrecision(5))].join(',');
    download(`scope-${Date.now()}.csv`, new Blob([`${head}\n${lines.join('\n')}\n`], { type: 'text/csv' }));
  } catch (e) {
    fail(`CSV export failed: ${errText(e)}`);
  }
}
