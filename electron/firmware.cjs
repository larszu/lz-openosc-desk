// Firmware update, the parts a sandboxed renderer cannot do (issue #88): the GitHub release list and
// download, opening a local .OSC, and path B's drive steps (what scripts/firmware/stage-update.sh does
// by hand): wait for the Recovery USB drive, copy the image to openosc/UPDATE, read it back, eject.
// The renderer verifies every byte (SHA-256, header, board) before it asks for any of this.
// Pure Node and CommonJS, like main.cjs.
const { ipcMain, dialog, BrowserWindow } = require('electron');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { allowedUrl, repoOf } = require('./firmware-repos.cjs');

// One API page per channel: the LZ repo also mirrors bve's plain v-tags, which the renderer drops.
const releasesUrl = (channel) => `https://api.github.com/repos/${repoOf(channel)}/releases?per_page=30`;
const MAX_IMAGE = 4 << 20; // an .OSC is ~1.1-1.6 MB; the file a redirect ends at may never be larger
const MAX_JSON = 4 << 20;
const DRIVE_WAIT_MS = 60000;
const UA = 'lz-openosc-desk'; // GitHub's API refuses requests without a User-Agent; a generic one

// Nothing is fetched outside the allowlist (electron/firmware-repos.cjs): the firmware repos and the
// Retro-Go build repos (bve/OpenOSC-RetroGo, larszu/OpenOSC-RetroGo) and the app's own on GitHub, and GitHub's object
// stores a release asset redirects to. Every redirect hop is checked again.

// The 200 response, unread. electron/updates.cjs streams an app package from it to a file.
function open(url, max, accept, hops = 5) {
  return new Promise((resolve, reject) => {
    if (!allowedUrl(url)) return reject(new Error(`refusing to fetch from ${url}`));
    const req = https.get(url, { headers: { 'User-Agent': UA, Accept: accept }, timeout: 30000 }, (res) => {
      const { statusCode = 0, headers } = res;
      if (statusCode >= 300 && statusCode < 400 && headers.location) {
        res.resume();
        if (!hops) return reject(new Error('too many redirects'));
        return resolve(open(new URL(headers.location, url).toString(), max, accept, hops - 1));
      }
      if (statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${statusCode} from ${new URL(url).hostname}`)); }
      if (+(headers['content-length'] ?? 0) > max) { res.destroy(); return reject(new Error('file too large')); }
      resolve(res);
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

async function get(url, max, accept) {
  const parts = [];
  let n = 0;
  for await (const c of await open(url, max, accept)) {
    n += c.length;
    if (n > max) throw new Error('file too large'); // leaving the loop destroys the response
    parts.push(c);
  }
  return Buffer.concat(parts);
}

async function releases(channel) {
  const list = JSON.parse((await get(releasesUrl(channel), MAX_JSON, 'application/vnd.github+json')).toString('utf8'));
  return list.filter((r) => !r.draft).map((r) => ({
    tag: r.tag_name, name: r.name || r.tag_name, prerelease: !!r.prerelease, published_at: r.published_at, body: r.body || '',
    url: allowedUrl(r.html_url) ? r.html_url : undefined, // the release page, linked for the Recovery .ZTK
    assets: (r.assets || []).map((a) => ({ name: a.name, size: a.size, digest: a.digest ?? null, browser_download_url: a.browser_download_url })),
  }));
}

async function openLocal(event) {
  const win = BrowserWindow.fromWebContents(event.sender);
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'OpenOSC firmware', extensions: ['osc', 'OSC'] }] });
  if (r.canceled || !r.filePaths[0]) return null;
  const file = r.filePaths[0];
  if ((await fsp.stat(file)).size > MAX_IMAGE) throw new Error('file too large for an OpenOSC image');
  return { name: path.basename(file), bytes: new Uint8Array(await fsp.readFile(file)) };
}

// ---------------------------------------------------------------- the Recovery drive (path B)
const listDir = (dir) => { try { return fs.readdirSync(dir).map((n) => path.join(dir, n)); } catch { return []; } };

// Where a USB drive shows up: macOS /Volumes, Linux udisks mount points, Windows drive letters.
function volumes() {
  if (process.platform === 'win32') return 'DEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => `${l}:\\`).filter((d) => fs.existsSync(d));
  if (process.platform === 'darwin') return listDir('/Volumes');
  const user = os.userInfo().username;
  return [...listDir(`/media/${user}`), ...listDir(`/run/media/${user}`)];
}

// openosc/UPDATE on the drive, in whatever case the FAT volume reports it (Linux mounts are exact).
function findUpdateDir(volume) {
  // statSync throws on a dangling link or an unreadable entry of some other volume: not the drive.
  const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
  const pick = (dir, name) => listDir(dir).find((p) => path.basename(p).toLowerCase() === name && isDir(p));
  const top = pick(volume, 'openosc');
  return top ? pick(top, 'update') ?? null : null;
}

async function waitForDrive(before, ms) {
  const seen = new Set(before);
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 1000))) {
    for (const v of volumes()) {
      if (seen.has(v)) continue;
      const dir = findUpdateDir(v);
      if (dir) return { volume: v, dir };
    }
  }
  return null;
}

// fs writes no AppleDouble, but a Finder copy before may have; Recovery would list ._<name> as an image.
async function writeVerified(dir, name, bytes) {
  const dest = path.join(dir, name);
  const fh = await fsp.open(dest, 'w');
  try { await fh.write(bytes); await fh.sync(); } finally { await fh.close(); }
  await fsp.rm(path.join(dir, `._${name}`), { force: true });
  const back = await fsp.readFile(dest);
  if (!Buffer.from(bytes).equals(back)) throw new Error('read-back of the copied file differs');
  return dest;
}

const run = (cmd, args) => new Promise((resolve, reject) => {
  execFile(cmd, args, { timeout: 30000 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout).trim())));
});

async function eject(volume) {
  if (process.platform === 'darwin') return run('diskutil', ['eject', volume]);
  if (process.platform === 'win32') {
    const letter = volume.slice(0, 2).replace(/[^A-Z:]/gi, '');
    return run('powershell', ['-NoProfile', '-Command', `(New-Object -comObject Shell.Application).Namespace(17).ParseName('${letter}').InvokeVerb('Eject')`]);
  }
  try {
    const dev = await run('findmnt', ['-n', '-o', 'SOURCE', '--target', volume]);
    return await run('udisksctl', ['unmount', '-b', dev]);
  } catch {
    return run('gio', ['mount', '-u', volume]);
  }
}

async function stageRecovery(event, { name, bytes, before }) {
  const progress = (step) => { if (!event.sender.isDestroyed()) event.sender.send('fw:progress', { step }); };
  if (!/^[A-Za-z0-9._-]{1,47}$/.test(name) || !/\.osc$/i.test(name)) throw new Error(`unsafe file name: ${name}`);
  if (!(bytes instanceof Uint8Array) || bytes.length > MAX_IMAGE) throw new Error('no image to copy');
  progress('Waiting for the Recovery USB drive (up to 60 s)');
  const drive = await waitForDrive(before, DRIVE_WAIT_MS);
  if (!drive) throw new Error('No Recovery drive with openosc/UPDATE appeared within 60 s');
  progress(`Copying to ${drive.volume}`);
  await writeVerified(drive.dir, name, bytes);
  progress('Copied and verified. Ejecting the drive');
  try {
    await eject(drive.volume);
    return { volume: drive.volume, ejected: true };
  } catch (e) {
    return { volume: drive.volume, ejected: false, note: `Eject failed (${e.message}). Eject the drive ${drive.volume} yourself before you press a key at the device.` };
  }
}

function register() {
  ipcMain.handle('fw:releases', (_e, channel) => releases(channel));
  ipcMain.handle('fw:download', async (_e, url) => new Uint8Array(await get(String(url), MAX_IMAGE, 'application/octet-stream')));
  ipcMain.handle('fw:openLocal', (e) => openLocal(e));
  ipcMain.handle('fw:volumes', () => volumes());
  ipcMain.handle('fw:stageRecovery', (e, a) => stageRecovery(e, a));
}

module.exports = { register, get, open, run, volumes, listDir };
