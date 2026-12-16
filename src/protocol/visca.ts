// Sony VISCA (camera control; RS-232/RS-422, 9600 baud 8N1 by default). Source: Sony VISCA command
// lists (e.g. EVI-D70 / BRC-300 technical manuals). A packet is a header, up to 14 message bytes and
// the terminator 0xFF, at most 16 bytes. Header 0x8x: from the controller to camera x (1..7,
// 8 = broadcast). Header 0x90..0xF0: a reply from camera (header >> 4) - 8 to the controller.
import type { SerialByte } from '../decode/bytes';
import { byteTime, hexOf, hx, telegrams, toPackets, type Draft } from './frame';
import type { Packet } from './types';

export const VISCA_LINE = { baud: 9600, frame: '8N1' } as const;

const MAX = 16;

// Message patterns after the header, terminator left out: two hex digits per byte (upper case) or
// lower-case letters that capture a nibble each; a letter used twice captures both nibbles.
type Caps = Record<string, number>;
type Inquiry = 'power' | 'zoom' | 'focus' | 'focusMode' | 'panTilt' | 'aeMode' | 'wbMode' | 'iris' | 'gain' | 'shutter' | 'rGain' | 'bGain';
const pos = (c: Caps) => `position 0x${hx(c.p * 0x1000 + c.q * 0x100 + c.r * 0x10 + c.s, 4)}`;
// Pan/tilt positions are 16-bit two's complement (Sony: "signed"), sent as four nibbles high first.
export const s16 = (n: number) => (n >= 0x8000 ? n - 0x10000 : n);
const signed = (n: number) => `${s16(n)} (0x${hx(n, 4)})`;
const position = (c: Caps) => `pan speed 0x${hx(c.v)} · tilt speed 0x${hx(c.w)} · pan ${signed(c.y)} · tilt ${signed(c.z)}`;
const DIR_PAN: Record<number, string> = { 1: 'left', 2: 'right' };
const DIR_TILT: Record<number, string> = { 1: 'up', 2: 'down' };
function drive(c: Caps) {
  const dir = [DIR_PAN[c.y], DIR_TILT[c.z]].filter(Boolean).join(' ');
  return dir ? `${dir} · pan speed 0x${hx(c.v)} · tilt speed 0x${hx(c.w)}` : 'stop';
}
// Camera shading (Sony EVI-H100S / BRC-H900 / SRG-300SE technical manuals, "VISCA Command List":
// AE, Iris, Gain, Shutter, Bright, ExpComp, WB, R/B Gain, Tally). Direct values are the camera's own
// steps, shown raw: the f-stop, dB and shutter tables differ per model.
export const AE_MODES: Record<number, string> = { 0x00: 'Full Auto', 0x03: 'Manual', 0x0A: 'Shutter Priority', 0x0B: 'Iris Priority', 0x0D: 'Bright' };
export const WB_MODES: Record<number, string> = { 0: 'Auto', 1: 'Indoor', 2: 'Outdoor', 3: 'One Push WB', 4: 'ATW', 5: 'Manual' };
const raw = (c: Caps) => `raw 0x${hx(c.p * 16 + c.q)}`;
const mode = (names: Record<number, string>) => (c: Caps) => names[c.p] ?? `mode 0x${hx(c.p)} (raw)`;
const aeMode = (c: Caps) => AE_MODES[c.p] ?? `mode 0x${hx(c.p)} (raw)`;
const step = (name: string, code: string, direct?: string): { pat: string; name: string; detail?: (c: Caps) => string }[] => [
  { pat: `01 04 ${code} 00`, name: `${name} Reset` }, { pat: `01 04 ${code} 02`, name: `${name} Up` }, { pat: `01 04 ${code} 03`, name: `${name} Down` },
  ...(direct ? [{ pat: `01 04 ${direct} 00 00 0p 0q`, name: `${name} Direct`, detail: raw }] : []),
];
const SHADING: { pat: string; name: string; detail?: (c: Caps) => string }[] = [
  { pat: '01 04 39 pp', name: 'AE Mode', detail: aeMode },
  ...step('Shutter', '0A', '4A'), ...step('Iris', '0B', '4B'), ...step('Gain', '0C', '4C'), ...step('Bright', '0D', '4D'), ...step('Exposure Comp', '0E', '4E'),
  { pat: '01 04 3E 02', name: 'Exposure Comp On' }, { pat: '01 04 3E 03', name: 'Exposure Comp Off' },
  { pat: '01 04 35 0p', name: 'White Balance Mode', detail: mode(WB_MODES) },
  { pat: '01 04 10 05', name: 'One Push WB Trigger' },
  ...step('R Gain', '03', '43'), ...step('B Gain', '04', '44'),
  { pat: '01 7E 01 0A 00 02', name: 'Tally On' }, { pat: '01 7E 01 0A 00 03', name: 'Tally Off' },
];
const COMMANDS: { pat: string; name: string; detail?: (c: Caps) => string; inq?: Inquiry }[] = [
  { pat: '01 04 00 02', name: 'Power On' },
  { pat: '01 04 00 03', name: 'Power Off' },
  { pat: '01 04 07 00', name: 'Zoom Stop' },
  { pat: '01 04 07 02', name: 'Zoom Tele' },
  { pat: '01 04 07 03', name: 'Zoom Wide' },
  { pat: '01 04 07 2p', name: 'Zoom Tele (variable)', detail: (c) => `speed ${c.p}` },
  { pat: '01 04 07 3p', name: 'Zoom Wide (variable)', detail: (c) => `speed ${c.p}` },
  { pat: '01 04 47 0p 0q 0r 0s', name: 'Zoom Direct', detail: pos },
  { pat: '01 04 08 00', name: 'Focus Stop' },
  { pat: '01 04 08 02', name: 'Focus Far' },
  { pat: '01 04 08 03', name: 'Focus Near' },
  { pat: '01 04 08 2p', name: 'Focus Far (variable)', detail: (c) => `speed ${c.p}` },
  { pat: '01 04 08 3p', name: 'Focus Near (variable)', detail: (c) => `speed ${c.p}` },
  { pat: '01 04 48 0p 0q 0r 0s', name: 'Focus Direct', detail: pos },
  { pat: '01 04 38 02', name: 'Focus Auto' },
  { pat: '01 04 38 03', name: 'Focus Manual' },
  { pat: '01 04 38 10', name: 'Focus Auto/Manual' },
  { pat: '01 04 18 01', name: 'One Push AF' },
  { pat: '01 06 01 vv ww 0y 0z', name: 'Pan-tilt Drive', detail: drive },
  // Absolute: pan/tilt as positions; Relative: as offsets from where the head is. Layout from the
  // Sony EVI-H100S and BRC-300 technical manuals, "VISCA Command List" (Pan-tiltDrive AbsolutePosition
  // / RelativePosition, Pan-tiltPosInq). SRG-300SE/X400 send pan as five nibbles: that longer form
  // does not match here and stays an undecoded command.
  { pat: '01 06 02 vv ww 0y 0y 0y 0y 0z 0z 0z 0z', name: 'Pan-tilt Absolute Position', detail: position },
  { pat: '01 06 03 vv ww 0y 0y 0y 0y 0z 0z 0z 0z', name: 'Pan-tilt Relative Position', detail: position },
  { pat: '01 06 04', name: 'Pan-tilt Home' },
  { pat: '01 06 05', name: 'Pan-tilt Reset' },
  // The preset is a whole byte: EVI cameras take 0..5, BRC/SRG models up to 0xFF.
  { pat: '01 04 3F 00 pp', name: 'Memory Reset', detail: (c) => `preset ${c.p}` },
  { pat: '01 04 3F 01 pp', name: 'Memory Set', detail: (c) => `preset ${c.p}` },
  { pat: '01 04 3F 02 pp', name: 'Memory Recall', detail: (c) => `preset ${c.p}` },
  { pat: '09 04 00', name: 'Power Inquiry', inq: 'power' },
  { pat: '09 04 47', name: 'Zoom Position Inquiry', inq: 'zoom' },
  { pat: '09 04 48', name: 'Focus Position Inquiry', inq: 'focus' },
  { pat: '09 04 38', name: 'Focus Mode Inquiry', inq: 'focusMode' },
  { pat: '09 06 12', name: 'Pan-tilt Position Inquiry', inq: 'panTilt' },
  { pat: '09 04 39', name: 'AE Mode Inquiry', inq: 'aeMode' },
  { pat: '09 04 35', name: 'White Balance Mode Inquiry', inq: 'wbMode' },
  { pat: '09 04 4B', name: 'Iris Position Inquiry', inq: 'iris' },
  { pat: '09 04 4C', name: 'Gain Position Inquiry', inq: 'gain' },
  { pat: '09 04 4A', name: 'Shutter Position Inquiry', inq: 'shutter' },
  { pat: '09 04 43', name: 'R Gain Inquiry', inq: 'rGain' },
  { pat: '09 04 44', name: 'B Gain Inquiry', inq: 'bGain' },
  ...SHADING,
  { pat: '30 0p', name: 'Address Set', detail: (c) => `address ${c.p}` },
  { pat: '01 00 01', name: 'IF_Clear' },
  { pat: '2p', name: 'Command Cancel', detail: (c) => `socket ${c.p}` },
];

// The nibbles of a pattern and of a message, high first, so both are matched one character each.
const nibbles = (msg: number[]) => msg.flatMap((b) => [b >> 4, b & 0x0F]);
function match(pat: string, msg: number[]): Caps | null {
  const chars = pat.replaceAll(' ', '');
  if (chars.length !== 2 * msg.length) return null;
  const caps: Caps = {}, nib = nibbles(msg);
  for (const [i, ch] of [...chars].entries()) {
    if (!/[0-9A-F]/.test(ch)) caps[ch] = (caps[ch] ?? 0) * 16 + nib[i];
    else if (parseInt(ch, 16) !== nib[i]) return null;
  }
  return caps;
}

// Four data bytes 0p 0q 0r 0s from index i as one 16-bit value (the low nibble of each, high first).
export const nib4 = (d: number[], i: number) => d.slice(i, i + 4).reduce((v, b) => v * 16 + (b & 0x0F), 0);

// Completion data, read by what the same camera was last asked.
const REPLY: Partial<Record<Inquiry, (d: number[]) => string | null>> & Pick<Record<Inquiry, (d: number[]) => string | null>, 'power' | 'zoom' | 'focus' | 'focusMode' | 'panTilt'> = {
  power: (d) => ({ 2: 'power on', 3: 'power off (standby)' }[d[0]] ?? null),
  focusMode: (d) => ({ 2: 'focus auto', 3: 'focus manual' }[d[0]] ?? null),
  zoom: (d) => (d.length === 4 ? `zoom ${pos({ p: d[0], q: d[1], r: d[2], s: d[3] })}` : null),
  focus: (d) => (d.length === 4 ? `focus ${pos({ p: d[0], q: d[1], r: d[2], s: d[3] })}` : null),
  // y0 50 0w 0w 0w 0w 0z 0z 0z 0z FF: pan, then tilt.
  panTilt: (d) => (d.length === 8 ? `pan ${signed(nib4(d, 0))} · tilt ${signed(nib4(d, 4))}` : null),
};

// 4 data bytes 00 00 0p 0q: the camera's own step, raw.
const step2 = (d: number[]) => (d.length === 4 ? (d[2] & 0x0F) * 16 + (d[3] & 0x0F) : null);
const rawStep = (what: string) => (d: number[]) => { const v = step2(d); return v === null ? null : `${what} raw 0x${hx(v)}`; };
Object.assign(REPLY, {
  aeMode: (d: number[]) => (d.length === 1 ? `AE mode ${AE_MODES[d[0]] ?? `0x${hx(d[0])} (raw)`}` : null),
  wbMode: (d: number[]) => (d.length === 1 ? `white balance ${WB_MODES[d[0]] ?? `0x${hx(d[0])} (raw)`}` : null),
  iris: rawStep('iris'), gain: rawStep('gain'), shutter: rawStep('shutter'), rGain: rawStep('R gain'), bGain: rawStep('B gain'),
});

const ERRORS: Record<number, string> = {
  0x01: 'Message length error', 0x02: 'Syntax error', 0x03: 'Command buffer full',
  0x04: 'Command canceled', 0x05: 'No socket', 0x41: 'Command not executable',
};

function reply(cam: number, msg: number[], asked: Map<number, Inquiry>): Omit<Draft, 'from' | 'to' | 'check'> {
  const [m0 = 0, ...data] = msg, socket = m0 & 0x0F, from = `camera ${cam}`;
  switch (m0 >> 4) {
    case 4: return { kind: 'ack', name: 'ACK', detail: `${from} · socket ${socket}` };
    case 5: {
      const inq = asked.get(cam);
      const what = data.length ? (inq && REPLY[inq]?.(data)) ?? `data ${hexOf(data)}` : '';
      return { kind: 'reply', name: 'Completion', detail: [from, `socket ${socket}`, what].filter(Boolean).join(' · ') };
    }
    case 6: return { kind: 'error', name: ERRORS[data[0]] ?? `Error 0x${hx(data[0] ?? 0)}`, detail: `${from} · socket ${socket}` };
  }
  if (m0 === 0x38) return { kind: 'reply', name: 'Network Change', detail: from };
  return { kind: 'reply', name: 'Reply', detail: `${from} · ${hexOf(msg)}` };
}

function command(addr: number, msg: number[], asked: Map<number, Inquiry>): Omit<Draft, 'from' | 'to' | 'check'> {
  const to = addr === 8 ? 'broadcast' : `camera ${addr}`;
  for (const c of COMMANDS) {
    const caps = match(c.pat, msg);
    if (!caps) continue;
    if (c.inq && addr !== 8) asked.set(addr, c.inq);
    return { kind: 'command', name: c.name, detail: [to, c.detail?.(caps)].filter(Boolean).join(' · ') };
  }
  return { kind: 'command', name: msg[0] === 0x09 ? 'Inquiry' : 'Command', detail: `${to} · ${hexOf(msg)}` };
}

function draftsOf(tel: SerialByte[], asked: Map<number, Inquiry>): Draft[] {
  const v = tel.map((b) => b.value), out: Draft[] = [];
  for (let from = 0; from < v.length;) {
    let end = from;
    while (end < v.length && v[end] !== 0xFF && end - from < MAX - 1) end++;
    if (v[end] !== 0xFF) {
      out.push({ from, to: end, kind: 'unknown', name: 'Unknown', detail: '', check: 'bad', err: 'unterminated' });
      from = end;
      continue;
    }
    const h = v[from], msg = v.slice(from + 1, end), to = end + 1;
    if (!(h & 0x80) || h === 0xFF) out.push({ from, to, kind: 'unknown', name: 'Unknown', detail: hexOf(msg), check: 'bad', err: 'no header byte' });
    else out.push({ from, to, check: 'ok', ...(h >> 4 >= 9 ? reply((h >> 4) - 8, msg, asked) : command(h & 0x0F, msg, asked)) });
    from = to;
  }
  return out;
}

// Telegrams in time order across lines, so a completion reads the inquiry that came before it.
export function parseVisca(bytes: SerialByte[], baud: number = VISCA_LINE.baud): Packet[] {
  const asked = new Map<number, Inquiry>();
  return telegrams(bytes, byteTime(baud, VISCA_LINE.frame)).flatMap((tel) => toPackets('visca', tel, draftsOf(tel, asked)));
}
