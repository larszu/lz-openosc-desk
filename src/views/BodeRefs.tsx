// Bode references R1/R2 on the chart: drawn by the chart's draw hook (not uPlot series, so hover, cursors and results
// index the live points only), the y range widened to them, chips by the legend, and the References menu.
// Storage and actions: bodeSaved.ts.
import { ChevronDown, Diff, Eraser, FileUp, History, Layers, Pin } from 'lucide-react';
import { useRef, type RefObject } from 'react';
import uPlot from 'uplot';
import type { BodeKey, Ref, RefPt } from '../bodeRefs';
import { clearBodeRef, keepBodeRef, loadBodeRef, restoreLast } from '../bodeSaved';
import { N_, t } from '../i18n';
import { useDev } from '../store';
import { colors } from '../theme';
import { Menu, MenuItem } from '../ui';
import { CsvInput, ItemText } from './exports';

export type RefLine = { i: 0 | 1; pts: RefPt[]; source: string };
// R1 dash-dot, R2 round dots (0-length dashes, round caps, 2 px: 1 px square dots vanished on dark): the live phase
// is [6, 4] and the unreliable |Z| [3, 3], so neither is reused.
const DASH = [[10, 3, 2, 3], [0, 4]];
const WIDTH = [1.25, 2];
const CAP: CanvasLineCap[] = ['butt', 'round'];
const ALPHA = ['73', 'a6']; // dots carry less ink than dashes
export const DASH_NAME = [N_('dash-dot'), N_('dotted')];

export const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const sourceText = (r: Ref) => ('time' in r.source ? clock(r.source.time) : r.source.file);
export const refLine = (r: Ref, i: 0 | 1, pts = r.pts): RefLine => ({ i, pts, source: sourceText(r) });

// Thinner and translucent, in the colour of the quantity overlaid; clipped to the plot area (a drag-zoom).
export function drawRefs(u: uPlot, lines: RefLine[], vScale: string) {
  if (!lines.length) return;
  const { ctx, bbox } = u, px = uPlot.pxRatio, c = colors();
  ctx.save();
  ctx.beginPath();
  ctx.rect(bbox.left, bbox.top, bbox.width, bbox.height);
  ctx.clip();
  for (const l of lines) {
    ctx.lineWidth = WIDTH[l.i] * px;
    ctx.lineCap = CAP[l.i];
    ctx.setLineDash(DASH[l.i].map((d) => d * px));
    for (const [scale, key, color] of [[vScale, 'v', c.ch[0]], ['ph', 'ph', c.ch[1]]] as const) {
      ctx.strokeStyle = `${color}${ALPHA[l.i]}`;
      ctx.beginPath();
      l.pts.forEach((p, j) => {
        const x = u.valToPos(p.f, 'x', true), y = u.valToPos(p[key], scale, true);
        if (j) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      });
      ctx.stroke();
    }
  }
  ctx.restore();
}

// The live ranges widened by the drawn refs (x by their frequencies, y by their values), so none is cut off and a ref
// shows with no live sweep. A scale with its own range keeps it (fed the wider extent); one without (x, |Z|: log)
// gets uPlot's default log range. A drag-zoom sets x directly and isn't re-ranged.
export function widenScales(scales: uPlot.Scales, vScale: string, lines: RefObject<RefLine[]>): uPlot.Scales {
  return Object.fromEntries(Object.entries(scales).map(([k, sc]) => {
    const key = k === 'x' ? 'f' : k === 'ph' ? 'ph' : k === vScale ? 'v' : null, base = sc.range;
    if (!key) return [k, sc];
    const range: uPlot.Range.Function = (u, mn, mx, sk) => {
      let lo: number | null = mn, hi: number | null = mx;
      for (const l of lines.current) for (const p of l.pts) {
        lo = lo === null ? p[key] : Math.min(lo, p[key]);
        hi = hi === null ? p[key] : Math.max(hi, p[key]);
      }
      if (typeof base === 'function') return base(u, lo as number, hi as number, sk);
      return lo === null || hi === null ? [null, null] : uPlot.rangeLog(lo, hi, 10, false);
    };
    return [k, { ...sc, range }];
  }));
}

export function RefChips({ lines }: { lines: RefLine[] }) {
  return lines.map((l) => (
    <span key={l.i} className="flex items-center gap-1 font-mono text-xs text-muted">
      <svg width="18" height="6" aria-hidden="true"><line x1="0" y1="3" x2="18" y2="3" stroke="currentColor" strokeWidth={WIDTH[l.i] + 0.25} strokeLinecap={CAP[l.i]} strokeDasharray={DASH[l.i].join(' ')} /></svg>
      R{l.i + 1} · {l.source}
    </span>
  ));
}

// Keep the live result or load this app's CSV into R1/R2, restore the last sweep, normalise (Sweep), clear.
// `keep`: the live points as a ref (null: none yet).
export function RefsMenu({ wk, keep, norm }: { wk: BodeKey; keep: RefPt[] | null; norm?: boolean }) {
  const slots = useDev((s) => s.bodeSaved.refs[wk]), last = useDev((s) => s.bodeSaved.last[wk]);
  const running = useDev((s) => s.bode.running), bodeNorm = useDev((s) => s.bodeNorm), set = useDev((s) => s.set);
  const file = useRef<HTMLInputElement>(null), slot = useRef<0 | 1>(0);
  const both = [0, 1] as const, r = (i: 0 | 1) => `R${i + 1}`;
  return (
    <>
      <Menu id="bode-refs" title={t('Reference sweeps to compare with')} className="w-72 text-xs" btnClass="w-full"
        trigger={<><Layers size={13} /> {t('References')} <ChevronDown size={12} /></>}>
        {both.map((i) => (
          <MenuItem key={`keep${i}`} disabled={!keep} onClick={() => keep && keepBodeRef(wk, i, keep)}>
            <ItemText Icon={Pin} label={t('Keep this sweep as {r}', { r: r(i) })} hint={slots[i] ? t('Replaces {source}', { source: sourceText(slots[i]) }) : t('The sweep as measured')} />
          </MenuItem>
        ))}
        {both.map((i) => (
          <MenuItem key={`load${i}`} onClick={() => { slot.current = i; file.current?.click(); }}>
            <ItemText Icon={FileUp} label={t('Load CSV into {r}…', { r: r(i) })} hint={t("This app's CSV export of this workspace")} />
          </MenuItem>
        ))}
        <MenuItem disabled={!last || running} onClick={() => restoreLast(wk)}>
          <ItemText Icon={History} label={last ? t('Restore last sweep ({time})', { time: clock(last.time) }) : t('Restore last sweep')}
            hint={!last ? t('No sweep kept yet') : running ? t('Not while a sweep runs') : t('Back as the live result, with its plan')} />
        </MenuItem>
        {norm && both.map((i) => (
          <MenuItem key={`norm${i}`} pressed={bodeNorm === i} disabled={!slots[i]} onClick={() => set({ bodeNorm: bodeNorm === i ? null : i })}>
            <ItemText Icon={Diff} label={t('Normalise to {r}', { r: r(i) })}
              hint={bodeNorm === i ? t('On: pick again for the sweep as measured') : t('The sweep minus {r}: takes a fixture out', { r: r(i) })} />
          </MenuItem>
        ))}
        {both.map((i) => (
          <MenuItem key={`clear${i}`} disabled={!slots[i]} onClick={() => clearBodeRef(wk, i)}>
            <ItemText Icon={Eraser} label={t('Clear {r}', { r: r(i) })} />
          </MenuItem>
        ))}
      </Menu>
      <CsvInput input={file} onFile={(f) => void f.text().then((text) => loadBodeRef(wk, slot.current, f.name, text))} />
    </>
  );
}
