import { clsx } from 'clsx';
import {
  Activity, AudioWaveform, Binary, Bot, Camera, Cpu, Gamepad2, Joystick, ChartSpline, Check, CircleCheckBig, Download, Gauge, Info, Loader2, Lock, LockOpen, LogOut,
  Bluetooth, FolderOpen, Heart, Languages, MoreVertical, Palette, RefreshCw, RotateCcw, Ruler, ShieldAlert, SquareTerminal, TriangleAlert, Usb, Wifi, X,
} from 'lucide-react';
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { genSummary, LINK_LABEL, reconnectMs, shownWorkspace, signalQuality, signalText, signalWarning, SWITCH_MS, WORKSPACES, type LinkKind, type Mode, type Workspace } from './device';
import { connectTexts, msgText } from './caps';
import * as io from './io';
import { choicesAt, here, linksAt, onModule, wsAddress } from './transports';
import { language, LANGUAGES, N_, setLanguage, t } from './i18n';
import { logMatches, shownFunc, startDmmLog } from './dmmlog';
import { set, setWorkspace, THEMES, unsavedData, useDev, type State } from './store';
import { boardLabel, cmdOff, modeTabOff, calOff, deviceOf, installOff, firmwareLabel, useDevice, workspaceOff } from './views/screens';
import { setTheme } from './theme';
import { Btn, Catch, Menu, MenuItem, Modal, Seg, Toast, Toggle } from './ui';
import { CalDialog } from './views/ScopeCal';
import version from '../VERSION?raw';
import { Dmm, READOUT_FONT } from './views/Dmm';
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
import { updateBridge } from './io/appUpdate';
import { AppUpdate } from './views/AppUpdate';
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
  shownWorkspace<Workspace>(WORKSPACES[s.mode].filter((w) => !workspaceOff(deviceOf(s), w.id)), s.workspace[s.mode]));

// A render error in one view (an odd device reply) leaves the header, the other views and the link running.
const viewStopped = (error: Error, reset: () => void) => (
  <div className="mx-auto max-w-lg space-y-3 rounded-lg border border-danger/50 bg-panel p-5 text-sm">
    <p>{t('This view stopped. The connection and the other views still work.')}</p>
    <pre className="overflow-auto rounded bg-canvas p-2 font-mono text-xs text-danger">{error.message}</pre>
    <Btn onClick={reset}>{t('Try again')}</Btn>
  </div>
);

export function App() {
  const link = useDev((s) => s.link);
  const offline = useDev((s) => s.offline);
  const fwUpdate = useDev((s) => s.fwUpdate);
  const games = useDev((s) => s.games);

  const tabs = offlineTabs(link, offline);
  // The firmware dialog sits at the same place in every shell: a device that leaves for Recovery
  // switches to the connect screen, and the dialog keeps its state across that.
  const shell = tabs === 'protocol' ? <OfflineShell /> : !tabs.length ? <ConnectScreen /> : <Live />;
  return <>{shell}<FwDialog /><ErrorToast /><UpdateToast />{fwUpdate && <FirmwareUpdate />}{games && <Games />}<AppUpdate /></>;
}

function Live() {
  const link = useDev((s) => s.link);
  const ws = useShownWorkspace(), Body = WORKSPACE_UI[ws].body;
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
            <Catch key={ws} fallback={viewStopped}><Body /></Catch>
            {(link === 'switching' || link === 'reconnecting') && <SwitchingOverlay reconnecting={link === 'reconnecting'} />}
          </main>
        </div>
        {panelOpen && <RemotePanel />}
        {agentOpen && <AgentPanel />}
        {consoleOpen && <Console />}
      </div>
      <DataLost />
      <SignalWarning />
      <StatusBar />
      {shot && <ScreenshotDialog />}
      {lease === 'cal' && <CalDialog />}
    </div>
  );
}

// One header row where it can be: data-fit1…6 on the header shorten its items in this order, as few as fit.
// 1 device details (the status bar has them), 2 app name, 3 Keys label, 4 GEN settings, 5 tab names,
// 6 "Not isolated" text. Each item hides its part with `group-data-[fitN]/hdr:hidden`.
const FIT_STEPS = 6;
// One row: every item overlaps every other vertically. Open menus (popovers, in the top layer) don't count.
function oneRow(h: HTMLElement) {
  const rects = [...h.children]
    .flatMap((c) => (c instanceof HTMLElement && c.dataset.fitGroup !== undefined ? [...c.children] : [c]))
    .filter((c) => !c.matches('[popover]')).map((c) => c.getBoundingClientRect()).filter((r) => r.height > 0);
  return Math.max(...rects.map((r) => r.top)) < Math.min(...rects.map((r) => r.bottom));
}

function useHeaderFit(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const h = ref.current;
    if (!h) return;
    const fit = () => {
      let k = 0;
      for (; ; k++) {
        for (let i = 1; i <= FIT_STEPS; i++) h.toggleAttribute(`data-fit${i}`, i <= k);
        if (k === FIT_STEPS || oneRow(h)) break;
      }
    };
    fit();
    // Width and late fonts resize the header; a badge or text coming or going (REC, GEN, link, language) changes its
    // subtree, even when one row keeps its size. Fitting only sets the header's own attributes, which neither
    // observer watches, and re-fitting to the same level keeps the size, so both settle.
    const ro = new ResizeObserver(fit), mo = new MutationObserver(fit);
    ro.observe(h);
    mo.observe(h, { subtree: true, childList: true, characterData: true });
    return () => { ro.disconnect(); mo.disconnect(); };
  }, [ref]);
}

function Header() {
  const { mode, remote, set, console: con, panel } = useDev(useShallow((s) => ({ mode: s.mode, remote: s.remote, set: s.set, console: s.console, panel: s.panel })));
  const gen = useDev((s) => s.gen);
  const genBusy = useDev(linkBusy);
  const ref = useRef<HTMLElement>(null);
  useHeaderFit(ref);
  const keys = remote ? t('Keys locked') : t('Keys unlocked');
  const dev = useDevice(), remOff = cmdOff(dev, 'SYST:REM'), shotOff = cmdOff(dev, 'DISP:DATA?');

  return (
    <header ref={ref} className="group/hdr flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-panel px-4 py-2">
      <div className="flex items-center gap-2 font-semibold" title="OpenOSC Panel">
        <Activity size={18} className="text-accent" />
        <span className="group-data-[fit2]/hdr:hidden">OpenOSC Panel</span>
      </div>

      <ModeTabs />

      <RecButton />
      <AgentBadge />

      {gen.out && mode !== 'gen' && (
        <button onClick={() => void io.setMode('gen')} disabled={!!genBusy} className="flex items-center gap-1.5 rounded border border-success/40 px-2 py-0.5 font-mono text-xs text-success disabled:opacity-50" title={genBusy ?? `${t('Generator output is on')}: ${genSummary(gen)}`}>
          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-success" />
          GEN<span className="group-data-[fit4]/hdr:hidden"> {genSummary(gen)}</span>
        </button>
      )}

      <div data-fit-group className="ml-auto flex flex-wrap items-center justify-end gap-2">
        <span className="flex items-center gap-1.5 rounded border border-amber/40 px-2 py-0.5 text-xs font-medium text-amber" title={t('USB ground is tied to probe ground. Never measure mains while tethered.')}>
          <ShieldAlert size={13} /> <span className="whitespace-nowrap group-data-[fit6]/hdr:hidden">{t('Not isolated')}</span>
        </span>
        <LinkStatus />
        <DevShows />
        <Btn active={remote} tone={remote ? 'amber' : 'neutral'} disabled={!!remOff} onClick={() => void io.setRemote(!remote)} title={remOff ?? `${keys} · ${t('SYST:REM — lock the device keys')}`}>
          {remote ? <Lock size={13} /> : <LockOpen size={13} />}<span className="group-data-[fit3]/hdr:hidden">{keys}</span>
        </Btn>
        <Btn onClick={() => set({ shot: true })} disabled={!!shotOff} title={shotOff ?? t('Device screenshot (DISP:DATA?)')}><Camera size={14} /></Btn>
        <Btn active={panel} onClick={() => set({ panel: !panel })} disabled={!!shotOff && !panel} title={shotOff ?? 'Remote panel (SYST:KEY, DISP:DATA?)'}><Gamepad2 size={14} /></Btn>
        <Btn active={con} onClick={() => set({ console: !con })} title={t('SCPI console')}><SquareTerminal size={14} /></Btn>
        <LanguagePicker />
        <ThemePicker />
        <MoreMenu />
      </div>
    </header>
  );
}

// While the link is switching or reconnecting setMode ignores a click: say why instead.
const linkBusy = (s: State) => (s.link === 'reconnecting' ? t('Device link lost, reconnecting…') : s.link === 'switching' ? t('Switching instrument profile…') : null);

function ModeTabs() {
  const { mode, lease } = useDev(useShallow((s) => ({ mode: s.mode, lease: s.lease })));
  const busy = useDev(linkBusy);
  const dev = useDevice();
  return (
    <nav className="flex rounded-lg border border-border bg-canvas p-0.5" aria-label={t('Instrument')}>
      {TABS.map((tab) => {
        const none = busy ?? modeTabOff(dev, tab.id);
        return (
          <button
            key={tab.id}
            onClick={() => void io.setMode(tab.id)}
            disabled={lease !== null || !!none}
            title={none ?? t(tab.label)}
            aria-current={mode === tab.id}
            aria-label={t(tab.label)}
            className={clsx(
              'flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40',
              mode === tab.id ? 'bg-accent text-on-accent' : 'text-muted hover:text-fg',
            )}
          >
            {tab.icon}
            <span className="group-data-[fit5]/hdr:hidden">{t(tab.label)}</span>
          </button>
        );
      })}
    </nav>
  );
}

// A MODE=1 device showing neither instrument (its own generator screen): said, not undone.
function DevShows() {
  const word = useDev((s) => s.devShows);
  if (!word) return null;
  return <span className="rounded border border-amber/40 px-2 py-0.5 text-xs text-amber" title={t('Open Scope or Multimeter here to switch it back')}>{t('Device shows {mode}', { mode: word })}</span>;
}

function LinkStatus() {
  const dev = useDevice();
  const { link, idn, profile } = useDev(useShallow((s) => ({
    link: s.link, idn: s.idn, profile: s.par ? t('{profile} · parallel', { profile: s.profile }) : s.profile,
  })));
  const up = link === 'connected';
  return (
    <span className="flex items-center gap-1.5 text-xs">
      <span className={clsx('h-2 w-2 rounded-full', up ? 'bg-success' : 'animate-pulse bg-amber')} />
      <span className={up ? 'text-success' : 'text-amber'}>{up ? t('Connected') : t('Re-enumerating…')}</span>
      <span className="text-muted group-data-[fit1]/hdr:hidden" title={idn ? t('Serial {serial}', { serial: idn.serial }) : undefined}>{boardLabel(dev)} · {firmwareLabel(dev)} · {profile}</span>
    </span>
  );
}

function MoreMenu() {
  const dev = useDevice(), lease = useDev((s) => s.lease), mode = useDev((s) => s.mode);
  const agentAvailable = useAgent((s) => s.available);
  const cal = calOff(dev), install = installOff(dev);
  return (
    <Menu id="more-menu" trigger={<MoreVertical size={14} />} title={t('More')} className="w-60 text-sm">
      <MenuItem onClick={() => void io.deviceInfo()}><Info size={14} /> {t('Device info & diagnostics')}</MenuItem>
      {agentAvailable && <MenuItem onClick={() => useAgent.setState((s) => ({ open: !s.open }))}><Bot size={14} /> Agent access (MCP)</MenuItem>}
      <MenuItem disabled={lease !== null || !!install} title={install ?? undefined} onClick={() => set({ fwUpdate: true })}><Cpu size={14} /> Update firmware…</MenuItem>
      <MenuItem disabled={lease !== null || !!install} title={install ?? undefined} onClick={() => void io.rebootToRecovery()}><RotateCcw size={14} /> Reboot to Recovery (files)</MenuItem>
      <MenuItem disabled={!!install} title={install ?? undefined} onClick={() => set({ games: true })}><Joystick size={14} /> Games (Retro-Go)…</MenuItem>
      {updateBridge() && <MenuItem onClick={() => set({ appUpdate: true })}><RefreshCw size={14} /> Check for app updates…</MenuItem>}
      {mode === 'scope' && (cal
        ? <MenuItem disabled><Ruler size={14} /> {cal}</MenuItem>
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
  const dev = useDevice();
  const list: readonly { id: Workspace; label: string }[] = WORKSPACES[mode];
  if (list.length < 2) return null;
  return (
    <nav className="flex shrink-0 gap-1 overflow-x-auto border-b border-border bg-panel px-4" aria-label={t('Workspace')}>
      {list.map((w) => (
        <button
          key={w.id}
          onClick={() => setWorkspace(mode, w.id)}
          disabled={locked || !!workspaceOff(dev, w.id)}
          title={workspaceOff(dev, w.id) ?? undefined}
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

// Themes, then the DMM readout font: one header button for the look.
function ThemePicker() {
  const choice = useDev((s) => s.themeChoice);
  const font = useDev((s) => s.dmmFont);
  const fonts = [{ id: 'MONO', label: t('Mono, bold') }, { id: 'SANS', label: t('Sans, medium') }] as const;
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
      <div role="separator" className="my-1 border-t border-border" />
      <div className="px-2 py-1 text-[11px] text-muted">{t('DMM readout font')}</div>
      {fonts.map((item) => (
        <MenuItem key={item.id} keepOpen onClick={() => set({ dmmFont: item.id })} pressed={item.id === font}>
          <span className={clsx('flex-1', READOUT_FONT[item.id])}>{item.label}</span>
          <Check size={14} className={item.id === font ? 'text-accent' : 'invisible'} />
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
  const dev = useDevice();
  const via = useDev((s) => s.via);
  const dbm = useDev((s) => s.signal.dbm);
  const profile = useDev((s) => (s.par ? t('{profile} · parallel', { profile: s.profile }) : s.profile));
  const details = `${idn ? `${boardLabel(dev)} ${idn.serial.slice(-8)} · ${firmwareLabel(dev)} · ${profile} · ` : ''}${t('panel v{version}', { version: version.trim() })}`;
  // One line: the stats and the device details (full text on hover) truncate; signal and Support stay whole.
  return (
    <footer className="flex items-center justify-between gap-3 whitespace-nowrap border-t border-border bg-panel px-4 py-1 font-mono text-[11px] text-muted">
      <span className="min-w-0 truncate">{stats || LINK_LABEL[via]}</span>
      <span className="flex items-center gap-3">
        {via !== 'usb' && dbm !== null && <span className={clsx('shrink-0', SIGNAL_TONE[signalQuality(dbm)])} title={t('{link} signal at the Wireless Module', { link: LINK_LABEL[via] })}>{LINK_LABEL[via]} {signalText(dbm)}</span>}
        <span className="min-w-0 truncate max-sm:hidden" title={details}>{details}</span>
        <a href="https://github.com/Fyfar/openosc-panel#support" target="_blank" rel="noopener noreferrer" className="flex shrink-0 items-center gap-1 hover:text-fg">
          <Heart size={11} /> {t('Support')}
        </a>
      </span>
    </footer>
  );
}

// A recording that gets no more readings, in every view: silent (until the next reading) or ended by a lost link (until
// closed or logging starts again). Going on is offered where its reading shows
// and fits the recorded data.
function DataLost() {
  const lost = useDev((s) => s.dataLost);
  const canStart = useDev((s) => {
    const { func, tc } = shownFunc(s);
    return s.link === 'connected' && s.mode === 'dmm' && !s.logging && !s.armed && logMatches(s.recorded, func, s.fahrenheit, tc);
  });
  if (!lost) return null;
  const time = new Date(lost.at).toLocaleTimeString([], { hour12: false });
  return (
    <div role="alert" className="flex items-center gap-2 border-t border-danger/50 bg-panel px-4 py-1 text-xs text-danger">
      <TriangleAlert size={13} className="shrink-0" />
      <span className="flex-1">
        {lost.why === 'link'
          ? t('Logging ended: the connection to the multimeter was interrupted. Last reading at {time}.', { time })
          : t('No new reading from the multimeter since {time}. Logging goes on when it answers again.', { time })}
      </span>
      {lost.why === 'link' && canStart && <Btn className="px-2 py-0.5" onClick={startDmmLog}>{t('Continue logging')}</Btn>}
      <button type="button" aria-label={t('Hide this warning')} title={t('Hide this warning')} className="shrink-0 text-muted hover:text-fg" onClick={io.hideDataLost}>
        <X size={13} />
      </button>
    </div>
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
    <Toast>
      <p>
        {t('A new version is available. Updating reloads the panel and drops the connection.')}
        {unsaved && <span className="text-amber"> {t('Export your DMM log / Bode result first, it will be lost.')}</span>}
      </p>
      <div className="flex gap-2">
        <Btn tone="accent" onClick={() => location.reload()}>{t('Update')}</Btn>
        <Btn onClick={() => useDev.getState().set({ update: false })}>{t('Later')}</Btn>
      </div>
    </Toast>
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
          {updateBridge() && <Btn onClick={() => set({ appUpdate: true })}><RefreshCw size={13} /> App update</Btn>}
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
  const wsAddr = useDev((s) => s.wsAddr);
  // Wi-Fi only from the module's page, or at a typed address (another firmware's simulator or device)
  const away = kind === 'wifi' && !links.includes('wifi') && !wsAddr;
  const Icon = kind && LINK_ICON[kind];
  return (
    <div className="flex min-h-dvh items-center justify-center p-4">
      <div className="w-full max-w-lg space-y-4">
        <div className="flex items-center gap-2 text-lg font-semibold">
          <Activity size={22} className="text-accent" /> OpenOSC Panel
          <div className="-my-0.5 ml-auto flex"><LanguagePicker /><ThemePicker /></div>
        </div>
        <div className="rounded-lg border border-border bg-panel p-5">
          <h1 className="text-xl font-semibold">{msgText(connectTexts.title)}</h1>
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
          {kind && <OtherDevices kind={kind} secure={place.secure} />}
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
          {updateBridge() && (
            <Btn className="mt-2 w-full py-2 text-sm" onClick={() => set({ appUpdate: true })}>
              <RefreshCw size={15} /> Check for app updates
            </Btn>
          )}
          {onModule(place) && <SecureLinks />}
        </div>
      </div>
    </div>
  );
}

// Firmware other than OpenOSC (COMMANDS.md): its serial port has another USB ID, its socket another address.
function OtherDevices({ kind, secure }: { kind: LinkKind; secure: boolean }) {
  const allPorts = useDev((s) => s.allPorts), wsAddr = useDev((s) => s.wsAddr);
  const [text, setText] = useState(wsAddr);
  const bad = text.trim() !== '' && !wsAddress(text, secure);
  if (kind === 'usb') return <div className="mt-3"><Toggle label={t('Show all serial ports (other firmware)')} on={allPorts} onChange={(v) => set({ allPorts: v })} /></div>;
  if (kind !== 'wifi') return null;
  return (
    <label className="mt-3 block space-y-1 text-xs">
      <span className="text-muted">{t('Other address (other firmware), e.g. ws://localhost:5026')}</span>
      <input
        value={text}
        placeholder="ws://host:port"
        onChange={(e) => {
          setText(e.target.value);
          set({ wsAddr: wsAddress(e.target.value, secure) ?? '' }); // a half-typed address is no address
        }}
        className={clsx('w-full rounded-md border bg-canvas px-2 py-1.5 font-mono text-sm', bad ? 'border-danger' : 'border-border')}
      />
      {bad && <span className="text-danger">{secure ? t('From this page only an address on this computer works (ws://localhost:port).') : t('Not a ws://host:port address.')}</span>}
    </label>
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
      {[msgText(connectTexts.firmware)!, ...items].map((item, i) => (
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
  const [busy, setBusy] = useState(false); // DISP:DATA? takes 2-3 s: no second request while one is out
  const img = useRef<HTMLImageElement>(null);
  const open = useRef(true); // closed while DISP:DATA? was out: no blob URL that no cleanup would revoke
  const take = async () => {
    setBusy(true);
    const start = performance.now();
    const blob = await io.screenshot();
    if (!open.current) return;
    setBusy(false);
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
  const dev = useDevice();
  const save = () => {
    const im = img.current!, c = document.createElement('canvas');
    c.width = im.naturalWidth; c.height = im.naturalHeight;
    c.getContext('2d')!.drawImage(im, 0, 0);
    c.toBlob((b) => b && io.download(`${boardLabel(dev).toLowerCase()}-${Date.now()}.png`, b), 'image/png');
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
        <Btn onClick={() => void take()} disabled={busy}>{busy ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />} {t('Retake')}</Btn>
        <Btn tone="accent" onClick={save} disabled={!url}><Download size={13} /> {t('Save PNG')}</Btn>
      </div>
    </Modal>
  );
}

// Firmware the adapter asks about (caps.firmwareAsk): an explicit choice, no Escape or outside-click close.
function FwDialog() {
  const ask = useDev((s) => (s.fwWarn ? s.caps.firmwareAsk : null));
  if (!ask) return null;
  return (
    <Modal alert labelledBy="fw-title" className="w-md border-amber/40 p-5">
      <h2 id="fw-title" className="flex items-center gap-2 text-sm font-semibold text-amber">
        <ShieldAlert size={18} className="shrink-0" />
        {msgText(ask.title)}
      </h2>
      <p className="mt-3 text-sm">
        {msgText(ask.body)}
      </p>
      <p className="mt-2 text-sm text-muted">{t("Update the meter's firmware for reliable use.")}</p>
      <div className="mt-4 flex justify-end gap-2">
        <Btn onClick={() => io.answerFw(false)}>{t('Disconnect')}</Btn>
        <Btn tone="accent" onClick={() => io.answerFw(true)}>{t('Connect anyway')}</Btn>
      </div>
    </Modal>
  );
}
