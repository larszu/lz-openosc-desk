// SCPI over Web Serial, ported from openosc-probe (verified on ZT703S / OpenOSC 0.21.4).
// The firmware answers one command at a time from a 256-byte reply buffer, so everything
// goes through one FIFO chain. Replies are text lines or IEEE 488.2 `#<n><len>` blocks.

import { isAwgBlock } from './awg';

const enc = new TextEncoder();
const dec = new TextDecoder();
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const IN_FLIGHT = 4; // the firmware parser's queue (scpi/parser.cpp)

export const VID = 0x0483;
const PID = 0x572a;

// Nothing typed or scripted reaches firmware (Fyfar's owner rule): no MMEMory:UPLoad (image upload) or
// SYSTem:RECovery (restart into Recovery, install) from the console, a script or an AI agent. The desktop
// app's own firmware update (src/io/firmware.ts) is the one exception and goes through Link.firmwareTx. Headers resolve as the firmware parser builds them
// (scpi/parser.cpp decode): after `;`, a header without a leading ':' continues the previous one's path.
const BLOCKED = [['MMEMory', 'UPLoad'], ['SYSTem', 'RECovery']];

// One SCPI word (scpi/header.cpp): any length from the short form (the capitals) to the long one, any case.
function isWord(actual: string, pattern: string) {
  const short = pattern.replace(/[a-z]+$/, '').length;
  return actual.length >= short && actual.length <= pattern.length && pattern.toUpperCase().startsWith(actual.toUpperCase());
}

// ponytail: an unterminated quote splits as if closed, so it can only over-block, never let one through.
const commandsOf = (line: string) => line.match(/(?:"[^"]*"|'[^']*'|[^;"'])+/g) ?? [];

// The parser drops every \r outside quotes (scpi/parser.cpp feed): `SYST:\rREC` runs SYST:REC.
export function blockedHeader(line: string): boolean {
  for (const text of line.replace(/\r/g, '').split('\n')) {
    let path = '';
    for (const part of commandsOf(text)) {
      const command = part.trim();
      const root = command.startsWith(':');
      const own = command.slice(root ? 1 : 0).split(/[ \t]/, 1)[0].replace(/\?$/, '');
      if (own.startsWith('*')) continue; // common commands neither use nor set the path
      const header = (root ? '' : path) + own;
      path = header.slice(0, header.lastIndexOf(':') + 1);
      const [a = '', b = ''] = header.split(':');
      if (BLOCKED.some(([p, q]) => isWord(a, p) && isWord(b, q))) return true;
    }
  }
  return false;
}

type Reply = { text?: string; bin?: Uint8Array };
// A text command, or a binary line (an IEEE block command such as MMEM:UPL:DATA) that is written
// verbatim, already newline-terminated, and never counts as a query: its bytes may hold any '?'.
type Line = string | Uint8Array;
export type Run = (lines: Line[], timeout?: number) => Promise<Reply[]>;
// A binary line is an MMEM:UPL:DATA block (firmware update only) or a SOUR:ARB:DATA table (AWG, src/awg.ts).
const guarded = (l: Line) => (typeof l === 'string' ? blockedHeader(l) : !isAwgBlock(l));
const isQuery = (l: Line) => typeof l === 'string' && l.includes('?');

export class Link {
  port: SerialPort | null = null;
  closed = true;
  opens = 0; // one per open: a long operation tells its own connection from a later one
  private buf = new Uint8Array(1 << 20);
  private head = 0;
  private tail = 0;
  private waiter: (() => void) | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  onClose: (() => void) | null = null;
  private pumpDone: Promise<void> = Promise.resolve();

  async open(port: SerialPort) {
    this.port = port;
    // Baud is ignored by the device. Never touch DTR: a DTR change resets the SCPI session.
    await port.open({ baudRate: 115200, bufferSize: 65536 });
    this.writer = port.writable!.getWriter();
    this.head = this.tail = 0;
    this.closed = false;
    this.opens++;
    this.pumpDone = this.pump();
  }

  private async pump() {
    const r = (this.reader = this.port!.readable!.getReader());
    try {
      for (;;) {
        const { value, done } = await r.read();
        if (done) break;
        this.push(value);
      }
    } catch {
      /* device lost (mode switch, unplug): handled by onClose */
    } finally {
      this.closed = true;
      try { r.releaseLock(); } catch { /* already released */ }
      this.waiter?.();
      this.onClose?.();
    }
  }

  push(chunk: Uint8Array) {
    if (this.tail + chunk.length > this.buf.length) {
      this.buf.copyWithin(0, this.head, this.tail);
      this.tail -= this.head;
      this.head = 0;
      if (this.tail + chunk.length > this.buf.length) {
        const b = new Uint8Array(Math.max(this.buf.length * 2, this.tail + chunk.length));
        b.set(this.buf.subarray(0, this.tail));
        this.buf = b;
      }
    }
    this.buf.set(chunk, this.tail);
    this.tail += chunk.length;
    this.waiter?.();
  }

  take(): Reply | null {
    const b = this.buf, h = this.head, n = this.tail - h;
    if (n <= 0) return null;
    if (b[h] === 0x23) {
      if (n < 2) return null;
      const d = b[h + 1] - 48;
      if (n < 2 + d) return null;
      const len = +dec.decode(b.subarray(h + 2, h + 2 + d)), end = h + 2 + d + len;
      if (this.tail < end + 1) return null;
      this.head = end + 1;
      return { bin: b.slice(h + 2 + d, end) };
    }
    const i = b.subarray(h, this.tail).indexOf(0x0a);
    if (i < 0) return null;
    this.head = h + i + 1;
    return { text: dec.decode(b.subarray(h, h + i)).replace(/\r$/, '') };
  }

  private next(timeout: number) {
    return new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => { this.waiter = null; reject(new Error('timeout')); }, timeout);
      this.waiter = () => {
        const r = this.take();
        if (r) { clearTimeout(timer); this.waiter = null; resolve(r); }
        else if (this.closed) { clearTimeout(timer); this.waiter = null; reject(new Error('disconnected')); }
      };
      this.waiter();
    });
  }

  private async send(lines: Line[]) {
    if (!lines.length) return;
    const parts = lines.map((l) => (typeof l === 'string' ? enc.encode(l + '\n') : l));
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
    await this.writer!.write(out);
  }

  // Holds the FIFO chain for the whole of `fn`, so a multi-batch exchange (preamble, then data)
  // can't be interleaved by another caller. Inside `fn` use the `run` it is given: calling
  // link.run/q/texts there would wait for `fn` itself and deadlock.
  tx<T>(fn: (run: Run) => Promise<T>, firmware = false): Promise<T> {
    const job = this.chain.then(() => {
      if (this.closed) throw new Error('not connected');
      return fn((lines, timeout) => this.batch(lines, timeout, firmware));
    });
    this.chain = job.catch(() => {});
    return job;
  }

  // The firmware update's own exchange (src/io/firmware.ts): the only path past the firmware guard.
  firmwareTx<T>(fn: (run: Run) => Promise<T>): Promise<T> {
    return this.tx(fn, true);
  }

  // Every line containing '?' gets one reply, in order.
  run(lines: Line[], timeout = 3000): Promise<Reply[]> {
    return this.tx((run) => run(lines, timeout));
  }

  // Queries don't wait for the previous reply: the firmware dispatches one command a main-loop pass and
  // only once the last reply has gone out, so answers stay in order (scpi/engine.cpp poll). At most
  // IN_FLIGHT lines go out past the last answered query: they all fit its 4-command parser queue, so no
  // line is ever left half-received behind a blocking command (3 s of that resets the parser: -102).
  private async batch(lines: Line[], timeout = 3000, firmware = false): Promise<Reply[]> {
    if (!firmware && lines.some(guarded)) throw new Error('blocked: firmware commands are disabled here; use Firmware update');
    const out: Reply[] = [], queries: number[] = [];
    let answered = -1, chunk: Line[] = [];
    const answer = async () => {
      const at = queries.shift()!;
      out.push(await this.next(timeout));
      answered = at;
    };
    try {
      for (let i = 0; i < lines.length; i++) {
        if (i - answered > IN_FLIGHT && queries.length) {
          await this.send(chunk);
          chunk = [];
          while (i - answered > IN_FLIGHT && queries.length) await answer();
        }
        chunk.push(lines[i]);
        if (isQuery(lines[i])) queries.push(i);
      }
      await this.send(chunk);
      while (queries.length) await answer();
    } catch (e) {
      if (!this.closed) await this.sync(3);
      throw e;
    }
    return out;
  }

  // A reply that arrives after its query timed out would answer the next query, and every later
  // one, shifted by one. So: ask *IDN? and skip whatever comes first until the OpenOSC answer.
  // Returns that answer, or null when it never came.
  private async sync(tries: number): Promise<string | null> {
    for (let i = 0; i < tries && !this.closed; i++) {
      try {
        await this.send(['*IDN?']);
        for (const end = performance.now() + 1000; ;) {
          const r = await this.next(Math.max(1, end - performance.now()));
          if (r.text?.startsWith('OpenOSC')) return r.text;
        }
      } catch {
        await sleep(400); // let a late reply land, then drop it and any half-received block
        this.head = this.tail = 0;
      }
    }
    return null;
  }

  // Handshake after open: the first query after enumeration may be lost, and after a page reload
  // the device can still be answering the previous session.
  identify(tries = 10) {
    return this.tx(() => this.sync(tries));
  }

  async q(cmd: string, timeout?: number) {
    const [r] = await this.run([cmd], timeout);
    return r.text ?? '';
  }

  async texts(lines: string[], timeout?: number) {
    return (await this.run(lines, timeout)).map((r) => r.text ?? '');
  }

  async close() {
    this.closed = true;
    try { await this.reader?.cancel(); } catch { /* gone */ }
    await this.pumpDone; // port.close() fails while the read loop still holds the stream lock
    try { this.writer?.releaseLock(); } catch { /* gone */ }
    try { await this.port?.close(); } catch (e) { console.warn('[openosc] port.close failed', e); }
  }
}

// The desktop shell picks the port itself (electron/main.cjs) and answers '' when no ZT703S/ZT706S
// is plugged in, which Chromium reports as "No port selected". In a browser that is the user
// cancelling the picker, so it stays quiet; on the desktop no picker was shown and silence reads
// as a dead Connect button.
export const noPortText = (userAgent: string) =>
  /\bElectron\//.test(userAgent) ? 'No ZT703S/ZT706S found on USB. Check the cable and Settings → Files & USB on the device.' : null;

export const matches = (p: SerialPort) => {
  const i = p.getInfo();
  return i.usbVendorId === VID && i.usbProductId === PID;
};
