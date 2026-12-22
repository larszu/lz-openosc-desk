// Device I/O entry point for the views: connection + profile-switch state machine, the store →
// SCPI sync subscription, and system commands. Instruments live in ./dmm ./scope ./gen ./bode,
// shared plumbing (link, ctl, remote, loop control) in ./core. Timings measured on a real ZT703S
// are cited inline.
import { adapter, setAdapter } from './adapter';
import { contractAdapter } from './contract';
import { LINK_LABEL, nextSignal, parseSwap, rssiOf, SIGNAL_NONE, PROFILE_OF, RECONNECT_MS, reconnectMs, type LinkKind, type Mode, type Profile } from '../device';
import { allowOf, learnCaps, msgText, readProfile, Refused } from '../caps';
import { modeOff } from '../caps/derive';
import { stopDmmLog } from '../dmmlog';
import { t } from '../i18n';
import { matches, noPortText, sleep, VID, type Transport } from '../link';
import { blePipe, pickBle, wifiUrl, wsPipe } from '../transports';
import { useDev, type State } from '../store';
import { applying, ctl, current, errText, fail, get, type Key, lastSent, link, localAt, looping, now, on, onOff, runLoop, serves, set, stopLoop } from './core';
import { flushDec, leaveDecoder } from './decoder';
import { decodeLoop } from './decode';
import { dmmLoop, flushDmm } from './dmm';
import { linkLost } from './dmmWatch';
import { filesIdle } from './files';
import { calBegin, calEnd } from './cal';
import { flushGen, readGen } from './gen';
import { readScreen } from './panel';
import { flushScope, forgetWav, scopeLoop } from './scope';

export { alert, download, downloadCsv } from './core';
export { applyPreset, applySetup, decodeData, ensureSetupProbe, exportDecodeCsv, readSetup, saveDecodeOnDevice, type SetupReport } from './decode';
export { mirrorFrame, pressKey } from './panel';
export { clearDmmData, exportDmmLog, exportTestCsv, setLoop } from './dmm';
export { hideDataLost, setLostSound } from './dmmWatch';
export { exportDecCsv } from './decoder';
export { discardSaved, restoreSaved } from './saved';
export { clearHistory, clearRef, freezeRef, historyOn, onHistory, loadRefCsv, scopeData, showHistory, shownMarks, shownMeas, stepHistory } from './scopeData';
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
    // Disconnect and a profile switch, in the panel or on the meter's keys (followProfile: the link stays open), are the user's own.
    if (s.link === 'reconnecting' && link.closed) linkLost();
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
const PROFILE_WAIT_MS = 10_000; // a profile switch: the meter back on USB, or naming the new profile over Wi-Fi/BLE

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
  setAdapter(null); // OpenOSC's until this device's capabilities say otherwise
  link.others = link.kind === 'usb' ? get().allPorts : link.kind === 'wifi' && !!get().wsAddr;
  const idn = await link.identify();
  if (!idn) { await link.close(); throw new Error(t('No OpenOSC reply to *IDN?')); }
  if (probe) await probeBoard(idn);
  link.onClose = onLinkClosed;
  const commands = get().caps.commands;
  link.allow = commands ? allowOf(commands) : null;
  setAdapter(commands ? contractAdapter : null);
  // par: read again before a switch that needs it (SYST:PAR?), never at connect; a device serving scope and meter at
  // once is always parallel.
  link.swapped = false;
  set({ ...identity(idn), via: link.kind, par: get().caps.session.both, signal: SIGNAL_NONE, voltWarn: null, loopSet: null, loopNames: null, devShows: null });
  set({ profile: (await readProfile(link, get().caps, idn, shows)) ?? 'DS1052' });
  await readSwap();
}

// Swap CH1/CH2 is a display setting of the meter; SCPI keeps the physical inputs, so the link maps them (Link.swapped).
// Read once per link: a change made on the meter meanwhile shows after the next connect, and never misroutes a command.
async function readSwap() {
  if (get().caps.scope.swap) link.swapped = parseSwap(await link.q('SYST:SET? "display.swap_channels"').catch(() => ''));
}

function identity(idn: string) {
  const [, model, serial, fw] = idn.split(',');
  return { idn: { model, serial, fw } };
}

// A device the panel can't drive closes its port here, with the reason as the connect error.
async function probeBoard(idn: string) {
  try {
    set({ caps: await learnCaps(link, idn) });
  } catch (e) {
    if (!(e instanceof Refused)) throw e;
    await link.close();
    throw new Error(msgText(e.why), { cause: e });
  }
}

// The adapter asks (caps.firmwareAsk: too old or unreadable): the user decides before anything polls the meter.
let fwAnswer: ((ok: boolean) => void) | null = null;
function askFw(): Promise<boolean> {
  if (!get().caps.firmwareAsk) return Promise.resolve(true);
  set({ fwWarn: true });
  return new Promise((resolve) => { fwAnswer = resolve; });
}

export function answerFw(ok: boolean) {
  const resolve = fwAnswer;
  fwAnswer = null;
  set({ fwWarn: false });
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

declare global {
  interface Window { openoscSerial?: { all: () => Promise<void> } }
}

// A remembered port that opens but stays silent takes ~15 s to give up on. By then the click's
// user activation (~5 s) is gone and requestPort() would throw, so ask for a second click.
// "Show all serial ports": the browser's list without OpenOSC's USB ID filter, asked every time (another device's
// port may be granted too).
async function pickPort() {
  const all = get().allPorts;
  const granted = skipGranted || all ? undefined : (await navigator.serial!.getPorts()).find(matches);
  if (granted) {
    try { await openPort(granted); return; } catch (e) {
      if (e instanceof Error && e.cause instanceof Refused) throw e; // it answered: the device is the problem, not the port
      if (navigator.userActivation && !navigator.userActivation.isActive) {
        skipGranted = true;
        throw new Error(t('the remembered port did not answer ({error}). Click Connect again to pick a port', { error: errText(e) }), { cause: e });
      }
    }
  }
  if (all) await globalThis.window?.openoscSerial?.all(); // the desktop shell shows its own list
  await openPort(await navigator.serial!.requestPort(all ? {} : { filters: [{ usbVendorId: VID }] }));
}

export async function connect(kind: LinkKind = 'usb') {
  if (kind === 'usb' && !navigator.serial) return fail(t('Web Serial is not available in this browser. Use Chrome, Edge or Firefox 151+.'));
  set({ link: 'connecting', error: null });
  wireless = null;
  ownLock = false; // a lock this panel set on an earlier device is not this one's
  try {
    if (kind === 'usb') await pickPort();
    else {
      wireless = await opener(kind);
      await openWireless(wireless);
    }
    skipGranted = false;
    if (!(await askFw())) return await closeUnused();
    await afterOpen();
  } catch (e) {
    set({ link: 'disconnected' });
    const m = errText(e);
    if (/No port selected|cancelled the requestDevice/i.test(m)) {
      const none = kind === 'usb' ? noPortText(navigator.userAgent, get().allPorts) : null; // the desktop shell picks no port: say so
      return none ? fail(none) : undefined; // else the user closed the browser's chooser
    }
    if (e instanceof Error && e.cause instanceof Refused) return fail(m); // the device itself, not the port
    if (kind !== 'usb' || skipGranted) return fail(t('Connect failed: {error}.', { error: m }));
    fail(t('Connect failed: {error}. On Linux add yourself to the dialout group; check Settings → Files & USB on the device.', { error: m }));
  }
}

// Bluetooth asks for the device once (needs the click); the returned opener reconnects to it without asking.
async function opener(kind: 'wifi' | 'ble'): Promise<() => Promise<Transport>> {
  if (kind === 'wifi') {
    const typed = get().wsAddr, url = typed || wifiUrl();
    return () => wsPipe(url, !!typed);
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
  const own = profile === 'XDM1041' ? 'dmm' : 'scope', next = fits ? mode : own;
  set({ remote: remoteOn, link: 'connected', mode: modeOff(get().caps, next) ? own : next });
  // After the loop's first batch, where the scope holds a frame: its 9 queries took 4 ms there, ~380 ms
  // before it (ZT703S, 0.21.19). The view shows the defaults meanwhile.
  startLoop();
  if (get().caps.gen) void readGen();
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
    if (get().caps.firmwareAsk) {
      set({ link: 'connecting' });
      if (!(await askFw()) || gone()) {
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
    const ports = (await navigator.serial!.getPorts()).filter((x) => sameUsb(x, old) && !skip.has(x));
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

// A port of the device that dropped: OpenOSC's USB ID, or with "Show all serial ports" the dropped port's own.
function sameUsb(p: SerialPort, old: SerialPort | null) {
  if (!get().allPorts || !old) return matches(p);
  const a = p.getInfo(), b = old.getInfo();
  return a.usbVendorId === b.usbVendorId && a.usbProductId === b.usbProductId;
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
  // Another firmware may keep its keys locked after the port closes (COMMANDS.md, Remote mode).
  const last = adapter?.closeLines(get().remote && ownLock) ?? [];
  ownLock = false;
  if (stopped && last.length && get().link === 'connected') await Promise.race([ctl(last), sleep(DISCONNECT_WAIT_MS)]);
  expectClose = true;
  await link.close();
  // Its onLinkClosed has run by now (close waits for the read loop); during a switch or reconnect it
  // returned early, so this flag would swallow the next real cable pull's toast.
  expectClose = false;
  set({ link: 'disconnected' });
}

// OpenOSC as always; COMMANDS.md lists the short form.
const scopWord = () => adapter?.scopeWord ?? 'SCOPe';

async function switchProfile(want: Profile) {
  const mine = session, gone = () => session !== mine;
  switching = true;
  set({ link: 'switching' });
  const old = link.port;
  try {
    const line = `SYST:MODE ${want === 'DS1052' ? scopWord() : 'DMM'}`;
    await link.run([line]);
    if (reenumerates()) {
      // The reply is lost: the port drops ~0.12 s later and the device returns ~0.6 s after.
      for (const end = now() + 5000; !link.closed && now() < end && !gone();) await sleep(10);
      await link.close();
      await reopen(old, PROFILE_WAIT_MS, false, gone);
    } else await waitProfile(want, gone, line);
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
// the device names the new profile once the switch is done (~0.2 s without an answer meanwhile). A link that
// drops on the way is reopened once.
// A profile switch re-enumerates USB, except on the ZT702S: one serial session there (its port's
// usb/instrument_usb.hpp profileChanged does nothing), so it switches in place, as over Wi-Fi.
const reenumerates = () => link.kind === 'usb' && !get().caps.session.oneSession;

// 0.23.31 refuses leaving the DMM (-221) while the meter chip restores its function after entering it (bench
// 2026-12-21: 3 of 10 at 1.5–2.5 s; 100 ms later it goes): `line` is sent again every RESEND_MS until the profile
// changes. Once switched, a repeat is a no-op (the screen is already that one).
const RESEND_MS = 500;
async function waitProfile(want: Profile, gone: () => boolean, line: string) {
  for (let end = now() + PROFILE_WAIT_MS, resend = now() + RESEND_MS; now() < end && !gone(); await sleep(80)) {
    if (link.closed && link.kind !== 'usb') await reopenWireless(end - now(), false, gone); // USB: a ZT702S unplugged mid-switch fails below
    if (get().profile === want) return;
    const idn = await link.identify(1);
    if (idn && (await readProfile(link, get().caps, idn)) === want) return void set({ ...identity(idn), profile: want });
    if (idn && now() >= resend) { resend = now() + RESEND_MS; await link.run([line]).catch(() => {}); }
  }
  if (!gone()) throw new Error(t('the meter did not switch profile'));
}

// Over Wi-Fi / Bluetooth a profile change on the meter's keys (or SYST:PAR OFF from the console) closes nothing,
// and from 0.22.19 (#301) the session answers the other profile's queries with NAN (-113) at once: no loop
// notices. So the profile is read every PROFILE_POLL_MS (~10 ms over Wi-Fi) and a new profile followed like a USB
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
    const profile = await readProfile(link, get().caps, undefined, shows);
    if (profile) await followProfile(profile);
    if (link.kind === 'usb' || now() < signalDue || !get().caps.signal || get().link !== 'connected' || link.opens !== mine) continue;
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

const shows = (word: string | null) => { if (word !== get().devShows) set({ devShows: word }); };

async function followProfile(profile: Profile) {
  if (reenumerates() || switching || get().link !== 'connected' || profile === get().profile) return;
  const mine = session;
  set({ link: 'reconnecting' }); // the overlay; setMode and another follow wait for 'connected'
  await stopLoop();
  if (session !== mine || link.closed) return; // Disconnect, or onLinkClosed has already reported the loss
  set({ profile, par: false });
  await afterOpen();
}

// The tab already open: its loop runs and the meter shows its profile (devShows: a click brings the device back).
const isOpen = (m: Mode) => m === get().mode && looping() && !get().devShows && (PROFILE_OF[m] === null || PROFILE_OF[m] === get().profile);

export async function setMode(m: Mode) {
  if (get().link === 'switching' || get().link === 'reconnecting' || get().lease || modeOff(get().caps, m)) return;
  if (isOpen(m)) return; // a restart would clear the trace, persistence and statistics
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
  if (get().caps.session.par && want !== get().profile) set({ par: on(await link.q('SYST:PAR?').catch(() => '0')) });
  if (get().caps.session.both) return; // one session serves both instruments: nothing to switch
  if (get().par) await ctl([`SYST:MODE ${want === 'DS1052' ? scopWord() : 'DMM'}`]);
  else if (want !== get().profile || get().devShows) await switchProfile(want); // devShows: the user opens it back
}

// One loop at a time, chosen by mode + profile; the generator view runs one only for a DMM log or an
// armed trigger (it keeps the meter profile if opened from it), the Bode view none.
function startLoop() {
  const { mode, profile, logging, armed, lease } = get();
  if (lease) return; // a Bode sweep or the Scope calibration holds the link
  if ((mode === 'dmm' || (mode === 'gen' && (logging || armed))) && serves('XDM1041') && get().caps.dmm) runLoop('dmm', dmmLoop);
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

// Set by this panel's button: only such a lock is lifted when the port closes; one set at the device stays.
let ownLock = false;
export async function setRemote(v: boolean) {
  if (await ctl([`SYST:REM ${onOff(v)}`])) return;
  ownLock = v;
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
  }, true); // the user's own line reaches the device even where the contract doesn't list it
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
