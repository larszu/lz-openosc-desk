// The meter's own decoder result (read by io/scope.ts readDecode): a status line, then its events.
import { fmtTime } from '../format';
import { useDev, type State } from '../store';
import { Panel } from '../ui';

// DEC:RES? statuses other than done (firmware decode/result.hpp, table_text.cpp).
const STATUS: Record<string, string> = {
  idle: 'The decoder is idle.',
  decoding: 'Decoding…',
  cancelled: 'Decoding was cancelled.',
  no_scale: 'A source channel has no scale yet: nothing decoded.',
  out_of_range: "The decoder's threshold is outside the channel's range (THR OUT on the meter).",
  channel_off: 'A source channel is off at the meter.',
  unsupported: 'The meter cannot decode this capture.',
  timing: 'The bit rate is out of range at this sample rate: change the timebase.',
  ac_coupled: 'A source channel is AC coupled: RS-485 and DMX512 need DC. Nothing decoded.',
};

function message(d: State['decoder']): string | null {
  if (!d) return 'Reading the decoder…';
  if (!d.on) return 'The decoder is off at the meter: turn it on there under Analyze → Decoder.';
  if (!d.res) return 'Waiting for a decoded capture.';
  if (d.res.status !== 'done') return STATUS[d.res.status] ?? `Decoder status: ${d.res.status}`;
  if (!d.table) return 'Reading the events…';
  return d.table.events.length ? null : 'No events in this capture.';
}

export function DecodePanel() {
  const d = useDev((s) => s.decoder);
  const r = d?.res, msg = message(d);
  const counts = r && [r.lost && `${r.lost} lost (the meter keeps 512)`, r.dropped && `${r.dropped} dropped`].filter(Boolean).join(' · ');
  return (
    <Panel
      title={<>Decoder{r && <span className="ml-2 font-mono text-xs font-normal text-muted">{r.protocol} · {r.events} events{counts && <span className="text-amber"> · {counts}</span>}</span>}</>}
      right={<span className="text-[11px] text-muted">Set up on the meter · the trace runs at its decode rate</span>}
    >
      {msg ? <p className="text-sm text-muted">{msg}</p> : (
        <div className="max-h-80 overflow-auto">
          <table className="font-mono text-xs">
            <thead className="sticky top-0 bg-panel text-left text-muted">
              <tr><th className="pr-3 font-normal">#</th><th className="pr-3 font-normal">Start</th><th className="pr-3 font-normal">Kind</th><th className="pr-3 font-normal">Hex</th><th className="pr-3 font-normal">ASCII</th><th className="font-normal">Flags</th></tr>
            </thead>
            <tbody>
              {d!.table!.events.map((e, i) => (
                <tr key={i} className="border-t border-border/50">
                  <td className="pr-3 text-muted">{i}</td>
                  <td className="whitespace-nowrap pr-3">{Number.isFinite(e.start) ? fmtTime(e.start) : ''}</td>
                  <td className="pr-3">{e.kind}</td>
                  <td className="pr-3">{e.hex}</td>
                  <td className="whitespace-pre pr-3">{e.ascii}</td>
                  <td className="text-amber">{e.flags}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}
