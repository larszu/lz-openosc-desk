// Pro-Bel / Snell SW-P-08 General Remote Control Protocol: router panels and controllers setting
// and reporting crosspoints (issue #117). Sources:
//   [88] Snell Advanced Media, "Router Control Protocols SW-P-88", Issue 4b, 5 July 2016, the
//        publicly published SW-P-08 main commands (sections 7 and 8, examples in Appendix 1).
//   [08] Snell, "SW-P-08 General Remote Control Protocol Part I", Issue 32, 24 March 2014, for the
//        extended commands only (sections 3.3 to 3.5), which [88] leaves out.
// The documents number commands in decimal ([88] section 8: "All command and byte numbers are
// decimal unless otherwise specified"); comments here give both, e.g. cmd 21 (0x15).
import type { SerialByte } from '../decode/bytes';
import { byteTime, hexOf, hx, telegrams, toPackets, type Draft } from './frame';
import type { Packet, PacketKind } from './types';

// [88] 7.1.1: RS-232 typically 9k6, RS-422 typically 38k4; 7.1.2: 8 data bits, no parity, one stop
// bit ("Parity may be used if the Pro-Bel controller supports it").
export const PROBEL_LINE = { baud: 38400, frame: '8N1' } as const;

// [88] 7.2.1 and 7.2.2.
const DLE = 0x10, STX = 0x02, ETX = 0x03, ACK = 0x06, NAK = 0x15;

// Errors found in a packet: bad with the reasons, else ok.
const verdict = (errs: string[]) => (errs.length ? { check: 'bad' as const, err: errs.join('; ') } : { check: 'ok' as const });
const cmdText = (c: number) => `cmd ${c} (0x${hx(c)})`;

// [88] Appendix 1: "Router sources and destinations are always indexed from 0"; panels count from 1.
const ZERO_BASED = 'numbers 0-based as on the wire (+1 = panel numbering)';

// --- Data link layer, [88] 7.2.1: DLE STX, DATA, BTC, CHK, DLE ETX. A DLE in DATA, BTC or CHK is
// sent as DLE DLE; on input the doubling is removed before checksum and byte count are checked.

type Wrapped = { from: number; to: number; payload: number[]; errs: string[]; embedded: number };
type Piece = { kind: 'frame'; f: Wrapped } | { kind: 'ack' | 'nak' | 'junk'; from: number; to: number };

// One frame from its DLE STX at s: the de-stuffed bytes up to DLE ETX. [88] 7.2.2 permits an ACK or
// NAK embedded in a transmitted message; it is taken out of the data and counted. A DLE STX inside
// a frame is the next frame: this one lost its DLE ETX.
function frameAt(v: number[], s: number): Wrapped {
  const f: Wrapped = { from: s, to: v.length, payload: [], errs: [], embedded: 0 };
  for (let k = s + 2; k < v.length;) {
    if (v[k] !== DLE) { f.payload.push(v[k]); k++; continue; }
    const next = v[k + 1];
    if (next === DLE) { f.payload.push(DLE); k += 2; continue; }
    if (next === ETX) { f.to = k + 2; return f; }
    if (next === ACK || next === NAK) { f.embedded++; k += 2; continue; }
    if (next === STX) { f.to = k; f.errs.push('no DLE ETX before the next DLE STX'); return f; }
    // A single DLE followed by anything else (or nothing) is not legal framing: the sender should
    // have doubled it. Kept as data so the checksum says what the receiver would compute.
    f.errs.push(`lone DLE at byte ${k - s + 1}`);
    f.payload.push(DLE);
    k++;
  }
  f.errs.push('no DLE ETX');
  return f;
}

// A telegram cut into frames, DLE ACK / DLE NAK replies and bytes outside any frame.
function pieces(v: number[]): Piece[] {
  const out: Piece[] = [];
  let junk = -1;
  const flush = (k: number) => { if (junk >= 0) out.push({ kind: 'junk', from: junk, to: k }); junk = -1; };
  for (let k = 0; k < v.length;) {
    const next = v[k] === DLE ? v[k + 1] : -1;
    if (next === STX) { flush(k); const f = frameAt(v, k); out.push({ kind: 'frame', f }); k = f.to; continue; }
    if (next === ACK || next === NAK) { flush(k); out.push({ kind: next === ACK ? 'ack' : 'nak', from: k, to: k + 2 }); k += 2; continue; }
    if (junk < 0) junk = k;
    k++;
  }
  flush(v.length);
  return out;
}

// --- Message layer: what one checked DATA field says. The decoders below and probelstate.ts read
// the same Crosspoint values from here, so table and packet list cannot disagree.

export type Crosspoint = { matrix: number; level: number; dest: number; src: number | null; badSource?: boolean };
export type ProbelMsg = {
  cmd: number; name: string; kind: PacketKind; extended: boolean;
  // Interrogate and connect commands and tally / connected replies: one crosspoint (src null for
  // an interrogate). Tally dumps: every crosspoint of the dump. Dump requests: src and dest unset.
  points: Crosspoint[];
  // A dump request: the matrix and level it asks for.
  dump?: { matrix: number; level: number };
  errs: string[];
};

// [88] 8.1.1 byte 1: matrix in bits 4-7, level in bits 0-3 (normal commands only).
const ml = (b: number) => ({ matrix: b >> 4, level: b & 0x0F });

// [88] 8.1.1 byte 2, the multiplier: bit 7 = 0, bits 4-6 dest DIV 128, bit 3 TDM / digital video
// source "bad" status (0 = good), bits 0-2 source DIV 128. Byte 3 dest MOD 128, byte 4 source MOD 128.
function normalPoint(p: number[], errs: string[], withSrc: boolean): Crosspoint {
  const [b1, mult, d, s] = p;
  if (mult & 0x80) errs.push('multiplier bit 7 set (must be 0)');
  if (d > 0x7F) errs.push(`destination MOD 128 byte 0x${hx(d)} over 0x7F`);
  if (withSrc && s > 0x7F) errs.push(`source MOD 128 byte 0x${hx(s)} over 0x7F`);
  return {
    ...ml(b1), dest: ((mult >> 4) & 7) * 128 + (d & 0x7F),
    src: withSrc ? (mult & 7) * 128 + (s & 0x7F) : null, ...(withSrc && mult & 0x08 ? { badSource: true } : {}),
  };
}

// [08] 3.4.2 / 3.5.1: matrix, level, dest DIV 256, dest MOD 256, source DIV 256, source MOD 256.
const extPoint = (p: number[], withSrc: boolean): Crosspoint => ({
  matrix: p[0], level: p[1], dest: p[2] * 256 + p[3], src: withSrc ? p[4] * 256 + p[5] : null,
});

// [88] 8.2.3 cmd 22: matrix/level, count, first dest, then one source byte per tally. [88] 8.2.4
// cmd 23 and [08] 3.5.7 cmd 151: the same with dest and sources as DIV 256 / MOD 256 pairs.
// Consecutive destinations: tally k is dest first + k.
function dumpPoints(matrix: number, level: number, count: number, rest: number[], word: boolean, errs: string[]): Crosspoint[] {
  const w = word ? 2 : 1, want = w + count * w;
  if (rest.length !== want) errs.push(`${count} tallies need ${want} bytes after the count, got ${rest.length}`);
  if (word && count > 64) errs.push(`${count} tallies, the protocol allows 64`);
  const first = word ? rest[0] * 256 + rest[1] : rest[0];
  const n = Math.max(0, Math.min(count, Math.floor((rest.length - w) / w)));
  return Array.from({ length: n }, (_, k) => ({
    matrix, level, dest: first + k, src: word ? rest[2 + 2 * k] * 256 + rest[3 + 2 * k] : rest[1 + k],
  }));
}

type Spec = { name: string; kind: PacketKind; len: number | [number, number] | 'dump'; read(p: number[], errs: string[]): Pick<ProbelMsg, 'points' | 'dump'> };
const one = (pt: Crosspoint) => ({ points: [pt] });

// Commands this decoder reads. [88] section 9 lists 01/02/21 received and 03/04/22/23 transmitted
// on every controller family; [08] 3.4 / 3.5 add the extended forms. [08] defines no extended
// tally dump (byte): the reply to 149 (0x95) is always 151 (0x97), so there is no 150 (0x96).
const SPECS: Record<number, Spec> = {
  // [88] 8.1.1, cmd 01 (0x01): matrix/level, multiplier, dest MOD 128. Answered by 03 or 131.
  0x01: { name: 'Crosspoint Interrogate', kind: 'command', len: 3, read: (p, e) => one(normalPoint(p, e, false)) },
  // [88] 8.1.2, cmd 02 (0x02): matrix/level, multiplier, dest MOD 128, source MOD 128. Answered by 04.
  0x02: { name: 'Crosspoint Connect', kind: 'command', len: 4, read: (p, e) => one(normalPoint(p, e, true)) },
  // [88] 8.2.1, cmd 03 (0x03): the answer to an interrogate, laid out as a connect.
  0x03: { name: 'Crosspoint Tally', kind: 'reply', len: 4, read: (p, e) => one(normalPoint(p, e, true)) },
  // [88] 8.2.2, cmd 04 (0x04): sent on all ports once the route is made, "effectively broadcast".
  0x04: { name: 'Crosspoint Connected', kind: 'reply', len: 4, read: (p, e) => one(normalPoint(p, e, true)) },
  // [88] 8.1.3, cmd 21 (0x15): matrix/level. Answered by 22 or 23 "dependent on matrix size".
  0x15: { name: 'Crosspoint Tally Dump Request', kind: 'command', len: 1, read: (p) => ({ points: [], dump: ml(p[0]) }) },
  // [88] 8.2.3, cmd 22 (0x16): sources up to 191, one byte each.
  0x16: { name: 'Crosspoint Tally Dump (byte)', kind: 'reply', len: 'dump', read: (p, e) => ({ points: dumpPoints(ml(p[0]).matrix, ml(p[0]).level, p[1], p.slice(2), false, e) }) },
  // [88] 8.2.4, cmd 23 (0x17): up to 64 tallies of 16-bit dest / sources.
  0x17: { name: 'Crosspoint Tally Dump (word)', kind: 'reply', len: 'dump', read: (p, e) => ({ points: dumpPoints(ml(p[0]).matrix, ml(p[0]).level, p[1], p.slice(2), true, e) }) },
  // [08] 3.4.1, cmd 129 (0x81): matrix, level, dest DIV 256, dest MOD 256. Answered by 131.
  0x81: { name: 'Extended Crosspoint Interrogate', kind: 'command', len: 4, read: (p) => one(extPoint(p, false)) },
  // [08] 3.4.2, cmd 130 (0x82): matrix, level, dest DIV/MOD 256, source DIV/MOD 256. Answered by 132.
  0x82: { name: 'Extended Crosspoint Connect', kind: 'command', len: 6, read: (p) => one(extPoint(p, true)) },
  // [08] 3.5.1 / 3.5.2, cmd 131 (0x83) and 132 (0x84): as 130 plus byte 7 "Status (For future use)".
  // A sender that leaves the reserved byte out is still read: 6 or 7 bytes.
  0x83: { name: 'Extended Crosspoint Tally', kind: 'reply', len: [6, 7], read: (p) => one(extPoint(p, true)) },
  0x84: { name: 'Extended Crosspoint Connected', kind: 'reply', len: [6, 7], read: (p) => one(extPoint(p, true)) },
  // [08] 3.4.7, cmd 149 (0x95): matrix, level. Answered by 151.
  0x95: { name: 'Extended Crosspoint Tally Dump Request', kind: 'command', len: 2, read: (p) => ({ points: [], dump: { matrix: p[0], level: p[1] } }) },
  // [08] 3.5.7, cmd 151 (0x97): matrix, level, count, then as cmd 23.
  0x97: { name: 'Extended Crosspoint Tally Dump (word)', kind: 'reply', len: 'dump', read: (p, e) => ({ points: dumpPoints(p[0], p[1], p[2], p.slice(3), true, e) }) },
};

// The message bytes a dump has before its first source: matrix/level (or matrix, level), the
// count and the first dest, one byte (cmd 22) or two (cmd 23, 151).
const DUMP_HEAD: Record<number, number> = { 0x16: 3, 0x17: 4, 0x97: 5 };

// The message in a checked DATA field (command byte + parameters). null: a command this decoder
// does not read (SW-P-08 has many more: names, protects, salvos ...).
export function probelMessage(data: number[]): ProbelMsg | null {
  const cmd = data[0], spec = SPECS[cmd], p = data.slice(1);
  if (!spec) return null;
  const errs: string[] = [];
  const [lo, hi] = spec.len === 'dump' ? [DUMP_HEAD[cmd], Infinity] : typeof spec.len === 'number' ? [spec.len, spec.len] : spec.len;
  if (p.length < lo || p.length > hi) {
    const want = spec.len === 'dump' ? `at least ${lo}` : lo === hi ? `${lo}` : `${lo} or ${hi}`;
    return { cmd, name: spec.name, kind: spec.kind, extended: cmd >= 0x80, points: [], errs: [`${p.length} message bytes, ${cmdText(cmd)} has ${want}`] };
  }
  return { cmd, name: spec.name, kind: spec.kind, extended: cmd >= 0x80, ...spec.read(p, errs), errs };
}

// The DATA field of a frame's de-stuffed payload, with the BTC and CHK checks. [88] 7.2.1: BTC =
// number of DATA bytes, CHK = 8-bit 2's complement of DATA + BTC (Appendix 1: 01 11 00 01, BTC 04,
// CHK E9). null data: too short to hold command, BTC and CHK.
function probelData(payload: number[]): { data: number[] | null; errs: string[] } {
  if (payload.length < 3) return { data: null, errs: [`${payload.length} bytes between DLE STX and DLE ETX, need command, BTC and CHK`] };
  const data = payload.slice(0, -2), btc = payload.at(-2)!, chk = payload.at(-1)!;
  const want = -(data.reduce((a, b) => a + b, 0) + btc) & 0xFF;
  const errs: string[] = [];
  if (btc !== data.length) errs.push(`byte count ${btc}, expected ${data.length}`);
  if (chk !== want) errs.push(`checksum 0x${hx(chk)}, expected 0x${hx(want)}`);
  return { data, errs };
}

const where = (pt: Crosspoint) => `matrix ${pt.matrix} · level ${pt.level}`;
const route = (pt: Crosspoint) => `dest ${pt.dest}${pt.src === null ? '' : ` · src ${pt.src}`}${pt.badSource ? ' (source bad)' : ''}`;

// One message as the packet list shows it: a short detail and the full tooltip.
function describe(m: ProbelMsg): { detail: string; info: string } {
  const head = cmdText(m.cmd);
  if (m.dump) {
    const d = `matrix ${m.dump.matrix} · level ${m.dump.level}`;
    return { detail: d, info: `${head} · ${d}` };
  }
  if (m.cmd === 0x16 || m.cmd === 0x17 || m.cmd === 0x97) {
    const ps = m.points;
    if (!ps.length) return { detail: 'no tallies', info: `${head} · no tallies` };
    const d = `${where(ps[0])} · ${ps.length} tall${ps.length === 1 ? 'y' : 'ies'} · dest ${ps[0].dest}-${ps.at(-1)!.dest}`;
    return { detail: d, info: `${head} · ${d}: ${ps.map((pt) => `${pt.dest}=${pt.src}`).join(', ')}; ${ZERO_BASED}` };
  }
  const pt = m.points[0];
  if (!pt) return { detail: '', info: head };
  const d = `${where(pt)} · ${route(pt)}`;
  // [88] 8.1.1 note: with all three dest multiplier bits set, dests 896-1023 are monitoring rows
  // (HD series routers only).
  const mon = !m.extended && pt.dest >= 896 ? '; dest 896-1023 is an output monitor row on HD series routers' : '';
  return { detail: d, info: `${head} · ${d}${mon}; ${ZERO_BASED}` };
}

function frameDraft(f: Wrapped): Draft {
  const base = { from: f.from, to: f.to };
  const { data, errs } = probelData(f.payload);
  const all = [...f.errs, ...errs];
  // Embedded ACK/NAKs are legal ([88] 7.2.2): no error, a note in the tooltip.
  const note = f.embedded ? `; ${f.embedded} embedded ACK/NAK` : '';
  if (!data) return { ...base, kind: 'unknown', name: 'Unknown', detail: hexOf(f.payload), check: 'bad', err: all.join('; ') };
  const m = probelMessage(data);
  if (!m) {
    // A well-framed message this decoder does not read: framing and checksum still checked.
    return { ...base, kind: 'data', name: `Message ${data[0]} (0x${hx(data[0])})`, detail: hexOf(data.slice(1)), info: `${cmdText(data[0])}: not decoded${note}`, ...verdict(all) };
  }
  const { detail, info } = describe(m);
  return { ...base, kind: m.kind, name: m.name, detail, info: info + note, ...verdict([...all, ...m.errs]) };
}

function draftsOf(tel: SerialByte[]): Draft[] {
  return pieces(tel.map((b) => b.value)).map((pc): Draft => {
    if (pc.kind === 'frame') return frameDraft(pc.f);
    // [88] 7.2.2: DLE ACK = message packaging correct (not that its content is valid), DLE NAK =
    // packaging error. Nothing to check: check 'none', and identify.ts does not count them as
    // evidence (an idle panel answering ACKs proves nothing about the framing).
    if (pc.kind === 'ack') return { from: pc.from, to: pc.to, kind: 'ack', name: 'ACK', detail: 'packaging correct', check: 'none' };
    if (pc.kind === 'nak') return { from: pc.from, to: pc.to, kind: 'nak', name: 'NAK', detail: 'packaging error (format, byte count or checksum)', check: 'none' };
    return { from: pc.from, to: pc.to, kind: 'unknown', name: 'Unknown', detail: '', check: 'bad', err: 'no DLE STX' };
  });
}

export function parseProbel(bytes: SerialByte[], baud: number = PROBEL_LINE.baud): Packet[] {
  return telegrams(bytes, byteTime(baud, PROBEL_LINE.frame)).flatMap((tel) => toPackets('probel', tel, draftsOf(tel)));
}

// The wire bytes of one message: DATA, BTC and CHK with every DLE doubled, inside DLE STX / DLE ETX.
// For the examples and checks, so a fixture's checksum is computed, never typed.
export function probelFrame(data: number[]): number[] {
  const btc = data.length, chk = -(data.reduce((a, b) => a + b, 0) + btc) & 0xFF;
  return [DLE, STX, ...[...data, btc, chk].flatMap((b) => (b === DLE ? [DLE, DLE] : [b])), DLE, ETX];
}

// The DATA of a frame packet (de-stuffed, BTC and CHK dropped), for the state table. null: not a
// single well-formed frame.
export function probelPacketData(p: Packet): number[] | null {
  const pc = pieces(p.bytes);
  if (pc.length !== 1 || pc[0].kind !== 'frame') return null;
  return probelData(pc[0].f.payload).data;
}
