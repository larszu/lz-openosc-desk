import { create } from 'zustand';
import { SIGNAL_NONE, WORKSPACES, type Persist, type ServoSpan, type DmmFunc, type HoldMode, type LinkKind, type Mode, type Profile, type GenFunc, type Signal, type Slope, type TrigType, type VoltWarn, type TrigWhen, type Workspace, type Reduction } from './device';
import { DEC_DEFAULTS, type Decoder, type DecSetup } from './decoder';
import { emptyStats, type DmmStats } from './stats';
import { IMP_R, type BodePt } from './bodeMath';
import { NO_SAVED, type BodeKey, type BodeSaved } from './bodeRefs';
import { MEAS_KEYS } from './meas';
import type { FftSpan, FftWindow } from './fft';
import type { Interp, MathOp, XySrc } from './frame';
import { N_, t } from './i18n';
import type { TcType } from './thermocouple';
import { CAL_NONE, type CalView } from './cal';
import type { Caps } from './caps';
import { msgText, noDevice } from './caps';
import { derivedOff } from './caps/derive';
import type { TestFunc, TestRef, TestRow } from './dmmtest';
import type { DbType } from './format';
import type { LoopNames, LoopSet } from './loop';

// Colour themes; their colours are in index.css. The first is the default.
export const THEMES = [
  { id: 'dark', label: N_('Dark'), kind: 'dark' },
  { id: 'carbon', label: N_('Carbon'), kind: 'dark' },
  { id: 'datasheet', label: N_('Datasheet'), kind: 'light' },
  { id: 'frontpanel', label: N_('Front Panel'), kind: 'light' },
] as const;
export type Theme = (typeof THEMES)[number]['id'];
// 'system' (the default) follows the OS dark/light setting with Dark or Datasheet.
export type ThemeChoice = Theme | 'system';
export const initialTheme = (saved: string | null): ThemeChoice => THEMES.find((theme) => theme.id === saved)?.id ?? 'system';
export const resolveTheme = (choice: ThemeChoice, osDark: boolean): Theme =>
  choice !== 'system' ? choice : osDark ? 'dark' : 'datasheet';


export type LinkState = 'disconnected' | 'connecting' | 'connected' | 'switching' | 'reconnecting';

// offsetDiv: where the meter draws the channel. shiftDiv: the part of it that is the meter's own Display → Position,
// which CHAN:OFFS neither reports nor sets (CHAN:OFFS = offsetDiv − shiftDiv).
export type Channel = { on: boolean; coup: 'DC' | 'AC'; probe: number; vdivMv: number; offsetDiv: number; shiftDiv: number };
type Sweep = 'AUTO' | 'NORM' | 'SING';
// slope: also the qualified types' polarity (one firmware field). level: Edge and Pulse; lvLow/lvHigh:
// the Runt and Rise/fall band (volts); tLow/tUpp: time limits (seconds).
export type ScopeTrig = {
  type: TrigType; src: 1 | 2; slope: Slope; level: number; nrej: boolean; pos: number;
  when: TrigWhen; tLow: number; tUpp: number; lvLow: number; lvHigh: number;
};
export const CURSOR_MODES = ['OFF', 'T', 'V', 'TV'] as const; // the device's Off / Time / Level / Time+Level
export type CursorMode = (typeof CURSOR_MODES)[number];
export const SCOPE_FOLDS = ['ch0', 'ch1', 'math', 'hor', 'trig', 'acq'] as const; // the Scope sidebar sections
export type ScopeFold = (typeof SCOPE_FOLDS)[number];
// The Scope readouts on show, `${ch}:${key}` (FC: the channel's hardware counter, not in WAV:MEAS?). Phase and
// delay are CH2 against CH1: CH2's only.
const PAIR_KEYS: readonly string[] = ['phase', 'delay'];
// 2: MATH, the browser's levels of its trace.
export const MEAS_PICKS = [
  ...([0, 1] as const).flatMap((ch) => ['fc', ...MEAS_KEYS].filter((k) => ch || !PAIR_KEYS.includes(k)).map((k) => `${ch}:${k}` as const)),
  ...(['vpp', 'mean', 'rms'] as const).map((k) => `2:${k}` as const),
];
export type MeasPick = (typeof MEAS_PICKS)[number];
export const MEAS_MAX = 8;
export const TREND_WINDOWS = [10, 60, 600, 3600, 0] as const; // DMM trend, seconds (0: all)
type TrendY = { key: string; lo: number; hi: number; byTrig?: true }; // `key`: chartKey it was set in; `byTrig`: fitted to the trigger levels
export type XyStyle = 'dots' | 'lines';
export const FFT_SCALES = ['DBV', 'DBFS', 'LIN'] as const;
export type FftScale = (typeof FFT_SCALES)[number];
export const DMM_FONTS = ['MONO', 'SANS'] as const; // DMM readout: bold mono (default) or medium sans
export type DmmFont = (typeof DMM_FONTS)[number];
export type SaveOff = 'unavailable' | 'full' | 'other-tab' | 'failed'; // why the DMM recording isn't saved
export type Cond = { above: boolean; v: number }; // a logging trigger condition, `v` in the base unit
// The logging trigger (dmmlog.ts). `key`: the function and unit the conditions were entered in.
export type Trig = { key: string; start: Cond | null; stop: Cond | null; repeat: boolean };
export const NO_TRIG: Trig = { key: '', start: null, stop: null, repeat: false };

// Mirrors the device. io.ts writes device state here and turns user edits of the
// `dmm` / `scope` / `gen` settings into SCPI (diff-based, see io.ts sync()).
// A downloaded image handed to the firmware dialog (the Retro-Go build, views/Games.tsx). The dialog
// still runs every check (assess) on it; `sha` is the published SHA-256 and the one of the bytes.
// retroGo: the Retro-Go build it is (Games dialog), remembered for the device once installed.
export type FwPreset = { name: string; bytes: Uint8Array; sha: { want: string | null; got: string }; error?: string; origin: string; retroGo?: { source: 'official' | 'lz'; tag: string; openosc: string } };

export type State = {
  link: LinkState;
  error: string | null;
  errors: number;
  idn: { model: string; serial: string; fw: string } | null;
  fwWarn: boolean; // caps.firmwareAsk is shown: connect waits for answerFw
  caps: Caps; // what the connected device can do (src/caps), learned on connect
  profile: Profile;
  via: LinkKind; // the link the session runs over (set when it opens)
  voltWarn: VoltWarn | null; // the meter's Voltage warning settings (0.23 level); null: the fixed ones; fresh per link
  loopSet: LoopSet | null; // the meter's 4-20 mA loop settings, read while in the loop; null: unread; fresh per link
  loopNames: LoopNames | null; // the meter's preset and unit names for them; fresh per link
  signal: Signal; // the Wireless Module's level and the panel's warning (0.23 level, Wi-Fi/BLE); fresh per link
  par: boolean; // SYST:PAR on (0.22 level): the meter serves scope and DMM in this session, whatever `profile`
  mode: Mode;
  remote: boolean;
  devShows: string | null; // MODE=1 device on neither instrument: its SYST:MODE? word (GEN); the panel doesn't switch back
  console: boolean;
  consoleLog: string[];
  shot: boolean;
  panel: boolean; // the remote front panel (views/RemotePanel.tsx)
  fwUpdate: boolean; // the firmware update dialog (views/FirmwareUpdate.tsx)
  games: boolean; // the Retro-Go library dialog (views/Games.tsx), open in every shell like fwUpdate
  appUpdate: boolean; // the app's own update dialog (views/AppUpdate.tsx), desktop only
  fwPreset: FwPreset | null; // an image the firmware dialog opens with instead of the latest release
  // Who holds the link across UI events: the Files dialog, a Bode sweep (up to the end of its restore) or the
  // Scope calibration dialog. While set, no live loop runs and a mode switch or the other holder is refused.
  lease: null | 'files' | 'bode' | 'cal';
  cal: CalView; // the Scope calibration dialog's runs and results (io/cal.ts); fresh each time it opens
  stats: string;
  theme: Theme; // set through theme.ts, which also applies and saves it
  themeChoice: ThemeChoice; // what the picker shows; `theme` is what it resolves to
  // View-only flags: kept out of the dmm/scope slices so toggling them sends no SCPI. Some survive a
  // reload (prefs.ts).
  cursors: CursorMode;
  scopeFolds: ScopeFold[];
  scopeMeas: MeasPick[];
  scopeMark: MeasPick | null; // the readout whose markers the trace shows (meas.ts hasMarks); not saved
  workspace: Partial<Record<Mode, Workspace>>; // the second row per instrument (device.ts WORKSPACES); unset = its first
  // The Multimeter's Test workspace (written by dmmtest.ts only). `captured` only grows (the sound follows it);
  // `dropped`: rows lost to the cap; `phase`: the part between the probes now.
  test: { refs: Partial<Record<TestFunc, TestRef>>; rows: TestRow[]; captured: number; dropped: number; sound: boolean; phase: 'none' | 'settling' | 'stable' };
  // The Generator's Arbitrary workspace. source/points/loaded: the meter's table, set only by io readArb (not
  // synced: nothing is diffed from it). The rest is the table being built, view-only, kept across workspace
  // switches: from/preset/trace are the choices it was built from.
  arb: {
    source: 'NONE' | 'FILE' | 'REM'; points: number; loaded: Uint16Array | null; pending: Uint16Array | null;
    low: number; high: number; count: number; from: 'csv' | 'preset' | 'trace'; preset: string; trace: string;
  };
  trendWin: number;
  // DMM readout's dB level in AC V/mV (panel-computed, kept) and dB rel's reference in volts (session only).
  dmmDb: DbType;
  dmmFont: DmmFont;
  // Connect card: offer every serial port, not only OpenOSC's USB ID (other firmware has none of its own); a typed
  // WebSocket address (a firmware's simulator), '' for the Wireless Module's own. Not saved: a reload is OpenOSC's again.
  allPorts: boolean;
  wsAddr: string;
  dmmDbRef: number | null;
  trendY: TrendY | null;
  fft: boolean;
  fftWin: FftWindow;
  fftScale: FftScale;
  fftSrc: 0 | 1;
  fftSpan: FftSpan;
  fftMarkers: boolean;
  fftHarm: boolean; // the harmonics table under the spectrum
  decoder: Decoder | null; // null: not read yet on the Decoder workspace
  xy: boolean; // the scope plots CH2 against CH1 (the meter itself stays Y-T); off on every load
  xyStyle: XyStyle;
  xyAxes: { x: XySrc; y: XySrc }; // what each X-Y axis plots (view-only, CH1/CH2 on every load)
  scopeInterp: Interp; // how the Y-T trace is drawn between samples more than a pixel apart (never sent)
  persist: Persist; // scope persistence in ms, 0 Off (app-only: the meter's own is neither read nor set)
  servo: { angle: boolean; span: ServoSpan }; // the Generator's servo tester: Width or Angle mode, angle span (view-only)
  // MATH trace (view-only, off on every load): CH1 op CH2 on its own scale (V/div, V²/div for MUL) and position;
  // perR: divided by mathR (A, W).
  math: { op: 'OFF' | MathOp; scale: number; offsetDiv: number; perR: boolean };
  mathR: number; // MATH ÷ R, Ω (view-only, prefs)
  // Record zoom (view-only, honoured only while stopped: io/scope.ts heldZoom): `len` samples from `start`
  // (fractional) of the held record `seq`, `samples` long. null: the normal screen window.
  zoom: { start: number; len: number; seq: number; samples: number } | null;
  scopeHistory: number; // frame history (view-only, stopped only): 0 the held record, k the k-th fetched record before it
  bodeCursors: boolean;
  logging: boolean;
  armed: boolean; // waiting for `trig.start`; never while logging
  trig: Trig; // app-only: never in the `dmm` slice, which is diffed into SCPI
  trigSound: boolean; // alerts on trigger starts and stops; off on every load, kept across function changes
  // Logging or armed and no more readings (io/dmmWatch.ts): since when (ms), and whether the meter is silent or the link
  // was lost, which ended the log. lostSound: alerts on it; off on every load.
  dataLost: { at: number; why: 'silent' | 'link' } | null;
  lostSound: boolean;
  update: boolean; // a newer deploy exists (src/pwa.ts); the user decides when to reload
  offline: boolean; // working without a device: the offline shell (src/offline.ts)

  // tcType: the meter's thermocouple type on the 0.22 level (SYST:DMM:TEMP:TYPE), null = K; unused below it.
  dmm: { func: DmmFunc; auto: boolean; range: number; hold: boolean; holdMode: HoldMode; rel: boolean; cj: number | null; tcType: TcType | null };
  ranges: number[]; // SI maxima from SYST:DMM:RANG:LIST?
  fahrenheit: boolean; // SYST:DMM:TEMP:UNIT?
  // App-only: the thermocouple type the app converts DC mV as (null = none; type K is the meter's TEMP),
  // and its cold junction in °C (never sent: the meter's CJUN is for its own type K).
  tc: TcType | null;
  tcCj: number;
  // `func`/`tc`: what the meter measured it as (`RES?` field 0, the app type), which lags a click by the CONF.
  reading: { v: number | null; over: boolean; blank: boolean; sec: number | null; seq: number; func?: DmmFunc; tc?: TcType | null } | null;
  decodeRev: number; // moves on every change of the decoder state (io/decode.ts `decodeData`, kept out of the store)
  previewRev: number; // moves on every change of the armed preview (dmmlog.ts `dmmPreview`)
  recRev: number; // moves on every change of the recording (dmmlog.ts `dmmRec`, kept out of the store)
  dstats: DmmStats; // of every recorded reading; `n` is the recording's count
  recorded: { func: DmmFunc; fahrenheit: boolean; rangeMax?: number; tc?: TcType } | null; // what the recording holds (no `tc`: type K)
  // A recording found in storage at page load, not restored or discarded yet (io/saved.ts).
  savedOffer: { func: DmmFunc; fahrenheit: boolean; tc?: TcType; valid: number; last: number; known: boolean } | null;
  saveState: { kind: 'idle' } | { kind: 'saved'; at: number } | { kind: 'off'; why: SaveOff };
  junctionNeeded: boolean; // CONF:TEMP was refused: Type K has no cold junction configured

  scope: {
    sweep: Sweep;
    ch: [Channel, Channel];
    tb: number; // s/div, one of the device's timebases
    hoff: number; // seconds, time at screen centre
    trig: ScopeTrig;
    mdepth: number;
    roll: boolean;
    interleave: 'OFF' | 'ON' | 'AUTO'; // AUTO: the firmware's rule (both boards, measured ZT703S 0.21.9)
    reduction: Reduction; // the meter's Display → Samples (FW.mean); PEAK below it
  };
  scopeStatus: {
    stat: string; srate: number; lastSweep: 'AUTO' | 'NORM';
    fcnt: [number, number]; // hardware counter per channel (CHANn:FCNT?), NaN when not settled
    qual: string; // counter quality, trigger channel only (MEAS:FCNT:QUAL?)
    interleave: { active: boolean; blockers: number } | null; // ACQ:INT:STAT?
    capture: { active: boolean; seq: number; since: number }; // ACQ:PROG?; since = host time this record started
  };

  // The meter's decoder setup (FW.v022, device.ts DEC_FIELDS), synced like the other slices (io/decoder.ts).
  dec: DecSetup;
  gen: { shape: GenFunc; freq: number; arbRate: number; duty: number; prof: 'DED' | 'LOW' | 'HIGH' | 'CUST'; low: number; high: number; drive: 'FACT' | 'PWM'; amp: number; offset: number; out: boolean; startup: boolean };
  // points: the Sweep workspace's result, zPoints the Impedance one's (both H = CH2/CH1 points; a sweep fills the
  // workspace it started on). The settings are shared; `ran`: the plan each result was swept with (settings may change after).
  bode: {
    start: number; stop: number; custom: boolean; ppd: number; count: number; running: boolean; stopping: boolean; progress: number; at: number | null;
    points: BodePt[]; zPoints: BodePt[]; ran: Partial<Record<'points' | 'zPoints', BodeRan>>;
  };
  bodeR: number; // Impedance: the known series resistor, Ω (view-only, prefs)
  bodeSaved: BodeSaved; // refs R1/R2 and the last finished sweep per workspace, mirrored to storage (bodeSaved.ts)
  bodeRestored: Partial<Record<BodeKey, number>>; // a restored result's sweep time, until the next sweep there
  bodeNorm: 0 | 1 | null; // Sweep shown minus R1/R2
  bodeUnstored: boolean; // the last write of bodeSaved failed: finished results count as unsaved again

  set: (p: Partial<State>) => void;
  patch: <K extends 'dmm' | 'scope' | 'gen' | 'dec' | 'bode'>(k: K, p: Partial<State[K]>) => void;
};

// What a reload or close would lose: the DMM log and Bode results exist only in memory.
// A sweep's plan: first and last planned frequency, planned points, points per decade (null: a Custom count).
export type BodeRan = { start: number; stop: number; n: number; ppd: number | null };

// Finished Bode results are kept (bodeSaved.ts): only a running sweep would be lost, or any result once storing failed.
export const unsavedData = (s: State) =>
  s.dstats.n > 0 || s.bode.running || (s.bodeUnstored && (s.bode.points.length > 0 || s.bode.zPoints.length > 0));

// Why MATH can't be shown now, null when it can. MATH pairs both channels of one WAV:FRAM? acquisition (as X-Y):
// slower records come per channel, two acquisitions while running.
export function mathBlocker(st: Pick<State, 'caps' | 'scope'>): string | null {
  const off = derivedOff(st.caps).math;
  if (off) return msgText(off)!;
  if (!(st.scope.ch[0].on && st.scope.ch[1].on)) return t('MATH needs CH1 and CH2 on');
  return st.scope.tb > st.caps.scope.xyMaxTb ? t('MATH needs 100 ms/div or faster') : null;
}
export const mathShown = (st: State) => st.math.op !== 'OFF' && !mathBlocker(st);
// The focused readout stays while it is chosen and its trace shown; otherwise it is dropped, not paused, so
// choosing it again later doesn't bring its markers back unasked.
const markKept = (st: State, p: MeasPick) => st.scopeMeas.includes(p) && (p[0] === '2' ? mathShown(st) : st.scope.ch[+p[0] as 0 | 1].on);

// View-only: no SCPI, no loop restart, no profile change; the instrument's loop reads it each pass.
export const setWorkspace = <M extends Mode>(mode: M, id: (typeof WORKSPACES)[M][number]['id']) =>
  useDev.setState((s) => ({ workspace: { ...s.workspace, [mode]: id } }));

export const useDev = create<State>((set) => ({
  link: 'disconnected',
  error: null,
  errors: 0,
  idn: null,
  fwWarn: false,
  caps: noDevice(),
  profile: 'DS1052',
  via: 'usb',
  voltWarn: null,
  loopSet: null,
  loopNames: null,
  signal: SIGNAL_NONE,
  par: false,
  mode: 'scope',
  remote: false,
  devShows: null,
  console: false,
  consoleLog: [],
  shot: false,
  panel: false,
  fwUpdate: false,
  games: false,
  appUpdate: false,
  fwPreset: null,
  offline: false,
  lease: null,
  cal: CAL_NONE,
  update: false,
  stats: '',
  theme: 'dark',
  themeChoice: 'system',
  cursors: 'OFF',
  scopeFolds: ['ch0', 'hor', 'trig'],
  scopeMeas: ['0:freq', '0:amp', '0:vpp', '0:duty', '1:freq', '1:amp', '1:vpp', '1:duty'], // the device's own set
  scopeMark: null,
  workspace: {},
  test: { refs: {}, rows: [], captured: 0, dropped: 0, sound: false, phase: 'none' },
  arb: { source: 'NONE', points: 0, loaded: null, pending: null, low: 0, high: 4095, count: 200, from: 'preset', preset: 'sine', trace: 'r0' },
  trendWin: 60,
  dmmDb: 'dBm50',
  dmmFont: 'MONO',
  allPorts: false,
  wsAddr: '',
  dmmDbRef: null,
  trendY: null,
  fft: false,
  fftWin: 'HANN',
  fftScale: 'DBV',
  fftSrc: 0,
  fftSpan: 'AUTO',
  fftMarkers: false,
  fftHarm: false,
  decoder: null,
  xy: false,
  xyStyle: 'dots',
  xyAxes: { x: 'CH1', y: 'CH2' },
  scopeInterp: 'sinc', // the meter's default
  persist: 0,
  servo: { angle: false, span: 'std' },
  math: { op: 'OFF', scale: 1, offsetDiv: 0, perR: false },
  zoom: null,
  scopeHistory: 0,
  bodeCursors: false,
  logging: false,
  armed: false,
  trig: NO_TRIG,
  trigSound: false,
  dataLost: null,
  lostSound: false,

  dmm: { func: 'VDC', auto: true, range: 0, hold: false, holdMode: 'MAN', rel: false, cj: null, tcType: null },
  ranges: [],
  fahrenheit: false,
  tc: null,
  tcCj: 25,
  reading: null,
  previewRev: 0,
  recRev: 0,
  decodeRev: 0,
  dstats: emptyStats(),
  recorded: null,
  junctionNeeded: false,
  savedOffer: null,
  saveState: { kind: 'idle' },

  scope: {
    sweep: 'AUTO',
    ch: [
      { on: true, coup: 'DC', probe: 1, vdivMv: 1000, offsetDiv: 0, shiftDiv: 0 },
      { on: false, coup: 'DC', probe: 1, vdivMv: 1000, offsetDiv: 0, shiftDiv: 0 },
    ],
    tb: 1e-3,
    hoff: 0,
    trig: { type: 'EDGE', src: 1, slope: 'POS', level: 0, nrej: false, pos: 50, when: 'GRE', tLow: 1e-6, tUpp: 1e-5, lvLow: 0, lvHigh: 0 },
    mdepth: 131072,
    roll: false,
    interleave: 'OFF',
    reduction: 'PEAK',
  },
  scopeStatus: { stat: '—', srate: NaN, lastSweep: 'AUTO', fcnt: [NaN, NaN], qual: '', interleave: null, capture: { active: false, seq: NaN, since: 0 } },

  dec: { prot: 'OFF', ...DEC_DEFAULTS },
  gen: { shape: 'SIN', freq: 1000, arbRate: 1000, duty: 50, prof: 'DED', low: 0, high: 4095, drive: 'FACT', amp: 3, offset: 0, out: false, startup: false },
  bode: { start: 10, stop: 100_000, custom: false, ppd: 10, count: 100, running: false, stopping: false, progress: 0, at: null, points: [], zPoints: [], ran: {} },
  bodeR: IMP_R.initial,
  bodeSaved: NO_SAVED,
  bodeRestored: {},
  bodeNorm: null,
  bodeUnstored: false,
  mathR: IMP_R.initial,

  set: (p) => set(p),
  patch: (k, p) => set((s) => ({ [k]: { ...s[k], ...p } }) as Partial<State>),
}));

export const set = (p: Partial<State>) => useDev.setState(p);
useDev.subscribe((s) => { if (s.scopeMark && !markKept(s, s.scopeMark)) set({ scopeMark: null }); });

export function patchCh(i: 0 | 1, p: Partial<Channel>) {
  const ch = [...useDev.getState().scope.ch] as [Channel, Channel];
  ch[i] = { ...ch[i], ...p };
  useDev.getState().patch('scope', { ch });
}
