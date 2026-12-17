// Which part of a record goes on screen: the normal 10-div window, a stopped record's zoom, and the stopped pass's
// wake-up on a zoom change.
import { type State, useDev } from '../store';
import { TIMEBASES } from '../device';
import { clamp } from '../format';
import { get, set } from './core';
import { pretrigIdx } from '../frame';
import { scopeData, type Rec } from './scopeData';

type Scope = State['scope'];

export const LIVE_PTS = 1024; // ~screen width

// The record is longer than the screen at fast timebases (the sample rate tops out, e.g. 128K
// points at 100 MSa/s = 1.3 ms vs 10 µs on screen at 1 µs/div): the 10-div window [first, end)
// around the trigger. Untriggered: at the record's pretrigger point, where a triggered record has its trigger
// (trigger_record.cpp: (N − 1)·‰/1000, floored), so a trigger that comes and goes never moves the window.
// A sparse screen (a stopped record zoomed in: 500 µs/div → 100 ns/div is ~1.6 samples) keeps its exact
// place and takes the sample past each edge, so the trace is drawn between samples across the whole
// screen, as the device does. Under LIVE_PTS either way: the stride stays 1. A screen longer than the
// record (a stopped record viewed at a slower timebase) reads all of it, placed by its trigger.
// `zoom` (a stopped record's, heldZoom): that window instead, cut the same way.
export function screenWindow(samples: number, interval: number, origin0: number, s: Pick<Scope, 'tb'> & { trig: Pick<Scope['trig'], 'pos'> }, zoom: View | null = null) {
  if (zoom) return cut(samples, zoom.start, zoom.len);
  const pos = s.trig.pos / 100, len = (10 * TIMEBASES[s.tb]) / interval, S = Math.round(len);
  const idx = Math.round(-origin0 / interval), trig = idx > 0 ? idx : pretrigIdx(samples, s.trig.pos);
  return cut(samples, trig - pos * (S < samples && len + 3 > LIVE_PTS ? S : len), len); // whole samples: placed by S
}

function cut(samples: number, start: number, len: number) {
  const S = Math.round(len);
  if (S >= samples) return { first: 0, end: samples, start, len };
  if (len + 3 <= LIVE_PTS) {
    start = clamp(start, 0, samples - len);
    return { first: Math.floor(start), end: Math.min(samples, Math.ceil(start + len) + 1), start, len };
  }
  const first = Math.round(clamp(start, 0, samples - S));
  return { first, end: first + S, start: first, len: S };
}

// ---- Record zoom (store `zoom`): a window of the held record, in samples.
type View = { start: number; len: number };
type ZoomAct = { step: 1 | -1; at: number } | { pan: number } | { fit: true } | { to: View };
const MIN_ZOOM = 10; // samples across the screen

// Only a stopped record is zoomed; a running scope reads the normal screen.
export const heldZoom = <Z,>(st: { zoom: Z | null; scopeStatus: { stat: string } }) => (st.scopeStatus.stat === 'STOP' ? st.zoom : null);

// The next 1-2-5 value above (dir 1) or below (-1) v. The decade is parsed, exact: 10 ** −n differs by an ulp
// between V8 versions (Node 22 vs 26), and the zoom length with it.
function step125(v: number, dir: 1 | -1) {
  const d = Number(`1e${Math.floor(Math.log10(v))}`), all = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50].map((m) => m * d);
  return dir > 0 ? all.find((x) => x > v * (1 + 1e-9))! : all.findLast((x) => x < v * (1 - 1e-9))!;
}

// `cur` null: the normal screen window. A step snaps the time/div to 1-2-5 around the screen fraction `at`; pan
// moves by screens; Fit is the whole record, unsnapped. Clamped to [MIN_ZOOM, the record or the normal screen,
// whichever is longer] and to the record's ends. null: back on the normal screen (a record shorter than it).
export function nextZoom(rec: Rec, s: Pick<Scope, 'tb'> & { trig: Pick<Scope['trig'], 'pos'> }, cur: View | null, act: ZoomAct): View | null {
  const normal = screenWindow(rec.samples, rec.interval, rec.origin0, s), N = rec.samples;
  const from = cur ?? { start: normal.start, len: normal.len }, max = Math.max(N, normal.len);
  let { start, len } = from;
  if ('step' in act) {
    const anchor = start + act.at * len;
    len = clamp((10 * step125((len * rec.interval) / 10, act.step)) / rec.interval, MIN_ZOOM, max);
    start = anchor - act.at * len;
  } else if ('pan' in act) start += act.pan * len;
  else if ('fit' in act) ({ start, len } = { start: 0, len: N });
  else ({ start, len } = { start: act.to.start, len: clamp(act.to.len, MIN_ZOOM, max) });
  if (len >= normal.len * (1 - 1e-9) && normal.len >= N) return null; // a 1-2-5 step can land an ulp short (Node 22: 19999.999999999996)
  return { start: len <= N ? clamp(start, 0, N - len) : clamp(start, N - len, 0), len };
}

// A zoom action on the record shown: only stopped, in Y-T.
export function zoomScope(act: ZoomAct) {
  const st = get(), r = scopeData.record;
  if (!r || st.scopeStatus.stat !== 'STOP' || st.xy) return;
  const z = nextZoom(r, st.scope, heldZoom(st), act);
  set({ zoom: z && { ...z, seq: r.seq, samples: r.samples } });
}
export const resetZoom = () => set({ zoom: null });

// Anything that changes what the record means on screen ends the zoom: a setting from the panel or the meter
// (remote() leaves the slice alone when nothing changed), X-Y, the Decoder, another instrument. Run, Single and a
// new record (publish) too.
useDev.subscribe((s, prev) => {
  if (s.zoom && (s.scope !== prev.scope || s.xy || s.mode !== 'scope' || s.workspace.scope === 'decoder')) resetZoom();
  if (s.zoom !== prev.zoom) wake();
});
// A stopped pass sleeps until a zoom change wakes it: a pan doesn't wait the full sleep for its detail.
let wake = () => {};
export const nap = (ms: number) => new Promise<void>((done) => {
  const t = setTimeout(done, ms);
  wake = () => { clearTimeout(t); done(); };
});

