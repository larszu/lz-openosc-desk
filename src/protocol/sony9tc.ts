// Sony 9-pin timecode continuity: does the time a deck reports move the way its transport says it
// should? A jump, a frozen value in PLAY or a time that runs while stopped points at a bad tape, a
// timecode reader fault or a deck that answers from a stale buffer. Pure: reads the packets of
// parseSony9 and their times; one line (the deck's) is enough.
import { addMark, withMarks, type Mark } from './frame';
import { PASTE_LINE } from './hex';
import { isTimeReply, sonyTimeOf, type SonyTime } from './sony9';
import type { Packet } from './types';

export type TcFps = 24 | 25 | 30;
// What the frame-rate selector offers; '29.97 DF' counts 30 frames a second with drop frames.
export type TcRate = '24' | '25' | '30' | '29.97 DF';
export const TC_RATES: { id: TcRate; fps: TcFps; df: boolean }[] = [
  { id: '24', fps: 24, df: false }, { id: '25', fps: 25, df: false },
  { id: '29.97 DF', fps: 30, df: true }, { id: '30', fps: 30, df: false },
];

export type TcSummary = { replies: number; jumps: number; frozen: number; moving: number; backwards: number; invalid: number; dfBad: number };
// untimed: pasted hex, whose times are part numbers; only the per-reply checks ran.
export type TcTrack = { packets: Packet[]; summary: TcSummary | null; guess?: TcRate; untimed?: boolean };

// Deviation from the expected advance that still counts as continuous: the deck latches its time
// once a frame and the reply goes out some ms later, so one poll can read a frame early or late.
const TOL_FRAMES = 2;
// Rates the guess is allowed to name: off by more than this from every candidate, it says nothing.
const GUESS_TOL = 0.05;
const GUESS_MIN = 3;

// What the transport does, as far as the continuity check cares: 'play' runs forward at 1x,
// 'still' holds the time, 'other' (shuttle, jog, var, wind, reverse) runs at a speed the status does
// not give.
type Transport = 'play' | 'still' | 'other';

const bit = (v: number | undefined, b: number) => v !== undefined && !!(v >> b & 1);

// From 7x 20 Status Data: byte 1 bit 0 PLAY, bit 5 STOP, bit 2 F.FWD, bit 3 REW; byte 2 bit 1 STILL,
// bit 5 SHUTTLE, bit 4 JOG, bit 3 VAR, bit 2 DIRECTION REV (STATUS_BITS in sony9.ts). null when the
// reply does not carry byte 1.
function transportOf(data: number[], start: number): Transport | null {
  const b1 = data[1 - start], b2 = data[2 - start];
  if (start > 1 || b1 === undefined) return null;
  if (bit(b1, 5) || bit(b2, 1)) return 'still';
  const moving = bit(b1, 2) || bit(b1, 3) || bit(b2, 5) || bit(b2, 4) || bit(b2, 3) || bit(b2, 2);
  return bit(b1, 0) && !moving ? 'play' : 'other';
}

// The clock digits of a time, all frameCount and advance read; LTC from the scope fits as well.
export type Hmsf = Pick<SonyTime, 'h' | 'm' | 's' | 'f'>;

// Frames since midnight. Drop frame leaves out frames 00 and 01 of every minute but each tenth.
function frameCount(t: Hmsf, fps: TcFps, df: boolean): number {
  const n = ((t.h * 60 + t.m) * 60 + t.s) * fps + t.f;
  if (!df) return n;
  const min = t.h * 60 + t.m;
  return n - 2 * (min - Math.floor(min / 10));
}
// 24 hours: 1440 minutes, 1296 of them two frames short in drop frame.
const dayFrames = (fps: TcFps, df: boolean) => 86400 * fps - (df ? 2 * (1440 - 144) : 0);
export const realRate = (fps: TcFps, df: boolean) => (df ? 30000 / 1001 : fps);

// The step from a to b in frames, across midnight the short way.
export function advance(a: Hmsf, b: Hmsf, fps: TcFps, df: boolean): number {
  const day = dayFrames(fps, df);
  let d = frameCount(b, fps, df) - frameCount(a, fps, df);
  if (d > day / 2) d -= day;
  if (d < -day / 2) d += day;
  return d;
}

export const invalidAt = (t: SonyTime, fps: TcFps) => t.badBcd || t.f >= fps || t.s >= 60 || t.m >= 60 || t.h >= 24;
// A drop-frame time that names a frame drop frame leaves out.
const dfSkipped = (t: SonyTime) => t.df && t.s === 0 && t.f < 2 && t.m % 10 !== 0;

const two = (n: number) => String(n).padStart(2, '0');
export const tcText = (t: SonyTime) => `${two(t.h)}:${two(t.m)}:${two(t.s)}${t.df ? ';' : ':'}${two(t.f)}`;
const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

// One time reply with what the transport did when it came.
type Reading = { p: Packet; t: SonyTime; transport: Transport | null };

// Time replies in time order, each with the transport the last Status Data reported before it.
// The sense start follows parseSony9: a 61 20 sets it for the next 7x 20 only, else byte 0.
function readings(packets: Packet[]): Reading[] {
  const out: Reading[] = [];
  let transport: Transport | null = null, senseStart: number | null = null;
  for (const p of [...packets].sort((a, b) => a.t - b.t)) {
    if (p.proto !== 'sony9' || p.check !== 'ok') continue;
    const group = p.bytes[0] >> 4, cmd2 = p.bytes[1], data = p.bytes.slice(2, -1);
    if (group === 6 && cmd2 === 0x20 && data.length) senseStart = data[0] >> 4;
    else if (group === 7 && cmd2 === 0x20) {
      transport = transportOf(data, senseStart ?? 0) ?? transport;
      senseStart = null;
    } else if (isTimeReply(p)) out.push({ p, t: sonyTimeOf(data), transport });
  }
  return out;
}

// The rate the PLAY stretches fit best: for each candidate the median of frames per second between
// two PLAY replies against the rate itself. A candidate the frame numbers rule out is skipped.
function guessRate(rs: Reading[]): TcRate | undefined {
  const pairs = byCommand(rs).flatMap((l) => l.slice(1).map((b, i) => [l[i], b] as const))
    .filter(([a, b]) => a.transport === 'play' && b.transport === 'play' && b.p.t > a.p.t);
  if (pairs.length < GUESS_MIN) return undefined;
  const dfSeen = rs.some((r) => r.t.df);
  let best: { id: TcRate; err: number } | undefined;
  for (const c of TC_RATES) {
    if (c.df !== dfSeen || rs.some((r) => invalidAt(r.t, c.fps))) continue;
    const rates = pairs.map(([a, b]) => advance(a.t, b.t, c.fps, c.df) / (b.p.t - a.p.t)).sort((x, y) => x - y);
    const err = Math.abs(rates[rates.length >> 1] - realRate(c.fps, c.df)) / realRate(c.fps, c.df);
    if (err <= GUESS_TOL && (!best || err < best.err)) best = { id: c.id, err };
  }
  return best?.id;
}

// LTC, VITC and Timer-1 are separate clocks: each is compared only with its own previous reply.
function byCommand(rs: Reading[]): Reading[][] {
  const m = new Map<number, Reading[]>();
  for (const r of rs) m.set(r.p.bytes[1], [...(m.get(r.p.bytes[1]) ?? []), r]);
  return [...m.values()];
}

// How the frames are counted: the selected base rate, drop frame or not.
type Counting = { fps: TcFps; df: boolean };
type Flag = { key: 'jumps' | 'frozen' | 'moving' | 'backwards'; detail: string; info: string };

// What is wrong with the step from reply a to reply b, if anything. heldSince: the first reply
// that showed b's value. Motion is judged only when both replies saw the same known transport.
function stepFlag(a: Reading, b: Reading, heldSince: Reading, c: Counting): Flag | null {
  const rate = realRate(c.fps, c.df), dt = b.p.t - a.p.t;
  const got = advance(a.t, b.t, c.fps, c.df), want = dt * rate;
  const span = `${tcText(a.t)} → ${tcText(b.t)} in ${(dt * 1000).toFixed(1)} ms`;
  if (a.transport === 'still' && b.transport === 'still') {
    return got === 0 ? null : { key: 'moving', detail: 'TC moving in stop', info: `${span}, but the deck reports STOP/STILL` };
  }
  if (a.transport !== 'play' || b.transport !== 'play') return null;
  if (got < 0) return { key: 'backwards', detail: `TC backwards ${got} fr`, info: `${span} in PLAY forward` };
  if (got === 0) {
    const heldS = b.p.t - heldSince.p.t, held = heldS * rate;
    // Half a frame over the tolerance: a hold of exactly two frames is a poll at each end of one.
    if (held < TOL_FRAMES + 0.5) return null;
    return { key: 'frozen', detail: 'TC frozen', info: `${tcText(b.t)} held ${(heldS * 1000).toFixed(1)} ms in PLAY, ${held.toFixed(1)} frames expected` };
  }
  if (Math.abs(got - want) <= TOL_FRAMES) return null;
  return { key: 'jumps', detail: `TC jump ${signed(Math.round(got - want))} fr`, info: `${span} in PLAY: ${got} frames, ${want.toFixed(1)} expected at ${rateName(c)}` };
}

const rateName = (c: Counting) => (c.df ? '29.97 DF' : `${c.fps} fps`);

export function timecodeTrack(packets: Packet[], fps: TcFps, dropFrame: boolean): TcTrack {
  const rs = readings(packets);
  if (!rs.length) return { packets, summary: null };
  const c: Counting = { fps, df: dropFrame && fps === 30 };
  const marks = new Map<Packet, Mark>();
  const s: TcSummary = { replies: rs.length, jumps: 0, frozen: 0, moving: 0, backwards: 0, invalid: 0, dfBad: 0 };
  const bad = (r: Reading) => invalidAt(r.t, fps);

  for (const r of rs) {
    if (bad(r)) {
      s.invalid++;
      addMark(marks, r.p, 'TC invalid', `${tcText(r.t)} is no valid ${rateName(c)} time${r.t.badBcd ? ' (a BCD digit over 9)' : ''}`);
    }
    if (dfSkipped(r.t)) {
      s.dfBad++;
      addMark(marks, r.p, 'TC DF violation', `drop frame leaves out frame ${two(r.t.f)} at minute ${r.t.m}`);
    }
  }

  // Pasted hex has no byte times (one second per part), so any step would read as a jump or a hold.
  const untimed = rs.some((r) => r.p.line === PASTE_LINE);
  if (untimed) return { packets: withMarks(packets, marks), summary: s, untimed };

  for (const line of byCommand(rs)) {
    // The first reply that showed the current value: a deck polled faster than its frame rate
    // repeats a value now and then, so frozen is judged over the whole hold, not one step. Every
    // reply of a frozen hold is marked, but the hold counts once: a deck polled every 10 ms would
    // otherwise report a hundred freezes for one frozen second.
    let heldSince = line[0], holdCounted = false;
    line.slice(1).forEach((b, i) => {
      const a = line[i];
      // An invalid time has no frame count to compare; the next valid one starts afresh.
      if (bad(a) || bad(b)) { heldSince = b; holdCounted = false; return; }
      if (advance(a.t, b.t, fps, c.df) !== 0 || a.transport !== b.transport) { heldSince = b; holdCounted = false; }
      const f = stepFlag(a, b, heldSince, c);
      if (!f) return;
      if (f.key !== 'frozen' || !holdCounted) s[f.key]++;
      if (f.key === 'frozen') holdCounted = true;
      addMark(marks, b.p, f.detail, f.info);
    });
  }

  const guess = guessRate(rs);
  return { packets: withMarks(packets, marks), summary: s, ...(guess ? { guess } : {}) };
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// The one line under the packet table: replies, jumps and frozen always, the rest when they occur.
export function tcLine(track: TcTrack): string {
  const s = track.summary;
  if (!s) return '';
  const extra: [number, string][] = [
    [s.moving, 'moving in stop'], [s.backwards, 'backwards'], [s.invalid, 'invalid'], [s.dfBad, 'DF violations'],
  ];
  return [count(s.replies, 'time reply', 'time replies'), count(s.jumps, 'jump'), `${s.frozen} frozen`,
    ...extra.filter(([n]) => n > 0).map(([n, what]) => `${n} ${what}`)].join(', ');
}

// Any reply the check flagged.
export const tcBad = (s: TcSummary | null) => !!s && s.jumps + s.frozen + s.moving + s.backwards + s.invalid + s.dfBad > 0;
