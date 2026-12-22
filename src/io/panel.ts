// Remote front panel (#7): panel keys over SYSTem:KEY and the device screen (DISP:DATA?) for the mirror.
import { holdMs, keyCommand, keyTimeout, type PanelKeyId } from '../panel';
import { adapter } from './adapter';
import { ctl, errText, fail, get, link } from './core';
import { readGen } from './gen';
import { rereadScope, withReadsPaused } from './scope';

// One press at a time: the firmware refuses a second SYSTem:KEY (-221) until the first is released and
// handled, and *OPC? answers exactly then. The batch holds the link for the key's hold time.
// In the scope the live reads pause and the held frame is let go (WAV:SNAP) first: while the USB host holds
// a frame the AUTO key's Auto Setup is refused ("release USB waveform"), and frames read during it make it fail.
export async function pressKey(key: PanelKeyId, long: boolean): Promise<boolean> {
  const ms = holdMs(key, long);
  const cmd = keyCommand(key, long, ms);
  const scope = get().profile === 'DS1052';
  const send = async () => {
    if (key === 'MODE') return pressMode(scope ? ['WAV:SNAP', cmd] : [cmd]);
    const ok = (await ctl([...(scope ? ['WAV:SNAP'] : []), cmd, '*OPC?'], keyTimeout(ms, get().caps.scope.timebases[get().scope.tb] * 10 * 1000))) === null;
    // The key acted behind the app: read the device's settings back instead of trusting the store.
    rereadScope();
    if (get().mode === 'gen') await readGen();
    return ok;
  };
  return scope ? withReadsPaused(send) : send();
}

// MODE switching the instrument re-enumerates USB, so no reply (not even SYST:ERR?) is asked for: the
// lines go out and the press is done. A dropped port then reports itself through the link's close.
async function pressMode(cmds: string[]): Promise<boolean> {
  try {
    await link.run(cmds);
  } catch {
    // the port went away under the write
  }
  return true;
}

// The screen as a 320×240 BMP (an IEEE block). Throws with the device's reply when it sends no block.
export async function readScreen(): Promise<Blob> {
  // Another firmware may stop drawing under Remote: off for the picture, then back on (COMMANDS.md, Remote mode).
  const [r] = await link.run(adapter?.shotLines(get().remote) ?? ['DISP:DATA?'], 10000);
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
