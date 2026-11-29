// The standalone MCP server (src/mcp/stdio.ts) runs the app's own SCPI link in Node. src/link.ts and
// src/io/index.ts expect Web Serial: a SerialPort with open/close and web streams, found through
// navigator.serial. This makes a `serialport` port look like that. No Node imports here: the port
// opener and the port list are passed in, so the check scripts can hand in a fake device.

const ZT703S = { vendorId: '0483', productId: '572a' };

// What SerialPort.list() reports per port (serialport's PortInfo, the fields used here).
export type PortListing = { path: string; vendorId?: string; productId?: string; serialNumber?: string; manufacturer?: string };

// The subset of a `serialport` SerialPort this adapter uses.
export type NodeSerial = {
  open(cb: (err: Error | null) => void): void;
  close(cb: (err: Error | null) => void): void;
  write(data: Uint8Array, cb: (err: Error | null | undefined) => void): unknown;
  on(event: 'data', fn: (chunk: Uint8Array) => void): unknown;
  on(event: 'close' | 'error', fn: (err?: Error | null) => void): unknown;
  isOpen: boolean;
};
// Creates the (still closed) port for a path; the real one is new SerialPort({ path, autoOpen: false, ... }).
export type Opener = (path: string, baudRate: number) => NodeSerial;

const hexEq = (a: string | undefined, b: string) => (a ?? '').toLowerCase() === b;

// The first ZT703S/ZT706S in SerialPort.list() (both boards enumerate as 0483:572A). Windows reports
// the IDs in upper case, macOS and Linux in lower.
export const findZt703s = (list: readonly PortListing[]): PortListing | null =>
  list.find((p) => hexEq(p.vendorId, ZT703S.vendorId) && hexEq(p.productId, ZT703S.productId)) ?? null;

export const BUSY_TEXT = "The ZT703S is in use (LZ OpenOSC Desk has it open). Use the app's MCP server (Agent access) or close the app.";

// The port is exclusive: the app holds it, or another stdio server does. macOS: "Resource busy",
// Linux with lock:true: "Cannot lock port", Windows: "Access denied"; EBUSY as a code on some.
export function busyMessage(err: unknown): string | null {
  const e = err as { message?: unknown; code?: unknown } | null;
  const text = `${typeof e?.message === 'string' ? e.message : String(err)} ${typeof e?.code === 'string' ? e.code : ''}`;
  return /Cannot lock port|Resource busy|EBUSY|Access denied/i.test(text) ? BUSY_TEXT : null;
}

const callback = (fn: (cb: (err: Error | null | undefined) => void) => void) =>
  new Promise<void>((resolve, reject) => fn((err) => (err ? reject(err) : resolve())));

// One USB serial port as Web Serial's SerialPort, as far as src/link.ts uses it. Each open() makes a
// fresh `serialport` object: after a profile switch the device comes back as a new port.
// lastError: the last open() failure, for the exit message (connect() reports only its text).
export type NodePort = {
  path: string;
  readable: ReadableStream<Uint8Array> | null;
  writable: WritableStream<Uint8Array> | null;
  lastError: unknown;
  getInfo(): SerialPortInfo;
  open(opts: { baudRate: number }): Promise<void>;
  close(): Promise<void>;
};

// The device's 'data', 'error' and 'close' events as a web stream. A pulled cable or a profile switch
// ends it, and src/link.ts reports the loss.
const readableOf = (dev: NodeSerial) => new ReadableStream<Uint8Array>({
  start(c) {
    dev.on('data', (chunk) => { try { c.enqueue(new Uint8Array(chunk)); } catch { /* reader gone */ } });
    dev.on('error', (err) => { try { c.error(err ?? new Error('device lost')); } catch { /* already ended */ } });
    dev.on('close', () => { try { c.close(); } catch { /* already ended */ } });
  },
});

export function nodePort(path: string, info: SerialPortInfo, opener: Opener): NodePort {
  let dev: NodeSerial | null = null;
  const port: NodePort = {
    path, readable: null, writable: null, lastError: null,
    getInfo: () => info,
    async open({ baudRate }) {
      try {
        const d = opener(path, baudRate); // the real opener passes hupcl:false, lock:true; DTR/RTS are never set
        await callback((cb) => d.open(cb));
        dev = d;
        port.readable = readableOf(d);
        port.writable = new WritableStream<Uint8Array>({ write: (chunk) => callback((cb) => d.write(chunk, cb)) });
      } catch (e) {
        port.lastError = e;
        throw e;
      }
    },
    async close() {
      const d = dev;
      dev = null;
      if (d?.isOpen) await callback((cb) => d.close(cb));
    },
  };
  return port;
}

const infoOf = (p: PortListing): SerialPortInfo => ({
  usbVendorId: parseInt(p.vendorId ?? ZT703S.vendorId, 16), usbProductId: parseInt(p.productId ?? ZT703S.productId, 16),
});

// navigator.serial for src/io/index.ts: getPorts() lists the plugged-in ZT703S (or the --port path)
// as new port objects each time, so a profile switch finds the re-enumerated one; requestPort() takes
// the first, as the desktop shell's picker does. `ports` remembers each one made, for the exit message.
export function nodeSerial(list: () => Promise<PortListing[]>, opener: Opener, path?: string) {
  const ports: NodePort[] = [];
  const make = (p: PortListing) => { const port = nodePort(p.path, infoOf(p), opener); ports.push(port); return port; };
  const getPorts = async () => {
    if (path) return [make({ path })];
    const found = findZt703s(await list());
    return found ? [make(found)] : [];
  };
  return {
    ports,
    getPorts,
    requestPort: async () => {
      const [p] = await getPorts();
      if (!p) throw Object.assign(new Error('No port selected by the user.'), { name: 'NotFoundError' });
      return p;
    },
  };
}

// --port /dev/cu.usbmodemXXX (or --port=...): the port to use instead of looking for the VID/PID.
export function portArg(argv: readonly string[]): string | undefined | { error: string } {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port') return argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : { error: '--port needs a path, e.g. --port /dev/cu.usbmodem1101 or --port COM3' };
    if (argv[i].startsWith('--port=')) return argv[i].slice(7) || { error: '--port needs a path' };
  }
  return undefined;
}
