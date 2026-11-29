import { clsx } from 'clsx';
import { Download, HardDrive, Info, Loader2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { fmtHz, fmtTime } from '../device';
import { eventBytes, lineRoles, resultKey, statusHint, type DecodeCsv, type DecodeEvent, type DecodeResult } from '../decode/devcsv';
import * as io from '../io';
import { useDev } from '../store';
import { Btn, Panel, Stat } from '../ui';
import { ProtocolPanel } from './ProtocolPanel';

// The instrument's own decoder result, read over SCPI. Nothing here changes the decoder: the device
// takes its settings only from Analyze -> Decoder.
export function Decoder() {
  useDev((s) => s.decodeRev); // io/decode.ts moves it on every change of decodeData
  const { on, protocol, result, csv, error } = io.decodeData;

  if (on === null) {
    return <Empty icon={<Loader2 size={18} className="animate-spin" />} text="Reading the instrument's decoder…" />;
  }
  if (!on) return <Empty icon={<Info size={18} />} text="Decoder is off on the instrument" sub="Switch it on under Analyze -> Decoder; this view follows it." />;

  return (
    <div className="space-y-4">
      <Summary protocol={protocol} result={result} csv={csv} />
      <p className="flex items-start gap-2 rounded-md border border-border bg-panel px-3 py-2 text-xs text-muted">
        <Info size={14} className="mt-0.5 shrink-0 text-accent" />
        <span>Decoder settings are changed on the instrument: Analyze -&gt; Decoder.{result && <> Active: {result.protocol.toUpperCase()}, settings {result.settingsHash}{csv && `, sources ${lineRoles(csv.meta).map((l) => l.split(' ')[0]).join(' ')}`}.</>}</span>
      </p>
      {error && <p className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">{error}</p>}
      {csv && <Strip csv={csv} />}
      {/* DEC:SAVE writes the device's current result: only offered while that is the one shown. */}
      {csv && <Events csv={csv} current={!!result && io.decodeData.csvKey === resultKey(result)} />}
      {csv && <Protocols csv={csv} />}
    </div>
  );
}

// The decoded bytes read as a broadcast protocol. One stream, named after the decoder's sources
// (CH1, or CH1-CH2 for a differential pair); memoised so the panel only re-parses on a new record.
function Protocols({ csv }: { csv: DecodeCsv }) {
  const streams = useMemo(() => {
    const line = lineRoles(csv.meta).map((l) => l.split(' ')[0]).join('-') || csv.protocol;
    return [{ line, bytes: eventBytes(csv, line) }];
  }, [csv]);
  return <ProtocolPanel streams={streams} />;
}

function Empty({ icon, text, sub }: { icon: React.ReactNode; text: string; sub?: string }) {
  return (
    <div className="flex min-h-64 flex-col items-center justify-center gap-2 rounded-lg border border-border bg-panel p-8 text-center">
      <div className="flex items-center gap-2 text-sm font-semibold text-fg">{icon} {text}</div>
      {sub && <p className="text-xs text-muted">{sub}</p>}
    </div>
  );
}

const COUNTERS = [['Events', 'events'], ['Lost', 'lost'], ['Dropped', 'dropped'], ['Overflows', 'overflows'], ['Clipped', 'clipped']] as const;
// Anything but done that is not on its way to a result needs the user's attention.
const attention = (status: string) => !['done', 'decoding', 'idle'].includes(status);

function Summary({ protocol, result, csv }: { protocol: string; result: DecodeResult | null; csv: DecodeCsv | null }) {
  const fs = result ? result.fsNumerator / result.fsDenominator : NaN;
  const known = result !== null && Number.isFinite(fs);
  const status = result?.status ?? '';
  const hint = result ? statusHint(status) : 'No result yet: waiting for a record';
  return (
    <Panel title={<>Decoder <span className="font-mono font-normal text-muted">{protocol}</span></>}>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 xl:grid-cols-8">
        <Stat label="Status" value={status || '—'} tone={attention(status) ? 'text-amber' : status === 'done' ? 'text-success' : undefined} />
        {COUNTERS.map(([label, k]) => (
          // Events is a count, the others are losses: those stand out when not zero.
          <Stat key={k} label={label} value={result ? String(result[k]) : '—'} tone={k !== 'events' && result?.[k] ? 'text-amber' : undefined} />
        ))}
        <Stat label="Fs" value={known ? fmtHz(fs) : '—'} />
        <Stat label="Record" value={known ? fmtTime(result.samples / fs) : '—'} />
      </div>
      {hint && <p className={clsx('mt-3 text-xs', attention(status) ? 'text-amber' : 'text-muted')}>{hint}</p>}
      {csv && (
        <ul className="mt-3 space-y-0.5 font-mono text-[11px] text-muted">
          {lineRoles(csv.meta).map((l) => <li key={l}>{l}</li>)}
        </ul>
      )}
    </Panel>
  );
}

// Colour by kind, theme tokens only: whole class names, so Tailwind finds them.
function tone(e: DecodeEvent) {
  if (e.kind.endsWith('_break')) return { fill: 'fill-amber', text: 'text-amber' };
  if (e.kind.endsWith('_fragment')) return { fill: 'fill-muted', text: 'text-muted' };
  if (e.status !== 'ok') return { fill: 'fill-danger', text: 'text-danger' };
  return { fill: 'fill-accent', text: 'text-accent' };
}

// The events over the whole record (0..record_samples), by sample index: start_s may count from the
// trigger instead of the record's start.
function Strip({ csv }: { csv: DecodeCsv }) {
  const n = csv.samples > 0 ? csv.samples : Math.max(1, ...csv.events.map((e) => e.endSample));
  return (
    <Panel title="Timeline" right={<span className="font-mono text-[11px] text-muted">0 … {fmtTime(n / csv.fsHz)}</span>}>
      <svg viewBox="0 0 1000 24" preserveAspectRatio="none" className="h-8 w-full rounded bg-canvas" role="img" aria-label="Decoded events over the record">
        {csv.events.map((e) => (
          <rect key={e.index} x={(1000 * e.startSample) / n} width={Math.max(1, (1000 * (e.endSample - e.startSample)) / n)} y={3} height={18} className={tone(e).fill}>
            <title>{`${e.kind} ${e.status} ${fmtTime(e.startS)}`}</title>
          </rect>
        ))}
      </svg>
    </Panel>
  );
}

const hex = (v: number) => v.toString(16).toUpperCase().padStart(2, '0');

function Events({ csv, current }: { csv: DecodeCsv; current: boolean }) {
  const kinds = useMemo(() => [...new Set(csv.events.map((e) => e.kind))], [csv]);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [saved, setSaved] = useState('');
  const shown = csv.events.filter((e) => !hidden.has(e.kind));
  const toggle = (k: string) => setHidden((h) => { const n = new Set(h); if (!n.delete(k)) n.add(k); return n; });
  const save = async () => setSaved(await io.saveDecodeOnDevice());

  return (
    <Panel
      title={<>Events <span className="font-normal text-muted">{shown.length} of {csv.events.length}</span></>}
      right={
        <div className="flex gap-2">
          <Btn onClick={() => void save()} disabled={!current} title={current ? 'DEC:SAVE: write this result to /openosc/DECODE on the device' : 'The device has a newer result than the one shown'}><HardDrive size={13} /> Save on device</Btn>
          <Btn onClick={io.exportDecodeCsv} title="The CSV exactly as the device sent it"><Download size={13} /> Export CSV</Btn>
        </div>
      }
    >
      {saved && <p className="mb-2 text-xs text-success">{saved}</p>}
      <fieldset className="mb-3 flex flex-wrap gap-x-4 gap-y-1 text-xs">
        <legend className="sr-only">Show kinds</legend>
        {kinds.map((k) => (
          <label key={k} className="flex items-center gap-1.5">
            <input type="checkbox" checked={!hidden.has(k)} onChange={() => toggle(k)} className="accent-accent" />
            <span className="font-mono">{k}</span>
          </label>
        ))}
      </fieldset>
      <div className="max-h-[60vh] overflow-auto rounded border border-border">
        <table className="w-full text-left font-mono text-xs">
          <thead className="sticky top-0 bg-surface text-muted">
            <tr>{['#', 'Time', 'Kind', 'Status', 'ID', 'Data', 'Flags'].map((h) => <th key={h} className="px-2 py-1 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody>
            {shown.map((e) => (
              <tr key={e.index} className="border-t border-border align-top">
                <td className="px-2 py-1 text-muted">{e.index}{e.cont && ' +'}</td>
                <td className="px-2 py-1 whitespace-nowrap tabular-nums">{fmtTime(e.startS)}</td>
                <td className={clsx('px-2 py-1', tone(e).text)}>{e.kind}</td>
                <td className="px-2 py-1">{e.status}</td>
                <td className="px-2 py-1">{e.idHex}</td>
                <td className="max-w-md px-2 py-1 break-all">{e.data.map(hex).join(' ')}</td>
                <td className="px-2 py-1 text-muted">{e.flags.join(' ')}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!shown.length && <p className="p-3 text-xs text-muted">No events{csv.events.length ? ' of the selected kinds' : ' in this record'}.</p>}
      </div>
    </Panel>
  );
}
