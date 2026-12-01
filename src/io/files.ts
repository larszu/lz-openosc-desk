// The instrument's files over SCPI MMEM (OpenOSC 0.21.9+). No loop: every call is one exchange on the
// link's FIFO chain, so it waits behind a scope frame read instead of colliding with it.
import { catQuery, dataQuery, delCmd, type FileEntry, type Folder, nextStart, parseCatalog, skippedName } from '../files';
import { errText, fail, link } from './core';

// -221 "Settings conflict": the instrument holds the file (application/remote/backend.cpp fileDelete):
// a transfer still open, its folder browsed on the instrument (screenshots, saved sessions, Settings >
// Files & USB > Waveforms), or Clear waveforms running.
// Every call still running: leaving the Files view (setMode) or starting a Bode sweep waits for them
// before a loop may use the link again.
let pending: Promise<unknown> = Promise.resolve();
function tracked<T>(job: Promise<T>): Promise<T> {
  pending = Promise.allSettled([pending, job]);
  return job;
}
export const filesIdle = () => pending;

const inUse = (err: string) => (err.startsWith('-221') ? ' (file in use: close the file browser or Waveforms menu on the instrument and retry)' : '');

// Every page with SYST:ERR? behind it: a failed page answers NAN and says why, and a page skipped for a
// name too long for a reply (-223) has its error read, so the queue does not fill up.
export const listFolder = (folder: Folder) => tracked(list(folder));

async function list(folder: Folder): Promise<FileEntry[] | null> {
  const out: FileEntry[] = [];
  try {
    for (let start: number | null = 0; start !== null;) {
      const [reply, err] = await link.texts(['*CLS', catQuery(folder, start), 'SYST:ERR?']);
      const page = parseCatalog(reply);
      if ('error' in page) { fail(`${folder}: ${err.startsWith('0,') ? page.error : err}`); return null; }
      if (!err.startsWith('0,') && !skippedName(start, page.count, page.total)) { fail(`${folder}: ${err}`); return null; }
      out.push(...page.entries);
      start = nextStart(start, page.count, page.total);
    }
    return out;
  } catch (e) {
    if (!link.closed) fail(`Listing ${folder} failed: ${errText(e)}`);
    return null;
  }
}

// ~0.2 s per 100 kB measured for a block over CDC (DEC:DATA?): twice that, plus the file's opening.
const readTimeout = (bytes: number) => 5000 + bytes / 20;

// The file's bytes, or null. A text reply (NAN) instead of a block is an error: SYST:ERR? says which.
export const readFile = (folder: Folder, name: string, bytes: number) => tracked(read(folder, name, bytes));

async function read(folder: Folder, name: string, bytes: number): Promise<Uint8Array | null> {
  try {
    return await link.tx(async (run) => {
      const [r] = await run(['*CLS', dataQuery(folder, name)], readTimeout(bytes));
      if (r.bin) return r.bin;
      const [e] = await run(['SYST:ERR?']);
      fail(`Reading ${name}: ${e.text ?? r.text}${inUse(e.text ?? '')}`);
      return null;
    });
  } catch (e) {
    if (!link.closed) fail(`Reading ${name} failed: ${errText(e)}`);
    return null;
  }
}

// MMEM:DEL has no reply: SYST:ERR? in the same batch is the only answer. The view asks first.
export const deleteFile = (folder: Folder, name: string) => tracked(del(folder, name));

async function del(folder: Folder, name: string): Promise<boolean> {
  try {
    const [err] = await link.texts(['*CLS', delCmd(folder, name), 'SYST:ERR?']);
    if (err.startsWith('0,')) return true;
    fail(`Deleting ${name}: ${err}${inUse(err)}`);
  } catch (e) {
    if (!link.closed) fail(`Deleting ${name} failed: ${errText(e)}`);
  }
  return false;
}

// CAP*.CSV.GZ / .RAW.GZ are plain gzip (firmware docs/SCPI_DESKTOP.md); Chromium and Node decompress it.
// Null for bytes that are not gzip (or cut short).
export async function gunzip(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch (e) {
    const why = errText(e);
    fail(`Decompressing failed: not gzip data, or cut short${why ? ` (${why})` : ''}`);
    return null;
  }
}
