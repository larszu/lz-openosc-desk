// The Scope calibration dialog's device side: the meter's own SYST:CAL procedures followed through
// SYST:CAL:STAT?, and the panel's before/after readings. index.ts holds the lease ('cal') from open to close, so
// nothing else talks to the meter meanwhile: a waveform read pending while a run holds the scope stalls the
// meter's one-command queue.
import { CAL_NONE, CAL_RESULTS, cellKey, frameMean, gainBefore, parseCalGain, parseCalStat, type CalRun, type CalStat, type CalView, type GainResult, type ZeroResult } from '../cal';
import { fwHas, MODELS, oneInput, VDIV_MV } from '../device';
import type { Frame } from '../frame';
import { fmtVolt } from '../format';
import { t } from '../i18n';
import { sleep } from '../link';
import { putScopeBack, readSaved, scopeRestore, seqAtLeast, untilRecord, type Saved } from './bode';
import { ctl, errText, fail, get, link, num, on, set } from './core';
import { fetchChannel, forgetWav } from './scope';

const wait = () => (link.kind === 'usb' ? 3000 : 8000);
const POLL_MS = 250;
const READ_PTS = 4096; // samples a channel for a mean: a quick read over Bluetooth, noise still < 0.1 % of a span
let remoteWas = false;
let saveRefused = false;
let active: Promise<void> = Promise.resolve();
let checkGo: ((go: boolean) => void) | null = null; // the after-check waits for the grounded tip (calCheck)
const isOpen = () => get().lease === 'cal' && !link.closed;
const chans = (): (0 | 1)[] => (oneInput(get().model) ? [0] : [0, 1]);

const patchCal = (p: Partial<CalView>) => set({ cal: { ...get().cal, ...p } });
const patchRun = (p: Partial<CalRun>) => { const r = get().cal.run; if (r) patchCal({ run: { ...r, ...p } }); };

type Cell = { ch: 0 | 1; mv: number };
// The meter's input: under Swap CH1/CH2 the panel's CH1 is its CH2 (Link swaps only CHANn, not these arguments).
const input = (ch: 0 | 1) => (link.swapped ? 1 - ch : ch) + 1;
const storedQ = (cells: Cell[], zero: boolean) => [...(zero ? ['SYST:CAL:ZERO?'] : []), ...cells.map(({ ch, mv }) => `SYST:CAL:GAIN? ${input(ch)},${mv / 1000}`)];

// The replies to storedQ merged into what is shown: `enabled` is one switch, so any gain reply carries it.
function applyStored(cells: Cell[], zero: boolean, r: string[]) {
  const was = get().cal.stored ?? { zero: '', gain: {}, enabled: false }, gain = { ...was.gain };
  let enabled = was.enabled;
  cells.forEach(({ ch, mv }, k) => {
    const g = parseCalGain(r[k + (zero ? 1 : 0)] ?? '');
    if (g) { gain[cellKey(ch, mv)] = g.gain; enabled = g.enabled; }
  });
  patchCal({ stored: { zero: zero ? r[0].trim() : was.zero, gain, enabled } });
}

// What a completed run changed: its cell (gain) or the zero in force.
async function readStored(cells: Cell[], zero: boolean) {
  const r = await link.texts(storedQ(cells, zero), wait()).catch(() => null);
  if (r) applyStored(cells, zero, r);
}

// Remote refuses every calibration start (-221): off while the dialog is open, back on at close. Read in the same
// batch: the zero in force and every range's stored gain.
export async function calBegin() {
  set({ cal: CAL_NONE });
  const cells = chans().flatMap((ch) => VDIV_MV.map((mv) => ({ ch, mv })));
  const r = await link.texts(['SYST:REM?', ...storedQ(cells, true)], wait()).catch(() => null);
  if (r) applyStored(cells, true, r.slice(1));
  remoteWas = on(r?.[0] ?? '0');
  if (remoteWas && !(await ctl(['SYST:REM OFF'], wait()))) set({ remote: false });
}

// A run still going is cancelled on the meter (the previous correction stays), then the scope put back.
export async function calEnd() {
  calCheck(false);
  if (get().cal.run && !link.closed) await ctl(['SYST:CAL:ABOR'], wait(), true);
  await active;
  if (remoteWas && !link.closed && !(await ctl(['SYST:REM ON'], wait()))) set({ remote: true });
  remoteWas = false;
}

const stat = async () => parseCalStat(await link.q('SYST:CAL:STAT?', wait()).catch(() => ''));
// A start's refusals: -221 is a menu, panel or dialog open on the meter (or its DMM screen), -222 the window.
const refusal = (err: string) =>
  err.startsWith('-222') ? t('the reference does not fit this range') : err.startsWith('-221') ? t('refused: close menus on the meter and try again') : err;
const resultText = (st: CalStat) => t(CAL_RESULTS[st.result] ?? st.result);

// One exchange: the run counter before, the start, its error and the first status. No answer: whether it started
// is unknown, so anything left waiting for the user is cancelled and the reason returned.
async function startCal(cmd: string): Promise<{ run0: number; err: string | null; st: CalStat | null } | string> {
  try {
    const r = await link.texts(['SYST:CAL:STAT?', '*CLS', cmd, 'SYST:ERR?', 'SYST:CAL:STAT?'], wait());
    return { run0: parseCalStat(r[0])?.run ?? 0, err: r[1].startsWith('0,') ? null : r[1], st: parseCalStat(r[2]) };
  } catch (e) {
    if (!link.closed) await ctl(['SYST:CAL:ABOR'], wait(), true);
    return errText(e) || t('failed');
  }
}

// Starts one procedure and follows it until the meter is idle again: its last STAT?, or why it never ran. A
// newer `run` is ours; a start the meter refused itself still counts one and carries its reason.
async function runCal(cmd: string): Promise<CalStat | string> {
  const start = await startCal(cmd);
  if (typeof start === 'string') return start;
  const { run0, err } = start;
  for (let st = start.st; ; st = await stat()) {
    if (st && st.run > run0) {
      if (st.state === 'IDLE' || err) return st;
      patchRun({ step: st.state, percent: st.percent, values: st.values });
    } else if (err) return refusal(err);
    if (!isOpen()) return t('cancelled');
    await sleep(POLL_MS);
  }
}

// Newest records of `list`, each from an acquisition that started after this call (s0 + 2, as Bode's freshPair):
// the cheap WAV:SEQ? waits for it, then one read a channel.
async function freshFrames(list: (0 | 1)[]): Promise<Frame[] | null> {
  const until = performance.now() + wait();
  const s0 = await seqAtLeast(until, 0, isOpen);
  if (s0 === null || (await seqAtLeast(until, s0 + 2, isOpen)) === null) return null;
  const out: Frame[] = [];
  for (const i of list) {
    const f = await untilRecord(until, (ms) => fetchChannel(i, READ_PTS, ms, true), isOpen);
    if (!f) return null;
    out.push(f);
  }
  return out;
}

// `body` runs at `setup` and its result is returned: never at the user's acquisition settings (a stopped scope, Normal
// trigger or 1 s/div would leave a read waiting), the way Bode reads, and everything put back after. `setup` gets
// the device's own readback (probe, V/div). Null when the setup was refused or the link failed.
async function onScope<T>(setup: (s: Saved) => string[], body: (s: Saved) => Promise<T>): Promise<T | null> {
  const qual = fwHas(get().idn?.fw, 'qualTrig');
  let restore: string[] | null = null;
  try {
    const saved = await readSaved(qual);
    restore = scopeRestore(saved);
    forgetWav();
    const depth = MODELS[get().model].depths[0] / 2;
    const cmds = [...(qual ? ['TRIG:MODE EDGE'] : []), ...chans().map((i) => `CHAN${i + 1}:DISP ON`), ...setup(saved),
      'ACQ:ROLL OFF', `ACQ:MDEP ${depth}`, 'TIM:SCAL 0.001', 'TIM:OFFS 0', 'TRIG:SWE AUTO', 'RUN'];
    return (await ctl(cmds, wait(), true)) ? null : await body(saved);
  } catch {
    return null;
  } finally {
    if (restore && !link.closed) await putScopeBack(restore, wait());
  }
}
// A failed read is a missing number, never a failed run.
const means = async (list: (0 | 1)[]) => (await freshFrames(list).catch(() => null))?.map(frameMean) ?? null;

const probeOf = (s: Saved, ch: 0 | 1) => num(ch ? s.p2 : s.p1) || 1;

function track(job: Promise<void>) {
  active = job.catch((e) => { if (!link.closed) fail(t('Calibration: {err}', { err: errText(e) })); }).finally(() => patchCal({ run: null }));
}

const startRun = (run: Omit<CalRun, 'step' | 'percent' | 'values' | 'note'>) => {
  if (get().cal.run || !isOpen()) return false;
  saveRefused = false;
  patchCal({ run: { ...run, step: 'RUN', percent: 0, values: [], note: null } });
  return true;
};

// One range of one channel: vdivMv at the input, vref at the probe tip (the meter divides by the probe).
export function startGain(ch: 0 | 1, vdivMv: number, vref: number) {
  if (startRun({ ch, vdivMv, vref })) track(gainRun(ch, vdivMv, vref));
}

async function gainRun(ch: 0 | 1, vdivMv: number, vref: number) {
  const done = (r: GainResult) => patchCal({ gain: { ...get().cal.gain, [cellKey(ch, vdivMv)]: r } });
  const st = await runCal(`SYST:CAL:GAIN ${input(ch)},${vdivMv / 1000},${vref}`);
  if (typeof st === 'string') return done({ error: st });
  if (st.result !== 'COMPLETE') return done({ error: saveRefused ? t('the meter refused Save: nothing saved') : resultText(st) });
  await readStored([{ ch, mv: vdivMv }], false);
  const before = gainBefore(st.values[0], st.values[1]);
  patchRun({ step: 'CHECK' });
  // The reference, then the grounded tip, at the calibrated range and one setup: their difference cancels the
  // zero error a single reading carries (a code is ~2 % of a small reference). The user may skip the ground.
  const n = ch + 1, at = (s: Saved) => (vdivMv / 1000) * probeOf(s, ch);
  const r = await onScope((s) => [`CHAN${n}:COUP DC`, `CHAN${n}:SCAL ${at(s)}`, `CHAN${n}:OFFS 0`], async () => {
    const ref = (await means([ch]))?.[0];
    if (!ref || ref.clipped) return { ref, gnd: undefined };
    patchRun({ step: 'GROUND' });
    if (!(await new Promise<boolean>((go) => { checkGo = go; })) || !isOpen()) return { ref, gnd: undefined };
    patchRun({ step: 'CHECK_GND' });
    return { ref, gnd: (await means([ch]))?.[0] };
  });
  const volts = r?.ref && r.gnd && !r.ref.clipped && !r.gnd.clipped ? r.ref.mean - r.gnd.mean : null;
  done({ before, volts, after: volts === null ? null : volts / vref - 1, clipped: !!r?.ref?.clipped || !!r?.gnd?.clipped });
}

// Hardware zero, both channels; the grounded means at the user's V/div before and after.
export function startZero() {
  if (startRun({ ch: null, vdivMv: 0, vref: 0 })) track(zeroRun());
}

// One setup for the run and both readings: the meter puts back the setup it found when its zero ends.
async function zeroRun() {
  const list = chans(), done = (r: ZeroResult) => patchCal({ zero: r });
  const volts = (m: { mean: number }[] | null) => list.map((_, k) => m?.[k]?.mean ?? NaN);
  const r = await onScope(() => list.flatMap((i) => [`CHAN${i + 1}:COUP DC`, `CHAN${i + 1}:OFFS 0`]), async (saved) => {
    const before = await means(list), st = await runCal('SYST:CAL:ZERO HARD');
    return { saved, before, st, after: typeof st !== 'string' && st.result === 'COMPLETE' ? await means(list) : null };
  });
  if (!r) return done({ error: t('failed') });
  if (typeof r.st === 'string') return done({ error: r.st });
  if (r.st.result !== 'COMPLETE') return done({ error: resultText(r.st) });
  await readStored([], true);
  // The user's V/div (as displayed, probe included) the means were read at.
  const at = list.map((i) => `${fmtVolt(num(i ? r.saved.s2 : r.saved.s1))}/div`);
  done({ at, before: volts(r.before), after: volts(r.after) });
}

// PROC's -221 is no menu: the meter is past that step (its own Cancel row), which the next STAT? shows.
async function calCmd(cmd: string) {
  const err = await ctl([cmd], wait(), true);
  if (err && !err.startsWith('-221')) patchRun({ note: err });
  return err;
}
// The after-check: true once the tip is grounded, false to skip it.
export function calCheck(go: boolean) { const g = checkGo; checkGo = null; g?.(go); }
export const calProceed = () => void calCmd('SYST:CAL:GAIN:PROC');
export const calCancel = () => void calCmd('SYST:CAL:ABOR');
export async function calSave() {
  const err = await ctl(['SYST:CAL:GAIN:SAVE'], wait(), true);
  if (!err) return;
  // No answer is no refusal: the run's STAT? then shows whether it saved.
  if (!err.startsWith('-')) return patchRun({ note: err });
  saveRefused = true;
  patchRun({ note: t('The meter refused Save. Cancel leaves the gain as it was.') });
}
