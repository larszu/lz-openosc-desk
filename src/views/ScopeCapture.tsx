// The capture controls both scope workspaces share (Trace and Decoder): Run/Stop/Single, the channels'
// ON/OFF and coupling, the Horizontal and Trigger folds, and the keys. Same `scope` slice in both.
import { clsx } from 'clsx';
import { ChevronRight, Play, Square, StepForward } from 'lucide-react';
import { useEffect, useEffectEvent, useRef } from 'react';
import { ch2Off, cmdOff, deviceOf, stepAt, timebaseSteps, useDevice, vdivSteps } from './screens';
import { clamp, fmtTime } from '../format';
import * as io from '../io';
import { patchCh, useDev, type ScopeFold } from '../store';
import { Btn, CH_COLOR, Seg, Slider, Stepper, typingIn } from '../ui';
import { TriggerBody, trigText } from './ScopeTrigger';
import { N_, t } from '../i18n';

const setScope = (p: Partial<ReturnType<typeof useDev.getState>['scope']>) => useDev.getState().patch('scope', p);

const STAT_CLASS: Record<string, string> = {
  TD: 'border-success/40 text-success', RUN: 'border-success/40 text-success', AUTO: 'border-amber/40 text-amber', WAIT: 'border-amber/40 text-amber', STOP: 'border-danger/40 text-danger',
};
const statClass = (stat: string) => STAT_CLASS[stat] ?? 'border-border text-muted';

export function CaptureButtons({ children }: { children?: React.ReactNode }) {
  const stat = useDev((st) => st.scopeStatus.stat);
  const single = useDev((st) => st.scope.sweep === 'SING');
  const stopped = stat === 'STOP';
  return (
    <>
      <Btn tone={stopped ? 'danger' : 'success'} active className="w-24 @max-[46rem]/bar:w-auto" title={t("Run / Stop (Space)")} onClick={() => void (stopped ? io.scopeRun() : io.scopeStop())}>
        {stopped ? <Square size={12} /> : <Play size={12} />}
        <span className="@max-[46rem]/bar:sr-only">{stopped ? t('Stopped') : t('Running')}</span>
      </Btn>
      <Btn onClick={() => void io.scopeSingle()} active={single} title={t("Single (S)")}><StepForward size={13} /> <span className="@max-6xl/bar:sr-only">{t('Single')}</span></Btn>
      {children}
      <span className={clsx('rounded border px-2 py-0.5 font-mono text-xs font-semibold', statClass(stat))}>{stat}</span>
    </>
  );
}

// A sidebar section that folds to one line of its current values; each opens and closes on its own.
// `tail` is a control shown in the header while open, in place of the summary.
export function Fold({ title, summary, open, onToggle, color, lead, tail, children }: {
  title: string; summary: string; open: boolean; onToggle: () => void; color?: string; lead?: React.ReactNode; tail?: React.ReactNode; children?: React.ReactNode;
}) {
  const body = open && children;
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
      {body && <div className="border-t border-border px-4 py-3">{body}</div>}
    </section>
  );
}

export function useFold(id: ScopeFold) {
  const open = useDev((st) => st.scopeFolds.includes(id));
  const onToggle = () => {
    const folds = useDev.getState().scopeFolds;
    useDev.getState().set({ scopeFolds: open ? folds.filter((f) => f !== id) : [...folds, id] });
  };
  return { open, onToggle };
}

export function ChannelSwitch({ i }: { i: 0 | 1 }) {
  const c = useDev((st) => st.scope.ch[i]);
  const last = useDev((st) => st.scope.ch[i].on && !st.scope.ch[1 - i].on);
  const none = useDev((st) => (i === 1 ? ch2Off(deviceOf(st)) : undefined));
  return (
    <button
      onClick={() => patchCh(i, { on: !c.on })}
      disabled={last || !!none}
      aria-label={c.on ? t('Switch CH{n} off', { n: i + 1 }) : t('Switch CH{n} on', { n: i + 1 })}
      aria-pressed={c.on}
      title={none ?? (last ? t('The last enabled channel cannot be switched off') : c.on ? t('Switch off') : t('Switch on'))}
      className="flex shrink-0 items-center disabled:cursor-not-allowed"
    >
      <span className={clsx('flex h-5 w-9 items-center justify-center rounded font-mono text-[11px] font-bold', c.on ? 'text-on-channel' : 'text-on-border')} style={{ background: c.on ? CH_COLOR[i] : 'var(--color-border)' }}>
        {c.on ? t('ON') : t('OFF')}
      </span>
    </button>
  );
}

export function Coupling({ i }: { i: 0 | 1 }) {
  const c = useDev((st) => st.scope.ch[i]), dev = useDevice(), off = !c.on || !!cmdOff(dev, 'CHAN1:COUP');
  return <Seg size="xs" value={c.coup} options={[{ id: 'DC', label: 'DC', disabled: off }, { id: 'AC', label: 'AC', disabled: off }]} onChange={(coup) => patchCh(i, { coup })} />;
}

export function HorizontalFold() {
  const s = useDev((st) => st.scope);
  const xy = useDev((st) => st.xy), dev = useDevice();
  const tb = s.tb, steps = timebaseSteps(dev, xy);
  return (
    <Fold title={t('Horizontal')} summary={`${fmtTime(tb)}/div · ${fmtTime(s.hoff)}`} {...useFold('hor')}>
      <div className="space-y-3">
        <Stepper label={t('Time/div')} value={stepAt(steps, tb)} count={steps.length} display={fmtTime(tb)} onChange={(k) => setScope({ tb: steps[k] })} />
        <Slider label={t('Offset')} off={cmdOff(dev, 'TIM:OFFS')} value={s.hoff / tb} min={-5} max={5} step={0.1} show={fmtTime(s.hoff)} onChange={(d) => setScope({ hoff: d * tb })} />
      </div>
    </Fold>
  );
}

const SWEEP_LABEL = { AUTO: N_('Auto'), NORM: N_('Normal'), SING: N_('Single') };

export function TriggerFold({ say }: { say: (m: string) => void }) {
  const s = useDev((st) => st.scope);
  const ch2 = ch2Off(useDevice());
  return (
    <Fold title={t("Trigger")} summary={`${trigText(s.trig)} · ${t(SWEEP_LABEL[s.sweep])}`} {...useFold('trig')}
      tail={<Seg size="xs" value={s.trig.src} options={[{ id: 1, label: 'CH1', disabled: !s.ch[0].on }, { id: 2, label: 'CH2', disabled: !s.ch[1].on, title: ch2 }]} onChange={(src) => setScope({ trig: { ...s.trig, src } })} />}
    >
      <TriggerBody s={s} set={setScope} say={say} />
    </Fold>
  );
}

export const KEYS_HELP = N_('Keys: Space Run/Stop · S Single · ←/→ Time/div · ↑/↓ Volts/div · 1/2 pick the channel for ↑/↓ · Esc end the zoom · stopped: , / . an older / newer frame, Home/End the oldest / held one');
export const CAPTURE_KEYS_HELP = N_('Keys: Space Run/Stop · S Single · ←/→ Time/div');

// Esc ends a zoom, unless it closes an open menu (Export, Reference) first: one Esc, one thing.
// Trace only (`channels`): the Decoder has no zoom.
const zoomKeys = (st: ReturnType<typeof useDev.getState>, channels: boolean) =>
  (channels && io.heldZoom(st) && !document.querySelector(':popover-open') ? { Escape: io.resetZoom } : {});
// Frame history while it can be stepped. , and . by their place on the keyboard (e.code): e.key is another letter on
// a non-US layout (Ukrainian б ю).
const historyKeys = (st: ReturnType<typeof useDev.getState>, channels: boolean) =>
  (channels && io.historyOn(st) ? { Comma: () => io.stepHistory(1), Period: () => io.stepHistory(-1), Home: () => io.showHistory(Infinity), End: () => io.showHistory(0) } : {});
const BY_CODE = new Set(['Comma', 'Period']);
const keyOf = (e: KeyboardEvent) => (BY_CODE.has(e.code) ? e.code : e.key.length === 1 ? e.key.toLowerCase() : e.key);

// Hands on the probes: the keys step the same lists as the sidebar steppers (← → and ↓ ↑ as its ‹ ›).
// Same guards as the generator's type-to-focus: no modifier key, not typing in a field, no dialog open.
// `channels`: also ↑/↓ Volts/div and 1/2 (the Trace; the Decoder shows no V/div).
export function useScopeKeys(say: (m: string) => void, channels: boolean) {
  const sel = useRef<0 | 1>(0);
  const toast = useEffectEvent(say);
  useEffect(() => {
    const say = (m: string) => toast(m);
    const onKey = (e: KeyboardEvent) => {
      const st = useDev.getState(), dev = deviceOf(st);
      const field = typingIn(e);
      const slider = (e.target as Element).matches('input[type="range"]'); // its own arrow keys
      const dialog = document.querySelector('[role="dialog"]') !== null; // the Measure picker
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || field || dialog || st.shot || st.panel || st.lease || st.link !== 'connected') return;
      const s = st.scope, i = sel.current, arrow = e.key.startsWith('Arrow');
      if (arrow && slider) return;
      const step = (k: number, n: number, d: number) => clamp(k + d, 0, n - 1);
      const vdiv = (d: number) => {
        if (!s.ch[i].on) return say(t('CH{n} is off', { n: i + 1 }));
        const steps = vdivSteps(dev);
        patchCh(i, { vdivMv: steps[step(stepAt(steps, s.ch[i].vdivMv), steps.length, d)] });
      };
      const tb = (d: number) => { const steps = timebaseSteps(dev, st.xy); st.patch('scope', { tb: steps[step(stepAt(steps, s.tb), steps.length, d)] }); };
      const once = (f: () => void) => { if (!e.repeat) f(); };
      const act: Record<string, () => void> = {
        ' ': () => once(() => void (st.scopeStatus.stat === 'STOP' ? io.scopeRun() : io.scopeStop())),
        s: () => once(() => void io.scopeSingle()),
        ArrowLeft: () => tb(-1), ArrowRight: () => tb(1),
        ...(channels ? {
          ArrowDown: () => vdiv(-1), ArrowUp: () => vdiv(1),
          1: () => { sel.current = 0; say(t('CH1: ↑/↓ step its Volts/div')); },
          2: () => { if (!ch2Off(dev)) { sel.current = 1; say(t('CH2: ↑/↓ step its Volts/div')); } },
        } : {}),
      };
      Object.assign(act, zoomKeys(st, channels), historyKeys(st, channels));
      const run = act[keyOf(e)];
      if (!run) return;
      e.preventDefault(); // no page scroll, and Space doesn't also click the focused button
      run();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [channels]);
}
