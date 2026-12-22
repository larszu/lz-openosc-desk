// Live tests, under the trace: references over the running signal (#141), the trend of one measurement (#143) and a
// pass/fail test of every measured capture (#144). State and work are in io/scopeLive.ts; this only shows them.
import { clsx } from 'clsx';
import { ChevronRight, Download, FileUp, Play, Plus, Radar, RotateCcw, Snowflake, Square, Trash2 } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { MAX_REFS, TREND_MAX, type LimitRow, type LiveRef } from '../analysis/live';
import { fmtDuration, fmtStable, fmtVolt } from '../format';
import { shownAs } from '../frame';
import { dropRef, keepRef, limitFor, limitUnit, loadRefFile, patchRef, saveRefFile, saveTrend, startTest, startTrend, stopTest, testBlocker, useLive } from '../io/scopeLive';
import { addRun, emptyRun, stdDev } from '../stats';
import { useDev } from '../store';
import { colors } from '../theme';
import { unlockTone } from '../tone';
import { Btn, Seg, Select, Toggle } from '../ui';
import { CsvInput } from './exports';
import { TracePlot } from './RecordTools';
import type { LiveView } from './scopeCanvas';
import { measPickList } from './ScopeMeas';
import { useDevice } from './screens';

const refColor = (r: LiveRef) => colors().refs[(r.id - 1) % MAX_REFS];

// What the plot draws of it. null: nothing, and the canvas stays as it was. A history frame is not the compared one.
export function liveView(s: ReturnType<typeof useLive.getState>, reduction: Parameters<typeof shownAs>[1], history: boolean): LiveView | null {
  const refs = s.refs.filter((r) => r.shown).map((ref) => ({ ref: { ...ref, frame: shownAs(ref.frame, reduction) }, color: refColor(ref) }));
  const of = s.refs.find((r) => r.id === s.against), r = history ? null : s.result;
  const diff = of && s.showDiff && r?.diff ? { frame: r.diff, vdiv: of.vdiv, color: refColor(of) } : null;
  const bad = s.mask && r ? r.bad : [];
  return refs.length || diff || bad.length ? { refs, diff, bad } : null;
}

// The references on show, named in their colour: on the plot (LiveChips) and under the exported picture (Scope pngRows).
export const liveRefNames = (s: ReturnType<typeof useLive.getState>) => s.refs.filter((r) => r.shown).map((r) => ({ id: r.id, name: r.name, color: refColor(r) }));
export function LiveChips() {
  const s = useLive();
  useDev((st) => st.theme); // the colours follow it
  return liveRefNames(s).map((r) => <span key={r.id} className="max-w-40 truncate" style={{ color: r.color }}>{r.name}</span>);
}

type Tab = 'refs' | 'trend' | 'test';
const TABS: { id: Tab; label: string }[] = [{ id: 'refs', label: 'References' }, { id: 'trend', label: 'Trend' }, { id: 'test', label: 'Limit test' }];
const INPUT = 'w-24 rounded border border-border bg-canvas px-1.5 py-1 text-right font-mono';

export function ScopeLive() {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('refs');
  return (
    <section className="rounded-lg border border-border bg-panel">
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm font-semibold">
        <ChevronRight size={14} className={clsx('shrink-0 text-muted transition-transform', open && 'rotate-90')} />
        <Radar size={14} className="text-muted" /> Live tests
        {!open && <Summary />}
      </button>
      {open && (
        <div className="space-y-3 border-t border-border px-4 py-3 text-xs">
          <Seg size="xs" value={tab} options={TABS} onChange={setTab} />
          {tab === 'refs' ? <Refs /> : tab === 'trend' ? <Trend /> : <LimitTest />}
        </div>
      )}
    </section>
  );
}

// Folded, a running test must still be seen.
function Summary() {
  const { test, refs } = useLive();
  const text = test.on || test.tally.tested ? `${test.on ? 'testing' : 'test stopped'} · ${test.tally.passed} passed · ${test.tally.failed} failed` : refs.length ? `${refs.length} of ${MAX_REFS} references` : 'references · trend · limit test';
  return <span className={clsx('ml-auto truncate font-mono text-[11px] font-normal', test.tally.failed ? 'text-danger' : 'text-muted')}>{text}</span>;
}

function Refs() {
  const { refs, against, showDiff, result } = useLive();
  const ch = useDev((s) => s.scope.ch), xy = useDev((s) => s.xy);
  const [msg, setMsg] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const full = refs.length >= MAX_REFS;
  const load = async (f: File) => setMsg(loadRefFile(f.name, await f.text()));
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {([0, 1] as const).map((i) => ch[i].on && <Btn key={i} disabled={full} onClick={() => setMsg(keepRef(i))} title={`Keep the CH${i + 1} trace on screen`}><Snowflake size={13} /> Keep CH{i + 1}</Btn>)}
        <Btn disabled={full} onClick={() => file.current?.click()} title="A scope CSV exported here"><FileUp size={13} /> Load CSV…</Btn>
        <CsvInput input={file} onFile={(f) => void load(f)} />
        {refs.length > 0 && <Toggle label="Show difference" on={showDiff} onChange={(v) => useLive.setState({ showDiff: v })} />}
      </div>
      {msg && <p role="status" className="text-amber">{msg}</p>}
      {refs.map((r) => <RefRow key={r.id} r={r} used={r.id === against} />)}
      {refs.length > 0 ? (
        <p className="font-mono text-muted">
          live − {refs.find((r) => r.id === against)?.name}: RMS deviation {result?.rms == null ? '—' : fmtVolt(result.rms)}
          {showDiff && ' · dashed: the difference, around the middle of the plot'}
        </p>
      ) : <p className="text-muted">Keep a trace of a known good board, then compare another one with it. References stay after a restart.</p>}
      {xy && <p className="text-amber">X-Y is on: references show in Y-T only.</p>}
    </div>
  );
}

function RefRow({ r, used }: { r: LiveRef; used: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input type="checkbox" checked={r.shown} onChange={(e) => patchRef(r.id, { shown: e.target.checked })} aria-label={`Show ${r.name}`} />
      <span className="h-0.5 w-5 rounded" style={{ background: refColor(r) }} />
      <input value={r.name} maxLength={60} aria-label="Reference name" onChange={(e) => patchRef(r.id, { name: e.target.value })} className="w-44 rounded border border-border bg-canvas px-1.5 py-1" />
      <span className="font-mono text-muted" title="The scale it was taken with: it keeps it when the channel is scaled">CH{r.frame.ch + 1} · {fmtVolt(r.vdiv)}/div</span>
      <label className="flex items-center gap-1"><input type="radio" name="live-ref" checked={used} onChange={() => useLive.setState({ against: r.id, result: null })} /> Compare</label>
      <Btn onClick={() => saveRefFile(r)} title="Save as CSV"><Download size={13} /></Btn>
      <Btn onClick={() => dropRef(r.id)} title={`Remove ${r.name}`}><Trash2 size={13} /></Btn>
    </div>
  );
}

const reading = (v: number, unit: string) => (Number.isFinite(v) ? fmtStable(v, unit, 4).text : '—');

function Trend() {
  const { trendPick, trend, trendOf } = useLive();
  const picks = measPickList(useDevice());
  const [choice, setChoice] = useState(trendOf ?? '0:vpp');
  const run = useMemo(() => trend.reduce((r, p) => addRun(r, p.v), emptyRun()), [trend]);
  const x = useMemo(() => trend.map((p) => p.t), [trend]), v = useMemo(() => trend.map((p) => p.v), [trend]);
  const unit = limitUnit({ pick: trendOf ?? choice, mode: 'range', a: '', b: '' });
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Select label="Measurement" value={choice} options={picks} onChange={(p) => { setChoice(p); if (trendPick) startTrend(p); }} />
        {trendPick ? <Btn onClick={() => useLive.setState({ trendPick: null })}><Square size={12} /> Stop</Btn> : <Btn tone="accent" onClick={() => startTrend(choice)}><Play size={12} /> Start</Btn>}
        {trendPick && <Btn onClick={() => startTrend(trendPick)}><RotateCcw size={13} /> Reset</Btn>}
        <Btn disabled={!trend.length} onClick={saveTrend}><Download size={13} /> CSV</Btn>
      </div>
      {trend.length > 1 && <TracePlot series={[{ v, x, color: colors().accent }]} />}
      {trend.length > 0 ? (
        <p className="font-mono text-muted">
          {picks.find((p) => p.id === trendOf)?.label ?? trendOf} · {trend.length} captures in {fmtDuration(trend[trend.length - 1].t - trend[0].t)} · last {reading(v[v.length - 1], unit)} · min {reading(run.min, unit)} · max {reading(run.max, unit)} · mean {reading(run.mean, unit)} · σ {reading(stdDev(run), unit)}
        </p>
      ) : <p className="text-muted">One point per capture the panel measures, a few a second. The last {TREND_MAX} stay.</p>}
    </div>
  );
}

function LimitTest() {
  const s = useLive(), { limits, mask, tolDiv, test } = s;
  const picks = measPickList(useDevice()), stopped = useDev((st) => st.scopeStatus.stat === 'STOP');
  const against = s.refs.find((r) => r.id === s.against), why = testBlocker(s);
  const setRow = (i: number, p: Partial<LimitRow>) => useLive.setState({ limits: limits.map((l, k) => (k === i ? { ...l, ...p } : l)) });
  return (
    <div className="space-y-2">
      {limits.map((l, i) => <LimitLine key={i} row={l} picks={picks} onChange={(p) => setRow(i, p)} onRemove={() => useLive.setState({ limits: limits.filter((_, k) => k !== i) })} />)}
      <div className="flex flex-wrap items-center gap-3">
        <Btn onClick={() => useLive.setState({ limits: [...limits, { pick: '0:vpp', mode: 'range', a: '', b: '' }] })}><Plus size={13} /> Add limit</Btn>
        <Toggle label="Mask" on={mask} onChange={(v) => useLive.setState({ mask: v })} />
        {mask && (
          <label className="flex items-center gap-1 text-muted">
            {against ? against.name : 'no reference'} ±
            <input type="number" min={0} step={0.1} value={tolDiv} aria-label="Mask tolerance in divisions" onChange={(e) => useLive.setState({ tolDiv: Math.max(0, +e.target.value || 0) })} className={INPUT} /> div
          </label>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-4">
        <span className="text-muted">On fail</span>
        <Toggle label="Stop the scope" on={s.stop} onChange={(v) => useLive.setState({ stop: v })} />
        <Toggle label="Beep" on={s.beep} onChange={(v) => { if (v) unlockTone(); useLive.setState({ beep: v }); }} />
        <Toggle label="Save the capture (CSV)" on={s.save} onChange={(v) => useLive.setState({ save: v })} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {test.on ? <Btn tone="danger" onClick={stopTest}><Square size={12} /> Stop test</Btn> : <Btn tone="accent" disabled={!!why} title={why ?? undefined} onClick={startTest}><Play size={12} /> Start test</Btn>}
        <span className="font-mono">tested {test.tally.tested} · <span className="text-success">passed {test.tally.passed}</span> · <span className={clsx(test.tally.failed > 0 && 'text-danger')}>failed {test.tally.failed}</span></span>
        {test.last && <span className="text-danger">last fail: {test.last.why.map(nameOf(picks)).join(', ')}</span>}
      </div>
      {why && <p className="text-amber">{test.on && 'Not counting: '}{why}.</p>}
      {test.on && stopped && <p className="text-amber">The scope is stopped: run it to test the next captures.</p>}
      <p className="text-muted">Tests the captures the panel measures, a few a second, not every trigger of the meter. The mask compares what the plot shows; at most 20 failing captures are saved per test.</p>
    </div>
  );
}

const nameOf = (picks: { id: string; label: string }[]) => (id: string) => picks.find((p) => p.id === id)?.label ?? id;

function LimitLine({ row, picks, onChange, onRemove }: { row: LimitRow; picks: { id: string; label: string }[]; onChange: (p: Partial<LimitRow>) => void; onRemove: () => void }) {
  const tol = row.mode === 'tol', unit = limitUnit(row), bad = !limitFor(row);
  const now = useLive((s) => s.now?.[row.pick]);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select label="Measurement" value={row.pick} options={picks} onChange={(pick) => onChange({ pick })} />
      <Seg size="xs" value={row.mode} options={[{ id: 'range', label: 'min / max' }, { id: 'tol', label: 'nominal ± %' }]} onChange={(mode) => onChange({ mode })} />
      <input value={row.a} placeholder={tol ? 'nominal' : 'min'} aria-label={tol ? 'Nominal' : 'Lower limit'} onChange={(e) => onChange({ a: e.target.value })} className={INPUT} />
      <input value={row.b} placeholder={tol ? '%' : 'max'} aria-label={tol ? 'Tolerance in %' : 'Upper limit'} onChange={(e) => onChange({ b: e.target.value })} className={INPUT} />
      <span className="text-muted">{unit}</span>
      <Btn onClick={onRemove} title="Remove this limit"><Trash2 size={13} /></Btn>
      <span className={clsx('font-mono', bad ? 'text-amber' : 'text-muted')}>{bad ? 'e.g. 4.9, 50m or 1.2k' : now === undefined ? '' : `now ${reading(now, unit)}`}</span>
    </div>
  );
}
