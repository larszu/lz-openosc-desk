import { clsx } from 'clsx';
import { memo, useMemo } from 'react';
import { hx } from '../protocol/frame';
import { pelcoState, type PelcoAddrState, type PelcoField } from '../protocol/pelcostate';
import type { Packet } from '../protocol/types';
import { StateTable } from './StateTable';

// Same time format as the packet table.
const fmtT = (t: number) => `${(t * 1000).toFixed(3)} ms`;
const speed = (s: number | 'turbo' | null) => (s === null ? '' : s === 'turbo' ? ' · turbo' : ` · 0x${hx(s)}`);
const axis = (a: { dir: string | null; speed: number | 'turbo' | null }) => (a.dir ? `${a.dir}${speed(a.speed)}` : '–');
const aux = (r: PelcoAddrState) => Object.entries(r.aux).map(([n, on]) => `${n} ${on ? 'on' : 'off'}`).join(', ') || '–';
// Pelco-P addresses are zero based: the receiver's DIP switch shows addr + 1, as in the packet detail.
const who = (r: PelcoAddrState) => (r.proto === 'pelcop' ? `Camera ${r.addr + 1} (addr ${r.addr})` : `Address ${r.addr}`);

// What each Pelco receiver was last told after the packets so far; cells that changed within the
// last few updates are highlighted, as in the VISCA and TSL tables.
// memo: the packet list re-renders on every filter change, the table only on new packets.
export const PelcoTable = memo(function PelcoTable({ packets }: { packets: Packet[] }) {
  const rows = useMemo(() => pelcoState(packets), [packets]);
  if (!rows.length) {
    return <p className="text-xs text-muted">No receiver state yet: capture the controller's Pelco telegrams.</p>;
  }
  const hasAux = rows.some((r) => r.proto === 'pelcod');
  const heads = ['Address', 'Last command', 'Pan', 'Tilt', 'Zoom', 'Focus', 'Iris', 'Preset', ...(hasAux ? ['Aux'] : []), 'Stop sent', 'Bad checksum', 'Changed'];
  return (
    <StateTable heads={heads}>
      {rows.map((r) => {
        const cell = (f: PelcoField, extra?: string) => clsx('px-2 py-1', extra ?? 'text-fg', r.changed.has(f) && 'bg-amber/20');
        return (
          <tr key={`${r.proto}:${r.addr}`} className="border-t border-border align-top">
            <td className="px-2 py-1 whitespace-nowrap text-fg">{who(r)}</td>
            <td className="px-2 py-1 text-fg">{r.last?.name ?? '–'}</td>
            <td className={cell('pan', 'font-mono text-fg tabular-nums')}>{axis(r.pan)}</td>
            <td className={cell('tilt', 'font-mono text-fg tabular-nums')}>{axis(r.tilt)}</td>
            <td className={cell('zoom')}>{r.zoom ?? '–'}</td>
            <td className={cell('focus')}>{r.focus ?? '–'}</td>
            <td className={cell('iris')}>{r.iris ?? '–'}</td>
            <td className={cell('preset')}>{r.preset ? `${r.preset.op} ${r.preset.n}` : '–'}</td>
            {hasAux && <td className={cell('aux')}>{r.proto === 'pelcod' ? aux(r) : 'n/a'}</td>}
            <td className={cell('stopSent', r.stopSent === false ? 'text-danger' : undefined)}>
              {r.stopSent === null ? '–' : r.stopSent ? 'yes' : 'no - still moving'}
            </td>
            <td className={cell('badChecksum', r.badChecksum ? 'font-mono text-danger tabular-nums' : 'font-mono text-fg tabular-nums')}>{r.badChecksum}</td>
            <td className="px-2 py-1 font-mono whitespace-nowrap text-muted tabular-nums">{r.changedAt === null ? '–' : fmtT(r.changedAt)}</td>
          </tr>
        );
      })}
    </StateTable>
  );
});
