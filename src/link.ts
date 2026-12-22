// SCPI over a byte pipe: Web Serial (ported from openosc-probe, verified on ZT703S / OpenOSC 0.21.4) or the
// Wireless Module's Wi-Fi / Bluetooth (transports.ts).
// The firmware answers one command at a time from a 256-byte reply buffer, so everything
// goes through one FIFO chain. Replies are text lines or IEEE 488.2 `#<n><len>` blocks.

import type { LinkKind } from './device';
import { t } from './i18n';

const enc = new TextEncoder();
const dec = new TextDecoder();
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const BUF_BYTES = 1 << 20; // a 512K-sample WAV:DATA? fits
const IN_FLIGHT = 4; // the firmware parser's queue (scpi/parser.cpp)
// Wireless: this many failed resyncs in a row (≥ ~17 s without an answer; module stalls last ≤ 6 s) close the
// link, so the panel reconnects (onClose). A half-open WebSocket otherwise stays "connected" until TCP gives up.
// USB never: a busy meter (Auto, CONF) is silent too, and an unplugged cable closes the port by itself.
const DEAD_SYNCS = 4;

export const VID = 0x0483;
const PID = 0x572a;

// Nothing typed or scripted reaches firmware (Fyfar's owner rule): no MMEMory:UPLoad (image upload) or
// SYSTem:RECovery (restart into Recovery, install) from the console, a script or an AI agent. The desktop
// app's own firmware update (src/io/firmware.ts) is the one exception and goes through Link.firmwareTx.
// Headers resolve as the firmware parser builds them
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

export type Reply = { text?: string; bin?: Uint8Array };
// A command line, or a header with an IEEE 488.2 definite-length block as its argument (SOUR:ARB:DATA). Only
// the header is text: the firewall and the channel swap read it, the block's bytes go out untouched.
// A raw Uint8Array is a finished, newline-terminated line written verbatim (the firmware update's MMEM:UPL:DATA
// block): refused everywhere but Link.firmwareTx.
export type Line = string | { head: string; block: Uint8Array } | Uint8Array;
export const headOf = (l: Line) => (typeof l === 'string' ? l : l instanceof Uint8Array ? '' : l.head);
function lineBytes(l: Line): Uint8Array {
  if (l instanceof Uint8Array) return l;
  if (typeof l === 'string') return enc.encode(l + '\n');
  const n = String(l.block.length), head = enc.encode(`${l.head} #${n.length}${n}`);
  const out = new Uint8Array(head.length + l.block.length + 1);
  out.set(head);
  out.set(l.block, head.length);
  out[out.length - 1] = 10;
  return out;
}

// A byte pipe to the instrument. The one Link reads and writes it; nothing else may.
export type Transport = {
  kind: LinkKind;
  local?: boolean; // a typed WebSocket address on this computer (COMMANDS.md: not Wi-Fi's speed)
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  close: () => Promise<void> | void;
};
// `each`: called with every reply as it arrives (queued queries draw before the batch ends); it must not throw.
export type Run = (lines: Line[], timeout?: number, each?: (r: Reply) => void) => Promise<Reply[]>;

// Settings > Display > Swap CH1/CH2 puts the meter's input 2 on screen as CH1, but SCPI keeps the physical inputs. The
// panel numbers channels as the screen does, so a swapped link exchanges CHAN1 and CHAN2 here, the one place every
// command goes out through (and a bare channel name coming back), and nowhere else.
export const swapChan = (text: string) => text.replace(/\bCHAN([12])\b/g, (_, n: string) => `CHAN${3 - +n}`);
const bareChan = (text: string) => /^CHAN[12]$/.test(text.trim());

export class Link {
  port: SerialPort | null = null; // USB only: the reconnect looks for this port's successor
  kind: LinkKind = 'usb';
  local = false;
  closed = true;
  opens = 0; // one per open: a long operation tells its own connection from a later one
  swapped = false; // the meter shows its input 2 as CH1 (swapChan): set per link, by the handshake
  // A device described by its SYST:CAP? alone hears only what COMMANDS.md lists for the fields it reported: any
  // other line is dropped here and its query answered NAN, so no loop needs a gate of its own. Set per link, once
  // the capabilities are known; null: everything goes out (OpenOSC). The console's own lines pass (tx `raw`).
  allow: ((line: string) => boolean) | null = null;
  private raw = false;
  others = false; // other firmware asked for on this connect (io: all serial ports, a typed address)
  private maker: string | null = null; // *IDN?'s maker at this link's first answer: a resync takes only that device's
  private buf = new Uint8Array(BUF_BYTES);
  private received = 0; // bytes ever pushed: a reply still arriving restarts its timeout
  private head = 0;
  private tail = 0;
  private waiter: (() => void) | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private mark = 0; // sync's last *ESE mark
  private failedSyncs = 0; // in a row: while > 0 the stream may still hold late replies, so a batch resyncs first
  private reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
  private writer: WritableStreamDefaultWriter<Uint8Array> | null = null;
  private transport: Transport | null = null;
  onClose: (() => void) | null = null;
  private pumpDone: Promise<void> = Promise.resolve();

  async open(port: SerialPort) {
    // Baud is ignored by the device. Never touch DTR: a DTR change resets the SCPI session.
    await port.open({ baudRate: 115200, bufferSize: 65536 });
    this.attach({ kind: 'usb', readable: port.readable!, writable: port.writable!, close: () => port.close() });
    this.port = port;
  }

  openTransport(transport: Transport) {
    this.attach(transport);
    this.port = null;
  }

  private attach(transport: Transport) {
    this.transport = transport;
    this.kind = transport.kind;
    this.local = !!transport.local;
    this.writer = transport.writable.getWriter();
    this.head = this.tail = 0;
    this.failedSyncs = 0;
    this.allow = null;
    this.maker = null;
    this.closed = false;
    this.opens++;
    this.pumpDone = this.pump(transport.readable);
  }

  private async pump(readable: ReadableStream<Uint8Array>) {
    const r = (this.reader = readable.getReader());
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
    this.received += chunk.length;
    this.waiter?.();
  }

  take(): Reply | null {
    const b = this.buf, h = this.head, n = this.tail - h;
    if (n <= 0) return null;
    const block = b[h] === 0x23 ? this.block(h, n) : undefined;
    if (block !== undefined) return block;
    const i = b.subarray(h, this.tail).indexOf(0x0a);
    if (i < 0) return null;
    this.head = h + i + 1;
    const text = dec.decode(b.subarray(h, h + i)).replace(/\r$/, '');
    this.drained();
    return { text };
  }

  // Back to the start, and to the usual size after a large file (MMEM:DATA?) grew it: replies are copies.
  private drained() {
    if (this.head !== this.tail) return;
    this.head = this.tail = 0;
    if (this.buf.length > BUF_BYTES) this.buf = new Uint8Array(BUF_BYTES);
  }

  // The `#<1-9><length digits><bytes>` block at `h`: null while it is still arriving, undefined when no valid
  // header starts there (then it is text). After a resync cleared the buffer mid-transfer, sample bytes can begin
  // with '#': a NaN length once left every later take() answering '' and sync spinning without yielding.
  private block(h: number, n: number): Reply | null | undefined {
    const b = this.buf, d = b[h + 1] - 48;
    if (n < 2) return null;
    if (!(d >= 1 && d <= 9)) return undefined;
    if (n < 2 + d) return null;
    const digits = dec.decode(b.subarray(h + 2, h + 2 + d));
    if (!/^\d+$/.test(digits)) return undefined;
    const end = h + 2 + d + +digits;
    if (this.tail < end + 1) return null;
    this.head = end + 1;
    const bin = b.slice(h + 2 + d, end);
    this.drained();
    return { bin };
  }

  // `timeout` counts from the last byte received, not from the call: a large reply over a slow link (a
  // screenshot over Bluetooth) keeps going while bytes arrive; a silent meter times out as before.
  private next(timeout: number) {
    return new Promise<Reply>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout>;
      const arm = () => { timer = setTimeout(() => { this.waiter = null; reject(new Error(t('timeout'))); }, timeout); };
      let seen = this.received;
      arm();
      this.waiter = () => {
        const r = this.take();
        if (r) { clearTimeout(timer); this.waiter = null; resolve(r); }
        else if (this.closed) { clearTimeout(timer); this.waiter = null; reject(new Error(t('disconnected'))); }
        else if (this.received !== seen) { seen = this.received; clearTimeout(timer); arm(); }
      };
      this.waiter();
    });
  }

  private async send(lines: Line[]) {
    if (!lines.length) return;
    const parts = lines.map(lineBytes), out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
    await this.writer!.write(out);
  }

  // Holds the FIFO chain for the whole of `fn`, so a multi-batch exchange (preamble, then data)
  // can't be interleaved by another caller. Inside `fn` use the `run` it is given: calling
  // link.run/q/texts there would wait for `fn` itself and deadlock.
  // A job runs only on the connection it was queued for: a reconnect meanwhile refuses it.
  // raw: the console's own lines, past the device's command list (`allow`). firmware: past the firmware guard.
  tx<T>(fn: (run: Run) => Promise<T>, raw = false, firmware = false): Promise<T> {
    const opens = this.opens;
    const job = this.chain.then(async () => {
      if (this.closed || this.opens !== opens) throw new Error(t('not connected'));
      this.raw = raw;
      try { return await fn((lines, timeout, each) => this.batch(lines, timeout, each, firmware)); } finally { this.raw = false; }
    });
    this.chain = job.catch(() => {});
    return job;
  }

  // The firmware update's own exchange (src/io/firmware.ts): the only path past the firmware guard.
  firmwareTx<T>(fn: (run: Run) => Promise<T>): Promise<T> {
    return this.tx(fn, false, true);
  }

  // Every line containing '?' gets one reply, in order.
  run(lines: Line[], timeout = 3000): Promise<Reply[]> {
    return this.tx((run) => run(lines, timeout));
  }

  // Queries don't wait for the previous reply: the firmware dispatches one command a main-loop pass and
  // only once the last reply has gone out, so answers stay in order (scpi/engine.cpp poll). At most
  // IN_FLIGHT lines go out past the last answered query: they all fit its 4-command parser queue, so no
  // line is ever left half-received behind a blocking command (3 s of that resets the parser: -102).
  private async batch(lines: Line[], timeout = 3000, each?: (r: Reply) => void, firmware = false): Promise<Reply[]> {
    if (!firmware && lines.some((l) => l instanceof Uint8Array || blockedHeader(headOf(l)))) throw new Error(t('blocked: firmware commands are disabled here; use Firmware update'));
    const allow = this.raw ? null : this.allow, keep = lines.map((l) => !allow || allow(headOf(l)));
    if (keep.includes(false)) return this.unlisted(lines, keep, timeout, each);
    if (this.swapped) lines = lines.map((l) => (typeof l === 'string' ? swapChan(l) : l instanceof Uint8Array ? l : { ...l, head: swapChan(l.head) }));
    if (this.failedSyncs) await this.resync();
    try {
      return await this.exchange(lines, timeout, each);
    } catch (e) {
      if (!this.closed) { console.warn('[openosc] no reply in time, resync:', lines.map(headOf).join('; ')); await this.resync().catch(() => {}); }
      throw e;
    }
  }

  // The kept lines go out; each dropped query is answered NAN in its place.
  private async unlisted(lines: Line[], keep: boolean[], timeout: number, each?: (r: Reply) => void): Promise<Reply[]> {
    const got = await this.batch(lines.filter((_, i) => keep[i]), timeout, each);
    let k = 0;
    return lines.flatMap((l, i) => (!headOf(l).includes('?') ? [] : keep[i] ? [got[k++]] : [{ text: 'NAN' }]));
  }

  private async exchange(lines: Line[], timeout: number, each?: (r: Reply) => void): Promise<Reply[]> {
    const out: Reply[] = [], queries: number[] = [];
    let answered = -1, chunk: Line[] = [];
    const answer = async () => {
      const at = queries.shift()!;
      let r = await this.next(timeout);
      if (this.swapped && r.text !== undefined && bareChan(r.text)) r = { text: swapChan(r.text) }; // a source setting
      out.push(r);
      answered = at;
      each?.(r);
    };
    for (let i = 0; i < lines.length; i++) {
      if (i - answered > IN_FLIGHT && queries.length) {
        await this.send(chunk);
        chunk = [];
        while (i - answered > IN_FLIGHT && queries.length) await answer();
      }
      chunk.push(lines[i]);
      if (headOf(lines[i]).includes('?')) queries.push(i);
    }
    await this.send(chunk);
    while (queries.length) await answer();
    return out;
  }

  // A resync that got no answer leaves the stalled batch's replies (and its own *IDN? answers) to land later,
  // each one answering a later query for good (the count still matches, so nothing times out): the next batch
  // resyncs first, and sends nothing until one succeeds. Throws 'timeout' while the meter stays silent.
  private async resync() {
    if (await this.sync(3)) { this.failedSyncs = 0; return; }
    if (++this.failedSyncs >= DEAD_SYNCS && this.kind !== 'usb' && !this.closed) {
      console.warn(`[openosc] no answer through ${DEAD_SYNCS} resyncs: closing the link to reconnect`);
      void this.close();
    }
    throw new Error(t('timeout'));
  }

  // A reply that arrives after its query timed out would answer the next query, and every later
  // one, shifted by one. So: ask *IDN? and skip whatever comes first until the OpenOSC answer.
  // Then a mark of this try's own (*ESE, unused by the panel, 0.20+), sent once an *IDN? answer is in (not
  // with it: the parser's 4-line queue may still hold the failed batch): over a stalled link an earlier try's
  // answer lands late, and taken for this one's it would leave one reply over for good.
  // Returns that answer, or null when it never came.
  private async sync(tries: number): Promise<string | null> {
    for (let i = 0; i < tries && !this.closed; i++) {
      try {
        return await this.syncTry(String((this.mark = (this.mark % 255) + 1)));
      } catch {
        await sleep(400); // let a late reply land, then drop it and any half-received block
        this.head = this.tail = 0;
      }
    }
    return null;
  }

  // Throws when 1 s passes with no answer (from the send, then from the mark's send).
  private async syncTry(mark: string): Promise<string> {
    await this.send(['*IDN?']);
    let idn: string | null = null, end = performance.now() + 1000;
    for (let marked = false; ;) {
      const r = await this.next(Math.max(1, end - performance.now()));
      if (idn && r.text === mark) return idn;
      idn = r.text?.startsWith('OpenOSC') || (this.others && r.text && isIdn(r.text) && (!this.maker || r.text.startsWith(this.maker + ','))) ? r.text : null;
      if (!idn || marked) continue;
      marked = true;
      end = performance.now() + 1000;
      await this.send([`*ESE ${mark}`, '*ESE?']);
    }
  }

  // Handshake after open: the first query after enumeration may be lost, and after a page reload
  // the device can still be answering the previous session.
  identify(tries = 10) {
    return this.tx(async () => {
      const idn = await this.sync(tries);
      this.maker ??= idn?.split(',')[0] ?? null;
      return idn;
    });
  }

  async q(cmd: string, timeout?: number) {
    const [r] = await this.run([cmd], timeout);
    return r.text ?? '';
  }

  async texts(lines: Line[], timeout?: number) {
    return (await this.run(lines, timeout)).map((r) => r.text ?? '');
  }

  async close() {
    this.closed = true;
    try { await this.reader?.cancel(); } catch { /* gone */ }
    await this.pumpDone; // port.close() fails while the read loop still holds the stream lock
    try { this.writer?.releaseLock(); } catch { /* gone */ }
    try { await this.transport?.close(); } catch (e) { console.warn('[openosc] link close failed', e); }
  }
}

// The desktop shell picks the port itself (electron/main.cjs) and answers '' when no ZT703S/ZT706S
// is plugged in, which Chromium reports as "No port selected". In a browser that is the user
// cancelling the picker, so it stays quiet; on the desktop no picker was shown and silence reads
// as a dead Connect button. With "Show all serial ports" the shell did show its list: quiet again.
export const noPortText = (userAgent: string, all: boolean) =>
  /\bElectron\//.test(userAgent) && !all ? 'No ZT703S/ZT706S found on USB. Check the cable and Settings → Files & USB on the device.' : null;
// `<maker>,<model>,<serial>,<version>`: four fields, the maker a word. A leftover reply of another query (numbers,
// `KEY=value` fields, an error) is none.
const isIdn = (r: string) => /^[A-Za-z][^,=]*,[^,=]*,[^,=]*,[^,=]*$/.test(r.trim());

export const matches = (p: SerialPort) => {
  const i = p.getInfo();
  return i.usbVendorId === VID && i.usbProductId === PID;
};
