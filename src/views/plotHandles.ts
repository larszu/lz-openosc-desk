// The tags on the Y-T plot that can be dragged (ScopeHandles.tsx): which, where, and the `scope` patch for a drag.
// Also the limits they share with the sidebar sliders. Pure.
import { isBand, vdiv } from '../device';
import type { Channel, ScopeTrig, State } from '../store';
import { clamp } from '../format';

type Scope = State['scope'];
type Band = 'lvLow' | 'lvHigh';
type HandleId = 'pos' | 'ch0' | 'ch1' | 'level' | Band;
// value: what the tag sets, now. at: where its tag is drawn, a fraction of the plot from the left (pos) or top.
// mid: halfway between the two band tags, where their grab areas meet.
export type Handle = { id: HandleId; value: number; at: number; mid?: number };

export const OFFSET_STEP = 0.05; // div

// A trigger level: the meter accepts ±4 div around the trigger channel's analog offset (8-bit codes).
export function levelRange(s: Scope) {
  const src = s.ch[s.trig.src - 1], vd = vdiv(src), offs = src.offsetDiv - src.shiftDiv;
  return { min: (-4 - offs) * vd, max: (4 - offs) * vd, step: vd / 25 };
}

// Runt and Rise/fall: low stays one step below high (the meter takes equal levels; its docs say keep them distinct).
export function bandLevel(s: Scope, key: Band, v: number) {
  const gap = levelRange(s).step;
  return key === 'lvHigh' ? Math.max(v, s.trig.lvLow + gap) : Math.min(v, s.trig.lvHigh - gap);
}

// A channel's position, div: ±4 around the meter's own view shift (shiftDiv).
export const offsetRange = (c: Channel) => ({ min: c.shiftDiv - 4, max: c.shiftDiv + 4 });

const snap = (v: number, step: number) => +(Math.round(v / step) * step).toPrecision(6);

// The level tags drawn (scopeCanvas drawMarkers): none for a video trigger or a source channel that is off.
function levelTags(s: Scope): [HandleId, number][] {
  const t: ScopeTrig = s.trig;
  if (!s.ch[t.src - 1].on || t.type === 'VID') return [];
  return isBand(t.type) ? [['lvHigh', t.lvHigh], ['lvLow', t.lvLow]] : [['level', t.level]];
}

// In stacking order, later on top: position, CH1, CH2, level. None zoomed (a settings change ends the zoom) or in X-Y.
export function plotHandles(s: Scope, zoomed: boolean, xy: boolean): Handle[] {
  if (zoomed || xy) return [];
  // Clamped as the tags are drawn: one that is off screen sits at the edge.
  const y = (offsetDiv: number, div: number) => clamp(0.5 - (div + offsetDiv) / 8, 0, 1);
  const src = s.ch[s.trig.src - 1];
  const levels = levelTags(s).map(([id, value]) => ({ id, value, at: y(src.offsetDiv, value / vdiv(src)) }));
  const mid = levels.length > 1 ? (levels[0].at + levels[1].at) / 2 : undefined;
  return [
    { id: 'pos', value: s.trig.pos, at: s.trig.pos / 100 },
    ...s.ch.flatMap((c, i): Handle[] => (c.on ? [{ id: i ? 'ch1' : 'ch0', value: c.offsetDiv, at: y(c.offsetDiv, 0) }] : [])),
    ...levels.map((h) => ({ ...h, mid })),
  ];
}

function channelPatch(s: Scope, i: number, from: number, dy: number): Partial<Scope> {
  const { min, max } = offsetRange(s.ch[i]);
  const offsetDiv = clamp(snap(from - dy * 8, OFFSET_STEP), min, max);
  return { ch: s.ch.map((c, k) => (k === i ? { ...c, offsetDiv } : c)) as Scope['ch'] };
}

function levelPatch(s: Scope, id: 'level' | Band, from: number, dy: number): Partial<Scope> {
  const { min, max, step } = levelRange(s);
  const v = clamp(snap(from - dy * 8 * vdiv(s.ch[s.trig.src - 1]), step), min, max);
  return { trig: { ...s.trig, [id]: id === 'level' ? v : bandLevel(s, id, v) } };
}

// `from`: the value at the press; (dx, dy): the pointer's way since, in plot widths and heights. `s` is the slice now,
// so what the meter or the keys changed during the drag stays.
export function dragPatch(s: Scope, id: HandleId, from: number, dx: number, dy: number): Partial<Scope> {
  if (id === 'pos') return { trig: { ...s.trig, pos: clamp(snap(from + dx * 100, 0.5), 0, 100) } };
  if (id === 'ch0' || id === 'ch1') return channelPatch(s, id === 'ch0' ? 0 : 1, from, dy);
  return levelPatch(s, id, from, dy);
}
