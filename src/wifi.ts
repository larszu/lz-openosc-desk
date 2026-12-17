// Wi-Fi transport (#5): the instrument's SCPI over a WebSocket (ws://<host>:5026/scpi), shaped like the
// Web Serial port the Link already drives, so the same byte stream and block parser serve both. The
// raw TCP route on port 5025 belongs to the Electron main process (net.Socket) and is not here.
const WS_PORT = 5026;

// "openosc.local", "192.168.1.20" or "host:5026" to the URL; null when the text is no host.
export function wsUrl(text: string): string | null {
  const t = text.trim().replace(/^wss?:\/\//i, '').replace(/\/.*$/, '');
  const m = t.match(/^([A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?)(?::(\d{1,5}))?$/);
  if (!m) return null;
  const port = m[3] ? Number(m[3]) : WS_PORT;
  return port >= 1 && port <= 65535 ? `ws://${m[1]}:${port}/scpi` : null;
}

type Socket = Pick<WebSocket, 'send' | 'close' | 'binaryType' | 'onopen' | 'onmessage' | 'onclose' | 'onerror'>;

// A SerialPort-shaped adapter. `open` resolves once the socket is up; the readable ends when it closes.
export function wsPort(url: string, make: (url: string) => Socket = (u) => new WebSocket(u)): SerialPort {
  let ws: Socket | null = null;
  const port = {
    readable: null as ReadableStream<Uint8Array> | null,
    writable: null as WritableStream<Uint8Array> | null,
    getInfo: () => ({}),
    open: () => new Promise<void>((resolve, reject) => {
      const s = (ws = make(url));
      s.binaryType = 'arraybuffer';
      let up = false;
      port.readable = new ReadableStream<Uint8Array>({
        start(c) {
          s.onmessage = (e) => c.enqueue(typeof e.data === 'string' ? new TextEncoder().encode(e.data) : new Uint8Array(e.data as ArrayBuffer));
          s.onclose = () => { try { c.close(); } catch { /* already closed */ } if (!up) reject(new Error('could not reach the instrument')); };
        },
        cancel() { s.close(); },
      });
      port.writable = new WritableStream<Uint8Array>({ write(chunk) { s.send(chunk as Uint8Array<ArrayBuffer>); } });
      s.onopen = () => { up = true; resolve(); };
      s.onerror = () => { if (!up) reject(new Error('could not reach the instrument')); };
    }),
    close: async () => { ws?.close(); },
  };
  return port as unknown as SerialPort;
}
