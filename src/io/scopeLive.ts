// The live scope comparison (#141, #143, #144): up to four kept references over the running trace, the trend of one
// measurement, and a pass/fail test of every measured capture. scope.ts hands each capture over once it is measured
// (onMeasured); that is a few a second, not every trigger of the meter. Nothing here is sent, but Stop on fail.
import { create } from 'zustand';
import {
  compare, failures, framesCsv, framesFromCsv, hasBand, isKept, limitOf, MAX_REFS, parseSaved, savedJson, trendAdd, trendCsv, values,
  type Compared, type LimitRow, type LiveRef, type TrendPoint,
} from '../analysis/live';
import { tallyAdd, type Limit, type Tally } from '../analysis/reference';
import { vdiv } from '../device';
import { parseSI } from '../format';
import { mathUnit, shownAs, type Frame } from '../frame';
import type { Meas } from '../meas';
import { refsFromCsv } from '../scopeCsv';
import { tone } from '../tone';
import { download, downloadCsv, fail, get } from './core';
import { shownFrame, trigRelative } from './scopeData';

type Test = { on: boolean; since: number; tally: Tally; last: { at: number; why: string[] } | null; saved: number };
type Live = {
  refs: LiveRef[];
  against: number | null; // the reference (id) the difference and the mask are of
  showDiff: boolean;
  result: Compared | null; // the last measured capture against it
  limits: LimitRow[]; mask: boolean; tolDiv: number;
  stop: boolean; beep: boolean; save: boolean;
  test: Test;
  now: Record<string, number> | null; // the last measured capture's readouts, by pick
  trendPick: string | null; trend: TrendPoint[]; trendFrom: number;
  trendOf: string | null; // the readout the points are of: it stays when the trend stops
};
const KEY = 'lz-openosc-desk.scope-live';
const NO_TEST: Test = { on: false, since: 0, tally: { tested: 0, passed: 0, failed: 0 }, last: null, saved: 0 };
const MAX_FILES = 20; // failing captures saved per test: a signal that always fails must not fill the disk

export const useLive = create<Live>(() => ({
  refs: [], against: null, showDiff: false, result: null, limits: [], mask: false, tolDiv: 0.2,
  stop: false, beep: false, save: false, test: NO_TEST, now: null, trendPick: null, trend: [], trendFrom: 0, trendOf: null,
}));
const live = useLive.getState, set = useLive.setState;

export function loadLive() {
  let raw: string | null = null;
  try { raw = localStorage.getItem(KEY); } catch { /* nothing kept */ }
  const { refs, limits, tolDiv } = parseSaved(raw);
  set({ refs, limits, tolDiv, against: refs[0]?.id ?? null });
  useLive.subscribe((s, p) => {
    if (s.refs === p.refs && s.limits === p.limits && s.tolDiv === p.tolDiv) return;
    try { localStorage.setItem(KEY, savedJson(s)); } catch { fail('The references could not be stored: they last until the page is reloaded.'); }
  });
}

// ---------------------------------------------------------------- references (#141)
function addRef(name: string, frame: Frame): string | null {
  const { refs, against } = live(), ch = get().scope.ch[frame.ch];
  if (refs.length >= MAX_REFS) return `${MAX_REFS} references are the most: remove one first`;
  let id = 1; // the lowest free one: the colour goes by it, so no two references share one
  while (refs.some((r) => r.id === id)) id++;
  const ref = { id, name, frame, vdiv: vdiv(ch), offsetDiv: ch.offsetDiv, shown: true };
  set({ refs: [...refs, ref], against: against ?? id });
  return isKept(ref) ? null : `${name}: too long to be stored, it lasts until the page is reloaded`;
}

// The trace on screen (a history frame when one is shown). Returns what to tell the user, null when all is said.
export function keepRef(ch: 0 | 1): string | null {
  const f = shownFrame(ch);
  if (!f) return `No CH${ch + 1} trace yet`;
  return addRef(`CH${ch + 1} ${new Date().toLocaleTimeString([], { hour12: false })}`, f);
}

function plainCsv(text: string): Frame[] | string {
  const r = refsFromCsv(text);
  return 'error' in r ? r.error : r.refs.filter((f): f is Frame => !!f);
}

// A scope CSV of this app, exported from the record or from here: each channel in it becomes a reference.
export function loadRefFile(file: string, text: string): string {
  const got = hasBand(text) ? framesFromCsv(text) : plainCsv(text);
  if (typeof got === 'string') return `${file}: ${got}`;
  const stem = file.replace(/\.csv$/i, '');
  const said = got.map((f) => addRef(got.length > 1 ? `${stem} CH${f.ch + 1}` : stem, f)).filter(Boolean);
  return said.length ? said.join(' · ') : `${file} loaded`;
}

export const saveRefFile = (r: LiveRef) => download(`${r.name.replace(/[^\w.-]+/g, '-')}.csv`, new Blob([framesCsv([r.frame])], { type: 'text/csv' }));

export function dropRef(id: number) {
  const refs = live().refs.filter((r) => r.id !== id), gone = live().against === id;
  set({ refs, ...(gone ? { against: refs[0]?.id ?? null, result: null } : {}) });
}
export const patchRef = (id: number, p: Partial<Pick<LiveRef, 'name' | 'shown'>>) => set({ refs: live().refs.map((r) => (r.id === id ? { ...r, ...p } : r)) });

// ---------------------------------------------------------------- trend (#143)
export const startTrend = (pick: string) => set({ trendPick: pick, trendOf: pick, trend: [], trendFrom: performance.now() });
export function saveTrend() {
  const { trendOf: pick, trend } = live();
  if (pick) downloadCsv('scope-trend', [trendCsv(`${pick[0] === '2' ? 'MATH' : `CH${+pick[0] + 1}`}_${pick.slice(2)}`, trend)]);
}

// ---------------------------------------------------------------- limit and mask test (#144)
const UNITS: Record<string, string> = { freq: 'Hz', period: 's', rise: 's', pwid: 's', nwid: 's', delay: 's', duty: '%', phase: '°', edges: '' };
const unitOf = (pick: string) => (pick[0] === '2' ? mathUnit(get().math.op, get().math.perR) : UNITS[pick.slice(2)] ?? 'V');
export const limitFor = (row: LimitRow): Limit | null => limitOf(row, unitOf(row.pick), parseSI);
export const limitUnit = (row: LimitRow) => unitOf(row.pick);

// Why the test can't start, or doesn't count while it runs (a limit being retyped): null when it can.
export function testBlocker(s: Pick<Live, 'limits' | 'mask' | 'refs' | 'against'>): string | null {
  if (s.limits.some((l) => !limitFor(l))) return 'A limit has no readable number';
  if (s.mask && !s.refs.some((r) => r.id === s.against)) return 'The mask needs a reference';
  return s.limits.length || s.mask ? null : 'Add a limit or switch the mask on';
}
export const startTest = () => { if (!testBlocker(live())) set({ test: { ...NO_TEST, on: true, since: performance.now() } }); };
export const stopTest = () => set({ test: { ...live().test, on: false } });

function test(got: Frame[], now: Record<string, number>, mask: Compared | null, stop: () => void) {
  const s = live();
  const limits = s.limits.map(limitFor).filter((l): l is Limit => !!l);
  const why = failures(now, limits, s.mask ? mask : null);
  if (s.mask && !mask) why.push('mask'); // the reference's channel is off: nothing to compare is no pass
  const failed = why.length > 0, file = failed && s.save && s.test.saved < MAX_FILES;
  set({ test: { ...s.test, on: s.test.on && !(failed && s.stop), tally: tallyAdd(s.test.tally, !failed), saved: s.test.saved + +file, last: failed ? { at: performance.now(), why } : s.test.last } });
  if (!failed) return;
  if (s.beep) tone('low');
  if (file) downloadCsv('scope-fail', [framesCsv(got.map(trigRelative))]);
  if (s.stop) stop();
}

// One measured capture. `stop`: scope.ts scopeStop.
export function onMeasured(got: Frame[], meas: (Meas | null)[], stop: () => void) {
  const s = live(), ref = s.refs.find((r) => r.id === s.against), f = ref && got.find((x) => x.ch === ref.frame.ch);
  const view = get().scope.reduction, frame = f && shownAs(trigRelative(f), view); // as drawn: HD mean compares the mean
  const result = ref && frame ? compare(frame, shownAs(ref.frame, view), s.tolDiv * ref.vdiv) : null;
  const now = values(meas);
  set({ result, now });
  if (s.trendPick) set({ trend: trendAdd(s.trend, { t: (performance.now() - s.trendFrom) / 1000, v: now[s.trendPick] ?? NaN }) });
  if (s.test.on && !testBlocker(s)) test(got, now, result, stop); // without a criterion every capture would pass
}
