import { clsx } from 'clsx';
import { Loader2, RotateCcw, Send } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  DEC_DEFAULTS, DEC_PROTOCOLS, fieldText, parseFieldInput, PRESETS, presetEdits, presetForProtocol, PROTOCOL_LABEL, setupCommands, shownFields, validateSetup,
  type DecEdits, type DecProtocol, type DecSettings, type DecField,
} from '../decode/setup';
import * as io from '../io';
import { useDev } from '../store';
import { Btn, Panel, Select, Toggle } from '../ui';

// An Apply that threw before anything was sent (no setter after a reconnect, link closed), as a report.
const notSent = (e: unknown): io.SetupReport =>
  ({ sent: [], commands: [], refused: null, invalid: [`Not sent: ${e instanceof Error ? e.message : String(e)}`], readback: null });

// The instrument's decoder set up from the app, on firmware that takes DEC: settings (io/decode.ts
// probes it). The form holds only the user's edits over the last read; Apply reads the device again and
// sends what differs, so a setting changed on the instrument meanwhile is never overwritten unasked.
export function DecoderSetup() {
  useDev((s) => s.decodeRev);
  const settings = io.decodeData.settings;
  const [edits, setEdits] = useState<DecEdits>({});
  const [rev, setRev] = useState(0); // remounts the inputs, dropping a half-typed value
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<io.SetupReport | null>(null);
  const base = settings ?? DEC_DEFAULTS;
  const shown: DecSettings = { ...base, ...edits };
  const problems = validateSetup(shown);
  const preview = setupCommands(base, shown);

  const edit = (e: DecEdits) => setEdits((cur) => ({ ...cur, ...e }));
  const reset = () => { setEdits({}); setRev((r) => r + 1); };
  const pickProtocol = (p: DecProtocol) => {
    edit({ protocol: p, on: true });
    void io.readSetup(p).catch(() => {}); // its own fields, fresh
  };
  const apply = async () => {
    setBusy(true);
    try {
      setReport(await io.applySetup(edits));
      reset();
    } catch (e) {
      setReport(notSent(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Panel
      title="Decoder setup"
      right={
        <div className="flex flex-wrap items-center gap-2">
          <Select<DecProtocol | ''>
            label="Decoder protocol" value={shown.protocol ?? ''}
            options={[...(shown.protocol ? [] : [{ id: '' as const, label: 'Choose a protocol…' }]), ...DEC_PROTOCOLS.map((p) => ({ id: p, label: PROTOCOL_LABEL[p] }))]}
            onChange={(p) => { if (p) pickProtocol(p); }}
          />
          <Toggle label="Decoder on" on={shown.on} onChange={(on) => edit({ on })} disabled={!shown.protocol} />
        </div>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted">Presets</span>
          {PRESETS.map((p) => <Btn key={p.id} onClick={() => { reset(); edit(presetEdits(p)); }} title={`Fill in ${p.label}; Apply sends it`}>{p.label}</Btn>)}
        </div>
        {!settings && <p className="text-xs text-muted">Reading the decoder settings…</p>}
        {!shown.protocol && <p className="text-xs text-muted">The decoder is off. Choose a protocol or a preset; the protocol the instrument kept is not readable while it is off.</p>}
        <div key={rev} className="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2 xl:grid-cols-3">
          {shownFields(shown).map((x) => <FieldInput key={`${x.header}`} field={x} value={shown[x.key]} onEdit={(v) => edit({ [x.key]: v })} />)}
        </div>
        {shown.protocol === 'DMX512' && <p className="text-xs text-muted">DMX512 is fixed at 250 kbaud 8N2.</p>}
        {shown.protocol === 'RS485' && <p className="text-xs text-muted">RS-422 is decoded here too, one direction of the link at a time.</p>}
        {problems.map((p) => <p key={p} className="text-xs text-danger">{p}</p>)}
        <div className="flex flex-wrap items-center gap-2">
          <Btn tone="accent" onClick={() => void apply()} disabled={busy || !!problems.length || !preview.length} title="Read the device, then send the settings that differ">
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />} Apply
          </Btn>
          <Btn onClick={reset} disabled={busy || !Object.keys(edits).length}><RotateCcw size={13} /> Revert</Btn>
          {preview.length > 0 && !problems.length && <span className="font-mono text-[11px] text-muted">Will send: {preview.join('; ')}</span>}
        </div>
        {report && <ReportLine report={report} />}
      </div>
    </Panel>
  );
}

// One setting: a keyword list, or a typed number in the field's unit (38.4k, 10 us, 0.7 V).
function FieldInput({ field, value, onEdit }: { field: DecField; value: string | number; onEdit: (v: string | number) => void }) {
  const [text, setText] = useState<string | null>(null);
  if (field.kind === 'choice') {
    return (
      <label className="flex items-center justify-between gap-3 text-xs">
        <span className="text-muted">{field.label}</span>
        <Select label={field.label} value={String(value)} options={field.tokens!.map((t) => ({ id: t, label: t }))} onChange={onEdit} />
      </label>
    );
  }
  const typed = text === null ? null : parseFieldInput(field, text);
  return (
    <label className="flex items-center justify-between gap-3 text-xs">
      <span className="text-muted">{field.label}</span>
      <input
        aria-label={field.label} value={text ?? fieldText(field, value)}
        onChange={(e) => { setText(e.target.value); onEdit(parseFieldInput(field, e.target.value) ?? NaN); }}
        onBlur={() => { if (typed !== null) setText(null); }}
        className={clsx('w-32 rounded-md border bg-canvas px-2 py-1 text-right font-mono text-xs text-fg', text !== null && typed === null ? 'border-danger' : 'border-border')}
      />
    </label>
  );
}

// What an Apply did: the exact lines sent, and the refused one with the device's reason.
function ReportLine({ report }: { report: io.SetupReport }) {
  if (report.invalid.length) return <p className="text-xs text-danger">{report.invalid.join('; ')}</p>;
  if (!report.commands.length) return <p className="text-xs text-muted">Nothing to send: the device already has these settings.</p>;
  return (
    <div className="space-y-1 text-xs">
      <p className="font-mono text-[11px] break-all text-muted">Sent: {report.sent.join('; ')}</p>
      {report.refused
        ? <p className="text-danger">{report.refused.command} refused ({report.refused.code}): {report.refused.text}. Nothing after it was sent.</p>
        : <p className="text-success">Applied. The decoder re-decodes the record with the new settings.</p>}
    </div>
  );
}

// "Set up decoder for <protocol>" where a protocol is read (protocol panel, Identify): one click applies
// the preset for it. Only on firmware that takes DEC: settings; probing it is a side-effect-free query.
export function SetupDecoderButton({ id, label, baud }: { id: string; label: string; baud?: number }) {
  useDev((s) => s.decodeRev);
  const ready = useDev((s) => s.link === 'connected' && s.profile === 'DS1052');
  const [report, setReport] = useState<io.SetupReport | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (ready) void io.ensureSetupProbe(); }, [ready]);
  const preset = presetForProtocol(id, baud);
  if (!ready || !io.decodeData.setup || !preset) return null;
  const run = async () => {
    setBusy(true);
    try {
      setReport(await io.applyPreset(preset));
    } catch (e) {
      setReport(notSent(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Btn onClick={() => void run()} disabled={busy} title={`Set the instrument's decoder to ${preset.label} and switch it on`}>Set up decoder for {label}</Btn>
      {report && <ReportLine report={report} />}
    </>
  );
}
