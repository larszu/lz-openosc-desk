import { clsx } from 'clsx';
import type { ReactNode } from 'react';

// Same time format as the packet table.
const fmtT = (t: number) => `${(t * 1000).toFixed(3)} ms`;

// The scrolling shell of the per-device state tables (VISCA, Pelco): bordered box, sticky header.
export function StateTable({ heads, children }: { heads: string[]; children: ReactNode }) {
  return (
    <div className="max-h-[360px] overflow-auto rounded-md border border-border">
      <table className="w-full text-left text-xs">
        <thead className="sticky top-0 bg-surface text-muted">
          <tr>{heads.map((h) => <th key={h} className="px-2 py-1 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

// The last two cells of a VISCA or Panasonic PTZ row: the last error (red, highlighted when it
// changed lately) and the time of the row's last change.
export function StateTail({ error, recent, changedAt }: { error: string | null; recent: boolean; changedAt: number | null }) {
  return (
    <>
      <td className={clsx('px-2 py-1', error ? 'text-danger' : 'text-fg', recent && 'bg-amber/20')}>{error ?? '–'}</td>
      <td className="px-2 py-1 font-mono whitespace-nowrap text-muted tabular-nums">{changedAt === null ? '–' : fmtT(changedAt)}</td>
    </>
  );
}

// One field/value table per line (LANC, MIDI): the field muted, the value red when it is a finding.
// The line is named in the head only when there is more than one.
type FieldRow = { field: string; value: string; finding: boolean };
export function LineFieldTables<S extends { line: string }>({ states, rows }: { states: S[]; rows: (s: S) => FieldRow[] }) {
  return states.map((s) => (
    <StateTable key={s.line} heads={['Field', states.length > 1 ? `Value (${s.line})` : 'Value']}>
      {rows(s).map((r) => (
        <tr key={r.field} className="border-t border-border align-top">
          <td className="px-2 py-1 text-muted">{r.field}</td>
          <td className={clsx('px-2 py-1', r.finding ? 'text-danger' : 'text-fg')}>{r.value}</td>
        </tr>
      ))}
    </StateTable>
  ));
}
