// The Scope's Decoder workspace: the meter's protocol decoder set up from here (FW.v022) and its events,
// with the capture controls and no trace (io/scope.ts decoderPass). Opening it changes nothing at the meter:
// only a protocol click switches the decoder on; Off, or leaving the workspace, switches it off.
import { clsx } from 'clsx';
import { Download, Keyboard } from 'lucide-react';
import { useState } from 'react';
import { fwHas, FW, ONE_INPUT, oneInput } from '../device';
import { DEC_FIELDS, decDetails, decFields, decMatch, decOptions, decProtocol, decProtocols, decRefusal, sbusChannels, ws2812Led, type DecField, type DecKey, type DecRes } from '../decoder';
import { fmtTime, parseSI } from '../format';
import * as io from '../io';
import { useDev, type State } from '../store';
import { Btn, CH_COLOR, Panel, Refusal, Row, Seg, Select, SIDE, SiField, SPLIT, Toggle, useToast } from '../ui';
import { CAPTURE_KEYS_HELP, CaptureButtons, ChannelSwitch, Coupling, HorizontalFold, TriggerFold, useScopeKeys } from './ScopeCapture';
import { N_, t } from '../i18n';

export function ScopeDecoder() {
  const { toast, say } = useToast();
  useScopeKeys(say, false);
  const connected = useDev((s) => s.link === 'connected');
  return (
    <div className={`${SPLIT} @[77rem]/main:grid-cols-[1fr_340px]`}>
      <div className="min-w-0 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <CaptureButtons />
          {toast && <span className="text-xs text-muted">{toast}</span>}
          <span role="img" aria-label={t(CAPTURE_KEYS_HELP)} title={t(CAPTURE_KEYS_HELP)} className="ml-auto text-muted"><Keyboard size={15} /></span>
        </div>
        {connected ? <>
          <Setup />
          {/* A later lane (events on a time axis, high/low edges) goes here, between the setup and the table. */}
          <Events />
        </> : <Panel title={t('Decoder')}><p className="text-sm text-muted">{t('Not connected: connect a meter to read its decoder.')}</p></Panel>}
      </div>
      <aside className={`space-y-2 ${SIDE}`}>
        {([0, 1] as const).map((i) => (
          <section key={i} className="flex items-center gap-2 rounded-lg border border-border bg-panel px-3 py-2">
            <ChannelSwitch i={i} />
            <span className="text-sm font-semibold" style={{ color: CH_COLOR[i] }}>CH{i + 1}</span>
            <span className="ml-auto"><Coupling i={i} /></span>
          </section>
        ))}
        <HorizontalFold />
        <TriggerFold say={say} />
      </aside>
    </div>
  );
}

// Hex wider than 16 bytes ("XX " each) wraps as a hex dump, 16 a line; shorter stays on one line.
const HEX_LINE = 47;
const pick = (prot: string) => useDev.getState().patch('dec', { prot });

function Setup() {
  const fw = useDev((s) => s.idn?.fw);
  const model = useDev((s) => s.model);
  const known = useDev((s) => s.decoder !== null);
  const offAtMeter = useDev((s) => s.decoder?.offAtMeter ?? false);
  const prot = useDev((s) => s.dec.prot);
  const on = useDev((s) => s.decoder?.on ?? false); // also a protocol this panel doesn't list (newer firmware)
  if (!fwHas(fw, 'v022')) return null;
  return (
    <Panel
      title={t('Protocol')}
      right={(prot !== 'OFF' || on) && <Btn onClick={() => pick('OFF')} title={t("Switch the meter's decoder off (DEC:PROT OFF); it keeps the protocol and its settings")}>{t('Off')}</Btn>}
    >
      {!known ? <p className="text-sm text-muted">{t('Reading the decoder…')}</p> : (
        <div className="space-y-3">
          {offAtMeter && prot === 'OFF' && <p role="status" className="text-sm text-amber">{t('The decoder was turned off at the meter. Choose a protocol to decode again.')}</p>}
          <div className="flex flex-wrap gap-1.5">
            {decProtocols(fw).map((p) => {
              const off = p.lines === 'both' && oneInput(model);
              return <Btn key={p.id} active={prot === p.id} disabled={off} title={off ? t(ONE_INPUT) : undefined} onClick={() => pick(p.id)}>{p.label}</Btn>;
            })}
          </div>
          {prot === 'OFF'
            ? !on && <p className="text-xs text-muted">{t("Nothing is decoded until you choose a protocol: that switches the meter's decoder on. Leaving the Decoder switches it off.")}</p>
            : <Settings />}
        </div>
      )}
    </Panel>
  );
}

const UNIT: Partial<Record<DecKey, string>> = { baud: 'Bd', linBaud: 'Bd', canRate: 'bit/s', fdRate: 'bit/s' };
const fmtOf = (f: DecField & { kind: 'int' | 'volt' | 'time' | 'pct' }) =>
  f.kind === 'volt' ? (v: number) => `${v.toFixed(3)} V` : f.kind === 'time' ? fmtTime : f.kind === 'pct' ? (v: number) => `${v.toFixed(1)} %` : (v: number) => String(v);
const unitOf = (k: DecKey, f: DecField) => (f.kind === 'volt' ? 'V' : f.kind === 'time' ? 's' : f.kind === 'pct' ? '%' : UNIT[k] ?? '');

// Only the settings in force for the protocol. Keywords are buttons or lists; a typed number is checked
// against the meter's range and step before it is sent (a refusal is said here, nothing goes out).
function Settings() {
  const dec = useDev((s) => s.dec);
  const model = useDev((s) => s.model);
  const [note, setNote] = useState<string | null>(null);
  const p = decProtocol(dec.prot);
  const set = (k: DecKey, v: string | number) => { setNote(null); useDev.getState().patch('dec', { [k]: v }); };
  const commit = (k: DecKey, f: DecField) => (text: string) => {
    const v = parseSI(text, unitOf(k, f));
    const why = v === null ? t('"{text}" is not a number', { text: text.trim() }) : decRefusal(k, v, useDev.getState().dec);
    if (why) setNote(why);
    else set(k, v!);
  };
  return (
    <div className="grid gap-x-6 gap-y-2 sm:grid-cols-2">
      {decFields(dec.prot, dec).map((k) => {
        const f: DecField = DEC_FIELDS[k], label = p?.labels?.[k] ?? f.label;
        return (
          <Row key={k} label={t(label)}>
            {f.kind === 'choice'
              ? f.options.length <= 5
                ? <Seg size="xs" value={String(dec[k])} options={[...decOptions(f, model)]} onChange={(v) => set(k, v)} />
                : <Select label={label} value={String(dec[k])} options={[...decOptions(f, model)]} onChange={(v) => set(k, v)} />
              : <SiField label={label} value={+dec[k]} fmt={fmtOf(f)} onCommit={commit(k, f)}
                  className="w-28 rounded-md border border-border bg-canvas px-2 py-1 text-right font-mono text-xs tabular-nums outline-none focus:border-accent" />}
          </Row>
        );
      })}
      <Refusal text={note} className="text-xs sm:col-span-2" />
    </div>
  );
}

// DEC:RES? statuses other than done (firmware decode/result.hpp, table_text.cpp).
const STATUS: Record<string, string> = {
  idle: N_('The decoder is idle.'),
  decoding: N_('Decoding…'),
  cancelled: N_('Decoding was cancelled.'),
  no_scale: N_('A source channel has no scale yet: nothing decoded.'),
  out_of_range: N_("The decoder's threshold is outside the channel's range (THR OUT on the meter)."),
  channel_off: N_('A source channel is off: switch it on at the right.'),
  unsupported: N_('The meter cannot decode this capture.'),
  timing: N_('The bit rate is out of range at this sample rate: change Time/div.'),
  ac_coupled: N_('A source channel is AC coupled: RS-485, DMX512 and Modbus RTU need DC (coupling at the right).'),
};

function message(d: State['decoder'], setup: boolean): string | null {
  if (!d) return setup ? null : t('Reading the decoder…');
  if (!d.on) return setup ? null : t('The decoder is off at the meter: turn it on there under Analyze → Decoder (setting it up here needs OpenOSC {fw}).', { fw: FW.v022 });
  if (!d.res) return t('Waiting for a decoded capture.');
  if (d.res.status !== 'done') return STATUS[d.res.status] ? t(STATUS[d.res.status]) : t('Decoder status: {status}', { status: d.res.status });
  if (!d.table) return t('Reading the events…');
  return d.table.events.length ? null : t('No events in this capture.');
}

// shown: rows passing the filter, null when no filter is in force.
function EventsTitle({ r, shown, total }: { r: DecRes | null | undefined; shown: number | null; total: number }) {
  const counts = r && [r.lost && t('{n} lost (the meter keeps 512)', { n: r.lost }), r.dropped && t('{n} dropped', { n: r.dropped })].filter(Boolean).join(' · ');
  const n = shown === null ? t('{n} events', { n: String(r?.events) }) : t('{shown} of {total} events shown', { shown, total });
  return <>{t('Events')}{r && <span className="ml-2 font-mono text-xs font-normal text-muted">{r.protocol} · {n}{counts && <span className="text-amber"> · {counts}</span>}</span>}</>;
}

function Events() {
  const d = useDev((s) => s.decoder);
  const setup = useDev((s) => fwHas(s.idn?.fw, 'v022'));
  const [text, setText] = useState('');
  const [flagged, setFlagged] = useState(false);
  if (setup && !d?.on) return null; // the protocol list says it
  const r = d?.res, msg = message(d, setup), events = d?.table?.events ?? [];
  const ids = events.some((e) => e.id); // I2C address, CAN ID, Modbus address…: only when there are any
  const more = events.some((e) => Object.keys(e.extra).length);
  const filtering = flagged || text.trim() !== '';
  // ≤ 512 events: filtering on each render is cheap. The index is the result's, so a row keeps its number.
  const rows = events.map((e, i) => [e, i] as const).filter(([e]) => decMatch(e, text, flagged));
  return (
    <Panel
      title={<EventsTitle r={r} shown={filtering ? rows.length : null} total={events.length} />}
      right={!msg && <Btn title={t("Save these events as the meter's CSV")} onClick={io.exportDecCsv}><Download size={13} /> CSV</Btn>}
    >
      {msg ? <p className="text-sm text-muted">{msg}</p> : <>
        <div className="mb-2 flex flex-wrap items-center gap-4">
          <input
            type="search"
            value={text}
            onChange={(ev) => setText(ev.target.value)}
            placeholder={t('Filter: byte, text, ID, kind, flag…')}
            aria-label={t('Filter events')}
            className="w-64 rounded-md border border-border bg-canvas px-2 py-1 font-mono text-xs text-fg"
          />
          <Toggle on={flagged} onChange={setFlagged} label={t('Flagged only')} />
        </div>
        {!rows.length ? <p className="text-sm text-muted">{t('No event matches the filter.')}</p> : (
        <div className="max-h-96 overflow-auto">
          <table className="font-mono text-xs">
            <thead className="sticky top-0 bg-panel text-left text-muted">
              <tr>
                <th className="pr-3 font-normal">#</th><th className="pr-3 font-normal">{t('Start')}</th><th className="pr-3 font-normal">{t('Kind')}</th>
                {ids && <th className="pr-3 font-normal">ID</th>}<th className="pr-3 font-normal">Hex</th><th className="pr-3 font-normal">ASCII</th>
                <th className="pr-3 font-normal">{t('Flags')}</th>{more && <th className="font-normal">{t('Details')}</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map(([e, i]) => { const ws = ws2812Led(e), sbus = sbusChannels(e); return (
                <tr key={i} className="border-t border-border/50">
                  <td className="pr-3 text-muted">{i}</td>
                  <td className="whitespace-nowrap pr-3">{Number.isFinite(e.start) ? fmtTime(e.start) : ''}</td>
                  <td className="pr-3">{e.kind}</td>
                  {ids && <td className="pr-3" title={ws ? t('LED number') : undefined}>{ws ? ws.led : e.id}</td>}
                  {ws ? (
                    <td className="whitespace-nowrap pr-3" title={t('G R B as sent: {hex}', { hex: e.hex })}>
                      <span className="mr-1.5 inline-block h-2.5 w-2.5 rounded-sm border border-border align-[-1px]" style={{ background: ws.rgb }} />{ws.rgb}
                    </td>
                  ) : <td className={clsx('pr-3', e.hex.length > HEX_LINE ? 'min-w-[47ch]' : 'whitespace-nowrap')} title={sbus ? `Channels 1–16 in decimal; as sent: ${e.hex}` : undefined}>{sbus ?? e.hex}</td>}
                  <td className="whitespace-pre pr-3">{e.ascii}</td>
                  <td className="pr-3 text-amber">{e.flags}</td>
                  {more && <td className="text-muted">{decDetails(e.extra)}</td>}
                </tr>
              ); })}
            </tbody>
          </table>
        </div>
        )}
      </>}
    </Panel>
  );
}
