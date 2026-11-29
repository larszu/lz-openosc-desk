import { clsx } from 'clsx';
import { memo, useMemo } from 'react';
import { rdmResponders } from '../protocol/rdmparam';
import type { Packet } from '../protocol/types';

// Same time format as the packet table.
const fmtT = (t: number) => `${(t * 1000).toFixed(3)} ms`;

// The RDM responders the capture has heard, from their good GET answers. Rows whose DMX512 range
// shares a slot with another responder are red: two fixtures then follow the same channels.
// memo: the packet list re-renders on every filter change, the table only on new packets.
export const RdmTable = memo(function RdmTable({ packets }: { packets: Packet[] }) {
  const rows = useMemo(() => rdmResponders(packets), [packets]);
  if (!rows.length) return null;
  const clashes = rows.filter((r) => r.overlap.length).length;
  return (
    <div className="space-y-2">
      <p className={clsx('text-xs', clashes ? 'text-danger' : 'text-muted')}>
        {rows.length} RDM responder{rows.length === 1 ? '' : 's'}{clashes > 0 && ` · ${clashes} with overlapping addresses`}
      </p>
      <div className="max-h-[360px] overflow-auto rounded-md border border-border">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-surface text-muted">
            <tr>{['UID', 'Manufacturer', 'Label', 'Start', 'Footprint', 'Personality', 'Last seen'].map((h) => <th key={h} className="px-2 py-1 font-medium">{h}</th>)}</tr>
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
                <td className="px-2 py-1 font-mono whitespace-nowrap text-muted tabular-nums">{fmtT(r.lastSeen)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
});
