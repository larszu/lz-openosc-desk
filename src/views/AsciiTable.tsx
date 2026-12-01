import { clsx } from 'clsx';
import { memo, useMemo } from 'react';
import type { SerialByte } from '../decode/bytes';
import { ASCII_HOOKUP, asciiCommandTable, asciiTerms, parseReplyMs, TERMS, type AsciiTiming, type Term } from '../protocol/asciiline';
import { SiField, Select } from '../ui';
import { StateTable } from './StateTable';

export type TermChoice = Term | 'auto';
const TERM_OPTIONS: { id: TermChoice; label: string }[] = [{ id: 'auto', label: 'Auto' }, ...TERMS.map((t) => ({ id: t, label: t }))];
const msText = (v: number | null) => (v === null ? '–' : `${v.toFixed(1)} ms`);

// ASCII lines after the packets so far: the terminator found per wire (or the override), the reply
// timeout, and one row per command shape (digits collapsed) with its replies and reply times.
// Unanswered commands in red. memo: the packet list re-renders on every filter change, the table
// only on new packets or settings.
export const AsciiTable = memo(function AsciiTable({ bytes, baud, timing, term, onTerm, replyMs, onReplyMs }: {
  bytes: SerialByte[]; baud?: number; timing: AsciiTiming | null;
  term: TermChoice; onTerm: (t: TermChoice) => void; replyMs: number; onReplyMs: (ms: number) => void;
}) {
  const found = useMemo(() => asciiTerms(bytes, baud), [bytes, baud]);
  const rows = useMemo(() => asciiCommandTable(timing?.pairs ?? []), [timing]);
  const foundText = found.length ? found.map((f) => `${found.length > 1 ? `${f.line}: ` : ''}${f.term ?? 'none'}`).join(' · ') : 'no lines yet';
  return (
    <div className="space-y-1">
      <p className="text-xs text-muted">{ASCII_HOOKUP}</p>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
        <span>Terminator found: <span className="font-mono text-fg">{foundText}</span></span>
        <Select label="Terminator" value={term} options={TERM_OPTIONS} onChange={onTerm} />
        <span>Reply timeout</span>
        <SiField label="Reply timeout (ms)" value={replyMs} fmt={String} onCommit={(t) => onReplyMs(parseReplyMs(t, replyMs))}
          className="w-20 rounded-md border border-border bg-canvas px-2 py-1 font-mono text-xs text-fg" />
        <span>ms</span>
      </div>
      {!rows.length && <p className="text-xs text-muted">No commands yet: record the controller&apos;s TX and the device&apos;s TX on two channels.</p>}
      {rows.length > 0 && (
        <StateTable heads={['Command', 'Count', 'Replies', 'Reply min', 'Reply max', 'Unanswered']}>
          {rows.map((r) => (
            <tr key={r.pattern} className="border-t border-border align-top">
              <td className="px-2 py-1 font-mono whitespace-pre text-fg">{r.pattern}</td>
              <td className="px-2 py-1 text-fg tabular-nums">{r.count}</td>
              <td className="px-2 py-1 font-mono whitespace-pre text-fg">{r.replies.join('\n') || '–'}</td>
              <td className="px-2 py-1 font-mono text-fg tabular-nums">{msText(r.minReplyMs)}</td>
              <td className="px-2 py-1 font-mono text-fg tabular-nums">{msText(r.maxReplyMs)}</td>
              <td className={clsx('px-2 py-1 tabular-nums', r.unanswered ? 'text-danger' : 'text-fg')}>{r.unanswered}</td>
            </tr>
          ))}
        </StateTable>
      )}
    </div>
  );
});
