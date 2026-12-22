// The alarm for a recording that gets no more readings (#152): the meter stops answering, or the link drops, which ends
// the log. Watched while logging or armed only. The strip in App.tsx says it in every view, the sound is a choice.
import { dmmRec, recChanged } from '../dmmlog';
import { useDev } from '../store';
import { alert, get, now, set } from './core';

// The meter gives ~3 readings/s, on a slow function one in 2 s (dmm.ts waitsForReading).
const SILENT_MS = 10_000;
// And this many polls in a row without news: a hidden tab's timers can sleep a minute, that alone is no silence.
const SILENT_POLLS = 5;

let seenAt = now(); // the last new reading, or when the watch began
let misses = 0;
let told = false; // this silence was reported: hiding the strip doesn't bring it back

const watched = () => get().logging || get().armed;

function lost(why: 'silent' | 'link') {
  told = true;
  set({ dataLost: { why, at: Date.now() - (now() - seenAt) } });
  if (get().lostSound) alert('low');
}

function restart() {
  seenAt = now();
  misses = 0;
  told = false;
  if (get().dataLost?.why === 'silent') set({ dataLost: null });
}

// One poll of the meter (dmm.ts): it brought a new reading, or none. A held reading stands still on purpose.
export function dataPolled(fresh: boolean) {
  if (fresh || !watched() || get().dmm.hold) return restart();
  misses++;
  if (misses >= SILENT_POLLS && now() - seenAt >= SILENT_MS && !told) {
    // The line breaks at the last reading: held on through the silence it would look like a steady value.
    if (get().logging && dmmRec.last !== undefined && dmmRec.gap(dmmRec.last)) set(recChanged());
    lost('silent');
  }
}

// The link is gone without the user asking for it: called before the log ends (index.ts).
export function linkLost() {
  if (watched()) lost('link');
}

// A new session starts clean; a stopped one has nothing left to go silent. 'link' stays: it says why the log ended.
useDev.subscribe((s, prev) => {
  const on = s.logging || s.armed, was = prev.logging || prev.armed;
  if (on === was) return;
  restart();
  if (on && get().dataLost) set({ dataLost: null });
});

export const hideDataLost = () => set({ dataLost: null });
export const setLostSound = (lostSound: boolean) => set({ lostSound });
