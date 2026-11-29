// The instrument's own decoder result (Analyze -> Decoder): the DEC:RES? summary line and the event
// CSV that DEC:DATA? sends (firmware src/decode/export/csv_stream.cpp, docs/DECODER_RS485_DMX512.md).
// Columns are found by header name: v3 (DMX512) adds four after the 50 of v2, and later formats may
// add more, so positions are never assumed.
import type { SerialByte } from './bytes';

export type DecodeEvent = {
  index: number;
  group: number | null; // links the rows of one DMX512 packet (or a long UART run); blank otherwise
  cont: boolean; // this row continues the previous row of its group
  groupLast: boolean;
  startSample: number;
  endSample: number;
  startS: number;
  endS: number;
  kind: string; // uart_data, uart_break, uart_fragment, dmx_packet, dmx_break, dmx_fragment, …
  status: string; // the device table's code: ok, FE, PE, TIM, LEN, BRK, CUT, EVT>, ?, …
  flags: string[];
  idHex: string; // DMX512: the START code
  data: number[]; // from data_hex, never data_ascii (that is escaped text)
  dmxFirstSlot: number | null;
  dmxSlots: number | null; // the packet's slot count, on its last row
  breakS: number | null;
  mabS: number | null;
};

export type DecodeCsv = {
  meta: Record<string, string>;
  version: 2 | 3;
  protocol: string;
  fsHz: number;
  samples: number; // record_samples: the strip spans 0..samples
  events: DecodeEvent[];
};

export const DECODE_CSV_FORMAT = 'openosc-decode-events-csv-v';

// RFC 4180: a quoted field may hold commas, CR/LF and "" for a quote. One cell and what ends it.
const CELL = /(?:"((?:[^"]|"")*)"|([^,\r\n"]*))(,|\r\n|\n|\r|$)/y;

function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  CELL.lastIndex = 0;
  while (CELL.lastIndex < text.length) {
    const m = CELL.exec(text);
    if (!m) throw new Error(`Malformed CSV near character ${CELL.lastIndex}`);
    row.push(m[1] !== undefined ? m[1].replaceAll('""', '"') : m[2]);
    if (m[3] !== ',') { rows.push(row); row = []; }
  }
  if (row.length) rows.push([...row, '']); // the text ended right after a comma
  return rows.filter((r) => r.length > 1 || r[0] !== '');
}

const numOr = (s: string | undefined, fallback: number) => (s === undefined || s.trim() === '' ? fallback : Number(s));
const opt = (s: string | undefined) => (s === undefined || s.trim() === '' ? null : Number(s));

function event(cell: (name: string) => string | undefined): DecodeEvent {
  return {
    index: numOr(cell('event_index'), NaN),
    group: opt(cell('group')),
    cont: cell('cont') === '1',
    groupLast: cell('group_last') === '1',
    startSample: numOr(cell('start_sample'), NaN),
    endSample: numOr(cell('end_sample'), NaN),
    startS: numOr(cell('start_s'), NaN),
    endS: numOr(cell('end_s'), NaN),
    kind: cell('kind') ?? '',
    status: cell('status') ?? '',
    flags: (cell('flags') ?? '').split('|').filter(Boolean),
    idHex: cell('id_hex') ?? '',
    data: (cell('data_hex') ?? '').split(' ').filter(Boolean).map((h) => parseInt(h, 16)),
    dmxFirstSlot: opt(cell('dmx_first_slot')),
    dmxSlots: opt(cell('dmx_slots')),
    breakS: opt(cell('break_s')),
    mabS: opt(cell('mab_s')),
  };
}

export function parseDecodeCsv(text: string): DecodeCsv {
  const lines = text.split(/\r?\n/);
  const meta: Record<string, string> = {};
  let at = 0;
  for (; at < lines.length && lines[at].startsWith('#'); at++) {
    const kv = lines[at].slice(1).trim(), eq = kv.indexOf('=');
    if (eq > 0) meta[kv.slice(0, eq)] = kv.slice(eq + 1);
  }
  const fmt = meta.format ?? '';
  if (!fmt.startsWith(DECODE_CSV_FORMAT)) throw new Error(`Not an OpenOSC decoder CSV: expected "# format=${DECODE_CSV_FORMAT}2" or v3 on the first line`);
  const version = Number(fmt.slice(DECODE_CSV_FORMAT.length));
  if (version !== 2 && version !== 3) throw new Error(`Unsupported OpenOSC decoder CSV format ${fmt}: this panel reads ${DECODE_CSV_FORMAT}2 and v3`);
  const [head = [], ...body] = csvRows(lines.slice(at).join('\n'));
  const col = new Map(head.map((name, i) => [name, i]));
  const events = body.map((r) => event((name) => { const i = col.get(name); return i === undefined ? undefined : r[i]; }));
  const fsHz = meta.fs_hz ? Number(meta.fs_hz) : Number(meta.fs_numerator) / Number(meta.fs_denominator);
  return { meta, version, protocol: meta.protocol ?? '', fsHz, samples: numOr(meta.record_samples, NaN), events };
}

// DEC:RES?: status,protocol,events,lost,dropped,overflows,clipped,processed,samples,generation,sequence,
// timestamp_us,origin,fingerprint,settings_hash,fs_numerator,fs_denominator,revision (scpi/decode.cpp).
export type DecodeResult = {
  status: string; protocol: string; events: number; lost: number; dropped: number; overflows: number; clipped: number;
  processed: number; samples: number; generation: number; sequence: number; timestampUs: number; origin: number;
  fingerprint: string; settingsHash: string; fsNumerator: number; fsDenominator: number; revision: number;
};

// null: 'NAN' (no result yet; the device queued -230) or a reply this format doesn't describe.
export function parseDecodeResult(text: string): DecodeResult | null {
  const f = text.trim().split(',');
  if (f.length !== 18) return null;
  const n = (i: number) => Number(f[i]);
  return {
    status: f[0], protocol: f[1], events: n(2), lost: n(3), dropped: n(4), overflows: n(5), clipped: n(6),
    processed: n(7), samples: n(8), generation: n(9), sequence: n(10), timestampUs: n(11), origin: n(12),
    fingerprint: f[13], settingsHash: f[14], fsNumerator: n(15), fsDenominator: n(16), revision: n(17),
  };
}

// The result's identity: a new record or a re-decode of the same one (revision) changes it.
export const resultKey = (r: DecodeResult) => `${r.generation}/${r.sequence}/${r.revision}`;

// idle and decoding are on their way to a result; every other status is final for that record.
export const isTerminal = (status: string) => status !== 'idle' && status !== 'decoding';

// DEC:SAVE? while the file is written says BUSY; then the path it wrote, the writer's error text, or
// nothing (no save this session). Only a path under /openosc is a saved file (application/decode_save.cpp).
export type SaveState = { state: 'busy' } | { state: 'saved'; path: string } | { state: 'failed'; error: string };
export function saveState(reply: string): SaveState {
  const text = reply.trim().replace(/^"|"$/g, '');
  if (text === 'BUSY') return { state: 'busy' };
  if (text.startsWith('/')) return { state: 'saved', path: text };
  return { state: 'failed', error: text || 'the device reports no saved file' };
}

// What to do about a result that isn't 'done': the device's own wording (decode/table_text.cpp) and
// docs/DECODER_RS485_DMX512.md, Record requirements.
const HINTS: Record<string, string> = {
  idle: 'Waiting for a record',
  decoding: 'Decoding the record…',
  cancelled: 'Decoding was cancelled; the next record is decoded again',
  no_scale: 'Channel not calibrated: no threshold',
  out_of_range: 'Threshold outside the source channel\'s range: change the threshold or V/div',
  channel_off: 'Enable the source channel(s); differential sources must be recorded together',
  unsupported: 'Not decoded by this firmware',
  timing: 'Bit time out of range at this sample rate: change the timebase',
  ac_coupled: 'Set the source channel(s) to DC coupling',
};
export const statusHint = (status: string) => (status === 'done' ? '' : HINTS[status] ?? `Decoder status ${status}`);

// The source lines from the metadata: "CH1 = DATA+ thr 0 mV hyst 12 mV auto".
export function lineRoles(meta: Record<string, string>): string[] {
  const out: string[] = [];
  for (let n = 1; meta[`line${n}_role`] !== undefined; n++) {
    const m = (k: string) => meta[`line${n}_${k}`];
    out.push(`${m('channel') ?? '?'} = ${m('role')} thr ${m('threshold_mv') ?? '?'} mV hyst ${m('hysteresis_mv') ?? '?'} mV ${m('hysteresis_mode') ?? ''}`.trim());
  }
  return out;
}

const DMX_SLOT_S = 44e-6; // one 8N2 slot at 250 kbit/s

function uartBytes(e: DecodeEvent, line: string, out: SerialByte[]) {
  // The decoder groups characters only when their flags agree, so the event's error is every byte's.
  const err = e.flags.includes('FRAMING') ? 'framing' : e.flags.includes('PARITY') ? 'parity' : undefined;
  const n = e.data.length;
  e.data.forEach((value, i) => out.push({ t: e.startS + ((e.endS - e.startS) * i) / n, value, line, ...(err && { err }) }));
}

// A packet: BREAK at its start, then the START code and the slots, timed from the end of the MAB.
// CONT rows carry on the packet that their group began.
function dmxBytes(e: DecodeEvent, line: string, out: SerialByte[], starts: Map<number, number>) {
  const key = e.group ?? -1 - e.index;
  let t0 = starts.get(key);
  if (!e.cont || t0 === undefined) {
    t0 = e.startS + (e.breakS ?? 0) + (e.mabS ?? 0);
    starts.set(key, t0);
    out.push({ t: e.startS, value: 0, line, err: 'break' });
    out.push({ t: t0, value: parseInt(e.idHex, 16) || 0, line });
  }
  const first = e.dmxFirstSlot ?? 1, base = t0;
  // The decoder ends a packet at a slot with a framing error and drops that slot (E1.11 clause 9.1),
  // flagging the row FRAMING and ending it with the dropped slot. The protocol layer needs that error:
  // on an RDM discovery it is what marks a collision. The CSV does not carry the slot's value.
  const framed = e.flags.includes('FRAMING');
  const tail = rdmTail(e);
  e.data.forEach((value, i) => {
    // An RDM discovery answer has no BREAK, so the decoder appends it to the request as more slots.
    // The responder sends it in one burst after its turnaround, so it ends where the row ends.
    // Never before the packed slot time: the answer cannot start inside the request.
    const packed = base + (first + i) * DMX_SLOT_S, back = e.data.length - i + (framed ? 1 : 0);
    out.push({ t: i >= e.data.length - tail ? Math.max(packed, e.endS - back * DMX_SLOT_S) : packed, value, line });
  });
  if (framed) out.push({ t: Math.max(out.at(-1)!.t, e.endS - DMX_SLOT_S), value: 0, line, err: 'framing' });
}

// The slots a head row carries past its RDM message (E1.20: CC 01, then the length from the START
// code, plus the 16-bit checksum): a responder's answer. 0 for anything else.
function rdmTail(e: DecodeEvent): number {
  if (e.cont || e.idHex.toUpperCase() !== 'CC' || e.data[0] !== 0x01 || (e.dmxFirstSlot ?? 1) !== 1) return 0;
  const len = e.data[1];
  return len === undefined || len < 24 ? 0 : Math.max(0, e.data.length - (len + 1));
}

// The serial bytes of a result, in record order, for the protocol layer. Fragments (a character or a
// packet cut by the record's edge) carry no usable bytes and are left out.
export function eventBytes(csv: DecodeCsv, line: string): SerialByte[] {
  const out: SerialByte[] = [], starts = new Map<number, number>();
  for (const e of csv.events) {
    if (e.kind === 'uart_data') uartBytes(e, line, out);
    else if (e.kind === 'uart_break' || e.kind === 'dmx_break') out.push({ t: e.startS, value: 0, line, err: 'break' });
    else if (e.kind === 'dmx_packet') dmxBytes(e, line, out, starts);
  }
  return out;
}

// The line rate the CSV implies: it carries none, but DMX512 is fixed at 250 kbaud. The workbench
// splits telegrams at an idle gap of the line's rate, so a DMX file must not fall back to its picker.
export const csvBaud = (csv: DecodeCsv): number | undefined => (csv.protocol === 'dmx512' ? 250_000 : undefined);

// The decoded bytes as one protocol stream, named after the decoder's sources (CH1, or CH1-CH2 for a
// differential pair). Shared by the live decoder view and a DECODE file read from the instrument.
export function decodeStreams(csv: DecodeCsv): { line: string; bytes: SerialByte[] }[] {
  const line = lineRoles(csv.meta).map((l) => l.split(' ')[0]).join('-') || csv.protocol;
  return [{ line, bytes: eventBytes(csv, line) }];
}
