// Self-check for the updates of the desktop app (issue #179): electron/updates.cjs with a fake GitHub, a real
// temp folder and real hashes, and what blocks an install in the renderer. Run: `npm run check:updates`.
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { assert, passed } from './assert.mts';
import { installBlocker } from '../src/io/appUpdate.ts';
import { useDev } from '../src/store.ts';

const { createUpdater, packageArch, packageKind, pickUpdate } = createRequire(import.meta.url)('../electron/updates.cjs');
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const BYTES = Buffer.alloc(300_000, 7), DL = 'https://github.com/larszu/lz-openosc-desk/releases/download/';
const asset = (version: string, name: string, bytes: Buffer = BYTES) => ({ name, size: bytes.length, digest: `sha256:${sha(bytes)}`, browser_download_url: `${DL}v${version}/${name}` });
const release = (version: string, assets: object[], more = {}) =>
  ({ tag_name: `v${version}`, draft: false, prerelease: false, published_at: '2026-12-20T10:00:00Z', body: `Notes ${version}`, html_url: `https://github.com/larszu/lz-openosc-desk/releases/tag/v${version}`, assets, ...more });

// --- which package this copy is, and which release offers it
{
  assert.equal(packageKind('darwin', {}), 'dmg', 'macOS');
  assert.equal(packageKind('win32', {}), 'setup', 'Windows, installed');
  assert.equal(packageKind('win32', { PORTABLE_EXECUTABLE_DIR: 'D:\\' }), 'portable', 'Windows portable');
  assert.equal(packageKind('linux', { APPIMAGE: '/x.AppImage' }), 'appimage', 'AppImage');
  assert.equal(packageKind('linux', {}), 'deb', 'Linux package');
  assert.equal(packageKind('freebsd', {}), null, 'no package');

  const mac = { current: '1.9.0', kind: 'dmg', arch: 'arm64' };
  // As the real releases are: each platform's build made a release of its own, and 1.13.0 has no disk image.
  const real = [
    release('1.13.0', [asset('1.13.0', 'LZ-OpenOSC-Desk-Setup-1.13.0.exe.blockmap')]),
    release('1.13.0', [asset('1.13.0', 'LZ-OpenOSC-Desk-Setup-1.13.0.exe'), asset('1.13.0', 'LZ-OpenOSC-Desk-1.13.0.exe'), asset('1.13.0', 'LZ-OpenOSC-Desk-1.13.0.AppImage'), asset('1.13.0', 'lz-openosc-desk_1.13.0_amd64.deb')]),
    release('1.10.0', [asset('1.10.0', 'LZ-OpenOSC-Desk-1.10.0.dmg'), asset('1.10.0', 'LZ-OpenOSC-Desk-1.10.0-arm64.dmg')]),
    release('1.9.0', [asset('1.9.0', 'LZ-OpenOSC-Desk-1.9.0-arm64.dmg')]),
  ];
  const names = { setup: 'LZ-OpenOSC-Desk-Setup-1.13.0.exe', portable: 'LZ-OpenOSC-Desk-1.13.0.exe', appimage: 'LZ-OpenOSC-Desk-1.13.0.AppImage', deb: 'lz-openosc-desk_1.13.0_amd64.deb' };
  for (const [kind, name] of Object.entries(names)) assert.equal(pickUpdate(real, { current: '1.12.0', kind, arch: 'x64' }).offer?.name, name, `${kind}: found in the second release of the tag`);
  // The names electron-builder.cjs gives the packages with PR #177 (one release a tag, scripts/check-desktop-release.cjs).
  const v177 = { arm64: 'mac-arm64.dmg', dmg: 'mac-x64.dmg', setup: 'win-x64-setup.exe', portable: 'win-x64-portable.exe', appimage: 'linux-x86_64.AppImage', deb: 'linux-amd64.deb' };
  const next = [release('1.14.0', Object.values(v177).map((n) => asset('1.14.0', `lz-openosc-desk-1.14.0-${n}`))), ...real];
  for (const [k, n] of Object.entries(v177)) {
    const got = pickUpdate(next, { current: '1.13.0', kind: k === 'arm64' ? 'dmg' : k, arch: k === 'arm64' ? 'arm64' : 'x64' }).offer;
    assert.equal(got?.name, `lz-openosc-desk-1.14.0-${n}`, `${k}: found by its new name`);
  }
  const m = pickUpdate(real, mac);
  assert.deepEqual([m.newest, m.offer?.version, m.offer?.name], ['1.13.0', '1.10.0', 'LZ-OpenOSC-Desk-1.10.0-arm64.dmg'], 'macOS: the newest version that has a disk image, for this CPU');
  assert.equal(pickUpdate(real, { ...mac, arch: 'x64' }).offer?.name, 'LZ-OpenOSC-Desk-1.10.0.dmg', 'Intel Mac');
  assert.deepEqual(pickUpdate(real, { ...mac, current: '1.10.0' }), { newest: '1.13.0', offer: null }, 'newer, but no package for this system: said, not offered');
  assert.deepEqual(pickUpdate(real, { current: '1.13.0', kind: 'setup', arch: 'x64' }), { newest: null, offer: null }, 'up to date');
  assert.deepEqual(pickUpdate(real, { current: '2.0.0', kind: 'setup', arch: 'x64' }), { newest: null, offer: null }, 'never an older version');
  assert.equal(pickUpdate(real, { current: '1.12.0', kind: 'deb', arch: 'arm64' }).offer, null, 'no package for another CPU');
  assert.equal(pickUpdate(real, { current: '1.12.0', kind: null, arch: 'x64' }).offer, null, 'no package for an unknown system');
  assert.equal(packageArch('darwin', 'x64', true), 'arm64', 'Intel copy on an Apple Silicon Mac: the native package');
  for (const kind of ['setup', 'portable'] as const) assert.equal(pickUpdate(real, { current: '1.12.0', kind, arch: packageArch('win32', 'x64', true) }).offer?.name, names[kind], `${kind}: x64 copy on Windows ARM`);
  assert.match(readFileSync(new URL('../electron/main.cjs', import.meta.url), 'utf8'), /arch: packageArch\(process\.platform, process\.arch, app\.runningUnderARM64Translation\)/, 'the app asks with that CPU');
  const deb = (v: string, more = {}) => release(v, [asset(v, `lz-openosc-desk_${v}_amd64.deb`)], more);
  const linux = { current: '1.9.0', kind: 'deb', arch: 'x64' };
  assert.equal(pickUpdate([deb('1.9.1'), deb('1.10.0')], linux).offer?.version, '1.10.0', '1.10 is newer than 1.9.1');
  assert.equal(pickUpdate([deb('3.0.0', { draft: true }), deb('2.0.0', { prerelease: true }), release('4.0.0-beta.1', []), deb('1.9.1')], linux).offer?.version, '1.9.1', 'no draft, no pre-release');
  const evil = asset('1.9.1', 'lz-openosc-desk_1.9.1_amd64.deb');
  evil.browser_download_url = 'https://example.com/lz-openosc-desk_1.9.1_amd64.deb';
  assert.equal(pickUpdate([release('1.9.1', [evil])], linux).offer, null, 'a package elsewhere is not offered');
}

// --- the three steps, against a folder on disk
type Fake = { releases?: object[]; body?: () => Readable; platform?: string; env?: object; packaged?: boolean; busy?: string | null; openFails?: string; runFails?: boolean };
function setup(f: Fake = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'app-update-')), log: string[] = [];
  const deb = [release('1.14.0', [asset('1.14.0', 'lz-openosc-desk_1.14.0_amd64.deb'), asset('1.14.0', 'LZ-OpenOSC-Desk-1.14.0.dmg'), asset('1.14.0', 'LZ-OpenOSC-Desk-1.14.0.AppImage')])];
  const state = { busy: f.busy ?? null };
  const up = createUpdater({
    version: '1.13.0', packaged: f.packaged ?? true, platform: f.platform ?? 'linux', arch: 'x64', env: f.env ?? {},
    dir: () => dir, freePath: (d: string, name: string) => path.join(d, name),
    get: async (url: string) => { log.push(`get ${url}`); return Buffer.from(JSON.stringify(f.releases ?? deb)); },
    open: async (url: string) => { log.push(`open ${url}`); return (f.body ?? (() => Readable.from([BYTES.subarray(0, 100_000), BYTES.subarray(100_000)])))(); },
    run: async (cmd: string, args: string[]) => { if (f.runFails) throw new Error('no xattr'); log.push(`${cmd} ${args[0]} ${args[1]}`); },
    openPath: async (file: string) => { log.push(`openPath ${path.basename(file)}`); return f.openFails ?? ''; },
    showItem: (file: string) => log.push(`show ${path.basename(file)}`), quit: () => log.push('quit'), busy: () => state.busy,
  });
  return { up, dir, log, state, done: () => rmSync(dir, { recursive: true, force: true }) };
}
const seen: [number, number][] = [];
const progress = (n: number, of: number) => seen.push([n, of]);
const rejects = async (p: Promise<unknown>, re: RegExp, what: string) => {
  const text = await p.then(() => 'resolved', (e: Error) => e.message);
  assert.match(text, re, what);
};

{
  const { up, dir, log, state, done } = setup();
  await rejects(up.start(progress), /check first/, 'no download before a check');
  await rejects(up.install(), /Download the update first/, 'no install before a download');
  const r = await up.check(false);
  assert.deepEqual([r.current, r.newest, r.offer.version, r.offer.install, r.offer.quits, r.offer.file], ['1.13.0', '1.14.0', '1.14.0', 'open', false, null], 'the offer');
  assert.equal('url' in r.offer, false, 'the renderer gets no download URL');
  assert.deepEqual([readdirSync(dir), log.length], [[], 1], 'a check downloads nothing');
  await rejects(up.install(), /Download the update first/, 'a check alone installs nothing');
  const file = await up.start(progress);
  assert.ok(readFileSync(file).equals(BYTES), 'the package on disk');
  assert.deepEqual(readdirSync(dir), ['lz-openosc-desk_1.14.0_amd64.deb'], 'no .part left');
  assert.deepEqual(seen.at(-1), [BYTES.length, BYTES.length], 'progress up to the end');
  assert.ok(!log.some((l) => /openPath|quit|show/.test(l)), 'a download opens nothing');
  assert.equal((await up.check(false)).offer.file, file, 'a second check keeps the download');
  state.busy = 'An export is still being saved';
  await rejects(up.install(), /export is still being saved/, 'not while an export is written');
  state.busy = null;
  assert.deepEqual(await up.install(), { file, opened: true }, 'install');
  assert.deepEqual(log.slice(-1), ['openPath lz-openosc-desk_1.14.0_amd64.deb'], '.deb: the package manager opens, the app stays');
  writeFileSync(file, Buffer.concat([BYTES, Buffer.from('x')]));
  assert.deepEqual(await up.install(), { file: null, opened: false }, 'a file changed after the download is not opened');
  await rejects(up.install(), /Download the update first/, 'and has to be downloaded again');
  assert.equal(log.filter((l) => l.startsWith('openPath')).length, 1, 'opened once');
  done();
}

// --- a wrong, short, long, broken or cancelled download leaves nothing behind
for (const [what, body, re] of [
  ['other bytes', () => Readable.from([Buffer.alloc(BYTES.length, 8)]), /does not match the SHA-256/],
  ['too short', () => Readable.from([BYTES.subarray(0, 1000)]), /incomplete/],
  ['too long', () => Readable.from([BYTES, Buffer.from('x')]), /larger than/],
  ['a broken connection', () => Readable.from((function* () { yield BYTES.subarray(0, 1000); throw new Error('socket hang up'); })()), /socket hang up/],
] as const) {
  const { up, dir, done } = setup({ body });
  await up.check(false);
  await rejects(up.start(progress), re, what);
  assert.deepEqual(readdirSync(dir), [], `${what}: no file left`);
  await rejects(up.install(), /Download the update first/, `${what}: nothing to install`);
  done();
}
{
  let go = () => {};
  const slow = () => Readable.from((async function* () { yield BYTES.subarray(0, 1000); await new Promise<void>((r) => { go = r; }); yield BYTES.subarray(1000); })());
  const { up, dir, done } = setup({ body: slow });
  await up.check(false);
  const running = up.start(() => up.cancel());
  await rejects(up.start(progress), /already running/, 'one download at a time');
  await rejects(running, /Download cancelled/, 'cancelled');
  go();
  assert.deepEqual(readdirSync(dir), [], 'cancelled: no file left');
  done();
}

// --- no checksum: no download. Per system: what happens with the package
{
  const bare = { ...asset('1.14.0', 'lz-openosc-desk_1.14.0_amd64.deb'), digest: null };
  const { up, log, done } = setup({ releases: [release('1.14.0', [bare])] });
  assert.equal((await up.check(false)).offer.sha, null, 'offered with its release page');
  await rejects(up.start(progress), /no SHA-256/, 'but not downloaded');
  assert.ok(!log.some((l) => l.startsWith('open ')), 'not even requested');
  done();
}
{
  const { up, log, done } = setup({ platform: 'darwin' });
  await up.check(false);
  await up.start(progress);
  assert.equal(log.at(-1), 'xattr -w com.apple.quarantine', 'macOS: marked as downloaded, Gatekeeper checks it');
  await up.install();
  assert.deepEqual(log.slice(-2), ['openPath LZ-OpenOSC-Desk-1.14.0.dmg', 'quit'], 'macOS: the disk image opens, the app closes');
  done();
}
{
  const { up, dir, done } = setup({ platform: 'darwin', runFails: true });
  await up.check(false);
  await rejects(up.start(progress), /no xattr/, 'macOS: without the mark no package');
  assert.deepEqual(readdirSync(dir), [], 'and no file');
  done();
}
{
  const { up, log, done } = setup({ platform: 'darwin', openFails: 'no application' });
  await up.check(false);
  await up.start(progress);
  assert.equal((await up.install()).opened, false, 'the system did not open it');
  assert.deepEqual([log.at(-1), log.includes('quit')], ['show LZ-OpenOSC-Desk-1.14.0.dmg', false], 'then the file is shown and the app stays');
  done();
}
{
  const { up, log, done } = setup({ env: { APPIMAGE: '/old.AppImage' } });
  await up.check(false);
  const file = await up.start(progress);
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o111, 0o111, 'AppImage: executable');
  await up.install();
  assert.deepEqual([log.at(-1), log.includes('quit'), existsSync(file)], ['show LZ-OpenOSC-Desk-1.14.0.AppImage', false, true], 'AppImage: shown, never replaced');
  done();
}
{
  const { up, log, done } = setup({ packaged: false });
  assert.deepEqual([(await up.check(true)).offer, log], [null, []], 'the check at start does nothing in a development run');
  done();
}

// --- what holds an install back in the renderer
{
  const s = useDev.getState();
  assert.equal(installBlocker(s), null, 'idle: free');
  assert.equal(installBlocker({ ...s, link: 'connected' }), null, 'connected and idle: free');
  for (const [part, re] of [
    [{ fwUpdate: true }, /firmware/], [{ games: true }, /Games/], [{ lease: 'bode' }, /Bode/], [{ lease: 'cal' }, /calibration/], [{ lease: 'files' }, /file transfer/],
    [{ bode: { ...s.bode, running: true } }, /Bode/], [{ logging: true }, /logging/], [{ armed: true }, /logging/], [{ link: 'switching' }, /connection/],
  ] as const) assert.match(installBlocker({ ...s, ...part } as typeof s) ?? '', re, `blocked: ${JSON.stringify(part).slice(0, 40)}`);
}
passed('check-updates');
