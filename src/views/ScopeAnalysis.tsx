import { clsx } from 'clsx';
import { ChevronRight, FlaskConical } from 'lucide-react';
import { useMemo, useState } from 'react';
import { harmonics, minPeriods, type HarmonicNote } from '../analysis/harmonics';
import { decodeLtc, type LtcNote } from '../analysis/ltc';
import { ripple } from '../analysis/ripple';
import { fmtHz, fmtTime, fmtVolt, vdiv } from '../device';
import { FFT_WINDOWS, type FftWindow, type Frame } from '../dsp';
import * as io from '../io';
import { useDev } from '../store';
import { Btn, M, Row, Seg, Select } from '../ui';
import { ScopePhy } from './ScopePhy';

type Tab = 'harm' | 'ripple' | 'ltc' | 'phy';
const TABS: { id: Tab; label: string }[] = [{ id: 'harm', label: 'Harmonics' }, { id: 'ripple', label: 'Ripple' }, { id: 'ltc', label: 'LTC' }, { id: 'phy', label: 'Line check' }];
const WINDOWS: Record<FftWindow, string> = { RECT: 'Rect', HANN: 'Hann', HAMM: 'Hamming', BLACK: 'Blackman' };
// A long record of LTC holds hundreds of frames; the newest are what the list is for.
const MAX_LTC_ROWS = 200;

const HARM_NOTE: Record<HarmonicNote, string> = {
  'few-periods': 'Fewer than 10 periods in the record: neighbouring harmonics share bins. Use a slower timebase.',
  clipped: 'Signal clipped: the clipping itself makes harmonics. Raise volts/div.',
  aliased: 'Harmonics above half the sample rate are left out. Use a faster timebase to see them.',
  'adc-floor': 'ENOB above 7 bits measures the scope, not the signal: an ideal 8-bit ADC reaches 49.9 dB SINAD.',
};
const LTC_NOTE: Record<LtcNote, string> = {
  'no-signal': 'No signal: too few transitions in the record, or a swing of only a few ADC steps (lower volts/div).',
  slow: 'Too few samples per bit cell (need about 10): use a faster timebase.',
  'no-biphase': 'No biphase-mark pattern: is this LTC? Check the channel and its level.',
  'no-sync': 'No sync word found: the record must cover at least one whole frame (40 ms at 25 fps).',
};

const db = (v: number) => `${v.toFixed(1)} dB`;
const pct = (v: number) => `${v < 0.1 ? v.toFixed(4) : v.toFixed(3)} %`;

export function ScopeAnalysis() {
  const [open, setOpen] = useState(false);
  const [rec, setRec] = useState<Frame[] | null>(null);
  const [pick, setPick] = useState<0 | 1>(0);
  const [tab, setTab] = useState<Tab>('harm');
  const [win, setWin] = useState<FftWindow>('BLACK');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const connected = useDev((st) => st.link === 'connected');
  const f = rec?.find((x) => x.ch === pick) ?? rec?.[0] ?? null;

  const fetch = async () => {
    setBusy(true); setMsg('Fetching full record…');
    try {
      const got = await io.fetchRecord();
      setRec(got); setMsg(got.length ? null : 'No channel is on');
      if (got.length && !got.some((x) => x.ch === pick)) setPick(got[0].ch);
    } catch (e) {
      setMsg(`Record fetch failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="rounded-lg border border-border bg-panel">
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-2 px-3 py-2.5 text-left text-sm font-semibold">
        <ChevronRight size={14} className={clsx('shrink-0 text-muted transition-transform', open && 'rotate-90')} />
        <FlaskConical size={14} className="text-muted" /> Analyses (record)
        {!open && <span className="ml-auto truncate font-mono text-[11px] font-normal text-muted">THD · SINAD · ripple · LTC · line check</span>}
      </button>
      {open && (
        <div className="space-y-3 border-t border-border px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <Btn tone="accent" disabled={!connected || busy} onClick={() => void fetch()} title="Fetch the full record of the enabled channels">Analyse record</Btn>
            <Seg size="xs" value={f?.ch ?? pick} onChange={setPick}
              options={([0, 1] as const).map((ch) => ({ id: ch, label: `CH${ch + 1}`, disabled: !!rec && !rec.some((x) => x.ch === ch) }))} />
            <Seg size="xs" value={tab} options={TABS} onChange={setTab} />
            {msg && <span className="text-xs text-muted">{msg}</span>}
            {f && <span className="ml-auto font-mono text-[11px] text-muted">{f.volts.length} samples · {fmtTime(f.volts.length * f.xinc)} · {fmtHz(1 / f.xinc).replace('Hz', 'Sa/s')}</span>}
          </div>
          {rec && f ? <TabBody rec={rec} f={f} tab={tab} win={win} setWin={setWin} />
            : <p className="text-xs text-muted">Runs on the whole record (not just the screen), fetched once; reads pause meanwhile.</p>}
        </div>
      )}
    </section>
  );
}

// The line check takes the whole record (both channels, for the pair), the others one channel.
function TabBody({ rec, f, tab, win, setWin }: { rec: Frame[]; f: Frame; tab: Tab; win: FftWindow; setWin: (w: FftWindow) => void }) {
  const ch = useDev((st) => st.scope.ch[f.ch]);
  if (tab === 'phy') return <ScopePhy rec={rec} />;
  if (tab === 'harm') return <HarmonicsTab f={f} win={win} setWin={setWin} />;
  return tab === 'ripple' ? <RippleTab f={f} vdiv={vdiv(ch)} ac={ch.coup === 'AC'} /> : <LtcTab f={f} />;
}

function Notes({ items }: { items: string[] }) {
  return items.length ? <ul className="space-y-0.5 text-xs text-amber">{items.map((t) => <li key={t}>{t}</li>)}</ul> : null;
}

function HarmonicsTab({ f, win, setWin }: { f: Frame; win: FftWindow; setWin: (w: FftWindow) => void }) {
  const h = useMemo(() => harmonics(f, win), [f, win]);
  return (
    <div className="space-y-3">
      <Row label="Window"><Select label="Window" value={win} options={FFT_WINDOWS.map((id) => ({ id, label: WINDOWS[id] }))} onChange={setWin} /></Row>
      {!h && <p className="text-xs text-amber">No fundamental: needs a sine with at least {minPeriods(win)} periods in the record.</p>}
      {h && (
        <div className="grid gap-4 md:grid-cols-[auto_1fr]">
          <div className="grid grid-cols-[auto_auto] content-start gap-x-4 gap-y-1 font-mono text-xs">
            <M l="Fundamental" v={fmtHz(h.f0)} />
            <M l="Level" v={`${fmtVolt(h.a1)} pk`} />
            <M l="THD" v={Number.isFinite(h.thdPct) ? `${pct(h.thdPct)} (${db(h.thdDb)})` : '—'} hint="Harmonics 2…n over the fundamental" />
            <M l="THD+N" v={pct(h.thdnPct)} hint="Everything but DC and the fundamental, over the fundamental" />
            <M l="SINAD" v={db(h.sinadDb)} />
            <M l="ENOB" v={`${h.enob.toFixed(2)} bit`} hint="(SINAD − 1.76) / 6.02" />
            <M l="SFDR" v={`${db(h.sfdrDb)} @ ${fmtHz(h.spurHz)}`} hint="Fundamental over the largest other peak" />
          </div>
          <table className="w-full max-w-md font-mono text-xs tabular-nums">
            <thead className="text-muted"><tr><th className="text-left font-normal">k</th><th className="text-right font-normal">Frequency</th><th className="text-right font-normal">Level</th><th className="text-right font-normal">dBc</th></tr></thead>
            <tbody>
              {h.rows.map((r) => (
                <tr key={r.k} className={r.k === 1 ? 'text-fg' : 'text-muted'}>
                  <td>{r.k}</td><td className="text-right">{fmtHz(r.hz)}</td><td className="text-right">{fmtVolt(r.amp)}</td><td className="text-right">{r.k === 1 ? '' : r.dBc.toFixed(1)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Notes items={h?.notes.map((n) => HARM_NOTE[n]) ?? []} />
    </div>
  );
}

function RippleTab({ f, vdiv: vd, ac }: { f: Frame; vdiv: number; ac: boolean }) {
  const r = useMemo(() => ripple(f, vd, ac), [f, vd, ac]);
  return (
    <div className="space-y-2">
      <div className="grid w-fit grid-cols-[auto_auto] gap-x-4 gap-y-1 font-mono text-xs">
        <M l="Mean (DC)" v={ac ? '— (AC coupled)' : fmtVolt(r.mean)} />
        <M l="Ripple pp" v={fmtVolt(r.pp)} />
        <M l="Ripple rms" v={fmtVolt(r.rms)} hint="AC part, mean removed" />
        <M l="rms of mean" v={r.rmsPct === null ? '—' : pct(r.rmsPct)} />
        <M l="Dominant" v={r.dominantHz === null ? '—' : fmtHz(r.dominantHz)} hint="Strongest spectral peak; needs at least 2 periods in the record" />
      </div>
      <Notes items={r.acHint ? ['Ripple under 2 % of the screen height: set the channel to AC coupling and a lower volts/div to resolve it (the mean then reads 0).'] : []} />
    </div>
  );
}

function LtcTab({ f }: { f: Frame }) {
  const l = useMemo(() => decodeLtc(f), [f]);
  const rows = l.frames.slice(-MAX_LTC_ROWS).reverse();
  const breaks = l.frames.filter((x) => !x.cont).length, bad = l.frames.filter((x) => !x.ok).length;
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted">Needs a record of several frames (1 frame = 40 ms at 25 fps: use 20 ms/div or slower) and about 10 samples per bit cell (2.4 kbit/s: at least 50 kSa/s).</p>
      <div className="flex flex-wrap gap-x-4 font-mono text-[11px] text-muted">
        <span>{l.frames.length} frames</span>
        <span>fps {l.fpsLabel ?? '—'}</span>
        {l.bitRate !== null && <span>{l.bitRate.toFixed(1)} bit/s</span>}
        {l.samplesPerCell !== null && <span>{l.samplesPerCell.toFixed(1)} samples/cell</span>}
        {l.direction && <span className={clsx(l.direction === 'reverse' && 'text-amber')}>{l.direction}</span>}
        <span className={clsx(breaks && 'text-danger')}>continuity errors {breaks}</span>
        <span className={clsx(bad && 'text-danger')}>bad frames {bad}</span>
      </div>
      <Notes items={l.note ? [LTC_NOTE[l.note]] : []} />
      {rows.length > 0 && (
        <div className="max-h-72 overflow-auto rounded-md border border-border bg-canvas px-2 py-1 font-mono text-xs">
          {rows.map((x) => (
            <div key={x.t} className="flex gap-3 tabular-nums">
              <span className="w-24 shrink-0 text-right text-muted">{fmtTime(x.t)}</span>
              <span className={clsx('w-24', x.ok ? 'text-fg' : 'text-danger')}>{x.tc}</span>
              <span className="text-muted">UB {x.userBits}</span>
              {x.color && <span className="text-muted">CF</span>}
              {!x.cont && <span className="text-danger">break</span>}
              {!x.ok && <span className="text-danger">invalid</span>}
            </div>
          ))}
          {l.frames.length > MAX_LTC_ROWS && <div className="py-1 text-muted">newest {MAX_LTC_ROWS} of {l.frames.length} shown</div>}
        </div>
      )}
    </div>
  );
}
