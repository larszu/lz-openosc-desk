import { create } from 'zustand';
import type { DmmFunc, HoldMode, Mode, Model, Profile, Shape, TrigType, TrigWhen } from './device';
import { emptyStats, MEAS_KEYS, type DmmStats, type FftSpan, type FftWindow } from './dsp';
import type { TcType } from './thermocouple';

// Colour themes; their colours are in index.css. The first is the default.
export const THEMES = [
  { id: 'dark', label: 'Dark', kind: 'dark' },
  { id: 'carbon', label: 'Carbon', kind: 'dark' },
  { id: 'datasheet', label: 'Datasheet', kind: 'light' },
  { id: 'frontpanel', label: 'Front Panel', kind: 'light' },
] as const;
export type Theme = (typeof THEMES)[number]['id'];
// 'system' (the default) follows the OS dark/light setting with Dark or Datasheet.
export type ThemeChoice = Theme | 'system';
export const initialTheme = (saved: string | null): ThemeChoice => THEMES.find((t) => t.id === saved)?.id ?? 'system';
export const resolveTheme = (choice: ThemeChoice, osDark: boolean): Theme =>
  choice !== 'system' ? choice : osDark ? 'dark' : 'datasheet';

// The meter's decoder (io/scope.ts readDecode): `on` its DEC:STAT?, `res` its DEC:RES? (null: no result),
// `table` the events of the last revision downloaded. Replaced at most twice a second, never per frame.
export type DecRes = { status: string; protocol: string; events: number; lost: number; dropped: number; revision: number };
export type DecEvent = { start: number; kind: string; hex: string; ascii: string; flags: string };
export type DecTable = { revision: number; events: DecEvent[] };
export type Decoder = { on: boolean; res: DecRes | null; table: DecTable | null };

export type LinkState = 'disconnected' | 'connecting' | 'connected' | 'switching' | 'reconnecting';

export type Channel = { on: boolean; coup: 'DC' | 'AC'; probe: number; vdivMv: number; offsetDiv: number };
type Sweep = 'AUTO' | 'NORM' | 'SING';
// slope: also the qualified types' polarity (one firmware field). level: Edge and Pulse; lvLow/lvHigh:
// the Runt and Rise/fall band (volts); tLow/tUpp: time limits (seconds).
export type ScopeTrig = {
  type: TrigType; src: 1 | 2; slope: 'POS' | 'NEG'; level: number; nrej: boolean; pos: number;
  when: TrigWhen; tLow: number; tUpp: number; lvLow: number; lvHigh: number;
};
export const CURSOR_MODES = ['OFF', 'T', 'V', 'TV'] as const; // the device's Off / Time / Level / Time+Level
export type CursorMode = (typeof CURSOR_MODES)[number];
export const SCOPE_FOLDS = ['ch0', 'ch1', 'hor', 'trig', 'acq'] as const; // the Scope sidebar sections
export type ScopeFold = (typeof SCOPE_FOLDS)[number];
// The Scope readouts on show, `${ch}:${key}` (FC: the channel's hardware counter, not in WAV:MEAS?).
export const MEAS_PICKS = ([0, 1] as const).flatMap((ch) => ['fc', ...MEAS_KEYS].map((k) => `${ch}:${k}` as const));
export type MeasPick = (typeof MEAS_PICKS)[number];
export const MEAS_MAX = 8;
export const TREND_WINDOWS = [10, 60, 600, 3600, 0] as const; // DMM trend, seconds (0: all)
type TrendY = { key: string; lo: number; hi: number }; // `key`: the function and unit it was set in
export type XyStyle = 'dots' | 'lines';
// Y-T trace drawing (views/scopeDisplay.ts): straight lines or sin(x)/x between sparse samples, and how
// long earlier traces stay (persistence, seconds to fade to 1/e; inf keeps them).
export const INTERPS = ['lines', 'sinc'] as const;
export type Interp = (typeof INTERPS)[number];
export const PERSISTS = ['off', '0.5', '2', 'inf'] as const;
export type Persist = (typeof PERSISTS)[number];
export const FFT_SCALES = ['DBV', 'DBFS', 'LIN'] as const;
export type FftScale = (typeof FFT_SCALES)[number];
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
  fwWarn: string | null; // firmware below FW.min or unreadable ('' then): connect waits for answerFw
  model: Model; // detected on connect (SOUR:VOLT? exists on ZT706S only)
  profile: Profile;
  par: boolean; // SYST:PAR on (0.22 level): the meter serves scope and DMM in this session, whatever `profile`
  mode: Mode;
  remote: boolean;
  console: boolean;
  panel: boolean; // the remote front panel (views/RemotePanel.tsx)
  consoleLog: string[];
  shot: boolean;
  fwUpdate: boolean; // the firmware update dialog (views/FirmwareUpdate.tsx)
  games: boolean; // the Retro-Go library dialog (views/Games.tsx), open in every shell like fwUpdate
  fwPreset: FwPreset | null; // an image the firmware dialog opens with instead of the latest release
  // Who holds the link across UI events: a Bode sweep (up to the end of its restore).
  // While set, no live loop runs and a mode switch or the other holder is refused.
  lease: null | 'bode';
  stats: string;
  theme: Theme; // set through theme.ts, which also applies and saves it
  themeChoice: ThemeChoice; // what the picker shows; `theme` is what it resolves to
  // View-only flags: kept out of the dmm/scope slices so toggling them sends no SCPI. Some survive a
  // reload (prefs.ts).
  cursors: CursorMode;
  scopeFolds: ScopeFold[];
  scopeMeas: MeasPick[];
  trendWin: number;
  trendY: TrendY | null;
  fft: boolean;
  fftWin: FftWindow;
  fftScale: FftScale;
  fftSrc: 0 | 1;
  fftSpan: FftSpan;
  fftMarkers: boolean;
  decode: boolean; // read the meter's decoder (DEC:*); never remembered, so off on every load
  decoder: Decoder | null; // null: not read (or Decode off)
  xy: boolean; // the scope plots CH2 against CH1 (the meter itself stays Y-T); off on every load
  xyStyle: XyStyle;
  scopeInterp: Interp;
  scopePersist: Persist;
  bodeCursors: boolean;
  logging: boolean;
  armed: boolean; // waiting for `trig.start`; never while logging
  trig: Trig; // app-only: never in the `dmm` slice, which is diffed into SCPI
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
    tb: number; // index into TIMEBASES
    hoff: number; // seconds, time at screen centre
    trig: ScopeTrig;
    mdepth: number;
    roll: boolean;
    interleave: 'OFF' | 'ON' | 'AUTO'; // AUTO: the firmware's rule (both boards, measured ZT703S 0.21.9)
  };
  scopeStatus: {
    stat: string; srate: number; lastSweep: 'AUTO' | 'NORM';
    fcnt: [number, number]; // hardware counter per channel (CHANn:FCNT?), NaN when not settled
    qual: string; // counter quality, trigger channel only (MEAS:FCNT:QUAL?)
    interleave: { active: boolean; blockers: number } | null; // ACQ:INT:STAT?
    capture: { active: boolean; seq: number; since: number }; // ACQ:PROG?; since = host time this record started
  };

  gen: { shape: Shape; freq: number; duty: number; prof: 'DED' | 'LOW' | 'HIGH' | 'CUST'; low: number; high: number; drive: 'FACT' | 'PWM'; amp: number; out: boolean; startup: boolean };
  bode: { start: number; stop: number; custom: boolean; ppd: number; count: number; running: boolean; stopping: boolean; progress: number; at: number | null; points: { f: number; db: number; ph: number }[] };

  set: (p: Partial<State>) => void;
  patch: <K extends 'dmm' | 'scope' | 'gen' | 'bode'>(k: K, p: Partial<State[K]>) => void;
};

// What a reload or close would lose: the DMM log and Bode results exist only in memory.
export const unsavedData = (s: State) => s.dstats.n > 0 || s.bode.running || s.bode.points.length > 0;

export const useDev = create<State>((set) => ({
  link: 'disconnected',
  error: null,
  errors: 0,
  idn: null,
  fwWarn: null,
  model: 'ZT703S',
  profile: 'DS1052',
  par: false,
  mode: 'scope',
  remote: false,
  console: false,
  panel: false,
  consoleLog: [],
  shot: false,
  fwUpdate: false,
  games: false,
  fwPreset: null,
  lease: null,
  update: false,
  offline: false,
  stats: '',
  theme: 'dark',
  themeChoice: 'system',
  cursors: 'OFF',
  scopeFolds: ['ch0', 'hor', 'trig'],
  scopeMeas: ['0:freq', '0:amp', '0:vpp', '0:duty', '1:freq', '1:amp', '1:vpp', '1:duty'], // the device's own set
  trendWin: 60,
  trendY: null,
  fft: false,
  fftWin: 'HANN',
  fftScale: 'DBV',
  fftSrc: 0,
  fftSpan: 'AUTO',
  fftMarkers: false,
  decode: false,
  decoder: null,
  xy: false,
  xyStyle: 'dots',
  scopeInterp: 'lines',
  scopePersist: 'off',
  bodeCursors: false,
  logging: false,
  armed: false,
  trig: NO_TRIG,

  dmm: { func: 'VDC', auto: true, range: 0, hold: false, holdMode: 'MAN', rel: false, cj: null, tcType: null },
  ranges: [],
  fahrenheit: false,
  tc: null,
  tcCj: 25,
  reading: null,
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
      { on: true, coup: 'DC', probe: 1, vdivMv: 1000, offsetDiv: 0 },
      { on: false, coup: 'DC', probe: 1, vdivMv: 1000, offsetDiv: 0 },
    ],
    tb: 15,
    hoff: 0,
    trig: { type: 'EDGE', src: 1, slope: 'POS', level: 0, nrej: false, pos: 50, when: 'GRE', tLow: 1e-6, tUpp: 1e-5, lvLow: 0, lvHigh: 0 },
    mdepth: 131072,
    roll: false,
    interleave: 'OFF',
  },
  scopeStatus: { stat: '—', srate: NaN, lastSweep: 'AUTO', fcnt: [NaN, NaN], qual: '', interleave: null, capture: { active: false, seq: NaN, since: 0 } },

  gen: { shape: 'SIN', freq: 1000, duty: 50, prof: 'DED', low: 0, high: 4095, drive: 'FACT', amp: 3, out: false, startup: false },
  bode: { start: 10, stop: 100_000, custom: false, ppd: 10, count: 100, running: false, stopping: false, progress: 0, at: null, points: [] },

  set: (p) => set(p),
  patch: (k, p) => set((s) => ({ [k]: { ...s[k], ...p } }) as Partial<State>),
}));
