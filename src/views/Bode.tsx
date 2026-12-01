import { Download, Loader2, Play, Square } from 'lucide-react';
import { clsx } from 'clsx';
import { useEffect, useMemo, useReducer, useRef, useState, type RefObject } from 'react';
import uPlot from 'uplot';
import { BODE_COUNTS, BODE_PPD, BODE_STARTS, bodeEta, bodeMaxHz, bodeRangeError, bodeSlow, bodeSweepPlan } from '../device';
import { fmtHz, parseHz } from '../format';
import { bodeResults, spanAtLeast, unwrapPhase, wrap180, type BodePt, type BodeResults } from '../dsp';
import * as io from '../io';
import { axis, Plot, legendIn, legendValue } from '../Plot';
import { useDev, type Theme } from '../store';
import { colors } from '../theme';
import { Btn, Panel, Row, Seg, Select, SiField, Stat } from '../ui';

export function Bode() {
  const b = useDev((s) => s.bode);
  const patch = useDev((s) => s.patch);
  const model = useDev((s) => s.model);
  const amp = useDev((s) => s.gen.amp);
  const pts = useMemo(() => continuous(b.points), [b.points]);
  const fw = useDev((s) => s.idn?.fw);
  const sineMax = bodeMaxHz(model, amp, fw); // same ceiling as io.bodeSweep
  const { start, stop, custom, ppd, count } = b;
  const plan = useMemo(() => bodeSweepPlan({ start, stop, custom, ppd, count }, sineMax), [start, stop, custom, ppd, count, sineMax]);

  const res = useMemo(() => bodeResults(pts), [pts]);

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
    if (typed === null) return setNote(`"${text.trim()}" is not a frequency: try 25, 2.5k or 150 kHz.`);
    const f = end === 'stop' ? Math.min(typed, sineMax) : typed;
    const next = { start: b.start, stop: b.stop, [end]: f };
    const bad = bodeRangeError(next.start, Math.min(next.stop, sineMax));
    setNote(bad ?? (f < typed ? `Stop is limited to ${fmtHz(sineMax)}, the sine ceiling.` : null));
    if (!bad) set({ [end]: f });
  };
  // Back to presets: the preset at or under Start and the stop at or over Stop, so the span only widens.
  const pickRange = (custom: boolean) => {
    setNote(null);
    if (custom) return set({ custom });
    const start = startOpts.findLast((o) => o.id <= b.start)?.id ?? startOpts[0].id;
    set({ custom, start, stop: stopOpts.find((o) => o.id >= b.stop)?.id ?? sineMax });
  };
  const field = 'w-28 rounded-md border border-border bg-canvas px-2 py-1 text-right font-mono text-xs tabular-nums outline-none focus:border-accent';

  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_320px]">
      <div className="min-w-0 space-y-4">
        <ResponseChart pts={pts} res={res} progress={b.running ? b.progress : null} slow={b.at !== null && bodeSlow(b.at) ? b.at : null} />
        <Results pts={pts} res={res} planned={plan.length} />
      </div>

      <aside className="space-y-4">
        <Panel title="Sweep">
          <div className="space-y-3">
            {/* A sweep runs the plan it started with: Stop it to change the plan. */}
            <fieldset disabled={b.running} className="space-y-3 disabled:opacity-40">
              <Row label="Range"><Seg size="xs" value={b.custom ? 'CUSTOM' : 'PRESET'} options={[{ id: 'PRESET', label: 'Presets' }, { id: 'CUSTOM', label: 'Custom' }]} onChange={(v) => pickRange(v === 'CUSTOM')} /></Row>
              {b.custom ? (
                <>
                  <Row label="Start"><SiField label="Start frequency" value={b.start} fmt={fmtHz} onCommit={(t) => commitEnd('start', t)} className={field} /></Row>
                  <Row label="Stop"><SiField label="Stop frequency" value={b.stop} fmt={fmtHz} onCommit={(t) => commitEnd('stop', t)} className={field} /></Row>
                </>
              ) : (
                <>
                  <Row label="Start"><Select label="Start frequency" value={b.start} options={startOpts} onChange={(start) => set({ start })} /></Row>
                  <Row label="Stop"><Select label="Stop frequency" value={b.stop} options={stopOpts} onChange={(stop) => set({ stop })} /></Row>
                </>
              )}
              {(note ?? rangeError) && <p role="alert" className="text-xs text-danger">{note ?? rangeError}</p>}
              {b.custom
                ? <Row label="Points"><Select label="Points in the range" value={b.count} options={BODE_COUNTS.map((n) => ({ id: n, label: String(n) }))} onChange={(count) => set({ count })} /></Row>
                : <Row label="Points / decade"><Select label="Points per decade" value={b.ppd} options={BODE_PPD.map((n) => ({ id: n, label: String(n) }))} onChange={(ppd) => set({ ppd })} /></Row>}
            </fieldset>
            <Row label="Est. time"><span className="font-mono">~{etaText(bodeEta(plan, model))}</span></Row>
            <RunButton running={b.running} stopping={b.stopping} blocked={rangeError !== null} />
            <Btn className="w-full" disabled={!pts.length || b.running} onClick={() => exportCsv(pts)}><Download size={13} /> Export CSV</Btn>
          </div>
        </Panel>

        <LimitsNote top={`${fmtHz(sineMax, true)}${model === 'ZT706S' ? ` at ${amp.toFixed(1)} V` : ''}`} />

        <Panel title="Wiring">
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
            <text x="8" y="108" fill="currentColor" stroke="none" fontSize="10">CH1 = DUT input · CH2 = DUT output</text>
          </svg>
        </Panel>

        <p className="px-1 text-[11px] text-muted">The device's own Bode analyzer can't run in Remote; this sweep drives the generator and scope from the browser.</p>
      </aside>
    </div>
  );
}

// Stopping takes a moment: the point in progress ends, then the generator and scope are restored.
function RunButton({ running, stopping, blocked }: { running: boolean; stopping: boolean; blocked: boolean }) {
  if (!running) return <Btn tone="accent" className="w-full py-2" disabled={blocked} onClick={() => void io.bodeSweep()}><Play size={13} /> Run sweep</Btn>;
  return (
    <Btn tone="danger" className="w-full py-2" disabled={stopping} onClick={io.bodeStop}>
      <Square size={13} /> {stopping ? 'Stopping…' : 'Stop sweep'}
    </Btn>
  );
}

type Point = BodePt;
// A/B cursor lines as point indices (a line keeps its point as the sweep appends), clamped when read.
type Cur = { a: number; b: number; drag: 'a' | 'b' | null };
const at = (i: number, n: number) => Math.min(i, n - 1);

// The x window of the plot just destroyed. A theme change rebuilds the plot for its colours, so only
// that rebuild takes a drag-zoom over; toggling the cursors still starts from the full range.
type Zoom = { theme: Theme; min?: number; max?: number };
function restoreZoom(u: uPlot, z: Zoom | null, theme: Theme) {
  if (z && z.theme !== theme && z.min != null && z.max != null) u.setScale('x', { min: z.min, max: z.max });
}

// The gain/phase chart. uPlot's live legend sits in the panel header: the hovered point's values.
// f0/f1/f2 tags and the A/B lines are painted by uPlot's draw hook; A/B are dragged on uPlot's overlay.
function ResponseChart({ pts, res, progress, slow }: { pts: Point[]; res: BodeResults; progress: number | null; slow: number | null }) {
  const legend = useRef<HTMLDivElement>(null);
  const cursors = useDev((s) => s.bodeCursors);
  const theme = useDev((s) => s.theme);
  const setView = useDev((s) => s.set);
  const plot = useRef<uPlot | null>(null);
  const zoom = useRef<Zoom | null>(null);
  const marks = useRef(res); // read by the draw hook, so new results need no plot rebuild
  const cur = useRef<Cur>({ a: 0, b: Math.max(0, pts.length - 1), drag: null }); // A first, B last
  const onMove = useRef(() => {}); // the readout re-renders on a drag (set by CursorReadout)
  useEffect(() => { marks.current = res; plot.current?.redraw(false); }, [res]);
  const toggle = (on: boolean) => {
    cur.current = { a: 0, b: Math.max(0, pts.length - 1), drag: null };
    setView({ bodeCursors: on });
  };
  const opts = useMemo<Omit<uPlot.Options, 'width' | 'height'>>(() => ({
    legend: legendIn(legend),
    cursor: { y: false, drag: { x: !cursors } }, // with cursors on, a drag moves a line instead of zooming
    hooks: {
      ready: [(u) => { plot.current = u; restoreZoom(u, zoom.current, theme); if (cursors) bindCursors(u, cur.current, () => onMove.current()); }],
      draw: [(u) => drawMarks(u, marks.current, cursors ? cur.current : null)],
      destroy: [(u) => { zoom.current = { theme, min: u.scales.x.min, max: u.scales.x.max }; plot.current = null; }],
    },
    scales: { x: { time: false, distr: 3, log: 10 }, db: { range: (_u, mn, mx) => spanAtLeast(mn, mx, 6) }, ph: { range: (_u, mn, mx) => spanAtLeast(mn, mx, 90) } },
    axes: [
      { ...axis(), values: (_u, t) => t.map((v) => (v == null ? '' : fmtHz(v, true))) },
      { ...axis(), scale: 'db', size: 64, values: (_u, t) => t.map((v) => (v == null ? '' : `${v} dB`)) },
      { ...axis(), scale: 'ph', side: 1, size: 48, grid: { show: false }, values: (_u, t) => t.map((v) => (v == null ? '' : `${v}°`)) },
    ],
    series: series(),
  }), [cursors, theme]);
  const data = useMemo<uPlot.AlignedData>(() => [pts.map((p) => p.f), pts.map((p) => p.db), pts.map((p) => p.ph)], [pts]);
  const right = (
    <div className="flex items-center gap-3">
      <div ref={legend} className="head-legend font-mono text-xs" />
      <Seg size="xs" value={cursors ? 'ON' : 'OFF'} options={[{ id: 'OFF', label: 'No cursors' }, { id: 'ON', label: 'Cursors A B' }]} onChange={(v) => toggle(v === 'ON')} />
    </div>
  );
  return (
    <Panel title="Frequency response" right={right}>
      <Plot opts={opts} data={data} className={clsx('h-[clamp(300px,52vh,620px)]', cursors && 'cursor-ew-resize')} />
      {cursors && <CursorReadout pts={pts} cur={cur} onMove={onMove} />}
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
  const [t0] = useState(() => performance.now());
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <p className="mt-2 flex items-center gap-1.5 text-xs text-muted">
      <Loader2 size={12} className="animate-spin" />
      Measuring {fmtHz(f, true)} · slow signal: {Math.floor((performance.now() - t0) / 1000)} s of ~{etaText(bodeEta([f], model))}
    </p>
  );
}

// The meter's result set, f1/f2 labelled with what they are 3 dB under, then roll-off and progress.
// '—': not crossed.
function Results({ pts, res, planned }: { pts: Point[]; res: BodeResults; planned: number }) {
  const notch = res.centre?.notch, under = notch ? 'notch −3 dB' : `−3 dB vs ${res.ref}`;
  const atHz = (v: string, f: number) => `${v} @ ${fmtHz(f, true)}`;
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      <Stat label={notch ? 'Notch (f0)' : 'Peak (f0)'} value={res.centre ? atHz(`${res.centre.db.toFixed(2)} dB`, res.centre.f) : '—'} tone="text-ch1" />
      <Stat label={`f1 (${under})`} value={hzOrDash(res.f1)} />
      <Stat label={`f2 (${under})`} value={hzOrDash(res.f2)} />
      <Stat label={notch ? 'Notch width' : 'Bandwidth'} value={hzOrDash(res.bw)} />
      <Stat label="Gain margin" value={res.gm ? atHz(`${res.gm.v.toFixed(1)} dB`, res.gm.f) : '—'} />
      <Stat label="Phase margin" value={res.pm ? atHz(`${res.pm.v.toFixed(1)}°`, res.pm.f) : '—'} tone="text-ch2" />
      <Stat label="Roll-off (last decade)" value={res.slope !== null ? `${res.slope.toFixed(1)} dB/dec` : '—'} />
      <Stat label="Points" value={`${pts.length} / ${planned}`} />
    </div>
  );
}

// Vertical marks on the plot area: the analysis' f0/f1/f2 (dotted, top row) and the A/B lines (solid,
// second row). Canvas pixels throughout (valToPos with `true`, bbox, pxRatio).
function drawMarks(u: uPlot, res: BodeResults, cur: Cur | null) {
  const f = u.data[0], n = f.length;
  const marks = [{ f: res.centre?.f, label: 'f0', solid: false }, { f: res.f1, label: 'f1', solid: false }, { f: res.f2, label: 'f2', solid: false }];
  if (cur && n) marks.push({ f: f[at(cur.a, n)], label: 'A', solid: true }, { f: f[at(cur.b, n)], label: 'B', solid: true });
  const { ctx, bbox } = u, px = uPlot.pxRatio, right = bbox.left + bbox.width;
  ctx.save();
  ctx.font = `${10 * px}px "Geist Mono Variable", monospace`;
  ctx.lineWidth = px;
  for (const m of marks) {
    if (m.f == null) continue;
    const x = Math.round(u.valToPos(m.f, 'x', true)), w = ctx.measureText(m.label).width;
    if (x < bbox.left || x > right) continue;
    ctx.strokeStyle = ctx.fillStyle = m.solid ? colors().accent : colors().muted;
    ctx.setLineDash(m.solid ? [] : [2 * px, 3 * px]);
    ctx.beginPath();
    ctx.moveTo(x, bbox.top);
    ctx.lineTo(x, bbox.top + bbox.height);
    ctx.stroke();
    ctx.fillText(m.label, x + 3 * px + w > right ? x - 3 * px - w : x + 3 * px, bbox.top + (m.solid ? 24 : 12) * px);
  }
  ctx.restore();
}

// Press grabs the nearer line (CSS pixels on the overlay), drag moves it; uPlot's posToIdx snaps it to
// the nearest measured point. Listeners go with the overlay when uPlot is destroyed.
function bindCursors(u: uPlot, cur: Cur, moved: () => void) {
  const el = u.over, n = () => u.data[0].length;
  const xOf = (i: number) => u.valToPos(u.data[0][at(i, n())], 'x');
  const move = (e: PointerEvent) => {
    if (!cur.drag) return;
    cur[cur.drag] = u.posToIdx(e.offsetX);
    u.redraw(false);
    moved();
  };
  const end = () => { cur.drag = null; };
  el.style.touchAction = 'none';
  el.addEventListener('pointerdown', (e) => {
    if (!n()) return;
    cur.drag = Math.abs(xOf(cur.a) - e.offsetX) <= Math.abs(xOf(cur.b) - e.offsetX) ? 'a' : 'b';
    el.setPointerCapture(e.pointerId);
    move(e);
  });
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', end);
}

// A, B and B − A (the meter's BodeDelta: phase difference wrapped). Re-renders on a drag tick only.
function CursorReadout({ pts, cur, onMove }: { pts: Point[]; cur: RefObject<Cur>; onMove: RefObject<() => void> }) {
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => { onMove.current = tick; }, [onMove]);
  if (!pts.length) return null;
  const a = pts[at(cur.current.a, pts.length)], b = pts[at(cur.current.b, pts.length)];
  const point = (p: Point) => `${fmtHz(p.f, true)} · ${p.db.toFixed(2)} dB · ${p.ph.toFixed(1)}°`;
  const df = b.f - a.f;
  return (
    <div className="mt-2 flex flex-wrap gap-x-5 gap-y-1 font-mono text-xs tabular-nums">
      <span><b className="text-accent">A</b> {point(a)}</span>
      <span><b className="text-accent">B</b> {point(b)}</span>
      <span><b className="text-muted">Δ B−A</b> {sign(df)}{fmtHz(Math.abs(df), true)} · {sign(b.db - a.db)}{Math.abs(b.db - a.db).toFixed(2)} dB · {signed(wrap180(b.ph - a.ph))}°</span>
    </div>
  );
}

const sign = (v: number) => (v < 0 ? '-' : '+');
const signed = (v: number) => `${sign(v)}${Math.abs(v).toFixed(1)}`;
const hzOrDash = (f: number | null) => (f === null ? '—' : fmtHz(f, true));

// Series with their live-legend labels and values.
const series = (): uPlot.Series[] => [
  { label: 'f', value: legendValue(fmtHz) },
  { label: 'Gain CH2/CH1', scale: 'db', stroke: colors().ch[0], width: 2, points: { size: 4 }, value: legendValue((v) => `${v.toFixed(2)} dB`) },
  { label: 'Phase', scale: 'ph', stroke: colors().ch[1], width: 1.5, dash: [6, 4], points: { size: 3 }, value: legendValue((v) => `${v.toFixed(1)}°`) },
];

// Round stops below the sine ceiling, then the ceiling itself, so the highest frequency is selectable.
const stopList = (max: number) =>
  [...[1000, 10_000, 100_000, 300_000, 1e6, 3e6].filter((f) => f < max), max].map((f) => ({ id: f, label: `${fmtHz(f, true)}${f === max ? ' (max)' : ''}` }));

const etaText = (s: number) => (s < 90 ? `${Math.ceil(s)} s` : `${Math.ceil(s / 60)} min`);

// Phase continuous across points everywhere it's shown or exported (stored wrapped, as measured).
// Sorted by measured frequency first: the generator rounds each request to its timer (~0.02 % steps at
// 40 kHz on a ZT703S), so on a narrow custom span neighbours can swap or coincide, and uPlot needs x in order.
function continuous(points: Point[]): Point[] {
  const sorted = points.toSorted((a, b) => a.f - b.f);
  const ph = unwrapPhase(sorted.map((p) => p.ph));
  return sorted.map((p, i) => ({ ...p, ph: ph[i] }));
}

// Measured on a ZT703S (0.21.14) with both probes on the generator and on an RC low-pass.
function LimitsNote({ top }: { top: string }) {
  return (
    <Panel title="Accuracy and limits">
      <ul className="list-disc space-y-1 pl-4 text-[11px] text-muted">
        <li>Sine, up to {top}.</li>
        <li>About ±0.5 dB and ±1°, down to about −40 dB. Calibrating the scope on the device improves it: Settings → Device → Scope calibration → Gain → Match to other channel.</li>
        <li>Inputs are AC coupled: DC gain isn't measured.</li>
        <li>Low frequencies are slow: 1 Hz takes about 20 s per point.</li>
        <li>Gain and phase margins assume CH2/CH1 is the open-loop gain, unstable where its phase reaches −180°. For a filter they mean nothing.</li>
        <li>A narrow peak can fall between points: raise points / decade when the peak spans only a few of them.</li>
      </ul>
    </Panel>
  );
}

function exportCsv(pts: Point[]) {
  const rows = pts.map((p) => `${p.f},${p.db.toFixed(3)},${p.ph.toFixed(2)}`).join('\n');
  io.download(`bode-${Date.now()}.csv`, new Blob([`freq_hz,gain_db,phase_deg\n${rows}\n`], { type: 'text/csv' }));
}
