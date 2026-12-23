// "A new version of the app": the check at start shows a small note; the dialog has the three steps, each one the
// user's own click: check, download, install (issue #179). Nothing is downloaded or installed on its own.
import { CircleCheck, Download, ExternalLink, Loader2, RefreshCw, TriangleAlert, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { autoCheck, installBlocker, setAutoCheck, updateBridge, type AppCheck, type AppOffer } from '../io/appUpdate';
import { unsavedData, useDev } from '../store';
import { Btn, Modal, Toast, Toggle } from '../ui';

const RELEASES_PAGE = 'https://github.com/larszu/lz-openosc-desk/releases';
const START_DELAY = 5000; // after the start: the connection comes first
const errText = (e: unknown) => (e instanceof Error ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(e));
const mb = (n: number) => `${(n / 1e6).toFixed(0)} MB`;
const setOpen = (appUpdate: boolean) => useDev.getState().set({ appUpdate });

const KIND: Record<AppOffer['kind'], string> = { dmg: 'macOS disk image', setup: 'Windows installer', portable: 'Windows portable', appimage: 'Linux AppImage', deb: 'Linux package (.deb)' };
// What Install does, per package: said before the click.
const HOW: Record<AppOffer['kind'], string> = {
  dmg: 'The app closes and the disk image opens. Drag LZ OpenOSC Desk into Applications and replace the old one. The app is not signed: on the first start right-click it, then Open.',
  setup: 'The app closes and the installer starts. It is not signed: SmartScreen asks once (More info, Run anyway).',
  portable: 'The app shows the new file in its folder. Close the app and use the new file instead of the old one.',
  appimage: 'The app shows the new file in its folder. Close the app and use the new file instead of the old one.',
  deb: 'Your package manager opens with the file. After it has finished, restart the app.',
};
const LABEL: Record<AppOffer['install'], string> = { open: 'Install', show: 'Show file' };

type Phase = { at: 'idle' } | { at: 'checking' } | { at: 'loading'; frac: number } | { at: 'handed'; text: string } | { at: 'failed'; text: string };

export function AppUpdate() {
  const open = useDev((s) => s.appUpdate);
  const [found, setFound] = useState<AppCheck | null>(null);
  const [note, setNote] = useState(false);
  const [phase, setPhase] = useState<Phase>({ at: 'idle' });
  const bridge = updateBridge();

  // An offline start says nothing: only a check the user asked for reports its failure.
  useEffect(() => {
    if (!bridge || !autoCheck()) return;
    const timer = setTimeout(() => void bridge.check(true).then((r) => { setFound(r); setNote(!!r.offer); }, () => {}), START_DELAY);
    return () => clearTimeout(timer);
  }, [bridge]);
  useEffect(() => bridge?.onProgress((p) => setPhase((was) => (was.at === 'loading' ? { at: 'loading', frac: p.done / p.total } : was))), [bridge]);

  if (!bridge) return null;
  const step = async (first: Phase, run: () => Promise<Phase>) => {
    setPhase(first);
    setPhase(await run().catch((e: unknown): Phase => ({ at: 'failed', text: errText(e) })));
  };
  const check = () => step({ at: 'checking' }, async () => { setFound(await bridge.check(false)); return { at: 'idle' }; });
  const setFile = (file: string | null) => setFound((f) => (f?.offer ? { ...f, offer: { ...f.offer, file } } : f));
  const download = () => step({ at: 'loading', frac: 0 }, async () => {
    setFile(await bridge.download());
    return { at: 'idle' };
  });
  const install = () => step({ at: 'idle' }, async () => {
    const stop = installBlocker(useDev.getState());
    if (stop) throw new Error(stop);
    const r = await bridge.install();
    if (!r.file) {
      setFile(null);
      throw new Error('The downloaded file is missing or was changed. Download it again.');
    }
    return { at: 'handed', text: r.opened ? 'Handed to the system.' : `The new version is here: ${r.file}` };
  });

  if (open) return <Dialog found={found} phase={phase} onCheck={() => void check()} onDownload={() => void download()} onCancel={() => void bridge.cancel()} onInstall={() => void install()} />;
  if (!note || !found?.offer) return null;
  return (
    <Toast>
      <p>LZ OpenOSC Desk {found.offer.version} is available. You have {found.current}.</p>
      <div className="flex gap-2">
        <Btn tone="accent" onClick={() => { setNote(false); setOpen(true); }}>Details</Btn>
        <Btn onClick={() => setNote(false)}>Later</Btn>
      </div>
    </Toast>
  );
}

function Dialog({ found, phase, onCheck, onDownload, onCancel, onInstall }: {
  found: AppCheck | null; phase: Phase; onCheck: () => void; onDownload: () => void; onCancel: () => void; onInstall: () => void;
}) {
  const [auto, setAuto] = useState(autoCheck);
  const busy = phase.at === 'checking' || phase.at === 'loading';
  useEffect(() => { if (!found) onCheck(); }, []); // opened from the menu: the click asked for the check
  return (
    <Modal onClose={() => setOpen(false)} labelledBy="app-update-title" className="w-[560px] max-w-full gap-3 border-border p-5 text-sm">
      <div className="flex items-center justify-between">
        <h2 id="app-update-title" className="flex items-center gap-2 text-sm font-semibold"><RefreshCw size={16} className="text-accent" /> App update</h2>
        <button aria-label="Close" onClick={() => setOpen(false)} className="text-muted hover:text-fg"><X size={16} /></button>
      </div>
      {found?.offer ? <Offer offer={found.offer} current={found.current} /> : found && <UpToDate found={found} />}
      <PhaseLine phase={phase} />
      {found?.offer?.file && <BeforeInstall offer={found.offer} />}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Toggle label="Check at start" on={auto} onChange={(on) => { setAutoCheck(on); setAuto(on); }} />
        <div className="flex gap-2">
          {phase.at === 'loading' ? <Btn onClick={onCancel}>Cancel download</Btn> : <Btn onClick={onCheck} disabled={busy}>Check again</Btn>}
          {found?.offer && <Step offer={found.offer} busy={busy} onDownload={onDownload} onInstall={onInstall} />}
        </div>
      </div>
    </Modal>
  );
}

function Step({ offer, busy, onDownload, onInstall }: { offer: AppOffer; busy: boolean; onDownload: () => void; onInstall: () => void }) {
  const stop = useDev(installBlocker);
  if (offer.file) return <Btn tone="accent" onClick={onInstall} disabled={busy || !!stop} title={stop ?? undefined}>{LABEL[offer.install]}</Btn>;
  return <Btn tone="accent" onClick={onDownload} disabled={busy || !offer.sha}><Download size={13} /> Download ({mb(offer.size)})</Btn>;
}

function Offer({ offer, current }: { offer: AppOffer; current: string }) {
  return (
    <div className="space-y-2 text-xs">
      <p className="text-sm">Version <b>{offer.version}</b> is available. You have {current}.</p>
      <p className="text-muted">Released {offer.published.slice(0, 10)} · stable · {KIND[offer.kind]}, {offer.arch} · {mb(offer.size)}</p>
      {offer.notes.trim() && <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded border border-border bg-canvas p-2 font-sans">{offer.notes.trim()}</pre>}
      <p className="text-muted">
        {offer.sha
          ? 'The app checks the download against the SHA-256 GitHub lists for this release. The packages are not signed.'
          : 'This release lists no SHA-256 for the package, so the app does not download it.'}{' '}
        <ReleasePage href={offer.page} />
      </p>
    </div>
  );
}

// A release can lack a system's package (its build did not run): then say so, not "up to date".
function UpToDate({ found }: { found: AppCheck }) {
  if (!found.newest) return <p className="flex items-center gap-2 text-xs"><CircleCheck size={14} className="text-success" /> You have the newest version, {found.current}.</p>;
  return <p className="text-xs">Version {found.newest} is released, but without a package for this system. You keep {found.current}. <ReleasePage href={RELEASES_PAGE} /></p>;
}

const ReleasePage = ({ href }: { href: string }) => (
  <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-accent hover:underline">Release page <ExternalLink size={12} /></a>
);

function BeforeInstall({ offer }: { offer: AppOffer }) {
  const stop = useDev(installBlocker), unsaved = useDev(unsavedData);
  return (
    <div className="space-y-1 rounded-md border border-border bg-canvas p-3 text-xs">
      <p className="flex items-center gap-1.5 text-success"><CircleCheck size={13} /> Downloaded and verified.</p>
      <p>{HOW[offer.kind]}</p>
      {offer.quits && unsaved && <p className="text-amber">Export your DMM log or Bode result first.</p>}
      {stop && <p className="text-amber">{stop}.</p>}
    </div>
  );
}

function PhaseLine({ phase }: { phase: Phase }) {
  if (phase.at === 'idle') return null;
  if (phase.at === 'failed') return <p role="alert" className="flex items-start gap-1.5 text-xs text-danger"><TriangleAlert size={13} className="mt-px shrink-0" /> {phase.text}</p>;
  if (phase.at === 'handed') return <p role="status" className="text-xs break-all">{phase.text}</p>;
  const pct = phase.at === 'loading' ? Math.round(phase.frac * 100) : null;
  return (
    <div className="space-y-1.5 text-xs">
      <p className="flex items-center gap-2"><Loader2 size={13} className="animate-spin text-accent" /> {pct === null ? 'Checking…' : `Downloading · ${pct} %`}</p>
      {pct !== null && <div className="h-1.5 overflow-hidden rounded bg-surface"><div className="h-full bg-accent" style={{ width: `${pct}%` }} /></div>}
    </div>
  );
}
