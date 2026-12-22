import { clsx } from 'clsx';
import { ChevronLeft, ChevronRight, RefreshCw } from 'lucide-react';
import { t } from './i18n';
import { Children, Component, useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { IMP_R } from './bodeMath';
import { parseR } from './format';
import { colors } from './theme';

// A render error below shows `fallback` instead of a blank page; reset renders the children again.
export class Catch extends Component<{ children: ReactNode; fallback: (error: Error, reset: () => void) => ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() { return this.state.error ? this.props.fallback(this.state.error, () => this.setState({ error: null })) : this.props.children; }
}

// For DOM styles; canvas code takes colors().ch.
export const CH_COLOR = ['var(--color-ch1)', 'var(--color-ch2)'];

// A typed number (parseSI notation): shows fmt(value), focus selects it, Enter or blur commits. Text left
// as shown commits nothing: the field shows rounded digits, so applying them would change the value, or
// undo one that changed while the field was focused.
export function SiField({ value, fmt, onCommit, label, inputRef, disabled, className }: {
  value: number;
  fmt: (v: number) => string;
  onCommit: (text: string) => void;
  label: string;
  inputRef?: RefObject<HTMLInputElement | null>;
  disabled?: boolean;
  className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = useRef('');
  return (
    <input
      ref={inputRef}
      aria-label={label}
      disabled={disabled}
      value={draft ?? fmt(value)}
      onFocus={(e) => { shown.current = fmt(value); setDraft(shown.current); e.target.select(); }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={(e) => { setDraft(null); if (e.target.value !== shown.current) onCommit(e.target.value); }}
      onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
      className={className}
    />
  );
}

// A typed resistance (IMP_R range: Bode's series R, MATH ÷ R): apply(v) on a good one, else a note to show (Refusal).
export function useOhms(apply: (v: number) => void) {
  const [note, setNote] = useState<string | null>(null);
  const commit = (text: string) => {
    const v = parseR(text, IMP_R.min, IMP_R.max);
    setNote(typeof v === 'string' ? v : null);
    if (typeof v === 'number') apply(v);
  };
  return { note, commit };
}

// A canvas drawn by a rAF loop, never through React state: `tick` gives the values drawn (compared with ===) and the
// draw; it runs only when one changed. Off: no loop.
export function useChangedDraw(tick: () => { key: unknown[]; draw: () => void } | null, deps: unknown[], on = true) {
  useEffect(() => {
    if (!on) return;
    let raf = 0, last: unknown[] = [];
    const loop = () => {
      raf = requestAnimationFrame(loop);
      const t = tick();
      if (!t || t.key.every((v, i) => v === last[i])) return;
      last = t.key;
      t.draw();
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [on, ...deps]); // deps: what tick closes over (refs); it reads the store itself
}

// Wall-clock seconds, re-rendering every second.
export function useNow(on = true) {
  const [t, setT] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (!on) return;
    setT(Date.now() / 1000);
    const id = setInterval(() => setT(Date.now() / 1000), 1000);
    return () => clearInterval(id);
  }, [on]);
  return t;
}

// A short note: say(m) shows it for `ms`; hold(m) keeps it until the next say or hold(null).
export function useToast() {
  const [toast, hold] = useState<string | null>(null);
  const say = (m: string, ms = 3000) => { hold(m); setTimeout(() => hold((prev) => (prev === m ? null : prev)), ms); };
  return { toast, say, hold };
}

export const Refusal = ({ text, className = 'text-xs' }: { text: string | null; className?: string }) =>
  text && <p role="alert" className={`${className} text-danger`}>{text}</p>;

// The scope trace's and the FFT's canvas at its CSS size × dpr, cleared. Resizing reallocates the bitmap and resets
// the context's state, so it happens only on a size change: callers set the state they use.
export function fitCanvas(c: HTMLCanvasElement) {
  const dpr = devicePixelRatio || 1;
  const W = Math.round(c.clientWidth * dpr), H = Math.round(c.clientHeight * dpr);
  if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, W, H);
  return { g, W, H, dpr };
}

// The division grid of the scope trace and the FFT: strokes the current path dotted.
export function strokeGrid(g: CanvasRenderingContext2D, dpr: number) {
  g.strokeStyle = colors().grid;
  g.lineWidth = 1;
  g.setLineDash([2 * dpr, 3 * dpr]);
  g.stroke();
  g.setLineDash([]);
}

// Readouts in columns of three, after a label column. In each column the labels are as wide as
// its longest label and every value has a fixed 10ch slot, so a changing value never moves the
// next column. Scrolls sideways rather than wrapping, so every value keeps its place.
export function Columns({ head, children, className }: { head: ReactNode; children: ReactNode; className?: string }) {
  const cells = Children.toArray(children);
  const cols = Array.from({ length: Math.ceil(cells.length / 3) }, (_, i) => cells.slice(3 * i, 3 * i + 3));
  return (
    <div className={clsx('flex gap-x-5 overflow-x-auto', className)}>
      <div className="flex w-10 shrink-0 flex-col gap-y-1">{head}</div>
      <div className="flex gap-x-12">
        {cols.map((col, i) => <div key={i} className="grid shrink-0 grid-cols-[auto_10ch] content-start gap-x-2 gap-y-1">{col}</div>)}
      </div>
    </div>
  );
}

// One label + value pair: two cells of its column's grid.
export function M({ l, v, hint }: { l: string; v: string; hint?: string }) {
  return (
    <>
      <span title={hint} className="text-muted whitespace-nowrap">{l}</span>
      <span title={hint} className="tabular-nums whitespace-nowrap text-fg">{v}</span>
    </>
  );
}

// A view with a controls sidebar: two columns once `main` (App.tsx) has room. The sidebar stays in view
// while the content scrolls, and scrolls on its own when taller than `main`.
export const SPLIT = 'grid gap-4 @4xl/main:grid-cols-[1fr_300px]';
export const SIDE = '@4xl/main:sticky @4xl/main:top-0 @4xl/main:max-h-[100cqh] @4xl/main:self-start @4xl/main:overflow-y-auto';

export function Panel({ title, right, children, className }: { title?: ReactNode; right?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={clsx('rounded-lg border border-border bg-panel p-4', className)}>
      {(title || right) && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-fg">{title}</h2>
          {right}
        </div>
      )}
      {children}
    </section>
  );
}

export function Seg<T extends string | number>({ value, options, onChange, size = 'sm', className }: {
  value: T;
  options: { id: T; label: ReactNode; title?: string; disabled?: boolean }[];
  onChange: (v: T) => void;
  size?: 'sm' | 'xs';
  className?: string;
}) {
  return (
    <div className={clsx('inline-flex rounded-md border border-border bg-canvas p-0.5', className)} role="radiogroup">
      {options.map((o) => (
        <button
          key={String(o.id)}
          role="radio"
          aria-checked={o.id === value}
          title={o.title}
          disabled={o.disabled}
          onClick={() => onChange(o.id)}
          className={clsx(
            'flex-1 rounded-sm font-medium whitespace-nowrap transition-colors disabled:opacity-35',
            size === 'sm' ? 'px-3 py-1 text-xs' : 'px-2 py-0.5 text-[11px]',
            o.id === value ? 'bg-accent text-on-accent' : 'text-muted hover:text-fg',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

// An xs Seg that turns into a Select where its toolbar (an @container/bar) is narrow.
export function SegOrSelect<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: { id: T; label: string; title?: string; disabled?: boolean }[]; onChange: (v: T) => void;
}) {
  // A pointer pick gives the focus up: Space and the arrows are the scope's keys, and typingIn counts a select.
  // A keyboard pick keeps it, to step on.
  const byPointer = useRef(false);
  const pick = (v: T) => {
    onChange(v);
    if (byPointer.current) (document.activeElement as HTMLElement).blur();
  };
  return (
    <>
      <Seg size="xs" className="@max-[58rem]/bar:hidden" value={value} options={options} onChange={onChange} />
      <span className="hidden @max-[58rem]/bar:inline-flex" onPointerDown={() => { byPointer.current = true; }} onKeyDown={() => { byPointer.current = false; }}>
        <Select label={label} value={value} options={options} onChange={pick} />
      </span>
    </>
  );
}

export function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <label className={clsx('flex items-center justify-between gap-3 text-xs', disabled && 'opacity-40')}>
      <span className="text-muted">{label}</span>
      <button
        role="switch"
        aria-checked={on}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!on)}
        className="flex shrink-0 items-center"
      >
        {/* The track is a child: on touch screens the button is 44px tall (index.css). */}
        <span className={clsx('relative h-5 w-9 rounded-full border transition-colors', on ? 'border-transparent bg-accent' : 'border-border bg-surface')}>
          <span className={clsx('absolute top-px h-4 w-4 rounded-full transition-all', on ? 'left-4.25 bg-knob' : 'left-px bg-knob-off')} />
        </span>
      </button>
    </label>
  );
}

// Steps through a fixed list — the firmware accepts only listed values (V/div, timebase, probe).
export function Stepper({ label, value, display, count, onChange, color }: {
  label: string; value: number; display: string; count: number; onChange: (i: number) => void; color?: string;
}) {
  return (
    <div className="flex items-center justify-between gap-2 text-xs">
      <span className="text-muted">{label}</span>
      <div className="flex items-center rounded-md border border-border bg-canvas">
        <button aria-label={t('{label} down', { label })} disabled={value <= 0} onClick={() => onChange(value - 1)} className="px-1.5 py-1 text-muted hover:text-fg disabled:opacity-30">
          <ChevronLeft size={13} />
        </button>
        <span className="min-w-19.5 text-center font-mono font-semibold tabular-nums" style={{ color }}>{display}</span>
        <button aria-label={t('{label} up', { label })} disabled={value >= count - 1} onClick={() => onChange(value + 1)} className="px-1.5 py-1 text-muted hover:text-fg disabled:opacity-30">
          <ChevronRight size={13} />
        </button>
      </div>
    </div>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 text-xs">
      <span className="text-muted">{label}</span>
      {children}
    </div>
  );
}

export function Select<T extends string | number>({ value, options, onChange, label, off }: {
  value: T; options: { id: T; label: string; disabled?: boolean }[]; onChange: (v: T) => void; label: string; off?: string;
}) {
  return (
    <select
      aria-label={label}
      disabled={!!off}
      title={off}
      value={String(value)}
      onChange={(e) => onChange(options.find((o) => String(o.id) === e.target.value)!.id)}
      className={clsx('rounded-md border border-border bg-canvas px-2 py-1 font-mono text-xs text-fg', off && 'opacity-40')}
    >
      {options.map((o) => <option key={String(o.id)} value={String(o.id)} disabled={o.disabled}>{o.label}</option>)}
    </select>
  );
}

export function Btn({ children, onClick, tone = 'neutral', active, className, title, disabled, popoverTarget, style }: {
  children: ReactNode; onClick?: () => void; tone?: 'neutral' | 'accent' | 'success' | 'danger' | 'amber';
  active?: boolean; className?: string; title?: string; disabled?: boolean; popoverTarget?: string; style?: CSSProperties;
}) {
  const tones = {
    neutral: active ? 'border-accent/60 bg-accent/15 text-fg' : 'border-border bg-surface text-fg hover:border-muted',
    accent: 'border-accent bg-accent text-on-accent hover:brightness-110',
    success: active ? 'border-success bg-success text-on-fill' : 'border-success/40 bg-success/10 text-success hover:bg-success/20',
    danger: active ? 'border-danger bg-danger text-on-danger' : 'border-danger/40 bg-danger/10 text-danger hover:bg-danger/20',
    amber: active ? 'border-amber bg-amber text-on-fill' : 'border-amber/40 bg-amber/10 text-amber hover:bg-amber/20',
  };
  return (
    <button
      title={title}
      disabled={disabled}
      onClick={onClick}
      popoverTarget={popoverTarget}
      style={style}
      className={clsx('inline-flex items-center justify-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-40', tones[tone], className)}
    >
      {children}
    </button>
  );
}

export function Stat({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="rounded-md border border-border bg-canvas px-3 py-2">
      <div className="text-[11px] text-muted">{label}</div>
      <div className={clsx('font-mono text-sm font-semibold tabular-nums', tone ?? 'text-fg')}>{value}</div>
    </div>
  );
}

// A key typed into a field that takes it (the SCPI console, a typed value); a range slider takes none.
export const typingIn = (e: KeyboardEvent) => (e.target as Element).matches('input:not([type="range"]), textarea, select');

// Double-click sets `reset` (null: off, for values where 0 is unwanted, like generator amplitude).
// off: why it can't be used here (disabled, the reason as its tooltip).
export function Slider({ label, value, min, max, step, show, onChange, color, reset = 0, off }: {
  label: string; value: number; min: number; max: number; step: number; show: ReactNode; onChange: (v: number) => void; color?: string;
  reset?: number | null; off?: string;
}) {
  return (
    <label className={clsx('block text-xs', off && 'opacity-40')} title={off}>
      <div className="mb-1 flex justify-between">
        <span className="text-muted">{label}</span>
        <span className="font-mono tabular-nums" style={{ color }}>{show}</span>
      </div>
      <input type="range" disabled={!!off} min={min} max={max} step={step} value={value} onChange={(e) => onChange(+e.target.value)} onDoubleClick={reset === null ? undefined : () => onChange(reset)} className="w-full" style={{ accentColor: color ?? 'var(--color-accent)' }} />
    </label>
  );
}

// A native popover menu under its button: Escape or a click outside closes it. `className`: width and text size;
// `btnClass`: the button's.
export function Menu({ id, trigger, title, className, btnClass, disabled, children }: {
  id: string; trigger: ReactNode; title: string; className: string; btnClass?: string; disabled?: boolean; children: ReactNode;
}) {
  return (
    <>
      <Btn popoverTarget={id} title={title} style={{ anchorName: `--${id}` }} className={btnClass} disabled={disabled}>{trigger}</Btn>
      <div id={id} popover="auto" style={{ positionAnchor: `--${id}` }}
        className={clsx('inset-auto mt-1 mr-0 rounded-md border border-border bg-panel p-1 font-normal text-fg shadow-xl [position-area:bottom_span-left]', className)}>
        {children}
      </div>
    </>
  );
}

// One row of a Menu. A pick closes the menu, unless `keepOpen` (theme and language: to compare).
export function MenuItem({ title, onClick, disabled, danger, pressed, keepOpen, lang, children }: {
  title?: string; onClick?: () => void; disabled?: boolean; danger?: boolean; pressed?: boolean; keepOpen?: boolean; lang?: string; children: ReactNode;
}) {
  return (
    <button
      title={title}
      disabled={disabled}
      aria-pressed={pressed}
      lang={lang}
      onClick={(e) => { if (!keepOpen) e.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover(); onClick?.(); }}
      className={clsx('flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-surface disabled:opacity-40 disabled:hover:bg-transparent', danger && 'text-danger')}
    >
      {children}
    </button>
  );
}

// A native modal <dialog>: focus stays inside, the page behind is inert. With `onClose`, Escape and a click on the
// backdrop close it; without, it waits for an answer from its own buttons (and reopens if the browser closes it anyway).
export function Modal({ onClose, alert, labelledBy, className, children }: {
  onClose?: () => void; alert?: boolean; labelledBy?: string; className?: string; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!ref.current!.open) ref.current!.showModal(); }, []);
  const outside = (e: React.MouseEvent<HTMLDialogElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return e.target === e.currentTarget && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
  };
  return (
    <dialog
      ref={ref}
      role={alert ? 'alertdialog' : undefined}
      aria-labelledby={labelledBy}
      onCancel={(e) => { if (!onClose) e.preventDefault(); }}
      onClose={() => (onClose ? onClose() : ref.current!.showModal())}
      onClick={(e) => { if (onClose && outside(e)) onClose(); }}
      className={clsx('m-auto flex-col rounded-lg border bg-panel text-fg open:flex backdrop:bg-black/60', className)}
    >
      {children}
    </dialog>
  );
}

// A note at the bottom right that waits for an answer (an update to offer); it never takes the focus.
export function Toast({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="fixed right-4 bottom-8 z-40 flex max-w-sm items-start gap-2 rounded-md border border-accent/50 bg-panel px-3 py-2 text-xs text-fg shadow-xl">
      <RefreshCw size={14} className="mt-0.5 shrink-0 text-accent" />
      <div className="space-y-2">{children}</div>
    </div>
  );
}

// A view's whole-page state: waiting, off, or not available.
export function Empty({ icon, text, sub }: { icon: ReactNode; text: string; sub?: string }) {
  return (
    <div className="flex min-h-64 flex-col items-center justify-center gap-2 rounded-lg border border-border bg-panel p-8 text-center">
      <div className="flex items-center gap-2 text-sm font-semibold text-fg">{icon} {text}</div>
      {sub && <p className="text-xs text-muted">{sub}</p>}
    </div>
  );
}
