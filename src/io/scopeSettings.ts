// The scope's settings over SCPI: edits as commands (scopeDiff), the status/settings queries and their replies.
import type { State } from '../store';
import { REDUCTIONS, TIMEBASES, TRIG_READ_TYPES, VDIV_MV, fwHas, isBand, type TrigWhen, vdiv } from '../device';
import { finite, get, link, nearest, now, num, on, onOff } from './core';
import { swapChan } from '../link';

type Scope = State['scope'];
type Status = State['scopeStatus'];

export function scopeDiff(a: Scope, b: Scope): string[] {
  const c: string[] = [];
  b.ch.forEach((B, i) => {
    const A = a.ch[i], n = `CHAN${i + 1}`, vd = vdiv(B);
    if (A.on !== B.on) c.push(`${n}:DISP ${onOff(B.on)}`);
    if (A.coup !== B.coup) c.push(`${n}:COUP ${B.coup}`);
    if (A.probe !== B.probe) c.push(`${n}:PROB ${B.probe}`);
    const scal = A.vdivMv !== B.vdivMv || A.probe !== B.probe;
    if (scal) c.push(`${n}:SCAL ${vd}`);
    // ponytail: Rigol sign convention assumed (shown = v + offset); flip here if traces move the wrong way.
    if (scal || A.offsetDiv !== B.offsetDiv) c.push(`${n}:OFFS ${+((B.offsetDiv - B.shiftDiv) * vd).toPrecision(4)}`); // the meter's view shift stays (#64)
  });
  if (a.tb !== b.tb) c.push(`TIM:SCAL ${TIMEBASES[b.tb]}`);
  if (a.hoff !== b.hoff) c.push(`TIM:OFFS ${+b.hoff.toPrecision(4)}`);
  c.push(...trigDiff(a.trig, b.trig, qualTrig()));
  if (a.sweep !== b.sweep && b.sweep !== 'SING') c.push(`TRIG:SWE ${b.sweep}`);
  if (a.mdepth !== b.mdepth) c.push(`ACQ:MDEP ${b.mdepth}`);
  if (a.roll !== b.roll) c.push(`ACQ:ROLL ${onOff(b.roll)}`);
  // ACQ:INT doesn't release the held record as the other settings do (Engine::apply), and the meter refuses
  // it (-221, 'Cannot change interleave now') while one is held (0.23.10 scope.cpp / FrameStore::drop).
  if (a.interleave !== b.interleave) c.push('WAV:SNAP', `ACQ:INT ${b.interleave}`);
  if (a.reduction !== b.reduction) c.push(`DISP:CONT REDUCTION,${REDUCTIONS.indexOf(b.reduction)}`);
  return c;
}

type Trig = Scope['trig'];
const volts = (v: number) => +v.toPrecision(4);

// qual: the firmware has the qualified types (FW.qualTrig); without it only Edge settings go out.
// TRIG:MODE goes first: the meter may move the levels on a type change (measured 0.21.19), and
// flushScope's readSoon reads them back. TRIG:EDGE:LEV in a band type writes a raw band end, so the
// band types set their levels with LEV:LOW/HIGH only.
export function trigDiff(t: Trig, u: Trig, qual: boolean): string[] {
  const c: string[] = [];
  const band = qual && isBand(u.type);
  if (qual && t.type !== u.type) c.push(`TRIG:MODE ${u.type}`);
  if (t.src !== u.src) c.push(`TRIG:EDGE:SOUR CHAN${u.src}`);
  if (t.slope !== u.slope) c.push(`TRIG:EDGE:SLOP ${u.slope}`); // also TRIG:POL: one firmware field
  if (qual) c.push(...qualDiff(t, u));
  if (band) c.push(...bandCmds(t, u));
  else if (t.level !== u.level) c.push(`TRIG:EDGE:LEV ${volts(u.level)}`);
  if (t.nrej !== u.nrej) c.push(`TRIG:EDGE:NREJ ${onOff(u.nrej)}`);
  if (t.pos !== u.pos) c.push(`TRIG:POS ${u.pos}`);
  return c;
}

function qualDiff(t: Trig, u: Trig): string[] {
  const c: string[] = [];
  if (t.when !== u.when) c.push(`TRIG:WHEN ${u.when}`);
  if (t.tLow !== u.tLow) c.push(`TRIG:TIME:LOW ${u.tLow}`);
  if (t.tUpp !== u.tUpp) c.push(`TRIG:TIME:UPP ${u.tUpp}`);
  return c;
}

// The band's changed ends as `TRIG:LEV:LOW <v>` / `TRIG:LEV:HIGH <v>` (volts via `volts()`).
// The meter refuses (-222) a HIGH below its current LOW, or a LOW above its current HIGH (measured
// 0.21.19), so the order must keep every intermediate band valid, for a move up, a move down, a widen
// and a narrow. `t` is what the meter has now, `u` what we want.
function bandCmds(t: Pick<Trig, 'lvLow' | 'lvHigh'>, u: Pick<Trig, 'lvLow' | 'lvHigh'>): string[] {
  const low = t.lvLow !== u.lvLow ? [`TRIG:LEV:LOW ${volts(u.lvLow)}`] : [];
  const high = t.lvHigh !== u.lvHigh ? [`TRIG:LEV:HIGH ${volts(u.lvHigh)}`] : [];
  // Rising, the new high is above the old low; otherwise the new low goes first, below the old high.
  return u.lvHigh > t.lvHigh ? [...high, ...low] : [...low, ...high];
}

export const STATUS_Q = {
  stat: 'TRIG:STAT?', swe: 'TRIG:SWE?', srate: 'ACQ:SRAT?', ist: 'ACQ:INT:STAT?', prog: 'ACQ:PROG?',
  fc1: 'CHAN1:FCNT?', fc2: 'CHAN2:FCNT?', qual: 'MEAS:FCNT:QUAL?', rem: 'SYST:REM?',
};
export const SETTINGS_Q = {
  tb: 'TIM:SCAL?', hoff: 'TIM:OFFS?', src: 'TRIG:EDGE:SOUR?', slope: 'TRIG:EDGE:SLOP?', lev: 'TRIG:EDGE:LEV?',
  nrej: 'TRIG:EDGE:NREJ?', pos: 'TRIG:POS?', mdep: 'ACQ:MDEP?', roll: 'ACQ:ROLL?', int: 'ACQ:INT?',
  d1: 'CHAN1:DISP?', c1: 'CHAN1:COUP?', p1: 'CHAN1:PROB?', s1: 'CHAN1:SCAL?', o1: 'CHAN1:OFFS?',
  d2: 'CHAN2:DISP?', c2: 'CHAN2:COUP?', p2: 'CHAN2:PROB?', s2: 'CHAN2:SCAL?', o2: 'CHAN2:OFFS?',
};
// Qualified trigger settings (FW.qualTrig): never sent to older firmware, which answers -113. No TRIG:POL?:
// it is TRIG:EDGE:SLOP? (one field). LEV:LOW/HIGH answer in every type (measured 0.21.19).
export const QUAL_Q = {
  type: 'TRIG:MODE?', when: 'TRIG:WHEN?', tLow: 'TRIG:TIME:LOW?', tUpp: 'TRIG:TIME:UPP?', lvLow: 'TRIG:LEV:LOW?', lvHigh: 'TRIG:LEV:HIGH?',
};
type Settings = Record<keyof typeof SETTINGS_Q, string>;
type QualReply = Record<keyof typeof QUAL_Q, string>;
export type StatusReply = Record<keyof typeof STATUS_Q, string>;
const qualTrig = () => fwHas(get().idn?.fw, 'qualTrig');

export const byKey = <K extends string>(q: Record<K, string>, vals: string[]) =>
  Object.fromEntries(Object.keys(q).map((k, i) => [k, vals[i]])) as Record<K, string>;

// ACQ:INT? answers 1, 0 or AUTO. The wiki says AUTO is ZT706S-only; the firmware offers it on both
// boards (backend.cpp interleave(), since ≤ 0.21.4; a ZT703S on 0.21.9 answers AUTO).
const interleaveOf = (r: string) => (r.toUpperCase() === 'AUTO' ? 'AUTO' : on(r) ? 'ON' : 'OFF');

// ACQ:INT:STAT? = "<active>,<blocker bits>".
export function interleaveState(r: string): Status['interleave'] {
  const [active, blockers] = r.split(',').map(Number);
  return Number.isFinite(active) ? { active: active === 1, blockers: blockers || 0 } : null;
}

// ACQ:PROG? = "<active>,<sequence>,<words>,<status>"; active while a slow (gated) or Roll record
// fills. The sequence moves with each new record (Roll: one endless record), so `since` = when this
// record started, in host time. A record takes longer than its length (1 s/div: ~22 s, measured 0.21.9).
export function captureOf(r: string, prev: Status['capture']): Status['capture'] {
  const [a, seq] = r.split(',').map(Number), active = a === 1;
  return { active, seq, since: active && prev.active && seq === prev.seq ? prev.since : now() };
}

export const sweepOf = (r: string): Scope['sweep'] => (r.startsWith('SING') ? 'SING' : r.startsWith('NORM') ? 'NORM' : 'AUTO');

// The status, settings and qualified-trigger replies by key, after the `head` queries. On the 0.22 level
// the meter's grouped ACQ:STAT? / ACQ:SETT? (0.22.9) answer the same fields in the same order, `|` between
// them, one device pass each instead of 35 (scpi/scope.cpp StatusFields / SettingFields). null: a grouped
// reply too short to trust; that read is dropped and the session goes back to single queries.
type ScopeReplies = { status: StatusReply; settings: Settings | null; qual: QualReply | null; view: string[] };
// The meter's per-channel view shift (permille of the screen height, 500 = none): not part of ACQ:SETT?.
// POSITION<n> names the meter's input even under Swap CH1/CH2 (remote/menus.cpp), and it is no CHANn for Link to swap.
// Then the Display → Samples row (FW.mean), as `index,"name"`.
const VIEW_Q = ['DISP:CONT? POSITION1', 'DISP:CONT? POSITION2'];
const viewQ = (settings: boolean) => {
  const fw = get().idn?.fw;
  if (!settings || !fwHas(fw, 'v023')) return [];
  return [...(link.swapped ? VIEW_Q.toReversed() : VIEW_Q), ...(fwHas(fw, 'mean') ? ['DISP:CONT? REDUCTION'] : [])];
};
export async function readScopeReplies(settings: boolean, head: string[] = []): Promise<ScopeReplies | null> {
  if (groupedReads()) return readGrouped(settings, head);
  const qual = settings && qualTrig();
  const view = viewQ(settings);
  const more = settings ? [...Object.values(SETTINGS_Q), ...(qual ? Object.values(QUAL_Q) : []), ...view] : [];
  // *CLS: the counter queues -230 when there's no signal; don't let the queue fill.
  const vals = (await link.texts([...head, ...Object.values(STATUS_Q), ...more, '*CLS'])).slice(head.length);
  return splitReplies(vals, settings, qual, view.length ? vals.slice(-view.length) : []);
}

const STATUS_N = Object.keys(STATUS_Q).length, SETTINGS_N = Object.keys(SETTINGS_Q).length, QUAL_N = Object.keys(QUAL_Q).length;

function splitReplies(vals: string[], settings: boolean, qual: boolean, view: string[]): ScopeReplies {
  const at = STATUS_N + SETTINGS_N;
  return {
    status: byKey(STATUS_Q, vals),
    settings: settings ? byKey(SETTINGS_Q, vals.slice(STATUS_N, at)) : null,
    qual: settings && qual ? byKey(QUAL_Q, vals.slice(at)) : null,
    view,
  };
}

// A grouped reply on a swapped link (Link.swapped): the fields of input 1 and 2 trade places, as the single
// queries' CHAN1/CHAN2 do in Link, and the trigger source names the other channel.
const PAIRS: [keyof StatusReply, keyof StatusReply][] = [['fc1', 'fc2']];
const SETTING_PAIRS: [keyof Settings, keyof Settings][] = [['d1', 'd2'], ['c1', 'c2'], ['p1', 'p2'], ['s1', 's2'], ['o1', 'o2']];
export function swapGrouped(r: ScopeReplies): ScopeReplies {
  const status = { ...r.status }, settings = r.settings && { ...r.settings };
  for (const [a, b] of PAIRS) [status[a], status[b]] = [status[b], status[a]];
  if (settings) {
    for (const [a, b] of SETTING_PAIRS) [settings[a], settings[b]] = [settings[b], settings[a]];
    settings.src = swapChan(settings.src);
  }
  return { ...r, status, settings };
}

// The connection (`link.opens`) whose grouped reply came back short: single queries until the next one.
let groupedOff = -1;
const groupedReads = () => fwHas(get().idn?.fw, 'v022') && link.opens !== groupedOff;

async function readGrouped(settings: boolean, head: string[]): Promise<ScopeReplies | null> {
  const [stat, sett, ...view] = (await link.texts([...head, 'ACQ:STAT?', ...(settings ? ['ACQ:SETT?'] : []), ...viewQ(settings), '*CLS'])).slice(head.length);
  const status = fields(stat, STATUS_N), rest = settings ? fields(sett, SETTINGS_N + QUAL_N) : [];
  if (status && rest) { // ACQ:SETT? always carries the qualified fields
    const r = splitReplies([...status, ...rest], settings, true, view);
    return link.swapped ? swapGrouped(r) : r; // its per-channel fields come in the meter's input order, unlike the single queries
  }
  // A whole NAN is a query that failed this once (busy, -230): drop the read. Too few fields: the format moved.
  if (stat !== 'NAN' && sett !== 'NAN') {
    groupedOff = link.opens;
    console.warn('[openosc] grouped scope reply too short; single queries for this connection', { stat, sett });
  }
  return null;
}

// The first `n` fields of a grouped reply; fields a later firmware appends are ignored. Commas stay inside
// a field (ACQ:INT:STAT?, ACQ:PROG?, MEAS:FCNT:QUAL?).
function fields(reply: string, n: number): string[] | null {
  const f = reply.split('|');
  return f.length >= n ? f.slice(0, n) : null;
}

const TRIG_WHENS: TrigWhen[] = ['ANY', 'LESS', 'GRE', 'INS', 'OUTS'];
const oneOf = <T extends string>(r: string, all: readonly T[], cur: T) => all.find((x) => x === r.toUpperCase()) ?? cur;

function qualOf(r: QualReply, t: Scope['trig']): Partial<Scope['trig']> {
  return {
    type: oneOf(r.type, TRIG_READ_TYPES, t.type), when: oneOf(r.when, TRIG_WHENS, t.when),
    tLow: finite(r.tLow, t.tLow), tUpp: finite(r.tUpp, t.tUpp), lvLow: finite(r.lvLow, t.lvLow), lvHigh: finite(r.lvHigh, t.lvHigh),
  };
}

// q: the qualified trigger replies, null on firmware without them (the fields then keep their value).
export function settingsOf(r: Settings, q: QualReply | null, view: string[]): Partial<Scope> {
  const cur = get().scope;
  const ch = (i: 0 | 1) => {
    const n = i + 1, probe = num(r[`p${n}` as 'p1']), vd = num(r[`s${n}` as 's1']), offs = num(r[`o${n}` as 'o1']);
    const c = cur.ch[i];
    // Permille down the 8-div screen. NAN (row unavailable) keeps the last one; older firmware: always 0.
    const pm = parseFloat(view[i] ?? ''), shiftDiv = Number.isFinite(pm) ? +(((500 - pm) * 8) / 1000).toFixed(2) : c.shiftDiv;
    return {
      on: on(r[`d${n}` as 'd1']),
      coup: r[`c${n}` as 'c1'] === 'AC' ? 'AC' as const : 'DC' as const,
      probe: Number.isFinite(probe) ? probe : c.probe,
      vdivMv: Number.isFinite(vd) && Number.isFinite(probe) ? nearest(VDIV_MV, (vd / probe) * 1000) : c.vdivMv,
      offsetDiv: Number.isFinite(offs) && vd > 0 ? +(offs / vd + shiftDiv).toFixed(2) : c.offsetDiv,
      shiftDiv,
    };
  };
  const tb = num(r.tb);
  return {
    ch: [ch(0), ch(1)],
    ...(Number.isFinite(tb) ? { tb: TIMEBASES.indexOf(nearest(TIMEBASES, tb)) } : {}),
    ...(Number.isFinite(num(r.hoff)) ? { hoff: num(r.hoff) } : {}),
    trig: {
      ...cur.trig,
      ...(q ? qualOf(q, cur.trig) : {}),
      src: r.src.endsWith('2') ? 2 : 1,
      slope: r.slope.startsWith('NEG') ? 'NEG' : 'POS',
      level: Number.isFinite(num(r.lev)) ? num(r.lev) : cur.trig.level,
      nrej: r.nrej === 'NAN' ? cur.trig.nrej : on(r.nrej),
      pos: Number.isFinite(num(r.pos)) ? num(r.pos) : cur.trig.pos,
    },
    ...(Number.isFinite(num(r.mdep)) ? { mdepth: num(r.mdep) } : {}),
    roll: on(r.roll),
    interleave: interleaveOf(r.int),
    ...(REDUCTIONS[parseInt(view[2] ?? '')] ? { reduction: REDUCTIONS[parseInt(view[2])] } : {}),
  };
}

