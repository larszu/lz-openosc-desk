// Sniff (#96): fetch record after record and append the decoded packets to one session; dead time
// between records is shown, not hidden (src/protocol/session.ts).
import { Download, Radio, Square } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { SerialByte } from '../decode/bytes';
import type { Frame } from '../dsp';
import * as io from '../io';
import { interpret, PROTOCOLS } from '../protocol';
import { packetsCsv } from '../protocol/packetsCsv';
import { addSessionRecord, emptySession, patternBytes, SESSION_CAP, sessionPackets, totalsText, type SniffSession } from '../protocol/session';
import type { ProtoId } from '../protocol/types';
import { useDev } from '../store';
import { Btn, Select } from '../ui';

const SHOWN = 200;

export function Sniff({ decode, baud }: { decode: (rec: Frame[]) => SerialByte[]; baud: number }) {
  const connected = useDev((s) => s.link === 'connected');
  const [proto, setProto] = useState<Exclude<ProtoId, 'tsl4' | 'custom'>>('sony9');
  const [pattern, setPattern] = useState('');
  const [running, setRunning] = useState(false);
  const [session, setSession] = useState<SniffSession>(emptySession);
  const [msg, setMsg] = useState('');
  const stop = useRef(false);
  const live = useRef({ decode, baud, proto, pattern });
  live.current = { decode, baud, proto, pattern };
  useEffect(() => () => { stop.current = true; }, []);

  const start = async () => {
    const pat = patternBytes(pattern);
    if (pat && 'error' in pat) { setMsg(pat.error); return; }
    stop.current = false; setRunning(true); setMsg('');
    const t0 = performance.now() / 1000;
    let s = emptySession();
    setSession(s);
    try {
      while (!stop.current && useDev.getState().link === 'connected') {
        const at = performance.now() / 1000 - t0;
        const rec = await io.fetchRecord();
        if (!rec.length) continue;
        const now = live.current, span = rec[0].volts.length * rec[0].xinc;
        const packets = interpret(now.proto, now.decode(rec), now.baud);
        const r = addSessionRecord(s, { at, span, packets }, { cap: SESSION_CAP, pattern: pat ?? undefined });
        s = r.session; setSession(s);
        if (r.hit) { setMsg('Pattern found: sniff stopped on that record.'); break; }
      }
    } catch (e) {
      setMsg(`Sniff stopped: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setRunning(false);
    }
  };

  const rows = session.rows.slice(-SHOWN);
  return (
    <div className="space-y-2 rounded-md border border-border px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2">
        <Btn tone={running ? 'danger' : 'accent'} disabled={!connected && !running} onClick={() => (running ? void (stop.current = true) : void start())} title="Fetch record after record into one session">
          {running ? <><Square size={12} /> Stop sniff</> : <><Radio size={13} /> Sniff</>}
        </Btn>
        <Select label="Sniff protocol" value={proto} options={PROTOCOLS.map((p) => ({ id: p.id, label: p.label }))} onChange={setProto} />
        <input aria-label="Stop on hex pattern" value={pattern} onChange={(e) => setPattern(e.target.value)} placeholder="stop on hex, e.g. 12 12" className="w-44 rounded border border-border bg-canvas px-2 py-1 font-mono" />
        <Btn disabled={!session.totals.packets} onClick={() => io.download(`sniff-${proto}-${Date.now()}.csv`, new Blob([packetsCsv(sessionPackets(session))], { type: 'text/csv' }))}><Download size={13} /> Export</Btn>
        {msg && <span className="text-muted">{msg}</span>}
      </div>
      <p className="font-mono text-muted">{totalsText(session)}</p>
      {rows.length > 0 && (
        <div className="max-h-64 overflow-auto font-mono">
          {rows.map((r, i) => r.kind === 'gap'
            ? <div key={i} className="text-amber">— dead time {r.seconds.toFixed(2)} s (not captured) —</div>
            : <div key={i} className={r.p.check === 'bad' || r.p.kind === 'nak' || r.p.kind === 'error' ? 'text-danger' : undefined}>{r.p.t.toFixed(3)} s {r.p.line} {r.p.name} {r.p.detail}</div>)}
        </div>
      )}
    </div>
  );
}
