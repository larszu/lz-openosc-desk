import { clsx } from 'clsx';
import { memo, useMemo } from 'react';
import { PROBEL_CONFIRM_S, probelState, type ProbelField, type ProbelRow } from '../protocol/probelstate';
import type { Packet } from '../protocol/types';
import { StateTable } from './StateTable';

// Same time format as the packet table.
const fmtT = (t: number) => `${(t * 1000).toFixed(3)} ms`;
const windowMs = Math.round(PROBEL_CONFIRM_S * 1000);
const CONFIRM_TEXT: Record<NonNullable<ProbelRow['confirm']>, string> = {
  confirmed: 'confirmed',
  late: `late (over ${windowMs} ms)`,
  other: 'router connected another source',
  unconfirmed: `unconfirmed (no CONNECTED in ${windowMs} ms)`,
  pending: 'pending (capture ended)',
};
const isProblem = (c: ProbelRow['confirm']) => c === 'late' || c === 'other' || c === 'unconfirmed';

// The router's crosspoints after the packets so far: one row per matrix / level / destination.
// Numbers are 0-based as on the wire; router panels count from 1, hence the header tooltip.
// memo: the packet list re-renders on every filter change, the table only on new packets.
export const ProbelTable = memo(function ProbelTable({ packets }: { packets: Packet[] }) {
  const rows = useMemo(() => probelState(packets), [packets]);
  if (!rows) {
    return <p className="text-xs text-muted">No crosspoint state yet: capture connects, tallies, CONNECTED messages or a tally dump.</p>;
  }
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted" title="SW-P-08 indexes matrix, level, destination and source from 0; a panel shows each +1.">
        Numbers 0-based as on the wire (+1 = panel numbering).
      </p>
      <StateTable heads={['Matrix', 'Level', 'Dest', 'Source', 'From', 'Last connect', 'Unconfirmed', 'Changed']}>
        {rows.map((r) => {
          const cell = (f: ProbelField, extra?: string) => clsx('px-2 py-1', extra ?? 'text-fg', r.changed.has(f) && 'bg-amber/20');
          return (
            <tr key={`${r.matrix}/${r.level}/${r.dest}`} className="border-t border-border align-top">
              <td className="px-2 py-1 font-mono text-fg tabular-nums">{r.matrix}</td>
              <td className="px-2 py-1 font-mono text-fg tabular-nums">{r.level}</td>
              <td className="px-2 py-1 font-mono text-fg tabular-nums">{r.dest}</td>
              <td className={cell('src', 'font-mono text-fg tabular-nums')}>
                {r.src ?? '–'}{r.badSource && <span className="text-danger"> (source bad)</span>}
              </td>
              <td className={cell('by')}>{r.by === 'commanded' ? 'connect' : r.by === 'reported' ? 'router' : '–'}</td>
              <td className={cell('confirm', isProblem(r.confirm) ? 'text-danger' : undefined)}>{r.confirm ? CONFIRM_TEXT[r.confirm] : '–'}</td>
              <td className={cell('unconfirmed', r.unconfirmed ? 'font-mono text-danger tabular-nums' : 'font-mono text-fg tabular-nums')}>{r.unconfirmed}</td>
              <td className="px-2 py-1 font-mono whitespace-nowrap text-muted tabular-nums">{r.changedAt === null ? '–' : fmtT(r.changedAt)}</td>
            </tr>
          );
        })}
      </StateTable>
    </div>
  );
});
