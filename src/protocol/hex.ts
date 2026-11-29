// Typed hex for trying a protocol without a device: "20 01 21", "0x20,0x01", "200121". BRK stands
// for a DMX BREAK; a trailing ! marks a byte received with a framing error ("FE!"). A | ends a
// telegram: "FF 01 00 | FF 02 00" is two of them.
import type { SerialByte } from '../decode/bytes';

// Exported for the A/B diff: a pasted capture's times are part numbers, not seconds.
export const PASTE_LINE = 'paste';
// Pasted bytes carry no timing. Each |-separated part gets its own second, far above any idle gap
// (gapS at 300 baud is 0.1 s), so the shared gap rule of frame.ts cuts exactly there; bytes of one
// part share their time and never split.
const PART_S = 1;

// One token's bytes at time t, or null when it is no hex.
function parseToken(tok: string, t: number): SerialByte[] | null {
  if (/^brk$/i.test(tok)) return [{ t, value: 0, line: PASTE_LINE, err: 'break' }];
  const m = /^(?:0x)?([0-9a-f]+)(!?)$/i.exec(tok);
  if (!m || m[1].length % 2) return null;
  const out: SerialByte[] = [];
  for (let k = 0; k < m[1].length; k += 2) out.push({ t, value: parseInt(m[1].slice(k, k + 2), 16), line: PASTE_LINE });
  if (m[2]) out[out.length - 1].err = 'framing';
  return out;
}

export function parseHex(text: string): { bytes: SerialByte[] } | { error: string } {
  const bytes: SerialByte[] = [];
  for (const [part, chunk] of text.split('|').entries()) {
    for (const tok of chunk.split(/[\s,;]+/).filter(Boolean)) {
      const b = parseToken(tok, part * PART_S);
      if (!b) return { error: `not hex bytes: ${tok}` };
      bytes.push(...b);
    }
  }
  return { bytes };
}
