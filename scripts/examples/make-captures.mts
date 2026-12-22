// Writes the example captures in examples/ from the protocol documents' own byte sequences, so they
// can be opened in the Protocol panel (Open capture…) with no device. Reproducible: fixed times, no
// clock. Run: npm run examples
import { writeFileSync } from 'node:fs';
import type { SerialByte } from '../../src/decode/bytes';
import { toCapture, type CaptureMeta } from '../../src/protocol/capture';
import { byteTime, type LineFrame } from '../../src/protocol/frame';
import { probelFrame } from '../../src/protocol/probel';
import { dubAnswer, rdmMessage, uidBytes } from '../rdm-frames.mts';

// A fixed date: a rerun gives the same files.
const CREATED = '2026-11-29T00:00:00.000Z';
const bcd = (n: number) => ((n / 10) | 0) * 16 + (n % 10);
const sum8 = (v: number[]) => [...v, v.reduce((a, b) => a + b, 0) & 0xFF];

// One wire: telegrams placed back to back at the line's character time.
function wire(line: string, baud: number, frame: LineFrame) {
  const byteS = byteTime(baud, frame);
  const out: SerialByte[] = [];
  // Sends v starting at t0 and gives the time its last byte has left the wire.
  const send = (t0: number, v: number[], err?: SerialByte['err']) => {
    v.forEach((value, i) => out.push({ t: t0 + i * byteS, value, line, ...(err && { err }) }));
    return t0 + v.length * byteS;
  };
  return { out, send };
}

function write(name: string, protocol: string, baud: number, frame: LineFrame, wires: { out: SerialByte[] }[], names: string[]) {
  const bytes = wires.flatMap((w) => w.out).sort((a, b) => a.t - b.t);
  const meta: CaptureMeta = { created: CREATED, protocol, lines: names.map((n) => ({ name: n, baud, frame })) };
  writeFileSync(new URL(`../../examples/${name}`, import.meta.url), toCapture(bytes, meta));
  console.log(`examples/${name}: ${bytes.length} bytes`);
}

// Sony 9-pin, 38400 8O1. CH1 the controller, CH2 the deck. Play, ACK; then each 40 ms (one frame at
// 25 fps) a Status Sense and a Current Time Sense, the deck answering 2 ms after each command.
// The fourth Status Data comes 12 ms late: over the 9 ms the protocol allows.
{
  const ctl = wire('CH1', 38400, '8O1'), deck = wire('CH2', 38400, '8O1');
  deck.send(ctl.send(0, sum8([0x20, 0x01])) + 0.002, sum8([0x10, 0x01]));
  for (let k = 0; k < 8; k++) {
    const t0 = 0.020 + 0.040 * k;
    const late = k === 3 ? 0.012 : 0.002;
    deck.send(ctl.send(t0, sum8([0x61, 0x20, 0x05])) + late, sum8([0x75, 0x20, 0x00, 0x01, 0x00, 0x00, 0x00]));
    const f = 10 + k;
    deck.send(ctl.send(t0 + 0.020, sum8([0x61, 0x0C, 0x01])) + 0.002, sum8([0x74, 0x04, bcd(f), bcd(0), bcd(0), bcd(10)]));
  }
  write('sony9-play-status.json', 'sony9', 38400, '8O1', [ctl, deck], ['CH1', 'CH2']);
}

// VISCA, 9600 8N1. CH1 the controller, CH2 camera 1. Zoom Tele: ACK after 2 ms, Completion 40 ms
// later. Then a Zoom Position Inquiry, answered with position 0x1234.
{
  const ctl = wire('CH1', 9600, '8N1'), cam = wire('CH2', 9600, '8N1');
  const ack = cam.send(ctl.send(0, [0x81, 0x01, 0x04, 0x07, 0x02, 0xFF]) + 0.002, [0x90, 0x41, 0xFF]);
  cam.send(ack + 0.040, [0x90, 0x51, 0xFF]);
  cam.send(ctl.send(0.100, [0x81, 0x09, 0x04, 0x47, 0xFF]) + 0.003, [0x90, 0x50, 0x01, 0x02, 0x03, 0x04, 0xFF]);
  write('visca-zoom.json', 'visca', 9600, '8N1', [ctl, cam], ['CH1', 'CH2']);
}

// DMX512, 250000 8N2: three packets, each a BREAK (as the decoder marks it: value 0, err 'break'),
// a 12 µs MAB, the NULL START code and 16 dimmer slots; slot 1 fades up from packet to packet.
{
  const line = wire('CH1', 250000, '8N2');
  for (let k = 0; k < 3; k++) {
    const t0 = 0.025 * k;
    line.send(t0, [0], 'break');
    line.send(t0 + 100e-6 + 12e-6, [0x00, 64 * (k + 1), ...Array.from({ length: 15 }, (_, i) => i * 16)]);
  }
  write('dmx-breaks.json', 'dmx', 250000, '8N2', [line], ['CH1']);
}

// Probel SW-P-08, 38400 8N1. CH1 the remote panel, CH2 the router controller; each side ACKs
// (10 06) a message 2 ms after it ends. A connect of matrix 0 / level 0 dest 3 to source 1,
// CONNECTED 20 ms later; a tally dump request answered with a byte dump of dests 0-3; an extended
// connect of dest 1500 to source 7 (SW-P-08 Issue 32 cmd 130), CONNECTED (cmd 132) 30 ms later;
// a connect of dest 10 to source 2 that the router ACKs but never confirms; 0.7 s later an
// interrogate of dest 1 and its tally, so the lost connect is past the 500 ms window.
{
  const panel = wire('CH1', 38400, '8N1'), router = wire('CH2', 38400, '8N1');
  const ACK = [0x10, 0x06];
  // One exchange: a message, the other side's ACK, and the reply (if any) with its ACK.
  const ask = (t0: number, msg: number[], reply?: number[], after = 0.020) => {
    const acked = router.send(panel.send(t0, probelFrame(msg)) + 0.002, ACK);
    if (reply) panel.send(router.send(acked + after, probelFrame(reply)) + 0.002, ACK);
  };
  ask(0, [0x02, 0x00, 0x00, 0x03, 0x01], [0x04, 0x00, 0x00, 0x03, 0x01]);
  ask(0.100, [0x15, 0x00], [0x16, 0x00, 0x04, 0x00, 0x05, 0x06, 0x07, 0x08], 0.005);
  ask(0.200, [0x82, 0x00, 0x00, 1500 >> 8, 1500 & 0xFF, 0x00, 0x07], [0x84, 0x00, 0x00, 1500 >> 8, 1500 & 0xFF, 0x00, 0x07, 0x00], 0.030);
  ask(0.300, [0x02, 0x00, 0x00, 0x0A, 0x02]);
  ask(1.000, [0x01, 0x00, 0x00, 0x01], [0x03, 0x00, 0x00, 0x01, 0x06], 0.005);
  write('probel-connect.json', 'probel', 38400, '8N1', [panel, router], ['CH1', 'CH2']);
}

// Panasonic PTZ, 9600 8N1 (Convertible Protocol Ver3.05). CH1 the controller, CH2 the camera, a
// command every 150 ms (over the 130 ms the IP spec asks for). P/T commands are '#' … CR and echoed
// in lower case; camera commands are STX … ETX, answered with ACK (06h) and then the reply. Power on,
// model inquiry (QID → OID:AW-HE130), a pan right and its stop, zoom to 800h, a pan/tilt position
// inquiry, preset 5 recalled (wire 04), then the IP spec §6 example OGU:90, refused with ER3.
{
  const ctl = wire('CH1', 9600, '8N1'), cam = wire('CH2', 9600, '8N1');
  const asc = (s: string) => [...s].map((c) => c.charCodeAt(0));
  const pt = (s: string) => [...asc(s), 0x0D];
  const camera = (s: string) => [0x02, ...asc(s), 0x03];
  const ptz = (t0: number, cmd: string, reply: string) => cam.send(ctl.send(t0, pt(cmd)) + 0.004, pt(reply));
  const camCmd = (t0: number, cmd: string, reply: string) => cam.send(cam.send(ctl.send(t0, camera(cmd)) + 0.003, [0x06]) + 0.010, camera(reply));
  ptz(0, '#O1', 'p1');
  camCmd(0.150, 'QID', 'OID:AW-HE130');
  ptz(0.300, '#PTS7550', 'pTS7550');
  ptz(0.450, '#PTS5050', 'pTS5050');
  ptz(0.600, '#AXZ800', 'axz800');
  ptz(0.750, '#APC', 'aPC8A5C7D20');
  ptz(0.900, '#R04', 's04');
  camCmd(1.050, 'OGU:90', 'ER3:OGU');
  write('panasonic-ptz.json', 'panaptz', 9600, '8N1', [ctl, cam], ['CH1', 'CH2']);
}

// Pelco-D, 2400 8N1 (Pelco "D" Protocol manual: sync FF, address, cmd 1, cmd 2, data 1, data 2,
// checksum = low byte of the sum of bytes 2-6). CH1 the keyboard to receiver 1: pan right at speed 20,
// tilt up at speed 10, stop, preset 5 call (cmd 2 = 07, data 2 = preset), and one telegram whose
// checksum is wrong by one.
{
  const kb = wire('CH1', 2400, '8N1');
  const d = (a: number, c1: number, c2: number, d1: number, d2: number) => [0xFF, ...sum8([a, c1, c2, d1, d2])];
  let t = 0;
  for (const v of [d(1, 0, 0x02, 0x14, 0x00), d(1, 0, 0x08, 0x00, 0x0A), d(1, 0, 0, 0, 0), d(1, 0, 0x07, 0x00, 0x05)]) t = kb.send(t, v) + 0.100;
  const bad = d(1, 0, 0x04, 0x14, 0x00);
  bad[6] ^= 0x01;
  kb.send(t, bad);
  write('pelco-d-pan.json', 'pelcod', 2400, '8N1', [kb], ['CH1']);
}

// Pelco-P, 4800 8N1 (STX A0, address zero indexed, data 1-4, ETX AF, checksum = XOR of bytes 1-7).
// CH1 the keyboard to receiver 2 (address 01): zoom tele, zoom stop, zoom wide, stop.
{
  const kb = wire('CH1', 4800, '8N1');
  const p = (a: number, d1: number, d2: number, d3: number, d4: number) => { const v = [0xA0, a, d1, d2, d3, d4, 0xAF]; return [...v, v.reduce((x, y) => x ^ y, 0)]; };
  let t = 0;
  for (const v of [p(1, 0, 0x20, 0, 0), p(1, 0, 0, 0, 0), p(1, 0, 0x40, 0, 0), p(1, 0, 0, 0, 0)]) t = kb.send(t, v) + 0.100;
  write('pelco-p-zoom.json', 'pelcop', 4800, '8N1', [kb], ['CH1']);
}

// TSL UMD 3.1, 38400 8E1 (address byte 0x80 + n, control byte: tally 1-4 in bits 0-3 and brightness in
// bits 4-5, then 16 ASCII characters). CH1 a router to two displays: display 1 CAM 1 with tally 1,
// display 2 CAM 2 with tally 2 on a second cycle, then display 1 off air.
{
  const line = wire('CH1', 38400, '8E1');
  const pad = (s: string) => [...s.padEnd(16)].map((c) => c.charCodeAt(0));
  const tsl = (n: number, tally: number, text: string) => [0x80 + n, 0x30 | tally, ...pad(text)];
  let t = 0;
  for (const v of [tsl(1, 1, 'CAM 1'), tsl(2, 0, 'CAM 2'), tsl(1, 1, 'CAM 1'), tsl(2, 2, 'CAM 2'), tsl(1, 0, 'CAM 1'), tsl(2, 2, 'CAM 2')]) t = line.send(t, v) + 0.010;
  write('tsl31-tally.json', 'tsl31', 38400, '8E1', [line], ['CH1']);
}

// TSL UMD 5.0 over a serial line, 38400 8N1: DLE STX, then PBC (16 bit LE byte count of the rest), VER 0,
// FLAGS 0 (ASCII), SCREEN, and display messages INDEX, CONTROL (RH lamp bits 0-1, text lamp 2-3, LH 4-5,
// brightness 6-7), LENGTH, TEXT. Every DLE (FE) inside a packet is sent twice: display 254 shows it.
{
  const line = wire('CH1', 38400, '8N1');
  const msg = (index: number, ctrl: number, text: string) => [index & 0xFF, index >> 8, ctrl & 0xFF, ctrl >> 8, text.length, 0, ...[...text].map((c) => c.charCodeAt(0))];
  const packet = (screen: number, msgs: number[][]) => {
    const body = [0, 0, screen & 0xFF, screen >> 8, ...msgs.flat()], n = body.length;
    const stuffed = [n & 0xFF, n >> 8, ...body].flatMap((b) => (b === 0xFE ? [0xFE, 0xFE] : [b]));
    return [0xFE, 0x02, ...stuffed];
  };
  let t = 0;
  for (const v of [
    packet(0, [msg(1, 0x0055, 'CAM 1'), msg(2, 0x00C0, 'CAM 2')]),
    packet(0, [msg(1, 0x0000, 'CAM 1')]),
    packet(0, [msg(254, 0x0011, 'LIVE')]),
  ]) t = line.send(t, v) + 0.010;
  write('tsl5-tally.json', 'tsl5', 38400, '8N1', [line], ['CH1']);
}

// RDM (ANSI E1.20) on the DMX512 line, 250000 8N2, one half-duplex pair on CH1. The UIDs use 0x7FF0,
// one of the manufacturer IDs ESTA keeps for prototypes, so they are nobody's real device: a
// controller 7FF0:00000001 and one fixture 7FF0:12345678. Each request and response opens with a
// 176 µs BREAK and a 12 µs MAB (Table 3-1), except the discovery answer, which has none (clause 7.5).
// The fixture answers 400 µs after a request's end, inside the 176 µs-2.0 ms of Table 3-4. The
// frames (clause 6.2, and Table 7-1 for the discovery answer) come from scripts/rdm-frames.mts.
{
  const line = wire('CH1', 250000, '8N2');
  const uid = uidBytes, rdm = rdmMessage;
  const ctl = uid(0x7FF0, 0x00000001), fix = uid(0x7FF0, 0x12345678), all = uid(0xFFFF, 0xFFFFFFFF);
  const packet = (t0: number, v: number[]) => { line.send(t0, [0], 'break'); return line.send(t0 + 176e-6 + 12e-6, v); };
  // DISC_UNIQUE_BRANCH (CC 0x10, PID 0x0001) over the whole range 0000:00000000-FFFF:FFFFFFFF, to
  // all devices; the fixture answers 250 µs after it. The next packet comes 10 ms on, past the
  // 5.8 ms a controller waits after a DUB (Table 3-2).
  line.send(packet(0, rdm(all, ctl, 0, 0x10, 0x0001, [...uid(0, 0), ...all])) + 250e-6, dubAnswer(fix));
  // DISC_MUTE (PID 0x0002) to the fixture, answered with its control field 0x0000 (clause 7.6).
  packet(packet(0.010, rdm(fix, ctl, 1, 0x10, 0x0002)) + 400e-6, rdm(ctl, fix, 1, 0x11, 0x0002, [0x00, 0x00], 0x00));
  // GET DEVICE_INFO (CC 0x20, PID 0x0060) and its 19-byte answer (clause 10.5.1): RDM 1.0, model
  // 0x0001, category 0x0101 (fixture, fixed), software 1, footprint 16, personality 1 of 1, start
  // address 1, no sub-devices, no sensors.
  const info = [0x01, 0x00, 0x00, 0x01, 0x01, 0x01, 0x00, 0x00, 0x00, 0x01, 0x00, 0x10, 0x01, 0x01, 0x00, 0x01, 0x00, 0x00, 0x00];
  packet(packet(0.020, rdm(fix, ctl, 2, 0x20, 0x0060)) + 400e-6, rdm(ctl, fix, 2, 0x21, 0x0060, info, 0x00));
  // Dimmer data for the fixture's 16 channels.
  packet(0.030, [0x00, ...Array.from({ length: 16 }, (_, i) => i * 16)]);
  write('rdm-device-info.json', 'dmx', 250000, '8N2', [line], ['CH1']);
}

// LANC (Control-L), 9600 8N1 on one wire (CH1), 50 Hz: a frame every 20 ms, start bits 1.3 ms
// apart. The UART reads every byte bit-complemented (LANC data bits are low = 1, src/protocol/lanc.ts).
// The camera stands by (cam standby, real-time counter in guide 3 / guide 4 frames), the controller
// zooms tele at speed 4 for 6 frames, then sends Start/stop for 6 frames and the camera records.
{
  const out: SerialByte[] = [];
  const status = (b4: number, k: number) => (k % 2 ? [b4, 0x40, 0x01, 0x12] : [b4, 0x30, 0x50 + (k % 10), 0x03]);
  const cmds: (number[] | null)[] = [null, null, null, null, ...Array(6).fill([0x28, 0x08]), null, null, null, ...Array(6).fill([0x18, 0x33]), null, null, null, null, null];
  cmds.forEach((cmd, k) => {
    const v = [...(cmd ?? [0, 0]), 0, 0, ...status(k < 17 ? 0xB4 : 0xA4, k)];
    v.forEach((x, i) => out.push({ t: 0.001 + 0.020 * k + 0.0013 * i, value: x ^ 0xFF, line: 'CH1' }));
  });
  write('lanc-zoom-rec.json', 'lanc', 9600, '8N1', [{ out }], ['CH1']);
}

// ASCII line (Extron SIS style), 9600 8N1. CH1 the controller, every command ending in CR; CH2 the
// switcher, answering with CRLF. Two ties (input 1 to output 2, input 3 to output 4), a version
// query, a Q the switcher leaves unanswered, then the first tie again 1.5 s later (past the 1 s
// reply timeout), answered more slowly.
{
  const ctl = wire('CH1', 9600, '8N1'), sw = wire('CH2', 9600, '8N1');
  const line = (s: string, end: string) => [...s, ...end].map((c) => c.charCodeAt(0));
  const ask = (t0: number, cmd: string, reply?: string, after = 0.005) => {
    const end = ctl.send(t0, line(cmd, '\r'));
    if (reply) sw.send(end + after, line(reply, '\r\n'));
  };
  ask(0, '1*2!', 'Out2 In1 All');
  ask(0.200, '3*4!', 'Out4 In3 All');
  ask(0.400, 'V', 'Ver 1.23.0004', 0.012);
  ask(0.600, 'Q');
  ask(2.100, '1*2!', 'Out2 In1 All', 0.020);
  write('ascii-switcher.json', 'ascii', 9600, '8N1', [ctl, sw], ['CH1', 'CH2']);
}

// MIDI, 31250 8N1 on one wire (CH1), the receiver's opto-coupler output. Start, then Timing Clock
// every 20.833 ms (24 per quarter note at 120 BPM) all through. Channel 1: Program Change 6, Volume
// 100, Sustain on (running status), a C major chord (running status), one Note On with a clock
// byte inside it, then C4 and E4 released by Note On velocity 0. An MTC full frame locates to
// 01:00:00:00 at 25 fps; quarter frames follow every 10 ms (a quarter of a 40 ms frame) for three
// full times. Last, an MSC GO for cue 12.5 to all lighting devices.
{
  const byteS = byteTime(31250, '8N1'), clockS = 60 / (120 * 24);
  const out: SerialByte[] = [];
  const at = (t: number, value: number) => out.push({ t, value, line: 'CH1' });
  const clocks = Array.from({ length: 30 }, (_, k) => 0.002 + k * clockS);
  const msgs: [number, number[]][] = [
    [0, [0xFA]],
    [0.005, [0xC0, 0x05]],
    [0.010, [0xB0, 0x07, 0x64, 0x40, 0x7F]],
    [0.030, [0x90, 0x3C, 0x64, 0x40, 0x64, 0x43, 0x64]],
    // Starts half a character before clock 3, so the clock byte goes out between its first two bytes.
    [clocks[3] - byteS / 2, [0x90, 0x48, 0x50]],
    [0.100, [0x90, 0x3C, 0x00, 0x40, 0x00]],
    [0.150, [0xF0, 0x7F, 0x7F, 0x01, 0x01, 0x20 | 1, 0, 0, 0, 0xF7]],
  ];
  // Quarter frames: piece n carries the low or high nibble of frames, seconds, minutes, hours; piece
  // 7 the hours' bit 4 and the rate code (1 = 25 fps) in bits 1-2. Each time takes two frames.
  for (let c = 0; c < 3; c++) {
    const nib = [(2 * c) & 0xF, (2 * c) >> 4, 0, 0, 0, 0, 1, 1 << 1];
    nib.forEach((d, n) => msgs.push([0.200 + (8 * c + n) * 0.010, [0xF1, (n << 4) | d]]));
  }
  msgs.push([0.500, [0xF0, 0x7F, 0x7F, 0x02, 0x01, 0x01, 0x31, 0x32, 0x2E, 0x35, 0xF7]]);
  // One wire: a clock due goes out at its time, or between two bytes of a message ([M] real time).
  let cur = 0, k = 0;
  const clocksUntil = (t: number) => { while (k < clocks.length && clocks[k] <= t) { cur = Math.max(cur, clocks[k++]); at(cur, 0xF8); cur += byteS; } };
  for (const [t0, v] of msgs) {
    clocksUntil(t0);
    cur = Math.max(cur, t0);
    v.forEach((value) => { clocksUntil(cur); at(cur, value); cur += byteS; });
  }
  clocksUntil(Infinity);
  write('midi-show.json', 'midi', 31250, '8N1', [{ out }], ['CH1']);
}

// Fujinon L10, 38400 8N1: the specification's own frames (416B10443504 pp. 4 and 17), the lens
// answering 3 ms after each command. Connect, iris to 8080H, iris position 8020H, the positions to
// send in one reply (the lens has no extender and drops 53H), then two of those replies.
{
  const host = wire('CH1', 38400, '8N1'), lens = wire('CH2', 38400, '8N1');
  const frame = (code: number, data: number[] = []) => { const v = [data.length, code, ...data]; return [...v, -v.reduce((a, b) => a + b, 0) & 0xFF]; };
  const multi = [0x12, 0x34, 0x56, 0x78, 0x9A, 0xBC];
  const talk: [number[], number[]][] = [
    [frame(0x01), frame(0x01)], [frame(0x20, [0x80, 0x80]), frame(0x20)], [frame(0x30), frame(0x30, [0x80, 0x20])],
    [frame(0x70, [0x30, 0x31, 0x32, 0x53]), frame(0x70, [0x30, 0x31, 0x32])], [frame(0x60), frame(0x60, multi)], [frame(0x60), frame(0x60, multi)],
  ];
  talk.forEach(([c, r], k) => lens.send(host.send(0.020 * k, c) + 0.003, r));
  write('fujinon-l10.json', 'b4lens', 38400, '8N1', [host, lens], ['CH1', 'CH2']);
}
