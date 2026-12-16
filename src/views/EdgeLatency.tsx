// Latency from CH edge to the first matching message (#119), over the record SerialDecode holds.
import { Download } from 'lucide-react';
import { useMemo, useState } from 'react';
import { detectEdges, edgeLatency, latencyCsv, latencyHistogram } from '../analysis/edgelatency';
import type { SerialByte } from '../decode/bytes';
import type { Frame } from '../dsp';
import { fmtTime } from '../format';
import * as io from '../io';
import { interpret, PROTOCOLS } from '../protocol';
import { parseHex } from '../protocol/hex';
import type { ProtoId } from '../protocol/types';
import { Btn, Select } from '../ui';

export function EdgeLatency({ rec, decode, baud }: { rec: Frame[] | null; decode: (rec: Frame[]) => SerialByte[]; baud: number }) {
  const [ch, setCh] = useState<0 | 1>(0);
  const [edge, setEdge] = useState<'rise' | 'fall' | 'both'>('both');
  const [thr, setThr] = useState(1.5);
  const [debounceMs, setDebounceMs] = useState(5);
  const [windowMs, setWindowMs] = useState(100);
  const [proto, setProto] = useState<Exclude<ProtoId, 'tsl4' | 'custom'>>('tsl31');
  const [name, setName] = useState('');
  const [hex, setHex] = useState('');
  const res = useMemo(() => {
    const f = rec?.find((x) => x.ch === ch);
    if (!rec || !f) return null;
    const pre = hex.trim() ? parseHex(hex) : null;
    const hexPrefix = pre && 'bytes' in pre ? pre.bytes.map((b) => b.value) : undefined;
    const edges = detectEdges(f.volts, f.xinc, { threshold: thr, hysteresis: 0.2, edge, debounceS: debounceMs / 1000 });
    const packets = interpret(proto, decode(rec), baud);
    return edgeLatency(edges, packets, f.volts.length * f.xinc, { windowS: windowMs / 1000, filter: { name: name || undefined, hexPrefix } });
  }, [rec, ch, edge, thr, debounceMs, windowMs, proto, name, hex, decode, baud]);
  const hist = res ? latencyHistogram(res.pairs) : [];
  const top = Math.max(1, ...hist);
  const num = (v: number, set: (n: number) => void, label: string, unit: string) => (
    <label className="flex items-center gap-1"><span className="text-muted">{label}</span>
      <input aria-label={label} type="number" min={0} step="any" value={v} onChange={(e) => set(Math.max(0, +e.target.value))} className="w-16 rounded border border-border bg-canvas px-1 py-0.5 text-right font-mono" />{unit}
    </label>
  );
  return (
    <details className="rounded-md border border-border bg-panel px-3 py-2 text-xs">
      <summary className="cursor-pointer text-muted">Latency from CH edge to message</summary>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Select label="Edge channel" value={ch} options={[{ id: 0 as const, label: 'CH1 edge' }, { id: 1 as const, label: 'CH2 edge' }]} onChange={setCh} />
        <Select label="Edge" value={edge} options={[{ id: 'both' as const, label: 'both' }, { id: 'rise' as const, label: 'rising' }, { id: 'fall' as const, label: 'falling' }]} onChange={setEdge} />
        {num(thr, setThr, 'Threshold', 'V')}{num(debounceMs, setDebounceMs, 'Debounce', 'ms')}{num(windowMs, setWindowMs, 'Window', 'ms')}
        <Select label="Message protocol" value={proto} options={PROTOCOLS.map((p) => ({ id: p.id, label: p.label }))} onChange={setProto} />
        <input aria-label="Message name filter" value={name} onChange={(e) => setName(e.target.value)} placeholder="name contains" className="w-28 rounded border border-border bg-canvas px-2 py-0.5" />
        <input aria-label="Message hex prefix" value={hex} onChange={(e) => setHex(e.target.value)} placeholder="hex prefix" className="w-24 rounded border border-border bg-canvas px-2 py-0.5 font-mono" />
        <Btn disabled={!res?.pairs.length} onClick={() => res && io.download(`latency-${Date.now()}.csv`, new Blob([latencyCsv(res)], { type: 'text/csv' }))}><Download size={13} /> CSV</Btn>
      </div>
      {!res ? <p className="mt-2 text-muted">Decode a record with the edge channel on first.</p> : (
        <div className="mt-2 space-y-1.5">
          <p className="text-muted">Record {fmtTime(res.spanS)}{res.windowFits ? '' : ': shorter than the window, use a longer timebase'}.</p>
          <p className="font-mono">{res.stats ? `${res.stats.n} pairs · min ${fmtTime(res.stats.min)} · median ${fmtTime(res.stats.median)} · p95 ${fmtTime(res.stats.p95)} · max ${fmtTime(res.stats.max)}` : 'no edge paired with a message'}</p>
          <p className="font-mono text-muted">{res.noMessage.length} edges without a message · {res.noEdge.length} messages without an edge · {res.cut.length} edges at the record end (not counted)</p>
          {hist.some(Boolean) && <div className="flex h-10 items-end gap-0.5" aria-label="Latency histogram">{hist.map((c, i) => <div key={i} title={`${c}`} className="w-4 bg-accent/70" style={{ height: `${(100 * c) / top}%` }} />)}</div>}
        </div>
      )}
    </details>
  );
}
