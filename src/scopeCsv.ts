// The app's own scope CSV, both ways: the export (io/scope.ts exportScope) and its reader (reference waveforms).
import { t } from './i18n';
import type { Frame, Refs } from './frame';

const REF_COLS = ['CH1_V', 'CH2_V'];

// In parts of CSV_ROWS rows, each joined as it is made: one join of every row took 0.53 s and +74 MB for 512K samples
// × 2 channels, these parts 0.31 s and +45 MB (Node). Appending rows to one string per part was worse (+117 MB).
const CSV_ROWS = 16384;
export function* scopeCsvParts(got: Frame[]) {
  const n = Math.min(...got.map((f) => f.volts.length)), f0 = got[0], rows: string[] = [];
  yield `time_s,${got.map((f) => REF_COLS[f.ch]).join(',')}\n`;
  for (let i0 = 0; i0 < n; i0 += CSV_ROWS) {
    rows.length = 0;
    for (let i = i0, end = Math.min(n, i0 + CSV_ROWS); i < end; i++) {
      let row = (f0.xorig + i * f0.xinc).toExponential(6);
      for (const f of got) row += ',' + f.volts[i].toPrecision(5);
      rows.push(row);
    }
    yield rows.join('\n') + '\n';
  }
}

export const scopeCsv = (got: Frame[]) => [...scopeCsvParts(got)].join('');

// The app's own scope CSV (scopeCsvParts: time_s, then CH1_V and/or CH2_V) back into reference frames.
// Every sample kept (512K a channel: 2 MB): at fast timebases the record is ~1000 screens, so buckets spread over all
// of it left a 10 MHz square only noise at the timebase it was taken (owner bench 0.39.0). Drawing reads only the
// points on screen.
export function refsFromCsv(text: string): { refs: Refs } | { error: string } {
  const lines = text.split(/\r?\n/);
  while (lines.length && !lines.at(-1)) lines.pop();
  const head = lines[0]?.split(',') ?? [], chs = refColumns(head), n = lines.length - 1;
  if (!chs) return { error: t('not a scope CSV exported by this app (time_s, CH1_V, CH2_V)') };
  if (n < 2) return { error: t('the file has fewer than two rows') };
  const times = new Float64Array(n), cols = chs.map(() => new Float32Array(n));
  for (let r = 0; r < n; r++) {
    const bad = readRow(lines[r + 1], r, head.length, times, cols);
    if (bad) return { error: t('row {row}: {problem}', { row: r + 2, problem: bad }) };
  }
  const xinc = (times[n - 1] - times[0]) / (n - 1); // the 7-digit times make one row-to-row difference inexact
  const refs: [Frame | null, Frame | null] = [null, null];
  chs.forEach((ch, i) => { refs[ch] = { ch, seq: 0, xorig: times[0], xinc, volts: cols[i] }; });
  return { refs };
}

// The channel of each column after time_s, or null for any other header.
function refColumns(head: string[]) {
  const chs = head.slice(1).map((h) => REF_COLS.indexOf(h) as 0 | 1 | -1);
  const ok = head[0] === 'time_s' && chs.length > 0 && !chs.includes(-1) && new Set(chs).size === chs.length;
  return ok ? (chs as (0 | 1)[]) : null;
}

function readRow(line: string, r: number, width: number, times: Float64Array, cols: Float32Array[]): string | null {
  const cells = line.split(',');
  if (cells.length !== width) return t('{n} cells, not {width}', { n: cells.length, width });
  for (let c = 0; c < width; c++) {
    const v = Number(cells[c]);
    if (cells[c] === '' || !Number.isFinite(v)) return t('"{value}" is not a number', { value: cells[c] });
    if (c) cols[c - 1][r] = v;
    else times[r] = v;
  }
  return null;
}
