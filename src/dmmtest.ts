// The Multimeter's Test workspace: resistance, diode and capacitance parts judged against a reference and
// tolerance, one row per part. Ported from multimeter_live (lib/passfail.ts, the stable run and latch of
// lib/capture.ts), re-derived for OpenOSC's SI readings: capacitance is farads throughout.
import { dmmLabel, dmmLimits, dmmScale, type DmmFunc } from './device';
import { measuredAs, nativeTc, shownFunc } from './dmmlog';
import { fmtStable, parseSI } from './format';
import { useDev, type State } from './store';

export const TEST_FUNCS = ['RES', 'DIOD', 'CAP'] as const;
export type TestFunc = (typeof TEST_FUNCS)[number];
export const isTestFunc = (f: DmmFunc): f is TestFunc => (TEST_FUNCS as readonly string[]).includes(f);
export const TEST_UNIT: Record<TestFunc, string> = { RES: 'Ω', DIOD: 'V', CAP: 'F' };

export type TolMode = 'percent' | 'absolute';
export type TestRef = { ref: string; tol: string; mode: TolMode }; // as typed
type Verdict = 'PASS' | 'FAIL';

export const ROW_MAX = 10_000;
const STABLE_N = 3; // owner
// ponytail: 20 lsd is multimeter_live's tuning on the stock 4-digit display; OpenOSC shows 5 digits, so this
// band is ~10x tighter relative to the value. If slow parts never settle on the bench, try 200 (one constant).
const STABLE_LSD = 20;
// ponytail: 1 pF and the exact zero are stock firmware's floating probes; re-measure on OpenOSC, a constant
// per range if the lead capacitance differs.
const NO_PART_CAP = 1e-12;
const MAJOR_CHANGE = 0.5;

// A bare number: no prefix (nor unit); an absolute tolerance typed so takes the reference's typed prefix.
const BARE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

// The most a reference can be: what the meter reads on the function at its top range (`ranges`: the range
// list), not on the range it is on now; diode 3.3 V; no list yet: no limit.
export const refMax = (func: TestFunc, ranges: readonly number[]) => dmmLimits(func, ranges.length ? Math.max(...ranges) : null, 0, null, false, false)[1];

// Each field is refused alone (no band, so no verdict): the reference above 0 and up to `max`, the tolerance
// above 0 and under 100 % (absolute: under the reference), as a band reaching zero would pass a short.
// `unit` may be typed after either ("4.7 kΩ", the echo pasted back).
export function parseEntry(e: TestRef, unit: string, max: number) {
  const ref = parseSI(e.ref, unit), typed = parseSI(e.tol, unit);
  const prefixed = !BARE.test(e.ref.trim().replace(unit, '').trim()); // "0.6" ± "0.05" is 50 mV, not 50 µV
  const tol = typed !== null && e.mode === 'absolute' && ref && prefixed && BARE.test(e.tol.trim()) ? parseFloat(`${typed}e${prefixExp(ref)}`) : typed;
  const refOk = ref !== null && ref > 0 && ref <= max;
  const tolOk = tol !== null && tol > 0 && (e.mode === 'percent' ? tol < 100 : !refOk || tol < ref);
  const band = refOk && tolOk ? (e.mode === 'percent' ? (ref * tol) / 100 : tol) : null; // not ref * (tol / 100): 0.01 isn't exact
  return { ref, tol, band, refOk, tolOk };
}

const prefixExp = (v: number) => Math.min(9, Math.max(-12, Math.floor(Math.log10(Math.abs(v)) / 3) * 3));

// Edge inclusive: a band computed in floats can land a hair under the exact limit.
export const judge = (m: number, ref: number, band: number): Verdict => (Math.abs(m - ref) <= band * (1 + 1e-9) ? 'PASS' : 'FAIL');

// Nothing between the probes: OL or blank, an exact zero (a real part never reads a clean 0), or the leads' pF.
export const noPart = (func: TestFunc, v: number | null) => v === null || v === 0 || (func === 'CAP' && Math.abs(v) < NO_PART_CAP);

// The run of readings of one part: within STABLE_LSD of its first reading (the anchor).
type Run = { anchor: number | null; n: number };
export const stepRun = (r: Run, v: number, lsd: number): Run =>
  r.anchor !== null && Math.abs(v - r.anchor) <= lsd * STABLE_LSD * (1 + 1e-9) ? { anchor: r.anchor, n: r.n + 1 } : { anchor: v, n: 1 };

// The run and the last captured value (null: the probes left since). A row when a part is stable, can be
// judged, and is new: none since the probes left, or a step of half the last value or more.
export type Track = { run: Run; last: number | null };
export const NO_TRACK: Track = { run: { anchor: null, n: 0 }, last: null };
export function track(t: Track, func: TestFunc, v: number | null, lsd: number, judgeable: boolean) {
  if (v === null || noPart(func, v)) return { t: NO_TRACK, stable: false, capture: false };
  const run = stepRun(t.run, v, lsd), stable = run.n >= STABLE_N;
  const capture = stable && judgeable && (t.last === null || Math.abs(v - t.last) >= MAJOR_CHANGE * Math.abs(t.last));
  return { t: { run, last: capture ? v : t.last }, stable, capture };
}

// One captured part, with the reference and tolerance in force then.
export type TestRow = { t: number; func: TestFunc; v: number; ref: number; tol: string; verdict: Verdict; dev: number };
export type Batch = { rows: TestRow[]; captured: number; dropped: number };
export function addRow(b: Batch, row: TestRow, max = ROW_MAX): Batch {
  const rows = [...b.rows, row], over = Math.max(0, rows.length - max);
  return { rows: over ? rows.slice(over) : rows, captured: b.captured + 1, dropped: b.dropped + over };
}

// Counts and yield over the batch; the spread over the trailing rows of `func` (a mean of ohms and farads is none).
export function summarize(rows: readonly TestRow[], func: TestFunc) {
  if (!rows.length) return null;
  const passed = rows.filter((r) => r.verdict === 'PASS').length;
  let from = rows.length;
  while (from > 0 && rows[from - 1].func === func) from--;
  let n = 0, mean = 0, m2 = 0, min = Infinity, max = -Infinity;
  for (const { v } of rows.slice(from)) {
    n++;
    const d = v - mean;
    mean += d / n;
    m2 += d * (v - mean);
    min = Math.min(min, v);
    max = Math.max(max, v);
  }
  return { passed, failed: rows.length - passed, yieldPct: (100 * passed) / rows.length, n, mean, sd: n > 1 ? Math.sqrt(m2 / (n - 1)) : 0, min, max };
}

// The echo under a field: "4.7 kΩ", "100 nF" (as typed: 9 significant digits, trailing zeros dropped).
export const fmtEntry = (v: number, unit: string) => fmtStable(v, unit, 9).text.replace(/(\.\d*?)0+ /, '$1 ').replace('. ', ' ');

export const tolText = (e: TestRef, func: TestFunc) => {
  const { tol } = parseEntry(e, TEST_UNIT[func], Infinity);
  return tol === null ? '' : e.mode === 'percent' ? `${tol}%` : fmtEntry(tol, TEST_UNIT[func]);
};

export const TEST_CSV_HEADER = 'time,function,measured,unit,reference,tolerance,deviation,verdict';

// Base units, 12 significant digits. The deviation is recomputed from the written decimals: 10000.001 - 10000
// in floats is 0.0009999999999763531, the difference of the two written numbers rounded to their places is 0.001.
const digits12 = (x: number) => Number(x.toPrecision(12));
const places = (x: number) => {
  const [mantissa, exp] = String(x).split('e');
  return Math.max(0, (mantissa.split('.')[1]?.length ?? 0) - Number(exp ?? 0));
};
export function testCsvLine(r: TestRow): string {
  const m = digits12(r.v), ref = digits12(r.ref);
  const dev = Number((m - ref).toFixed(Math.min(20, Math.max(places(m), places(ref)))));
  return [new Date(r.t).toISOString(), dmmLabel(r.func), m, TEST_UNIT[r.func], ref, r.tol, dev, r.verdict].join(',');
}

// ---- the store: written here only (the view calls these)
const get = useDev.getState;
const setTest = (p: Partial<State['test']>) => useDev.setState((s) => ({ test: { ...s.test, ...p } }));
export const setTestRef = (func: TestFunc, ref: TestRef) => setTest({ refs: { ...get().test.refs, [func]: ref } });
export const setSound = (sound: boolean) => setTest({ sound });
export const clearBatch = () => setTest({ rows: [], dropped: 0 });

// Judged only on the Test workspace of a connected meter. Leaving it drops the part in progress (measured again
// on return, never counted unseen) but keeps the latch, so a part left in the probes isn't a second row; after
// a link drop whatever is in the probes is new.
let tracked: Track = NO_TRACK;
const judging = (s: State) => s.mode === 'dmm' && s.workspace.dmm === 'test' && s.link === 'connected';
const setPhase = (phase: State['test']['phase']) => { if (get().test.phase !== phase) setTest({ phase }); };
useDev.subscribe((s, prev) => {
  if (prev.link === 'connected' && s.link !== 'connected') tracked = NO_TRACK;
  else if (judging(prev) && !judging(s)) tracked = { ...NO_TRACK, last: tracked.last };
  if (judging(prev) && !judging(s)) setPhase('none');
});

// The function this reading is judged as: null on an unsupported function, or for a reading of another
// function than the one shown (the last one before a switch).
function judgedAs(s: State, id: DmmFunc): TestFunc | null {
  const func = shownFunc(s).func;
  return isTestFunc(func) && measuredAs(id, s.tc, nativeTc(s)).func === func ? func : null;
}

// The row `v` would make, against the reference in force; null without a whole entry (no verdict then).
function rowFor(func: TestFunc, v: number, e: TestRef | undefined, max: number): TestRow | null {
  const entry = e && parseEntry(e, TEST_UNIT[func], max);
  if (!entry || entry.ref === null || entry.band === null) return null;
  return { t: Date.now(), func, v, ref: entry.ref, tol: tolText(e, func), verdict: judge(v, entry.ref, entry.band), dev: v - entry.ref };
}

// One new reading of meter function `id` (io/dmm.ts, after logReading): `v` as shown (REL: the difference),
// null = OL or blank; `range` its own range, 1-based, 0 = unknown.
export function testReading(id: DmmFunc, v: number | null, range: number) {
  const s = get();
  if (!judging(s)) return; // the subscription above reset the run on the way out
  const func = judgedAs(s, id);
  if (!func) {
    tracked = NO_TRACK;
    return setPhase('none');
  }
  const row = v === null ? null : rowFor(func, v, s.test.refs[func], refMax(func, s.ranges));
  const lsd = dmmScale(func, s.ranges[range > 0 ? range - 1 : s.dmm.range]).lsd;
  const step = track(tracked, func, v, lsd, row !== null);
  tracked = step.t;
  setPhase(v === null || noPart(func, v) ? 'none' : step.stable ? 'stable' : 'settling');
  if (step.capture && row) setTest(addRow(s.test, row));
}
