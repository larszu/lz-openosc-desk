// What each view offers on the connected device: disabled controls with their reason, hidden items and offered
// lists, all from the capability record. Pure, so check-screens can record them for every fixture device.
import { bodeEta, bodeMaxHz, dmmFormatter, genHalvesScope, TRIG_TYPES, type DmmFunc, type LinkKind, type Mode, type Shape, type Workspace } from '../device';
import { fmtHz } from '../format';
import { decOptions, decProtocols, type DecField } from '../decoder';
import { N_, t } from '../i18n';
import { MEAS_MAX, MEAS_PICKS, useDev, type MeasPick, type State } from '../store';
import { allowOf, msgText, need, NOT_REPORTED, type Caps, type Feature } from '../caps';
import { derivedOff, modeOff, twoInputs } from '../caps/derive';

// The connected device as the views see it.
export type Device = Caps;
export const deviceOf = (s: Pick<State, 'caps'>): Device => s.caps;
export const useDevice = () => useDev(deviceOf);

type Gen = State['gen'];
type Ch = { on: boolean }[];
// The device's own reason when it gave one, else a plain one: a control is off by its capability, never by a reason.
const why = (d: Device, f: Feature, plain: string) => msgText(d.why[f] ?? { text: plain });

// App header, footer, PNG name
export const boardLabel = (d: Device) => d.board;
export const firmwareLabel = (d: Device) => d.firmware;
export function workspaceOff(d: Device, id: Workspace) {
  if (id === 'arb') return d.gen?.arb ? null : why(d, 'arb', N_('This generator has no arbitrary waveform'));
  return id === 'decoder' && !d.decoder ? t('This device has no decoder') : null;
}
export const modeTabOff = (d: Device, m: Mode) => msgText(modeOff(d, m) ?? undefined) ?? null;
export const filesOff = (d: Device) => modeTabOff(d, 'files');
export const panelKeysOff = (d: Device) => (d.panelKeys ? null : why(d, 'panelKeys', N_('This device takes no panel keys')));
export const installOff = (d: Device) => (d.install ? null : why(d, 'install', N_('This device has no OpenOSC Recovery')));
export const calOff = (d: Device) => (d.scope.calibration ? null : why(d, 'cal', N_('This device has no scope calibration')));

// Scope: channels, lists, acquisition
export const ch2Off = (d: Device) => msgText(twoInputs(d) ?? undefined);
export const scopeChannels = (d: Device): (0 | 1)[] => (d.channels === 1 ? [0] : [0, 1]);
export const measSources = (d: Device): (0 | 1 | 2)[] => (d.channels === 1 ? [0] : [0, 1, 2]); // CH2 and MATH columns
// Saved readout picks this device can show; the rest stay saved for a device that has their source.
const ownPick = (d: Device) => (p: MeasPick) => measSources(d).includes(+p[0] as 0);
export const shownMeasPicks = (d: Device, picks: MeasPick[]) => picks.filter(ownPick(d));
// The picks after ticking `p`: hidden ones are kept while the total stays within MEAS_MAX.
export function toggleMeasPick(d: Device, picks: MeasPick[], p: MeasPick): MeasPick[] {
  const shown = shownMeasPicks(d, picks), next = shown.includes(p) ? shown.filter((x) => x !== p) : [...shown, p];
  const kept = picks.filter((x) => !ownPick(d)(x)).slice(0, Math.max(0, MEAS_MAX - next.length));
  return MEAS_PICKS.filter((x) => next.includes(x) || kept.includes(x));
}
export const probeChoices = (d: Device) => d.scope.probes;
export const vdivSteps = (d: Device) => d.scope.vdivMv;
// The time/div steps offered (s/div); in X-Y only those the meter's X-Y takes.
export const timebaseSteps = (d: Device, xy: boolean) => (xy ? d.scope.timebases.filter((tb) => tb <= d.scope.xyMaxTb) : d.scope.timebases);
// A value's place in its step list; one off the list (the meter's 200 ms knob under X-Y) sits where it would go, so a step
// down lands on the nearest step below it.
export const stepAt = (steps: number[], v: number) => (steps.includes(v) ? steps.indexOf(v) : steps.filter((x) => x < v).length);
export const memDepths = (d: Device, ch: Ch) => d.scope.depths.map((x) => (d.scope.depthShared && ch[0].on && ch[1].on ? x / 2 : x));
// A control whose command the device doesn't list (COMMANDS.md): off, with the reason. OpenOSC lists none: all on.
export const cmdOff = (d: Device, cmd: string): string | undefined =>
  !d.commands || allowOf(d.commands)(cmd) ? undefined : msgText(NOT_REPORTED)!;
export const genHalved = (d: Device, g: Gen) => !!d.gen && genHalvesScope(d.gen, g);
export const samplesShown = (d: Device) => d.scope.mean;
export const overviewShown = (d: Device) => d.scope.frames;
export const interleaveOff = (d: Device) => (d.scope.interleave ? undefined : ch2Off(d) ?? t('This device has no interleave'));
export const interleaveNote = (d: Device) => msgText(d.scope.interleaveNote)!;
// Every trigger type, those the device lacks off with the reason (Edge is always on).
export const trigTypes = (d: Device) =>
  TRIG_TYPES.map((o) => ({ ...o, off: d.scope.trigTypes.includes(o.id as never) ? undefined : why(d, 'qualTrig', N_('This device has no such trigger')) }));
export function xyOff(d: Device, ch: Ch) {
  const off = derivedOff(d).xy;
  if (off) return msgText(off)!;
  return ch[0].on && ch[1].on ? null : t('X-Y needs CH1 and CH2 on');
}
// A readout kind with no CH1 pick (phase/delay: CH2 against CH1) on a one-input device.
export const measKindOff = (d: Device, ch1Pick: boolean) => (ch1Pick ? undefined : ch2Off(d));

// Decoder
export const decoderSetup = (d: Device) => !!d.decoder?.setup;
export const decProtocolChoices = (d: Device) =>
  d.decoder ? decProtocols(d.decoder).map((p) => ({ ...p, off: p.lines === 'both' ? ch2Off(d) : undefined })) : [];
export const decFieldOptions = (d: Device, f: DecField & { kind: 'choice' }) => decOptions(f, ch2Off(d));
export const decoderOffText = (d: Device) => (decoderSetup(d) ? undefined : why(d, 'decoderSetup', N_('The decoder is off at the meter: turn it on there.')));

// Generator
// The Generator tab and its workspaces open only where the device has one (modeOff).
const gen = (d: Device) => need(d, 'gen');
export const genSpec = gen;
export const shapeOff = (d: Device, shape: Shape) => (gen(d).maxHz[shape] ? undefined : why(d, 'shapes', N_('This generator has no such shape')));
export const levelPanel = (d: Device) => gen(d).level;
export const fixedLevelLabel = (d: Device) => msgText(gen(d).fixedLabel ?? undefined);
export const fixedLevelNote = (d: Device) => msgText(gen(d).fixedNote ?? undefined);
export const arbLimits = (d: Device) => d.gen?.arb ?? null;
export const arbNote = (d: Device) => msgText(gen(d).arbNote ?? undefined) ?? null;

// Bode
export const bodeSineMax = (d: Device, amp: number) => bodeMaxHz(gen(d), amp);
export const bodeSineText = (d: Device, amp: number) => {
  const top = fmtHz(bodeSineMax(d, amp), true);
  return gen(d).sineByAmp ? t('Sine, up to {top} at {amp} V.', { top, amp: amp.toFixed(1) }) : t('Sine, up to {top}.', { top });
};
export const bodeTime = (d: Device, plan: number[], via: LinkKind) => bodeEta(plan, d, via);

// Multimeter
// The Multimeter tab opens only where the device has one; its format also serves a recording shown after one.
export const dmmFormat = (d: Device, func: DmmFunc | undefined) => dmmFormatter(!!d.dmm?.valueText, func);
export const dmmNativeTc = (d: Device) => !!d.dmm?.nativeTc;
export const hasLoop = (d: Device) => !!d.dmm?.loop;
// The function buttons: each group with only the functions the device offers, empty groups dropped.
export const funcGroups = (d: Device, groups: DmmFunc[][]) => groups.map((g) => g.filter((f) => !!d.dmm?.funcs.includes(f))).filter((g) => g.length);
export const dmmCounts = (d: Device) => need(d, 'dmm').counts;
