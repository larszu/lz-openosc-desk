// Games dialog (issue #89): the Retro-Go library on the Recovery USB drive, with builds from
// bve/OpenOSC-RetroGo and the user's fork larszu/OpenOSC-RetroGo. A dialog, not a Mode tab: Recovery drops
// the SCPI link and the app falls back to the connect screen, where a tab would vanish. The build offered
// first carries the OpenOSC version the device runs. Cores come from the chosen build (checksummed); ROMs
// and BIOS only from the user's own files. The combined firmware (.osc) goes through the firmware dialog.
import { clsx } from 'clsx';
import { Archive, ArchiveRestore, CircleCheck, Cpu, Download, ExternalLink, FilePlus, HardDrive, Joystick, Loader2, RotateCcw, ShieldAlert, TriangleAlert, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { installBoard, versionAtLeast } from '../caps';
import * as io from '../io';
import { downloadImage, gamesBridge, installCore, type Drive, type GamesBuild } from '../io/games';
import {
  BIOS, biosCheck, libraryStatus, loadRetroGo, pickBuild, retroGoBuilds, retroGoImageName, retroGoState, romFiles, romProblems, SOURCE_LABEL, type LibraryStatus,
} from '../games/library';
import { useDev } from '../store';
import { Btn } from '../ui';

const RELEASES_PAGE = 'https://github.com/bve/OpenOSC-RetroGo/releases';
const FORK_PAGE = 'https://github.com/larszu/OpenOSC-RetroGo/releases';
const DRIVE_POLL_MS = 2000;

type Note = { text: string; tone: 'ok' | 'bad' | 'busy' } | null;
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const close = () => useDev.getState().set({ games: false });
const kib = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KiB`);

export function Games() {
  return (
    <Frame>
      <BuildNote />
      {gamesBridge() ? <Library /> : <BrowserOnly />}
      <StartSteps />
    </Frame>
  );
}

// The drive is polled while the dialog is open: it appears when the device enters Recovery.
function useDrive() {
  const [drive, setDrive] = useState<Drive | null | undefined>(undefined);
  const refresh = () => gamesBridge()!.drive().then(setDrive, () => setDrive(null));
  useEffect(() => {
    void refresh();
    const t = setInterval(() => void refresh(), DRIVE_POLL_MS);
    return () => clearInterval(t);
  }, []);
  return { drive, refresh };
}

// Both sources' builds, newest OpenOSC first; the list of a source that failed says so, an empty one not.
type Builds = { builds: GamesBuild[]; errors: string[] };
function useBuilds() {
  const [got, setGot] = useState<Builds | string | null>(null);
  useEffect(() => {
    gamesBridge()!.releases().then(
      (r) => setGot({ builds: retroGoBuilds(r.releases), errors: Object.entries(r.errors).map(([k, e]) => `${SOURCE_LABEL[k as keyof typeof SOURCE_LABEL]}: ${e}`) }),
      (e) => setGot(`Release list failed: ${errText(e)}`),
    );
  }, []);
  return got;
}

function Library() {
  const { drive, refresh } = useDrive();
  const got = useBuilds();
  const fw = useDev((s) => (s.idn ? s.caps.install?.version : undefined));
  const [chosen, setChosen] = useState<string | null>(null); // source + tag; null: the one pickBuild offers
  const [note, setNote] = useState<Note>(null);
  const [busy, setBusy] = useState(false);
  // One drive action at a time; each ends with a fresh listing.
  const act = async (step: string, fn: () => Promise<string | null>) => {
    setBusy(true); setNote({ text: step, tone: 'busy' });
    try { const t = await fn(); setNote(t ? { text: t, tone: 'ok' } : null); } catch (e) { setNote({ text: errText(e), tone: 'bad' }); }
    setBusy(false); void refresh();
  };
  const builds = typeof got === 'object' && got ? got.builds : [];
  const offered = pickBuild(builds, fw);
  const build = builds.find((b) => `${b.source} ${b.tag}` === chosen) ?? offered?.build ?? null;
  const status = drive ? libraryStatus(drive.listing) : null;
  return (
    <>
      <DriveCard drive={drive} />
      <FirmwareSteps builds={builds} build={build} choose={setChosen} busy={busy} act={act} />
      {typeof got === 'string' && <p className="text-xs text-danger">{got}</p>}
      {typeof got === 'object' && got?.errors.map((e) => <p key={e} className="text-xs text-amber">{e}</p>)}
      {drive && status && (
        <>
          <CoreList status={status} rel={build} busy={busy} act={act} />
          <UserFiles drive={drive} status={status} busy={busy} act={act} />
          <Saves drive={drive} busy={busy} act={act} />
        </>
      )}
      {note && <NoteLine note={note} />}
    </>
  );
}

type Act = (step: string, fn: () => Promise<string | null>) => Promise<void>;

function DriveCard({ drive }: { drive: Drive | null | undefined }) {
  const link = useDev((s) => s.link);
  return (
    <Card title="Recovery drive" icon={<HardDrive size={14} />}>
      {drive === undefined ? <p className="text-muted">Looking for the drive…</p>
        : drive ? (
          <p>Mounted at <span className="font-mono">{drive.volume}</span>. Retro-Go library: {drive.games ? <span className="text-success">present (openosc/games)</span> : <span className="text-muted">unknown (no openosc/games yet)</span>}</p>
        ) : (
          <div className="space-y-2">
            <p className="text-muted">No drive with an openosc folder is mounted.</p>
            {link === 'connected'
              ? <Btn onClick={() => void io.rebootToRecovery()}><RotateCcw size={13} /> Reboot to Recovery</Btn>
              : <p>Hold <b>F2</b> at power-on for Recovery; its USB drive then appears on this computer.</p>}
          </div>
        )}
      <p className="text-muted">SCPI reports only the OpenOSC version, the same with or without Retro-Go: what this app installed (below) and the folder on the drive are the only signs.</p>
    </Card>
  );
}

const buildLabel = (b: GamesBuild) => `OpenOSC ${b.openosc} · Retro-Go ${b.retrogo} · ${b.source === 'lz' ? 'your fork' : 'bve'}`;
const keyOf = (b: GamesBuild) => `${b.source} ${b.tag}`;

// The device's firmware against the build: what it runs (*IDN?), whether this app put a Retro-Go build
// on it and whether the device still runs that version.
function DeviceMatch({ build, builds }: { build: GamesBuild | null; builds: GamesBuild[] }) {
  const idn = useDev((s) => s.idn), fw = useDev((s) => s.caps.install?.version);
  const link = useDev((s) => s.link);
  if (!idn || !fw) return <p className="text-muted">Connect the device to read its firmware version; the build offered is then the one for it.</p>;
  const record = loadRetroGo(idn.serial), state = retroGoState(record, idn);
  return (
    <div className="space-y-1">
      <p>Device{link === 'connected' ? '' : ' (last connected)'}: <span className="font-mono text-fg">OpenOSC {fw}</span></p>
      {state === 'match' && record && <p className="text-success">Retro-Go build {record.tag} ({record.source === 'lz' ? 'your fork' : 'bve'}) installed by this app matches the device firmware.</p>}
      {state === 'replaced' && record && <p className="text-amber">This app installed Retro-Go {record.tag} for OpenOSC {record.openosc}; the device now reports {fw}. Another firmware went on since: install a build for {fw} to play again.</p>}
      {state === 'unknown' && <p className="text-muted">No Retro-Go install by this app is known for this device.</p>}
      {build && (build.openosc === fw
        ? <p className="text-success">The chosen build carries OpenOSC {fw}, the version the device runs.</p>
        : <p className="text-amber">The chosen build carries OpenOSC {build.openosc}, not {fw}: installing it {versionAtLeast(build.openosc, fw) ? 'updates' : 'downgrades'} the firmware.{builds.some((b) => b.openosc === fw) ? '' : ` No build for ${fw} is published yet.`}</p>)}
    </div>
  );
}

// The image is downloaded and checksummed here, then handed to the firmware dialog, which runs its
// own checks (board, header, SHA-256) and the install. A local file takes the dialog's Open local .OSC.
function FirmwareSteps({ builds, build, choose, busy, act }: { builds: GamesBuild[]; build: GamesBuild | null; choose: (k: string) => void; busy: boolean; act: Act }) {
  const board = useDev((s) => installBoard(s.caps));
  const name = retroGoImageName(board);
  const openUpdate = () => useDev.getState().set({ games: false, fwUpdate: true });
  const download = () => void act(`Downloading and checking ${name}…`, async () => {
    const fwPreset = await downloadImage(build!, board);
    useDev.getState().set({ games: false, fwUpdate: true, fwPreset });
    return null;
  });
  return (
    <Card title="Install the Retro-Go firmware" icon={<Cpu size={14} />}>
      <DeviceMatch build={build} builds={builds} />
      {builds.length ? (
        <label className="flex flex-wrap items-center gap-2">
          <span className="text-muted">Build</span>
          <select value={build ? keyOf(build) : ''} onChange={(e) => choose(e.target.value)} disabled={busy} className="rounded-md border border-border bg-canvas px-2 py-1 text-xs text-fg">
            {builds.map((b) => <option key={keyOf(b)} value={keyOf(b)}>{buildLabel(b)}</option>)}
          </select>
          {build && <a href={build.html_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">release <ExternalLink size={12} /></a>}
        </label>
      ) : <p className="text-muted">No Retro-Go build is published yet (bve/OpenOSC-RetroGo, larszu/OpenOSC-RetroGo).</p>}
      {build?.source === 'lz' && <p className="text-amber">A build of your fork: not tested on hardware.</p>}
      <p>The firmware update dialog installs <span className="font-mono">{name}</span>: downloaded from the chosen build and checked against its SHA256SUMS, or a local copy through <b>Open local .OSC</b>.</p>
      <div className="flex flex-wrap gap-2">
        <Btn onClick={download} disabled={busy || !build}><Download size={13} /> Download and install…</Btn>
        <Btn onClick={openUpdate} disabled={busy}><Cpu size={13} /> Update firmware…</Btn>
      </div>
    </Card>
  );
}

// The cores of the chosen build: a core must come from the Retro-Go version of the firmware it runs on.
function CoreList({ status, rel, busy, act }: { status: LibraryStatus; rel: GamesBuild | null; busy: boolean; act: Act }) {
  const install = (id: string) => void act(`Downloading and checking ${id}.rgc…`, async () => {
    const r = await installCore(rel!, id);
    return `${r.name} installed (${kib(r.size)}, SHA-256 matches the release)`;
  });
  return (
    <Card title={`Cores${rel ? ` · Retro-Go ${rel.retrogo} (${rel.tag})` : ''}`} icon={<Download size={14} />}>
      <div className="divide-y divide-border">
        {status.systems.map(({ core, installed, roms }) => (
          <div key={core.id} className="flex items-center gap-2 py-1">
            <span className="w-20 font-mono">{core.id}.rgc</span>
            <span className="min-w-0 flex-1 truncate" title={core.exts.join(' ')}>{core.systems} <span className="text-muted">· {core.exts.join(' ')}</span></span>
            <span className="text-muted">{roms ? `${roms} ROM${roms > 1 ? 's' : ''}` : ''}</span>
            {installed && <CircleCheck size={13} className="text-success" aria-label="installed" />}
            <Btn onClick={() => install(core.id)} disabled={busy || !rel}>{installed ? 'Reinstall' : 'Install'}</Btn>
          </div>
        ))}
      </div>
    </Card>
  );
}

function UserFiles({ drive, status, busy, act }: { drive: Drive; status: LibraryStatus; busy: boolean; act: Act }) {
  const add = (kind: 'roms' | 'bios') => void act(`Copying your ${kind === 'roms' ? 'ROM' : 'BIOS'} files…`, async () => {
    const r = await gamesBridge()!.addFiles(kind);
    if (!r.copied.length && !r.refused.length) return null;
    const refused = r.refused.map((f) => `${f.name}: ${f.why}`).join('; ');
    if (refused) throw new Error(`${r.copied.length} copied, refused: ${refused}`);
    return `${r.copied.length} file${r.copied.length > 1 ? 's' : ''} copied and verified`;
  });
  const romIssues = romFiles(drive.listing.roms).flatMap((r) => romProblems(r.name, r.size).map((p) => `${r.name}: ${p}`));
  const biosIssues = drive.listing.bios.filter((b) => !b.dir).flatMap((b) => { const c = biosCheck(b.name, b.size); return c.ok ? [] : [c.why]; });
  return (
    <Card title="Your ROM and BIOS files" icon={<FilePlus size={14} />}>
      <p className="text-amber">Only files you own: the app never downloads or links ROMs or BIOS images.</p>
      <div className="flex flex-wrap gap-2">
        <Btn onClick={() => add('roms')} disabled={busy}><FilePlus size={13} /> Add ROM files…</Btn>
        <Btn onClick={() => add('bios')} disabled={busy}><FilePlus size={13} /> Add BIOS files…</Btn>
        <span className="self-center text-muted">{romFiles(drive.listing.roms).length} in roms, {drive.listing.bios.length} in bios</span>
      </div>
      <BiosTable status={status} />
      <Issues items={[...romIssues, ...biosIssues, ...status.orphanRoms.map((n) => `${n}: no installed core opens it`)]} />
    </Card>
  );
}

// The BIOS sets of the installed cores, file by file. BIOS names and sizes must match exactly.
function BiosTable({ status }: { status: LibraryStatus }) {
  const needed = status.bios.filter((b) => b.needed);
  if (!needed.length) return <p className="text-muted">No installed core needs a BIOS. CPC, ColecoVision (sms), MSX and Videopac do: {BIOS.length} sets in all.</p>;
  return (
    <div className="space-y-1">
      {needed.map((b) => (
        <div key={b.set.system}>
          <span className={b.complete ? 'text-success' : 'text-amber'}>{b.set.system}</span>
          {b.set.note && <span className="text-muted"> ({b.set.note})</span>}:{' '}
          {b.files.map((f) => <span key={f.name} className={clsx('mr-2 font-mono', f.state === 'ok' ? 'text-fg' : 'text-danger')} title={f.state}>{f.name} {kib(f.size)}{f.state !== 'ok' && ` · ${f.state}`}</span>)}
        </div>
      ))}
    </div>
  );
}

function Saves({ drive, busy, act }: { drive: Drive; busy: boolean; act: Act }) {
  const saved = (r: { dir: string; files: number; bytes: number } | null, verb: string) => (r ? `${r.files} files (${kib(r.bytes)}) ${verb} ${r.dir}` : null);
  const backup = () => void act('Backing up saves and controls…', async () => saved(await gamesBridge()!.backup(), 'copied to'));
  const restore = () => {
    if (!confirm('Restore a backup onto the drive? Saves and button mappings with the same names are overwritten.')) return;
    void act('Restoring saves and controls…', async () => saved(await gamesBridge()!.restore(), 'restored from'));
  };
  const n = drive.listing.saves.length + drive.listing.controls.length;
  return (
    <Card title="Saves and button mappings" icon={<Archive size={14} />}>
      <p className="text-muted">openosc/games/saves and /controls: {n ? `${n} entries` : 'empty or not made yet'}.</p>
      <div className="flex flex-wrap gap-2">
        <Btn onClick={backup} disabled={busy || !drive.games}><Archive size={13} /> Back up…</Btn>
        <Btn onClick={restore} disabled={busy}><ArchiveRestore size={13} /> Restore…</Btn>
      </div>
    </Card>
  );
}

const CONTROLS: [string, string][] = [
  ['D-pad', 'Move'], ['F1 / F2', 'Start / Select (Mega Drive: C / Start)'], ['F3 / F4', 'A / B'],
  ['MENU, hold 0.5 s', 'Pause menu'], ['Power, hold 2 s', 'Save and shut down'],
  ['F3 in the library', 'Edit the button mapping'], ['F4 in the library', 'Back to OpenOSC'],
];

function StartSteps() {
  return (
    <Card title="Start games" icon={<Joystick size={14} />}>
      <ol className="list-decimal space-y-0.5 pl-5">
        <li>Eject the drive and switch the device off.</li>
        <li>Hold <b>F4</b> while you power on; release it when the library appears (<b>F2</b> opens Recovery and wins when both are held).</li>
        <li>Pick a game with the d-pad and press <b>F1</b>. With two cores for a file, choose with Up/Down and F1.</li>
      </ol>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        {CONTROLS.map(([k, v]) => <div key={k} className="contents"><dt className="font-mono text-muted">{k}</dt><dd>{v}</dd></div>)}
      </dl>
      <p className="text-muted">Starting a game from the app would need a firmware change (a boot flag like Recovery's SYST:REC:INST).</p>
    </Card>
  );
}

function BuildNote() {
  return (
    <p className="flex gap-2 rounded-md border border-amber/40 bg-amber/10 p-2.5 text-xs text-amber">
      <ShieldAlert size={14} className="mt-0.5 shrink-0" />
      <span>A Retro-Go build is OpenOSC with Retro-Go linked in, one OpenOSC version per build (in its name). Installing it replaces the device's firmware with that version; a build older than the device's takes away what came after. Install a regular release again to leave Retro-Go.</span>
    </p>
  );
}

function NoteLine({ note }: { note: NonNullable<Note> }) {
  const icon = note.tone === 'busy' ? <Loader2 size={13} className="animate-spin" /> : note.tone === 'ok' ? <CircleCheck size={13} /> : <TriangleAlert size={13} />;
  return <p className={clsx('flex items-start gap-2 text-xs', note.tone === 'bad' ? 'text-danger' : note.tone === 'ok' ? 'text-success' : 'text-muted')}><span className="mt-0.5 shrink-0">{icon}</span> {note.text}</p>;
}

function Issues({ items }: { items: string[] }) {
  if (!items.length) return null;
  return <ul className="space-y-0.5 text-amber">{items.map((t) => <li key={t} className="flex items-start gap-1.5"><TriangleAlert size={12} className="mt-0.5 shrink-0" /> {t}</li>)}</ul>;
}

function Card({ title, icon, children }: { title: string; icon: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="space-y-2 rounded-md border border-border bg-canvas p-3 text-xs">
      <h3 className="flex items-center gap-1.5 font-semibold"><span className="text-accent">{icon}</span> {title}</h3>
      {children}
    </section>
  );
}

// The browser / PWA build reaches no drive: the release page and the folder layout to copy by hand.
function BrowserOnly() {
  return (
    <Card title="Library" icon={<HardDrive size={14} />}>
      <p>Managing the library from the app needs the desktop version (LZ OpenOSC Desk). By hand: copy <span className="font-mono">.rgc</span> cores to <span className="font-mono">openosc/games/cores</span>, your ROMs to <span className="font-mono">/roms</span> and BIOS files to <span className="font-mono">/bios</span> on the Recovery drive.</p>
      <div className="flex flex-wrap gap-3">
        <a href={RELEASES_PAGE} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-accent hover:underline"><ExternalLink size={13} /> bve/OpenOSC-RetroGo releases</a>
        <a href={FORK_PAGE} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-accent hover:underline"><ExternalLink size={13} /> larszu/OpenOSC-RetroGo releases</a>
      </div>
    </Card>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-30 flex items-center justify-center bg-black/60 p-4" role="dialog" aria-labelledby="games-title">
      <div className="flex max-h-full w-[720px] max-w-full flex-col rounded-lg border border-border bg-panel">
        <header className="flex items-center justify-between border-b border-border px-5 py-3">
          <h2 id="games-title" className="flex items-center gap-2 text-sm font-semibold"><Joystick size={16} className="text-accent" /> Games (Retro-Go)</h2>
          <button aria-label="Close" onClick={close} className="text-muted hover:text-fg"><X size={16} /></button>
        </header>
        <div className="min-h-0 space-y-3 overflow-auto p-5">{children}</div>
      </div>
    </div>
  );
}
