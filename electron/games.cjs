// Games mode (issue #89), the parts a sandboxed renderer cannot do: the Retro-Go builds of
// bve/OpenOSC-RetroGo and of the user's fork larszu/OpenOSC-RetroGo, their core and image downloads, and the Retro-Go library on the Recovery USB drive (openosc/games). Every file
// main writes is checked here against electron/games-library.json, the same tables the view shows
// (src/games/library.ts): the renderer names a source, a tag and an asset, or a kind, never a URL or a path.
// ROMs and BIOS only ever come from the user's own files: nothing here downloads or links them.
const { ipcMain, dialog, BrowserWindow } = require('electron');
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { get, volumes, listDir } = require('./firmware.cjs');
const { RETROGO_REPOS, retroGoRepoOf } = require('./firmware-repos.cjs');
const LIB = require('./games-library.json');

const releasesUrl = (source) => `https://api.github.com/repos/${retroGoRepoOf(source)}/releases?per_page=30`;
const MAX_JSON = 4 << 20;
const MAX_SUMS = 64 << 10;
const MAX_IMAGE = 4 << 20; // as electron/firmware.cjs: an .osc is ~1.5 MB
const MAX_BACKUP_FILE = 64 << 20; // a save state is a few hundred KB; anything far larger is not one
const NAME = new RegExp(LIB.namePattern);
const ROM_EXTS = new Set(LIB.cores.flatMap((c) => c.exts));
const BIOS_SIZE = new Map(LIB.bios.flatMap((s) => s.files.map((f) => [f.name, f.size])));
const CORE_IDS = new Set(LIB.cores.map((c) => c.id));
const KINDS = ['cores', 'roms', 'bios', 'saves', 'controls'];

const safeName = (n) => typeof n === 'string' && n.length <= LIB.nameMax && NAME.test(n);
const extOf = (n) => { const i = n.lastIndexOf('.'); return i < 0 ? '' : n.slice(i).toLowerCase(); };

// ---------------------------------------------------------------- the releases
// source → tag → its assets, from the last listing: games:download takes names from these only.
const listed = new Map();

async function listSource(source) {
  const list = JSON.parse((await get(releasesUrl(source), MAX_JSON, 'application/vnd.github+json')).toString('utf8'));
  const out = (Array.isArray(list) ? list : []).filter((r) => !r.draft).map((r) => ({
    source, tag: r.tag_name, name: r.name || r.tag_name, published_at: r.published_at, html_url: r.html_url, prerelease: !!r.prerelease,
    assets: (r.assets || []).map((a) => ({ name: a.name, size: a.size, digest: a.digest ?? null, browser_download_url: a.browser_download_url })),
  }));
  listed.set(source, new Map(out.map((r) => [r.tag, r.assets])));
  return out;
}

// Every release of both sources; a source that fails (or has none yet) leaves its list empty and says why.
async function releases() {
  const sources = Object.keys(RETROGO_REPOS);
  const got = await Promise.allSettled(sources.map(listSource));
  return {
    releases: got.flatMap((g) => (g.status === 'fulfilled' ? g.value : [])),
    errors: Object.fromEntries(got.flatMap((g, i) => (g.status === 'rejected' ? [[sources[i], String(g.reason?.message ?? g.reason)]] : []))),
  };
}

const assetOf = (source, tag, name) => listed.get(source)?.get(tag)?.find((a) => a.name === name) ?? null;

// A core (.rgc), SHA256SUMS or the combined firmware image (the renderer checks it and hands it to the
// firmware dialog); the cap is the size the release lists, never above the hard ceiling of its kind.
async function download(source, tag, name) {
  retroGoRepoOf(source);
  if (!listed.has(source)) await listSource(source);
  const a = assetOf(source, tag, String(name));
  const core = /^[a-z0-9]+\.rgc$/.test(a?.name ?? '') && CORE_IDS.has(a.name.slice(0, -4));
  const image = /^openosc-retro-go-zt70[36]s\.osc$/.test(a?.name ?? '');
  if (!a || !(core || image || a.name === 'SHA256SUMS')) throw new Error(`${name} is not a core or image of ${tag}`);
  const cap = core ? LIB.coreMax : image ? MAX_IMAGE : MAX_SUMS;
  if (a.size > cap) throw new Error(`${a.name} is larger than ${cap} bytes`);
  const bytes = await get(a.browser_download_url, a.size, 'application/octet-stream');
  if (bytes.length !== a.size) throw new Error(`${a.name}: got ${bytes.length} bytes, the release lists ${a.size}`);
  return new Uint8Array(bytes);
}

// ---------------------------------------------------------------- the drive
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
// FAT reports names in whatever case they were made with; Linux mounts compare exactly.
const pick = (dir, name) => listDir(dir).find((p) => path.basename(p).toLowerCase() === name && isDir(p)) ?? null;

function findDrive() {
  for (const volume of volumes()) {
    const openosc = pick(volume, 'openosc');
    if (openosc) return { volume, openosc, games: pick(openosc, 'games') };
  }
  return null;
}

function entries(dir) {
  if (!dir) return [];
  return listDir(dir).flatMap((p) => {
    const name = path.basename(p);
    if (name.startsWith('._')) return []; // AppleDouble, not the user's file
    try { const s = fs.lstatSync(p); return [{ name, size: s.size, dir: s.isDirectory() }]; } catch { return []; }
  });
}

// The mounted drive with an openosc folder and what its games folder holds; null without one.
function drive() {
  const d = findDrive();
  if (!d) return null;
  const listing = Object.fromEntries(KINDS.map((k) => [k, entries(d.games && pick(d.games, k))]));
  return { volume: d.volume, games: !!d.games, listing };
}

// openosc/games/<kind>, made when Retro-Go has not run yet (it makes the same folders itself).
async function kindDir(kind) {
  const d = findDrive();
  if (!d) throw new Error('No Recovery drive with an openosc folder is mounted');
  const games = d.games ?? path.join(d.openosc, 'games');
  const dir = (d.games && pick(d.games, kind)) || path.join(games, kind);
  await fsp.mkdir(dir, { recursive: true });
  return dir;
}

// Written, synced, read back. A Finder copy before may have left ._<name>, which Retro-Go would list.
async function writeChecked(dir, name, bytes) {
  const dest = path.join(dir, name);
  await fsp.writeFile(dest, bytes, { flush: true });
  await fsp.rm(path.join(dir, `._${name}`), { force: true });
  if (Buffer.compare(await fsp.readFile(dest), bytes) !== 0) throw new Error(`read-back of ${name} differs`);
}

async function installCore(source, tag, name, bytes) {
  const id = /^([a-z0-9]+)\.rgc$/.exec(String(name))?.[1];
  if (!id || !CORE_IDS.has(id)) throw new Error(`${name} is not a Retro-Go core`);
  if (!(bytes instanceof Uint8Array) || !bytes.length) throw new Error('no core to copy');
  const a = assetOf(source, tag, name);
  if (!a) throw new Error(`${name} is not a core of ${tag}`);
  if (bytes.length > Math.min(a?.size ?? LIB.coreMax, LIB.coreMax)) throw new Error(`${name} is larger than the release lists`);
  // The renderer compared SHA256SUMS and the digest; GitHub's digest is checked here once more.
  const want = a?.digest?.match(/^sha256:([0-9a-f]{64})$/i)?.[1].toLowerCase();
  if (want && crypto.createHash('sha256').update(bytes).digest('hex') !== want) throw new Error(`${name} does not match the release checksum`);
  await writeChecked(await kindDir('cores'), name, bytes);
  return { name, size: bytes.length };
}

// Why a picked file may not go to games/<kind>; null when it may.
function refusal(kind, name, size) {
  if (!safeName(name)) return 'unsafe file name';
  if (size <= 0) return 'empty file';
  if (kind === 'roms') return !ROM_EXTS.has(extOf(name)) ? `no core reads ${extOf(name) || 'it'}` : size > LIB.romMax ? 'too large for a ROM' : null;
  const want = BIOS_SIZE.get(name.toLowerCase());
  return want === undefined ? 'not a BIOS file any core uses' : size !== want ? `must be ${want} bytes` : null;
}

async function addFiles(event, kind) {
  if (kind !== 'roms' && kind !== 'bios') throw new Error(`cannot add files to ${kind}`);
  const win = BrowserWindow.fromWebContents(event.sender);
  const r = await dialog.showOpenDialog(win, { title: kind === 'roms' ? 'Add your ROM files' : 'Add your BIOS files', properties: ['openFile', 'multiSelections'] });
  if (r.canceled || !r.filePaths.length) return { copied: [], refused: [] };
  const dir = await kindDir(kind), copied = [], refused = [];
  for (const file of r.filePaths) {
    const name = path.basename(file), s = await fsp.lstat(file);
    const why = !s.isFile() ? 'not a plain file' : refusal(kind, name, s.size);
    if (why) { refused.push({ name, why }); continue; }
    try { await writeChecked(dir, name, await fsp.readFile(file)); copied.push(name); } catch (e) { refused.push({ name, why: e.message }); }
  }
  return { copied, refused };
}

// ---------------------------------------------------------------- saves and controls
// Plain files and folders only: no links, no hidden or AppleDouble files, no oversized ones.
async function copyTree(from, to, stats) {
  await fsp.mkdir(to, { recursive: true });
  for (const p of listDir(from)) {
    const name = path.basename(p), s = await fsp.lstat(p);
    if (name.startsWith('.') || s.isSymbolicLink()) continue;
    if (s.isDirectory()) { await copyTree(p, path.join(to, name), stats); continue; }
    if (!s.isFile() || s.size > MAX_BACKUP_FILE) continue;
    await writeChecked(to, name, await fsp.readFile(p));
    stats.files++; stats.bytes += s.size;
  }
}

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

async function pickFolder(event, title) {
  const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), { title, properties: ['openDirectory', 'createDirectory'] });
  return r.canceled ? null : r.filePaths[0] ?? null;
}

// saves + controls into <picked>/openosc-games-<date>; the drive is only read.
async function backup(event) {
  const d = findDrive();
  if (!d?.games) throw new Error('No Retro-Go library (openosc/games) on a mounted drive');
  const where = await pickFolder(event, 'Folder for the backup');
  if (!where) return null;
  const dir = path.join(where, `openosc-games-${stamp()}`), stats = { files: 0, bytes: 0 };
  for (const kind of ['saves', 'controls']) {
    const src = pick(d.games, kind);
    if (src) await copyTree(src, path.join(dir, kind), stats);
  }
  return { dir, ...stats };
}

// A backup folder (one that holds saves and/or controls) back onto the drive; the renderer asked first.
async function restore(event) {
  const from = await pickFolder(event, 'Backup folder to restore (openosc-games-…)');
  if (!from) return null;
  const parts = ['saves', 'controls'].map((k) => [k, pick(from, k)]).filter(([, p]) => p);
  if (!parts.length) throw new Error('That folder holds no saves or controls folder');
  const stats = { files: 0, bytes: 0 };
  for (const [kind, src] of parts) await copyTree(src, await kindDir(kind), stats);
  return { dir: from, ...stats };
}

function registerGames() {
  ipcMain.handle('games:releases', () => releases());
  ipcMain.handle('games:download', (_e, source, tag, name) => download(source, tag, name));
  ipcMain.handle('games:drive', () => drive());
  ipcMain.handle('games:addFiles', (e, kind) => addFiles(e, kind));
  ipcMain.handle('games:installCore', (_e, source, tag, name, bytes) => installCore(source, tag, name, bytes));
  ipcMain.handle('games:backup', (e) => backup(e));
  ipcMain.handle('games:restore', (e) => restore(e));
}

module.exports = { registerGames };
