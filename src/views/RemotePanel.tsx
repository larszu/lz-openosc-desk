// Remote front panel (#7): a live mirror of the device screen and its panel keys over SYSTem:KEY.
// Opened from the header next to the SCPI console and laid out like the ZT703S front.
import { clsx } from 'clsx';
import { Loader2, Lock, Pause, Play, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { FW, fwHas } from '../device';
import * as io from '../io';
import { holdMs, keyForEvent, mirrorDelay, needsConfirm, PANEL_KEYS, type PanelKey, type PanelKeyId } from '../panel';
import { useDev } from '../store';
import { Btn } from '../ui';

// Held this long on a key button, the click turns into a long press (sent then, while still held).
const UI_LONG_MS = 500;
// After a press the screen changes: the next mirror frame comes this soon instead of on its slow tick.
const AFTER_PRESS_MS = 250;
const KEY = Object.fromEntries(PANEL_KEYS.map((k) => [k.id, k])) as Record<PanelKeyId, PanelKey>;

export function RemotePanel() {
  const fw = useDev((s) => s.idn?.fw);
  const keys = fwHas(fw, 'panelKeys');
  const [paused, setPaused] = useState(false);
  const mirror = useMirror(!paused);
  return (
    <aside aria-label="Remote panel" className="flex w-[22rem] shrink-0 flex-col overflow-auto border-l border-border bg-panel max-md:hidden">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2 text-sm font-semibold">
        <span className="flex-1">Remote panel</span>
        <Btn onClick={() => setPaused(!paused)} title={paused ? 'Resume the screen mirror' : 'Pause the screen mirror'}>
          {paused ? <Play size={13} /> : <Pause size={13} />} {paused ? 'Resume' : 'Pause'}
        </Btn>
        <button aria-label="Close remote panel" onClick={() => useDev.getState().set({ panel: false })} className="text-muted hover:text-fg"><X size={15} /></button>
      </div>
      <div className="space-y-3 p-3">
        <MirrorImage frame={mirror.frame} paused={paused} />
        {keys ? <KeyPad onPressed={mirror.soon} /> : (
          <p className="rounded-md border border-border bg-canvas p-3 text-xs text-muted">
            Panel keys need OpenOSC {FW.panelKeys} or newer (SYST:KEY); this device runs {fw ?? 'an unknown version'}. The screen mirror works.
          </p>
        )}
      </div>
    </aside>
  );
}

type Frame = { url: string; at: number; ms: number };

// Polls DISP:DATA? while running, connected and the window is visible, paced by mirrorDelay so the
// mirror never starves the one link. soon(): the next frame shortly, e.g. after a key press.
function useMirror(running: boolean) {
  const [frame, setFrame] = useState<Frame | null>(null);
  const connected = useDev((s) => s.link === 'connected');
  const visible = useVisible();
  const wake = useRef<(() => void) | null>(null);
  useEffect(() => () => { if (frame) URL.revokeObjectURL(frame.url); }, [frame]); // each BMP leaves with the next one
  useEffect(() => {
    if (!running || !connected || !visible) return;
    let stop = false;
    void (async () => {
      while (!stop) {
        const t = performance.now();
        const blob = await io.mirrorFrame();
        const ms = performance.now() - t;
        if (stop) break;
        if (blob) setFrame({ url: URL.createObjectURL(blob), at: Date.now(), ms: Math.round(ms) });
        const { mode, profile } = useDev.getState();
        await pause(mirrorDelay(ms, mode === 'scope' && profile === 'DS1052'), wake);
      }
    })();
    return () => { stop = true; wake.current?.(); };
  }, [running, connected, visible]);
  const soon = useCallback(() => {
    const w = wake.current;
    if (w) setTimeout(w, AFTER_PRESS_MS);
  }, []);
  return { frame, soon };
}

// Sleeps `ms`, or until wake.current() is called (a press, or the loop ending).
function pause(ms: number, wake: { current: (() => void) | null }) {
  return new Promise<void>((resolve) => {
    // A late soon() may call an old done: it must not clear the wake of the pause after it.
    const done = () => { clearTimeout(timer); if (wake.current === done) wake.current = null; resolve(); };
    const timer = setTimeout(done, ms);
    wake.current = done;
  });
}

function useVisible() {
  const [visible, setVisible] = useState(!document.hidden);
  useEffect(() => {
    const on = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return visible;
}

function MirrorImage({ frame, paused }: { frame: Frame | null; paused: boolean }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const age = frame ? Math.max(0, Math.round((now - frame.at) / 1000)) : null;
  return (
    <div>
      {/* Black behind the device screen in every theme, as in the screenshot dialog. */}
      <div className={clsx('flex aspect-[4/3] w-full items-center justify-center rounded border border-border', frame ? 'bg-black' : 'bg-plot')}>
        {frame ? <img src={frame.url} alt="Device screen (live)" className="h-full w-full object-contain [image-rendering:pixelated]" /> : <Loader2 className="animate-spin text-muted" />}
      </div>
      <div className="mt-1 flex justify-between font-mono text-[11px] text-muted">
        <span>{paused ? 'Mirror paused' : 'DISP:DATA?'}</span>
        <span>{age === null ? 'waiting for the first frame' : `updated ${age} s ago · ${frame!.ms} ms`}</span>
      </div>
    </div>
  );
}

const isField = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

function KeyPad({ onPressed }: { onPressed: () => void }) {
  const remote = useDev((s) => s.remote);
  const [busy, setBusy] = useState<PanelKeyId | null>(null);
  const busyRef = useRef(false); // the state lags a fast double press; this does not
  const press = useCallback(async (key: PanelKeyId, long: boolean) => {
    if (busyRef.current) return;
    const warn = needsConfirm(key, holdMs(key, long));
    if (warn && !confirm(warn)) return;
    busyRef.current = true;
    setBusy(key);
    try {
      await io.pressKey(key, long);
    } finally {
      busyRef.current = false;
      setBusy(null);
      onPressed();
    }
  }, [onPressed]);

  // Shortcuts only while this panel is open (it is mounted only then) and focus is not in a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const hit = keyForEvent({ key: e.key, code: e.code, shiftKey: e.shiftKey, inInput: isField(e.target), repeat: e.repeat, ctrlKey: e.ctrlKey, altKey: e.altKey, metaKey: e.metaKey });
      if (!hit) return;
      e.preventDefault(); // arrows would scroll the view
      void press(hit.key, hit.long);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [press]);

  const key = (id: PanelKeyId, className?: string) => <KeyButton k={KEY[id]} busy={busy} onPress={press} className={className} />;
  return (
    <div className="space-y-3">
      {remote && (
        <div className="flex items-start gap-2 rounded-md border border-amber/40 bg-amber/10 p-2 text-xs text-amber">
          <Lock size={13} className="mt-0.5 shrink-0" />
          <span className="flex-1">Remote (SYST:REM) locks the device keys, pressed ones too. A long MENU press ends Remote.</span>
          <Btn tone="amber" onClick={() => void io.setRemote(false)}>Local</Btn>
        </div>
      )}
      <div className="grid grid-cols-4 gap-1.5">{(['F1', 'F2', 'F3', 'F4'] as const).map((id) => <span key={id}>{key(id, 'w-full')}</span>)}</div>
      <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-3">
        <div className="flex flex-col gap-1.5">{key('MODE')}{key('HOLD')}</div>
        <div className="grid grid-cols-3 grid-rows-3 gap-1">
          <span />{key('UP')}<span />
          {key('LEFT')}{key('MENU', 'px-1 text-[10px]')}{key('RIGHT')}
          <span />{key('DOWN')}<span />
        </div>
        <div className="flex flex-col gap-1.5">{key('AUTO')}{key('REL')}</div>
      </div>
      <p className="text-[11px] leading-4 text-muted">
        Click: short press. Shift+click or hold {UI_LONG_MS / 1000} s: long press ({holdMs('F1', true) / 1000} s, AUTO and REL {holdMs('AUTO', true) / 1000} s).
        Keys: F1–F4, arrows, M (MENU), H (HOLD), A (AUTO); Shift for a long press. MODE and REL ask first.
        Panel keys change settings on the device; the views re-read them on the next poll.
      </p>
    </div>
  );
}

function KeyButton({ k, busy, onPress, className }: { k: PanelKey; busy: PanelKeyId | null; onPress: (key: PanelKeyId, long: boolean) => void; className?: string }) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = () => { clearTimeout(timer.current); timer.current = undefined; };
  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    if (e.shiftKey) return onPress(k.id, true);
    timer.current = setTimeout(() => { timer.current = undefined; onPress(k.id, true); }, UI_LONG_MS);
  };
  const up = () => { if (timer.current) { cancel(); onPress(k.id, false); } };
  useEffect(() => cancel, []);
  const danger = k.id === 'REL' || k.id === 'MODE';
  return (
    <button
      onPointerDown={down}
      onPointerUp={up}
      onPointerLeave={cancel}
      onPointerCancel={cancel}
      onClick={(e) => { if (e.detail === 0) onPress(k.id, false); }} // Enter or Space on the focused button
      disabled={busy !== null && busy !== k.id}
      title={`${k.id}${k.hint ? ` (${k.hint}, Shift+${k.hint} long)` : ''}`}
      className={clsx(
        'relative flex h-9 min-w-9 items-center justify-center rounded-md border px-2 font-mono text-xs font-semibold transition-colors select-none disabled:opacity-40',
        busy === k.id ? 'border-accent bg-accent text-on-accent' : danger ? 'border-amber/40 bg-surface text-amber hover:border-amber' : 'border-border bg-surface text-fg hover:border-muted',
        className,
      )}
    >
      {k.label}
      {k.hint && k.hint !== k.label && <span className="absolute right-0.5 bottom-0 text-[8px] font-normal text-muted">{k.hint}</span>}
    </button>
  );
}
