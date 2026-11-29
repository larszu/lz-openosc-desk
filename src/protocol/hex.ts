// Typed hex for trying a protocol without a device: "20 01 21", "0x20,0x01", "200121". BRK stands
// for a DMX BREAK; a trailing ! marks a byte received with a framing error ("FE!").
import type { SerialByte } from '../decode/bytes';

const PASTE_LINE = 'paste';

export function parseHex(text: string): { bytes: SerialByte[] } | { error: string } {
  const bytes: SerialByte[] = [];
  for (const tok of text.split(/[\s,;]+/).filter(Boolean)) {
    if (/^brk$/i.test(tok)) { bytes.push({ t: 0, value: 0, line: PASTE_LINE, err: 'break' }); continue; }
    const m = /^(?:0x)?([0-9a-f]+)(!?)$/i.exec(tok);
    if (!m || m[1].length % 2) return { error: `not hex bytes: ${tok}` };
    for (let k = 0; k < m[1].length; k += 2) bytes.push({ t: 0, value: parseInt(m[1].slice(k, k + 2), 16), line: PASTE_LINE });
    if (m[2]) bytes[bytes.length - 1].err = 'framing';
  }
  return { bytes };
}
