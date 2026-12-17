import { Activity } from 'lucide-react';
import { useEffect, useRef, type PointerEvent, type RefObject } from 'react';
import { fwHas, ONE_INPUT, oneInput, vdiv, XY_TB_MAX, type Model } from '../device';
import { ADC_PER_DIV, mathUnit, meanNear, xyAxis, xyPair, xyRatio, xySource, type Frame, type MathOp, type XySrc } from '../frame';
import { fmtStable, fmtVolt } from '../format';
import { mathBlocker, mathShown, useDev, type CursorMode, type State, type XyStyle } from '../store';
import { colors } from '../theme';
import * as io from '../io';
import { Btn, Seg, SegOrSelect } from '../ui';
import { mathLabel } from './ScopeMath';
import { N_, t } from '../i18n';

const STYLES: { id: XyStyle; label: string; title: string }[] = [
  { id: 'dots', label: N_('Dots'), title: N_('Each sample alone: no line across the jumps between strokes') },
  { id: 'lines', label: N_('Lines'), title: N_('Consecutive samples joined') },
];

const blocker = (s: State['scope'], fw: string | undefined, model: Model) =>
  oneInput(model) ? t(ONE_INPUT)
    : !fwHas(fw, 'desktop') ? t('X-Y needs firmware 0.21.9 or newer (both channels from one acquisition)')
    : !(s.ch[0].on && s.ch[1].on) ? t('X-Y needs CH1 and CH2 on') : null;

// Y-T | XY, and in XY the trace style. Entering XY does what the meter's own X-Y does (trace_move.cpp
// XyMode::enter): Auto sweep, timebase at most 100 ms/div.
export function XyControls() {
  const s = useDev((st) => st.scope);
  const xy = useDev((st) => st.xy);
  const style = useDev((st) => st.xyStyle);
  const why = blocker(s, useDev((st) => st.idn?.fw), useDev((st) => st.model));
  const choose = (on: boolean) => {
    const { set, patch } = useDev.getState();
    if (on) patch('scope', { sweep: 'AUTO', tb: Math.min(s.tb, XY_TB_MAX) });
    set({ xy: on });
  };
  return (
    <>
      <Seg size="xs" value={xy ? 'XY' : 'YT'} onChange={(m) => choose(m === 'XY')} options={[
        { id: 'YT', label: 'Y-T', title: t('Voltage over time') },
        { id: 'XY', label: 'XY', title: why ?? t('CH2 (Y) against CH1 (X)'), disabled: !!why && !xy },
      ]} />
      {xy && <>
        <AxisPicker axis="x" />
        <AxisPicker axis="y" />
        <Seg size="xs" value={style} options={STYLES.map((o) => ({ ...o, label: t(o.label), title: t(o.title) }))} onChange={(xyStyle) => useDev.getState().set({ xyStyle })} />
        <Btn onClick={() => void io.curveTrace()} title={t(TRACE_HINT)}><Activity size={13} /> <span className="@max-6xl/bar:sr-only">{t('Curve trace')}</span></Btn>
      </>}
    </>
  );
}

const TRACE_HINT = N_('Curve trace: X = CH2, Y = MATH (CH1 − CH2) ÷ R, both channels DC on one V/div, generator triangle 20 Hz over its full range. Output on/off is left as it is.');

export type XyPointer = { x: number; y: number } | null;

// The readout pointer (fractions of the canvas): a mouse hovers; a touch or pen sets it on a tap (down and up within
// 10 px) and keeps it until the next tap, so a swipe still scrolls the page. handle: false outside X-Y.
export function useXyPointer(xy: boolean) {
  const at = useRef<XyPointer>(null), line = useRef<HTMLParagraphElement>(null), tap = useRef<{ x: number; y: number } | null>(null);
  const handle = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!xy) return false;
    const r = e.currentTarget.getBoundingClientRect(), p = { x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height };
    if (e.pointerType === 'mouse') { if (e.type === 'pointermove') at.current = p; return true; }
    if (e.type === 'pointerdown') tap.current = { x: e.clientX, y: e.clientY };
    if (e.type === 'pointerup' && tap.current && Math.hypot(e.clientX - tap.current.x, e.clientY - tap.current.y) < 10) at.current = p;
    return true;
  };
  const leave = (e: PointerEvent<HTMLCanvasElement>) => { if (e.pointerType === 'mouse') at.current = null; };
  return { at, line, handle, leave };
}

// Under the X-Y plot: the readout line (text written by the draw loop) and the curve tracer note.
export function XyBelow({ line }: { line: RefObject<HTMLParagraphElement | null> }) {
  const xy = useDev((st) => st.xy);
  if (!xy) return null;
  return (
    <>
      <p ref={line} className="min-h-4 font-mono text-[11px] text-muted" aria-live="off" />
      <CurveTraceNote />
    </>
  );
}

// While an axis is MATH ÷ R: the curve tracer's wiring and what limits it.
function CurveTraceNote() {
  const on = useDev((st) => st.math.perR && mathShown(st) && (st.xyAxes.x === 'MATH' || st.xyAxes.y === 'MATH'));
  const out = useDev((st) => st.gen.out); // as last read (Curve trace reads it); the meter's keys can change it unseen
  if (!on) return null;
  return (
    <div className="space-y-0.5 text-[11px] text-muted">
      {!out && (
        <p className="flex flex-wrap items-center gap-2 text-amber">
          {t('Generator output is off: its terminal carries a 1 kHz square, not the sweep.')}
          <Btn tone="amber" onClick={() => useDev.getState().patch('gen', { out: true })}>{t('Output on')}</Btn>
        </p>
      )}
      <p>{t("Wiring: generator → CH1 → R → CH2 → part → ground. X = CH2 (the part's voltage), Y = (CH1 − CH2) ÷ R (its current).")}</p>
      <p>{t("The bare generator sweeps one direction only (ZT703S about 0–2.6 V, ZT706S 0 to its amplitude); current up to its peak ÷ R. Blue and white LEDs (about 2.7 V and up) need a buffer or amplifier before R: optional otherwise, for larger or bipolar sweeps, no setting needed. Pick R near the part's resistance: a small drop across R magnifies the CH1/CH2 mismatch.")}</p>
      <p>{t("CH1, CH2 and the generator share one ground. Keep CH1 and CH2 on the same V/div; check the scope input rating and set the probe ratio for large voltages. CH1/CH2 offset and gain mismatch read as current that isn't there: run the meter's Scope Zero and DC Gain calibration for both channels at the V/div in use. Read V ÷ I toward the top of the sweep.")}</p>
    </div>
  );
}

// X or Y: CH1, CH2 or MATH. MATH only while it is on and available (the MATH control's reason otherwise).
function AxisPicker({ axis }: { axis: 'x' | 'y' }) {
  const axes = useDev((st) => st.xyAxes);
  const why = useDev((st) => (st.math.op === 'OFF' ? t('Turn MATH on to plot it') : mathBlocker(st)));
  const name = axis.toUpperCase();
  return (
    <SegOrSelect label={t('{axis} source', { axis: name })} value={axes[axis]} onChange={(src) => useDev.getState().set({ xyAxes: { ...axes, [axis]: src } })} options={[
      { id: 'CH1', label: `${name} CH1`, title: t('CH1 on {axis}', { axis: name }) },
      { id: 'CH2', label: `${name} CH2`, title: t('CH2 on {axis}', { axis: name }) },
      { id: 'MATH', label: `${name} M`, title: why ?? t('MATH on {axis}', { axis: name }), disabled: !!why },
    ]} />
  );
}

// What the scope view shows. X-Y has no time axis: cursors and FFT keep their Y-T settings but are
// neither shown nor read (io/scope.ts skips the FFT reads under `xy` too).
export function useShown() {
  const xy = useDev((st) => st.xy);
  const cursors = useDev((st): CursorMode => (st.xy ? 'OFF' : st.cursors));
  const fft = useDev((st) => st.fft && !st.xy);
  return { xy, cursors, fft };
}

// Back to Y-T when a channel goes off (panel click or the meter's keys), as the meter does. An axis on MATH goes
// back to its channel (X CH1, Y CH2) when MATH turns off or stops being available.
export function useXyGuard() {
  const xy = useDev((st) => st.xy);
  const both = useDev((st) => st.scope.ch[0].on && st.scope.ch[1].on);
  const math = useDev(mathShown), axes = useDev((st) => st.xyAxes);
  useEffect(() => { if (xy && !both) useDev.getState().set({ xy: false }); }, [xy, both]);
  useEffect(() => {
    if (!math && (axes.x === 'MATH' || axes.y === 'MATH')) useDev.getState().set({ xyAxes: { x: axes.x === 'MATH' ? 'CH1' : axes.x, y: axes.y === 'MATH' ? 'CH2' : axes.y } });
  }, [math, axes]);
}

// "X " / "Y " for a source on that axis (both: "XY "), else "".
const tagOf = (src: XySrc, a: State['xyAxes']) => (a.x === src ? 'X' : '') + (a.y === src ? 'Y' : '');
// The scale labels in X-Y: each channel with its axis tag, and MATH while it is on an axis.
export function xyLabels(st: Pick<State, 'scope' | 'xyAxes' | 'math' | 'mathR'>, math: boolean): { text: string; ch: 0 | 1 | 'math' }[] {
  const out: { text: string; ch: 0 | 1 | 'math' }[] = st.scope.ch.flatMap((c, i) => c.on
    ? [{ text: `${tagOf(i ? 'CH2' : 'CH1', st.xyAxes)} CH${i + 1} ${fmtVolt(vdiv(c))}/div ${c.coup} ×${c.probe}`.trim(), ch: i as 0 | 1 }] : []);
  const t = tagOf('MATH', st.xyAxes);
  return math && t ? [...out, { text: `${t} ${mathLabel(st.math, st.mathR, 'MATH')}`, ch: 'math' }] : out;
}

// The last pair drawn: a frame that fails xyPair keeps the previous picture; a new loop (no frames) drops it.
let held: [Frame, Frame] | null = null;

// What drawXy needs beyond the scope settings; math: null while MATH isn't shown. pointer: the hover or the last tap,
// as fractions of the canvas, null when none.
export type XyView = { style: XyStyle; axes: State['xyAxes']; math: State['math'] | null; r: number; pointer: { x: number; y: number } | null };

const HIT_PX = 12; // how near (CSS px) the pointer must be to a point for the readout
// The readout under the plot: the point nearest the pointer, written by the draw (no React state per frame).
let readout = '';
export const xyReadout = () => readout;
const HINT = 'Hover or tap the curve for its value there (a sample and its neighbours, averaged).';

const unitOf = (src: XySrc, m: State['math'] | null) => (src === 'MATH' && m ? mathUnit(m.op, m.perR) : 'V');
const valText = (v: number, unit: string) => (unit === 'V²' ? `${+v.toPrecision(4)} V²` : fmtStable(v, unit, 4).text);

function pointText(vx: number, vy: number, n: number, ux: string, uy: string, floor: number) {
  const ratio = ux === 'V' && uy === 'A' ? xyRatio(vx, vy, floor) : ux === 'A' && uy === 'V' ? xyRatio(vy, vx, floor) : null;
  return [`X ${valText(vx, ux)}`, `Y ${valText(vy, uy)}`, ...(ratio === null ? [] : [fmtStable(ratio, 'Ω', 4).text]), `mean of ${n}`].join(' · ');
}

type Ax = { at: number; perV: number };

// The curve's value at the pointer (meanNear): ringed, and into the readout.
function drawHit(g: CanvasRenderingContext2D, W: number, H: number, pts: { vx: Float32Array; vy: Float32Array; ax: Ax; ay: Ax }, view: XyView, floor: number, dpr: number) {
  const { vx, vy, ax, ay } = pts, p = view.pointer, m = p && meanNear(vx, vy, ax, ay, H, p.x * W, p.y * H, HIT_PX * dpr);
  if (!m) return;
  readout = pointText(m.x, m.y, m.n, unitOf(view.axes.x, view.math), unitOf(view.axes.y, view.math), floor);
  g.beginPath();
  g.arc(ax.at + m.x * ax.perV, H - (ay.at + m.y * ay.perV), 5 * dpr, 0, 2 * Math.PI);
  g.strokeStyle = colors().accent; g.lineWidth = 1.5 * dpr; g.stroke();
}

export function drawXy(g: CanvasRenderingContext2D, W: number, H: number, s: State['scope'], frames: Frame[], view: XyView, dpr: number) {
  if (!frames.length) held = null;
  held = xyPair(frames) ?? held;
  readout = HINT;
  if (!held) return false;
  const ch = s.ch.map((c) => ({ scale: vdiv(c), offsetDiv: c.offsetDiv })), r = view.math?.perR ? view.r : 1;
  const m = view.math && view.math.op !== 'OFF' ? { op: view.math.op as MathOp, scale: view.math.scale, offsetDiv: view.math.offsetDiv, r } : null;
  const X = xySource(held, view.axes.x, ch, m), Y = xySource(held, view.axes.y, ch, m);
  if (!X || !Y) return false;
  const vx = X.v, vy = Y.v, style = view.style;
  const ax = xyAxis(X.scale, X.offsetDiv, W, 10), ay = xyAxis(Y.scale, Y.offsetDiv, H, 8);
  const dot = 1.6 * dpr;
  g.beginPath();
  for (let i = 0; i < vx.length; i++) {
    const x = ax.at + vx[i] * ax.perV, y = H - (ay.at + vy[i] * ay.perV);
    if (style === 'dots') g.rect(x - dot / 2, y - dot / 2, dot, dot);
    else if (i) g.lineTo(x, y);
    else g.moveTo(x, y);
  }
  const c = colors();
  if (style === 'dots') { g.fillStyle = c.ch[0]; g.fill(); }
  else { g.strokeStyle = c.ch[0]; g.lineWidth = 1.3 * dpr; g.stroke(); }
  drawHit(g, W, H, { vx, vy, ax, ay }, view, Math.max(ch[0].scale, ch[1].scale) / ADC_PER_DIV / r, dpr);
  g.fillStyle = c.muted;
  g.font = `bold ${11 * dpr}px "Geist Mono Variable", monospace`;
  g.textAlign = 'right';
  g.fillText('XY', W - 8 * dpr, H - 8 * dpr);
  g.textAlign = 'start';
  return true;
}
