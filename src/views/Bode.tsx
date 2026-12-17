import { Download, Loader2, Play, Square } from 'lucide-react';
import { clsx } from 'clsx';
import { useEffect, useMemo, useReducer, useRef, useState, type ReactNode, type RefObject } from 'react';
import uPlot from 'uplot';
import { BODE_COUNTS, BODE_PPD, BODE_STARTS, bodeEta, bodeMaxHz, bodeRangeError, bodeSlow, bodeSweepPlan } from '../device';
import { fmtHz, parseHz } from '../format';
import { bodeResults, unwrapPhase, wrap180, type BodePt, type BodeResults } from '../bodeMath';
import { spanAtLeast } from '../stats';
import * as io from '../io';
import { N_, t } from '../i18n';
import { axis, bindPair, drawMarks, legendIn, legendValue, Plot, type Mark } from '../Plot';
import { useDev, type Theme } from '../store';
import { colors } from '../theme';
import { Btn, Panel, Refusal, Row, Seg, Select, SIDE, SiField, SPLIT, Stat, useNow } from '../ui';

// What the chart shows: y scales, axes and series (built when the theme or cursors change), the data (x first), the
// dotted marks (f0/f1/f2, a resonance) and a cursor's readout text. Sweep's is here, Impedance's in BodeImpedance.tsx.
export type ChartSpec = {
  id: string; title: string; scales: uPlot.Scales; axes: () => uPlot.Axis[]; series: () => uPlot.Series[];
  data: uPlot.AlignedData; marks: { f: number | null | undefined; label: string }[];
  point: (i: number) => string; delta?: (a: number, b: number) => string;
  hover?: string; // set: with cursors off, a line under the chart reads `point` of the hovered point, else this
};

export function Bode() {
  const points = useDev((s) => s.bode.points);
  const pts = useMemo(() => continuous(points), [points]);
  const res = useMemo(() => bodeResults(pts), [pts]);
  const spec = useMemo(() => sweepSpec(pts, res), [pts, res]);
  return (
    <BodeView spec={spec} onExport={() => exportCsv(pts)} wiring={<SweepWiring />}
      results={(planned) => <Results pts={pts} res={res} planned={planned} />} limits={SWEEP_LIMITS} />
  );
}

// The layout both Bode workspaces share: chart, results, the sweep settings (shared too), limits and wiring.
// `field`: a workspace's own setting under the sweep's (Impedance's R). `limits`: its notes after the sine ceiling.
export function BodeView({ spec, results, limits, wiring, field, onExport }: {
  spec: ChartSpec; results: (planned: number) => ReactNode; limits: string[]; wiring: ReactNode; field?: ReactNode; onExport: () => void;
}) {
  const b = useDev((s) => s.bode);
  const patch = useDev((s) => s.patch);
  const model = useDev((s) => s.model);
  const via = useDev((s) => s.via);
  const tone = useDev((s) => s.tone);
  const amp = useDev((s) => s.gen.amp);
  const fw = useDev((s) => s.idn?.fw);
  const sineMax = bodeMaxHz(model, amp, fw); // same ceiling as io.bodeSweep
  const { start, stop, custom, ppd, count } = b;
  const plan = useMemo(() => bodeSweepPlan({ start, stop, custom, ppd, count }, sineMax), [start, stop, custom, ppd, count, sineMax]);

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

  return (
    <div className={`${SPLIT} @[77rem]/main:grid-cols-[1fr_320px]`}>
      <div className="min-w-0 space-y-4">
        <ResponseChart spec={spec} progress={b.running ? b.progress : null} slow={b.at !== null && bodeSlow(b.at) ? b.at : null} />
        {results(plan.length)}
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
            <Row label={t('Est. time')}><span className="font-mono">~{etaText(bodeEta(plan, model, via, tone))}</span></Row>
            <RunButton running={b.running} stopping={b.stopping} blocked={rangeError !== null} />
            <Btn className="w-full" disabled={!spec.data[0].length || b.running} onClick={onExport}><Download size={13} /> {t('Export CSV')}</Btn>
          </div>
        </Panel>

        <Panel title={t('Accuracy and limits')}>
          <ul className="list-disc space-y-1 pl-4 text-[11px] text-muted">
            {[model === 'ZT706S' ? t('Sine, up to {top} at {amp} V.', { top: fmtHz(sineMax, true), amp: amp.toFixed(1) }) : t('Sine, up to {top}.', { top: fmtHz(sineMax, true) }), ...limits.map((l) => t(l))].map((line) => <li key={line}>{line}</li>)}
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
function ResponseChart({ spec, progress, slow }: { spec: ChartSpec; progress: number | null; slow: number | null }) {
  const legend = useRef<HTMLDivElement>(null);
  const cursors = useDev((s) => s.bodeCursors);
  const theme = useDev((s) => s.theme);
  const setView = useDev((s) => s.set);
  const plot = useRef<uPlot | null>(null);
  const zoom = useRef<Zoom | null>(null);
  const n = spec.data[0].length;
  const marks = useRef(spec.marks); // read by the draw hook, so new results need no plot rebuild
  const cur = useRef<Cur>({ a: 0, b: Math.max(0, n - 1), drag: null }); // A first, B last
  const onMove = useRef(() => {}); // the readout re-renders on a drag (set by CursorReadout)
  const hover = useRef<HTMLDivElement>(null), latest = useRef(spec); // hover text: written by uPlot, no React render
  useEffect(() => { latest.current = spec; }, [spec]);
  useEffect(() => { marks.current = spec.marks; plot.current?.redraw(false); }, [spec.marks]);
  const toggle = (on: boolean) => {
    cur.current = { a: 0, b: Math.max(0, n - 1), drag: null };
    setView({ bodeCursors: on });
  };
  const opts = useMemo<Omit<uPlot.Options, 'width' | 'height'>>(() => ({
    legend: legendIn(legend),
    cursor: { y: false, drag: { x: !cursors } }, // with cursors on, a drag moves a line instead of zooming
    hooks: {
      ready: [(u) => { plot.current = u; restoreZoom(u, zoom.current, theme); if (cursors) bindIdx(u, cur.current, () => onMove.current()); }],
      draw: [(u) => drawMarks(u, [...marks.current.map((m) => ({ x: m.f, label: m.label })), ...cursorMarks(u, cursors ? cur.current : null)])],
      setCursor: [(u) => {
        const s = latest.current, i = u.cursor.idx;
        if (hover.current) hover.current.textContent = i == null ? (s.hover ?? '') : s.point(i);
      }],
      destroy: [(u) => { zoom.current = { theme, min: u.scales.x.min, max: u.scales.x.max }; plot.current = null; }],
    },
    scales: { x: { time: false, distr: 3, log: 10 }, ...spec.scales },
    axes: [{ ...axis(), values: (_u, t) => t.map((v) => (v == null ? '' : fmtHz(v, true))) }, ...spec.axes()],
    series: [{ label: 'f', value: legendValue(fmtHz) }, ...spec.series()],
  }), [cursors, theme, spec.id]); // a spec's axes and series depend on the theme only
  const right = (
    <div className="flex flex-wrap items-center justify-end gap-3">
      <div ref={legend} className="head-legend font-mono text-xs" />
      <Seg size="xs" value={cursors ? 'ON' : 'OFF'} options={[{ id: 'OFF', label: t('No cursors') }, { id: 'ON', label: t('Cursors A B') }]} onChange={(v) => toggle(v === 'ON')} />
    </div>
  );
  return (
    <Panel title={t(spec.title)} right={right}>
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
  const model = useDev((s) => s.model);
  const via = useDev((s) => s.via);
  const tone = useDev((s) => s.tone);
  const now = useNow(), [t0] = useState(now);
  return (
    <p className="mt-2 flex items-center gap-1.5 text-xs text-muted">
      <Loader2 size={12} className="animate-spin" />
      {t('Measuring {f} · slow signal: {s} s of ~{eta}', { f: fmtHz(f, true), s: Math.floor(now - t0), eta: etaText(bodeEta([f], model, via, tone)) })}
    </p>
  );
}

// The meter's result set, f1/f2 labelled with what they are 3 dB under, then roll-off and progress.
// '—': not crossed.
function Results({ pts, res, planned }: { pts: Point[]; res: BodeResults; planned: number }) {
  const notch = res.centre?.notch, under = notch ? t('notch −3 dB') : res.ref === 'passband' ? t('−3 dB vs passband') : t('−3 dB vs peak');
  const atHz = (v: string, f: number) => `${v} @ ${fmtHz(f, true)}`;
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      <Stat label={notch ? t('Notch (f0)') : t('Peak (f0)')} value={res.centre ? atHz(`${res.centre.db.toFixed(2)} dB`, res.centre.f) : '—'} tone="text-ch1" />
      <Stat label={t('f1 ({under})', { under })} value={hzOrDash(res.f1)} />
      <Stat label={t('f2 ({under})', { under })} value={hzOrDash(res.f2)} />
      <Stat label={notch ? t('Notch width') : t('Bandwidth')} value={hzOrDash(res.bw)} />
      <Stat label={t('Gain margin')} value={res.gm ? atHz(`${res.gm.v.toFixed(1)} dB`, res.gm.f) : '—'} />
      <Stat label={t('Phase margin')} value={res.pm ? atHz(`${res.pm.v.toFixed(1)}°`, res.pm.f) : '—'} tone="text-ch2" />
      <Stat label={t('Roll-off (last decade)')} value={res.slope !== null ? `${res.slope.toFixed(1)} dB/dec` : '—'} />
      <Stat label={t('Points')} value={`${pts.length} / ${planned}`} />
    </div>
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
  const n = spec.data[0].length;
  if (!n) return null;
  const a = at(cur.current.a, n), b = at(cur.current.b, n);
  return (
    <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 font-mono text-xs tabular-nums">
      <span><b className="text-accent">A</b> {spec.point(a)}</span>
      <span><b className="text-accent">B</b> {spec.point(b)}</span>
      {spec.delta && <span><b className="text-muted">Δ B−A</b> {spec.delta(a, b)}</span>}
    </div>
  );
}

const sign = (v: number) => (v < 0 ? '-' : '+');
const signed = (v: number) => `${sign(v)}${Math.abs(v).toFixed(1)}`;
const hzOrDash = (f: number | null) => (f === null ? '—' : fmtHz(f, true));

// The phase half of both Bode charts (scale 'ph', right axis, dashed CH2 colour); spread into a spec.
export const PHASE = {
  scales: { ph: { range: (_u, mn, mx) => spanAtLeast(mn, mx, 90) } } satisfies uPlot.Scales,
  axis: (): uPlot.Axis => ({ ...axis(), scale: 'ph', side: 1, size: 48, grid: { show: false }, values: (_u, t) => t.map((v) => (v == null ? '' : `${v}°`)) }),
  series: (): uPlot.Series => ({ label: t('Phase'), scale: 'ph', stroke: colors().ch[1], width: 1.5, dash: [6, 4], points: { size: 3 }, value: legendValue((v) => `${v.toFixed(1)}°`) }),
};

// Gain and phase; f0/f1/f2 marked; the B − A difference is the meter's BodeDelta (phase difference wrapped).
const sweepSpec = (pts: Point[], res: BodeResults): ChartSpec => ({
  id: 'sweep', title: N_('Frequency response'),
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

function exportCsv(pts: Point[]) {
  const rows = pts.map((p) => `${p.f},${p.db.toFixed(3)},${p.ph.toFixed(2)}`).join('\n');
  io.downloadCsv('bode', [`freq_hz,gain_db,phase_deg\n${rows}\n`]);
}
