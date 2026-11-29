// DMX512 (ANSI E1.11, 250 kbaud 8N2). A packet is a BREAK, the START code and up to 512 slots; the
// BREAK arrives as a SerialByte with err 'break'. RDM (E1.20) shares the line with START code 0xCC.
import type { SerialByte } from '../decode/bytes';
import { byLine, hexOf, hx, toPackets, type Draft } from './frame';
import { pidName, rdmParam, uidOf } from './rdmparam';
import type { Packet } from './types';

export const DMX_LINE = { baud: 250000, frame: '8N2' } as const;

const SLOTS = 512;

// E1.11 table of START codes (clause 8.5 and Annex) as far as the app names them.
const START: Record<number, string> = {
  0x00: 'Dimmer (NULL)', 0xCC: 'RDM', 0x17: 'Text', 0xCF: 'System Information', 0x91: 'Manufacturer', 0x55: 'Test',
};

// A START code from the table above. Identify needs it: any bytes after a BREAK parse as some DMX
// packet, and an unchecked one with an unnamed START code is no evidence that the line is DMX.
export const dmxKnownStart = (sc: number | undefined) => sc !== undefined && sc in START;

// E1.20 clause 6.2: START, sub-START 0x01, message length (START through parameter data), UIDs,
// ..., response type at 16 (in a response), command class at 20, PID at 21, PDL at 23, parameter
// data from 24; then a 16-bit sum of all bytes before it, MSB first.
const RDM_CC: Record<number, string> = {
  0x10: 'Discovery', 0x11: 'Discovery response', 0x20: 'GET', 0x21: 'GET response', 0x30: 'SET', 0x31: 'SET response',
};
// E1.20 Table A-1: byte 16 of a response says how the responder answered.
const RDM_RESPONSE: Record<number, string> = { 0x00: 'ACK', 0x01: 'ACK_TIMER', 0x02: 'NACK_REASON', 0x03: 'ACK_OVERFLOW' };
// The bytes an RDM message takes: its length byte plus the checksum. null while unknown or not
// RDM, so a NULL or other packet still runs up to the next BREAK.
const rdmSize = ([a, b, n]: SerialByte[]) => (a?.value === 0xCC && b?.value === 0x01 && n && n.value >= 24 ? n.value + 2 : null);

// A response's parameter data (rdmparam.ts) behind the header. A PDL that does not fit the PID
// leaves the frame itself valid (its checksum decides), so the complaint goes to the tooltip, not
// to err.
function withParam(head: string, v: number[]): { detail: string; info: { info?: string } } {
  const param = rdmParam(v);
  if (!param) return { detail: head, info: {} };
  const detail = `${head} · ${param.text}`;
  return { detail, info: param.err ? { info: `${detail}; ${param.err}` } : {} };
}

function rdm(v: number[]): { detail: string; check: Packet['check']; err?: string; info?: string } {
  const len = v[2];
  if (v[1] !== 0x01 || len === undefined || len < 24) return { detail: hexOf(v.slice(1, 8)), check: 'bad', err: 'not an RDM message (sub-START or length)' };
  if (v.length < len + 2) return { detail: '', check: 'bad', err: `incomplete: ${v.length} of ${len + 2} bytes` };
  const uid = (p: number) => uidOf(v.slice(p, p + 6)), cc = v[20], pid = (v[21] << 8) | v[22];
  const resp = (cc & 0x0F) === 0x01 ? ` · ${RDM_RESPONSE[v[16]] ?? `response type 0x${hx(v[16])}`}` : '';
  // DISC_UNIQUE_BRANCH carries the searched range: lower and upper bound UID (clause 7.5).
  const range = cc === 0x10 && pid === 0x0001 && v[23] === 12 && len >= 36 ? ` · range ${uid(24)} – ${uid(30)}` : '';
  const { detail, info } = withParam(`${RDM_CC[cc] ?? `class 0x${hx(cc)}`}${resp} · PID ${pidName(pid)}${range} · ${uid(9)} → ${uid(3)}`, v);
  const sum = v.slice(0, len).reduce((a, b) => a + b, 0) & 0xFFFF, got = (v[len] << 8) | v[len + 1];
  return sum === got ? { detail, check: 'ok', ...info } : { detail, check: 'bad', err: `checksum 0x${hx(got, 4)}, expected 0x${hx(sum, 4)}`, ...info };
}

// E1.20 clause 7.5 / Table 7-1: the answer to DISC_UNIQUE_BRANCH. The line is half-duplex and the
// responder answers right after the request without a BREAK, so it reaches us as bytes behind the
// RDM message. Up to seven 0xFE preamble bytes, the separator 0xAA, the UID as 12 encoded bytes
// (each byte b sent as b|0xAA then b|0x55, so b = e1 & e2), then the checksum the same way (MSB
// pair, LSB pair); the checksum is the 16-bit sum of the 12 encoded UID bytes. Every responder in
// the range answers at once: overlapping answers (a collision) arrive garbled or with framing
// errors, which is how the controller knows to split the range, so a bad one is shown, not dropped.
const DUB_PREAMBLE = 7;
const pairOk = (e1: number, e2: number) => (e1 | 0xAA) === e1 && (e2 | 0x55) === e2;

function dubWhy(v: number[]): { why: string } | { uid: number[]; pre: number } {
  let pre = 0;
  while (v[pre] === 0xFE) pre++;
  if (pre > DUB_PREAMBLE) return { why: `${pre} preamble bytes, at most ${DUB_PREAMBLE}` };
  if (v[pre] !== 0xAA) return { why: `no 0xAA separator after ${pre} preamble bytes` };
  const e = v.slice(pre + 1);
  if (e.length !== 16) return { why: `${e.length} bytes after 0xAA, expected 16` };
  for (let k = 0; k < 16; k += 2) if (!pairOk(e[k], e[k + 1])) return { why: `bad encoding at byte ${pre + 2 + k}` };
  const uid = Array.from({ length: 6 }, (_, k) => e[2 * k] & e[2 * k + 1]);
  const sum = e.slice(0, 12).reduce((a, b) => a + b, 0) & 0xFFFF, got = ((e[12] & e[13]) << 8) | (e[14] & e[15]);
  return sum === got ? { uid, pre } : { why: `checksum 0x${hx(got, 4)}, expected 0x${hx(sum, 4)}` };
}

// The UID a good discovery answer carries, or null (rdmtiming.ts files the answer under it).
export function dubUid(v: number[]): string | null {
  const d = dubWhy(v);
  return 'why' in d ? null : uidOf(d.uid);
}

// The packet name of a DISC_UNIQUE_BRANCH answer, good or a collision.
export const DUB_ANSWER = 'Discovery response';

// Bytes on the line after an RDM message and before the next BREAK. framed: one of them came with a
// framing error (toPackets names which); that alone marks a collision.
function tailDraft(v: number[], framed: boolean): Omit<Draft, 'from' | 'to'> {
  const name = DUB_ANSWER;
  if (v[0] !== 0xFE && v[0] !== 0xAA && !framed) return { kind: 'unknown', name: 'Unknown', detail: `${v.length} bytes`, check: 'bad', err: 'bytes after the RDM message, no BREAK' };
  const d = dubWhy(v);
  if ('why' in d) return { kind: 'reply', name, detail: 'collision', check: 'bad', err: d.why };
  if (framed) return { kind: 'reply', name, detail: 'collision', check: 'bad' };
  return { kind: 'reply', name, detail: `UID ${uidOf(d.uid)}`, check: 'ok', info: `${d.pre} preamble bytes` };
}

// E1.20 clause 7.5: only DISC_UNIQUE_BRANCH is answered without a BREAK. Any other request's
// response starts with its own BREAK, so bytes right behind it are not a discovery answer.
// v is the RDM message from the START code: command class at 20, PID at 21..22 (Table A-3).
export const isDub = (v: number[]) => v[20] === 0x10 && ((v[21] << 8) | v[22]) === 0x0001;

// Bytes behind a message other than DISC_UNIQUE_BRANCH: never decoded as a discovery answer.
// kind 'unknown' keeps them out of the universe (dmxSlots reads only NULL 'data' packets).
function strayTail(n: number, framed: boolean): Omit<Draft, 'from' | 'to'> {
  return { kind: 'unknown', name: 'Unexpected bytes after RDM', detail: `${n} bytes${framed ? ' · framing error' : ''}`, check: 'bad', err: 'bytes after a non-discovery RDM message, no BREAK (only DISC_UNIQUE_BRANCH is answered without one)' };
}

function describe(v: number[]): Pick<Draft, 'name' | 'detail' | 'check' | 'err' | 'info'> {
  const sc = v[0], slots = v.length - 1, name = START[sc] ?? `Alternate START code 0x${hx(sc)}`;
  if (sc === 0xCC) return { name, ...rdm(v) };
  if (sc === 0x55) {
    // E1.11 test packet: 512 slots of 0x55.
    const ok = slots === SLOTS && v.slice(1).every((b) => b === 0x55);
    return { name, detail: `${slots} slots`, check: ok ? 'ok' : 'bad', ...(ok ? {} : { err: 'test packet is 512 slots of 0x55' }) };
  }
  if (sc === 0x17) {
    // ASCII text packet: page, characters per line, then text. Shown as the printable characters.
    return { name, detail: `page ${v[1] ?? '-'} · "${String.fromCharCode(...v.slice(3).filter((b) => b >= 0x20 && b < 0x7F))}"`, check: 'none' };
  }
  if (sc === 0x91 && slots >= 2) return { name, detail: `manufacturer ID 0x${hx((v[1] << 8) | v[2], 4)} · ${slots - 2} slots`, check: 'none' };
  return { name, detail: `${slots} slots`, check: 'none' };
}

// One line: packets between BREAKs. A slot received with a framing error ends its packet (E1.11
// clause 9.1: the receiver discards the rest of it); bytes after it up to the next BREAK are dropped.
// An RDM message ends at its own length instead: what follows before the next BREAK is a responder's
// answer (tail), kept whole with its errors because a collision is what a controller looks for.
type Pending = { brk: SerialByte; body: SerialByte[]; stop?: string; tail?: SerialByte[] };

function draftOf({ brk, body, stop, tail }: Pending): { tel: SerialByte[]; drafts: Draft[] } {
  if (!body.length) return { tel: [brk], drafts: [{ from: 0, to: 1, kind: 'unknown', name: 'Break', detail: 'no START code', check: 'bad', err: stop ?? 'empty packet' }] };
  // The packet's time is its BREAK's (the refresh rate counts BREAKs); the BREAK's value is not data.
  // A tail keeps its first byte's time: it has no BREAK.
  const tel = [{ ...body[0], t: brk.t }, ...body.slice(1), ...(tail ?? [])], d = describe(body.map((b) => b.value));
  const errs = [stop, body.length > SLOTS + 1 && `${body.length - 1} slots, more than ${SLOTS}`, d.err].filter((e): e is string => !!e);
  const drafts: Draft[] = [{ from: 0, to: body.length, kind: 'data', ...d, ...(errs.length ? { check: 'bad', err: errs.join('; ') } : {}) }];
  if (tail?.length) {
    const framed = tail.some((b) => b.err === 'framing' || b.err === 'parity');
    const t = isDub(body.map((b) => b.value)) ? tailDraft(tail.map((b) => b.value), framed) : strayTail(tail.length, framed);
    drafts.push({ from: body.length, to: tel.length, ...t });
  }
  return { tel, drafts };
}

// One byte after a BREAK: into the tail once an RDM message is complete, else into the body until
// a framing error stops it.
function feed(cur: Pending, b: SerialByte) {
  if (cur.tail) { cur.tail.push(b); return; }
  if (cur.stop) return;
  if (b.err) { cur.stop = `${b.err} error at slot ${cur.body.length}: packet ends there`; return; }
  cur.body.push(b);
  if (cur.body.length === rdmSize(cur.body)) cur.tail = [];
}

function lineDrafts(line: SerialByte[]): { tel: SerialByte[]; drafts: Draft[] }[] {
  const out: { tel: SerialByte[]; drafts: Draft[] }[] = [], lead: SerialByte[] = [];
  let cur: Pending | null = null;
  for (const b of line) {
    if (b.err === 'break') { if (cur) out.push(draftOf(cur)); cur = { brk: b, body: [] }; continue; }
    if (cur) feed(cur, b); else lead.push(b);
  }
  if (cur) out.push(draftOf(cur));
  if (lead.length) out.unshift({ tel: lead, drafts: [{ from: 0, to: lead.length, kind: 'unknown', name: 'Unknown', detail: `${lead.length} bytes`, check: 'bad', err: 'no BREAK before these bytes' }] });
  return out;
}

export function parseDmx(bytes: SerialByte[]): Packet[] {
  return byLine(bytes)
    .flatMap(lineDrafts)
    .flatMap(({ tel, drafts }) => toPackets('dmx', tel, drafts))
    .sort((a, c) => a.t - c.t);
}

// The universe as the last good NULL-START packet set it. A bad one (cut short by a framing error,
// or over 512 slots) is left out, as a receiver drops it: its missing tail would otherwise show as
// changed slots. changed: slot numbers (1-based) whose value differs from the good NULL packet
// before, or that only one of the two has. rate: packets per second of any START code, from the
// BREAK times (null below two packets).
export type DmxUniverse = { slots: number[]; changed: Set<number>; count: number; rate: number | null };

export function dmxSlots(packets: Packet[]): DmxUniverse | null {
  const dmx = packets.filter((p) => p.proto === 'dmx' && p.kind === 'data');
  const nul = dmx.filter((p) => p.bytes[0] === 0x00 && p.check !== 'bad');
  const last = nul.at(-1);
  if (!last) return null;
  const slots = last.bytes.slice(1, SLOTS + 1), prev = nul.at(-2)?.bytes.slice(1, SLOTS + 1);
  const changed = new Set<number>();
  if (prev) for (let k = 0; k < Math.max(slots.length, prev.length); k++) if (slots[k] !== prev[k]) changed.add(k + 1);
  const span = dmx.length > 1 ? dmx.at(-1)!.t - dmx[0].t : 0;
  return { slots, changed, count: slots.length, rate: span > 0 ? (dmx.length - 1) / span : null };
}
