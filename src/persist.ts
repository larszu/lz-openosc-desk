// Scope persistence, the meter's Display → History → Persistence (ui/scope/persistence.cpp): each new record's
// trace adds one hit to every cell it crosses in a fixed grid per channel, 1024 columns × 256 rows over the
// screen's 10 × 8 divisions (256 rows ≈ the ADC's ~214 levels on screen: finer rows only stripe between codes).
// A finite setting halves the weights every half of it, as the meter, so a trace seen once is gone at the
// setting; Infinite never fades. Memory is the grids alone, whatever the session length.
import { vdiv } from './device';
import { eachColumn, eachJoinedPoint, joins, shownAs, timeWindow, type Frame, type Interp } from './frame';
import type { State } from './store';
import { clamp } from './format';

export const PERSIST_COLS = 1024;
export const PERSIST_ROWS = 256;
const CELLS = PERSIST_COLS * PERSIST_ROWS;
// The meter's one crossing is level 2; two halvings take it to 0: at a quarter of a hit, a cell is gone.
const GONE = 0.25;
// Alpha of the faintest kept cell, as the meter's level 1 (density_drawing.cpp: 48 of 255).
const FLOOR_ALPHA = 48;

export type Persistence = {
  grids: [Float32Array, Float32Array]; // row-major, row 0 at the top, as ImageData
  max: [number, number]; // the highest weight in each grid
  records: number; // added since the last clear
  version: number; // moves on every add and clear
  pendingMs: number; // running time not faded yet: less than one fade step
};

export const newPersistence = (): Persistence =>
  ({ grids: [new Float32Array(CELLS), new Float32Array(CELLS)], max: [0, 0], records: 0, version: 0, pendingMs: 0 });

export function clearPersistence(p: Persistence) {
  p.grids[0].fill(0);
  p.grids[1].fill(0);
  p.max = [0, 0];
  p.records = 0;
  p.pendingMs = 0;
  p.version++;
}

// One record's frames (one per shown channel), drawn on the screen as `s` places them. `dtMs`: running time since
// the previous record (the caller pauses it while stopped); `settingMs`: the persistence, Infinity for Infinite.
export function addRecord(p: Persistence, frames: Frame[], s: State['scope'], interp: Interp, dtMs: number, settingMs: number, rollTb: number) {
  if (!frames.length) return;
  const { t0, span } = timeWindow(s, frames[0], null, rollTb);
  const factor = 0.5 ** (fadedMs(p, dtMs, settingMs) / (settingMs / 2));
  for (const f of frames) {
    const c = f.ch, grid = p.grids[c];
    if (factor < 1) p.max[c] = fade(grid, factor);
    traceSpans(shownAs(f, s.reduction), t0, span, s.ch[c], interp);
    p.max[c] = Math.max(p.max[c], splat(grid));
  }
  p.records++;
  p.version++;
}

// The running time to fade now, in steps of an eighth of a half-life and at least FADE_MIN_MS (the meter steps whole
// halvings): ≤ 10 passes a second, not one a record (a pass: ~0.3–1.7 ms a grid on a desktop, Node, sparse to dense).
const FADE_MIN_MS = 100;
function fadedMs(p: Persistence, dtMs: number, settingMs: number) {
  if (!Number.isFinite(settingMs)) return 0;
  const step = Math.max(settingMs / 2 / 8, FADE_MIN_MS);
  p.pendingMs += dtMs;
  const n = Math.floor(p.pendingMs / step);
  p.pendingMs -= n * step;
  return n * step;
}

function fade(grid: Float32Array, factor: number) {
  let max = 0;
  for (let i = 0; i < CELLS; i++) {
    const v = grid[i];
    if (!v) continue;
    const w = v * factor <= GONE ? 0 : v * factor;
    grid[i] = w;
    if (w > max) max = w;
  }
  return max;
}

// The rows (fractional, unclipped) each column's trace covers in this record: one span a column, as the meter.
const colTop = new Float32Array(PERSIST_COLS), colBottom = new Float32Array(PERSIST_COLS);

function traceSpans(f: Frame, t0: number, span: number, ch: State['scope']['ch'][number], interp: Interp) {
  colTop.fill(Infinity);
  colBottom.fill(-Infinity);
  const vd = vdiv(ch), offs = ch.offsetDiv * vd, perDiv = PERSIST_ROWS / 8;
  const row = (v: number) => PERSIST_ROWS / 2 - ((v + offs) / vd) * perDiv;
  if (!joins(f, span, PERSIST_COLS)) {
    eachColumn(f, PERSIST_COLS, t0, span, (x, mn, mx) => cover(x, row(mx), row(mn)));
    return;
  }
  let px = NaN, py = NaN;
  eachJoinedPoint(f, PERSIST_COLS, t0, span, interp, (x, v) => {
    const y = row(v);
    if (Number.isNaN(px)) cover(Math.floor(x), y, y);
    else segment(px, py, x, y);
    px = x;
    py = y;
  });
}

// A joined segment's rows in each column it crosses, from its y at the column's left edge to its right.
function segment(xa: number, ya: number, xb: number, yb: number) {
  if (xb - xa < 1e-9) { // a PEAK bucket's min to max, or a step back (Sinc never goes back in x)
    cover(Math.floor(xb), Math.min(ya, yb), Math.max(ya, yb));
    return;
  }
  const slope = (yb - ya) / (xb - xa);
  for (let c = Math.max(0, Math.floor(xa)), last = Math.min(PERSIST_COLS - 1, Math.floor(xb)); c <= last; c++) {
    const l = ya + slope * (Math.max(xa, c) - xa), r = ya + slope * (Math.min(xb, c + 1) - xa);
    cover(c, Math.min(l, r), Math.max(l, r));
  }
}

function cover(x: number, top: number, bottom: number) {
  if (x < 0 || x >= PERSIST_COLS) return;
  if (top < colTop[x]) colTop[x] = top;
  if (bottom > colBottom[x]) colBottom[x] = bottom;
}

// +1 down each column's span, on screen only: a span past an edge is cut there, one wholly off screen adds
// nothing (no bright bar along the edge under a clipped signal). Returns the highest weight it wrote.
function splat(grid: Float32Array) {
  let max = 0;
  for (let x = 0; x < PERSIST_COLS; x++) {
    const r0 = Math.max(0, Math.floor(colTop[x])), r1 = Math.min(PERSIST_ROWS - 1, Math.floor(colBottom[x]));
    for (let r = r0; r <= r1; r++) {
      const w = ++grid[r * PERSIST_COLS + x]; // Float32 stops counting at 2^24 hits (~110 h at 42 records/s)
      if (w > max) max = w;
    }
  }
  return max;
}

// A grid as RGBA pixels (`out` over ImageData's bytes, little-endian) in `rgb` (0xBBGGRR): the meter's log2
// levels (a hit = 2, each doubling one more) spread from FLOOR_ALPHA at the faintest to opaque at the peak, so
// a trace seen once stays visible beside one seen a million times. Alpha comes from a table on each weight's float
// exponent and top 4 mantissa bits (1/16 of a level): Math.log2 per cell was 13× slower (Node, 1024 × 256).
const alphaOf = new Uint32Array(1 << 12), weightAt = new Float32Array(1), weightBits = new Int32Array(weightAt.buffer);
let alphaTop = NaN; // the peak the table is for
export function colourize(grid: Float32Array, max: number, rgb: number, out: Uint32Array) {
  const top = Math.log2(max) + 1; // the peak's level − 1
  if (top !== alphaTop) alphaTable(top);
  const bits = new Int32Array(grid.buffer, grid.byteOffset, CELLS); // weights are ≥ 0: the sign bit is clear
  for (let i = 0; i < CELLS; i++) {
    const b = bits[i];
    out[i] = b ? ((alphaOf[b >>> 19] << 24) | rgb) >>> 0 : 0;
  }
}

function alphaTable(top: number) {
  alphaTop = top;
  for (let k = 1; k < alphaOf.length; k++) {
    weightBits[0] = (k << 19) | (1 << 18); // the middle of the bucket
    const t = top > 0 ? (Math.log2(weightAt[0]) + 1) / top : 1; // peak under one level: all shown at it, as the meter (level >= peak → full)
    alphaOf[k] = Math.round(FLOOR_ALPHA + (255 - FLOOR_ALPHA) * clamp(t, 0, 1));
  }
}
