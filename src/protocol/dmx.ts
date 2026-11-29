// DMX512 (ANSI E1.11, 250 kbaud 8N2). A packet is a BREAK, the START code and up to 512 slots; the
// BREAK arrives as a SerialByte with err 'break'. RDM (E1.20) shares the line with START code 0xCC.
import type { SerialByte } from '../decode/bytes';
import { byLine, hexOf, hx, toPackets, type Draft } from './frame';
import type { Packet } from './types';

export const DMX_LINE = { baud: 250000, frame: '8N2' } as const;

const SLOTS = 512;

// E1.11 table of START codes (clause 8.5 and Annex) as far as the app names them.
const START: Record<number, string> = {
  0x00: 'Dimmer (NULL)', 0xCC: 'RDM', 0x17: 'Text', 0xCF: 'System Information', 0x91: 'Manufacturer', 0x55: 'Test',
};

// E1.20 clause 6.2: START, sub-START 0x01, message length (START through parameter data), UIDs,
// ..., command class at 20, PID at 21; then a 16-bit sum of all bytes before it, MSB first.
const RDM_CC: Record<number, string> = {
  0x10: 'Discovery', 0x11: 'Discovery response', 0x20: 'GET', 0x21: 'GET response', 0x30: 'SET', 0x31: 'SET response',
};
function rdm(v: number[]): { detail: string; check: Packet['check']; err?: string } {
  const len = v[2];
  if (v[1] !== 0x01 || len === undefined || len < 24) return { detail: hexOf(v.slice(1, 8)), check: 'bad', err: 'not an RDM message (sub-START or length)' };
  if (v.length < len + 2) return { detail: '', check: 'bad', err: `incomplete: ${v.length} of ${len + 2} bytes` };
  const uid = (p: number) => `${hx((v[p] << 8) | v[p + 1], 4)}:${v.slice(p + 2, p + 6).map((b) => hx(b)).join('')}`;
  const detail = `${RDM_CC[v[20]] ?? `class 0x${hx(v[20])}`} · PID 0x${hx((v[21] << 8) | v[22], 4)} · ${uid(9)} → ${uid(3)}`;
  const sum = v.slice(0, len).reduce((a, b) => a + b, 0) & 0xFFFF, got = (v[len] << 8) | v[len + 1];
  return sum === got ? { detail, check: 'ok' } : { detail, check: 'bad', err: `checksum 0x${hx(got, 4)}, expected 0x${hx(sum, 4)}` };
}

function describe(v: number[]): Pick<Draft, 'name' | 'detail' | 'check' | 'err'> {
  const sc = v[0], slots = v.length - 1, name = START[sc] ?? `Alternate START code 0x${hx(sc)}`;
  if (sc === 0xCC) return { name, ...rdm(v) };
  if (sc === 0x55) {
    // E1.11 test packet: 512 slots of 0x55.
    const ok = slots === SLOTS && v.slice(1).every((b) => b === 0x55);
    return { name, detail: `${slots} slots`, check: ok ? 'ok' : 'bad', ...(ok ? {} : { err: 'test packet is 512 slots of 0x55' }) };
  }
  if (sc === 0x17) {
    // ASCII text packet: page, characters per line, then text. Shown as the printable characters.
    return { name, detail: `page ${v[1] ?? '-'} · "${String.fromCharCode(...v.slice(3).filter((b) => b >= 0x20 && b < 0x7F))}"`, check: 'none' };
  }
  if (sc === 0x91 && slots >= 2) return { name, detail: `manufacturer ID 0x${hx((v[1] << 8) | v[2], 4)} · ${slots - 2} slots`, check: 'none' };
  return { name, detail: `${slots} slots`, check: 'none' };
}

// One line: packets between BREAKs. A slot received with a framing error ends its packet (E1.11
// clause 9.1: the receiver discards the rest of it); bytes after it up to the next BREAK are dropped.
type Pending = { brk: SerialByte; body: SerialByte[]; stop?: string };

function draftOf({ brk, body, stop }: Pending): { tel: SerialByte[]; drafts: Draft[] } {
  if (!body.length) return { tel: [brk], drafts: [{ from: 0, to: 1, kind: 'unknown', name: 'Break', detail: 'no START code', check: 'bad', err: stop ?? 'empty packet' }] };
  // The packet's time is its BREAK's (the refresh rate counts BREAKs); the BREAK's value is not data.
  const tel = [{ ...body[0], t: brk.t }, ...body.slice(1)], d = describe(body.map((b) => b.value));
  const errs = [stop, body.length > SLOTS + 1 && `${body.length - 1} slots, more than ${SLOTS}`, d.err].filter((e): e is string => !!e);
  return { tel, drafts: [{ from: 0, to: tel.length, kind: 'data', ...d, ...(errs.length ? { check: 'bad', err: errs.join('; ') } : {}) }] };
}

function lineDrafts(line: SerialByte[]): { tel: SerialByte[]; drafts: Draft[] }[] {
  const out: { tel: SerialByte[]; drafts: Draft[] }[] = [], lead: SerialByte[] = [];
  let cur: Pending | null = null;
  for (const b of line) {
    if (b.err === 'break') { if (cur) out.push(draftOf(cur)); cur = { brk: b, body: [] }; continue; }
    if (!cur) { lead.push(b); continue; }
    if (cur.stop) continue;
    if (b.err) cur.stop = `${b.err} error at slot ${cur.body.length}: packet ends there`;
    else cur.body.push(b);
  }
  if (cur) out.push(draftOf(cur));
  if (lead.length) out.unshift({ tel: lead, drafts: [{ from: 0, to: lead.length, kind: 'unknown', name: 'Unknown', detail: `${lead.length} bytes`, check: 'bad', err: 'no BREAK before these bytes' }] });
  return out;
}

export function parseDmx(bytes: SerialByte[]): Packet[] {
  return byLine(bytes)
    .flatMap(lineDrafts)
    .flatMap(({ tel, drafts }) => toPackets('dmx', tel, drafts))
    .sort((a, c) => a.t - c.t);
}

// The universe as the last good NULL-START packet set it. A bad one (cut short by a framing error,
// or over 512 slots) is left out, as a receiver drops it: its missing tail would otherwise show as
// changed slots. changed: slot numbers (1-based) whose value differs from the good NULL packet
// before, or that only one of the two has. rate: packets per second of any START code, from the
// BREAK times (null below two packets).
export type DmxUniverse = { slots: number[]; changed: Set<number>; count: number; rate: number | null };

export function dmxSlots(packets: Packet[]): DmxUniverse | null {
  const dmx = packets.filter((p) => p.proto === 'dmx' && p.kind === 'data');
  const nul = dmx.filter((p) => p.bytes[0] === 0x00 && p.check !== 'bad');
  const last = nul.at(-1);
  if (!last) return null;
  const slots = last.bytes.slice(1, SLOTS + 1), prev = nul.at(-2)?.bytes.slice(1, SLOTS + 1);
  const changed = new Set<number>();
  if (prev) for (let k = 0; k < Math.max(slots.length, prev.length); k++) if (slots[k] !== prev[k]) changed.add(k + 1);
  const span = dmx.length > 1 ? dmx.at(-1)!.t - dmx[0].t : 0;
  return { slots, changed, count: slots.length, rate: span > 0 ? (dmx.length - 1) / span : null };
}
