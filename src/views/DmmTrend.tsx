// The multimeter's trend chart: Line over the recording's time (window, zoom) or Histogram of its values.
import { clsx } from 'clsx';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import uPlot from 'uplot';
import { dmmBase, dmmLabel, dmmLimits, type dmmScale, type DmmFunc } from '../device';
import { deviceOf, dmmCounts } from './screens';
import { dmmRangeText, fmtStable } from '../format';
import type { TcType } from '../thermocouple';
import { fitLevels, fitTrendZoom, heldIdx, histogram, stepTrendZoom, spanAtLeast, windowExtent, type Span, type ZoomStep } from '../stats';
import { chartKey, dmmPreview, dmmRec, liveReading, liveTrig, shownFunc } from '../dmmlog';
import { axis, legendIn, legendValue, Plot } from '../Plot';
import { decimate, type Trace } from '../recording';
import { NO_TRIG, useDev, type State, type Trig } from '../store';
import { colors } from '../theme';
import { N_, t } from '../i18n';
import { Btn, Panel, Seg, Toggle, useNow } from '../ui';

const WINDOWS = [{ id: 10, label: '10s' }, { id: 60, label: '1m' }, { id: 600, label: '10m' }, { id: 3600, label: '1h' }, { id: 0, label: N_('all') }];
const KINDS = [{ id: 'line' as const, label: N_('Line') }, { id: 'hist' as const, label: N_('Histogram') }];
// A reading holds until the next one: the meter never shows the values a sloped segment would claim.
const STEPPED = uPlot.paths.stepped!({ align: 1 });
const BARS = uPlot.paths.bars!({ size: [0.92, 100] });
export const CLOCK = uPlot.fmtDate('{HH}:{mm}:{ss}');
// uPlot picks the tick step from these (whole seconds: readings come ~3/s) and formats with its
// template table: [min step, format, year, month, day, hour, min, sec, mode]; day shown on change.
const TIME_INCRS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400];
const TIME_FMT: uPlot.Axis.Values = [
  [60, '{HH}:{mm}', null, null, '\n{D}.{MM}', null, null, null, 1],
  [1, '{HH}:{mm}:{ss}', null, null, '\n{D}.{MM}', null, null, null, 1],
];

export type Scale = ReturnType<typeof dmmScale>;

// Armed as the panel shows it: not for conditions of another function, cleared by its first reading.
export const shownArmed = (s: State) => s.armed && liveTrig(s) === s.trig;

export function Trend({ sc }: { sc: Scale }) {
  const recRev = useDev((s) => s.recRev);
  const dstats = useDev((s) => s.dstats);
  const center = useDev((s) => s.reading?.v ?? 0);
  const [kind, setKind] = useState<'line' | 'hist'>('line');
  const win = useDev((s) => s.trendWin);
  const [manual, setManual] = useManualY();
  const legend = useRef<HTMLDivElement>(null);
  const theme = useDev((s) => s.theme);
  const { end, live, x0: w0, x1: w1 } = useTimeWindow(win);
  const { zoomable, zoom, setZoom, x0, x1 } = useZoom(kind === 'line' && !live, w0, w1);
  // `recRev` is the recording's change signal: `dmmRec` itself keeps its identity.
  const trace = useMemo(() => decimate(dmmRec, x0, x1), [recRev, x0, x1]);
  const preview = usePreview(kind === 'line', x0, x1);
  const gaps = useRef(trace.gaps);
  gaps.current = trace.gaps;
  const levels = useLevels(kind, sc, trace, preview, x0, x1, zoomable);
  const width = dstats.lsd || sc.lsd;
  const bins = useMemo(() => (kind === 'hist' ? histogram(dstats.counts, width, center) : []), [kind, dstats, width, center]);
  const hdp = Math.max(0, Math.round(-Math.log10(width / sc.div)));

  // Rebuilt only when the axis format or the theme changes: `sc` is a new object on every reading.
  const opts = useMemo(
    () => ({ ...trendOpts(kind, sc, manual, hdp, zoomable, lineHooks(gaps, levels, setZoom)), legend: legendIn(legend) }),
    [kind, sc.unit, sc.div, sc.dp, sc.lsd, manual, hdp, theme, zoomable, setZoom, levels],
  );
  const data = useMemo<uPlot.AlignedData>(
    () => (kind === 'hist' ? histData(bins) : lineData(trace, preview, end)),
    [kind, bins, trace, preview, end],
  );

  return (
    <Panel
      // The plot's 40 rem cap plus this panel's header and controls (~8 rem): at the cap the spare space goes below Statistics.
      className="@4xl/main:flex @4xl/main:max-h-192 @4xl/main:flex-1 @4xl/main:flex-col"
      title={kind === 'line' ? t('Trend') : t('Distribution')}
      right={
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {/* One trace: clicking the legend must not hide it. */}
          <div ref={legend} data-kind={kind} className="head-legend dmm-legend pointer-events-none font-mono text-xs" />
          <Seg size="xs" value={kind} options={KINDS.map((k) => ({ ...k, label: t(k.label) }))} onChange={setKind} />
          {kind === 'line' && <Seg size="xs" value={win} options={WINDOWS.map((w) => ({ ...w, label: w.id === 0 ? t(w.label) : w.label }))} onChange={(trendWin) => { setZoom(null); useDev.getState().set({ trendWin }); }} />}
        </div>
      }
    >
      <div className="relative @4xl/main:flex @4xl/main:flex-1 @4xl/main:flex-col">
        {/* contain:size: uPlot's canvas (sized from this box) must not count as content, or nothing can shrink. */}
        <Plot opts={opts} data={data} x={kind === 'line' ? [x0, x1] : undefined} className="h-64 @4xl/main:h-auto @4xl/main:min-h-64 @4xl/main:max-h-160 @4xl/main:flex-1 @4xl/main:[contain:size]" />
        <ChartNotes manual={kind === 'line' ? manual : null} trace={trace} x0={x0} x1={x1} sc={sc} top={kind === 'line'} />
        {zoomable && <ZoomButtons view={[x0, x1]} zoomed={zoom !== null} k={(w1 - w0) / (x1 - x0)} onZoom={setZoom} />}
      </div>
      {kind === 'line' ? (
        <YControls manual={manual} setManual={setManual} sc={sc} shown={() => windowExtent(trace.t, trace.v, x0, x1)} />
      ) : (
        <HistNote beyond={bins.some((b) => b.kind !== 'in')} n={dstats.n} />
      )}
    </Panel>
  );
}

// The last reading holds until now: a stepped line ends at its last point, so without this tail HOLD or a slow
// function (large CAP) scrolls the trace out of a short window.
const held = ({ t, v }: Trace, end: number): [number[], (number | null)[]] =>
  v.at(-1) != null && end > t.at(-1)! ? [[...t, end], [...v, v.at(-1)!]] : [t, v];

// [time, recorded, armed preview]: the preview only exists while not logging, so it comes after every recorded
// reading (a lap ends on a gap) and the two concatenate in time order.
function lineData(trace: Trace, preview: Trace | null, end: number): uPlot.AlignedData {
  if (!preview) { const [t, v] = held(trace, end); return [t, v, t.map(() => null)]; }
  const [pt, pv] = held(preview, end);
  return [[...trace.t, ...pt], [...trace.v, ...pt.map(() => null)], [...trace.t.map(() => null), ...pv]];
}

function HistNote({ beyond, n }: { beyond: boolean; n: number }) {
  const count = n.toLocaleString('en');
  return <p className="mt-3 text-[11px] text-muted">{beyond ? t('{n} readings recorded, one bar per display count · amber: beyond ±100 counts.', { n: count }) : t('{n} readings recorded, one bar per display count.', { n: count })}</p>;
}

// [bin value, count inside ±100 counts, count beyond].
const histData = (bins: ReturnType<typeof histogram>): uPlot.AlignedData =>
  [bins.map((b) => b.value), bins.map((b) => (b.kind === 'in' ? b.count : null)), bins.map((b) => (b.kind === 'in' ? null : b.count))];

// The armed preview over the window, while the Line view shows; `previewRev` is its change signal.
function usePreview(line: boolean, x0: number, x1: number) {
  const rev = useDev((s) => s.previewRev);
  return useMemo(() => (line && dmmPreview.length ? decimate(dmmPreview, x0, x1) : null), [line, rev, x0, x1]);
}

const lineHooks = (gaps: RefObject<number[]>, levels: ReturnType<typeof useLevels>, setZoom: (z: Span) => void): uPlot.Hooks.Arrays => ({
  ready: [levels.bind], draw: [gapTicks(gaps), drawLevels(levels.drawn)], setSelect: [selectZoom(setZoom)],
});

type YRange = { lo: number; hi: number };

// A trigger level as the chart draws it.
type Level = { v: number; label: string; start: boolean };
type Drawn = { levels: Level[]; below: number }; // `below`: CSS px kept clear at the top (the zoom buttons)

// The trigger levels on the Line view: drawn only on a chart of the readings they were set in. A level edit
// redraws at once (a stopped chart gets no new data) and fits the Y range unless the user typed one.
function useLevels(kind: 'line' | 'hist', sc: Scale, trace: Trace, preview: Trace | null, x0: number, x1: number, zoomable: boolean) {
  const trig = useDev(liveTrig);
  const key = useDev(chartIdent);
  const shown = kind === 'line' && trig.key === key ? trig : NO_TRIG;
  const fmt = (c: NonNullable<Trig['start']>, start: boolean): Level => {
    const value = fmtIn(c.v, sc);
    const label = start ? (c.above ? t('Start > {value}', { value }) : t('Start < {value}', { value })) : c.above ? t('Stop > {value}', { value }) : t('Stop < {value}', { value });
    return { v: c.v, label, start };
  };
  // Stable for the opts memo: `bind` (uPlot's ready hook) keeps the plot for the redraw.
  const [state] = useState(() => {
    const plot: { current: uPlot | null } = { current: null };
    return { plot, drawn: { current: { levels: [], below: 0 } as Drawn }, bind: (u: uPlot) => { plot.current = u; } };
  });
  state.drawn.current = { levels: [...(shown.start ? [fmt(shown.start, true)] : []), ...(shown.stop ? [fmt(shown.stop, false)] : [])], below: zoomable ? 30 : 0 };
  const labels = state.drawn.current.levels.map((l) => l.label).join('|');
  useEffect(() => { state.plot.current?.redraw(false); }, [state, labels, zoomable]);

  const start = trig.start?.v ?? null, stop = trig.stop?.v ?? null;
  const prev = useRef({ key: trig.key, start, stop });
  useEffect(() => {
    const was = prev.current;
    prev.current = { key: trig.key, start, stop };
    // An edit in the charted function: not a mount, not a function change clearing the trigger, not a direction.
    const edited = (was.key === trig.key || (was.start === null && was.stop === null)) && trig.key === key && (was.start !== start || was.stop !== stop);
    if (!edited) return;
    const s = useDev.getState(), y = s.trendY, mine = y?.key === key;
    if (mine && !y.byTrig) return; // typed by the user: it stays
    const extent = (tr: Trace | null): [number, number] => (tr ? windowExtent(tr.t, tr.v, x0, x1) : [Infinity, -Infinity]);
    const [a, b] = extent(trace), [c, d] = extent(preview);
    const fit = fitLevels([Math.min(a, c), Math.max(b, d)], liveReading(s)?.v ?? null, [start, stop].filter((v) => v !== null), 40 * sc.lsd);
    if (!fit) { if (mine) s.set({ trendY: null }); return; }
    const [lo, hi] = uPlot.rangeNum(...fit, 0.1, true) as [number, number];
    s.set({ trendY: { key, lo, hi, byTrig: true } });
  }, [trig.key, start, stop, key]); // the extent and the range are read at the edit, not followed
  return state;
}

// Each level: a dashed line labelled at its left end, or, outside the Y range, a tag at the top or bottom edge.
const drawLevels = (drawn: RefObject<Drawn>) => (u: uPlot) => {
  const { levels, below } = drawn.current;
  if (!levels.length) return;
  const { ctx, bbox } = u, px = uPlot.pxRatio, c = colors(), { min = 0, max = 0 } = u.scales.y;
  const left = bbox.left + 4 * px, top = bbox.top + below * px, bottom = bbox.top + bbox.height, row = 16 * px;
  const edge = { top: top + 13 * px, bottom: bottom - 5 * px };
  ctx.save();
  ctx.font = `${11 * px}px "Geist Mono Variable", monospace`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.lineWidth = Math.max(1, px);
  for (const l of levels) {
    const color = l.start ? c.success : c.danger;
    const inside = l.v >= min && l.v <= max;
    let y: number, text = l.label;
    if (inside) {
      const at = Math.round(u.valToPos(l.v, 'y', true));
      ctx.strokeStyle = color;
      ctx.setLineDash([6 * px, 4 * px]);
      ctx.beginPath();
      ctx.moveTo(bbox.left, at);
      ctx.lineTo(bbox.left + bbox.width, at);
      ctx.stroke();
      y = at - 4 * px < top + 11 * px ? at + 14 * px : at - 4 * px; // under the line when it runs along the top
    } else if (l.v > max) {
      y = edge.top; edge.top += row; text = `▲ ${text}`;
    } else {
      y = edge.bottom; edge.bottom -= row; text = `▼ ${text}`;
    }
    const w = ctx.measureText(text).width;
    ctx.fillStyle = `${c.plot}d9`;
    ctx.fillRect(left - 2 * px, y - 11 * px, w + 4 * px, 14 * px);
    ctx.fillStyle = color;
    ctx.fillText(text, left, y);
  }
  ctx.restore();
};

// Auto Y, or a manual Min / Max; turning Auto off starts from the range the window shows (`shown`).
function YControls({ manual, setManual, sc, shown }: { manual: YRange | null; setManual: (r: YRange | null) => void; sc: Scale; shown: () => [number, number] }) {
  // `x` is the value typed, `lo`/`hi` the range it makes.
  const setY = (x: number, lo: number, hi: number) => {
    const why = unreadable(x, chartFunc(useDev.getState()));
    if (why) return why;
    if (lo >= hi) return t('Min must be below Max');
    setManual({ lo, hi });
    return null;
  };
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2">
      <div className="w-36"><Toggle label={t('Auto Y')} on={!manual} onChange={(auto) => {
        if (auto) return setManual(null);
        const [lo, hi] = yAuto(...shown(), sc.lsd);
        setManual({ lo, hi });
      }} /></div>
      {manual && <YInput label={t('Min')} v={manual.lo} sc={sc} onCommit={(lo) => setY(lo, lo, manual.hi)} />}
      {manual && <YInput label={t('Max')} v={manual.hi} sc={sc} onCommit={(hi) => setY(hi, manual.lo, hi)} />}
    </div>
  );
}

// An amber tick at the bottom of the plot for each gap (OL, blank, pause): on a wide window a short one
// is narrower than a pixel, so the line's own break can't show it.
const gapTicks = (gaps: RefObject<number[]>) => (u: uPlot) => {
  const { ctx, bbox } = u, dpr = devicePixelRatio, bottom = bbox.top + bbox.height;
  ctx.save();
  ctx.strokeStyle = colors().amber;
  ctx.lineWidth = Math.max(1, dpr);
  ctx.beginPath();
  for (const t of gaps.current) {
    const x = Math.round(u.valToPos(t, 'x', true));
    if (x < bbox.left || x > bbox.left + bbox.width) continue;
    ctx.moveTo(x, bottom);
    ctx.lineTo(x, bottom - 6 * dpr);
  }
  ctx.stroke();
  ctx.restore();
};

// The line view's x window. A bounded one starts at the first reading while it fills (the trace grows
// rightward), then rolls with the clock while a session is live: logging (also when HOLD stops new readings)
// or armed (the wait between Repeat laps shows as a growing gap). Idle, it ends at the last point and an empty
// chart stands still.
function useTimeWindow(win: number) {
  const live = useDev((s) => s.logging || s.armed);
  useDev((s) => s.recRev); // re-read dmmRec when the recording changes
  const now = useNow(live);
  const { first, last } = dmmRec, p0 = dmmPreview.first;
  const end = !live && last !== undefined ? last : Math.max(now, last ?? 0), t0 = Math.min(first ?? end, p0 ?? end);
  const x0 = win ? Math.max(t0, end - win) : t0, x1 = win ? x0 + win : Math.max(end, t0 + 10);
  return { end, live, x0, x1 };
}

// Zoom of the stopped Line view: a span inside the recording, or null for the time window. It ends when the
// view can't zoom (logging, armed, Clear data, Histogram) and on a window pick.
function useZoom(stopped: boolean, w0: number, w1: number) {
  const zoomable = stopped && dmmRec.length > 0;
  const [zoom, setZoom] = useState<Span | null>(null);
  useEffect(() => { if (!zoomable) setZoom(null); }, [zoomable]);
  const [x0, x1] = (zoomable && zoom) || [w0, w1];
  return { zoomable, zoom: zoomable ? zoom : null, setZoom, x0, x1 };
}

// uPlot's drag selection (mouse only) as a zoom. `setScale: false` leaves the x scale to the `x` prop; a click
// (under 2 px) selects nothing.
const selectZoom = (setZoom: (z: Span) => void) => (u: uPlot) => {
  const { left, width } = u.select;
  if (width >= 2) setZoom(fitTrendZoom([u.posToVal(left, 'x'), u.posToVal(left + width, 'x')], dmmRec.first!, dmmRec.last!));
  u.setSelect({ left: 0, top: 0, width: 0, height: 0 }, false);
};

// The zoom on a stopped recording without a mouse (iPad): from the zoom, or the time window shown.
function ZoomButtons({ view, zoomed, k, onZoom }: { view: Span; zoomed: boolean; k: number; onZoom: (z: Span | null) => void }) {
  const step = (s: ZoomStep) => onZoom(stepTrendZoom(view, s, dmmRec.first!, dmmRec.last!));
  return (
    <span className="absolute top-1 left-19 z-10 flex items-center gap-1">
      <Btn onClick={() => step('left')} title={t('Earlier in time')}><ChevronLeft size={13} /></Btn>
      <Btn onClick={() => step('right')} title={t('Later in time')}><ChevronRight size={13} /></Btn>
      <Btn onClick={() => step('out')} title={t('Zoom out')}>−</Btn>
      <Btn onClick={() => step('in')} title={t('Zoom in (or drag across the plot)')}>+</Btn>
      {zoomed && <Btn onClick={() => onZoom(null)} title={t('Back to the time window')}>{t('Reset')}</Btn>}
      {zoomed && <span className="font-mono text-[11px] text-muted">{t('zoom ×{k}', { k: k >= 10 ? Math.round(k) : +k.toPrecision(2) })}</span>}
    </span>
  );
}

// Text over the plot: how to fill an empty chart, and which side of a manual Y range cuts readings off.
function ChartNotes({ manual, trace, x0, x1, sc, top }: { manual: YRange | null; trace: Trace; x0: number; x1: number; sc: Scale; top: boolean }) {
  if (!dmmRec.length) return <EmptyNote sc={sc} top={top} />;
  if (!manual) return null;
  const [lo, hi] = windowExtent(trace.t, trace.v, x0, x1);
  const value = (x: number) => fmtIn(x, sc);
  const label = 'pointer-events-none absolute right-2 z-10 rounded border border-amber/50 bg-panel px-2 py-0.5 font-mono text-[11px] text-amber';
  return (
    <>
      {hi > manual.hi && <span className={clsx(label, 'top-1')}>{t('▲ above range: {value}', { value: value(hi) })}</span>}
      {lo < manual.lo && <span className={clsx(label, 'bottom-14')}>{t('▼ below range: {value}', { value: value(lo) })}</span>}
    </>
  );
}

const fmtIn = (x: number, sc: Scale) => Object.values(dmmRangeText(x, sc)).join(' '); // chart text: the axis's unit

// An empty chart names the start control as it reads now, or, armed, the condition it waits for.
// Armed in the Line view it sits at the top, clear of the preview.
function EmptyNote({ sc, top }: { sc: Scale; top: boolean }) {
  const logging = useDev((s) => s.logging);
  const armed = useDev(shownArmed);
  const start = useDev((s) => liveTrig(s).start);
  if (logging) return null;
  const text = armed && start
    ? (start.above ? t('Waiting for the start condition: above {value}', { value: fmtIn(start.v, sc) }) : t('Waiting for the start condition: below {value}', { value: fmtIn(start.v, sc) }))
    : start ? t('Press "Arm" to chart readings and collect statistics') : t('Press "Start logging" to chart readings and collect statistics');
  return (
    <div className={clsx('pointer-events-none absolute inset-0 z-10 flex justify-center pr-3 pb-6 pl-18', armed && start && top ? 'items-start pt-2' : 'items-center')}>
      <p className="rounded-md border border-border bg-panel px-3 py-2 text-center text-sm text-muted">{text}</p>
    </div>
  );
}

// Null when the meter can read `x` in that function, else why not (dmmLimits). The top range is known
// only for the live function; a chart of another one is checked without it.
export function unreadable(x: number, { func, tc }: { func: DmmFunc; tc: TcType | null }): string | null {
  const s = useDev.getState(), live = shownFunc(s);
  const top = live.func === func && live.tc === tc && s.ranges.length ? Math.max(...s.ranges) : null;
  const [lo, hi] = dmmLimits(func, top, dmmCounts(deviceOf(s)), tc, s.fahrenheit, s.dmm.rel);
  if (x >= lo && x <= hi) return null;
  const unit = dmmBase(func, s.fahrenheit);
  const f = (v: number) => (unit.startsWith('°') ? `${Math.round(v)} ${unit}` : fmtStable(v, unit, 4).text);
  return s.dmm.rel ? t('{func} reads {lo} … {hi} (REL)', { func: dmmLabel(func, tc), lo: f(lo), hi: f(hi) }) : t('{func} reads {lo} … {hi}', { func: dmmLabel(func, tc), lo: f(lo), hi: f(hi) });
}

const chartFunc = (s: State) => (s.recorded ? { func: s.recorded.func, tc: s.recorded.tc ?? null } : shownFunc(s));
// The readings the chart shows: the recorded ones, or with none the shown function's.
const chartIdent = (s: State) => {
  const { func, tc } = chartFunc(s);
  return chartKey(func, s.recorded?.fahrenheit ?? s.fahrenheit, tc);
};

// The manual Y range is in one unit: a chart of another function or unit drops back to auto.
function useManualY() {
  const key = useDev(chartIdent);
  const y = useDev((s) => s.trendY);
  return [y?.key === key ? y : null, (r: YRange | null) => useDev.getState().set({ trendY: r && { key, ...r } })] as const;
}

// Never narrower than ±20 counts.
const yAuto = (mn: number, mx: number, lsd: number) => uPlot.rangeNum(...spanAtLeast(mn, mx, 40 * lsd), 0.1, true) as [number, number];

// Line: time axis, x window set by Plot's `x`; Histogram: ordinal x over the bin values.
function trendOpts(kind: 'line' | 'hist', sc: Scale, manual: YRange | null, hdp: number, zoomable: boolean, hooks: uPlot.Hooks.Arrays): Omit<uPlot.Options, 'width' | 'height'> {
  const cursor = { y: false, drag: { x: false } }, c = colors();
  // A histogram bin; the edge ones (series 2) hold everything beyond the window: ≤ / ≥ their value.
  const bin = (u: uPlot, v: number) => {
    const i = u.data[0].indexOf(v), edge = u.data[2][i] != null ? (i === 0 ? '≤' : '≥') : '';
    return edge + (v / sc.div).toFixed(hdp);
  };
  if (kind === 'hist') return {
    cursor,
    scales: { x: { time: false, distr: 2 }, y: { range: { min: { pad: 0, soft: 0, mode: 1 }, max: { pad: 0.1, soft: 0, mode: 3 } } } },
    axes: [
      { ...axis(), values: (u, t) => t.map((v) => bin(u, v)) },
      { ...axis(), size: 56 },
    ],
    series: [
      { label: t('Value'), value: (u, v) => (v == null ? '—' : `${bin(u, v)} ${sc.unit}`) },
      { label: t('Count'), value: legendValue(String), stroke: c.accent, fill: `${c.accent}99`, paths: BARS, points: { show: false } },
      { label: t('Beyond'), value: legendValue(String), stroke: c.amber, fill: `${c.amber}b3`, paths: BARS, points: { show: false } },
    ],
  };
  return {
    hooks,
    // The value under the cursor is the one the stepped line shows there, with that reading's time.
    cursor: { ...cursor, drag: { x: zoomable, setScale: false }, dataIdx: (u, _series, near, x) => heldIdx(u.data[0], near, x) },
    scales: {
      x: { time: true, auto: false },
      y: { range: manual ? [manual.lo, manual.hi] : (_u, mn, mx) => yAuto(mn, mx, sc.lsd) },
    },
    axes: [
      { ...axis(), space: 70, incrs: TIME_INCRS, values: TIME_FMT },
      { ...axis(), size: 70, values: (_u, t) => t.map((v) => (v == null ? '' : (v / sc.div).toFixed(sc.dp))) },
    ],
    series: [
      { label: t('Time'), value: legendValue((t) => CLOCK(new Date(t * 1000))) },
      { label: t('Value'), value: legendValue((v) => `${(v / sc.div).toFixed(sc.dp)} ${sc.unit}`), stroke: c.accent, width: 1.5, fill: `${c.accent}14`, paths: STEPPED, points: { show: false } },
      { label: t('Waiting'), value: legendValue((v) => `${(v / sc.div).toFixed(sc.dp)} ${sc.unit}`), stroke: `${c.accent}73`, width: 1.5, paths: STEPPED, points: { show: false } },
    ],
  };
}

// Typed in the display unit; an unparseable value, or one onCommit refuses (returning why), snaps back
// to the current one with a note. The field shows rounded text, so left untouched it commits nothing.
export function YInput({ label, v, sc, onCommit, disabled }: { label: string; v: number; sc: Scale; onCommit: (x: number) => string | null; disabled?: boolean }) {
  const shown = (v / sc.div).toFixed(sc.dp);
  const [note, setNote] = useState<string | null>(null);
  return (
    <label className="flex items-center gap-2 text-xs">
      <span className="text-muted">{label}</span>
      <input
        key={shown}
        type="number"
        step={10 ** -sc.dp}
        defaultValue={shown}
        disabled={disabled}
        onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
        onBlur={(e) => {
          const x = e.target.value.trim() === '' ? NaN : +e.target.value * sc.div;
          if (e.target.validity.badInput) setNote(t('Not a number'));
          else if (e.target.value !== shown && Number.isFinite(x)) setNote(onCommit(x));
          else setNote(null);
          e.target.value = shown;
        }}
        className="w-24 rounded border border-border bg-canvas px-2 py-1 text-right font-mono disabled:opacity-40"
      />
      <span className="text-muted">{sc.unit}</span>
      {note && <span role="alert" className="text-[11px] text-danger">{note}</span>}
    </label>
  );
}
