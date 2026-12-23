// Multimeter: config read/write, reading poll loop and parsing. The logging rules are in ../dmmlog.
import { adapter } from './adapter';
import { HOLD_MODES, LINK_LABEL, type DmmFunc, type VoltWarn } from '../device';
import { clearLog, dmmCsvParts, logReading, measuredAs, nativeTc, recChanged, shownFunc } from '../dmmlog';
import { TEST_CSV_HEADER, testCsvLine, testReading } from '../dmmtest';
import { emptyStats } from '../stats';
import { LOOP_ROWS, parseLoopSet, parseOptions, type LoopRow } from '../loop';
import { sleep } from '../link';
import type { State } from '../store';
import { tcCelsius, tcOf, type TcType } from '../thermocouple';
import { t } from '../i18n';
import { need } from '../caps';
import { dataPolled } from './dmmWatch';
import { alert, alive, ctl, downloadCsv, get, lastSent, link, now, num, on, onOff, remote, set } from './core';

type Dmm = State['dmm'];

const CONF: Record<DmmFunc, string> = {
  VDC: 'CONF:VOLT:DC', VAC: 'CONF:VOLT:AC', MVDC: 'CONF:MVOL:DC', MVAC: 'CONF:MVOL:AC',
  ADC: 'CONF:CURR:DC', AAC: 'CONF:CURR:AC', MADC: 'CONF:MCUR:DC', MAAC: 'CONF:MCUR:AC',
  RES: 'CONF:RES', CONT: 'CONF:CONT', DIOD: 'CONF:DIOD', CAP: 'CONF:CAP', TEMP: 'CONF:TEMP', LOOP: 'CONF:LOOP',
};

// v022: the meter has its own thermocouple types. The type goes before CONF:TEMP, so the first reading after
// the function change is already of that type.
export function dmmDiff(a: Dmm, b: Dmm, v022 = false): string[] {
  const c = typeCmd(a, b, v022);
  if (a.func !== b.func) return [...c, CONF[b.func]]; // a function change resets range/hold/rel on the device
  if (a.auto !== b.auto) c.push(`AUTO ${onOff(b.auto)}`);
  if (!b.auto && (a.range !== b.range || a.auto !== b.auto)) c.push(`RANGe ${b.range + 1}`);
  if (a.holdMode !== b.holdMode) c.push(`SYST:DMM:HOLD:MODE ${b.holdMode}`);
  if (a.hold !== b.hold) c.push(`SYST:DMM:HOLD ${onOff(b.hold)}`);
  if (a.rel !== b.rel) c.push(`SYST:DMM:REL ${onOff(b.rel)}`);
  // A value selects the Manual junction. Never NONE: that leaves Type K for DC mV, and the MCU
  // junction has no SCPI (meter menu only), so `null` just means "not set from here".
  if (b.cj !== null && a.cj !== b.cj) c.push(`SYST:DMM:TEMP:CJUN ${b.cj}`);
  return c;
}

// DMM profile commands (not SYST:DMM:) carry DMM: on the 0.22 level (0.22.10, SCPI_DESKTOP.md): it reaches the
// DMM in either profile, also under SYST:PAR, where a bare AUTO in the scope profile is the scope's Auto Setup.
const dmmCaps = () => need(get().caps, 'dmm');
const METER_CMD = /^(CONF:|AUTO|RANGe|FUNC|READ\?)/;
const toMeter = (lines: string[]) => (dmmCaps().prefix ? lines.map((c) => (METER_CMD.test(c) ? `DMM:${c}` : c)) : lines);

const typeCmd = (a: Dmm, b: Dmm, v022: boolean) => (v022 && a.tcType !== b.tcType ? [`SYST:DMM:TEMP:TYPE ${b.tcType ?? 'K'}`] : []);

// Field 0 of SYST:DMM:RES?, in the firmware's order (scpi/meter.cpp resultCode). 13 is "unknown"; a code with
// no entry gets no function, so no view shows its reading and nothing logs it.
const BY_ID: (DmmFunc | undefined)[] = ['VDC', 'VAC', 'RES', 'CONT', 'DIOD', 'CAP', 'ADC', 'AAC', 'MVDC', 'MVAC', 'MADC', 'MAAC', 'TEMP', undefined, 'LOOP'];

let discardNext = false;
let confBusy = false; // our CONF is out: the meter answers the old function until it settles
let lastFunc = '';
// Outlives the loop: a view change restarts it, and the reading it finds must not be recorded again.
let lastSeq = NaN;
const UNIT_Q = 'SYST:DMM:TEMP:UNIT?';
const TYPE_Q = 'SYST:DMM:TEMP:TYPE?'; // 0.22 level only

export async function flushDmm(a: Dmm, b: Dmm) {
  const dmm = get().caps.dmm;
  if (!dmm) return;
  const c = dmmDiff(a, b, dmm.nativeTc);
  if (!c.length) return;
  // CONF changes the function, SYST:DMM:TEMP:TYPE (0.22 level) what TEMP converts: either way the reading
  // in flight is of the old one.
  const conf = c.some((x) => /^(CONF:|SYST:DMM:TEMP:TYPE )/.test(x));
  confBusy = conf;
  // CONF waits for the meter chip, up to 8 s. From 0.22.10 a range or AUTO change holds the next reply
  // until done too (SCPI_DESKTOP.md); harmless earlier, where the reply comes at once.
  const slow = conf || c.some((x) => /^(AUTO|RANGe) /.test(x));
  const err = await ctl(toMeter(c), slow ? 12000 : undefined).finally(() => { confBusy = false; });
  if (!conf) return;
  // Only an accepted CONF changes the function: a refused one leaves the old readings valid. Set after
  // the reply, so a RES? already in flight can't consume discardNext (Link answers batches in order).
  if (!err) { discardNext = true; clearReading(); }
  // Type K is refused (-221) while no cold junction is configured (DataAccess::selectDmmFunction). With a
  // manual junction stored, -221 means something else (busy); a timeout is never about the junction.
  set({ junctionNeeded: b.func === 'TEMP' && b.cj === null && !!err?.startsWith('-221') });
  await readDmmCfg().catch(() => {}); // the loop's FUNC? poll catches up
}

function funcFromDevice(s: string, ranges: number[]): DmmFunc | null {
  const f = s.replace(/"/g, '').trim().toUpperCase();
  const small = ranges.length > 0 && Math.max(...ranges) < 1; // mV / mA report as VOLT / CURR
  const map: Record<string, DmmFunc> = {
    VOLT: small ? 'MVDC' : 'VDC', 'VOLT AC': small ? 'MVAC' : 'VAC',
    CURR: small ? 'MADC' : 'ADC', 'CURR AC': small ? 'MAAC' : 'AAC',
    RES: 'RES', CONT: 'CONT', DIOD: 'DIOD', CAP: 'CAP', TEMP: 'TEMP', LOOP: 'LOOP',
  };
  return map[f] ?? null;
}

// coded: the function of the latest reading's code, from an adapter's device (no FUNC?).
async function readDmmCfg(coded?: DmmFunc) {
  // FUNC2 FREQ: SYST:DMM:RES? reports the secondary (AC Hz) only after it; the flag is off at boot.
  // *CLS: CJUN? queues -230 when no junction is stored; don't leave it for the console to report.
  const v022 = dmmCaps().nativeTc;
  const [func, list, auto, hold, rel, hmode, cjun, unit, type] = await link.texts(toMeter(['FUNC2 FREQ', 'FUNC?', 'SYST:DMM:RANG:LIST?', 'AUTO?', 'SYST:DMM:HOLD?', 'SYST:DMM:REL?', 'SYST:DMM:HOLD:MODE?', 'SYST:DMM:TEMP:CJUN?', UNIT_Q, ...(v022 ? [TYPE_Q] : []), '*CLS']));
  const ranges = list.split(',').slice(1).map(Number).filter(Number.isFinite);
  const f = funcFromDevice(func, ranges) ?? coded ?? null;
  const fahrenheit = unit === 'F';
  const temp = f !== null && measuredAs(f, get().tc, v022).func === 'TEMP';
  if ((func !== lastFunc && lastFunc) || (temp && fahrenheit !== get().fahrenheit)) clearReading();
  lastFunc = func;
  set({ ranges, fahrenheit });
  // The meter still answers its old function while our CONF settles or a newer edit waits to be sent:
  // applying it would undo that edit (and its thermocouple type) before it reaches the meter.
  if (confBusy || unsent()) return;
  const holdMode = HOLD_MODES.find((h) => hmode.toUpperCase().startsWith(h));
  const cj = num(cjun); // the stored manual junction; NAN (-230) when none is set
  remote('dmm', { ...(f ? { func: f } : {}), ...(holdMode ? { holdMode } : {}), ...meterType(v022, type), ...(adapter?.dmmFlags({ auto, hold, rel }) ?? { auto: on(auto), hold: on(hold), rel: on(rel) }), cj: Number.isFinite(cj) ? cj : null }, true);
  typeInUse(v022, f);
  await loopShown(f);
}

// The meter's Voltage warning (Measurement menu): WARNING answers `1,"On"`, the thresholds whole volts.
const WARN_Q = ['SYST:DMM:CONT? WARNING', 'SYST:DMM:CONT? WARNDC', 'SYST:DMM:CONT? WARNAC'];
function voltWarn([on, dc, ac]: string[]): VoltWarn | null {
  const [o, d, a] = [on, dc, ac].map((r) => (/^\d+(,|$)/.test(r ?? '') ? parseInt(r) : NaN)); // not -113,"…"
  return [o, d, a].every(Number.isFinite) ? { on: o === 1, dc: d, ac: a } : null;
}

// The meter's thermocouple type (0.22 level), set on its keys too; nothing when unknown or below the level.
function meterType(v022: boolean, reply: string | undefined): Partial<Dmm> {
  const tcType = v022 ? tcOf(reply) : undefined;
  return tcType === undefined ? {} : { tcType };
}

// The type in use after a config read. On the 0.22 level the meter's, on its temperature function (from the
// store after remote(), which keeps a just-sent edit over a stale reply). Below it an app type lives only on
// DC mV: the meter's keys (mV → Type K) or a refused CONF end it.
function typeInUse(v022: boolean, f: DmmFunc | null) {
  if (v022) set({ tc: get().dmm.func === 'TEMP' ? get().dmm.tcType : null });
  else if (f && f !== 'MVDC' && get().tc) set({ tc: null });
}

// A local edit of the `dmm` slice not flushed yet (`flush` sets `lastSent` when it sends).
const unsent = () => lastSent.dmm !== undefined && get().dmm !== lastSent.dmm;

type Poll = { func?: string; n: number; winT: number; cfgDue: number };

export async function dmmLoop(id: number) {
  const p: Poll = { n: 0, winT: now(), cfgDue: 0 };
  while (alive(id)) {
    let waited = false;
    try {
      waited = await poll(p);
    } catch {
      if (link.closed) break;
      dataPolled(false);
      p.cfgDue = 0; // a query timed out (Link has resynced): re-read the config, keep polling
    }
    if (now() - p.winT > 2000) {
      set({ stats: t('{link} · {rate} readings/s · errors {errors}', { link: LINK_LABEL[link.kind], rate: ((p.n * 1000) / (now() - p.winT)).toFixed(1), errors: get().errors }) });
      p.n = 0; p.winT = now();
    }
    if (!waited) await sleep(100); // DMM queries cost ~0.5 ms; the meter chip gives ~3 readings/s
  }
}

// A hidden tab runs timers about once a second (Chrome, Firefox), so there READ? paces the loop: the
// firmware answers it at the meter's next reading (2 s at most, then NAN/-230), and RES? right after it
// carries that reading (every sequence number, ~330 ms apart, ZT703S 0.21.19). Not while visible: an
// edit would wait behind it, up to 2 s on a slow function. Under HOLD it answers NAN/-221 at once.
const waitsForReading = () => typeof document !== 'undefined' && document.hidden && !get().dmm.hold;

const isNew = (f: string[]) => f.length >= 10 && +f[9] !== lastSeq;

// True when the meter itself paced this pass (READ? answered a reading).
async function poll(p: Poll): Promise<boolean> {
  if (!p.cfgDue) { await readDmmCfg(); p.cfgDue = now() + 1500; }
  const wait = waitsForReading(), type = watchesType();
  const replies = await link.texts(toMeter([...(wait ? ['READ?', 'SYST:DMM:RES?', '*CLS'] : ['SYST:DMM:RES?']), ...(type ? [TYPE_Q] : [])]));
  // SYST:DMM:RES?: func id, value, status, sec value, sec qty, range idx, range mode, HOLD, REL, seq, ts
  const f = replies[wait ? 1 : 0].split(',');
  dataPolled(isNew(f));
  if (f.length >= 10) {
    // A type changed on the meter's keys: this reading may be of either type, so it is not used.
    if (type && typeMoved(replies.at(-1))) { lastSeq = +f[9]; await readDmmCfg(); }
    else if (+f[9] !== lastSeq) await take(p, f);
    // Range index is 1-based, 0 = unknown (scpi/meter.cpp): keep the last known one then.
    remote('dmm', { ...(f[6] !== '-1' ? { auto: f[6] === '1' } : {}), ...(+f[5] > 0 ? { range: +f[5] - 1 } : {}), hold: f[7] === '1', rel: f[8] === '1' });
  }
  if (now() > p.cfgDue) {
    p.cfgDue = now() + 1500;
    await readDeviceSide();
  }
  return wait && replies[0] !== 'NAN';
}

// 0.22 level on temperature: the meter's type is read with every reading (one more ~0.5 ms query), since
// RES? doesn't say which type a temperature is of and the meter's keys can change it while logging.
const watchesType = () => nativeTc(get()) && get().dmm.func === 'TEMP';
const typeMoved = (reply: string | undefined) => tcOf(reply) !== undefined && tcOf(reply) !== get().dmm.tcType;

// A reading not seen before.
async function take(p: Poll, f: string[]) {
  lastSeq = +f[9];
  p.n++;
  // FUNC? says VOLT for V and mV alike (CURR for A and mA): the reading's id shows a change on the
  // meter's keys. Read the new ranges before the reading is used.
  if (p.func !== f[0] && (p.func !== undefined || adapter)) await readDmmCfg(adapter ? BY_ID[+f[0]] : undefined); // an adapter's: also its first
  p.func = f[0];
  // The first reading after CONF is a settling placeholder (read 0 in 3 of 3 tests).
  if (discardNext) discardNext = false;
  else pushReading(f);
}

// What the device can change by itself: the function on its keys, the temperature unit in its menu,
// Remote ending (MENU hold) or starting from its menu.
async function readDeviceSide() {
  const temp = shownFunc(get()).func === 'TEMP'; // also an app thermocouple type: °C / °F follows the meter
  const menu = menuShown();
  const [func, rem, ...rest] = await link.texts(toMeter(['FUNC?', 'SYST:REM?', ...MENU_Q[menu], ...(temp ? [UNIT_Q] : [])]));
  const unit = temp ? rest.at(-1) : undefined;
  applyMenu(menu, rest);
  if (rem !== 'NAN' && on(rem) !== get().remote) set({ remote: on(rem) });
  if (func !== lastFunc || (temp && (unit === 'F') !== get().fahrenheit)) await readDmmCfg();
  else if (menu === 'loop' && !get().loopNames) await readLoopNames();
}

// Meter menu settings that belong to the shown function, read with FUNC? so they follow the meter's keys at no
// cost elsewhere: the Voltage warning in V DC / V AC (0.23 level), the 4-20 mA loop's in the loop.
type Menu = 'warn' | 'loop' | 'none';
function menuShown(): Menu {
  if (dmmCaps().warn && /^V(DC|AC)$/.test(get().dmm.func)) return 'warn';
  return inLoop() ? 'loop' : 'none';
}

function applyMenu(menu: Menu, replies: string[]) {
  if (menu === 'warn') set({ voltWarn: voltWarn(replies) });
  if (menu === 'loop') set({ loopSet: parseLoopSet(replies.slice(0, LOOP_Q.length)) });
}

// The meter's 4-20 mA loop (0.23.30): its settings are the meter's, set on its menu too. Read while the loop shows
// (readDeviceSide, every 1.5 s), once when it starts showing (readDmmCfg), and after the panel writes one.
const LOOP_Q = LOOP_ROWS.map((row) => `SYST:DMM:CONT? ${row}`);
const MENU_Q: Record<Menu, string[]> = { warn: WARN_Q, loop: LOOP_Q, none: [] };
const inLoop = () => dmmCaps().loop && get().dmm.func === 'LOOP';

// On entering the loop its rows are read once (after our CONF:LOOP the poll's code-14 config read finds them
// read); on leaving they are dropped, so a return reads them again instead of showing the last visit's.
async function loopShown(f: DmmFunc | null) {
  if (f === 'LOOP' && inLoop() && !get().loopSet) await readLoop();
  else if (f && f !== 'LOOP' && get().loopSet) set({ loopSet: null });
}

async function readLoop() {
  set({ loopSet: parseLoopSet(await link.texts(LOOP_Q)) });
  if (!get().loopNames) await readLoopNames();
}

// Preset and unit names, once per link (the meter's lists: the pickers never offer what it lacks).
async function readLoopNames() {
  const presets = await readOptions('LOOPPRESET');
  const units = await readOptions('LOOPUNIT');
  set({ loopNames: presets.length && units.length ? { presets, units } : null });
}

// SYST:DMM:CONT:OPT? pages a list: the next page starts at the count read so far. [] when unreadable.
async function readOptions(row: string): Promise<string[]> {
  const names: string[] = [];
  for (;;) {
    const page = parseOptions(await link.q(`SYST:DMM:CONT:OPT? ${row}${names.length ? `,${names.length}` : ''}`));
    if (!page) return [];
    names.push(...page.names);
    if (!page.names.length || names.length >= page.total) return names;
  }
}

// One loop setting, then all of them again: a preset sets four rows, the resolution rounds the endpoints, an
// endpoint makes the preset Custom. LOOPRESET is an action (a value gets -108). `ctl` toasts a refusal.
export async function setLoop(row: LoopRow, value?: number): Promise<string | null> {
  const err = await ctl([value === undefined ? `SYST:DMM:CONT ${row}` : `SYST:DMM:CONT ${row},${value}`]);
  await readLoop().catch(() => {}); // the loop's next device-side read catches up
  return err;
}

type Reading = NonNullable<State['reading']>;

// One SYST:DMM:RES? reply in the shown unit.
function readingOf(f: string[], s: Pick<State, 'fahrenheit' | 'tc' | 'tcCj' | 'caps'>): Reading {
  const func = BY_ID[+f[0]];
  return { ...valueOf(f, s), ...(func ? measuredAs(func, s.tc, nativeTc(s)) : {}) };
}

function valueOf(f: string[], s: Pick<State, 'fahrenheit' | 'tc' | 'tcCj' | 'caps'>): Reading {
  const raw = num(f[1]), status = +f[2], sec = num(f[3]);
  // Overload is NAN with status 6; 1E+9 is the sentinel of MEAS?.
  const over = status === 6 || raw >= 9e8;
  const blank = !over && (status === 14 || !Number.isFinite(raw));
  if (s.tc && BY_ID[+f[0]] === 'MVDC' && !nativeTc(s)) return tcReading(s.tc, raw, over, blank, f, s);
  const fahrenheit = s.fahrenheit;
  // Temperature (function 12) is always °C here, the meter converts only its screen. Under REL it is
  // a difference: no +32.
  const shown = fahrenheit && f[0] === '12' ? raw * 1.8 + (f[8] === '1' ? 0 : 32) : raw;
  return { v: over || blank ? null : shown, over, blank, sec: Number.isFinite(sec) && sec !== 0 ? sec : null, seq: +f[9] };
}

// A DC mV reading as the app's thermocouple type. Under REL it is a mV difference: no temperature.
function tcReading(tc: TcType, raw: number, over: boolean, blank: boolean, f: string[], s: Pick<State, 'fahrenheit' | 'tcCj'>): Reading {
  const rel = f[8] === '1';
  const c = over || blank || rel ? null : tcCelsius(tc, raw, s.tcCj);
  const shown = c === null ? null : s.fahrenheit ? c * 1.8 + 32 : c;
  return { v: shown, over: over || (!blank && !rel && c === null), blank: blank || rel, sec: over || blank ? null : raw, seq: +f[9] };
}

function pushReading(f: string[]) {
  const reading = readingOf(f, get());
  set({ reading });
  const func = BY_ID[+f[0]];
  if (!func) return;
  // REL and HOLD readings are not the current: the charge skips them, as the meter's does.
  const event = logReading(func, reading.v, +f[5], f[7] !== '1' && f[8] !== '1');
  if (event && get().trigSound) alert(event === 'start' ? 'high' : 'low');
  testReading(func, reading.v, +f[5]);
}

function clearReading() {
  set({ reading: null, junctionNeeded: false });
}

export async function clearDmmData() {
  clearLog();
  set({ ...recChanged(), recorded: null, dstats: emptyStats() });
  await ctl(['SYST:DMM:STAT:RES']);
}

export function exportDmmLog() {
  downloadCsv('dmm', dmmCsvParts());
}

export function exportTestCsv() {
  const lines = get().test.rows.map(testCsvLine).join('\n');
  downloadCsv('dmm-test', [`${TEST_CSV_HEADER}\n${lines}\n`]);
}
