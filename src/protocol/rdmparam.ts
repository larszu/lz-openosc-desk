// RDM (ANSI E1.20) parameter data of a response, and the responders a capture has seen. Input is
// an RDM message as a dmx Packet holds it (from the START code 0xCC; clause 6.2): message length
// at 2, destination UID 3..8, source UID 9..14, response type at 16, sub-device 18..19, command
// class at 20, PID 21..22, PDL at 23, parameter data from 24. Multi-byte fields are MSB first.
// dmx.ts imports the names from here, so this module must not import dmx.ts.
import { hx } from './frame';
import type { Packet } from './types';

// E1.20 Table A-3, the parameters a controller asks for first; others show as a bare number.
const RDM_PID: Record<number, string> = {
  0x0001: 'DISC_UNIQUE_BRANCH', 0x0002: 'DISC_MUTE', 0x0003: 'DISC_UN_MUTE', 0x0050: 'SUPPORTED_PARAMETERS',
  0x0051: 'PARAMETER_DESCRIPTION', 0x0060: 'DEVICE_INFO', 0x0080: 'DEVICE_MODEL_DESCRIPTION', 0x0081: 'MANUFACTURER_LABEL',
  0x0082: 'DEVICE_LABEL', 0x00C0: 'SOFTWARE_VERSION_LABEL', 0x00E0: 'DMX_PERSONALITY', 0x00F0: 'DMX_START_ADDRESS',
  0x0201: 'SENSOR_VALUE', 0x1000: 'IDENTIFY_DEVICE', 0x1001: 'RESET_DEVICE',
};
// A UID as E1.20 writes it: 16-bit manufacturer ID ':' 32-bit device ID.
export const uidOf = (u: number[]) => `${hx((u[0] << 8) | u[1], 4)}:${u.slice(2, 6).map((b) => hx(b)).join('')}`;
export const pidName = (pid: number) => (RDM_PID[pid] ? `${RDM_PID[pid]} (0x${hx(pid, 4)})` : `0x${hx(pid, 4)}`);

// The header fields the timing check pairs a request with its response by (rdmtiming.ts): who it
// is for and from, the transaction number (TN, byte 15) a response repeats, the command class and
// the PID. broadcast: the destination's device ID is FFFFFFFF, either to every device
// (FFFF:FFFFFFFF) or to one manufacturer's (mmmm:FFFFFFFF); E1.20 has no responder answer either
// (DISC_UNIQUE_BRANCH, also sent to all devices, is answered without a BREAK and handled apart).
// null when v is no RDM message.
export type RdmHead = { dest: string; src: string; tn: number; cc: number; pid: number; broadcast: boolean };
export function rdmHead(v: number[]): RdmHead | null {
  if (v[0] !== 0xCC || v[1] !== 0x01 || v.length < 24) return null;
  return { dest: uidOf(v.slice(3, 9)), src: uidOf(v.slice(9, 15)), tn: v[15], cc: v[20], pid: u16(v, 21), broadcast: u32(v, 5) === 0xFFFFFFFF };
}

// E1.20 Table A-17: why a responder said NACK.
const NACK: Record<number, string> = {
  0x0000: 'UNKNOWN_PID', 0x0001: 'FORMAT_ERROR', 0x0002: 'HARDWARE_FAULT', 0x0003: 'PROXY_REJECT', 0x0004: 'WRITE_PROTECT',
  0x0005: 'UNSUPPORTED_COMMAND_CLASS', 0x0006: 'DATA_OUT_OF_RANGE', 0x0007: 'BUFFER_FULL', 0x0008: 'PACKET_SIZE_UNSUPPORTED',
  0x0009: 'SUB_DEVICE_OUT_OF_RANGE', 0x000A: 'PROXY_BUFFER_FULL',
};

// What a response tells about its responder, for the table. start null: the device has no DMX512
// address (0xFFFF, footprint 0; clause 10.5.1).
type Fields = { label?: string; start?: number | null; footprint?: number; personality?: [number, number] };
type Decoded = { text: string; err?: string; set?: Fields };

const u16 = (v: number[], k: number) => (v[k] << 8) | v[k + 1];
const u32 = (v: number[], k: number) => ((v[k] << 24) | (v[k + 1] << 16) | (v[k + 2] << 8) | v[k + 3]) >>> 0;
const startText = (s: number) => (s === 0xFFFF ? 'none' : `${s}`);
const startOf = (s: number) => (s === 0xFFFF ? null : s);

// A length that does not fit the PID: said, never decoded into garbage.
const badPdl = (name: string, pdl: number, want: string): Decoded =>
  ({ text: `PDL ${pdl}, expected ${want}`, err: `${name} parameter data is ${pdl} bytes, expected ${want} (E1.20 Table A-3)` });

// Labels (clause 10.5: DEVICE_MODEL_DESCRIPTION, MANUFACTURER_LABEL, DEVICE_LABEL,
// SOFTWARE_VERSION_LABEL): up to 32 ASCII characters, a responder may pad with NULs. Only
// printable characters are kept.
function label(pd: number[]): string {
  let n = pd.length;
  while (n > 0 && pd[n - 1] === 0) n--;
  return String.fromCharCode(...pd.slice(0, n).filter((b) => b >= 0x20 && b < 0x7F));
}
const asLabel = (pd: number[]): Decoded => ({ text: `"${label(pd)}"` });

// Clause 10.5.1 DEVICE_INFO: 19 bytes, start 0xFFFF when the footprint is 0.
function deviceInfo(pd: number[]): Decoded {
  const ver = u16(pd, 0), foot = u16(pd, 10), start = u16(pd, 14), pers: [number, number] = [pd[12], pd[13]];
  const text = [
    `RDM ${ver >> 8}.${ver & 0xFF}`, `model 0x${hx(u16(pd, 2), 4)}`, `category 0x${hx(u16(pd, 4), 4)}`,
    `software 0x${hx(u32(pd, 6), 8)}`, `footprint ${foot}`, `personality ${pers[0]} of ${pers[1]}`,
    `start ${startText(start)}`, `${u16(pd, 16)} sub-devices`, `${pd[18]} sensors`,
  ].join(' · ');
  return { text, set: { footprint: foot, personality: pers, start: startOf(start) } };
}

// Clause 10.4.1 SUPPORTED_PARAMETERS: a list of 16-bit PIDs beyond the required ones.
function supported(pd: number[]): Decoded {
  const pids = Array.from({ length: pd.length / 2 }, (_, k) => u16(pd, 2 * k));
  return { text: pids.length ? `supports ${pids.map((p) => RDM_PID[p] ?? `0x${hx(p, 4)}`).join(', ')}` : 'supports nothing beyond the required PIDs' };
}

// The parameter data of an ACK to GET, per PID (Table A-3): which lengths fit (said as expect when
// one does not) and how to read it.
type AckPid = { fits: (n: number) => boolean; expect: string; read: (pd: number[]) => Decoded };
const exactly = (m: number) => (n: number) => n === m;
const upTo32 = (n: number) => n <= 32;
const ACK_PID: Record<number, AckPid> = {
  0x0060: { fits: exactly(19), expect: '19', read: deviceInfo },
  // Clause 10.6.3 DMX_START_ADDRESS: 16-bit address 1..512.
  0x00F0: { fits: exactly(2), expect: '2', read: (pd) => ({ text: `start ${startText(u16(pd, 0))}`, set: { start: startOf(u16(pd, 0)) } }) },
  // Clause 10.6.1 DMX_PERSONALITY: current personality, personality count.
  0x00E0: { fits: exactly(2), expect: '2', read: (pd) => ({ text: `personality ${pd[0]} of ${pd[1]}`, set: { personality: [pd[0], pd[1]] } }) },
  0x0080: { fits: upTo32, expect: '0–32', read: asLabel },
  0x0081: { fits: upTo32, expect: '0–32', read: asLabel },
  0x0082: { fits: upTo32, expect: '0–32', read: (pd) => ({ ...asLabel(pd), set: { label: label(pd) } }) },
  0x00C0: { fits: upTo32, expect: '0–32', read: asLabel },
  0x0050: { fits: (n) => n % 2 === 0, expect: 'an even length', read: supported },
};

// null for a PID it does not decode.
function ackData(pid: number, pd: number[]): Decoded | null {
  const a = ACK_PID[pid];
  if (!a) return null;
  return a.fits(pd.length) ? a.read(pd) : badPdl(RDM_PID[pid], pd.length, a.expect);
}

// A response's parameter data, by response type (Table A-1). Requests and discovery are null.
function decode(v: number[]): Decoded | null {
  const cc = v[20];
  if (cc !== 0x21 && cc !== 0x31) return null;
  const len = v[2], pdl = v[23], pid = u16(v, 21);
  if (pdl === undefined || len === undefined) return null;
  if (24 + pdl > len) return { text: `PDL ${pdl}, expected at most ${Math.max(0, len - 24)}`, err: `PDL ${pdl} runs past the message length ${len}` };
  const pd = v.slice(24, 24 + pdl);
  switch (v[16]) {
    case 0x00:
      // An ACK to SET carries no parameter data (PDL 0); only a GET answer is decoded.
      return cc === 0x21 ? ackData(pid, pd) : null;
    case 0x01:
      // ACK_TIMER: when to ask again, in units of 100 ms.
      return pdl === 2 ? { text: `retry in ${(u16(pd, 0) / 10).toFixed(1)} s` } : badPdl('ACK_TIMER', pdl, '2');
    case 0x02: {
      if (pdl !== 2) return badPdl('NACK_REASON', pdl, '2');
      const r = u16(pd, 0);
      return { text: `reason ${NACK[r] ? `${NACK[r]} (0x${hx(r, 4)})` : `0x${hx(r, 4)}`}` };
    }
    case 0x03:
      // ACK_OVERFLOW: the data continues in the next answer; this part alone is not decoded.
      return { text: 'partial, more follows' };
    default:
      return null;
  }
}

export function rdmParam(v: number[]): { text: string; err?: string } | null {
  const d = decode(v);
  return d && (d.err ? { text: d.text, err: d.err } : { text: d.text });
}

// One row per responder: what its good answers said, the latest winning. overlap: UIDs whose DMX512
// range [start, start + footprint - 1] shares a slot with this one's.
export type RdmResponder = {
  uid: string; manufacturer: string; label?: string; start?: number; footprint?: number;
  personality?: string; lastSeen: number; overlap: string[];
};

type Row = { uid: string; manufacturer: string; lastSeen: number } & Fields;

const range = (r: Row) => (r.start != null && r.footprint ? [r.start, r.start + r.footprint - 1] : null);

export function rdmResponders(packets: Packet[]): RdmResponder[] {
  const rows = new Map<string, Row>();
  for (const p of packets) {
    const v = p.bytes;
    if (p.proto !== 'dmx' || p.kind !== 'data' || p.check !== 'ok' || v[0] !== 0xCC || (v[20] !== 0x21 && v[20] !== 0x31)) continue;
    const uid = uidOf(v.slice(9, 15));
    const row = rows.get(uid) ?? { uid, manufacturer: hx(u16(v, 9), 4), lastSeen: p.t };
    row.lastSeen = p.t;
    // A sub-device has its own start address and footprint; the row is the root device's.
    const d = u16(v, 18) === 0 ? decode(v) : null;
    if (d?.set && !d.err) {
      // The footprint belongs to a personality (clause 10.6.1): a new one from DMX_PERSONALITY
      // without a footprint leaves the old footprint stale, and a stale range marks false clashes.
      if (d.set.personality && d.set.footprint === undefined && row.personality && row.personality[0] !== d.set.personality[0]) delete row.footprint;
      Object.assign(row, d.set);
    }
    rows.set(uid, row);
  }
  const all = [...rows.values()];
  return all.map((r) => {
    const a = range(r);
    const overlap = a ? all.filter((o) => {
      const b = o !== r && range(o);
      return !!b && a[0] <= b[1] && b[0] <= a[1];
    }).map((o) => o.uid) : [];
    return {
      uid: r.uid, manufacturer: r.manufacturer, lastSeen: r.lastSeen, overlap,
      ...(r.label !== undefined && { label: r.label }),
      ...(r.start != null && { start: r.start }),
      ...(r.footprint !== undefined && { footprint: r.footprint }),
      ...(r.personality && { personality: `${r.personality[0]} of ${r.personality[1]}` }),
    };
  });
}
