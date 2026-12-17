// Self-check for the sigrok session writer (src/srzip.ts). The CRC is checked against node:zlib, and each
// file is read back by readers that are not ours: Info-ZIP `unzip` and Python's zipfile (which also checks
// local against central headers, as libzip does). No hardware. Run: `npm run check`.
import { assert, passed } from './assert.mts';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 as zlibCrc } from 'node:zlib';
import type { Frame } from '../src/frame.ts';
import { crc32, sigrokSession } from '../src/srzip.ts';


const enc = new TextEncoder();

// --- CRC-32: the standard check value and zlib's over uneven, binary input
assert.equal(crc32(enc.encode('123456789')), 0xcbf43926, 'CRC-32 check value');
const noise = Uint8Array.from({ length: 1001 }, (_, i) => (i * 7919 + (i >> 3)) & 0xff);
assert.equal(crc32(noise), zlibCrc(noise), 'same CRC as zlib');
assert.equal(crc32(new Uint8Array(0)), 0, 'empty input');

// 1/326 797 s apart (a real ZT703S rate), CH1 longer than CH2: the session keeps the shortest
const frame = (ch: 0 | 1, n: number, f: (i: number) => number): Frame =>
  ({ ch, seq: 7, xinc: 1 / 326797, xorig: -0.001, volts: Float32Array.from({ length: n }, (_, i) => f(i)) });
const ch1 = frame(0, 1000, (i) => Math.sin(i / 10) * 3.3), ch2 = frame(1, 998, (i) => (i % 50 < 25 ? 5 : -0.25));

// libzip refuses an entry whose local header disagrees with its central one; Python compares only names.
// Each central record (from the end record's directory offset) against the local header it points at.
function headersAgree(zip: Uint8Array) {
  const v = new DataView(zip.buffer, zip.byteOffset), end = zip.length - 22;
  let p = v.getUint32(end + 16, true);
  for (let e = 0; e < v.getUint16(end + 10, true); e++) {
    const local = v.getUint32(p + 42, true), nameLen = v.getUint16(p + 28, true);
    assert.equal(v.getUint32(local, true), 0x04034b50, 'local header signature');
    assert.deepEqual(zip.subarray(local + 4, local + 30), zip.subarray(p + 6, p + 32), `entry ${e}: local and central fields`);
    p += 46 + nameLen;
  }
}

const dir = mkdtempSync(join(tmpdir(), 'srzip-'));
function readBack(name: string, frames: Frame[]) {
  const file = join(dir, name), zip = sigrokSession(frames);
  writeFileSync(file, zip);
  headersAgree(zip);
  execFileSync('python3', ['-I', '-m', 'zipfile', '-t', file]); // throws on a bad CRC or a name mismatch
  return (entry: string) => execFileSync('unzip', ['-p', file, entry]);
}
const floats = (b: Buffer) => new Float32Array(b.buffer, b.byteOffset, b.length / 4);

try {
  // --- two channels: version, metadata keys in the reader's order, samples cut to the shortest
  const two = readBack('two.sr', [ch1, ch2]);
  assert.equal(two('version').toString(), '2');
  const meta = two('metadata').toString().split('\n');
  assert.deepEqual(meta.slice(3), ['[device 1]', 'samplerate=326797', 'total analog=2', 'analog1=CH1', 'analog2=CH2', '']);
  assert.ok(meta.indexOf('total analog=2') < meta.indexOf('analog1=CH1'), 'analog<k> after total analog');
  assert.ok(!meta.some((l) => /^(capturefile|total probes|unitsize)=/.test(l)), 'no logic keys');
  assert.deepEqual(floats(two('analog-1-1-1')), ch1.volts.subarray(0, 998), 'CH1 samples, cut to 998');
  assert.deepEqual(floats(two('analog-1-2-1')), ch2.volts, 'CH2 samples');

  // --- CH2 alone is the session's first analog channel
  const one = readBack('ch2.sr', [ch2]);
  assert.deepEqual(one('metadata').toString().split('\n').slice(4), ['samplerate=326797', 'total analog=1', 'analog1=CH2', '']);
  assert.deepEqual(floats(one('analog-1-1-1')), ch2.volts, 'CH2 samples as analog 1');

  // --- a record slower than 1 Sa/s still states 1 Hz: the reader refuses 0
  const slow = readBack('slow.sr', [{ ...ch2, xinc: 3 }]);
  assert.ok(slow('metadata').toString().includes('\nsamplerate=1\n'), 'rate floor 1 Hz');
} finally {
  rmSync(dir, { recursive: true, force: true });
}

passed('check-srzip');
