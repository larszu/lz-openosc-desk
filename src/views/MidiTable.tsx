import { memo, useMemo } from 'react';
import { MIDI_HOOKUP, midiRows, midiState } from '../protocol/midistate';
import type { Packet } from '../protocol/types';
import { LineFieldTables } from './StateTable';

// The MIDI line after the packets so far: one field/value table per line (channels with program,
// controllers and notes held, time code, clock tempo, show control). Findings, such as an MTC jump
// or a message the decoder could not place, in red.
// memo: the packet list re-renders on every filter change, the table only on new packets.
export const MidiTable = memo(function MidiTable({ packets }: { packets: Packet[] }) {
  const states = useMemo(() => midiState(packets), [packets]);
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted">{MIDI_HOOKUP}</p>
      {!states.length && <p className="text-xs text-muted">No MIDI messages yet: record the receiver output at 31250 baud, 8N1, normal polarity.</p>}
      <LineFieldTables states={states} rows={midiRows} />
    </div>
  );
});
