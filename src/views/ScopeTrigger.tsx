// The scope trigger panel: Edge and the qualified types (Pulse width, Runt, Rise/fall time, FW.qualTrig).
import { decidesHigh, isBand, TRIG_TIME, TRIG_TYPES, type TrigType, type TrigWhen } from '../device';
import { cmdOff, trigTypes, useDevice } from './screens';
import { fmtTime, fmtVolt, parseSI } from '../format';
import { extent } from '../frame';
import * as io from '../io';
import { useDev, type ScopeTrig, type State } from '../store';
import { Btn, CH_COLOR, Row, Seg, SiField, Slider, Toggle } from '../ui';
import { N_, t } from '../i18n';
import { bandLevel, levelRange } from './plotHandles';

type Scope = State['scope'];
type SetScope = (p: Partial<Scope>) => void;
const SWEEPS = [{ id: 'AUTO', label: 'Auto' }, { id: 'NORM', label: 'Normal' }, { id: 'SING', label: 'Single' }] as const;
const WHEN_LABEL: Record<TrigWhen, string> = { ANY: N_('Any'), LESS: N_('< max'), GRE: N_('> min'), INS: N_('Inside'), OUTS: N_('Outside') };

// One line for the top bar, the Trigger section and the PNG: "Runt ↑ CH1 1 V–2 V", "Pulse ↑ <50 µs CH1 2 V".
export function trigText(tg: ScopeTrig): string {
  if (tg.type === 'VID') return t('Video CH{n}', { n: tg.src }); // its settings live on the meter only
  const found = TRIG_TYPES.find((x) => x.id === tg.type)?.label;
  const name = tg.type === 'SLOP' ? (tg.slope === 'POS' ? t('Rise') : t('Fall')) : tg.type === 'EDGE' ? '' : found && t(found);
  const arrow = tg.type === 'SLOP' ? '' : { POS: '↑', NEG: '↓', RFAL: '↕' }[tg.slope];
  const level = isBand(tg.type) ? `${fmtVolt(tg.lvLow)}–${fmtVolt(tg.lvHigh)}` : fmtVolt(tg.level);
  return [name, arrow, tg.type === 'EDGE' ? '' : condText(tg), `CH${tg.src}`, level].filter(Boolean).join(' ');
}

function condText(tg: ScopeTrig): string {
  // The firmware orders a window's limits itself (measured 0.21.19), so show them ordered too.
  const lo = fmtTime(Math.min(tg.tLow, tg.tUpp)), hi = fmtTime(Math.max(tg.tLow, tg.tUpp));
  return { ANY: '', LESS: `<${fmtTime(tg.tUpp)}`, GRE: `>${fmtTime(tg.tLow)}`, INS: t('in {lo}–{hi}', { lo, hi }), OUTS: t('out {lo}–{hi}', { lo, hi }) }[tg.when];
}

function polarity(type: TrigType) {
  if (type === 'PULS' || type === 'RUNT') return { label: t('Polarity'), pos: t('⊓ Positive'), neg: t('⊔ Negative') };
  if (type === 'SLOP') return { label: t('Transition'), pos: t('↑ Rise'), neg: t('↓ Fall') };
  return { label: t('Slope'), pos: t('↑ Rising'), neg: t('↓ Falling') };
}

export function TriggerBody({ s, set, say }: { s: Scope; set: SetScope; say: (m: string) => void }) {
  const dev = useDevice(), types = trigTypes(dev);
  const tg = s.trig, band = isBand(tg.type), pol = polarity(tg.type), video = tg.type === 'VID';
  const setT = (p: Partial<ScopeTrig>) => set({ trig: { ...tg, ...p } });
  // TIM:OFFS and TRIG:POS set the same firmware value (the trigger position), so both go to centre.
  const center = () => set({ hoff: 0, trig: { ...tg, pos: 50 } });
  return (
    <div className="space-y-3">
      <Row label={t('Type')}>
        <Seg size="xs" value={tg.type} onChange={(type) => setT({ type })}
          options={[
            ...types.map(({ off, ...o }) => ({ ...o, label: t(o.label), disabled: !!off, title: off })),
            ...(video ? [{ id: 'VID' as const, label: t('Video'), disabled: true, title: t('Set on the meter: standard, sync and line are changed there') }] : []),
          ]} />
      </Row>
      {!video && (
        <Row label={pol.label}>
          <Seg size="xs" value={tg.slope} options={[{ id: 'POS', label: pol.pos }, { id: 'NEG', label: pol.neg }, ...(tg.type === 'EDGE' && dev.scope.slopes.includes('RFAL') ? [{ id: 'RFAL' as const, label: t('↕ Both') }] : [])]} onChange={(slope) => setT({ slope })} />
        </Row>
      )}
      <Row label={t('Sweep')}>
        <Seg size="xs" value={s.sweep} options={SWEEPS.map((o) => ({ ...o, label: t(o.label) }))} onChange={(sweep) => (sweep === 'SING' ? void io.scopeSingle() : set({ sweep }))} />
      </Row>
      {!video && (band ? <BandLevels s={s} setT={setT} /> : <LevelSlider s={s} v={tg.level} label={t('Level')} onChange={(level) => setT({ level })} />)}
      {tg.type !== 'EDGE' && !video && <TimeCondition tg={tg} setT={setT} say={say} />}
      <Slider label={t('Position')} off={cmdOff(dev, 'TRIG:POS')} value={tg.pos} min={0} max={100} step={0.5} show={`${tg.pos.toFixed(1)} %`} onChange={(pos) => setT({ pos })} />
      <Toggle label={t('Noise reject')} on={tg.nrej} onChange={(nrej) => setT({ nrej })} disabled={!!cmdOff(dev, 'TRIG:EDGE:NREJ')} />
      <div className="flex gap-2">
        {!band && !video && <Trigger50 s={s} set={set} say={say} />}
        <Btn className="flex-1" title={t('Trigger mark to the middle of the screen (pretrigger 50 %)')} onClick={center}>{t('Center trigger')}</Btn>
      </div>
    </div>
  );
}

// The device's hold-F3 / "Trigger 50%": level to the signal midpoint, pretrigger 50 %.
function Trigger50({ s, set, say }: { s: Scope; set: SetScope; say: (m: string) => void }) {
  const go = () => {
    const f = io.scopeData.frames.find((fr) => fr.ch === s.trig.src - 1);
    if (!f) return say(t('No frame from the trigger channel yet'));
    const lo = extent(f.lo ?? f.volts).mn, hi = extent(f.hi ?? f.volts).mx;
    set({ hoff: 0, trig: { ...s.trig, level: +((lo + hi) / 2).toPrecision(4), pos: 50 } });
  };
  return <Btn className="flex-1" title={t('Level to the signal midpoint, pretrigger 50 %')} onClick={go}>{t('Trigger 50 %')}</Btn>;
}

function LevelSlider({ s, v, label, onChange }: { s: Scope; v: number; label: string; onChange: (v: number) => void }) {
  return (
    <Slider label={label} value={v} {...levelRange(s)}
      show={fmtVolt(v)} color={CH_COLOR[s.trig.src - 1]} onChange={onChange} />
  );
}

// Runt and Rise/fall: the deciding level is named.
function BandLevels({ s, setT }: { s: Scope; setT: (p: Partial<ScopeTrig>) => void }) {
  const trig = s.trig, high = decidesHigh(trig);
  return (
    <>
      <LevelSlider s={s} v={trig.lvHigh} label={high ? t('High level (trigger)') : t('High level')} onChange={(v) => setT({ lvHigh: bandLevel(s, 'lvHigh', v) })} />
      <LevelSlider s={s} v={trig.lvLow} label={high ? t('Low level') : t('Low level (trigger)')} onChange={(v) => setT({ lvLow: bandLevel(s, 'lvLow', v) })} />
    </>
  );
}

function TimeCondition({ tg, setT, say }: { tg: ScopeTrig; setT: (p: Partial<ScopeTrig>) => void; say: (m: string) => void }) {
  const srate = useDev((st) => st.scopeStatus.srate);
  // Any is the Runt's; shown for another type only when the meter reports it (it accepts it for Pulse).
  const whens = (Object.keys(WHEN_LABEL) as TrigWhen[]).filter((w) => w !== 'ANY' || tg.type === 'RUNT' || tg.when === 'ANY');
  const lower = tg.when === 'GRE' || tg.when === 'INS' || tg.when === 'OUTS';
  const upper = tg.when === 'LESS' || tg.when === 'INS' || tg.when === 'OUTS';
  // The firmware takes 1 ns … 1 s, but counts whole samples and needs the pulse inside the record
  // (docs/SCOPE_TRIGGERS.md): at the current rate, under one sample or over the record never qualifies.
  const commit = (key: 'tLow' | 'tUpp') => (text: string) => {
    const v = parseSI(text, 's');
    const { srate } = useDev.getState().scopeStatus, record = useDev.getState().scope.mdepth / srate;
    const known = Number.isFinite(srate) && srate > 0;
    if (v === null || v < TRIG_TIME.min || v > TRIG_TIME.max) say(t('"{text}" is not a time from 1 ns to 1 s: try 50us, 1.2 ms or 2e-6.', { text: text.trim() }));
    else if (known && v < 1 / srate) say(t('{time} is under one sample ({sample}) at this rate: pick a shorter Time/div first.', { time: fmtTime(v), sample: fmtTime(1 / srate) }));
    else if (known && v > record) say(t('{time} is longer than the record ({record}): pick a longer Time/div first.', { time: fmtTime(v), record: fmtTime(record) }));
    else setT({ [key]: v });
  };
  return (
    <div className="space-y-2">
      <Row label={t('Condition')}>
        <Seg size="xs" value={tg.when} options={whens.map((id) => ({ id, label: t(WHEN_LABEL[id]) }))} onChange={(when) => setT({ when })} />
      </Row>
      {lower && <TimeField label={tg.when === 'GRE' ? t('Longer than') : t('Min')} v={tg.tLow} onCommit={commit('tLow')} />}
      {upper && <TimeField label={tg.when === 'LESS' ? t('Shorter than') : t('Max')} v={tg.tUpp} onCommit={commit('tUpp')} />}
      {(lower || upper) && Number.isFinite(srate) && srate > 0 && (
        <p className="text-[11px] text-muted">{t('Resolution ≈ {res} (one sample at the current rate)', { res: fmtTime(1 / srate) })}</p>
      )}
    </div>
  );
}

function TimeField({ label, v, onCommit }: { label: string; v: number; onCommit: (text: string) => void }) {
  return (
    <Row label={label}>
      <SiField label={label} value={v} fmt={fmtTime} onCommit={onCommit}
        className="w-28 rounded-md border border-border bg-canvas px-2 py-1 text-right font-mono text-xs tabular-nums outline-none focus:border-accent" />
    </Row>
  );
}
