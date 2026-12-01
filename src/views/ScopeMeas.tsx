import { clsx } from 'clsx';
import { X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { approxFreq, stdDev, type MeasKey, type MeasStat } from '../dsp';
import { fmtStable } from '../format';
import * as io from '../io';
import { MEAS_MAX, MEAS_PICKS, useDev, type MeasPick } from '../store';
import { CH_COLOR } from '../ui';

type Kind = MeasKey | 'fc';
type Spec = { l: string; unit: string; digits: number; hint?: string };

const SPECS: Record<Kind, Spec> = {
  freq: { l: 'Freq', unit: 'Hz', digits: 5 },
  period: { l: 'Period', unit: 's', digits: 4 },
  fc: { l: 'FC', unit: 'Hz', digits: 5, hint: 'hardware frequency counter (current value only)' },
  vpp: { l: 'Vpp', unit: 'V', digits: 4 },
  max: { l: 'Max', unit: 'V', digits: 4 },
  min: { l: 'Min', unit: 'V', digits: 4 },
  amp: { l: 'Amp', unit: 'V', digits: 4, hint: 'top − base' },
  top: { l: 'Top', unit: 'V', digits: 4 },
  base: { l: 'Base', unit: 'V', digits: 4 },
  mean: { l: 'Mean', unit: 'V', digits: 4 },
  rms: { l: 'RMS', unit: 'V', digits: 4 },
  acRms: { l: 'AC RMS', unit: 'V', digits: 4 },
  duty: { l: 'Duty', unit: '%', digits: 1 },
  edges: { l: 'Edges', unit: '', digits: 0, hint: 'rising edges in the window' },
  rise: { l: 'Rise', unit: 's', digits: 4, hint: '10–90 %, computed in the browser from the live frame (≤ 1024 points): an edge sharper than one point reads about one point' },
};

const SRC_HINT: Record<string, string> = {
  EDGE: 'device: from edges in the screen window',
  SPEC: 'device: estimated from the spectrum (fewer than 8 points per period)',
  CNT: 'device: hardware counter',
  'CNT?': 'device: approximate hardware count (not a clean count, or ended before the record)',
  NONE: 'device: no frequency found',
  HOST: 'computed in the browser from the live frame',
};

const split = (p: MeasPick) => [+p[0] as 0 | 1, p.slice(2) as Kind] as const;

// `exp` keeps an SI prefix (fmtStable); σ passes none and gets its own, with fewer digits.
function cell(s: Spec, v: number, exp?: number, sd = false): { text: string; exp: number } {
  if (!Number.isFinite(v)) return { text: '—', exp: exp ?? 0 };
  if (s.unit === '%') return { text: `${v.toFixed(sd ? 2 : 1)} %`, exp: 0 };
  if (s.unit === '') return { text: String(+v.toFixed(2)), exp: 0 };
  return fmtStable(v, s.unit, sd ? 3 : s.digits, exp);
}

function current(ch: 0 | 1, k: Kind, fcnt: number[]): number {
  if (k === 'fc') return fcnt[ch] > 0 ? fcnt[ch] : NaN;
  return io.scopeData.meas[ch]?.[k] ?? NaN;
}

export function useFrameTick() {
  const [, setVer] = useState(-1);
  useEffect(() => {
    const id = setInterval(() => setVer(io.scopeData.version), 300);
    return () => clearInterval(id);
  }, []);
}

const TH = 'px-2 py-1 text-right font-normal text-muted';
const TD = 'px-2 py-0.5 text-right tabular-nums whitespace-nowrap';

export function MeasTable() {
  useFrameTick();
  const picks = useDev((st) => st.scopeMeas);
  const chans = useDev((st) => st.scope.ch);
  const { fcnt, qual } = useDev((st) => st.scopeStatus);
  const trigSrc = useDev((st) => st.scope.trig.src);
  const exps = useRef(new Map<string, number>()); // sticky SI prefix per row
  const rows = picks.map(split).filter(([ch]) => chans[ch].on);
  if (!io.scopeData.meas.some(Boolean)) return <span className="text-muted">No frame yet</span>;
  if (!rows.length) return <span className="text-muted">No readout chosen for a channel that is on: pick some with Measure.</span>;
  const clipped = ([0, 1] as const).filter((ch) => chans[ch].on && io.scopeData.meas[ch]?.clipped);
  return (
    <div className="overflow-x-auto">
      {clipped.map((ch) => (
        <p key={ch} className="text-danger"><b>CH{ch + 1} CLIP</b>: the ADC clipped. Levels and rise time read wrong and stay out of the statistics.</p>
      ))}
      <table className="w-full font-mono text-xs">
        <thead>
          <tr><th />{['Current', 'Min', 'Max', 'Mean', 'σ'].map((h) => <th key={h} className={TH}>{h}</th>)}<th className={TH}>n</th></tr>
        </thead>
        <tbody>
          {rows.map(([ch, k]) => {
            const id = `${ch}:${k}`, spec = SPECS[k], now = cell(spec, current(ch, k, fcnt), exps.current.get(id));
            exps.current.set(id, now.exp);
            const st = k === 'fc' ? undefined : io.scopeData.stats.get(id);
            const src = io.scopeData.meas[ch]?.src ?? '';
            const approx = (k === 'freq' || k === 'period') && approxFreq(src) && now.text !== '—';
            const hint = k === 'freq' ? SRC_HINT[src] ?? src : k === 'fc' && trigSrc === ch + 1 && qual ? `${spec.hint} · ${qual}` : spec.hint;
            return (
              <tr key={id}>
                <td className="py-0.5 pr-2 whitespace-nowrap" title={hint}>
                  <span className="font-bold" style={{ color: CH_COLOR[ch] }}>CH{ch + 1}</span> <span className="text-muted">{spec.l}</span>
                </td>
                <td className={clsx(TD, 'text-fg')}>{approx ? `≈ ${now.text}` : now.text}</td>
                <StatCells spec={spec} st={st} exp={now.exp} />
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

// Min, max and mean in the row's prefix; n is "kept/all" once a reading was left out. FC has none.
function StatCells({ spec, st, exp }: { spec: Spec; st?: MeasStat; exp: number }) {
  const r = st?.run, n = r?.n ?? 0, total = n + (st?.skipped ?? 0);
  const texts = n ? [cell(spec, r!.min, exp), cell(spec, r!.max, exp), cell(spec, r!.mean, exp), cell(spec, stdDev(r!), undefined, true)].map((c) => c.text) : ['—', '—', '—', '—'];
  const left = total > n ? `${total - n} of ${total} left out: not measured, or a level while the ADC clipped` : undefined;
  return (
    <>
      {texts.map((t, i) => <td key={i} className={clsx(TD, 'text-fg')}>{t}</td>)}
      <td className={clsx(TD, 'text-muted')} title={left}>{!st ? '—' : left ? `${n}/${total}` : n}</td>
    </>
  );
}

const KINDS = MEAS_PICKS.filter((p) => p.startsWith('0:')).map((p) => split(p)[1]);

// Every readout of both channels with its current value; the ticked ones (at most MEAS_MAX) show
// under the trace with statistics. Inside the plot area: the trace stays visible around it.
export function MeasPicker({ onClose }: { onClose: () => void }) {
  useFrameTick();
  const picks = useDev((st) => st.scopeMeas);
  const ch = useDev((st) => st.scope.ch);
  const fcnt = useDev((st) => st.scopeStatus.fcnt);
  const full = picks.length >= MEAS_MAX;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const toggle = (p: MeasPick) => {
    const next = picks.includes(p) ? picks.filter((x) => x !== p) : [...picks, p];
    useDev.getState().set({ scopeMeas: MEAS_PICKS.filter((x) => next.includes(x)) });
  };
  return (
    <div className="absolute inset-0 z-20 flex items-start justify-center overflow-auto bg-black/60 p-3" onClick={onClose}>
      <div role="dialog" aria-label="Measurements" className="rounded-lg border border-border bg-panel p-3" onClick={(e) => e.stopPropagation()}>
        <div className="mb-2 flex items-center justify-between gap-4">
          <h2 className="text-sm font-semibold">
            Measurements <span className={clsx('font-normal', full ? 'text-amber' : 'text-muted')}>· {picks.length}/{MEAS_MAX}{full && ': untick one to add another'}</span>
          </h2>
          <button aria-label="Close" onClick={onClose} className="text-muted hover:text-fg"><X size={16} /></button>
        </div>
        <table className="font-mono text-xs">
          <thead>
            <tr><th />{([0, 1] as const).map((i) => (
              <th key={i} className="px-2 pb-1 text-left font-bold" style={{ color: CH_COLOR[i] }}>CH{i + 1}{!ch[i].on && <span className="font-normal text-muted"> (off)</span>}</th>
            ))}</tr>
          </thead>
          <tbody>
            {KINDS.map((k) => (
              <tr key={k}>
                <td className="pr-2 text-muted" title={SPECS[k].hint}>{SPECS[k].l}</td>
                {([0, 1] as const).map((i) => {
                  const p = `${i}:${k}` as MeasPick, picked = picks.includes(p);
                  return (
                    <td key={i} className="px-2">
                      <label className={clsx('flex items-center gap-2', !picked && full && 'opacity-40')}>
                        <input type="checkbox" checked={picked} disabled={!picked && full} onChange={() => toggle(p)} />
                        <span className="w-[11ch] tabular-nums text-fg">{ch[i].on ? cell(SPECS[k], current(i, k, fcnt)).text : '—'}</span>
                      </label>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
