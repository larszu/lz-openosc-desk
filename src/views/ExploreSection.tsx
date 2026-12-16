import { memo, useMemo, useState, type ReactNode } from 'react';
import type { SerialByte } from '../decode/bytes';
import * as io from '../io';
import { ALGOS, analyze, diffCaptures, diffEmpty, ENUM_MAX, exportCsv, exportJson, lineCount, MAX_HUNT_LEN, splitTelegrams, type ChecksumHit, type ClusterDiff, type FieldKind, type Tel } from '../protocol/explore';
import { hx, type LineFrame } from '../protocol/frame';
import { Btn, Select } from '../ui';
import { CustomProtocols } from './CustomProtocols';

// Long captures hold many lengths; the tables show the largest groups, the export holds all.
const MAX_CLUSTERS = 8;
const MAX_HITS = 6;

const FRAMES: { id: LineFrame; label: string }[] = (['8N1', '8E1', '8O1', '8N2'] as const).map((id) => ({ id, label: id }));

const KIND_CLS: Record<FieldKind, string> = {
  constant: 'text-accent', counter: 'text-amber', enum: 'text-success', varying: 'text-muted',
};

const pct = (x: number) => `${(x * 100).toFixed(0)} %`;
const ms = (s: number) => `${(s * 1000).toFixed(3)} ms`;
const algoLabel = (id: string) => ALGOS.find((a) => a.id === id)?.label ?? id;
const hitText = (h: ChecksumHit) =>
  `bytes ${h.start}–${h.end - 1} → byte ${h.checkAt}${h.width === 2 ? `–${h.checkAt + 1} (${h.order === 'le' ? 'low byte first' : 'high byte first'})` : ''}`;

function Table({ head, children, empty }: { head: string[]; children: ReactNode[]; empty: string }) {
  return (
    <div className="max-h-[260px] overflow-auto rounded-md border border-border">
      <table className="w-full text-left text-xs">
        <thead className="sticky top-0 bg-surface text-muted">
          <tr>{head.map((h) => <th key={h} className="px-2 py-1 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>
          {children}
          {!children.length && <tr><td colSpan={head.length} className="px-2 py-3 text-center text-muted">{empty}</td></tr>}
        </tbody>
      </table>
    </div>
  );
}

const td = 'px-2 py-1 font-mono tabular-nums';

type Baseline = { tels: Tel[]; at: number; label: string };
// The baseline outlives the section: ProtocolPanel drops it when another protocol is picked, and
// each source (device decoder, host UART, Files, pasted hex) has its own panel. Capturing A on one
// and B on another is the use case, so the baseline sits here, not in one mount's state.
let keptBase: Baseline | null = null;

const hz = (r: number | null) => (r === null ? '–' : `${r.toFixed(1)} Hz`);
const hexes = (v: number[]) => v.map(hx).join(' ');
const clusterName = (multi: boolean, line: string, len: number) => `${multi ? `${line} · ` : ''}${len} bytes`;
const offsetTitle = (o: ClusterDiff['changed'][number]['offsets'][number]) => `A: ${hexes(o.aValues)}\nB: ${hexes(o.bValues)}`;

// The "Unknown" choice of the Protocol panel: for a link no decoder knows, what its telegrams look
// like. bytes: the merged lines (or pasted hex); baud: the rate that sets the idle gap.
// memo: the analysis is quadratic in the telegram length; it reruns only when bytes or settings change.
export const ExploreSection = memo(function ExploreSection({ bytes, baud }: { bytes: SerialByte[]; baud: number }) {
  const [frame, setFrame] = useState<LineFrame>('8N1');
  const tels = useMemo(() => splitTelegrams(bytes, baud, frame), [bytes, baud, frame]);
  const a = useMemo(() => analyze(tels, baud, frame, lineCount(bytes)), [tels, baud, frame, bytes]);
  const shown = a.clusters.slice(0, MAX_CLUSTERS);
  const stamp = () => Date.now();
  const [base, setBaseState] = useState<Baseline | null>(keptBase);
  const setBase = (b: Baseline | null) => { keptBase = b; setBaseState(b); };
  const diff = useMemo(() => (base ? diffCaptures(base.tels, tels) : null), [base, tels]);
  // Changed offsets per cluster, for the field map's marks.
  const marks = useMemo(() => new Map((diff?.changed ?? []).map((c) => [`${c.line}/${c.len}`, new Map(c.offsets.map((o) => [o.offset, o]))])), [diff]);

  return (
    <div className="space-y-3 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Select label="Character frame" value={frame} options={FRAMES} onChange={setFrame} />
        <span className="text-muted">{a.telegrams} telegrams · {a.lines} line{a.lines === 1 ? '' : 's'} · {a.lengths.length} lengths</span>
        <span className="flex-1" />
        <Btn disabled={!tels.length} title="Store this capture (idle line) to compare the next one against"
          onClick={() => setBase({ tels, at: Date.now(), label: `${tels.length} telegrams` })}>Set as baseline (A)</Btn>
        {base && <Btn onClick={() => setBase(null)}>Clear baseline</Btn>}
        <Btn disabled={!tels.length} onClick={() => io.download(`unknown-${stamp()}.json`, new Blob([exportJson(a, tels, diff ?? undefined)], { type: 'application/json' }))}>Export JSON</Btn>
        <Btn disabled={!tels.length} onClick={() => io.download(`unknown-${stamp()}.csv`, new Blob([exportCsv(tels, a.clusters)], { type: 'text/csv' }))}>Export CSV</Btn>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-1">
          <h4 className="font-medium text-fg">Telegram lengths</h4>
          <Table head={['Length', 'Count', 'Share']} empty="No telegrams. Decode a serial line, or paste hex above.">
            {a.lengths.slice(0, MAX_CLUSTERS * 2).map((l) => (
              <tr key={l.len} className="border-t border-border">
                <td className={td}>{l.len}</td><td className={td}>{l.count}</td>
                <td className="px-2 py-1"><div className="h-2 rounded bg-accent/60" style={{ width: pct(l.count / (a.lengths[0]?.count || 1)) }} /></td>
              </tr>
            ))}
          </Table>
        </div>
        <div className="space-y-1">
          <h4 className="font-medium text-fg">First byte (sync / header candidates)</h4>
          <Table head={['Value', 'Count', 'Share']} empty="–">
            {a.firstBytes.map((f) => (
              <tr key={f.value} className="border-t border-border">
                <td className={td}>0x{hx(f.value)}</td><td className={td}>{f.count}</td><td className={td}>{pct(f.share)}</td>
              </tr>
            ))}
          </Table>
        </div>
      </div>

      <CustomProtocols bytes={bytes} tels={tels} hit={a.clusters[0]?.checksums[0] ?? null} baud={baud} frame={frame} />

      {base && diff && <DiffSection base={base} diff={diff} multi={a.lines > 1} />}

      {a.latency && (
        <p className="text-muted">
          Replies (end of request to first reply byte, other line within 500 ms): {a.latency.n} pairs · min {ms(a.latency.min)} · median {ms(a.latency.median)} · p95 {ms(a.latency.p95)} · max {ms(a.latency.max)}
        </p>
      )}

      {shown.map((c) => (
        <div key={`${c.line}/${c.len}`} className="space-y-1 rounded-md border border-border p-2">
          <h4 className="font-medium text-fg">{a.lines > 1 && <>{c.line} · </>}{c.len} bytes · {c.count} telegram{c.count === 1 ? '' : 's'}</h4>
          <p className="text-muted">
            {c.len > MAX_HUNT_LEN ? `Checksum not searched: longer than ${MAX_HUNT_LEN} bytes.`
              : c.hunted < 3 ? `Checksum needs at least 3 error-free telegrams of this length (${c.hunted}).`
              : c.checksums.length ? 'Checksum candidates (hold for every telegram):' : 'No checksum holds for every telegram.'}
          </p>
          {c.checksums.slice(0, MAX_HITS).map((h, i) => (
            <div key={i} className="font-mono text-fg">{algoLabel(h.algo)} · {hitText(h)} · {h.hits}/{h.total}</div>
          ))}
          <Table head={['Offset', 'Kind', 'Values']} empty="–">
            {c.fields.map((f) => {
              const m = marks.get(`${c.line}/${c.len}`)?.get(f.offset);
              return (
                <tr key={f.offset} className={`border-t border-border ${m ? 'bg-amber/15' : ''}`} title={m ? offsetTitle(m) : undefined}>
                  <td className={td}>{f.offset}</td>
                  <td className={`px-2 py-1 ${KIND_CLS[f.kind]}`}>{f.kind}</td>
                  <td className={`${td} break-all`}>{f.values.map((v) => hx(v)).join(' ')}{f.kind === 'varying' && f.values.length >= 16 ? ' …' : ''}</td>
                </tr>
              );
            })}
          </Table>
        </div>
      ))}
      {a.clusters.length > shown.length && <p className="text-[11px] text-muted">Showing the {MAX_CLUSTERS} most frequent of {a.clusters.length} groups; the export holds all.</p>}
      <p className="text-[11px] text-muted">
        constant: one value · counter: +1 per telegram · enum: up to {ENUM_MAX} values · varying: more.
      </p>
    </div>
  );
});

// What changed against the baseline: the telegram a button sends shows up as a new cluster, as a
// changed byte in a known one, or as a known one sent faster.
function DiffSection({ base, diff, multi }: { base: Baseline; diff: ClusterDiff; multi: boolean }) {
  const name = (c: { line: string; len: number }) => clusterName(multi, c.line, c.len);
  return (
    <div className="space-y-2 rounded-md border border-amber/40 p-2">
      <h4 className="font-medium text-fg">Diff vs baseline</h4>
      <p className="text-muted">A: {base.label}, set {new Date(base.at).toLocaleTimeString()} · B: this capture.{diffEmpty(diff) ? ' No difference: nothing new, gone, changed or sent at another rate.' : ''}</p>
      {!!diff.onlyB.length && <SeenTable title="New in B" rows={diff.onlyB} name={name} />}
      {!!diff.onlyA.length && <SeenTable title="Gone in B" rows={diff.onlyA} name={name} />}
      {diff.changed.map((c) => (
        <div key={`${c.line}/${c.len}`} className="space-y-1">
          <h5 className="font-medium text-fg">Changed: {name(c)} · {hz(c.rateA)} → {hz(c.rateB)}</h5>
          <Table head={['Offset', 'A values', 'B values']} empty="–">
            {c.offsets.map((o) => (
              <tr key={o.offset} className="border-t border-border">
                <td className={td}>{o.offset}</td>
                <td className={`${td} break-all`}>{hexes(o.aValues)}</td>
                <td className={`${td} break-all`}>{o.bValues.map((v) => <span key={v} className={o.added.includes(v) ? 'text-success' : ''}>{hx(v)} </span>)}</td>
              </tr>
            ))}
          </Table>
        </div>
      ))}
      {!!diff.rate.length && (
        <Table head={['Rate changed', 'A', 'B', 'Factor']} empty="–">
          {diff.rate.map((r) => (
            <tr key={`${r.line}/${r.len}`} className="border-t border-border">
              <td className="px-2 py-1">{name(r)}</td><td className={td}>{hz(r.rateA)}</td><td className={td}>{hz(r.rateB)}</td><td className={td}>×{r.ratio.toFixed(2)}</td>
            </tr>
          ))}
        </Table>
      )}
    </div>
  );
}

function SeenTable({ title, rows, name }: { title: string; rows: ClusterDiff['onlyB']; name: (c: { line: string; len: number }) => string }) {
  return (
    <div className="space-y-1">
      <h5 className="font-medium text-fg">{title}</h5>
      <Table head={['Group', 'Count', 'Rate', 'Example']} empty="–">
        {rows.map((c) => (
          <tr key={`${c.line}/${c.len}`} className="border-t border-border">
            <td className="px-2 py-1">{name(c)}</td><td className={td}>{c.count}</td><td className={td}>{hz(c.rateHz)}</td>
            <td className={`${td} break-all`}>{hexes(c.example)}</td>
          </tr>
        ))}
      </Table>
    </div>
  );
}
