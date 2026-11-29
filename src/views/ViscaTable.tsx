import { clsx } from 'clsx';
import { memo, useMemo } from 'react';
import { hx } from '../protocol/frame';
import type { Packet } from '../protocol/types';
import { viscaState, type ViscaField } from '../protocol/viscastate';

// Same time format as the packet table.
const fmtT = (t: number) => `${(t * 1000).toFixed(3)} ms`;
const pos = (n: number | null) => (n === null ? '–' : `0x${hx(n, 4)}`);
// A set value says where it came from: a command may still have been rejected by the camera.
const val = (x: { v: string; by: string } | null) => (x ? `${x.v}${x.by === 'commanded' ? ' (commanded)' : ''}` : '–');

// What each camera reported (or was told) after the packets so far; cells that changed within the
// last few updates are highlighted, as in the TSL table.
// memo: the packet list re-renders on every filter change, the table only on new packets.
export const ViscaTable = memo(function ViscaTable({ packets }: { packets: Packet[] }) {
  const rows = useMemo(() => viscaState(packets), [packets]);
  if (!rows.some((r) => r.changedAt !== null)) {
    return <p className="text-xs text-muted">No camera state yet: capture inquiries (Power/Zoom/Focus/Pan-tilt Position) and their replies.</p>;
  }
  return (
    <div className="max-h-[360px] overflow-auto rounded-md border border-border">
      <table className="w-full text-left text-xs">
        <thead className="sticky top-0 bg-surface text-muted">
          <tr>{['Camera', 'Power', 'Zoom', 'Focus', 'Mode', 'Pan', 'Tilt', 'Preset', 'Last error', 'Changed'].map((h) => <th key={h} className="px-2 py-1 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const cell = (f: ViscaField, extra?: string) => clsx('px-2 py-1', extra ?? 'text-fg', r.changed.has(f) && 'bg-amber/20');
            return (
              <tr key={r.cam} className="border-t border-border align-top">
                <td className="px-2 py-1 whitespace-nowrap text-fg">Camera {r.cam}</td>
                <td className={cell('power')}>{val(r.power)}</td>
                <td className={cell('zoom', 'font-mono text-fg tabular-nums')}>{pos(r.zoom)}</td>
                <td className={cell('focus', 'font-mono text-fg tabular-nums')}>{pos(r.focus)}</td>
                <td className={cell('focusMode')}>{val(r.focusMode)}</td>
                <td className={cell('panTilt', 'font-mono text-fg tabular-nums')}>{r.panTilt ? `${r.panTilt.pan} (0x${r.panTilt.panHex})` : '–'}</td>
                <td className={cell('panTilt', 'font-mono text-fg tabular-nums')}>{r.panTilt ? `${r.panTilt.tilt} (0x${r.panTilt.tiltHex})` : '–'}</td>
                <td className={cell('lastPreset')}>{r.lastPreset ? `${r.lastPreset.op} ${r.lastPreset.n}` : '–'}</td>
                <td className={cell('lastError', r.lastError ? 'text-danger' : undefined)}>{r.lastError ?? '–'}</td>
                <td className="px-2 py-1 font-mono whitespace-nowrap text-muted tabular-nums">{r.changedAt === null ? '–' : fmtT(r.changedAt)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
});
