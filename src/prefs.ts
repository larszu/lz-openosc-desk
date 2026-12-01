// App-only view settings that survive a reload (localStorage). Device settings are never stored here:
// the meter reports them on connect. The theme has its own key (theme.ts).
import { BODE_COUNTS, BODE_PPD, BODE_STARTS, bodeRangeError } from './device';
import { FFT_WINDOWS } from './dsp';
import { CURSOR_MODES, FFT_SCALES, INTERPS, MEAS_MAX, MEAS_PICKS, PERSISTS, SCOPE_FOLDS, TREND_WINDOWS, useDev, type State } from './store';

const KEY = 'openosc-panel.prefs';
type Bode = Pick<State['bode'], 'start' | 'stop' | 'custom' | 'ppd' | 'count'>;
type Prefs = Pick<State, 'cursors' | 'fftWin' | 'fftScale' | 'fftSpan' | 'scopeFolds' | 'scopeMeas' | 'trendWin' | 'trendY' | 'scopeInterp' | 'scopePersist'> & { bode: Bode };

const pick = (s: State): Prefs => {
  const { start, stop, custom, ppd, count } = s.bode;
  return {
    cursors: s.cursors, fftWin: s.fftWin, fftScale: s.fftScale, fftSpan: s.fftSpan,
    scopeFolds: s.scopeFolds, scopeMeas: s.scopeMeas, trendWin: s.trendWin, trendY: s.trendY, scopeInterp: s.scopeInterp, scopePersist: s.scopePersist,
    bode: { start, stop, custom, ppd, count },
  };
};

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
// The value if this build offers it, else undefined.
const oneOf = <T,>(list: readonly T[]) => (v: unknown) => (list.includes(v as T) ? (v as T) : undefined);
type Obj = Record<string, unknown>;

function trendY(v: unknown): Prefs['trendY'] | undefined {
  const y = v as Obj | null;
  if (y === null) return null;
  return typeof y?.key === 'string' && num(y.lo) && num(y.hi) && y.lo < y.hi ? { key: y.key, lo: y.lo, hi: y.hi } : undefined;
}

function bode(v: unknown): Bode | undefined {
  const b = (v ?? {}) as Obj;
  const ppd = oneOf(BODE_PPD)(b.ppd), count = oneOf(BODE_COUNTS)(b.count);
  if (!num(b.start) || !num(b.stop) || typeof b.custom !== 'boolean' || !ppd || !count) return undefined;
  if (bodeRangeError(b.start, b.stop) || (!b.custom && !BODE_STARTS.includes(b.start))) return undefined;
  return { start: b.start, stop: b.stop, custom: b.custom, ppd, count };
}

const FIELDS: { [K in keyof Prefs]: (v: unknown) => Prefs[K] | undefined } = {
  cursors: oneOf(CURSOR_MODES),
  fftWin: oneOf(FFT_WINDOWS),
  fftScale: oneOf(FFT_SCALES),
  fftSpan: oneOf(['AUTO', 'FULL'] as const),
  scopeFolds: (v) => (Array.isArray(v) ? SCOPE_FOLDS.filter((f) => v.includes(f)) : undefined),
  scopeMeas: (v) => (Array.isArray(v) ? MEAS_PICKS.filter((p) => v.includes(p)).slice(0, MEAS_MAX) : undefined),
  trendWin: oneOf(TREND_WINDOWS),
  trendY,
  scopeInterp: oneOf(INTERPS),
  scopePersist: oneOf(PERSISTS),
  bode,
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
  const { bode, ...view } = parsePrefs(raw);
  const st = useDev.getState();
  st.set(view);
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
