// Sony 9-pin timing: does the deck answer in time, and does the controller keep its bytes together?
// Many "the controller loses the deck" faults are timing, not content. Pure: reads the packets of
// parseSony9 and the byte times they came from; needs both directions of the link captured.
import type { SerialByte } from '../decode/bytes';
import { latencyStats, type Latency } from './explore';
import { byLine, byteTime, gapS } from './frame';
import { PASTE_LINE } from './hex';
import { SONY9_BYTE_GAP_S, SONY9_LINE } from './sony9';
import type { Packet } from './types';

// Longest time from the end of a command to the deck's first reply byte: "A DEVICE, following
// receipt of a COMMAND block from the CONTROLLER, shall transmit a response within 9 msec"; the
// controller gives up after 10 msec. Sony 9-967-242-01 (1989), section 4 "Communication Protocol",
// item (4), page 4.
const SONY9_REPLY_S = 9e-3;

const TIMING_NOTE = {
  oneLine: 'Reply timing needs both directions (CH1 and CH2).',
  pasted: 'Reply timing needs captured byte times; pasted hex has none.',
} as const;

// latency: the reply statistics (null with no pair). late: over SONY9_REPLY_S. missing: a command
// with no deck packet before the next command. gapsOver: pauses inside a telegram over the limit.
export type SonySummary = { pairs: number; latency: Latency | null; late: number; missing: number; gapsOver: number };
export type SonyTiming = { packets: Packet[]; summary: SonySummary | null; note?: string };

const ms = (s: number) => `${(s * 1000).toFixed(1)} ms`;
const limitMs = (s: number) => `${Math.round(s * 1000)} ms`;
const isDeck = (p: Packet) => p.kind === 'ack' || p.kind === 'nak' || p.kind === 'reply';
// Only a command that framed as one: a torn or garbled fragment is no request the deck could answer.
const isCommand = (p: Packet) => p.kind === 'command' && p.check === 'ok';

// Each packet's byte times. Packets cover every non-BREAK byte of their line in time order (resync
// leaves no byte out), so walking a line's bytes packet by packet gives each one its own.
function byteTimes(packets: Packet[], bytes: SerialByte[]): Map<Packet, number[]> {
  const lines = new Map(byLine(bytes).map((l) => [l[0].line, l.filter((b) => b.err !== 'break')]));
  const at = new Map<string, number>();
  const out = new Map<Packet, number[]>();
  for (const p of packets) {
    const i = at.get(p.line) ?? 0;
    out.set(p, (lines.get(p.line) ?? []).slice(i, i + p.bytes.length).map((b) => b.t));
    at.set(p.line, i + p.bytes.length);
  }
  return out;
}

// The longest idle between two bytes of one packet: the start-to-start step minus one character.
const maxIdle = (t: number[], byteS: number) => t.slice(1).reduce((m, x, i) => Math.max(m, x - t[i] - byteS), 0);

// The index of the first packet at or after t in a list sorted by t: a long capture holds thousands
// of replies, and each command looks only at the few after its end.
function firstAt(ps: Packet[], t: number): number {
  let lo = 0, hi = ps.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (ps[mid].t < t) lo = mid + 1; else hi = mid; }
  return lo;
}

type Mark = { detail: string[]; info: string[] };

export function sonyTiming(packets: Packet[], bytes: SerialByte[], baud: number = SONY9_LINE.baud): SonyTiming {
  if (bytes.some((b) => b.line === PASTE_LINE)) return { packets, summary: null, note: TIMING_NOTE.pasted };
  if (byLine(bytes).length < 2) return { packets, summary: null, note: TIMING_NOTE.oneLine };
  const byteS = byteTime(baud, SONY9_LINE.frame);
  const times = byteTimes(packets, bytes);
  const endOf = (p: Packet) => { const t = times.get(p) ?? [p.t]; return t[t.length - 1] + byteS; };
  const marks = new Map<Packet, Mark>();
  const mark = (p: Packet, detail: string, info: string) => {
    const m = marks.get(p) ?? { detail: [], info: [] };
    m.detail.push(detail); m.info.push(info); marks.set(p, m);
  };
  const latencies: { latencyS: number }[] = [];
  let late = 0, missing = 0, gapsOver = 0;

  // Byte gaps. A packet with an idle over the shared 1 ms rule was joined by parseSony9: within the
  // limit, but worth showing. A torn packet followed on its line by more bytes was left split, as
  // the pause went over the limit: the deck saw a time-out there.
  const lineOf = (l: string) => packets.filter((q) => q.line === l);
  for (const l of new Set(packets.map((p) => p.line))) {
    const ps = lineOf(l);
    ps.forEach((p, i) => {
      const idle = maxIdle(times.get(p) ?? [], byteS);
      if (idle > gapS(byteS)) mark(p, `byte gap ${ms(idle)}`, `${ms(idle)} pause inside this telegram, within the ${limitMs(SONY9_BYTE_GAP_S)} limit`);
      const next = ps[i + 1];
      if (!p.err?.includes('incomplete') || !next) return;
      const gap = next.t - endOf(p);
      const over = gap > SONY9_BYTE_GAP_S;
      if (over) gapsOver++;
      mark(p, `byte gap ${ms(gap)}`, `${ms(gap)} pause after this telegram's last byte${over ? `, over the ${limitMs(SONY9_BYTE_GAP_S)} the deck waits` : ''}`);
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
        if (until === Infinity && lastT < end + SONY9_REPLY_S) return;
        missing++;
        mark(c, 'no reply', `no deck reply before ${until === Infinity ? 'the capture ended' : 'the next command'}`);
        return;
      }
      used.add(r);
      const latencyS = Math.max(0, r.t - end);
      latencies.push({ latencyS });
      const isLate = latencyS > SONY9_REPLY_S;
      if (isLate) late++;
      mark(c, `reply ${ms(latencyS)}${isLate ? ' · LATE' : ''}`,
        `${r.name} ${ms(latencyS)} after the command's end${isLate ? `, over the ${limitMs(SONY9_REPLY_S)} limit` : ''}`);
    });
  }

  const out = packets.map((p) => {
    const m = marks.get(p);
    if (!m) return p;
    return { ...p, detail: [p.detail, ...m.detail].filter(Boolean).join(' · '), info: [p.info ?? p.detail, ...m.info].filter(Boolean).join('; ') };
  });
  return { packets: out, summary: { pairs: latencies.length, latency: latencyStats(latencies), late, missing, gapsOver } };
}

// The one line under the packet table.
export function timingLine(t: SonyTiming): string {
  const s = t.summary;
  if (!s) return t.note ?? '';
  const lat = s.latency;
  const head = lat
    ? `Reply time min ${(lat.min * 1000).toFixed(1)} / median ${(lat.median * 1000).toFixed(1)} / max ${ms(lat.max)}`
    : 'No command/reply pairs';
  return [head, `${s.late} over ${limitMs(SONY9_REPLY_S)}`, `${s.missing} missing`, `${s.gapsOver} byte gaps over ${limitMs(SONY9_BYTE_GAP_S)}`].join(' · ');
}
