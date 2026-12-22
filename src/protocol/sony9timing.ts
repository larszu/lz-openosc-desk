// Sony 9-pin timing: does the deck answer in time, and does the controller keep its bytes together?
// Many "the controller loses the deck" faults are timing, not content. Pure: reads the packets of
// parseSony9 and the byte times they came from; needs both directions of the link captured.
import type { SerialByte } from '../decode/bytes';
import { latencyStats, type Latency } from './explore';
import { addMark, byLine, byteTime, gapS, limitMs, ms, packetByteTimes, withMarks, type LineFrame, type Mark } from './frame';
import { PASTE_LINE } from './hex';
import { SONY9_BYTE_GAP_S, SONY9_LINE } from './sony9';
import type { Packet } from './types';

// Longest time from the end of a command to the deck's first reply byte: "A DEVICE, following
// receipt of a COMMAND block from the CONTROLLER, shall transmit a response within 9 msec"; the
// controller gives up after 10 msec. Sony 9-967-242-01 (1989), section 4 "Communication Protocol",
// item (4), page 4.
const SONY9_REPLY_S = 9e-3;

// The limits of one command/reply link and who answers on it. The Fujinon L10 lens link (b4lens.ts)
// works the same way, one reply per command, so it shares this check.
export type LinkLimits = { frame: LineFrame; replyS: number; byteGapS: number; who: string };
const SONY9_LIMITS: LinkLimits = { frame: SONY9_LINE.frame, replyS: SONY9_REPLY_S, byteGapS: SONY9_BYTE_GAP_S, who: 'deck' };

const TIMING_NOTE = {
  oneLine: 'Reply timing needs both directions (CH1 and CH2).',
  pasted: 'Reply timing needs captured byte times; pasted hex has none.',
} as const;

// latency: the reply statistics (null with no pair). late: over SONY9_REPLY_S. missing: a command
// with no deck packet before the next command. gapsOver: pauses inside a telegram over the limit.
type SonySummary = { pairs: number; latency: Latency | null; late: number; missing: number; gapsOver: number };
// pairs: each command and the deck packet taken as its reply, as indices into packets (the same
// positions in the input and the marked list, so a later check can judge them without pairing again).
export type SonyPair = { cmd: number; reply: number };
export type SonyTiming = { packets: Packet[]; summary: SonySummary | null; pairs: SonyPair[]; note?: string };

const isDeck = (p: Packet) => p.kind === 'ack' || p.kind === 'nak' || p.kind === 'reply';
// Only a command that framed as one: a torn or garbled fragment is no request the deck could answer.
const isCommand = (p: Packet) => p.kind === 'command' && p.check === 'ok';

// The longest idle between two bytes of one packet: the start-to-start step minus one character.
const maxIdle = (t: number[], byteS: number) => t.slice(1).reduce((m, x, i) => Math.max(m, x - t[i] - byteS), 0);

// The index of the first packet at or after t in a list sorted by t: a long capture holds thousands
// of replies, and each command looks only at the few after its end.
function firstAt(ps: Packet[], t: number): number {
  let lo = 0, hi = ps.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ps[mid].t < t) lo = mid + 1; else hi = mid; }
  return lo;
}

export function sonyTiming(packets: Packet[], bytes: SerialByte[], baud: number = SONY9_LINE.baud, lim: LinkLimits = SONY9_LIMITS): SonyTiming {
  if (bytes.some((b) => b.line === PASTE_LINE)) return { packets, summary: null, pairs: [], note: TIMING_NOTE.pasted };
  if (byLine(bytes).length < 2) return { packets, summary: null, pairs: [], note: TIMING_NOTE.oneLine };
  const byteS = byteTime(baud, lim.frame);
  const times = packetByteTimes(packets, bytes);
  const endOf = (p: Packet) => { const t = times.get(p) ?? [p.t]; return t[t.length - 1] + byteS; };
  const marks = new Map<Packet, Mark>();
  const mark = (p: Packet, detail: string, info: string) => addMark(marks, p, detail, info);
  const latencies: { latencyS: number }[] = [];
  const index = new Map(packets.map((p, i) => [p, i]));
  const pairs: SonyPair[] = [];
  let late = 0, missing = 0, gapsOver = 0;

  // Byte gaps. A packet with an idle over the shared 1 ms rule was joined by parseSony9: within the
  // limit, but worth showing. A torn packet followed on its line by more bytes was left split, as
  // the pause went over the limit: the deck saw a time-out there.
  const lineOf = (l: string) => packets.filter((q) => q.line === l);
  for (const l of new Set(packets.map((p) => p.line))) {
    const ps = lineOf(l);
    ps.forEach((p, i) => {
      const idle = maxIdle(times.get(p) ?? [], byteS);
      if (idle > gapS(byteS)) mark(p, `byte gap ${ms(idle)}`, `${ms(idle)} pause inside this telegram, within the ${limitMs(lim.byteGapS)} limit`);
      const next = ps[i + 1];
      if (!p.err?.includes('incomplete') || !next) return;
      const gap = next.t - endOf(p);
      const over = gap > lim.byteGapS;
      if (over) gapsOver++;
      mark(p, `byte gap ${ms(gap)}`, `${ms(gap)} pause after this telegram's last byte${over ? `, over the ${limitMs(lim.byteGapS)} the ${lim.who} waits` : ''}`);
    });
  }

  // Each command with the first deck packet on another line after its end and before the next
  // command on its line. Half a character early still counts: decoder timestamps jitter by a
  // fraction of a bit (as in explore.ts pairReplies). A packet taken as a reply is not taken again.
  const used = new Set<Packet>();
  const lastT = bytes.reduce((m, b) => Math.max(m, b.t), -Infinity);
  const deck = packets.filter(isDeck).sort((a, b) => a.t - b.t);
  const replyIn = (l: string, from: number, until: number) => {
    for (let j = firstAt(deck, from); j < deck.length && deck[j].t < until; j++) {
      if (deck[j].line !== l && !used.has(deck[j])) return deck[j];
    }
    return undefined;
  };
  for (const l of new Set(packets.filter(isCommand).map((p) => p.line))) {
    const cmds = lineOf(l).filter((p) => p.kind === 'command');
    cmds.forEach((c, i) => {
      if (!isCommand(c)) return;
      const end = endOf(c), until = cmds[i + 1]?.t ?? Infinity;
      const r = replyIn(l, end - byteS / 2, until);
      if (!r) {
        // The last command of a capture had no deck reply only if the capture ran past its limit.
        if (until === Infinity && lastT < end + lim.replyS) return;
        missing++;
        mark(c, 'no reply', `no ${lim.who} reply before ${until === Infinity ? 'the capture ended' : 'the next command'}`);
        return;
      }
      used.add(r);
      pairs.push({ cmd: index.get(c)!, reply: index.get(r)! });
      const latencyS = Math.max(0, r.t - end);
      latencies.push({ latencyS });
      const isLate = latencyS > lim.replyS;
      if (isLate) late++;
      mark(c, `reply ${ms(latencyS)}${isLate ? ' · LATE' : ''}`,
        `${r.name} ${ms(latencyS)} after the command's end${isLate ? `, over the ${limitMs(lim.replyS)} limit` : ''}`);
    });
  }

  return { packets: withMarks(packets, marks), summary: { pairs: latencies.length, latency: latencyStats(latencies), late, missing, gapsOver }, pairs };
}

// The one line under the packet table.
export function timingLine(t: SonyTiming, lim: LinkLimits = SONY9_LIMITS): string {
  const s = t.summary;
  if (!s) return t.note ?? '';
  const lat = s.latency;
  const head = lat
    ? `Reply time min ${(lat.min * 1000).toFixed(1)} / median ${(lat.median * 1000).toFixed(1)} / max ${ms(lat.max)}`
    : 'No command/reply pairs';
  return [head, `${s.late} over ${limitMs(lim.replyS)}`, `${s.missing} missing`, `${s.gapsOver} byte gaps over ${limitMs(lim.byteGapS)}`].join(' · ');
}
