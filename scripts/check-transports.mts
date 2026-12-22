// Self-check for src/transports.ts (the Wireless Module's Wi-Fi and Bluetooth pipes) against a fake WebSocket
// and a fake GATT device. Run: `npm run check`.
import { assert, passed } from './assert.mts';
import { Link, sleep } from '../src/link.ts';
import { SIGNAL_NONE } from '../src/device.ts';
import { blePipe, choicesAt, linksAt, type Place, wsAddress, wsPipe } from '../src/transports.ts';
import { link } from '../src/io/core.ts';
import { connect, disconnect, setMode } from '../src/io/index.ts';
import { scopeData } from '../src/io/scopeData.ts';
import { useDev } from '../src/store.ts';
import { enc, IDN, until } from './fake-device.mts';

const dec = new TextDecoder();

// --- a fake module WebSocket (after hecspc's in PR #34): `accept` false = 403/409, the browser sees only a close
class FakeWS extends EventTarget {
  static OPEN = 1;
  static last: FakeWS;
  static opened = 0;
  static accept = true;
  static asleep = false; // no answer at all: the open times out
  static meter: ((cmd: string) => string | null) | null = null; // answers each line, as the module relays
  readyState = 0;
  binaryType = 'blob';
  frames: Uint8Array[] = [];
  url: string;
  constructor(url: string) {
    super();
    this.url = url;
    FakeWS.last = this;
    setTimeout(() => {
      if (FakeWS.asleep) return;
      if (!FakeWS.accept) return this.close();
      this.readyState = 1;
      FakeWS.opened++;
      this.dispatchEvent(new Event('open'));
    }, 2);
  }
  send(b: Uint8Array) {
    this.frames.push(b);
    if (!FakeWS.meter) return;
    for (const cmd of dec.decode(b).split('\n').filter(Boolean)) {
      const r = FakeWS.meter(cmd);
      if (r !== null) setTimeout(() => this.readyState === 1 && this.reply(r + '\n'), 1);
    }
  }
  reply(...parts: (string | number[])[]) {
    for (const p of parts) {
      const bytes = typeof p === 'string' ? enc.encode(p) : Uint8Array.from(p);
      this.dispatchEvent(Object.assign(new Event('message'), { data: bytes.buffer }));
    }
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
}
Object.defineProperty(globalThis, 'WebSocket', { configurable: true, value: FakeWS });

// --- Wi-Fi: frames ≤ 1024 B, replies split across frames, a refused handshake, the socket closing -----
{
  const l = new Link();
  l.openTransport(await wsPipe('ws://openosc.local:5026/scpi'));
  const ws = FakeWS.last;
  assert.equal(ws.binaryType, 'arraybuffer');

  const long = Array.from({ length: 300 }, (_, i) => `SYST:BEEP ${i}`); // ~3.3 KB, no queries
  await l.run(long);
  const sizes = ws.frames.map((f) => f.length);
  assert.ok(sizes.length >= 4 && sizes.every((n) => n <= 1024), `frames of at most 1024 B: ${sizes.join(',')}`);
  assert.equal(dec.decode(Uint8Array.from(ws.frames.flatMap((f) => [...f]))), long.map((c) => c + '\n').join(''), 'the frames carry every byte in order');

  // A text line and a binary block, cut at arbitrary points by the module's 512 B frames.
  const replies = l.run(['A?', 'B?']);
  await sleep(5);
  ws.reply('al', 'pha\n#', '205', [1, 10, 35], [10, 2, 10]);
  assert.deepEqual((await replies).map((r) => r.text ?? [...r.bin!]), ['alpha', [1, 10, 35, 10, 2]]);

  let closed = 0;
  l.onClose = () => closed++;
  ws.close();
  await sleep(5);
  assert.deepEqual([l.closed, closed], [true, 1], 'the socket closing ends the link');

  FakeWS.accept = false;
  const t0 = performance.now();
  await assert.rejects(wsPipe('ws://openosc.local:5026/scpi'), /refused Wi-Fi SCPI/);
  assert.ok(performance.now() - t0 < 1000, 'a refused handshake fails at once, not after the open timeout');
  FakeWS.accept = true;
  FakeWS.asleep = true;
  await assert.rejects(wsPipe('ws://openosc.local:5026/scpi'), /no answer .* Wake it/, 'a silent module is not called busy');
  FakeWS.asleep = false;
}

// --- a fake GATT device with the Nordic UART Service ---------------------------------------------------
class FakeChar extends EventTarget {
  value: DataView | null = null;
  writes: Uint8Array[] = [];
  async startNotifications() { return this as unknown as BluetoothRemoteGATTCharacteristic; }
  async writeValueWithResponse(v: Uint8Array) { this.writes.push(v); }
  notify(bytes: Uint8Array) {
    this.value = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.dispatchEvent(new Event('characteristicvaluechanged'));
  }
}
function fakeBle() {
  const rx = new FakeChar(), tx = new FakeChar(); // the same objects on every connect, like Chrome
  const device = new EventTarget() as EventTarget & { gatt: unknown };
  const gatt = {
    connected: false,
    async connect() { this.connected = true; return gatt; },
    disconnect() { this.connected = false; },
    async getPrimaryService() { return { getCharacteristic: async (u: string) => (u.startsWith('6e400002') ? rx : tx) }; },
  };
  device.gatt = gatt;
  return { device: device as unknown as BluetoothDevice, rx, tx, drop: () => device.dispatchEvent(new Event('gattserverdisconnected')) };
}

// --- Bluetooth: writes start at 20 B, grow to the largest notification; one listener per connection ----
{
  const ble = fakeBle();
  const l = new Link();
  l.openTransport(await blePipe(ble.device));
  await l.run(['SYST:BEEP ' + 'x'.repeat(50)]);
  assert.deepEqual(ble.rx.writes.map((w) => w.length), [20, 20, 20, 1], 'writes start at the default MTU payload (61 B line)');

  const q = l.q('*IDN?');
  await sleep(5);
  const block = enc.encode(IDN + '\n' + 'y'.repeat(244 - IDN.length - 1));
  ble.tx.notify(block.slice(0, 244));
  assert.equal(await q, IDN);
  ble.rx.writes.length = 0;
  await l.run(['SYST:BEEP ' + 'z'.repeat(500)]);
  assert.ok(Math.max(...ble.rx.writes.map((w) => w.length)) === 244, 'a 244 B notification lets writes grow to 244 B');

  let closed = 0;
  l.onClose = () => closed++;
  ble.drop();
  await sleep(5);
  assert.deepEqual([l.closed, closed], [true, 1], 'a GATT disconnect ends the link');

  // Reconnect to the same device (no chooser): the new pipe gets the replies.
  const again = new Link();
  again.openTransport(await blePipe(ble.device));
  const r = again.q('A?');
  await sleep(5);
  ble.tx.notify(enc.encode('a\n'));
  assert.equal(await r, 'a');
  ble.tx.notify(enc.encode('b\n'));
  assert.equal(await again.q('B?'), 'b', 'and the next one');
  await again.close();
}

// --- which links a page offers (spec: Links offered by where the page runs) ----------------------------
{
  const at = (p: Partial<Place>) => linksAt({ secure: false, http: false, dev: false, serial: false, bluetooth: false, ...p });
  assert.deepEqual(at({ secure: true, serial: true, bluetooth: true }), ['usb', 'ble'], 'GitHub Pages in Chrome');
  assert.deepEqual(at({ http: true }), ['wifi'], 'the module page in Safari');
  assert.deepEqual(at({ http: true, serial: true, bluetooth: true }), ['wifi'], 'the module page in Chrome: insecure, no USB/BLE');
  assert.deepEqual(at({ secure: true, serial: true }), ['usb'], 'downloaded file in Firefox');
  assert.deepEqual(at({ secure: true }), [], 'GitHub Pages in Safari');
  assert.deepEqual(at({ secure: true, http: true, dev: true, serial: true, bluetooth: true }), ['usb', 'ble', 'wifi'], 'npm run dev');
  const choices = (p: Partial<Place>) => choicesAt({ secure: false, http: false, dev: false, serial: false, bluetooth: false, ...p });
  assert.deepEqual(choices({ secure: true, serial: true, bluetooth: true }), ['usb', 'ble', 'wifi'], 'GitHub Pages in Chrome: Wi-Fi opens the module page');
  assert.deepEqual(choices({ secure: true }), ['wifi'], 'GitHub Pages in Safari: Wi-Fi only');
  assert.deepEqual(choices({ http: true }), ['wifi'], 'the module page: Wi-Fi once');
}

// --- a meter behind the module: profile switches keep the socket, a key-press switch is followed ---------
// `profile` flips 200 ms after SYST:MODE, *IDN? unanswered meanwhile. As on 0.22.20 over the module: the other
// profile's queries answer NAN at once (the session is kept, nothing times out); SYST:, * and the generator
// are answered in both.
const meter = { profile: 'XDM1041', serial: 'TEST0001', busyUntil: 0, never: false, refuse: 0, modes: 0, fw: '0.22.18', rssi: '-84,NAN,0', rssiAt: [] as number[], ese: '0' };
const EITHER = /^(SYST:(?!DMM:)|\*|SOUR|OUTP)/;
const DMM_Q = /^(DMM:|SYST:DMM:)/;
const meterIdn = () => `OpenOSC,${meter.profile},${meter.serial},${meter.fw}`;
FakeWS.meter = (cmd) => {
  if (cmd.startsWith('SYST:MODE ')) {
    meter.modes++;
    if (meter.never) return null;
    if (meter.refuse > 0) { meter.refuse--; return null; } // -221 while the meter chip restores its function
    meter.busyUntil = performance.now() + 200;
    setTimeout(() => { meter.profile = cmd.endsWith('SCOPe') ? 'DS1052' : 'XDM1041'; }, 200);
    return null;
  }
  if (cmd.startsWith('*ESE ')) meter.ese = cmd.slice(5);
  if (!cmd.includes('?') || performance.now() < meter.busyUntil) return null;
  if (cmd === '*IDN?') return meterIdn();
  if (cmd === '*ESE?') return meter.ese;
  if (cmd === 'SYST:WIRE:RSSI?') { meter.rssiAt.push(performance.now()); return meter.rssi; }
  if (!EITHER.test(cmd) && (meter.profile === 'XDM1041') !== DMM_Q.test(cmd)) return 'NAN';
  return cmd === 'SYST:ERR?' ? '-241,"Hardware missing"' : cmd === 'SOUR:VOLT?' ? 'NAN' : '0';
};
Object.assign(globalThis, { isSecureContext: false, location: { protocol: 'http:', hostname: 'openosc.local', host: 'openosc.local' } });
Object.defineProperty(navigator, 'serial', { configurable: true, get() { throw new Error('Web Serial touched over Wi-Fi'); } });
const st = () => useDev.getState();
const links: string[] = [];
useDev.subscribe((s, p) => { if (s.link !== p.link) links.push(s.link); });

{
  useDev.setState({ link: 'disconnected', mode: 'gen', error: null });
  await connect('wifi');
  assert.deepEqual([st().link, st().profile, st().via, link.kind], ['connected', 'XDM1041', 'wifi', 'wifi'], 'connected over Wi-Fi to the page\'s host');
  assert.equal(FakeWS.last.url, 'ws://openosc.local:5026/scpi');
  await until(() => st().stats.startsWith('Wi-Fi · XDM1041 profile'), 'the status bar names the link');

  const sockets = FakeWS.opened;
  links.length = 0;
  await setMode('scope');
  assert.deepEqual([links, st().profile, FakeWS.opened], [['switching', 'connected'], 'DS1052', sockets], 'DMM → Scope on the same socket');

  // The meter's keys pick the DMM: the scope loop's queries answer NAN, only the watch's *IDN? shows it.
  meter.profile = 'XDM1041';
  await until(() => st().link === 'connected' && st().profile === 'XDM1041', 'a key-press profile change is followed', 10_000);
  assert.equal(FakeWS.opened, sockets, 'on the same socket');

  // And back to the scope on its keys.
  assert.equal(st().mode, 'dmm');
  meter.profile = 'DS1052';
  await until(() => st().link === 'connected' && st().profile === 'DS1052', 'DMM → Scope on the keys is followed', 5000);
  assert.equal(FakeWS.opened, sockets, 'on the same socket');

  // A switch refused once (0.23.31: -221 leaving the DMM while it restores its function): sent again, it goes.
  setMode('dmm');
  await until(() => st().link === 'connected' && st().profile === 'XDM1041', 'back to the DMM', 5000);
  meter.refuse = 1;
  meter.modes = 0;
  await setMode('scope');
  assert.deepEqual([st().link, st().profile, meter.modes], ['connected', 'DS1052', 2], 'a refused SYST:MODE is sent again');
  assert.equal(FakeWS.opened, sockets, 'on the same socket');

  // The tab already open, clicked again: no switch, and the scope loop goes on (its trace, persistence and
  // statistics kept: a restart would clear them and show Waiting).
  links.length = 0;
  meter.modes = 0;
  const kept = [{ ch: 0 }] as unknown as typeof scopeData.frames;
  scopeData.frames = kept;
  await setMode('scope');
  assert.deepEqual([links, meter.modes, scopeData.frames.length > 0], [[], 0, true], 'the open tab clicked again changes nothing');

  // The module drops the socket: reopened by itself, 409 for a while first.
  links.length = 0;
  FakeWS.accept = false;
  setTimeout(() => { FakeWS.accept = true; }, 1200);
  FakeWS.last.close();
  await until(() => st().link === 'connected' && links.includes('reconnecting'), 'a dropped Wi-Fi link is reopened after a 409 spell', 6000);
  assert.ok(FakeWS.opened > sockets, 'on a new socket');

  // Disconnect: no reconnect, no toast.
  const opened = FakeWS.opened;
  await disconnect();
  await sleep(700);
  assert.deepEqual([st().link, st().error, FakeWS.opened], ['disconnected', null, opened], 'Disconnect is final and quiet');
}

// --- a meter that never switches; another meter answering after a drop -------------------------------
{
  meter.profile = 'XDM1041';
  await connect('wifi');
  meter.never = true; // connected in the DMM profile; Scope needs the other one
  await setMode('scope');
  assert.deepEqual([st().link, /Mode switch failed/.test(st().error ?? '')], ['disconnected', true], 'a meter that never switches: disconnected, toast');
  meter.never = false;

  useDev.setState({ error: null });
  await connect('wifi');
  meter.serial = 'OTHER0002';
  FakeWS.last.close();
  await until(() => st().link === 'disconnected' && /disconnected/.test(st().error ?? ''), 'another meter on the module is not taken over', 3000);
  meter.serial = 'TEST0001';
}

// --- the module's signal level (0.23 level): polled about every 5 s with the profile watch, a fresh start per link ---
{
  useDev.setState({ link: 'disconnected', mode: 'gen', error: null });
  meter.fw = '0.23.10';
  meter.rssiAt.length = 0;
  await connect('wifi');
  assert.deepEqual(st().signal, SIGNAL_NONE, 'no level before the first poll');
  await until(() => meter.rssiAt.length > 0, 'the level is read on a 0.23 meter over Wi-Fi', 4000);
  await until(() => st().signal.dbm === -84, 'the reply reaches the store');
  assert.equal(st().signal.warn, true, '-84 dBm warns');
  await sleep(3500);
  assert.equal(meter.rssiAt.length, 1, 'not again within 5 s (the profile watch runs every 1.5 s)');
  await until(() => meter.rssiAt.length > 1, 'read again after about 5 s', 4000);
  assert.ok(meter.rssiAt[1] - meter.rssiAt[0] >= 5000, 'at least 5 s apart');
  await disconnect();
  await connect('wifi');
  assert.deepEqual(st().signal, SIGNAL_NONE, 'a new link starts fresh');
  await disconnect();

  meter.fw = '0.22.18';
  meter.rssiAt.length = 0;
  await connect('wifi');
  await sleep(3500);
  assert.deepEqual([meter.rssiAt.length, st().signal.dbm], [0, null], 'below the 0.23 level: never read');
  await disconnect();
}

// A typed address (another firmware's simulator): ws:// with a port; from an https page only this computer.
assert.equal(wsAddress(' ws://localhost:5026 '), 'ws://localhost:5026/', 'trimmed, normalized');
assert.equal(wsAddress('ws://192.168.1.9:5026/scpi'), 'ws://192.168.1.9:5026/scpi', 'a LAN host from an http page');
assert.equal(wsAddress('ws://192.168.1.9:5026', true), null, 'not from an https page');
assert.equal(wsAddress('ws://127.0.0.1:5026', true), 'ws://127.0.0.1:5026/', 'loopback from https');
assert.equal(wsAddress('ws://[::1]:5026', true), 'ws://[::1]:5026/', 'IPv6 loopback from https');
for (const bad of ['ws://localhost', 'wss://localhost:1', 'http://localhost:5026', 'localhost:5026', 'ws://'])
  assert.equal(wsAddress(bad), null, `refused: ${bad}`);

passed('check-transports');
