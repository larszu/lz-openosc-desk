// The meter's protocol decoder: its result and events (all firmware with DEC:*), and from FW.v022 its setup
// (`dec` slice: protocol and settings, DEC:PROT / DEC:UART:BAUD …). Read only while the Decoder workspace is
// shown (scopeLoop → readDecoder); leaving it switches the decoder off (leaveDecoder), nothing else runs elsewhere.
import { fwHas } from '../device';
import { DEC_FIELDS, decArg, decFields, decProtocol, decReadFields, decValue, type DecEvent, type DecKey, type Decoder, type DecRes, type DecSetup, type DecTable } from '../decoder';
import { ctl, downloadCsv, get, link, localAt, now, on, remote, set } from './core';

const POLL_MS = 500, CFG_MS = 5000, DATA_MS = 5000; // a long capture's CSV is hundreds of KB
const SETTLE_MS = 1500; // after an edit: the meter's answers may predate it
const text = new TextDecoder();
const due = { poll: 0, cfg: 0 };
let hash = '';

const decSetup = () => fwHas(get().idn?.fw, 'v022');

// The edit order the meter needs: the protocol first (it switches the decoder on or off), then the
// settings in force for it. Nothing for settings of another protocol.
export function decDiff(a: DecSetup, b: DecSetup): string[] {
  const out = a.prot !== b.prot ? [`DEC:PROT ${b.prot}`] : [];
  for (const k of decFields(b.prot, b)) if (a[k] !== b[k]) out.push(`${DEC_PATH(k)} ${decArg(k, b[k])}`);
  return out;
}
const DEC_PATH = (k: DecKey) => DEC_FIELDS[k].path;

// One batch, one toast on a refusal. Then the meter's values: at once after a refusal (the field goes back
// to what the meter kept), else at the next poll after the edit settles (a protocol's own settings).
export async function flushDec(a: DecSetup, b: DecSetup) {
  const c = decDiff(a, b);
  if (!c.length) return;
  const err = await ctl(c);
  if (err) await readDecCfg(true).catch(() => {}); // a stall: the next readback brings it
  else due.cfg = now() + SETTLE_MS;
}

async function readDecCfg(force = false) {
  const [prot] = await link.texts(['DEC:PROT?']);
  const p = decProtocol(prot.trim().toUpperCase());
  const keys = p ? decReadFields(p) : [];
  const replies = keys.length ? await link.texts(keys.map((k) => `${DEC_PATH(k)}?`)) : [];
  const vals: Partial<DecSetup> = { prot: p?.id ?? 'OFF' };
  keys.forEach((k, i) => { const v = decValue(k, replies[i]); if (v !== undefined) vals[k] = v; });
  remote('dec', vals, force);
}

export function enterDecoder() {
  due.poll = due.cfg = 0;
  hash = '';
  set({ decoder: null });
}

// Leaving the Decoder workspace (another workspace or instrument, Disconnect; owner decision): the meter's
// decoder off, whoever switched it on, and no protocol kept in the panel, so the workspace reopens on the list.
// Not for Files or a Bode sweep, which only pause it. Below FW.v022 the panel can't switch it: nothing sent.
// The store after the command: a readback already queued would otherwise bring the old protocol back.
// ponytail: a closed tab or a reload can't send it; the decoder then stays on until the next leave.
export async function leaveDecoder(quick = false) {
  if (!decSetup() || link.closed) return;
  await ctl(['DEC:PROT OFF'], quick ? 1000 : undefined, quick);
  remote('dec', { prot: 'OFF' }, true);
  set({ decoder: null });
}

// Every POLL_MS (returns whether it checked): DEC:STAT? (and DEC:RES? while on), the CSV once per new
// revision, the setup every CFG_MS or when the result's settings hash moves. A state the meter changed by
// itself is adopted, never undone.
export async function readDecoder() {
  if (now() < due.poll) return false;
  due.poll = now() + POLL_MS;
  const setup = decSetup(), shown = get().dec.prot; // before the readback below may adopt an off
  if (setup && now() >= due.cfg) { due.cfg = now() + CFG_MS; await readDecCfg(); }
  const prev = get().decoder;
  const { isOn, res } = await readResult(prev?.on !== false);
  const offAtMeter = setup ? followMeter(isOn, prev, res, shown) : false;
  const next: Decoder = { on: isOn, res, table: isOn ? await decodeTable(res, prev?.table ?? null) : null, offAtMeter };
  if (!sameDecoder(prev, next)) set({ decoder: next });
  return true;
}

// DEC:STAT?, and DEC:RES? when it may be on (*CLS: RES? queues -230 with no result). A new settings hash in
// the result (the meter's menu, or our edit) brings the setup readback forward.
async function readResult(withRes: boolean) {
  const [stat, reply] = await link.texts(withRes ? ['DEC:STAT?', 'DEC:RES?', '*CLS'] : ['DEC:STAT?']);
  const isOn = on(stat), res = isOn && reply !== undefined ? parseDecRes(reply) : null;
  if (res && res.hash !== hash) {
    if (hash) due.cfg = localAt.dec + SETTLE_MS; // our own edit: once remote() takes the answers
    hash = res.hash;
  }
  return { isOn, res };
}

// The meter switched its decoder off (keys, menu) while a protocol is shown: show the list and say so, send
// nothing. Switched on, or to another protocol (the result names it): read its protocol and settings next.
// Not within SETTLE_MS of an edit (its answers may predate it). Returns whether "turned off at the meter" is
// to be said.
// A protocol the panel doesn't know (newer firmware) reads as OFF: not read again every poll.
function followMeter(isOn: boolean, prev: Decoder | null, res: DecRes | null, prot: string): boolean {
  const said = !isOn && (prev?.offAtMeter ?? false);
  if (now() - localAt.dec <= SETTLE_MS) return said;
  if (prot !== 'OFF' && !isOn) { remote('dec', { prot: 'OFF' }, true); return true; }
  if (isOn && (res ? res.protocol !== prot && decProtocol(res.protocol) : prot === 'OFF')) due.cfg = 0;
  return said;
}

// The events of `res`: the table held when it is that revision, else downloaded (the held one on failure:
// -200 busy, -230 gone answer NAN, and the next poll retries).
async function decodeTable(res: DecRes | null, held: DecTable | null): Promise<DecTable | null> {
  if (!res) return held;
  if (res.status !== 'done' || res.revision === held?.revision) return held;
  const [data] = await link.run(['DEC:DATA?'], DATA_MS);
  if (!data.bin) return held;
  const csv = text.decode(data.bin);
  return { revision: res.revision, events: parseDecCsv(csv), csv };
}

export function exportDecCsv() {
  const d = get().decoder;
  if (d?.table) downloadCsv(`decode-${d.res?.protocol ?? 'events'}`, [d.table.csv]);
}

const sameDecoder = (a: Decoder | null, b: Decoder) =>
  a?.on === b.on && a.offAtMeter === b.offAtMeter && a.table === b.table && JSON.stringify(a.res) === JSON.stringify(b.res);

// DEC:RES? (scpi/decode.cpp): status, protocol, events, lost, dropped, overflows, clipped, processed,
// samples, generation, sequence, time, origin, fingerprint, settings hash, Fs num/den, revision.
// Anything else (-230: no result) is none.
export function parseDecRes(text: string): DecRes | null {
  const f = text.split(',');
  if (f.length !== 18) return null;
  return { status: f[0], protocol: f[1], events: +f[2], lost: +f[3], dropped: +f[4], hash: f[14], revision: +f[17] };
}

// DEC:DATA? CSV: `# key=value` lines, a header row, one row per event. Columns by name: v3 (DMX512) adds
// more. Only data_ascii is quoted (RFC 4180 doubled quotes); its \xHH escapes are the meter's, kept.
// `extra`: the protocol's own columns (rw, crc_model, dmx_slots …), non-empty; not the bookkeeping ones.
const CELL = /("(?:[^"]|"")*"|[^,]*)(?:,|$)/g;
const cells = (line: string) => Array.from(line.matchAll(CELL), ([, c]) => (c.startsWith('"') ? c.slice(1, -1).replaceAll('""', '"') : c));
const KNOWN = new Set(['start_s', 'kind', 'id_hex', 'data_hex', 'data_ascii', 'flags']);
const BOOKKEEPING = new Set(['event_index', 'group', 'cont', 'group_last', 'start_sample', 'end_sample', 'end_s', 'time_ref', 'protocol', 'status', 'flags_hex', 'element_bits', 'element_count']);
export function parseDecCsv(csv: string): DecEvent[] {
  const events: DecEvent[] = [];
  let head: string[] | null = null;
  for (const line of csv.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const c = cells(line);
    if (!head) { head = c; continue; }
    const row = Object.fromEntries(head.map((name, i) => [name, c[i] ?? '']));
    const extra = Object.fromEntries(Object.entries(row).filter(([k, v]) => v && !KNOWN.has(k) && !BOOKKEEPING.has(k)));
    events.push({ start: parseFloat(row.start_s ?? ''), kind: row.kind ?? '', id: row.id_hex ?? '', hex: row.data_hex ?? '', ascii: row.data_ascii ?? '', flags: row.flags ?? '', extra });
  }
  return events;
}
