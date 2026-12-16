import { clsx } from 'clsx';
import { FileText, Binary, ChevronRight, Crosshair, Info, Download, ImageDown, Keyboard, ListChecks, Play, RotateCcw, Sparkles, Square, StepForward, Waves, Zap } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { genHalvesScope, HALVED_NOTE, interleaveBlockers, MEM_DEPTHS, probesFor, TIMEBASES, vdiv, VDIV_MV, XY_TB_MAX } from '../device';
import { approxFreq } from '../dsp';
import { fmtStable, fmtTime, fmtVolt } from '../format';
import * as io from '../io';
import { useDev, type Channel, type CursorMode, type Interp, type Persist, type ScopeFold, type State } from '../store';
import { colors } from '../theme';
import { Btn, CH_COLOR, Columns, M, Panel, Row, Seg, Select, Slider, Stepper, Toggle } from '../ui';
import { DecodePanel } from './ScopeDecode';
import { fftPngText, FONT, SpectrumPanel, SpectrumReadout, wrap } from './ScopeFft';
import { TriggerBody, trigText } from './ScopeTrigger';
import { ScopeAnalysis } from './ScopeAnalysis';
import { SerialDecode } from './SerialDecode';
import { MeasPicker, MeasTable, useFrameTick } from './ScopeMeas';
import { useShown, useXyGuard, XyControls } from './ScopeXy';
import { draw, hasT, hasV, isRolling, timeWindow, type Cur, type CurLine } from './scopeCanvas';
import { reportDoc } from './scopeReport';
import { PersistLayer } from './scopeDisplay';

const CURSOR_OPTS: { id: CursorMode; label: string }[] = [{ id: 'OFF', label: 'Off' }, { id: 'T', label: 'Time' }, { id: 'V', label: 'Level' }, { id: 'TV', label: 'Both' }];
const INTERP_OPTS: { id: Interp; label: string }[] = [{ id: 'lines', label: 'Lines' }, { id: 'sinc', label: 'sin x/x' }];
const PERSIST_OPTS: { id: Persist; label: string }[] = [{ id: 'off', label: 'Persist off' }, { id: '0.5', label: 'Persist 0.5 s' }, { id: '2', label: 'Persist 2 s' }, { id: 'inf', label: 'Persist ∞' }];
const INTERP_HELP = 'sin(x)/x: between sparse samples (fast timebases, ≥ 4 px a sample) draw the band-limited reconstruction instead of straight lines';
const CURSOR_CLASS: Record<CursorMode, string | false> = { OFF: false, T: 'cursor-ew-resize', V: 'cursor-ns-resize', TV: 'cursor-crosshair' };

function nearestLine(c: Cur, mode: CursorMode, x: number, y: number, w: number, h: number): CurLine {
  const lines: [CurLine, number][] = [];
  if (hasT(mode)) lines.push(['a', Math.abs(x - c.a) * w], ['b', Math.abs(x - c.b) * w]);
  if (hasV(mode)) lines.push(['ya', Math.abs(y - c.ya) * h], ['yb', Math.abs(y - c.yb) * h]);
  return lines.reduce((m, l) => (l[1] < m[1] ? l : m))[0];
}

export function Scope() {
  const s = useDev((st) => st.scope);
  // Not the whole scopeStatus: it is a new object every status poll (500 ms), and this is the whole view.
  const stat = useDev((st) => st.scopeStatus.stat);
  const srate = useDev((st) => st.scopeStatus.srate);
  const halved = genHalvesScope(useDev((st) => st.model), useDev((st) => st.gen));
  const patch = useDev((st) => st.patch);
  const { xy, cursors: shownCursors, fft: showFft, decode: showDecode } = useShown();
  const [toast, setToast] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const cur = useRef<Cur>({ a: 0.3, b: 0.7, ya: 0.3, yb: 0.55, drag: null });
  const fftCanvas = useRef<HTMLCanvasElement>(null);
  const onDrag = useRef(() => {}); // the cursor readouts follow a drag (set by Measurements)

  const set = (p: Partial<typeof s>) => patch('scope', p);
  const setCh = (i: 0 | 1, p: Partial<Channel>) => {
    const ch = [...s.ch] as [Channel, Channel];
    ch[i] = { ...ch[i], ...p };
    set({ ch });
  };
  const stopped = stat === 'STOP';
  const say = (m: string, ms = 3000) => { setToast(m); setTimeout(() => setToast((t) => (t === m ? null : t)), ms); };
  const auto = async () => { setToast('Auto setup… (frame reads paused)'); say(await io.scopeAuto(), 4000); };
  const closePicker = useCallback(() => setPicking(false), []);
  const csv = async () => { setToast('Fetching full record…'); await io.exportScopeCsv(); setToast(null); };

  useDrawLoop(canvas, cur);
  useXyGuard();
  useScopeKeys(say);

  const onPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (shownCursors === 'OFF') return;
    const r = e.currentTarget.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    const c = cur.current;
    if (e.type === 'pointerdown') {
      c.drag = nearestLine(c, shownCursors, x, y, r.width, r.height);
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    if (e.type === 'pointerup') c.drag = null;
    if (c.drag) {
      c[c.drag] = Math.min(1, Math.max(0, c.drag.startsWith('y') ? y : x));
      onDrag.current();
    }
  };

  return (
    <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
      <div className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Btn tone={stopped ? 'danger' : 'success'} active className="w-24" title="Run / Stop (Space)" onClick={() => void (stopped ? io.scopeRun() : io.scopeStop())}>
            {stopped ? <><Square size={12} /> Stopped</> : <><Play size={12} /> Running</>}
          </Btn>
          <Btn onClick={() => void io.scopeSingle()} active={s.sweep === 'SING'} title="Single (S)"><StepForward size={13} /> Single</Btn>
          <Btn onClick={() => void io.scopeForce()} disabled={stat !== 'WAIT'} title="TFORce"><Zap size={13} /> Force</Btn>
          <Btn onClick={() => void auto()}><Sparkles size={13} /> Auto</Btn>
          <span className={clsx('rounded border px-2 py-0.5 font-mono text-xs font-semibold', statClass(stat))}>{stat}</span>
          {toast && <span className="text-xs text-muted">{toast}</span>}
          <PlotTools onReport={() => reportDoc(canvas.current!)} onCsv={() => void csv()} onPng={() => savePng(canvas.current!, showFft ? fftCanvas.current : null)} />
        </div>

        <div className="relative overflow-hidden rounded-lg border border-border bg-plot">
          <PlotHeader s={s} srate={srate} halved={halved} />
          <canvas
            ref={canvas}
            onPointerDown={onPointer}
            onPointerMove={onPointer}
            onPointerUp={onPointer}
            className={canvasClass(showFft, shownCursors, xy)}
          />
          <ChannelLabels s={s} xy={xy} />
          {picking && <MeasPicker onClose={closePicker} />}
        </div>

        {showFft && <SpectrumPanel canvas={fftCanvas} />}
        {showDecode && <DecodePanel />}

        <Measurements cur={cur} onDrag={onDrag} onPick={() => setPicking(true)} />

        <SerialDecode />
        <ScopeAnalysis />
      </div>

      <Sidebar s={s} set={set} setCh={setCh} say={say} />
    </div>
  );
}


const KEYS_HELP = 'Keys: Space Run/Stop · S Single · ←/→ Time/div · ↑/↓ Volts/div · 1/2 pick the channel for ↑/↓ (off while the remote panel is open)';

// Hands on the probes: the keys step the same lists as the sidebar steppers (← → and ↓ ↑ as its ‹ ›).
// Same guards as the generator's type-to-focus: no modifier key, not typing in a field, no dialog open.
function useScopeKeys(say: (m: string) => void) {
  const sel = useRef<0 | 1>(0);
  const toast = useRef(say);
  toast.current = say;
  useEffect(() => {
    const say = (m: string) => toast.current(m);
    const onKey = (e: KeyboardEvent) => {
      const st = useDev.getState();
      const field = (e.target as Element).matches('input:not([type="range"]), textarea, select');
      const slider = (e.target as Element).matches('input[type="range"]'); // its own arrow keys
      const dialog = document.querySelector('[role="dialog"]') !== null; // the Measure picker
      // The remote panel's own shortcuts (arrows, F1–F4…) press device keys while it is open.
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || field || dialog || st.shot || st.panel || st.lease || st.link !== 'connected') return;
      const s = st.scope, i = sel.current, arrow = e.key.startsWith('Arrow');
      if (arrow && slider) return;
      const step = (k: number, n: number, d: number) => Math.min(n - 1, Math.max(0, k + d));
      const vdiv = (d: number) => {
        if (!s.ch[i].on) return say(`CH${i + 1} is off`);
        const ch = [...s.ch] as [Channel, Channel];
        ch[i] = { ...ch[i], vdivMv: VDIV_MV[step(VDIV_MV.indexOf(ch[i].vdivMv), VDIV_MV.length, d)] };
        st.patch('scope', { ch });
      };
      const tb = (d: number) => st.patch('scope', { tb: step(s.tb, st.xy ? XY_TB_MAX + 1 : TIMEBASES.length, d) });
      const once = (f: () => void) => { if (!e.repeat) f(); };
      const act: Record<string, () => void> = {
        ' ': () => once(() => void (st.scopeStatus.stat === 'STOP' ? io.scopeRun() : io.scopeStop())),
        s: () => once(() => void io.scopeSingle()),
        ArrowLeft: () => tb(-1), ArrowRight: () => tb(1), ArrowDown: () => vdiv(-1), ArrowUp: () => vdiv(1),
        1: () => { sel.current = 0; say('CH1: ↑/↓ step its Volts/div'); },
        2: () => { sel.current = 1; say('CH2: ↑/↓ step its Volts/div'); },
      };
      const run = act[e.key.length === 1 ? e.key.toLowerCase() : e.key];
      if (!run) return;
      e.preventDefault(); // no page scroll, and Space doesn't also click the focused button
      run();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

// A slow record's progress; re-renders with each status poll, which is what moves the seconds.
const STAT_CLASS: Record<string, string> = {
  TD: 'border-success/40 text-success', RUN: 'border-success/40 text-success', AUTO: 'border-amber/40 text-amber', WAIT: 'border-amber/40 text-amber', STOP: 'border-danger/40 text-danger',
};
const statClass = (stat: string) => STAT_CLASS[stat] ?? 'border-border text-muted';

function PlotHeader({ s, srate, halved }: { s: State['scope']; srate: number; halved: boolean }) {
  const tb = TIMEBASES[s.tb];
  return (
    <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex justify-between px-3 py-1.5 font-mono text-[11px] text-muted">
      <span>
        {fmtTime(tb)}/div · {fmtSps(srate)}{halved && <span className="text-amber" title={HALVED_NOTE}> (GEN: max /2)</span>} · {(s.mdepth / 1024).toFixed(0)}K pts
        {!isRolling(s) && s.mdepth / srate > 1 && <CaptureAge />}
      </span>
      <span>T {trigText(s.trig)}</span>
    </div>
  );
}

const canvasClass = (short: boolean, cursors: CursorMode, xy: boolean) => clsx(
  'block', short ? 'h-[clamp(240px,40vh,460px)]' : 'h-[clamp(320px,58vh,680px)]', CURSOR_CLASS[cursors],
  xy ? 'mx-auto aspect-5/4 max-w-full' : 'w-full', // X-Y: square divisions, so a circle stays round
);

function ChannelLabels({ s, xy }: { s: State['scope']; xy: boolean }) {
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 flex gap-4 px-3 py-1.5 font-mono text-[11px]">
      {s.ch.map((c, i) => c.on && (
        <span key={i} style={{ color: CH_COLOR[i] }}>{xy && (i ? 'Y ' : 'X ')}CH{i + 1} {fmtVolt(vdiv(c))}/div {c.coup} ×{c.probe}</span>
      ))}
    </div>
  );
}

// The view tools: Y-T/XY first; cursors, FFT and Decode only in Y-T.
function PlotTools({ onCsv, onPng, onReport }: { onCsv: () => void; onPng: () => void; onReport: () => void }) {
  const cursors = useDev((st) => st.cursors);
  const fft = useDev((st) => st.fft);
  const decode = useDev((st) => st.decode);
  const xy = useDev((st) => st.xy);
  const interp = useDev((st) => st.scopeInterp);
  const persist = useDev((st) => st.scopePersist);
  const setView = useDev((st) => st.set);
  return (
    <div className="ml-auto flex flex-wrap items-center gap-2">
      <XyControls />
      {!xy && <>
        <span className="flex items-center gap-1.5 text-xs text-muted"><Crosshair size={13} /><Seg size="xs" value={cursors} options={CURSOR_OPTS} onChange={(c) => setView({ cursors: c })} /></span>
        <span title={INTERP_HELP}><Seg size="xs" value={interp} options={INTERP_OPTS} onChange={(v) => setView({ scopeInterp: v })} /></span>
        <Select label="Persistence" value={persist} options={PERSIST_OPTS} onChange={(v) => setView({ scopePersist: v })} />
        <Btn active={fft} onClick={() => setView({ fft: !fft })}><Waves size={13} /> FFT</Btn>
        <Btn active={decode} title="Show the meter's protocol decoder result" onClick={() => setView({ decode: !decode })}><Binary size={13} /> Decode</Btn>
      </>}
      <span role="img" aria-label={KEYS_HELP} title={KEYS_HELP} className="text-muted"><Keyboard size={15} /></span>
      <Btn title="Fetch the full record and save CSV" onClick={onCsv}><Download size={13} /> CSV</Btn>
      <Btn title="Save plot as PNG" onClick={onPng}><ImageDown size={13} /></Btn>
      <Btn title="Save a printable HTML report: screenshot, settings, measurements, multimeter statistics" onClick={onReport}><FileText size={13} /> Report</Btn>
    </div>
  );
}

function CaptureAge() {
  const capture = useDev((st) => st.scopeStatus.capture);
  const waiting = useDev((st) => st.scopeStatus.stat === 'WAIT');
  if (!capture.active) return null;
  return <span className="text-amber"> · {waiting ? 'waiting' : 'capturing'} {Math.round((performance.now() - capture.since) / 1000)} s</span>;
}

function InterleaveState({ requested, state }: { requested: State['scope']['interleave']; state: State['scopeStatus']['interleave'] }) {
  if (requested === 'OFF' || !state) return null;
  if (state.active) return <p className="text-[11px] text-success">Interleave in force</p>;
  const why = interleaveBlockers(state.blockers);
  return <p className="text-[11px] text-amber">Not in force{why.length ? `: ${why.join(', ')}` : ''}</p>;
}

function ChannelBody({ i, c, onChange }: { i: 0 | 1; c: Channel; onChange: (p: Partial<Channel>) => void }) {
  const color = CH_COLOR[i], probes = useDev((s) => probesFor(s.idn?.fw));
  return (
    <div className={clsx('space-y-3', !c.on && 'pointer-events-none opacity-40')}>
      <Stepper label="Volts/div" value={VDIV_MV.indexOf(c.vdivMv)} count={VDIV_MV.length} display={fmtVolt(vdiv(c))} color={color} onChange={(k) => onChange({ vdivMv: VDIV_MV[k] })} />
      <Slider label="Position" value={c.offsetDiv} min={-4} max={4} step={0.05} show={`${c.offsetDiv.toFixed(2)} div`} color={color} onChange={(offsetDiv) => onChange({ offsetDiv })} />
      <Row label="Probe">
        <Select label={`CH${i + 1} probe`} value={c.probe} options={probes.map((p) => ({ id: p, label: `×${p}` }))} onChange={(probe) => onChange({ probe })} />
      </Row>
    </div>
  );
}

// A sidebar section that folds to one line of its current values; each opens and closes on its own.
// `tail` is a control shown in the header while open, in place of the summary.
function Fold({ title, summary, open, onToggle, color, lead, tail, children }: {
  title: string; summary: string; open: boolean; onToggle: () => void; color?: string; lead?: React.ReactNode; tail?: React.ReactNode; children: React.ReactNode;
}) {
  return (
    <section className="rounded-lg border border-border bg-panel" style={{ borderColor: open && color ? `color-mix(in srgb, ${color} 33.33%, transparent)` : undefined }}>
      <div className="flex items-center gap-2 px-3">
        {lead}
        <button onClick={onToggle} aria-expanded={open} className="flex min-w-0 flex-1 items-center gap-2 py-2.5 text-left text-sm font-semibold">
          <ChevronRight size={14} className={clsx('shrink-0 text-muted transition-transform', open && 'rotate-90')} />
          <span style={{ color }}>{title}</span>
          {!open && <span className="ml-auto truncate font-mono text-[11px] font-normal text-muted">{summary}</span>}
        </button>
        {open && tail}
      </div>
      {open && <div className="border-t border-border px-4 py-3">{children}</div>}
    </section>
  );
}

const SWEEP_LABEL = { AUTO: 'Auto', NORM: 'Normal', SING: 'Single' };

function Sidebar({ s, set, setCh, say }: {
  s: State['scope']; set: (p: Partial<State['scope']>) => void; setCh: (i: 0 | 1, p: Partial<Channel>) => void; say: (m: string) => void;
}) {
  const open = useDev((st) => st.scopeFolds);
  const fold = (id: ScopeFold) => ({
    open: open.includes(id),
    onToggle: () => useDev.getState().set({ scopeFolds: open.includes(id) ? open.filter((f) => f !== id) : [...open, id] }),
  });
  const srate = useDev((st) => st.scopeStatus.srate);
  const xy = useDev((st) => st.xy);
  const tb = TIMEBASES[s.tb];
  return (
    <aside className="space-y-2">
      {([0, 1] as const).map((i) => {
        const c = s.ch[i], other = s.ch[1 - i];
        const lead = (
          <button
            onClick={() => setCh(i, { on: !c.on })}
            disabled={c.on && !other.on}
            aria-label={`Switch CH${i + 1} ${c.on ? 'off' : 'on'}`}
            aria-pressed={c.on}
            title={c.on && !other.on ? 'The last enabled channel cannot be switched off' : c.on ? 'Switch off' : 'Switch on'}
            className={clsx('flex h-5 w-9 shrink-0 items-center justify-center rounded font-mono text-[11px] font-bold disabled:cursor-not-allowed', c.on ? 'text-on-channel' : 'text-on-border')}
            style={{ background: c.on ? CH_COLOR[i] : 'var(--color-border)' }}
          >
            {c.on ? 'ON' : 'OFF'}
          </button>
        );
        const summary = c.on ? `${fmtVolt(vdiv(c))}/div · ${c.coup} · ×${c.probe} · ${c.offsetDiv.toFixed(2)} div` : 'off';
        const coupling = (
          <Seg size="xs" value={c.coup} options={[{ id: 'DC', label: 'DC', disabled: !c.on }, { id: 'AC', label: 'AC', disabled: !c.on }]} onChange={(coup) => setCh(i, { coup })} />
        );
        return (
          <Fold key={i} title={`CH${i + 1}`} color={CH_COLOR[i]} lead={lead} tail={coupling} summary={summary} {...fold(i ? 'ch1' : 'ch0')}>
            <ChannelBody i={i} c={c} onChange={(p) => setCh(i, p)} />
          </Fold>
        );
      })}
      <Fold title="Horizontal" summary={`${fmtTime(tb)}/div · ${fmtTime(s.hoff)}`} {...fold('hor')}>
        <div className="space-y-3">
          <Stepper label="Time/div" value={s.tb} count={xy ? XY_TB_MAX + 1 : TIMEBASES.length} display={fmtTime(tb)} onChange={(tb) => set({ tb })} />
          <Slider label="Offset" value={s.hoff / tb} min={-5} max={5} step={0.1} show={fmtTime(s.hoff)} onChange={(d) => set({ hoff: d * tb })} />
        </div>
      </Fold>
      <Fold title="Trigger" summary={`${trigText(s.trig)} · ${SWEEP_LABEL[s.sweep]}`} {...fold('trig')}
        tail={<Seg size="xs" value={s.trig.src} options={[{ id: 1, label: 'CH1', disabled: !s.ch[0].on }, { id: 2, label: 'CH2', disabled: !s.ch[1].on }]} onChange={(src) => set({ trig: { ...s.trig, src } })} />}
      >
        <TriggerBody s={s} set={set} say={say} />
      </Fold>
      <Fold title="Acquisition" summary={`${(s.mdepth / 1024).toFixed(0)}K · ${fmtSps(srate)}${s.roll ? ' · roll' : ''}`} {...fold('acq')}>
        <AcquisitionBody s={s} set={set} />
      </Fold>
    </aside>
  );
}

function AcquisitionBody({ s, set }: { s: State['scope']; set: (p: Partial<State['scope']>) => void }) {
  const status = useDev((st) => st.scopeStatus);
  const model = useDev((st) => st.model);
  const halved = genHalvesScope(model, useDev((st) => st.gen));
  const depths = MEM_DEPTHS.map((d) => (s.ch[0].on && s.ch[1].on ? d / 2 : d));
  return (
    <div className="space-y-3">
      <Row label="Points / channel">
        <Select label="Memory depth" value={depths.reduce((b, d) => (Math.abs(d - s.mdepth) < Math.abs(b - s.mdepth) ? d : b))} options={depths.map((d) => ({ id: d, label: `${d / 1024}K` }))} onChange={(mdepth) => set({ mdepth })} />
      </Row>
      <Row label="Sample rate"><span className="font-mono">{fmtSps(status.srate)}</span></Row>
      {halved && <p className="flex gap-1.5 text-[11px] text-amber"><Info size={13} className="shrink-0" /> {HALVED_NOTE}</p>}
      <Toggle label="Roll mode (slow timebases)" on={s.roll} onChange={(roll) => set({ roll })} />
      <Row label="CH1 interleave">
        <Seg
          size="xs" value={s.interleave} onChange={(interleave) => set({ interleave })}
          options={[{ id: 'OFF', label: 'Off' }, { id: 'ON', label: 'On', disabled: s.ch[1].on }, { id: 'AUTO', label: 'Auto' }]}
        />
      </Row>
      <InterleaveState requested={s.interleave} state={status.interleave} />
      <p className="text-[11px] text-muted">On doubles CH1 to 200 MSa/s with CH2 off{model === 'ZT703S' ? ' (experimental on the ZT703S)' : ''}; Auto interleaves only where the firmware's rule allows it (CH1 alone at 10 or 25 ns/div). Two channels split the memory budget.</p>
    </div>
  );
}


// A cursor drag re-renders only this panel, not the whole Scope view.
function Measurements({ cur, onDrag, onPick }: { cur: React.RefObject<Cur>; onDrag: React.RefObject<() => void>; onPick: () => void }) {
  const s = useDev((st) => st.scope);
  const { cursors, fft } = useShown();
  useFrameTick(); // ΔT follows the frame's span
  const [, setDragTick] = useState(0);
  useEffect(() => { onDrag.current = () => setDragTick((t) => t + 1); }, [onDrag]);
  const exps = useRef(new Map<string, number>()); // sticky SI prefix per readout (fmtStable)
  const f0 = io.scopeData.frames[0];
  const c = cur.current;
  const dt = (c.b - c.a) * timeWindow(s, f0).span;
  const fmt = (key: string, v: number, unit: string, digits: number) => {
    const r = fmtStable(v, unit, digits, exps.current.get(key));
    exps.current.set(key, r.exp);
    return r.text;
  };
  return (
    <Panel>
      <div className="grid gap-y-2.5 font-mono text-xs">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1"><MeasTable /></div>
          <Btn onClick={onPick} title="Choose the readouts shown here (all of them, with their current values)"><ListChecks size={13} /> Measure</Btn>
          <Btn onClick={io.resetMeasStats} title="Restart min, max, mean, σ and n (a setting change does it too)"><RotateCcw size={13} /> Reset</Btn>
        </div>
        {fft && <SpectrumReadout />}
        {cursors !== 'OFF' && (
          <Columns className="border-t border-border pt-1.5 text-accent" head={<span className="font-bold" title="drag the lines on the plot">CUR</span>}>
            {hasT(cursors) && [<M key="dt" l="ΔT" v={fmt('dt', Math.abs(dt), 's', 4)} />, <M key="1dt" l="1/ΔT" v={fmt('1dt', dt ? 1 / Math.abs(dt) : NaN, 'Hz', 4)} />]}
            {hasV(cursors) && s.ch.map((ch, i) => ch.on && <M key={i} l={`ΔV CH${i + 1}`} v={fmt(`dv${i}`, Math.abs(c.yb - c.ya) * 8 * vdiv(ch), 'V', 4)} />)}
          </Columns>
        )}
      </div>
    </Panel>
  );
}

// rAF loop reads io.scopeData and the store directly: frames never go through React state. It draws
// only when something drawn changed: a new frame array, the settings, the cursors, the canvas size.
function useDrawLoop(ref: React.RefObject<HTMLCanvasElement | null>, cur: React.RefObject<Cur>) {
  useEffect(() => {
    let raf = 0, last: unknown[] = [];
    const layer = new PersistLayer(); // this plot's persisted traces
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const st = useDev.getState(), c = ref.current!, k = cur.current;
      const now = [io.scopeData.frames, st.scope, st.cursors, st.xy, st.xyStyle, st.theme, st.scopeInterp, st.scopePersist, k.a, k.b, k.ya, k.yb, c.clientWidth, c.clientHeight, devicePixelRatio];
      if (now.every((v, i) => v === last[i])) return;
      last = now;
      draw(c, st.scope, io.scopeData.frames, k, st.cursors, st.xy ? st.xyStyle : null, { interp: st.scopeInterp, persist: st.scopePersist, layer });
    };
    raf = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(raf); layer.reset(); };
  }, [ref, cur]);
}

function fmtSps(r: number) {
  if (!Number.isFinite(r)) return '— Sa/s';
  return r >= 1e6 ? `${+(r / 1e6).toPrecision(3)} MSa/s` : r >= 1e3 ? `${+(r / 1e3).toPrecision(3)} kSa/s` : `${+r.toPrecision(3)} Sa/s`;
}

// The plot as on screen (FFT too when shown) on the plot's background, with the settings, basic
// readouts per channel and the notes for readings known to be off written below.
function savePng(trace: HTMLCanvasElement, spectrum: HTMLCanvasElement | null) {
  const dpr = devicePixelRatio || 1, pad = 8 * dpr, row = 16 * dpr, W = trace.width;
  const out = document.createElement('canvas'), g = out.getContext('2d')!;
  g.font = FONT(dpr);
  const lines = pngLines(g, W - 2 * pad, spectrum !== null);
  const top = trace.height + (spectrum?.height ?? 0);
  out.width = W; // resizing resets the context
  out.height = top + lines.length * row + 2 * pad;
  g.fillStyle = colors().plot;
  g.fillRect(0, 0, out.width, out.height);
  g.drawImage(trace, 0, 0);
  if (spectrum) g.drawImage(spectrum, 0, trace.height);
  g.font = FONT(dpr);
  lines.forEach(({ text, color }, i) => { g.fillStyle = color; g.fillText(text, pad, top + pad + row * (i + 0.75)); });
  out.toBlob((b) => b && io.download(`scope-${Date.now()}.png`, b), 'image/png');
}

function pngLines(g: CanvasRenderingContext2D, width: number, withFft: boolean) {
  const { scope: s, scopeStatus, xy } = useDev.getState();
  const lines: { text: string; color: string }[] = [], notes: string[] = [];
  const add = (parts: string[], sep: string, color: string) => { for (const text of wrap(g, parts, sep, width)) lines.push({ text, color }); };
  add([
    `${fmtTime(TIMEBASES[s.tb])}/div`, fmtSps(scopeStatus.srate), `${(s.mdepth / 1024).toFixed(0)}K pts`,
    `trigger ${trigText(s.trig)}`,
  ], ' · ', colors().muted);
  s.ch.forEach((c, i) => {
    if (!c.on) return;
    const m = io.scopeData.meas[i];
    const parts = [`${xy ? (i ? 'Y ' : 'X ') : ''}CH${i + 1} ${fmtVolt(vdiv(c))}/div ${c.coup} ×${c.probe}`];
    if (m) {
      parts.push(`Freq ${approxFreq(m.src) ? '≈ ' : ''}${fmtStable(m.freq, 'Hz', 5).text}`, `Vpp ${fmtStable(m.vpp, 'V', 4).text}`);
      if (m.clipped) notes.push(`CH${i + 1} clipped: Vpp reads low. Raise volts/div or move the trace.`);
    }
    add(parts, '   ', colors().ch[i]);
  });
  if (withFft) {
    const fft = fftPngText();
    add(fft.cells, '   ', colors().fft);
    notes.push(...fft.notes);
  }
  for (const note of notes) add(note.split(' '), ' ', colors().amber);
  return lines;
}
