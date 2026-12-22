// Updates of the desktop app itself (issue #179), not of the instrument's firmware (io/firmware.ts). The steps and the
// checks of the file are in electron/updates.cjs; here: the bridge to them, and when an install may not start.
import type { State } from '../store';

export type AppOffer = {
  version: string; published: string; notes: string; page: string; name: string; size: number; arch: string;
  kind: 'dmg' | 'setup' | 'portable' | 'appimage' | 'deb';
  sha: string | null; install: 'open' | 'show'; quits: boolean; file: string | null; // file: downloaded and verified
};
// newest: the newest released version, also when it has no package for this system (offer null then).
export type AppCheck = { current: string; newest: string | null; offer: AppOffer | null };
// What electron/preload.cjs exposes; absent in the browser / PWA build, which updates on a reload (src/pwa.ts).
type UpdateBridge = {
  check(auto: boolean): Promise<AppCheck>;
  download(): Promise<string>;
  cancel(): Promise<void>;
  install(): Promise<{ file: string | null; opened: boolean }>; // file null: gone or changed since the download
  onProgress(cb: (p: { done: number; total: number }) => void): () => void;
};
declare global {
  interface Window { openoscUpdate?: UpdateBridge }
}
export const updateBridge = (): UpdateBridge | undefined => globalThis.window?.openoscUpdate;

// Why the app may not be replaced now; null when it may. Checked when the user presses Install, not only when the
// button is drawn: a sweep or a log can start in between.
export function installBlocker(s: Pick<State, 'fwUpdate' | 'games' | 'lease' | 'bode' | 'logging' | 'armed' | 'link'>): string | null {
  if (s.fwUpdate) return 'The firmware dialog is open: finish or close it first';
  if (s.games) return 'The Games dialog is open: close it first';
  if (s.bode.running || s.lease === 'bode') return 'A Bode sweep is running: wait for it or stop it first';
  if (s.lease === 'cal') return 'The scope calibration is open: close it first';
  if (s.lease === 'files') return 'A file transfer with the instrument is open: close it first';
  if (s.logging || s.armed) return 'The multimeter is logging: stop it first';
  if (s.link === 'switching' || s.link === 'connecting' || s.link === 'reconnecting') return 'The connection to the instrument is changing: wait a moment';
  return null;
}

// The check at start can be switched off. Storage can be blocked: then it stays on.
const AUTO_KEY = 'lz-openosc-desk.app-update-check';
export function autoCheck(): boolean {
  try { return localStorage.getItem(AUTO_KEY) !== 'off'; } catch { return true; }
}
export function setAutoCheck(on: boolean) {
  try { if (on) localStorage.removeItem(AUTO_KEY); else localStorage.setItem(AUTO_KEY, 'off'); } catch { /* not remembered */ }
}
