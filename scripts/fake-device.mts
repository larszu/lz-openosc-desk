// The fake device the check-link/-dmm/-dmm-log/-scope scripts drive, and their shared helpers.
// Each script is its own process (scripts/run-checks.mjs runs them in parallel): own store, own link.
import { assert } from './assert.mts';
import { sleep } from '../src/link.ts';
import { dmmCsvParts, dmmRec, stopDmmLog } from '../src/dmmlog.ts';
import { clearDmmData } from '../src/io/dmm.ts';
import { openoscCaps } from '../src/caps/openosc.ts';
import type { Model } from '../src/caps/openosc.ts';

export const enc = new TextEncoder();
const dec = new TextDecoder();
export const IDN = 'OpenOSC,DS1052,TEST0001,0.21.7';
// The store fields a connect sets for an OpenOSC meter (idn, board, capability record), for a check that skips connect.
export const asMeter = (idn: { model: string; serial: string; fw: string }, board: Model = 'ZT703S', cap = '') => {
  const caps = openoscCaps(board, idn.fw, cap);
  return { idn, caps };
};
export type Answer = string | Uint8Array | { after: number; reply: string } | null;

// Bytes kept one char each (latin1), so a binary block survives until it is cut out; text is UTF-8 again.
const latin = (b: Uint8Array) => {
  let s = '';
  for (const x of b) s += String.fromCharCode(x);
  return s;
};
const bytesOf = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));

// The next command in `pending`: a line, or a header with a definite-length block (`HEAD #<n><len><bytes>` + LF,
// any byte inside), written as `HEAD #`. null until it is complete.
function nextCommand(pending: string): { cmd: string; block?: Uint8Array; rest: string } | null {
  const lf = pending.indexOf('\n'), b = /\s#([1-9])/.exec(pending);
  if (b && (lf < 0 || b.index < lf)) {
    const at = b.index + 3 + +b[1], size = +pending.slice(b.index + 3, at);
    if (pending.length < at + size + 1) return null;
    return { cmd: dec.decode(bytesOf(pending.slice(0, b.index))) + ' #', block: bytesOf(pending.slice(at, at + size)), rest: pending.slice(at + size + 1) };
  }
  return lf < 0 ? null : { cmd: dec.decode(bytesOf(pending.slice(0, lf))), rest: pending.slice(lf + 1) };
}

// Answers each line in order and only after the previous answer, like the firmware. `ahead`: the most
// lines ever received past the last answered query (the firmware parser holds 4). A block line's bytes
// reach `device` as its second argument.
export function fakePort(device: (cmd: string, block?: Uint8Array) => Answer) {
  let ese = '0'; // the resync's mark (Link.sync): every fake keeps it, as the firmware does
  const answer = (c: string, block?: Uint8Array): Answer => (c === '*ESE?' ? ese : c.startsWith('*ESE ') ? ((ese = c.slice(5)), null) : device(c, block));
  let out!: ReadableStreamDefaultController<Uint8Array>;
  let busy = Promise.resolve();
  let pending = '', answered = -1;
  const written: string[] = [];
  const writes: string[][] = []; // the lines of each write: one batch, up to IN_FLIGHT ahead
  const seen = { ahead: 0 };
  const emit = (b: Uint8Array) => { try { out.enqueue(b); } catch { /* port closed */ } };
  const port = {
    readable: new ReadableStream<Uint8Array>({ start(c) { out = c; } }),
    writable: new WritableStream<Uint8Array>({
      write(chunk) {
        pending += latin(chunk);
        const lines: string[] = [];
        for (let next = nextCommand(pending); next; next = nextCommand(pending)) {
          const { cmd, block } = next, at = written.length;
          pending = next.rest;
          lines.push(cmd);
          written.push(cmd);
          seen.ahead = Math.max(seen.ahead, at - answered);
          busy = busy.then(async () => {
            await sleep(0); // a real port's reads are tasks: a loop that never sleeps must not starve timers
            const a = answer(cmd, block);
            if (a === null) return;
            if (a instanceof Uint8Array) emit(a);
            else if (typeof a === 'string') emit(enc.encode(a + '\n'));
            else { await sleep(a.after); emit(enc.encode(a.reply + '\n')); }
            if (cmd.includes('?')) answered = at;
          });
        }
        writes.push(lines);
      },
    }),
    open: async () => {},
    close: async () => {},
    getInfo: () => ({ usbVendorId: 0x0483, usbProductId: 0x572a }), // OpenOSC's, so io's `matches` takes it
  };
  // drop: the cable is pulled (the reader errors, as Web Serial's does).
  return { port: port as unknown as SerialPort, written, writes, seen, drop: () => out.error(new Error('device lost')) };
}

// navigator.serial over ports the check can change: a re-enumeration drops the old port (`drop()`)
// and pushes a new one onto the returned list, as Web Serial hands out a new SerialPort.
export function fakeSerial(...ports: SerialPort[]) {
  const list = [...ports];
  Object.defineProperty(navigator, 'serial', { configurable: true, value: { getPorts: async () => [...list], requestPort: async () => list[0] } });
  return list;
}

// The commands a run sent, each once: queries whole, settings by header (their values vary with timing).
// Frozen per path on 0.21.19, so a change for newer firmware can't alter what older firmware gets.
// A 0.22 meter (0.22.10+) takes DMM profile commands as DMM:<command>. `meter(c)` strips the prefix for the
// fake's tables and keeps every DMM profile command that came without it in `bare` (any case, any long form).
export function dmmPrefix() {
  const bare: string[] = [];
  const meter = (c: string) => {
    if (/^(CONF|AUTO|RANG|FUNC|READ|MEAS)/i.test(c)) bare.push(c);
    return c.replace(/^DMM:/, '');
  };
  return { bare, meter };
}

export const distinct = (sent: string[]) => [...new Set(sent.map((c) => (c.includes('?') ? c : c.split(' ')[0])))].sort();

// The meter's grouped scope queries (0.22.9): ACQ:STAT? and ACQ:SETT? answer these single queries in this
// order, `|` between them, NAN for one it can't answer. Copied from the firmware, not from the panel's
// tables: OpenOSC v0.22.15 src/scpi/scope.cpp StatusFields / SettingFields.
export const ACQ_STAT_FIELDS = [
  'TRIG:STAT', 'TRIG:SWE', 'ACQ:SRAT', 'ACQ:INT:STAT', 'ACQ:PROG', 'CHAN1:FCNT', 'CHAN2:FCNT', 'MEAS:FCNT:QUAL', 'SYST:REM',
];
export const ACQ_SETT_FIELDS = [
  'TIM:SCAL', 'TIM:OFFS', 'TRIG:EDGE:SOUR', 'TRIG:EDGE:SLOP', 'TRIG:EDGE:LEV',
  'TRIG:EDGE:NREJ', 'TRIG:POS', 'ACQ:MDEP', 'ACQ:ROLL', 'ACQ:INT',
  'CHAN1:DISP', 'CHAN1:COUP', 'CHAN1:PROB', 'CHAN1:SCAL', 'CHAN1:OFFS',
  'CHAN2:DISP', 'CHAN2:COUP', 'CHAN2:PROB', 'CHAN2:SCAL', 'CHAN2:OFFS',
  'TRIG:MODE', 'TRIG:WHEN', 'TRIG:TIME:LOW', 'TRIG:TIME:UPP', 'TRIG:LEV:LOW', 'TRIG:LEV:HIGH',
];
// One grouped reply from the device's own answers to the single queries.
export const grouped = (fields: string[], ask: (q: string) => string | undefined) => fields.map((f) => ask(`${f}?`) ?? 'NAN').join('|');

export async function until(cond: () => boolean, what: string, ms = 2000) {
  for (const end = performance.now() + ms; !cond() && performance.now() < end;) await sleep(10);
  assert.ok(cond(), what);
}

// Recorded data outlives a loop and a link: each DMM section starts from none.
export const freshDmm = async () => { stopDmmLog(); await clearDmmData(); };
export const dmmCsv = () => dmmCsvParts().join('');
// The recorded entries; NaN = a break (OL, blank or pause).
export const recValues = () => Array.from({ length: dmmRec.length }, (_, i) => dmmRec.v(i));
export const lastValue = () => dmmRec.v(dmmRec.length - 1);

// A fake from three tables: set-commands change state, `wave` queries are computed, `cfg` are fixed.
// A `wave` answer of null is a reply that never comes (a lost one); an unknown query answers NAN.
export function tableDevice(setting: Record<string, (arg: string) => void>, wave: Record<string, () => Answer>, cfg: Record<string, string>, first?: (c: string) => Answer | undefined) {
  return fakePort((c) => {
    const own = first?.(c);
    if (own !== undefined) return own;
    const [cmd, arg] = c.split(' ');
    setting[cmd]?.(arg);
    if (c in wave) return wave[c]();
    return cfg[c] ?? (c.includes('?') ? 'NAN' : null);
  });
}

// The meter's decoder (scpi/decode.cpp, decode_settings.cpp): DEC:PROT (CANFD selects CAN; OFF keeps the
// protocol), DEC:STAT (-221 with none ever chosen), each setting and its ? form (a time is answered in s), the
// result and its CSV. `refuse[header] = error`: that command changes nothing and SYST:ERR? answers it.
// `answer` returns undefined for anything else; SYST:ERR? only after a DEC: setting command.
export function fakeDecoder(block: (b: Uint8Array) => Uint8Array) {
  const d = {
    prot: '', on: false, vals: {} as Record<string, string>, refuse: {} as Record<string, string>, err: null as string | null,
    hash: 1, rev: 5, fail: false, lag: 0, csv: '# protocol=uart\r\nstart_s,kind,data_hex,data_ascii,flags\r\n0.001,uart_data,48,"H",\r\n',
  };
  const query = (head: string): Answer => {
    if (head === 'DEC:STAT?') return d.on ? '1' : '0';
    if (head === 'DEC:PROT?') return d.on ? d.prot : 'OFF';
    if (head === 'DEC:RES?') return d.on ? `done,${d.prot},1,0,0,0,0,10,10,1,1,1,0,0x0,0x${d.hash.toString(16)},1,1,${d.rev}` : 'NAN';
    if (head === 'DEC:DATA?') return d.fail || !d.on ? 'NAN' : block(enc.encode(d.csv));
    return d.vals[head.slice(0, -1)] ?? 'NAN';
  };
  const protocol = (arg: string) => {
    d.on = arg !== 'OFF';
    if (d.on) d.prot = arg === 'CANFD' ? 'CAN' : arg;
  };
  const state = (want: boolean) => {
    if (d.prot) d.on = want;
    else d.err = '-221,"Settings conflict"';
  };
  const setting = (head: string, arg: string) => {
    d.err = d.refuse[head] ?? '0,"No error"';
    if (d.refuse[head]) return;
    if (head === 'DEC:PROT') protocol(arg);
    else if (head === 'DEC:STAT') state(arg === 'ON' || arg === '1');
    else d.vals[head] = arg.endsWith('NS') ? String(parseFloat(arg) / 1e9) : arg;
    d.hash++;
  };
  const answer = (c: string): Answer | undefined => {
    if (c === 'SYST:ERR?' && d.err !== null) { const e = d.err; d.err = null; return d.lag ? { after: d.lag, reply: e } : e; } // lag: a slow link
    if (!c.startsWith('DEC:')) return undefined;
    const sp = c.indexOf(' '), head = sp < 0 ? c : c.slice(0, sp);
    if (head.endsWith('?')) return query(head);
    setting(head, sp < 0 ? '' : c.slice(sp + 1));
    return null;
  };
  return { d, answer };
}

// The meter's scope calibration (scpi/common.cpp, SCPI_DESKTOP.md → Scope calibration): a start is refused under
// Remote or while one runs (-221) and off the 40–110 code window (-222, at the probe `c.probe`); GAIN measures
// ground (RUN for `c.ticks` STAT? polls), then WAIT → PROC → REVIEW → SAVE → COMPLETE, ABOR anywhere → CANCELLED;
// ZERO HARD runs to COMPLETE (or `c.zeroResult`). REVIEW/COMPLETE report the gain in force before the run (`was`). `c.refuseSave`: SAVE answers -221 and stays in REVIEW;
// `c.menu`: a menu open on the meter refuses every start (-221). `c.retry`: the first ground reading is refused (RETRY, PROC measures ground again).
// Stored state (0.23.28): SYST:CAL:GAIN? <ch>,<V/div> → `gain,enabled` from `c.gains` (`ch,mV`; 1 when never saved),
// NAN + -222 off the 11 ranges; SYST:CAL:ZERO? → `c.zero` (HARD after a completed zero).
// `answer` returns undefined for anything else; SYST:ERR? only after a SYST:CAL or SYST:REM command.
export function fakeCal() {
  const c = {
    remote: false, menu: false, kind: 'NONE', state: 'IDLE', result: 'NONE', run: 0, left: 0, ticks: 2, probe: 1, phase: 'ground', retry: false,
    proposed: 0.982, inForce: 1, was: 1, span: 0, refuseSave: false, zeroResult: 'COMPLETE', err: null as string | null, saved: [] as string[],
    cell: '', gains: {} as Record<string, number>, enabled: true, zero: 'FACT',
  };
  const RANGES = [20, 40, 50, 100, 200, 500, 1000, 2000, 2500, 5000, 10000];
  const begin = (kind: string) => { c.kind = kind; c.state = 'RUN'; c.result = 'RUN'; c.run++; c.left = c.ticks; c.phase = 'ground'; c.was = c.inForce; };
  const end = (result: string) => { c.state = 'IDLE'; c.result = result; if (c.kind === 'HZERO' && result === 'COMPLETE') c.zero = 'HARD'; };
  const start = (cmd: string, arg: string) => {
    if (c.remote || c.menu || c.state !== 'IDLE') return '-221,"Settings conflict"';
    if (cmd === 'SYST:CAL:ZERO') { begin('HZERO'); return null; }
    const [ch, vdiv, vref] = arg.split(',').map(Number);
    c.cell = `${ch},${Math.round(vdiv * 1000)}`;
    c.span = (Math.abs(vref) / c.probe / vdiv) * 26.7;
    if (c.span < 40 || c.span > 110) return '-222,"Data out of range"';
    begin('GAIN');
    return null;
  };
  const step = (cmd: string) => {
    if (cmd === 'SYST:CAL:ABOR') { if (c.state !== 'IDLE') end('CANCELLED'); return null; }
    if (cmd === 'SYST:CAL:GAIN:PROC' && (c.state === 'WAIT' || c.state === 'RETRY')) {
      c.phase = c.state === 'WAIT' ? 'reference' : 'ground';
      c.state = 'RUN';
      c.left = c.ticks;
      return null;
    }
    if (cmd !== 'SYST:CAL:GAIN:SAVE' || c.state !== 'REVIEW' || c.refuseSave) return '-221,"Settings conflict"';
    c.saved.push(`${c.proposed}`);
    c.gains[c.cell] = c.proposed;
    c.inForce = c.proposed;
    end('COMPLETE');
    return null;
  };
  // A RUN ends after `ticks` polls: ground → WAIT, reference → REVIEW, zero → its result.
  const poll = () => {
    if (c.state === 'RUN' && --c.left <= 0) {
      if (c.kind === 'HZERO') end(c.zeroResult);
      else if (c.phase === 'reference') c.state = 'REVIEW';
      else { c.state = c.retry ? 'RETRY' : 'WAIT'; c.retry = false; }
    }
    const extra = c.kind === 'GAIN' && (c.state === 'REVIEW' || c.result === 'COMPLETE') ? `,${c.proposed},${c.was},${c.span.toFixed(1)}` : '';
    return `${c.kind},${c.state},${c.state === 'IDLE' ? c.result : 'RUN'},50,${c.run}${extra}`;
  };
  const answer = (cmd: string): Answer | undefined => {
    if (cmd === 'SYST:ERR?' && c.err !== null) { const e = c.err; c.err = null; return e; }
    if (cmd === 'SYST:CAL:STAT?') return poll();
    if (cmd === 'SYST:REM?') return c.remote ? '1' : '0';
    if (cmd.startsWith('SYST:REM ')) { c.remote = /ON|1/.test(cmd.slice(9)); c.err = '0,"No error"'; return null; }
    if (cmd === 'SYST:CAL:ZERO?') return c.zero;
    if (cmd.startsWith('SYST:CAL:GAIN? ')) {
      const [ch, v] = cmd.slice(15).split(',').map(Number), mv = Math.round(v * 1000);
      if ((ch !== 1 && ch !== 2) || !RANGES.includes(mv)) { c.err = '-222,"Data out of range"'; return 'NAN'; }
      return `${(c.gains[`${ch},${mv}`] ?? 1).toFixed(8)},${c.enabled ? 1 : 0}`;
    }
    if (!cmd.startsWith('SYST:CAL:')) return undefined;
    const sp = cmd.indexOf(' '), head = sp < 0 ? cmd : cmd.slice(0, sp);
    const e = head === 'SYST:CAL:GAIN' || head === 'SYST:CAL:ZERO' ? start(head, cmd.slice(sp + 1)) : step(head);
    c.err = e ?? '0,"No error"';
    return null;
  };
  return { c, answer };
}
