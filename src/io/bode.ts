// Bode: host-side sweep. Generator sine → DUT; CH1 = DUT input, CH2 = DUT output.
import { bodeKey } from '../bodeRefs';
import { t } from '../i18n';
import { bodeMaxHz, bodeRangeError, bodeSweepPlan, bodeTimebase, MEM_DEPTHS, reconnectMs, slopeOf, TRIG_READ_TYPES } from '../device';
import { need, qualTrig, type GenCaps } from '../caps';
import { bodeTone } from '../bodeMath';
import { extent, type Frame } from '../frame';
import { sleep } from '../link';
import type { State } from '../store';
import { ctl, errText, fail, get, link, nearest, num, on, onOff, serves, set, slowLink } from './core';
import { filesIdle } from './files';
import { readGen, SHAPE_CMD, toSine } from './gen';
import { byKey, QUAL_Q, readScopeReplies, SETTINGS_Q, STATUS_Q } from './scopeSettings';
import { fetchChannel, forgetWav, wavRun } from './scope';
import { adapter } from './adapter';

// The sweep's scope setup, whatever the scope was left at, and what each point sends. Everything these
// touch (plus the CHANn:SCAL re-ranging) must be put back by scopeRestore: scripts/check-logic.mts checks it.
// TRIG:MODE EDGE goes first (qual: FW.qualTrig): in Runt or Rise/fall a V/div or offset change moves the
// band's other level to the nearest code on the screen (firmware applyFollowing), so ranging would wreck
// the user's band; in Edge it is left alone. AC: the ZT703S sine sits on ~1.3 V DC, which would waste half
// the ADC codes. An edge at 0 V, rising, no noise reject: the AC-coupled CH1 sine crosses it every period,
// so Auto never waits out its budget. ACQ:MDEP is points per enabled channel (the firmware picks the
// smallest memory budget covering it), so it is set after both channels are on: half the smallest budget
// per channel keeps a record about the 10 divisions.
const vdivList = () => get().caps.scope.vdivMv;
export const sweepScope = (qual: boolean) => [
  ...(qual ? ['TRIG:MODE EDGE'] : []),
  'CHAN1:DISP ON', 'CHAN2:DISP ON', 'CHAN1:COUP AC', 'CHAN2:COUP AC', 'CHAN1:OFFS 0', 'CHAN2:OFFS 0',
  'ACQ:ROLL OFF', ...(adapter?.sweepDepth(get().caps.scope.depths) ?? [`ACQ:MDEP ${get().caps.scope.depths[0] / 2}`]), 'TIM:OFFS 0',
  'TRIG:EDGE:SOUR CHAN1', 'TRIG:EDGE:SLOP POS', 'TRIG:EDGE:NREJ OFF', 'TRIG:EDGE:LEV 0', 'TRIG:SWE AUTO', 'RUN',
];
// The timebase only when it moves (1-2-5 steps: every few points). Each command is a device pass, ~24 ms
// outside the held-frame window; a fresh record is waited for anyway (freshPair).
export const pointCmds = (f: number, tb: number, lastTb?: number) => [`SOUR:FREQ ${+f.toPrecision(6)}`, ...(tb === lastTb ? [] : [`TIM:SCAL ${tb}`])];

// The scope's own readback list plus run state: a new scope setting is read here too, but still needs
// its own line in scopeRestore.
const SAVE_Q = { ...SETTINGS_Q, swe: STATUS_Q.swe, stat: STATUS_Q.stat };
// mode: TRIG:MODE?, read on FW.qualTrig only ('' before).
export type Saved = Record<keyof typeof SAVE_Q, string> & { mode: string };

// Puts the scope back as it was before the sweep. Values the device didn't report are skipped.
export function scopeRestore(s: Saved): string[] {
  const n = (x: string) => (Number.isFinite(num(x)) ? +num(x).toPrecision(6) : null);
  const val = (head: string, x: string) => (n(x) === null ? [] : [`${head} ${n(x)}`]);
  const swe = s.swe.toUpperCase();
  const coup = (head: string, x: string) => { const m = x.trim().toUpperCase().match(/^(AC|DC|GND)/); return m ? [`${head} ${m[1]}`] : []; };
  // ACQ:MDEP? is the samples per enabled channel (258 048 of a 256K budget on one, 126 976 on two): back
  // to the budget, then per channel again for the channels the restore turns on.
  const chans = Math.max(1, +on(s.d1) + +on(s.d2));
  // ponytail: the two-channel MEM_DEPTHS even on a ZT702S after calibration (caps.scope.depths would change what it
  // sends); owner decides, then MEM_DEPTHS leaves device.ts.
  const mdep = n(s.mdep) === null ? null : adapter ? adapter.restoreDepth(num(s.mdep), get().caps.scope.depths) : nearest(MEM_DEPTHS, num(s.mdep) * chans) / chans;
  const depth = mdep === null ? [] : [`ACQ:MDEP ${mdep}`];
  return [
    `CHAN1:DISP ${onOff(on(s.d1))}`, `CHAN2:DISP ${onOff(on(s.d2))}`, ...coup('CHAN1:COUP', s.c1), ...coup('CHAN2:COUP', s.c2),
    ...(n(s.roll) === null ? [] : [`ACQ:ROLL ${onOff(on(s.roll))}`]), ...depth,
    ...val('CHAN1:SCAL', s.s1), ...val('CHAN2:SCAL', s.s2), ...val('CHAN1:OFFS', s.o1), ...val('CHAN2:OFFS', s.o2),
    ...val('TIM:SCAL', s.tb), ...val('TIM:OFFS', s.hoff),
    `TRIG:EDGE:SOUR CHAN${s.src.endsWith('2') ? 2 : 1}`,
    `TRIG:EDGE:SLOP ${slopeOf(s.slope)}`, `TRIG:EDGE:NREJ ${onOff(on(s.nrej))}`,
    // The raw level after the channels are back (it is in ADC codes), still in Edge; the type last, so the
    // band's other level, untouched in Edge, keeps its codes and so its voltage.
    ...val('TRIG:EDGE:LEV', s.lev), ...((TRIG_READ_TYPES as string[]).includes(s.mode.toUpperCase()) ? [`TRIG:MODE ${s.mode.toUpperCase()}`] : []),
    // Single is the SING command, never TRIG:SWE SING (see scopeRun).
    ...(swe.startsWith('SING') ? ['SING'] : [`TRIG:SWE ${swe.startsWith('NORM') ? 'NORM' : 'AUTO'}`]),
    ...(s.stat.toUpperCase().startsWith('STOP') ? ['STOP'] : []),
  ];
}

// AWG: the sweep left its table and rate alone (setup leaves AWG before any SOUR:FREQ), so selecting it is enough.
export function genRestore(g: State['gen'], gen: GenCaps) {
  if (g.shape === 'ARB') return [`OUTP ${onOff(g.out)}`, 'SOUR:FUNC ARBitrary'];
  // SOUR:FUNC is refused above the shape's limit, so bring the frequency under it first; the sweep's sine is still
  // in force, so it must fit that too (1 MHz square on a ZT703S: -222).
  const max = gen.maxHz;
  return [`OUTP ${onOff(g.out)}`, `SOUR:FREQ ${Math.min(g.freq, max[g.shape], max.SIN)}`, `SOUR:FUNC ${SHAPE_CMD[g.shape]}`, `SOUR:FREQ ${g.freq}`];
}

// Next V/div per channel: a step up when it clips (its real size is unknown), when tiny straight
// down to the first range showing it larger, else unchanged. The jump counts a reading as at least one
// ADC code (a smaller signal reads flat) and never goes where the peak would clip: a tiny signal on an
// offset would step down and up for ever.
const CLIP_DIV = 3.8, TINY_DIV = 1.5; // peak from 0 V, and peak to peak
// A channel's size in volts: peak from 0 V, peak to peak, one ADC code (`lsb`).
type Span = { peak: number; pp: number; lsb: number };
export function frameSpan(fr: Frame): Span {
  const { mn, mx } = extent(fr.volts);
  return { peak: Math.max(Math.abs(mn), Math.abs(mx)), pp: mx - mn, lsb: fr.scale?.yinc ?? 0 };
}
export function rerange(spans: Span[], vdiv: number[], probe: number[]): number[] {
  return spans.map(({ peak, pp, lsb }, i) => {
    const steps = vdivList().map((m) => (m * probe[i]) / 1000);
    const idx = steps.indexOf(nearest(steps, vdiv[i]));
    const seen = Math.max(pp, lsb);
    const lowest = () => steps.findIndex((s) => peak / s <= CLIP_DIV);
    const down = () => Math.max(0, lowest(), steps.findLastIndex((s, j) => j < idx && seen / s >= TINY_DIV));
    const want = peak / vdiv[i] > CLIP_DIV ? Math.min(steps.length - 1, idx + 1) : pp / vdiv[i] < TINY_DIV ? down() : idx;
    return want === idx ? vdiv[i] : steps[want];
  });
}

// WAV:TONE? <Hz> (bve#614): "seq,gain_dB,phase_deg,ch1_Vpp,flags,ch1_peak_codes,ch2_peak_codes", the meter's Bode fit
// over every sample pair of one record. NAN fields stay NaN; a lone NAN (no record in time, busy) is null.
type Tone = { seq: number; db: number; ph: number; flags: number; peaks: number[] };
export function parseTone(text: string): Tone | null {
  const f = text.split(',').map(num);
  return f.length < 7 ? null : { seq: f[0], db: f[1], ph: f[2], flags: f[4], peaks: [f[5], f[6]] };
}
const UNCALIBRATED = 128; // a channel's range has no calibration: no volts, so no fit (bode.cpp)
// Each channel's size from its peak codes (from its mean) and one code's volts: V/div ÷ codes a division, from CH1's
// preamble. A clip flag (1: CH1, 2: CH2) reads as clipping.
export function toneSpans(tone: Tone, vdiv: number[], perDiv: number): Span[] {
  return tone.peaks.map((pk, i) => {
    const lsb = vdiv[i] / perDiv;
    return { peak: tone.flags & (1 << i) ? Infinity : pk * lsb, pp: 2 * pk * lsb, lsb };
  });
}

// A repeated WAV:PRE? on a channel waits 1 s for a newer record, then answers NAN (-230): with
// records of a second or more that only means "not yet".
const notYet = (e: unknown) => /(preamble|tone) "NAN/.test(errText(e));

// False once Stop was clicked: the sweep winds down while `bode.running` stays true.
export const sweeping = () => !get().bode.stopping;

// The connection the sweep started on. A Disconnect + Connect (or a reconnect) inside a point's settle
// sleep would otherwise carry on, and restore, on the next session's device.
let opened = 0;
const ours = () => link.opens === opened && !link.closed;

// Over Wi-Fi / Bluetooth a reply can be lost or held up for seconds (module link stalls of 2–6 s), and the
// module can drop the socket, after which the panel reconnects to the same meter (reconnect() checks the
// serial). A sweep rides both out: its commands wait longer, a point is tried again after a lost reply, and
// after a drop the sweep takes the new connection, sends its setup again and goes on.
const POINT_TRIES = 3;
const lost = (e: unknown) => /^(timeout|disconnected|not connected)$/.test(errText(e));
export const wait = () => (slowLink() ? 8000 : 3000);

// One of the sweep's command batches: a refusal throws `what` and the device's error, a lost reply as itself.
async function send(cmds: string[], what: string) {
  const err = await ctl(cmds, wait(), true);
  if (err) throw new Error(lost(err) ? err : t('{what}: {err}', { what, err }));
}

// After a drop: true once the same meter is connected again. The sweep then holds that connection (the
// lease went with the old one). False when the panel gave up, or the user disconnected.
async function rejoin(serial: string | undefined) {
  for (const end = performance.now() + reconnectMs(link.kind) + 5000; performance.now() < end && get().link !== 'disconnected';) {
    if (get().link === 'connected' && !link.closed && link.opens !== opened) {
      if (get().idn?.serial !== serial) return false;
      opened = link.opens;
      set({ lease: 'bode' });
      forgetWav(); // a new session
      return true;
    }
    await sleep(100);
  }
  return false;
}

// Retries `read` while the device has no newer record yet; null once `until` (ms) has passed or `go` turns
// false (the user stopped the sweep: a 1 Hz point can otherwise wait minutes).
export async function untilRecord<T>(until: number, read: (timeout: number) => Promise<T>, go = sweeping): Promise<T | null> {
  while (performance.now() < until && go()) {
    try {
      return await read(Math.max(1500, until - performance.now()));
    } catch (e) {
      if (!notYet(e)) throw e;
      await link.run(['*CLS']);
    }
  }
  return null;
}

// Sequence of the newest complete record, without reading its data (PRE? leases it, SEQ? names it).
async function latestSeq(timeout: number) {
  const [pre, seq] = await wavRun(['WAV:SOUR CHAN1', 'WAV:POIN 0', 'WAV:PRE?', 'WAV:SEQ?'], timeout);
  if (!Number.isFinite(num(seq.text ?? ''))) throw new Error(`preamble "${pre.text}"`);
  return num(seq.text ?? '');
}

// CH1's newest record once its sequence is at least `min`; null at the deadline or on stop.
export async function seqAtLeast(until: number, min: number, go = sweeping) {
  for (;;) {
    const s = await untilRecord(until, latestSeq, go);
    if (s === null || s >= min) return s;
  }
}

// Over Wi-Fi / Bluetooth (~50 kB/s) two whole 32 768-sample records take ~1.3 s, past freshPair's budget, and
// points were skipped. 2048 evenly spaced samples still hold 200–500 a period (a record is 4–10 periods);
// the fit averages 16× fewer samples, so noise moves a point ~4× more (simulated, 8-bit + noise: 3 div ±0.06 dB
// ±0.4°, 1 div with 3 LSB noise ±0.6 dB ±3°; USB reads keep every sample).
const WIRELESS_BODE_PTS = 2048;
export const bodePts = () => (slowLink() ? WIRELESS_BODE_PTS : 0);

// A CH1/CH2 pair of whole records, both channels of one acquisition, from a record that started
// after now: s0 + 1 can still hold the previous setting (1 of 10 on the bench), s0 + 2 can't. Each CH1
// PRE? after the first waits for the next record, so s0 + 1 is passed without reading its data. CH2 from
// another record: CH1 again, until the budget (wireless: 4 s more for the module link's stalls).
async function freshPair(recordMs: number) {
  const until = performance.now() + (slowLink() ? 6000 : 2000) + 3 * recordMs;
  if (adapter) return adapter.freshPair(until);
  const s0 = await seqAtLeast(until, 0);
  if (s0 === null || (await seqAtLeast(until, s0 + 1)) === null) return null;
  for (;;) {
    let a: Frame | null = null;
    while (!a || a.seq < s0 + 2) {
      a = await untilRecord(until, (ms) => fetchChannel(0, bodePts(), ms, true));
      if (!a) return null;
    }
    const c = await fetchChannel(1, bodePts(), Math.max(1500, until - performance.now()), true);
    if (a.seq === c.seq) return [a, c];
  }
}

// One point. A channel that clips or is tiny is re-ranged and the point retried, up to a walk of the
// whole list (clipping goes up one step at a time). Null when no clean pair came, or it never settled.
async function measurePoint(f: number, tb: number, vdiv: number[], probe: number[]) {
  for (let attempt = 0; attempt < vdivList().length; attempt++) {
    // 32 768 per channel: a record lasts 10 × the timebase and arrives every ≤ 2 of that (ZT703S, 0.21.14).
    const pair = await freshPair(20_000 * tb);
    if (!pair) return null;
    const next = rerange(pair.map(frameSpan), vdiv, probe);
    const fix = next.flatMap((v, i) => (v !== vdiv[i] ? [`CHAN${i + 1}:SCAL ${v}`] : []));
    if (!fix.length) return bodeTone(pair[0], pair[1], f);
    await send(fix, t('range change refused'));
    next.forEach((v, i) => (vdiv[i] = v));
  }
  return null;
}

// The meter's fit from a record that started after the change (s0 + 2, as freshPair), and one code's volts on CH1
// (its preamble's yinc). Null when none came in time or the sweep stopped.
async function freshTone(f: number, tb: number) {
  const until = performance.now() + (slowLink() ? 6000 : 2000) + 3 * 20_000 * tb;
  const head = await untilRecord(until, (ms) => wavRun(['WAV:SOUR CHAN1', 'WAV:POIN 0', 'WAV:PRE?', 'WAV:SEQ?'], ms));
  const s0 = num(head?.[1].text ?? ''), yinc = num(head?.[0].text?.split(',')[7] ?? '');
  if (!Number.isFinite(s0)) return null;
  const read = async (ms: number) => {
    const [r] = await wavRun(['WAV:SNAP', `WAV:TONE? ${+f.toPrecision(6)}`], ms);
    return parseTone(r.text ?? '') ?? Promise.reject(new Error(`tone "${r.text}"`));
  };
  for (;;) {
    const tone = await untilRecord(until, read);
    if (!tone || tone.seq >= s0 + 2) return tone && { tone, yinc };
  }
}
// One point by WAV:TONE?, re-ranged like measurePoint. Null: skipped (no record in time, or the meter can't fit it:
// weak reference or CH2, no tone); 'uncalibrated': the caller measures it from records instead.
async function tonePoint(f: number, tb: number, vdiv: number[], probe: number[]) {
  for (let attempt = 0; attempt < vdivList().length; attempt++) {
    const got = await freshTone(f, tb);
    if (!got) return null;
    const { tone, yinc } = got;
    if (tone.flags & UNCALIBRATED) return 'uncalibrated' as const;
    const next = rerange(toneSpans(tone, vdiv, vdiv[0] / yinc), vdiv, probe);
    const fix = next.flatMap((v, i) => (v !== vdiv[i] ? [`CHAN${i + 1}:SCAL ${v}`] : []));
    if (!fix.length) return Number.isFinite(tone.db) && Number.isFinite(tone.ph) ? { f, db: tone.db, ph: tone.ph } : null;
    await send(fix, t('range change refused'));
    next.forEach((v, i) => (vdiv[i] = v));
  }
  return null;
}
// WAV:TONE? for this sweep: the meter lists it and no point came back uncalibrated (then records, as before).
let toneOn = false;

// Throws (ending the sweep) when the device refuses the point or the generator stopped by itself:
// the firmware halts the output on a DAC underrun (-240) and the pin then carries something else.
async function sweepPoint(f: number, vdiv: number[], probe: number[], prevF?: number) {
  const { timebases } = get().caps.scope, tb = bodeTimebase(f, timebases);
  await send(pointCmds(f, tb, prevF && bodeTimebase(prevF, timebases)), t('refused at {f} Hz', { f: Math.round(f) }));
  await sleep(Math.max(80, 5000 / f)); // settle: ≥ 5 periods
  if (!ours()) throw new Error('disconnected');
  let p = toneOn ? await tonePoint(f, tb, vdiv, probe) : 'uncalibrated';
  if (p === 'uncalibrated') { toneOn = false; p = await measurePoint(f, tb, vdiv, probe); }
  // ponytail: from the firmware source (output.cpp halt() clears what OUTP? reports); no underrun was seen
  // on 0.21.14 to confirm it on hardware.
  const [out] = await link.texts(['OUTP?'], wait());
  if (!on(out)) throw new Error(t('the generator output turned off (DAC underrun?)'));
  return p;
}

// A point, tried again after a lost reply or a drop (POINT_TRIES), the timebase sent again; after a drop
// the setup first (the meter may have restarted).
async function steadyPoint(f: number, vdiv: number[], probe: number[], prevF: number | undefined, setup: () => string[], serial?: string) {
  let resend = false;
  for (let tries = 1; ; tries++) {
    try {
      if (resend) await send(setup(), t('setup refused after reconnecting'));
      return await sweepPoint(f, vdiv, probe, tries === 1 ? prevF : undefined);
    } catch (e) {
      const dropped = !ours();
      if (!(await again(e, tries, serial))) throw e;
      resend ||= dropped;
    }
  }
}

// Whether a failed point is tried again: only a lost reply or link, while tries are left and not stopped;
// after a drop once the same meter is back.
async function again(e: unknown, tries: number, serial?: string) {
  if (!lost(e) || tries >= POINT_TRIES || !sweeping()) return false;
  return ours() || rejoin(serial);
}

// What the sweep changes, read before it starts; the trigger type only where the firmware has it.
// WAV:SEQ? first holds a record, so the reads run in the held-frame window (~1 ms each, ~42 ms without);
// the setup commands after them release it. With no newer record it waits ≤ 1 s (-230: ctl's *CLS).
export async function readSaved(qual: boolean): Promise<Saved> {
  let head = ['WAV:SEQ?'];
  if (get().caps.scope.grouped) {
    const r = await readScopeReplies(true, head); // grouped: run state is in ACQ:STAT?
    if (r?.settings) return { ...r.settings, swe: r.status.swe, stat: r.status.stat, mode: r.qual?.type ?? '' };
    head = []; // that read failed, but its WAV:SEQ? still holds the record; a second would wait ≤ 1 s for a newer one
  }
  const save = Object.values(SAVE_Q);
  const vals = (await link.texts([...head, ...save, ...(qual ? [QUAL_Q.type] : [])])).slice(head.length);
  return { ...byKey(SAVE_Q, vals), mode: qual ? vals[save.length] : '' };
}

function startError(max: number): string | null {
  const { lease, bode: b } = get();
  if (!serves('DS1052')) return t('Bode needs the scope profile.');
  if (b.running) return t('Bode: a sweep is already running.'); // also after a lost link, until it has wound down
  if (lease) return t('Bode: close the Files dialog first.');
  const bad = bodeRangeError(b.start, Math.min(b.stop, max));
  return bad && t('Bode: {problem}', { problem: bad });
}

// The result a sweep fills: the workspace's it starts on (store bode: points Sweep's, zPoints Impedance's).
const resultOf = () => bodeKey(get().workspace.bode);

export async function bodeSweep() {
  const { caps, gen: g0, bode: b } = get();
  const gen = need(caps, 'gen'), max = bodeMaxHz(gen, g0.amp);
  const refused = startError(max);
  if (refused) return fail(refused);
  const freqs = bodeSweepPlan(b, max);
  set({ lease: 'bode' });
  opened = link.opens;
  const into = resultOf(); // the tabs stay locked while the lease is held
  const ran = { start: freqs[0], stop: freqs[freqs.length - 1], n: freqs.length, ppd: b.custom ? null : b.ppd };
  get().patch('bode', { running: true, progress: 0, at: null, [into]: [], ran: { ...b.ran, [into]: ran } });
  let restore: string[] = [];
  let skipped = 0;
  const serial = get().idn?.serial;
  toneOn = caps.tone;
  try {
    await filesIdle(); // the Files view just closed: a listing may still page
    const qual = qualTrig(caps);
    const saved = await readSaved(qual);
    restore = scopeRestore(saved);
    // Both channels start at 1 V/div (× probe), not where the scope was left: on the same signal they then
    // range alike (different ranges disagree by up to 0.5 dB on a ZT703S), and from there a small signal
    // jumps straight to its range while a clipping one climbs a step per record.
    const probe = [num(saved.p1) || 1, num(saved.p2) || 1];
    const vdiv = probe.map((p) => nearest(vdivList().map((m) => (m * p) / 1000), p));
    forgetWav();
    // From AWG a first SOUR:FREQ would set AWG's rate (-221 with no table): toSine leaves it first.
    const sine = toSine(g0.shape, gen, freqs[0]);
    const setup = () => [...sine, 'OUTP ON', ...sweepScope(qual), `CHAN1:SCAL ${vdiv[0]}`, `CHAN2:SCAL ${vdiv[1]}`];
    await send(setup(), t('setup refused'));
    for (let k = 0; k < freqs.length && sweeping(); k++) {
      get().patch('bode', { at: freqs[k] });
      const p = await steadyPoint(freqs[k], vdiv, probe, freqs[k - 1], setup, serial);
      if (p) get().patch('bode', { [into]: [...get().bode[into], p] });
      else if (sweeping()) skipped++;
      get().patch('bode', { progress: (k + 1) / freqs.length });
    }
  } catch (e) {
    if (ours()) fail(t('Bode sweep stopped: {err}', { err: errText(e) }));
  } finally {
    await endSweep(g0, gen, restore, serial);
  }
  if (skipped && ours()) fail(t('Bode: {n} point(s) skipped: no clean CH1/CH2 frame pair, or the range never settled.', { n: skipped }));
}

// Puts the device back (on the sweep's connection, or after a drop the same meter's next one), then lets go
// of the panel and the lease.
async function endSweep(g0: State['gen'], gen: GenCaps, restore: string[], serial?: string) {
  get().patch('bode', { at: null });
  if (!ours()) await rejoin(serial);
  if (ours()) {
    await ctl(genRestore(g0, gen), wait());
    await putScopeBack(restore, wait());
    await readGen();
  }
  get().patch('bode', { running: false, stopping: false });
  if (get().lease === 'bode') set({ lease: null }); // already gone with a lost connection
}

// Sends scopeRestore's commands. The level on its own: the meter takes it only if it fits the trigger channel's
// ADC codes at the restored V/div, offset and probe, and one it reported before can fail that (×10 probes, bench
// 2026-12-12: 7.3625 V read, -222 on writing it back). Refused: said plainly, the rest still restored.
export async function putScopeBack(restore: string[], timeout: number) {
  await link.run(['WAV:SNAP'], timeout).catch(() => {});
  const at = restore.findIndex((c) => c.startsWith('TRIG:EDGE:LEV '));
  const level = at < 0 ? [] : [restore[at]], rest = at < 0 ? [] : restore.slice(at + 1);
  await ctl(at < 0 ? restore : restore.slice(0, at), timeout);
  const err = level.length ? await ctl(level, timeout, true) : null;
  if (err && !lost(err)) fail(t('Trigger level {level} V not restored: the meter refuses it at the restored V/div and offset.', { level: level[0].split(' ')[1] }));
  if (rest.length) await ctl(rest, timeout);
}

// Only asks: `running` keeps the Bode panel locked, and the lease the mode tabs and Files, until the device is restored.
export const bodeStop = () => get().patch('bode', { stopping: true });
