import { clsx } from 'clsx';
import { ChevronRight, Binary } from 'lucide-react';
import { useMemo, useState } from 'react';
import { autoBaud, autoLevels, BAUDS, decodeLine, fmtByte, levels, lineSources, type LineResult, type SourceMode, type UartCfg } from '../decode/uart';
import { fmtTime, fmtVolt, parseSI } from '../device';
import type { Frame } from '../dsp';
import * as io from '../io';
import { useDev } from '../store';
import { Btn, Row, Seg, Select, SiField } from '../ui';

type Level = { threshold: number; hysteresis: number };
type Settings = Omit<UartCfg, 'threshold' | 'hysteresis'> & { mode: SourceMode; levels: Record<string, Level>; ascii: boolean };

// Sony 9-pin as the default: RS-422 full duplex is what this panel exists for.
const DEFAULTS: Settings = {
  mode: 'duplex', baud: 38400, bits: 8, parity: 'O', stop: 1, inverted: false, ascii: false,
  levels: { CH1: { threshold: 0, hysteresis: 0.4 }, CH2: { threshold: 0, hysteresis: 0.4 }, 'CH1-CH2': { threshold: 0, hysteresis: 0.4 } },
};
const PRESETS: { label: string; cfg: Pick<UartCfg, 'baud' | 'bits' | 'parity' | 'stop'> }[] = [
  { label: 'Sony 9-pin 38400 8O1', cfg: { baud: 38400, bits: 8, parity: 'O', stop: 1 } },
  { label: 'VISCA 9600 8N1', cfg: { baud: 9600, bits: 8, parity: 'N', stop: 1 } },
  { label: 'VISCA 38400 8N1', cfg: { baud: 38400, bits: 8, parity: 'N', stop: 1 } },
  { label: 'Pelco-D 2400 8N1', cfg: { baud: 2400, bits: 8, parity: 'N', stop: 1 } },
  { label: 'TSL UMD 38400 8E1', cfg: { baud: 38400, bits: 8, parity: 'E', stop: 1 } },
  { label: 'DMX512 250000 8N2', cfg: { baud: 250000, bits: 8, parity: 'N', stop: 2 } },
];
const MODES: { id: SourceMode; label: string }[] = [
  { id: 'duplex', label: 'CH1 + CH2 (full duplex)' }, { id: 'CH1', label: 'CH1' }, { id: 'CH2', label: 'CH2' }, { id: 'pair', label: 'CH1-CH2 (pair)' },
];
// A long record at a slow rate holds tens of thousands of bytes; React would stall drawing them all.
const MAX_ROWS = 2000;
const KEY = 'lz-openosc-desk.serial-decode';

// Remembered per viewer; a missing or unreadable entry is the defaults, never an error.
function loadSettings(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Settings> | null;
    if (!saved || typeof saved !== 'object' || !(Number(saved.baud) > 0)) return DEFAULTS;
    return { ...DEFAULTS, ...saved, levels: { ...DEFAULTS.levels, ...saved.levels } };
  } catch {
    return DEFAULTS;
  }
}
function saveSettings(s: Settings) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* not remembered */ }
}

const cfgFor = (s: Settings, line: string): UartCfg => ({ ...s, ...(s.levels[line] ?? DEFAULTS.levels.CH1) });

function decodeAll(rec: Frame[], s: Settings): { lines: LineResult[]; error: string | null } {
  try {
    return { lines: lineSources(rec, s.mode).map((src) => decodeLine(src, cfgFor(s, src.line))), error: null };
  } catch (e) {
    return { lines: [], error: e instanceof Error ? e.message : String(e) };
  }
}

export function SerialDecode() {
  const [open, setOpen] = useState(false);
  const [s, setS] = useState(loadSettings);
  const [rec, setRec] = useState<Frame[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const connected = useDev((st) => st.link === 'connected');
  const set = (p: Partial<Settings>) => setS((o) => { const n = { ...o, ...p }; saveSettings(n); return n; });
  // Decoding follows the settings: a changed baud or threshold re-reads the record already fetched.
  const result = useMemo(() => (rec ? decodeAll(rec, s) : null), [rec, s]);

  const fetch = async (): Promise<Frame[] | null> => {
    setBusy(true); setMsg('Fetching full record…');
    try {
      const got = await io.fetchRecord();
      setRec(got); setMsg(null);
      return got;
    } catch (e) {
      setMsg(`Record fetch failed: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    } finally {
      setBusy(false);
    }
  };
  // Auto works on the record on hand, so it matches what is decoded; it fetches one only if there is none.
  const sources = async () => {
    const r = rec ?? (await fetch());
    if (!r) return null;
    try { return lineSources(r, s.mode); } catch (e) { setMsg(e instanceof Error ? e.message : String(e)); return null; }
  };
  const autoBaudClick = async () => {
    const src = (await sources())?.[0];
    if (!src) return;
    const c = cfgFor(s, src.line), got = autoBaud(levels(src.volts, c.threshold, c.hysteresis, c.inverted), src.dt);
    if (!got) { setMsg(`Auto baud: too few edges on ${src.line}`); return; }
    set({ baud: got.baud });
    setMsg(`Auto baud on ${src.line}: measured ${Math.round(got.measured)} Bd → ${got.baud} Bd`);
  };
  const autoLevelClick = async (line: string) => {
    const src = (await sources())?.find((x) => x.line === line);
    if (src) set({ levels: { ...s.levels, [line]: autoLevels(src.volts) } });
  };
  const lineNames = s.mode === 'duplex' ? ['CH1', 'CH2'] : s.mode === 'pair' ? ['CH1-CH2'] : [s.mode];

  return (
    <section className="rounded-lg border border-border bg-panel">
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm font-semibold">
        <ChevronRight size={14} className={clsx('shrink-0 text-muted transition-transform', open && 'rotate-90')} />
        <Binary size={14} className="text-muted" /> Serial decode (host)
        {!open && <span className="ml-auto truncate font-mono text-[11px] font-normal text-muted">{s.baud} {s.bits}{s.parity}{s.stop} · {MODES.find((m) => m.id === s.mode)!.label}</span>}
      </button>
      {open && (
        <div className="space-y-3 border-t border-border px-4 py-3">
          <UartSettings s={s} set={set} onAutoBaud={() => void autoBaudClick()} busy={busy} />
          <div className="grid gap-3 sm:grid-cols-2">
            {lineNames.map((line) => (
              <LevelRow key={line} line={line} level={s.levels[line] ?? DEFAULTS.levels.CH1} busy={busy}
                onChange={(l) => set({ levels: { ...s.levels, [line]: l } })} onAuto={() => void autoLevelClick(line)} />
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Btn tone="accent" disabled={!connected || busy} onClick={() => void fetch()} title="Fetch the full record of both channels and decode it">Decode record</Btn>
            <Seg size="xs" value={s.ascii ? 'ascii' : 'hex'} options={[{ id: 'hex', label: 'Hex' }, { id: 'ascii', label: 'ASCII' }]} onChange={(v) => set({ ascii: v === 'ascii' })} />
            {msg && <span className="text-xs text-muted">{msg}</span>}
            {result?.error && <span className="text-xs text-danger">{result.error}</span>}
          </div>
          {result && result.lines.length > 0 && (
            <div className={clsx('grid gap-3', result.lines.length > 1 && 'md:grid-cols-2')}>
              {result.lines.map((l) => <ByteList key={l.line} r={l} bits={s.bits} ascii={s.ascii} />)}
            </div>
          )}
          {/* The protocol panel reads result.lines[k].bytes (SerialByte[] per line, in line order). */}
          {/* protocol panel (#3) */}
        </div>
      )}
    </section>
  );
}

function UartSettings({ s, set, onAutoBaud, busy }: { s: Settings; set: (p: Partial<Settings>) => void; onAutoBaud: () => void; busy: boolean }) {
  const commitBaud = (text: string) => { const b = parseSI(text, 'Bd'); if (b !== null && b > 0) set({ baud: Math.round(b) }); };
  return (
    <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
      <Row label="Source"><Select label="Source" value={s.mode} options={MODES} onChange={(mode) => set({ mode })} /></Row>
      <Row label="Preset">
        <Select label="Preset" value={PRESETS.findIndex((p) => p.cfg.baud === s.baud && p.cfg.bits === s.bits && p.cfg.parity === s.parity && p.cfg.stop === s.stop)}
          options={[{ id: -1, label: 'Custom' }, ...PRESETS.map((p, i) => ({ id: i, label: p.label }))]}
          onChange={(i) => i >= 0 && set(PRESETS[i].cfg)} />
      </Row>
      <Row label="Baud">
        <span className="flex items-center gap-1.5">
          <Select label="Standard baud" value={BAUDS.includes(s.baud) ? s.baud : 0} options={[{ id: 0, label: 'Other' }, ...BAUDS.map((b) => ({ id: b, label: String(b) }))]} onChange={(b) => b && set({ baud: b })} />
          <SiField label="Baud" value={s.baud} fmt={String} onCommit={commitBaud} className="w-20 rounded-md border border-border bg-canvas px-2 py-1 font-mono text-xs text-fg" />
          <Btn disabled={busy} onClick={onAutoBaud} title="Measure the baud from the shortest bit in the record (first line)">Auto</Btn>
        </span>
      </Row>
      <Row label="Format">
        <span className="flex items-center gap-1.5">
          <Select label="Data bits" value={s.bits} options={([5, 6, 7, 8, 9] as const).map((b) => ({ id: b, label: `${b} bits` }))} onChange={(bits) => set({ bits })} />
          <Select label="Parity" value={s.parity} options={[{ id: 'N', label: 'None' }, { id: 'E', label: 'Even' }, { id: 'O', label: 'Odd' }]} onChange={(parity) => set({ parity })} />
          <Select label="Stop bits" value={s.stop} options={([1, 1.5, 2] as const).map((b) => ({ id: b, label: `${b} stop` }))} onChange={(stop) => set({ stop })} />
        </span>
      </Row>
      <Row label="Polarity">
        <Seg size="xs" value={s.inverted ? 'inv' : 'norm'} options={[{ id: 'norm', label: 'Normal (idle high)' }, { id: 'inv', label: 'Inverted' }]} onChange={(v) => set({ inverted: v === 'inv' })} />
      </Row>
    </div>
  );
}

function LevelRow({ line, level, onChange, onAuto, busy }: { line: string; level: Level; onChange: (l: Level) => void; onAuto: () => void; busy: boolean }) {
  const volts = (text: string, key: keyof Level) => {
    const v = parseSI(text, 'V');
    if (v !== null && (key === 'threshold' || v >= 0)) onChange({ ...level, [key]: v });
  };
  const field = 'w-20 rounded-md border border-border bg-canvas px-2 py-1 font-mono text-xs text-fg';
  return (
    <Row label={line}>
      <span className="flex items-center gap-1.5 text-xs text-muted">
        thr <SiField label={`${line} threshold`} value={level.threshold} fmt={fmtVolt} onCommit={(t) => volts(t, 'threshold')} className={field} />
        hyst <SiField label={`${line} hysteresis`} value={level.hysteresis} fmt={fmtVolt} onCommit={(t) => volts(t, 'hysteresis')} className={field} />
        <Btn disabled={busy} onClick={onAuto} title="Middle of the swing, band 10 % of it">Auto</Btn>
      </span>
    </Row>
  );
}

function ByteList({ r, bits, ascii }: { r: LineResult; bits: number; ascii: boolean }) {
  const shown = r.bytes.slice(0, MAX_ROWS);
  return (
    <div className="min-w-0 rounded-md border border-border bg-canvas">
      <div className="flex flex-wrap gap-x-3 border-b border-border px-2 py-1.5 font-mono text-[11px] text-muted">
        <span className="font-semibold text-fg">{r.line}</span>
        <span>{r.bytes.length} bytes</span>
        <span className={clsx(r.errors.framing && 'text-danger')}>framing {r.errors.framing}</span>
        <span className={clsx(r.errors.parity && 'text-danger')}>parity {r.errors.parity}</span>
        <span className={clsx(r.errors.break && 'text-amber')}>break {r.errors.break}</span>
        <span>{r.spb.toFixed(1)} samples/bit</span>
        <span>record {fmtTime(r.duration)}</span>
      </div>
      {r.note && <div className="px-2 py-1 text-xs text-amber">{r.note}</div>}
      <div className="max-h-72 overflow-auto px-2 py-1 font-mono text-xs">
        {shown.map((b, i) => (
          <div key={i} className="flex gap-3 tabular-nums">
            <span className="w-24 shrink-0 text-right text-muted">{fmtTime(b.t)}</span>
            <span className={clsx('w-8', b.err ? 'text-danger' : 'text-fg')}>{fmtByte(b.value, bits, ascii)}</span>
            {b.err && <span className={b.err === 'break' ? 'text-amber' : 'text-danger'}>{b.err}</span>}
          </div>
        ))}
        {r.bytes.length > MAX_ROWS && <div className="py-1 text-muted">first {MAX_ROWS} of {r.bytes.length} shown</div>}
        {!r.bytes.length && <div className="py-1 text-muted">No characters found: check baud, polarity and threshold</div>}
      </div>
    </div>
  );
}
