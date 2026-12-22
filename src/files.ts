// The instrument's /openosc folders over SCPI MMEM (OpenOSC 0.21.9+, firmware docs/SCPI_DESKTOP.md
// "Files", src/scpi/system.cpp): command builders, the catalog reply and its paging, and the file
// formats the Files view previews (capture CSV: data/csv.cpp; DMM session: docs/DMM_SESSION_LOGGING.md).
import type { Frame } from './dsp';

export const FOLDERS = [
  { id: 'SCREENSHOTS', label: 'Screenshots', why: 'Screens saved on the instrument (PNG; BMP from older firmware)' },
  { id: 'LOGS', label: 'Logs', why: 'DMM session logs (SES*.CSV) and per-packet DMM logs (DMM*.CSV)' },
  { id: 'CAPTURES', label: 'Captures', why: 'Waveforms saved from Analyze: CSV or RAW, gzip-compressed on current firmware' },
  { id: 'DECODE', label: 'Decode', why: 'Decoder results saved with DEC:SAVE or on the instrument' },
  { id: 'FRA', label: 'FRA', why: 'Frequency response sweeps run on the instrument' },
] as const;
export type Folder = (typeof FOLDERS)[number]['id'];

export type FileEntry = { name: string; bytes: number };
export type Catalog = { total: number; count: number; entries: FileEntry[] };

// A name goes inside "…" and after FOLDER/: a quote would end the argument early and a slash would
// reach outside the folder. A '?' would make the link wait for a reply MMEM:DEL never sends (every line
// holding one gets an answer, link.ts batch). The firmware's own (FAT) names never hold any of them.
function checkName(name: string) {
  if (!name || /["/\\?\r\n]/.test(name)) throw new Error(`Bad file name: ${JSON.stringify(name)}`);
}
function checkFolder(folder: string) {
  if (!FOLDERS.some((f) => f.id === folder)) throw new Error(`Unknown folder: ${folder}`);
}

export function catQuery(folder: Folder, start = 0) {
  checkFolder(folder);
  if (!Number.isInteger(start) || start < 0) throw new Error(`Bad catalog start: ${start}`);
  return `MMEM:CAT? "${folder}",${start}`;
}
const path = (folder: Folder, name: string) => { checkFolder(folder); checkName(name); return `"${folder}/${name}"`; };
export const dataQuery = (folder: Folder, name: string) => `MMEM:DATA? ${path(folder, name)}`;
export const delCmd = (folder: Folder, name: string) => `MMEM:DEL ${path(folder, name)}`;

// Comma-separated fields; a quoted one may hold commas ("" inside it is tolerated as a quote, though
// the firmware never sends one). Null on an unterminated quote or text glued to a quoted field.
const FIELD = /\s*(?:"((?:[^"]|"")*)"|([^,"]*?))\s*(,|$)/y;
function fields(text: string): { v: string; quoted: boolean }[] | null {
  const out: { v: string; quoted: boolean }[] = [];
  FIELD.lastIndex = 0;
  for (;;) {
    const at = FIELD.lastIndex, m = FIELD.exec(text);
    if (!m || FIELD.lastIndex === at) return null;
    out.push(m[1] !== undefined ? { v: m[1].replaceAll('""', '"'), quoted: true } : { v: m[2], quoted: false });
    if (m[3] !== ',') return out;
  }
}

const isCount = (s: string) => /^\d+$/.test(s);

// `total,count` then `count` pairs `"name",bytes`.
export function parseCatalog(text: string): Catalog | { error: string } {
  const f = fields(text.trim());
  const bad = (why: string) => ({ error: `MMEM:CAT? reply ${JSON.stringify(text.slice(0, 80))}: ${why}` });
  if (!f || f.length < 2 || f[0].quoted || f[1].quoted || !isCount(f[0].v) || !isCount(f[1].v)) return bad('expected total,count');
  const total = Number(f[0].v), count = Number(f[1].v);
  if (f.length !== 2 + 2 * count) return bad(`${count} entries announced, ${(f.length - 2) / 2} sent`);
  const entries: FileEntry[] = [];
  for (let i = 2; i < f.length; i += 2) {
    if (!f[i].quoted || f[i + 1].quoted || !isCount(f[i + 1].v)) return bad(`entry ${(i - 2) / 2} is not "name",bytes`);
    entries.push({ name: f[i].v, bytes: Number(f[i + 1].v) });
  }
  return { total, count, entries };
}

// The next page's start, or null when the folder is read. A page of zero entries before the end is
// one name too long for a reply (the firmware queued -223): skip that one entry.
export function nextStart(start: number, count: number, total: number): number | null {
  const next = count === 0 ? start + 1 : start + count;
  return next >= total ? null : next;
}
// Zero entries before the end: SYST:ERR? then answers -223, which is that skip, not a failure.
export const skippedName = (start: number, count: number, total: number) => count === 0 && start < total;

export type FileKind = 'png' | 'bmp' | 'scope-csv' | 'scope-csv-gz' | 'raw-gz' | 'raw' | 'dmm-session' | 'dmm-packets' | 'decode-csv' | 'bode-csv' | 'other';

// By the firmware's naming: CAPnnnnn.CSV(.GZ)/.RAW(.GZ), SESnnnnn.CSV (.TMP while unfinished), DMMnnnnn.CSV.
export function fileKind(name: string, folder?: Folder): FileKind {
  const n = name.toUpperCase();
  if (n.endsWith('.PNG')) return 'png';
  if (n.endsWith('.BMP')) return 'bmp';
  if (/^CAP.*\.CSV\.GZ$/.test(n)) return 'scope-csv-gz';
  if (/^CAP.*\.CSV$/.test(n)) return 'scope-csv';
  if (n.endsWith('.RAW.GZ')) return 'raw-gz';
  if (n.endsWith('.RAW')) return 'raw';
  if (/^SES.*\.(CSV|TMP)$/.test(n)) return 'dmm-session';
  if (/^DMM.*\.CSV$/.test(n)) return 'dmm-packets';
  if (folder === 'DECODE' && n.endsWith('.CSV')) return 'decode-csv';
  if (folder === 'FRA' && n.endsWith('.CSV')) return 'bode-csv';
  return 'other';
}

export function fmtBytes(n: number): string {
  if (n < 1000) return `${n} B`;
  if (n < 1e6) return `${+(n / 1e3).toPrecision(3)} kB`;
  return `${+(n / 1e6).toPrecision(3)} MB`;
}

// "# a=1,b=2" → {a: '1', b: '2'}; "# ch1: a=1" → {a: '1'} under "ch1".
function keyValues(line: string, into: Record<string, string>) {
  for (const part of line.split(',')) {
    const eq = part.indexOf('=');
    if (eq > 0) into[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
}

// Leading # lines (meta, channel lines by their "chN:" prefix) and where the column row is.
function header(lines: string[]) {
  const meta: Record<string, string> = {}, sub: Record<string, Record<string, string>> = {};
  let at = 0;
  for (; at < lines.length && lines[at].startsWith('#'); at++) {
    const text = lines[at].slice(1).trim(), m = text.match(/^(\w+):\s*(.*)$/);
    if (m) keyValues(m[2], (sub[m[1]] ??= {}));
    else keyValues(text, meta);
  }
  return { meta, sub, at };
}

export const SCOPE_MAGIC = '# OpenOSC CSV 1';
const SCOPE_COLUMNS = 'index,time_seconds,ch1_code,ch2_code,ch1_volts,ch2_volts';

// A capture CSV as frames for the plot: one per channel that is enabled and has volts (a channel
// without calibration, or CH2 of an interleaved CH1 record, leaves its cells empty).
export function parseDeviceScopeCsv(text: string): Frame[] {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== SCOPE_MAGIC) throw new Error(`Not an OpenOSC capture CSV: expected "${SCOPE_MAGIC}" on the first line`);
  const { meta, sub, at } = header(lines);
  if (lines[at]?.trim() !== SCOPE_COLUMNS) throw new Error(`Unexpected capture CSV columns: ${lines[at] ?? '(none)'}`);
  const xinc = sampleTime(meta.sample_rate);
  const xorig = meta.triggered === '1' ? -Number(meta.trigger_index ?? 0) * xinc : 0;
  const rows = lines.slice(at + 1).filter((l) => l.trim() !== '').map((l) => l.split(','));
  const frames: Frame[] = [];
  for (const ch of [0, 1] as const) {
    const volts = sub[`ch${ch + 1}`]?.enabled === '1' ? column(rows, 4 + ch) : null;
    if (volts) frames.push({ ch, seq: Number(meta.sequence ?? 0), xinc, xorig, volts });
  }
  return frames;
}

// "NUM/DEN" samples per second → seconds per sample.
function sampleTime(rate: string | undefined) {
  const [num, den] = (rate ?? '').split('/').map(Number);
  if (!(num > 0) || !(den > 0)) throw new Error(`Capture CSV without a sample rate: ${rate ?? '(none)'}`);
  return den / num;
}

// A volts column; null when every cell is empty. An empty cell among values is NaN.
function column(rows: string[][], i: number): Float32Array | null {
  const out = new Float32Array(rows.length);
  let any = false;
  rows.forEach((r, k) => { out[k] = r[i] ? Number(r[i]) : NaN; any ||= !!r[i]; });
  return any ? out : null;
}

type SessionRow = {
  index: number; startS: number; endS: number; status: string; trigger: string; readings: number;
  first: number | null; last: number | null; min: number | null; max: number | null; avg: number | null; overloads: number;
};
export type DmmSession = { meta: Record<string, string>; rows: SessionRow[]; summary: Record<string, string> | null; finished: boolean; skipped: number };

const SESSION_MAGIC = '# OpenOSC DMM session';
const SESSION_COLUMNS = 'index,start_s,end_s,status,trigger,readings,first,last,min,max,avg,overloads';
const value = (s: string | undefined) => (s === undefined || s.trim() === '' ? null : Number(s));

// A DMM session log. Without the closing "# end=…" line the session is unfinished (still running, or
// cut short); a row that does not parse is skipped and counted, as the instrument's own viewer does.
export function parseSessionCsv(text: string): DmmSession {
  const lines = text.split(/\r?\n/);
  if (!lines[0]?.startsWith(SESSION_MAGIC)) throw new Error(`Not an OpenOSC DMM session: expected "${SESSION_MAGIC} 1" on the first line`);
  const { meta, at } = header(lines);
  if (lines[at]?.trim() !== SESSION_COLUMNS) throw new Error(`Unexpected session columns: ${lines[at] ?? '(none)'}`);
  const rows: SessionRow[] = [];
  let summary: Record<string, string> | null = null, skipped = 0;
  for (const line of lines.slice(at + 1)) {
    if (line.startsWith('# end=')) { keyValues(line.slice(1), (summary = {})); continue; }
    if (line.trim() === '' || line.startsWith('#')) continue;
    const c = line.split(',');
    const row = {
      index: Number(c[0]), startS: Number(c[1]), endS: Number(c[2]), status: c[3] ?? '', trigger: c[4] ?? '', readings: Number(c[5]),
      first: value(c[6]), last: value(c[7]), min: value(c[8]), max: value(c[9]), avg: value(c[10]), overloads: Number(c[11]),
    };
    if (c.length !== 12 || ![row.index, row.startS, row.endS, row.readings, row.overloads].every(Number.isFinite)) skipped++;
    else rows.push(row);
  }
  return { meta, rows, summary, finished: summary !== null, skipped };
}
