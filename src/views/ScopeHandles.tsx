// Grab areas over the tags the canvas draws (scopeCanvas drawMarkers). Elements, not hit-testing on the canvas: only
// they stop a finger from scrolling the page, so a swipe over the level line itself moves nothing.
import { clsx } from 'clsx';
import { useRef } from 'react';
import * as io from '../io';
import { useDev } from '../store';
import { dragPatch, plotHandles, type Handle } from './plotHandles';

const SIZE = 44; // px: a finger target
const SLOP = 6; // px along the handle's axis; less is a tap
const centred = (at: number) => `calc(${at * 100}% - ${SIZE / 2}px)`;
const along = (at: number) => `clamp(0px, ${centred(at)}, calc(100% - ${SIZE}px))`;

// A band's two areas never overlap, however close its levels: High ends at their midpoint at the latest, Low starts
// there at the earliest.
function levelTop({ id, at, mid = at }: Handle) {
  if (id === 'lvHigh') return `clamp(0px, min(${centred(at)}, calc(${mid * 100}% - ${SIZE}px)), calc(100% - ${2 * SIZE}px))`;
  if (id === 'lvLow') return `clamp(${SIZE}px, max(${centred(at)}, ${mid * 100}%), calc(100% - ${SIZE}px))`;
  return along(at);
}

function place(h: Handle) {
  if (h.id === 'pos') return { left: along(h.at), top: 0 };
  if (h.id === 'ch0' || h.id === 'ch1') return { top: along(h.at), left: 0 };
  return { top: levelTop(h), right: 0 };
}

type Drag = { pointer: number; x: number; y: number; from: number; moved: boolean };

export function ScopeHandles({ xy }: { xy: boolean }) {
  const s = useDev((st) => st.scope);
  const zoomed = useDev((st) => io.heldZoom(st) !== null);
  const drag = useRef<Drag | null>(null);

  const press = (h: Handle, e: React.PointerEvent) => {
    if (!e.isPrimary || e.button) return;
    e.preventDefault(); // a mouse drag would select the page's text
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { pointer: e.pointerId, x: e.clientX, y: e.clientY, from: h.value, moved: false };
  };

  // Dragging is holding the capture: pointerup and pointercancel release it.
  const move = (h: Handle, e: React.PointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (d?.pointer !== e.pointerId || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const dx = e.clientX - d.x, dy = e.clientY - d.y;
    d.moved ||= Math.abs(h.id === 'pos' ? dx : dy) >= SLOP;
    if (!d.moved) return;
    const plot = e.currentTarget.parentElement!, st = useDev.getState();
    st.patch('scope', dragPatch(st.scope, h.id, d.from, dx / plot.clientWidth, dy / plot.clientHeight));
  };

  return plotHandles(s, zoomed, xy).map((h) => (
    <div key={h.id} data-handle={h.id} aria-hidden style={{ ...place(h), width: SIZE, height: SIZE }}
      onPointerDown={(e) => press(h, e)} onPointerMove={(e) => move(h, e)}
      className={clsx('absolute z-10 touch-none select-none', h.id === 'pos' ? 'cursor-ew-resize' : 'cursor-ns-resize')} />
  ));
}
