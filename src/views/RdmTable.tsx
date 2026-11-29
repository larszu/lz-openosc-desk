import { clsx } from 'clsx';
import { memo, useMemo } from 'react';
import { rdmResponders } from '../protocol/rdmparam';
import { rdmTimingBad, rdmTimingLine, type RdmResponderTiming, type RdmTiming } from '../protocol/rdmtiming';
import type { Packet } from '../protocol/types';

// Same time format as the packet table.
const fmtT = (t: number) => `${(t * 1000).toFixed(3)} ms`;

// The RDM responders the capture has heard, from their good GET answers. Rows whose DMX512 range
// shares a slot with another responder are red: two fixtures then follow the same channels.
// memo: the packet list re-renders on every filter change, the table only on new packets.
// timing: the turnaround check (rdmtiming.ts); its line sits above the table, its worst turnaround
// per responder in the Turnaround column.
export const RdmTable = memo(function RdmTable({ packets, timing }: { packets: Packet[]; timing: RdmTiming | null }) {
  const rows = useMemo(() => rdmResponders(packets), [packets]);
  const line = timing ? rdmTimingLine(timing) : '';
  const turn = new Map(timing?.responders.map((r) => [r.uid, r]));
  if (!rows.length && !line) return null;
  const clashes = rows.filter((r) => r.overlap.length).length;
  return (
    <div className="space-y-2">
      {line && <p className={clsx('text-xs', timing && rdmTimingBad(timing) ? 'text-danger' : 'text-muted')}>{line}</p>}
      {rows.length > 0 && <>
      <p className={clsx('text-xs', clashes ? 'text-danger' : 'text-muted')}>
        {rows.length} RDM responder{rows.length === 1 ? '' : 's'}{clashes > 0 && ` · ${clashes} with overlapping addresses`}
      </p>
      <div className="max-h-[360px] overflow-auto rounded-md border border-border">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-surface text-muted">
            <tr>{['UID', 'Manufacturer', 'Label', 'Start', 'Footprint', 'Personality', 'Turnaround', 'Last seen'].map((h) => <th key={h} className="px-2 py-1 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.uid} className={clsx('border-t border-border align-top', r.overlap.length > 0 && 'bg-danger/10')}
                title={r.overlap.length ? `DMX512 addresses overlap with ${r.overlap.join(', ')}` : undefined}>
                <td className="px-2 py-1 font-mono whitespace-nowrap text-fg">{r.uid}</td>
                <td className="px-2 py-1 font-mono text-fg">0x{r.manufacturer}</td>
                <td className="px-2 py-1 text-fg">{r.label ?? '–'}</td>
                <td className={clsx('px-2 py-1 tabular-nums', r.overlap.length ? 'text-danger' : 'text-fg')}>{r.start ?? '–'}</td>
                <td className="px-2 py-1 text-fg tabular-nums">{r.footprint ?? '–'}</td>
                <td className="px-2 py-1 text-fg">{r.personality ?? '–'}</td>
                <Turnaround r={turn.get(r.uid)} />
                <td className="px-2 py-1 font-mono whitespace-nowrap text-muted tabular-nums">{fmtT(r.lastSeen)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      </>}
    </div>
  );
});

// The responder's worst turnaround in µs: red when any of its responses came early or late or one
// is missing, green when all were within E1.20 Table 3-4.
function Turnaround({ r }: { r?: RdmResponderTiming }) {
  if (!r) return <td className="px-2 py-1 text-muted">–</td>;
  const bad = r.early + r.late + r.missing > 0;
  const title = `${r.responses} timed, ${r.early} early, ${r.late} late, ${r.missing} missing`;
  return (
    <td className={clsx('px-2 py-1 tabular-nums whitespace-nowrap', bad ? 'text-danger' : 'text-success')} title={title}>
      {r.worstTurnaroundS === null ? '–' : `${Math.round(r.worstTurnaroundS * 1e6)} µs`}{r.missing > 0 && ` · ${r.missing} missing`}
    </td>
  );
}
