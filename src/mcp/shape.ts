// What the agent tools read and write, shaped for JSON: scope settings in seconds and volts (the store
// keeps indices and mV), capture summaries with min/max-decimated points, meter statistics. Pure, so
// scripts/check-logic.mts covers it; src/mcp/bridge.ts does the device side.
import { fwHas, PROBES, TIMEBASES, VDIV_MV } from '../device';
import { extent, type Frame, type Meas } from '../dsp';
import { decimate, Recording } from '../recording';
import type { State } from '../store';
import type { Args } from './tools';

type Scope = State['scope'];

const nearestIdx = (list: readonly number[], v: number) =>
  list.reduce((b, x, i) => (Math.abs(Math.log(x / v)) < Math.abs(Math.log(list[b] / v)) ? i : b), 0);
const round = (v: number) => +v.toPrecision(6);

export function scopeView(s: Scope, status: State['scopeStatus']) {
  return {
    timebase_s: TIMEBASES[s.tb], offset_s: s.hoff, sweep: s.sweep, memory_depth: s.mdepth, roll: s.roll,
    channels: s.ch.map((c, i) => ({ channel: i + 1, on: c.on, coupling: c.coup, probe: c.probe, vdiv_v: round((c.vdivMv * c.probe) / 1000), offset_div: c.offsetDiv })),
    trigger: { type: s.trig.type, source: s.trig.src, slope: s.trig.slope, level_v: s.trig.level, pos_pct: s.trig.pos },
    status: { state: status.stat, sample_rate: status.srate },
  };
}

type ScopeEdit = { scope: Scope; notes: string[] } | { error: string };

// The channel part of a scope_settings set: V/div snaps to the firmware's steps at the input (mV,
// before the probe), so the note says what was applied.
function channelEdit(s: Scope, a: Args, notes: string[]): Scope['ch'] {
  const i = ((a.channel as number | undefined) ?? 1) - 1, c = { ...s.ch[i] };
  if (a.channel_on !== undefined) c.on = a.channel_on as boolean;
  if (a.coupling !== undefined) c.coup = a.coupling as 'DC' | 'AC';
  if (a.probe !== undefined) c.probe = PROBES[nearestIdx(PROBES, a.probe as number)];
  if (a.offset_div !== undefined) c.offsetDiv = a.offset_div as number;
  if (a.vdiv_v !== undefined) {
    const want = ((a.vdiv_v as number) * 1000) / c.probe;
    c.vdivMv = VDIV_MV[nearestIdx(VDIV_MV, want)];
    const got = round((c.vdivMv * c.probe) / 1000);
    if (got !== a.vdiv_v) notes.push(`CH${i + 1} V/div ${a.vdiv_v} V snapped to ${got} V`);
  }
  const ch = [...s.ch] as Scope['ch'];
  ch[i] = c;
  return ch;
}

const CHANNEL_ARGS = ['channel_on', 'coupling', 'probe', 'offset_div', 'vdiv_v'];

// scope_settings set: the store slice to patch (src/io/index.ts sends the diff), or why not.
export function scopeEdit(s: Scope, a: Args, fw: string | undefined): ScopeEdit {
  const notes: string[] = [];
  if (a.trigger_type !== undefined && a.trigger_type !== 'EDGE' && !fwHas(fw, 'qualTrig')) return { error: 'Pulse, Runt and Rise/fall triggers need OpenOSC 0.21.19 or newer' };
  if ((a.vdiv_v as number | undefined) === 0) return { error: 'vdiv_v must be above 0' };
  let tb = s.tb;
  if (a.timebase_s !== undefined) {
    tb = nearestIdx(TIMEBASES, a.timebase_s as number);
    if (TIMEBASES[tb] !== a.timebase_s) notes.push(`timebase ${a.timebase_s} s snapped to ${TIMEBASES[tb]} s`);
  }
  const ch = CHANNEL_ARGS.some((k) => a[k] !== undefined) ? channelEdit(s, a, notes) : s.ch;
  const trig = { ...s.trig };
  if (a.trigger_type !== undefined) trig.type = a.trigger_type as Scope['trig']['type'];
  if (a.trigger_source !== undefined) trig.src = a.trigger_source as 1 | 2;
  if (a.trigger_slope !== undefined) trig.slope = a.trigger_slope as 'POS' | 'NEG';
  if (a.trigger_level_v !== undefined) trig.level = a.trigger_level_v as number;
  if (a.trigger_pos_pct !== undefined) trig.pos = a.trigger_pos_pct as number;
  return {
    scope: { ...s, tb, ch, trig, hoff: (a.offset_s as number | undefined) ?? s.hoff, sweep: (a.sweep as Scope['sweep'] | undefined) ?? s.sweep },
    notes,
  };
}

// The queries that read back what a scope_settings set may have changed.
export const SCOPE_READBACK = [
  'TIM:SCAL?', 'TIM:OFFS?', 'TRIG:SWE?', 'TRIG:EDGE:SOUR?', 'TRIG:EDGE:SLOP?', 'TRIG:EDGE:LEV?', 'TRIG:POS?',
  'CHAN1:DISP?', 'CHAN1:COUP?', 'CHAN1:PROB?', 'CHAN1:SCAL?', 'CHAN1:OFFS?',
  'CHAN2:DISP?', 'CHAN2:COUP?', 'CHAN2:PROB?', 'CHAN2:SCAL?', 'CHAN2:OFFS?',
];

// A range by its maximum: the listed one nearest on a log scale. Null when the device lists none.
export function rangeIndex(ranges: number[], max: number): number | null {
  if (!ranges.length || !(max > 0)) return null;
  return nearestIdx(ranges, max);
}

// One channel of a record: its numbers, and at most `points` of it (per column the min and the max,
// via the DMM trend's decimate, so a narrow pulse survives).
export function frameSummary(f: Frame, points: number) {
  const n = f.volts.length, { mn, mx } = extent(f.volts);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += f.volts[i];
  const out = {
    channel: f.ch + 1, samples: n, interval_s: f.xinc, sample_rate: f.xinc > 0 ? round(1 / f.xinc) : NaN, start_s: f.xorig,
    min_v: mn, max_v: mx, vpp_v: mx - mn, mean_v: n ? sum / n : NaN,
  };
  return points > 0 ? { ...out, points: downsample(f, points) } : out;
}

export function downsample(f: Frame, points: number): { t: number[]; v: number[] } {
  const n = f.volts.length;
  if (n <= points) return { t: Array.from({ length: n }, (_, i) => f.xorig + i * f.xinc), v: Array.from(f.volts) };
  const rec = new Recording();
  for (let i = 0; i < n; i++) rec.push(f.xorig + i * f.xinc, f.volts[i]);
  // Two points a column (its min and its max): half as many columns as points.
  const tr = decimate(rec, f.xorig, f.xorig + (n - 1) * f.xinc, Math.max(1, Math.floor(points / 2)));
  return { t: tr.t.slice(0, points), v: (tr.v as number[]).slice(0, points) };
}

// WAV:MEAS? fields as JSON; NaN (the firmware's NAN, unknown) becomes null.
export function measView(m: Meas) {
  const n = (v: number) => (Number.isFinite(v) ? v : null);
  return {
    freq_hz: n(m.freq), period_s: n(m.period), vpp_v: n(m.vpp), rms_v: n(m.rms), ac_rms_v: n(m.acRms), mean_v: n(m.mean),
    min_v: n(m.min), max_v: n(m.max), duty_pct: n(m.duty), amplitude_v: n(m.amp), top_v: n(m.top), base_v: n(m.base),
    rising_edges: n(m.edges), clipped: m.clipped, frequency_source: m.src,
  };
}

export type Sample = { t: number; v: number | null };

// A dmm_log's numbers: OL and blank readings (null) count as samples, not as values.
export function logStats(samples: Sample[]) {
  const v = samples.map((s) => s.v).filter((x): x is number => x !== null);
  const mean = v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
  const sd = v.length ? Math.sqrt(v.reduce((a, b) => a + (b - mean) ** 2, 0) / v.length) : NaN;
  return { n: samples.length, valid: v.length, overload_or_blank: samples.length - v.length, mean, min: v.length ? Math.min(...v) : NaN, max: v.length ? Math.max(...v) : NaN, std: sd };
}

// When a dmm_log is done: enough readings, or its time is up.
export const logDone = (a: { count?: number; duration_s?: number }, n: number, elapsedS: number) =>
  (a.count !== undefined && n >= a.count) || elapsedS >= (a.duration_s ?? Infinity);

// Base64 of bytes without building one huge string argument list (a 4 MB file has 4 M bytes).
export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
