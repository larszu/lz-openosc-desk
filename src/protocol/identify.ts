// Which protocol is on this line? Every built-in decoder reads the same bytes; the one that
// explains most of them with checked (or, for checksum-less formats, well-formed) telegrams wins.
// Pure, no SCPI. A Pelco-P capture read as Pelco-D falls out of this too: Pelco-D finds no frame.
import type { SerialByte } from '../decode/bytes';
import { asciiPlausible } from './asciiline';
import { dmxKnownStart } from './dmx';
import { interpret, PROTOCOLS } from './index';
import type { Packet } from './types';

type Proto = (typeof PROTOCOLS)[number];

export type Candidate = {
  id: Proto['id']; label: string; score: number; packets: number; okBytes: number; reason: string; baudNote?: string;
};

// Below this there is too little traffic to tell formats apart: a single short telegram fits
// several of them by chance.
const MIN_BYTES = 16;
const MIN_SCORE = 0.5;
const MIN_PACKETS = 2;
// Bytes a decoder rejects count against it, half as much as a good byte counts for it: one torn
// telegram must not sink the right protocol, a stream of rejects must sink a wrong one.
const BAD_WEIGHT = 0.5;
// ASCII lines are the generic reading of any text protocol (Panasonic PTZ '#' commands, TSL text):
// its score is scaled down so the decoder that knows the protocol ranks first on the same bytes.
const ASCII_WEIGHT = 0.9;

// A bare acknowledgement with nothing to check (SW-P-08 DLE ACK / DLE NAK, 2 bytes) is neither
// evidence for its protocol nor against it: a panel answering ACKs on an otherwise idle line, or a
// stray 10 06 in other traffic, would else read as confident Probel. Its bytes count on neither
// side and leave that decoder's total, so a capture full of ACKs still scores on its frames alone.
const isNeutral = (p: Packet) => p.check === 'none' && (p.kind === 'ack' || p.kind === 'nak');

// check 'none' is a pass only for a packet the decoder recognised (TSL 3.1, DMX with a named START
// code); an 'unknown' packet with nothing to check is still bytes it could not place. A checksum
// telegram of only 0x00 bytes passes by arithmetic (Sony 9-pin: 00 00 00), not by evidence: a
// stuck-low or idle line would otherwise read as confident Sony 9-pin. An untimed LANC frame (pasted
// hex) is only eight bytes, which any protocol has: LANC counts by its timing alone.
const isGood = (p: Packet) =>
  p.check === 'ok' ? p.bytes.some((b) => b !== 0)
    : p.check === 'none' && p.kind !== 'unknown' && !isNeutral(p) && p.proto !== 'lanc' && (p.proto !== 'dmx' || dmxKnownStart(p.bytes[0]));

// Line errors from the UART: a few are noise, many say the baud or frame setting is off.
const lineErrors = (bytes: SerialByte[]) => bytes.filter((b) => b.err === 'parity' || b.err === 'framing').length;

// What check 'ok' tested: VISCA has only its FF terminator, TSL 5.0 its byte count, LANC its 8 bytes
// between sync gaps; the others a checksum. An ASCII line's check is its terminator too, though it
// reports check 'none' (there is no checksum to pass).
const OK_WORD: Partial<Record<Proto['id'], string>> = { visca: 'terminated', tsl5: 'length-checked', lanc: 'frame-synced', ascii: 'terminated' };

function goodWord(id: Proto['id'], good: Packet[]): string {
  if (good.every((p) => p.check === 'ok' || p.proto === 'ascii')) return OK_WORD[id] ?? 'checksum-OK';
  return good.every((p) => p.check === 'none') ? 'structurally valid' : 'valid';
}

function reasonOf(info: Proto, good: Packet[], okBytes: number, total: number, errs: number): string {
  const head = good.length
    ? `${okBytes} of ${total} bytes in ${good.length} ${goodWord(info.id, good)} ${info.label} telegram${good.length === 1 ? '' : 's'}`
    : `no valid ${info.label} telegram in ${total} bytes`;
  return errs ? `${head}; ${errs} parity/framing error${errs === 1 ? '' : 's'}: check the line's baud and frame setting` : head;
}

// The host UART decode ran at a rate other than the protocol's own: worth a re-decode. DMX is cut
// by BREAKs, its rate is not a setting the user picks here; ASCII ports run at whatever they are set to.
function baudNoteOf(info: Proto, baud?: number): string | undefined {
  if (baud === undefined || baud === info.defaultBaud || info.id === 'dmx' || info.id === 'ascii') return undefined;
  return `decoded at ${baud} baud; ${info.label} uses ${info.defaultBaud} ${info.frame} - re-decode at that rate`;
}

function score(info: Proto, bytes: SerialByte[], total: number, errs: number, baud?: number): Candidate {
  const packets = interpret(info.id, bytes, baud);
  // ASCII scores only on a stream that is text (asciiPlausible); on any other every line counts as bad.
  const gated = info.id === 'ascii' && !asciiPlausible(bytes, baud);
  const goodHere = (p: Packet) => !gated && isGood(p);
  const good = packets.filter(goodHere);
  const okBytes = good.reduce((n, p) => n + p.bytes.length, 0);
  const badBytes = packets.filter((p) => !goodHere(p) && !isNeutral(p)).reduce((n, p) => n + p.bytes.length, 0);
  const counted = total - packets.filter(isNeutral).reduce((n, p) => n + p.bytes.length, 0);
  const weight = info.id === 'ascii' ? ASCII_WEIGHT : 1;
  const s = counted > 0 ? weight * Math.max(0, (okBytes - BAD_WEIGHT * badBytes) / counted) : 0;
  const note = baudNoteOf(info, baud);
  return {
    id: info.id, label: info.label, score: Math.min(1, s), packets: good.length, okBytes,
    reason: reasonOf(info, good, okBytes, total, errs), ...(note ? { baudNote: note } : {}),
  };
}

// Every decoder, best first; ties go to the one with more good telegrams.
function rankProtocols(bytes: SerialByte[], baud?: number): Candidate[] {
  const total = bytes.filter((b) => b.err !== 'break').length;
  const errs = lineErrors(bytes);
  return PROTOCOLS.map((info) => score(info, bytes, total, errs, baud))
    .sort((a, b) => b.score - a.score || b.packets - a.packets);
}

// Never a confident wrong answer: too few bytes, a weak best score or a single telegram is
// 'not-enough', and the panel says so instead of naming a winner.
function identifyVerdict(bytes: SerialByte[], best?: Candidate): 'ok' | 'not-enough' {
  const total = bytes.filter((b) => b.err !== 'break').length;
  if (!best || total < MIN_BYTES || best.score < MIN_SCORE || best.packets < MIN_PACKETS) return 'not-enough';
  return 'ok';
}

export const NOT_ENOUGH_TEXT = 'Not enough traffic to tell';

export function identifyProtocol(bytes: SerialByte[], baud?: number): { candidates: Candidate[]; verdict: 'ok' | 'not-enough' } {
  const candidates = rankProtocols(bytes, baud);
  return { candidates, verdict: identifyVerdict(bytes, candidates[0]) };
}
