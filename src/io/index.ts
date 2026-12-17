// Device I/O entry point for the views: connection + profile-switch state machine, the store →
// SCPI sync subscription, and system commands. Instruments live in ./dmm ./scope ./gen ./bode,
// shared plumbing (link, ctl, remote, loop control) in ./core. Timings measured on a real ZT703S
// are cited inline.
import { capsData, capsModel, fwHas, LINK_LABEL, nextSignal, oneInput, parseSwap, rssiOf, SIGNAL_NONE, PROFILE_OF, RECONNECT_MS, reconnectMs, type LinkKind, type Mode, type Profile } from '../device';
import { stopDmmLog } from '../dmmlog';
import { t } from '../i18n';
import { matches, noPortText, sleep, VID, type Transport } from '../link';
import { blePipe, pickBle, wifiUrl, wsPipe } from '../transports';
import { useDev, type State } from '../store';
import { applying, ctl, current, errText, fail, get, type Key, lastSent, link, localAt, now, on, onOff, runLoop, serves, set, stopLoop } from './core';
import { flushDec, leaveDecoder } from './decoder';
import { decodeLoop } from './decode';
import { dmmLoop, flushDmm } from './dmm';
import { filesIdle } from './files';
import { calBegin, calEnd } from './cal';
import { flushGen, readGen } from './gen';
import { readScreen } from './panel';
import { flushScope, forgetWav, scopeLoop } from './scope';

export { download, downloadCsv } from './core';
export { applyPreset, applySetup, decodeData, ensureSetupProbe, exportDecodeCsv, readSetup, saveDecodeOnDevice, type SetupReport } from './decode';
export { mirrorFrame, pressKey } from './panel';
export { clearDmmData, exportDmmLog, exportTestCsv } from './dmm';
export { exportDecCsv } from './decoder';
export { discardSaved, restoreSaved } from './saved';
export { clearHistory, clearRef, freezeRef, historyOn, onHistory, loadRefCsv, scopeData, showHistory, shownMeas, stepHistory } from './scopeData';
export { clearPersist, exportScope, fetchRecord, FFT_MAX, resetMeasStats, WIRELESS_FFT_MAX, scopeAuto, scopeForce, scopeRun, scopeSingle, scopeStop, setOverviewWidth } from './scope';
export { heldZoom, resetZoom, screenWindow, zoomScope } from './scopeZoom';
export { bodeStop, bodeSweep } from './bode';
export { curveTrace, readArb, uploadArb } from './gen';
export { deleteFile, gunzip, listFolder, readFile } from './files';
export { calCancel, calCheck, calProceed, calSave, startGain, startZero } from './cal';

// ---------------------------------------------------------------- sync: store edits → SCPI
const timers: Partial<Record<Key, ReturnType<typeof setTimeout>>> = {};
const FLUSH: { [K in Key]: (a: State[K], b: State[K]) => Promise<void> } = { scope: flushScope, dmm: flushDmm, gen: flushGen, dec: flushDec };

useDev.subscribe((s, prev) => {
  if (applying || s.link !== 'connected') return;
  for (const k of ['scope', 'dmm', 'gen', 'dec'] as const) {
    if (s[k] === prev[k]) continue;
    localAt[k] = now();
    timers[k] ??= setTimeout(() => void flush(k), 60); // coalesce slider drags
  }
});

// Diffs against what was last sent (read at flush time, so edits within 60 ms collapse). One flush per
// slice at a time: edits made while it waits behind a frame read go out together afterwards, rather than
// one queued batch per 60 ms, each restarting the device's capture.
const flushing: Partial<Record<Key, boolean>> = {};
const again: Partial<Record<Key, boolean>> = {};
async function flush<K extends Key>(k: K) {
  timers[k] = undefined;
  if (flushing[k]) { again[k] = true; return; }
  flushing[k] = true;
  try {
    do {
      again[k] = false;
      const cur = get()[k];
      const prev = (lastSent[k] ?? cur) as State[K];
      lastSent[k] = cur as never;
      await FLUSH[k](prev, cur);
    } while (again[k]);
  } finally {
    flushing[k] = false;
  }
}

// The Scope's Decoder workspace is on screen. Leaving it for another workspace switches the meter's decoder
// off (setMode and disconnect do it for the other ways out). `leaveOwed`: an instrument switch away from it
// whose setMode a quicker click superseded; the surviving one sends it. A protocol click still waiting for
// its flush must not follow the OFF.
const decoderShown = () => get().mode === 'scope' && get().workspace.scope === 'decoder';
let leaveOwed = false;
function leave(quick = false) {
  leaveOwed = false;
  clearTimeout(timers.dec);
  timers.dec = undefined;
  return leaveDecoder(quick);
}
const oweLeave = (m: Mode) => { if (decoderShown() && m !== 'scope' && get().link === 'connected') leaveOwed = true; };
async function payLeave() {
  if (decoderShown()) leaveOwed = false; // back on it before the switch was done
  else if (leaveOwed) await leave();
}
useDev.subscribe((s, prev) => {
  if (s.link === 'connected' && s.mode === 'scope' && prev.mode === 'scope' && prev.workspace.scope === 'decoder' && s.workspace.scope !== 'decoder') void leave();
});

// Nothing reads the meter once the link leaves 'connected' (profile switch, disconnect, lost cable):
// a log stops there and keeps its data. A lease belongs to its connection: left set, it would keep the
// next session's loop from starting (startLoop). A Bode sweep takes it again once the same meter is back.
useDev.subscribe((s, prev) => {
  if (prev.link === 'connected' && s.link !== 'connected') {
    stopDmmLog();
    leaveOwed = false; // a meter met later never saw this Decoder
    if (s.lease) set({ lease: null });
  }
});

// ---------------------------------------------------------------- connection + profile switch
let switching = false;
let expectClose = false;
// Bumped by Disconnect. A reconnect or profile switch in progress checks it after each wait and gives up
// quietly: the panel never brings back a device the user disconnected.
let session = 0;
let skipGranted = false;
// How to open the Wi-Fi / Bluetooth link again without a user gesture (reconnect, a switch that lost it).
let wireless: (() => Promise<Transport>) | null = null;
const PROFILE_WAIT_MS = 10_000; // a profile switch: the meter back on USB, or *IDN? naming it over Wi-Fi/BLE

// probe: a profile switch keeps the board, so it skips the board probe.
async function openPort(port: SerialPort, probe = true) {
  link.onClose = null;
  await link.open(port);
  await handshake(probe);
}

async function openWireless(open: () => Promise<Transport>, probe = true) {
  link.onClose = null;
  link.openTransport(await open());
  await handshake(probe);
}

async function handshake(probe: boolean) {
  const idn = await link.identify();
  if (!idn) { await link.close(); throw new Error(t('No OpenOSC reply to *IDN?')); }
  link.onClose = onLinkClosed;
  // par: read again before a switch that needs it (SYST:PAR?), never at connect.
  link.swapped = false;
  set({ ...identity(idn), via: link.kind, par: false, signal: SIGNAL_NONE, voltWarn: null });
  if (probe) await probeBoard();
  await readSwap();
}

// Swap CH1/CH2 is a display setting of the meter; SCPI keeps the physical inputs, so the link maps them (Link.swapped).
// Read once per link: a change made on the meter meanwhile shows after the next connect, and never misroutes a command.
async function readSwap() {
  const { idn, model } = get();
  if (fwHas(idn?.fw, 'v023') && !oneInput(model)) link.swapped = parseSwap(await link.q('SYST:SET? "display.swap_channels"').catch(() => ''));
}

function identity(idn: string) {
  const [, model, serial, fw] = idn.split(',');
  return { idn: { model, serial, fw }, profile: (model === 'XDM1041' ? 'XDM1041' : 'DS1052') as Profile };
}

// *IDN? names only the emulated instrument. SOUR:VOLT (module amplitude) exists on the ZT706S
// only: it answers a number and no error, the ZT703S NAN and -241 "Hardware missing". Generator commands
// work in both profiles. Both replies must agree: one reply left over from the module's previous client
// shifts them, and a NAN read as the error made a ZT703S a ZT706S (Bode offered 10 MHz). Otherwise
// resync and ask again; never clear, the ZT703S, whose limits are the lower ones. On the 0.23 level
// SYST:CAP? names the board; a reply without a known MODEL (a leftover one too) falls back to the probe.
async function probeBoard() {
  const caps = fwHas(get().idn?.fw, 'v023') ? await link.q('SYST:CAP?').catch(() => '') : '';
  set({ tone: capsData(caps, 'TONE') });
  const model = capsModel(caps);
  if (model) return set({ model });
  for (let i = 0; i < 3; i++) {
    const [volt, err] = await link.texts(['*CLS', 'SOUR:VOLT?', 'SYST:ERR?']).catch(() => ['', '']);
    const amplitude = Number.isFinite(parseFloat(volt));
    if (amplitude ? err.startsWith('0,') : err.startsWith('-241')) return set({ model: amplitude ? 'ZT706S' : 'ZT703S' });
    await link.identify(3).catch(() => null);
  }
  set({ model: 'ZT703S' });
}

// Below FW.min or an unreadable version: the user decides before anything polls the meter.
let fwAnswer: ((ok: boolean) => void) | null = null;
function askFw(fw: string | undefined): Promise<boolean> {
  if (fwHas(fw, 'min')) return Promise.resolve(true);
  set({ fwWarn: fw ?? '' });
  return new Promise((resolve) => { fwAnswer = resolve; });
}

export function answerFw(ok: boolean) {
  const resolve = fwAnswer;
  fwAnswer = null;
  set({ fwWarn: null });
  resolve?.(ok);
}

function onLinkClosed() {
  answerFw(false); // a cable pulled while the firmware dialog is open: that connect never starts
  if (switching) return;
  if (!expectClose && get().link === 'connected') return void reconnect();
  void stopLoop();
  set({ link: 'disconnected' });
  if (!expectClose) fail(t('Device disconnected (cable, hub or reboot).'));
  expectClose = false;
}

// A remembered port that opens but stays silent takes ~15 s to give up on. By then the click's
// user activation (~5 s) is gone and requestPort() would throw, so ask for a second click.
async function pickPort() {
  const granted = skipGranted ? undefined : (await navigator.serial!.getPorts()).find(matches);
  if (granted) {
    try { await openPort(granted); return; } catch (e) {
      if (navigator.userActivation && !navigator.userActivation.isActive) {
        skipGranted = true;
        throw new Error(t('the remembered port did not answer ({error}). Click Connect again to pick a port', { error: errText(e) }), { cause: e });
      }
    }
  }
  await openPort(await navigator.serial!.requestPort({ filters: [{ usbVendorId: VID }] }));
}

export async function connect(kind: LinkKind = 'usb') {
  if (kind === 'usb' && !navigator.serial) return fail(t('Web Serial is not available in this browser. Use Chrome, Edge or Firefox 151+.'));
  set({ link: 'connecting', error: null });
  wireless = null;
  try {
    if (kind === 'usb') await pickPort();
    else {
      wireless = await opener(kind);
      await openWireless(wireless);
    }
    skipGranted = false;
    if (!(await askFw(get().idn?.fw))) return await closeUnused();
    await afterOpen();
  } catch (e) {
    set({ link: 'disconnected' });
    const m = errText(e);
    if (/No port selected|cancelled the requestDevice/i.test(m)) {
      const none = kind === 'usb' ? noPortText(navigator.userAgent) : null; // the desktop shell picks no port: say so
      return none ? fail(none) : undefined; // else the user closed the browser's chooser
    }
    if (kind !== 'usb' || skipGranted) return fail(t('Connect failed: {error}.', { error: m }));
    fail(t('Connect failed: {error}. On Linux add yourself to the dialout group; check Settings → Files & USB on the device.', { error: m }));
  }
}

// Bluetooth asks for the device once (needs the click); the returned opener reconnects to it without asking.
async function opener(kind: 'wifi' | 'ble'): Promise<() => Promise<Transport>> {
  if (kind === 'wifi') {
    const url = wifiUrl();
    return () => wsPipe(url);
  }
  const device = await pickBle();
  return () => blePipe(device);
}

// The port answered *IDN?: connect() and a reconnect go on alike. The view follows the profile unless it
// works in both (Generator).
async function afterOpen() {
  const remoteOn = on(await link.q('SYST:REM?').catch(() => '0'));
  const { profile, mode } = get();
  const fits = PROFILE_OF[mode] === null || PROFILE_OF[mode] === profile;
  set({ remote: remoteOn, link: 'connected', mode: fits ? mode : profile === 'XDM1041' ? 'dmm' : 'scope' });
  // After the loop's first batch, where the scope holds a frame: its 9 queries took 4 ms there, ~380 ms
  // before it (ZT703S, 0.21.19). The view shows the defaults meanwhile.
  startLoop();
  void readGen();
  void watchProfile();
}

// Closed by the device while connected (a mode switch on its keys, a reboot): wait for the same device
// (same serial) to come back. Another granted meter is never taken over.
async function reconnect() {
  const mine = session, gone = () => session !== mine;
  switching = true; // closes on the way are this function's to handle
  set({ link: 'reconnecting' });
  const old = link.port, serial = get().idn?.serial, same = () => get().idn?.serial === serial;
  try {
    await stopLoop();
    await link.close();
    if (link.kind === 'usb') await reopen(old, RECONNECT_MS, true, gone, same);
    else await reopenWireless(reconnectMs(link.kind), true, gone, same);
    if (gone()) return await link.close();
    // A reboot may bring other firmware: the same check as connect(), its dialog on the connect screen.
    if (!fwHas(get().idn?.fw, 'min')) {
      set({ link: 'connecting' });
      if (!(await askFw(get().idn?.fw)) || gone()) {
        await link.close();
        set({ link: 'disconnected' });
        return;
      }
    }
    await afterOpen();
  } catch {
    if (gone()) return;
    set({ link: 'disconnected' });
    fail(t('Device disconnected (cable, hub or reboot).'));
  } finally {
    switching = false;
  }
}

// A profile change re-enumerates USB: the old port goes and the device returns. Chrome hands out a new
// SerialPort; Firefox hands back the same object once the device is there again. A new port wins; the
// old one is tried only while none is listed, one open per pass, so a stale port left in the list never
// holds up the new one. `fits`: the opened port is the device wanted; one that isn't is closed and skipped.
async function reopen(old: SerialPort | null, ms: number, probe: boolean, gone: () => boolean, fits = () => true) {
  const skip = new Set<SerialPort>();
  for (const end = now() + ms; now() < end && !gone();) {
    const ports = (await navigator.serial!.getPorts()).filter((x) => matches(x) && !skip.has(x));
    const p = ports.find((x) => x !== old) ?? ports.find((x) => x === old);
    if (!p) { await sleep(30); continue; }
    if (p !== old) skip.add(p);
    if (!(await openRetrying(p, probe, p === old ? 0 : ms, gone))) { await sleep(30); continue; }
    if (fits()) return;
    skip.add(p);
    await link.close();
  }
  throw new Error(gone() ? 'disconnected' : t('device did not come back'));
}

// Wi-Fi / Bluetooth: the same module again, no chooser. A refused or failed open (Wi-Fi: 409 until the module
// drops the old client) is retried until `ms` has passed; another meter answering ends it.
async function reopenWireless(ms: number, probe: boolean, gone: () => boolean, fits = () => true) {
  for (const end = now() + ms; now() < end && !gone();) {
    try {
      await openWireless(wireless!, probe);
    } catch {
      await sleep(500);
      continue;
    }
    if (fits()) return;
    await link.close();
    break;
  }
  throw new Error(gone() ? 'disconnected' : t('device did not come back'));
}

// A port that has just appeared can refuse to open for a moment: retry it until `ms` has passed.
async function openRetrying(p: SerialPort, probe: boolean, ms: number, gone: () => boolean) {
  for (const end = now() + ms; !gone();) {
    try {
      await openPort(p, probe);
      return true;
    } catch {
      if (now() > end) return false;
      await sleep(50);
    }
  }
  return false;
}

// Declined at the firmware dialog. A lost cable already closed the link (and toasted): setting
// expectClose then would swallow the next real disconnect's toast.
async function closeUnused() {
  if (!link.closed) { expectClose = true; await link.close(); }
  set({ link: 'disconnected' });
}

// A loop on a silent meter (Wi-Fi stall) would hold Disconnect through its timeouts, resyncs and WAV:SNAP (~20 s):
// past this the link closes under it, which ends its read at once. The meter drops a held frame after 10 s itself.
const DISCONNECT_WAIT_MS = 1500;

export async function disconnect() {
  session++;
  wireless = null;
  if (get().lease === 'cal') await Promise.race([calEnd(), sleep(DISCONNECT_WAIT_MS)]); // cancel a run before the port goes
  const stopped = await Promise.race([stopLoop().then(() => true), sleep(DISCONNECT_WAIT_MS).then(() => false)]);
  if (stopped && (decoderShown() || leaveOwed) && get().link === 'connected') await leave(true);
  expectClose = true;
  await link.close();
  // Its onLinkClosed has run by now (close waits for the read loop); during a switch or reconnect it
  // returned early, so this flag would swallow the next real cable pull's toast.
  expectClose = false;
  set({ link: 'disconnected' });
}

async function switchProfile(want: Profile) {
  const mine = session, gone = () => session !== mine;
  switching = true;
  set({ link: 'switching' });
  const old = link.port;
  try {
    await link.run([`SYST:MODE ${want === 'DS1052' ? 'SCOPe' : 'DMM'}`]);
    if (reenumerates()) {
      // The reply is lost: the port drops ~0.12 s later and the device returns ~0.6 s after.
      for (const end = now() + 5000; !link.closed && now() < end && !gone();) await sleep(10);
      await link.close();
      await reopen(old, PROFILE_WAIT_MS, false, gone);
    } else await waitProfile(want, gone);
    if (gone()) return await link.close();
    set({ link: 'connected' });
  } catch (e) {
    if (gone()) return;
    if (!link.closed) await link.close(); // a wireless link is still open
    set({ link: 'disconnected' });
    fail(t('Mode switch failed: {error}. Reconnect.', { error: errText(e) }));
  } finally {
    switching = false;
  }
}

// Wi-Fi / Bluetooth: the meter's USB re-enumerates but the wireless session stays (upstream esp32c3 README):
// *IDN? names the new profile once the switch is done (~0.2 s without an answer meanwhile). A link that
// drops on the way is reopened once.
// A profile switch re-enumerates USB, except on the ZT702S: one serial session there (its port's
// usb/instrument_usb.hpp profileChanged does nothing), so it switches in place, as over Wi-Fi.
const reenumerates = () => link.kind === 'usb' && get().model !== 'ZT702S';

async function waitProfile(want: Profile, gone: () => boolean) {
  for (const end = now() + PROFILE_WAIT_MS; now() < end && !gone(); await sleep(80)) {
    if (link.closed && link.kind !== 'usb') await reopenWireless(end - now(), false, gone); // USB: a ZT702S unplugged mid-switch fails below
    if (get().profile === want) return;
    const idn = await link.identify(1);
    if (idn && identity(idn).profile === want) return void set(identity(idn));
  }
  if (!gone()) throw new Error(t('the meter did not switch profile'));
}

// Over Wi-Fi / Bluetooth a profile change on the meter's keys (or SYST:PAR OFF from the console) closes nothing,
// and from 0.22.19 (#301) the session answers the other profile's queries with NAN (-113) at once: no loop
// notices. So *IDN? is asked every PROFILE_POLL_MS (~10 ms over Wi-Fi) and a new profile followed like a USB
// re-enumeration. One watch per connection; it idles while a switch, reconnect or lease runs.
const PROFILE_POLL_MS = 1500, SIGNAL_POLL_MS = 5000;
let watching = -1;
// Also reads the module's signal level (0.23 level) every SIGNAL_POLL_MS: the one wireless-only poll there is.
async function watchProfile() {
  if (reenumerates() || watching === link.opens) return;
  const mine = (watching = link.opens);
  let signalDue = 0;
  while (link.opens === mine && !link.closed) {
    await sleep(PROFILE_POLL_MS);
    if (switching || get().link !== 'connected' || get().lease) continue;
    const idn = await link.q('*IDN?').catch(() => null);
    if (idn) await followProfile(idn);
    if (link.kind === 'usb' || now() < signalDue || !fwHas(get().idn?.fw, 'v023') || get().link !== 'connected' || link.opens !== mine) continue;
    signalDue = now() + SIGNAL_POLL_MS;
    await readSignal();
  }
}

// Timed inside its transaction: the time on the wire, not the wait behind the scope loop's reads.
async function readSignal() {
  const { reply, ms } = await link.tx(async (run) => {
    const t = now(), [r] = await run(['SYST:WIRE:RSSI?']);
    return { reply: r.text ?? '', ms: now() - t };
  }).catch(() => ({ reply: '', ms: Infinity }));
  if (get().link === 'connected') set({ signal: nextSignal(get().signal, rssiOf(reply, link.kind), ms) });
}

async function followProfile(idn: string) {
  const next = identity(idn);
  if (reenumerates() || switching || get().link !== 'connected' || next.profile === get().profile) return;
  const mine = session;
  set({ link: 'reconnecting' }); // the overlay; setMode and another follow wait for 'connected'
  await stopLoop();
  if (session !== mine || link.closed) return; // Disconnect, or onLinkClosed has already reported the loss
  set({ ...next, par: false });
  await afterOpen();
}

export async function setMode(m: Mode) {
  if (get().link === 'switching' || get().link === 'reconnecting' || get().lease) return;
  oweLeave(m);
  set({ mode: m });
  const id = await stopLoop(); // the scope loop releases its held frame on exit
  await filesIdle(); // the Files view just closed: a listing may still page
  if (get().link !== 'connected' || !current(id)) return;
  await payLeave(); // before SYST:MODE: the decoder lives in the scope profile
  const want = PROFILE_OF[m];
  if (want) await toProfile(want);
  // A parallel switch never leaves `connected`, which ends a DMM log on a profile switch: end it here.
  if (get().par && m !== 'dmm' && m !== 'gen') stopDmmLog();
  if (current(id) && get().link === 'connected') {
    if (m === 'gen') await readGen();
    startLoop();
  }
}

// SYST:PAR (0.22.10, SCPI only, never set by the panel): the session serves both profiles and SYST:MODE
// changes only the screen, no re-enumeration. Read just before a switch that would need the other profile.
async function toProfile(want: Profile) {
  if (fwHas(get().idn?.fw, 'v022') && want !== get().profile) set({ par: on(await link.q('SYST:PAR?').catch(() => '0')) });
  if (get().par) await ctl([`SYST:MODE ${want === 'DS1052' ? 'SCOPe' : 'DMM'}`]);
  else if (want !== get().profile) await switchProfile(want);
}

// One loop at a time, chosen by mode + profile; the generator view runs one only for a DMM log or an
// armed trigger (it keeps the meter profile if opened from it), the Bode view none.
function startLoop() {
  const { mode, profile, logging, armed, lease } = get();
  if (lease) return; // a Bode sweep or the Scope calibration holds the link
  if ((mode === 'dmm' || (mode === 'gen' && (logging || armed))) && serves('XDM1041')) runLoop('dmm', dmmLoop);
  else if (mode === 'scope' && serves('DS1052')) runLoop('scope', scopeLoop);
  // No scope loop meanwhile: its held WAV frame would compete with the decoder for the record.
  else if (mode === 'decode' && serves('DS1052')) runLoop('decode', decodeLoop);
  else set({ stats: t('{link} · {profile} profile · idle', { link: LINK_LABEL[link.kind], profile }) });
}

// ---------------------------------------------------------------- system
// The Scope calibration dialog (io/cal.ts): holds the link from open to close, so the meter hears nothing but
// its calibration commands; Remote is off meanwhile (it refuses every start).
let calOpen: Promise<unknown> = Promise.resolve();
export async function openCal() {
  if (get().lease) return;
  set({ lease: 'cal' }); // mounts the dialog, which waits for calReady()
  calOpen = stopLoop().then(calBegin);
  await calOpen;
}
export const calReady = () => calOpen;

export async function closeCal() {
  if (get().lease !== 'cal') return;
  await calOpen;
  await calEnd();
  set({ lease: null });
  const id = await stopLoop();
  if (current(id) && get().link === 'connected' && !get().lease) startLoop();
}

export async function setRemote(v: boolean) {
  if (await ctl([`SYST:REM ${onOff(v)}`])) return;
  const r = await link.q('SYST:REM?').catch(() => null);
  if (r !== null) set({ remote: on(r) });
}

export async function screenshot(): Promise<Blob | null> {
  try {
    return await readScreen();
  } catch (e) {
    fail(t('Screenshot failed: {error}', { error: errText(e) }));
    return null;
  }
}

const clog = (...l: string[]) => set({ consoleLog: [...get().consoleLog, ...l].slice(-500) });

export async function consoleSend(cmd: string) {
  clog(`> ${cmd}`);
  // It may move WAV:SOUR/STAR/STOP/POIN under the frame reads: forgotten before the next batch runs.
  const run = (lines: string[], timeout?: number) => link.tx(async (r) => {
    try { return await r(lines, timeout); } finally { forgetWav(); }
  });
  try {
    if (cmd.includes('?')) {
      const [r] = await run([cmd], 10000);
      clog(r.text ?? t('<{n}-byte block>', { n: r.bin!.length }));
    } else {
      const [e] = await run([cmd, 'SYST:ERR?']);
      if (!e.text?.startsWith('0,')) clog(e.text ?? '');
    }
  } catch (e) {
    clog(`<${errText(e)}>`);
  }
}

export async function deviceInfo() {
  set({ console: true });
  for (const c of ['*IDN?', 'SYST:MODE?', 'SYST:REM?', 'SYST:CLOC:MODE?', 'SYST:PERF?', 'SYST:MEM?', 'SYST:CAL:FACT?', 'SYST:ERR?']) await consoleSend(c);
}

export async function rebootToRecovery() {
  if (!confirm('Reboot the device into Recovery (USB drive for files and firmware)? The connection will close.')) return;
  const err = await enterRecovery();
  if (err && !err.startsWith('0,')) fail(`Recovery refused: ${err}`);
}

// Restarts into Recovery with `cmd`: SYST:REC (its USB drive), or SYST:REC:INST "<name>" (installs an
// uploaded image, src/io/firmware.ts). The port closes on purpose, so no "disconnected" toast. Returns
// the SYST:ERR? reply, '' when the port went before it came. Refused (-221): the link stays and polls again.
export async function enterRecovery(cmd = 'SYST:REC'): Promise<string> {
  await stopLoop();
  expectClose = true;
  const [err] = await link.firmwareTx((run) => run([cmd, 'SYST:ERR?'], 5000)).then(([r]) => r.text ?? '', () => '');
  if (err && !err.startsWith('0,')) resumeLoop();
  return err;
}

// A firmware step that failed with the device still on the link (an upload refused, an install that
// never restarted): the scope/DMM loop runs again and the next real disconnect toasts again.
export function resumeLoop() {
  if (link.closed || get().link !== 'connected') return;
  expectClose = false;
  startLoop();
}
