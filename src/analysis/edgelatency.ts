// Latency from a contact edge on one scope channel to the first matching serial message (#119): a
// mixer GPI closes, a tally box answers with TSL UMD, a camera gets a VISCA tally command. Pure:
// edges from the channel's volts, packets from the protocol layer, both on the record's time axis.
import { levels } from '../decode/uart';
import { latencyStats } from '../protocol/explore';
import type { Packet } from '../protocol/types';

type EdgeOpts = {
  threshold: number; hysteresis: number; edge: 'rise' | 'fall' | 'both';
  debounceS: number; // relay bounce: edges within this time of an accepted edge are dropped
  windowS: number; // a message counts when it follows its edge within this time
  filter?: { name?: string; hexPrefix?: number[] }; // which packets answer an edge; none: any packet
};
type Edge = { t: number; rising: boolean };
type Pair = { edgeT: number; packetT: number; latencyS: number; packet: Packet };
type EdgeLatencyResult = {
  pairs: Pair[];
  noMessage: Edge[]; // an edge with no message inside the window
  noEdge: Packet[]; // a message with no edge before it inside the window
  cut: Edge[]; // an edge so near the record's end that its window did not fit: not a miss
  stats: ReturnType<typeof latencyStats>;
  spanS: number; windowFits: boolean; // the record is longer than the window
};

export function detectEdges(volts: Float32Array, dt: number, o: Pick<EdgeOpts, 'threshold' | 'hysteresis' | 'edge' | 'debounceS'>): Edge[] {
  const lv = levels(volts, o.threshold, o.hysteresis, false);
  const out: Edge[] = [];
  let lastT = -Infinity;
  for (let i = 1; i < lv.length; i++) {
    if (lv[i] === lv[i - 1]) continue;
    const rising = lv[i] === 1, t = i * dt;
    if (o.edge === 'rise' && !rising || o.edge === 'fall' && rising) continue;
    if (t - lastT < o.debounceS) continue;
    out.push({ t, rising });
    lastT = t;
  }
  return out;
}

const matches = (p: Packet, f: EdgeOpts['filter']) =>
  !f || ((!f.name || p.name.toLowerCase().includes(f.name.toLowerCase())) && (!f.hexPrefix?.length || f.hexPrefix.every((b, i) => p.bytes[i] === b)));

export function edgeLatency(edges: Edge[], packets: Packet[], spanS: number, o: Pick<EdgeOpts, 'windowS' | 'filter'>): EdgeLatencyResult {
  const cand = packets.filter((p) => matches(p, o.filter)).sort((a, b) => a.t - b.t);
  const used = new Set<Packet>();
  const pairs: Pair[] = [], noMessage: Edge[] = [], cut: Edge[] = [];
  for (const e of edges) {
    const hit = cand.find((p) => !used.has(p) && p.t >= e.t && p.t - e.t <= o.windowS);
    if (hit) { used.add(hit); pairs.push({ edgeT: e.t, packetT: hit.t, latencyS: hit.t - e.t, packet: hit }); }
    else if (e.t + o.windowS > spanS) cut.push(e);
    else noMessage.push(e);
  }
  // A message with no edge in the window before it: a tally sent with no GPI.
  const noEdge = cand.filter((p) => !used.has(p) && !edges.some((e) => e.t <= p.t && p.t - e.t <= o.windowS));
  return { pairs, noMessage, noEdge, cut, stats: latencyStats(pairs), spanS, windowFits: spanS > o.windowS };
}

// Counts per bin from 0 to the largest latency, for the histogram.
export function latencyHistogram(pairs: { latencyS: number }[], bins = 10): number[] {
  const max = Math.max(0, ...pairs.map((p) => p.latencyS)), out = new Array<number>(bins).fill(0);
  for (const p of pairs) out[max === 0 ? 0 : Math.min(bins - 1, Math.floor((p.latencyS / max) * bins))]++;
  return out;
}

export function latencyCsv(r: EdgeLatencyResult): string {
  const rows = r.pairs.map((p) => `${p.edgeT.toFixed(6)},${p.packetT.toFixed(6)},${(p.latencyS * 1000).toFixed(3)},${JSON.stringify(p.packet.name)}`);
  return ['edge_s,message_s,latency_ms,message', ...rows].join('\n') + '\n';
}
