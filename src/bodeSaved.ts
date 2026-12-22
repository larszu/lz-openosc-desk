// The Bode refs and last sweeps in storage (one localStorage key, a few KB): read at start, written whenever
// `bodeSaved` changes. A write that fails says so and the copy in memory stays. Two tabs: the last write wins.
import { bodeKey, parseSaved, refFromCsv, refPts, savedJson, type BodeKey, type RefPt, type Slots } from './bodeRefs';
import { t } from './i18n';
import { fail } from './io/core';
import { useDev } from './store';

const KEY = 'openosc-panel.bode';
const get = useDev.getState;

const setSlot = (key: BodeKey, i: 0 | 1, ref: Slots[number]) => {
  const s = get().bodeSaved, slots: Slots = [...s.refs[key]];
  slots[i] = ref;
  get().set({ bodeSaved: { ...s, refs: { ...s.refs, [key]: slots } } });
};

// The live result before any normalising: gain in Sweep, |Z| (current R) in Impedance. Cleaned like a loaded file.
export function keepBodeRef(key: BodeKey, i: 0 | 1, pts: RefPt[]) {
  const ok = refPts(key, pts);
  if (ok) setSlot(key, i, { pts: ok, source: { time: Date.now() } });
}

// This app's CSV of the workspace; another file leaves the slot and says why.
export function loadBodeRef(key: BodeKey, i: 0 | 1, file: string, text: string) {
  const r = refFromCsv(key, text);
  if ('error' in r) return fail(r.error);
  setSlot(key, i, { pts: r.pts, source: { file } });
}

export function clearBodeRef(key: BodeKey, i: 0 | 1) {
  setSlot(key, i, null);
  if (key === 'points' && get().bodeNorm === i) get().set({ bodeNorm: null });
}

// The kept sweep back as the live result, with its plan and (Impedance) the R it was measured with.
export function restoreLast(key: BodeKey) {
  const st = get(), last = st.bodeSaved.last[key];
  if (!last || st.bode.running) return;
  st.patch('bode', { [key]: last.pts, ran: { ...st.bode.ran, [key]: last.ran } });
  st.set({ bodeRestored: { ...st.bodeRestored, [key]: last.time }, ...(last.r ? { bodeR: last.r } : {}) });
}

export function loadBodeSaved() {
  let raw: string | null = null;
  try { raw = localStorage.getItem(KEY); } catch { /* nothing kept */ }
  get().set({ bodeSaved: parseSaved(raw) });
  useDev.subscribe((s, prev) => {
    if (s.bodeSaved !== prev.bodeSaved) {
      try {
        localStorage.setItem(KEY, savedJson(s.bodeSaved));
        if (s.bodeUnstored) s.set({ bodeUnstored: false });
      } catch {
        s.set({ bodeUnstored: true });
        fail(t('Bode references and the last sweep could not be stored: they last until the page is reloaded.'));
      }
    }
    if (s.bode.running === prev.bode.running) return;
    const key = bodeKey(s.workspace.bode); // the tabs are locked while a sweep runs
    if (s.bode.running) {
      const { [key]: _, ...rest } = s.bodeRestored;
      s.set({ bodeRestored: rest });
    } else if (s.bode[key].length) {
      const last = { pts: s.bode[key], ran: s.bode.ran[key], time: Date.now(), ...(key === 'zPoints' ? { r: s.bodeR } : {}) };
      s.set({ bodeSaved: { ...s.bodeSaved, last: { ...s.bodeSaved.last, [key]: last } } });
    }
  });
}
