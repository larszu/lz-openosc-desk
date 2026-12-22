import { FileSpreadsheet, ImageDown, Loader2, Play, Square } from 'lucide-react';
import { clsx } from 'clsx';
import { useEffect, useMemo, useReducer, useRef, useState, type ReactNode, type RefObject } from 'react';
import uPlot from 'uplot';
import { BODE_COUNTS, BODE_PPD, BODE_STARTS, bodeRangeError, bodeSlow, bodeSweepPlan } from '../device';
import { bodeSineMax, bodeSineText, bodeTime, useDevice } from './screens';
import { fmtHz, parseHz } from '../format';
import { bodeResults, normalise, unwrapPhase, wrap180, type BodePt, type BodeResults } from '../bodeMath';
import type { BodeKey, RefPt } from '../bodeRefs';
import { spanAtLeast } from '../stats';
import * as io from '../io';
import { N_, t } from '../i18n';
import { axis, bindPair, drawMarks, legendIn, legendValue, Plot, type Mark } from '../Plot';
import { useDev, type BodeRan, type Theme } from '../store';
import { colors } from '../theme';
import { Btn, Panel, Refusal, Row, Seg, Select, SIDE, SiField, SPLIT, Stat, useNow } from '../ui';
import { cellText, sweepCells, sweepCsv, type Cell } from './bodeText';
import { ExportMenu, type ExportItem } from './exports';
import { savePng, type PngRow } from './png';
import { clock, DASH_NAME, drawRefs, RefChips, refLine, RefsMenu, widenScales, type RefLine } from './BodeRefs';

// What the chart shows: y scales, axes and series (built when the theme or cursors change), the data (x first), the
// dotted marks (f0/f1/f2, a resonance) and a cursor's readout text. Sweep's is here, Impedance's in BodeImpedance.tsx.
// `vScale`: the scale refs' values draw on; `tag`: after the title (normalised, restored).
export type ChartSpec = {
  id: string; title: string; tag: string; vScale: string; scales: uPlot.Scales; axes: () => uPlot.Axis[]; series: () => uPlot.Series[];
  data: uPlot.AlignedData; marks: { f: number | null | undefined; label: string }[];
  point: (i: number) => string; delta?: (a: number, b: number) => string;
  hover?: string; // set: with cursors off, a line under the chart reads `point` of the hovered point, else this
};

const asBode = (pts: RefPt[]): BodePt[] => pts.map((p) => ({ f: p.f, db: p.v, ph: p.ph }));
const asRef = (pts: BodePt[]): RefPt[] => pts.map((p) => ({ f: p.f, v: p.db, ph: p.ph }));

// Normalised to R1/R2: the live result and the other ref minus it; results, cursors and exports follow, the Points
// tile keeps the measured count.
export function Bode() {
  const points = useDev((s) => s.bode.points), ran = useDev((s) => s.bode.ran.points), restored = useDev((s) => s.bodeRestored.points);
  const slots = useDev((s) => s.bodeSaved.refs.points), norm = useDev((s) => s.bodeNorm);
  const nref = norm === null ? null : slots[norm];
  const raw = useMemo(() => continuous(points), [points]);
  const pts = useMemo(() => (nref ? continuous(normalise(raw, nref.pts)) : raw), [raw, nref]);
  const res = useMemo(() => bodeResults(pts), [pts]);
  const tag = [nref && t('normalised to R{n}', { n: norm! + 1 }), restored && t('from {time}', { time: clock(restored) })].filter(Boolean).join(' · ');
  const spec = useMemo(() => sweepSpec(pts, res, tag), [pts, res, tag]);
  const lines = useMemo(() => ([0, 1] as const).flatMap((i) => {
    const r = slots[i];
    return !r || i === norm ? [] : [refLine(r, i, nref ? asRef(continuous(normalise(asBode(r.pts), nref.pts))) : r.pts)];
  }), [slots, norm, nref]);
  const keep = useMemo(() => (raw.length ? asRef(raw) : null), [raw]);
  const stem = nref ? `bode-norm-R${norm! + 1}` : 'bode';
  return (
    <BodeView spec={spec} exports={{ stem, ran, csv: () => io.downloadCsv(stem, [sweepCsv(pts)]), cells: (planned) => sweepCells(res, points.length, planned) }}
      compare={{ wk: 'points', keep, lines, norm: true }} wiring={<SweepWiring />} limits={SWEEP_LIMITS} />
  );
}

// A workspace's exports: the CSV, the file name stem (the PNG's too), its result tiles as cells (on screen and in the
// PNG), the plan its result was swept with and an optional setting the PNG names (Impedance's R).
type BodeExports = { stem: string; csv: () => void; cells: (planned: number) => Cell[]; ran?: BodeRan; note?: string };
// The workspace's refs: which slots (`wk`), the live result as a ref for Keep, the lines drawn, normalise offered.
type BodeCompare = { wk: BodeKey; keep: RefPt[] | null; lines: RefLine[]; norm?: boolean };
type ExportFmt = 'csv' | 'png';
const EXPORTS: ExportItem<ExportFmt>[] = [
  { fmt: 'csv', Icon: FileSpreadsheet, label: 'CSV', hint: N_('Measured points, for a spreadsheet') },
  { fmt: 'png', Icon: ImageDown, label: 'PNG', hint: N_('Chart as shown, with the settings and results') },
];

// The layout both Bode workspaces share: chart, results, the sweep settings (shared too), limits and wiring.
// `field`: a workspace's own setting under the sweep's (Impedance's R); `below`: its lines under the tiles.
// `limits`: its notes after the sine ceiling.
export function BodeView({ spec, exports, compare, limits, wiring, field, below }: {
  spec: ChartSpec; exports: BodeExports; compare: BodeCompare; limits: string[]; wiring: ReactNode; field?: ReactNode; below?: ReactNode;
}) {
  const b = useDev((s) => s.bode);
  const patch = useDev((s) => s.patch);
  const dev = useDevice();
  const via = useDev((s) => s.via);
  const amp = useDev((s) => s.gen.amp);
  const sineMax = bodeSineMax(dev, amp); // same ceiling as io.bodeSweep
  const { start, stop, custom, ppd, count } = b;
  const plan = useMemo(() => bodeSweepPlan({ start, stop, custom, ppd, count }, sineMax), [start, stop, custom, ppd, count, sineMax]);
  const plot = useRef<uPlot | null>(null); // set by ResponseChart while its chart exists: the PNG's canvas
  const cur = useRef<Cur>({ a: 0, b: Math.max(0, spec.data[0].length - 1), drag: null }); // A first, B last
  const cursors = useDev((s) => s.bodeCursors);
  const cells = exports.cells(exports.ran?.n ?? plan.length); // the result's own plan; before any sweep, the one set

  const set = (p: Partial<typeof b>) => patch('bode', p);
  const startOpts = BODE_STARTS.map((f) => ({ id: f, label: fmtHz(f, true) }));
  const stopOpts = stopList(sineMax);
  const [note, setNote] = useState<string | null>(null);
  // Checked live too: on the ZT706S a higher amplitude lowers the ceiling under a custom Stop.
  const rangeError = bodeRangeError(b.start, Math.min(b.stop, sineMax));

  // A typed end that would break the range is refused (the field shows the old value again); a Stop
  // over the ceiling is capped to it.
  const commitEnd = (end: 'start' | 'stop', text: string) => {
    const typed = parseHz(text);
    if (typed === null) return setNote(t('"{text}" is not a frequency: try 25, 2.5k or 150 kHz.', { text: text.trim() }));
    const f = end === 'stop' ? Math.min(typed, sineMax) : typed;
    const next = { start: b.start, stop: b.stop, [end]: f };
    const bad = bodeRangeError(next.start, Math.min(next.stop, sineMax));
    setNote(bad ?? (f < typed ? t('Stop is limited to {max}, the sine ceiling.', { max: fmtHz(sineMax) }) : null));
    if (!bad) set({ [end]: f });
  };
  // Back to presets: the preset at or under Start and the stop at or over Stop, so the span only widens.
  const pickRange = (custom: boolean) => {
    setNote(null);
    if (custom) return set({ custom });
    const start = startOpts.findLast((o) => o.id <= b.start)?.id ?? startOpts[0].id;
    set({ custom, start, stop: stopOpts.find((o) => o.id >= b.stop)?.id ?? sineMax });
  };

  // The chart as on screen, then the range and plan, the series in their colours, the tiles and the cursor readout.
  const saveChart = () => {
    const u = plot.current;
    if (!u) return;
    const c = colors(), f = spec.data[0];
    // The plan the shown result was swept with, not the settings now; without one (none recorded), what was measured.
    const r = exports.ran ?? { start: f[0], stop: f[f.length - 1], n: f.length, ppd: null };
    const rows: PngRow[] = [
      { parts: [`${t(spec.title)}${spec.tag ? ` · ${spec.tag}` : ''}`, `${fmtHz(r.start, true)} – ${fmtHz(r.stop, true)}`, r.ppd ? t('{n} points / decade', { n: r.ppd }) : t('{n} points', { n: r.n }), ...(exports.note ? [exports.note] : [])], sep: ' · ', color: c.muted },
      ...spec.series().map((s) => ({ parts: [String(s.label)], sep: ' ', color: String(s.stroke) })),
      { parts: cells.map(cellText), sep: '   ', color: c.axis },
    ];
    if (compare.lines.length) rows.push({ parts: compare.lines.map((l) => `R${l.i + 1} (${t(DASH_NAME[l.i])}) · ${l.source}`), sep: '   ', color: c.muted });
    if (cursors && spec.data[0].length) rows.push({ parts: cursorParts(spec, cur.current).map(([k, v]) => `${k} ${v}`), sep: '   ', color: c.accent });
    savePng([u.ctx.canvas], rows, c.plot, `${exports.stem}-${Date.now()}.png`);
  };

  return (
    <div className={`${SPLIT} @[77rem]/main:grid-cols-[1fr_320px]`}>
      <div className="min-w-0 space-y-4">
        <ResponseChart spec={spec} lines={compare.lines} plot={plot} cur={cur} progress={b.running ? b.progress : null} slow={b.at !== null && bodeSlow(b.at) ? b.at : null} />
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {cells.map((c) => <Stat key={c.label} label={c.label} value={c.value} tone={c.tone} />)}
        </div>
        {below}
      </div>

      <aside className={`space-y-4 ${SIDE}`}>
        <Panel title={t("Sweep")}>
          <div className="space-y-3">
            {/* A sweep runs the plan it started with: Stop it to change the plan. */}
            <fieldset disabled={b.running} className="space-y-3 disabled:opacity-40">
              <Row label={t('Range')}><Seg size="xs" value={b.custom ? 'CUSTOM' : 'PRESET'} options={[{ id: 'PRESET', label: t('Presets') }, { id: 'CUSTOM', label: t('Custom') }]} onChange={(v) => pickRange(v === 'CUSTOM')} /></Row>
              {b.custom ? (
                <>
                  <Row label={t("Start")}><SiField label={t("Start frequency")} value={b.start} fmt={fmtHz} onCommit={(t) => commitEnd('start', t)} className={FIELD} /></Row>
                  <Row label={t("Stop")}><SiField label={t("Stop frequency")} value={b.stop} fmt={fmtHz} onCommit={(t) => commitEnd('stop', t)} className={FIELD} /></Row>
                </>
              ) : (
                <>
                  <Row label={t('Start')}><Select label={t('Start frequency')} value={b.start} options={startOpts} onChange={(start) => set({ start })} /></Row>
                  <Row label={t('Stop')}><Select label={t('Stop frequency')} value={b.stop} options={stopOpts} onChange={(stop) => set({ stop })} /></Row>
                </>
              )}
              <Refusal text={note ?? rangeError} />
              {b.custom
                ? <Row label={t("Points")}><Select label={t("Points in the range")} value={b.count} options={BODE_COUNTS.map((n) => ({ id: n, label: String(n) }))} onChange={(count) => set({ count })} /></Row>
                : <Row label={t("Points / decade")}><Select label={t("Points per decade")} value={b.ppd} options={BODE_PPD.map((n) => ({ id: n, label: String(n) }))} onChange={(ppd) => set({ ppd })} /></Row>}
              {field}
            </fieldset>
            <Row label={t('Est. time')}><span className="font-mono">~{etaText(bodeTime(dev, plan, via))}</span></Row>
            <RunButton running={b.running} stopping={b.stopping} blocked={rangeError !== null} />
            <ExportMenu id="bode-export" title={t('Save the points or the chart')} wide disabled={!spec.data[0].length || b.running}
              items={EXPORTS.map((e) => ({ ...e, hint: t(e.hint) }))}
              onExport={(fmt) => (fmt === 'csv' ? exports.csv() : saveChart())} />
            <RefsMenu wk={compare.wk} keep={compare.keep} norm={compare.norm} />
          </div>
        </Panel>

        <Panel title={t('Accuracy and limits')}>
          <ul className="list-disc space-y-1 pl-4 text-[11px] text-muted">
            {[bodeSineText(dev, amp), ...limits.map((l) => t(l))].map((line) => <li key={line}>{line}</li>)}
          </ul>
        </Panel>

        <Panel title={t("Wiring")}>{wiring}</Panel>

        <p className="px-1 text-[11px] text-muted">{t("The device's own Bode analyzer can't run in Remote; this sweep drives the generator and scope from the browser.")}</p>
      </aside>
    </div>
  );
}

export const FIELD = 'w-28 rounded-md border border-border bg-canvas px-2 py-1 text-right font-mono text-xs tabular-nums outline-none focus:border-accent';

function SweepWiring() {
  return (
    <svg viewBox="0 0 280 120" className="w-full text-muted" fill="none" stroke="currentColor" strokeWidth="1.5">
      <rect x="8" y="42" width="56" height="36" rx="4" />
      <text x="36" y="64" textAnchor="middle" fill="currentColor" stroke="none" fontSize="11">GEN</text>
      <rect x="130" y="42" width="56" height="36" rx="4" className="stroke-accent" />
      <text x="158" y="64" textAnchor="middle" className="fill-accent" stroke="none" fontSize="11">DUT</text>
      <path d="M64 60 H130" />
      <path d="M96 60 V20 H244" className="stroke-ch1" />
      <path d="M186 60 H244" className="stroke-ch2" />
      <circle cx="96" cy="60" r="3" fill="currentColor" />
      <text x="250" y="24" className="fill-ch1" stroke="none" fontSize="11">CH1</text>
      <text x="250" y="64" className="fill-ch2" stroke="none" fontSize="11">CH2</text>
      <text x="8" y="108" fill="currentColor" stroke="none" fontSize="10">{t('CH1 = DUT input · CH2 = DUT output')}</text>
    </svg>
  );
}

// Stopping takes a moment: the point in progress ends, then the generator and scope are restored.
function RunButton({ running, stopping, blocked }: { running: boolean; stopping: boolean; blocked: boolean }) {
  if (!running) return <Btn tone="accent" className="w-full py-2" disabled={blocked} onClick={() => void io.bodeSweep()}><Play size={13} /> {t('Run sweep')}</Btn>;
  return (
    <Btn tone="danger" className="w-full py-2" disabled={stopping} onClick={io.bodeStop}>
      <Square size={13} /> {stopping ? t('Stopping…') : t('Stop sweep')}
    </Btn>
  );
}

type Point = BodePt;
// A/B cursor lines as point indices (a line keeps its point as the sweep appends), clamped when read.
type Cur = { a: number; b: number; drag: 'a' | 'b' | null };
const at = (i: number, n: number) => Math.min(i, n - 1);
// uPlot's posToIdx snaps a dragged line to the nearest measured point.
const bindIdx = (u: uPlot, cur: Cur, moved: () => void) =>
  bindPair(u, cur, (k) => u.valToPos(u.data[0][at(cur[k], u.data[0].length)], 'x'), (k, x) => { cur[k] = u.posToIdx(x); }, moved);

// The x window of the plot just destroyed. A theme change rebuilds the plot for its colours, so only
// that rebuild takes a drag-zoom over; toggling the cursors still starts from the full range.
type Zoom = { theme: Theme; min?: number; max?: number };
function restoreZoom(u: uPlot, z: Zoom | null, theme: Theme) {
  if (z && z.theme !== theme && z.min != null && z.max != null) u.setScale('x', { min: z.min, max: z.max });
}

// The gain/phase chart. uPlot's live legend sits in the panel header: the hovered point's values.
// f0/f1/f2 tags and the A/B lines are painted by uPlot's draw hook; A/B are dragged on uPlot's overlay.
function ResponseChart({ spec, lines, plot, cur, progress, slow }: {
  spec: ChartSpec; lines: RefLine[]; plot: RefObject<uPlot | null>; cur: RefObject<Cur>; progress: number | null; slow: number | null;
}) {
  const legend = useRef<HTMLDivElement>(null);
  const cursors = useDev((s) => s.bodeCursors);
  const theme = useDev((s) => s.theme);
  const setView = useDev((s) => s.set);
  const zoom = useRef<Zoom | null>(null);
  const n = spec.data[0].length;
  const marks = useRef(spec.marks); // read by the draw hook, so new results need no plot rebuild
  const onMove = useRef(() => {}); // the readout re-renders on a drag (set by CursorReadout)
  const hover = useRef<HTMLDivElement>(null), latest = useRef(spec); // hover text: written by uPlot, no React render
  useEffect(() => { latest.current = spec; }, [spec]);
  useEffect(() => { marks.current = spec.marks; plot.current?.redraw(false); }, [spec.marks]);
  const refs = useRef(lines); // read by the draw hook and the y ranges: new refs rescale without a plot rebuild
  useEffect(() => { refs.current = lines; const u = plot.current; if (u) u.setData(u.data); }, [lines]);
  const toggle = (on: boolean) => {
    cur.current = { a: 0, b: Math.max(0, n - 1), drag: null };
    setView({ bodeCursors: on });
  };
  const opts = useMemo<Omit<uPlot.Options, 'width' | 'height'>>(() => ({
    legend: legendIn(legend),
    cursor: { y: false, drag: { x: !cursors } }, // with cursors on, a drag moves a line instead of zooming
    hooks: {
      ready: [(u) => { plot.current = u; restoreZoom(u, zoom.current, theme); if (cursors) bindIdx(u, cur.current, () => onMove.current()); }],
      draw: [(u) => drawRefs(u, refs.current, spec.vScale), (u) => drawMarks(u, [...marks.current.map((m) => ({ x: m.f, label: m.label })), ...cursorMarks(u, cursors ? cur.current : null)])],
      setCursor: [(u) => {
        const s = latest.current, i = u.cursor.idx;
        if (hover.current) hover.current.textContent = i == null ? (s.hover ?? '') : s.point(i);
      }],
      destroy: [(u) => { zoom.current = { theme, min: u.scales.x.min, max: u.scales.x.max }; plot.current = null; }],
    },
    scales: widenScales({ x: { time: false, distr: 3, log: 10 }, ...spec.scales }, spec.vScale, refs),
    axes: [{ ...axis(), values: (_u, t) => t.map((v) => (v == null ? '' : fmtHz(v, true))) }, ...spec.axes()],
    series: [{ label: 'f', value: legendValue(fmtHz) }, ...spec.series()],
  }), [cursors, theme, spec.id]); // a spec's axes and series depend on the theme only
  const right = (
    <div className="flex flex-wrap items-center justify-end gap-3">
      <RefChips lines={lines} />
      <div ref={legend} className="head-legend font-mono text-xs" />
      <Seg size="xs" value={cursors ? 'ON' : 'OFF'} options={[{ id: 'OFF', label: t('No cursors') }, { id: 'ON', label: t('Cursors A B') }]} onChange={(v) => toggle(v === 'ON')} />
    </div>
  );
  return (
    <Panel title={spec.tag ? `${t(spec.title)} · ${spec.tag}` : t(spec.title)} right={right}>
      <Plot opts={opts} data={spec.data} className={clsx('h-[clamp(300px,52vh,620px)]', cursors && 'cursor-ew-resize')} />
      {cursors && <CursorReadout spec={spec} cur={cur} onMove={onMove} />}
      {!cursors && spec.hover && <div ref={hover} className="mt-2 font-mono text-xs tabular-nums text-muted">{spec.hover}</div>}
      {progress !== null && (
        <div className="mt-3 h-1 overflow-hidden rounded-full bg-surface">
          <div className="h-full bg-accent transition-all" style={{ width: `${progress * 100}%` }} />
        </div>
      )}
      {slow !== null && <SlowPoint key={slow} f={slow} />}
    </Panel>
  );
}

// A ≤ 10 Hz point takes seconds with nothing else on screen moving: the count shows the sweep is alive.
// Keyed on the frequency, so each point counts from 0.
function SlowPoint({ f }: { f: number }) {
  const dev = useDevice();
  const via = useDev((s) => s.via);
  const now = useNow(), [t0] = useState(now);
  return (
    <p className="mt-2 flex items-center gap-1.5 text-xs text-muted">
      <Loader2 size={12} className="animate-spin" />
      {t('Measuring {f} · slow signal: {s} s of ~{eta}', { f: fmtHz(f, true), s: Math.floor(now - t0), eta: etaText(bodeTime(dev, [f], via)) })}
    </p>
  );
}

const cursorMarks = (u: uPlot, cur: Cur | null): Mark[] => {
  const f = u.data[0], n = f.length;
  return cur && n ? [{ x: f[at(cur.a, n)], label: 'A', solid: true }, { x: f[at(cur.b, n)], label: 'B', solid: true }] : [];
};

// A, B and, where the spec has one, B − A. Re-renders on a drag tick only.
function CursorReadout({ spec, cur, onMove }: { spec: ChartSpec; cur: RefObject<Cur>; onMove: RefObject<() => void> }) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => { onMove.current = tick; }, [onMove]);
  if (!spec.data[0].length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 font-mono text-xs tabular-nums">
      {cursorParts(spec, cur.current).map(([k, v]) => <span key={k}><b className={k === 'A' || k === 'B' ? 'text-accent' : 'text-muted'}>{k}</b> {v}</span>)}
    </div>
  );
}

// A, B and, where the spec has one, B − A: the readout under the chart and the PNG's cursor row. Needs a point.
function cursorParts(spec: ChartSpec, cur: Cur): [string, string][] {
  const n = spec.data[0].length, a = at(cur.a, n), b = at(cur.b, n);
  const parts: [string, string][] = [['A', spec.point(a)], ['B', spec.point(b)]];
  if (spec.delta) parts.push(['Δ B−A', spec.delta(a, b)]);
  return parts;
}

const sign = (v: number) => (v < 0 ? '-' : '+');
const signed = (v: number) => `${sign(v)}${Math.abs(v).toFixed(1)}`;

// The phase half of both Bode charts (scale 'ph', right axis, dashed CH2 colour); spread into a spec.
export const PHASE = {
  scales: { ph: { range: (_u, mn, mx) => spanAtLeast(mn, mx, 90) } } satisfies uPlot.Scales,
  axis: (): uPlot.Axis => ({ ...axis(), scale: 'ph', side: 1, size: 48, grid: { show: false }, values: (_u, t) => t.map((v) => (v == null ? '' : `${v}°`)) }),
  series: (): uPlot.Series => ({ label: t('Phase'), scale: 'ph', stroke: colors().ch[1], width: 1.5, dash: [6, 4], points: { size: 3 }, value: legendValue((v) => `${v.toFixed(1)}°`) }),
};

// Gain and phase; f0/f1/f2 marked; the B − A difference is the meter's BodeDelta (phase difference wrapped).
const sweepSpec = (pts: Point[], res: BodeResults, tag: string): ChartSpec => ({
  id: 'sweep', title: N_('Frequency response'), tag, vScale: 'db',
  scales: { db: { range: (_u, mn, mx) => spanAtLeast(mn, mx, 6) }, ...PHASE.scales },
  axes: () => [{ ...axis(), scale: 'db', size: 64, values: (_u, t) => t.map((v) => (v == null ? '' : `${v} dB`)) }, PHASE.axis()],
  series: () => [
    { label: t('Gain CH2/CH1'), scale: 'db', stroke: colors().ch[0], width: 2, points: { size: 4 }, value: legendValue((v) => `${v.toFixed(2)} dB`) },
    PHASE.series(),
  ],
  data: [pts.map((p) => p.f), pts.map((p) => p.db), pts.map((p) => p.ph)],
  marks: [{ f: res.centre?.f, label: 'f0' }, { f: res.f1, label: 'f1' }, { f: res.f2, label: 'f2' }],
  point: (i) => `${fmtHz(pts[i].f, true)} · ${pts[i].db.toFixed(2)} dB · ${pts[i].ph.toFixed(1)}°`,
  delta: (i, j) => {
    const a = pts[i], b = pts[j], df = b.f - a.f;
    return `${sign(df)}${fmtHz(Math.abs(df), true)} · ${sign(b.db - a.db)}${Math.abs(b.db - a.db).toFixed(2)} dB · ${signed(wrap180(b.ph - a.ph))}°`;
  },
});

// Round stops below the sine ceiling, then the ceiling itself, so the highest frequency is selectable.
const stopList = (max: number) =>
  [...[1000, 10_000, 100_000, 300_000, 1e6, 3e6].filter((f) => f < max), max].map((f) => ({ id: f, label: f === max ? t('{f} (max)', { f: fmtHz(f, true) }) : fmtHz(f, true) }));

const etaText = (s: number) => (s < 90 ? `${Math.ceil(s)} s` : `${Math.ceil(s / 60)} min`);

// Phase continuous across points everywhere it's shown or exported (stored wrapped, as measured).
// Sorted by measured frequency first: the generator rounds each request to its timer (~0.02 % steps at
// 40 kHz on a ZT703S), so on a narrow custom span neighbours can swap or coincide, and uPlot needs x in order.
export function continuous(points: Point[]): Point[] {
  const sorted = points.toSorted((a, b) => a.f - b.f);
  const ph = unwrapPhase(sorted.map((p) => p.ph));
  return sorted.map((p, i) => ({ ...p, ph: ph[i] }));
}

// Measured on a ZT703S (0.21.14) with both probes on the generator and on an RC low-pass.
const SWEEP_LIMITS = [
  N_('About ±0.5 dB and ±1° down to −40 dB; the device\'s Scope calibration → Gain → Match to other channel improves it.'),
  N_('AC coupled: no DC gain. 1 Hz takes about 20 s per point.'),
  N_('Margins assume CH2/CH1 is an open-loop gain: meaningless for a filter.'),
  N_('A narrow peak can fall between points: raise points / decade.'),
];

