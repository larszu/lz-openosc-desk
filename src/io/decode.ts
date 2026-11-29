// The instrument's decoder (Analyze -> Decoder): polls its state and result, fetches the event CSV once
// per new result, exports it. Read-only: the device refuses every DEC: setting but SAVE (-113), so the
// decoder is set up on its own menu.
import { sleep } from '../link';
import { isTerminal, parseDecodeCsv, parseDecodeResult, resultKey, saveState, type DecodeCsv, type DecodeResult } from '../decode/devcsv';
import { alive, ctl, download, errText, fail, get, link, set } from './core';

// on: DEC:STAT?, null when the device has no decoder report (it answered NAN). raw: the CSV exactly as
// the device sent it, for export. csvKey: the result the CSV belongs to.
export const decodeData = {
  on: null as boolean | null, protocol: '', result: null as DecodeResult | null,
  csv: null as DecodeCsv | null, raw: '', csvKey: '', error: '', version: 0,
};
const POLL_MS = 1000;
// DEC:DATA? waits for the export up to 3 s (scpi/decode.cpp deadline) before the block starts.
const DATA_MS = 5000;
const dec = new TextDecoder();

function bump() {
  decodeData.version++;
  set({ decodeRev: decodeData.version });
}

// *CLS: DEC:RES? answers NAN and queues -230 while there is no result; don't let the queue fill.
async function poll() {
  const [stat, prot, res] = await link.texts(['DEC:STAT?', 'DEC:PROT?', 'DEC:RES?', '*CLS']);
  const on = stat === 'NAN' ? null : stat === '1';
  const result = parseDecodeResult(res);
  const changed = on !== decodeData.on || prot !== decodeData.protocol || JSON.stringify(result) !== JSON.stringify(decodeData.result);
  Object.assign(decodeData, { on, protocol: prot, result });
  // No result (decoder switched off, or no record yet): the last CSV belongs to a record that is gone.
  if (!result && decodeData.csvKey) Object.assign(decodeData, { csv: null, raw: '', csvKey: '', error: '' });
  if (result && isTerminal(result.status) && resultKey(result) !== decodeData.csvKey) {
    // Only a done result has events: the device refuses DEC:DATA? for every other status (-230).
    if (result.status === 'done') await fetchCsv(result);
    else {
      Object.assign(decodeData, { csv: null, raw: '', csvKey: resultKey(result), error: '' });
      bump();
    }
  } else if (changed) bump();
}

// Once per result, also when it fails: a refused export (-230) would otherwise be asked for every pass.
// Only -200 is asked again: the one export is busy (the device's own save), which passes.
async function fetchCsv(result: DecodeResult) {
  decodeData.csvKey = resultKey(result);
  decodeData.error = '';
  try {
    const [r, err] = await link.run(['DEC:DATA?', 'SYST:ERR?', '*CLS'], DATA_MS);
    if (!r.bin && err.text?.startsWith('-200,')) { decodeData.csvKey = ''; return; }
    if (!r.bin) throw new Error(`device answered ${r.text} (${err.text ?? 'no error'})`);
    const raw = dec.decode(r.bin);
    decodeData.csv = parseDecodeCsv(raw);
    decodeData.raw = raw;
  } catch (e) {
    if (link.closed) return;
    decodeData.csv = null;
    decodeData.raw = '';
    decodeData.error = `Could not read the decoder events: ${errText(e)}`;
  }
  bump();
}

export async function decodeLoop(id: number) {
  Object.assign(decodeData, { on: null, protocol: '', result: null, csv: null, raw: '', csvKey: '', error: '' });
  bump();
  while (alive(id)) {
    try {
      await poll();
      set({ stats: `CDC · decoder ${decodeData.protocol || '—'} · ${decodeData.result?.status ?? 'no result'} · errors ${get().errors}` });
    } catch {
      if (link.closed) break;
    }
    await sleep(POLL_MS);
  }
}

export function exportDecodeCsv() {
  const { raw, csv } = decodeData;
  if (!raw || !csv) return;
  download(`DEC-${csv.meta.record_sequence ?? Date.now()}.csv`, new Blob([raw], { type: 'text/csv' }));
}

// DEC:SAVE starts writing the result to /openosc/DECODE in slices of the main loop; DEC:SAVE? says
// BUSY until the file is done, then names it (or the writer's error).
const SAVE_MS = 10000;
export async function saveDecodeOnDevice(): Promise<string> {
  if (!(await ctl(['DEC:SAVE'], SAVE_MS))) return '';
  try {
    for (const end = performance.now() + SAVE_MS; ;) {
      const s = saveState(await link.q('DEC:SAVE?'));
      if (s.state === 'saved') return `Saved on the device as ${s.path}`;
      if (s.state === 'failed') { fail(`DEC:SAVE: ${s.error}`); return ''; }
      if (performance.now() > end) { fail('DEC:SAVE: the device is still writing the file'); return ''; }
      await sleep(200);
    }
  } catch (e) {
    fail(`DEC:SAVE? failed: ${errText(e)}`);
    return '';
  }
}
