// sigrok session file (.sr, format 2) that PulseView and sigrok-cli open directly: a ZIP of `version`,
// `metadata` (INI) and one float32 volts entry per analog channel, as libsigrok's session reader expects
// (session_file.c, session_driver.c; 0.5.2 = PulseView 0.4.2, and master). Pure.
import type { Frame } from './frame';

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c;
});

export function crc32(b: Uint8Array) {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

type Entry = [name: string, data: Uint8Array];
const DOS_DATE = 0x21; // 1980-01-01: the file carries no clock

// Local (30 bytes + name) or central (46 + name) header. libzip, which the reader uses, wants both to agree.
function header(central: boolean, name: Uint8Array, crc: number, len: number, offset: number) {
  const fixed = central ? 46 : 30, out = new Uint8Array(fixed + name.length), v = new DataView(out.buffer);
  let p = 0;
  const u16 = (x: number) => { v.setUint16(p, x, true); p += 2; };
  const u32 = (x: number) => { v.setUint32(p, x, true); p += 4; };
  u32(central ? 0x02014b50 : 0x04034b50);
  if (central) u16(20); // made by: spec 2.0
  u16(20); u16(0); u16(0); u16(0); u16(DOS_DATE); // version needed, flags, method 0 (stored), time, date
  u32(crc); u32(len); u32(len); u16(name.length); u16(0); // CRC, sizes, name, no extra field
  if (central) { u16(0); u16(0); u16(0); u32(0); u32(offset); } // no comment, disk 0, attributes, local header
  out.set(name, fixed);
  return out;
}

function concat(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((s, x) => s + x.length, 0));
  let o = 0;
  for (const x of parts) { out.set(x, o); o += x.length; }
  return out;
}

// ponytail: stored ZIP; deflate-raw via CompressionStream if file size matters
function zipStore(entries: Entry[]) {
  const enc = new TextEncoder(), body: Uint8Array[] = [], dir: Uint8Array[] = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const n = enc.encode(name), crc = crc32(data), local = header(false, n, crc, data.length, 0);
    dir.push(header(true, n, crc, data.length, offset));
    body.push(local, data);
    offset += local.length + data.length;
  }
  const dirLen = dir.reduce((s, x) => s + x.length, 0), end = new Uint8Array(22), v = new DataView(end.buffer);
  v.setUint32(0, 0x06054b50, true);
  v.setUint16(8, entries.length, true);
  v.setUint16(10, entries.length, true);
  v.setUint32(12, dirLen, true);
  v.setUint32(16, offset, true);
  return concat([...body, ...dir, end]);
}

// Channels k = 1…N over the frames given (CH2 alone is analog1), samples cut to the shortest frame.
// Rate in whole Hz: the reader parses it into an integer. Time 0 is the first sample (no trigger field).
export function sigrokSession(frames: Frame[]) {
  const n = Math.min(...frames.map((f) => f.volts.length));
  const rate = Math.max(1, Math.round(1 / frames[0].xinc));
  // Order matters: the reader makes the analog channels at `total analog`; an analog<k> before it fails the file.
  const meta = [
    '[global]', 'sigrok version=0.5.2', '', '[device 1]', `samplerate=${rate}`, `total analog=${frames.length}`,
    ...frames.map((f, k) => `analog${k + 1}=CH${f.ch + 1}`), '',
  ].join('\n');
  const enc = new TextEncoder();
  return zipStore([
    ['version', enc.encode('2')],
    ['metadata', enc.encode(meta)],
    // Host-order float32, as the reader takes it: little-endian in every browser.
    ...frames.map((f, k): Entry => [`analog-1-${k + 1}-1`, new Uint8Array(f.volts.buffer, f.volts.byteOffset, n * 4)]),
  ]);
}
