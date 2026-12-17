import { clsx } from 'clsx';
import { FileUp, Info, Power, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { CODE_MAX, fromTrace, parseArbCsv, pointsError, PRESETS, presetTable, rateError, type ArbLimits } from '../arb';
import { genHalvesScope, genLabel, HALVED_NOTE, MODELS } from '../device';
import { clamp, fmtHz, parseHz } from '../format';
import * as io from '../io';
import { useDev, type State } from '../store';
import { Btn, Panel, Row, Seg, SiField, Slider, SIDE, SPLIT } from '../ui';
import { N_, t } from '../i18n';

type Arb = State['arb'];
type From = Arb['from'];
const SOURCE_TEXT = () => ({ NONE: t('No table loaded'), FILE: t('CSV loaded on the meter'), REM: t('Uploaded') }) as const;
// Scope traces a table can come from: the references, or the last record fetched before leaving the Scope.
const TRACES = [
  { id: 'r0', label: 'REF1', frame: () => io.scopeData.refs[0] },
  { id: 'r1', label: 'REF2', frame: () => io.scopeData.refs[1] },
  { id: 'c0', label: N_('Last CH1'), frame: () => io.scopeData.frames.find((f) => f.ch === 0) },
  { id: 'c1', label: N_('Last CH2'), frame: () => io.scopeData.frames.find((f) => f.ch === 1) },
];
const fmtRate = (sps: number) => fmtHz(sps).replace(/Hz$/, 'S/s');
const parseRate = (text: string) => parseHz(text.replace(/s\/s|sps/i, ''));
const setArb = (p: Partial<Arb>) => useDev.setState((s) => ({ arb: { ...s.arb, ...p } }));
const FIELD = 'w-32 rounded border border-border bg-canvas px-2 py-1 text-right font-mono text-xs disabled:opacity-40';
const Note = ({ text }: { text: string | null }) => text && <p className="flex items-center gap-1.5 text-xs text-amber"><Info size={13} /> {text}</p>;

export function Arbitrary() {
  const arb = useDev((s) => s.arb);
  const lim = MODELS[useDev((s) => s.model)].arb!; // the workspace opens only where AWG exists (workspaceBlocker)
  useEffect(() => { void io.readArb(); }, []);
  return (
    <div className={`${SPLIT} @[77rem]/main:grid-cols-[1fr_320px]`}>
      <div className="min-w-0 space-y-4">
        <NewTable arb={arb} lim={lim} />
        <Preview arb={arb} />
      </div>
      <aside className={`space-y-4 ${SIDE}`}>
        <MeterPanel arb={arb} />
        <RatePanel lim={lim} points={arb.points || arb.pending?.length || 0} />
        <OutputPanel loaded={arb.points > 0} />
      </aside>
    </div>
  );
}

type Build = { from: From; preset: string; trace: string; count: number; low: number; high: number };
// The choices and, from a preset or a trace, the pending table (a CSV is taken as it is). Returns why there is none.
function built(o: Build): string | null {
  if (o.from === 'csv') { setArb(o); return null; }
  const fr = TRACES.find((tr) => tr.id === o.trace)?.frame();
  const codes = o.from === 'preset' ? presetTable(o.preset, o.count, o.low, o.high) : fr ? fromTrace(fr.volts, o.count, o.low, o.high) : null;
  setArb({ ...o, pending: codes });
  return codes || o.from === 'preset' ? null : t('That trace is flat: nothing to scale.');
}

function NewTable({ arb, lim }: { arb: Arb; lim: ArbLimits }) {
  const { from, preset, trace } = arb;
  const [note, setNote] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const count = clamp(arb.count, lim.minPts, lim.maxPts);
  const traces = TRACES.filter((tr) => tr.frame()).map((tr) => ({ ...tr, label: t(tr.label) }));
  const build = (p: Partial<Build>) => setNote(built({ from, preset, trace, count, low: arb.low, high: arb.high, ...p }));
  // On a meter with no table, the highlighted preset is what Upload sends. A table already there (uploaded, or a
  // CSV loaded on the meter) or one pending stays as it is: opening the workspace never replaces it.
  useEffect(() => { const a = useDev.getState().arb; if (!a.pending && !a.loaded && !a.points) build({}); }, []);
  const loadCsv = async (f: File) => {
    const r = parseArbCsv(await f.text(), lim);
    setNote('error' in r ? t('{file}: {error}.', { file: f.name, error: r.error }) : null);
    if ('codes' in r) setArb({ pending: r.codes });
  };
  const commitCount = (text: string) => {
    const n = Number(text.trim());
    const bad = Number.isInteger(n) ? pointsError(n, lim) : t('"{text}" is not a whole number of points', { text: text.trim() });
    if (bad) setNote(t('{problem}.', { problem: bad }));
    else build({ count: n });
  };
  return (
    <Panel title={t('New table')}>
      <div className="space-y-3">
        <Seg size="xs" value={from} options={[{ id: 'preset', label: t('Preset') }, { id: 'csv', label: t('CSV file') }, { id: 'trace', label: t('Scope trace') }]} onChange={(f) => build({ from: f })} />
        {from === 'csv' && (
          <div className="flex items-center gap-3">
            <Btn onClick={() => file.current?.click()}><FileUp size={13} /> {t('Load CSV…')}</Btn>
            <span className="text-[11px] text-muted">{t("The meter's format: one code 0–{max} a line, codes used as they are.", { max: CODE_MAX })}</span>
            <input ref={file} type="file" accept=".csv,text/csv,text/plain" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void loadCsv(f); }} />
          </div>
        )}
        {from === 'preset' && (
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => <Btn key={p.id} active={p.id === preset} onClick={() => build({ preset: p.id })}>{t(p.label)}</Btn>)}
          </div>
        )}
        {from === 'preset' && PRESETS.find((p) => p.id === preset)?.fine && (
          <p className="flex gap-1.5 text-[11px] text-muted"><Info size={13} className="shrink-0" /> {t('Several cycles a period: use 200 points or more.')}</p>
        )}
        {from === 'preset' && PRESETS.find((p) => p.id === preset)?.filled && (
          <p className="flex gap-1.5 text-[11px] text-muted">
            <Info size={13} className="shrink-0" />
            {t("A filled picture: the output swings top to bottom on every point. Use {points} points and about 100 kS/s (faster, the output can't follow and only the outline's middle shows), then about one period on the scope (2 ms/div).", { points: lim.maxPts })}
          </p>
        )}
        {from === 'trace' && (traces.length ? (
          <Seg size="xs" value={traces.some((tr) => tr.id === trace) ? trace : traces[0].id} options={traces} onChange={(tr) => build({ trace: tr })} />
        ) : (
          <p className="text-[11px] text-muted">{t('No trace yet: freeze a reference or capture a record on the Scope first.')}</p>
        ))}
        {from !== 'csv' && (
          <>
            <Row label={t('Points')}>
              <SiField label={t('Points')} value={count} fmt={String} onCommit={commitCount} className="w-20 rounded border border-border bg-canvas px-2 py-1 text-right font-mono text-xs" />
            </Row>
            <Slider label={t('Low code')} value={arb.low} min={0} max={CODE_MAX} step={1} show={arb.low} reset={null} onChange={(c) => build({ low: Math.min(c, arb.high - 1) })} />
            <Slider label={t('High code')} value={arb.high} min={0} max={CODE_MAX} step={1} show={arb.high} reset={null} onChange={(c) => build({ high: Math.max(c, arb.low + 1) })} />
          </>
        )}
        <Note text={note} />
      </div>
    </Panel>
  );
}

function MeterPanel({ arb }: { arb: Arb }) {
  const [busy, setBusy] = useState(false);
  const upload = async (codes: Uint16Array) => {
    setBusy(true);
    const err = await io.uploadArb(codes);
    setBusy(false);
    if (!err) setArb({ pending: null });
  };
  return (
    <Panel title={t('On the meter')}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        <dt className="text-muted">{t('Table')}</dt><dd>{SOURCE_TEXT()[arb.source]}</dd>
        <dt className="text-muted">{t('Points')}</dt><dd className="font-mono">{arb.points || '—'}</dd>
      </dl>
      <Btn tone="accent" className="mt-3 w-full" disabled={!arb.pending || busy} onClick={() => arb.pending && void upload(arb.pending)}>
        <Upload size={13} /> {busy ? t('Uploading…') : arb.pending ? t('Upload {n} points', { n: arb.pending.length }) : t('Build a table to upload')}
      </Btn>
      <p className="mt-2 text-[11px] text-muted">{t('Upload turns the output off and selects AWG. The meter keeps the table until it restarts.')}</p>
    </Panel>
  );
}

// `points`: the table the rate applies to, the one playing, else the one about to be uploaded.
function RatePanel({ lim, points }: { lim: ArbLimits; points: number }) {
  const rate = useDev((s) => s.gen.arbRate);
  const [note, setNote] = useState<string | null>(null);
  const setRate = (sps: number | null, typed: string) => {
    const bad = sps === null ? t('"{text}" is not a number: try 48k or 1.5M', { text: typed.trim() }) : rateError(sps, lim);
    setNote(bad && t('{problem}.', { problem: bad }));
    if (!bad) useDev.getState().patch('gen', { arbRate: sps! });
  };
  const commitFreq = (text: string) => { const f = parseHz(text); setRate(f === null ? null : Math.round(f * points), text); };
  return (
    <Panel title={t('Rate')}>
      <div className="space-y-2">
        <Row label={t('Sample rate')}>
          <SiField label={t('Sample rate')} value={rate} fmt={fmtRate} onCommit={(text) => setRate(parseRate(text), text)} className={FIELD} />
        </Row>
        <Row label={t('Frequency')}>
          <SiField label={t('Frequency')} value={points ? rate / points : 0} fmt={(f) => (points ? fmtHz(f) : '—')} disabled={!points} onCommit={commitFreq} className={FIELD} />
        </Row>
        <p className="text-[11px] text-muted">{t("Frequency = rate ÷ points, up to {max}. The meter's screen shows the rate its timer applies.", { max: fmtRate(lim.maxRate) })}</p>
        <Note text={note} />
      </div>
    </Panel>
  );
}

// Switching on here selects AWG first (genDiff sends SOUR:FUNC before OUTP).
function OutputPanel({ loaded }: { loaded: boolean }) {
  const g = useDev((s) => s.gen), model = useDev((s) => s.model);
  const playing = g.shape === 'ARB' && g.out;
  const label = playing ? t('ON') : g.out ? t('ON ({shape})', { shape: genLabel(g.shape) }) : t('OFF');
  return (
    <Panel title={t('Output')}>
      <button
        onClick={() => useDev.getState().patch('gen', g.out ? { out: false } : { shape: 'ARB', out: true })}
        disabled={!loaded && !g.out}
        title={!loaded && !g.out ? t('Upload a table first') : undefined}
        className={clsx(
          'flex w-full items-center justify-center gap-2 rounded-lg border py-4 text-base font-bold transition-all disabled:opacity-40',
          playing ? 'border-success bg-success/15 text-success' : 'border-border bg-canvas text-muted hover:text-fg',
        )}
      >
        <Power size={18} /> {label}
      </button>
      {playing && genHalvesScope(model, g) && <p className="mt-2 flex gap-1.5 text-[11px] text-amber"><Info size={13} className="shrink-0" /> {t(HALVED_NOTE)}</p>}
      {model === 'ZT706S' && <p className="mt-2 text-[11px] text-muted">{t('ZT706S: AWG has not run on hardware upstream yet; levels are nominal.')}</p>}
    </Panel>
  );
}

// One period, each code held until the next (the DAC's steps). The pending table solid, the meter's dimmed.
function Preview({ arb }: { arb: Arb }) {
  const steps = (codes: Uint16Array) => {
    const w = 800 / codes.length, y = (c: number) => (170 - (c / CODE_MAX) * 160).toFixed(1);
    return Array.from(codes, (c, i) => `${i ? 'L' : 'M'}${(i * w).toFixed(1)},${y(c)}H${((i + 1) * w).toFixed(1)}`).join('');
  };
  const label = arb.pending ? t('pending, {n} points (not uploaded)', { n: arb.pending.length }) : arb.loaded ? t('on the meter, {n} points', { n: arb.loaded.length }) : t('no table');
  return (
    <Panel title={t('Preview')} right={<span className="font-mono text-[11px] text-muted">{label}</span>}>
      <svg viewBox="0 0 800 180" className="h-44 w-full" preserveAspectRatio="none">
        {[0, 1, 2, 3].map((i) => <line key={i} x1={i * 200} x2={i * 200} y1="0" y2="180" className="stroke-chart-grid" strokeDasharray="3 5" />)}
        {arb.loaded && <path d={steps(arb.loaded)} fill="none" className="stroke-muted" strokeOpacity={arb.pending ? 0.4 : 1} strokeWidth="2" vectorEffect="non-scaling-stroke" />}
        {arb.pending && <path d={steps(arb.pending)} fill="none" className="stroke-accent" strokeWidth="2.5" vectorEffect="non-scaling-stroke" />}
      </svg>
    </Panel>
  );
}
