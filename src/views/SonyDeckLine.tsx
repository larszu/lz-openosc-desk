import { clsx } from 'clsx';
import { useMemo } from 'react';
import { sonyDeckOf, unsupportedNotes } from '../protocol/sony9devices';
import type { SonyPair } from '../protocol/sony9timing';
import type { Packet } from '../protocol/types';

// Sony 9-pin: the deck named by the last Device Type reply, above the timing and reply lines, and
// any command that deck is documented not to take that went unanswered. Nothing until a 12 11 is
// seen. pairs: sonyTiming's command/reply positions in packets (none for pasted hex).
const NO_PAIRS: SonyPair[] = [];
export function SonyDeckLine({ packets, pairs = NO_PAIRS }: { packets: Packet[]; pairs?: SonyPair[] }) {
  const deck = useMemo(() => sonyDeckOf(packets), [packets]);
  const notes = useMemo(() => unsupportedNotes(deck?.entry, packets, pairs), [deck, packets, pairs]);
  if (!deck) return null;
  const text = deck.known || deck.short ? deck.text : `${deck.text}, not in the table`;
  return (
    <div className="space-y-0.5 text-xs">
      <p className={clsx(deck.short ? 'text-danger' : 'text-muted')} title={deck.entry?.source}>Deck: {text}</p>
      {notes.map((n) => <p key={n} className="text-amber">{n}</p>)}
    </div>
  );
}
