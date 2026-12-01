import { useMemo, useState } from 'react';
import type { SerialByte } from '../decode/bytes';
import { identifyProtocol, NOT_ENOUGH_TEXT, type Candidate } from '../protocol/identify';
import { Btn } from '../ui';
import { SetupDecoderButton } from './DecoderSetup';

type Id = Candidate['id'];

// The top three of every decoder's score on the current bytes, each one click from being the choice;
// a runner-up that explains nothing (0 %) is left out rather than offered as a switch.
// Scored on click only, on the bytes as they were at that click: a long capture runs through all
// seven decoders, too much for every render, and a live line would reshuffle the list under the cursor.
// onDiagnose: only where the bytes came from a scope record the host can re-decode (Serial decode);
// noDiagnose says why there is none, for bytes from a capture file.
export function IdentifyBar({ bytes, baud, current, onPick, onDiagnose, noDiagnose }: {
  bytes: SerialByte[]; baud?: number; current: string; onPick: (id: Id) => void; onDiagnose?: () => void; noDiagnose?: string;
}) {
  // A new object per click, so pressing again re-scores even when no byte has arrived since.
  const [asked, setAsked] = useState<{ bytes: SerialByte[]; baud?: number } | null>(null);
  const result = useMemo(() => (asked ? identifyProtocol(asked.bytes, asked.baud) : null), [asked]);

  return (
    <div className="space-y-1 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Btn onClick={() => setAsked({ bytes, baud })} disabled={!bytes.length} title="Score every decoder on these bytes">Identify</Btn>
        {result?.verdict === 'not-enough' && <span className="text-muted">{NOT_ENOUGH_TEXT}.</span>}
        {result?.verdict === 'not-enough' && onDiagnose && (
          <button onClick={onDiagnose} className="text-accent underline-offset-2 hover:underline" title="Re-decode the record with A/B swapped, other baud rates and framings">Diagnose wiring</button>
        )}
        {result?.verdict === 'not-enough' && !onDiagnose && noDiagnose && <span className="text-muted">{noDiagnose}</span>}
      </div>
      {result?.verdict === 'ok' && result.candidates.slice(0, 3).filter((c, i) => i === 0 || c.score > 0).map((c) => (
        <div key={c.id} className="flex flex-wrap items-center gap-2">
          <span className="w-40 font-semibold text-fg">{c.label}</span>
          <span className="w-10 text-right font-mono text-fg tabular-nums">{Math.round(c.score * 100)} %</span>
          <span className="text-muted">{c.reason}</span>
          {c.baudNote && <span className="text-amber">{c.baudNote}</span>}
          <Btn onClick={() => onPick(c.id)} disabled={c.id === current}>Switch</Btn>
          <SetupDecoderButton id={c.id} label={c.label} baud={asked?.baud} />
        </div>
      ))}
    </div>
  );
}
