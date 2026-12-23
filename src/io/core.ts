// Shared I/O plumbing: the one Link, command batches with error check, device → store
// without echo, and loop control. Instrument modules build on this; index.ts wires them up.
import type { Profile } from '../device';
import { t } from '../i18n';
import { NOTES, tone, type Alert } from '../tone';
import { headOf, Link, type Line } from '../link';
import { set, useDev, type State } from '../store';

export const link = new Link();
export const get = useDev.getState;
export { set };
export const now = () => performance.now();
export const num = (s: string) => parseFloat(s);
export const on = (s: string) => s === '1' || s.toUpperCase() === 'ON';
export const onOff = (v: boolean) => (v ? 'ON' : 'OFF');
// The session takes this profile's commands: its own, or both under SYST:PAR.
export const serves = (p: Profile) => get().par || get().profile === p;
export const finite = (x: string, fallback: number) => (Number.isFinite(num(x)) ? num(x) : fallback);
export const nearest = (list: number[], v: number) => list.reduce((b, x) => (Math.abs(Math.log(x / v)) < Math.abs(Math.log(b / v)) ? x : b), list[0]);
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

let errTimer: ReturnType<typeof setTimeout> | undefined;
export function fail(msg: string) {
  console.warn('[openosc]', msg);
  set({ error: msg, errors: get().errors + 1 });
  clearTimeout(errTimer);
  errTimer = setTimeout(() => set({ error: null }), 8000);
}

// Command batch wrapped in *CLS … SYST:ERR? so failures surface (toast). Returns null on success, else
// the device's error (`-221,"Settings conflict"`) or why the batch never ran. `quiet`: the caller reports it.
// ZT706S generator commands are each followed by *OPC?: every one waits ~0.6 s for the module's
// acknowledge (up to 6 s), and the firmware queues only 4 parsed commands. The ZT703S's own DAC needs
// no wait: the next command is dispatched after the setting is applied either way (scpi/engine.cpp).
// The default wait: wireless links stall 2–6 s at times (module), where 3 s failed edits the meter had applied.
// A caller's own timeout stands (Disconnect's quick decoder off).
const isGen = (c: Line) => /^(SOUR|OUTP)/i.test(headOf(c)) && !headOf(c).includes('?');
// The link's speed: Wi-Fi and Bluetooth are slow, USB is not, and neither is a typed WebSocket address on this computer to
// another firmware (COMMANDS.md "Link speed"). OpenOSC keeps the Wi-Fi limits on any address: its module is Wi-Fi.
export const slowLink = () => link.kind !== 'usb' && !(link.local && !!get().caps.commands);
const ctlMs = () => (slowLink() ? 6000 : 3000);
// The exact lines ctl sends: the agent tools report them (src/mcp/bridge.ts).
function ctlBatch(cmds: Line[]) {
  const opc = !!get().caps.gen?.ack;
  return ['*CLS', ...cmds.flatMap((c) => (opc && isGen(c) ? [c, '*OPC?'] : [c])), 'SYST:ERR?'];
}
// The same lines as text (the agent tools list what they sent).
export const ctlText = (cmds: Line[]) => ctlBatch(cmds).map(headOf);
// null when the device took every command, else its error (or why the batch failed).
export async function ctl(cmds: Line[], timeout = ctlMs(), quiet = false): Promise<string | null> {
  if (link.closed) return t('not connected');
  if (cmds.some(isGen)) timeout = Math.max(timeout, 8000);
  try {
    const out = await link.texts(ctlBatch(cmds), timeout);
    const err = out.at(-1)!;
    if (!err.startsWith('0,')) { if (!quiet) fail(t('{cmds} → {err}', { cmds: cmds.map(headOf).join('; '), err })); return err; }
    return null;
  } catch (e) {
    if (!link.closed && !quiet) fail(t('{cmds} failed: {error}', { cmds: cmds.map(headOf).join('; '), error: errText(e) }));
    return errText(e) || t('failed');
  }
}

// An alert in the browser and on the meter's Wireless Module buzzer. Not awaited, never reported: a meter
// without the module answers -221, older firmware gets nothing (bve OpenOSC docs/SCPI_DESKTOP.md).
export function alert(kind: Alert) {
  tone(kind);
  if (link.closed || !get().caps.buzzer) return;
  void ctl([`SYST:WIRE:BUZZ ${NOTES[kind].flat().join(',')}`], undefined, true);
}

// ---- sync bookkeeping (the store subscription that sends edits lives in index.ts)
export type Key = 'scope' | 'dmm' | 'gen' | 'dec';
export const lastSent: Partial<Pick<State, Key>> = {};
export const localAt: Record<Key, number> = { scope: 0, dmm: 0, gen: 0, dec: 0 };
export let applying = false;

// Device → store without echoing back as commands. Skipped right after a local edit so a
// slow readback doesn't yank a slider the user is still dragging (unless forced).
// An unchanged readback leaves the slice alone, so its subscribers don't re-render every poll.
export function remote<K extends Key>(k: K, p: Partial<State[K]>, force = false) {
  if (!force && now() - localAt[k] < 1200) return;
  const cur = get()[k] as Record<string, unknown>;
  const changed = Object.entries(p).some(([key, v]) => JSON.stringify(v) !== JSON.stringify(cur[key]));
  applying = true;
  if (changed) get().patch(k, p);
  lastSent[k] = get()[k] as never;
  applying = false;
}

// ---- loops: one at a time; a loop body runs while alive(id)
let loopId = 0;
let loopP: Promise<void> = Promise.resolve();
export const alive = (id: number) => id === loopId && !link.closed;
export const current = (id: number) => id === loopId;

let runningId = 0;
export const looping = () => runningId !== 0 && runningId === loopId;

export function runLoop(name: string, body: (id: number) => Promise<void>) {
  const id = (runningId = ++loopId);
  loopP = body(id)
    .catch((e) => { if (!link.closed) fail(t('{name} loop stopped: {error}', { name, error: errText(e) })); })
    .finally(() => { if (runningId === id) runningId = 0; });
}

// Ends the running loop and waits for its `finally` (the scope releases its held frame).
// Returns a token: current(token) stays true until something else stops or starts a loop.
export async function stopLoop(): Promise<number> {
  const id = ++loopId;
  await loopP;
  return id;
}

export function download(name: string, blob: Blob) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// Every CSV export: `<stem>-<ms since 1970>.csv`.
export const downloadCsv = (stem: string, parts: BlobPart[]) => download(`${stem}-${Date.now()}.csv`, new Blob(parts, { type: 'text/csv' }));
