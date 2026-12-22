// What the connected device can do, learned once on connect: the only device knowledge outside src/caps/.
import type { DmmFunc, Profile, Shape, Slope, TrigType } from '../device';
import { t } from '../i18n';

import { learnOpenosc, OPENOSC_CONNECT, openoscCaps, openoscProfile, type Model } from './openosc';
import { contractProfile, learnContract } from './contract';

export type { Model } from './openosc';
// Which of two OpenOSC versions is newer (release lists, images): not a device check.
export { fwAtLeast as versionAtLeast } from './openosc';
export { allowOf, NOT_REPORTED, Refused } from './contract';

// Before any connect: the views show what a ZT703S on unknown firmware offers.
export const noDevice = () => openoscCaps('ZT703S', undefined);

// The board a firmware image must be for: the connected (or last) OpenOSC device's, else the default's.
export const installBoard = (c: Caps): Model => (c.install ?? noDevice().install!).board;

// The connect screen's title and its firmware line.
export const connectTexts = OPENOSC_CONNECT;

// The link as the adapters use it (io's Link), so src/caps/ needs nothing from src/io/.
export type Link = {
  q(cmd: string): Promise<string>;
  texts(cmds: string[]): Promise<string[]>;
  identify(tries?: number): Promise<unknown>;
};

// Once per connect and reconnect, after *IDN?, before the panel opens: OpenOSC by its maker, any other device by
// its SYST:CAP? alone (throws Refused when that doesn't describe a device the panel can drive).
export function learnCaps(link: Link, idn: string): Promise<Caps> {
  const [maker = '', model = '', , fw = ''] = idn.split(',').map((x) => x.trim());
  return maker === 'OpenOSC' ? learnOpenosc(link, fw || undefined) : learnContract(link, { maker, model, fw });
}

// The profile the unprefixed commands follow, null when the reply names none. idn: an *IDN? reply already in hand.
// other: a contract device's SYST:MODE? word when it shows neither instrument, else null.
export const readProfile = (link: Link, c: Caps, idn?: string, other?: (word: string | null) => void): Promise<Profile | null> =>
  c.commands ? contractProfile(link, c, other) : openoscProfile(link, c, idn);

// Trigger types beyond Edge (TRIG:MODE and its settings).
export const qualTrig = (c: Caps) => c.scope.trigTypes.length > 1;

// A reason or note, translated where it is shown (the language can change while connected).
export type Msg = { text: string; values?: Record<string, string | number> };
export const msgText = (m: Msg | undefined) => (m ? t(m.text, m.values) : undefined);

// The features a device may lack, each with the reason shown on its disabled control.
export type Feature = 'ch2' | 'bode' | 'files' | 'cal' | 'qualTrig' | 'xy' | 'math' | 'arb' | 'shapes' | 'decoderSetup' | 'panelKeys' | 'install';

// A part the caller only reaches once the device has it (its instrument is on): a missing one is a bug, not a limit.
export function need<K extends 'gen' | 'dmm' | 'decoder'>(c: Caps, k: K): NonNullable<Caps[K]> {
  const part = c[k];
  if (!part) throw new Error(`The device has no ${k}`);
  return part as NonNullable<Caps[K]>;
}

export type GenCaps = NonNullable<Caps['gen']>;

// A value by bands of an input: the first band's value whose bound holds, else `rest`.
export type Steps = { bands: [number, number][]; rest: number };

export type Caps = {
  board: string; // label only, never branched on
  firmware: string; // label only
  firmwareAsk: { title: Msg; body: Msg } | null; // older than the panel supports, or unreadable: the user decides before anything polls
  channels: 1 | 2;
  scope: {
    timebases: number[]; // s/div
    xyMaxTb: number; // s/div: the slowest timebase X-Y and MATH take
    rollTb: number; // s/div: Roll (Auto, Edge, ACQ:ROLL on) from here
    vdivMv: number[]; // at the input, 1X
    probes: number[];
    depths: number[]; // ACQ:MDEP choices
    depthShared: boolean; // a depth is the whole budget, two inputs on share it (OpenOSC); false: samples a record
    trigTypes: Exclude<TrigType, 'VID'>[];
    slopes: Slope[]; // Edge slope choices
    interleave: boolean;
    interleaveNote: Msg;
    frames: boolean; // WAV:FRAM? both channels from one capture, WAV:POIN:MODE PEAK, WAV:MEAS?, MMEM
    preview: boolean; // WAV:VIEW?
    grouped: boolean; // ACQ:STAT? / ACQ:SETT?
    mean: boolean; // WAV:POIN:MODE MEAN, DISP:CONT REDUCTION
    view: boolean; // DISP:CONT? POSITION<n>
    swap: boolean; // SYST:SET? "display.swap_channels"
    calibration: boolean;
  };
  // null: the device has no such part; its instrument is off and nothing about it is sent or checked.
  gen: {
    maxHz: Record<Shape, number>; // 0: the shape doesn't exist
    minHz: number;
    duty: { min: number; max: number; step: number };
    level: 'dac' | 'amp' | 'fixed';
    fixedLabel: Msg | null;
    fixedNote: Msg | null;
    ack: boolean; // each generator command waits for *OPC?
    settleS: number; // extra time per Bode point
    halvesScope: boolean; // output on the capture's bus: the scope's top rate halves while it plays (DAC shapes, AWG)
    sineByAmp: Steps | null; // the sine's top Hz by amplitude: [V, Hz] at or under that V
    ampMax: { shapes: Partial<Record<string, Steps>>; rest: number } | null; // 'amp' level: the top V, [Hz, V] under that Hz
    amp: { min: number; step: number; note: Msg } | null; // 'amp' level: its lowest V, its step, the line under it ({cap}: the top)
    dacTopV: number | null; // 'dac' level: the output at code 4095, unloaded
    offset: { min: number; max: number; step: number } | null; // SOUR:VOLT:OFFS in V (contract GENOFF)
    arb: { minPts: number; maxPts: number; maxRate: number } | null;
    arbNote: Msg | null;
  } | null;
  dmm: {
    counts: number;
    prefix: boolean; // DMM: in front of the meter's profile commands
    nativeTc: boolean; // SYST:DMM:TEMP:TYPE
    valueText: boolean; // R and C with each value's own prefix
    loop: boolean; // CONF:LOOP
    warn: boolean; // SYST:DMM:CONT? WARN*
    funcs: DmmFunc[]; // the functions it offers
  } | null;
  session: {
    oneSession: boolean; // a mode switch keeps the USB port (no re-enumeration)
    par: boolean; // SYST:PAR?
    prof: boolean; // SYST:PROF?
    both: boolean; // scope and meter answer at once: no SYST:MODE, no profile to follow
  };
  decoder: { setup: boolean; protocols: string[]; irRc: boolean } | null;
  files: boolean; // MMEM: the meter's own files
  signal: boolean; // SYST:WIRE:RSSI?
  buzzer: boolean; // SYST:WIRE:BUZZ
  tone: boolean; // WAV:TONE?
  panelKeys: boolean; // SYST:KEY: a panel key pressed over SCPI (src/panel.ts)
  features: Record<string, boolean>; // label only (the agent's identify): the firmware's gated features by name
  // The firmware installed through OpenOSC's own Recovery (firmware update, Retro-Go build): the board an image must
  // be for and the version running. null: not OpenOSC, never offered.
  install: { board: Model; version: string | undefined } | null;
  commands: string[] | null; // all the device may hear (Link.allow, COMMANDS.md); null: OpenOSC, everything
  why: Partial<Record<Feature, Msg>>;
};
