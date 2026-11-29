// Remote front panel (#7): the panel keys as SYSTem:KEY presses and the pacing of the screen mirror.
// Key names, hold limits and gesture times from OpenOSC src/scpi/common.cpp, include/openosc/scpi/backend.hpp
// and include/openosc/input/gestures.hpp (SYSTem:KEY since 0.21.15, FW.panelKeys).

export type PanelKeyId = 'F1' | 'F2' | 'F3' | 'F4' | 'MENU' | 'UP' | 'DOWN' | 'LEFT' | 'RIGHT' | 'MODE' | 'HOLD' | 'AUTO' | 'REL';
// shortcut: KeyboardEvent.key for the function and arrow keys, KeyboardEvent.code for letters (the
// code stays 'KeyM' with Shift held, the key turns into 'M'). REL and MODE have none: both can drop the
// device (power off, USB re-enumeration), which a stray keystroke must never do.
export type PanelKey = { id: PanelKeyId; label: string; shortcut: string | null; hint: string };

export const PANEL_KEYS: readonly PanelKey[] = [
  { id: 'F1', label: 'F1', shortcut: 'F1', hint: 'F1' },
  { id: 'F2', label: 'F2', shortcut: 'F2', hint: 'F2' },
  { id: 'F3', label: 'F3', shortcut: 'F3', hint: 'F3' },
  { id: 'F4', label: 'F4', shortcut: 'F4', hint: 'F4' },
  { id: 'MENU', label: 'MENU', shortcut: 'KeyM', hint: 'M' },
  { id: 'UP', label: '▲', shortcut: 'ArrowUp', hint: '↑' },
  { id: 'DOWN', label: '▼', shortcut: 'ArrowDown', hint: '↓' },
  { id: 'LEFT', label: '◀', shortcut: 'ArrowLeft', hint: '←' },
  { id: 'RIGHT', label: '▶', shortcut: 'ArrowRight', hint: '→' },
  { id: 'MODE', label: 'MODE', shortcut: null, hint: '' },
  { id: 'HOLD', label: 'HOLD', shortcut: 'KeyH', hint: 'H' },
  { id: 'AUTO', label: 'AUTO', shortcut: 'KeyA', hint: 'A' },
  { id: 'REL', label: 'REL', shortcut: null, hint: '' },
];

const KEY_MIN_MS = 30, KEY_MAX_MS = 10000; // Backend::KeyMinMs/KeyMaxMs; 30 ms clears the 25 ms debounce
const SHORT_MS = 100; // the firmware's default hold
// The long press fires at HoldMs = 1000 counted from the debounced press (~26 ms in), so 1500 leaves margin.
// AUTO and REL hold for LongHoldMs = 2000 instead.
const LONG_MS = 1500, LONG_HOLD_MS = 2200;
export const holdMs = (key: PanelKeyId, long: boolean) => (!long ? SHORT_MS : key === 'AUTO' || key === 'REL' ? LONG_HOLD_MS : LONG_MS);

// 'SYST:KEY F1' for the default hold, 'SYST:KEY REL,2200' otherwise. A hold outside 30..10000 ms would be
// refused with -222: thrown here instead of sent.
export function keyCommand(key: PanelKeyId, long: boolean, ms = holdMs(key, long)): string {
  if (!Number.isInteger(ms) || ms < KEY_MIN_MS || ms > KEY_MAX_MS) throw new RangeError(`key hold ${ms} ms is outside ${KEY_MIN_MS}..${KEY_MAX_MS} ms`);
  return ms === SHORT_MS ? `SYST:KEY ${key}` : `SYST:KEY ${key},${ms}`;
}

// REL held past the device's power-off hold (1, 1.5 or 2 s in Settings → Device → Power) powers it off;
// MODE switching the instrument re-enumerates USB, and the reply is lost.
export function needsConfirm(key: PanelKeyId, ms: number): string | null {
  // From LongHoldMs on, REL's long press itself powers off, whatever the setting (controller.cpp).
  if (key === 'REL' && ms >= 2000) return `A long REL press (${(ms / 1000).toFixed(1)} s) powers the device off. Press it anyway?`;
  if (key === 'REL' && ms >= 1000) return `Holding REL for ${(ms / 1000).toFixed(1)} s can power the device off (power-off hold is 1, 1.5 or 2 s on the device). Press it anyway?`;
  if (key === 'MODE') return 'MODE can switch the instrument and reconnect USB: the reply is lost and the link may drop, then connect again. Press MODE anyway?';
  return null;
}

// How long to wait for '*OPC?' after a press. The firmware parses *OPC? while the key is still held, so its
// deadline is max(10 s, sweep + 2 s, KeyMaxMs + 2 s) (scpi/common.cpp, backend operationTimeoutMs): a key
// that starts Auto Setup or a meter restore keeps *OPC? open that long. Waiting less would time out a press
// that worked and resync the link; 3 s of margin on top. sweepMs: the scope's 10 divisions.
export function keyTimeout(ms: number, sweepMs: number): number {
  const sweep = Number.isFinite(sweepMs) ? Math.max(0, sweepMs) : 0;
  return Math.max(10000, sweep + 2000, KEY_MAX_MS + 2000, ms) + 3000;
}

// What a keydown presses: Shift makes it a long press. Keys typed into a field, held-down repeats and
// chords with Ctrl/Alt/Meta (app and system shortcuts) press nothing.
export type KeyEventLike = { key: string; code: string; shiftKey: boolean; inInput: boolean; repeat?: boolean; ctrlKey?: boolean; altKey?: boolean; metaKey?: boolean };
export function keyForEvent(e: KeyEventLike): { key: PanelKeyId; long: boolean } | null {
  if (e.inInput || e.repeat || e.ctrlKey || e.altKey || e.metaKey) return null;
  const hit = PANEL_KEYS.find((k) => k.shortcut !== null && (k.shortcut === e.key || k.shortcut === e.code));
  return hit ? { key: hit.id, long: e.shiftKey } : null;
}

// The pause before the next mirror frame. A 320×240 BMP is ~150 kB on the one FIFO link: wait at least 4×
// what the last one took, never under 1 s, and 2 s while the scope loop reads live frames, so the mirror
// takes at most a fifth of the link and the scope keeps its frame rate.
export function mirrorDelay(lastFetchMs: number, scopeLive: boolean): number {
  const floor = scopeLive ? 2000 : 1000;
  return Math.max(floor, Math.round(4 * (Number.isFinite(lastFetchMs) ? Math.max(0, lastFetchMs) : 0)));
}
