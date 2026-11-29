// DMX512 slot watch: chosen slots over time, one point per NULL-START packet, and the glitches a
// fixture would show from them (a one-packet flash, a level that dithers by one, a 16-bit value
// whose two halves arrived in different packets).
import { PASTE_LINE } from './hex';
import type { Packet } from './types';

const SLOTS = 512;
// More traces than this are unreadable in one chart and the palette runs out.
export const WATCH_MAX = 8;

// pair: slot is the coarse byte and slot+1 the fine one (the usual 16-bit pan/tilt/dimmer layout),
// v = coarse*256 + fine. v is null where a packet did not carry the slot: a short packet is legal
// (E1.11 lets a controller send fewer than 512 slots), so a gap there is not a zero.
export type DmxWatchSeries = { slot: number; pair?: boolean; t: number[]; v: (number | null)[] };

// t is the packet's BREAK time in seconds, or the packet's index when the packets were pasted
// (untimed): pasted hex carries part numbers, not times. line: the one decoded line watched;
// others: how many further lines carried level packets and were left out.
export type DmxWatch = { t: number[]; untimed: boolean; line?: string; others: number; series: DmxWatchSeries[] };

// Only what a dimmer reads: NULL START (0x00) and not cut short or over 512 slots. Alternate START
// codes (RDM, text, test, manufacturer) carry no levels, and a receiver discards a bad packet
// (same rule as dmxSlots), so neither may show as a level step.
const levelPackets = (packets: Packet[]) =>
  packets.filter((p) => p.proto === 'dmx' && p.kind === 'data' && p.bytes[0] === 0x00 && p.check !== 'bad');

const inRange = (n: number) => Number.isInteger(n) && n >= 1 && n <= SLOTS;

// The watched entries in order, each slot once, out-of-range ones dropped, capped at WATCH_MAX. A
// pair on slot 512 has no fine slot, so it is watched as a plain slot.
function entries(slots: number[], pairs: Set<number>): { slot: number; pair: boolean }[] {
  const seen = new Set<number>(), out: { slot: number; pair: boolean }[] = [];
  for (const slot of slots) {
    if (!inRange(slot) || seen.has(slot) || out.length >= WATCH_MAX) continue;
    seen.add(slot);
    out.push({ slot, pair: pairs.has(slot) && slot < SLOTS });
  }
  return out;
}

// bytes[0] is the START code, so slot n is bytes[n].
function valueOf(bytes: number[], slot: number, pair: boolean): number | null {
  const c = bytes[slot];
  if (c === undefined) return null;
  if (!pair) return c;
  const f = bytes[slot + 1];
  return f === undefined ? null : c * 256 + f;
}

// One line only: two decoded lines are two universes, and parseDmx lists them line after line, so
// mixing them would interleave unrelated levels (a spike on every packet) and run the time axis
// backwards at the seam. The watched line is the one of the newest level packet, the packet the
// slot grid shows.
export function dmxWatch(packets: Packet[], slots: number[], pairs: Set<number>): DmxWatch {
  const all = levelPackets(packets), line = all.reduce<Packet | undefined>((m, p) => (!m || p.t >= m.t ? p : m), undefined)?.line;
  const kept = all.filter((p) => p.line === line);
  const others = new Set(all.map((p) => p.line)).size - (line === undefined ? 0 : 1);
  const untimed = kept.some((p) => p.line === PASTE_LINE);
  const t = kept.map((p, i) => (untimed ? i : p.t));
  const series = entries(slots, pairs).map(({ slot, pair }) => ({
    slot, ...(pair ? { pair } : {}), t, v: kept.map((p) => valueOf(p.bytes, slot, pair)),
  }));
  return { t, untimed, ...(line === undefined ? {} : { line }), others, series };
}

export type DmxGlitchKind = 'spike' | 'jitter' | 'pairWrap';
// i: index into the series' points; t: that point's time (or index when untimed).
export type DmxGlitch = { slot: number; i: number; t: number; kind: DmxGlitchKind; reason: string };

const num = (v: number | null | undefined): v is number => typeof v === 'number';

// Every point with both neighbours carried: the window spikes and pair wraps are judged in.
function triples(s: DmxWatchSeries): { i: number; a: number; b: number; c: number }[] {
  const out: { i: number; a: number; b: number; c: number }[] = [];
  for (let i = 1; i < s.v.length - 1; i++) {
    const a = s.v[i - 1], b = s.v[i], c = s.v[i + 1];
    if (num(a) && num(b) && num(c)) out.push({ i, a, b, c });
  }
  return out;
}

// A value that is off for exactly one packet while both neighbours agree: a fixture flashes for one
// refresh. A real step (10 10 50 50) has unequal neighbours around it and is not flagged.
function spikes(s: DmxWatchSeries, skipOne: boolean): DmxGlitch[] {
  return triples(s)
    // A ±1 dither is reported once as jitter, not as a spike on every toggle.
    .filter(({ a, b, c }) => a === c && b !== a && !(skipOne && Math.abs(b - a) === 1))
    .map(({ i, a, b }) => ({ slot: s.slot, i, t: s.t[i], kind: 'spike', reason: `one packet at ${b}, ${a} before and after` }));
}

// Jitter rule: over the carried values, every change is exactly ±1, there are at least two such
// changes, and the values only ever take two neighbouring levels (max − min = 1). That is a level
// meant to be static but dithering (a fader on the edge of a step, a console's noisy ADC). A ramp
// (10 11 12 13) also steps by 1, but walks across more than two levels, so it is not jitter.
// Flagged once, at the first toggle.
function jitter(s: DmxWatchSeries): DmxGlitch | null {
  const vals = s.v.map((v, i) => ({ v, i })).filter((p): p is { v: number; i: number } => num(p.v));
  const steps = vals.slice(1).map((p, k) => ({ d: p.v - vals[k].v, i: p.i })).filter((x) => x.d !== 0);
  if (steps.length < 2 || !steps.every((x) => Math.abs(x.d) === 1)) return null;
  const lo = Math.min(...vals.map((p) => p.v)), hi = Math.max(...vals.map((p) => p.v));
  if (hi - lo !== 1) return null;
  const i = steps[0].i;
  return { slot: s.slot, i, t: s.t[i], kind: 'jitter', reason: `toggles between ${lo} and ${hi} (${steps.length} steps of ±1)` };
}

// A 16-bit value split across two packets: the fine byte already wrapped (|step| > 128, e.g. 0xFF →
// 0x00) while the coarse byte still holds its old value, and the next packet's coarse step (+1 after
// a downward wrap, −1 after an upward one) completes it. The intermediate packet is a jump of
// almost 256 fine steps on a moving head; a controller that writes both bytes before the packet
// goes out never sends it.
const splitCarry = ({ a, b, c }: { a: number; b: number; c: number }) => {
  const df = (b & 0xFF) - (a & 0xFF);
  return a >> 8 === b >> 8 && Math.abs(df) > 128 && (c >> 8) - (b >> 8) === (df < 0 ? 1 : -1);
};

function pairWraps(s: DmxWatchSeries): DmxGlitch[] {
  return triples(s)
    .filter(splitCarry)
    .map(({ i, a, b, c }) => ({ slot: s.slot, i, t: s.t[i], kind: 'pairWrap', reason: `fine wrapped before coarse: ${a} → ${b} → ${c} (16-bit value split across packets)` }));
}

export function dmxGlitches(series: DmxWatchSeries[]): DmxGlitch[] {
  return series
    .flatMap((s) => {
      const j = jitter(s);
      return [...spikes(s, !!j), ...(j ? [j] : []), ...(s.pair ? pairWraps(s) : [])];
    })
    .sort((a, b) => a.i - b.i || a.slot - b.slot);
}
