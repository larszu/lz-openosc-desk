// What each Pelco-D / Pelco-P receiver was last told, after the packets so far (issue #73). Pure:
// reads the packets of parsePelcoD / parsePelcoP and re-reads values from their raw bytes, through
// the decoders' own bit tables, so table and packet list cannot disagree on a bit.
//
// Pelco has no replies: every value here is what the controller sent, not what the head did.
import * as D from './pelcod';
import * as P from './pelcop';
import { applyPatch, recentFields } from './statefields';
import { TSL_RECENT } from './tsl';
import type { Packet } from './types';

type Speed = number | 'turbo' | null;
type Axis<Dir> = { dir: Dir | null; speed: Speed };
type Preset = { op: 'set' | 'clear' | 'goto'; n: number };

export type PelcoField = 'pan' | 'tilt' | 'zoom' | 'focus' | 'iris' | 'preset' | 'aux' | 'stopSent' | 'badChecksum';

type Motion = {
  pan: Axis<'left' | 'right'>; tilt: Axis<'up' | 'down'>;
  zoom: 'tele' | 'wide' | null; focus: 'near' | 'far' | null; iris: 'open' | 'close' | null;
};

export type PelcoAddrState = Motion & {
  // addr as on the wire: Pelco-D 1..255, Pelco-P 0..255 (receiver addr + 1 on its DIP switch).
  addr: number; proto: 'pelcod' | 'pelcop';
  last: { name: string; t: number } | null;
  preset: Preset | null;
  // Aux number -> on (Set Aux) / off (Clear Aux). Pelco-D only: Pelco-P has no aux commands.
  aux: Record<number, boolean>;
  moving: boolean;
  // null: no motion telegram yet. false: the last motion telegram moved something and no Stop
  // followed in the capture, the classic stuck head when the Stop got lost on the bus.
  stopSent: boolean | null;
  // Telegrams of full length to this address that failed their checksum (or, Pelco-P, the ETX).
  badChecksum: number;
  // t of the last change of any field (null: nothing known yet); changed: the fields that changed
  // within the last TSL_RECENT state updates.
  changedAt: number | null; changed: Set<PelcoField>;
};

type Slot = Omit<PelcoAddrState, 'changed'> & { at: Partial<Record<PelcoField, number>> };
type Patch = Partial<Pick<PelcoAddrState, PelcoField>>;

// A bit or code by its decoder label: a renamed label fails at load, not silently as "never set".
const bit = (table: [number, string][], name: string) => {
  const e = table.find(([, s]) => s === name);
  if (!e) throw new Error(`pelcostate: no bit "${name}"`);
  return e[0];
};
const code = (table: Record<number, string>, name: string) => bit(Object.entries(table).map(([k, s]) => [Number(k), s]), name);

// One axis from a direction byte: the first bit wins when a controller sets both (invalid on the wire).
const dir = <T extends string>(b: number, a: [number, T], z: [number, T]): T | null => (b & a[0] ? a[1] : b & z[0] ? z[1] : null);

// Where each protocol keeps its motion bits, speeds and extended codes, as the decoders read them.
type Layout = {
  size: number; sync: number; minAddr: number;
  motion(v: number[]): Motion; extended(v: number[]): { code: number; arg: number } | null;
  presetOps: Record<number, Preset['op']>; aux: Record<number, boolean>;
};

const DL = {
  right: bit(D.CMD2_BITS, 'Right'), left: bit(D.CMD2_BITS, 'Left'), up: bit(D.CMD2_BITS, 'Up'), down: bit(D.CMD2_BITS, 'Down'),
  tele: bit(D.CMD2_BITS, 'Zoom Tele'), wide: bit(D.CMD2_BITS, 'Zoom Wide'), far: bit(D.CMD2_BITS, 'Focus Far'),
  near: bit(D.CMD1_BITS, 'Focus Near'), open: bit(D.CMD1_BITS, 'Iris Open'), close: bit(D.CMD1_BITS, 'Iris Close'),
};
const PL = {
  right: bit(P.DATA2_BITS, 'Pan Right'), left: bit(P.DATA2_BITS, 'Pan Left'), up: bit(P.DATA2_BITS, 'Tilt Up'), down: bit(P.DATA2_BITS, 'Tilt Down'),
  tele: bit(P.DATA2_BITS, 'Zoom Tele'), wide: bit(P.DATA2_BITS, 'Zoom Wide'),
  far: bit(P.DATA1_BITS, 'Focus Far'), near: bit(P.DATA1_BITS, 'Focus Near'), open: bit(P.DATA1_BITS, 'Iris Open'), close: bit(P.DATA1_BITS, 'Iris Close'),
};

// Speed only for a moving axis. Pelco-D marks turbo on both speed bytes (as its decoder does);
// Pelco-P only on pan, its tilt speed has no turbo value.
const spd = (moving: boolean, s: number, turbo: number | null): Speed => (!moving ? null : s === turbo ? 'turbo' : s);

// An extended command (odd code byte) and its argument. Go To Preset 0x21/0x22 are Flip and Zero
// Pan in both manuals, fixed functions rather than stored presets: code -1 matches no field.
const ext = (c: number, arg: number, gotoCode: number) => (!(c & 0x01) ? null : c === gotoCode && P.GOTO_SPECIAL[arg] ? { code: -1, arg } : { code: c, arg });

const LAYOUTS: Record<'pelcod' | 'pelcop', Layout> = {
  // FF addr c1 c2 d1 d2 sum; extended: c2 odd, argument in d2.
  pelcod: {
    size: 7, sync: 0xFF, minAddr: 1,
    motion: ([, , c1, c2, d1, d2]) => {
      const pan = dir(c2, [DL.right, 'right'], [DL.left, 'left']), tilt = dir(c2, [DL.up, 'up'], [DL.down, 'down']);
      return {
        pan: { dir: pan, speed: spd(!!pan, d1, D.PELCOD_TURBO) }, tilt: { dir: tilt, speed: spd(!!tilt, d2, D.PELCOD_TURBO) },
        zoom: dir(c2, [DL.tele, 'tele'], [DL.wide, 'wide']), focus: c2 & DL.far ? 'far' : c1 & DL.near ? 'near' : null,
        iris: dir(c1, [DL.open, 'open'], [DL.close, 'close']),
      };
    },
    extended: ([, , , c2, , d2]) => ext(c2, d2, code(D.PELCOD_EXTENDED, 'Go To Preset')),
    presetOps: { [code(D.PELCOD_EXTENDED, 'Set Preset')]: 'set', [code(D.PELCOD_EXTENDED, 'Clear Preset')]: 'clear', [code(D.PELCOD_EXTENDED, 'Go To Preset')]: 'goto' },
    aux: { [code(D.PELCOD_EXTENDED, 'Set Aux')]: true, [code(D.PELCOD_EXTENDED, 'Clear Aux')]: false },
  },
  // A0 addr d1 d2 d3 d4 AF xor; extended: d2 odd, argument in d4. Address 0 is receiver 1.
  pelcop: {
    size: 8, sync: 0xA0, minAddr: 0,
    motion: ([, , d1, d2, d3, d4]) => {
      const pan = dir(d2, [PL.right, 'right'], [PL.left, 'left']), tilt = dir(d2, [PL.up, 'up'], [PL.down, 'down']);
      return {
        pan: { dir: pan, speed: spd(!!pan, d3, P.PELCOP_TURBO) }, tilt: { dir: tilt, speed: spd(!!tilt, d4, null) },
        zoom: dir(d2, [PL.tele, 'tele'], [PL.wide, 'wide']), focus: dir(d1, [PL.far, 'far'], [PL.near, 'near']),
        iris: dir(d1, [PL.open, 'open'], [PL.close, 'close']),
      };
    },
    extended: ([, , , d2, , d4]) => ext(d2, d4, code(P.PELCOP_EXTENDED, 'Go To Preset')),
    presetOps: { [code(P.PELCOP_EXTENDED, 'Set Preset')]: 'set', [code(P.PELCOP_EXTENDED, 'Clear Preset')]: 'clear', [code(P.PELCOP_EXTENDED, 'Go To Preset')]: 'goto' },
    aux: {},
  },
};

const isMoving = (m: Motion) => !!(m.pan.dir || m.tilt.dir || m.zoom || m.focus || m.iris);

// One good telegram as a state patch. A plain command carries the whole motion state (a missing bit
// means that axis stopped), so it replaces all of it; an extended command touches its own field.
function patchOf(s: Slot, L: Layout, v: number[]): Patch {
  const ext = L.extended(v);
  if (!ext) {
    const m = L.motion(v);
    return { ...m, stopSent: !isMoving(m) };
  }
  const op = L.presetOps[ext.code];
  if (op) return { preset: { op, n: ext.arg } };
  if (ext.code in L.aux) return { aux: { ...s.aux, [ext.arg]: L.aux[ext.code] } };
  return {};
}

const empty = (addr: number, proto: Slot['proto']): Slot => ({
  addr, proto, last: null, pan: { dir: null, speed: null }, tilt: { dir: null, speed: null }, zoom: null, focus: null, iris: null,
  preset: null, aux: {}, moving: false, stopSent: null, badChecksum: 0, changedAt: null, at: {},
});

// The state table, one row per Pelco-D / Pelco-P address seen, sorted by protocol then address.
// Only good telegrams set state; a bad one of full length only counts against its address byte.
// Pelco-D address 0 is not a receiver and makes no row.
export function pelcoState(packets: Packet[], recent = TSL_RECENT): PelcoAddrState[] {
  const rows = new Map<string, Slot>();
  let n = 0;
  for (const p of [...packets].sort((a, b) => a.t - b.t)) {
    if (p.proto !== 'pelcod' && p.proto !== 'pelcop') continue;
    const L = LAYOUTS[p.proto], v = p.bytes;
    if (v.length < L.size || v[0] !== L.sync || v[1] < L.minAddr || p.check === 'none') continue;
    const key = `${p.proto}:${v[1]}`;
    const s = rows.get(key) ?? rows.set(key, empty(v[1], p.proto)).get(key)!;
    const patch = p.check === 'ok' ? patchOf(s, L, v) : { badChecksum: s.badChecksum + 1 };
    if (p.check === 'ok') s.last = { name: p.name, t: p.t };
    if (applyPatch(s, patch, p.t, n + 1)) n++;
    s.moving = isMoving(s);
  }
  return [...rows.values()].sort((a, b) => a.proto.localeCompare(b.proto) || a.addr - b.addr).map(({ at, ...r }) => ({
    ...r, changed: recentFields(at, n, recent),
  }));
}
