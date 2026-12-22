// The live scope comparison (#141, #143, #144), the pure part: a live frame against a saved reference (difference,
// RMS deviation, mask), the limit rows, the trend of one measurement, and what of it is kept in storage.
// The record tools under Analyses (reference.ts) work on whole records; here every frame is what the plot shows.
import { pointTime, type Frame } from '../frame';
import { MEAS_KEYS, type Meas } from '../meas';
import { checkLimits, type Limit } from './reference';

export const MAX_REFS = 4;
// frame: trigger-relative (scopeData trigRelative). vdiv, offsetDiv: the channel's scale and position when it was
// taken; the overlay keeps them, so the reference stays where it was when the channel is scaled.
export type LiveRef = { id: number; name: string; frame: Frame; vdiv: number; offsetDiv: number; shown: boolean };

const env = (f: Frame) => ({ lo: f.lo ?? f.volts, hi: f.hi ?? f.volts });
// The lowest and highest value of f over points a…b, both clamped to the frame.
function span(f: Frame, a: number, b: number): [number, number] {
  const { lo, hi } = env(f), end = Math.min(f.volts.length - 1, b);
  let mn = Infinity, mx = -Infinity;
  for (let i = Math.max(0, a); i <= end; i++) { if (lo[i] < mn) mn = lo[i]; if (hi[i] > mx) mx = hi[i]; }
  return [mn, mx];
}

export type Compared = {
  diff: Frame | null; // live − reference over the time both have, trigger-relative; null: none
  rms: number | null; // of diff; null: no common time
  points: number; failed: number;
  bad: [from: number, to: number][]; // trigger-relative seconds outside the mask
};

// The mask is the reference ± tol volts, and one live point wide to either side: a trigger always jitters by up to a
// sample. Both ways: a live point outside the reference's band fails, and so does a pulse of the reference that the
// live trace doesn't reach (a missing pulse stays inside a band drawn from the pulse's edges). Not judged: a point with
// no neighbour in either trace, whose edge may lie just outside.
export function compare(live: Frame, ref: Frame, tol: number): Compared {
  const n = live.volts.length, diff: number[] = [], bad: Compared['bad'] = [];
  const w = Math.max(1, live.xinc / ref.xinc), t0 = pointTime(ref, 0), last = ref.volts.length - 1;
  let from = 0, failed = 0, sq = 0, open: number | null = null;
  const close = (t: number) => { if (open !== null) bad.push([open, t]); open = null; };
  for (let i = 0; i < n; i++) {
    const t = pointTime(live, i), at = (t - t0) / ref.xinc, j = Math.round(at), edge = t - live.xinc / 2;
    if (j < 0 || j > last) { close(edge); continue; }
    const d = live.volts[i] - ref.volts[j];
    if (!diff.length) from = i;
    diff.push(d);
    sq += d * d;
    if (i === 0 || i === n - 1 || at < w || at > last - w) { close(edge); continue; }
    const [lo, hi] = span(live, i, i), [loWide, hiWide] = span(live, i - 1, i + 1);
    const [rLo, rHi] = span(ref, Math.min(j, Math.ceil(at - w / 2)), Math.max(j, Math.floor(at + w / 2)));
    const [rLoWide, rHiWide] = span(ref, Math.floor(at - 1.5 * w), Math.ceil(at + 1.5 * w));
    if (lo < rLoWide - tol || hi > rHiWide + tol || rLo < loWide - tol || rHi > hiWide + tol) { failed++; open ??= edge; } else close(edge);
  }
  close(pointTime(live, n - 1) + live.xinc / 2);
  const points = diff.length; // one run: the reference's time is one interval
  return {
    diff: points ? { ch: live.ch, seq: live.seq, xorig: pointTime(live, from), xinc: live.xinc, volts: Float32Array.from(diff) } : null,
    rms: points ? Math.sqrt(sq / points) : null, points, failed, bad,
  };
}

// A limit row as typed. range: a ≤ value ≤ b, either may be empty; tol: a ± b %.
export type LimitRow = { pick: string; mode: 'range' | 'tol'; a: string; b: string };
type Numbers = (text: string, unit: string) => number | null; // format.ts parseSI

// null: the row says nothing yet (a missing or unreadable number).
export function limitOf(row: LimitRow, unit: string, parse: Numbers): Limit | null {
  const num = (text: string, u: string) => (text.trim() ? parse(text, u) : undefined);
  const a = num(row.a, unit), b = num(row.b, row.mode === 'tol' ? '%' : unit);
  if (a === null || b === null) return null;
  if (row.mode === 'tol') return a === undefined || b === undefined ? null : { key: row.pick, nominal: a, pct: Math.abs(b) };
  return a === undefined && b === undefined ? null : { key: row.pick, lo: a, hi: b };
}

// `${ch}:${key}` → value, ch 2 MATH; the ids of the measurement table.
export function values(meas: (Meas | null)[]): Record<string, number> {
  const out: Record<string, number> = {};
  meas.forEach((m, ch) => { if (m) for (const k of MEAS_KEYS) out[`${ch}:${k}`] = m[k]; });
  return out;
}

// What failed in one capture, by name; empty: passed. A value that was not measured fails its limit.
export function failures(v: Record<string, number>, limits: Limit[], mask: Compared | null): string[] {
  const out = checkLimits(v, limits).filter((r) => !r.pass).map((r) => r.key);
  if (mask && (mask.failed || !mask.points)) out.push('mask');
  return out;
}

export type TrendPoint = { t: number; v: number }; // t: seconds since the trend started
export const TREND_MAX = 10_000;
export function trendAdd(list: TrendPoint[], p: TrendPoint): TrendPoint[] {
  return Number.isFinite(p.v) ? [...(list.length >= TREND_MAX ? list.slice(list.length - TREND_MAX + 1) : list), p] : list;
}
export const trendCsv = (name: string, list: TrendPoint[]) => `time_s,${name}\n` + list.map((p) => `${p.t.toFixed(3)},${p.v.toPrecision(7)}\n`).join('');

// ---------------------------------------------------------------- CSV
// A frame as on the plot: each point's value, and for Peak and HD mean frames the lowest and highest sample behind it.
// The middle alone would lose the glitch a mask failed on, and a reference loaded back would have no band.
const COLS = (f: Frame) => (f.lo && f.hi ? [`CH${f.ch + 1}_V`, `CH${f.ch + 1}_min`, `CH${f.ch + 1}_max`] : [`CH${f.ch + 1}_V`]);
export function framesCsv(frames: Frame[]): string {
  const n = Math.min(...frames.map((f) => f.volts.length)), rows = [['time_s', ...frames.flatMap(COLS)].join(',')];
  for (let i = 0; i < n; i++) {
    const cells = frames.flatMap((f) => (f.lo && f.hi ? [f.volts[i], f.lo[i], f.hi[i]] : [f.volts[i]]));
    rows.push([pointTime(frames[0], i).toExponential(9), ...cells.map((v) => v.toPrecision(6))].join(','));
  }
  return rows.join('\n') + '\n';
}

// framesCsv back, only with its min/max columns: the plain time_s,CH1_V,CH2_V file is scopeCsv.ts refsFromCsv's.
export const hasBand = (text: string) => /^time_s,[^\n]*_min,/.test(text);
export function framesFromCsv(text: string): Frame[] | string {
  const [head, ...rows] = text.trim().split(/\r?\n/), names = head.split(','), data = rows.map((r) => r.split(',').map(Number));
  const wrong = data.findIndex((r, i) => r.length !== names.length || r.some((v) => !Number.isFinite(v)) || rows[i].includes(',,'));
  if (data.length < 2) return 'the file has fewer than two rows';
  if (wrong >= 0) return `row ${wrong + 2} is not readable`;
  const t0 = data[0][0], xinc = (data[data.length - 1][0] - t0) / (data.length - 1);
  if (!(xinc > 0)) return 'the times do not rise';
  const col = (name: string) => { const c = names.indexOf(name); return c < 0 ? undefined : Float32Array.from(data, (r) => r[c]); };
  const got = ([0, 1] as const).flatMap((ch): Frame[] => {
    const volts = col(`CH${ch + 1}_V`), lo = col(`CH${ch + 1}_min`), hi = col(`CH${ch + 1}_max`);
    if (!volts) return [];
    // Without a record window pointTime puts a banded point a quarter step in: taken off again here.
    return [lo && hi ? { ch, seq: 0, xorig: t0 - xinc / 4, xinc, volts, lo, hi } : { ch, seq: 0, xorig: t0, xinc, volts }];
  });
  return got.length ? got : 'no CH1_V or CH2_V column';
}

// ---------------------------------------------------------------- storage
type Saved = { refs: LiveRef[]; limits: LimitRow[]; tolDiv: number };
// localStorage holds about 5 MB for everything: a whole record loaded from a CSV (up to 512K samples) stays out.
const KEEP_POINTS = 8192;
export const isKept = (r: LiveRef) => r.frame.volts.length <= KEEP_POINTS;
const nums = (a?: Float32Array) => a && Array.from(a, (x) => +x.toPrecision(6));

export function savedJson(s: Saved): string {
  const refs = s.refs.filter(isKept).map((r) => {
    const { ch, xinc, xorig, volts, lo, hi, mean, win } = r.frame;
    return { ...r, frame: { ch, xinc, xorig, volts: nums(volts), lo: nums(lo), hi: nums(hi), mean, win } };
  });
  return JSON.stringify({ schema: 1, ...s, refs });
}

const isNums = (a: unknown): a is number[] => Array.isArray(a) && a.every((x) => typeof x === 'number' && Number.isFinite(x));
const fin = (...x: unknown[]) => x.every((v) => typeof v === 'number' && Number.isFinite(v));

function parseRef(r: LiveRef): LiveRef | null {
  const f = r?.frame as unknown as (Omit<Frame, 'volts' | 'lo' | 'hi'> & { volts: unknown; lo?: unknown; hi?: unknown }) | undefined;
  if (!f || !isNums(f.volts) || f.volts.length < 2 || !fin(r.id, r.vdiv, r.offsetDiv, f.xinc, f.xorig) || !(f.xinc > 0) || !(r.vdiv > 0) || (f.ch !== 0 && f.ch !== 1)) return null;
  const n = f.volts.length, side = (a: unknown) => (isNums(a) && a.length === n ? Float32Array.from(a) : undefined);
  const lo = side(f.lo), hi = side(f.hi), w = f.win;
  return {
    id: r.id, name: String(r.name).slice(0, 60), vdiv: r.vdiv, offsetDiv: r.offsetDiv, shown: r.shown !== false,
    frame: {
      ch: f.ch, seq: 0, xinc: f.xinc, xorig: f.xorig, volts: Float32Array.from(f.volts), ...(lo && hi ? { lo, hi } : {}), ...(f.mean ? { mean: true } : {}),
      ...(w && fin(w.first, w.end, w.interval, w.start, w.len) ? { win: w } : {}),
    },
  };
}

const isRow = (r: LimitRow) => typeof r?.pick === 'string' && (r.mode === 'range' || r.mode === 'tol') && typeof r.a === 'string' && typeof r.b === 'string';

// Anything unreadable is dropped on its own; the rest stays.
export function parseSaved(raw: string | null): Saved {
  const none: Saved = { refs: [], limits: [], tolDiv: 0.2 };
  try {
    const s = JSON.parse(raw ?? 'null') as (Saved & { schema: number }) | null;
    if (s?.schema !== 1) return none;
    return {
      refs: (Array.isArray(s.refs) ? s.refs : []).map(parseRef).filter((r): r is LiveRef => !!r).slice(0, MAX_REFS),
      limits: (Array.isArray(s.limits) ? s.limits : []).filter(isRow).map(({ pick, mode, a, b }) => ({ pick, mode, a, b })),
      tolDiv: fin(s.tolDiv) && s.tolDiv >= 0 ? s.tolDiv : none.tolDiv,
    };
  } catch { return none; }
}
