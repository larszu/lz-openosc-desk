// A long unattended sniff (#96): record after record, the decoded packets of each appended to one
// session on one time axis. The scope does not record gapless, so between two records the session
// holds a visible dead-time row, and nothing is paired across it (each record is parsed on its own
// before it gets here, so a reply that fell into a gap is never flagged as missing). Pure.
import { parseHex } from './hex';
import type { Packet } from './types';

type SessionRow = { kind: 'packet'; p: Packet } | { kind: 'gap'; t: number; seconds: number };
type Totals = { packets: number; bad: number; nak: number; errors: number };
export type SniffSession = { rows: SessionRow[]; totals: Totals; records: number; dropped: number; endsAt: number | null };
type SessionOpts = { cap?: number; pattern?: number[] };

export const SESSION_CAP = 50_000;
export const emptySession = (): SniffSession => ({ rows: [], totals: { packets: 0, bad: 0, nak: 0, errors: 0 }, records: 0, dropped: 0, endsAt: null });

// The bytes of a pattern as typed ("12 12", "90 60 41"); null for empty, an Error text for a bad one.
export function patternBytes(text: string): number[] | null | { error: string } {
  if (!text.trim()) return null;
  const r = parseHex(text);
  return 'error' in r ? { error: r.error } : r.bytes.map((b) => b.value);
}

const contains = (hay: number[], needle: number[]) => needle.length > 0 && hay.some((_, i) => needle.every((n, k) => hay[i + k] === n));

// Adds one fetched record. at: the session time the record starts (its fetch time), span: its length
// in seconds, packets: its decoded packets with times inside the record. hit: a packet holds the pattern.
export function addSessionRecord(s: SniffSession, rec: { at: number; span: number; packets: Packet[] }, opts: SessionOpts = {}): { session: SniffSession; hit: boolean } {
  const cap = opts.cap ?? SESSION_CAP;
  const rows = s.rows.slice();
  if (s.endsAt !== null && rec.at > s.endsAt) rows.push({ kind: 'gap', t: s.endsAt, seconds: rec.at - s.endsAt });
  const totals = { ...s.totals };
  let hit = false;
  for (const p of rec.packets) {
    rows.push({ kind: 'packet', p: { ...p, t: rec.at + p.t } });
    totals.packets++;
    if (p.check === 'bad') totals.bad++;
    if (p.kind === 'nak') totals.nak++;
    if (p.kind === 'error') totals.errors++;
    if (opts.pattern && contains(p.bytes, opts.pattern)) hit = true;
  }
  // Over the cap the oldest packets go (a gap row left at the front goes with them).
  let dropped = s.dropped;
  const count = rows.reduce((n, r) => n + (r.kind === 'packet' ? 1 : 0), 0);
  if (count > cap) {
    let drop = count - cap;
    let i = 0;
    for (; i < rows.length && drop > 0; i++) if (rows[i].kind === 'packet') drop--;
    dropped += count - cap;
    rows.splice(0, i);
    while (rows.length && rows[0].kind === 'gap') rows.shift();
  }
  return { session: { rows, totals, records: s.records + 1, dropped, endsAt: rec.at + rec.span }, hit };
}

export const totalsText = (s: SniffSession) =>
  `${s.records} records · ${s.totals.packets} packets · ${s.totals.bad} checksum bad · ${s.totals.nak} NAK · ${s.totals.errors} errors${s.dropped ? ` · ${s.dropped} oldest dropped` : ''}`;

// The session's packets only, for the CSV export.
export const sessionPackets = (s: SniffSession): Packet[] => s.rows.flatMap((r) => (r.kind === 'packet' ? [r.p] : []));
