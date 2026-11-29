// Firmware update, the pure part: the OpenOSC .OSC image header, release checksums, the asset to pick
// and the MMEM:UPL block protocol (bve/OpenOSC PR #148, docs/SCPI_DESKTOP.md). No I/O here: the device
// flows live in src/io/firmware.ts, the drive and network steps in electron/firmware.cjs.

import type { Model } from '../device';

// image_board_id in the firmware's config/boards/*.json: "70" "3S" / "6S" as little-endian ASCII.
export const BOARD_IDS: Record<Model, number> = { ZT703S: 0x37303353, ZT706S: 0x37303653 };

const enc = new TextEncoder();

// zlib's CRC-32 (reflected 0xEDB88320), the one package_image.py and MMEM:UPL:END? use.
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export type Image = { version: string; board: Model | null; payloadLen: number; ok: boolean; problems: string[] };

const MAGIC = 'OPENOSC1';
const HEADER_MIN = 68; // '<8s6I32s' (64 bytes) and the header CRC at 64

// scripts/package_image.py: struct '<8s6I32s' = magic, format, header_bytes, board_id, load_address,
// payload_len, payload_crc32, version (NUL-padded); then the CRC-32 of the whole header_bytes with
// its own field (offset 64) still zero. Recovery checks the same before it flashes.
export function parseImage(bytes: Uint8Array): Image {
  const problems: string[] = [];
  const bad = (p: string): Image => ({ version: '', board: null, payloadLen: 0, ok: false, problems: [...problems, p] });
  if (bytes.length < HEADER_MIN) return bad('File too short for an OpenOSC image header');
  if (String.fromCharCode(...bytes.subarray(0, 8)) !== MAGIC) return bad('Not an OpenOSC image (no OPENOSC1 header)');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (at: number) => view.getUint32(at, true);
  const [format, headerBytes, boardId, , payloadLen, payloadCrc] = [8, 12, 16, 20, 24, 28].map(u32);
  const v = bytes.subarray(32, 64), nul = v.indexOf(0);
  const version = String.fromCharCode(...v.subarray(0, nul < 0 ? 32 : nul));
  const board = (Object.keys(BOARD_IDS) as Model[]).find((m) => BOARD_IDS[m] === boardId) ?? null;
  if (format !== 1) problems.push(`Unknown image format ${format}`);
  if (!board) problems.push(`Unknown board id 0x${boardId.toString(16)}`);
  if (headerBytes < HEADER_MIN || headerBytes > bytes.length) return bad(`Header size ${headerBytes} does not fit the file`);
  const header = bytes.slice(0, headerBytes);
  header.fill(0, 64, 68);
  if (crc32(header) !== u32(64)) problems.push('Header checksum is wrong');
  if (payloadLen !== bytes.length - headerBytes) problems.push(`Truncated or padded: header says ${payloadLen} payload bytes, file has ${bytes.length - headerBytes}`);
  else if (crc32(bytes.subarray(headerBytes)) !== payloadCrc) problems.push('Payload checksum is wrong');
  return { version, board, payloadLen, ok: problems.length === 0, problems };
}

// ---------------------------------------------------------------- releases
export type Asset = { name: string; size: number; digest?: string | null; browser_download_url: string };
// url: the release page on github.com (absent in fixtures and from older main processes).
export type Release = { tag: string; name: string; prerelease: boolean; published_at: string; body: string; assets: Asset[]; url?: string };

// The release notes' "## SHA-256" section: a ``` block of `sha256sum` lines, '<64 hex>  <file>'.
export function parseShaBlock(body: string): Map<string, string> {
  const out = new Map<string, string>();
  const at = body.search(/^##\s*SHA-?256\s*$/im);
  if (at < 0) return out;
  const fence = body.slice(at).match(/```[^\n]*\n([\s\S]*?)```/);
  for (const line of fence?.[1].split('\n') ?? []) {
    const m = line.trim().match(/^([0-9a-f]{64})\s+\*?(\S.*)$/i);
    if (m) out.set(m[2].trim(), m[1].toLowerCase());
  }
  return out;
}

// The release page's own checksum (GitHub fills `digest` since mid 2025): 'sha256:<hex>'.
const digestSha = (d: string | null | undefined) => d?.match(/^sha256:([0-9a-f]{64})$/i)?.[1].toLowerCase() ?? null;

// The SHA-256 a downloaded asset must have. Both sources must agree when both exist: a release body
// edited after the upload (or the reverse) is not a file to flash.
export function expectedSha(release: Release, asset: Asset): { sha: string } | { error: string } {
  const notes = parseShaBlock(release.body).get(asset.name) ?? null, page = digestSha(asset.digest);
  if (notes && page && notes !== page) return { error: `Checksums disagree: release notes ${notes.slice(0, 12)}…, GitHub ${page.slice(0, 12)}…` };
  const sha = notes ?? page;
  return sha ? { sha } : { error: `No SHA-256 for ${asset.name} in the release` };
}

// A release file by kind: OpenOSC-Firmware-ZT703S.OSC (up to 0.22.4) or …-ZT703S-v0.22.5.OSC.
export function namedAsset(release: Pick<Release, 'assets'>, kind: 'Firmware' | 'Recovery', model: Model, ext: 'OSC' | 'ZTK'): Asset | null {
  const re = new RegExp(`^OpenOSC-${kind}-${model}(-v[0-9A-Za-z.+-]+)?\\.${ext}$`);
  return release.assets.find((a) => re.test(a.name)) ?? null;
}

// The application image only. Never a Recovery .ZTK: that one goes the documented stock-updater path, by hand.
export const pickAsset = (release: Pick<Release, 'assets'>, model: Model) => namedAsset(release, 'Firmware', model, 'OSC');

// The stable release to offer first; pre-releases are never preselected.
export const defaultRelease = (releases: Release[]) => releases.find((r) => !r.prerelease) ?? null;

// ---------------------------------------------------------------- the name on the device
const NAME_MAX = 47; // Backend::UploadNameBytes (48) with the terminator

// The file name in /openosc/UPDATE. The release name is kept (as scripts/scpi_flash.py does); FatFs has
// long names. Anything outside a plain set, a quote or a slash would break the SCPI string and is
// replaced; the extension becomes .OSC, the only one Recovery lists for these images.
export function deviceName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? '';
  const stem = (base.replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9._-]/g, '_') || 'OPENOSC').slice(0, NAME_MAX - 4);
  return `${stem}.OSC`;
}

// ---------------------------------------------------------------- MMEM:UPL (path A)
export const UPL_CHUNK = 512; // the most one MMEM:UPL:DATA block takes (-223 above)

export function uploadPlan(len: number, chunk = UPL_CHUNK): number[] {
  return Array.from({ length: Math.ceil(len / chunk) }, (_, i) => i * chunk);
}

// 'MMEM:UPL:DATA "NAME",<offset>,#<d><len>' + the bytes + '\n', sent verbatim (Link batch binary line).
export function uploadLine(name: string, offset: number, chunk: Uint8Array): Uint8Array {
  const len = String(chunk.length);
  const head = enc.encode(`MMEM:UPL:DATA "${name}",${offset},#${len.length}${len}`);
  const out = new Uint8Array(head.length + chunk.length + 1);
  out.set(head);
  out.set(chunk, head.length);
  out[out.length - 1] = 0x0a;
  return out;
}

// The END? reply: '<bytes>,<crc32 decimal>'; NAN or anything else is no reply.
export function parseUplEnd(text: string): { bytes: number; crc: number } | null {
  const m = text.trim().match(/^(\d+),(\d+)$/);
  return m && +m[2] <= 0xffffffff ? { bytes: +m[1], crc: +m[2] } : null;
}

// The code of a SYST:ERR? reply ('-222,"Data out of range"'), NaN when it is none.
export const errCode = (text: string) => parseInt(text, 10);

export type UplAction = 'ok' | 'retry' | 'retryEnd' | 'restart' | 'abort';
// What each error of MMEM:UPL means and what the upload does about it (docs/SCPI_DESKTOP.md, PR #148).
export function uplError(code: number): { action: UplAction; text: string } {
  switch (code) {
    case 0: return { action: 'ok', text: 'No error' };
    case -113: return { action: 'abort', text: 'This firmware has no keyless update (MMEM:UPL)' };
    case -221: return { action: 'retryEnd', text: 'Another upload or a wireless download is busy' };
    case -222: return { action: 'restart', text: 'Offset mismatch: the upload restarts from the beginning' };
    case -200: return { action: 'retry', text: 'Both transfer buffers are busy' };
    case -223: return { action: 'abort', text: 'Block too long' };
    case -224: return { action: 'abort', text: 'File name refused' };
    case -161: return { action: 'abort', text: 'Malformed or interrupted block' };
    case -230: return { action: 'abort', text: 'The device rejected the image (extension, header, board, size or CRC)' };
    default: return { action: 'abort', text: `Device error ${Number.isNaN(code) ? '(no reply)' : code}` };
  }
}

// Path A when the probe MMEM:UPL:END? answers anything but -113 "Undefined header". Not version-gated:
// the command is in an unreleased firmware (PR #148), so the device itself is asked.
export const updatePath = (probeErr: string): 'A' | 'B' => (errCode(probeErr) === -113 ? 'B' : 'A');

// ---------------------------------------------------------------- safety
export type Assess = {
  image: Image;
  model: Model;
  // fwAtLeast(image.version, current fw), passed in: device.ts is the one place that compares versions
  newerOrSame: boolean;
  sha: { want: string | null; got: string } | null; // null: a local file (no release checksum)
  trusted: boolean; // a local file: the user ticked 'I trust this file'
};

// Blockers stop the update; warnings are shown and the update may go on.
export function assess(a: Assess): { blockers: string[]; warnings: string[] } {
  const blockers = [...a.image.problems], warnings: string[] = [];
  if (a.image.board && a.image.board !== a.model) blockers.push(`This image is for the ${a.image.board}, the connected device is a ${a.model}`);
  if (a.sha) {
    if (!a.sha.want) blockers.push('No published SHA-256 for this file');
    else if (a.sha.want !== a.sha.got) blockers.push('SHA-256 of the download does not match the release');
  } else if (!a.trusted) blockers.push('A local file has no published checksum: confirm that you trust it');
  if (!a.newerOrSame) warnings.push(`Downgrade to ${a.image.version || 'an older version'}`);
  return { blockers, warnings };
}

// Whether the device runs the image: *IDN? reports the application's own version, while a package
// may add SemVer build metadata to its header (the Retro-Go build: '0.21.19+RG0.3.0' runs as 0.21.19).
export const runsImage = (fw: string, imageVersion: string) => !!fw && (fw === imageVersion || fw === imageVersion.replace(/\+.*$/, ''));

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>));
  return Array.from(d, (b) => b.toString(16).padStart(2, '0')).join('');
}
