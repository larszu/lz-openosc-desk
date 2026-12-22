// The Wireless Module's byte pipes for `link.openTransport` (OpenOSC ≥ 0.22.5, ESP32-C3 companion).
// Firmware: src/esp32c3/main/scpi_websocket.cpp, bluetooth.cpp (v0.22.18).
import type { LinkKind } from './device';
import { t } from './i18n';
import type { Transport } from './link';

const enc = new TextEncoder();

// ---------------------------------------------------------------- which links this page may use
// Browsers decide: Web Serial and Web Bluetooth need a secure page (https, file://, localhost); a plain-http
// page may open ws:// to the module, an https one may not (mixed content), and a file:// page sends
// `Origin: null`, which the module refuses. So the module's own http page gets Wi-Fi and nothing else.
// `import.meta.env` is undefined under Node (checks); in a build Vite folds this to false, dropping the dev URL.
const DEV = typeof import.meta.env === 'object' && import.meta.env.DEV;

export type Place = { secure: boolean; http: boolean; dev: boolean; serial: boolean; bluetooth: boolean };

export const here = (): Place => ({
  secure: isSecureContext,
  http: location.protocol === 'http:',
  dev: DEV,
  serial: 'serial' in navigator,
  bluetooth: 'bluetooth' in navigator,
});

// Served by the Wireless Module: plain http and not localhost.
export const onModule = (p: Place) => p.http && !p.secure;

export function linksAt(p: Place): LinkKind[] {
  const links: LinkKind[] = [];
  if (p.secure && p.serial) links.push('usb');
  if (p.secure && p.bluetooth) links.push('ble');
  if (onModule(p) || p.dev) links.push('wifi'); // dev: through the Vite proxy (vite.config.ts), debugging only
  return links;
}

// The connect card's choices: Wi-Fi on any other page opens the module's own (top-level http navigation is allowed).
export const choicesAt = (p: Place): LinkKind[] => {
  const links = linksAt(p);
  return links.includes('wifi') ? links : [...links, 'wifi'];
};

// A typed WebSocket address (`ws://host:port[/path]`), null when it isn't one. From an https page the browser
// connects only to this computer (localhost, 127.0.0.1, [::1]); other hosts work from an http page.
export function wsAddress(text: string, secure = false): string | null {
  let u: URL;
  try { u = new URL(text.trim()); } catch { return null; }
  if (u.protocol !== 'ws:' || !u.port) return null;
  return secure && !isLoopback(u.hostname) ? null : u.href;
}
const isLoopback = (host: string) => host === 'localhost' || host === '[::1]' || /^127\./.test(host);

// The module serves the page and the socket on one host; `npm run dev` proxies /scpi to a module.
export const wifiUrl = () => (DEV ? `ws://${location.host}/scpi` : `ws://${location.hostname}:5026/scpi`);

// Bytes from events (WebSocket messages, BLE notifications) as the stream Link's pump reads; end() is EOF.
function inbox() {
  let ctl: ReadableStreamDefaultController<Uint8Array> | null = null;
  const readable = new ReadableStream<Uint8Array>({
    start(c) { ctl = c; },
    cancel() { ctl = null; },
  });
  const push = (bytes: Uint8Array) => ctl?.enqueue(bytes);
  const end = () => {
    try { ctl?.close(); } catch { /* already closed */ }
    ctl = null;
  };
  return { readable, push, end };
}

// ---------------------------------------------------------------- Wi-Fi: SCPI over WebSocket
const WS_FRAME = 1024; // the module's input buffer: a larger frame closes the socket (1009)
// The module's mDNS answers A but never AAAA: macOS waits 5 s for it on `openosc.local` (Chrome asks for both,
// Safari connects on the A record), so the open must outlast that.
const WS_OPEN_MS = 8000;

// The page must be the module's own (or the dev proxy): any other Origin gets 403, a second client 409.
export async function wsPipe(url: string, typed = false): Promise<Transport> {
  const ws = new WebSocket(url);
  ws.binaryType = 'arraybuffer';
  const box = inbox();
  ws.addEventListener('message', (e) => box.push(typeof e.data === 'string' ? enc.encode(e.data) : new Uint8Array(e.data)));
  ws.addEventListener('close', box.end);
  try {
    await opened(ws);
  } catch (e) {
    ws.close();
    box.end();
    throw e;
  }
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      if (ws.readyState !== WebSocket.OPEN) throw new Error(t('Wi-Fi link closed'));
      for (let i = 0; i < chunk.length; i += WS_FRAME) ws.send(chunk.slice(i, i + WS_FRAME));
    },
  });
  return { kind: 'wifi', local: typed && isLoopback(new URL(url).hostname), readable: box.readable, writable, close: () => { ws.close(); box.end(); } };
}

// A refused handshake (403, 409) only shows as a close: the browser hides the status. A sleeping or
// unreachable module answers nothing, so the open times out instead.
function opened(ws: WebSocket) {
  return new Promise<void>((resolve, reject) => {
    const done = (error?: Error) => {
      clearTimeout(timer);
      ws.removeEventListener('open', ok);
      ws.removeEventListener('close', refused);
      if (error) reject(error); else resolve();
    };
    const ok = () => done();
    const refused = () => done(new Error(t('the Wireless Module refused Wi-Fi SCPI. Turn on Wi-Fi SCPI in Settings → Wireless Module and close any other wireless client')));
    const silent = () => done(new Error(t('no answer from the Wireless Module. Wake it in Settings → Wireless Module → Power (it sleeps when idle) and check it is on this network')));
    const timer = setTimeout(silent, WS_OPEN_MS);
    ws.addEventListener('open', ok);
    ws.addEventListener('close', refused);
  });
}

// ---------------------------------------------------------------- Bluetooth LE: Nordic UART Service
const NUS = '6e400001-b5a3-f393-e0a9-e50e24dcca9e';
const NUS_RX = '6e400002-b5a3-f393-e0a9-e50e24dcca9e'; // we write
const NUS_TX = '6e400003-b5a3-f393-e0a9-e50e24dcca9e'; // it notifies
const BLE_MIN_WRITE = 20; // the default ATT MTU (23) minus 3

// Needs a user gesture; the device it returns can be reconnected later without one (blePipe).
export const pickBle = () => navigator.bluetooth!.requestDevice({ filters: [{ services: [NUS] }] });

// The module notifies only on an encrypted, authenticated link: the browser asks for the PIN the meter shows.
export async function blePipe(device: BluetoothDevice): Promise<Transport> {
  const gatt = device.gatt;
  if (!gatt) throw new Error(t('the chosen device has no Bluetooth GATT server'));
  const box = inbox();
  let tx: BluetoothRemoteGATTCharacteristic | null = null;
  // Web Bluetooth hides the MTU; the module notifies up to min(244, MTU − 3) bytes, so the largest
  // notification seen is a size every write fits in.
  let piece = BLE_MIN_WRITE;
  const received = () => {
    const v = tx!.value!;
    piece = Math.max(piece, v.byteLength);
    box.push(new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength)));
  };
  // Chrome may hand back the same characteristic object on a reconnect: drop the listener with the pipe.
  const release = () => {
    tx?.removeEventListener('characteristicvaluechanged', received);
    device.removeEventListener('gattserverdisconnected', release);
    box.end();
  };
  device.addEventListener('gattserverdisconnected', release);
  try {
    await gatt.connect();
    const nus = await gatt.getPrimaryService(NUS);
    const [rx, notify] = await Promise.all([nus.getCharacteristic(NUS_RX), nus.getCharacteristic(NUS_TX)]);
    tx = notify;
    tx.addEventListener('characteristicvaluechanged', received);
    await tx.startNotifications();
    const writable = new WritableStream<Uint8Array>({
      // The module's RX takes acknowledged writes only (no write-without-response property). The first one
      // is refused for missing authentication, which is what makes the OS ask for the PIN.
      async write(chunk) {
        for (let i = 0; i < chunk.length; i += piece) await rx.writeValueWithResponse(chunk.slice(i, i + piece));
      },
    });
    return { kind: 'ble', readable: box.readable, writable, close: () => { release(); gatt.disconnect(); } };
  } catch (e) {
    release();
    gatt.disconnect();
    throw e;
  }
}
