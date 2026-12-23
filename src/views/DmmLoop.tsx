import { useState } from 'react';
import { deviceOf, hasLoop } from './screens';
import { liveReading } from '../dmmlog';
import * as io from '../io';
import { ENDPOINT_MAX, endpointTenths, loopValue, mappedParts, type LoopRow, type LoopSet, type LoopTag, type LoopValue } from '../loop';
import { useDev, type State } from '../store';
import { t } from '../i18n';
import { Btn, Panel, Refusal, Row, Seg, Select, Toggle } from '../ui';

// The meter's 4-20 mA loop (firmware 0.23.30): the settings are the meter's, read and written through io.setLoop;
// the readout's values are worked out from the current here (loop.ts).

type LoopShown = { set: LoopSet; units: string[]; value: LoopValue };
const NO_NAMES: string[] = [];

// Under REL Δ the meter shows only the current difference: no values, no tag.
const loopAmps = (s: State) => (s.dmm.rel ? null : (liveReading(s)?.v ?? null));
const loopSetShown = (s: State) => (s.dmm.func === 'LOOP' && hasLoop(deviceOf(s)) ? s.loopSet : null);

// The loop's values of the shown reading; null outside the loop or before its settings are read.
function useLoopShown(): LoopShown | null {
  const ls = useDev(loopSetShown);
  const units = useDev((s) => s.loopNames?.units ?? NO_NAMES);
  const amps = useDev(loopAmps);
  return ls ? { set: ls, units, value: loopValue(amps, ls) } : null;
}

// Large digits = Scaled: the mapped value where the meter puts it, OPEN on an open loop.
function loopMain(reading: State['reading'], loop: LoopShown): { text: string; unit: string } {
  if (reading === null) return { text: '- - - -', unit: '' };
  if (reading.over) return { text: 'OL', unit: '' };
  if (loop.value.tag === 'OPEN') return { text: 'OPEN', unit: '' };
  if (loop.value.mapped === null) return { text: '----', unit: '' };
  return mappedParts(loop.value.mapped, loop.set, loop.units);
}

type Shown = { text: string; unit: string };
export type LoopReadout = { loop: LoopShown | null; scaled: boolean; shown: Shown; title: string; tag: LoopTag | null };

// What the loop changes on the readout: the large digits (Scaled; under REL Δ the meter shows the current
// difference there), the title (0-20 mA input), the span tag. Outside the loop: the meter's digits and `label`.
export function useLoopReadout(reading: State['reading'], digits: Shown, label: string): LoopReadout {
  const loop = useLoopShown();
  const rel = useDev((s) => s.dmm.rel);
  if (!loop) return { loop, scaled: false, shown: digits, title: label, tag: null };
  const scaled = loop.set.scaled && !rel;
  const title = loop.set.zeroBased ? t('0-20 mA Loop') : label;
  return { loop, scaled, shown: scaled ? loopMain(reading, loop) : digits, title, tag: loop.value.tag };
}

export const tagTone = (tag: LoopTag) => (tag === 'LOW' || tag === 'HIGH' ? 'amber' : 'danger');

export function LoopPanel() {
  const ls = useDev(loopSetShown);
  const inLoop = useDev((s) => s.dmm.func === 'LOOP');
  const names = useDev((s) => s.loopNames);
  if (!inLoop) return null;
  const send = (row: LoopRow, value?: number) => void io.setLoop(row, value);
  return (
    <Panel title={t('Current loop')} right={ls && <Btn className="px-2 py-0.5 text-xs" onClick={() => send('LOOPRESET')}>{t('Reset to 0-100 %')}</Btn>}>
      {!ls ? (
        <p className="text-xs text-muted">{t('Reading the loop settings…')}</p>
      ) : (
        <div className="space-y-2">
          {names && (
            <Row label={t('Preset')}>
              <Select label={t('Preset')} value={ls.preset} options={names.presets.map((label, id) => ({ id, label }))} onChange={(v) => send('LOOPPRESET', v)} />
            </Row>
          )}
          <EndpointField label={ls.zeroBased ? t('Value at 0 mA') : t('Value at 4 mA')} row="LOOPLOW" tenths={ls.low} whole={ls.whole} />
          <EndpointField label={t('Value at 20 mA')} row="LOOPHIGH" tenths={ls.high} whole={ls.whole} />
          {names && (
            <Row label={t('Unit')}>
              <Select label={t('Unit')} value={ls.unit} options={names.units.map((label, id) => ({ id, label }))} onChange={(v) => send('LOOPUNIT', v)} />
            </Row>
          )}
          <Row label={t('Resolution')}>
            <Seg size="xs" value={+ls.whole} options={[{ id: 0, label: '0.1' }, { id: 1, label: '1' }]} onChange={(v) => send('LOOPRES', v)} />
          </Row>
          <Row label={t('Input span')}>
            <Seg size="xs" value={+ls.zeroBased} options={[{ id: 0, label: '4-20 mA' }, { id: 1, label: '0-20 mA' }]} onChange={(v) => send('LOOPINPUT', v)} />
          </Row>
          <Row label={t('Transfer')}>
            <Seg size="xs" value={+ls.sqrt} options={[{ id: 0, label: t('Linear') }, { id: 1, label: t('Square root') }]} onChange={(v) => send('LOOPXFER', v)} />
          </Row>
          {/* The meter takes it on 0-20 mA too, but ignores it there. */}
          <Toggle label="NAMUR NE43" on={ls.namur} disabled={ls.zeroBased} onChange={(on) => send('LOOPNAMUR', +on)} />
          <Row label={t('Large digits')}>
            <Seg size="xs" value={+ls.scaled} options={[{ id: 0, label: 'mA' }, { id: 1, label: t('Scaled') }]} onChange={(v) => send('LOOPDIGITS', v)} />
          </Row>
        </div>
      )}
    </Panel>
  );
}

// −100000 … 100000 on the resolution's step, rounded as the meter rounds. Junk or out of range keeps the value
// and says so here; a refusal by the meter is io's toast. The field then shows what the meter has.
function EndpointField({ label, row, tenths, whole }: { label: string; row: LoopRow; tenths: number; whole: boolean }) {
  const [note, setNote] = useState<string | null>(null);
  const shown = (tenths / 10).toFixed(whole ? 0 : 1);
  return (
    <div className="space-y-1">
      <label className="flex items-center justify-between text-xs">
        <span className="text-muted">{label}</span>
        <input
          key={shown}
          type="number"
          step={whole ? 1 : 0.1}
          min={-ENDPOINT_MAX}
          max={ENDPOINT_MAX}
          defaultValue={shown}
          onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
          onBlur={(e) => {
            const text = e.target.value.trim();
            const next = text === '' ? null : endpointTenths(+text, whole);
            setNote(e.target.validity.badInput ? t('Not a number: the value is unchanged.')
              : text !== '' && next === null ? t('{v} is outside −100000 … 100000: unchanged.', { v: text }) : null);
            if (next !== null && next !== tenths) void io.setLoop(row, next);
            e.target.value = next === null ? shown : (next / 10).toFixed(whole ? 0 : 1); // until the meter's readback
          }}
          className="w-24 rounded border border-border bg-canvas px-2 py-1 text-right font-mono"
        />
      </label>
      <Refusal text={note} className="text-[11px]" />
    </div>
  );
}
