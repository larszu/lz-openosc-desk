// VISCA reply timing: does each camera ACK a command, and complete it, and how fast? A camera that
// "ignores the controller" is often one whose two sockets are full, or one that never answers at
// all. Pure: reads the packets of parseVisca and the byte times they came from.
//
// Replies are paired by header, not by line: a command 0x8x goes to camera x, a reply 0x9x..0xFx
// comes from camera (header >> 4) - 8. So the check works with both directions on CH1/CH2 as well
// as on one shared (half-duplex RS-485) line.
import type { SerialByte } from '../decode/bytes';
import { latencyStats, type Latency } from './explore';
import { addMark, byteTime, limitMs, ms, packetByteTimes, withMarks, type Mark } from './frame';
import { PASTE_LINE } from './hex';
import type { Packet } from './types';
import { VISCA_LINE } from './visca';

// ASSUMPTION: the longest wait for an ACK (and for an inquiry's Completion). The Sony EVI-D70 and
// BRC-300 technical manuals ("VISCA Communication Specifications") only say the ACK is returned
// right after the camera receives a command; they give no limit. 100 ms is ten times what a 9600
// baud camera needs to send it.
const VISCA_ACK_TIMEOUT_S = 0.1;
// ASSUMPTION: the longest a command may take from its ACK to its Completion. The same manuals give
// no limit either; a slow pan to a preset or a full zoom run takes a few seconds.
const VISCA_COMPLETION_TIMEOUT_S = 5;

// Error data bytes (third byte of 9x 6y ee FF) by what they mean for the command waiting.
const ERR_BUFFER_FULL = 0x03, ERR_CANCELED = 0x04, ERR_NO_SOCKET = 0x05;
// parseVisca's name for ERR_CANCELED.
const CANCELED = 'Command canceled';

const NOTE = {
  pasted: 'Reply timing needs captured byte times; pasted hex has none.',
  noReplies: "No camera replies captured: decode the camera's TX line too.",
  noCommands: 'No controller commands captured.',
} as const;

// commands: commands that expect ACK + Completion (Command Cancel included); inquiries: those that
// expect one Completion with data. missing: no ACK (inquiry: no Completion) within the ACK limit,
// or no Completion more than the completion limit after its ACK. pending: the capture ended before
// either limit ran out. errors: error replies by name.
export type ViscaCam = {
  cam: number; commands: number; inquiries: number; ack: Latency | null; completion: Latency | null;
  missing: number; errors: Record<string, number>; pending: number;
};
export type ViscaTiming = { packets: Packet[]; cams: ViscaCam[]; note?: string };

const ok = (p: Packet) => p.check === 'ok' && p.bytes.length >= 3;
// 0x81..0x87: to one camera. 0x88 broadcasts (Address Set, IF_Clear) and the replies to them come
// back as 0x88 packets around the daisy chain: they belong to no camera and expect no ACK.
const cmdCam = (p: Packet) => (ok(p) && p.kind === 'command' && p.bytes[0] >= 0x81 && p.bytes[0] <= 0x87 ? p.bytes[0] & 0x0F : 0);
const replyCam = (p: Packet) => (ok(p) && p.bytes[0] >= 0x90 && p.bytes[0] !== 0xFF ? (p.bytes[0] >> 4) - 8 : 0);
const isInquiry = (p: Packet) => p.bytes[1] === 0x09;
const isCancel = (p: Packet) => p.bytes.length === 3 && p.bytes[1] >> 4 === 2;
// IF_Clear to one camera (8x 01 00 01 FF): a command the camera completes on socket 0 without an ACK.
const isIfClear = (p: Packet) => p.bytes.length === 5 && p.bytes[1] === 0x01 && p.bytes[2] === 0x00 && p.bytes[3] === 0x01;

// One command waiting for its camera. end: when its last byte left the wire.
type Wait = { p: Packet; end: number };
type Open = Wait & { ackT: number };
// Everything known about one camera while the events are walked; marks is shared by all cameras.
type Cam = {
  stats: ViscaCam; acks: { latencyS: number }[]; dones: { latencyS: number }[]; marks: Map<Packet, Mark>;
  waitAck: Wait[]; waitInq: Wait[]; waitCancel: Wait[]; sockets: Map<number, Open>;
};

function newCam(cam: number, marks: Map<Packet, Mark>): Cam {
  return {
    stats: { cam, commands: 0, inquiries: 0, ack: null, completion: null, missing: 0, errors: {}, pending: 0 },
    acks: [], dones: [], marks, waitAck: [], waitInq: [], waitCancel: [], sockets: new Map(),
  };
}

const mark = (c: Cam, p: Packet, detail: string, info: string) => addMark(c.marks, p, detail, info);
const after = (r: Packet, w: Wait) => Math.max(0, r.t - w.end);
const ackText = (w: Wait & { ackT?: number }) => (w.ackT === undefined ? '' : `ACK ${ms(Math.max(0, w.ackT - w.end))} · `);

// Waits whose limit ran out before t are missing: a late ACK then goes to the next command, not
// to one the controller has long given up on.
function expire(c: Cam, t: number) {
  for (const q of [c.waitAck, c.waitInq, c.waitCancel]) {
    while (q.length && q[0].end + VISCA_ACK_TIMEOUT_S < t) {
      // An inquiry waits for its answer and a Command Cancel for its error reply: neither gets an ACK.
      const w = q.shift()!, what = isInquiry(w.p) || isCancel(w.p) ? 'reply' : 'ACK';
      c.stats.missing++;
      mark(c, w.p, `no ${what}`, `no ${what} from camera ${c.stats.cam} within ${limitMs(VISCA_ACK_TIMEOUT_S)} of the command's end`);
    }
  }
}

// An inquiry's Completion is its answer ('reply'); a command's ends its execution ('done').
function done(c: Cam, w: Wait, r: Packet, ack: string) {
  const latencyS = after(r, w);
  c.dones.push({ latencyS });
  mark(c, w.p, `${ack}${isInquiry(w.p) ? 'reply' : 'done'} ${ms(latencyS)}`, `${r.name} ${ms(latencyS)} after the command's end`);
}

const fail = (c: Cam, w: Wait, name: string, how: string) => mark(c, w.p, `${how}: ${name}`, `camera ${c.stats.cam} answered ${name}`);

function onAck(c: Cam, r: Packet, socket: number) {
  const w = c.waitAck.shift();
  if (!w) return;
  c.acks.push({ latencyS: after(r, w) });
  // An ACK on a socket still open means the camera finished the old command without a Completion
  // we saw: that Completion is missing.
  const old = c.sockets.get(socket);
  if (old) { c.stats.missing++; mark(c, old.p, `${ackText(old)}no Completion`, `socket ${socket} was reused before its Completion`); }
  c.sockets.set(socket, { ...w, ackT: r.t });
}

function onCompletion(c: Cam, r: Packet, socket: number) {
  const open = c.sockets.get(socket);
  if (socket && open) { c.sockets.delete(socket); done(c, open, r, ackText(open)); return; }
  if (socket) return;
  // Socket 0: an inquiry's answer, or IF_Clear to one camera (answers 9x 50 FF without an ACK).
  // Only those: a late inquiry answer must not close a command that still waits for its ACK, or
  // that command's ACK and Completion would then be dropped as answering nothing.
  if (c.waitInq.length) { done(c, c.waitInq.shift()!, r, ''); return; }
  const i = c.waitAck.findIndex((w) => isIfClear(w.p));
  if (i >= 0) done(c, c.waitAck.splice(i, 1)[0], r, '');
}

// The longer waiting of two queues' heads, taken off its queue: a Syntax error on socket 0 answers
// whatever the camera received first, a command or an inquiry.
function oldest(a: Wait[], b: Wait[]): Wait | undefined {
  if (!a.length || !b.length) return a.shift() ?? b.shift();
  return a[0].end <= b[0].end ? a.shift() : b.shift();
}

function onError(c: Cam, r: Packet, socket: number) {
  const code = r.bytes[2];
  c.stats.errors[r.name] = (c.stats.errors[r.name] ?? 0) + 1;
  const open = socket ? c.sockets.get(socket) : undefined;
  // Command Cancel: 0x04 confirms the cancel and closes the socket; No socket means there was
  // nothing left to cancel. Either way the cancel has its answer.
  const cancel = code === ERR_CANCELED || code === ERR_NO_SOCKET ? c.waitCancel.shift() : undefined;
  if (cancel) {
    mark(c, cancel.p, `${r.name} ${ms(after(r, cancel))}`, `${r.name} ${ms(after(r, cancel))} after the cancel's end`);
    if (open) { c.sockets.delete(socket); fail(c, open, r.name, `${ackText(open)}canceled`); }
    return;
  }
  // Buffer full / no socket: the camera refused the command; it gets no ACK and is not missing.
  const refused = code === ERR_BUFFER_FULL || code === ERR_NO_SOCKET;
  // Any other error ends the wait of the command it answers: the one on that socket, else the
  // oldest one waiting.
  if (open && !refused) c.sockets.delete(socket);
  const w = refused ? c.waitAck.shift() : open ?? oldest(c.waitAck, c.waitInq);
  if (w) fail(c, w, r.name, refused ? 'rejected' : `${ackText(w)}error`);
}

function onReply(c: Cam, r: Packet) {
  const m0 = r.bytes[1], socket = m0 & 0x0F;
  if (m0 >> 4 === 4) onAck(c, r, socket);
  else if (m0 >> 4 === 5) onCompletion(c, r, socket);
  else if (m0 >> 4 === 6) onError(c, r, socket);
}

function onCommand(c: Cam, w: Wait) {
  if (isInquiry(w.p)) { c.stats.inquiries++; c.waitInq.push(w); return; }
  c.stats.commands++;
  (isCancel(w.p) ? c.waitCancel : c.waitAck).push(w);
}

// The capture's end: a wait whose limit ran out before it is missing, any other is pending.
function finish(c: Cam, lastT: number): ViscaCam {
  expire(c, lastT);
  for (const w of [...c.waitAck, ...c.waitInq, ...c.waitCancel]) {
    c.stats.pending++;
    mark(c, w.p, 'pending', 'the capture ended before the reply was due');
  }
  for (const [socket, w] of c.sockets) {
    const late = lastT - w.ackT > VISCA_COMPLETION_TIMEOUT_S;
    if (late) c.stats.missing++; else c.stats.pending++;
    mark(c, w.p, `${ackText(w)}${late ? 'no Completion' : 'not done yet'}`,
      late ? `no Completion on socket ${socket} within ${limitMs(VISCA_COMPLETION_TIMEOUT_S)} of the ACK`
        : `the capture ended within ${limitMs(VISCA_COMPLETION_TIMEOUT_S)} of the ACK on socket ${socket}`);
  }
  return { ...c.stats, ack: latencyStats(c.acks), completion: latencyStats(c.dones) };
}

// Why no timing can be measured, or null when it can.
function noTiming(packets: Packet[], bytes: SerialByte[]): ViscaTiming | null {
  if (bytes.some((b) => b.line === PASTE_LINE)) return { packets, cams: [], note: NOTE.pasted };
  const anyCmd = packets.some((p) => cmdCam(p)), anyReply = packets.some((p) => replyCam(p));
  if (!anyCmd && !anyReply) return { packets, cams: [] };
  // One direction alone says nothing about reply times: every command would read as missing.
  if (!anyReply) return { packets, cams: [], note: NOTE.noReplies };
  if (!anyCmd) return { packets, cams: [], note: NOTE.noCommands };
  return null;
}

export function viscaTiming(packets: Packet[], bytes: SerialByte[], baud: number = VISCA_LINE.baud): ViscaTiming {
  const none = noTiming(packets, bytes);
  if (none) return none;
  const byteS = byteTime(baud, VISCA_LINE.frame);
  const times = packetByteTimes(packets, bytes);
  const endOf = (p: Packet) => { const t = times.get(p) ?? [p.t]; return t[t.length - 1] + byteS; };
  const marks = new Map<Packet, Mark>(), cams = new Map<number, Cam>();
  const camOf = (n: number) => { let c = cams.get(n); if (!c) { c = newCam(n, marks); cams.set(n, c); } return c; };

  // A command enters its camera's queue at its end; a reply half a character early still counts,
  // as decoder timestamps jitter by a fraction of a bit (as in sony9timing.ts). Commands sort
  // before replies at the same time, so a reply never precedes what it answers.
  const events = packets.flatMap((p) => (cmdCam(p) ? [{ t: endOf(p) - byteS / 2, p, cmd: true }] : replyCam(p) ? [{ t: p.t, p, cmd: false }] : []));
  events.sort((a, b) => a.t - b.t || Number(b.cmd) - Number(a.cmd));
  for (const e of events) {
    const c = camOf(e.cmd ? cmdCam(e.p) : replyCam(e.p));
    expire(c, e.t);
    if (e.cmd) onCommand(c, { p: e.p, end: endOf(e.p) }); else onReply(c, e.p);
  }
  const lastT = bytes.reduce((m, b) => Math.max(m, b.t + byteS), -Infinity);
  const out = [...cams.values()].map((c) => finish(c, lastT)).sort((a, b) => a.cam - b.cam);
  return { packets: withMarks(packets, marks), cams: out };
}

const msNum = (s: number) => (s * 1000).toFixed(1);

function camLine(c: ViscaCam): string {
  const parts = [`Camera ${c.cam}: ${c.commands} commands`];
  if (c.inquiries) parts.push(`${c.inquiries} inquiries`);
  // Inquiries get no ACK: 'no ACK' only where a command was sent.
  if (c.ack) parts.push(`ACK min/median/max ${msNum(c.ack.min)}/${msNum(c.ack.median)}/${ms(c.ack.max)}`);
  else if (c.commands) parts.push('no ACK');
  if (c.completion) parts.push(`done median ${ms(c.completion.median)}`);
  parts.push(`${c.missing} missing`);
  if (c.pending) parts.push(`${c.pending} pending`);
  const errs = Object.entries(c.errors);
  if (errs.length) parts.push(`errors: ${errs.map(([name, n]) => `${name} ${n}`).join(', ')}`);
  return parts.join(' · ');
}

// The line under the packet table: one part per camera, or why nothing could be measured.
export function viscaTimingLine(t: ViscaTiming): string {
  return t.cams.length ? t.cams.map(camLine).join(' | ') : t.note ?? '';
}

// Anything to show in red: a reply that never came, or an error reply. 'Command canceled' is the
// expected answer to the controller's own Command Cancel, not a fault.
export const viscaTimingBad = (t: ViscaTiming) =>
  t.cams.some((c) => c.missing > 0 || Object.keys(c.errors).some((name) => name !== CANCELED));
