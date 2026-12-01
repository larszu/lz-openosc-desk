// The Y-T trace canvas: grid, traces, level and trigger markers, cursors (X-Y: ScopeXy's drawXy).
// Pure drawing from the frames and settings it is given; Scope's useDrawLoop decides when.
import { decidesHigh, isBand, TIMEBASES, vdiv } from '../device';
import type { Frame } from '../dsp';
import type { Channel, CursorMode, Interp, Persist, State, XyStyle } from '../store';
import { colors } from '../theme';
import { strokeGrid } from '../ui';
import { sincColumns, type PersistLayer } from './scopeDisplay';
import { drawXy } from './ScopeXy';

// The trace look (views/scopeDisplay.ts); without it, plain lines and no persistence (the PNG export).
type TraceLook = { interp: Interp; persist: Persist; layer: PersistLayer };

// Roll runs with Auto sweep from 200 ms/div (wiki: Oscilloscope → Roll mode), Edge trigger only
// (firmware request.hpp rolling(): a qualified type takes finite records).
export const isRolling = (s: State['scope']) => s.roll && s.sweep === 'AUTO' && TIMEBASES[s.tb] >= 0.2 && s.trig.type === 'EDGE';

// Cursor lines: time a/b and level ya/yb, normalized to the plot (0 = left / top).
export type CurLine = 'a' | 'b' | 'ya' | 'yb';
export type Cur = Record<CurLine, number> & { drag: CurLine | null };
export const hasT = (m: CursorMode) => m === 'T' || m === 'TV';
export const hasV = (m: CursorMode) => m === 'V' || m === 'TV';

// xyStyle: null draws Y-T, else X-Y in that style (no markers, no cursors).
export function draw(c: HTMLCanvasElement, s: State['scope'], frames: Frame[], cur: Cur, cursors: CursorMode, xyStyle: XyStyle | null, look?: TraceLook) {
  const dpr = devicePixelRatio || 1;
  const W = Math.round(c.clientWidth * dpr), H = Math.round(c.clientHeight * dpr);
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, W, H);
  drawGrid(g, W, H, dpr);
  if (xyStyle) {
    if (!drawXy(g, W, H, s, frames, xyStyle, dpr)) waiting(g, W, H, dpr);
    return;
  }

  // io.fetchChannel returns the 10-div screen window (or the whole record when it's shorter).
  // ponytail: no zoom into the full record yet.
  const f0 = frames[0], { t0, span } = timeWindow(s, f0);
  const sinc = look?.interp === 'sinc';
  look?.layer.paint(g, W, H, viewKey(s), frames, look.persist, performance.now(), (lg) => {
    for (const f of frames) drawTrace(lg, W, H, f, s.ch[f.ch], t0, span, dpr, sinc);
  });
  for (const f of frames) drawTrace(g, W, H, f, s.ch[f.ch], t0, span, dpr, sinc);
  drawMarkers(g, W, H, s, dpr);
  if (!frames.length) waiting(g, W, H, dpr);
  if (cursors !== 'OFF') drawCursors(g, W, H, cur, cursors, dpr);
}

function waiting(g: CanvasRenderingContext2D, W: number, H: number, dpr: number) {
  g.fillStyle = colors().muted;
  g.font = `${13 * dpr}px "Geist Variable", sans-serif`;
  g.textAlign = 'center';
  g.fillText('Waiting for a frame…', W / 2, H / 2 - 12 * dpr);
  g.textAlign = 'start';
}

// The time span across the plot: the frame's own window. Roll (Auto, ≥ 200 ms/div) fills from the
// right: a record still shorter than the screen ends at its right edge, at the real timebase, as on the device.
export function timeWindow(s: State['scope'], f0: Frame | undefined) {
  const screen = 10 * TIMEBASES[s.tb];
  if (!f0) return { t0: 0, span: screen };
  const fspan = f0.xinc * f0.volts.length, span = isRolling(s) && fspan < screen ? screen : fspan;
  return { t0: f0.xorig + fspan - span, span };
}

function drawGrid(g: CanvasRenderingContext2D, W: number, H: number, dpr: number) {
  const dx = W / 10, dy = H / 8;
  g.beginPath();
  for (let i = 1; i < 10; i++) { g.moveTo(i * dx, 0); g.lineTo(i * dx, H); }
  for (let i = 1; i < 8; i++) { g.moveTo(0, i * dy); g.lineTo(W, i * dy); }
  strokeGrid(g, dpr);
  // Centre cross and its ticks: one path, one stroke.
  g.strokeStyle = colors().axis;
  g.beginPath();
  g.moveTo(W / 2, 0); g.lineTo(W / 2, H);
  g.moveTo(0, H / 2); g.lineTo(W, H / 2);
  for (let i = 0; i <= 50; i++) { g.moveTo((i * W) / 50, H / 2 - 3 * dpr); g.lineTo((i * W) / 50, H / 2 + 3 * dpr); }
  for (let i = 0; i <= 40; i++) { g.moveTo(W / 2 - 3 * dpr, (i * H) / 40); g.lineTo(W / 2 + 3 * dpr, (i * H) / 40); }
  g.stroke();
}

// What a persisted trace was drawn for: a change of any of these moves traces on screen.
const viewKey = (s: State['scope']) => `${s.tb} ${s.hoff} ${s.trig.pos} ${s.roll} ${s.ch.map((c) => `${c.on},${c.vdivMv},${c.probe},${c.offsetDiv}`).join('|')}`;

// Min/max of the samples (or PEAK buckets) falling in each pixel column; with sinc and few samples on
// screen, the sin(x)/x reconstruction through them instead.
function drawTrace(g: CanvasRenderingContext2D, W: number, H: number, f: Frame, ch: Channel, t0: number, span: number, dpr: number, sinc = false) {
  const vd = vdiv(ch), offs = ch.offsetDiv * vd, dy = H / 8;
  const Y = (v: number) => H / 2 - ((v + offs) / vd) * dy;
  const lo = f.lo ?? f.volts, hi = f.hi ?? f.volts, n = lo.length;
  g.strokeStyle = colors().ch[f.ch];
  g.lineWidth = 1.3 * dpr;
  const smooth = sinc ? sincColumns(f, t0, span, W) : null;
  if (smooth) return drawColumns(g, smooth, Y, H);
  g.beginPath(); // the first lineTo on an empty path is a moveTo (canvas spec)
  for (let x = 0; x < W; x++) {
    const i0 = Math.max(0, Math.floor((t0 + (x / W) * span - f.xorig) / f.xinc));
    const i1 = Math.min(n, Math.ceil((t0 + ((x + 1) / W) * span - f.xorig) / f.xinc));
    if (i1 <= 0 || i0 >= n) continue;
    let mn = Infinity, mx = -Infinity;
    for (let i = i0, end = Math.max(i1, i0 + 1); i < end; i++) { if (lo[i] < mn) mn = lo[i]; if (hi[i] > mx) mx = hi[i]; }
    g.lineTo(x, clampY(Y(mn), H));
    g.lineTo(x, clampY(Y(mx), H));
  }
  g.stroke();
}

function drawColumns(g: CanvasRenderingContext2D, ys: Float32Array, Y: (v: number) => number, H: number) {
  g.beginPath();
  let pen = false;
  for (let x = 0; x < ys.length; x++) {
    if (Number.isNaN(ys[x])) { pen = false; continue; }
    if (pen) g.lineTo(x, clampY(Y(ys[x]), H)); else g.moveTo(x, clampY(Y(ys[x]), H));
    pen = true;
  }
  g.stroke();
}

// tag: 'T' on the level the trigger decides on (the Edge look); a band's other end is dotted, tagged H
// or L. Dots carry less ink than dashes, so that line is stronger to read alike (owner, bench 0.17.0).
function levelLine(g: CanvasRenderingContext2D, W: number, y: number, color: string, tag: 'T' | 'H' | 'L', dpr: number) {
  const decides = tag === 'T';
  g.strokeStyle = color + (decides ? colors().trigAlpha : 'cc');
  g.setLineDash(decides ? [6 * dpr, 6 * dpr] : [2 * dpr, 3 * dpr]);
  g.lineWidth = decides ? 1 : dpr;
  line(g, 0, y, W, y);
  g.setLineDash([]);
  marker(g, W, y, decides ? color : color + 'cc', tag, 'left', dpr);
}

function drawMarkers(g: CanvasRenderingContext2D, W: number, H: number, s: State['scope'], dpr: number) {
  const dy = H / 8;
  s.ch.forEach((ch, i) => {
    if (!ch.on) return;
    const vd = vdiv(ch), offs = ch.offsetDiv * vd;
    const Y = (v: number) => H / 2 - ((v + offs) / vd) * dy;
    const color = colors().ch[i];
    marker(g, 0, clampY(Y(0), H), color, String(i + 1), 'right', dpr);
    if (s.trig.src !== i + 1) return;
    const t = s.trig;
    if (t.type === 'VID') return; // a video trigger has no level here
    if (!isBand(t.type)) return levelLine(g, W, clampY(Y(t.level), H), color, 'T', dpr);
    const high = decidesHigh(t);
    levelLine(g, W, clampY(Y(t.lvHigh), H), color, high ? 'T' : 'H', dpr);
    levelLine(g, W, clampY(Y(t.lvLow), H), color, high ? 'L' : 'T', dpr);
  });
  const xTrig = (s.trig.pos / 100) * W;
  g.fillStyle = colors().amber;
  g.beginPath();
  g.moveTo(xTrig - 6 * dpr, 0); g.lineTo(xTrig + 6 * dpr, 0); g.lineTo(xTrig, 8 * dpr);
  g.fill();
}

function drawCursors(g: CanvasRenderingContext2D, W: number, H: number, cur: Cur, mode: CursorMode, dpr: number) {
  g.strokeStyle = g.fillStyle = colors().accent;
  g.lineWidth = 1.5 * dpr;
  g.font = `${11 * dpr}px "Geist Mono Variable", monospace`;
  g.setLineDash([5 * dpr, 4 * dpr]);
  if (hasT(mode)) for (const p of [cur.a, cur.b]) line(g, p * W, 0, p * W, H);
  if (hasV(mode)) for (const p of [cur.ya, cur.yb]) line(g, 0, p * H, W, p * H);
  g.setLineDash([]);
  if (hasT(mode)) { g.fillText('A', cur.a * W + 4 * dpr, 30 * dpr); g.fillText('B', cur.b * W + 4 * dpr, 30 * dpr); }
  if (hasV(mode)) { g.fillText('a', 22 * dpr, cur.ya * H - 4 * dpr); g.fillText('b', 22 * dpr, cur.yb * H - 4 * dpr); }
}

const clampY = (y: number, H: number) => Math.min(H + 2, Math.max(-2, y));

function marker(g: CanvasRenderingContext2D, x: number, y: number, color: string, text: string, dir: 'left' | 'right', dpr: number) {
  const w = 16 * dpr, h = 14 * dpr;
  const x0 = dir === 'right' ? x : x - w;
  g.fillStyle = color;
  g.beginPath();
  if (dir === 'right') { g.moveTo(x0, y - h / 2); g.lineTo(x0 + w - 5 * dpr, y - h / 2); g.lineTo(x0 + w, y); g.lineTo(x0 + w - 5 * dpr, y + h / 2); g.lineTo(x0, y + h / 2); }
  else { g.moveTo(x0 + w, y - h / 2); g.lineTo(x0 + 5 * dpr, y - h / 2); g.lineTo(x0, y); g.lineTo(x0 + 5 * dpr, y + h / 2); g.lineTo(x0 + w, y + h / 2); }
  g.fill();
  g.fillStyle = colors().onChannel;
  g.font = `bold ${10 * dpr}px "Geist Mono Variable", monospace`;
  g.fillText(text, x0 + (dir === 'right' ? 3 : 7) * dpr, y + 3.5 * dpr);
}

function line(g: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number) {
  g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
}
