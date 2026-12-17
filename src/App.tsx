import { clsx } from 'clsx';
import {
  Activity, AudioWaveform, Binary, Bot, Camera, Cpu, Gamepad2, Joystick, ChartSpline, Check, CircleCheckBig, Download, Gauge, Info, Loader2, Lock, LockOpen, LogOut,
  Bluetooth, FolderOpen, Heart, Languages, MoreVertical, Palette, RefreshCw, RotateCcw, Ruler, ShieldAlert, SquareTerminal, TriangleAlert, Usb, Wifi, X,
} from 'lucide-react';
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { FW, fwHas, genSummary, workspaceBlocker, LINK_LABEL, MODELS, NO_BODE, reconnectMs, shownWorkspace, signalQuality, signalText, signalWarning, SWITCH_MS, WORKSPACES, type LinkKind, type Mode, type Workspace } from './device';
import * as io from './io';
import { choicesAt, here, linksAt, onModule } from './transports';
import { language, LANGUAGES, N_, setLanguage, t } from './i18n';
import { setWorkspace, THEMES, unsavedData, useDev } from './store';
import { setTheme } from './theme';
import { Btn, Menu, MenuItem, Modal, Seg } from './ui';
import { CalDialog } from './views/ScopeCal';
import version from '../VERSION?raw';
import { Dmm } from './views/Dmm';
import { DmmTest } from './views/DmmTest';
import { Scope } from './views/Scope';
import { ScopeDecoder } from './views/ScopeDecode';
import { Arbitrary } from './views/Arbitrary';
import { Generator } from './views/Generator';
import { Bode } from './views/Bode';
import { Impedance } from './views/BodeImpedance';
import { Decoder } from './views/Decoder';
import { Files } from './views/Files';
import { ProtocolPanel } from './views/ProtocolPanel';
import { RemotePanel } from './views/RemotePanel';
import { AgentBadge, AgentPanel } from './views/AgentPanel';
import { useAgent } from './mcp/state';
import './mcp/bridge';
import { FirmwareUpdate } from './views/FirmwareUpdate';
import { Games } from './views/Games';
import { offlineTabs } from './offline';

// A translated text with <b>…</b> and {name} markers, drawn with the bold and the given nodes in place.
function rich(text: string, parts: Record<string, ReactNode> = {}) {
  return text.split(/(<b>.*?<\/b>|\{\w+\})/).map((piece, i) => {
    const bold = piece.match(/^<b>(.*)<\/b>$/), slot = piece.match(/^\{(\w+)\}$/);
    return <Fragment key={i}>{bold ? <b>{bold[1]}</b> : slot && slot[1] in parts ? parts[slot[1]] : piece}</Fragment>;
  });
}

const TABS: { id: Mode; label: string; icon: React.ReactNode }[] = [
  { id: 'dmm', label: N_('Multimeter'), icon: <Gauge size={15} /> },
  { id: 'scope', label: N_('Oscilloscope'), icon: <Activity size={15} /> },
  { id: 'decode', label: 'Decoder', icon: <Binary size={15} /> },
  { id: 'gen', label: N_('Generator'), icon: <AudioWaveform size={15} /> },
  { id: 'bode', label: N_('Bode'), icon: <ChartSpline size={15} /> },
  { id: 'files', label: 'Files', icon: <FolderOpen size={15} /> },
];

// Every workspace id (device.ts WORKSPACES) has its body here; the icon shows in the workspace row.
const WORKSPACE_UI: Record<Workspace, { body: () => React.ReactNode; icon?: React.ReactNode }> = {
  live: { body: Dmm, icon: <Gauge size={13} /> },
  test: { body: DmmTest, icon: <CircleCheckBig size={13} /> },
  trace: { body: Scope, icon: <Activity size={13} /> },
  decoder: { body: ScopeDecoder, icon: <Binary size={13} /> },
  output: { body: Generator },
  arb: { body: Arbitrary },
  sweep: { body: Bode },
  impedance: { body: Impedance },
  decode: { body: Decoder },
  files: { body: Files },
};

// A workspace this meter can't open (AWG on a ZT702S) is never shown, even when it was saved.
const useShownWorkspace = () => useDev((s) =>
  shownWorkspace<Workspace>(WORKSPACES[s.mode].filter((w) => !workspaceBlocker(w.id, s.model, s.idn?.fw)), s.workspace[s.mode]));

export function App() {
  const link = useDev((s) => s.link);
  const offline = useDev((s) => s.offline);
  const fwUpdate = useDev((s) => s.fwUpdate);
  const games = useDev((s) => s.games);

  const tabs = offlineTabs(link, offline);
  // The firmware dialog sits at the same place in every shell: a device that leaves for Recovery
  // switches to the connect screen, and the dialog keeps its state across that.
  const shell = tabs === 'protocol' ? <OfflineShell /> : !tabs.length ? <ConnectScreen /> : <Live />;
  return <>{shell}<FwDialog /><ErrorToast /><UpdateToast />{fwUpdate && <FirmwareUpdate />}{games && <Games />}</>;
}

function Live() {
  const link = useDev((s) => s.link);
  const Body = WORKSPACE_UI[useShownWorkspace()].body;
  const shot = useDev((s) => s.shot);
  const lease = useDev((s) => s.lease);
  const consoleOpen = useDev((s) => s.console);
  const panelOpen = useDev((s) => s.panel);
  const agentOpen = useAgent((s) => s.open);

  return (
    <div className="flex h-dvh flex-col">
      <Header />
      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <WorkspaceRow />
          <main className="relative min-h-0 flex-1 overflow-auto p-4 [container:main/size]">
            <Body />
            {(link === 'switching' || link === 'reconnecting') && <SwitchingOverlay reconnecting={link === 'reconnecting'} />}
          </main>
        </div>
        {panelOpen && <RemotePanel />}
        {agentOpen && <AgentPanel />}
        {consoleOpen && <Console />}
      </div>
      <SignalWarning />
      <StatusBar />
      {shot && <ScreenshotDialog />}
      {lease === 'cal' && <CalDialog />}
    </div>
  );
}

function Header() {
  const { mode, remote, set, console: con, panel } = useDev(useShallow((s) => ({ mode: s.mode, remote: s.remote, set: s.set, console: s.console, panel: s.panel })));
  const gen = useDev((s) => s.gen);

  return (
    <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-panel px-4 py-2">
      <div className="flex items-center gap-2 font-semibold">
        <Activity size={18} className="text-accent" />
        <span>OpenOSC Panel</span>
      </div>

      <ModeTabs />

      <RecButton />
      <AgentBadge />

      {gen.out && mode !== 'gen' && (
        <button onClick={() => void io.setMode('gen')} className="flex items-center gap-1.5 rounded border border-success/40 px-2 py-0.5 font-mono text-xs text-success" title={t('Generator output is on')}>
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-success" />
          GEN {genSummary(gen)}
        </button>
      )}

      <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
        <span className="flex items-center gap-1.5 rounded border border-amber/40 px-2 py-0.5 text-xs font-medium text-amber" title={t('USB ground is tied to probe ground. Never measure mains while tethered.')}>
          <ShieldAlert size={13} /> <span className="whitespace-nowrap max-sm:hidden">{t('Not isolated')}</span>
        </span>
        <LinkStatus />
        <Btn active={remote} tone={remote ? 'amber' : 'neutral'} onClick={() => void io.setRemote(!remote)} title={t('SYST:REM — lock the device keys')}>
          {remote ? <Lock size={13} /> : <LockOpen size={13} />} {remote ? t('Remote') : t('Local')}
        </Btn>
        <Btn onClick={() => set({ shot: true })} title={t('Device screenshot (DISP:DATA?)')}><Camera size={14} /></Btn>
        <Btn active={panel} onClick={() => set({ panel: !panel })} title="Remote panel (SYST:KEY, DISP:DATA?)"><Gamepad2 size={14} /></Btn>
        <Btn active={con} onClick={() => set({ console: !con })} title={t('SCPI console')}><SquareTerminal size={14} /></Btn>
        <LanguagePicker />
        <ThemePicker />
        <MoreMenu />
      </div>
    </header>
  );
}

function ModeTabs() {
  const { mode, model, lease } = useDev(useShallow((s) => ({ mode: s.mode, model: s.model, lease: s.lease })));
  return (
    <nav className="flex rounded-lg border border-border bg-canvas p-0.5" aria-label={t('Instrument')}>
      {TABS.map((tab) => {
        const none = tab.id === 'bode' && !MODELS[model].bode;
        return (
          <button
            key={tab.id}
            onClick={() => void io.setMode(tab.id)}
            disabled={lease !== null || none}
            title={none ? NO_BODE : undefined}
            aria-current={mode === tab.id}
            aria-label={t(tab.label)}
            className={clsx(
              'flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40',
              mode === tab.id ? 'bg-accent text-on-accent' : 'text-muted hover:text-fg',
            )}
          >
            {tab.icon}
            <span className="max-sm:hidden">{t(tab.label)}</span>
          </button>
        );
      })}
    </nav>
  );
}

function LinkStatus() {
  const { link, idn, model, profile } = useDev(useShallow((s) => ({
    link: s.link, idn: s.idn, model: s.model, profile: s.par ? t('{profile} · parallel', { profile: s.profile }) : s.profile,
  })));
  const up = link === 'connected';
  return (
    <span className="flex items-center gap-1.5 text-xs">
      <span className={clsx('h-2 w-2 rounded-full', up ? 'bg-success' : 'animate-pulse bg-amber')} />
      <span className={up ? 'text-success' : 'text-amber'}>{up ? t('Connected') : t('Re-enumerating…')}</span>
      <span className="text-muted max-md:hidden" title={idn ? t('Serial {serial}', { serial: idn.serial }) : undefined}>{model} · OpenOSC {idn?.fw ?? '?'} · {profile}</span>
    </span>
  );
}

function MoreMenu() {
  const fw = useDev((s) => s.idn?.fw), lease = useDev((s) => s.lease), mode = useDev((s) => s.mode);
  const agentAvailable = useAgent((s) => s.available);
  return (
    <Menu id="more-menu" trigger={<MoreVertical size={14} />} title={t('More')} className="w-60 text-sm">
      <MenuItem onClick={() => void io.deviceInfo()}><Info size={14} /> {t('Device info & diagnostics')}</MenuItem>
      {agentAvailable && <MenuItem onClick={() => useAgent.setState((s) => ({ open: !s.open }))}><Bot size={14} /> Agent access (MCP)</MenuItem>}
      <MenuItem disabled={lease !== null} onClick={() => useDev.getState().set({ fwUpdate: true })}><Cpu size={14} /> Update firmware…</MenuItem>
      <MenuItem disabled={lease !== null} onClick={() => void io.rebootToRecovery()}><RotateCcw size={14} /> Reboot to Recovery (files)</MenuItem>
      <MenuItem onClick={() => useDev.getState().set({ games: true })}><Joystick size={14} /> Games (Retro-Go)…</MenuItem>
      {mode === 'scope' && (!fwHas(fw, 'cal')
        ? <MenuItem disabled><Ruler size={14} /> {t('Scope calibration: needs firmware {fw}', { fw: FW.cal })}</MenuItem>
        : <MenuItem disabled={lease !== null} onClick={() => void io.openCal()}><Ruler size={14} /> {t('Scope calibration')}</MenuItem>)}
      <MenuItem danger onClick={() => void io.disconnect()}><LogOut size={14} /> {t('Disconnect')}</MenuItem>
    </Menu>
  );
}

// The instrument's second row (views over the same profile and loop): shown only when there is a choice.
function WorkspaceRow() {
  const mode = useDev((s) => s.mode);
  const shown = useShownWorkspace();
  const locked = useDev((s) => s.lease !== null || s.link !== 'connected');
  const model = useDev((s) => s.model), fw = useDev((s) => s.idn?.fw);
  const list: readonly { id: Workspace; label: string }[] = WORKSPACES[mode];
  if (list.length < 2) return null;
  return (
    <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-border bg-panel px-4" aria-label={t('Workspace')}>
      {list.map((w) => (
        <button
          key={w.id}
          onClick={() => setWorkspace(mode, w.id)}
          disabled={locked || !!workspaceBlocker(w.id, model, fw)}
          title={workspaceBlocker(w.id, model, fw) ?? undefined}
          aria-current={shown === w.id}
          className={clsx(
            '-mb-px flex items-center gap-1.5 whitespace-nowrap border-b-2 px-3 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40',
            shown === w.id ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg',
          )}
        >
          {WORKSPACE_UI[w.id].icon}
          {t(w.label)}
        </button>
      ))}
    </nav>
  );
}

function ThemePicker() {
  const choice = useDev((s) => s.themeChoice);
  const items = [{ id: 'system', label: t('System'), kind: t('auto') } as const, ...THEMES.map((theme) => ({ ...theme, label: t(theme.label), kind: t(theme.kind) }))];
  return (
    <Menu id="theme-menu" trigger={<Palette size={14} />} title={t('Theme')} className="w-56 text-sm">
      {items.map((item) => (
        <MenuItem key={item.id} keepOpen onClick={() => setTheme(item.id)} pressed={item.id === choice}>
          <span data-swatch={item.id} className="h-4 w-4 shrink-0 rounded-full border border-muted" />
          <span className="flex-1">{item.label}</span>
          <span className="text-[11px] text-muted">{item.kind}</span>
          <Check size={14} className={item.id === choice ? 'text-accent' : 'invisible'} />
        </MenuItem>
      ))}
    </Menu>
  );
}

// Each language's name is in that language.
function LanguagePicker() {
  const choice = language();
  return (
    <Menu id="language-menu" trigger={<Languages size={14} />} title={t('Language')} className="w-48 text-sm">
      {LANGUAGES.map((item) => (
        <MenuItem key={item.id} keepOpen onClick={() => setLanguage(item.id)} pressed={item.id === choice} lang={item.id}>
          <span className="flex-1">{item.name}</span>
          <Check size={14} className={item.id === choice ? 'text-accent' : 'invisible'} />
        </MenuItem>
      ))}
    </Menu>
  );
}

// A DMM log, or a trigger waiting to start one, goes on in any other view: say so outside the multimeter's
// Live workspace (its own screen shows it), and lead back to it.
function RecButton() {
  const onLive = useDev((s) => s.mode === 'dmm' && shownWorkspace(WORKSPACES.dmm, s.workspace.dmm) === 'live');
  const state = useDev((s) => (s.logging ? 'REC' : s.armed ? 'ARM' : null));
  if (!state || onLive) return null;
  const rec = state === 'REC';
  return (
    <button
      onClick={() => { setWorkspace('dmm', 'live'); if (useDev.getState().mode !== 'dmm') void io.setMode('dmm'); }}
      className={clsx('flex items-center gap-1.5 rounded border px-2 py-0.5 font-mono text-xs', rec ? 'border-danger/50 text-danger' : 'border-amber/50 text-amber')}
      title={rec ? t('The multimeter is logging') : t('The multimeter waits for its start condition')}
    >
      {rec && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-danger" />}
      {state}
    </button>
  );
}

// reconnecting: the device closed the link itself (a mode switch on its keys); the target isn't known.
function SwitchingOverlay({ reconnecting }: { reconnecting: boolean }) {
  const profile = useDev((s) => s.profile);
  const via = useDev((s) => s.via);
  return (
    <div className="absolute inset-0 z-10 flex items-center justify-center bg-canvas/70 backdrop-blur-sm">
      <div className="flex items-center gap-3 rounded-lg border border-border bg-panel px-5 py-4 text-sm">
        <Loader2 size={18} className="animate-spin text-accent" />
        <div>
          <div className="font-semibold">{reconnecting ? t('Device link lost, reconnecting…') : t('Switching instrument profile…')}</div>
          <div className="text-xs text-muted">
            {reconnecting
              ? t('Mode changed on the device or it restarted · waiting up to {s} s', { s: reconnectMs(via) / 1000 })
              : via === 'usb'
                ? t('{from} → {to} · USB re-enumerates, ~{s} s', { from: profile, to: profile === 'DS1052' ? 'XDM1041' : 'DS1052', s: (SWITCH_MS / 1000).toFixed(1) })
                : t('{from} → {to} · over {link}, ~{s} s', { from: profile, to: profile === 'DS1052' ? 'XDM1041' : 'DS1052', link: LINK_LABEL[via], s: (SWITCH_MS / 1000).toFixed(1) })}
          </div>
        </div>
      </div>
    </div>
  );
}

// The meter's own grading (Wireless Module menu), in the status bar's tones.
const SIGNAL_TONE = { Good: 'text-success', Fair: 'text-muted', Weak: 'text-amber' } satisfies Record<ReturnType<typeof signalQuality>, string>;

function StatusBar() {
  const stats = useDev((s) => s.stats);
  const idn = useDev((s) => s.idn);
  const model = useDev((s) => s.model);
  const via = useDev((s) => s.via);
  const dbm = useDev((s) => s.signal.dbm);
  return (
    <footer className="flex items-center justify-between border-t border-border bg-panel px-4 py-1 font-mono text-[11px] text-muted">
      <span>{stats || LINK_LABEL[via]}</span>
      <span className="flex items-center gap-3">
        {via !== 'usb' && dbm !== null && <span className={SIGNAL_TONE[signalQuality(dbm)]} title={t('{link} signal at the Wireless Module', { link: LINK_LABEL[via] })}>{LINK_LABEL[via]} {signalText(dbm)}</span>}
        <span className="max-sm:hidden">{idn ? `${model} ${idn.serial.slice(-8)}` : ''} · {t('panel v{version}', { version: version.trim() })}</span>
        <a href="https://github.com/Fyfar/openosc-panel#support" target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 hover:text-fg">
          <Heart size={11} /> {t('Support')}
        </a>
      </span>
    </footer>
  );
}

// While the wireless link is at a risky level or stalls (device.ts nextSignal); hidden until its next episode.
function SignalWarning() {
  const signal = useDev((s) => s.signal);
  const via = useDev((s) => s.via);
  const text = signalWarning(signal, via);
  if (!text) return null;
  return (
    <div role="status" className="flex items-center gap-2 border-t border-amber/50 bg-panel px-4 py-1 text-xs text-amber">
      <TriangleAlert size={13} className="shrink-0" />
      <span className="flex-1">{text}</span>
      <button type="button" aria-label={t('Hide this warning')} title={t('Hide until the link recovers and degrades again')} className="shrink-0 text-muted hover:text-fg"
        onClick={() => useDev.getState().set({ signal: { ...signal, hidden: true } })}>
        <X size={13} />
      </button>
    </div>
  );
}

function ErrorToast() {
  const error = useDev((s) => s.error);
  if (!error) return null;
  return (
    <div className="fixed inset-x-4 bottom-8 z-40 mx-auto flex w-fit max-w-xl items-start gap-2 rounded-md border border-danger/50 bg-panel px-3 py-2 text-xs text-fg shadow-xl">
      <TriangleAlert size={14} className="mt-0.5 shrink-0 text-danger" />
      <span className="break-words">{error}</span>
      <button aria-label={t('Dismiss')} onClick={() => useDev.getState().set({ error: null })} className="text-muted hover:text-fg"><X size={13} /></button>
    </div>
  );
}

// Never reloads on its own: an open session may hold an unexported DMM log or Bode result.
function UpdateToast() {
  const update = useDev((s) => s.update);
  const unsaved = useDev(unsavedData);
  if (!update) return null;
  return (
    <div role="status" className="fixed right-4 bottom-8 z-40 flex max-w-sm items-start gap-2 rounded-md border border-accent/50 bg-panel px-3 py-2 text-xs text-fg shadow-xl">
      <RefreshCw size={14} className="mt-0.5 shrink-0 text-accent" />
      <div className="space-y-2">
        <p>
          {t('A new version is available. Updating reloads the panel and drops the connection.')}
          {unsaved && <span className="text-amber"> {t('Export your DMM log / Bode result first, it will be lost.')}</span>}
        </p>
        <div className="flex gap-2">
          <Btn tone="accent" onClick={() => location.reload()}>{t('Update')}</Btn>
          <Btn onClick={() => useDev.getState().set({ update: false })}>{t('Later')}</Btn>
        </div>
      </div>
    </div>
  );
}

// No device: the Protocol panel alone, on pasted hex, an opened capture or a bundled example. Not the
// live Header, StatusBar or Console: they poll the meter or send SCPI. No streams, so nothing here
// reads the link.
const NO_STREAMS: { line: string; bytes: never[] }[] = [];

function OfflineShell() {
  const link = useDev((s) => s.link);
  const agentAvailable = useAgent((s) => s.available);
  const agentOpen = useAgent((s) => s.open);
  // Offline stays set until the meter is up: a cancelled picker or a failed connect returns here,
  // with the opened capture still in place.
  const connect = async () => {
    await io.connect();
    if (useDev.getState().link === 'connected') useDev.getState().set({ offline: false });
  };
  return (
    <div className="flex h-dvh flex-col">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-panel px-4 py-2">
        <div className="flex items-center gap-2 font-semibold">
          <Activity size={18} className="text-accent" />
          <span>OpenOSC Panel</span>
        </div>
        <span className="flex items-center gap-1.5 rounded border border-border px-2 py-0.5 text-xs font-medium text-muted">
          <span className="h-2 w-2 rounded-full bg-muted" /> Offline - no device
        </span>
        <div className="ml-auto flex items-center gap-2">
          {agentAvailable && <Btn active={agentOpen} onClick={() => useAgent.setState((s) => ({ open: !s.open }))} title="Agent access (MCP): token, connection command, write lock and call log"><Bot size={13} /> Agent access</Btn>}
          <Btn tone="accent" onClick={() => void connect()} disabled={link === 'connecting' || !('serial' in navigator)}>
            {link === 'connecting' ? <><Loader2 size={13} className="animate-spin" /> Connecting…</> : <><Usb size={13} /> Connect device</>}
          </Btn>
          <Btn onClick={() => useDev.getState().set({ games: true })} title="Retro-Go library on the Recovery drive"><Joystick size={13} /> Games</Btn>
          <ThemePicker />
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <main className="min-w-0 flex-1 overflow-auto p-4">
          <ProtocolPanel streams={NO_STREAMS} />
        </main>
        {agentOpen && <AgentPanel />}
      </div>
      <footer className="flex items-center justify-between border-t border-border bg-panel px-4 py-1 font-mono text-[11px] text-muted">
        <span>Offline - no device</span>
        <span className="max-sm:hidden">panel v{version.trim()}</span>
      </footer>
    </div>
  );
}

const LINK_ICON = { usb: Usb, ble: Bluetooth, wifi: Wifi } satisfies Record<LinkKind, unknown>;
const MODULE_PANEL = 'http://openosc.local/panel/';
const PAGES_PANEL = 'https://fyfar.github.io/openosc-panel/';

function ConnectScreen() {
  const link = useDev((s) => s.link);
  const [place] = useState(here); // fixed for the page's life
  const links = linksAt(place);
  const choices = choicesAt(place);
  const [kind, setKind] = useState<LinkKind | undefined>(choices[0]);
  const away = kind === 'wifi' && !links.includes('wifi'); // Wi-Fi only from the module's page
  const Icon = kind && LINK_ICON[kind];
  return (
    <div className="flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-lg space-y-4">
        <div className="flex items-center gap-2 text-lg font-semibold">
          <Activity size={22} className="text-accent" /> OpenOSC Panel
          <div className="-my-0.5 ml-auto flex"><LanguagePicker /><ThemePicker /></div>
        </div>
        <div className="rounded-lg border border-border bg-panel p-5">
          <h1 className="text-xl font-semibold">{t('Connect your ZT702S, ZT703S or ZT706S')}</h1>
          <p className="mt-1 text-sm text-muted">{t('Multimeter, oscilloscope, generator and Bode analysis in the browser. No drivers.')}</p>
          {choices.length > 1 && kind && (
            <Seg
              className="mt-4"
              value={kind}
              onChange={setKind}
              options={choices.map((k) => {
                const I = LINK_ICON[k];
                return { id: k, label: <span className="flex items-center gap-1.5"><I size={13} /> {LINK_LABEL[k]}</span>, disabled: link === 'connecting' };
              })}
            />
          )}
          {kind && <Checklist kind={kind} away={away} />}
          {kind === 'usb' && (
            <div className="mt-4 flex gap-3 rounded-md border border-amber/40 bg-amber/10 p-3 text-sm text-amber">
              <ShieldAlert size={18} className="shrink-0" />
              <span>{rich(t("The USB port is <b>not isolated</b>. Probe ground is tied to your computer's ground. Never measure mains while the cable is connected."))}</span>
            </div>
          )}
          {kind && Icon && (
            <Btn tone="accent" className="mt-5 w-full py-2.5 text-sm" onClick={() => (away ? location.assign(MODULE_PANEL) : void io.connect(kind))} disabled={link === 'connecting'}>
              {link === 'connecting' ? <><Loader2 size={15} className="animate-spin" /> {t('Connecting…')}</>
                : <><Icon size={15} /> {away ? t('Open the Wi-Fi panel') : t('Connect over {link}', { link: LINK_LABEL[kind] })}</>}
            </Btn>
          )}
          {!links.length && (
            <p className="mt-4 text-xs text-muted">
              {t('This browser has neither Web Serial nor Web Bluetooth: use Chrome, Edge or Opera on a desktop for USB and Bluetooth.')}
            </p>
          )}
          {/* Needs no Web Serial: protocol decoding runs on pasted hex and saved captures. */}
          <Btn className="mt-2 w-full py-2 text-sm" onClick={() => useDev.getState().set({ offline: true })} disabled={link === 'connecting'} title="Protocol panel, saved captures and examples, without a device">
            <FolderOpen size={15} /> Work offline
          </Btn>
          <Btn className="mt-2 w-full py-2 text-sm" onClick={() => useDev.getState().set({ games: true })} title="Retro-Go library on the Recovery drive, no connection needed">
            <Joystick size={15} /> Games (Retro-Go library)
          </Btn>
          {onModule(place) && <SecureLinks />}
        </div>
      </div>
    </div>
  );
}

function Checklist({ kind, away }: { kind: LinkKind; away: boolean }) {
  const items = kind === 'usb'
    ? [rich(t('USB enabled: {path}'), { path: <span className="text-muted">{t('Settings → Files & USB')}</span> }), t('Performance profile 200/100 (USB is off in faster profiles)')]
    : kind === 'wifi'
      ? [rich(t('Wireless Module with <b>Wi-Fi SCPI</b> on: {path}'), { path: <span className="text-muted">{t('Settings → Wireless Module')}</span> }), t('One wireless client at a time; USB takes priority'),
        ...(away ? [rich(t('This opens the panel your Wireless Module serves: {url}'), { url: <span className="text-muted">{MODULE_PANEL}</span> })] : [])]
      : [rich(t('Wireless Module with <b>Bluetooth LE</b> on: {path}'), { path: <span className="text-muted">{t('Settings → Wireless Module')}</span> }), t('Pair with the PIN the meter shows')];
  return (
    <ul className="mt-4 space-y-2 text-sm">
      {[t('OpenOSC firmware {fw} or newer', { fw: FW.min }), ...items].map((item, i) => (
        <li key={i} className="flex gap-2"><span className="text-success">✓</span> <span>{item}</span></li>
      ))}
    </ul>
  );
}

// On the module's page: where USB and Bluetooth work (browsers decide: transports.ts linksAt).
function SecureLinks() {
  const a = 'text-accent underline';
  return (
    <p className="mt-4 text-xs text-muted">
      {rich(t('USB and Bluetooth need a secure page: {download} or use the {latest}. {settings}'), {
        download: <a className={a} href="/panel/download" download>{t('download this panel')}</a>,
        latest: <a className={a} href={PAGES_PANEL}>{t('latest one on GitHub Pages')}</a>,
        settings: <a className={a} href="/">{t('Wireless Module settings')}</a>,
      })}
    </p>
  );
}

function Console() {
  const log = useDev((s) => s.consoleLog);
  const [cmd, setCmd] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => { end.current?.scrollIntoView(); }, [log]);
  const send = () => {
    if (!cmd.trim()) return;
    void io.consoleSend(cmd.trim());
    setCmd('');
  };
  return (
    <aside className="flex w-80 max-w-full shrink-0 flex-col border-l border-border bg-panel max-md:fixed max-md:inset-y-0 max-md:right-0 max-md:z-30 max-md:shadow-xl">
      <div className="flex items-center justify-between border-b border-border px-3 py-2 text-sm font-semibold">
        {t('SCPI console')}
        <button aria-label={t('Close console')} onClick={() => useDev.getState().set({ console: false })} className="text-muted hover:text-fg"><X size={15} /></button>
      </div>
      <div className="flex-1 overflow-auto p-3 font-mono text-xs leading-5">
        {log.map((l, i) => <div key={i} className={clsx('break-all', l.startsWith('>') ? 'text-command' : 'text-fg')}>{l}</div>)}
        <div ref={end} />
      </div>
      <input
        aria-label={t('SCPI command')}
        value={cmd}
        onChange={(e) => setCmd(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && send()}
        placeholder="SYST:ERR?"
        className="border-t border-border bg-canvas px-3 py-2 font-mono text-xs outline-none"
      />
    </aside>
  );
}

function ScreenshotDialog() {
  const [url, setUrl] = useState<string | null>(null);
  const [ms, setMs] = useState(0);
  const [size, setSize] = useState('');
  const img = useRef<HTMLImageElement>(null);
  const open = useRef(true); // closed while DISP:DATA? was out: no blob URL that no cleanup would revoke
  const take = async () => {
    const start = performance.now();
    const blob = await io.screenshot();
    if (!open.current) return;
    setMs(Math.round(performance.now() - start));
    setUrl(blob ? URL.createObjectURL(blob) : null);
  };
  useEffect(() => {
    open.current = true; // StrictMode mounts twice
    void take();
    return () => { open.current = false; };
  }, []);
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]); // the BMP leaves with the dialog
  const close = () => useDev.getState().set({ shot: false });
  const model = useDev((s) => s.model);
  const save = () => {
    const im = img.current!, c = document.createElement('canvas');
    c.width = im.naturalWidth; c.height = im.naturalHeight;
    c.getContext('2d')!.drawImage(im, 0, 0);
    c.toBlob((b) => b && io.download(`${model.toLowerCase()}-${Date.now()}.png`, b), 'image/png');
  };
  return (
    <Modal onClose={close} labelledBy="shot-title" className="border-border p-4">
      <div className="mb-3 flex items-center justify-between">
        <h2 id="shot-title" className="text-sm font-semibold">{t('Device screenshot')} <span className="font-normal text-muted">{size}{ms ? ` · ${ms} ms` : ''}</span></h2>
        <button aria-label={t('Close')} onClick={close} className="text-muted hover:text-fg"><X size={16} /></button>
      </div>
      {/* Black behind the device screen in every theme; while loading, the spinner needs the theme's plot colour. */}
      <div className={clsx('flex aspect-4/3 w-160 max-w-full items-center justify-center rounded border border-border', url ? 'bg-black' : 'bg-plot')}>
        {url ? <img ref={img} src={url} alt={t('Device screen')} onLoad={(e) => setSize(`· ${e.currentTarget.naturalWidth}×${e.currentTarget.naturalHeight}`)} className="h-full w-full object-contain [image-rendering:pixelated]" /> : <Loader2 className="animate-spin text-muted" />}
      </div>
      <div className="mt-3 flex justify-end gap-2">
        <Btn onClick={() => void take()}><RotateCcw size={13} /> {t('Retake')}</Btn>
        <Btn tone="accent" onClick={save} disabled={!url}><Download size={13} /> {t('Save PNG')}</Btn>
      </div>
    </Modal>
  );
}

// Firmware below FW.min or unreadable: an explicit choice, no Escape or outside-click close.
function FwDialog() {
  const fw = useDev((s) => s.fwWarn);
  if (fw === null) return null;
  return (
    <Modal alert labelledBy="fw-title" className="w-md border-amber/40 p-5">
      <h2 id="fw-title" className="flex items-center gap-2 text-sm font-semibold text-amber">
        <ShieldAlert size={18} className="shrink-0" />
        {fw ? t('OpenOSC {fw} is older than this panel supports', { fw }) : t('Could not read the firmware version')}
      </h2>
      <p className="mt-3 text-sm">
        {t('This panel needs OpenOSC {fw} or newer. Some features may not work at all, or the whole panel may misbehave. Features that need a newer firmware stay off.', { fw: FW.min })}
      </p>
      <p className="mt-2 text-sm text-muted">{t("Update the meter's firmware for reliable use.")}</p>
      <div className="mt-4 flex justify-end gap-2">
        <Btn onClick={() => io.answerFw(false)}>{t('Disconnect')}</Btn>
        <Btn tone="accent" onClick={() => io.answerFw(true)}>{t('Connect anyway')}</Btn>
      </div>
    </Modal>
  );
}
