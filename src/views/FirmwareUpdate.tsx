// Firmware update dialog (issue #88): pick a release of a channel (#106: Official = bve/OpenOSC, LZ =
// larszu/OpenOSC lz builds) or a local .OSC, check it, then path A (keyless upload + install) or path B
// (copy onto the Recovery drive, the user presses the keys).
// Nothing goes to the device before the checks in src/firmware/image.ts (assess) pass.
import { clsx } from 'clsx';
import { CircleCheck, Cpu, ExternalLink, FolderOpen, Loader2, ShieldAlert, TriangleAlert, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { installBoard, versionAtLeast, type Caps, type Model } from '../caps';
import { CHANNELS, channelReleases, defaultFor, installedBuild, installRecord, KEYLESS_SINCE, keylessRelease, loadChannel, loadInstall, LZ_NOTE, recoveryAsset, saveChannel, saveInstall, type FirmwareChannel as Channel } from '../firmware/channels';
import { saveRetroGo, type RetroGoInstall } from '../games/library';
import { assess, deviceName, PACKAGE_RECOVERY, expectedSha, parseImage, pickAsset, sha256Hex, type Image, type Release } from '../firmware/image';
import { bridge, installA, probePath, reconnectAndCheck, stageB, type StageResult } from '../io/firmware';
import { unsavedData, useDev } from '../store';
import { Btn, Seg } from '../ui';

const RELEASES_PAGE = 'https://github.com/bve/OpenOSC/releases';

// from: the release it came from (a local file has none); remembered after a successful install.
type Loaded = { name: string; bytes: Uint8Array; image: Image; sha: { want: string | null; got: string } | null; error?: string; origin: string; from?: { channel: Channel; tag: string }; retroGo?: RetroGoInstall };
type Phase = { at: 'idle' } | { at: 'busy'; step: string; frac?: number } | { at: 'staged'; r: StageResult } | { at: 'done'; text: string; ok: boolean } | { at: 'failed'; text: string };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const close = () => useDev.getState().set({ fwUpdate: false });

async function fromRelease(rel: Release, board: Model, channel: Channel): Promise<Loaded | string> {
  const asset = pickAsset(rel, board);
  if (!asset) return `${rel.tag} has no OpenOSC-Firmware-${board}.OSC`;
  const bytes = new Uint8Array(await bridge()!.download(asset.browser_download_url));
  const want = expectedSha(rel, asset), got = await sha256Hex(bytes);
  return { name: asset.name, bytes, image: parseImage(bytes), sha: { want: 'sha' in want ? want.sha : null, got }, error: 'error' in want ? want.error : undefined, origin: `${rel.name}${rel.prerelease && channel === 'official' ? ' (pre-release)' : ''}`, from: { channel, tag: rel.tag } };
}

export function FirmwareUpdate() {
  if (!bridge()) return <BrowserOnly />;
  return <Updater />;
}

// The image to install: a release of the channel (downloaded in main, checksummed here) or a local file.
// A channel switch drops the list and the picked release; an answer for the previous channel is ignored.
function useSource(channel: Channel) {
  const [releases, setReleases] = useState<Release[] | null>(null);
  const [tag, setTag] = useState('');
  const [file, setFile] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState('');
  const [trusted, setTrusted] = useState(false);
  // Every pick and channel switch counts up; a download that ends after a newer one is dropped (a
  // channel check alone would let an old answer through after switching away and back).
  const pick = useRef(0);
  const take = (t: string, f: Loaded | null, note: string) => { setTag(t); setFile(f); setTrusted(false); setLoading(note); };
  const choose = async (rel: Release) => {
    const mine = ++pick.current;
    take(rel.tag, null, `Downloading ${rel.tag}…`);
    const f = await fromRelease(rel, installBoard(useDev.getState().caps), channel).catch((e: unknown) => `Download failed: ${errText(e)}`);
    if (pick.current !== mine) return;
    if (typeof f === 'string') setLoading(f); else take(rel.tag, f, '');
  };
  const openLocal = async () => {
    const f = await bridge()!.openLocal().catch((e) => { setLoading(`Open failed: ${errText(e)}`); return null; });
    if (f) take('', { name: f.name, bytes: new Uint8Array(f.bytes), image: parseImage(new Uint8Array(f.bytes)), sha: null, origin: 'Local file' }, '');
  };
  useEffect(() => {
    let stale = false;
    pick.current++;
    setReleases(null);
    // An image handed over (the Retro-Go build from the Games dialog) wins over the channel's default,
    // once: a later channel switch picks a release as usual.
    const preset = useDev.getState().fwPreset;
    if (preset) useDev.getState().set({ fwPreset: null });
    take('', preset ? { ...preset, image: parseImage(preset.bytes) } : null, '');
    bridge()!.releases(channel).then((r) => {
      if (stale) return;
      setReleases(channelReleases(channel, r));
      const d = defaultFor(channel, r);
      if (preset) return;
      if (d) void choose(d); else if (channel === 'lz') setLoading('No LZ build is published yet.');
    }, (e) => { if (!stale) setLoading(`Release list failed: ${errText(e)}`); });
    return () => { stale = true; };
  }, [channel]);
  return { releases, tag, file, loading, trusted, setTrusted, choose, openLocal };
}

const checkText = (r: { fw: string; ok: boolean }, version: string) =>
  r.ok ? `OpenOSC ${r.fw} is running.`
    : r.fw ? `The device reports ${r.fw}, the image carries ${version}.`
      : 'The device did not answer. Check the USB cable and that the firmware has started.';

// assess() plus what only the view knows: a download without a checksum, a running Bode sweep.
function gate(file: Loaded, board: Model, device: Caps['install'], trusted: boolean, bodeRunning: boolean) {
  const fw = device?.version;
  const v = assess({ image: file.image, device: board, newerOrSame: !fw || versionAtLeast(file.image.version, fw), sha: file.sha, trusted, recoveryReadsPackage: !fw || versionAtLeast(fw, PACKAGE_RECOVERY) });
  const extra = [file.error, device ? undefined : 'The connected device does not run OpenOSC', bodeRunning ? 'A Bode sweep is running: stop it first' : undefined].filter((b): b is string => !!b);
  return { warnings: v.warnings, blockers: [...extra, ...v.blockers] };
}

// A channel's list, for 'Device runs: … (Official)': the open channel's when it is that one, else fetched
// once on its own (an LZ build and an official one report the same version, so both lists are needed).
function useChannelList(want: Channel, channel: Channel, releases: Release[] | null) {
  const [list, setList] = useState<Release[]>([]);
  const fetched = useRef(false);
  useEffect(() => {
    if (channel === want) { if (releases) setList(releases); return; }
    if (fetched.current) return;
    fetched.current = true;
    bridge()!.releases(want).then((r) => setList(channelReleases(want, r)), () => { /* the label then says 'unknown build' */ });
  }, [want, channel, releases]);
  return list;
}

// After a successful install: what went on which device. A local file makes the build unknown again.
// A Retro-Go build is remembered for the Games dialog; any other image forgets the one before.
function remember(file: Loaded, version: string) {
  const serial = useDev.getState().idn?.serial;
  if (!serial) return;
  saveInstall(serial, file.from ? installRecord(file.from.channel, file.from.tag, serial, version) : null);
  saveRetroGo(serial, file.retroGo ?? null);
}

function Updater() {
  const { board, install: device, link, unsaved, bodeRunning } = useDev(useShallow((s) => ({ board: installBoard(s.caps), install: s.caps.install, link: s.link, unsaved: unsavedData(s), bodeRunning: s.bode.running })));
  const [channel, setChannel] = useState<Channel>(loadChannel);
  const src = useSource(channel), file = src.file;
  const [recorded, setRecorded] = useState(0); // a new install record: the 'Device runs' line reads it again
  const [discard, setDiscard] = useState(false);
  const [path, setPath] = useState<'A' | 'B' | null>(null);
  const [phase, setPhase] = useState<Phase>({ at: 'idle' });
  useEffect(() => { if (useDev.getState().link === 'connected') probePath().then(setPath, () => setPath('B')); }, []);

  const verdict = file && gate(file, board, device, src.trusted, bodeRunning);
  const busy = phase.at === 'busy';
  const ready = !!verdict && !verdict.blockers.length && link === 'connected' && !!path && (!unsaved || discard) && phase.at === 'idle';

  const progress = (step: string, done?: number, total?: number) => setPhase({ at: 'busy', step, frac: total ? done! / total : undefined });
  const check = async () => {
    if (!file) return;
    setPhase({ at: 'busy', step: 'Reconnecting' });
    const r = await reconnectAndCheck(file.image.version);
    if (r.ok) { remember(file, r.fw); setRecorded((n) => n + 1); }
    setPhase({ at: 'done', ok: r.ok, text: checkText(r, file.image.version) });
  };
  const install = async () => {
    const name = deviceName(file!.name);
    try {
      if (path === 'A') { await installA(name, file!.bytes, progress); await check(); }
      else setPhase({ at: 'staged', r: await stageB(name, file!.bytes, progress) });
    } catch (e) { setPhase({ at: 'failed', text: errText(e) }); }
  };

  const pickChannel = (c: Channel) => { saveChannel(c); setChannel(c); };

  return (
    <Shell busy={busy}>
      <ChannelHeader channel={channel} onChange={pickChannel} busy={busy} src={src} path={path} recorded={recorded} />
      <ReleasePicker src={src} busy={busy} lz={channel === 'lz'} />
      {file && <Summary file={file} board={board} fw={device?.version} path={path} warnings={verdict!.warnings} blockers={verdict!.blockers} />}
      {file && !file.sha && <Check on={src.trusted} set={src.setTrusted} disabled={busy}>I trust this file (a local build has no published checksum)</Check>}
      {unsaved && <Check on={discard} set={setDiscard} disabled={busy}>The open DMM log / Bode result stops. Export it first, or tick to go on</Check>}
      <p className="flex items-center gap-2 text-xs text-amber"><ShieldAlert size={14} className="shrink-0" /> Keep USB power connected and the device on until the new firmware has started.</p>
      <Status phase={phase} path={path} name={file ? deviceName(file.name) : ''} onCheck={() => void check()} linkUp={link === 'connected'} />
      <Actions busy={busy} ready={ready} keyless={path === 'A'} onInstall={() => void install()} />
    </Shell>
  );
}

function Actions({ busy, ready, keyless, onInstall }: { busy: boolean; ready: boolean; keyless: boolean; onInstall: () => void }) {
  return (
    <div className="flex justify-end gap-2">
      <Btn onClick={close} disabled={busy}>Close</Btn>
      <Btn tone="accent" onClick={onInstall} disabled={!ready}>
        <Cpu size={13} /> {keyless ? 'Install' : 'Copy to Recovery drive'}
      </Btn>
    </div>
  );
}

// What the device runs, the channel switch and, for a release with keyless update on a device without
// it, the Recovery steps. `recorded` changes after an install was remembered, so the label is read again.
function ChannelHeader({ channel, onChange, busy, src, path, recorded }: { channel: Channel; onChange: (c: Channel) => void; busy: boolean; src: ReturnType<typeof useSource>; path: 'A' | 'B' | null; recorded: number }) {
  const { board, idn, fw } = useDev(useShallow((s) => ({ board: installBoard(s.caps), idn: s.idn, fw: s.caps.install?.version })));
  const official = useChannelList('official', channel, src.releases);
  const lz = useChannelList('lz', channel, src.releases);
  const build = useMemo(() => (idn ? installedBuild(loadInstall(idn.serial), idn, official, lz) : null), [idn, official, lz, recorded]);
  const chosen = src.releases?.find((r) => r.tag === src.tag) ?? (channel === 'lz' ? src.releases?.[0] : undefined);
  const keyless = chosen && keylessRelease(channel, chosen.tag) ? chosen : undefined;
  return (
    <>
      {idn && fw && <p className="text-xs text-muted">Device runs: <span className="font-mono text-fg">{fw}</span> ({build ?? 'unknown build'})</p>}
      <ChannelSwitch channel={channel} onChange={onChange} busy={busy} />
      {keyless && path === 'B' && <RecoverySteps release={keyless} board={board} lz={channel === 'lz'} />}
    </>
  );
}

const CHANNEL_OPTIONS: { id: Channel; label: string; title: string }[] = CHANNELS.map((id) => id === 'official'
  ? { id, label: 'Official', title: 'bve/OpenOSC releases' }
  : { id, label: 'LZ', title: `larszu/OpenOSC lz builds: ${LZ_NOTE}` });

function ChannelSwitch({ channel, onChange, busy }: { channel: Channel; onChange: (c: Channel) => void; busy: boolean }) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-2 text-xs text-muted">
        Channel <Seg value={channel} options={CHANNEL_OPTIONS.map((o) => ({ ...o, disabled: busy }))} onChange={onChange} />
      </div>
      {channel === 'lz' && (
        <p className="flex items-start gap-2 text-xs text-amber"><TriangleAlert size={14} className="mt-px shrink-0" /> LZ builds come from the larszu/OpenOSC fork: bve/OpenOSC main plus the fork's own patches. Keyless update (SCPI upload) is no longer one of them: it is upstream since bve/OpenOSC pull request 148, in official releases from {KEYLESS_SINCE} on. Every LZ build is a {LZ_NOTE}.</p>
      )}
    </div>
  );
}

// Keyless install needs a Recovery that has it (official from KEYLESS_SINCE, every LZ one); a device that
// still answers -113 (path B) gets it the documented way (OpenOSC README, 'Step 1: install the Recovery
// bootloader'). The app only links the release page.
function RecoverySteps({ release, board, lz }: { release: Release; board: Model; lz: boolean }) {
  const ztk = recoveryAsset(release, board)?.name ?? `OpenOSC-Recovery-${board}-v<version>.ZTK`;
  const page = release.url ?? (lz ? 'https://github.com/larszu/OpenOSC/releases' : 'https://github.com/bve/OpenOSC/releases');
  return (
    <div className="space-y-2 rounded-md border border-amber/40 bg-amber/10 p-3 text-xs">
      <div className="font-semibold">First install this release's Recovery (once). This device has no keyless update yet.</div>
      <ol className="list-decimal space-y-0.5 pl-5">
        <li>
          Download <span className="font-mono">{ztk}</span> from{' '}
          <a href={page} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">the release page <ExternalLink size={12} /></a>
        </li>
        <li>Switch the device off, hold <b>F1</b>, switch it on, release <b>F1</b> at <b>USB: Disk Driver</b></li>
        <li>Connect it to this computer: a drive named <span className="font-mono">FLASH</span> appears</li>
        <li>Copy the <span className="font-mono">.ZTK</span> into its <span className="font-mono">firmware</span> folder</li>
        <li>Wait until the file is deleted from the drive</li>
        <li>The device restarts into OpenOSC Recovery (restart it yourself if it does not)</li>
        {board === 'ZT703S' && <li>If it does not install, rename the file to <span className="font-mono">ZOYI-703S-FW-V143.ZTK</span> and copy it again (Boot v1.0.15 units)</li>}
      </ol>
      <div className="text-muted">Recovery then shows its menu and the device storage as a drive: copy the <span className="font-mono">.OSC</span> into <span className="font-mono">openosc/UPDATE</span> and install it there (UPDATE FIRMWARE, file, F3). From then on, updates from this dialog are keyless.</div>
    </div>
  );
}

// Official: stable releases; pre-releases only on request, clearly marked, never preselected.
// LZ: every build is a pre-release and marked as untested, so the pre-release gate does not apply.
function ReleasePicker({ src, busy, lz }: { src: ReturnType<typeof useSource>; busy: boolean; lz: boolean }) {
  const [pre, setPre] = useState(false);
  const { releases, tag, loading } = src;
  const shown = (releases ?? []).filter((r) => lz || pre || !r.prerelease || r.tag === tag);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Release" value={tag} disabled={busy || !releases} onChange={(e) => { const r = releases!.find((x) => x.tag === e.target.value); if (r) void src.choose(r); }} className="min-w-56 flex-1 rounded-md border border-border bg-canvas px-2 py-1.5 font-mono text-xs text-fg">
          <option value="" disabled>{releases ? 'Choose a release' : 'Loading releases…'}</option>
          {shown.map((r) => <option key={r.tag} value={r.tag}>{r.name}{r.prerelease && !lz ? ' · Pre-release' : ''} · {r.published_at.slice(0, 10)}</option>)}
        </select>
        {!lz && <label className="flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" checked={pre} onChange={(e) => setPre(e.target.checked)} disabled={busy} /> Show pre-releases</label>}
        <Btn onClick={() => void src.openLocal()} disabled={busy}><FolderOpen size={13} /> Open local .OSC</Btn>
      </div>
      {loading && <p className="flex items-center gap-2 text-xs text-muted">{loading.endsWith('…') && <Loader2 size={13} className="animate-spin" />}{loading}</p>}
    </>
  );
}

function Summary({ file, board, fw, path, warnings, blockers }: { file: Loaded; board: string; fw?: string; path: 'A' | 'B' | null; warnings: string[]; blockers: string[] }) {
  const sha = file.sha;
  return (
    <div className="space-y-1 rounded-md border border-border bg-canvas p-3 text-xs">
      <div className="font-mono font-semibold">{file.name}</div>
      <div className="text-muted">{file.origin} · {(file.bytes.length / 1024).toFixed(0)} KiB · version {file.image.version || '?'} · for {file.image.board ?? '?'} (device: {board}, OpenOSC {fw ?? '?'})</div>
      <div className="text-muted">
        SHA-256 {sha ? (sha.want === sha.got ? <span className="text-success">matches the release</span> : <span className="text-danger">does not match</span>) : 'not published (local file)'}
        {' · '}header and payload CRC {file.image.ok ? <span className="text-success">ok</span> : <span className="text-danger">bad</span>}
      </div>
      <div className="text-muted">Method: {path === 'A' ? 'keyless (MMEM:UPL upload, then Recovery installs it)' : path === 'B' ? 'Recovery drive (the app copies the file; you press the keys at the device)' : 'checking the device…'}</div>
      {warnings.map((w) => <div key={w} className="flex items-center gap-1.5 text-amber"><TriangleAlert size={13} /> {w}</div>)}
      {blockers.map((b) => <div key={b} className="flex items-center gap-1.5 text-danger"><X size={13} /> {b}</div>)}
    </div>
  );
}

function Status({ phase, path, name, onCheck, linkUp }: { phase: Phase; path: 'A' | 'B' | null; name: string; onCheck: () => void; linkUp: boolean }) {
  if (phase.at === 'idle') return null;
  if (phase.at === 'busy') {
    return (
      <div className="space-y-1.5 text-xs">
        <div className="flex items-center gap-2"><Loader2 size={13} className="animate-spin text-accent" /> {phase.step}{phase.frac !== undefined && ` · ${Math.round(phase.frac * 100)} %`}</div>
        {phase.frac !== undefined && <div className="h-1.5 overflow-hidden rounded bg-surface"><div className="h-full bg-accent" style={{ width: `${phase.frac * 100}%` }} /></div>}
        <div className="text-muted">Do not unplug the device.</div>
      </div>
    );
  }
  if (phase.at === 'staged') {
    return (
      <div className="space-y-2 rounded-md border border-accent/40 bg-accent/10 p-3 text-xs">
        <div className="font-semibold">The file is on the device{phase.r.ejected ? ' and the drive is ejected' : ''}. Now at the device:</div>
        {phase.r.note && <div className="text-amber">{phase.r.note}</div>}
        <ol className="list-decimal space-y-0.5 pl-5">
          <li>Press <b>UPDATE FIRMWARE</b></li>
          <li>Select <span className="font-mono">{name}</span></li>
          <li>Press <b>F3</b> and wait until the install is done</li>
          <li>Press <b>START APPLICATION</b></li>
        </ol>
        <Btn tone="accent" onClick={onCheck}>Reconnect and check</Btn>
      </div>
    );
  }
  const ok = phase.at === 'done' && phase.ok;
  return (
    <div className={clsx('space-y-2 rounded-md border p-3 text-xs', ok ? 'border-success/40 text-success' : 'border-danger/40 text-danger')}>
      <div className="flex items-start gap-2">{ok ? <CircleCheck size={14} className="shrink-0" /> : <TriangleAlert size={14} className="shrink-0" />} {phase.text}</div>
      {!ok && !linkUp && path && <Btn onClick={onCheck}>Reconnect and check</Btn>}
    </div>
  );
}

function Check({ on, set, disabled, children }: { on: boolean; set: (v: boolean) => void; disabled?: boolean; children: React.ReactNode }) {
  return <label className="flex items-start gap-2 text-xs"><input type="checkbox" className="mt-0.5" checked={on} onChange={(e) => set(e.target.checked)} disabled={disabled} /> {children}</label>;
}

function Shell({ busy, children }: { busy?: boolean; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-labelledby="fwu-title">
      <div className="w-[640px] max-w-full space-y-3 rounded-lg border border-border bg-panel p-5">
        <div className="flex items-center justify-between">
          <h2 id="fwu-title" className="flex items-center gap-2 text-sm font-semibold"><Cpu size={16} className="text-accent" /> Update firmware</h2>
          <button aria-label="Close" onClick={close} disabled={busy} className="text-muted hover:text-fg disabled:opacity-40"><X size={16} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

// The browser / PWA build has no file system or network access of its own here: the release page.
function BrowserOnly() {
  return (
    <Shell>
      <p className="text-sm">Updating from the app needs the desktop version (LZ OpenOSC Desk). In the browser, download the image from the release page and follow its steps.</p>
      <a href={RELEASES_PAGE} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-sm text-accent hover:underline">
        <ExternalLink size={14} /> OpenOSC releases
      </a>
    </Shell>
  );
}
