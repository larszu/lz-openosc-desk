// Writes the example captures in examples/ from the protocol documents' own byte sequences, so they
// can be opened in the Protocol panel (Open capture…) with no device. Reproducible: fixed times, no
// clock. Run: npm run examples
import { writeFileSync } from 'node:fs';
import type { SerialByte } from '../../src/decode/bytes';
import { toCapture, type CaptureMeta } from '../../src/protocol/capture';
import { byteTime, type LineFrame } from '../../src/protocol/frame';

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
