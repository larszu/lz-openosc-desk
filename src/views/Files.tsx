import { clsx } from 'clsx';
import { Download, FileArchive, Info, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type uPlot from 'uplot';
import { csvBaud, decodeStreams, lineRoles, parseDecodeCsv, type DecodeCsv } from '../decode/devcsv';
import type { Frame } from '../dsp';
import { FW, fwHas } from '../device';
import { fmtTime, fmtVolt } from '../format';
import { fileKind, fmtBytes, FOLDERS, parseDeviceScopeCsv, parseSessionCsv, type FileEntry, type FileKind, type Folder, type Session } from '../files';
import * as io from '../io';
import { axis, legendIn, legendValue, Plot } from '../Plot';
import { useDev } from '../store';
import { Btn, CH_COLOR, Empty, Panel, Seg } from '../ui';
import { ProtocolPanel } from './ProtocolPanel';

const KIND_LABEL: Record<FileKind, string> = {
  png: 'PNG image', bmp: 'BMP image', 'scope-csv': 'Capture CSV', 'scope-csv-gz': 'Capture CSV (gzip)', 'raw-gz': 'Capture RAW (gzip)',
  raw: 'Capture RAW', 'dmm-session': 'DMM session', 'dmm-packets': 'DMM packet log', 'decode-csv': 'Decoder result', 'bode-csv': 'Frequency response', other: 'File',
};
const isGz = (name: string) => name.toUpperCase().endsWith('.GZ');
const text = (b: Uint8Array) => new TextDecoder().decode(b);

// The bytes of the file last read: a preview and its Download share one transfer.
type Held = { folder: Folder; name: string; bytes: Uint8Array };

// Browses /openosc on the instrument (MMEM, both profiles). Nothing is changed on the device except
// by Delete, which asks first.
export function Files() {
  const fw = useDev((s) => s.idn?.fw);
  if (!fwHas(fw, 'desktop')) {
    return <Empty icon={<Info size={18} />} text={`Needs OpenOSC ${FW.desktop} or newer`} sub={`This instrument runs ${fw ?? 'an unknown firmware'}; file access over USB (MMEM) came with ${FW.desktop}.`} />;
  }
  return <Browser />;
}

function Browser() {
  const [folder, setFolder] = useState<Folder>('SCREENSHOTS');
  const [entries, setEntries] = useState<FileEntry[] | null>(null);
  const [listing, setListing] = useState(false);
  const [busy, setBusy] = useState(''); // the name being read, for its spinner
  const [held, setHeld] = useState<Held | null>(null);
  const [picked, setPicked] = useState<FileEntry | null>(null);

  // The folder on screen: a listing that lands after the user picked another folder is dropped, or its
  // names would sit under the new folder's tab and Download/Delete would address FOLDER/name wrongly.
  const shownFolder = useRef(folder);
  shownFolder.current = folder;
  const refresh = useCallback(async () => {
    setListing(true);
    const list = await io.listFolder(folder);
    if (shownFolder.current !== folder) return;
    setEntries(list);
    setListing(false);
  }, [folder]);
  useEffect(() => { setEntries(null); setPicked(null); void refresh(); }, [refresh]);

  const bytesOf = async (e: FileEntry) => {
    if (held?.folder === folder && held.name === e.name) return held.bytes;
    setBusy(e.name);
    const bytes = await io.readFile(folder, e.name, e.bytes);
    setBusy('');
    if (bytes) setHeld({ folder, name: e.name, bytes });
    return bytes;
  };
  const preview = async (e: FileEntry) => {
    setPicked(e);
    if (!(await bytesOf(e))) setPicked(null);
  };
  const save = async (e: FileEntry, unpack: boolean) => {
    const b = await bytesOf(e);
    if (!b) return;
    const out = unpack ? await io.gunzip(b) : b;
    if (out) io.download(unpack ? e.name.slice(0, -3) : e.name, new Blob([out as BlobPart]));
  };
  const remove = async (e: FileEntry) => {
    if (!confirm(`Delete ${folder}/${e.name} (${fmtBytes(e.bytes)}) from the instrument? This cannot be undone.`)) return;
    if (!(await io.deleteFile(folder, e.name))) return;
    if (picked?.name === e.name) setPicked(null);
    if (held?.folder === folder && held.name === e.name) setHeld(null);
    await refresh();
  };

  const info = FOLDERS.find((f) => f.id === folder)!;
  const shown = picked && held?.folder === folder && held.name === picked.name ? held.bytes : null;
  return (
    <div className="space-y-4">
      <Panel
        title="Instrument files"
        right={<Btn onClick={() => void refresh()} disabled={listing}><RefreshCw size={13} className={clsx(listing && 'animate-spin')} /> Refresh</Btn>}
      >
        <Seg value={folder} options={FOLDERS.map((f) => ({ id: f.id, label: f.label, title: f.why }))} onChange={setFolder} className="max-w-full overflow-x-auto" />
        <p className="mt-2 text-xs text-muted">/openosc/{folder}: {info.why}. Files still being written stay hidden until the instrument finishes them.</p>
        <FileTable folder={folder} entries={entries} listing={listing} busy={busy} picked={picked?.name ?? ''} onPreview={(e) => void preview(e)} onSave={(e, u) => void save(e, u)} onDelete={(e) => void remove(e)} />
      </Panel>
      {picked && <Preview folder={folder} entry={picked} bytes={shown} />}
    </div>
  );
}

function FileTable({ folder, entries, listing, busy, picked, onPreview, onSave, onDelete }: {
  folder: Folder; entries: FileEntry[] | null; listing: boolean; busy: string; picked: string;
  onPreview: (e: FileEntry) => void; onSave: (e: FileEntry, unpack: boolean) => void; onDelete: (e: FileEntry) => void;
}) {
  if (!entries) {
    return <p className="mt-3 flex items-center gap-2 text-xs text-muted">{listing ? <><Loader2 size={13} className="animate-spin" /> Reading the folder…</> : 'The folder could not be read.'}</p>;
  }
  if (!entries.length) return <p className="mt-3 text-xs text-muted">No files in /openosc/{folder}.</p>;
  return (
    <div className="mt-3 max-h-[45vh] overflow-auto rounded border border-border">
      <table className="w-full text-left text-xs">
        <thead className="sticky top-0 bg-surface text-muted">
          <tr>{['Name', 'Size', 'Kind', ''].map((h) => <th key={h} className="px-2 py-1 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.name} className={clsx('border-t border-border', picked === e.name && 'bg-accent/10')}>
              <td className="px-2 py-1">
                <button onClick={() => onPreview(e)} disabled={!!busy} className="font-mono text-fg hover:text-accent disabled:opacity-60" title="Read and preview">{e.name}</button>
              </td>
              <td className="px-2 py-1 font-mono whitespace-nowrap tabular-nums">{fmtBytes(e.bytes)}</td>
              <td className="px-2 py-1 whitespace-nowrap text-muted">{KIND_LABEL[fileKind(e.name, folder)]}</td>
              <td className="px-2 py-1">
                <div className="flex justify-end gap-1.5">
                  {busy === e.name && <span className="flex items-center gap-1 text-muted"><Loader2 size={13} className="animate-spin" /> {fmtBytes(e.bytes)}</span>}
                  <Btn onClick={() => onSave(e, false)} disabled={!!busy} title="The file as stored on the instrument"><Download size={13} /> Download</Btn>
                  {isGz(e.name) && <Btn onClick={() => onSave(e, true)} disabled={!!busy} title="Decompressed: the original CSV or RAW"><FileArchive size={13} /> Download unpacked</Btn>}
                  <Btn tone="danger" onClick={() => onDelete(e)} disabled={!!busy} title="Delete from the instrument (asks first)"><Trash2 size={13} /></Btn>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Preview({ folder, entry, bytes }: { folder: Folder; entry: FileEntry; bytes: Uint8Array | null }) {
  const kind = fileKind(entry.name, folder);
  return (
    <Panel title={<>Preview <span className="font-mono font-normal text-muted">{entry.name} · {fmtBytes(entry.bytes)}</span></>}>
      {bytes ? <Body kind={kind} bytes={bytes} /> : <p className="flex items-center gap-2 text-xs text-muted"><Loader2 size={13} className="animate-spin" /> Reading {fmtBytes(entry.bytes)} from the instrument…</p>}
    </Panel>
  );
}

function Body({ kind, bytes }: { kind: FileKind; bytes: Uint8Array }) {
  if (kind === 'png' || kind === 'bmp') return <ImagePreview bytes={bytes} type={`image/${kind}`} />;
  if (kind === 'scope-csv' || kind === 'scope-csv-gz') return <Parsed bytes={bytes} gz={kind === 'scope-csv-gz'} parse={parseDeviceScopeCsv} view={(f) => <CapturePlot frames={f} />} />;
  if (kind === 'dmm-session') return <Parsed bytes={bytes} gz={false} parse={parseSessionCsv} view={(s) => <SessionPreview session={s} />} />;
  if (kind === 'decode-csv') return <Parsed bytes={bytes} gz={false} parse={parseDecodeCsv} view={(c) => <DecodePreview csv={c} />} />;
  if (kind === 'dmm-packets' || kind === 'bode-csv') return <TextPreview text={text(bytes)} />;
  if (kind === 'raw' || kind === 'raw-gz') return <p className="text-xs text-muted">RAW captures have no documented desktop format: download only.</p>;
  return <p className="text-xs text-muted">No preview for this file: download it.</p>;
}

// The file as text (gunzipped first when asked), parsed, then handed to `view`. A file that does not
// parse says why instead of taking the view down.
type Text = { text: string } | { error: string } | null;
function Parsed<T>({ bytes, gz, parse, view }: { bytes: Uint8Array; gz: boolean; parse: (text: string) => T; view: (v: T) => React.ReactNode }) {
  const [t, setT] = useState<Text>(null);
  useEffect(() => {
    if (!gz) { setT({ text: text(bytes) }); return; }
    setT(null);
    void io.gunzip(bytes).then((b) => setT(b ? { text: text(b) } : { error: 'Not a valid gzip file' }));
  }, [bytes, gz]);
  const out = useMemo(() => {
    if (!t || 'error' in t) return t;
    try { return { value: parse(t.text) }; } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
  }, [t, parse]);
  if (!out) return <p className="flex items-center gap-2 text-xs text-muted"><Loader2 size={13} className="animate-spin" /> {gz ? 'Decompressing…' : 'Reading…'}</p>;
  if ('error' in out) return <p className="text-xs text-danger">{out.error}</p>;
  return <>{view(out.value)}</>;
}

// Pixelated like the live screenshot: the instrument's screen is 320×240, scaled up.
function ImagePreview({ bytes, type }: { bytes: Uint8Array; type: string }) {
  const [size, setSize] = useState('');
  const url = useMemo(() => URL.createObjectURL(new Blob([bytes as BlobPart], { type })), [bytes, type]);
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return (
    <div>
      <div className="flex aspect-[4/3] w-[640px] max-w-full items-center justify-center rounded border border-border bg-black">
        <img src={url} alt="Saved instrument screen" onLoad={(e) => setSize(`${e.currentTarget.naturalWidth}×${e.currentTarget.naturalHeight}`)} className="h-full w-full object-contain [image-rendering:pixelated]" />
      </div>
      {size && <p className="mt-1 text-[11px] text-muted">{size}</p>}
    </div>
  );
}

function CapturePlot({ frames }: { frames: Frame[] }) {
  const theme = useDev((s) => s.theme);
  const legend = useRef<HTMLDivElement>(null);
  const opts = useMemo<Omit<uPlot.Options, 'width' | 'height'>>(() => ({
    legend: legendIn(legend),
    cursor: { y: false },
    scales: { x: { time: false } },
    axes: [{ ...axis(), values: (_u, t) => t.map((v) => (v == null ? '' : fmtTime(v))) }, { ...axis(), size: 64, values: (_u, t) => t.map((v) => (v == null ? '' : fmtVolt(v))) }],
    series: [{ value: legendValue(fmtTime) }, ...frames.map((f) => ({ label: `CH${f.ch + 1}`, stroke: CH_COLOR[f.ch], width: 1, value: legendValue(fmtVolt) }))],
  }), [frames, theme]);
  const data = useMemo<uPlot.AlignedData>(() => {
    const n = frames[0]?.volts.length ?? 0, x = new Float64Array(n);
    for (let i = 0; i < n; i++) x[i] = frames[0].xorig + i * frames[0].xinc;
    return [x, ...frames.map((f) => f.volts)] as unknown as uPlot.AlignedData;
  }, [frames]);
  if (!frames.length) return <p className="text-xs text-muted">No channel with volts in this capture (channels off or not calibrated).</p>;
  return (
    <div>
      <div ref={legend} className="head-legend mb-1 font-mono text-xs" />
      <Plot opts={opts} data={data} className="h-[clamp(260px,45vh,520px)]" />
      <p className="mt-1 text-[11px] text-muted">{data[0].length} samples · {fmtTime(frames[0].xinc)} per sample{frames[0].xorig ? ' · 0 s = trigger' : ''}</p>
    </div>
  );
}

const kv = (m: Record<string, string>) => Object.entries(m).map(([k, v]) => `${k}=${v}`).join(' · ');

// The session's trend: each row's average, with its minimum and maximum as dashed lines.
function SessionPreview({ session }: { session: Session }) {
  const theme = useDev((s) => s.theme);
  const unit = session.meta.unit ?? '';
  const opts = useMemo<Omit<uPlot.Options, 'width' | 'height'>>(() => ({
    cursor: { y: false },
    scales: { x: { time: false } },
    axes: [{ ...axis(), values: (_u, t) => t.map((v) => (v == null ? '' : fmtTime(v))) }, { ...axis(), size: 72, values: (_u, t) => t.map((v) => (v == null ? '' : `${+v.toPrecision(4)} ${unit}`)) }],
    series: [
      {},
      { label: 'avg', stroke: CH_COLOR[0], width: 1.5 },
      { label: 'min', stroke: CH_COLOR[0], width: 1, dash: [4, 4] },
      { label: 'max', stroke: CH_COLOR[0], width: 1, dash: [4, 4] },
    ],
  }), [unit, theme]);
  const r = session.rows;
  const data = useMemo<uPlot.AlignedData>(() => [r.map((x) => x.startS), r.map((x) => x.avg), r.map((x) => x.min), r.map((x) => x.max)], [r]);
  return (
    <div className="space-y-2">
      <p className={clsx('text-xs', session.finished ? 'text-muted' : 'text-amber')}>
        {session.finished ? 'Finished' : 'Unfinished: no closing summary (still running, or cut short)'} · {r.length} rows{session.skipped ? ` · ${session.skipped} lines skipped as corrupt` : ''}
      </p>
      {r.length > 0 && <Plot opts={opts} data={data} className="h-[clamp(240px,40vh,460px)]" />}
      <ul className="space-y-0.5 font-mono text-[11px] text-muted">
        <li>{kv(session.meta)}</li>
        {session.summary && <li className="text-fg">{kv(session.summary)}</li>}
      </ul>
    </div>
  );
}

function DecodePreview({ csv: parsed }: { csv: DecodeCsv }) {
  const streams = useMemo(() => decodeStreams(parsed), [parsed]);
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted">{parsed.protocol || 'Decoder'} · {parsed.events.length} events · {lineRoles(parsed.meta).join('; ')}</p>
      <ProtocolPanel streams={streams} baud={csvBaud(parsed)} />
    </div>
  );
}

const TEXT_LINES = 200;
function TextPreview({ text: t }: { text: string }) {
  const lines = t.split(/\r?\n/);
  return (
    <div>
      <pre className="max-h-[50vh] overflow-auto rounded border border-border bg-canvas p-2 font-mono text-[11px] text-fg">{lines.slice(0, TEXT_LINES).join('\n')}</pre>
      {lines.length > TEXT_LINES && <p className="mt-1 text-[11px] text-muted">First {TEXT_LINES} of {lines.length} lines; download for the rest.</p>}
    </div>
  );
}
