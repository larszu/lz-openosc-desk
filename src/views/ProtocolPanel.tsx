import { clsx } from 'clsx';
import { memo, useMemo, useState } from 'react';
import type { SerialByte } from '../decode/bytes';
import { dmxSlots } from '../protocol/dmx';
import { hexOf } from '../protocol/frame';
import { parseHex } from '../protocol/hex';
import { interpret, PROTOCOLS } from '../protocol';
import type { Packet, PacketKind } from '../protocol/types';
import { Panel, Select } from '../ui';

type ProtoChoice = (typeof PROTOCOLS)[number]['id'];

// A long capture holds thousands of telegrams; the list shows the newest, the counts cover all.
const MAX_ROWS = 500;

const CHECK_BADGE: Record<Packet['check'], { text: string; cls: string }> = {
  ok: { text: 'OK', cls: 'border-success/40 text-success' },
  bad: { text: 'BAD', cls: 'border-danger/40 text-danger' },
  none: { text: '–', cls: 'border-border text-muted' },
};

const fmtT = (t: number) => `${(t * 1000).toFixed(3)} ms`;

// Each stream's bytes under its stream's line name, so the list says which wire a telegram was on.
function merge(streams: { line: string; bytes: SerialByte[] }[]): SerialByte[] {
  return streams.flatMap((s) => (s.bytes.every((b) => b.line === s.line) ? s.bytes : s.bytes.map((b) => ({ ...b, line: s.line }))));
}

// Reads decoded serial lines as a broadcast/AV protocol. Pasted hex replaces the streams, so a
// protocol can be tried without a device. baud: the lines' rate, for the idle gap between telegrams.
// memo: the Scope view re-renders on every status poll; the table and the DMX grid need not.
export const ProtocolPanel = memo(function ProtocolPanel({ streams, baud }: { streams: { line: string; bytes: SerialByte[] }[]; baud?: number }) {
  const [proto, setProto] = useState<ProtoChoice>('sony9');
  const [kind, setKind] = useState<PacketKind | 'all'>('all');
  const [paste, setPaste] = useState('');
  const pasted = useMemo(() => (paste.trim() ? parseHex(paste) : null), [paste]);
  const bytes = useMemo(() => (pasted && 'bytes' in pasted ? pasted.bytes : merge(streams)), [pasted, streams]);
  const packets = useMemo(() => interpret(proto, bytes, baud), [proto, bytes, baud]);
  const kinds = useMemo(() => [...new Set(packets.map((p) => p.kind))], [packets]);
  // A kind picked for one protocol may not occur in the next one: fall back to all, not to an empty list.
  const want = kinds.includes(kind as PacketKind) ? kind : 'all';
  const shown = useMemo(() => packets.filter((p) => want === 'all' || p.kind === want).slice(-MAX_ROWS), [packets, want]);
  const bad = packets.filter((p) => p.check === 'bad').length;
  const info = PROTOCOLS.find((p) => p.id === proto)!;

  return (
    <Panel
      title="Protocol"
      right={
        <div className="flex flex-wrap items-center gap-2">
          <Select label="Protocol" value={proto} options={PROTOCOLS.map((p) => ({ id: p.id, label: p.label }))} onChange={setProto} />
          <Select
            label="Kind filter"
            value={want}
            options={[{ id: 'all' as const, label: 'All kinds' }, ...kinds.map((k) => ({ id: k, label: k }))]}
            onChange={setKind}
          />
        </div>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <input
            aria-label="Paste hex"
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
            placeholder="Paste hex to test offline, e.g. 20 01 21 (BRK = DMX break, FE! = framing error)"
            className="min-w-0 flex-1 rounded-md border border-border bg-canvas px-2 py-1 font-mono text-xs text-fg"
          />
          <span className="text-muted">
            {pasted ? 'pasted bytes' : `${bytes.length} bytes, ${streams.length} line${streams.length === 1 ? '' : 's'}`}
            {' · '}{info.defaultBaud === baud || !baud ? `${info.defaultBaud} baud ${info.frame}` : `${baud} baud`}
            {' · '}{packets.length} packets{bad > 0 && <span className="text-danger"> · {bad} bad</span>}
          </span>
        </div>
        {pasted && 'error' in pasted && <p className="text-xs text-danger">{pasted.error}</p>}

        <div className="max-h-[360px] overflow-auto rounded-md border border-border">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-surface text-muted">
              <tr>{['Time', 'Line', 'Bytes', 'Name', 'Detail', 'Check'].map((h) => <th key={h} className="px-2 py-1 font-medium">{h}</th>)}</tr>
            </thead>
            <tbody>
              {shown.map((p, i) => (
                <tr key={i} className="border-t border-border align-top">
                  <td className="px-2 py-1 font-mono whitespace-nowrap text-muted tabular-nums">{fmtT(p.t)}</td>
                  <td className="px-2 py-1 whitespace-nowrap text-muted">{p.line}</td>
                  <td className="px-2 py-1 font-mono break-all text-fg">{hexOf(p.bytes)}</td>
                  <td className="px-2 py-1 whitespace-nowrap text-fg">{p.name}<span className="ml-1 text-[10px] text-muted">{p.kind}</span></td>
                  <td className="px-2 py-1 text-fg">{p.detail}</td>
                  <td className="px-2 py-1">
                    <span title={p.err} className={clsx('rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold', CHECK_BADGE[p.check].cls)}>{CHECK_BADGE[p.check].text}</span>
                    {p.err && <div className="mt-0.5 text-[10px] text-danger">{p.err}</div>}
                  </td>
                </tr>
              ))}
              {!shown.length && (
                <tr><td colSpan={6} className="px-2 py-3 text-center text-muted">No packets. Decode a serial line, or paste hex above.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        {packets.length > shown.length && want === 'all' && <p className="text-[11px] text-muted">Showing the newest {MAX_ROWS} of {packets.length}.</p>}

        {proto === 'dmx' && <DmxGrid packets={packets} />}
      </div>
    </Panel>
  );
});

// The universe as the last NULL-START packet left it; slots that changed against the packet
// before are highlighted, slots the packet did not carry are dimmed.
function DmxGrid({ packets }: { packets: Packet[] }) {
  const u = useMemo(() => dmxSlots(packets), [packets]);
  if (!u) return <p className="text-xs text-muted">No NULL-START (dimmer) packet yet.</p>;
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted">
        {u.count} slots · {u.rate === null ? 'refresh rate needs two packets' : `${u.rate.toFixed(1)} packets/s`} · {u.changed.size} changed
      </p>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(2.5rem,1fr))] gap-px rounded-md border border-border bg-border">
        {Array.from({ length: 512 }, (_, k) => (
          <div key={k} title={`Slot ${k + 1}`} className="bg-canvas">
            <div className={clsx('px-1 py-0.5 text-center font-mono leading-tight', u.changed.has(k + 1) && 'bg-amber/20', k >= u.count && 'opacity-30')}>
              <div className="text-[9px] text-muted">{k + 1}</div>
              <div className="text-[11px] text-fg tabular-nums">{k < u.count ? u.slots[k] : '–'}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
