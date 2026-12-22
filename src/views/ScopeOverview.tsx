// The whole stopped record under the plot (io.scopeData.overview, WAV:ENV?): each channel's min/max envelope and a
// box for the part on screen. Drag the box to pan, its edges to resize; a press outside it centres the view there.
import { useRef } from 'react';
import { vdiv } from '../device';
import { deviceOf, overviewShown } from './screens';
import * as io from '../io';
import type { Frame } from '../frame';
import { useDev, type Channel } from '../store';
import { colors } from '../theme';
import { fitCanvas, useChangedDraw } from '../ui';
import { useFrameTick } from './ScopeMeas';
import { t } from '../i18n';

type Box = { start: number; len: number };
type Drag = { mode: 'pan' | 'lo' | 'hi'; x: number; box: Box };
const EDGE_PX = 6; // grab distance of the box's edges

// The part on screen, in samples of the record: the zoom, or the normal window of the frame shown.
function shownBox(): Box | null {
  const z = io.heldZoom(useDev.getState()), w = io.scopeData.frames[0]?.win;
  return z ?? (w ? { start: w.start, len: w.len } : null);
}

export function ScopeOverview() {
  const show = useDev((st) => st.scopeStatus.stat === 'STOP' && !st.xy && overviewShown(deviceOf(st)));
  const ref = useRef<HTMLCanvasElement>(null), drag = useRef<Drag | null>(null);
  useOverviewDraw(ref, show);
  useFrameTick(); // the strip appears with the first overview
  if (!show) return null;

  const onPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = e.currentTarget, rec = io.scopeData.record, box = shownBox();
    if (e.type === 'pointerup' || !rec || !box) { drag.current = null; return; }
    const per = rec.samples / c.clientWidth, x = (e.clientX - c.getBoundingClientRect().left) * per, end = box.start + box.len;
    if (e.type === 'pointerdown') {
      c.setPointerCapture(e.pointerId);
      const mode = Math.abs(x - box.start) < EDGE_PX * per ? 'lo' : Math.abs(x - end) < EDGE_PX * per ? 'hi' : 'pan';
      const from = mode === 'pan' && (x < box.start || x > end) ? { start: x - box.len / 2, len: box.len } : box;
      if (from !== box) io.zoomScope({ to: from });
      drag.current = { mode, x, box: from };
      return;
    }
    const d = drag.current;
    if (!d) return;
    const dx = x - d.x, b = d.box;
    io.zoomScope({ to: d.mode === 'pan' ? { start: b.start + dx, len: b.len } : d.mode === 'lo' ? { start: b.start + dx, len: b.len - dx } : { start: b.start, len: b.len + dx } });
  };

  return (
    <canvas
      ref={ref} onPointerDown={onPointer} onPointerMove={onPointer} onPointerUp={onPointer} onPointerCancel={() => { drag.current = null; }}
      className="block h-12 w-full cursor-pointer touch-pan-y rounded-md border border-border bg-plot"
      title={t("The whole record: drag the box to pan, its edges to resize, press elsewhere to jump")}
    />
  );
}

// Drawn when the overview, the record, the box, the settings, the theme or the size change.
function useOverviewDraw(ref: React.RefObject<HTMLCanvasElement | null>, show: boolean) {
  useChangedDraw(() => {
    const c = ref.current, st = useDev.getState();
    if (!c) return null;
    io.setOverviewWidth(c.clientWidth);
    const box = shownBox();
    return { key: [io.scopeData.overview, io.scopeData.record, box?.start, box?.len, st.scope, st.theme, c.clientWidth, c.clientHeight, devicePixelRatio], draw: () => drawOverview(c, st.scope, box) };
  }, [ref], show);
}

function drawOverview(c: HTMLCanvasElement, s: ReturnType<typeof useDev.getState>['scope'], box: Box | null) {
  const { g, W, H, dpr } = fitCanvas(c), col = colors(), o = io.scopeData.overview, rec = io.scopeData.record;
  const mine = !!o && !!rec && o.seq === rec.seq;
  if (!mine || !o.frames.length) {
    g.fillStyle = col.muted;
    g.font = `${11 * dpr}px "Geist Variable", sans-serif`;
    g.fillText(mine ? t('No overview of this record') : t('Reading the whole record…'), 8 * dpr, H / 2 + 4 * dpr);
    return;
  }
  for (const f of o.frames) if (s.ch[f.ch].on) envelope(g, W, H, f, s.ch[f.ch], col.ch[f.ch], dpr);
  if (box) drawBox(g, W, H, box, rec.samples, col.accent, dpr);
}

// A channel's min/max columns on its V/div and position, the strip being the screen's 8 divisions.
function envelope(g: CanvasRenderingContext2D, W: number, H: number, f: Frame, ch: Channel, color: string, dpr: number) {
  const lo = f.lo ?? f.volts, hi = f.hi ?? f.volts, n = lo.length, vd = vdiv(ch);
  const Y = (v: number) => H / 2 - ((v + ch.offsetDiv * vd) / vd) * (H / 8);
  g.strokeStyle = color;
  g.lineWidth = dpr;
  g.beginPath();
  for (let i = 0; i < n; i++) { const x = ((i + 0.5) / n) * W; g.lineTo(x, Y(lo[i])); g.lineTo(x, Y(hi[i])); }
  g.stroke();
}

function drawBox(g: CanvasRenderingContext2D, W: number, H: number, box: Box, samples: number, accent: string, dpr: number) {
  const x0 = Math.max(0, (box.start / samples) * W), x1 = Math.min(W, ((box.start + box.len) / samples) * W);
  g.fillStyle = `${accent}22`;
  g.fillRect(x0, 0, Math.max(1, x1 - x0), H);
  g.strokeStyle = accent;
  g.lineWidth = 1.5 * dpr;
  g.strokeRect(x0, dpr, Math.max(1, x1 - x0), H - 2 * dpr);
}
