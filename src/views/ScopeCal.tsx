// The Scope calibration dialog: the meter's own gain calibration, one channel and range a run, and its Hardware
// zero, with what each run changed. io holds the link while it is open (openCal/closeCal): no live view meanwhile.
// A cell shows the meter's stored gain until a run here gives it a result.
import { X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/shallow';
import { CAL_RESULTS, cellKey, refRange, spanCodes, spanFits, type CalRun, type GainResult, type ZeroResult } from '../cal';
import { oneInput, VDIV_MV } from '../device';
import { fmtVolt, parseSI } from '../format';
import { N_, t } from '../i18n';
import * as io from '../io';
import { useDev } from '../store';
import { Btn, Modal, SiField } from '../ui';

const pct = (x: number) => (Number.isFinite(x) ? `${x >= 0 ? '+' : '−'}${Math.abs(x * 100).toFixed(2)} %` : '—');
const perDiv = (mv: number) => `${fmtVolt(mv / 1000)}/div`;
type Prep = { ch: 0 | 1 | null; vdivMv: number } | null; // ch null: zero

export function CalDialog() {
  const [ready, setReady] = useState(false);
  const [vref, setVref] = useState(3.3);
  const [prep, setPrep] = useState<Prep>(null);
  const cal = useDev((s) => s.cal), model = useDev((s) => s.model);
  const probes = useDev(useShallow((s) => s.scope.ch.map((c) => c.probe)));
  useEffect(() => { void io.calReady().then(() => setReady(true)); }, []);
  const chans: (0 | 1)[] = oneInput(model) ? [0] : [0, 1];
  const idle = ready && !cal.run && !prep;
  const close = () => void io.closeCal();
  const start = () => {
    if (prep?.ch === null) io.startZero();
    else if (prep) io.startGain(prep.ch, prep.vdivMv, vref);
    setPrep(null);
  };
  const commit = (text: string) => { const v = parseSI(text, 'V'); if (v !== null && v !== 0) setVref(v); };

  return (
    <Modal onClose={close} labelledBy="cal-title" className="max-h-[90dvh] w-2xl border-border p-4">
      <div className="mb-3 flex items-center justify-between">
        <h2 id="cal-title" className="text-sm font-semibold">{t('Scope calibration')} <span className="font-normal text-muted">{t('· live view paused')}</span></h2>
        <button aria-label={t('Close')} onClick={close} className="text-muted hover:text-fg"><X size={16} /></button>
      </div>
      <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
        <span className="text-muted">{t('Reference at the tip')}</span>
        <SiField value={vref} fmt={(v) => `${+v.toPrecision(5)} V`} onCommit={commit} label={t('Reference at the tip')} disabled={!idle}
          className="w-24 rounded border border-border bg-surface px-2 py-1 font-mono" />
        <span className="text-muted">{chans.map((i) => t('CH{n} probe ×{p}', { n: i + 1, p: probes[i] })).join(' · ')}</span>
      </div>
      <p className="mb-3 text-xs text-muted">{t('Measure the reference with a good multimeter first. The after-check reads the same reference: it shows the correction landed, not absolute accuracy.')}</p>
      {prep && <PrepPanel prep={prep} vref={vref} one={chans.length === 1} onStart={start} onBack={() => setPrep(null)} />}
      {cal.run && <RunPanel run={cal.run} />}
      {cal.stored && !cal.stored.enabled && <p className="mb-2 text-xs text-amber">{t('User gain is off on the meter: factory gain is in force.')}</p>}
      <div className="overflow-auto">
        <ZeroRow zero={cal.zero} stored={cal.stored?.zero} chans={chans} disabled={!idle} onRun={() => setPrep({ ch: null, vdivMv: 0 })} />
        <table className="w-full text-xs">
          <thead><tr className="text-left text-muted"><th className="py-1 font-normal">{t('V/div at the input')}</th>{chans.map((i) => <th key={i} className="py-1 font-normal">CH{i + 1}</th>)}</tr></thead>
          <tbody>
            {VDIV_MV.map((mv) => (
              <tr key={mv} className="border-t border-border">
                <td className="py-1 pr-2 font-mono">{perDiv(mv)}</td>
                {chans.map((ch) => (
                  <Cell key={ch} result={cal.gain[cellKey(ch, mv)]} stored={cal.stored?.gain[cellKey(ch, mv)]} fits={spanFits(spanCodes(vref, probes[ch], mv))} range={refRange(probes[ch], mv)}
                    disabled={!idle} onCal={() => setPrep({ ch, vdivMv: mv })} />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Modal>
  );
}

// The stored factor is 1 for a range never calibrated: the factory scale.
const storedText = (g: number | undefined) => (g === undefined ? '—' : g === 1 ? t('factory') : t('stored ×{g}', { g: g.toFixed(4) }));

function gainText(r: GainResult | undefined, stored: number | undefined) {
  if (!r) return storedText(stored);
  if ('error' in r) return r.error;
  const after = r.clipped ? t('clipped') : r.after === null || r.volts === null ? '—' : `${pct(r.after)} (${fmtVolt(r.volts)})`;
  return t('before {b} → after {a}', { b: pct(r.before), a: after });
}

function Cell({ result, stored, fits, range, disabled, onCal }: { result?: GainResult; stored?: number; fits: boolean; range: number[]; disabled: boolean; onCal: () => void }) {
  return (
    <td className="py-1 pr-2">
      <div className="flex items-center justify-between gap-2">
        <span className={result && 'error' in result ? 'text-amber' : result ? 'text-fg' : 'text-muted'}>{gainText(result, stored)}</span>
        {fits
          ? <Btn onClick={onCal} disabled={disabled}>{t('Calibrate')}</Btn>
          : <span className="text-muted" title={t('A reference in this window fits the range')}>{t('needs {lo}–{hi}', { lo: fmtVolt(range[0]), hi: fmtVolt(range[1]) })}</span>}
      </div>
    </td>
  );
}

const ZERO_IN_FORCE: Record<string, string> = { HARD: CAL_RESULTS.SHADOWED, SOFT: N_('software zero in force'), FACT: N_('factory zero in force') };

function ZeroRow({ zero, stored, chans, disabled, onRun }: { zero: ZeroResult | null; stored?: string; chans: (0 | 1)[]; disabled: boolean; onRun: () => void }) {
  const text = !zero ? (ZERO_IN_FORCE[stored ?? ''] ? t(ZERO_IN_FORCE[stored ?? '']) : '—') : 'error' in zero ? t('{reason}: the previous zero stays in force', { reason: zero.error })
    : chans.map((i) => t('CH{n} {b} → {a} at {at}', { n: i + 1, b: fmtVolt(zero.before[i]), a: zero.after ? fmtVolt(zero.after[i]) : '—', at: zero.at[i] })).join(' · ');
  return (
    <div className="mb-2 flex items-center justify-between gap-2 rounded border border-border p-2 text-xs">
      <span><span className="font-semibold">{t('Hardware zero')}</span> <span className={zero && 'error' in zero ? 'text-amber' : 'text-muted'}>{text}</span></span>
      <Btn onClick={onRun} disabled={disabled}>{t('Run')}</Btn>
    </div>
  );
}

function PrepPanel({ prep, vref, one, onStart, onBack }: { prep: NonNullable<Prep>; vref: number; one: boolean; onStart: () => void; onBack: () => void }) {
  const text = prep.ch === null
    ? (one ? t('Ground the CH1 input, then Start. The meter zeroes every range (about 15 s).') : t('Ground both inputs, then Start. The meter zeroes every range (about 15 s).'))
    : t('CH{n} at {vdiv}: ground the probe tip, then Start. The meter then asks for {v} on the tip.', { n: prep.ch + 1, vdiv: perDiv(prep.vdivMv), v: fmtVolt(vref) });
  return <Step text={text}><Btn tone="accent" onClick={onStart}>{t('Start')}</Btn><Btn onClick={onBack}>{t('Back')}</Btn></Step>;
}

function RunPanel({ run }: { run: CalRun }) {
  const n = (run.ch ?? 0) + 1, cancel = <Btn onClick={io.calCancel}>{t('Cancel')}</Btn>;
  const [proposed, inForce, codes] = run.values;
  const view: Record<string, [string, ...React.ReactNode[]]> = {
    WAIT: [t('Connect {v} to the CH{n} tip, then Measure.', { v: fmtVolt(run.vref), n }), <Btn key="m" tone="accent" onClick={io.calProceed}>{t('Measure')}</Btn>, cancel],
    RETRY: [t('The ground reading was refused. Ground the CH{n} tip again, then Measure.', { n }), <Btn key="m" tone="accent" onClick={io.calProceed}>{t('Measure')}</Btn>, cancel],
    REVIEW: [t('Proposed gain {g} (in force {old}), {codes} codes. Save keeps it on the meter.', { g: proposed?.toFixed(4), old: inForce?.toFixed(4), codes: codes?.toFixed(0) }),
      <Btn key="s" tone="accent" onClick={() => void io.calSave()}>{t('Save')}</Btn>, cancel],
    CHECK: [t('Checking the result: keep the reference on the tip…')],
    GROUND: [t('Saved. To check it, ground the CH{n} tip, then Check.', { n }),
      <Btn key="c" tone="accent" onClick={() => io.calCheck(true)}>{t('Check')}</Btn>, <Btn key="k" onClick={() => io.calCheck(false)}>{t('Skip')}</Btn>],
    CHECK_GND: [t('Reading the grounded tip…')],
  };
  const [text, ...buttons] = view[run.step] ?? [run.ch === null ? t('Zeroing… {p} %', { p: run.percent }) : t('Measuring… {p} %', { p: run.percent }), cancel];
  return <Step text={text} note={run.note}>{buttons}</Step>;
}

function Step({ text, note, children }: { text: string; note?: string | null; children: React.ReactNode }) {
  return (
    <div className="mb-3 rounded border border-accent/60 bg-accent/10 p-2 text-xs">
      <p>{text}</p>
      {note && <p className="mt-1 text-amber">{note}</p>}
      <div className="mt-2 flex gap-2">{children}</div>
    </div>
  );
}
