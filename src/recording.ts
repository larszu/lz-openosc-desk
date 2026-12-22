// The multimeter's recording as fixed-size typed columns: appending never copies, and the chart and
// the saved copy read it in O(window) / O(new chunks), whatever its length.

export const REC_MAX = 1_800_000; // valid readings: ~7 days at 3/s, ~29 MB
const SHIFT = 10, CHUNK = 1 << SHIFT;
// Per-block min/max lets a wide chart column skip the block's readings.
const BSHIFT = 6, BLOCK = 1 << BSHIFT;
// The meter's charge counter joins two readings at most this far apart (firmware dmm/charge.hpp).
const MAX_GAP_S = 2;

type Chunk = {
  t: Float64Array; v: Float64Array; // v NaN = gap (OL, blank or pause)
  // Per block. Its first and last time live here too: reading them from `t` costs a cache miss each.
  t0: Float64Array; t1: Float64Array; lo: Float64Array; tlo: Float64Array; hi: Float64Array; thi: Float64Array; gap: Uint8Array;
};
export type SavedChunk = { t: Float64Array; v: Float64Array };
// A logging session, Start/Arm to Stop/Disarm: its press time, its first lap's index in `laps`, its end (NaN while
// it lasts). A lap is one stretch of logging inside it; with Repeat many.
export type Session = { t0: number; lap: number; end: number };

const newChunk = (): Chunk => {
  const b = CHUNK / BLOCK;
  return {
    t: new Float64Array(CHUNK), v: new Float64Array(CHUNK), t0: new Float64Array(b), t1: new Float64Array(b),
    lo: new Float64Array(b).fill(Infinity), tlo: new Float64Array(b), hi: new Float64Array(b).fill(-Infinity), thi: new Float64Array(b), gap: new Uint8Array(b),
  };
};

export class Recording {
  chunks: Chunk[] = [];
  length = 0;
  valid = 0;
  gen = 0; // moves when the contents are replaced (clear, load), not when they grow
  coulombs = 0; // the meter's rule: trapezoid between valid readings ≤ MAX_GAP_S apart
  // The charge run (firmware ChargeCounter's `linked_`): the last joining reading's raw time (NaN = no run:
  // start, gap, REL / HOLD) and current. Raw, not the clamped `t`: a clock step back skips one interval only.
  private runT = NaN;
  private runA = 0;
  // Each lap's first valid reading, so a lap of only OL never counts. A narrow start/stop band can make a lap every
  // two readings: ponytail: one growable array, ~3.6 MB at REC_MAX; chunk it like the readings if that ever matters.
  laps = new Uint32Array(256);
  lapN = 0;
  sessions: Session[] = [];
  private lapDue = false;
  private longest = 0; // the current session's closed laps, so no readout scans them all

  t(i: number) { return this.chunks[i >> SHIFT].t[i & (CHUNK - 1)]; }
  v(i: number) { return this.chunks[i >> SHIFT].v[i & (CHUNK - 1)]; }
  get first(): number | undefined { return this.length ? this.t(0) : undefined; }
  get last(): number | undefined { return this.length ? this.t(this.length - 1) : undefined; }

  // Ties keep the earlier minimum and the later maximum, as `decimate` scans. `joins` false (a reading
  // under REL or HOLD) ends the charge run, as a gap does.
  push(time: number, v: number, joins = true) {
    const i = this.length, slot = i & (CHUNK - 1);
    if (this.lapDue && !Number.isNaN(v)) this.newLap(i);
    if (!slot) this.chunks.push(newChunk());
    const c = this.chunks[i >> SHIFT], b = slot >> BSHIFT;
    const t = i ? Math.max(time, this.t(i - 1)) : time; // sorted through a clock step: windows binary-search
    this.charge(time, v, joins);
    c.t[slot] = t;
    c.v[slot] = v;
    if (!(slot & (BLOCK - 1))) c.t0[b] = t;
    c.t1[b] = t;
    this.length++;
    if (Number.isNaN(v)) { c.gap[b] = 1; return; }
    this.valid++;
    if (v < c.lo[b]) { c.lo[b] = v; c.tlo[b] = t; }
    if (v >= c.hi[b]) { c.hi[b] = v; c.thi[b] = t; }
  }

  private charge(time: number, a: number, joins: boolean) {
    const links = joins && !Number.isNaN(a), dt = time - this.runT; // NaN without a run: fails the test
    if (links && dt >= 0 && dt <= MAX_GAP_S) this.coulombs += ((this.runA + a) / 2) * dt;
    this.runT = links ? time : NaN;
    this.runA = a;
  }

  // A break after the last value; false when there is none to break.
  gap(t: number) {
    if (!this.length || Number.isNaN(this.v(this.length - 1))) return false;
    this.push(t, NaN);
    return true;
  }

  clear() {
    this.chunks = [];
    this.length = this.valid = this.coulombs = 0;
    this.runT = NaN;
    this.lapN = this.longest = 0;
    this.sessions = [];
    this.lapDue = false;
    this.gen++;
  }

  // A session that ended with no lap is dropped, so the CSV numbers have no holes.
  beginSession(t0: number) {
    const s = this.sessions.at(-1);
    if (s && s.lap === this.lapN) this.sessions.pop();
    this.sessions.push({ t0, lap: this.lapN, end: NaN });
    this.longest = 0;
  }

  endSession(t: number) {
    const s = this.sessions.at(-1);
    if (s && Number.isNaN(s.end)) s.end = t;
  }

  // The next valid reading starts a lap.
  startLap() { this.lapDue = true; }

  private newLap(i: number) {
    const k = this.lapN - 1, s = this.sessions.at(-1);
    if (s && k >= s.lap) this.longest = Math.max(this.longest, this.lapSpan(k, i));
    if (this.lapN === this.laps.length) { const a = new Uint32Array(this.laps.length * 2); a.set(this.laps); this.laps = a; }
    this.laps[this.lapN++] = i;
    this.lapDue = false;
  }

  // Lap k's first reading to its last valid one before `end` (the next lap's start).
  private lapSpan(k: number, end = k + 1 < this.lapN ? this.laps[k + 1] : this.length) {
    let j = end - 1;
    while (j > this.laps[k] && Number.isNaN(this.v(j))) j--;
    return this.t(j) - this.t(this.laps[k]);
  }

  // The shown session's duration in s: to `now` while it lasts. Null with no session.
  elapsed(now: number) {
    const s = this.sessions.at(-1);
    return s ? (Number.isNaN(s.end) ? now : s.end) - s.t0 : null;
  }

  sessionLaps() {
    const s = this.sessions.at(-1);
    return s ? this.lapN - s.lap : 0;
  }

  // The session's longest lap in s; `now` measures the lap in progress (while logging), null takes its last reading.
  // An ended session has none in progress.
  longestLap(now: number | null) {
    const k = this.lapN - 1, s = this.sessions.at(-1);
    if (!s || k < s.lap) return 0;
    return Math.max(this.longest, now === null || !Number.isNaN(s.end) ? this.lapSpan(k) : now - this.t(this.laps[k]));
  }

  // After `load`: the saved laps and sessions, or for a copy saved without them one session of one lap. The last
  // session with a lap is closed at its last valid reading (a crashed page never ended it).
  restoreLaps(laps?: Uint32Array, sessions?: Session[]) {
    let first = 0, last = this.length - 1;
    while (first < this.length && Number.isNaN(this.v(first))) first++;
    while (last > 0 && Number.isNaN(this.v(last))) last--;
    if (first === this.length) return;
    this.laps = laps?.length ? laps.slice() : Uint32Array.of(first);
    this.lapN = this.laps.length;
    this.sessions = sessions?.length ? sessions.map((s) => ({ ...s })) : [{ t0: this.t(first), lap: 0, end: NaN }];
    // A session saved before its first lap (Continue, then only OL, then the crash) shows the one before it.
    while (this.sessions.length > 1 && this.sessions.at(-1)!.lap >= this.lapN) this.sessions.pop();
    const s = this.sessions.at(-1)!;
    if (Number.isNaN(s.end)) s.end = this.t(last);
    this.longest = 0;
    for (let k = s.lap; k < this.lapN - 1; k++) this.longest = Math.max(this.longest, this.lapSpan(k));
  }

  chunk(k: number): SavedChunk {
    const n = Math.min(CHUNK, this.length - k * CHUNK), c = this.chunks[k];
    return { t: c.t.slice(0, n), v: c.v.slice(0, n) };
  }

  load(saved: SavedChunk[]) {
    this.clear();
    for (const s of saved) for (let j = 0; j < s.t.length; j++) this.push(s.t[j], s.v[j]);
  }

  // The CSV in one string per chunk: a 1.8 M-row log never becomes one string. Sessions with a lap are
  // numbered from 1, laps from 1 in each session.
  csvParts(label: string, unit: string) {
    const parts = ['time,function,value,unit,session,lap\n'];
    let li = 0, si = 0, session = 0, lap = 0;
    this.chunks.forEach(({ t, v }, k) => {
      let s = '';
      for (let j = 0; j < Math.min(CHUNK, this.length - k * CHUNK); j++) {
        if (Number.isNaN(v[j])) continue;
        for (; li < this.lapN && this.laps[li] <= k * CHUNK + j; li++) {
          let begins = false;
          for (; si < this.sessions.length && this.sessions[si].lap <= li; si++) begins = true;
          if (begins) { session++; lap = 0; }
          lap++;
        }
        s += `${new Date(t[j] * 1000).toISOString()},${label},${v[j]},${unit},${session},${lap}\n`;
      }
      parts.push(s);
    });
    return parts;
  }
}

// Last index with t <= x, -1 when none.
function find(r: Recording, x: number) {
  let lo = 0, hi = r.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (r.t(m) <= x) lo = m + 1;
    else hi = m;
  }
  return lo - 1;
}

// `gaps`: the first gap's time in each column, for the chart's markers (a short gap is narrower than a
// pixel on a wide window).
export type Trace = { t: number[]; v: (number | null)[]; gaps: number[] };
type Point = [t: number, v: number | null];

// One chart column: its min and max reading, and its first and last gap (index of the gap entry).
class Column {
  lo = Infinity; tlo = 0; hi = -Infinity; thi = 0; g1 = -1; g2 = -1;
  low(v: number, t: number) { if (v < this.lo) { this.lo = v; this.tlo = t; } }
  high(v: number, t: number) { if (v >= this.hi) { this.hi = v; this.thi = t; } }

  // Its min and max in time order (one point when they are the same reading).
  values(put: (t: number, v: number) => void) {
    if (this.lo > this.hi) return;
    const lowFirst = this.tlo <= this.thi;
    put(lowFirst ? this.tlo : this.thi, lowFirst ? this.lo : this.hi);
    if (this.thi !== this.tlo || this.hi !== this.lo) put(lowFirst ? this.thi : this.tlo, lowFirst ? this.hi : this.lo);
  }

  // Into `out` in time order. A gap draws the held value to its time, then breaks the line.
  emit(r: Recording, out: Trace) {
    if (this.g1 < 0) return this.values((t, v) => { out.t.push(t); out.v.push(v); }); // the common case, no sort
    out.gaps.push(r.t(this.g1));
    const pts: Point[] = [];
    this.values((t, v) => pts.push([t, v]));
    for (const g of this.g2 === this.g1 ? [this.g1] : [this.g1, this.g2]) {
      if (g > 0 && !Number.isNaN(r.v(g - 1))) pts.push([r.t(g), r.v(g - 1)]);
      pts.push([r.t(g), null]);
    }
    for (const [t, v] of pts.sort((p, q) => p[0] - q[0])) { out.t.push(t); out.v.push(v); }
  }
}

// What the trend draws for [x0, x1] in `cols` columns, plus the reading held into it from before x0:
// every reading in a sparse column, the real min and max of a full one (a transient is never smoothed
// away). A block wholly inside one column is read from its summary; the readings at column edges are
// still scanned (a summary tree would remove that, not needed at a few calls per second).
export function decimate(r: Recording, x0: number, x1: number, cols = 1200): Trace {
  const out: Trace = { t: [], v: [], gaps: [] }, end = find(r, x1);
  const w = x1 > x0 ? (x1 - x0) / cols : 1;
  let cur = NaN, c = new Column();
  for (let i = Math.max(0, find(r, x0)); i <= end;) {
    const ch = r.chunks[i >> SHIFT], slot = i & (CHUNK - 1), b = slot >> BSHIFT, start = !(slot & (BLOCK - 1));
    const t = start ? ch.t0[b] : ch.t[slot], k = Math.floor((t - x0) / w);
    if (k !== cur) { c.emit(r, out); c = new Column(); cur = k; } // an empty column emits nothing
    if (start && i + BLOCK - 1 <= end && !ch.gap[b] && Math.floor((ch.t1[b] - x0) / w) === k) {
      c.low(ch.lo[b], ch.tlo[b]);
      c.high(ch.hi[b], ch.thi[b]);
      i += BLOCK;
      continue;
    }
    const v = ch.v[slot];
    if (Number.isNaN(v)) { if (c.g1 < 0) c.g1 = i; c.g2 = i; }
    else { c.low(v, t); c.high(v, t); }
    i++;
  }
  c.emit(r, out);
  return out;
}

type Mark = { gen: number; length: number };
type FlushPlan = { clear: boolean; from: number | null }; // from: first chunk to write, null = none

// What one flush writes, given what storage holds (`saved`, length 0 = nothing) and the recording now.
export function flushPlan(saved: Mark, rec: Mark & { valid: number }): FlushPlan | null {
  if (!rec.valid) return saved.length ? { clear: true, from: null } : null;
  if (rec.gen !== saved.gen) return { clear: true, from: 0 }; // replaced: old chunks past the new end must go
  if (rec.length === saved.length) return null;
  return { clear: false, from: saved.length >> SHIFT }; // the chunk holding the first unsaved entry
}
