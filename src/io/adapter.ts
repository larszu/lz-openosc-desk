// Where a device described by COMMANDS.md is read differently from OpenOSC: the panel's code is OpenOSC's, and
// each place that differs asks `adapter` first. null = OpenOSC (nothing changes); the contract's is in contract.ts.
// Set once a connection's capabilities are known (io/index.ts handshake).
import type { Frame } from '../frame';
import type { Run } from '../link';
import type { Live, PointMode } from './scope';

export type Adapter = {
  liveFrames(st: Live, pts: number, mode: PointMode): Promise<Frame[]>; // the trace (and with FFT on, its spectrum)
  fresh(seq: number, st: Live): boolean; // a capture not taken into history yet
  settingsMs(): number; // settings poll while the keys work
  wholeCapture(chans: (0 | 1)[], run: Run): Promise<Frame[]>; // export, the scope stopped
  freshPair(until: number): Promise<Frame[] | null>; // Bode: CH1 and CH2 of one capture after the change
  sweepDepth(depths: number[]): string[];
  restoreDepth(mdep: number, depths: number[]): number | null;
  scopeWord: string; // SYST:MODE's word for the scope
  shotLines(remote: boolean): string[]; // around DISP:DATA?
  closeLines(remote: boolean): string[]; // before the port closes
  dmmFlags(r: Record<'auto' | 'hold' | 'rel', string>): Partial<Record<'auto' | 'hold' | 'rel', boolean>>;
};

export let adapter: Adapter | null = null;
export const setAdapter = (a: Adapter | null) => { adapter = a; };
