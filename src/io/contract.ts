// The adapter for a device described by COMMANDS.md (any maker but OpenOSC). It keeps no record: every WAV:FRAM?
// stands alone, placed by its own header (samples, interval, record), both inputs in one reply.
import type { Frame, RecordWindow } from '../frame';
import { t } from '../i18n';
import { sleep, type Run } from '../link';
import type { Adapter } from './adapter';
import { untilRecord, bodePts, sweeping } from './bode';
import { get, link, now, on, set, slowLink } from './core';
import { scopeData } from './scopeData';
import { heldZoom, screenWindow } from './scopeZoom';
import { isRolling } from '../device';
import { bucketMode, FFT_MS, fftWindow, geoKey, howOf, modeCmd, parseFrame, strideOf, wavRun, type Live, type PointMode } from './scope';

const WHOLE_STOP = 16777216;
// A reply starts within 1 s; the timeout counts from the last byte received.
const FRAMED_MS = 2500, NOTHING_NEW_MS = 20;
const WIRELESS_SETTINGS_MS = 2000, SETTINGS_MS = 500;
type Head = ReturnType<typeof frameHead>;
const dec = new TextDecoder();

// The first line of a WAV:FRAM? block: `sequence,inputs,samples,interval,record`.
function frameHead(bin: Uint8Array) {
  const i = bin.indexOf(0x0a), [seq, , samples, interval, record] = dec.decode(bin.subarray(0, i < 0 ? 0 : i)).split(',').map(Number);
  return { seq, samples, interval, record, trig: NaN };
}

// The last reply's header and the last capture taken whole, for the live loop `st` they were read in.
const live = { st: null as Live | null, head: null as Head | null, doneSeq: NaN };
function headOf(st: Live) {
  if (live.st !== st) Object.assign(live, { st, head: null, doneSeq: NaN });
  return live;
}

// The first read under new settings takes the whole capture in `pts` points; each later one the screen's window
// of the capture the last reply described. NAN: nothing new yet, no error.
async function liveFrames(st: Live, pts: number, mode: PointMode): Promise<Frame[]> {
  const ask = askOf(st, pts, mode);
  st.how = `FRAM ${ask.pts || 'all'} ${howOf(ask.mode)}/ch`;
  const [r] = await wavRun([`WAV:STAR ${ask.first + 1}`, `WAV:STOP ${ask.stop}`, `WAV:POIN ${ask.pts}`, ...modeCmd(ask.mode), 'WAV:FRAM?'], FRAMED_MS);
  if (!r.bin) { await sleep(NOTHING_NEW_MS); return []; }
  const head = frameHead(r.bin), frames = parseFrame(r.bin, link.swapped);
  if (!(head.samples > 0 && head.interval > 0 && head.record >= head.samples)) throw new Error(t('WAV:FRAM? header lacks samples, interval and record (COMMANDS.md)'));
  if (!frames.length) return [];
  head.trig = Math.round(ask.first - frames[0].xorig / head.interval); // 0: no trigger (COMMANDS.md xorigin)
  const win = place(st, head, ask);
  const got = frames.map((f) => ({ ...f, win }));
  if (!ask.fft) return got;
  spectrum(st, got, ask.fft);
  return []; // a cut of the window in other points: the trace keeps the last frames, history isn't given it
}

// The screen's window of the last capture, or the whole capture while its geometry is not known.
// With FFT on, every FFT_MS the window is the spectrum's in every sample, for the spectrum only.
function askOf(st: Live, pts: number, mode: PointMode) {
  const g = st.geo?.key === geoKey() ? st.geo : null, head = headOf(st).head;
  if (!g || !head) return { first: 0, stop: WHOLE_STOP, end: Infinity, mode, pts, fft: 0 };
  const w = screenOf(head);
  if (get().fft && !get().xy && now() >= st.fftDue) {
    const f = fftWindow({ ...w, interval: head.interval });
    return { first: f.first, stop: f.end, end: f.end, mode: 'STR' as const, pts: 0, fft: w.end - w.first };
  }
  return { first: w.first, stop: w.end, end: w.end, mode: bucketMode(mode, strideOf(w.end - w.first, pts)), pts, fft: 0 };
}

// The spectrum from a reply in every sample; `screen` the screen window's samples.
function spectrum(st: Live, got: Frame[], screen: number) {
  st.fftDue = now() + FFT_MS;
  const f = got.find((x) => x.ch === get().fftSrc) ?? got[0];
  if (!f?.scale) return;
  const { yinc, zero, yref } = f.scale, code = (v: number) => Math.round(v / yinc + yref + zero);
  scopeData.fft = { ...f, screen, clipped: f.volts.some((v) => code(v) <= 0 || code(v) >= 255) };
}

// The reply's capture becomes the geometry the next window is cut from; without ACQ:SRAT? its rate is shown.
function place(st: Live, head: Head, ask: { first: number; end: number }): RecordWindow {
  const status = get().scopeStatus, srate = 1 / head.interval;
  if (status.srate !== srate) set({ scopeStatus: { ...status, srate } }); // before the key, which holds it
  st.geo = { samples: head.samples, interval: head.interval, origin0: 0, key: geoKey() };
  headOf(st).head = head;
  const screen = screenOf(head);
  return { first: ask.first, end: Math.min(ask.end, head.samples), start: screen.start, len: screen.len, interval: head.interval };
}

// Where the screen sits in a capture (COMMANDS.md, How the panel reads captures): in Roll the newest samples; with a
// trigger, at TRIG:POS (HPOS, else the middle) around the trigger from xorigin plus TIM:OFFS (HOFF), wherever the
// firmware keeps it, even before the first sample; without one, at TRIG:POS of the record.
function screenOf(head: Head) {
  const s = get().scope, pos = link.allow?.('TRIG:POS 50') ? s.trig.pos : 50, len = (10 * s.tb) / head.interval;
  const hoff = link.allow?.('TIM:OFFS 0') ? s.hoff / head.interval : 0, triggered = Number.isFinite(head.trig) && head.trig !== 0;
  const at = isRolling(s, get().caps.scope.rollTb) ? head.samples - len * (1 - pos / 100)
    : triggered ? head.trig + hoff : Math.floor(((head.record - 1) * pos) / 100);
  return screenWindow(head.samples, head.interval, -Math.max(1, at) * head.interval, { tb: s.tb, trig: { pos } }, heldZoom(get()));
}

// A capture whose reply has all its samples, once (a part of one still being taken comes again, longer, under the
// same sequence).
function fresh(seq: number, st: Live) {
  const l = headOf(st);
  if (!l.head || l.head.samples < l.head.record || seq === l.doneSeq) return false;
  l.doneSeq = seq;
  return true;
}

// The whole capture in `pts` points a channel (0: every sample), every input on in one reply. Null: NAN.
async function whole(pts: number, timeout: number, run?: Run) {
  const [r] = await wavRun(['WAV:STAR 1', `WAV:STOP ${WHOLE_STOP}`, `WAV:POIN ${pts}`, ...modeCmd('STR'), 'WAV:FRAM?'], timeout, run);
  if (!r.bin) return null;
  const head = frameHead(r.bin), frames = parseFrame(r.bin, link.swapped);
  const win = { first: 0, end: head.samples, start: 0, len: head.samples, interval: head.interval };
  return { head, frames: frames.map((f) => ({ ...f, win })) };
}

// Bode: both inputs of one complete capture, two sequences past the first reply (the next one can still have
// started under the previous setting).
async function freshPair(until: number): Promise<Frame[] | null> {
  let s0: number | null = null;
  while (performance.now() < until && sweeping()) {
    const got = await untilRecord(until, (ms) => whole(bodePts(), ms));
    if (!got) { await sleep(NOTHING_NEW_MS); continue; }
    s0 ??= got.head.seq;
    if (got.head.seq >= s0 + 2 && got.head.samples === got.head.record && got.frames.length === 2) return got.frames;
  }
  return null;
}

export const contractAdapter: Adapter = {
  liveFrames,
  fresh,
  settingsMs: () => (slowLink() ? WIRELESS_SETTINGS_MS : SETTINGS_MS),
  wholeCapture: async (chans, run) => (await whole(0, 30000, run))?.frames.filter((f) => chans.includes(f.ch)) ?? [], // stopped: the last capture again
  freshPair,
  sweepDepth: (depths) => (depths.length ? [`ACQ:MDEP ${depths[0]}`] : []), // ACQ:MDEP: samples a record, one of the DEPTH list
  restoreDepth: (mdep, depths) => (depths.includes(mdep) ? mdep : null),
  scopeWord: 'SCOP',
  // It may stop drawing under Remote: off for the picture, then on again (COMMANDS.md, Remote mode).
  shotLines: (remote) => (remote ? ['SYST:REM OFF', 'DISP:DATA?', 'SYST:REM ON'] : ['DISP:DATA?']),
  closeLines: (remote) => (remote ? ['SYST:REM OFF'] : []), // closing the port need not end Remote
  // A setting it doesn't have answers NAN: kept as it is.
  dmmFlags: (r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== 'NAN').map(([k, v]) => [k, on(v)])),
};
