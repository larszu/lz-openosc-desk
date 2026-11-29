import { X } from 'lucide-react';
import { useMemo } from 'react';
import uPlot from 'uplot';
import { axis, Plot } from '../Plot';
import { dmxGlitches, dmxWatch, type DmxWatchSeries } from '../protocol/dmxwatch';
import type { Packet } from '../protocol/types';
import { useDev } from '../store';
import { colors } from '../theme';
import { Btn } from '../ui';

const STEPPED = uPlot.paths.stepped!({ align: 1 });
// A DMX level holds until the next packet, so the trace is stepped like the DMM trend.
const palette = () => { const c = colors(); return [c.ch[0], c.ch[1], c.fft, c.amber, c.accent]; };
const PACKET_INCRS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000];
const label = (s: DmxWatchSeries) => (s.pair ? `${s.slot}/${s.slot + 1}` : String(s.slot));
const fmtX = (untimed: boolean, t: number) => (untimed ? `#${t}` : `${t.toFixed(3)} s`);

// 8-bit and 16-bit traces on one chart would flatten the 8-bit ones to the floor, so 16-bit pairs
// get their own scale on the right when both kinds are watched.
function watchOpts(series: DmxWatchSeries[], untimed: boolean): Omit<uPlot.Options, 'width' | 'height'> {
  const pal = palette(), any16 = series.some((s) => s.pair), any8 = series.some((s) => !s.pair);
  const yAxis = (scale: string, side: number) => ({ ...axis(), scale, side, size: 56, ...(side === 1 ? { grid: { show: false } } : {}) });
  return {
    cursor: { y: false, drag: { x: true, y: false } },
    scales: { x: { time: false }, y8: { range: [0, 255] }, y16: { range: [0, 65535] } },
    axes: [
      // Pasted packets are counted, so whole-number ticks only; times keep uPlot's own decimals.
      { ...axis(), label: untimed ? 'packet' : 's', ...(untimed ? { incrs: PACKET_INCRS, values: (_u: uPlot, t: number[]) => t.map(String) } : {}) },
      ...(any8 ? [yAxis('y8', 3)] : []),
      ...(any16 ? [yAxis('y16', any8 ? 1 : 3)] : []),
    ],
    series: [
      { label: untimed ? 'Packet' : 'Time', value: (_u, v) => (v == null ? '—' : fmtX(untimed, v)) },
      ...series.map((s, k) => ({
        label: `Slot ${label(s)}`, scale: s.pair ? 'y16' : 'y8', stroke: pal[k % pal.length], width: 1.5,
        dash: k >= pal.length ? [6, 4] : undefined, paths: STEPPED, points: { show: false }, spanGaps: false,
      })),
    ],
  };
}

// The watched slots: a 16-bit toggle and a remove button per entry, the chart, then the glitches.
export function DmxWatch({ packets, slots, pairs, onPair, onRemove }: {
  packets: Packet[]; slots: number[]; pairs: Set<number>;
  onPair: (slot: number, on: boolean) => void; onRemove: (slot: number) => void;
}) {
  const theme = useDev((s) => s.theme);
  const w = useMemo(() => dmxWatch(packets, slots, pairs), [packets, slots, pairs]);
  const flags = useMemo(() => dmxGlitches(w.series), [w]);
  // Rebuilt only when the set of traces or the theme changes; new packets only push data.
  const shape = w.series.map((s) => `${s.slot}${s.pair ? 'p' : ''}`).join(',');
  const opts = useMemo(() => watchOpts(w.series, w.untimed), [shape, w.untimed, theme]);
  const data = useMemo<uPlot.AlignedData>(() => [w.t, ...w.series.map((s) => s.v)], [w]);

  const pal = palette();
  if (!slots.length) return <p className="text-xs text-muted">Click slots in the grid to watch them over time.</p>;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        {w.series.map((s, k) => (
          <span key={s.slot} className="flex items-center gap-1 rounded-md border border-border bg-surface px-1.5 py-0.5">
            <span className="h-2 w-2 rounded-full" style={{ background: pal[k % pal.length] }} />
            <span className="font-mono text-fg">Slot {s.slot}</span>
            <Btn
              active={!!s.pair} disabled={s.slot >= 512} className="!px-1.5 !py-0 text-[11px]"
              title="Read this slot as the coarse byte and the next one as the fine byte" onClick={() => onPair(s.slot, !s.pair)}
            >
              16-bit ({s.slot + 1} fine)
            </Btn>
            <button type="button" title={`Stop watching slot ${s.slot}`} className="text-muted hover:text-fg" onClick={() => onRemove(s.slot)}>
              <X size={12} />
            </button>
          </span>
        ))}
        <span className="text-muted">{w.t.length} NULL-START packet{w.t.length === 1 ? '' : 's'}{w.untimed ? ' · pasted hex has no times, x is the packet number' : ''}{w.others > 0 ? ` · line ${w.line} only, ${w.others} other line${w.others === 1 ? '' : 's'} left out` : ''}</span>
      </div>
      {w.t.length > 0 && <Plot opts={opts} data={data} keepZoom className="h-56" />}
      <FlagList flags={flags} untimed={w.untimed} />
    </div>
  );
}

const KIND: Record<string, string> = { spike: 'Spike', jitter: 'Jitter', pairWrap: '16-bit split' };

function FlagList({ flags, untimed }: { flags: ReturnType<typeof dmxGlitches>; untimed: boolean }) {
  if (!flags.length) return <p className="text-xs text-muted">No glitches in the watched slots.</p>;
  return (
    <ul className="max-h-40 space-y-0.5 overflow-auto font-mono text-xs text-danger">
      {flags.map((f) => (
        <li key={`${f.slot}-${f.kind}-${f.i}`}>{fmtX(untimed, f.t)} · slot {f.slot} · {KIND[f.kind]}: {f.reason}</li>
      ))}
    </ul>
  );
}
