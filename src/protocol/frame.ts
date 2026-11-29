// Shared framing for the protocol decoders: telegrams from idle gaps, line errors, resync.
import type { SerialByte } from '../decode/bytes';
import type { Packet, PacketKind, ProtoId } from './types';

// Bits on the wire per character: start + 8 data + parity + stop(s).
const FRAME_BITS = { '8N1': 10, '8O1': 11, '8E1': 11, '8N2': 11 } as const;
export type LineFrame = keyof typeof FRAME_BITS;

export const byteTime = (baud: number, frame: LineFrame) => FRAME_BITS[frame] / baud;

export const hx = (n: number, w = 2) => n.toString(16).toUpperCase().padStart(w, '0');
export const hexOf = (v: number[]) => v.map((n) => hx(n)).join(' ');

// Idle time on a line that ends a telegram: three characters, at least 1 ms, so a fast line
// (DMX, 38k4) is not split by the jitter of the decoder's timestamps.
export const gapS = (byteS: number) => Math.max(3 * byteS, 1e-3);

// The bytes of each line, in time order. A stable sort keeps the order of equal times (pasted hex,
// all at t = 0).
export function byLine(bytes: SerialByte[]): SerialByte[][] {
  const lines = new Map<string, SerialByte[]>();
  for (const b of bytes) {
    const l = lines.get(b.line);
    if (l) l.push(b); else lines.set(b.line, [b]);
  }
  return [...lines.values()].map((l) => l.sort((a, c) => a.t - c.t));
}

// One line cut where it was idle longer than gapS or held a BREAK. SerialByte.t is a character's
// start, so the idle time is the start-to-start step minus one character.
function cutGaps(line: SerialByte[], byteS: number): SerialByte[][] {
  const out: SerialByte[][] = [];
  let cur: SerialByte[] = [];
  line.forEach((b, i) => {
    const idle = i > 0 && b.t - line[i - 1].t - byteS > gapS(byteS);
    if ((b.err === 'break' || idle) && cur.length) { out.push(cur); cur = []; }
    if (b.err !== 'break') cur.push(b);
  });
  if (cur.length) out.push(cur);
  return out;
}

// Every line's telegrams, ordered by their first byte.
export const telegrams = (bytes: SerialByte[], byteS: number) =>
  byLine(bytes).flatMap((l) => cutGaps(l, byteS)).sort((a, c) => a[0].t - c[0].t);

// One packet a decoder found in a telegram: bytes [from, to) and what they mean.
export type Draft = {
  from: number; to: number; kind: PacketKind; name: string; detail: string;
  check: Packet['check']; err?: string; proto?: ProtoId; info?: string;
};

// Drafts to packets. A character the UART received with a framing or parity error makes its packet
// bad whatever the decoder thought of the value: the byte may be anything.
export function toPackets(proto: ProtoId, tel: SerialByte[], drafts: Draft[]): Packet[] {
  return drafts.map((d) => {
    const part = tel.slice(d.from, d.to);
    const i = part.findIndex((b) => b.err === 'framing' || b.err === 'parity');
    const lineErr = i < 0 ? undefined : `${part[i].err} error at byte ${i + 1}`;
    const err = [lineErr, d.err].filter(Boolean).join('; ') || undefined;
    return {
      t: part[0].t, line: part[0].line, bytes: part.map((b) => b.value), proto: d.proto ?? proto,
      kind: d.kind, name: d.name, detail: d.detail, check: lineErr ? 'bad' : d.check, ...(err ? { err } : {}),
      ...(d.info ? { info: d.info } : {}),
    };
  });
}

// Cuts a telegram into frames of a known shape. size(i): the length of a frame that starts at i
// (null: none can start there); valid(i, n): its check holds. Bytes that start no valid frame run
// up to the next position that does: the receiver resyncs byte by byte, as a VTR or a dome does.
export function resync(len: number, size: (i: number) => number | null, valid: (i: number, n: number) => boolean) {
  const fits = (i: number) => {
    const n = size(i);
    return n !== null && i + n <= len && valid(i, n) ? n : 0;
  };
  const out: { from: number; to: number; ok: boolean }[] = [];
  for (let i = 0; i < len;) {
    const n = fits(i);
    if (n) { out.push({ from: i, to: i + n, ok: true }); i += n; continue; }
    let j = i + 1;
    while (j < len && !fits(j)) j++;
    out.push({ from: i, to: j, ok: false });
    i = j;
  }
  return out;
}

// Why a stretch that resync() rejected is not a frame, given the size its first byte asks for.
export const whyBad = (got: number, want: number | null) =>
  want === null ? 'no sync byte' : got < want ? `incomplete: ${got} of ${want} bytes` : 'checksum error';

export const sum8 = (v: number[]) => v.reduce((a, b) => a + b, 0) & 0xFF;
