// BMP → PNG without a canvas, for the screenshot tool in the standalone stdio server (src/mcp/stdio.ts):
// Node has no createImageBitmap/OffscreenCanvas. DISP:DATA? sends a 320×240 RGB565 bitfield BMP, top-down
// (OpenOSC src/screenshot/bmp.cpp); a 24-bit one (a stock screenshot file) is read too.
import { crc32 } from '../firmware/image';

type Rgb = { width: number; height: number; rgb: Uint8Array };

const u16 = (b: Uint8Array, at: number) => b[at] | (b[at + 1] << 8);
const i32 = (b: Uint8Array, at: number) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24));

// 5/6-bit channels stretched to 8 bits, so white stays 255 (not 248).
const expand5 = (v: number) => (v << 3) | (v >> 2);
const expand6 = (v: number) => (v << 2) | (v >> 4);

type Layout = { offset: number; width: number; height: number; topDown: boolean; rgb565: boolean; stride: number };

// The header, checked the way the firmware's own reader checks it (src/screenshot/bitmap_layout.cpp).
function bmpLayout(b: Uint8Array): Layout | { error: string } {
  if (b.length < 54 || b[0] !== 0x42 || b[1] !== 0x4d) return { error: 'not a BMP' };
  const offset = i32(b, 10), width = i32(b, 18), h = i32(b, 22), bits = u16(b, 28), compression = i32(b, 30);
  if (width <= 0 || h === 0) return { error: 'BMP has no pixels' };
  const rgb565 = bits === 16 && compression === 3 && i32(b, 54) === 0xf800 && i32(b, 58) === 0x07e0 && i32(b, 62) === 0x001f;
  if (!rgb565 && !(bits === 24 && compression === 0)) return { error: `BMP format ${bits}-bit/${compression} not supported` };
  const stride = Math.floor((width * bits + 31) / 32) * 4, height = Math.abs(h);
  if (offset + stride * height > b.length) return { error: 'BMP is truncated' };
  return { offset, width, height, topDown: h < 0, rgb565, stride };
}

// One pixel as R, G, B; a 24-bit BMP stores B, G, R.
function pixel(b: Uint8Array, at: number, rgb565: boolean): [number, number, number] {
  if (!rgb565) return [b[at + 2], b[at + 1], b[at]];
  const p = u16(b, at);
  return [expand5(p >> 11), expand6((p >> 5) & 0x3f), expand5(p & 0x1f)];
}

export function bmpPixels(b: Uint8Array): Rgb | { error: string } {
  const l = bmpLayout(b);
  if ('error' in l) return l;
  const { width, height } = l, step = l.rgb565 ? 2 : 3, rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) {
    const row = l.offset + (l.topDown ? y : height - 1 - y) * l.stride;
    for (let x = 0; x < width; x++) rgb.set(pixel(b, row + x * step, l.rgb565), (y * width + x) * 3);
  }
  return { width, height, rgb };
}

// The PNG's IDAT input: each row behind filter byte 0 (none).
export function pngScanlines({ width, height, rgb }: Rgb): Uint8Array {
  const out = new Uint8Array(height * (width * 3 + 1));
  for (let y = 0; y < height; y++) out.set(rgb.subarray(y * width * 3, (y + 1) * width * 3), y * (width * 3 + 1) + 1);
  return out;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length), v = new DataView(out.buffer);
  v.setUint32(0, data.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  v.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

// zlibData: pngScanlines(...) compressed in zlib format (RFC 1950), which is what IDAT holds.
export function pngFile(width: number, height: number, zlibData: Uint8Array): Uint8Array {
  const ihdr = new Uint8Array(13), v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr.set([8, 2, 0, 0, 0], 8); // 8-bit, truecolour, deflate, adaptive filtering, no interlace
  const parts = [Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlibData), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
  return out;
}

// CompressionStream('deflate') is zlib format, in Node and browsers alike.
export async function bmpToPngBytes(bmp: Uint8Array): Promise<Uint8Array> {
  const px = bmpPixels(bmp);
  if ('error' in px) throw new Error(px.error);
  const z = new Uint8Array(await new Response(new Blob([pngScanlines(px) as BlobPart]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
  return pngFile(px.width, px.height, z);
}
