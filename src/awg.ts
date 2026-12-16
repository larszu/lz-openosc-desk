// Arbitrary waveform generator (#6, firmware docs/AWG.md): a table of 12-bit codes the generator
// plays at a sample rate. Pure: table shapes, CSV import, the SOUR:ARB:DATA block and the limits.
import type { Model } from './device';

const AWG_PREFIX = 'SOUR:ARB:DATA #';
const CODE_MAX = 4095;
// Points per table and the highest sample rate (ZT703S: 6.25 MS/s at 200 MHz; the ZT706S rates are nominal).
export const AWG_LIMITS: Record<Model, { min: number; max: number; maxRate: number }> = {
  ZT703S: { min: 2, max: 1024, maxRate: 6_250_000 },
  ZT706S: { min: 20, max: 255, maxRate: 200_000_000 },
};

export type AwgShape = 'sine' | 'square' | 'triangle' | 'ramp' | 'pulse';
export const AWG_SHAPES: { id: AwgShape; label: string }[] = [
  { id: 'sine', label: 'Sine' }, { id: 'square', label: 'Square' }, { id: 'triangle', label: 'Triangle' },
  { id: 'ramp', label: 'Ramp' }, { id: 'pulse', label: 'Pulse (10 %)' },
];

const clamp = (v: number) => Math.min(CODE_MAX, Math.max(0, Math.round(v)));
// One period over n points, full scale 0..4095.
export function shapeCodes(shape: AwgShape, n: number): number[] {
  return Array.from({ length: n }, (_, i) => {
    const p = i / n;
    switch (shape) {
      case 'sine': return clamp((0.5 + 0.5 * Math.sin(2 * Math.PI * p)) * CODE_MAX);
      case 'square': return p < 0.5 ? CODE_MAX : 0;
      case 'triangle': return clamp((p < 0.5 ? 2 * p : 2 - 2 * p) * CODE_MAX);
      case 'ramp': return clamp(p * CODE_MAX);
      case 'pulse': return p < 0.1 ? CODE_MAX : 0;
    }
  });
}

// What is wrong with a table for this model, in words; empty means loadable.
export function checkCodes(codes: number[], model: Model): string[] {
  const { min, max } = AWG_LIMITS[model], e: string[] = [];
  if (codes.length < min || codes.length > max) e.push(`${model} takes ${min} to ${max} points, this table has ${codes.length}`);
  const bad = codes.findIndex((c) => !Number.isInteger(c) || c < 0 || c > CODE_MAX);
  if (bad >= 0) e.push(`point ${bad + 1} (${codes[bad]}) is not a whole code from 0 to ${CODE_MAX}`);
  return e;
}

// CSV as the instrument reads it: one code per line, an optional heading, blank and # lines allowed.
export function parseCsv(text: string): { codes: number[]; error?: string } {
  const codes: number[] = [];
  let first = true;
  for (const [i, raw] of text.replace(/^\uFEFF/, '').split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (/^-?\d+$/.test(line)) codes.push(Number(line));
    else if (first && /^[A-Za-z_][\w ]*$/.test(line)) { /* column heading */ }
    else return { codes: [], error: `line ${i + 1}: "${line.slice(0, 20)}" is not a whole code` };
    first = false;
  }
  return { codes };
}

// IEEE 488.2 definite-length block of little-endian signed 16-bit codes, newline-terminated.
export function awgBlock(codes: number[]): Uint8Array {
  const len = codes.length * 2, digits = String(len);
  const head = new TextEncoder().encode(`${AWG_PREFIX}${digits.length}${digits}`);
  const out = new Uint8Array(head.length + len + 1);
  out.set(head);
  codes.forEach((c, i) => { out[head.length + 2 * i] = c & 0xFF; out[head.length + 2 * i + 1] = (c >> 8) & 0xFF; });
  out[out.length - 1] = 0x0A;
  return out;
}
// A binary line the link lets through its firmware guard: exactly this command and nothing else.
export const isAwgBlock = (l: Uint8Array) => AWG_PREFIX.split('').every((ch, i) => l[i] === ch.charCodeAt(0));

export const repeatHz = (rate: number, points: number) => rate / points;
export const rateFor = (hz: number, points: number, model: Model) => Math.min(AWG_LIMITS[model].maxRate, Math.max(1, Math.round(hz * points)));

// Load without playing: output off first (a table can't be replaced under a playing DAC waveform), then
// the table, the shape and the rate. Turning the output on is a separate, explicit user action.
export const loadPlan = (codes: number[], rate: number): (string | Uint8Array)[] => ['OUTP OFF', awgBlock(codes), 'SOUR:FUNC ARB', `SOUR:ARB:SRAT ${Math.round(rate)}`];
