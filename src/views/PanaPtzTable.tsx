import { clsx } from 'clsx';
import { memo, useMemo } from 'react';
import { hx } from '../protocol/frame';
import { speedText } from '../protocol/panaptz';
import { panaPtzState, type PanaField } from '../protocol/panaptzstate';
import type { Packet } from '../protocol/types';
import { StateTable, StateTail } from './StateTable';

type Val<T> = { v: T; by: string } | null;
// A set value says where it came from: a command may still have been rejected by the camera.
const by = (x: Val<unknown>, text: string) => `${text}${x?.by === 'commanded' ? ' (commanded)' : ''}`;
const show = <T,>(x: Val<T>, f: (v: T) => string) => (x ? by(x, f(x.v)) : '–');
const lens = (n: number) => `${hx(n, 3)}h`;
const pt = (n: number) => `${hx(n, 4)}h`;
// recall / store / reached, preset 1..100.
const preset = (p: { op: string; n: number } | null) => (p ? `${p.op} ${p.n}` : '–');
const tally = (red: Val<boolean>, green: Val<boolean>) =>
  [red && by(red, `red ${red.v ? 'on' : 'off'}`), green && by(green, `green ${green.v ? 'on' : 'off'}`)].filter(Boolean).join(' · ') || '–';
// Moving while either axis runs at a speed other than 50 (stop).
function motion(pan: Val<number>, tilt: Val<number>) {
  if (!pan && !tilt) return '–';
  const parts = [pan && pan.v !== 50 && `pan ${speedText(pan.v, 'left', 'right')}`, tilt && tilt.v !== 50 && `tilt ${speedText(tilt.v, 'down', 'up')}`].filter(Boolean);
  return parts.length ? `moving: ${parts.join(' · ')}` : 'stopped';
}

const HEADS = ['Line', 'Model', 'Power', 'Tally', 'Zoom', 'Focus', 'Iris', 'Pan', 'Tilt', 'Motion', 'Preset', 'Last error', 'Changed'];
const EMPTY = "No camera state yet: capture commands (#O, #PTS, #AXZ, #APC, #R, QID) and the camera's replies.";

// What the camera on each line reported (or was told) after the packets so far; cells that changed
// within the last few updates are highlighted, as in the VISCA table. Lines with nothing known yet
// are left out.
// memo: the packet list re-renders on every filter change, the table only on new packets.
export const PanaPtzTable = memo(function PanaPtzTable({ packets }: { packets: Packet[] }) {
  const known = useMemo(() => panaPtzState(packets).filter((r) => r.changedAt !== null), [packets]);
  return known.length ? (
    <StateTable heads={HEADS}>
      {known.map((r) => {
        const cell = (f: PanaField | PanaField[], extra = 'text-fg') =>
          clsx('px-2 py-1', extra, [f].flat().some((x) => r.changed.has(x)) && 'bg-amber/20');
        const mono = 'font-mono text-fg tabular-nums';
        return (
          <tr key={r.line} className="border-t border-border align-top">
            <td className="px-2 py-1 whitespace-nowrap text-fg" title="RS-422 is point to point: one camera per line, no address">{r.line}</td>
            <td className={cell('model')}>{r.model ?? '–'}</td>
            <td className={cell('power')}>{show(r.power, (v) => v)}</td>
            <td className={cell(['tallyRed', 'tallyGreen'])}>{tally(r.tallyRed, r.tallyGreen)}</td>
            <td className={cell('zoom', mono)}>{show(r.zoom, lens)}</td>
            <td className={cell('focus', mono)}>{show(r.focus, lens)}</td>
            <td className={cell('iris', mono)}>{show(r.iris, lens)}</td>
            <td className={cell('panTilt', mono)}>{show(r.panTilt, (v) => pt(v.pan))}</td>
            <td className={cell('panTilt', mono)}>{show(r.panTilt, (v) => pt(v.tilt))}</td>
            <td className={cell(['panSpeed', 'tiltSpeed'])}>{motion(r.panSpeed, r.tiltSpeed)}</td>
            <td className={cell('lastPreset')}>{preset(r.lastPreset)}</td>
            <StateTail error={r.lastError} recent={r.changed.has('lastError')} changedAt={r.changedAt} />
          </tr>
        );
      })}
    </StateTable>
  ) : <p className="text-xs text-muted">{EMPTY}</p>;
});
