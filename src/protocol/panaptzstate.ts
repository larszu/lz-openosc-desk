// What the Panasonic PTZ camera last reported (or was told), after the packets so far (issue #118).
// Pure: reads the packets of parsePanaPtz and re-reads values from their bytes (panaMsg), not from
// the detail text, as viscastate.ts does.
//
// Rows are keyed by line name: an RS-422 link is point to point and the protocol carries no camera
// address. The row is the controller's line (the one the commands are on); replies, usually on the
// other line, go to the row of the latest command, as the camera answers one command at a time.
// A capture with replies and no command keeps them under the reply line.
import { panaMsg, panTiltOf, presetOf, ERROR_NAME, type PanaMsg } from './panaptz';
import { applyPatch, recentFields } from './statefields';
import { TSL_RECENT } from './tsl';
import type { Packet } from './types';

// commanded: set by a command (or the camera's echo of a target it is still moving to) the camera
// may still reject; reported: read from the camera's own reply.
type By = 'commanded' | 'reported';
type Val<T> = { v: T; by: By } | null;
type Preset = { op: 'recall' | 'store' | 'reached'; n: number };

export type PanaField = 'power' | 'tallyRed' | 'tallyGreen' | 'zoom' | 'focus' | 'iris' | 'panTilt' | 'panSpeed' | 'tiltSpeed' | 'lastPreset' | 'lastError' | 'model';

type PanaLineState = {
  line: string;
  power: Val<'on' | 'standby' | 'starting'>; tallyRed: Val<boolean>; tallyGreen: Val<boolean>;
  // Lens positions 555h..FFFh; pan/tilt 0000h..FFFFh (8000h center); speeds 01..99, 50 = stop.
  zoom: Val<number>; focus: Val<number>; iris: Val<number>; panTilt: Val<{ pan: number; tilt: number }>;
  panSpeed: Val<number>; tiltSpeed: Val<number>;
  lastPreset: Preset | null; lastError: string | null; model: string | null;
  changedAt: number | null; changed: Set<PanaField>;
};

type Slot = Omit<PanaLineState, 'changed'> & { at: Partial<Record<PanaField, number>> };
type Patch = Partial<Pick<PanaLineState, PanaField>>;
type Cmd = Extract<PanaMsg, { kind: 'command' }>;

const hex = (d: string) => parseInt(d, 16);
const num = (d: string) => parseInt(d, 10);
const POWER_CMD: Record<string, 'on' | 'standby'> = { 0: 'standby', f: 'standby', 1: 'on', n: 'on' };
const POWER_REPLY: Record<string, 'on' | 'standby' | 'starting'> = { 0: 'standby', 1: 'on', 2: 'on', 3: 'starting' };
// Absolute targets: the camera's echo of one says where it is going, not where it is.
const TARGETS = new Set(['AXZ', 'AXF', 'AXI', 'AYZ', 'AYF', 'AYI', 'APC', 'APS']);

// What a command sets, by op. #AYZ/#AYF/#AYI (decimal 001..999), #I (01..99) and the relative moves
// are left out: their values are not on the 555h..FFFh / absolute scale the table shows.
const c = <T,>(v: T) => ({ v, by: 'commanded' as const });
const lensSet = (f: 'zoom' | 'focus' | 'iris') => (d: string): Patch => ({ [f]: c(hex(d)) });
const PT_SET: Record<string, (d: string) => Patch> = {
  O: (d) => ({ power: c(POWER_CMD[d]) }),
  P: (d) => ({ panSpeed: c(num(d)) }),
  T: (d) => ({ tiltSpeed: c(num(d)) }),
  PTS: (d) => ({ panSpeed: c(num(d.slice(0, 2))), tiltSpeed: c(num(d.slice(2))) }),
  AXZ: lensSet('zoom'), AXF: lensSet('focus'), AXI: lensSet('iris'),
  APC: (d) => ({ panTilt: c(panTiltOf(d)) }), APS: (d) => ({ panTilt: c(panTiltOf(d)) }),
  R: (d) => ({ lastPreset: { op: 'recall', n: presetOf(d) } }),
  M: (d) => ({ lastPreset: { op: 'store', n: presetOf(d) } }),
  DA: (d) => ({ tallyRed: c(d === '1') }),
};
const CAM_SET: Record<string, (d: string) => Patch> = {
  TLR: (d) => ({ tallyRed: c(d === '1') }), TLG: (d) => ({ tallyGreen: c(d === '1') }),
};

function fromCommand(m: Cmd): Patch | null {
  const f = m.query ? undefined : (m.group === 'cam' ? CAM_SET : PT_SET)[m.op];
  return f ? f(m.data) : null;
}

// What a reply says, by key. r: the value with where it came from.
type R = <T>(v: T) => { v: T; by: By };
// '---': the camera is in standby and has no lens position (IP spec §3.1.5).
const lensGot = (f: 'zoom' | 'focus' | 'iris') => (d: string, r: R): Patch => (d.startsWith('---') ? {} : { [f]: r(hex(d.slice(0, 3))) });
const PT_GOT: Record<string, (d: string, r: R, last?: Cmd) => Patch> = {
  p: (d, r) => ({ power: r(POWER_REPLY[d]) }),
  pS: (d, r) => ({ panSpeed: r(num(d)) }),
  tS: (d, r) => ({ tiltSpeed: r(num(d)) }),
  pTS: (d, r) => ({ panSpeed: r(num(d.slice(0, 2))), tiltSpeed: r(num(d.slice(2))) }),
  axz: lensGot('zoom'), axf: lensGot('focus'), axi: lensGot('iris'), gz: lensGot('zoom'), gf: lensGot('focus'), gi: lensGot('iris'),
  aPC: (d, r) => ({ panTilt: r(panTiltOf(d)) }), aPS: (d, r) => ({ panTilt: r(panTiltOf(d)) }),
  lPI: (d, r) => ({ zoom: r(hex(d.slice(0, 3))), focus: r(hex(d.slice(3, 6))), iris: r(hex(d.slice(6))) }),
  dA: (d, r) => ({ tallyRed: r(d === '1') }),
  s: (d, _r, last) => ({ lastPreset: { op: last?.op === 'M' ? 'store' : 'recall', n: presetOf(d) } }),
  q: (d) => ({ lastPreset: { op: 'reached', n: presetOf(d) } }),
};
const CAM_GOT: Record<string, (d: string, r: R) => Patch> = {
  OID: (d) => ({ model: d }), OLR: (d, r) => ({ tallyRed: r(d === '1') }), OLG: (d, r) => ({ tallyGreen: r(d === '1') }),
};

// last: the latest command whose reply has this key (#AXZ800 or the #AXZ query before axz800),
// which tells an echoed target from a reported position.
function fromReply(m: Extract<PanaMsg, { kind: 'reply' }>, last: Cmd | undefined): Patch | null {
  const by: By = last && !last.query && TARGETS.has(last.op) ? 'commanded' : 'reported';
  const f = (m.group === 'cam' ? CAM_GOT : PT_GOT)[m.key];
  return f ? f(m.data, (v) => ({ v, by }), last) : null;
}

// The command a reply is read by: the camera's latest command, or the latest P/T command answered
// with this key.
const lastKey = (m: Exclude<PanaMsg, { kind: 'ack' } | { kind: 'error' }>) => (m.group === 'cam' ? 'cam' : m.kind === 'command' ? m.reply : m.key);

function patchOf(m: Exclude<PanaMsg, { kind: 'ack' }>, lastFor: Map<string, Cmd>): Patch | null {
  if (m.kind === 'error') return { lastError: `ER${m.code} ${ERROR_NAME[m.code]} (${m.cmd})` };
  if (m.kind === 'reply') return fromReply(m, lastFor.get(lastKey(m)));
  lastFor.set(lastKey(m), m);
  return fromCommand(m);
}

const empty = (line: string): Slot => ({
  line, power: null, tallyRed: null, tallyGreen: null, zoom: null, focus: null, iris: null, panTilt: null,
  panSpeed: null, tiltSpeed: null, lastPreset: null, lastError: null, model: null, changedAt: null, at: {},
});

// The state table, one row per controller line, in the order first seen. Bad and unknown packets set
// nothing.
export function panaPtzState(packets: Packet[], recent = TSL_RECENT): PanaLineState[] {
  const rows = new Map<string, Slot>(), lastFor = new Map<string, Cmd>();
  let cmdLine: string | null = null, n = 0;
  for (const p of [...packets].sort((a, b) => a.t - b.t)) {
    const m = panaMsg(p);
    if (!m || m.kind === 'ack') continue;
    if (m.kind === 'command') cmdLine = p.line;
    const line = cmdLine ?? p.line, patch = patchOf(m, lastFor);
    const s = rows.get(line) ?? rows.set(line, empty(line)).get(line)!;
    if (patch && applyPatch(s, patch, p.t, n + 1)) n++;
  }
  return [...rows.values()].map(({ at, ...r }) => ({ ...r, changed: recentFields(at, n, recent) }));
}
