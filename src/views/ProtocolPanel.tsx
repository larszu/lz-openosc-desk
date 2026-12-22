import { clsx } from 'clsx';
import { Download, FolderOpen, X } from 'lucide-react';
import { memo, useMemo, useRef, useState } from 'react';
import type { SerialByte } from '../decode/bytes';
import * as io from '../io';
import { EXAMPLES } from '../examples';
import { captureFirmware, hexBaud } from '../offline';
import { HOOKUPS, HOOKUP_WARNING } from '../hookup';
import { packetsCsv } from '../protocol/packetsCsv';
import { captureLines, openCapture, toCapture } from '../protocol/capture';
import { dmxSlots } from '../protocol/dmx';
import { WATCH_MAX } from '../protocol/dmxwatch';
import { hexOf } from '../protocol/frame';
import { parseHex } from '../protocol/hex';
import { B4LENS_LIMITS } from '../protocol/b4lens';
import { TC_RATES, timecodeTrack, type TcRate } from '../protocol/sony9tc';
import { sonyVsLtc, type HouseLtc } from '../protocol/sony9ltc';
import { replyCheckBad, replyCheckLine, sonyReplyCheck, type ReplyCheck } from '../protocol/sony9reply';
import { sonyTiming, timingLine, type LinkLimits, type SonyTiming } from '../protocol/sony9timing';
import { tallyText, tslState } from '../protocol/tsl';
import { viscaTiming, viscaTimingBad, viscaTimingLine, type ViscaTiming } from '../protocol/viscatiming';
import { panaPtzTiming, panaTimingBad, panaTimingLine, type PanaTiming } from '../protocol/panaptztiming';
import { rdmTiming, type RdmBreak } from '../protocol/rdmtiming';
import { ASCII_REPLY_S, asciiPairing } from '../protocol/asciiline';
import { interpret, PROTOCOLS } from '../protocol';
import type { Packet, PacketKind } from '../protocol/types';
import { useDev } from '../store';
import { Btn, Panel, Select } from '../ui';
import { DmxWatch } from './DmxWatch';
import { ExploreSection } from './ExploreSection';
import { RdmTable } from './RdmTable';
import { PelcoTable } from './PelcoTable';
import { ProbelTable } from './ProbelTable';
import { LancTable } from './LancTable';
import { AsciiTable, type TermChoice } from './AsciiTable';
import { MidiTable } from './MidiTable';
import { ViscaTable } from './ViscaTable';
import { PanaPtzTable } from './PanaPtzTable';
import { IdentifyBar } from './IdentifyBar';
import { SetupDecoderButton } from './DecoderSetup';
import { SonyDeckLine } from './SonyDeckLine';
import { SonyTcLine } from './SonyTcLine';
import { SonyLtcLine } from './SonyLtcLine';

// 'unknown' is the reverse-engineering workbench, not a decoder: it stays out of PROTOCOLS/interpret.
type ProtoChoice = (typeof PROTOCOLS)[number]['id'] | 'unknown';
const CHOICES: { id: ProtoChoice; label: string }[] = [...PROTOCOLS.map((p) => ({ id: p.id, label: p.label })), { id: 'unknown', label: 'Unknown (workbench)' }];
// Pasted hex has no line rate; the workbench needs one for the idle gap between telegrams.
const BAUDS = [2400, 4800, 9600, 19200, 38400, 57600, 115200, 250000].map((id) => ({ id, label: `${id} baud` }));

// The TSL choices that get the state table (tsl31 also covers V4.0 packets).
const TSL_CHOICES = new Set<ProtoChoice>(['tsl31', 'tsl5']);

// A long capture holds thousands of telegrams; the list shows the newest, the counts cover all.
const MAX_ROWS = 500;

const CHECK_BADGE: Record<Packet['check'], { text: string; cls: string }> = {
  ok: { text: 'OK', cls: 'border-success/40 text-success' },
  bad: { text: 'BAD', cls: 'border-danger/40 text-danger' },
  none: { text: '–', cls: 'border-border text-muted' },
};

const fmtT = (t: number) => `${(t * 1000).toFixed(3)} ms`;
const rateText = (info: (typeof PROTOCOLS)[number], baud?: number) =>
  info.defaultBaud === baud || !baud ? `${info.defaultBaud} baud ${info.frame}` : `${baud} baud`;

// Each stream's bytes under its stream's line name, so the list says which wire a telegram was on.
function merge(streams: { line: string; bytes: SerialByte[] }[]): SerialByte[] {
  return streams.flatMap((s) => (s.bytes.every((b) => b.line === s.line) ? s.bytes : s.bytes.map((b) => ({ ...b, line: s.line }))));
}

type Stream = { line: string; bytes: SerialByte[] };
const NO_DIAGNOSE_TEXT = 'Wiring diagnosis needs a scope record: pasted hex and capture files hold decoded bytes, not volts';
// A capture file opened offline: it stands in for the live streams until closed.
type Offline = { name: string; streams: Stream[]; baud?: number; protocol?: string };

// Pasted hex that parsed: it replaces the streams. A paste with an error leaves them in place.
const hasBytes = (p: ReturnType<typeof parseHex> | null) => !!p && 'bytes' in p;

// One rate for every reader in the panel. An open capture without a rate gets none, not the live
// lines'; pasted hex gets no protocol default either, so Identify scores it without a rate and
// interpret() falls back to the protocol's own.
const panelBaud = (pasted: boolean, offline: Offline | null, liveBaud?: number) =>
  hexBaud({ pasted, captureBaud: offline?.baud, liveBaud: offline ? undefined : liveBaud });

// Reads decoded serial lines as a broadcast/AV protocol. Pasted hex replaces the streams, so a
// protocol can be tried without a device. baud: the lines' rate, for the idle gap between telegrams.
// memo: the Scope view re-renders on every status poll; the table and the DMX grid need not.
// ltc: house LTC from the same record, for the 9-pin comparison; pasted hex and captures have none.
// breaks: the record's DMX BREAK/MAB lengths, for the RDM timing check; likewise live only.
// onDiagnose: the live record's wiring diagnosis (Serial decode); pasted hex and an opened capture
// hold bytes, not volts, so they have nothing to re-decode.
export const ProtocolPanel = memo(function ProtocolPanel(live: { streams: Stream[]; baud?: number; ltc?: HouseLtc; breaks?: RdmBreak[]; onDiagnose?: () => void }) {
  const [proto, setProto] = useState<ProtoChoice>('sony9');
  const { offline, open, close } = useOffline(setProto);
  const streams = offline?.streams ?? live.streams;
  const [kind, setKind] = useState<PacketKind | 'all'>('all');
  const [paste, setPaste] = useState('');
  const [pickBaud, setPickBaud] = useState(9600);
  const pasted = useMemo(() => (paste.trim() ? parseHex(paste) : null), [paste]);
  const isPasted = hasBytes(pasted);
  const baud = panelBaud(isPasted, offline, live.baud);
  const bytes = useMemo(() => (pasted && 'bytes' in pasted ? pasted.bytes : merge(streams)), [pasted, streams]);
  // ASCII lines: the terminator override and the reply timeout, read by the parser and the pairing.
  const [asciiTerm, setAsciiTerm] = useState<TermChoice>('auto');
  const [asciiReplyMs, setAsciiReplyMs] = useState(ASCII_REPLY_S * 1000);
  const decoded = useMemo(() => (proto === 'unknown' ? [] : interpret(proto, bytes, baud, { asciiTerm: asciiTerm === 'auto' ? undefined : asciiTerm })), [proto, bytes, baud, asciiTerm]);
  const [tcRate, setTcRate] = useState<TcRate>('25');
  const { packets, timing, replies, visca, pana, rdm, tc, ascii, lens } = useTiming(proto, decoded, bytes, baud, tcRate, isPasted || !!offline ? undefined : live.breaks, asciiReplyMs / 1000);
  const vsLtc = useMemo(() => vsHouseLtc(proto, decoded, isPasted || !!offline ? undefined : live.ltc), [proto, decoded, isPasted, offline, live.ltc]);
  const kinds = useMemo(() => [...new Set(packets.map((p) => p.kind))], [packets]);
  // A kind picked for one protocol may not occur in the next one: fall back to all, not to an empty list.
  const want = kinds.includes(kind as PacketKind) ? kind : 'all';
  const shown = useMemo(() => packets.filter((p) => want === 'all' || p.kind === want).slice(-MAX_ROWS), [packets, want]);
  const info = PROTOCOLS.find((p) => p.id === proto);

  return (
    <Panel
      title="Protocol"
      right={
        <div className="flex flex-wrap items-center gap-2">
          <Select label="Protocol" value={proto} options={CHOICES} onChange={setProto} />
          {proto === 'unknown' && !baud && <Select label="Baud" value={pickBaud} options={BAUDS} onChange={setPickBaud} />}
          {info && <Select
            label="Kind filter"
            value={want}
            options={[{ id: 'all' as const, label: 'All kinds' }, ...kinds.map((k) => ({ id: k, label: k }))]}
            onChange={setKind}
          />}
        </div>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <input
            aria-label="Paste hex"
            value={paste}
            onChange={(e) => setPaste(e.target.value)}
            placeholder="Paste hex to test offline, e.g. 20 01 21 | 20 02 22 (| = next telegram, BRK = DMX break, FE! = framing error)"
            className="min-w-0 flex-1 rounded-md border border-border bg-canvas px-2 py-1 font-mono text-xs text-fg"
          />
          <Status pasted={!!pasted} offline={!!offline} bytes={bytes.length} lines={streams.length} info={info} baud={baud} packets={packets} />
          <Btn
            onClick={() => io.download(`packets-${proto}-${Date.now()}.csv`, new Blob([packetsCsv(packets, want)], { type: 'text/csv' }))}
            disabled={!packets.length} title="Save the decoded packets (following the kind filter) as CSV"
          ><Download size={13} /> Export packets</Btn>
          <CaptureBar
            bytes={bytes} pasted={isPasted} streams={streams} baud={baud} pickBaud={pickBaud} proto={proto} offline={offline} onOpen={open} onClose={close}
          />
        </div>
        {pasted && 'error' in pasted && <p className="text-xs text-danger">{pasted.error}</p>}
        <IdentifyBar
          bytes={bytes} baud={baud} current={proto} onPick={setProto} onDiagnose={isPasted || offline ? undefined : live.onDiagnose}
          noDiagnose={live.onDiagnose && (isPasted || offline) ? NO_DIAGNOSE_TEXT : undefined}
        />
        {info && <HookupGuide id={info.id} />}
        {info && <SetupDecoderButton id={proto} label={info.label} baud={baud} />}

        {!info && <ExploreSection bytes={bytes} baud={baud ?? pickBaud} />}
        {info && <PacketTable shown={shown} />}
        {proto === 'sony9' && <SonyDeckLine packets={packets} pairs={timing?.pairs} />}
        <SonyTimingLine timing={timing} />
        <SonyTimingLine timing={lens} limits={B4LENS_LIMITS} />
        <ReplyCheckLine check={replies} />
        <SonyTcLine track={tc} rate={tcRate} onRate={setTcRate} />
        <SonyLtcLine result={vsLtc} note={live.ltc?.note ?? null} />
        <ViscaTimingLine timing={visca} />
        <PanaTimingLine timing={pana} />
        {packets.length > shown.length && want === 'all' && <p className="text-[11px] text-muted">Showing the newest {MAX_ROWS} of {packets.length}.</p>}

        {proto === 'dmx' && <DmxGrid packets={packets} />}
        {proto === 'dmx' && <RdmTable packets={packets} timing={rdm} />}
        {TSL_CHOICES.has(proto) && <TslTable packets={packets} />}
        {proto === 'visca' && <ViscaTable packets={packets} />}
        {proto === 'panaptz' && <PanaPtzTable packets={packets} />}
        {(proto === 'pelcod' || proto === 'pelcop') && <PelcoTable packets={packets} />}
        {proto === 'probel' && <ProbelTable packets={packets} />}
        {proto === 'lanc' && <LancTable packets={packets} />}
        {proto === 'ascii' && <AsciiTable bytes={bytes} baud={baud} timing={ascii} term={asciiTerm} onTerm={setAsciiTerm} replyMs={asciiReplyMs} onReplyMs={setAsciiReplyMs} />}
        {proto === 'midi' && <MidiTable packets={packets} />}
      </div>
    </Panel>
  );
});

// What the panel is reading: the source, the line rate and, for a decoder, the packet counts.
function Status({ pasted, offline, bytes, lines, info, baud, packets }: {
  pasted: boolean; offline: boolean; bytes: number; lines: number; info?: (typeof PROTOCOLS)[number]; baud?: number; packets: Packet[];
}) {
  const bad = packets.filter((p) => p.check === 'bad').length;
  return (
    <span className="text-muted">
      {pasted ? 'pasted bytes' : `${offline ? 'offline capture: ' : ''}${bytes} bytes, ${lines} line${lines === 1 ? '' : 's'}`}
      {info && <>{' · '}{rateText(info, baud)}
      {' · '}{packets.length} packets{bad > 0 && <span className="text-danger"> · {bad} bad</span>}</>}
    </span>
  );
}

// Save the bytes on screen with their times, or open a saved capture (or a device decoder CSV) in
// place of the live lines: the timing checks then run offline. Firmware goes into the file as a
// note on where it came from.
function CaptureBar({ bytes, pasted, streams, baud, pickBaud, proto, offline, onOpen, onClose }: {
  bytes: SerialByte[]; pasted: boolean; streams: Stream[]; baud?: number; pickBaud: number; proto: ProtoChoice; offline: Offline | null;
  onOpen: (c: Offline) => void; onClose: () => void;
}) {
  const firmware = useDev((s) => captureFirmware(s.link, s.caps.install?.version));
  const pick = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  const save = () => {
    // The rate the lines are known to run at: their own, or the workbench pick it split telegrams by.
    const info = PROTOCOLS.find((p) => p.id === proto);
    const lines = captureLines({ pasted, lines: streams.map((s) => s.line), baud: baud ?? (info ? undefined : pickBaud), frame: info?.frame });
    const meta = { created: new Date().toISOString(), firmware, protocol: proto, lines };
    io.download(`bytes-${proto}-${Date.now()}.json`, new Blob([toCapture(bytes, meta)], { type: 'application/json' }));
  };
  const load = (text: string, name: string) => {
    const c = openCapture(text, name);
    setError('error' in c ? c.error : '');
    if (!('error' in c)) onOpen(c);
  };
  const open = async (file: File | undefined) => {
    if (file) load(await file.text(), file.name);
  };
  const example = (name: string) => {
    const ex = EXAMPLES.find((e) => e.name === name);
    if (ex) load(ex.text, ex.name);
  };
  return (
    <>
      <Btn onClick={save} disabled={!bytes.length} title="Save these bytes with their times as JSON, to check the timing again offline"><Download size={13} /> Save capture</Btn>
      <Btn onClick={() => pick.current?.click()} title="Open a saved capture or a device decoder CSV in place of the live lines"><FolderOpen size={13} /> Open capture…</Btn>
      <input
        ref={pick} type="file" accept=".json,.csv" className="hidden" aria-label="Capture file"
        onChange={(e) => { void open(e.target.files?.[0]); e.target.value = ''; }}
      />
      {/* Stays on its placeholder: picking the same example again reopens it. */}
      <Select label="Examples" value="" options={[{ id: '', label: 'Examples…' }, ...EXAMPLES.map((e) => ({ id: e.name, label: e.name }))]} onChange={example} />
      {offline && (
        <span className="inline-flex items-center gap-1 rounded border border-amber/40 bg-amber/10 px-1.5 py-0.5 text-amber">
          Offline capture: {offline.name}
          <button onClick={onClose} title="Close the capture and return to the live lines" className="inline-flex items-center"><X size={12} /> Close</button>
        </span>
      )}
      {error && <p className="basis-full text-xs text-danger">{error}</p>}
    </>
  );
}

// The opened capture, and what opening one does: its protocol becomes the panel's choice when the
// panel has a decoder (or the workbench) for it.
function useOffline(setProto: (p: ProtoChoice) => void) {
  const [offline, setOffline] = useState<Offline | null>(null);
  const open = (c: Offline) => {
    setOffline(c);
    const known = CHOICES.find((x) => x.id === c.protocol);
    if (known) setProto(known.id);
  };
  return { offline, open, close: () => setOffline(null) };
}

// The decoded packets, newest last.
function PacketTable({ shown }: { shown: Packet[] }) {
  return (
    <div className="max-h-[360px] overflow-auto rounded-md border border-border">
      <table className="w-full text-left text-xs">
        <thead className="sticky top-0 bg-surface text-muted">
          <tr>{['Time', 'Line', 'Bytes', 'Name', 'Detail', 'Check'].map((h) => <th key={h} className="px-2 py-1 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>
          {shown.map((p, i) => (
            <tr key={i} className="border-t border-border align-top">
              <td className="px-2 py-1 font-mono whitespace-nowrap text-muted tabular-nums">{fmtT(p.t)}</td>
              <td className="px-2 py-1 whitespace-nowrap text-muted">{p.line}</td>
              <td className="px-2 py-1 font-mono break-all text-fg">{hexOf(p.bytes)}</td>
              <td className="px-2 py-1 whitespace-nowrap text-fg">{p.name}<span className="ml-1 text-[10px] text-muted">{p.kind}</span></td>
              <td className="px-2 py-1 text-fg" title={p.info ?? p.detail}>{p.detail}</td>
              <td className="px-2 py-1">
                <span title={p.err} className={clsx('rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold', CHECK_BADGE[p.check].cls)}>{CHECK_BADGE[p.check].text}</span>
                {p.err && <div className="mt-0.5 text-[10px] text-danger">{p.err}</div>}
              </td>
            </tr>
          ))}
          {!shown.length && (
            <tr><td colSpan={6} className="px-2 py-3 text-center text-muted">No packets. Decode a serial line, or paste hex above.</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

// Sony 9-pin: reply time and byte gaps against the protocol's limits, timecode continuity at the
// chosen rate, then each reply's type and length against its command (last, so timecodeTrack still
// reads a wrong-type time reply as the time it carries); VISCA: ACK and Completion per camera; RDM: responder turnaround; ASCII: each command's reply within asciiReplyS. All marked in the Detail column. Other
// protocols pass through with no timing. A hook, so the panel stays one flat list of steps.
function useTiming(proto: ProtoChoice, decoded: Packet[], bytes: SerialByte[], baud: number | undefined, tcRate: TcRate, breaks: RdmBreak[] | undefined, asciiReplyS: number) {
  return useMemo(() => {
    const timing = proto === 'sony9' ? sonyTiming(decoded, bytes, baud) : null;
    const rate = TC_RATES.find((r) => r.id === tcRate) ?? TC_RATES[1];
    const tc = timing ? timecodeTrack(timing.packets, rate.fps, rate.df) : null;
    const lens = proto === 'b4lens' ? sonyTiming(decoded, bytes, baud, B4LENS_LIMITS) : null;
    const replies = timing ? sonyReplyCheck(timing, tc?.packets) : null;
    const visca = proto === 'visca' ? viscaTiming(decoded, bytes, baud) : null;
    const pana = proto === 'panaptz' ? panaPtzTiming(decoded, bytes, baud) : null;
    const rdm = proto === 'dmx' ? rdmTiming(decoded, bytes, breaks) : null;
    const ascii = proto === 'ascii' ? asciiPairing(decoded, bytes, { replyS: asciiReplyS, baud }) : null;
    return { packets: replies?.packets ?? visca?.packets ?? pana?.packets ?? rdm?.packets ?? ascii?.packets ?? lens?.packets ?? decoded, timing, lens, replies, visca, pana, rdm, tc, ascii };
  }, [proto, decoded, bytes, baud, tcRate, breaks, asciiReplyS]);
}

// The deck's time replies against house LTC, live records only: pasted hex and captures carry no LTC.
const vsHouseLtc = (proto: ProtoChoice, decoded: Packet[], ltc?: HouseLtc) =>
  (proto === 'sony9' && ltc ? sonyVsLtc(decoded, ltc.frames, ltc.fps, ltc.df) : null);

// Sony 9-pin reply timing in one line, or why it cannot be measured. Anything over a limit is red.
// The lens link (b4lens) shares it with its own limits.
function SonyTimingLine({ timing, limits }: { timing: SonyTiming | null; limits?: LinkLimits }) {
  if (!timing) return null;
  const s = timing.summary;
  const bad = !!s && (s.late > 0 || s.missing > 0 || s.gapsOver > 0);
  return <p className={clsx('text-xs', bad ? 'text-danger' : 'text-muted')}>{timingLine(timing, limits)}</p>;
}

// Sony 9-pin replies against their commands; nothing when the timing could not pair. A wrong one is red.
function ReplyCheckLine({ check }: { check: ReplyCheck | null }) {
  const text = check ? replyCheckLine(check.summary) : '';
  if (!check || !text) return null;
  return <p className={clsx('text-xs', replyCheckBad(check.summary) ? 'text-danger' : 'text-muted')}>{text}</p>;
}

// VISCA reply timing per camera, or why it cannot be measured. A missing reply or an error is red.
function ViscaTimingLine({ timing }: { timing: ViscaTiming | null }) {
  const text = timing ? viscaTimingLine(timing) : '';
  if (!timing || !text) return null;
  return <p className={clsx('text-xs', viscaTimingBad(timing) ? 'text-danger' : 'text-muted')}>{text}</p>;
}

// Panasonic PTZ reply timing, or why it cannot be measured. A missing reply or an error is red.
function PanaTimingLine({ timing }: { timing: PanaTiming | null }) {
  const text = timing ? panaTimingLine(timing) : '';
  if (!timing || !text) return null;
  return <p className={clsx('text-xs', panaTimingBad(timing) ? 'text-danger' : 'text-muted')}>{text}</p>;
}

// The universe as the last NULL-START packet left it; slots that changed against the packet
// before are highlighted, slots the packet did not carry are dimmed. A click on a slot watches it
// over time (DmxWatch below), up to WATCH_MAX at once; watched slots carry a ring.
function DmxGrid({ packets }: { packets: Packet[] }) {
  const u = useMemo(() => dmxSlots(packets), [packets]);
  const [watch, setWatch] = useState<number[]>([]);
  const [pairs, setPairs] = useState<Set<number>>(() => new Set());
  if (!u) return <p className="text-xs text-muted">No NULL-START (dimmer) packet yet.</p>;
  const toggle = (n: number) => setWatch((w) => (w.includes(n) ? w.filter((x) => x !== n) : w.length < WATCH_MAX ? [...w, n] : w));
  const pair = (n: number, on: boolean) => setPairs((p) => { const q = new Set(p); if (on) q.add(n); else q.delete(n); return q; });
  const full = watch.length >= WATCH_MAX;
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted">
        {u.count} slots · {u.rate === null ? 'refresh rate needs two packets' : `${u.rate.toFixed(1)} packets/s`} · {u.changed.size} changed
        {full && ` · watching ${WATCH_MAX}, the most at once`}
      </p>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(2.5rem,1fr))] gap-px rounded-md border border-border bg-border">
        {Array.from({ length: 512 }, (_, k) => {
          const on = watch.includes(k + 1);
          return (
            <button
              key={k} type="button" title={`Slot ${k + 1}${on ? ' · watched, click to stop' : full ? '' : ' · click to watch'}`}
              className={clsx('bg-canvas', on && 'relative z-10 ring-2 ring-accent ring-inset')} onClick={() => toggle(k + 1)}
            >
              <div className={clsx('px-1 py-0.5 text-center font-mono leading-tight', u.changed.has(k + 1) && 'bg-amber/20', k >= u.count && 'opacity-30')}>
                <div className="text-[9px] text-muted">{k + 1}</div>
                <div className="text-[11px] text-fg tabular-nums">{k < u.count ? u.slots[k] : '–'}</div>
              </div>
            </button>
          );
        })}
      </div>
      <DmxWatch packets={packets} slots={watch} pairs={pairs} onPair={pair} onRemove={toggle} />
    </div>
  );
}

// What each UMD shows after the packets so far; rows whose state changed lately are highlighted.
// memo: the packet list re-renders on every filter change, the state only on new packets.
const TslTable = memo(function TslTable({ packets }: { packets: Packet[] }) {
  const rows = useMemo(() => tslState(packets), [packets]);
  if (!rows) return <p className="text-xs text-muted">No valid TSL display packet yet.</p>;
  const recent = rows.filter((r) => r.recent).length;
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted">{rows.length} display{rows.length === 1 ? '' : 's'} · {recent} changed recently</p>
      <div className="max-h-[360px] overflow-auto rounded-md border border-border">
        <table className="w-full text-left text-xs">
          <thead className="sticky top-0 bg-surface text-muted">
            <tr>{['Address', 'Tally', 'Text', 'Brightness', 'Last change', 'Changes'].map((h) => <th key={h} className="px-2 py-1 font-medium">{h}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className={clsx('border-t border-border align-top', r.recent && 'bg-amber/20')}>
                <td className="px-2 py-1 whitespace-nowrap text-fg" title={r.version}>{r.label}</td>
                <td className="px-2 py-1 text-fg">{tallyText(r)}</td>
                <td className="px-2 py-1 font-mono whitespace-pre text-fg">{r.text}</td>
                <td className="px-2 py-1 text-fg tabular-nums">{r.brightness}</td>
                <td className="px-2 py-1 font-mono whitespace-nowrap text-muted tabular-nums" title={`last seen ${fmtT(r.lastSeenT)}`}>{fmtT(r.lastChangeT)}</td>
                <td className="px-2 py-1 text-fg tabular-nums">{r.changes}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
});

// Pinout and probe placement for the chosen protocol, with the fixed ground warning (#13).
function HookupGuide({ id }: { id: keyof typeof HOOKUPS }) {
  const h = HOOKUPS[id];
  return (
    <details className="rounded-md border border-border bg-panel px-3 py-2 text-xs">
      <summary className="cursor-pointer text-muted">Hookup: {h.connector}</summary>
      <p className="mt-2 rounded border border-danger/40 bg-danger/10 px-2 py-1 text-danger">{HOOKUP_WARNING}</p>
      <table className="mt-2 w-full text-left">
        <thead className="text-muted"><tr><th className="pr-3">Pin</th><th className="pr-3">Signal</th><th>Probe</th></tr></thead>
        <tbody>{h.pins.map((p) => <tr key={p.pin + p.signal}><td className="pr-3 whitespace-nowrap">{p.pin}</td><td className="pr-3">{p.signal}</td><td>{p.probe}</td></tr>)}</tbody>
      </table>
      <p className="mt-2 text-muted">{h.note}</p>
    </details>
  );
}
