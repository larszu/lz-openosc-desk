// Firmware update dialog (issue #88): pick a bve/OpenOSC release or a local .OSC, check it, then path A
// (keyless upload + install) or path B (copy onto the Recovery drive, the user presses the keys).
// Nothing goes to the device before the checks in src/firmware/image.ts (assess) pass.
import { clsx } from 'clsx';
import { CircleCheck, Cpu, ExternalLink, FolderOpen, Loader2, ShieldAlert, TriangleAlert, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { fwAtLeast, type Model } from '../device';
import { assess, defaultRelease, deviceName, expectedSha, parseImage, pickAsset, sha256Hex, type Image, type Release } from '../firmware/image';
import { bridge, installA, probePath, reconnectAndCheck, stageB, type StageResult } from '../io/firmware';
import { unsavedData, useDev } from '../store';
import { Btn } from '../ui';

const RELEASES_PAGE = 'https://github.com/bve/OpenOSC/releases';

type Loaded = { name: string; bytes: Uint8Array; image: Image; sha: { want: string | null; got: string } | null; error?: string; origin: string };
type Phase = { at: 'idle' } | { at: 'busy'; step: string; frac?: number } | { at: 'staged'; r: StageResult } | { at: 'done'; text: string; ok: boolean } | { at: 'failed'; text: string };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const close = () => useDev.getState().set({ fwUpdate: false });

async function fromRelease(rel: Release, model: Model): Promise<Loaded | string> {
  const asset = pickAsset(rel, model);
  if (!asset) return `${rel.tag} has no OpenOSC-Firmware-${model}.OSC`;
  const bytes = new Uint8Array(await bridge()!.download(asset.browser_download_url));
  const want = expectedSha(rel, asset), got = await sha256Hex(bytes);
  return { name: asset.name, bytes, image: parseImage(bytes), sha: { want: 'sha' in want ? want.sha : null, got }, error: 'error' in want ? want.error : undefined, origin: `${rel.name}${rel.prerelease ? ' (pre-release)' : ''}` };
}

export function FirmwareUpdate() {
  if (!bridge()) return <BrowserOnly />;
  return <Updater />;
}

// The image to install: a release (downloaded and checksummed in main) or a local file.
function useSource() {
  const [releases, setReleases] = useState<Release[] | null>(null);
  const [tag, setTag] = useState('');
  const [file, setFile] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState('');
  const [trusted, setTrusted] = useState(false);
  const take = (t: string, f: Loaded | null, note: string) => { setTag(t); setFile(f); setTrusted(false); setLoading(note); };
  const choose = async (rel: Release) => {
    take(rel.tag, null, `Downloading ${rel.tag}…`);
    try {
      const f = await fromRelease(rel, useDev.getState().model);
      if (typeof f === 'string') setLoading(f); else take(rel.tag, f, '');
    } catch (e) { setLoading(`Download failed: ${errText(e)}`); }
  };
  const openLocal = async () => {
    const f = await bridge()!.openLocal().catch((e) => { setLoading(`Open failed: ${errText(e)}`); return null; });
    if (f) take('', { name: f.name, bytes: new Uint8Array(f.bytes), image: parseImage(new Uint8Array(f.bytes)), sha: null, origin: 'Local file' }, '');
  };
  useEffect(() => {
    bridge()!.releases().then((r) => { setReleases(r); const d = defaultRelease(r); if (d) void choose(d); }, (e) => setLoading(`Release list failed: ${errText(e)}`));
  }, []);
  return { releases, tag, file, loading, trusted, setTrusted, choose, openLocal };
}

const checkText = (r: { fw: string; ok: boolean }, version: string) =>
  r.ok ? `OpenOSC ${r.fw} is running.`
    : r.fw ? `The device reports ${r.fw}, the image carries ${version}.`
      : 'The device did not answer. Check the USB cable and that the firmware has started.';

// assess() plus what only the view knows: a download without a checksum, a running Bode sweep.
function gate(file: Loaded, model: Model, fw: string | undefined, trusted: boolean, bodeRunning: boolean) {
  const v = assess({ image: file.image, model, newerOrSame: !fw || fwAtLeast(file.image.version, fw), sha: file.sha, trusted });
  const extra = [file.error, bodeRunning ? 'A Bode sweep is running: stop it first' : undefined].filter((b): b is string => !!b);
  return { warnings: v.warnings, blockers: [...extra, ...v.blockers] };
}

function Updater() {
  const { model, idn, link, unsaved, bodeRunning } = useDev(useShallow((s) => ({ model: s.model, idn: s.idn, link: s.link, unsaved: unsavedData(s), bodeRunning: s.bode.running })));
  const src = useSource(), file = src.file;
  const [discard, setDiscard] = useState(false);
  const [path, setPath] = useState<'A' | 'B' | null>(null);
  const [phase, setPhase] = useState<Phase>({ at: 'idle' });
  useEffect(() => { if (useDev.getState().link === 'connected') probePath().then(setPath, () => setPath('B')); }, []);

  const verdict = file && gate(file, model, idn?.fw, src.trusted, bodeRunning);
  const busy = phase.at === 'busy';
  const ready = !!verdict && !verdict.blockers.length && link === 'connected' && !!path && (!unsaved || discard) && phase.at === 'idle';

  const progress = (step: string, done?: number, total?: number) => setPhase({ at: 'busy', step, frac: total ? done! / total : undefined });
  const check = async () => {
    if (!file) return;
    setPhase({ at: 'busy', step: 'Reconnecting' });
    const r = await reconnectAndCheck(file.image.version);
    setPhase({ at: 'done', ok: r.ok, text: checkText(r, file.image.version) });
  };
  const install = async () => {
    const name = deviceName(file!.name);
    try {
      if (path === 'A') { await installA(name, file!.bytes, progress); await check(); }
      else setPhase({ at: 'staged', r: await stageB(name, file!.bytes, progress) });
    } catch (e) { setPhase({ at: 'failed', text: errText(e) }); }
  };

  return (
    <Shell busy={busy}>
      <ReleasePicker src={src} busy={busy} />
      {file && <Summary file={file} model={model} fw={idn?.fw} path={path} warnings={verdict!.warnings} blockers={verdict!.blockers} />}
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

// Stable releases; pre-releases only on request, clearly marked, never preselected.
function ReleasePicker({ src, busy }: { src: ReturnType<typeof useSource>; busy: boolean }) {
  const [pre, setPre] = useState(false);
  const { releases, tag, loading } = src;
  const shown = (releases ?? []).filter((r) => pre || !r.prerelease || r.tag === tag);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Release" value={tag} disabled={busy || !releases} onChange={(e) => { const r = releases!.find((x) => x.tag === e.target.value); if (r) void src.choose(r); }} className="min-w-56 flex-1 rounded-md border border-border bg-canvas px-2 py-1.5 font-mono text-xs text-fg">
          <option value="" disabled>{releases ? 'Choose a release' : 'Loading releases…'}</option>
          {shown.map((r) => <option key={r.tag} value={r.tag}>{r.name}{r.prerelease ? ' · Pre-release' : ''} · {r.published_at.slice(0, 10)}</option>)}
        </select>
        <label className="flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" checked={pre} onChange={(e) => setPre(e.target.checked)} disabled={busy} /> Show pre-releases</label>
        <Btn onClick={() => void src.openLocal()} disabled={busy}><FolderOpen size={13} /> Open local .OSC</Btn>
      </div>
      {loading && <p className="flex items-center gap-2 text-xs text-muted">{loading.endsWith('…') && <Loader2 size={13} className="animate-spin" />}{loading}</p>}
    </>
  );
}

function Summary({ file, model, fw, path, warnings, blockers }: { file: Loaded; model: string; fw?: string; path: 'A' | 'B' | null; warnings: string[]; blockers: string[] }) {
  const sha = file.sha;
  return (
    <div className="space-y-1 rounded-md border border-border bg-canvas p-3 text-xs">
      <div className="font-mono font-semibold">{file.name}</div>
      <div className="text-muted">{file.origin} · {(file.bytes.length / 1024).toFixed(0)} KiB · version {file.image.version || '?'} · for {file.image.board ?? '?'} (device: {model}, OpenOSC {fw ?? '?'})</div>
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
