// Line check tab of the record analyses: the pass/warn/fail table of decode/phy.ts for a DMX512 or
// RS-422/485 line. Both channels on measure the pair CH1 − CH2; one on measures that wire alone.
import { clsx } from 'clsx';
import { useMemo, useState } from 'react';
import { phyCheck, phyValue, type Grade, type PhyMode, type PhyResult } from '../decode/phy';
import { RS422_HINT } from '../decode/setup';
import { BAUDS } from '../decode/uart';
import type { Frame } from '../dsp';
import { Row, Seg, Select } from '../ui';

// RS-485 and RS-422 are one check (a differential pair); RS-422 is offered by name, with its wiring hint.
type Choice = 'dmx' | 'rs485' | 'rs422' | 'rs232' | 'video';
const MODES: { id: Choice; label: string }[] = [{ id: 'dmx', label: 'DMX512' }, { id: 'rs485', label: 'RS-485' }, { id: 'rs422', label: 'RS-422' }, { id: 'rs232', label: 'RS-232' }, { id: 'video', label: 'Video sync' }];
const phyMode = (c: Choice): PhyMode => (c === 'dmx' ? 'dmx' : c === 'rs232' ? 'rs232' : c === 'video' ? 'video' : 'rs422');
const GRADE_BADGE: Record<Grade, { text: string; cls: string }> = {
  pass: { text: 'PASS', cls: 'border-success/40 text-success' },
  warn: { text: 'WARN', cls: 'border-amber/40 text-amber' },
  fail: { text: 'FAIL', cls: 'border-danger/40 text-danger' },
  na: { text: '–', cls: 'border-border text-muted' },
};

function run(rec: Frame[], mode: PhyMode, baud: number): PhyResult | string {
  try {
    return phyCheck(rec, mode, baud);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

export function ScopePhy({ rec }: { rec: Frame[] }) {
  const [choice, setChoice] = useState<Choice>('dmx');
  const mode = phyMode(choice);
  const [baud, setBaud] = useState(38400);
  const res = useMemo(() => run(rec, mode, baud), [rec, mode, baud]);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Seg size="xs" value={choice} options={MODES} onChange={setChoice} />
        {mode !== 'dmx' && mode !== 'video' && <Row label="Baud"><Select label="Baud" value={baud} options={BAUDS.map((b) => ({ id: b, label: String(b) }))} onChange={setBaud} /></Row>}
        {typeof res !== 'string' && <span className="font-mono text-[11px] text-muted">{res.line}</span>}
      </div>
      {choice === 'rs232' && <p className="text-xs text-muted">One wire against signal ground: probe tip on TxD, ground on pin 5 (DB9) or pin 3 (mini-DIN VISCA GND). CH1 is read, else CH2.</p>}
      {choice === 'video' && <p className="text-xs text-muted">Composite video through a 75 Ω termination on CH1 (else CH2): sync width, line period and sync amplitude. Set about 3 to 5 lines on screen (10 to 20 µs/div) or use a longer record.</p>}
      {choice === 'rs422' && <p className="text-xs text-muted">{RS422_HINT}: CH1 on A (+), CH2 on B (−) of one pair; move both probes for the other direction.</p>}
      <p className="text-xs text-amber">The inputs are not isolated: run the laptop on battery or through an isolated USB hub.</p>
      {typeof res === 'string' ? <p className="text-xs text-danger">{res}</p> : (
        <table className="w-full max-w-3xl font-mono text-xs tabular-nums">
          <thead className="text-muted">
            <tr><th className="text-left font-normal">Check</th><th className="text-right font-normal">Measured</th><th className="px-3 text-left font-normal">Limit</th><th className="text-left font-normal">Grade</th></tr>
          </thead>
          <tbody>
            {res.rows.map((r) => (
              <tr key={r.id} className="align-top">
                <td className="py-0.5 pr-3">{r.label}</td>
                <td className="py-0.5 text-right">{phyValue(r)}</td>
                <td className="px-3 py-0.5 text-muted">{r.limit}</td>
                <td className="py-0.5">
                  <span className={clsx('rounded border px-1.5 py-0.5 text-[10px] font-semibold', GRADE_BADGE[r.grade].cls)}>{GRADE_BADGE[r.grade].text}</span>
                  {r.note && <div className="mt-0.5 font-sans text-[10px] text-muted">{r.note}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
