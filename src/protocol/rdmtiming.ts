// RDM (ANSI E1.20) timing: does each responder answer, and within the turnaround the standard
// allows? A fixture that answers too early collides with the controller still driving the line; one
// that answers too late, or not at all, drops out of discovery or reads as offline. Pure: reads the
// packets of parseDmx and the byte times they came from, as viscatiming.ts does for VISCA.
//
// The limits below are E1.20-2010 clause 3 ("Timing"). The ESTA download of the standard was not at
// hand; each value was checked against its transcription, with table and line, in the Open
// Lighting Project's Ja Rule RDM firmware (firmware/src/transceiver_timing.h, transceiver.h,
// constants.h). A value it does not cover is marked ASSUMPTION.
import type { SerialByte } from '../decode/bytes';
import { DMX_LINE, DUB_ANSWER, dubUid, isDub } from './dmx';
import { latencyStats, type Latency } from './explore';
import { addMark, byLine, byteTime, withMarks, type Mark } from './frame';
import { PASTE_LINE } from './hex';
import { rdmHead, type RdmHead } from './rdmparam';
import type { Packet } from './types';

// Table 3-4 (Responder Packet Spacing): from the end of the request to the start of the response
// (its BREAK, or a discovery answer's first preamble byte), 176 µs to 2.0 ms.
const RDM_TURNAROUND_MIN_S = 176e-6;
const RDM_TURNAROUND_MAX_S = 2.0e-3;
// Table 3-2 lines 1 and 3 (Controller Packet Spacing): the controller waits 2.8 ms for a response
// before taking it as lost. A request whose capture ends sooner is pending, not missing.
export const RDM_TIMEOUT_S = 2.8e-3;
// Table 3-2 line 5: after a request that got no response, the controller sends nothing for 3.0 ms.
const RDM_LOST_GAP_S = 3.0e-3;
// Table 3-2 line 2: after DISC_UNIQUE_BRANCH, the controller sends nothing for 5.8 ms (the answer of
// every responder in the range may still be on the line).
const RDM_DUB_GAP_S = 5.8e-3;
// Table 3-2 line 6: after a broadcast request, 176 µs. ASSUMPTION: the same 176 µs after a received
// response (the Ja Rule source names it only for broadcasts and non-RDM packets, lines 6 and 7).
const RDM_GAP_S = 176e-6;
// ASSUMPTION: the BREAK and MAB a responder sends, 176–352 µs and 12–88 µs: the controller's own
// transmit limits (Table 3-1 line 1), taken for responses too. A controller receives a BREAK from
// 88 µs on and a MAB up to 88 µs (Table 3-1 line 2), so a short one may still be read.
const RDM_BREAK_MIN_S = 176e-6;
const RDM_BREAK_MAX_S = 352e-6;
const RDM_MAB_MIN_S = 12e-6;
const RDM_MAB_MAX_S = 88e-6;
// Table 3-1 line 2: the longest MARK between two slots of a packet the controller receives.
const RDM_INTERSLOT_MAX_S = 2.1e-3;
// A BREAK from the scope record belongs to a response when it starts this close to the response's
// BREAK byte: both come from the same record, so they differ by the decoder's edge rounding only.
const BREAK_MATCH_S = 20e-6;

const NOTE = {
  pasted: 'RDM timing needs captured byte times; pasted hex has none.',
  breaks: 'BREAK/MAB length needs the scope record (Serial decode, or the Physical layer check).',
} as const;

// ok/early/late: answered, turnaround within, under or over Table 3-4. missing: no answer before
// the controller's next packet or the 2.8 ms timeout. pending: the capture ended within the timeout.
// collision: a DISC_UNIQUE_BRANCH answered by several responders at once (that is how discovery
// splits a range, not a fault). none: nothing was due (a broadcast, or a DISC_UNIQUE_BRANCH no
// responder in the range answered).
export type RdmVerdict = 'ok' | 'early' | 'late' | 'missing' | 'pending' | 'collision' | 'none';
export type RdmRequest = { t: number; uid: string; pid: number; turnaroundS: number | null; verdict: RdmVerdict };
export type RdmResponderTiming = { uid: string; responses: number; missing: number; late: number; early: number; worstTurnaroundS: number | null };
// The BREAK and MAB of a response as phy.ts measures them on the scope record.
export type RdmBreak = { t: number; breakS: number; mabS: number };
// gaps: responses whose longest inter-slot MARK is over the limit; breakBad: responses whose BREAK
// or MAB is out of range; spacing: controller packets sent too soon after the one before.
export type RdmSummary = {
  requests: number; responses: number; missing: number; late: number; early: number; pending: number; collisions: number;
  spacing: number; gaps: number; breakBad: number; interslotMaxS: number | null; turnaround: Latency | null;
  worst: { uid: string; s: number } | null;
};
export type RdmTiming = { packets: Packet[]; requests: RdmRequest[]; responders: RdmResponderTiming[]; summary?: RdmSummary; note?: string };

const REQUEST_CC = new Set([0x10, 0x20, 0x30]);
const RESPONSE_CC = new Set([0x11, 0x21, 0x31]);
const head = (p: Packet) => (p.proto === 'dmx' && p.kind === 'data' ? rdmHead(p.bytes) : null);
const isResponse = (p: Packet) => { const h = head(p); return !!h && RESPONSE_CC.has(h.cc); };
// parseDmx names a BREAK with no START code behind it so (dmx.ts draftOf).
const isEmptyBreak = (p: Packet) => p.kind === 'unknown' && p.name === 'Break';
// Whatever the controller sends next ends the wait for a response: any packet behind a BREAK
// (another request, NULL dimmer data, a BREAK alone) that is not itself a response.
const fromController = (p: Packet) => (p.kind === 'data' && !isResponse(p)) || isEmptyBreak(p);

// The start time of each byte of each packet. Not frame.ts packetByteTimes, which hands out a
// line's bytes in order: parseDmx drops the slots after a framing error and keeps a BREAK with no
// START code as a one-byte packet, so counting would shift every later packet's times onto the
// wrong bytes. Instead each packet takes its bytes from its own time on: a packet behind a BREAK
// carries the BREAK's time and its START code is the next byte, a discovery answer carries its first
// byte's time. A BREAK alone has no bytes.
function dmxByteTimes(packets: Packet[], bytes: SerialByte[]): Map<Packet, number[]> {
  const lines = new Map(byLine(bytes).map((l) => [l[0].line, l.filter((b) => b.err !== 'break').map((b) => b.t)]));
  const out = new Map<Packet, number[]>();
  for (const p of packets) {
    const t = lines.get(p.line) ?? [];
    let lo = 0, hi = t.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (t[m] < p.t) lo = m + 1; else hi = m; }
    out.set(p, isEmptyBreak(p) ? [] : t.slice(lo, lo + p.bytes.length));
  }
  return out;
}

// A time as the marks print it: µs under 1 ms, else ms to 0.1.
const dur = (s: number) => (s < 1e-3 ? `${Math.round(s * 1e6)} µs` : `${(s * 1000).toFixed(1)} ms`);

// One request, what answered it, and the packet the controller sent next.
type Ctx = {
  packets: Packet[]; times: Map<Packet, number[]>; byteS: number; lastT: number; breaks?: RdmBreak[];
  marks: Map<Packet, Mark>; s: RdmSummary; turns: { latencyS: number }[]; who: Map<string, RdmResponderTiming>;
  // Responses that start with a BREAK (all but discovery answers): those a record could time.
  withBreak: number;
};
const endOf = (c: Ctx, p: Packet) => (c.times.get(p)?.at(-1) ?? p.t) + c.byteS;
const responder = (c: Ctx, uid: string) => {
  let r = c.who.get(uid);
  if (!r) { r = { uid, responses: 0, missing: 0, late: 0, early: 0, worstTurnaroundS: null }; c.who.set(uid, r); }
  return r;
};

// The packets after request i up to (not including) the controller's next one, and that next one.
function windowAfter(c: Ctx, i: number): { answers: Packet[]; next: Packet | undefined } {
  const answers: Packet[] = [];
  let j = i + 1;
  for (; j < c.packets.length && !fromController(c.packets[j]); j++) answers.push(c.packets[j]);
  return { answers, next: c.packets[j] };
}

// The longest MARK between two slots of a response: the start-to-start step minus one character.
function interslot(c: Ctx, r: Packet) {
  const t = c.times.get(r) ?? [];
  let max = 0;
  for (let k = 1; k < t.length; k++) max = Math.max(max, t[k] - t[k - 1] - c.byteS);
  c.s.interslotMaxS = Math.max(c.s.interslotMaxS ?? 0, max);
  if (max > RDM_INTERSLOT_MAX_S) {
    c.s.gaps++;
    addMark(c.marks, r, `slot gap ${dur(max)}`, `Gap of ${dur(max)} between two slots (E1.20 Table 3-1: max ${dur(RDM_INTERSLOT_MAX_S)})`);
  }
}

// The response's BREAK and MAB from the scope record, when there is one at its BREAK.
function breakCheck(c: Ctx, r: Packet) {
  const b = c.breaks?.find((x) => Math.abs(x.t - r.t) <= BREAK_MATCH_S);
  if (!b) return;
  const bad: string[] = [];
  if (b.breakS < RDM_BREAK_MIN_S || b.breakS > RDM_BREAK_MAX_S) bad.push(`BREAK ${dur(b.breakS)} (E1.20 Table 3-1: ${dur(RDM_BREAK_MIN_S)}–${dur(RDM_BREAK_MAX_S)})`);
  if (b.mabS < RDM_MAB_MIN_S || b.mabS > RDM_MAB_MAX_S) bad.push(`MAB ${dur(b.mabS)} (E1.20 Table 3-1: ${dur(RDM_MAB_MIN_S)}–${dur(RDM_MAB_MAX_S)})`);
  if (!bad.length) return;
  c.s.breakBad++;
  addMark(c.marks, r, bad.map((x) => x.split(' (')[0]).join(' · '), `Response ${bad.join(', ')}`);
}

// Turnaround of an answer against Table 3-4, counted for its responder (uid null: a collision,
// which belongs to no one responder).
function judge(c: Ctx, req: Packet, end: number, answer: Packet, uid: string | null): { turnaroundS: number; verdict: RdmVerdict } {
  const turnaroundS = Math.max(0, answer.t - end);
  const verdict: RdmVerdict = turnaroundS < RDM_TURNAROUND_MIN_S ? 'early' : turnaroundS > RDM_TURNAROUND_MAX_S ? 'late' : 'ok';
  c.s.responses++; c.turns.push({ latencyS: turnaroundS });
  if (verdict === 'early') c.s.early++;
  if (verdict === 'late') c.s.late++;
  if (uid) {
    const r = responder(c, uid);
    r.responses++;
    if (verdict === 'early') r.early++;
    if (verdict === 'late') r.late++;
    if (r.worstTurnaroundS === null || turnaroundS > r.worstTurnaroundS) r.worstTurnaroundS = turnaroundS;
    if (!c.s.worst || turnaroundS > c.s.worst.s) c.s.worst = { uid, s: turnaroundS };
  }
  if (verdict === 'ok') addMark(c.marks, req, `turnaround ${dur(turnaroundS)}`, `Response ${dur(turnaroundS)} after the request`);
  else {
    const limit = verdict === 'early' ? `min ${dur(RDM_TURNAROUND_MIN_S)}` : `max ${dur(RDM_TURNAROUND_MAX_S)}`;
    const past = turnaroundS > RDM_TIMEOUT_S ? `, past the controller's ${dur(RDM_TIMEOUT_S)} timeout` : '';
    addMark(c.marks, req, `${verdict} ${dur(turnaroundS)}`, `Response ${dur(turnaroundS)} after the request (E1.20 Table 3-4: ${limit})${past}`);
  }
  interslot(c, answer);
  return { turnaroundS, verdict };
}

// No answer: pending if the capture ended (with no next packet) inside the 2.8 ms timeout.
function unanswered(c: Ctx, req: Packet, end: number, next: Packet | undefined, due: boolean, uid: string): RdmVerdict {
  if (!next && c.lastT - end < RDM_TIMEOUT_S) {
    c.s.pending++;
    addMark(c.marks, req, 'pending', 'the capture ended before the response was due');
    return 'pending';
  }
  if (!due) return 'none';
  c.s.missing++; responder(c, uid).missing++;
  addMark(c.marks, req, 'no response', `No response from ${uid} before ${next ? "the controller's next packet" : `the controller's ${dur(RDM_TIMEOUT_S)} timeout`}`);
  return 'missing';
}

// The controller's next packet against Table 3-2: how long it has to wait after this exchange.
function spacing(c: Ctx, next: Packet | undefined, from: number, min: number, after: string) {
  if (!next) return;
  const gap = next.t - from;
  if (gap >= min) return;
  c.s.spacing++;
  addMark(c.marks, next, `sent ${dur(Math.max(0, gap))} after ${after}`, `Sent ${dur(Math.max(0, gap))} after ${after} (E1.20 Table 3-2: min ${dur(min)})`);
}

// DISC_UNIQUE_BRANCH: answered (without a BREAK) by every responder in the range, so one good
// answer, a collision, or silence; none of these is missing.
function discovery(c: Ctx, req: Packet, end: number, answers: Packet[], next: Packet | undefined): RdmRequest {
  const a = answers.find((p) => p.line === req.line && p.kind !== 'data');
  spacing(c, next, end, RDM_DUB_GAP_S, 'DISC_UNIQUE_BRANCH');
  const base = { t: req.t, pid: 0x0001 };
  if (!a) return { ...base, uid: 'FFFF:FFFFFFFF', turnaroundS: null, verdict: unanswered(c, req, end, next, false, '') };
  const uid = a.name === DUB_ANSWER && a.check === 'ok' ? dubUid(a.bytes) : null;
  const j = judge(c, req, end, a, uid);
  if (uid) return { ...base, uid, ...j };
  c.s.collisions++;
  addMark(c.marks, req, 'collision', 'Several responders answered at once (or the answer is garbled): the controller splits the range');
  return { ...base, uid: 'collision', turnaroundS: j.turnaroundS, verdict: 'collision' };
}

function request(c: Ctx, i: number, h: RdmHead): RdmRequest {
  const req = c.packets[i], end = endOf(c, req), { answers, next } = windowAfter(c, i);
  c.s.requests++;
  if (isDub(req.bytes)) return discovery(c, req, end, answers, next);
  const base = { t: req.t, uid: h.dest, pid: h.pid };
  if (h.broadcast) {
    spacing(c, next, end, RDM_GAP_S, 'a broadcast request');
    return { ...base, turnaroundS: null, verdict: unanswered(c, req, end, next, false, h.dest) };
  }
  // The response repeats the request's TN and comes from the UID it was sent to (clause 6.2).
  const a = answers.find((p) => { const r = head(p); return p.check === 'ok' && !!r && RESPONSE_CC.has(r.cc) && r.src === h.dest && r.tn === h.tn; });
  if (!a) {
    const verdict = unanswered(c, req, end, next, true, h.dest);
    if (verdict === 'missing') spacing(c, next, end, RDM_LOST_GAP_S, 'a request with no response');
    return { ...base, turnaroundS: null, verdict };
  }
  c.withBreak++;
  breakCheck(c, a);
  spacing(c, next, endOf(c, a), RDM_GAP_S, 'the response');
  return { ...base, ...judge(c, req, end, a, h.dest) };
}

const emptySummary = (): RdmSummary => ({
  requests: 0, responses: 0, missing: 0, late: 0, early: 0, pending: 0, collisions: 0, spacing: 0, gaps: 0, breakBad: 0,
  interslotMaxS: null, turnaround: null, worst: null,
});

// breaks: the BREAK/MAB lengths from a scope record (phy.ts dmxBreaks), or undefined when the bytes
// came without one (device decoder CSV, a saved capture).
export function rdmTiming(packets: Packet[], bytes: SerialByte[], breaks?: RdmBreak[]): RdmTiming {
  const none = { packets, requests: [], responders: [] };
  const isReq = (p: Packet) => { const h = head(p); return p.check === 'ok' && !!h && REQUEST_CC.has(h.cc); };
  if (!packets.some(isReq)) return none;
  if (bytes.some((b) => b.line === PASTE_LINE)) return { ...none, note: NOTE.pasted };
  const byteS = byteTime(DMX_LINE.baud, DMX_LINE.frame);
  const c: Ctx = {
    packets, times: dmxByteTimes(packets, bytes), byteS, breaks, marks: new Map(), s: emptySummary(), turns: [], who: new Map(), withBreak: 0,
    lastT: bytes.reduce((m, b) => Math.max(m, b.t + byteS), -Infinity),
  };
  const requests = packets.flatMap((p, i) => (isReq(p) ? [request(c, i, head(p)!)] : []));
  const summary = { ...c.s, turnaround: latencyStats(c.turns) };
  const note = breaks === undefined && c.withBreak > 0 ? NOTE.breaks : undefined;
  return { packets: withMarks(packets, c.marks), requests, responders: [...c.who.values()], summary, ...(note ? { note } : {}) };
}

const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;

// The summary line: 'n responses, m missing, k late, worst x ms (UID …)', then what else went wrong
// and why BREAK/MAB were not measured; or why nothing could be measured at all.
export function rdmTimingLine(t: RdmTiming): string {
  const s = t.summary;
  if (!s) return t.note ?? '';
  const head = [plural(s.responses, 'response'), `${s.missing} missing`, `${s.late} late`];
  if (s.early) head.push(`${s.early} early`);
  if (s.worst) head.push(`worst ${dur(s.worst.s)} (UID ${s.worst.uid})`);
  const parts = [head.join(', ')];
  if (s.collisions) parts.push(plural(s.collisions, 'discovery collision'));
  if (s.pending) parts.push(`${s.pending} pending`);
  if (s.gaps) parts.push(`${s.gaps} with a slot gap over ${dur(RDM_INTERSLOT_MAX_S)}`);
  if (s.breakBad) parts.push(`${s.breakBad} with BREAK/MAB out of range`);
  if (s.spacing) parts.push(`controller too soon ${s.spacing}×`);
  if (t.note) parts.push(t.note);
  return parts.join(' · ');
}

// Red: a response missing, early or late, a slot gap or BREAK/MAB out of range, or a controller
// that did not wait. A discovery collision is how discovery works, not a fault.
export const rdmTimingBad = (t: RdmTiming) =>
  !!t.summary && (t.summary.missing + t.summary.late + t.summary.early + t.summary.gaps + t.summary.breakBad + t.summary.spacing > 0);
