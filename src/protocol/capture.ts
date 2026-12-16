// A timed byte capture on disk: the decoded SerialByte stream with every byte's time, so the
// timing checks (Sony 9-pin reply time and timecode, VISCA ACK/Completion, DMX BREAK split) run
// again offline, without the device. Pure, no DOM: the panel reads and writes the text.
//
// File: { format, version, created, firmware?, protocol?, lines: [{ name, baud?, frame? }],
// bytes: [[t, value, lineIndex, err?], ...] }. The line is an index into lines, so a long capture
// stays small. t is written as JSON writes a double (shortest exact form), so a save and an open
// give back the very same times.
import type { SerialByte } from '../decode/bytes';
import { autoBaud, autoLevels, decodeLine, levels } from '../decode/uart';
import { parseDeviceScopeCsv, SCOPE_MAGIC } from '../files';
import { decodeStreams, csvBaud, DECODE_CSV_FORMAT, parseDecodeCsv } from '../decode/devcsv';

export const CAPTURE_FORMAT = 'lz-openosc-bytes';
export const CAPTURE_VERSION = 1;

type CaptureLine = { name: string; baud?: number; frame?: string };
export type CaptureMeta = { created: string; firmware?: string; protocol?: string; lines: CaptureLine[] };
type Stream = { line: string; bytes: SerialByte[] };
type ByteErr = NonNullable<SerialByte['err']>;
type Row = [number, number, number] | [number, number, number, ByteErr];

const ERRS: readonly ByteErr[] = ['framing', 'parity', 'break'];

export function toCapture(bytes: SerialByte[], meta: CaptureMeta): string {
  // A byte on a line the meta does not name (pasted hex) still gets a line entry of its own.
  const lines = meta.lines.map((l) => ({ ...l }));
  const index = new Map(lines.map((l, i) => [l.name, i]));
  const lineIndex = (name: string) => {
    let i = index.get(name);
    if (i === undefined) { i = lines.push({ name }) - 1; index.set(name, i); }
    return i;
  };
  const rows = bytes.map((b): Row => (b.err ? [b.t, b.value, lineIndex(b.line), b.err] : [b.t, b.value, lineIndex(b.line)]));
  const head = { format: CAPTURE_FORMAT, version: CAPTURE_VERSION, created: meta.created, firmware: meta.firmware, protocol: meta.protocol, lines };
  // One byte per text line: the file stays readable and diffable. JSON.stringify(…, 1) ends in "\n}".
  return `${JSON.stringify(head, null, 1).slice(0, -2)},\n "bytes": [\n${rows.map((r) => `  ${JSON.stringify(r)}`).join(',\n')}\n ]\n}\n`;
}

// The lines a save names, and only what is known about them. Pasted hex is not on the live lines and
// has no line rate: naming the live lines (with their baud) would give it a rate on reopening. A rate
// the panel only assumed (a protocol's default, no rate known) is left out: the decoders fall back to
// the same default on reopening, and the file does not claim a rate nobody measured.
export function captureLines(o: { pasted: boolean; lines: string[]; baud?: number; frame?: string }): CaptureLine[] {
  if (o.pasted) return [];
  return o.lines.map((name) => ({ name, ...(o.baud !== undefined && { baud: o.baud, ...(o.frame && { frame: o.frame }) }) }));
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

// The header: the right format and version, and a bytes array to read.
function readHead(doc: unknown): Record<string, unknown> | string {
  if (!isObj(doc) || doc.format !== CAPTURE_FORMAT) {
    const found = isObj(doc) && typeof doc.format === 'string' ? `format "${doc.format}"` : 'no format field';
    return `Not a byte capture: ${found}, expected "${CAPTURE_FORMAT}".`;
  }
  if (doc.version !== CAPTURE_VERSION) return `Capture version ${JSON.stringify(doc.version)} is not supported: this app reads version ${CAPTURE_VERSION}.`;
  if (!Array.isArray(doc.bytes)) return 'The capture has no bytes list.';
  return doc;
}

function readLine(l: unknown, i: number): CaptureLine | string {
  if (!isObj(l) || typeof l.name !== 'string' || !l.name) return `Line ${i + 1} has no name.`;
  const baud = l.baud;
  if (baud !== undefined && (typeof baud !== 'number' || !Number.isFinite(baud) || baud <= 0)) return `Line ${l.name} has an invalid baud rate.`;
  return { name: l.name, ...(baud !== undefined && { baud }), ...(typeof l.frame === 'string' && { frame: l.frame }) };
}

function readLines(list: unknown): CaptureLine[] | string {
  if (!Array.isArray(list) || !list.length) return 'The capture names no lines.';
  const out: CaptureLine[] = [];
  for (const [i, l] of list.entries()) {
    const line = readLine(l, i);
    if (typeof line === 'string') return line;
    if (out.some((o) => o.name === line.name)) return `Line ${line.name} is named twice.`;
    out.push(line);
  }
  return out;
}

// One row as a byte, or why it is not one. n: the row number as a person counts.
function readRow(r: unknown, n: number, names: string[]): SerialByte | string {
  if (!Array.isArray(r) || (r.length !== 3 && r.length !== 4)) return `Row ${n}: expected [time, value, line] or [time, value, line, error].`;
  const [t, value, line, err] = r as unknown[];
  if (typeof t !== 'number' || !Number.isFinite(t)) return `Row ${n}: the time is not a finite number.`;
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 255) return `Row ${n}: value ${JSON.stringify(value)} is not a byte (0..255).`;
  if (!Number.isInteger(line) || (line as number) < 0 || (line as number) >= names.length) return `Row ${n}: line index ${JSON.stringify(line)} is out of range (0..${names.length - 1}).`;
  if (r.length === 4 && !ERRS.includes(err as ByteErr)) return `Row ${n}: unknown error ${JSON.stringify(err)} (framing, parity or break).`;
  return { t, value: value as number, line: names[line as number], ...(r.length === 4 && { err: err as ByteErr }) };
}

// Every row, in file order. Times may interleave across lines but never go back on one line: the
// timing checks measure from one byte to the next.
function readRows(rows: unknown[], names: string[]): SerialByte[] | string {
  const out: SerialByte[] = [], last = new Map<string, number>();
  for (const [i, r] of rows.entries()) {
    const b = readRow(r, i + 1, names);
    if (typeof b === 'string') return b;
    if (b.t < (last.get(b.line) ?? -Infinity)) return `Row ${i + 1}: the time goes back on line ${b.line}.`;
    last.set(b.line, b.t);
    out.push(b);
  }
  return out;
}

// Never throws: a file someone picked can hold anything.
export function fromCapture(text: string): { bytes: SerialByte[]; meta: CaptureMeta } | { error: string } {
  let doc: unknown;
  try { doc = JSON.parse(text); } catch { return { error: 'Not a byte capture: the file is not JSON.' }; }
  const head = readHead(doc);
  if (typeof head === 'string') return { error: head };
  const lines = readLines(head.lines);
  if (typeof lines === 'string') return { error: lines };
  const bytes = readRows(head.bytes as unknown[], lines.map((l) => l.name));
  if (typeof bytes === 'string') return { error: bytes };
  const str = (k: string) => (typeof head[k] === 'string' ? (head[k] as string) : undefined);
  const firmware = str('firmware'), protocol = str('protocol');
  return { bytes, meta: { created: str('created') ?? '', ...(firmware && { firmware }), ...(protocol && { protocol }), lines } };
}

// What the Protocol panel reads from an opened file. The real line names stay (CH1, CH2, …): the
// Sony and VISCA checks refuse pasted bytes, and Sony needs both directions as two lines.
type Opened = { streams: Stream[]; baud?: number; protocol?: string; name: string };

// The device decoder's protocol names, where one is a Protocol panel decoder.
const CSV_PROTOCOL: Record<string, string> = { dmx512: 'dmx' };

function openCsv(text: string, name: string): Opened | { error: string } {
  try {
    const csv = parseDecodeCsv(text);
    return { streams: decodeStreams(csv), baud: csvBaud(csv), protocol: CSV_PROTOCOL[csv.protocol], name };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

// A scope capture CSV (the Scope view's CSV export, or a device record file): each enabled channel is
// read as one UART line, baud found from the record's edges, 8N1 at the auto level.
function openScopeCsv(text: string, name: string): Opened | { error: string } {
  try {
    const frames = parseDeviceScopeCsv(text);
    if (!frames.length) return { error: 'The capture has no enabled channel with volts' };
    const streams: Stream[] = [];
    let baud: number | undefined;
    for (const f of frames) {
      const lv = autoLevels(f.volts);
      const found = autoBaud(levels(f.volts, lv.threshold, lv.hysteresis, false), f.xinc);
      if (!found) continue;
      baud ??= found.baud;
      const r = decodeLine({ line: `CH${f.ch + 1}`, volts: f.volts, dt: f.xinc }, { baud: found.baud, bits: 8, parity: 'N', stop: 1, inverted: false }, null);
      if (r.bytes.length) streams.push({ line: r.line, bytes: r.bytes });
    }
    if (!streams.length) return { error: 'No serial traffic found in this scope capture (no UART edges or an idle line)' };
    return { streams, baud, name };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

// A capture of this app or a decoder CSV of the device (DEC:DATA?, or a DECODE file), told apart by
// the CSV's first line.
export function openCapture(text: string, name: string): Opened | { error: string } {
  const body = text.replace(/^﻿/, '');
  if (body.trimStart().startsWith(SCOPE_MAGIC)) return openScopeCsv(body, name);
  if (body.trimStart().startsWith(`# format=${DECODE_CSV_FORMAT}`)) return openCsv(body, name);
  const c = fromCapture(body);
  if ('error' in c) return c;
  const streams = c.meta.lines.map((l) => ({ line: l.name, bytes: c.bytes.filter((b) => b.line === l.name) })).filter((s) => s.bytes.length);
  return { streams, baud: c.meta.lines.find((l) => l.baud)?.baud, protocol: c.meta.protocol, name };
}
