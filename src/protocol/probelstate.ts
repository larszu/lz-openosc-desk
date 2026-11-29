// The crosspoint table of a SW-P-08 router after the packets so far (issue #117): one row per
// matrix / level / destination with its current source. Pure: reads the packets of parseProbel
// and re-reads their DATA through probelMessage, so table and packet list cannot disagree.
//
// Rows are keyed by matrix, level and destination alone, as VISCA rows are by camera: the panel's
// connects (TX) and the router's connected replies (RX) usually sit on two lines, so a line is not
// a router.
import { probelMessage, probelPacketData, type Crosspoint } from './probel';
import { applyPatch, recentFields } from './statefields';
import { TSL_RECENT } from './tsl';
import type { Packet } from './types';

// How long a connect may wait for its CONNECTED (cmd 04 / 132) before it counts as unconfirmed.
// [88] 7.2.2 sets a 1 s timeout for the low-level ACK only and names no time for the route itself
// ("Router connect delay ... then", Appendix 1 10.3); a router switches in a frame or two, so half
// a second leaves room for a busy controller and still catches a connect that never happened.
export const PROBEL_CONFIRM_S = 0.5;

// reported: from the router (tally, connected, tally dump); commanded: a connect the router may
// not have made yet (see confirm).
type By = 'reported' | 'commanded';
// The last connect to this crosspoint: confirmed by a CONNECTED within PROBEL_CONFIRM_S, late (one
// came, after it), other (the router connected another source), unconfirmed (none came and the
// capture ran on past the window), pending (none came, but the capture ended within the window).
type Confirm = 'confirmed' | 'late' | 'other' | 'unconfirmed' | 'pending';

export type ProbelField = 'src' | 'by' | 'badSource' | 'confirm' | 'unconfirmed';

export type ProbelRow = {
  matrix: number; level: number; dest: number;
  src: number | null; by: By | null; badSource: boolean;
  confirm: Confirm | null;
  // Connects to this crosspoint not confirmed within PROBEL_CONFIRM_S (late ones included).
  unconfirmed: number;
  // t of the last change of any field; changed: the fields that changed within the last
  // TSL_RECENT state updates.
  changedAt: number | null; changed: Set<ProbelField>;
};

type Slot = Omit<ProbelRow, 'changed'> & { at: Partial<Record<ProbelField, number>>; pending: { src: number; t: number } | null };
type Patch = Partial<Pick<ProbelRow, ProbelField>>;

const keyOf = (pt: Crosspoint) => `${pt.matrix}/${pt.level}/${pt.dest}`;
const empty = (pt: Crosspoint): Slot => ({
  matrix: pt.matrix, level: pt.level, dest: pt.dest, src: null, by: null, badSource: false, confirm: null, unconfirmed: 0,
  changedAt: null, at: {}, pending: null,
});

// A connect still waiting at `now`, past its window: unconfirmed.
function expire(s: Slot, now: number): Patch {
  if (!s.pending || now - s.pending.t <= PROBEL_CONFIRM_S) return {};
  s.pending = null;
  return { confirm: 'unconfirmed', unconfirmed: s.unconfirmed + 1 };
}

const CONNECT = new Set([0x02, 0x82]);
const CONNECTED = new Set([0x04, 0x84]);

// One crosspoint of one message as a state patch.
function patchOf(s: Slot, cmd: number, pt: Crosspoint, t: number): Patch {
  if (pt.src === null) return {};
  const reported = { src: pt.src, by: 'reported' as const, badSource: !!pt.badSource };
  if (CONNECT.has(cmd)) {
    const was = expire(s, t);
    s.pending = { src: pt.src, t };
    return { ...was, src: pt.src, by: 'commanded', confirm: 'pending' };
  }
  if (CONNECTED.has(cmd) && s.pending) {
    const { src, t: t0 } = s.pending;
    s.pending = null;
    if (t - t0 > PROBEL_CONFIRM_S) return { ...reported, confirm: 'late', unconfirmed: s.unconfirmed + 1 };
    return { ...reported, confirm: src === pt.src ? 'confirmed' : 'other' };
  }
  // Tally, tally dump, or a connected nobody asked for here (another panel's connect).
  return reported;
}

// The table, sorted by matrix, level, destination. Only packets whose check passed set state; a
// tally dump fills one row per destination it carries. null: no crosspoint message yet.
export function probelState(packets: Packet[], recent = TSL_RECENT): ProbelRow[] | null {
  const rows = new Map<string, Slot>();
  const sorted = packets.filter((p) => p.proto === 'probel').sort((a, b) => a.t - b.t);
  // The capture's end: a connect whose window reaches past it is still pending, not unconfirmed.
  const end = sorted.at(-1)?.t ?? 0;
  let n = 0;
  const apply = (s: Slot, patch: Patch, t: number) => { if (applyPatch(s, patch, t, n + 1)) n++; };
  for (const p of sorted) {
    if (p.check !== 'ok') continue;
    const data = probelPacketData(p), m = data && probelMessage(data);
    if (!m || m.errs.length) continue;
    for (const pt of m.points) {
      const k = keyOf(pt);
      const s = rows.get(k) ?? rows.set(k, empty(pt)).get(k)!;
      apply(s, patchOf(s, m.cmd, pt, p.t), p.t);
    }
  }
  for (const s of rows.values()) apply(s, expire(s, end), end);
  if (!rows.size) return null;
  return [...rows.values()].sort((a, b) => a.matrix - b.matrix || a.level - b.level || a.dest - b.dest)
    .map(({ at, pending: _p, ...r }) => ({ ...r, changed: recentFields(at, n, recent) }));
}
