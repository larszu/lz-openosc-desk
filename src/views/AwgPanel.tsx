// Arbitrary waveform (#6): build or import a table, load it with the output off, then play it.
import { useMemo, useRef, useState } from 'react';
import { AWG_LIMITS, AWG_SHAPES, checkCodes, parseCsv, rateFor, repeatHz, shapeCodes, type AwgShape } from '../awg';
import { fmtHz } from '../format';
import { parseHex } from '../protocol/hex';
import { pollerTable } from '../protocol/poller';
import type { LineFrame } from '../protocol/frame';
import * as io from '../io';
import { useDev } from '../store';
import { Btn, Panel, Row, Select } from '../ui';

const W = 320, H = 80;
const BAUDS = [2400, 4800, 9600, 19200, 38400, 57600, 115200].map((b) => ({ id: b, label: `${b} baud` }));
const FRAMES = (['8N1', '8O1', '8E1', '8N2'] as const).map((f) => ({ id: f as LineFrame, label: f }));

// A repeating telegram as an AWG table: a status poller, never a one-shot command such as PLAY.
function PollerSection({ setTable, setHz }: { setTable: (c: number[]) => void; setHz: (hz: number) => void }) {
  const model = useDev((s) => s.model);
  const [hex, setHex] = useState('');
  const [baud, setBaud] = useState(38400);
  const [frame, setFrame] = useState<LineFrame>('8O1');
  const [gap, setGap] = useState(5);
  const [msg, setMsg] = useState('');
  const build = () => {
    const h = parseHex(hex);
    if ('error' in h) { setMsg(h.error); return; }
    const lim = AWG_LIMITS[model];
    const p = pollerTable(h.bytes.map((b) => b.value), baud, frame, lim.max, lim.maxRate, gap);
    if ('error' in p) { setMsg(p.error); return; }
    setTable(p.codes); setHz(p.repeatHz);
    setMsg(`${p.codes.length} points, ${p.spb} samples per bit, repeats at ${fmtHz(p.repeatHz)} (${p.gapMs.toFixed(1)} ms idle).`);
  };
  return (
    <div className="space-y-2 border-t border-border pt-3">
      <h4 className="text-xs font-medium text-fg">Status poller</h4>
      <p className="text-[11px] text-muted">Repeats this telegram until the output is turned off. For status inquiries only, not for commands that act once (PLAY, STOP). The generator output is 3.3 V logic: an RS-422 driver is needed for a bus.</p>
      <div className="flex flex-wrap items-center gap-2">
        <input value={hex} onChange={(e) => setHex(e.target.value)} placeholder="Telegram as hex, e.g. 61 0C 6D" aria-label="Telegram hex" className="w-56 rounded border border-border bg-canvas px-1.5 py-0.5 font-mono text-xs text-fg" />
        <Select label="Baud" value={baud} options={BAUDS} onChange={setBaud} />
        <Select label="Frame" value={frame} options={FRAMES} onChange={setFrame} />
        <label className="flex items-center gap-1 text-xs text-muted">Idle ms
          <input type="number" min={0.1} value={gap} onChange={(e) => setGap(Number(e.target.value) || 1)} className="w-16 rounded border border-border bg-canvas px-1.5 py-0.5 font-mono text-fg" />
        </label>
        <Btn disabled={!hex.trim()} onClick={build}>Build table</Btn>
        {msg && <span className="text-xs text-muted">{msg}</span>}
      </div>
    </div>
  );
}

export function AwgPanel() {
  const model = useDev((s) => s.model);
  const out = useDev((s) => s.gen.out);
  const patch = useDev((s) => s.patch);
  const lim = AWG_LIMITS[model];
  const [shape, setShape] = useState<AwgShape>('sine');
  const [points, setPoints] = useState(Math.min(256, lim.max));
  const [hz, setHz] = useState(1000);
  const [imported, setImported] = useState<number[] | null>(null);
  const [status, setStatus] = useState('');
  const pick = useRef<HTMLInputElement>(null);
  const codes = useMemo(() => imported ?? shapeCodes(shape, points), [imported, shape, points]);
  const problems = checkCodes(codes, model);
  const rate = rateFor(hz, codes.length, model);
  const path = codes.map((c, i) => `${i ? 'L' : 'M'}${((i / (codes.length - 1)) * W).toFixed(1)},${(H - (c / 4095) * H).toFixed(1)}`).join('');
  const load = async () => {
    setStatus('Loading…');
    const err = await io.awgLoad(codes, rate);
    setStatus(err ? `Not loaded: ${err}` : `Loaded ${codes.length} points at ${rate} S/s (repeats at ${fmtHz(repeatHz(rate, codes.length))}). Output is off.`);
  };
  const importCsv = async (f: File | undefined) => {
    if (!f) return;
    const r = parseCsv(await f.text());
    if (r.error) { setStatus(r.error); return; }
    setImported(r.codes); setStatus(`${f.name}: ${r.codes.length} points`);
  };
  return (
    <Panel title="Arbitrary waveform" right={<span className="text-[11px] text-muted">{lim.min}–{lim.max} points, codes 0–4095</span>}>
      <div className="space-y-3">
        <svg viewBox={`0 0 ${W} ${H}`} className="h-20 w-full rounded border border-border bg-canvas text-accent" role="img" aria-label="Waveform table preview">
          <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
        <div className="flex flex-wrap items-center gap-2">
          <Select label="Shape" value={shape} options={AWG_SHAPES} onChange={(v) => { setShape(v); setImported(null); }} />
          <label className="flex items-center gap-1 text-xs text-muted">Points
            <input type="number" min={lim.min} max={lim.max} value={points} disabled={imported !== null} onChange={(e) => setPoints(Math.round(Number(e.target.value)) || lim.min)} className="w-20 rounded border border-border bg-canvas px-1.5 py-0.5 font-mono text-fg" />
          </label>
          <label className="flex items-center gap-1 text-xs text-muted">Repeat Hz
            <input type="number" min={0.001} value={hz} onChange={(e) => setHz(Number(e.target.value) || 1)} className="w-24 rounded border border-border bg-canvas px-1.5 py-0.5 font-mono text-fg" />
          </label>
          <Btn onClick={() => pick.current?.click()}>Import CSV…</Btn>
          <input ref={pick} type="file" accept=".csv,.txt" className="hidden" aria-label="AWG table file" onChange={(e) => { void importCsv(e.target.files?.[0]); e.target.value = ''; }} />
          {imported && <Btn onClick={() => setImported(null)}>Use shape</Btn>}
        </div>
        <PollerSection setTable={setImported} setHz={setHz} />
        <Row label="Sample rate">{rate} S/s ({codes.length} points)</Row>
        {problems.map((p) => <p key={p} className="text-xs text-danger">{p}</p>)}
        <div className="flex flex-wrap items-center gap-2">
          <Btn tone="accent" disabled={problems.length > 0} onClick={() => void load()} title="Sends the table with the output off">Load into generator</Btn>
          <Btn tone={out ? 'danger' : 'success'} onClick={() => patch('gen', { out: !out })} title="Plays what is loaded (SOUR:FUNC ARB)">{out ? 'Output off' : 'Output on'}</Btn>
          {status && <span className="text-xs text-muted">{status}</span>}
        </div>
      </div>
    </Panel>
  );
}
