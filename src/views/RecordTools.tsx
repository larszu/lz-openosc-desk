// Record-based scope tools: math traces (#142), reference waveforms (#141), pass/fail limits and mask
// (#144) and measurement trend over captures (#143). Each works on the record Analyses fetched.
import { Download } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { MATH_OPS, mathTrace, traceStats, type MathTraceOp } from '../analysis/mathtrace';
import { alignRef, checkLimits, diffTrace, maskCheck, runAdd, runEmpty, runSigma, tallyAdd, type Limit, type RecordRef, type Tally } from '../analysis/reference';
import type { Frame } from '../dsp';
import { MEAS_KEYS, measure } from '../dsp';
import { colors } from '../theme';
import * as io from '../io';
import { Btn, Seg, Select } from '../ui';

type Series = { v: ArrayLike<number>; color: string; xinc?: number; x?: ArrayLike<number> }; // x: each point's place, rising (even steps without it)

// A small line plot of one or more traces on a shared autoscaled axis; failing regions shaded.
export function TracePlot({ series, regions = [] }: { series: Series[]; regions?: [number, number][] }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = devicePixelRatio || 1, W = (c.width = c.clientWidth * dpr), H = (c.height = c.clientHeight * dpr), g = c.getContext('2d')!;
    g.fillStyle = colors().plot; g.fillRect(0, 0, W, H);
    let mn = Infinity, mx = -Infinity, n = 0;
    for (const s of series) { n = Math.max(n, s.v.length); for (let i = 0; i < s.v.length; i++) { const x = s.v[i]; if (x < mn) mn = x; if (x > mx) mx = x; } }
    if (!Number.isFinite(mn) || n < 2) return;
    if (mn === mx) { mn -= 1; mx += 1; }
    const X = (i: number) => (i / (n - 1)) * W, Y = (x: number) => H - ((x - mn) / (mx - mn)) * (H - 8) - 4;
    g.fillStyle = colors().amber; g.globalAlpha = 0.3;
    for (const [a, b] of regions) g.fillRect(X(a), 0, Math.max(2, X(b) - X(a)), H);
    g.globalAlpha = 1;
    for (const s of series) {
      g.strokeStyle = s.color; g.lineWidth = dpr; g.beginPath();
      const step = Math.max(1, Math.floor(s.v.length / W));
      const at = s.x, x0 = at?.[0] ?? 0, dx = at ? at[at.length - 1] - x0 : 0, px = (i: number) => (at && dx > 0 ? ((at[i] - x0) / dx) * W : X(i));
      let first = true;
      for (let i = 0; i < s.v.length; i += step) {
        if (Number.isNaN(s.v[i])) { first = true; continue; }
        if (first) { g.moveTo(px(i), Y(s.v[i])); first = false; } else g.lineTo(px(i), Y(s.v[i]));
      }
      g.stroke();
    }
  }, [series, regions]);
  return <canvas ref={ref} aria-label="Trace plot" className="h-40 w-full rounded border border-border" />;
}

const f4 = (x: number | undefined) => (x === undefined || !Number.isFinite(x) ? '—' : String(+x.toPrecision(4)));
const pick = (rec: Frame[], ch: 0 | 1) => rec.find((x) => x.ch === ch) ?? null;

export function MathTab({ rec }: { rec: Frame[] }) {
  const [op, setOp] = useState<MathTraceOp>('sub');
  const [k, setK] = useState(1);
  const [src, setSrc] = useState<0 | 1>(0);
  const info = MATH_OPS.find((o) => o.id === op)!;
  const res = useMemo(() => {
    try {
      const a = info.two ? pick(rec, 0) : pick(rec, src), b = info.two ? pick(rec, 1) : null;
      if (!a) return 'The channel is off';
      return mathTrace(op, a, b, k);
    } catch (e) { return e instanceof Error ? e.message : String(e); }
  }, [rec, op, k, src, info.two]);
  const st = typeof res === 'string' ? null : traceStats(res.volts);
  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Select label="Math operation" value={op} options={MATH_OPS.map((o) => ({ id: o.id, label: o.label }))} onChange={setOp} />
        {!info.two && <Seg size="xs" value={src} options={[{ id: 0 as const, label: 'CH1' }, { id: 1 as const, label: 'CH2' }]} onChange={setSrc} />}
        <label className="flex items-center gap-1"><span className="text-muted">Factor</span>
          <input aria-label="Factor" type="number" step="any" value={k} onChange={(e) => setK(+e.target.value || 0)} className="w-20 rounded border border-border bg-canvas px-1 py-0.5 text-right font-mono" />
        </label>
      </div>
      {typeof res === 'string' ? <p className="text-danger">{res}</p> : (
        <>
          <TracePlot series={[{ v: res.volts, color: colors().accent, xinc: res.xinc }]} />
          <p className="font-mono text-muted">unit {res.unit} · min {f4(st?.min)} · max {f4(st?.max)} · pp {f4(st?.pp)} · mean {f4(st?.mean)} · rms {f4(st?.rms)}</p>
        </>
      )}
    </div>
  );
}

const MAX_REFS = 4;
export function ReferenceTab({ f }: { f: Frame }) {
  const [refs, setRefs] = useState<RecordRef[]>([]);
  const [sel, setSel] = useState(0);
  const [tolMv, setTolMv] = useState(100);
  const [tally, setTally] = useState<Tally>({ tested: 0, passed: 0, failed: 0 });
  const ref = refs[sel];
  const save = () => setRefs((r) => [...r, { name: `Ref ${r.length + 1} (CH${f.ch + 1})`, xinc: f.xinc, volts: f.volts }].slice(-MAX_REFS));
  const diff = useMemo(() => (ref ? diffTrace(f.volts, f.xinc, ref) : null), [f, ref]);
  const mask = useMemo(() => (ref ? maskCheck(f.volts, f.xinc, ref, tolMv / 1000) : null), [f, ref, tolMv]);
  const test = () => mask && setTally((t) => tallyAdd(t, mask.pass));
  const exportCsv = () => ref && io.download(`${ref.name}.csv`, new Blob([['time_s,volts', ...Array.from(ref.volts, (v, i) => `${(i * ref.xinc).toExponential(6)},${v}`)].join('\n') + '\n'], { type: 'text/csv' }));
  const series: Series[] = ref ? [{ v: alignRef(ref, f.volts.length, f.xinc), color: colors().muted, xinc: f.xinc }, { v: f.volts, color: colors().accent, xinc: f.xinc }] : [{ v: f.volts, color: colors().accent, xinc: f.xinc }];
  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Btn onClick={save} title="Keep this record as a reference (up to 4)">Save as reference</Btn>
        {refs.length > 0 && <Select label="Reference" value={sel} options={refs.map((r, i) => ({ id: i, label: r.name }))} onChange={setSel} />}
        <label className="flex items-center gap-1"><span className="text-muted">Mask ±</span>
          <input aria-label="Mask tolerance mV" type="number" min={0} step="any" value={tolMv} onChange={(e) => setTolMv(Math.max(0, +e.target.value))} className="w-20 rounded border border-border bg-canvas px-1 py-0.5 text-right font-mono" /> mV
        </label>
        <Btn disabled={!mask} onClick={test}>Count this record</Btn>
        <Btn disabled={!ref} onClick={exportCsv}><Download size={13} /> Ref CSV</Btn>
      </div>
      <TracePlot series={series} regions={mask?.regions} />
      {ref && diff && mask ? (
        <p className="font-mono text-muted">RMS deviation {diff.rms === null ? '—' : `${f4(diff.rms)} V`} · mask {mask.pass ? 'PASS' : `FAIL (${mask.failed} of ${mask.compared} samples outside)`} · tested {tally.tested} · passed {tally.passed} · failed {tally.failed}</p>
      ) : <p className="text-muted">Save this record as a reference, then analyse another record to compare it (grey: reference).</p>}
    </div>
  );
}

const KEYS = MEAS_KEYS;
export function LimitsTab({ f }: { f: Frame }) {
  const [key, setKey] = useState<(typeof KEYS)[number]>('vpp');
  const [lo, setLo] = useState('');
  const [hi, setHi] = useState('');
  const [tally, setTally] = useState<Tally>({ tested: 0, passed: 0, failed: 0 });
  const [trend, setTrend] = useState<{ n: number; mean: number; m2: number; min: number; max: number }>(runEmpty());
  const m = useMemo(() => measure(f) as unknown as Record<string, number>, [f]);
  const limit: Limit = { key, lo: lo === '' ? undefined : +lo, hi: hi === '' ? undefined : +hi };
  const res = m ? checkLimits(m, [limit])[0] : null;
  const record = () => { if (res) { setTally((t) => tallyAdd(t, res.pass)); setTrend((r) => runAdd(r, res.value)); } };
  return (
    <div className="space-y-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Select label="Measurement" value={key} options={KEYS.map((k) => ({ id: k, label: k }))} onChange={setKey} />
        <input aria-label="Lower limit" value={lo} onChange={(e) => setLo(e.target.value)} placeholder="min" className="w-20 rounded border border-border bg-canvas px-1 py-0.5 text-right font-mono" />
        <input aria-label="Upper limit" value={hi} onChange={(e) => setHi(e.target.value)} placeholder="max" className="w-20 rounded border border-border bg-canvas px-1 py-0.5 text-right font-mono" />
        {res && <span className={res.pass ? 'font-semibold text-success' : 'font-semibold text-danger'}>{res.pass ? 'PASS' : 'FAIL'} {f4(res.value)}</span>}
        <Btn disabled={!res} onClick={record}>Count this record</Btn>
        <Btn onClick={() => { setTally({ tested: 0, passed: 0, failed: 0 }); setTrend(runEmpty()); }}>Reset</Btn>
      </div>
      <p className="font-mono text-muted">tested {tally.tested} · passed {tally.passed} · failed {tally.failed} · over {trend.n} records: mean {f4(trend.n ? trend.mean : undefined)} · σ {f4(trend.n ? runSigma(trend) : undefined)} · min {f4(trend.n ? trend.min : undefined)} · max {f4(trend.n ? trend.max : undefined)}</p>
    </div>
  );
}
