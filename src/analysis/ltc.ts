// SMPTE 12M linear timecode (LTC) from an audio-level signal on a full scope record. Pure.
//
// Biphase mark: every bit cell starts with a transition, a 1 has a second one in the middle. So the
// line carries two interval lengths, a whole cell (0) and half a cell (half of a 1), and polarity
// does not matter. One frame is 80 cells, sent bit 0 first; each BCD digit is LSB first:
//   0–3 frame units, 8–9 frame tens, 10 drop frame, 11 colour frame,
//   16–19 seconds units, 24–26 seconds tens, 32–35 minutes units, 40–42 minutes tens,
//   48–51 hours units, 56–57 hours tens,
//   user bits in eight groups of 4: 4–7, 12–15, 20–23, 28–31, 36–39, 44–47, 52–55, 60–63,
//   27, 43, 58, 59 flags: at 30/24 fps 27 is the polarity correction (it makes every frame start on
//   the same level) and 43/59 the binary group flags; at 25 fps 59 is the polarity correction and
//   27/43 the group flags. 58 is reserved/clock flag. None of them is needed to read the time.
//   64–79 sync word 0011 1111 1111 1101 (as sent), which no valid data can contain.
// A tape played backwards sends the frame from bit 79 down: the sync word then reads reversed,
// ahead of the data instead of after it, which is how the direction is told.
import { autoLevels, levels } from '../decode/uart';
import type { Frame } from '../dsp';

export type LtcFrame = {
  t: number; // record time of the frame's bit 0 cell, seconds
  tc: string; // HH:MM:SS:FF, ';' before FF when drop frame
  drop: boolean; color: boolean;
  userBits: string; // 8 hex digits, group 1 (bits 4–7) first
  ok: boolean; // every digit in range for the rate and no broken cell inside the frame
  cont: boolean; // one frame on from the previous one (the first one always)
};
export type LtcNote = 'no-signal' | 'slow' | 'no-biphase' | 'no-sync';
export type Ltc = {
  frames: LtcFrame[]; note: LtcNote | null;
  samplesPerCell: number | null; bitRate: number | null;
  fps: number | null; fpsLabel: string | null; direction: 'forward' | 'reverse' | null;
};

// What each note means to the person at the scope, for the LTC readout and the 9-pin comparison.
export const LTC_NOTE: Record<LtcNote, string> = {
  'no-signal': 'No signal: too few transitions in the record, or a swing of only a few ADC steps (lower volts/div).',
  slow: 'Too few samples per bit cell (need about 10): use a faster timebase.',
  'no-biphase': 'No biphase-mark pattern: is this LTC? Check the channel and its level.',
  'no-sync': 'No sync word found: the record must cover at least one whole frame (40 ms at 25 fps).',
};

const SYNC = [0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1];
const SYNC_REV = [...SYNC].reverse();
// Under this a half cell is 4 samples or fewer; one sample of jitter then reads as the other length.
const MIN_CELL = 8;
const MIN_EDGES = 160; // one frame's worth: 80 cells, at least one transition each
// A swing of a few ADC steps is the scope's own noise: its crossings come every few samples and
// would read as LTC at too slow a timebase. Without the scale (synthetic data) nothing is gated.
const MIN_CODES = 8;
const flat = (f: Frame, hysteresis: number) => !!f.scale && 10 * hysteresis < MIN_CODES * Math.abs(f.scale.yinc);

type Cells = { bits: number[]; at: number[]; broken: boolean[] };

function edgesOf(lv: Uint8Array): number[] {
  const e: number[] = [];
  for (let i = 1; i < lv.length; i++) if (lv[i] !== lv[i - 1]) e.push(i);
  return e;
}

// Cell length from the interval histogram: two clusters (half and whole cell) by 2-means, started at
// the 10th and 90th percentile. `biphase`: the long one is about twice the short one.
function cellLength(edges: number[]): { cell: number; biphase: boolean } | null {
  const d = Float64Array.from(edges.slice(1), (x, i) => x - edges[i]).sort();
  let lo = d[Math.floor(d.length * 0.1)], hi = d[Math.floor(d.length * 0.9)];
  for (let it = 0; it < 10; it++) {
    let sl = 0, nl = 0, sh = 0, nh = 0;
    for (const x of d) if (Math.abs(x - lo) <= Math.abs(x - hi)) { sl += x; nl++; } else { sh += x; nh++; }
    if (!nl || !nh) return null;
    lo = sl / nl; hi = sh / nh;
  }
  const r = hi / lo;
  return { cell: (hi + 2 * lo) / 2, biphase: r > 1.6 && r < 2.4 };
}

// Intervals to bits: a whole cell is 0, two half cells are 1. A lone half cell or a gap (signal lost)
// breaks the bit that follows; a phase that started mid-cell realigns at the next 0.
function cellsOf(e: number[], cell: number): Cells {
  const out: Cells = { bits: [], at: [], broken: [] }, half = 0.75 * cell, gap = 1.5 * cell;
  let broke = false;
  const push = (b: number, at: number) => { out.bits.push(b); out.at.push(at); out.broken.push(broke); broke = false; };
  for (let i = 0; i + 1 < e.length;) {
    const d = e[i + 1] - e[i], d2 = i + 2 < e.length ? e[i + 2] - e[i + 1] : Infinity;
    if (d > gap) { broke = true; i++; } else if (d >= half) { push(0, e[i]); i++; } else if (d2 < half) { push(1, e[i]); i += 2; } else { broke = true; i++; }
  }
  return out;
}

const matches = (bits: number[], j: number, word: number[]) => word.every((b, k) => bits[j + k] === b);
const field = (d: number[], from: number, n: number) => d.slice(from, from + n).reduce((a, b, k) => a | (b << k), 0);
const two = (x: number) => String(x).padStart(2, '0');

type Tc = { h: number; m: number; s: number; f: number };
type Raw = { at: number; tc: Tc; drop: boolean; color: boolean; userBits: string; ok: boolean };

function parseFrame(d: number[], at: number, intact: boolean): Raw {
  const u = [field(d, 0, 4), field(d, 16, 4), field(d, 32, 4), field(d, 48, 4)];
  const tc = { f: u[0] + 10 * field(d, 8, 2), s: u[1] + 10 * field(d, 24, 3), m: u[2] + 10 * field(d, 40, 3), h: u[3] + 10 * field(d, 56, 2) };
  const inRange = u.every((x) => x <= 9) && tc.f <= 29 && tc.s <= 59 && tc.m <= 59 && tc.h <= 23;
  const userBits = [4, 12, 20, 28, 36, 44, 52, 60].map((g) => field(d, g, 4).toString(16).toUpperCase()).join('');
  return { at, tc, drop: d[10] === 1, color: d[11] === 1, userBits, ok: intact && inRange };
}

// Every frame whose sync word is in the bit stream, either direction, in record order.
function framesOf(c: Cells): { fwd: Raw[]; rev: Raw[] } {
  const fwd: Raw[] = [], rev: Raw[] = [], n = c.bits.length;
  const intact = (a: number, b: number) => !c.broken.slice(a, b).some(Boolean);
  for (let j = 0; j + 16 <= n; j++) {
    if (j >= 64 && matches(c.bits, j, SYNC)) fwd.push(parseFrame(c.bits.slice(j - 64, j), c.at[j - 64], intact(j - 63, j + 16)));
    else if (j + 80 <= n && matches(c.bits, j, SYNC_REV)) {
      const d = c.bits.slice(j + 16, j + 80).reverse();
      rev.push(parseFrame(d, c.at[j + 79], intact(j + 1, j + 80)));
    }
  }
  return { fwd, rev };
}

// The frame after `t` at `base` frames per second; drop frame skips 0 and 1 at each minute but
// every tenth (29.97 DF stays within 2 frames a day of real time that way).
function nextTc(t: Tc, base: number, drop: boolean): Tc {
  let { h, m, s, f } = t;
  if (++f >= base) { f = 0; if (++s >= 60) { s = 0; if (++m >= 60) { m = 0; h = (h + 1) % 24; } } }
  if (drop && s === 0 && f < 2 && m % 10 !== 0) f = 2;
  return { h, m, s, f };
}
// A frame number the rate can carry: under `base`, and in drop frame never one of the skipped 0 and 1.
// parseFrame can only check f ≤ 29, as the rate is known once all frames are read.
const fitsRate = (t: Tc, base: number, drop: boolean) => t.f < base && !(drop && t.s === 0 && t.f < 2 && t.m % 10 !== 0);
const sameTc = (a: Tc, b: Tc) => a.h === b.h && a.m === b.m && a.s === b.s && a.f === b.f;

// Nominal rates and their bit rates (80 bits a frame): 24 → 1920, 25 → 2000, 30 → 2400 bit/s; the
// NTSC-locked 23.976 and 29.97 run 0.1 % slower, which a few frames resolve.
function classify(bitRate: number, drop: boolean): { base: number; fps: number; label: string } {
  const fr = bitRate / 80, base = [24, 25, 30].reduce((a, b) => (Math.abs(b - fr) < Math.abs(a - fr) ? b : a));
  if (base === 25) return { base, fps: 25, label: '25' };
  const slow = (base * 1000) / 1001, isSlow = drop || Math.abs(fr - slow) < Math.abs(fr - base);
  const fps = isSlow ? slow : base, num = isSlow ? fps.toFixed(base === 30 ? 2 : 3) : String(base);
  return { base, fps, label: drop ? `${num} DF` : num };
}

// Bit rate from the first and last frame (many cells, exact to a sample), else from the histogram.
function rateOf(raw: Raw[], cell: number, dt: number): number {
  if (raw.length < 2) return 1 / (cell * dt);
  const span = Math.abs(raw.at(-1)!.at - raw[0].at), frames = Math.round(span / (80 * cell));
  return frames ? (80 * frames) / (span * dt) : 1 / (cell * dt);
}

const empty = (note: LtcNote, samplesPerCell: number | null = null): Ltc =>
  ({ frames: [], note, samplesPerCell, bitRate: null, fps: null, fpsLabel: null, direction: null });

export function decodeLtc(f: Frame): Ltc {
  const { threshold, hysteresis } = autoLevels(f.volts);
  if (flat(f, hysteresis)) return empty('no-signal');
  const edges = edgesOf(levels(f.volts, threshold, hysteresis, false));
  if (edges.length < MIN_EDGES) return empty('no-signal');
  const len = cellLength(edges), cell = len?.cell ?? 0;
  // Too few samples first: at 2–3 samples a half cell the two lengths blur into one.
  if (len && cell < MIN_CELL) return empty('slow', cell);
  if (!len?.biphase) return empty('no-biphase');
  const { fwd, rev } = framesOf(cellsOf(edges, cell));
  const reverse = rev.length > fwd.length, raw = reverse ? rev : fwd;
  if (!raw.length) return empty('no-sync', cell);
  const bitRate = rateOf(raw, cell, f.xinc), drop = raw.filter((r) => r.drop).length * 2 > raw.length;
  const { base, fps, label } = classify(bitRate, drop);
  // In record order a backwards tape counts down: each frame is then the one before its predecessor.
  const frames = raw.map((r, i): LtcFrame => {
    const prev = raw[i - 1], cont = !prev || (reverse ? sameTc(nextTc(r.tc, base, r.drop), prev.tc) : sameTc(nextTc(prev.tc, base, prev.drop), r.tc));
    const tc = `${two(r.tc.h)}:${two(r.tc.m)}:${two(r.tc.s)}${r.drop ? ';' : ':'}${two(r.tc.f)}`;
    return { t: f.xorig + r.at * f.xinc, tc, drop: r.drop, color: r.color, userBits: r.userBits, ok: r.ok && fitsRate(r.tc, base, r.drop), cont };
  });
  return { frames, note: null, samplesPerCell: cell, bitRate, fps, fpsLabel: label, direction: reverse ? 'reverse' : 'forward' };
}
