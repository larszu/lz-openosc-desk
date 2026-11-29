// Sony 9-pin against house LTC: the time a deck reports over RS-422 next to the house timecode on
// the other scope channel, from the same acquisition. A constant offset is a deck set or delayed
// that far off house (one frame is the classic reader/processor delay); a drift is a deck not
// locked to house sync; a held time while LTC runs is a frozen reader or a deck not playing. Pure:
// reads parseSony9 packets and LTC frames that are already in one time base (see inSerialTime).
import type { Ltc, LtcNote } from '../analysis/ltc';
import { isTimeReply, sonyTimeOf } from './sony9';
import { advance, invalidAt, realRate, tcText, type Hmsf, type TcFps } from './sony9tc';
import type { Packet } from './types';

// One house LTC frame as the comparison needs it; t in the serial bytes' time base, seconds.
export type LtcRef = { t: number; tc: string; drop: boolean; ok: boolean };
// What SerialDecode hands the protocol panel: the frames, the rate they count at, why none were read.
export type HouseLtc = { frames: LtcRef[]; fps: TcFps; df: boolean; note: LtcNote | null };

export type LtcRow = { t: number; deck: string; ltc: string; offset: number | null; note?: string };
export type LtcKind = 'constant' | 'drifting' | 'frozen' | 'no-ltc' | 'no-replies' | 'mixed';
// offset: the constant one; from/to: the first and last offset (drifting) or the range (mixed);
// unmatched: replies with no offset (LTC dropout or an unreadable deck time).
export type LtcSummary = {
  kind: LtcKind; offset?: number; replies: number; matched: number; unmatched: number;
  from?: number; to?: number; frozenAt?: string; frozenFor?: number;
};
export type SonyLtc = { rows: LtcRow[]; summary: LtcSummary };

// The latch rule. A deck latches its time once a frame and answers a sense command some ms later
// (the 9-pin reply window is 9 ms), so a reply that goes out just after an LTC frame edge may
// still carry the frame before it. Each reply therefore admits two LTC frames: the one running
// when its first byte went out, and the one running LATCH_S earlier. The summary takes one offset
// that every reply admits when there is one (a steady deck reads constant, wherever its replies
// fall against the edge); otherwise each reply takes the admitted offset closest to the one before.
// LATCH_S stays well under a frame, so a deck that is really one frame late still reads -1: its
// replies admit -1 always and 0 only near an edge.
const LATCH_S = 10e-3;
// LTC frames further apart than this (in frame periods) have a dropout between them.
const GAP_PERIODS = 1.5;
// Frozen: the deck repeats one time over this many replies while LTC moves this many frames.
const FROZEN_REPLIES = 3;
const FROZEN_LTC_FRAMES = 2;
// LTC and VITC time data follow the tape; Timer-1 (74 00) is the deck's own counter, set anywhere.
const COMPARED = new Set([0x04, 0x06]);

// LTC frames from decodeLtc carry record time (xorig + sample index * xinc); the serial bytes of
// decodeUart count from the record's first sample (index * dt) without xorig. Both channels come
// from one acquisition and share xorig, so taking it off the LTC frames puts both in one base.
// The rate: 23.976 counts as 24, 29.97 as 30; drop frame from the label. Unknown rate (no frames):
// 25, which then compares nothing.
export function inSerialTime(ltc: Ltc, xorig: number): HouseLtc {
  const nominal = ltc.fps === null ? 25 : Math.round(ltc.fps);
  const fps: TcFps = nominal === 24 || nominal === 30 ? nominal : 25;
  return {
    frames: ltc.frames.map((f) => ({ t: f.t - xorig, tc: f.tc, drop: f.drop, ok: f.ok })),
    fps, df: fps === 30 && !!ltc.fpsLabel?.endsWith('DF'), note: ltc.note,
  };
}

// 'HH:MM:SS:FF' or 'HH:MM:SS;FF' as decodeLtc writes it.
function digitsOf(tc: string): Hmsf {
  const [h, m, s, f] = tc.split(/[:;]/).map(Number);
  return { h, m, s, f };
}

// The ok LTC frame running at time t: the last one that started at or before t, unless the gap
// to the next ok frame (or, after the last one, to t) is a dropout. ok is sorted by t.
function runningAt(ok: LtcRef[], t: number, period: number): LtcRef | null {
  let lo = 0, hi = ok.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ok[mid].t <= t) lo = mid + 1; else hi = mid; }
  const prev = ok[lo - 1], next = ok[lo];
  if (!prev) return null;
  return (next ? next.t : t) - prev.t <= GAP_PERIODS * period ? prev : null;
}

// One compared reply: the deck time and the offsets the latch rule admits, raw (at reply time) first.
type Read = { p: Packet; deck: Hmsf; deckText: string; cands: { offset: number; ref: LtcRef }[]; note?: string };

function readOf(p: Packet, ok: LtcRef[], fps: TcFps, df: boolean, period: number): Read {
  const time = sonyTimeOf(p.bytes.slice(2, -1)), deckText = tcText(time);
  if (invalidAt(time, fps)) return { p, deck: time, deckText, cands: [], note: 'deck TC invalid' };
  const at = runningAt(ok, p.t, period);
  if (!at) return { p, deck: time, deckText, cands: [], note: 'no LTC at this time' };
  const cands = [{ offset: advance(digitsOf(at.tc), time, fps, df), ref: at }];
  const early = runningAt(ok, p.t - LATCH_S, period);
  if (early && early !== at) cands.push({ offset: advance(digitsOf(early.tc), time, fps, df), ref: early });
  return { p, deck: time, deckText, cands };
}

// The offset each matched reply takes: the one all admit, else the closest to the reply before.
function choose(reads: Read[]): { offset: number; ref: LtcRef }[] {
  const shared = reads[0].cands.find((c) => reads.every((r) => r.cands.some((d) => d.offset === c.offset)));
  let last: number | null = null;
  return reads.map((r) => {
    const want = shared?.offset ?? last;
    const pick = want === null ? r.cands[0]
      : r.cands.reduce((a, b) => (Math.abs(b.offset - want) < Math.abs(a.offset - want) ? b : a));
    last = pick.offset;
    return pick;
  });
}

// The longest run of one repeated deck time over which LTC moved at least FROZEN_LTC_FRAMES.
function frozenRun(reads: Read[], fps: TcFps, df: boolean): { at: string; n: number } | null {
  let best: { at: string; n: number } | null = null, start = 0;
  for (let i = 1; i <= reads.length; i++) {
    if (i < reads.length && advance(reads[start].deck, reads[i].deck, fps, df) === 0) continue;
    const n = i - start, moved = advance(digitsOf(reads[start].cands[0].ref.tc), digitsOf(reads[i - 1].cands[0].ref.tc), fps, df);
    if (n >= FROZEN_REPLIES && moved >= FROZEN_LTC_FRAMES && (!best || n > best.n)) best = { at: reads[start].deckText, n };
    start = i;
  }
  return best;
}

const monotone = (xs: number[]) => xs.every((x, i) => i === 0 || x >= xs[i - 1]) || xs.every((x, i) => i === 0 || x <= xs[i - 1]);

export function sonyVsLtc(packets: Packet[], ltc: LtcRef[], fps: TcFps, df: boolean): SonyLtc {
  const ok = ltc.filter((f) => f.ok).sort((a, b) => a.t - b.t);
  const replies = packets.filter((p) => isTimeReply(p) && COMPARED.has(p.bytes[1])).sort((a, b) => a.t - b.t);
  const none = { replies: replies.length, matched: 0, unmatched: 0 };
  if (!ok.length) return { rows: [], summary: { kind: 'no-ltc', ...none } };
  if (!replies.length) return { rows: [], summary: { kind: 'no-replies', ...none } };

  const counting = { fps, df: df && fps === 30 };
  const period = 1 / realRate(counting.fps, counting.df);
  const reads = replies.map((p) => readOf(p, ok, counting.fps, counting.df, period));
  const matched = reads.filter((r) => r.cands.length);
  const picks = matched.length ? choose(matched) : [];
  const pickOf = new Map(matched.map((r, i) => [r, picks[i]]));
  const rows: LtcRow[] = reads.map((r) => {
    const pick = pickOf.get(r);
    return { t: r.p.t, deck: r.deckText, ltc: pick?.ref.tc ?? '–', offset: pick?.offset ?? null, ...(r.note ? { note: r.note } : {}) };
  });

  const base = { replies: replies.length, matched: matched.length, unmatched: reads.length - matched.length };
  if (!matched.length) return { rows, summary: { kind: 'no-ltc', ...base } };
  const offsets = picks.map((c) => c.offset);
  const frozen = frozenRun(matched, counting.fps, counting.df);
  if (frozen) return { rows, summary: { kind: 'frozen', ...base, frozenAt: frozen.at, frozenFor: frozen.n } };
  if (offsets.every((o) => o === offsets[0])) return { rows, summary: { kind: 'constant', ...base, offset: offsets[0] } };
  if (monotone(offsets)) return { rows, summary: { kind: 'drifting', ...base, from: offsets[0], to: offsets.at(-1) } };
  return { rows, summary: { kind: 'mixed', ...base, from: Math.min(...offsets), to: Math.max(...offsets) } };
}

const signed = (n: number) => (n > 0 ? `+${n}` : String(n));
const frames = (n: number) => `${n} frame${n === 1 ? '' : 's'}`;
const nReplies = (n: number) => `${n} repl${n === 1 ? 'y' : 'ies'}`;

const span = (s: LtcSummary, sep: string) => `${signed(s.from ?? 0)}${sep}${signed(s.to ?? 0)} frames over ${nReplies(s.matched)}`;
function constantLine(s: LtcSummary): string {
  const o = s.offset ?? 0;
  const what = o === 0 ? 'in sync with house LTC' : `${o < 0 ? 'lags' : 'leads'} house LTC by ${frames(Math.abs(o))} (offset ${signed(o)})`;
  return `Deck TC ${what}, ${nReplies(s.matched)}`;
}
const LINES: Record<LtcKind, (s: LtcSummary) => string> = {
  'no-ltc': (s) => (s.unmatched ? `No house LTC at any of the ${nReplies(s.replies)}` : 'No house LTC decoded'),
  'no-replies': () => 'No 9-pin LTC/VITC time replies to compare with house LTC',
  frozen: (s) => `Deck TC frozen at ${s.frozenAt} over ${nReplies(s.frozenFor ?? 0)} while house LTC ran (reader fault, or the deck is not playing)`,
  drifting: (s) => `Deck TC drifting against house LTC: ${span(s, ' → ')} (not locked to house sync?)`,
  mixed: (s) => `Deck TC offset against house LTC varies from ${span(s, ' to ')}`,
  constant: constantLine,
};

// The one line under the timecode line. Offset is deck minus house: negative, the deck lags.
export function sonyLtcLine(s: LtcSummary): string {
  const tail = s.unmatched && s.matched ? `; ${s.unmatched} without an offset (LTC dropout or invalid deck TC)` : '';
  return LINES[s.kind](s) + tail;
}

// Anything a user should look at: an offset, a freeze, a drift, a spread, a reply without LTC.
export const sonyLtcBad = (s: LtcSummary) =>
  s.kind === 'frozen' || s.kind === 'drifting' || s.kind === 'mixed' || (s.kind === 'constant' && (s.offset !== 0 || s.unmatched > 0));

// The newest rows that are not in sync, for the table under the line.
export const ltcMismatches = (rows: LtcRow[], n = 10) => rows.filter((r) => r.offset !== 0).slice(-n);
