// App-only view settings that survive a reload (localStorage). Device settings are never stored here:
// the meter reports them on connect. The theme has its own key (theme.ts).
import { BODE_COUNTS, BODE_PPD, BODE_STARTS, bodeRangeError, PERSISTENCES, SERVO_SPANS, WORKSPACES, type Mode, type ServoSpan } from './device';
import { TEST_FUNCS } from './dmmtest';
import { FFT_WINDOWS } from './fft';
import { DB_IDS } from './format';
import { IMP_R } from './bodeMath';
import { INTERPS } from './frame';
import { CURSOR_MODES, DMM_FONTS, FFT_SCALES, MEAS_MAX, MEAS_PICKS, SCOPE_FOLDS, TREND_WINDOWS, useDev, type State } from './store';

const KEY = 'openosc-panel.prefs';
type Bode = Pick<State['bode'], 'start' | 'stop' | 'custom' | 'ppd' | 'count'>;
type Prefs = Pick<State, 'bodeR' | 'mathR' | 'cursors' | 'fftWin' | 'fftScale' | 'fftSpan' | 'persist' | 'scopeFolds' | 'scopeInterp' | 'scopeMeas' | 'servo' | 'trendWin' | 'trendY' | 'workspace' | 'dmmDb' | 'dmmFont'> & { bode: Bode; testRefs: State['test']['refs'] };

const pick = (s: State): Prefs => {
  const { start, stop, custom, ppd, count } = s.bode;
  return {
    bodeR: s.bodeR, mathR: s.mathR, cursors: s.cursors, fftWin: s.fftWin, fftScale: s.fftScale, fftSpan: s.fftSpan, persist: s.persist, scopeFolds: s.scopeFolds, scopeInterp: s.scopeInterp,
    scopeMeas: s.scopeMeas, servo: s.servo, trendWin: s.trendWin, trendY: s.trendY, workspace: s.workspace, dmmDb: s.dmmDb, dmmFont: s.dmmFont, bode: { start, stop, custom, ppd, count }, testRefs: s.test.refs,
  };
};

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const oneOf = <T,>(list: readonly T[]) => (v: unknown) => (list.includes(v as T) ? (v as T) : undefined);
type Obj = Record<string, unknown>;

function trendY(v: unknown): Prefs['trendY'] | undefined {
  const y = v as Obj | null;
  if (y === null) return null;
  return typeof y?.key === 'string' && num(y.lo) && num(y.hi) && y.lo < y.hi ? { key: y.key, lo: y.lo, hi: y.hi, ...(y.byTrig === true ? { byTrig: true as const } : {}) } : undefined;
}

function bode(v: unknown): Bode | undefined {
  const b = (v ?? {}) as Obj;
  const ppd = oneOf(BODE_PPD)(b.ppd), count = oneOf(BODE_COUNTS)(b.count);
  if (!num(b.start) || !num(b.stop) || typeof b.custom !== 'boolean' || !ppd || !count) return undefined;
  if (bodeRangeError(b.start, b.stop) || (!b.custom && !BODE_STARTS.includes(b.start))) return undefined;
  return { start: b.start, stop: b.stop, custom: b.custom, ppd, count };
}

// Each instrument's workspace, kept only if this build lists that id for that instrument.
function workspace(v: unknown): Prefs['workspace'] | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: Prefs['workspace'] = {};
  for (const m of Object.keys(WORKSPACES) as Mode[]) {
    const id = WORKSPACES[m].find((w) => w.id === (v as Obj)[m])?.id;
    if (id) out[m] = id;
  }
  return out;
}

// The Test workspace's reference and tolerance per function, each kept only if whole (the batch is not saved).
const typed = (x: unknown): x is string => typeof x === 'string' && x.length <= 40;
function testRefs(v: unknown): Prefs['testRefs'] | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: Prefs['testRefs'] = {};
  for (const f of TEST_FUNCS) {
    const e = (v as Obj)[f] as Obj | undefined;
    if (e && typed(e.ref) && typed(e.tol) && (e.mode === 'percent' || e.mode === 'absolute')) out[f] = { ref: e.ref, tol: e.tol, mode: e.mode };
  }
  return out;
}

function servo(v: unknown): Prefs['servo'] | undefined {
  const o = (v ?? {}) as Obj;
  return typeof o.angle === 'boolean' && typeof o.span === 'string' && o.span in SERVO_SPANS ? { angle: o.angle, span: o.span as ServoSpan } : undefined;
}

const ohms = (v: unknown) => (num(v) && v >= IMP_R.min && v <= IMP_R.max ? v : undefined);

const FIELDS: { [K in keyof Prefs]: (v: unknown) => Prefs[K] | undefined } = {
  bodeR: ohms,
  mathR: ohms,
  cursors: oneOf(CURSOR_MODES),
  fftWin: oneOf(FFT_WINDOWS),
  fftScale: oneOf(FFT_SCALES),
  fftSpan: oneOf(['AUTO', 'FULL'] as const),
  scopeInterp: oneOf(INTERPS),
  persist: oneOf(PERSISTENCES),
  scopeFolds: (v) => (Array.isArray(v) ? SCOPE_FOLDS.filter((f) => v.includes(f)) : undefined),
  scopeMeas: (v) => (Array.isArray(v) ? MEAS_PICKS.filter((p) => v.includes(p)).slice(0, MEAS_MAX) : undefined),
  servo,
  trendWin: oneOf(TREND_WINDOWS),
  trendY,
  dmmDb: oneOf(DB_IDS),
  dmmFont: oneOf(DMM_FONTS),
  workspace,
  bode,
  testRefs,
};

// Saved by an older or newer build, or edited by hand: each value is kept only if this build offers it.
export function parsePrefs(raw: string | null): Partial<Prefs> {
  let p: unknown;
  try { p = JSON.parse(raw ?? '{}'); } catch { return {}; }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return {};
  const saved = p as Obj;
  const out: Obj = {};
  for (const [k, clean] of Object.entries(FIELDS)) {
    const v = k in saved ? clean(saved[k]) : undefined;
    if (v !== undefined) out[k] = v;
  }
  return out as Partial<Prefs>;
}

// Storage can be blocked: then the settings last until the page is reloaded.
export function loadPrefs() {
  let raw: string | null = null;
  try { raw = localStorage.getItem(KEY); } catch { /* defaults */ }
  const { bode, testRefs, ...view } = parsePrefs(raw);
  const st = useDev.getState();
  st.set({ ...view, ...(testRefs ? { test: { ...st.test, refs: testRefs } } : {}) });
  if (bode) st.patch('bode', bode);
  let last = JSON.stringify(pick(useDev.getState()));
  // ponytail: a small JSON string compared on every store change; per-field compares if the store gets hot.
  useDev.subscribe((s) => {
    const json = JSON.stringify(pick(s));
    if (json === last) return;
    last = json;
    try { localStorage.setItem(KEY, json); } catch { /* not remembered */ }
  });
}
