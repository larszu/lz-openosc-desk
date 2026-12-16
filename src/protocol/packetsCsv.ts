import { hexOf } from './frame';
import type { Packet, PacketKind } from './types';

// One CSV field: quoted when it holds a comma, quote or line break.
const field = (v: string | number) => (/[",\n\r]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));

// The decoded packets as CSV (time_s, line, hex, name, detail, check, error), only those of the kind
// picked in the Protocol panel ('all': every one), so a session can be attached to a bug report.
export function packetsCsv(packets: Packet[], kind: PacketKind | 'all' = 'all'): string {
  const rows = packets.filter((p) => kind === 'all' || p.kind === kind)
    .map((p) => [p.t.toFixed(6), p.line, hexOf(p.bytes), p.name, p.detail, p.check, p.err ?? ''].map(field).join(','));
  return ['time_s,line,hex,name,detail,check,error', ...rows].join('\n') + '\n';
}
