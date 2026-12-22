// Games mode (issue #89), the pure part: which Retro-Go core reads which file, the BIOS files the cores
// need, the names the app may write onto the Recovery drive, and the release checksums of the cores.
// The tables live in electron/games-library.json so that main (electron/games.cjs) checks every file it
// copies against the same rules the view shows. Source: bve/OpenOSC-RetroGo README, retrogo-v0.3.0.
import LIB from '../../electron/games-library.json' with { type: 'json' };
import { versionAtLeast, type Model } from '../caps';
import type { Asset } from '../firmware/image';

type Core = { id: string; systems: string; exts: string[] };
type BiosFile = { name: string; size: number };
type BiosSet = { system: string; core: string; note?: string; files: BiosFile[] };
export type Entry = { name: string; size: number; dir?: boolean };

export const CORES: readonly Core[] = LIB.cores;
export const BIOS: readonly BiosSet[] = LIB.bios;
export const ROM_MAX = LIB.romMax; // larger than any cartridge or disk these cores load
export const CORE_MAX = LIB.coreMax; // the hard ceiling for one .rgc (they are 25-200 KB)

const NAME = new RegExp(LIB.namePattern);
const ext = (name: string) => { const i = name.lastIndexOf('.'); return i < 0 ? '' : name.slice(i).toLowerCase(); };

// The ids of the cores that open `fileName`, by its extension; two for .gb/.gbc, .nes and .dsk.
export const coresFor = (fileName: string) => CORES.filter((c) => c.exts.includes(ext(fileName))).map((c) => c.id);

// A plain file name for the FAT volume: none of the characters FAT forbids (path separators among
// them), no '..', no leading dot (that also refuses macOS AppleDouble '._' files; Retro-Go skips dot
// names) or space, no trailing dot or space (Windows drops them), within FAT's 255-character long name.
// Other Unicode stays: the firmware's FatFs keeps UTF-8 long names (OpenOSC include/ffconf.h).
export const safeGameName = (name: string) => name.length <= LIB.nameMax && NAME.test(name);

// Why a ROM file cannot go into games/roms; empty when it can.
export function romProblems(name: string, size: number): string[] {
  const out: string[] = [];
  if (!safeGameName(name)) out.push('Unsafe file name (path, leading dot or a character FAT forbids)');
  if (!coresFor(name).length) out.push(`No core reads ${ext(name) || 'files without an extension'}`);
  if (size <= 0) out.push('Empty file');
  else if (size > ROM_MAX) out.push(`Larger than ${ROM_MAX >> 20} MiB`);
  return out;
}

// Each BIOS name has one size; Videopac and Videopac+ share two of them. FAT ignores case, so does this.
const BIOS_SIZE = new Map(BIOS.flatMap((s) => s.files.map((f) => [f.name, f.size] as const)));

// A BIOS file is only taken under its exact name and size: a wrong dump fails silently in the core.
export function biosCheck(name: string, size: number): { ok: true; systems: string[] } | { ok: false; why: string } {
  const want = BIOS_SIZE.get(name.toLowerCase());
  if (want === undefined) return { ok: false, why: `${name} is not a BIOS file any core uses` };
  if (size !== want) return { ok: false, why: `${name} must be ${want} bytes, this one has ${size}` };
  return { ok: true, systems: BIOS.filter((s) => s.files.some((f) => f.name === name.toLowerCase())).map((s) => s.system) };
}

// The combined OpenOSC + Retro-Go image of the release for a model; it goes through the firmware dialog.
export const retroGoImageName = (model: Model) => `openosc-retro-go-${model.toLowerCase()}.osc`;

// What the library lists of games/roms: Retro-Go reads plain files only (no folders) and skips dot names
// (src/main.cpp romEntry), so neither counts as a ROM nor as one no core opens.
export const romFiles = (list: Entry[]) => list.filter((e) => !e.dir && !e.name.startsWith('.'));

const WRITABLE: readonly string[] = ['cores', 'roms', 'bios'];

// Where the app writes on the drive. Saves and controls are Retro-Go's own: only a restore of the
// user's backup goes there, never a single file from the app.
export function destPath(kind: string, name: string): string | null {
  return WRITABLE.includes(kind) && safeGameName(name) ? `openosc/games/${kind}/${name}` : null;
}

// SHA256SUMS, the release's checksum asset in `sha256sum` format: '<64 hex>  <file>' ('*' = binary mode).
const SUM_LINE = /^([0-9a-f]{64}) [ *](.+)$/i;
export const parseShaSums = (text: string): Map<string, string> => new Map(text.split(/\r?\n/)
  .map((l) => SUM_LINE.exec(l.trim())).filter((m) => m !== null).map((m) => [m[2].trim(), m[1].toLowerCase()]));

// The SHA-256 a downloaded core must have. SHA256SUMS and GitHub's own `digest` must agree when both
// exist, as for the firmware (expectedSha in src/firmware/image.ts): one edited after the upload is suspect.
export function expectedCoreSha(sums: Map<string, string>, asset: Asset): { sha: string } | { error: string } {
  const listed = sums.get(asset.name), page = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest ?? '')?.[1].toLowerCase();
  if (!listed && !page) return { error: `No SHA-256 for ${asset.name} in the release` };
  if (listed && page && listed !== page) return { error: `Checksums disagree: SHA256SUMS ${listed.slice(0, 12)}…, GitHub ${page.slice(0, 12)}…` };
  return { sha: (listed ?? page)! };
}

type Listing = { cores: Entry[]; roms: Entry[]; bios: Entry[] };
type FileState = 'ok' | 'missing' | 'wrong size';
type BiosStatus = { set: BiosSet; needed: boolean; files: (BiosFile & { state: FileState })[]; complete: boolean };
export type LibraryStatus = {
  systems: { core: Core; installed: Entry | null; roms: number }[];
  bios: BiosStatus[];
  missingBios: string[]; // '<file> (<system>)' for the BIOS sets of installed cores
  orphanRoms: string[]; // ROMs that no installed core opens
};

const byName = (list: Entry[]) => new Map(list.map((e) => [e.name.toLowerCase(), e]));

function biosStatus(set: BiosSet, bios: Map<string, Entry>, needed: boolean): BiosStatus {
  const files = set.files.map((f) => {
    const have = bios.get(f.name);
    return { ...f, state: (!have ? 'missing' : have.size === f.size ? 'ok' : 'wrong size') as FileState };
  });
  return { set, needed, files, complete: files.every((f) => f.state === 'ok') };
}

// What the drive's games folder can play: each core with its ROM count, and the BIOS each installed
// core still lacks. A BIOS set counts only when its core is installed.
export function libraryStatus(listing: Listing): LibraryStatus {
  const cores = byName(listing.cores.filter((e) => !e.dir)), bios = byName(listing.bios.filter((e) => !e.dir)), roms = romFiles(listing.roms);
  const systems = CORES.map((core) => ({
    core, installed: cores.get(`${core.id}.rgc`) ?? null,
    roms: roms.filter((r) => coresFor(r.name).includes(core.id)).length,
  }));
  const have = new Set(systems.filter((s) => s.installed).map((s) => s.core.id));
  const sets = BIOS.map((s) => biosStatus(s, bios, have.has(s.core)));
  const missingBios = sets.filter((s) => s.needed).flatMap((s) => s.files.filter((f) => f.state !== 'ok').map((f) => `${f.name} (${s.set.system})`));
  const orphanRoms = roms.filter((r) => !coresFor(r.name).some((id) => have.has(id))).map((r) => r.name);
  return { systems, bios: sets, missingBios, orphanRoms };
}

// ---------------------------------------------------------------- Retro-Go builds (both sources)
// A build is OpenOSC with Retro-Go linked in, one per OpenOSC version: bve/OpenOSC-RetroGo tags
// openosc-v<OpenOSC>-retrogo-v<Retro-Go>, the user's fork larszu/OpenOSC-RetroGo lz-openosc-v…; a plain
// tag in the fork is a mirror of bve's and stays out of its list.
export type RetroGoSource = 'official' | 'lz';
export const SOURCE_LABEL: Record<RetroGoSource, string> = { official: 'bve/OpenOSC-RetroGo', lz: 'your fork (larszu/OpenOSC-RetroGo)' };
const BUILD_TAG = /^(lz-)?openosc-v(\d+\.\d+\.\d+)-retrogo-v(\d+\.\d+\.\d+)$/;

export function parseRetroGoTag(tag: string): { openosc: string; retrogo: string; fork: boolean } | null {
  const m = BUILD_TAG.exec(tag);
  return m ? { openosc: m[2], retrogo: m[3], fork: !!m[1] } : null;
}

type Tagged = { source: RetroGoSource; tag: string };
export type Build<R extends Tagged> = R & { openosc: string; retrogo: string };
const newer = (a: string, b: string) => a !== b && versionAtLeast(a, b);

// Every build of both lists, newest OpenOSC first; on the same version bve's before the fork's.
export function retroGoBuilds<R extends Tagged>(releases: R[]): Build<R>[] {
  return releases.flatMap((r) => {
    const t = parseRetroGoTag(r.tag);
    return t && t.fork === (r.source === 'lz') ? [{ ...r, openosc: t.openosc, retrogo: t.retrogo }] : [];
  }).sort((a, b) => (a.openosc === b.openosc ? (a.source === b.source ? 0 : a.source === 'official' ? -1 : 1) : newer(a.openosc, b.openosc) ? -1 : 1));
}

// The build to offer for a device running `fw`: the one carrying that OpenOSC version (bve's first), else
// the newest. match: it carries the device's version, so installing it keeps the firmware level.
export function pickBuild<R extends Tagged>(builds: Build<R>[], fw: string | undefined): { build: Build<R>; match: boolean } | null {
  const same = fw ? builds.find((b) => b.openosc === fw) : undefined;
  if (same) return { build: same, match: true };
  return builds[0] ? { build: builds[0], match: false } : null;
}

// What this app put on a device, by serial: SCPI reports only the OpenOSC version, the same with or
// without Retro-Go, so the record is the only sign which build went on.
export type RetroGoInstall = { source: RetroGoSource; tag: string; openosc: string };
type Idn = { serial: string; fw: string };
// match: the device still runs the version of the build this app installed; replaced: it runs another
// one (a regular firmware went on since); unknown: no record for this device.
export function retroGoState(record: RetroGoInstall | null, idn: Idn | null): 'match' | 'replaced' | 'unknown' {
  if (!record || !idn?.fw) return 'unknown';
  return record.openosc === idn.fw ? 'match' : 'replaced';
}

const INSTALL_KEY = 'lz-openosc-desk.retrogo-installs';
const isInstall = (r: unknown): r is RetroGoInstall => {
  const o = r as Partial<RetroGoInstall> | null;
  return !!o && (o.source === 'official' || o.source === 'lz') && typeof o.tag === 'string' && typeof o.openosc === 'string';
};
function loadAll(): Record<string, unknown> {
  try { return JSON.parse(localStorage.getItem(INSTALL_KEY) ?? '{}') ?? {}; } catch { return {}; }
}
export function loadRetroGo(serial: string): RetroGoInstall | null {
  const r = loadAll()[serial];
  return isInstall(r) ? r : null;
}
// null forgets it: another image went on the device.
export function saveRetroGo(serial: string, record: RetroGoInstall | null) {
  const all = loadAll();
  if (record) all[serial] = record; else delete all[serial];
  try { localStorage.setItem(INSTALL_KEY, JSON.stringify(all)); } catch { /* not remembered */ }
}
