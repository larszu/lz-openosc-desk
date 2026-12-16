import { clsx } from 'clsx';
import { ChevronRight, Binary } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { decodeLtc } from '../analysis/ltc';
import { diagnoseWiring, needsDiagnosis, type Diagnosis, type Fix } from '../decode/diagnose';
import { dmxBreaks, type DmxBreak } from '../decode/phy';
import { autoBaud, autoLevels, BAUDS, decodeLine, fmtByte, LINE_CHOICES, lineChoice, lineMode, levels, lineSources, type Level, type LineChoice, type LineResult, type SourceMode, type UartCfg } from '../decode/uart';
import { RS422_HINT } from '../decode/setup';
import { fmtTime, fmtVolt, parseSI } from '../format';
import type { Frame } from '../dsp';
import * as io from '../io';
import { inSerialTime } from '../protocol/sony9ltc';
import { useDev } from '../store';
import { Btn, Row, Seg, Select, SiField } from '../ui';
import { ProtocolPanel } from './ProtocolPanel';
import { EdgeLatency } from './EdgeLatency';
import { Sniff } from './Sniff';

// A line's level null is Auto from each record; set by hand it stays. houseLtc: the channel that
// carries house LTC for the 9-pin comparison, or off.
type HouseLtcCh = 'off' | 'CH1' | 'CH2';
// line: the physical-layer choice; mode: what it reads (lineMode), kept alongside for the decoders.
type Settings = Omit<UartCfg, 'threshold' | 'hysteresis'> & { line: LineChoice; mode: SourceMode; levels: Record<string, Level | null>; ascii: boolean; houseLtc: HouseLtcCh };

// Sony 9-pin as the default: RS-422 full duplex is what this panel exists for.
const DEFAULTS: Settings = {
  line: 'rs422-duplex', mode: 'duplex', baud: 38400, bits: 8, parity: 'O', stop: 1, inverted: false, ascii: false, houseLtc: 'off',
  levels: { CH1: null, CH2: null, 'CH1-CH2': null },
};
const PRESETS: { label: string; cfg: Pick<UartCfg, 'baud' | 'bits' | 'parity' | 'stop'> }[] = [
  { label: 'Sony 9-pin 38400 8O1', cfg: { baud: 38400, bits: 8, parity: 'O', stop: 1 } },
  { label: 'VISCA 9600 8N1', cfg: { baud: 9600, bits: 8, parity: 'N', stop: 1 } },
  { label: 'VISCA 38400 8N1', cfg: { baud: 38400, bits: 8, parity: 'N', stop: 1 } },
  { label: 'Pelco-D 2400 8N1', cfg: { baud: 2400, bits: 8, parity: 'N', stop: 1 } },
  { label: 'Pelco-P 4800 8N1', cfg: { baud: 4800, bits: 8, parity: 'N', stop: 1 } },
  { label: 'TSL UMD 38400 8E1', cfg: { baud: 38400, bits: 8, parity: 'E', stop: 1 } },
  { label: 'MIDI 31250 8N1', cfg: { baud: 31250, bits: 8, parity: 'N', stop: 1 } },
  { label: 'DMX512 250000 8N2', cfg: { baud: 250000, bits: 8, parity: 'N', stop: 2 } },
  { label: 'ASCII 9600 8N1', cfg: { baud: 9600, bits: 8, parity: 'N', stop: 1 } },
];
const LTC_CHS: { id: HouseLtcCh; label: string }[] = [{ id: 'off', label: 'Off' }, { id: 'CH1', label: 'CH1' }, { id: 'CH2', label: 'CH2' }];
// A long record at a slow rate holds tens of thousands of bytes; React would stall drawing them all.
const MAX_ROWS = 2000;
const KEY = 'lz-openosc-desk.serial-decode';

// Remembered per viewer; a missing or unreadable entry is the defaults, never an error.
function loadSettings(): Settings {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<Settings> | null;
    if (!saved || typeof saved !== 'object' || !(Number(saved.baud) > 0)) return DEFAULTS;
    const houseLtc = LTC_CHS.find((c) => c.id === saved.houseLtc)?.id ?? DEFAULTS.houseLtc;
    const line = lineChoice(saved.line) ?? lineChoice(saved.mode) ?? DEFAULTS.line;
    return { ...DEFAULTS, ...saved, line, mode: lineMode(line), levels: { ...DEFAULTS.levels, ...saved.levels }, houseLtc };
  } catch {
    return DEFAULTS;
  }
}
function saveSettings(s: Settings) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* not remembered */ }
}

// The BREAK/MAB lengths of a DMX512 record for the RDM timing check; only at the DMX rate, where the
// record is RDM traffic at all. A record the check cannot time (idle, too slow) gives none.
const DMX_BAUD = 250000;
function recordBreaks(rec: Frame[] | null, baud: number): DmxBreak[] | undefined {
  if (!rec || baud !== DMX_BAUD) return undefined;
  try { return dmxBreaks(rec) ?? undefined; } catch { return undefined; }
}

function decodeAll(rec: Frame[], s: Settings): { lines: LineResult[]; error: string | null } {
  try {
    return { lines: lineSources(rec, s.mode).map((src) => decodeLine(src, s, s.levels[src.line] ?? null)), error: null };
  } catch (e) {
    return { lines: [], error: e instanceof Error ? e.message : String(e) };
  }
}

// A diagnosis belongs to the record and settings it was scored on; any change makes it stale.
type Diag = { rec: Frame[]; s: Settings; result: Diagnosis | null };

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
  // One protocol stream per decoded line; stable between renders so the panel parses only on a new decode.
  const streams = useMemo(() => result?.lines.map((l) => ({ line: l.line, bytes: l.bytes })) ?? [], [result]);
  const ltc = useHouseLtc(rec, s.houseLtc);
  const breaks = useMemo(() => recordBreaks(rec, s.baud), [rec, s.baud]);
  const [diag, setDiag] = useState<Diag | null>(null);
  // Scored on click only: up to 12 re-decodes of the whole record are too much for every render.
  const diagnose = useCallback(() => {
    if (!rec) { setMsg('Decode a record first: the diagnosis re-reads its volts'); return; }
    try {
      setDiag({ rec, s, result: diagnoseWiring(lineSources(rec, s.mode), s, s.levels) });
    } catch (e) {
      setMsg(e instanceof Error ? e.message : String(e));
    }
  }, [rec, s]);
  const shownDiag = diag && diag.rec === rec && diag.s === s ? diag : null;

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
    const c = s.levels[src.line] ?? autoLevels(src.volts), got = autoBaud(levels(src.volts, c.threshold, c.hysteresis, s.inverted), src.dt);
    if (!got) { setMsg(`Auto baud: too few edges on ${src.line}`); return; }
    set({ baud: got.baud });
    setMsg(`Auto baud on ${src.line}: measured ${Math.round(got.measured)} Bd → ${got.baud} Bd`);
  };
  const lineNames = s.mode === 'duplex' ? ['CH1', 'CH2'] : s.mode === 'pair' ? ['CH1-CH2'] : [s.mode];

  return (
    <section className="rounded-lg border border-border bg-panel">
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm font-semibold">
        <ChevronRight size={14} className={clsx('shrink-0 text-muted transition-transform', open && 'rotate-90')} />
        <Binary size={14} className="text-muted" /> Serial decode (host)
        {!open && <span className="ml-auto truncate font-mono text-[11px] font-normal text-muted">{s.baud} {s.bits}{s.parity}{s.stop} · {LINE_CHOICES.find((m) => m.id === s.line)!.label}</span>}
      </button>
      {open && (
        <div className="space-y-3 border-t border-border px-4 py-3">
          <UartSettings s={s} set={set} onAutoBaud={() => void autoBaudClick()} busy={busy || (!rec && !connected)} />
          <div className="grid gap-3 sm:grid-cols-2">
            {lineNames.map((line) => (
              <LevelRow key={line} line={line} level={s.levels[line] ?? null} used={result?.lines.find((l) => l.line === line)?.level ?? null}
                onChange={(l) => set({ levels: { ...s.levels, [line]: l } })} />
            ))}
          </div>
          <HouseLtcRow ch={s.houseLtc} serialLines={lineNames} onChange={(houseLtc) => set({ houseLtc })} />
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
          {(shownDiag || (result && needsDiagnosis(result.lines))) && (
            <DiagnoseRow diag={shownDiag} onDiagnose={diagnose} onApply={(fix) => set(fix)} />
          )}
          <EdgeLatency rec={rec} decode={(r) => (decodeAll(r, s).lines.flatMap((l) => l.bytes)).sort((a, b) => a.t - b.t)} baud={s.baud} />
          <Sniff decode={(r) => (decodeAll(r, s).lines.flatMap((l) => l.bytes)).sort((a, b) => a.t - b.t)} baud={s.baud} />
          {/* The lines' baud sets the idle gap that splits telegrams. Pasted hex works without a record. */}
          <ProtocolPanel streams={streams} baud={s.baud} ltc={ltc} breaks={breaks} onDiagnose={rec ? diagnose : undefined} />
        </div>
      )}
    </section>
  );
}

// Shown when the decode looks wrong (or Identify asked): one click re-decodes with the usual wiring
// mistakes undone; Apply takes the fix into the settings, and the decode follows them.
function DiagnoseRow({ diag, onDiagnose, onApply }: { diag: Diag | null; onDiagnose: () => void; onApply: (fix: Fix) => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <Btn onClick={onDiagnose} title="Re-decode this record with A/B swapped, other baud rates and framings">Diagnose wiring</Btn>
      {diag?.result && (
        <>
          <span className="text-fg">{diag.result.text}</span>
          <span className="font-mono text-muted">errors {diag.result.framingBefore} → {diag.result.framingAfter}</span>
          <Btn tone="accent" onClick={() => onApply(diag.result!.fix)}>Apply</Btn>
        </>
      )}
      {diag && !diag.result && <span className="text-muted">No wiring change decodes this line cleanly</span>}
    </div>
  );
}

// House LTC from the same record, moved into the serial bytes' time base (inSerialTime).
function useHouseLtc(rec: Frame[] | null, ch: HouseLtcCh) {
  const frame = ch === 'off' ? undefined : rec?.find((f) => f.ch === (ch === 'CH1' ? 0 : 1));
  return useMemo(() => (frame ? inSerialTime(decodeLtc(frame), frame.xorig) : undefined), [frame]);
}

function UartSettings({ s, set, onAutoBaud, busy }: { s: Settings; set: (p: Partial<Settings>) => void; onAutoBaud: () => void; busy: boolean }) {
  const commitBaud = (text: string) => { const b = parseSI(text, 'Bd'); if (b !== null && b > 0) set({ baud: Math.round(b) }); };
  return (
    <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
      <Row label="Line">
        <span className="flex flex-col gap-1">
          <Select label="Line" value={s.line} options={[...LINE_CHOICES]} onChange={(line) => set({ line, mode: lineMode(line) })} />
          {LINE_CHOICES.find((c) => c.id === s.line)?.rs422 && <span className="text-[11px] text-muted">{RS422_HINT}</span>}
        </span>
      </Row>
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

// Which channel carries house LTC for the 9-pin comparison. The scope's inputs share ground, so the
// LTC and one RS-422 leg sit on one probe ground; a channel cannot be both LTC and a serial line.
function HouseLtcRow({ ch, serialLines, onChange }: { ch: HouseLtcCh; serialLines: string[]; onChange: (c: HouseLtcCh) => void }) {
  // A pair line (CH1-CH2) uses both channels.
  const clash = ch !== 'off' && serialLines.some((l) => l.includes(ch));
  return (
    <Row label="House LTC">
      <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
        <Select label="House LTC" value={ch} options={LTC_CHS} onChange={onChange} />
        {ch !== 'off' && <span>One LTC channel and one RS-422 leg share probe ground (inputs are not isolated). Decode the deck's reply line on the other channel.</span>}
        {clash && <span className="text-amber">{ch} is also decoded as a serial line: set Source to the other channel for the 9-pin replies.</span>}
      </span>
    </Row>
  );
}

// Under Auto the fields show what the last decode used; typing into one fixes the line's level.
function LevelRow({ line, level, used, onChange }: { line: string; level: Level | null; used: Level | null; onChange: (l: Level | null) => void }) {
  const shown = level ?? used ?? { threshold: 0, hysteresis: 0 };
  const volts = (text: string, key: keyof Level) => {
    const v = parseSI(text, 'V');
    if (v !== null && (key === 'threshold' || v >= 0)) onChange({ ...shown, [key]: v });
  };
  const field = clsx('w-20 rounded-md border border-border bg-canvas px-2 py-1 font-mono text-xs', level ? 'text-fg' : 'text-muted');
  return (
    <Row label={line}>
      <span className="flex items-center gap-1.5 text-xs text-muted">
        thr <SiField label={`${line} threshold`} value={shown.threshold} fmt={fmtVolt} onCommit={(t) => volts(t, 'threshold')} className={field} />
        hyst <SiField label={`${line} hysteresis`} value={shown.hysteresis} fmt={fmtVolt} onCommit={(t) => volts(t, 'hysteresis')} className={field} />
        <Seg size="xs" value={level ? 'man' : 'auto'} options={[{ id: 'auto', label: 'Auto' }, { id: 'man', label: 'Manual' }]}
          onChange={(v) => onChange(v === 'auto' ? null : shown)} />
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
