// MATH: CH1 op CH2 as a third Y-T trace (view-only, never sent). The trace comes from io (scopeData.math),
// drawn by scopeCanvas; here the toolbar control, its sidebar fold and the label text.
import { Sigma } from 'lucide-react';
import { vdiv } from '../device';
import { MATH_SCALES, mathScaleNear, mathUnit, type MathOp } from '../frame';
import { fmtStable, fmtVolt } from '../format';
import { mathBlocker, useDev, type State } from '../store';
import { Refusal, SegOrSelect, SiField, Slider, Stepper, Toggle, useOhms } from '../ui';
import { FIELD } from './Bode';
import { Fold, useFold } from './ScopeCapture';
import { t } from '../i18n';

export const MATH_COLOR = 'var(--color-math)';
const OP_LABEL: Record<MathOp, string> = { ADD: 'CH1+CH2', SUB: 'CH1−CH2', MUL: 'CH1×CH2' };
const OPS: { id: State['math']['op']; label: string }[] = [{ id: 'OFF', label: 'Off' }, { id: 'ADD', label: '+' }, { id: 'SUB', label: '−' }, { id: 'MUL', label: '×' }];

// V/div, or V²/div for ×: a plain number there, since a prefix on V² (mV²) reads like (mV)².
const scaleText = (m: State['math']) => {
  const unit = mathUnit(m.op, m.perR);
  return unit === 'V²' ? `${m.scale} V²` : unit === 'V' ? fmtVolt(m.scale) : fmtStable(m.scale, unit, 1).text;
};
const ohm = (r: number) => fmtStable(r, 'Ω', 3).text;
const opText = (m: State['math'], r: number) => `${OP_LABEL[m.op as MathOp]}${m.perR ? ` ÷${ohm(r)}` : ''}`;
export const mathLabel = (m: State['math'], r: number, name = 'M') => (m.op === 'OFF' ? '' : `${name} ${opText(m, r)} ${scaleText(m)}/div`);

const setMath = (p: Partial<State['math']>) => useDev.getState().set({ math: { ...useDev.getState().math, ...p } });

// The step nearest CH1's V/div (CH1 × CH2's for ×), ÷ R when on: where a new operation, ÷ R or R starts.
function mathStart(op: MathOp, perR: boolean, r: number): Pick<State['math'], 'scale' | 'offsetDiv'> {
  const [a, b] = useDev.getState().scope.ch.map(vdiv);
  return { offsetDiv: 0, scale: mathScaleNear((op === 'MUL' ? a * b : a) / (perR ? r : 1)) };
}

function choose(op: State['math']['op']) {
  const { math, mathR } = useDev.getState();
  if (op === math.op) return;
  setMath(op === 'OFF' ? { op } : { op, ...mathStart(op, math.perR, mathR) });
}

export function MathControls() {
  const op = useDev((st) => st.math.op);
  const why = useDev(mathBlocker);
  return (
    <span className="flex items-center gap-1.5 text-xs text-muted" title={why ?? (op === 'OFF' ? undefined : t('While on, CH1 and CH2 are read as samples (as X-Y): no peak glitch capture.'))}>
      <Sigma size={13} aria-label="MATH" />
      <SegOrSelect label="MATH" value={op} onChange={choose} options={OPS.map((o) => ({
        ...o,
        label: o.id === 'OFF' ? t('Off') : o.label,
        title: o.id === 'OFF' ? t('No MATH trace') : why ?? t('{op}. While on, CH1 and CH2 are read as samples (as X-Y): no peak glitch capture.', { op: OP_LABEL[o.id] }),
        disabled: o.id !== 'OFF' && o.id !== op && !!why,
      }))} />
      {op !== 'OFF' && why && <span className="text-amber">{why}</span>}
    </span>
  );
}

export function MathFold() {
  const m = useDev((st) => st.math);
  const fold = useFold('math');
  const r = useDev((st) => st.mathR);
  if (m.op === 'OFF') return null;
  const unit = mathUnit(m.op, m.perR);
  return (
    <Fold title="MATH" color={MATH_COLOR} summary={`${opText(m, r)} · ${scaleText(m)}/div · ${m.offsetDiv.toFixed(2)} div`} {...fold}>
      <div className="space-y-3">
        <Stepper label={unit === 'V' ? t('Volts/div') : `${unit}/div`} value={MATH_SCALES.indexOf(m.scale)} count={MATH_SCALES.length} display={scaleText(m)} color={MATH_COLOR} onChange={(k) => setMath({ scale: MATH_SCALES[k] })} />
        <Slider label={t('Position')} value={m.offsetDiv} min={-4} max={4} step={0.05} show={`${m.offsetDiv.toFixed(2)} div`} color={MATH_COLOR} onChange={(offsetDiv) => setMath({ offsetDiv })} />
        <PerR m={m} r={r} />
      </div>
    </Fold>
  );
}

// ÷ R: the result over a resistance, so CH1−CH2 across a series resistor reads its current. Turning it on or off,
// or a new R while on, restarts the scale (the trace would jump by the ratio otherwise).
function PerR({ m, r }: { m: State['math']; r: number }) {
  const op = m.op as MathOp;
  const { note, commit } = useOhms((v) => useDev.getState().set({ mathR: v, ...(m.perR && { math: { ...m, ...mathStart(op, true, v) } }) }));
  return (
    <>
      <Toggle label={`÷ R (${mathUnit(op, true)})`} on={m.perR} onChange={(perR) => setMath({ perR, ...mathStart(op, perR, r) })} />
      <label className="flex items-center justify-between gap-3 text-xs">
        <span className="text-muted">R</span>
        <SiField label={t('MATH resistor')} value={r} fmt={ohm} onCommit={commit} className={FIELD} />
      </label>
      <Refusal text={note} />
    </>
  );
}
