// DMM logging rules, apart from SCPI: which function the panel shows, which readings join the
// recording, and the start/stop trigger. io/dmm.ts parses each reading and hands it to logReading.
import { dmmBase, dmmLabel, dmmScale, type DmmFunc } from './device';
import { addStat } from './stats';
import { Recording, REC_MAX } from './recording';
import { NO_TRIG, set, useDev, type Cond, type State, type Trig } from './store';
import type { TcType } from './thermocouple';

const get = useDev.getState;

// The recording: chart, statistics and CSV all read it. The store only sees `recRev` move.
export const dmmRec = new Recording();
// Spread into the `set()` of every change to `dmmRec`, or the chart keeps drawing the old one.
export const recChanged = () => ({ recRev: get().recRev + 1 });
// While armed: the readings the trigger watches, charted but never recorded. `previewRev` is its change signal.
// ponytail: grows while armed (~29 MB after 7 days at 3/s, like dmmRec); trim to the chart window if waits get that long.
export const dmmPreview = new Recording();
const previewChanged = () => ({ previewRev: get().previewRev + 1 });
function clearPreview() {
  if (!dmmPreview.length) return;
  dmmPreview.clear();
  set(previewChanged());
}

// What a reading of this function id is with the panel's type other than K: below the 0.22 level DC mV
// converted here (the meter's own TEMP is then type K), on it the meter's TEMP of that type.
export const measuredAs = (func: DmmFunc, tc: TcType | null, native: boolean) =>
  tc && func === (native ? 'TEMP' : 'MVDC') ? { func: 'TEMP' as const, tc } : { func, tc: null };
export const nativeTc = (s: Pick<State, 'caps'>) => !!s.caps.dmm?.nativeTc;

// The function the panel shows: the store's, with the app's type (before the meter confirms it too).
export const shownFunc = (s: State) => measuredAs(s.dmm.func, s.tc, nativeTc(s));

// The reading if it is of the function the panel shows: after a click, the old function's last reading
// would show under the new label (and could raise the voltage warning) until the CONF settles.
export const liveReading = (s: State) => {
  const r = s.reading, shown = shownFunc(s);
  return r && r.func === shown.func && (r.tc ?? null) === shown.tc ? r : null;
};

// The dB level is of an AC voltage. dB rel's reference is in volts: kept on VAC ⇄ MVAC, cleared once the
// panel shows any other function.
export const acVolts = (s: State) => ['VAC', 'MVAC'].includes(shownFunc(s).func);
useDev.subscribe((s) => { if (s.dmmDbRef !== null && !acVolts(s)) set({ dmmDbRef: null }); });

// What the trigger did with a reading: started a lap on the start condition, or stopped one on the stop condition.
type TrigEvent = 'start' | 'stop' | null;

// One new reading of meter function `id` (`v` null = OL or blank): the trigger and the recording.
// `range`: the reading's own range index, 1-based, 0 = unknown. `joins`: false under REL or HOLD.
export function logReading(id: DmmFunc, v: number | null, range: number, joins: boolean): TrigEvent {
  const { func, tc } = measuredAs(id, get().tc, nativeTc(get()));
  if (!trigFits(get().trig, func, get().fahrenheit, tc)) {
    if (get().armed) stopDmmLog();
    set({ trig: NO_TRIG });
  }
  const { armed, trig } = get();
  const started = armed && watchStart(trig.start, v);
  if (get().armed) preview(v, joins);
  if (!get().logging) return null;
  record({ func, tc }, v, range, joins);
  if (get().logging && meets(trig.stop, v)) { autoStop(); return 'stop'; }
  return started ? 'start' : null;
}

// Whether a reading of this function, temperature unit and thermocouple type belongs with the recorded data.
export const logMatches = (r: State['recorded'], func: DmmFunc, fahrenheit: boolean, tc: TcType | null = null) =>
  !r || (r.func === func && (func !== 'TEMP' || (r.fahrenheit === fahrenheit && (r.tc ?? null) === tc)));

// A recording holds one function and unit: a reading of any other ends it. `v` null = OL or blank.
function record({ func, tc }: { func: DmmFunc; tc: TcType | null }, v: number | null, range: number, joins: boolean) {
  const { recorded, fahrenheit, ranges, dmm, dstats } = get();
  if (!logMatches(recorded, func, fahrenheit, tc)) return stopDmmLog();
  // This reading's own range (the store's is from the previous poll): one stale coarse LSD would
  // coarsen the histogram for the whole recording.
  const rangeMax = ranges[range > 0 ? range - 1 : dmm.range];
  const these: NonNullable<State['recorded']> = { func, fahrenheit, rangeMax, ...(tc ? { tc } : {}) };
  if (v === null) {
    set({ recorded: recorded ?? these });
    return breakLine();
  }
  dmmRec.push(Date.now() / 1000, v, joins);
  set({ ...recChanged(), recorded: these, dstats: addStat(dstats, v, dmmScale(func, rangeMax).lsd) });
  if (atLimit(get())) stopDmmLog();
}

function preview(v: number | null, joins: boolean) {
  const now = Date.now() / 1000;
  if (v !== null) dmmPreview.push(now, v, joins);
  else if (!dmmPreview.gap(now)) return;
  set(previewChanged());
}

// One gap per run of OL, blank or paused (the chart draws the held step to it).
function breakLine() {
  if (dmmRec.gap(Date.now() / 1000)) set(recChanged());
}

export const atLimit = (s: State) => s.dstats.n >= REC_MAX;

let persistAsked = false;

// Refused at the limit, and while a saved recording is offered: a new one would overwrite it.
const canStart = () => !atLimit(get()) && !get().savedOffer;

// With a start condition this arms; otherwise it starts logging.
export function startDmmLog() {
  if (!canStart()) return;
  // Asked on a click: Firefox shows a prompt for it. A refusal changes nothing else.
  if (!persistAsked) { persistAsked = true; navigator.storage?.persist?.().catch(() => {}); }
  dmmRec.beginSession(Date.now() / 1000);
  if (liveTrig(get()).start) arm(true);
  else beginLog();
}

// A new lap; false when refused.
function beginLog() {
  if (!canStart()) return false;
  dmmRec.startLap();
  clearPreview();
  set({ logging: true, armed: false, ...(get().dstats.n ? {} : { recorded: null }) });
  return true;
}

// Also the disarm: every path that ends a session (button, function change, limit, lost link) comes here.
export function stopDmmLog() {
  const { armed, logging } = get();
  if (!armed && !logging) return;
  dmmRec.endSession(Date.now() / 1000);
  clearPreview();
  if (armed) set({ armed: false, ...recChanged() }); // recRev: the session's end shows
  if (logging) endLap();
}

function endLap() {
  breakLine();
  set({ logging: false });
}

// Clear data: while logging or armed the session goes on, started again from now.
export function clearLog() {
  dmmRec.clear();
  if (!get().logging && !get().armed) return;
  dmmRec.beginSession(Date.now() / 1000);
  if (get().logging) dmmRec.startLap();
}

// ---------------------------------------------------------------- logging trigger

// The identity of readings: function, thermocouple type and unit. The trigger's conditions and the trend's
// manual Y range belong to one.
export const chartKey = (func: DmmFunc, fahrenheit: boolean, tc: TcType | null) => `${func}${tc ? ` ${tc}` : ''} ${dmmBase(func, fahrenheit)}`;

// Conditions entered in another function, unit or type don't apply (and are cleared by its first reading).
const trigFits = (t: Trig, func: DmmFunc, fahrenheit: boolean, tc: TcType | null) => (!t.start && !t.stop) || t.key === chartKey(func, fahrenheit, tc);

// The trigger as the panel shows it: none while the meter measures something else.
export const liveTrig = (s: State) => {
  const { func, tc } = shownFunc(s);
  return trigFits(s.trig, func, s.fahrenheit, tc) ? s.trig : NO_TRIG;
};

export const setTrigSound = (trigSound: boolean) => set({ trigSound });

// The start condition is locked while armed or logging; the stop condition and Repeat never are.
export function setTrig(p: Partial<Omit<Trig, 'key'>>) {
  const s = get();
  if ('start' in p && (s.armed || s.logging)) return;
  const { func, tc } = shownFunc(s);
  set({ trig: { ...liveTrig(s), ...p, key: chartKey(func, s.fahrenheit, tc) } });
}

const meets = (c: Cond | null, v: number | null) => c !== null && v !== null && (c.above ? v > c.v : v < c.v);

// False after a Repeat re-arm: the value may still be past the start value, and must leave it first.
let outside = true;

function arm(fresh: boolean) {
  outside = fresh;
  clearPreview();
  set({ armed: true });
}

// OL and blank (`v` null) meet nothing and leave `outside` as it is. True when logging began.
function watchStart(start: Cond | null, v: number | null) {
  if (v === null || !start) return false;
  if (!meets(start, v)) outside = true;
  else if (outside) return beginLog();
  return false;
}

// With Repeat the stop ends only the lap: the session goes on, armed.
function autoStop() {
  const { trig } = get();
  if (!(trig.repeat && trig.start)) return stopDmmLog();
  endLap();
  arm(false);
}

// A recording holds one function and unit (`record`), so every row carries the same two.
export function dmmCsvParts(): string[] {
  const r = get().recorded;
  if (!r) return []; // nothing recorded (the CSV button is disabled then)
  return dmmRec.csvParts(dmmLabel(r.func, r.tc), dmmBase(r.func, r.fahrenheit));
}

// A function click: the panel's function buttons, also the way out of an app thermocouple type.
export function setDmmFunc(func: DmmFunc) {
  set({ tc: null });
  const native = func === 'TEMP' && nativeTc(get()); // °C again: back to the meter's type K
  get().patch('dmm', { func, range: 0, auto: true, rel: false, hold: false, ...(native ? { tcType: null } : {}) });
}

// Type K is the meter's own conversion. The others: on the 0.22 level the meter's too (SYST:DMM:TEMP:TYPE),
// below it DC mV converted here.
export function setThermocouple(t: 'K' | TcType) {
  const { func, tc } = shownFunc(get());
  if (func === 'TEMP' && t === (tc ?? 'K')) return; // the picked type again: a function click would reset range, REL, HOLD
  if (nativeTc(get())) return setMeterType(t === 'K' ? null : t, func === 'TEMP');
  if (t === 'K') return setDmmFunc('TEMP');
  setDmmFunc('MVDC');
  set({ tc: t });
}

function setMeterType(tcType: TcType | null, onTemp: boolean) {
  set({ tc: tcType });
  get().patch('dmm', { func: 'TEMP', tcType, ...(onTemp ? {} : { range: 0, auto: true, rel: false, hold: false }) });
}
