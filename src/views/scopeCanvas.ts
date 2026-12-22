// The Y-T trace canvas: grid, traces, level and trigger markers, cursors (X-Y: ScopeXy's drawXy).
// Pure drawing from the frames and settings it is given; Scope's useDrawLoop decides when.
import { decidesHigh, isBand, vdiv } from '../device';
import { eachColumn, eachJoinedPoint, joins, rolls, shownAs, timeWindow, trigShift, type Frame, type Interp, type RecordWindow, type Refs } from '../frame';
import { colourize, PERSIST_COLS, PERSIST_ROWS, type Persistence } from '../persist';
import type { Channel, CursorMode, State } from '../store';
import { colors } from '../theme';
import { fitCanvas, strokeGrid } from '../ui';
import { drawXy, type XyView } from './ScopeXy';
import { clamp } from '../format';
import { N_, t } from '../i18n';
import type { LiveRef } from '../analysis/live';
import { LEVEL_LINES, type Marks, type Meas, type MeasKey } from '../meas';


// Cursor lines: time a/b and level ya/yb, normalized to the plot (0 = left / top).
export type CurLine = 'a' | 'b' | 'ya' | 'yb';
export type Cur = Record<CurLine, number> & { drag: CurLine | null };
export const hasT = (m: CursorMode) => m === 'T' || m === 'TV';
export const hasV = (m: CursorMode) => m === 'V' || m === 'TV';

// The MATH trace to draw (only while shown: mathShown) on its own scale and position.
type MathTrace = { frame: Frame | null } & State['math'];
type Zoom = State['zoom']; // a stopped record's (io heldZoom), else null

// The focused readout (store scopeMark) with its readouts and where the browser measured them.
type MarkView = { ch: 0 | 1 | 2; key: MeasKey; meas: Meas; marks: Marks | null };

// The live comparison (io/scopeLive.ts): the references shown, each in its own colour and at the scale it was taken with,
// the difference trace on `at`'s scale around the plot's middle, and the parts outside the mask.
export type LiveView = { refs: { ref: LiveRef; color: string }[]; diff: { frame: Frame; vdiv: number; color: string } | null; bad: [number, number][] };

// xy: null draws Y-T, else X-Y (no markers, no cursors, no references, MATH only as an axis).
// persist: the persistence image to draw under the references, null when off. hist: a history frame drawn in place
// of the live one, trigger-relative like a reference (math then is its MATH); the live frame still sets the axis.
export function draw(c: HTMLCanvasElement, s: State['scope'], frames: Frame[], refs: Refs, math: MathTrace | null, cur: Cur, cursors: CursorMode, xy: XyView | null, zoom: Zoom, interp: Interp, samples: number, persist: Persistence | null, hist: Frame[] | null, rollTb: number, mark: MarkView | null, hoffMoves = false, live: LiveView | null = null) {
  const { g, W, H, dpr } = fitCanvas(c);
  drawGrid(g, W, H, dpr);
  if (xy) {
    if (!drawXy(g, W, H, s, frames, xy, dpr)) waiting(g, W, H, dpr);
    return;
  }

  if (persist) drawPersistence(g, W, H, s, persist);
  const time = drawTraces(g, W, H, s, frames, refs, math, zoom, interp, samples, dpr, hist, rollTb, live);
  drawMarkers(g, W, H, s, trigX(s, frames[0], zoom, hoffMoves), dpr);
  if (mark && frames.length) drawMeasMarks(g, W, H, s, math, mark, time, dpr);
  if (math) marker(g, 0, clampY(yAt(H, math.scale, math.offsetDiv)(0), H), colors().math, 'M', 'right', dpr);
  if (!frames.length) waiting(g, W, H, dpr);
  if (cursors !== 'OFF') drawCursors(g, W, H, cur, cursors, dpr);
}

// Each channel's persistence grid, colourized into its own small canvas only when the grid or the theme moved, then
// stretched over the plot (smoothed: 256 rows ≈ the ADC's levels on screen, finer would only stripe).
type Layer = { canvas: HTMLCanvasElement; img: ImageData; px: Uint32Array; key: string };
const layers: (Layer | null)[] = [null, null];

function layer(c: 0 | 1) {
  if (layers[c]) return layers[c];
  const canvas = document.createElement('canvas');
  canvas.width = PERSIST_COLS;
  canvas.height = PERSIST_ROWS;
  const img = new ImageData(PERSIST_COLS, PERSIST_ROWS);
  return (layers[c] = { canvas, img, px: new Uint32Array(img.data.buffer), key: '' });
}

// '#rrggbb' → 0xBBGGRR, ImageData's byte order read as a little-endian word.
const rgbWord = (hex: string) => { const n = parseInt(hex.slice(1, 7), 16); return ((n & 0xff) << 16) | (n & 0xff00) | (n >> 16); };

function drawPersistence(g: CanvasRenderingContext2D, W: number, H: number, s: State['scope'], p: Persistence) {
  for (const c of [0, 1] as const) {
    if (!s.ch[c].on || !p.max[c]) continue;
    const l = layer(c), color = colors().ch[c], key = `${p.version} ${color}`;
    if (l.key !== key) {
      colourize(p.grids[c], p.max[c], rgbWord(color), l.px);
      l.canvas.getContext('2d')!.putImageData(l.img, 0, 0);
      l.key = key;
    }
    g.imageSmoothingEnabled = true;
    g.drawImage(l.canvas, 0, 0, W, H);
  }
}

// Bottom up: references (each on its channel's scale whether that channel is on or not), CH1/CH2, MATH.
// References keep trigger-relative time: on an untriggered trace they are placed by its pretrigger point (`samples`:
// the record's length, 0 unknown: unshifted).
// io.fetchChannel returns the 10-div screen window (or the whole record when it's shorter), or the zoom's.
function drawTraces(g: CanvasRenderingContext2D, W: number, H: number, s: State['scope'], frames: Frame[], refs: Refs, math: MathTrace | null, zoom: Zoom, interp: Interp, samples: number, dpr: number, hist: Frame[] | null, rollTb: number, live: LiveView | null) {
  const f0 = frames[0], { t0, span } = timeWindow(s, f0, zoom, rollTb);
  const refT0 = t0 - (f0 && samples && !rolls(s, f0, rollTb) ? trigShift(f0, samples, s.trig.pos) : 0);
  if (f0 && !rolls(s, f0, rollTb)) heldGaps(g, W, H, f0, zoom, dpr);
  for (const r of refs) if (r) drawTrace(g, W, H, shownAs(r, s.reduction), yOf(H, s.ch[r.ch]), colors().ch[r.ch], 'ref', refT0, span, interp, dpr);
  if (live) drawLive(g, W, H, live, refT0, span, interp, dpr);
  const [shown, style, at] = hist ? [hist, 'old' as const, refT0] : [frames, 'live' as const, t0];
  for (const f of shown) drawTrace(g, W, H, shownAs(f, s.reduction), yOf(H, s.ch[f.ch]), colors().ch[f.ch], style, at, span, interp, dpr);
  if (math?.frame) drawTrace(g, W, H, math.frame, yAt(H, math.scale, math.offsetDiv), colors().math, 'live', at, span, interp, dpr);
  return { at, span }; // the time axis the shown traces were drawn on
}

function drawLive(g: CanvasRenderingContext2D, W: number, H: number, live: LiveView, refAt: number, span: number, interp: Interp, dpr: number) {
  g.fillStyle = colors().danger + '40';
  for (const [a, b] of live.bad) { const x = ((a - refAt) / span) * W; g.fillRect(x, 0, Math.max(2 * dpr, ((b - a) / span) * W), H); }
  for (const { ref, color } of live.refs) drawTrace(g, W, H, ref.frame, yAt(H, ref.vdiv, ref.offsetDiv), color, 'own', refAt, span, interp, dpr);
  if (live.diff) drawTrace(g, W, H, live.diff.frame, yAt(H, live.diff.vdiv, 0), live.diff.color, 'ref', refAt, span, interp, dpr);
}

function heldGaps(g: CanvasRenderingContext2D, W: number, H: number, f0: Frame, zoom: Zoom, dpr: number) {
  const gaps = zoom && f0.win ? { ...f0.win, first: 0, end: zoom.samples, start: zoom.start, len: zoom.len } : f0.win;
  if (gaps) recordGaps(g, W, H, gaps, dpr);
}

function waiting(g: CanvasRenderingContext2D, W: number, H: number, dpr: number) {
  g.fillStyle = colors().muted;
  g.font = `${13 * dpr}px "Geist Variable", sans-serif`;
  g.textAlign = 'center';
  g.fillText(t('Waiting for a frame…'), W / 2, H / 2 - 12 * dpr);
  g.textAlign = 'start';
}

// The trigger marker's x as a fraction of the plot: TRIG:POS, or zoomed the trigger sample in the window (untriggered:
// at TRIG:POS of the record, as screenWindow places it); null outside the window.
// hoffMoves (a COMMANDS.md device): TIM:OFFS moves the trigger on the screen, not the screen in the record.
function trigX(s: State['scope'], f0: Frame | undefined, zoom: Zoom, hoffMoves: boolean) {
  if (!zoom || !f0?.win) return s.trig.pos / 100 - (hoffMoves ? s.hoff / (10 * s.tb) : 0);
  const w = f0.win, idx = Math.round((w.first * w.interval - f0.xorig) / w.interval);
  const x = ((idx > 0 ? idx : (s.trig.pos / 100) * zoom.samples) - zoom.start) / zoom.len;
  return x >= 0 && x <= 1 ? x : null;
}

// The screen outside the record (a stopped record viewed at a slower timebase), marked as on the device
// (ui/scope/record_edges.cpp): a faint tint, a dashed edge next to the record, the part's name where it fits.
// ponytail: no hatching (the device's diagonals on wide parts).
function recordGaps(g: CanvasRenderingContext2D, W: number, H: number, w: RecordWindow, dpr: number) {
  const x = (k: number) => Math.max(0, Math.min(W, ((k - w.start) / w.len) * W)), a = x(w.first), b = x(w.end);
  if (a <= 0 && b >= W) return;
  const c = colors(), parts: [number, number, string[]][] = b <= 0 || a >= W
    ? [[0, W, [t('OUTSIDE RECORD'), t('OUTSIDE')]]]
    : [[0, a, [t('START OF RECORD'), t('START')]], [b, W, [t('END OF RECORD'), t('END')]]];
  g.font = `${11 * dpr}px "Geist Mono Variable", monospace`;
  g.strokeStyle = c.muted;
  g.lineWidth = dpr;
  g.setLineDash([4 * dpr, 4 * dpr]);
  for (const edge of [a, b]) if (edge > 0 && edge < W) line(g, edge, 0, edge, H);
  g.setLineDash([]);
  for (const [x0, x1, names] of parts) {
    if (x1 - x0 < 1) continue;
    g.globalAlpha = 0.3;
    g.fillStyle = c.grid;
    g.fillRect(x0, 0, x1 - x0, H);
    g.globalAlpha = 1;
    const name = names.find((n) => g.measureText(n).width + 8 * dpr <= x1 - x0);
    g.fillStyle = c.muted;
    if (name) g.fillText(name, (x0 + x1 - g.measureText(name).width) / 2, H / 2 - 6 * dpr);
  }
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

// Volts → canvas Y on a channel's V/div and position. Unclamped: a line off the edge keeps its slope (the canvas
// clips); markers clamp it themselves.
const yAt = (H: number, vd: number, offsetDiv: number) => {
  const offs = offsetDiv * vd, dy = H / 8;
  return (v: number) => H / 2 - ((v + offs) / vd) * dy;
};
const yOf = (H: number, ch: Channel) => yAt(H, vdiv(ch), ch.offsetDiv);

// Joined in the chosen interpolation (the meter's default Sinc; its own choice has no SCPI to read) or min/max per
// pixel column (frame.ts joins). 'ref': a reference waveform, dimmed and dashed so it reads apart from the live trace of
// the same colour.
// 'own': a live-comparison reference: thin and solid in a colour no channel has.
// 'old': a history frame, the live look but joined like a reference (it keeps its points, as a ref does).
function drawTrace(g: CanvasRenderingContext2D, W: number, H: number, f: Frame, Y: (v: number) => number, color: string, style: 'live' | 'ref' | 'own' | 'old', t0: number, span: number, interp: Interp, dpr: number) {
  const ref = style === 'ref';
  g.strokeStyle = ref ? color + '73' : color; // 45 %: dimmer than the live trace (owner bench 0.38.0)
  g.lineWidth = (ref || style === 'own' ? 1 : 1.3) * dpr;
  g.setLineDash(ref ? [4 * dpr, 3 * dpr] : []);
  g.beginPath(); // the first lineTo on an empty path is a moveTo (canvas spec)
  if (joins(f, span, W, style !== 'live')) eachJoinedPoint(f, W, t0, span, interp, (x, v) => g.lineTo(x, Y(v)));
  else eachColumn(f, W, t0, span, (x, mn, mx) => { g.lineTo(x, clampY(Y(mn), H)); g.lineTo(x, clampY(Y(mx), H)); });
  g.stroke();
  g.setLineDash([]);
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

function drawMarkers(g: CanvasRenderingContext2D, W: number, H: number, s: State['scope'], trig: number | null, dpr: number) {
  s.ch.forEach((ch, i) => {
    if (!ch.on) return;
    const Y = yOf(H, ch);
    const color = colors().ch[i];
    marker(g, 0, clampY(Y(0), H), color, String(i + 1), 'right', dpr);
    if (s.trig.src !== i + 1) return;
    const tg = s.trig;
    if (tg.type === 'VID') return; // a video trigger has no level here
    if (!isBand(tg.type)) return levelLine(g, W, clampY(Y(tg.level), H), color, 'T', dpr);
    const high = decidesHigh(tg);
    levelLine(g, W, clampY(Y(tg.lvHigh), H), color, high ? 'T' : 'H', dpr);
    levelLine(g, W, clampY(Y(tg.lvLow), H), color, high ? 'L' : 'T', dpr);
  });
  if (trig === null) return;
  const xTrig = trig * W;
  g.fillStyle = colors().amber;
  g.beginPath();
  g.moveTo(xTrig - 6 * dpr, 0); g.lineTo(xTrig + 6 * dpr, 0); g.lineTo(xTrig, 8 * dpr);
  g.fill();
}

const LEVEL_NAMES = { max: 'Max', min: 'Min', top: N_('Top'), base: N_('Base'), mean: N_('Mean'), rms: 'RMS' } as const;

// The focused readout's markers: a level readout at its own value (the meter's when it measured it), rise and
// widths at the crossings the browser found, dashed verticals with their levels. Nothing for a readout not measured.
function drawMeasMarks(g: CanvasRenderingContext2D, W: number, H: number, s: State['scope'], math: MathTrace | null, m: MarkView, time: { at: number; span: number }, dpr: number) {
  const Y = m.ch === 2 ? math && yAt(H, math.scale, math.offsetDiv) : yOf(H, s.ch[m.ch]);
  if (!Y) return;
  const at = crossings(m);
  g.strokeStyle = g.fillStyle = (m.ch === 2 ? colors().math : colors().ch[m.ch]) + 'cc';
  g.lineWidth = dpr;
  g.font = `${11 * dpr}px "Geist Mono Variable", monospace`;
  g.setLineDash([3 * dpr, 3 * dpr]);
  for (const tt of at ? [at.t0, at.t1] : []) { const x = ((tt - time.at) / time.span) * W; line(g, x, 0, x, H); }
  for (const [v, name] of markLevels(m, at)) if (Number.isFinite(v)) markLevel(g, W, H, Y(v), name, dpr);
  g.setLineDash([]);
}

const crossings = (m: MarkView) => (m.key === 'rise' || m.key === 'pwid' || m.key === 'nwid' ? m.marks?.[m.key] ?? null : null);

// A level readout's own values, or the levels its crossings are at.
function markLevels(m: MarkView, at: Marks['rise']): [number, string][] {
  if (at) return m.key === 'rise' ? [[at.v0, '10 %'], [at.v1, '90 %']] : [[at.v0, '50 %']];
  return (LEVEL_LINES[m.key] ?? []).map((k) => [m.meas[k], t(LEVEL_NAMES[k])]);
}

// Off the plot: on its edge, the label pointing where it is.
function markLevel(g: CanvasRenderingContext2D, W: number, H: number, y: number, name: string, dpr: number) {
  const yc = clamp(y, dpr, H - dpr), text = y < 0 ? `↑ ${name}` : y > H ? `↓ ${name}` : name;
  line(g, 0, yc, W, yc);
  g.fillText(text, W - 22 * dpr - g.measureText(text).width, yc < 14 * dpr ? yc + 12 * dpr : yc - 3 * dpr);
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

const clampY = (y: number, H: number) => clamp(y, -2, H + 2);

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
