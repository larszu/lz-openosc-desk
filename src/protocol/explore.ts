// Workbench for undocumented serial links: telegram lengths, a field map per length, a checksum
// hunter and request/reply timing, all from SerialByte streams. Pure functions, no SCPI, no React:
// it reads what any decoder (device, host UART, pasted hex) produced.
import type { SerialByte } from '../decode/bytes';
import { byLine, byteTime, hexOf, telegrams, type LineFrame } from './frame';
import { PASTE_LINE } from './hex';

// t: first character's start; end: when the last character finished (start + one character), so a
// reply's latency is the line's turnaround, as protocol documents state it. errs: a character came
// with a framing or parity error, so its value may be anything.
export type Tel = { t: number; end: number; line: string; bytes: number[]; errs: boolean };

// Telegrams by the shared gap/BREAK rule of src/protocol/frame.ts, not a second one: what the
// workbench calls a telegram is what the decoders would see.
export function splitTelegrams(bytes: SerialByte[], baud: number, frame: LineFrame = '8N1'): Tel[] {
  const byteS = byteTime(baud, frame);
  return telegrams(bytes, byteS).map((tel) => ({
    t: tel[0].t, end: tel[tel.length - 1].t + byteS, line: tel[0].line,
    bytes: tel.map((b) => b.value), errs: tel.some((b) => b.err === 'framing' || b.err === 'parity'),
  }));
}

// How many lines the stream has; the reply pairing needs two.
export const lineCount = (bytes: SerialByte[]) => byLine(bytes).length;

const byCount = <T extends { count: number }>(a: T, b: T) => b.count - a.count;

// A fixed-length protocol shows one tall bar; a length field shows a spread.
export function lengthHistogram(tels: Tel[]): { len: number; count: number }[] {
  const m = new Map<number, number>();
  for (const t of tels) m.set(t.bytes.length, (m.get(t.bytes.length) ?? 0) + 1);
  return [...m].map(([len, count]) => ({ len, count })).sort((a, b) => byCount(a, b) || a.len - b.len);
}

// The first byte of most protocols is a sync or a header: one value with a large share is the
// strongest hint there is.
export function firstByteStats(tels: Tel[], top = 8): { value: number; count: number; share: number }[] {
  const m = new Map<number, number>();
  for (const t of tels) if (t.bytes.length) m.set(t.bytes[0], (m.get(t.bytes[0]) ?? 0) + 1);
  const n = tels.length || 1;
  return [...m].map(([value, count]) => ({ value, count, share: count / n }))
    .sort((a, b) => byCount(a, b) || a.value - b.value).slice(0, top);
}

// A cluster's key: line and length. On a full-duplex pair the requests and the replies are two
// formats even at one length (a counter on one side, a status on the other); mixed, the field map
// blurs and a checksum only one side carries never holds for 100 %.
const clusterKey = (line: string, len: number) => `${line}\u0000${len}`;

// Telegrams by line and length: a field map and a checksum only make sense across telegrams of one shape.
export function clusters(tels: Tel[]): Map<string, Tel[]> {
  const m = new Map<string, Tel[]>();
  for (const t of tels) {
    const k = clusterKey(t.line, t.bytes.length), c = m.get(k);
    if (c) c.push(t); else m.set(k, [t]);
  }
  return m;
}

export type FieldKind = 'constant' | 'counter' | 'enum' | 'varying';
export type Field = { offset: number; kind: FieldKind; values: number[] };

// Up to this many distinct values a byte reads as a command/mode/status code, not as a measured
// value: real control protocols use a handful of codes per position (Pelco-D command 2, Sony 9-pin
// cmd1 group), while an address, speed or level byte quickly takes more.
export const ENUM_MAX = 4;
// The distinct values a field lists; a varying byte would list up to 256.
const VALUES_SHOWN = 16;

// +1 mod 256 from each telegram to the next, wrap allowed: a sequence number, which a checksum
// hunt and a field guess must not mistake for data.
const isCounter = (v: number[]) => v.length > 2 && v.every((x, i) => i === 0 || x === ((v[i - 1] + 1) & 0xFF));

// What each byte position of one length's telegrams does, in time order.
export function fieldMap(tels: Tel[]): Field[] {
  const len = tels[0]?.bytes.length ?? 0;
  return Array.from({ length: len }, (_, offset) => {
    const col = tels.map((t) => t.bytes[offset]);
    const distinct = [...new Set(col)].sort((a, b) => a - b);
    const kind: FieldKind = distinct.length === 1 ? 'constant' : isCounter(col) ? 'counter' : distinct.length <= ENUM_MAX ? 'enum' : 'varying';
    return { offset, kind, values: distinct.slice(0, VALUES_SHOWN) };
  });
}

// --- Checksums ------------------------------------------------------------------------------

const sum = (d: number[]) => d.reduce((a, b) => a + b, 0);

// MSB-first CRC (no reflection), as CRC-8/SMBUS and CRC-16/CCITT-FALSE define it.
function crcMsb(d: number[], width: 8 | 16, poly: number, init: number) {
  const top = 1 << (width - 1), mask = (1 << width) - 1;
  let c = init;
  for (const b of d) {
    c ^= b << (width - 8);
    for (let k = 0; k < 8; k++) c = c & top ? ((c << 1) ^ poly) & mask : (c << 1) & mask;
  }
  return c;
}

// LSB-first (reflected) CRC; rpoly is the bit-reversed polynomial.
function crcLsb(d: number[], rpoly: number, init: number) {
  let c = init;
  for (const b of d) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ rpoly : c >>> 1;
  }
  return c;
}

export type Algo = { id: string; label: string; width: 1 | 2; fn: (d: number[]) => number };

// The checks small serial protocols use. Exact parameters, as in the CRC catalogue (reveng):
// - sum8: low byte of the sum (Sony 9-pin, Pelco-D).
// - neg8: two's complement of the sum, -(sum) & 0xFF (data + check sums to 0).
// - xor8: XOR of all bytes (NMEA-style, many PLC links).
// - mod128: sum & 0x7F, for 7-bit links that keep the check below the header range.
// - neg7: -(sum) & 0x7F, TSL UMD V4.0 (src/protocol/tsl.ts): two's complement modulo 128.
// - crc8: CRC-8/SMBUS, poly 0x07, init 0x00, no reflection, xorout 0. '123456789' -> 0xF4.
// - crc8maxim: CRC-8/MAXIM (Dallas 1-Wire), poly 0x31 reflected (0x8C), init 0, xorout 0. -> 0xA1.
// - ccitt: CRC-16/CCITT-FALSE, poly 0x1021, init 0xFFFF, no reflection, xorout 0. -> 0x29B1.
// - modbus: CRC-16/MODBUS, poly 0x8005 reflected (0xA001), init 0xFFFF, low byte first on the wire. -> 0x4B37.
// - kermit: CRC-16/KERMIT, poly 0x1021 reflected (0x8408), init 0, low byte first on the wire. -> 0x2189.
// 16-bit checks are tried in both byte orders; the hit says which one matched.
export const ALGOS: Algo[] = [
  { id: 'sum8', label: 'Sum (8-bit)', width: 1, fn: (d) => sum(d) & 0xFF },
  { id: 'neg8', label: "Two's complement sum (8-bit)", width: 1, fn: (d) => -sum(d) & 0xFF },
  { id: 'xor8', label: 'XOR (8-bit)', width: 1, fn: (d) => d.reduce((a, b) => a ^ b, 0) },
  { id: 'mod128', label: 'Sum mod 128', width: 1, fn: (d) => sum(d) & 0x7F },
  { id: 'neg7', label: "Two's complement sum mod 128", width: 1, fn: (d) => -sum(d) & 0x7F },
  { id: 'crc8', label: 'CRC-8 (poly 0x07)', width: 1, fn: (d) => crcMsb(d, 8, 0x07, 0) },
  { id: 'crc8maxim', label: 'CRC-8/MAXIM (poly 0x31)', width: 1, fn: (d) => crcLsb(d, 0x8C, 0) },
  { id: 'ccitt', label: 'CRC-16/CCITT-FALSE', width: 2, fn: (d) => crcMsb(d, 16, 0x1021, 0xFFFF) },
  { id: 'modbus', label: 'CRC-16/MODBUS', width: 2, fn: (d) => crcLsb(d, 0xA001, 0xFFFF) },
  { id: 'kermit', label: 'CRC-16/KERMIT', width: 2, fn: (d) => crcLsb(d, 0x8408, 0) },
];

export type ChecksumHit = {
  algo: string; start: number; end: number; checkAt: number; width: 1 | 2; order?: 'le' | 'be'; hits: number; total: number;
};

// Bytes that may follow the check: a terminator (VISCA's 0xFF) or a short trailer such as TSL
// V4.0's VBC + two display bytes. More would let a check sit anywhere and hit by chance.
const MAX_TRAILER = 3;
// Telegrams longer than this are bulk data (a DMX universe), not control telegrams; the hunt is
// quadratic in the length and would stall the view for nothing.
export const MAX_HUNT_LEN = 128;
// A one-byte "range" whose sum/XOR equals the next byte is a copied byte, not a checksum.
const MIN_DATA = 2;

// The check value as it sits in t at checkAt, for the given width and byte order.
const readCheck = (t: number[], at: number, width: 1 | 2, order: 'le' | 'be') =>
  width === 1 ? t[at] : order === 'le' ? t[at] | (t[at + 1] << 8) : (t[at] << 8) | t[at + 1];

// True if algo over t[start, end) gives the value stored at checkAt.
function verifies(h: ChecksumHit, t: number[]) {
  const a = ALGOS.find((x) => x.id === h.algo)!;
  return t.length > h.checkAt + h.width - 1 && a.fn(t.slice(h.start, h.end)) === readCheck(t, h.checkAt, h.width, h.order ?? 'le');
}



// The data ranges [start, checkAt) over which algorithm a gives each telegram's stored check.
function rangeHits(a: Algo, order: 'le' | 'be', checkAt: number, cluster: number[][]): ChecksumHit[] {
  const want = cluster.map((t) => readCheck(t, checkAt, a.width, order));
  if (new Set(want).size < 2) return [];
  const out: ChecksumHit[] = [];
  for (let start = 0; start <= checkAt - MIN_DATA; start++) {
    if (!cluster.every((t, i) => a.fn(t.slice(start, checkAt)) === want[i])) continue;
    out.push({ algo: a.id, start, end: checkAt, checkAt, width: a.width, ...(a.width === 2 ? { order } : {}), hits: cluster.length, total: cluster.length });
  }
  return out;
}

// Every (algorithm, data range, check position) that holds for every telegram of one length. The
// data runs from start (0 includes a header, later starts leave it out) up to the check. At least
// minTelegrams and two distinct check values: on constant telegrams any algorithm "matches".
// Widest data range first: the real check covers the most bytes, a sub-range hit is usually its echo.
export function huntChecksum(cluster: number[][], minTelegrams = 3): ChecksumHit[] {
  const len = cluster[0]?.length ?? 0;
  if (cluster.length < minTelegrams || len > MAX_HUNT_LEN || cluster.some((t) => t.length !== len)) return [];
  const tries = ALGOS.flatMap((a) => (a.width === 2 ? (['le', 'be'] as const) : (['le'] as const)).flatMap((order) =>
    Array.from({ length: MAX_TRAILER + 1 }, (_, trailer) => ({ a, order, checkAt: len - a.width - trailer }))));
  return tries.filter((x) => x.checkAt >= MIN_DATA).flatMap((x) => rangeHits(x.a, x.order, x.checkAt, cluster))
    .sort((x, y) => (y.end - y.start) - (x.end - x.start) || x.checkAt - y.checkAt);
}

// --- Request / reply timing -------------------------------------------------------------------

export type Pair = { req: Tel; reply: Tel; latencyS: number };

// A reply may start this share of one character before the request's computed end and still count:
// the decoder's timestamps jitter by a fraction of a bit, and a zero-turnaround slave answers at once.
const EARLY_CHARS = 0.5;

// Each telegram with the first later one on another line within maxS of its end: a master's
// command and the slave's answer. A telegram taken as a reply is not a request again, or every
// answer would pair with the next command. One that began while the request was still on the wire
// is not its answer: on full duplex the other side talks on its own (status, position stream), and
// pairing that would give a negative latency. Latency: end of the request to the reply's first byte.
export function pairReplies(tels: Tel[], maxS = 0.5): Pair[] {
  const sorted = [...tels].sort((a, b) => a.t - b.t);
  const used = new Set<Tel>();
  const out: Pair[] = [];
  sorted.forEach((req, i) => {
    if (used.has(req)) return;
    const early = EARLY_CHARS * (req.end - req.t) / Math.max(1, req.bytes.length);
    for (let j = i + 1; j < sorted.length && sorted[j].t - req.end <= maxS; j++) {
      const r = sorted[j];
      if (r.line === req.line || used.has(r) || r.t < req.end - early) continue;
      used.add(r); out.push({ req, reply: r, latencyS: Math.max(0, r.t - req.end) }); return;
    }
  });
  return out;
}

export type Latency = { n: number; min: number; median: number; p95: number; max: number };

// Nearest-rank percentiles: with few pairs an interpolated p95 would invent a latency never seen.
// Takes any latencies, so the Sony reply timing (sony9timing.ts) shares the one statistic.
export function latencyStats(pairs: { latencyS: number }[]): Latency | null {
  if (!pairs.length) return null;
  const v = pairs.map((p) => p.latencyS).sort((a, b) => a - b);
  const rank = (q: number) => v[Math.min(v.length - 1, Math.max(0, Math.ceil(q * v.length) - 1))];
  return { n: v.length, min: v[0], median: rank(0.5), p95: rank(0.95), max: v[v.length - 1] };
}

// --- A/B capture diff -----------------------------------------------------------------------

// A poll loop's rate wobbles by a few per cent with the master's scheduling and the capture's cut
// at both ends; a button that adds or speeds up a telegram changes it by a whole multiple. 1.5
// sits between the two, so an idle jitter stays quiet and a doubled poll is reported.
const RATE_FACTOR = 1.5;

type Seen = { line: string; len: number; count: number; rateHz: number | null; example: number[] };
type OffsetDiff = { offset: number; aValues: number[]; bValues: number[]; added: number[]; removed: number[] };
export type ClusterDiff = {
  onlyB: Seen[]; onlyA: Seen[];
  changed: { line: string; len: number; offsets: OffsetDiff[]; rateA: number | null; rateB: number | null }[];
  rate: { line: string; len: number; rateA: number; rateB: number; ratio: number }[];
};

// The whole capture's span, first character to last character's end. A single telegram spans only
// itself and says nothing about how often it comes; pasted hex has part numbers for times
// (src/protocol/hex.ts), not seconds. No rate then, rather than one invented.
// reduce, not Math.max(...): a long capture holds more telegrams than a call takes arguments.
const span = (tels: Tel[]) =>
  tels.length > 1 && !tels.every((t) => t.line === PASTE_LINE) ? tels.reduce((m, t) => Math.max(m, t.end), -Infinity) - tels.reduce((m, t) => Math.min(m, t.t), Infinity) : 0;
const rateOf = (count: number, dur: number) => (dur > 0 ? count / dur : null);
const distinct = (v: number[]) => [...new Set(v)].sort((a, b) => a - b);
const minus = (x: number[], y: number[]) => x.filter((v) => !y.includes(v));

// The check bytes of a cluster's best checksum candidate: they change with any data byte, so a
// diff that listed them would point at the checksum, not at what the button sent.
function checkBytes(ts: Tel[]): number[] {
  const h = huntChecksum(ts.map((t) => t.bytes))[0];
  return h ? Array.from({ length: h.width }, (_, i) => h.checkAt + i) : [];
}

// A telegram with a framing or parity error may hold any value; it would show up as a value B
// "added". Clean ones only, unless the cluster has nothing else.
const clean = (ts: Tel[]) => { const ok = ts.filter((t) => !t.errs); return ok.length ? ok : ts; };

// Per offset, the full value sets of A and B (not fieldMap's shortened list: a value beyond the
// 16 shown would hide the one change that matters). Skipped: an offset that counts in both
// captures (a sequence number differs on every run) and the check bytes found in A, in B or in
// both together. The pooled hunt is the real-world case: an idle line repeats one telegram and a
// held button another, so neither capture alone has two check values, but A and B together do.
function offsetDiffs(ta: Tel[], tb: Tel[]): OffsetDiff[] {
  const a = clean(ta), b = clean(tb);
  const skip = new Set([...checkBytes(a), ...checkBytes(b), ...checkBytes([...a, ...b])]);
  const out: OffsetDiff[] = [];
  for (let offset = 0; offset < a[0].bytes.length; offset++) {
    const ca = a.map((t) => t.bytes[offset]), cb = b.map((t) => t.bytes[offset]);
    if (skip.has(offset) || (isCounter(ca) && isCounter(cb))) continue;
    const aValues = distinct(ca), bValues = distinct(cb), added = minus(bValues, aValues), removed = minus(aValues, bValues);
    if (added.length || removed.length) out.push({ offset, aValues, bValues, added, removed });
  }
  return out;
}

const seen = (ts: Tel[], dur: number): Seen =>
  ({ line: ts[0].line, len: ts[0].bytes.length, count: ts.length, rateHz: rateOf(ts.length, dur), example: ts[0].bytes });

// One cluster both captures hold: its changed offsets and, when both captures have a duration,
// a rate that moved by at least RATE_FACTOR either way.
function compareCluster(ta: Tel[], tb: Tel[], durA: number, durB: number, out: ClusterDiff) {
  const rateA = rateOf(ta.length, durA), rateB = rateOf(tb.length, durB);
  const offsets = offsetDiffs(ta, tb), line = tb[0].line, len = tb[0].bytes.length;
  if (offsets.length) out.changed.push({ line, len, offsets, rateA, rateB });
  if (rateA === null || rateB === null) return;
  const ratio = rateB / rateA;
  if (ratio >= RATE_FACTOR || ratio <= 1 / RATE_FACTOR) out.rate.push({ line, len, rateA, rateB, ratio });
}

// Each source names its line differently (host UART "CH1", a device DECODE CSV its roles, pasted
// hex "paste"), and A and B often come from two sources. One line on each side is the same line:
// A takes B's name, or no cluster would ever be common. Two or more lines keep their names.
function sameLine(a: Tel[], b: Tel[]): Tel[] {
  const la = new Set(a.map((t) => t.line)), lb = new Set(b.map((t) => t.line));
  if (la.size !== 1 || lb.size !== 1 || la.has(b[0].line)) return a;
  return a.map((t) => ({ ...t, line: b[0].line }));
}

// What capture B (a button held) has that baseline A (the idle line) has not: clusters only in B,
// clusters gone, value changes per offset within a cluster, and a cluster sent clearly faster or
// slower. Clusters as the field map groups them, by line and length. dur*: the capture lengths in
// seconds when the caller knows them better than the telegram times do.
export function diffCaptures(a: Tel[], b: Tel[], opts: { durA?: number; durB?: number } = {}): ClusterDiff {
  const ca = clusters(sameLine(a, b)), cb = clusters(b);
  const durA = opts.durA ?? span(a), durB = opts.durB ?? span(b);
  const out: ClusterDiff = { onlyB: [], onlyA: [], changed: [], rate: [] };
  for (const [k, tb] of cb) {
    const ta = ca.get(k);
    if (ta) compareCluster(ta, tb, durA, durB, out); else out.onlyB.push(seen(tb, durB));
  }
  for (const [k, ta] of ca) if (!cb.has(k)) out.onlyA.push(seen(ta, durA));
  out.onlyB.sort(byCount); out.onlyA.sort(byCount);
  out.changed.sort((x, y) => y.offsets.length - x.offsets.length);
  out.rate.sort((x, y) => Math.abs(Math.log(y.ratio)) - Math.abs(Math.log(x.ratio)));
  return out;
}

// Nothing differs: the button sent nothing new, or B was captured without pressing it.
export const diffEmpty = (d: ClusterDiff) => !d.onlyB.length && !d.onlyA.length && !d.changed.length && !d.rate.length;

// The diff for the export: examples as hex, as the telegram list writes them.
const diffJson = (d: ClusterDiff) => {
  const hexed = (s: Seen) => ({ ...s, example: hexOf(s.example) });
  return { ...d, onlyB: d.onlyB.map(hexed), onlyA: d.onlyA.map(hexed) };
};

// --- Whole analysis and export --------------------------------------------------------------

// hunted: the telegrams the checksum hunt used (count minus those with line errors).
export type ClusterInfo = { line: string; len: number; count: number; hunted: number; fields: Field[]; checksums: ChecksumHit[] };
export type Analysis = {
  baud: number; frame: LineFrame; telegrams: number; lines: number;
  lengths: { len: number; count: number }[]; firstBytes: { value: number; count: number; share: number }[];
  clusters: ClusterInfo[]; latency: Latency | null;
};

// Everything the workbench shows, for one stream. Telegrams with line errors stay in the counts but
// not in the checksum hunt: one corrupt byte would veto the real algorithm.
export function analyze(tels: Tel[], baud: number, frame: LineFrame, lines: number): Analysis {
  const cl = [...clusters(tels).values()].map((ts): ClusterInfo => {
    const clean = ts.filter((t) => !t.errs).map((t) => t.bytes);
    return { line: ts[0].line, len: ts[0].bytes.length, count: ts.length, hunted: clean.length, fields: fieldMap(ts), checksums: huntChecksum(clean) };
  }).sort((a, b) => byCount(a, b) || a.len - b.len || (a.line < b.line ? -1 : a.line > b.line ? 1 : 0));
  return {
    baud, frame, telegrams: tels.length, lines, lengths: lengthHistogram(tels), firstBytes: firstByteStats(tels),
    clusters: cl, latency: lines > 1 ? latencyStats(pairReplies(tels)) : null,
  };
}

// One annotated row per telegram. cluster: its line/length group; checksum_ok: whether the
// cluster's best checksum candidate holds for it (null when the hunt found none).
type TelRow = { t: number; line: string; len: number; hex: string; cluster: string; checksum_ok: boolean | null };

function telRows(tels: Tel[], cls: ClusterInfo[]): TelRow[] {
  const best = new Map(cls.map((c) => [clusterKey(c.line, c.len), c.checksums[0]]));
  return tels.map((t) => {
    const h = best.get(clusterKey(t.line, t.bytes.length));
    return { t: t.t, line: t.line, len: t.bytes.length, hex: hexOf(t.bytes), cluster: `${t.line}/len${t.bytes.length}`, checksum_ok: h ? verifies(h, t.bytes) : null };
  });
}

// The analysis and the telegrams it came from, so a research note holds the evidence, not only
// the conclusions. diff: the comparison with a baseline capture, written last so an export without
// one stays as it was.
export const exportJson = (a: Analysis, tels: Tel[], diff?: ClusterDiff) =>
  JSON.stringify({ ...a, telegramList: telRows(tels, a.clusters), ...(diff ? { diff: diffJson(diff) } : {}) }, null, 2);

// RFC 4180: a field with a comma, quote or line break goes in quotes, quotes doubled.
export const csvField = (s: string) => (/[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

// One row per telegram, as telRows; checksum_ok empty when the hunt found none.
export function exportCsv(tels: Tel[], cls: ClusterInfo[]): string {
  const rows = telRows(tels, cls).map((r) =>
    [r.t.toFixed(6), r.line, String(r.len), r.hex, r.cluster, r.checksum_ok === null ? '' : r.checksum_ok ? 'yes' : 'no'].map(csvField).join(','));
  return ['time_s,line,len,hex,cluster,checksum_ok', ...rows].join('\r\n') + '\r\n';
}
