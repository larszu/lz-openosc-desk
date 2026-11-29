// Panasonic PTZ reply timing: does the camera answer each command, and how fast? Pure: reads the
// packets of parsePanaPtz and the byte times they came from, as viscatiming.ts does for VISCA.
//
// The link is point to point (one controller, one camera, no address), and the camera takes one
// command at a time ("Camera does not accept a command unless command process finishes and returns
// the return code", Convertible Protocol p. 1). So the waiting commands form one queue in the
// order sent, whichever line (CH1/CH2, or one shared half-duplex pair) they and the replies are on.
import type { SerialByte } from '../decode/bytes';
import { latencyStats, type Latency } from './explore';
import { addMark, byteTime, limitMs, ms, packetByteTimes, withMarks, type Mark } from './frame';
import { PASTE_LINE } from './hex';
import { ERROR_NAME, PANAPTZ_LINE, panaMsg, type PanaMsg } from './panaptz';
import type { Packet } from './types';

// ASSUMPTION: the longest wait for a reply (P/T group) or for the camera's ACK (camera group). The
// serial spec gives no limit. The IP spec ("HD/4K Integrated Camera Interface Specifications" v1.12,
// §3.1 Restrictions 1, Fig. 3.1-2) has the controller leave at least 130 ms between pan-tilt
// commands, and Panasonic measured 40-45 ms as the shortest RS-422 command interval ("Summary of
// PTZ Camera Control Protocol" rev 1.01, §3). A reply later than the next command may be sent no
// longer answers it.
export const PANAPTZ_REPLY_S = 0.13;
// ASSUMPTION: the longest a camera command may take from its ACK to its reply (Command'). The spec
// gives none; an AWB or a scene file load takes seconds.
const PANAPTZ_DONE_S = 5;

const NOTE = {
  pasted: 'Reply timing needs captured byte times; pasted hex has none.',
  noReplies: "No camera replies captured: decode the camera's TX line too.",
  noCommands: 'No controller commands captured.',
} as const;

// commands: commands sent; answered: those with a reply (or an error). missing: a required reply
// (a P/T inquiry's, or a camera command's ACK and reply) did not come within its limit. silent: a
// P/T control command with no reply, which the spec allows ("In most P/T commands, there is no
// reply", p. 29). pending: the capture ended before the limit ran out.
export type PanaTiming = {
  packets: Packet[]; note?: string;
  summary?: { commands: number; answered: number; reply: Latency | null; ack: Latency | null; missing: number; silent: number; pending: number; errors: Record<string, number> };
};

type Cmd = Extract<PanaMsg, { kind: 'command' }>;
type Wait = { p: Packet; m: Cmd; end: number; ackT?: number };

const isCmd = (p: Packet) => panaMsg(p)?.kind === 'command';
const isFromCamera = (p: Packet) => { const k = panaMsg(p)?.kind; return k === 'reply' || k === 'error' || k === 'ack'; };
// A P/T inquiry must be answered; a P/T control command may not be. Every camera command is.
const required = (m: Cmd) => m.group === 'cam' || m.query;

function noTiming(packets: Packet[], bytes: SerialByte[]): PanaTiming | null {
  if (bytes.some((b) => b.line === PASTE_LINE)) return { packets, note: NOTE.pasted };
  const anyCmd = packets.some(isCmd), anyReply = packets.some(isFromCamera);
  if (!anyCmd && !anyReply) return { packets };
  if (!anyReply) return { packets, note: NOTE.noReplies };
  if (!anyCmd) return { packets, note: NOTE.noCommands };
  return null;
}

export function panaPtzTiming(packets: Packet[], bytes: SerialByte[], baud: number = PANAPTZ_LINE.baud): PanaTiming {
  const none = noTiming(packets, bytes);
  if (none) return none;
  const byteS = byteTime(baud, PANAPTZ_LINE.frame), marks = new Map<Packet, Mark>();
  // When each packet's last byte has left the wire.
  const ends = new Map([...packetByteTimes(packets, bytes)].map(([p, t]) => [p, (t.at(-1) ?? p.t) + byteS]));
  const endOf = (p: Packet) => ends.get(p) ?? p.t + byteS;
  const mark = (p: Packet, detail: string, info: string) => addMark(marks, p, detail, info);
  const s = { commands: 0, answered: 0, missing: 0, silent: 0, pending: 0, errors: {} as Record<string, number> };
  const replies: { latencyS: number }[] = [], acks: { latencyS: number }[] = [];
  let queue: Wait[] = [];
  const after = (t: number, w: Wait) => Math.max(0, t - w.end);
  const ackText = (w: Wait) => (w.ackT === undefined ? '' : `ACK ${ms(after(w.ackT, w))} · `);

  // A wait whose limit ran out before t: missing if its reply was required, else silent.
  const deadline = (w: Wait) => (w.ackT === undefined ? w.end + PANAPTZ_REPLY_S : w.ackT + PANAPTZ_DONE_S);
  const drop = (w: Wait) => {
    if (!required(w.m)) { s.silent++; mark(w.p, 'no reply', `no reply within ${limitMs(PANAPTZ_REPLY_S)}; the spec does not require one for a P/T control command`); return; }
    s.missing++;
    if (w.ackT !== undefined) mark(w.p, `${ackText(w)}no reply`, `no reply within ${limitMs(PANAPTZ_DONE_S)} of the ACK`);
    else mark(w.p, w.m.group === 'cam' ? 'no ACK' : 'no reply', `no ${w.m.group === 'cam' ? 'ACK' : 'reply'} within ${limitMs(PANAPTZ_REPLY_S)} of the command's end`);
  };
  const expire = (t: number) => { const out = queue.filter((w) => deadline(w) < t); queue = queue.filter((w) => deadline(w) >= t); out.forEach(drop); };
  // Takes the first waiting command that fits off the queue. Commands of its group before it got no
  // reply: the camera answers in order, so a later answer means theirs is not coming.
  const take = (fits: (w: Wait) => boolean) => {
    const i = queue.findIndex(fits);
    if (i < 0) return undefined;
    const w = queue[i], skipped = queue.slice(0, i).filter((x) => x.m.group === w.m.group);
    queue = queue.filter((x, k) => k !== i && !skipped.includes(x));
    skipped.forEach(drop);
    return w;
  };
  const answered = (w: Wait, r: Packet, what: string) => {
    const latencyS = after(r.t, w);
    s.answered++; replies.push({ latencyS });
    mark(w.p, `${ackText(w)}${what} ${ms(latencyS)}`, `${r.name} ${ms(latencyS)} after the command's end`);
  };

  const onReply = (r: Packet, m: PanaMsg) => {
    if (m.kind === 'ack') {
      const w = queue.find((x) => x.m.group === 'cam' && x.ackT === undefined);
      if (w) { w.ackT = r.t; acks.push({ latencyS: after(r.t, w) }); }
      return;
    }
    if (m.kind === 'error') {
      const name = `ER${m.code} ${ERROR_NAME[m.code]}`;
      s.errors[name] = (s.errors[name] ?? 0) + 1;
      // The error names the command (at most 3 letters, p. 1/29); else it answers the oldest one.
      const w = take((x) => x.m.op.slice(0, 3) === m.cmd && x.m.group === m.group) ?? take((x) => x.m.group === m.group) ?? take(() => true);
      if (w) answered(w, r, `error ${name}`);
      return;
    }
    if (m.kind !== 'reply') return;
    // Camera replies answer the oldest camera command; P/T replies the oldest P/T command they
    // belong to. Notifications the camera sends on its own (q, lPI) answer nothing.
    const w = m.group === 'cam' ? take((x) => x.m.group === 'cam') : take((x) => x.m.group === 'pt' && x.m.reply === m.key);
    if (w) answered(w, r, 'reply');
  };

  // A command enters the queue at its end; a reply half a character early still counts (decoder
  // timestamps jitter, as in viscatiming.ts). Commands sort before replies at the same time.
  const events = packets.flatMap((p): { t: number; p: Packet; m: PanaMsg }[] => {
    const m = panaMsg(p);
    if (!m) return [];
    return m.kind === 'command' ? [{ t: endOf(p) - byteS / 2, p, m }] : [{ t: p.t, p, m }];
  }).sort((a, b) => a.t - b.t || Number(b.m.kind === 'command') - Number(a.m.kind === 'command'));
  for (const e of events) {
    expire(e.t);
    if (e.m.kind === 'command') { s.commands++; queue.push({ p: e.p, m: e.m, end: endOf(e.p) }); } else onReply(e.p, e.m);
  }
  // The capture's end: a wait whose limit ran out is dropped as above, any other is pending.
  const lastT = bytes.reduce((m, b) => Math.max(m, b.t + byteS), -Infinity);
  expire(lastT);
  for (const w of queue) { s.pending++; mark(w.p, `${ackText(w)}pending`, 'the capture ended before the reply was due'); }
  return { packets: withMarks(packets, marks), summary: { ...s, reply: latencyStats(replies), ack: latencyStats(acks) } };
}

const msNum = (x: number) => (x * 1000).toFixed(1);
const range = (l: Latency) => `${msNum(l.min)}/${msNum(l.median)}/${ms(l.max)}`;

// The line under the packet table, or why nothing could be measured.
export function panaTimingLine(t: PanaTiming): string {
  const s = t.summary;
  if (!s) return t.note ?? '';
  const parts = [`${s.commands} commands`, `${s.answered} answered`];
  if (s.reply) parts.push(`reply min/median/max ${range(s.reply)}`);
  if (s.ack) parts.push(`ACK min/median/max ${range(s.ack)}`);
  parts.push(`${s.missing} missing`);
  if (s.silent) parts.push(`${s.silent} without reply (allowed for P/T control)`);
  if (s.pending) parts.push(`${s.pending} pending`);
  const errs = Object.entries(s.errors);
  if (errs.length) parts.push(`errors: ${errs.map(([n, k]) => `${n} ${k}`).join(', ')}`);
  return parts.join(' · ');
}

// Red: a required reply that never came, or an error reply.
export const panaTimingBad = (t: PanaTiming) => !!t.summary && (t.summary.missing > 0 || Object.keys(t.summary.errors).length > 0);
