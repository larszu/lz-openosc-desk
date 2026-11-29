// Offline mode (#71): the Protocol panel, Open capture, the bundled examples and the timing checks
// without a device. Pure, no React and no io: what the app shows follows from the link state and the
// user's choice alone, so the offline shell can never reach a view that polls or sends SCPI.
import type { Mode } from './device';
import type { LinkState } from './store';

export type Shell = 'connect' | 'offline' | 'live';

// A link that is up always wins: connecting from offline mode lands in the normal shell, and a
// later disconnect goes back to the connect screen (the caller clears `offline` on connect).
export function shellFor(link: LinkState, offline: boolean): Shell {
  if (link === 'connected' || link === 'switching') return 'live';
  return offline ? 'offline' : 'connect';
}

const LIVE_TABS: readonly Mode[] = ['dmm', 'scope', 'decode', 'gen', 'bode', 'files'];

// The instrument tabs a shell shows, or 'protocol' for the offline shell: the Protocol panel only,
// since every instrument view reads the meter. The connect screen shows none.
export function offlineTabs(link: LinkState, offline: boolean): readonly Mode[] | 'protocol' {
  const shell = shellFor(link, offline);
  return shell === 'offline' ? 'protocol' : shell === 'live' ? LIVE_TABS : [];
}

// The one line rate the decoders, the timing checks, Identify and the workbench all read. Pasted hex
// is not on the live lines, so it never takes their rate: it takes the opened capture's, else the
// protocol's default (undefined lets interpret() fall back to its own). Streams take the capture's
// rate while one is open, else the live lines'.
export function hexBaud(o: { pasted: boolean; captureBaud?: number; liveBaud?: number; protoDefault?: number }): number | undefined {
  if (o.pasted) return o.captureBaud ?? o.protoDefault;
  return o.captureBaud ?? o.liveBaud;
}

// The firmware a saved capture notes. The meter's *IDN? stays in the store after a disconnect, so
// without this an offline save (after a live session) would claim the last device's firmware.
export function captureFirmware(link: LinkState, fw?: string): string | undefined {
  return link === 'connected' ? fw : undefined;
}
