import { useEffect } from 'react';
import { fwHas, vdiv, XY_TB_MAX } from '../device';
import { xyAxis, xyPair, type Frame } from '../dsp';
import { useDev, type CursorMode, type State, type XyStyle } from '../store';
import { colors } from '../theme';
import { Seg } from '../ui';

const STYLES: { id: XyStyle; label: string; title: string }[] = [
  { id: 'dots', label: 'Dots', title: 'Each sample alone: no line across the jumps between strokes' },
  { id: 'lines', label: 'Lines', title: 'Consecutive samples joined' },
];

const blocker = (s: State['scope'], fw: string | undefined) =>
  !fwHas(fw, 'desktop') ? 'X-Y needs firmware 0.21.9 or newer (both channels from one acquisition)'
    : !(s.ch[0].on && s.ch[1].on) ? 'X-Y needs CH1 and CH2 on' : null;

// Y-T | XY, and in XY the trace style. Entering XY does what the meter's own X-Y does (trace_move.cpp
// XyMode::enter): Auto sweep, timebase at most 100 ms/div.
export function XyControls() {
  const s = useDev((st) => st.scope);
  const xy = useDev((st) => st.xy);
  const style = useDev((st) => st.xyStyle);
  const why = blocker(s, useDev((st) => st.idn?.fw));
  const choose = (on: boolean) => {
    const { set, patch } = useDev.getState();
    if (on) patch('scope', { sweep: 'AUTO', tb: Math.min(s.tb, XY_TB_MAX) });
    set({ xy: on });
  };
  return (
    <>
      <Seg size="xs" value={xy ? 'XY' : 'YT'} onChange={(m) => choose(m === 'XY')} options={[
        { id: 'YT', label: 'Y-T', title: 'Voltage over time' },
        { id: 'XY', label: 'XY', title: why ?? 'CH2 (Y) against CH1 (X)', disabled: !!why && !xy },
      ]} />
      {xy && <Seg size="xs" value={style} options={STYLES} onChange={(xyStyle) => useDev.getState().set({ xyStyle })} />}
    </>
  );
}

// What the scope view shows. X-Y has no time axis: cursors, FFT and Decode keep their Y-T settings but are
// neither shown nor read (io/scope.ts skips the FFT and decoder reads under `xy` too).
export function useShown() {
  const xy = useDev((st) => st.xy);
  const cursors = useDev((st): CursorMode => (st.xy ? 'OFF' : st.cursors));
  const fft = useDev((st) => st.fft && !st.xy);
  const decode = useDev((st) => st.decode && !st.xy);
  return { xy, cursors, fft, decode };
}

// Back to Y-T when a channel goes off (panel click or the meter's keys), as the meter does.
export function useXyGuard() {
  const xy = useDev((st) => st.xy);
  const both = useDev((st) => st.scope.ch[0].on && st.scope.ch[1].on);
  useEffect(() => { if (xy && !both) useDev.getState().set({ xy: false }); }, [xy, both]);
}

// The last pair drawn: a frame that fails xyPair keeps the previous picture; a new loop (no frames) drops it.
let held: [Frame, Frame] | null = null;

export function drawXy(g: CanvasRenderingContext2D, W: number, H: number, s: State['scope'], frames: Frame[], style: XyStyle, dpr: number) {
  if (!frames.length) held = null;
  held = xyPair(frames) ?? held;
  if (!held) return false;
  const [{ volts: vx }, { volts: vy }] = held;
  const ax = xyAxis(vdiv(s.ch[0]), s.ch[0].offsetDiv, W, 10), ay = xyAxis(vdiv(s.ch[1]), s.ch[1].offsetDiv, H, 8);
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
  g.fillStyle = c.muted;
  g.font = `bold ${11 * dpr}px "Geist Mono Variable", monospace`;
  g.textAlign = 'right';
  g.fillText('XY', W - 8 * dpr, H - 8 * dpr);
  g.textAlign = 'start';
  return true;
}
