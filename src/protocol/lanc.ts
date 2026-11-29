// Sony LANC (Control-L), the camcorder remote bus. Source: "The SONY LANC protocol / How SONY's
// LANC(tm) protocol works", www.boehmel.de/lanc.htm (updated 2020-11-08), cited below as [L]. What
// [L] states is quoted or paraphrased with its tables; everything else is marked ASSUMPTION.
//
// [L]: "The master (camcorder or still video camera) generates the telegram frame, creating 8
// startbits, followed each by 8 bits (1 byte) and a (long) stopbit." "One bit has a duration of
// 104µs. The distance between two startbits can vary between 1200µs and 1400µs depending on the
// device. The distance between two telegrams is 20ms for PAL/625 and 16.6ms for NTSC/525. The
// timing conforms to RS232 at 9600 Baud." "A command is valid after 3...4 telegrams."
// Bytes 0-1: the command (byte 0 the sub-command, byte 1 the code), bytes 2-3 a guide code and
// data, byte 4 the device status, byte 5 flags and the guide code for bytes 6-7.
import type { SerialByte } from '../decode/bytes';
import { byLine, byteTime, hexOf, hx, toPackets, type Draft } from './frame';
import type { Packet } from './types';

export const LANC_LINE = { baud: 9600, frame: '8N1' } as const;
const FRAME_BYTES = 8;

// Line polarity. The wire idles high (open collector, pulled up) and every start bit pulls it low,
// as on a UART; the data bits are the other way round (low = 1). ASSUMPTION: [L] gives the bit
// timing but not the polarity; low = 1 is how the Sony bus is commonly described and what makes
// [L]'s command tables match a capture. A UART decode at normal polarity therefore reads every
// byte bit-complemented, and the parser XORs each value with 0xFF before reading it. An idle
// controller slot (line left high) reads as 0x00 after that, which is why byte 0 = 0x00 means "no
// command in this frame".
const INVERT = 0xFF;

// The sync gap that ends a frame. Inside a frame the start bits are 1.2-1.4 ms apart [L], so a
// byte (1.04 ms at 9600 8N1) is followed by at most a few hundred µs of idle; between frames the
// line idles for the rest of the field, about 6 ms at 16.6 ms and 9 ms at 20 ms. 3 ms sits well
// between the two. The shared gapS rule of frame.ts (three characters) would be 3.1 ms here: too
// close to the 60 Hz gap on a device whose start bits run at the slow end of [L]'s range.
const LANC_SYNC_S = 3e-3;

// Bytes inside a frame start 1.2-1.4 ms apart [L]. A line whose bytes come back to back (1.04 ms
// at 9600 8N1, a Sony 9-pin or VISCA stream read at this rate) is no LANC frame. ASSUMPTION: the
// 0.1 ms below [L]'s range leaves room for the jitter of the decoder's byte times.
const MIN_STEP_S = 1.1e-3;

// How many consecutive frames a controller keeps a command up. [L]: "A command is valid after
// 3...4 telegrams." ASSUMPTION: 5 leaves one frame of margin over the slowest device [L] names,
// as LANC controllers do; a shorter run may be ignored by the camera.
export const LANC_REPEAT = 5;

// The field period [L] gives for each standard; "one field" is the shortest record that holds a
// whole frame plus its sync gap.
const PAL_S = 0.020, NTSC_S = 0.0166;
export const LANC_SHORT_NOTE = 'LANC needs a record of at least 20 ms (one field) to see the frame sync';

// ---------------------------------------------------------------- commands (bytes 0-1)

// [L] Byte 0: 0x18 normal command to VTR or video camera, 0x28 special command to video camera,
// 0x38 special command to VTR (no code table in [L]), 0x1E normal command to still video camera,
// 0xD8 command to a video camera recording to SD card.
const GROUP: Record<number, string> = {
  0x18: 'VTR/camera', 0x28: 'Camera special', 0x38: 'VTR special', 0x1E: 'Still camera', 0xD8: 'SD-card camera',
};

// [L] Byte 1 under 0x18 (entries with no action in [L] are left out). Names kept short; model
// notes from [L] in parentheses.
const VTR: Record<number, string> = {
  0x05: 'Mode (HDV/AVCHD)', 0x20: 'Program +', 0x22: 'Program -', 0x28: 'x2', 0x2A: 'Mode movie/still', 0x2B: 'Photo write',
  0x2C: 'Eject', 0x2E: 'Main/sub', 0x30: 'Stop', 0x32: 'Pause', 0x33: 'Start/stop (REC toggle)', 0x34: 'Play',
  0x35: 'Tele (CCD-V90)', 0x36: 'Rewind', 0x37: 'Wide (CCD-V90)', 0x38: 'Fast forward', 0x39: 'Photo capture', 0x3A: 'Record',
  0x3C: 'Rec-pause', 0x40: 'Still', 0x44: 'x1/10', 0x46: 'x1/5', 0x4A: 'x14', 0x4C: 'x9', 0x4E: 'Tracking auto/manual',
  0x50: 'Search -', 0x52: 'Search +', 0x54: 'TV/VTR', 0x5A: 'VTR', 0x5B: 'Date/photo search', 0x5E: 'Power off',
  0x60: 'Frame reverse', 0x62: 'Frame forward', 0x65: 'Edit search -', 0x66: 'x1', 0x67: 'Edit search +', 0x69: 'Rec review',
  0x6C: 'Sleep', 0x6E: 'Tracking normal', 0x74: 'Rewind + play', 0x78: 'AUX', 0x7A: 'Slow +', 0x7B: 'Tape end search (HDV)',
  0x7C: 'Slow -', 0x82: 'Display mode', 0x84: 'Menu up', 0x86: 'Menu down', 0x88: 'Tracking/fine +', 0x8A: 'Tracking/fine -',
  0x8C: 'Counter reset', 0x8E: 'Zero memory', 0x90: 'Index mark', 0x92: 'Index erase', 0x94: 'Shuttle edit +', 0x96: 'Shuttle edit -',
  0x98: 'Data code / goto', 0x99: 'Data code / rec parameters', 0x9A: 'Menu', 0x9E: 'Input select', 0xA2: 'Execute', 0xA4: 'Quick timer',
  0xA6: 'Index', 0xAC: 'Index search +', 0xAE: 'Index search -', 0xB0: 'Tape speed', 0xB2: 'Goto zero', 0xB4: 'Counter display',
  0xB6: 'Open/close', 0xB8: 'Timer display', 0xBD: 'Date display off', 0xBF: 'Date display on', 0xC0: 'Timer set', 0xC2: 'Menu right',
  0xC4: 'Menu left', 0xC6: 'Timer clear', 0xC8: 'Timer check', 0xCA: 'Timer record', 0xD0: 'Audio dub', 0xD4: 'Edit assemble',
  0xD6: 'Edit mark', 0xD8: 'Synchro edit', 0xDC: 'Digital off / print', 0xDE: 'Speed +', 0xE0: 'Speed -', 0xE2: 'Stop motion',
  0xE8: 'Channel scan / flash motion', 0xEC: 'Voice boost', 0xF8: 'Digital scan', 0xFA: 'High-speed rewind', 0xFC: 'Still/shuttle',
  // [L]: program 1..16 on the even codes 0x00-0x1E (0x12 program 10 on some models).
  ...Object.fromEntries(Array.from({ length: 16 }, (_, k) => [2 * k, `Program ${k + 1}`])),
};

// [L] Byte 1 under 0x28, apart from the zoom codes (zoomOf).
const CAM: Record<number, string> = {
  0x21: 'Grid (AVCHD)', 0x25: 'Fader', 0x27: 'REC start (DV, some cameras)', 0x29: 'REC stop (DV, some cameras)',
  0x41: 'Auto focus on/off', 0x45: 'Focus far', 0x47: 'Focus near', 0x49: 'White balance toggle', 0x4B: 'Backlight (not DV)',
  0x51: 'Backlight (DV)', 0x53: 'Iris close / exposure auto-manual', 0x55: 'Iris open', 0x61: 'Shutter', 0x77: 'White balance reset',
  0x85: 'Memory impose', 0x87: 'Color/mode', 0x89: 'Superimpose', 0xAF: 'Iris auto',
};

// [L] Byte 1 under 0x1E and 0xD8, apart from the zoom codes.
const STILL: Record<number, string> = { 0x52: 'Photo preview', 0x58: 'Photo save', 0x5E: 'Power off' };
const SD: Record<number, string> = {
  0x00: 'Start/stop', 0x01: 'Mode movie/still', 0x02: 'Photo write', 0x03: 'Power off', 0x05: 'Menu', 0x09: 'Execute',
  0x0B: 'Menu right', 0x0C: 'Photo capture', 0x0D: 'Menu left', 0x0F: 'Menu up', 0x11: 'Menu down', 0x17: 'Data screen',
};

// speed 0 (slowest) to 7 (fastest): [L] lists eight variable speeds per direction from "slowest"
// to "fastest"; the numbers are ours. 'slow'/'fast': the fixed-speed codes.
type LancZoom = { dir: 'tele' | 'wide'; speed: number | 'slow' | 'fast'; optical?: true };

// [L]: under 0x28, tele 0x00-0x0E and wide 0x10-0x1E (even codes), tele avoiding the digital zoom
// 0x30-0x3E (even, some cameras), fixed tele/wide slow 0x35/0x37 and fast 0x39/0x3B. Under 0x1E,
// tele 0x01-0x0F and wide 0x11-0x1F (odd codes), fixed 0x94/0x96 slow and 0x98/0x9A fast.
function lancZoom(b0: number, b1: number): LancZoom | null {
  const fixed: Record<number, LancZoom> = b0 === 0x28
    ? { 0x35: { dir: 'tele', speed: 'slow' }, 0x37: { dir: 'wide', speed: 'slow' }, 0x39: { dir: 'tele', speed: 'fast' }, 0x3B: { dir: 'wide', speed: 'fast' } }
    : b0 === 0x1E ? { 0x94: { dir: 'tele', speed: 'slow' }, 0x96: { dir: 'wide', speed: 'slow' }, 0x98: { dir: 'tele', speed: 'fast' }, 0x9A: { dir: 'wide', speed: 'fast' } } : {};
  if (fixed[b1]) return fixed[b1];
  const odd = b0 === 0x1E ? 1 : 0;
  if ((b0 !== 0x28 && b0 !== 0x1E) || (b1 & 1) !== odd) return null;
  if (b1 < 0x10) return { dir: 'tele', speed: (b1 - odd) >> 1 };
  if (b1 < 0x20) return { dir: 'wide', speed: (b1 - 0x10 - odd) >> 1 };
  if (b0 === 0x28 && b1 >= 0x30 && b1 <= 0x3E) return { dir: 'tele', speed: (b1 - 0x30) >> 1, optical: true };
  return null;
}

const zoomText = (z: LancZoom) =>
  `Zoom ${z.dir}, ${typeof z.speed === 'number' ? `speed ${z.speed}` : z.speed}${z.optical ? ' (no digital zoom)' : ''}`;

// The command of bytes 0-1: [L]'s name, or 'Command 0xXX 0xYY' where [L] has none.
export function lancCommand(b0: number, b1: number): string {
  const z = lancZoom(b0, b1);
  if (z) return zoomText(z);
  const table = b0 === 0x18 ? VTR : b0 === 0x28 ? CAM : b0 === 0x1E ? STILL : b0 === 0xD8 ? SD : {};
  return table[b1] ?? `Command 0x${hx(b0)} 0x${hx(b1)}`;
}

// ---------------------------------------------------------------- status (bytes 2-7)

// [L] Byte 4, "Status-Code from the connected device (video camera)": one row per high nibble
// (0-F), one cell per low nibble (0-8), empty where [L] has nothing.
const STATUS_ROWS = [
  'initial|is eject|stop|fwd|rec||play|play/pause fwd|AL insert',
  '|dew cass. out|load||rec/pause|||frame fwd|AL ins-pause',
  '|ejecting|cassette busy||timer-rec||x1 fwd|1/5 fwd|AR insert',
  '|unload|low battery|go zero/play fwd|timer-rec standby||x1 rev|1/5 rev|AR ins-pause',
  '||dew stop|fwd mem stop|AV insert||cue|1/10 fwd|AL+V insert',
  '||emergency||AV ins-pause||rev|1/10 rev|AL+V ins-pause',
  '||tape end||video insert||x2/x3 fwd|frame fwd|AR+V insert',
  '||tape top||video ins-pause||x2/x3 rev|frame rev|AL+R ins-pause',
  '|||rew|audio dub|edit search+|x9 fwd||',
  '||stop after zero||a.dub pause|edit search-|x9 rev|play/pause rev|',
  '||load emergency|auto-play|cam rec|edit-s fwd|frame search cue||',
  '|unload emergency|stop emergency 1|go zero/play rev|cam standby|edit-s rev|frame search rev||',
  '||stop emergency 2|rew mem stop|||x14 fwd||',
  '|||hi-speed rew|||x14 rev||',
  '||stop NC||||||',
  '|||||edit pause|||',
].map((r) => r.split('|'));

const lancStatus = (b4: number) => STATUS_ROWS[b4 >> 4][b4 & 0x0F] || `status 0x${hx(b4)}`;

// Which status codes mean the tape or card is recording, or paused in record. From [L]'s names:
// rec, timer-rec, cam rec; rec/pause, timer-rec standby, cam standby.
const RECORDING = new Set([0x04, 0x24, 0xA4]), REC_PAUSE = new Set([0x14, 0x34, 0xB4]);
export type LancRecord = 'recording' | 'rec pause / standby' | 'not recording';
const lancRecord = (b4: number): LancRecord => (RECORDING.has(b4) ? 'recording' : REC_PAUSE.has(b4) ? 'rec pause / standby' : 'not recording');

// [L] Byte 5: bit 0 invalid transmitted code, bit 1 rec protection (old models: tape pre-end),
// bit 2 battery low, bit 3 zero memory / zero found; bits 4-7 the guide code for bytes 6-7.
const FLAGS = ['invalid code received', 'rec protection / tape pre-end', 'battery low', 'zero memory'];
const flagsOf = (b5: number) => FLAGS.filter((_, k) => b5 & (1 << k));

// One BCD digit; [L] shows 1111 where a device leaves a digit blank.
const dig = (n: number) => (n <= 9 ? String(n) : '-');
const two = (hi: number, lo: number) => `${dig(hi)}${dig(lo)}`;

// [L] Byte 6/7 by the guide code of byte 5: 2 decimal counter, 3 real-time counter mm:ss (or
// picture counter), 4 real-time counter hours and frames, 5 remain time. Other guides carry
// tape/video status, data code and photo status, kept raw here. lo/hi: the nibbles.
export type LancData = { guide: number; text: string; mmss?: string; hh?: string; ff?: string; sign?: boolean };
export function lancData(b5: number, b6: number, b7: number): LancData {
  const g = b5 >> 4, l6 = b6 & 15, h6 = b6 >> 4, l7 = b7 & 15, h7 = b7 >> 4;
  switch (g) {
    case 2: return { guide: g, text: `counter ${dig(h7)}${dig(l7)}${dig(h6)}${dig(l6)}` };
    case 3: { const mmss = `${two(h7, l7)}:${two(h6, l6)}`; return { guide: g, text: `time ${mmss}`, mmss }; }
    case 4: {
      // Byte 7 high nibble: bits 0-1 frames tens, bit 2 RCTC, bit 3 sign (1 = negative).
      const hh = two(h6, l6), ff = two(h7 & 3, l7), sign = !!(h7 & 8);
      return { guide: g, text: `hours ${sign ? '-' : ''}${hh}, frame ${ff}`, hh, ff, sign };
    }
    case 5: {
      // Byte 7 high nibble bit 2: 0 = still calculating.
      const calc = !(h7 & 4);
      return { guide: g, text: `remain ${dig(l7)}:${two(h6, l6)}${calc ? ' (calculating)' : ''}` };
    }
    default: return { guide: g, text: `guide ${g}: ${hexOf([b6, b7])}` };
  }
}

// [L] Byte 2/3: guide code in the high nibble of byte 2; 9 and A carry channel/tuner data. "Some
// cameras show up a sort of ID in Byte 2 and 3, but I did not find any systematic order": the
// meaning of any other value is unknown.
function bytes23(b2: number, b3: number): string | null {
  if (!b2 && !b3) return null;
  const g = b2 >> 4;
  return `bytes 2-3 ${hexOf([b2, b3])} (${g === 9 || g === 0xA ? 'channel/tuner' : 'unknown'})`;
}

const statusText = (v: number[]) =>
  [`status ${lancStatus(v[4])}`, lancData(v[5], v[6], v[7]).text, ...flagsOf(v[5])].join(' · ');

// ---------------------------------------------------------------- frames

// One line cut at every sync gap (idle > LANC_SYNC_S). Idle = start-to-start step minus one
// character, as frame.ts measures it. BREAKs carry no LANC data and are left out.
function frames(line: SerialByte[]): SerialByte[][] {
  const byteS = byteTime(LANC_LINE.baud, LANC_LINE.frame), out: SerialByte[][] = [];
  let cur: SerialByte[] = [];
  for (const b of line) {
    if (b.err === 'break') continue;
    const prev = cur.at(-1);
    if (prev && b.t - prev.t - byteS > LANC_SYNC_S) { out.push(cur); cur = []; }
    cur.push(b);
  }
  if (cur.length) out.push(cur);
  return out;
}

// What a complete 8-byte frame passes: 'ok' with LANC byte spacing, 'none' for untimed bytes
// (pasted hex: every byte of a part has the same time, so neither spacing nor sync is known).
function timingCheck(tel: SerialByte[]): Pick<Draft, 'check' | 'err'> {
  const steps = tel.slice(1).map((b, i) => b.t - tel[i].t);
  if (steps.every((s) => s === 0)) return { check: 'none' };
  const min = Math.min(...steps);
  if (min < MIN_STEP_S) return { check: 'bad', err: `byte spacing ${(min * 1000).toFixed(2)} ms: LANC start bits are 1.2-1.4 ms apart` };
  return { check: 'ok' };
}

function draftOf(v: number[], raw: number[], from: number, check: Pick<Draft, 'check' | 'err'>): Draft {
  // A burst of one byte has no command code: it names nothing.
  const full = v.length === FRAME_BYTES, cmd = v.length >= 2 && v[0] !== 0;
  const parts = [cmd && GROUP[v[0]] ? `${GROUP[v[0]]}: ${lancCommand(v[0], v[1])}` : null, full ? statusText(v) : null, full ? bytes23(v[2], v[3]) : null];
  return {
    from, to: from + v.length, kind: cmd ? 'command' : full ? 'data' : 'unknown',
    name: cmd ? lancCommand(v[0], v[1]) : full ? `Status: ${lancStatus(v[4])}` : 'Frame',
    detail: parts.filter(Boolean).join(' · ') || hexOf(v), ...check,
    info: `LANC bytes ${hexOf(v)}; on the wire (normal-polarity UART) ${hexOf(raw)}`,
  };
}

// One sync-to-sync burst as frames. 8 bytes: a frame. Fewer: a frame cut by the record's start or
// end (first or last burst of the line), else one that lost bytes. More: the sync gap between two
// frames is missing; it is cut into frames of 8 and every one is bad. Untimed bytes (pasted hex
// without a | between frames) have no gap to miss: they are cut into frames of 8 unchecked, and only
// a short remainder is bad.
function draftsOf(tel: SerialByte[], edge: boolean): Draft[] {
  const raw = tel.map((b) => b.value), v = raw.map((x) => x ^ INVERT), n = v.length;
  if (n === FRAME_BYTES) return [draftOf(v, raw, 0, timingCheck(tel))];
  const short = (len: number) => ({ check: 'bad' as const, err: edge ? 'incomplete frame (record cut)' : `incomplete frame: ${len} of 8 bytes` });
  if (n < FRAME_BYTES) return [draftOf(v, raw, 0, short(n))];
  const untimed = tel.every((b) => b.t === tel[0].t);
  const err = `no sync gap: ${n} bytes in one burst, a LANC frame is 8`;
  return Array.from({ length: Math.ceil(n / FRAME_BYTES) }, (_, k) => {
    const from = k * FRAME_BYTES, to = Math.min(n, from + FRAME_BYTES);
    const check = !untimed ? { check: 'bad' as const, err } : to - from === FRAME_BYTES ? { check: 'none' as const } : short(to - from);
    return draftOf(v.slice(from, to), raw.slice(from, to), from, check);
  });
}

// LANC frames of every line. Packet.bytes hold the LANC values (after the XOR), the info tooltip
// the bytes as the UART read them. The rate is fixed at 9600 [L], so no baud argument.
export function parseLanc(bytes: SerialByte[]): Packet[] {
  return byLine(bytes).flatMap((line) => {
    const fs = frames(line);
    return fs.flatMap((tel, i) => {
      const inv = tel.map((b) => ({ ...b, value: b.value ^ INVERT }));
      // toPackets reads values from the telegram: hand it the XORed bytes, keep the drafts' own info.
      return toPackets('lanc', inv, draftsOf(tel, i === 0 || i === fs.length - 1));
    });
  }).sort((a, b) => a.t - b.t);
}

// ---------------------------------------------------------------- state table (issue #110)

// One command held over consecutive frames. cut: the run touches the record's start or end, or a
// frame that failed its check, so its true length is unknown and it is no finding.
export type LancRun = { name: string; t: number; frames: number; cut: boolean };

export type LancState = {
  line: string; frames: number; okFrames: number;
  lastCommand: string | null; zoom: string; lastZoom: string | null;
  status: string | null; record: LancRecord | null; counter: string | null;
  // Frame start to frame start, between consecutive checked frames.
  period: { min: number; median: number; max: number } | null;
  fieldHz: number | null; standard: string | null;
  runs: LancRun[]; short: LancRun[]; note: string | null;
};

const median = (v: number[]) => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// The standard the measured period belongs to, within 5 % of [L]'s 20 ms or 16.6 ms.
function standardOf(p: number): string | null {
  if (Math.abs(p - PAL_S) / PAL_S < 0.05) return '50 Hz (PAL/625)';
  if (Math.abs(p - NTSC_S) / NTSC_S < 0.05) return '60 Hz (NTSC/525)';
  return null;
}

function runsOf(ps: Packet[]): LancRun[] {
  const runs: LancRun[] = [];
  let cur: (LancRun & { key: string }) | null = null;
  const close = (cut: boolean) => { if (cur) { const { key: _k, ...r } = cur; runs.push({ ...r, cut: r.cut || cut }); } cur = null; };
  ps.forEach((p, i) => {
    const ok = p.check === 'ok', key = p.kind === 'command' ? `${p.bytes[0]}/${p.bytes[1]}` : '';
    if (cur && (!ok || key !== cur.key)) close(!ok);
    if (!ok || !key) return;
    cur ??= { key, name: p.name, t: p.t, frames: 0, cut: i === 0 || ps[i - 1].check !== 'ok' };
    cur.frames++;
  });
  close(true);
  return runs;
}

// The real-time counter comes in two frames, guide 3 (mm:ss) and guide 4 (hours, frames): the
// latest of each, combined once both were seen.
function counterOf(ok: Packet[]): string | null {
  let mmss: string | undefined, hh: string | undefined, ff: string | undefined, other: string | null = null;
  for (const p of ok) {
    const d = lancData(p.bytes[5], p.bytes[6], p.bytes[7]);
    if (d.mmss) mmss = d.mmss;
    else if (d.hh) { hh = d.hh; ff = d.ff; } else if (d.guide === 2 || d.guide === 5) other = d.text;
  }
  if (mmss && hh) return `${hh}:${mmss}:${ff}`;
  return mmss ? `time ${mmss}` : other;
}

function lineState(line: string, ps: Packet[]): LancState {
  const ok = ps.filter((p) => p.check === 'ok');
  const steps = ps.slice(1).flatMap((p, i) => (p.check === 'ok' && ps[i].check === 'ok' ? [p.t - ps[i].t] : []));
  const med = steps.length ? median(steps) : null;
  const cmds = ok.filter((p) => p.kind === 'command'), zooms = cmds.filter((p) => lancZoom(p.bytes[0], p.bytes[1]));
  const last = ok.at(-1), runs = runsOf(ps);
  return {
    line, frames: ps.length, okFrames: ok.length,
    lastCommand: cmds.at(-1)?.name ?? null,
    // A zoom runs only while the controller sends it: the current zoom is the last frame's.
    zoom: last && last.kind === 'command' && lancZoom(last.bytes[0], last.bytes[1]) ? last.name : 'stopped',
    lastZoom: zooms.at(-1)?.name ?? null,
    status: last ? lancStatus(last.bytes[4]) : null, record: last ? lancRecord(last.bytes[4]) : null,
    counter: counterOf(ok),
    period: med === null ? null : { min: Math.min(...steps), median: med, max: Math.max(...steps) },
    fieldHz: med === null ? null : Math.round(10 / med) / 10, standard: med === null ? null : standardOf(med),
    runs, short: runs.filter((r) => !r.cut && r.frames < LANC_REPEAT),
    note: steps.length ? null : LANC_SHORT_NOTE,
  };
}

// One state per line that carries LANC frames, in line order. Only checked frames ('ok') set state
// and timing; untimed (pasted) frames name commands in the packet list but measure nothing here.
export function lancState(packets: Packet[]): LancState[] {
  const lines = new Map<string, Packet[]>();
  for (const p of [...packets].sort((a, b) => a.t - b.t)) {
    if (p.proto !== 'lanc') continue;
    const l = lines.get(p.line);
    if (l) l.push(p); else lines.set(p.line, [p]);
  }
  return [...lines].map(([line, ps]) => lineState(line, ps));
}

const msText = (s: number) => `${(s * 1000).toFixed(1)} ms`;

// The rows the table shows: field, value, and whether the value is a finding (shown red).
export type LancRow = { field: string; value: string; finding: boolean };
export function lancRows(s: LancState): LancRow[] {
  const row = (field: string, value: string | null, finding = false): LancRow => ({ field, value: value ?? '–', finding });
  const p = s.period;
  const repeat = s.short.length
    ? s.short.map((r) => `${r.name}: ${r.frames} frame${r.frames === 1 ? '' : 's'}`).join('; ') + ` (under ${LANC_REPEAT}: the reference says a command is valid after 3...4 telegrams)`
    : s.runs.length ? `every command held for at least ${LANC_REPEAT} frames (or cut by the record)` : null;
  return [
    row('Last command', s.lastCommand),
    row('Zoom', s.lastZoom && s.zoom === 'stopped' ? `stopped (last: ${s.lastZoom})` : s.zoom),
    row('Record state', s.record && s.status ? `${s.record} (status ${s.status})` : null),
    row('Counter / time', s.counter),
    row('Field rate', s.fieldHz === null ? null : `${s.fieldHz.toFixed(1)} Hz${s.standard ? ` · ${s.standard}` : ' · neither 50 nor 60 Hz'}`, s.fieldHz !== null && !s.standard),
    row('Frames seen', `${s.frames} (${s.okFrames} checked OK)`, s.okFrames < s.frames),
    row('Frame period', p ? `min ${msText(p.min)} · median ${msText(p.median)} · max ${msText(p.max)}` : s.note, !p),
    row('Command repeats', repeat, s.short.length > 0),
  ];
}

// Where to probe. The 2.5 mm stereo jack is [L]'s; the 3.5 mm variant is an ASSUMPTION.
// [L]: "Connect LANC Signal to GND for more than 140ms to power on": driving the wire switches
// the camera, so the scope only listens.
export const LANC_HOOKUP = '2.5 mm stereo jack (3.5 mm on some): tip = LANC, ring = +V (5–8 V, by model and battery), sleeve = GND. Probe only, never drive the wire.';
