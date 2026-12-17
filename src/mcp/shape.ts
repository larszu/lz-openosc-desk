// What the agent tools read and write, shaped for JSON: scope settings in seconds and volts (the store
// keeps indices and mV), capture summaries with min/max-decimated points, meter statistics. Pure, so
// scripts/check-logic.mts covers it; src/mcp/bridge.ts does the device side.
import { clippedOf, HARMONIC_NOTE, type Harmonics } from '../analysis/harmonics';
import { LTC_NOTE, type Ltc } from '../analysis/ltc';
import { RIPPLE_AC_HINT, type Ripple } from '../analysis/ripple';
import type { SerialByte } from '../decode/bytes';
import { diagnoseWiring, needsDiagnosis, type Fix } from '../decode/diagnose';
import { autoBaud, autoLevels, fmtByte, levels, type Level, type LineResult, type LineSource, type UartCfg } from '../decode/uart';
import { FW, fwHas, probesFor, TIMEBASES, VDIV_MV, type FwFeature } from '../device';
import {
  extent, fftNotes, fftNoteText, fftSpanHz, findPeak, MIN_FFT_SAMPLES, peakIn, spectrumOf,
  type FftSpan, type FftWindow, type Frame, type Meas, type Spectrum,
} from '../dsp';
import { fromCapture } from '../protocol/capture';
import { identifyProtocol } from '../protocol/identify';
import { interpret, PROTOCOLS } from '../protocol/index';
import type { Packet, ProtoId } from '../protocol/types';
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
function channelEdit(s: Scope, a: Args, notes: string[], fw: string | undefined): Scope['ch'] {
  const i = ((a.channel as number | undefined) ?? 1) - 1, c = { ...s.ch[i] };
  if (a.channel_on !== undefined) c.on = a.channel_on as boolean;
  if (a.coupling !== undefined) c.coup = a.coupling as 'DC' | 'AC';
  if (a.probe !== undefined) { const probes = probesFor(fw); c.probe = probes[nearestIdx(probes, a.probe as number)]; }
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
  const ch = CHANNEL_ARGS.some((k) => a[k] !== undefined) ? channelEdit(s, a, notes, fw) : s.ch;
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

// ---------------------------------------------------------------- identify

type IdentifyState = Pick<State, 'link' | 'model' | 'profile' | 'mode' | 'remote' | 'idn'>;
const NO_LINK_HINT = 'Connect the device in the app (Connect button) first.';
const SWITCHING_HINT = 'The device is switching profile (USB re-enumerates): call identify again in a few seconds.';

// identify's answer. Without a live link the store still holds its defaults (ZT703S, DS1052) and the
// last session's *IDN?: an agent would read those as a connected scope (#111), so they become null and
// the previous device, if any, is named last_seen. idn: this call's *IDN? reply.
export function identifyResult(s: IdentifyState, connected: boolean, idn: string | null) {
  if (!connected) {
    const last = s.idn ? { last_seen: { model: s.model, serial: s.idn.serial, firmware: s.idn.fw } } : {};
    return {
      link: s.link, idn: null, model: null, serial: null, firmware: null, profile: null,
      instrument: null, view: s.mode, remote: s.remote, features: null, ...last,
      hint: s.link === 'switching' ? SWITCHING_HINT : NO_LINK_HINT,
    };
  }
  const fw = s.idn?.fw;
  const features = Object.fromEntries((Object.keys(FW) as FwFeature[]).filter((f) => f !== 'min').map((f) => [f, fwHas(fw, f)]));
  return {
    link: s.link, idn, model: s.model, serial: s.idn?.serial ?? null, firmware: fw ?? null, profile: s.profile,
    instrument: s.profile === 'DS1052' ? 'scope' : 'dmm', view: s.mode, remote: s.remote, features,
  };
}

// ---------------------------------------------------------------- fft

// dBV rms of a bin's peak volts, as the FFT panel's default scale shows it.
const dbv = (amp: number) => +(20 * Math.log10(amp / Math.SQRT2 + 1e-12)).toFixed(2);
const finite = (v: number) => (Number.isFinite(v) ? v : null);

// The n highest local maxima (bin 0, the DC leftover, left out), each refined like the panel's peak and
// at least minSepBins from every higher one: one component's window lobe counts once.
export function topPeaks(amp: Float32Array, binHz: number, n: number, minSepBins: number): { hz: number; amp: number }[] {
  const maxima: number[] = [];
  for (let k = 1; k < amp.length; k++) if (amp[k] > 0 && amp[k] >= amp[k - 1] && amp[k] >= (amp[k + 1] ?? 0)) maxima.push(k);
  maxima.sort((a, b) => amp[b] - amp[a]);
  const kept: number[] = [];
  for (const k of maxima) {
    if (kept.length >= n) break;
    if (kept.every((j) => Math.abs(j - k) >= minSepBins)) kept.push(k);
  }
  return kept.map((k) => { const p = peakIn(amp, k, k)!; return { hz: p.bin * binHz, amp: p.amp }; });
}

// The spectrum up to spanHz in at most `cols` columns, each the highest bin in it so a narrow peak
// survives (as the panel draws it). hz is that bin's frequency.
export function spectrumColumns(s: Spectrum, spanHz: number, cols: number): { hz: number[]; dbv: number[] } {
  const last = Math.min(s.amp.length - 1, Math.floor(spanHz / s.binHz)), per = Math.max(1, Math.ceil(last / cols));
  const hz: number[] = [], db: number[] = [];
  for (let from = 1; from <= last; from += per) {
    let best = from;
    for (let k = from + 1; k < Math.min(from + per, last + 1); k++) if (s.amp[k] > s.amp[best]) best = k;
    hz.push(best * s.binHz);
    db.push(dbv(s.amp[best]));
  }
  return { hz, dbv: db };
}

// One component's lobe in zero-padded bins: three resolutions (Blackman's half lobe) apart.
const LOBE_RES = 3;
type FftOpts = { win: FftWindow; span: FftSpan; vdiv: number; peaks: number; points: number };

// The fft tool's answer for one channel of a record: what the FFT panel shows, as numbers.
export function fftView(f: Frame, o: FftOpts) {
  const samples = f.volts.length;
  if (samples < MIN_FFT_SAMPLES) return { error: fftNoteText('few', samples, samples) };
  const s = spectrumOf(f, o.win), spanHz = fftSpanHz(s, o.span), peak = findPeak(s, o.vdiv, o.win), { mn, mx } = extent(f.volts);
  const screen = f.screen ?? samples;
  const ids = fftNotes({ samples, screen, clipped: clippedOf(f), swing: mx - mn, vdiv: o.vdiv, peak, spanHz, wireless: false, thd: null });
  const sep = Math.max(1, Math.round((LOBE_RES * s.resHz) / s.binHz));
  return {
    channel: f.ch + 1, window: o.win, samples, sample_rate: round(1 / f.xinc), unit: 'dBV rms',
    bin_hz: s.binHz, res_hz: s.resHz, span_hz: spanHz, top_hz: s.topHz,
    peak: peak.withheld === null
      ? { hz: peak.hz, dbv: dbv(peak.amp), amplitude_v: peak.amp, approx_hz: peak.approxHz, approx_level: peak.approxLevel }
      : { withheld: peak.withheld },
    peaks: topPeaks(s.amp, s.binHz, o.peaks, sep).map((p) => ({ hz: p.hz, dbv: dbv(p.amp), amplitude_v: p.amp })),
    notes: ids.map((id) => fftNoteText(id, samples, screen)),
    spectrum: o.points > 0 ? spectrumColumns(s, spanHz, o.points) : undefined,
  };
}

// ---------------------------------------------------------------- analyses

export function harmonicsView(h: Harmonics) {
  return {
    fundamental_hz: h.f0, amplitude_v: h.a1,
    thd_pct: finite(h.thdPct), thd_db: finite(h.thdDb), thdn_pct: finite(h.thdnPct), sinad_db: finite(h.sinadDb), enob: finite(h.enob),
    sfdr_db: finite(h.sfdrDb), spur_hz: h.spurHz,
    harmonics: h.rows.map((r) => ({ k: r.k, hz: r.hz, amplitude_v: r.amp, dbc: r.k === 1 ? 0 : finite(r.dBc) })),
    notes: h.notes.map((n) => HARMONIC_NOTE[n]),
  };
}

export function rippleView(r: Ripple, ac: boolean) {
  return {
    mean_v: ac ? null : r.mean, ac_coupled: ac, pp_v: r.pp, rms_v: r.rms, rms_pct: r.rmsPct, dominant_hz: r.dominantHz,
    notes: r.acHint ? [RIPPLE_AC_HINT] : [],
  };
}

// A long LTC record holds hundreds of frames: the first and the last LTC_KEEP, with the count between.
const LTC_KEEP = 50;
export function ltcView(l: Ltc) {
  const n = l.frames.length, cut = n > 2 * LTC_KEEP;
  return {
    frames_total: n, fps: l.fps, fps_label: l.fpsLabel, bit_rate: l.bitRate, samples_per_cell: l.samplesPerCell, direction: l.direction,
    continuity_errors: l.frames.filter((x) => !x.cont).length, bad_frames: l.frames.filter((x) => !x.ok).length,
    note: l.note ? LTC_NOTE[l.note] : null,
    frames: cut ? [...l.frames.slice(0, LTC_KEEP), ...l.frames.slice(-LTC_KEEP)] : l.frames,
    ...(cut ? { omitted: n - 2 * LTC_KEEP, omitted_after: LTC_KEEP } : {}),
  };
}

// ---------------------------------------------------------------- decode_uart

const PARITY: Record<string, UartCfg['parity']> = { none: 'N', even: 'E', odd: 'O' };
type LineCfg = Omit<UartCfg, 'threshold' | 'hysteresis'>;

// decode_uart's arguments as the host decoder's settings, with its defaults (8N1, idle high). baud: the
// rate to decode at, already measured when the agent asked for auto.
export function uartCfgFromArgs(a: Args, baud: number): LineCfg {
  return {
    baud, bits: ((a.bits as number | undefined) ?? 8) as UartCfg['bits'], parity: PARITY[(a.parity as string | undefined) ?? 'none'],
    stop: ((a.stop as number | undefined) ?? 1) as UartCfg['stop'], inverted: a.inverted === true,
  };
}

// The rate to decode at: the agent's, or measured as the panel's Auto button does. The panel measures the
// first line only; an agent cannot see that CH1 sits idle while CH2 talks, so the first line with
// enough edges counts.
export function uartBaud(a: Args, sources: LineSource[]): { baud: number } | { baud: number; measured: number; measured_on: string } | { error: string } {
  if (a.baud !== undefined && a.baud !== 'auto') return { baud: a.baud as number };
  for (const src of sources) {
    const lv = lineLevel(src.volts, a) ?? autoLevels(src.volts);
    const got = autoBaud(levels(src.volts, lv.threshold, lv.hysteresis, a.inverted === true), src.dt);
    if (got) return { baud: got.baud, measured: Math.round(got.measured), measured_on: src.line };
  }
  return { error: `Auto baud: too few edges on ${sources.map((s) => s.line).join(' or ')}. Give baud, or check the source and that the line carries traffic.` };
}

// A line's level: Auto (null) unless the agent gave one; a missing half comes from the signal.
export function lineLevel(volts: ArrayLike<number>, a: Args): Level | null {
  if (a.threshold_v === undefined && a.hysteresis_v === undefined) return null;
  const auto = autoLevels(volts);
  return { threshold: (a.threshold_v as number | undefined) ?? auto.threshold, hysteresis: (a.hysteresis_v as number | undefined) ?? auto.hysteresis };
}

const hex = (bytes: number[]) => bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ');

// The fix in decode_uart's own argument names, so an agent can pass it straight back.
const PARITY_ARG = { N: 'none', E: 'even', O: 'odd' } as const;
const fixArgs = ({ parity, ...rest }: Fix) => ({ ...rest, ...(parity ? { parity: PARITY_ARG[parity] } : {}) });

// decode_uart's wiring diagnosis, only when the decode looks wrong (many line errors, or Identify
// cannot place the bytes); undefined otherwise, so a clean decode's answer is unchanged.
export function diagnosisView(lines: LineResult[], sources: LineSource[], cfg: LineCfg, lv: Record<string, Level | null>) {
  if (!needsDiagnosis(lines, identifyProtocol(lines.flatMap((l) => l.bytes), cfg.baud))) return undefined;
  const d = diagnoseWiring(sources, cfg, lv);
  if (!d) return { diagnosis: null, diagnosis_reason: 'No wiring change (polarity, baud, framing) decodes this record cleanly' };
  return {
    diagnosis: {
      text: d.text, fix: fixArgs(d.fix), framing_before: d.framingBefore, framing_after: d.framingAfter, ...(d.protocol ? { protocol: d.protocol } : {}),
    },
  };
}

export function lineView(r: LineResult, bits: number, max: number) {
  return {
    line: r.line, bytes_total: r.bytes.length, errors: r.errors, note: r.note, samples_per_bit: +r.spb.toFixed(2),
    level: r.level, auto_level: r.auto, record_s: r.duration,
    bytes: r.bytes.slice(0, max).map((b) => ({ t: b.t, hex: fmtByte(b.value, bits, false), ...(b.err ? { err: b.err } : {}) })),
  };
}

// Telegrams, at most `max` of them, with their total.
export function packetsView(packets: Packet[], max: number) {
  return {
    total: packets.length,
    packets: packets.slice(0, max).map((k) => ({
      t: k.t, line: k.line, kind: k.kind, name: k.name, detail: k.detail, check: k.check, ...(k.err ? { err: k.err } : {}), bytes: hex(k.bytes),
    })),
  };
}

// ---------------------------------------------------------------- open_capture

const PACKETS_MAX = 500;
const isProto = (p: string | undefined): p is ProtoId => p === 'tsl4' || PROTOCOLS.some((x) => x.id === p);

// A byte capture file (src/protocol/capture.ts) read back: its header, the bytes per line and, with a
// protocol (the argument, else the one the file names), the telegrams at the file's line rate.
export function captureView(text: string, name: string, protocol?: string) {
  const c = fromCapture(text.replace(/^\uFEFF/, ''));
  if ('error' in c) return c;
  const proto = protocol ?? c.meta.protocol;
  const baud = c.meta.lines.find((l) => l.baud)?.baud;
  const perLine = Object.fromEntries(c.meta.lines.map((l) => [l.name, c.bytes.filter((b: SerialByte) => b.line === l.name).length]));
  const base = { name, meta: c.meta, bytes: c.bytes.length, bytes_per_line: perLine };
  if (proto === undefined) return { ...base, protocol: null, note: 'The file names no protocol: call again with protocol to read its telegrams.' };
  if (!isProto(proto)) return { error: `Unknown protocol "${proto}": one of ${PROTOCOLS.map((p) => p.id).join(', ')}` };
  return { ...base, protocol: proto, ...packetsView(interpret(proto, c.bytes, baud), PACKETS_MAX) };
}
