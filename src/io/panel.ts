// Remote front panel (#7): panel keys over SYSTem:KEY and the device screen (DISP:DATA?) for the mirror.
import { holdMs, keyCommand, type PanelKeyId } from '../panel';
import { ctl, errText, fail, get, link } from './core';
import { readGen } from './gen';
import { rereadScope, withReadsPaused } from './scope';

// One press at a time: the firmware refuses a second SYSTem:KEY (-221) until the first is released and
// handled, and *OPC? answers exactly then. The batch holds the link for the key's hold time.
export async function pressKey(key: PanelKeyId, long: boolean): Promise<boolean> {
  const ms = holdMs(key, long);
  const cmd = keyCommand(key, long, ms);
  if (key === 'MODE') return pressMode(cmd);
  const ok = await ctl([cmd, '*OPC?'], ms + 3000);
  // The key acted behind the app: read the device's settings back instead of trusting the store.
  rereadScope();
  if (get().mode === 'gen') await readGen(true);
  return ok;
}

// MODE switching the instrument re-enumerates USB, so its reply (and SYST:ERR?) may never come: sent
// alone, a timeout is no error. A dropped port then reports itself through the link's close.
async function pressMode(cmd: string): Promise<boolean> {
  try {
    await link.run([cmd], 2000);
  } catch {
    // reply lost to the reconnect
  }
  return true;
}

// The screen as a 320×240 BMP (an IEEE block). Throws with the device's reply when it sends no block.
export async function readScreen(): Promise<Blob> {
  const [r] = await link.run(['DISP:DATA?'], 10000);
  if (!r.bin) throw new Error(r.text ?? 'no image block');
  return new Blob([r.bin as BlobPart], { type: 'image/bmp' });
}

// A mirror frame, with the scope's live reads paused so the ~150 kB read does not race them. A single
// failure is quiet (the mirror retries on its next tick); three in a row are reported once.
let misses = 0;
export async function mirrorFrame(): Promise<Blob | null> {
  if (link.closed) return null;
  try {
    const blob = await withReadsPaused(readScreen);
    misses = 0;
    return blob;
  } catch (e) {
    if (++misses === 3 && !link.closed) fail(`Screen mirror: ${errText(e)}`);
    return null;
  }
}
