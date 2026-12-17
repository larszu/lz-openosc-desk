// The instrument's decoder (Analyze -> Decoder): polls its state and result, fetches the event CSV once
// per new result, exports it. Two firmware paths: 0.21.19 refuses every DEC: setting but SAVE (-113),
// so there the decoder is set up on its own menu and this module only reads; firmware with the setter
// (bve/OpenOSC a9afd46) is set up from here too (applySetup). Which one runs is probed, not read from
// the version: lz builds report the same version as the official ones.
import { sleep } from '../link';
import { isTerminal, parseDecodeCsv, parseDecodeResult, resultKey, saveState, type DecodeCsv, type DecodeResult } from '../decode/devcsv';
import {
  asProtocol, SETUP_DEFAULTS, errorCode, parseSetupReplies, presetEdits, probeSupports, setupCommands, setupError, setupQueries, validateSetup,
  type DecEdits, type DecProtocol, type DecSettings, type Preset,
} from '../decode/setup';
import { alive, ctl, download, errText, fail, get, link, set } from './core';

// on: DEC:STAT?, null when the device has no decoder report (it answered NAN). raw: the CSV exactly as
// the device sent it, for export. csvKey: the result the CSV belongs to. setup: whether the firmware
// takes DEC: settings (null until probed for this connection); settings: the last read of them.
export const decodeData = {
  on: null as boolean | null, unavailable: false, protocol: '', result: null as DecodeResult | null,
  csv: null as DecodeCsv | null, raw: '', csvKey: '', error: '', version: 0,
  setup: null as boolean | null, settings: null as DecSettings | null,
};
const POLL_MS = 1000;
// DEC:DATA? waits for the export up to 3 s (scpi/decode.cpp deadline) before the block starts.
const DATA_MS = 5000;
const dec = new TextDecoder();

function bump() {
  decodeData.version++;
  set({ decodeRev: decodeData.version });
}

const switched = (on: boolean | null, prot: string) => on !== decodeData.on || prot !== decodeData.protocol;

// *CLS: DEC:RES? answers NAN and queues -230 while there is no result; don't let the queue fill.
// A switch or settings hash that moved under the app (the instrument's menu) is read again.
async function poll() {
  const [stat, prot, res] = await link.texts(['DEC:STAT?', 'DEC:PROT?', 'DEC:RES?', '*CLS']);
  const on = stat === 'NAN' ? null : stat === '1';
  const result = parseDecodeResult(res);
  const changed = switched(on, prot) || (stat === 'NAN') !== decodeData.unavailable || JSON.stringify(result) !== JSON.stringify(decodeData.result);
  const moved = switched(on, prot) || result?.settingsHash !== decodeData.result?.settingsHash;
  Object.assign(decodeData, { on, unavailable: stat === 'NAN', protocol: prot, result });
  if (moved && decodeData.setup) await readSetup();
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
  Object.assign(decodeData, { on: null, unavailable: false, protocol: '', result: null, csv: null, raw: '', csvKey: '', error: '' });
  bump();
  while (alive(id)) {
    try {
      await ensureSetupProbe();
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
  if (await ctl(['DEC:SAVE'], SAVE_MS)) return '';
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

// ---------------------------------------------------------------- setup (DEC:* writes)

// The probe is per connection: a new *IDN? read (connect, profile switch) is a new object in the store.
let probedFor: unknown = null;
let probing: Promise<void> | null = null;

// DEC:UART:BAUD? is side-effect free on both firmwares; *CLS drops the -113 that 0.21.19 queues.
// A probe that times out leaves setup unknown, to be asked again.
async function probeSetup(): Promise<boolean | null> {
  const idn = get().idn;
  try {
    const [baud] = await link.texts(['DEC:UART:BAUD?', 'SYST:ERR?', '*CLS']);
    probedFor = idn;
    decodeData.setup = probeSupports(baud);
    decodeData.settings = null;
    if (decodeData.setup) await readSetup();
  } catch {
    decodeData.setup = null;
  }
  bump();
  return decodeData.setup;
}

// Probes once per connection, also when the decoder view, a protocol panel and an agent ask together.
export function ensureSetupProbe(): Promise<void> {
  const idn = get().idn;
  if (probedFor === idn && decodeData.setup !== null) return Promise.resolve();
  // Another connection: what the last firmware answered says nothing about this one, so the setup form
  // and the "Set up decoder" buttons hide until it is probed.
  if (probedFor !== idn && decodeData.setup !== null) { Object.assign(decodeData, { setup: null, settings: null }); bump(); }
  if (link.closed || get().profile !== 'DS1052') return Promise.resolve();
  probing ??= probeSetup().then(() => undefined).finally(() => { probing = null; });
  return probing;
}

// The switch and the settings of a protocol (the active one by default) onto the last read.
export async function readSetup(protocol?: DecProtocol | null): Promise<DecSettings> {
  const base = decodeData.settings ?? SETUP_DEFAULTS;
  const p = protocol !== undefined ? protocol : (asProtocol(await link.q('DEC:PROT?')) ?? base.protocol);
  const qs = setupQueries(p);
  const read = parseSetupReplies(base, qs, await link.texts([...qs, '*CLS']));
  // A protocol asked for while the decoder is off stays the one shown: DEC:PROT? cannot say it.
  decodeData.settings = protocol && !read.on ? { ...read, protocol } : read;
  bump();
  return decodeData.settings;
}

export type SetupReport = {
  sent: string[]; // every line, exactly as it went out
  commands: string[]; // the DEC: settings among them
  refused: { command: string; code: number; text: string } | null;
  invalid: string[]; // caught before sending: nothing was sent
  readback: DecSettings | null;
};

// Applies edits onto what the device holds now (read first, so only real changes go out), one command
// at a time with its error, stopping at the first refusal: the protocol goes last, so a refused framing
// never switches the decoder on. The settings are read back afterwards.
export async function applySetup(edits: DecEdits): Promise<SetupReport> {
  const report: SetupReport = { sent: [], commands: [], refused: null, invalid: [], readback: null };
  // Never on the last connection's answer: a button rendered before a reconnect must not write blind.
  await ensureSetupProbe();
  if (!decodeData.setup) throw new Error('this firmware does not take decoder settings over SCPI (set it up on Analyze -> Decoder)');
  const cur = await readSetup(edits.protocol ?? undefined);
  const next: DecSettings = { ...cur, ...edits };
  report.invalid = validateSetup(next);
  if (report.invalid.length) return report;
  report.commands = setupCommands(cur, next);
  if (!report.commands.length) return { ...report, readback: cur };
  await link.tx(async (run) => {
    report.sent.push('*CLS');
    await run(['*CLS']);
    for (const c of report.commands) {
      report.sent.push(c, 'SYST:ERR?');
      const [err] = await run([c, 'SYST:ERR?']);
      const code = errorCode(err.text ?? '');
      if (code !== 0) { report.refused = { command: c, code, text: setupError(code) }; break; }
    }
  });
  report.readback = await readSetup(next.protocol);
  return report;
}

export const applyPreset = (p: Preset) => applySetup(presetEdits(p));
