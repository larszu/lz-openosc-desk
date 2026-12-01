// Firmware update, the device flows (issue #88). Path A (keyless, firmware with bve/OpenOSC PR #148):
// MMEM:UPL blocks over the open link, then SYST:REC:INST. Path B (0.21.19 and every release so far):
// SYST:REC, and the Electron main process copies the image onto the Recovery USB drive
// (electron/firmware.cjs); the user installs it at the device. The pure parts are in src/firmware/image.ts.
import type { FirmwareChannel as Channel } from '../firmware/channels';
import { crc32, errCode, parseUplEnd, runsImage, uploadLine, uploadPlan, uplError, UPL_CHUNK, updatePath, type Release } from '../firmware/image';
import { matches, sleep, type Run } from '../link';
import { get, link, stopLoop } from './core';
import { connect, enterRecovery, resumeLoop } from './index';

export type StageResult = { volume: string; ejected: boolean; note?: string };
// What electron/preload.cjs exposes; absent in the browser / PWA build.
type FirmwareBridge = {
  releases(channel: Channel): Promise<Release[]>;
  download(url: string): Promise<Uint8Array>;
  openLocal(): Promise<{ name: string; bytes: Uint8Array } | null>;
  volumes(): Promise<string[]>;
  stageRecovery(a: { name: string; bytes: Uint8Array; before: string[] }): Promise<StageResult>;
  onProgress(cb: (p: { step: string }) => void): () => void;
};
declare global {
  interface Window { openoscFirmware?: FirmwareBridge }
}
export const bridge = (): FirmwareBridge | undefined => globalThis.window?.openoscFirmware;

type Progress = (step: string, done?: number, total?: number) => void;

// MMEM:UPL:END? answers -113 "Undefined header" where the firmware has no upload (0.21.19): path B.
// Elsewhere it answers some other error (no upload open), harmlessly.
export async function probePath(): Promise<'A' | 'B'> {
  const [, err] = await link.firmwareTx((run) => run(['*CLS', 'MMEM:UPL:END?', 'SYST:ERR?']));
  return updatePath(err.text ?? '');
}

const RETRY_MS = 50; // -200: both transfer buffers busy, the block is sent again
const RETRIES = 200;

// One round trip per block: the block, then SYST:ERR? for its result. Held in one tx: nothing else may
// talk between the blocks (the scope loop is stopped first). Never stops in the middle of a block.
async function sendBlocks(run: Run, name: string, bytes: Uint8Array, progress: Progress) {
  const plan = uploadPlan(bytes.length);
  let retries = 0, restarts = 0, busy = false;
  for (let i = 0; i < plan.length;) {
    const at = plan[i];
    const [e] = await run([uploadLine(name, at, bytes.subarray(at, at + UPL_CHUNK)), 'SYST:ERR?'], 10000);
    const { action, text } = uplError(errCode(e.text ?? ''));
    if (action === 'ok') { busy = false; progress('Uploading', ++i, plan.length); continue; }
    await run(['*CLS']); // the next SYST:ERR? answers for the next block only
    // -200 is also a failed FAT write (a full volume), which cancels the upload: the retry then gets
    // -222. Uploading the whole image again would only fill the volume again.
    if (action === 'restart' && busy) throw new Error(`The device could not write the file (full volume?) (block at ${at}: ${e.text})`);
    busy = action === 'retry';
    if (action === 'retry' && ++retries <= RETRIES) { await sleep(RETRY_MS); continue; }
    if (action === 'restart' && ++restarts <= 2) { i = 0; continue; } // offset 0 starts the .TMP afresh
    throw new Error(`${text} (block at ${at}: ${e.text})`);
  }
}

// END? checks the file as Recovery will and publishes it; -221 while a wireless download holds a file.
async function closeUpload(run: Run, bytes: Uint8Array) {
  for (let tries = 0; ; tries++) {
    const [r, e] = await run(['MMEM:UPL:END?', 'SYST:ERR?'], 30000);
    const code = errCode(e.text ?? '');
    if (code === -221 && tries < 30) { await sleep(1000); continue; }
    if (code !== 0) throw new Error(`${uplError(code).text} (${e.text})`);
    const end = parseUplEnd(r.text ?? ''), crc = crc32(bytes);
    if (!end || end.bytes !== bytes.length || end.crc !== crc) {
      throw new Error(`Upload mismatch: device ${r.text}, file ${bytes.length},${crc}`);
    }
    return;
  }
}

export async function uploadImage(name: string, bytes: Uint8Array, progress: Progress) {
  await stopLoop();
  try {
    await link.firmwareTx(async (run) => {
      await run(['*CLS']);
      await sendBlocks(run, name, bytes, progress);
      progress('Checking on the device');
      await closeUpload(run, bytes);
    });
  } catch (e) {
    resumeLoop(); // nothing was installed: the views poll again
    throw e;
  }
}

const OLD_RECOVERY = 'Your Recovery is older than this command and stopped in its menu: press UPDATE FIRMWARE → file → F3 → START APPLICATION';

// Path A: upload, install, and wait for the new firmware's port.
export async function installA(name: string, bytes: Uint8Array, progress: Progress) {
  await uploadImage(name, bytes, progress);
  progress('Installing');
  const old = link.port;
  const err = await enterRecovery(`SYST:REC:INST "${name}"`);
  if (err && !err.startsWith('0,')) throw new Error(`Install refused: ${err}`);
  if (!(await until(() => link.closed, 30000))) { resumeLoop(); throw new Error('The device did not restart into Recovery'); }
  progress('Recovery installs the image (up to 2 minutes)');
  const back = await until(async () => (await navigator.serial!.getPorts()).some((p) => p !== old && matches(p)), 120000);
  if (!back) throw new Error(OLD_RECOVERY);
}

// Path B: Recovery's USB drive gets the file; the install stays a key press at the device.
export async function stageB(name: string, bytes: Uint8Array, progress: Progress): Promise<StageResult> {
  const b = bridge()!;
  const before = await b.volumes();
  progress('Restarting into Recovery');
  const off = b.onProgress((p) => progress(p.step));
  try {
    const err = await enterRecovery();
    if (err && !err.startsWith('0,')) throw new Error(`Recovery refused: ${err}`);
    return await b.stageRecovery({ name, bytes, before });
  } finally {
    off();
  }
}

// The normal connect, a few times: the new firmware's port can be back before it answers *IDN?.
export async function reconnectAndCheck(version: string): Promise<{ fw: string; ok: boolean }> {
  for (let i = 0; i < 4 && get().link !== 'connected'; i++) {
    if (i) await sleep(2000);
    await connect();
  }
  const fw = get().idn?.fw ?? '';
  return { fw, ok: get().link === 'connected' && runsImage(fw, version) };
}

async function until(cond: () => boolean | Promise<boolean>, ms: number) {
  for (const end = performance.now() + ms; performance.now() < end; await sleep(250)) if (await cond()) return true;
  return false;
}
