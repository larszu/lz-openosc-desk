// What each VISCA camera last reported (or was told), after the packets so far (issue #64). Pure:
// reads the packets of parseVisca and re-reads values from their raw bytes, not from the detail text.
//
// Rows are keyed by camera address alone, as parseVisca's `asked` map is: commands (TX) and replies
// (RX) usually sit on two lines, or both on one shared RS-485 line, so a line is not a camera.
import { hexOf, hx } from './frame';
import { applyPatch, recentFields } from './statefields';
import { TSL_RECENT } from './tsl';
import type { Packet } from './types';
import { AE_MODES, nib4, s16, WB_MODES } from './visca';

// commanded: set by a command the camera may still have rejected (an error reply would then show in
// lastError); reported: read from the camera's own inquiry reply.
type By = 'commanded' | 'reported';
type Val<T> = { v: T; by: By } | null;
// pan/tilt signed; panHex/tiltHex the 16-bit values as sent (4 hex digits).
type PanTilt = { pan: number; tilt: number; panHex: string; tiltHex: string };
type Preset = { op: 'recall' | 'set' | 'reset'; n: number };

export type ViscaField = 'power' | 'zoom' | 'focus' | 'focusMode' | 'panTilt' | 'lastPreset' | 'lastError' | 'aeMode' | 'wbMode' | 'iris' | 'gain' | 'shutter' | 'rGain' | 'bGain' | 'tally';

type ViscaCamState = {
  cam: number;
  power: Val<'on' | 'off'>; zoom: number | null; focus: number | null; focusMode: Val<'auto' | 'manual'>;
  panTilt: PanTilt | null; lastPreset: Preset | null; lastError: string | null;
  // Shading: modes by name, positions as the camera's raw step (tables differ per model).
  aeMode: Val<string>; wbMode: Val<string>; iris: number | null; gain: number | null; shutter: number | null; rGain: number | null; bGain: number | null; tally: Val<'on' | 'off'>;
  // t of the last change of any field (null: nothing known yet); changed: the fields that changed
  // within the last TSL_RECENT state updates.
  changedAt: number | null; changed: Set<ViscaField>;
};

type Slot = Omit<ViscaCamState, 'changed'> & { at: Partial<Record<ViscaField, number>> };
type Patch = Partial<Pick<ViscaCamState, ViscaField>>;

// The inquiries whose Completion data this table reads, by their message bytes (header and FF left out).
const INQUIRIES = { '09 04 00': 'power', '09 04 47': 'zoom', '09 04 48': 'focus', '09 04 38': 'focusMode', '09 06 12': 'panTilt', '09 04 39': 'aeMode', '09 04 35': 'wbMode', '09 04 4B': 'iris', '09 04 4C': 'gain', '09 04 4A': 'shutter', '09 04 43': 'rGain', '09 04 44': 'bGain' } as const;
type Inq = (typeof INQUIRIES)[keyof typeof INQUIRIES];
const isInq = (k: string): k is keyof typeof INQUIRIES => k in INQUIRIES;

const POWER = { 2: 'on', 3: 'off' } as const;
const FOCUS_MODE = { 2: 'auto', 3: 'manual' } as const;
const PRESET_OP = { 0: 'reset', 1: 'set', 2: 'recall' } as const;
const pick = <T>(map: Record<number, T>, k: number | undefined): T | undefined => (k === undefined ? undefined : map[k]);

// 00 00 0p 0q: the camera's own step.
const step2 = (d: number[]) => (d[2] & 0x0F) * 16 + (d[3] & 0x0F);

// Completion data for an inquiry; null when the length does not fit (a mismatched pair).
function fromReply(inq: Inq, d: number[]): Patch | null {
  switch (inq) {
    case 'power': { const v = pick(POWER, d[0]); return d.length === 1 && v ? { power: { v, by: 'reported' } } : null; }
    case 'focusMode': { const v = pick(FOCUS_MODE, d[0]); return d.length === 1 && v ? { focusMode: { v, by: 'reported' } } : null; }
    case 'aeMode': return d.length === 1 ? { aeMode: { v: AE_MODES[d[0]] ?? `0x${hx(d[0])}`, by: 'reported' } } : null;
    case 'wbMode': return d.length === 1 ? { wbMode: { v: WB_MODES[d[0]] ?? `0x${hx(d[0])}`, by: 'reported' } } : null;
    case 'iris': case 'gain': case 'shutter': case 'rGain': case 'bGain': return d.length === 4 ? { [inq]: step2(d) } : null;
    case 'zoom': return d.length === 4 ? { zoom: nib4(d, 0) } : null;
    case 'focus': return d.length === 4 ? { focus: nib4(d, 0) } : null;
    case 'panTilt': {
      if (d.length !== 8) return null;
      const p = nib4(d, 0), t = nib4(d, 4);
      return { panTilt: { pan: s16(p), tilt: s16(t), panHex: hx(p, 4), tiltHex: hx(t, 4) } };
    }
  }
}

// Commands whose outcome the spec defines. Focus Auto/Manual toggle (38 10) and the Direct commands
// are left out: the first depends on the state before, the others are targets the lens is still
// travelling to, which the next position inquiry reports.
function fromCommand(m: number[]): Patch | null {
  const k = hexOf(m);
  if (k === '01 04 00 02' || k === '01 04 00 03') return { power: { v: POWER[m[3] as 2 | 3], by: 'commanded' } };
  if (k === '01 04 38 02' || k === '01 04 38 03') return { focusMode: { v: FOCUS_MODE[m[3] as 2 | 3], by: 'commanded' } };
  if (k.startsWith('01 04 39') && m.length === 4) return { aeMode: { v: AE_MODES[m[3]] ?? `0x${hx(m[3])}`, by: 'commanded' } };
  if (k.startsWith('01 04 35') && m.length === 4) return { wbMode: { v: WB_MODES[m[3]] ?? `0x${hx(m[3])}`, by: 'commanded' } };
  if (k === '01 7E 01 0A 00 02' || k === '01 7E 01 0A 00 03') return { tally: { v: m[5] === 2 ? 'on' : 'off', by: 'commanded' } };
  const direct = ({ 0x4B: 'iris', 0x4C: 'gain', 0x4A: 'shutter', 0x43: 'rGain', 0x44: 'bGain' } as const)[m[2] as 0x4B];
  if (direct && m.length === 7 && m[0] === 0x01 && m[1] === 0x04) return { [direct]: step2(m.slice(3)) };
  const op = pick(PRESET_OP, m[3]);
  if (m.length === 5 && k.startsWith('01 04 3F') && op) return { lastPreset: { op, n: m[4] } };
  return null;
}

const empty = (cam: number): Slot => ({
  cam, power: null, zoom: null, focus: null, focusMode: null, panTilt: null, lastPreset: null, lastError: null, aeMode: null, wbMode: null, iris: null, gain: null, shutter: null, rGain: null, bGain: null, tally: null, changedAt: null, at: {},
});

// One good VISCA packet: the camera it concerns (1..7) and what it sets. A command to a camera
// records an inquiry or yields its defined outcome; a reply is read by that camera's last inquiry.
// null: broadcast, another address, or not a VISCA telegram.
function patchOf(p: Packet, asked: Map<number, Inq>): { cam: number; patch: Patch | null } | null {
  const b = p.bytes, h = b[0] ?? 0, m = b.slice(1, -1);
  if (p.proto !== 'visca' || p.check !== 'ok' || b.at(-1) !== 0xFF) return null;
  const cam = h >> 4 === 8 ? h & 0x0F : (h >> 4) - 8;
  if (cam < 1 || cam > 7) return null;
  if (h >> 4 === 8) {
    const k = hexOf(m);
    if (!isInq(k)) return { cam, patch: fromCommand(m) };
    asked.set(cam, INQUIRIES[k]);
    return { cam, patch: null };
  }
  if (p.kind === 'error') return { cam, patch: { lastError: p.name } };
  const inq = asked.get(cam);
  return { cam, patch: m[0] >> 4 === 5 && m.length > 1 && inq ? fromReply(inq, m.slice(1)) : null };
}

// The state table, one row per camera 1..7 seen as a command target or reply source, sorted by
// address. Broadcast (0x88) and bad packets set nothing. A Completion with data is read by the
// inquiry the same camera was last asked; one with no inquiry before it changes nothing.
export function viscaState(packets: Packet[], recent = TSL_RECENT): ViscaCamState[] {
  const rows = new Map<number, Slot>(), asked = new Map<number, Inq>();
  let n = 0;
  for (const p of [...packets].sort((a, b) => a.t - b.t)) {
    const u = patchOf(p, asked);
    if (!u) continue;
    const s = rows.get(u.cam) ?? rows.set(u.cam, empty(u.cam)).get(u.cam)!;
    if (u.patch && applyPatch(s, u.patch, p.t, n + 1)) n++;
  }
  return [...rows.values()].sort((a, b) => a.cam - b.cam).map(({ at, ...r }) => ({
    ...r, changed: recentFields(at, n, recent),
  }));
}
