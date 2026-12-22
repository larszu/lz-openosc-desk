// Updates of the desktop app itself (issue #179), apart from the instrument's firmware (firmware.cjs):
// check, download and install are three steps, each started by the user; only the check may run at start.
// The renderer never names a URL or a file: it asks for the next step of the offer held here.
// A package is checked against the SHA-256 GitHub publishes for the release asset, after the download and again
// before it is opened. That proves it is the released file, not who built it: signed manifests are still open.
// No Electron import: main.cjs hands in what it needs, scripts/check-updates.mts hands in fakes.
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { Transform } = require('node:stream');
const { APP_REPO, allowedUrl } = require('./firmware-repos.cjs');

const RELEASES = `https://api.github.com/repos/${APP_REPO}/releases?per_page=30`;
const MAX_JSON = 4 << 20;
const MAX_PACKAGE = 400 << 20; // the packages are 105 to 135 MB

// The packages electron-builder.cjs makes, by name, and what to do with one:
// 'open' hands it to the system (installer, disk image, package manager), 'show' only shows the file.
// Two names each: the ones of the releases up to 1.13.0, and the ones PR #177 gives the packages. An installed copy
// can't learn new names later, so it has to know both.
const KINDS = {
  dmg: {
    names: { arm64: (v) => [`LZ-OpenOSC-Desk-${v}-arm64.dmg`, `lz-openosc-desk-${v}-mac-arm64.dmg`], x64: (v) => [`LZ-OpenOSC-Desk-${v}.dmg`, `lz-openosc-desk-${v}-mac-x64.dmg`] },
    install: 'open', quits: true,
  },
  setup: { names: { x64: (v) => [`LZ-OpenOSC-Desk-Setup-${v}.exe`, `lz-openosc-desk-${v}-win-x64-setup.exe`] }, install: 'open', quits: true },
  portable: { names: { x64: (v) => [`LZ-OpenOSC-Desk-${v}.exe`, `lz-openosc-desk-${v}-win-x64-portable.exe`] }, install: 'show', quits: false },
  appimage: { names: { x64: (v) => [`LZ-OpenOSC-Desk-${v}.AppImage`, `lz-openosc-desk-${v}-linux-x86_64.AppImage`] }, install: 'show', quits: false },
  deb: { names: { x64: (v) => [`lz-openosc-desk_${v}_amd64.deb`, `lz-openosc-desk-${v}-linux-amd64.deb`] }, install: 'open', quits: false },
};

// How this copy was installed: the portable .exe and the AppImage say so in the environment.
function packageKind(platform, env) {
  if (platform === 'darwin') return 'dmg';
  if (platform === 'win32') return env.PORTABLE_EXECUTABLE_DIR ? 'portable' : 'setup';
  if (platform === 'linux') return env.APPIMAGE ? 'appimage' : 'deb';
  return null;
}

const parse = (v) => /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number) ?? null;
function newer(a, b) {
  const x = parse(a), y = parse(b);
  if (!x || !y) return false;
  const i = [0, 1, 2].find((k) => x[k] !== y[k]);
  return i !== undefined && x[i] > y[i];
}
const sha256Of = (asset) => /^sha256:([0-9a-f]{64})$/i.exec(asset.digest ?? '')?.[1].toLowerCase() ?? null;

// CPU of the package this computer needs. Only on a Mac does a translated copy have a native package to move to;
// for Windows there is x64 alone, which also runs on ARM.
const packageArch = (platform, arch, translated) => (platform === 'darwin' && translated ? 'arm64' : arch);

// The newest stable version above `current` with a package for this system. A tag can have more than one release
// (each platform's build made its own), so the assets are looked up over all of them. `newest`: the newest version
// there is, even when it has no package for this system.
function pickUpdate(releases, { current, kind, arch }) {
  const namesOf = KINDS[kind]?.names[arch];
  const list = releases.filter((r) => !r.draft && !r.prerelease && parse(r.tag_name) && newer(r.tag_name, current))
    .sort((a, b) => (newer(a.tag_name, b.tag_name) ? -1 : newer(b.tag_name, a.tag_name) ? 1 : 0));
  const newest = list[0]?.tag_name.replace(/^v/, '') ?? null;
  for (const r of namesOf ? list : []) {
    const version = r.tag_name.replace(/^v/, ''), names = namesOf(version), asset = (r.assets ?? []).find((a) => names.includes(a.name));
    if (!asset || !allowedUrl(asset.browser_download_url)) continue;
    const sha = sha256Of(asset);
    return {
      newest,
      offer: { version, published: r.published_at, notes: r.body ?? '', page: r.html_url, kind, arch, name: asset.name, size: asset.size, sha, url: asset.browser_download_url },
    };
  }
  return { newest, offer: null };
}

async function sha256File(file) {
  const h = crypto.createHash('sha256');
  for await (const c of fs.createReadStream(file)) h.update(c);
  return h.digest('hex');
}

// Into <file>.part, checked, then renamed: a broken, foreign or cancelled download never gets the package's name.
async function fetchVerified(open, offer, file, signal, progress) {
  const part = `${file}.part`, hash = crypto.createHash('sha256');
  let n = 0;
  const check = new Transform({
    transform(chunk, _enc, cb) {
      n += chunk.length;
      if (n > offer.size) return cb(new Error('The download is larger than the released package'));
      hash.update(chunk);
      progress(n, offer.size);
      cb(null, chunk);
    },
  });
  try {
    await pipeline(await open(offer.url, MAX_PACKAGE, 'application/octet-stream'), check, fs.createWriteStream(part), { signal });
    if (n !== offer.size) throw new Error('The download is incomplete');
    if (hash.digest('hex') !== offer.sha) throw new Error('The download does not match the SHA-256 of the release');
    await fsp.rename(part, file);
  } catch (e) {
    await fsp.rm(part, { force: true });
    throw signal.aborted ? new Error('Download cancelled') : e;
  }
}

// A file a browser downloads is marked as such, and Gatekeeper and SmartScreen look at it because of that mark.
// The app marks its download the same way: it must not open a package past the system's own check.
async function markDownloaded(kind, file, run) {
  if (kind === 'dmg') await run('xattr', ['-w', 'com.apple.quarantine', `0081;${Math.floor(Date.now() / 1000).toString(16)};LZ OpenOSC Desk;${crypto.randomUUID().toUpperCase()}`, file]);
  else if (kind === 'setup' || kind === 'portable') await fsp.writeFile(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n');
  else if (kind === 'appimage') await fsp.chmod(file, 0o755);
}

// `sys`: { version, packaged, platform, arch, env, dir(), freePath(dir, name), get, open, run, openPath, showItem, quit, busy() }
function createUpdater(sys) {
  const kind = packageKind(sys.platform, sys.env);
  let offer = null, file = null, download = null; // download: the AbortController of a running one

  // `auto`: the check at start, which an unpackaged development run skips.
  async function check(auto) {
    if (auto && !sys.packaged) return { current: sys.version, newest: null, offer: null };
    const found = pickUpdate(JSON.parse((await sys.get(RELEASES, MAX_JSON, 'application/vnd.github+json')).toString('utf8')), { current: sys.version, kind, arch: sys.arch });
    if (!download && found.offer?.version !== offer?.version) { offer = found.offer; file = null; }
    if (!offer) return { current: sys.version, newest: found.newest, offer: null };
    const { url: _url, ...shown } = offer;
    return { current: sys.version, newest: found.newest, offer: { ...shown, install: KINDS[kind].install, quits: KINDS[kind].quits, file } };
  }

  async function start(progress) {
    if (!offer) throw new Error('No update to download: check first');
    if (!offer.sha) throw new Error('The release has no SHA-256 for this package. Download it from the release page.');
    if (download) throw new Error('A download is already running');
    download = new AbortController();
    try {
      const to = sys.freePath(sys.dir(), offer.name);
      await fetchVerified(sys.open, offer, to, download.signal, progress);
      try { await markDownloaded(kind, to, sys.run); } catch (e) { await fsp.rm(to, { force: true }); throw e; }
      file = to;
      return file;
    } finally { download = null; }
  }

  // The file may have changed since the download: it is hashed again right before it is used.
  async function install() {
    if (!offer || !file) throw new Error('Download the update first');
    const busy = sys.busy();
    if (busy) throw new Error(busy);
    const sha = await sha256File(file).catch(() => null);
    if (sha !== offer.sha) {
      file = null;
      return { file, opened: false }; // gone or changed: to be downloaded again
    }
    const how = KINDS[kind];
    if (how.install === 'show') { sys.showItem(file); return { file, opened: false }; }
    const failed = await sys.openPath(file);
    if (failed) { sys.showItem(file); return { file, opened: false }; }
    if (how.quits) sys.quit();
    return { file, opened: true };
  }

  return { check, start, install, cancel: () => download?.abort() };
}

function registerUpdates(ipcMain, updater) {
  ipcMain.handle('app-update:check', (_e, auto) => updater.check(auto === true));
  ipcMain.handle('app-update:download', (e) => updater.start((done, total) => { if (!e.sender.isDestroyed()) e.sender.send('app-update:progress', { done, total }); }));
  ipcMain.handle('app-update:cancel', () => updater.cancel());
  ipcMain.handle('app-update:install', () => updater.install());
}

module.exports = { createUpdater, packageArch, packageKind, pickUpdate, registerUpdates };
