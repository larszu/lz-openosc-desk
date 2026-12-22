import { clsx } from 'clsx';
import { Download, Pause, Play, Trash2, TriangleAlert } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { dmmBase, dmmLabel, dmmScale, funcInfo, hazard, HOLD_MODES, scaleFor, type DmmFunc } from '../device';
import { cmdOff, deviceOf, dmmFormat, dmmNativeTc, funcGroups, useDevice } from './screens';
import { DB_TYPES, dbLevel, fmtCharge, fmtDuration, type DmmFormat } from '../format';
import { junctionWindow, TC_TYPES, type TcType } from '../thermocouple';
import { stdDev } from '../stats';
import * as io from '../io';
import { acVolts, atLimit, dmmRec, liveReading, liveTrig, logMatches, setDmmFunc, setThermocouple, setTrig, setTrigSound, shownFunc, startDmmLog, stopDmmLog } from '../dmmlog';
import { REC_MAX } from '../recording';
import { set, useDev, type Cond, type DmmFont, type SaveOff, type State } from '../store';
import { unlockTone } from '../tone';
import { N_, t } from '../i18n';
import { CLOCK, shownArmed, Trend, unreadable, YInput, type Scale } from './DmmTrend';
import { LoopPanel, tagTone, useLoopReadout, type LoopReadout } from './DmmLoop';
import { mappedText, percentShown, percentText, type LoopTag } from '../loop';
import { addPart, dBm, dBu, dBV, emptyBins, inLimits, parseSi, tolLimits, type Bins, type Series } from '../dmmcheck';
import { Btn, Panel, Refusal, Row, Seg, Select, SIDE, SPLIT, Stat, Toggle, useNow } from '../ui';

// In the meter's key order: F1 V, F2 Ω → •)) → →| → ⊣⊢, F3 A, F4 mV → Type K (mA with the probe in
// the mA jack: mA DC → mA AC → 4-20 mA loop from 0.23.30). A group is one button: clicking it again steps on.
const GROUPS: DmmFunc[][] = [['VDC', 'VAC'], ['RES'], ['CONT'], ['DIOD'], ['CAP'], ['ADC', 'AAC'], ['MVDC', 'MVAC'], ['TEMP'], ['MADC', 'MAAC', 'LOOP']];
const after = (g: DmmFunc[], id: DmmFunc) => g[(g.indexOf(id) + 1) % g.length];

const siLabel = (v: number, base: string) => {
  const s = scaleFor(v, base);
  return `${+(v / s.div).toPrecision(4)} ${s.unit}`;
};

export function Dmm() {
  const func = useDev((s) => (shownFunc(s).tc ? 'TEMP' : s.dmm.func)); // what the readout is in
  const rangeMax = useDev((s) => s.ranges[s.dmm.range]);
  const fahrenheit = useDev((s) => s.fahrenheit);
  const sc = dmmScale(func, rangeMax, fahrenheit);
  const recordedSc = useRecordedScale(sc);
  return (
    <div className={`${SPLIT} @[77rem]/main:grid-cols-[1fr_320px]`}>
      {/* Two columns: at least one screen high (100cqh: main inside its padding), the trend growing into what the other panels leave. A fixed height would end the grid there and cut the sticky sidebar when the page scrolls. */}
      <div className="min-w-0 space-y-4 @4xl/main:flex @4xl/main:min-h-[100cqh] @4xl/main:flex-col">
        <Readout sc={sc} />

        <SavedNotice />

        <Trend sc={recordedSc} />

        <Statistics sc={recordedSc} />
      </div>

      <aside className={`space-y-4 ${SIDE}`}>
        <FunctionPanel />

        <RangePanel />

        <HoldPanel />

        <ThermocouplePanel />

        <CheckLive />
        <LoopPanel />

        <LogPanel sc={sc} />
      </aside>
    </div>
  );
}

// The live reading as the meter's screen shows it, its state badges and range, secondary and resolution.
// Sans: lighter, like the meter's own screen. Neither ships a font file to the module (system fonts there).
export const READOUT_FONT: Record<DmmFont, string> = { MONO: 'font-mono font-bold', SANS: 'font-sans font-medium' };
const UNIT_FONT: Record<DmmFont, string> = { MONO: 'font-mono font-semibold', SANS: 'font-sans font-medium' };

function Readout({ sc }: { sc: Scale }) {
  const dmm = useDev((s) => s.dmm);
  const ranges = useDev((s) => s.ranges);
  const reading = useDev(liveReading);
  const n = useDev((s) => s.dstats.n);
  const tc = useDev((s) => shownFunc(s).tc);
  const func = tc ? 'TEMP' : dmm.func;
  const format = useDev((s) => dmmFormat(deviceOf(s), func));
  const digits = readoutText(reading, sc, format);
  const loop = useLoopReadout(reading, digits, dmmLabel(func, tc));
  const shown = loop.shown;
  const live = reading !== null && !reading.blank && !reading.over;
  const acv = useDev(acVolts);
  const font = useDev((s) => s.dmmFont);
  return (
    <Panel title={loop.title} right={<ReadoutBadges live={live} tag={loop.tag} />}>
      <div className="@container flex items-end justify-center gap-4 py-6">
        <span
          className={clsx(
            READOUT_FONT[font],
            'text-[length:clamp(3rem,14cqw,7rem)] leading-none tabular-nums',
            reading?.over ? 'text-danger' : dmm.hold ? 'text-amber' : live ? 'text-accent' : 'text-muted',
          )}
          style={live ? { textShadow: `0 0 28px color-mix(in srgb, var(--color-${dmm.hold ? 'amber' : 'accent'}) var(--glow-text), transparent)` } : undefined}
        >
          {shown.text}
        </span>
        <span className={clsx('mb-2 text-3xl text-muted', UNIT_FONT[font])}>{shown.unit}</span>
      </div>
      <Warnings />
      <div className="flex flex-wrap justify-around gap-x-4 gap-y-1 border-t border-border pt-3 text-xs">
        <Meta label={t('Range')} value={rangeText(dmm, ranges)} />
        <Meta label={t('Secondary')} value={secondaryText(reading?.sec ?? null, dmm.func, tc)} />
        {acv && <DbLevel />}
        <LoopMetas loop={loop} digits={digits} />
        <Meta label={t('Resolution')} value={`${(10 ** -sc.dp).toFixed(sc.dp)} ${sc.unit}`} />
        <Meta label={t('Samples')} value={n.toLocaleString('en')} />
      </div>
    </Panel>
  );
}

// The reading as a dB level (computed here, the meter sends none), blank under the meter's REL as on its screen.
const dbReading = (s: State) => (s.dmm.rel ? null : (liveReading(s)?.v ?? null));

function DbLevel() {
  const type = useDev((s) => s.dmmDb);
  const level = useDev((s) => dbLevel(dbReading(s), s.dmmDb, s.dmmDbRef));
  return <Meta label={DB_TYPES.find((d) => d.id === type)!.label} value={level === null ? '—' : (Math.round(level * 100) / 100 || 0).toFixed(2)} />;
}

// The dB type, and dB rel's reference: the panel's own, apart from the meter's REL.
function DbSettings() {
  const type = useDev((s) => s.dmmDb);
  const ref = useDev((s) => s.dmmDbRef);
  const v = useDev(dbReading);
  return (
    <div className="mt-3 space-y-2">
      <Row label={t('dB level')}>
        <Select label={t('dB level')} value={type} options={DB_TYPES.map(({ id, label }) => ({ id, label }))} onChange={(dmmDb) => set({ dmmDb })} />
      </Row>
      {type === 'dBrel' && (
        <Row label={t('Reference')}>
          <span className="flex items-center gap-2">
            <span className="font-mono">{ref === null ? '—' : siLabel(ref, 'V')}</span>
            <Btn className="px-2 py-0.5" disabled={dbLevel(v, 'dBV', null) === null} title={ref === null ? t('Set the live reading as 0 dB') : undefined} onClick={() => set({ dmmDbRef: v })}>
              {t('Set ref')}
            </Btn>
          </span>
        </Row>
      )}
    </div>
  );
}

// The loop's mapped value and percentage beside the current, or the current beside a scaled main reading.
function LoopMetas({ loop, digits }: { loop: LoopReadout; digits: { text: string; unit: string } }) {
  if (!loop.loop) return null;
  const { set: ls, units, value } = loop.loop;
  return (
    <>
      {loop.scaled ? <Meta label={t('Current')} value={`${digits.text} ${digits.unit}`} /> : <Meta label={t('Loop')} value={mappedText(value.mapped, ls, units)} />}
      {percentShown(ls) && <Meta label={t('Span')} value={percentText(value.percent)} />}
    </>
  );
}

function ReadoutBadges({ live, tag }: { live: boolean; tag: LoopTag | null }) {
  const dmm = useDev((s) => s.dmm);
  const ranged = useDev((s) => s.ranges.length > 0);
  return (
    <div className="flex gap-1.5 text-xs font-semibold">
      {tag && <Badge tone={tagTone(tag)}>{tag}</Badge>}
      {dmm.auto && ranged && <Badge tone="muted">{t('AUTO')}</Badge>}
      {dmm.rel && <Badge tone="accent">REL Δ</Badge>}
      {dmm.hold && <Badge tone="amber">{t('HOLD')}</Badge>}
      <LogBadge />
      {!dmm.hold && live && <Badge tone="success">{t('LIVE')}</Badge>}
    </div>
  );
}

// In the meter's function's unit: its ranges are.
function rangeText(dmm: State['dmm'], ranges: number[]): string {
  if (!ranges.length) return '—';
  const r = ranges[dmm.range];
  const text = r !== undefined ? siLabel(r, funcInfo(dmm.func).base) : '?';
  return dmm.auto ? t('Auto · {range}', { range: text }) : text;
}

// AC: the frequency; an app thermocouple type: the DC mV it was converted from.
function secondaryText(sec: number | null, func: DmmFunc, tc: TcType | null): string {
  if (sec === null) return '—';
  if (func.endsWith('AC')) return siLabel(sec, 'Hz');
  return tc ? `${(sec * 1000).toFixed(3)} mV` : String(sec);
}

const subLabel = (id: DmmFunc, zeroBased: boolean) => {
  if (id === 'LOOP') return zeroBased ? '0-20' : '4-20';
  return id.endsWith('AC') ? 'AC' : 'DC';
};

const HOLD_LABEL = { MAN: N_('Manual'), DEL: N_('Delay'), STAB: N_('Stable'), AUTO: 'Auto' };

function HoldPanel() {
  const dmm = useDev((s) => s.dmm);
  const patch = useDev((s) => s.patch);
  const dev = useDevice(), holdOff = cmdOff(dev, 'SYST:DMM:HOLD'), relOff = cmdOff(dev, 'SYST:DMM:REL');
  return (
    <Panel title={t('Hold & Relative')}>
      <div className="space-y-3">
        {!cmdOff(dev, 'SYST:DMM:HOLD:MODE') && <Seg size="xs" className="w-full" value={dmm.holdMode} options={HOLD_MODES.map((h) => ({ id: h, label: t(HOLD_LABEL[h]) }))} onChange={(holdMode) => patch('dmm', { holdMode })} />}
        <div className="grid grid-cols-2 gap-2">
          <Btn tone="amber" active={dmm.hold} disabled={!!holdOff} title={holdOff} onClick={() => patch('dmm', { hold: !dmm.hold })}>{t('HOLD')}</Btn>
          <Btn tone="neutral" active={dmm.rel} disabled={!!relOff} title={relOff} onClick={() => patch('dmm', { rel: !dmm.rel })}>REL Δ</Btn>
        </div>
        {dmm.holdMode !== 'MAN' && <p className="text-[11px] text-muted">{dmm.holdMode === 'STAB' ? t('Device arms and captures by itself (when the reading settles).') : dmm.holdMode === 'DEL' ? t('Device arms and captures by itself (after a delay).') : t('Device arms and captures by itself (on each new stable value).')}</p>}
      </div>
    </Panel>
  );
}

// K is the meter's own conversion (its manual junction is a meter setting). The other types: on the 0.22
// level the meter's too, with its junction; below it DC mV converted here with a junction that stays in the panel.
function ThermocouplePanel() {
  const shown = useDev((s) => shownFunc(s).func === 'TEMP' || s.junctionNeeded);
  const tc = useDev((s) => shownFunc(s).tc);
  const native = useDev((s) => dmmNativeTc(deviceOf(s)));
  const noTemp = useDev((s) => native && shownFunc(s).func === 'TEMP' && !!liveReading(s)?.blank);
  const cj = useDev((s) => s.dmm.cj);
  const tcCj = useDev((s) => s.tcCj);
  const patch = useDev((s) => s.patch);
  const setView = useDev((s) => s.set);
  if (!shown) return null;
  return (
    <Panel title={t('Thermocouple')}>
      <div className="space-y-2">
        <Seg size="xs" className="w-full" value={tc ?? 'K'} options={TC_TYPES.map((id) => ({ id, label: id }))} onChange={setThermocouple} />
        {tc && !native ? (
          <>
            <JunctionField label={t('Junction °C')} value={tcCj} onCommit={(v) => setView({ tcCj: v })} />
            <p className="text-[11px] text-muted">{t('The meter measures DC mV; the panel converts it (NIST ITS-90) with this junction temperature, which stays in the panel.')}</p>
          </>
        ) : (
          <>
            <JunctionField label={t('Manual junction °C')} value={cj} onCommit={(v) => patch('dmm', { cj: v })} />
            <p className="text-[11px] text-muted">{t('Entering a value switches the meter to this manual junction. Back to the built-in sensor: MENU → Measurement → Junction source on the meter.')}</p>
          </>
        )}
        {noTemp && <p role="alert" className="text-[11px] text-amber">{noTempHint(tc ?? 'K')}</p>}
      </div>
    </Panel>
  );
}

// The meter gives no temperature: the panel can't tell which junction it uses (manual or its own sensor;
// no SCPI for the source), so it names the window, not a value.
function noTempHint(type: 'K' | TcType): string {
  const w = junctionWindow(type);
  if (!w) return t('No temperature: the meter needs a cold junction, a manual one or its own sensor.');
  return t("No temperature: for type {type} the meter's cold junction, manual or its own sensor, must be from {from} to {to} °C.", { type, from: w[0], to: w[1] });
}

// The firmware's junction range and step, −50.0 … 100.0 °C in 0.1 °C (TemperatureSettings, else -222);
// the app's junction keeps the same. Empty input keeps the value; junk or a value out of range keeps it
// and says so. The field then shows what is used.
function JunctionField({ label, value, onCommit }: { label: string; value: number | null; onCommit: (v: number) => void }) {
  const [note, setNote] = useState<string | null>(null);
  return (
    <div className="space-y-1">
      <label className="flex items-center justify-between text-xs">
        <span className="text-muted">{label}</span>
        <input
          key={value ?? 'unset'}
          type="number"
          step="0.1"
          min={-50}
          max={100}
          placeholder="—"
          defaultValue={value ?? ''}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          onBlur={(e) => {
            const v = e.target.value.trim() === '' ? NaN : +e.target.value;
            const inRange = v >= -50 && v <= 100; // false for NaN
            const next = inRange ? Math.round(v * 10) / 10 : value;
            setNote(e.target.validity.badInput ? t('Not a number: the junction is unchanged.')
              : Number.isFinite(v) && !inRange ? t('{v} °C is outside the junction range −50 … 100 °C: unchanged.', { v }) : null);
            if (next !== null && next !== value) onCommit(next);
            e.target.value = next === null ? '' : String(next);
          }}
          className="w-20 rounded border border-border bg-canvas px-2 py-1 text-right font-mono"
        />
      </label>
      <Refusal text={note} className="text-[11px]" />
    </div>
  );
}

const CURRENT: DmmFunc[] = ['ADC', 'AAC', 'MADC', 'MAAC', 'LOOP'];
const PROBE_WARN_MS = 2000;

// Hazardous voltage while it lasts; the probe reminder for 2 s after leaving A / mA (panel or meter keys).
export function Warnings() {
  const func = useDev((s) => s.dmm.func);
  const showing = useRef(false); // the meter's 95 % hold needs the last outcome
  const danger = useDev((s) => {
    const r = liveReading(s);
    return r && hazard(s.dmm.func, r.v, r.over, s.dmm.range === s.ranges.length - 1, s.voltWarn, showing.current);
  });
  showing.current = !!danger;
  const probes = useProbeWarning(func);
  if (!danger && !probes) return null;
  const banner = 'mb-3 flex items-center justify-center gap-2 rounded-md border px-3 py-1.5 text-sm font-semibold';
  return (
    <>
      {danger && <p role="alert" className={clsx(banner, 'border-danger/50 text-danger')}><TriangleAlert size={16} /> {danger}</p>}
      {probes && <p role="status" className={clsx(banner, 'border-amber/50 text-amber')}><TriangleAlert size={16} /> {t('Check the probes: move the red lead out of the A / mA jack.')}</p>}
    </>
  );
}

// The timer lives in a ref: a second change within the 2 s (A → V → Ω) must not cancel the hide.
function useProbeWarning(func: DmmFunc) {
  const prev = useRef(func);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const left = CURRENT.includes(prev.current) && !CURRENT.includes(func);
    prev.current = func;
    if (!left) return;
    setOn(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOn(false), PROBE_WARN_MS);
  }, [func]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return on;
}

function readoutText(reading: State['reading'], sc: Scale, format: DmmFormat): { text: string; unit: string } {
  if (reading === null) return { text: '- - - -', unit: sc.unit };
  if (reading.over) return { text: 'OL', unit: sc.unit };
  if (reading.blank || reading.v === null) return { text: '----', unit: sc.unit };
  return format(reading.v, sc);
}

// Chart and statistics are in the recording's unit and decimals, whatever the meter measures now.
function useRecordedScale(live: Scale): Scale {
  const recorded = useDev((s) => s.recorded);
  return recorded ? dmmScale(recorded.func, recorded.rangeMax, recorded.fahrenheit) : live;
}

// The meter counts charge on DC current only (A and mA inputs, the 4-20 mA loop too).
const CHARGED: DmmFunc[] = ['ADC', 'MADC', 'LOOP'];

function Statistics({ sc }: { sc: Scale }) {
  const dstats = useDev((s) => s.dstats);
  const charged = useDev((s) => s.recorded !== null && CHARGED.includes(s.recorded.func));
  const format = useDev((s) => dmmFormat(deviceOf(s), s.recorded?.func));
  const n = dstats.n;
  // Average and σ resolve below one display count, so they get two extra decimals.
  const fmt = (x: number, extra = 0) => (n ? Object.values(format(x, sc, extra)).join(' ') : '—');
  return (
    <Panel title={t('Statistics')}>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 2xl:grid-cols-6">
        <Stat label={t('Average')} value={fmt(dstats.mean, 2)} />
        <Stat label={t('Minimum')} value={fmt(dstats.min)} tone="text-success" />
        <Stat label={t('Maximum')} value={fmt(dstats.max)} tone="text-danger" />
        <Stat label={t('Peak to peak')} value={fmt(dstats.max - dstats.min)} />
        <Stat label={t('Std dev σ')} value={fmt(stdDev(dstats), 2)} />
        <Stat label={t('Samples')} value={n ? n.toLocaleString('en') : '—'} />
        {/* `dstats` moves with every recorded reading, so this re-renders with the recording. */}
        {charged && <Stat label={t('Charge')} value={fmtCharge(dmmRec.coulombs / 3600)} />}
      </div>
    </Panel>
  );
}

function FunctionPanel() {
  const func = useDev((s) => shownFunc(s).func); // °C lights up for an app thermocouple type too
  const junctionNeeded = useDev((s) => s.junctionNeeded);
  const acv = useDev(acVolts);
  const dev = useDevice(), groups = useMemo(() => funcGroups(dev, GROUPS), [dev]);
  const zeroBased = useDev((s) => !!s.loopSet?.zeroBased);
  return (
    <Panel title={t('Function')}>
      <div className="grid grid-cols-3 gap-1.5">
        {groups.map((g) => {
          const active = g.includes(func);
          const cur = funcInfo(active ? func : g[0]);
          const next = active ? after(g, func) : g[0];
          return (
            <button
              key={g[0]}
              title={g.length > 1 ? t('{label} · click again for {next}', { label: cur.label, next: funcInfo(after(g, cur.id)).label }) : cur.label}
              onClick={() => setDmmFunc(next)}
              className={clsx(
                'flex min-h-14 flex-col items-center justify-center gap-0.5 rounded-md border font-mono text-sm font-semibold transition-colors',
                active ? 'border-accent bg-accent/15 text-fg' : 'border-border bg-canvas text-muted hover:text-fg',
              )}
            >
              {g.length > 1 ? funcInfo(g[0]).short.replace(/[⎓~]/, '') : cur.short}
              {g.length > 1 && (
                <span className="flex gap-1.5 text-xs">
                  {g.map((id) => <span key={id} className={id === func ? 'font-bold text-accent' : 'font-normal text-muted'}>{subLabel(id, zeroBased)}</span>)}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {acv && <DbSettings />}
      {junctionNeeded && (
        <p className="mt-2 text-[11px] text-amber">{t('Type K needs a cold junction: enter a manual junction below, or pick MCU in MENU → Measurement → Junction source on the meter. Then press °C again.')}</p>
      )}
    </Panel>
  );
}

function RangePanel() {
  const dmm = useDev((s) => s.dmm);
  const ranges = useDev((s) => s.ranges);
  const patch = useDev((s) => s.patch);
  const base = funcInfo(dmm.func).base;
  if (!ranges.length) return null; // RANG:LIST? is empty for continuity, diode and Type K: nothing to choose
  return (
    <Panel title={t('Range')} right={<Toggle label={t('Auto range')} on={dmm.auto} onChange={(auto) => patch('dmm', { auto })} />}>
      <div className="flex flex-wrap gap-1">
        {ranges.map((r, i) => (
          <button
            key={i}
            disabled={dmm.auto}
            onClick={() => patch('dmm', { range: i })}
            className={clsx(
              'rounded border px-2 py-1 font-mono text-[11px] disabled:opacity-40',
              i === dmm.range ? 'border-accent bg-accent/15 text-fg' : 'border-border text-muted hover:text-fg',
            )}
          >
            {siLabel(r, base)}
          </button>
        ))}
      </div>
    </Panel>
  );
}

function LogBadge() {
  const logging = useDev((s) => s.logging);
  const armed = useDev(shownArmed);
  if (logging) return <Badge tone="danger" pulse>{t('REC')}</Badge>;
  return armed ? <Badge tone="amber">{t('ARM')}</Badge> : null;
}

function LogPanel({ sc }: { sc: Scale }) {
  const logged = useDev((s) => s.dstats.n);
  const logging = useDev((s) => s.logging);
  const link = useDev((s) => s.link);
  const recorded = useDev((s) => s.recorded);
  const func = useDev((s) => shownFunc(s).func);
  const tc = useDev((s) => shownFunc(s).tc);
  const fahrenheit = useDev((s) => s.fahrenheit);
  const full = useDev(atLimit);
  const offered = useDev((s) => s.savedOffer !== null);
  const lostSound = useDev((s) => s.lostSound);
  // Data of another function or unit stays until cleared: nothing can be added to it.
  const other = !logging && logged > 0 && !logMatches(recorded, func, fahrenheit, tc) ? recorded : null;
  const blocked = offered
    ? t('Restore or discard the saved recording first.')
    : full
    ? t('The limit of {n} readings is reached. Export the CSV, then press "Clear data" to start a new recording.', { n: REC_MAX.toLocaleString('en') })
    : other && t('The data is from {name}. Switch back to it, or press "Clear data" to record something else.', { name: funcName(other.func, other.fahrenheit, other.tc) });
  return (
    <Panel title={t('Logging')}>
      <div className="space-y-2">
        <Row label={t('Logged rows')}><span className="font-mono">{logged.toLocaleString('en')}</span></Row>
        <SessionRows />
        <SaveStatus />
        <TriggerRows sc={sc} />
        <Toggle label={t('Sound when readings stop')} on={lostSound} onChange={(on) => { if (on) unlockTone(); io.setLostSound(on); }} />
        <StartButton blocked={blocked || null} />
        <div className="grid grid-cols-2 gap-2">
          <Btn disabled={!logged} onClick={io.exportDmmLog}><Download size={13} /> CSV</Btn>
          {/* Also resets the meter's own statistics, so it works with nothing recorded. */}
          <Btn tone="danger" disabled={link !== 'connected' && !logged} onClick={() => void io.clearDmmData()}><Trash2 size={13} /> {t('Clear data')}</Btn>
        </div>
      </div>
    </Panel>
  );
}

// The session (Start/Arm to Stop/Disarm): Elapsed, and with a start condition its laps. `recRev` moves with
// each reading and at a session's end; `now` ticks the running clocks.
function SessionRows() {
  useDev((s) => s.recRev);
  const logging = useDev((s) => s.logging);
  const arms = useDev((s) => liveTrig(s).start !== null);
  const armed = useDev((s) => s.armed);
  const now = useNow(logging || armed), elapsed = dmmRec.elapsed(now);
  const laps = dmmRec.sessionLaps();
  return (
    <>
      <Row label={t('Elapsed')}><span className="font-mono">{elapsed === null ? '—' : fmtDuration(elapsed)}</span></Row>
      {(arms || laps > 1) && (
        <Row label={t('Laps')}>
          <span className="font-mono" title={t('Lap times resolve to one reading (about 0.3 s).')}>
            {laps ? t('{n} · longest {time}', { n: laps, time: fmtDuration(dmmRec.longestLap(logging ? now : null), true) }) : '0'}
          </span>
        </Row>
      )}
    </>
  );
}

// Start / Continue logging or Arm while idle (refused with the reason when `blocked`), Disarm / Stop logging after.
function StartButton({ blocked }: { blocked: string | null }) {
  const logging = useDev((s) => s.logging);
  const armed = useDev(shownArmed);
  const arms = useDev((s) => liveTrig(s).start !== null);
  const data = useDev((s) => s.dstats.n > 0);
  if (logging || armed) {
    return <Btn tone={logging ? 'danger' : 'amber'} className="w-full" onClick={stopDmmLog}><Pause size={13} /> {logging ? t('Stop logging') : t('Disarm')}</Btn>;
  }
  const label = arms ? t('Arm') : data ? t('Continue logging') : t('Start logging');
  return (
    <>
      <Btn tone="success" className="w-full" disabled={!!blocked} title={data ? t('Adds a new session to this recording; "Clear data" starts over.') : undefined} onClick={startDmmLog}><Play size={13} /> {label}</Btn>
      {blocked && <p className="text-[11px] text-amber">{blocked}</p>}
    </>
  );
}

// Start and stop conditions in the live function's unit. The start is locked once armed or logging.
function TriggerRows({ sc }: { sc: Scale }) {
  const trig = useDev(liveTrig);
  const locked = useDev((s) => s.armed || s.logging);
  const sound = useDev((s) => s.trigSound);
  return (
    <div className="space-y-2 border-t border-border pt-2">
      <CondRow label={t('Start when')} c={trig.start} sc={sc} disabled={locked} onChange={(start) => setTrig({ start })} />
      <CondRow label={t('Stop when')} c={trig.stop} sc={sc} onChange={(stop) => setTrig({ stop })} />
      {trig.start && <Toggle label={t('Repeat (arm again after each stop)')} on={trig.repeat} onChange={(repeat) => setTrig({ repeat })} />}
      {(trig.start || trig.stop) && <Toggle label={t('Sound on trigger start / stop')} on={sound} onChange={(trigSound) => { if (trigSound) unlockTone(); setTrigSound(trigSound); }} />}
    </div>
  );
}

const DIRS = [{ id: 'above' as const, label: 'above' }, { id: 'below' as const, label: 'below' }];

function CondRow({ label, c, sc, disabled, onChange }: { label: string; c: Cond | null; sc: Scale; disabled?: boolean; onChange: (c: Cond | null) => void }) {
  // Starts at the reading now: the value the user is most likely to want near.
  const turnOn = () => onChange({ above: true, v: useDev.getState().reading?.v ?? 0 });
  return (
    <div className="space-y-1.5">
      <Toggle label={label} on={c !== null} disabled={disabled} onChange={(on) => (on ? turnOn() : onChange(null))} />
      {c && (
        <div className="flex items-center justify-between gap-2">
          <Seg size="xs" value={c.above ? 'above' : 'below'} options={DIRS.map((d) => ({ ...d, label: t(d.label), disabled }))} onChange={(d) => onChange({ ...c, above: d === 'above' })} />
          <YInput label="" v={c.v} sc={sc} disabled={disabled} onCommit={(v) => {
            const why = unreadable(v, shownFunc(useDev.getState()));
            if (!why) onChange({ ...c, v });
            return why;
          }} />
        </div>
      )}
    </div>
  );
}

const NOT_SAVED: Record<SaveOff, string> = { unavailable: N_('storage unavailable'), full: N_('storage full'), 'other-tab': N_('another tab holds the saved recording'), failed: N_('storage error') };

// Whether the recording would survive a reload.
function SaveStatus() {
  const st = useDev((s) => s.saveState);
  if (st.kind !== 'off') return <Row label={t('Saved')}><span className="font-mono">{st.kind === 'saved' ? CLOCK(new Date(st.at)) : '—'}</span></Row>;
  return <p className="text-[11px] text-amber">{t('Not saved: {reason}. A reload loses this recording.', { reason: t(NOT_SAVED[st.why]) })}</p>;
}

// A recording found in storage when the page opened: nothing comes back without a choice.
function SavedNotice() {
  const offer = useDev((s) => s.savedOffer);
  const [busy, setBusy] = useState(false);
  if (!offer) return null;
  const run = (action: () => Promise<void>) => () => { setBusy(true); void action().finally(() => setBusy(false)); };
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md border border-accent/50 bg-panel px-4 py-3 text-sm">
      <p className="min-w-0 flex-1">
        {offer.known
          ? t('Saved recording: {name}, {n} readings, last at {time}.', { name: funcName(offer.func, offer.fahrenheit, offer.tc), n: offer.valid.toLocaleString('en'), time: new Date(offer.last * 1000).toLocaleString() })
          : t('A recording saved by another version of the app cannot be restored.')}
      </p>
      <div className="flex gap-2">
        {offer.known && <Btn tone="success" disabled={busy} onClick={run(io.restoreSaved)}>{busy ? t('Restoring…') : t('Restore')}</Btn>}
        <Btn tone="danger" disabled={busy} onClick={run(io.discardSaved)}>{t('Discard')}</Btn>
      </div>
    </div>
  );
}

// A function as the message names it; temperature with its unit, which also has to match.
const funcName = (func: DmmFunc, fahrenheit: boolean, tc?: TcType) =>
  func === 'TEMP' ? t('{name} in {unit}', { name: dmmLabel(func, tc), unit: dmmBase(func, fahrenheit) }) : dmmLabel(func, tc);

function Badge({ tone, pulse, children }: { tone: 'muted' | 'accent' | 'amber' | 'danger' | 'success'; pulse?: boolean; children: React.ReactNode }) {
  const c = { muted: 'border-border text-muted', accent: 'border-accent/50 text-accent', amber: 'border-amber/50 text-amber', danger: 'border-danger/50 text-danger', success: 'border-success/40 text-success' }[tone];
  return (
    <span className={clsx('flex items-center gap-1.5 rounded border px-2 py-0.5', c)}>
      {pulse && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-danger" />}
      {children}
    </span>
  );
}

function Meta({ label, value }: { label: string; value: string }) {
  return <span><span className="text-muted">{label}: </span><span className="font-medium">{value}</span></span>;
}

function CheckLive() {
  const reading = useDev(liveReading), func = useDev((st) => st.dmm.func);
  return <CheckPanel value={reading && !reading.blank && !reading.over ? reading.v : null} func={func} />;
}

const OHMS = [{ id: 50, label: '50 Ω' }, { id: 75, label: '75 Ω' }, { id: 600, label: '600 Ω' }, { id: 8, label: '8 Ω' }];

// Tolerance check, part sorting and dB readout over the live reading (#145). Values are typed in the
// base unit with an SI suffix (4.7k, 100n).
function CheckPanel({ value, func }: { value: number | null; func: DmmFunc }) {
  const [nominal, setNominal] = useState('');
  const [tol, setTol] = useState(5);
  const [beep, setBeep] = useState(false);
  const [series, setSeries] = useState<Series>('E24');
  const [bins, setBins] = useState<Bins>(emptyBins());
  const [ohms, setOhms] = useState(600);
  const nom = parseSi(nominal);
  const res = nom !== null ? inLimits(value, tolLimits(nom, tol)) : null;
  const ac = func === 'VAC' || func === 'MVAC';
  const volts = ac ? value : null;
  useEffect(() => {
    if (!beep || res !== true) return;
    try {
      const a = new AudioContext(), o = a.createOscillator();
      o.connect(a.destination); o.frequency.value = 1000; o.start(); o.stop(a.currentTime + 0.12);
      o.onended = () => void a.close();
    } catch { /* no audio device: the PASS badge still shows */ }
  }, [beep, res]);
  const db = (x: number | null) => (x === null ? '—' : `${x.toFixed(2)} dB`);
  return (
    <Panel title="Check">
      <div className="space-y-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex items-center gap-1.5"><span className="text-muted">Nominal</span>
            <input aria-label="Nominal value" value={nominal} onChange={(e) => setNominal(e.target.value)} placeholder="e.g. 4.7k" className="w-28 rounded border border-border bg-canvas px-2 py-1 font-mono" />
          </label>
          <label className="flex items-center gap-1.5"><span className="text-muted">±</span>
            <input aria-label="Tolerance percent" type="number" min={0} step={0.5} value={tol} onChange={(e) => setTol(Math.max(0, +e.target.value))} className="w-16 rounded border border-border bg-canvas px-2 py-1 text-right font-mono" /> %
          </label>
          <Toggle label="Beep on PASS" on={beep} onChange={setBeep} />
          {res !== null && <span className={clsx('rounded px-2 py-0.5 font-semibold', res ? 'bg-success/20 text-success' : 'bg-danger/20 text-danger')}>{res ? 'PASS' : 'FAIL'}</span>}
        </div>
        <div className="space-y-1.5 border-t border-border pt-2">
          <div className="flex items-center gap-2">
            <Seg size="xs" value={series} options={[{ id: 'E24' as const, label: 'E24' }, { id: 'E12' as const, label: 'E12' }]} onChange={setSeries} />
            <Btn disabled={value === null} onClick={() => value !== null && setBins((b) => addPart(b, value, series, tol))}>Count part</Btn>
            <Btn onClick={() => setBins(emptyBins())}>Clear</Btn>
          </div>
          <p className="text-muted">Bins ({series}, ±{tol} %): {[...bins.by].sort((a, b) => a[0] - b[0]).map(([n, c]) => `${n.toPrecision(3)} × ${c}`).join(', ') || 'none'}{bins.reject ? ` · reject × ${bins.reject}` : ''}</p>
        </div>
        {ac && (
          <div className="space-y-1 border-t border-border pt-2">
            <Seg size="xs" value={ohms} options={OHMS} onChange={setOhms} />
            <p className="font-mono">{db(volts === null ? null : dBV(volts))} dBV · {db(volts === null ? null : dBu(volts))} dBu · {db(volts === null ? null : dBm(volts, ohms))} dBm @ {ohms} Ω</p>
          </div>
        )}
      </div>
    </Panel>
  );
}
