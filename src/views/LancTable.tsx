import { memo, useMemo } from 'react';
import { LANC_HOOKUP, lancRows, lancState } from '../protocol/lanc';
import type { Packet } from '../protocol/types';
import { LineFieldTables } from './StateTable';

// The LANC bus after the packets so far: one field/value table per line (commands, zoom, record
// state, field rate, frame timing). Findings, such as a command held for too few frames, in red.
// memo: the packet list re-renders on every filter change, the table only on new packets.
export const LancTable = memo(function LancTable({ packets }: { packets: Packet[] }) {
  const states = useMemo(() => lancState(packets), [packets]);
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted">{LANC_HOOKUP}</p>
      {!states.length && <p className="text-xs text-muted">No LANC frames yet: record the LANC wire at 9600 baud, normal polarity.</p>}
      <LineFieldTables states={states} rows={lancRows} />
    </div>
  );
});
