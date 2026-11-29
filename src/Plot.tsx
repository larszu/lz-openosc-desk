import { useEffect, useRef, type RefObject } from 'react';
import uPlot from 'uplot';
import { colors } from './theme';
import { xZoomed } from './zoom';

// Thin uPlot host: rebuilds on `opts` identity change, pushes `data` without rebuilding.
// `x` pins the x window via setScale (pair it with `scales.x.auto: false`): uPlot then finds the
// visible slice and fits auto-ranged y to it, so callers pass whole arrays, never a slice.
// `keepZoom` keeps a drag-zoomed x window while new data streams in (setData would otherwise reset
// every scale); unzoomed, or after a double-click, x follows the data again. Only for charts whose
// y ranges are fixed, since y is not refitted while the zoom is held.
export function Plot({ opts, data, x, keepZoom, className }: { opts: Omit<uPlot.Options, 'width' | 'height'>; data: uPlot.AlignedData; x?: readonly [number, number]; keepZoom?: boolean; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const plot = useRef<uPlot | null>(null);

  useEffect(() => {
    const el = box.current!;
    const u = new uPlot({ ...opts, width: el.clientWidth, height: el.clientHeight }, data, el);
    plot.current = u;
    const ro = new ResizeObserver(() => u.setSize({ width: el.clientWidth, height: el.clientHeight }));
    ro.observe(el);
    return () => { ro.disconnect(); u.destroy(); plot.current = null; };
  }, [opts]);

  useEffect(() => {
    const u = plot.current;
    if (!u) return;
    const prev = u.data[0];
    u.setData(data, !(keepZoom && xZoomed(u.scales.x.min, u.scales.x.max, prev[0], prev[prev.length - 1])));
  }, [data, keepZoom]);

  const [x0, x1] = x ?? [];
  useEffect(() => { if (x0 !== undefined && x1 !== undefined) plot.current?.setScale('x', { min: x0, max: x1 }); }, [x0, x1, opts]);

  return <div ref={box} className={className} />;
}

// uPlot's live legend (the values under the cursor), mounted outside the plot, e.g. in a panel header
// with the `head-legend` class. A value is '—' while the cursor is off the data.
export const legendIn = (box: RefObject<HTMLElement | null>): uPlot.Legend => ({ live: true, mount: (_u, el) => box.current?.replaceChildren(el) });
export const legendValue = (fmt: (v: number) => string) => (_u: uPlot, v: number | null) => (v == null ? '—' : fmt(v));

// Colours are read when the options are built: put `theme` in the deps of the `opts` memo.
export const axis = () => {
  const c = colors(), line = { stroke: c.chartGrid, width: 1 };
  return { stroke: c.muted, grid: line, ticks: line, font: '11px "Geist Mono Variable", monospace' };
};
