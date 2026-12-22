import { clsx } from 'clsx';
import { Info, Power } from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { ampDp, ampLimit, stepDp, angleWidth, genLabel, HALVED_NOTE, SERVO, SERVO_SPANS, servoDuty, servoWidth, SHAPES, widthAngle, type ServoSpan, type Shape } from '../device';
import { cmdOff, fixedLevelLabel, fixedLevelNote, genHalved, genSpec, levelPanel, shapeOff, useDevice, type Device } from './screens';
import { clamp, fmtHz, fmtStable, parseHz, startsFreqEntry } from '../format';
import { t } from '../i18n';
import { useDev, type State } from '../store';
import { Btn, Panel, Row, Seg, SiField, Slider, Toggle, typingIn, SIDE, SPLIT } from '../ui';

// One period of each shape, y in [0,1].
const WAVE: Record<Shape, (p: number, duty: number) => number> = {
  SIN: (p) => 0.5 + 0.5 * Math.sin(2 * Math.PI * p),
  SQU: (p, d) => (p < d / 100 ? 1 : 0),
  TRI: (p) => (p < 0.5 ? 2 * p : 2 - 2 * p),
  HALF: (p) => (p < 0.5 ? Math.sin(2 * Math.PI * p) : 0),
  POS: (p) => Math.abs(Math.sin(Math.PI * p)),
  RAMP: (p) => p,
};

function path(shape: Shape, duty: number, w: number, h: number, periods: number, pad = 0) {
  const n = 400;
  let d = '';
  for (let i = 0; i <= n; i++) {
    const p = ((i / n) * periods) % 1;
    const x = (i / n) * w;
    const y = pad + (1 - WAVE[shape](p, duty)) * (h - 2 * pad);
    d += `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`;
  }
  return d;
}

// The firmware refuses SOUR:FUNC (-221) while the current frequency is above the new
// shape's limit, so the app must lower the frequency before switching shape.
// Policy: clamp to the new shape's limit and tell the user, so the frequency never changes silently.
function applyShape(freq: number, next: { label: string; max: number }): { freq: number; note: string | null } {
  if (freq <= next.max) return { freq, note: null };
  return { freq: next.max, note: t('{shape} is limited to {max}: frequency lowered from {from}.', { shape: t(next.label), max: fmtHz(next.max), from: fmtHz(freq) }) };
}

// Typing a number anywhere on this view starts a frequency entry. Focusing during keydown, without
// preventDefault, makes the browser type that same key into the field; its focus handler has
// selected the old text, so the key replaces it.
function useTypeToFocus(field: RefObject<HTMLInputElement | null>) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Fields that take digits themselves (the SCPI console) keep them.
      if (startsFreqEntry(e) && !typingIn(e) && !useDev.getState().shot) field.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [field]);
}

type Gen = State['gen'];
type SetGen = (p: Partial<Gen>) => void;

export function Generator() {
  const g = useDev((s) => s.gen);
  const dev = useDevice();
  const patch = useDev((s) => s.patch);
  const set: SetGen = (p) => patch('gen', p);
  const spec = genSpec(dev), level = levelPanel(dev);
  const arb = g.shape === 'ARB';
  const [note, setNote] = useState<string | null>(null);

  const pickShape = (id: Shape) => {
    const next = SHAPES.find((s) => s.id === id)!;
    const r = applyShape(g.freq, { label: next.label, max: spec.maxHz[id] });
    setNote(r.note);
    set({ shape: id, freq: r.freq });
  };

  return (
    <div className={`${SPLIT} @[77rem]/main:grid-cols-[1fr_320px]`}>
      <div className="min-w-0 space-y-4">
        <Panel title={t("Waveform")} right={arb && <span className="rounded border border-accent/40 px-2 py-0.5 text-xs font-semibold text-accent">AWG</span>}>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
            {SHAPES.map((s) => (
              <button
                key={s.id}
                onClick={() => pickShape(s.id)}
                disabled={!!shapeOff(dev, s.id)}
                title={shapeOff(dev, s.id)}
                className={clsx(
                  'flex flex-col items-center gap-1.5 rounded-md border px-2 py-3 transition-colors disabled:cursor-not-allowed disabled:opacity-40',
                  s.id === g.shape ? 'border-accent bg-accent/15 text-fg' : 'border-border bg-canvas text-muted hover:text-fg',
                )}
              >
                <svg viewBox="0 0 64 28" className="h-7 w-16">
                  <path d={path(s.id, g.duty, 64, 28, 2, 3)} fill="none" stroke="currentColor" strokeWidth="2" />
                </svg>
                <span className="text-xs font-medium">{s.label}</span>
                <span className="font-mono text-[10px] text-muted">{spec.maxHz[s.id] ? `≤ ${fmtHz(spec.maxHz[s.id], true)}` : '—'}</span>
              </button>
            ))}
          </div>
        </Panel>

        <Panel
          title={t('Frequency')}
          right={<span className={clsx('rounded border px-2 py-0.5 text-xs font-semibold', g.out ? 'border-success/40 text-success' : 'border-border text-muted')}>{g.out ? t('OUTPUT ON') : t('OUTPUT OFF')}</span>}
        >
          {g.shape === 'ARB' ? (
            <p className="flex items-center justify-center gap-1.5 py-6 text-sm text-muted">
              <Info size={15} /> {t('The meter plays its arbitrary waveform: set its rate on the Arbitrary workspace.')}
            </p>
          ) : (
            <FrequencyControls g={g} label={genLabel(g.shape)} max={spec.maxHz[g.shape]} minHz={spec.minHz} note={note} setNote={setNote} set={set} />
          )}
        </Panel>

        {!arb && <Preview g={g as Gen & { shape: Shape }} dev={dev} />}
      </div>

      <aside className={`space-y-4 ${SIDE}`}>
        <OutputPanel g={g} dev={dev} over={g.shape !== 'ARB' && g.freq > spec.maxHz[g.shape]} set={set} />

        {g.shape === 'SQU' && <SquarePanel g={g} dev={dev} set={set} />}
        {level === 'dac' ? <LevelPanel g={g} set={set} /> : level === 'amp' ? <AmplitudePanel g={g} set={set} /> : <LogicLevelPanel dev={dev} />}
        {spec.offset && <OffsetPanel g={g} o={spec.offset} set={set} />}
        <ServoPanel g={g} set={set} />

        {!cmdOff(dev, 'OUTP:STAR') && (
          <Panel title={t('Power-on')}>
            <Toggle label={t('Restore output at power-on')} on={g.startup} onChange={(startup) => set({ startup })} />
          </Panel>
        )}
      </aside>
    </div>
  );
}

// The frequency entry of a built-in shape (under AWG the meter's rate is set on the Arbitrary workspace).
function FrequencyControls({ g, label, max, minHz, note, setNote, set }: {
  g: Gen; label: string; max: number; minHz: number; note: string | null; setNote: (n: string | null) => void; set: SetGen;
}) {
  const freqField = useRef<HTMLInputElement>(null);
  useTypeToFocus(freqField);
  const over = g.freq > max;
  const clampFreq = (f: number) => clamp(f, minHz, max);
  const commitFreq = (text: string) => {
    const f = parseHz(text);
    if (f === null) setNote(t('"{text}" is not a frequency: try 1k, 2.5 MHz or 500 mHz.', { text: text.trim() }));
    else if (f < minHz) setNote(t('"{text}" is below the generator\'s {min} minimum.', { text: text.trim(), min: fmtStable(minHz, 'Hz', 1).text }));
    else { setNote(f > max ? t('{shape} is limited to {max}.', { shape: label, max: fmtHz(max) }) : null); set({ freq: clampFreq(f) }); }
  };
  return (
    <div className="flex flex-col items-center gap-4 py-4">
      <SiField
        inputRef={freqField}
        label={t('Frequency')}
        value={g.freq}
        fmt={fmtHz}
        onCommit={commitFreq}
        className={clsx(
          'w-full max-w-xl bg-transparent text-center font-mono text-[length:clamp(2.5rem,7vw,5.5rem)] leading-none font-bold tabular-nums outline-none',
          over ? 'text-danger' : g.out ? 'text-success' : 'text-accent',
        )}
      />
      <div className="flex flex-wrap justify-center gap-1.5">
        {['÷10', '÷2', '×2', '×10'].map((k) => (
          <button
            key={k}
            onClick={() => set({ freq: clampFreq(g.freq * { '÷10': 0.1, '÷2': 0.5, '×2': 2, '×10': 10 }[k]!) })}
            className="rounded-md border border-border bg-canvas px-3 py-1 font-mono text-xs text-muted hover:text-fg"
          >
            {k}
          </button>
        ))}
        <span className="mx-1 w-px bg-border" />
        {[50, 1000, 10_000, 100_000, 1_000_000].map((f) => (
          <button key={f} disabled={f > max} onClick={() => set({ freq: f })} className="rounded-md border border-border bg-canvas px-3 py-1 font-mono text-xs text-muted hover:text-fg disabled:opacity-30">
            {fmtHz(f, true)}
          </button>
        ))}
      </div>
      <div className="w-full max-w-xl">
        <div className="h-1.5 overflow-hidden rounded-full bg-surface">
          <div className={clsx('h-full', over ? 'bg-danger' : 'bg-accent')} style={{ width: `${Math.min(100, (Math.log10(g.freq / minHz) / Math.log10(max / minHz)) * 100)}%` }} />
        </div>
        <div className="mt-1 flex justify-between font-mono text-[10px] text-muted">
          <span>{fmtHz(minHz, true)}</span>
          <span className={over ? 'text-danger' : undefined}>{over ? t('over the shape limit') : t('{shape} max {max}', { shape: label, max: fmtHz(max, true) })}</span>
        </div>
      </div>
      {note && <p className="flex items-center gap-1.5 text-xs text-amber"><Info size={13} /> {note}</p>}
    </div>
  );
}

function Preview({ g, dev }: { g: Gen & { shape: Shape }; dev: Device }) {
  // DAC levels: the codes as set. Amplitude: the nominal amplitude on a 0–5 V scale. Fixed: its fixed logic level.
  const level = levelPanel(dev);
  const [lo, hi, label] = level === 'dac'
    ? [g.low / 4095, g.high / 4095, t('DAC code {low} → {high}', { low: g.low, high: g.high })]
    : level === 'amp' ? [0, g.amp / 5, t('Amplitude {amp} V (nominal)', { amp: g.amp.toFixed(1) })] : [0, 0.6, fixedLevelLabel(dev)!];
  const y = (v: number) => 170 - v * 160;
  return (
    <Panel title={t('Preview')} right={<span className="font-mono text-[11px] text-muted">{label}</span>}>
      <svg viewBox="0 0 800 180" className="h-44 w-full" preserveAspectRatio="none">
        {[0, 1, 2, 3].map((i) => <line key={i} x1={i * 200} x2={i * 200} y1="0" y2="180" className="stroke-chart-grid" strokeDasharray="3 5" />)}
        <line x1="0" x2="800" y1={y(hi)} y2={y(hi)} className="stroke-muted" strokeOpacity={1 / 3} strokeDasharray="6 6" />
        <line x1="0" x2="800" y1={y(lo)} y2={y(lo)} className="stroke-muted" strokeOpacity={1 / 3} strokeDasharray="6 6" />
        <g transform={`translate(0 ${y(hi)})`}>
          <path d={path(g.shape, g.duty, 800, (hi - lo) * 160, 4)} fill="none" className={g.out ? 'stroke-success' : 'stroke-accent'} strokeWidth="2.5" vectorEffect="non-scaling-stroke" />
        </g>
      </svg>
    </Panel>
  );
}

function SquarePanel({ g, dev, set }: { g: Gen; dev: Device; set: SetGen }) {
  const { duty } = genSpec(dev), levels = levelPanel(dev) === 'dac';
  return (
    <Panel title={t('Square')}>
      <div className="space-y-3">
        <Slider label={t('Duty cycle')} value={g.duty} min={duty.min} max={duty.max} step={duty.step} show={`${g.duty.toFixed(1)} %`} onChange={(d) => set({ duty: d })} reset={null} />
        {levels && (
          <Row label={t('Drive')}>
            <Seg size="xs" value={g.drive} options={[{ id: 'FACT', label: t('Factory') }, { id: 'PWM', label: 'PWM' }]} onChange={(drive) => set({ drive })} />
          </Row>
        )}
      </div>
    </Panel>
  );
}

// A 50 Hz square by pulse width or angle. Leaves the output as it is (genDiff leaves AWG and orders the commands).
const ms = (us: number) => `${(us / 1000).toFixed(2)} ms`;
const SPAN_OPTS = (Object.keys(SERVO_SPANS) as ServoSpan[]).map((id) => ({ id, label: SERVO_SPANS[id].map((us) => (us / 1000).toFixed(1)).join('–') + ' ms' }));
function ServoPanel({ g, set }: { g: Gen; set: SetGen }) {
  const { angle, span } = useDev((s) => s.servo);
  const setServo = (p: Partial<State['servo']>) => useDev.setState((s) => ({ servo: { ...s.servo, ...p } }));
  const width = servoWidth(g), deg = width === null ? null : widthAngle(width, span);
  const play = (us: number) => set({ shape: 'SQU', freq: SERVO.hz, duty: servoDuty(us) });
  return (
    <Panel title={t('Servo tester')}>
      <div className="space-y-3">
        <Seg size="xs" value={angle ? 'A' : 'W'} options={[{ id: 'W', label: t('Width') }, { id: 'A', label: t('Angle') }]} onChange={(m) => setServo({ angle: m === 'A' })} />
        {angle ? (
          <>
            <Row label={t('Span')}><Seg size="xs" value={span} options={SPAN_OPTS} onChange={(sp) => setServo({ span: sp })} /></Row>
            <Slider label={t('Angle')} value={deg ?? 90} min={0} max={180} step={1} reset={null} show={deg === null ? '—' : `${deg.toFixed(0)}° · ${ms(width!)}`} onChange={(d) => play(angleWidth(d, span))} />
            <div className="flex flex-wrap gap-1.5">{[0, 45, 90, 135, 180].map((d) => <Btn key={d} active={width === angleWidth(d, span)} onClick={() => play(angleWidth(d, span))}>{d}°</Btn>)}</div>
          </>
        ) : (
          <>
            <Slider label={t('Pulse width')} value={width ?? 1500} min={SERVO.min} max={SERVO.max} step={SERVO.step} reset={null} show={width === null ? '—' : ms(width)} onChange={play} />
            <div className="flex flex-wrap gap-1.5">{[1000, 1500, 2000].map((us) => <Btn key={us} active={width === us} onClick={() => play(us)}>{(us / 1000).toFixed(1)} ms</Btn>)}</div>
          </>
        )}
        <p className="flex gap-1.5 text-[11px] text-muted">
          <Info size={13} className="shrink-0" />
          {t('Sets a 50 Hz square; the output stays as it is. Power the servo from its own 5 V supply, join the grounds, generator on the signal wire. Check the pulse and a 3–5 V level on the scope.')}
        </p>
      </div>
    </Panel>
  );
}

// ZT703S: DAC level profiles and raw codes. Low above High is refused (-222, generator Settings::valid),
// so each slider stops at the other.
function LevelPanel({ g, set }: { g: Gen; set: SetGen }) {
  return (
    <Panel title={t('Level')}>
      <div className="space-y-3">
        <Seg size="xs" className="w-full" value={g.prof} options={[{ id: 'DED', label: t('Dedicated') }, { id: 'LOW', label: t('Low') }, { id: 'HIGH', label: t('High') }, { id: 'CUST', label: t('Custom') }]} onChange={(prof) => set({ prof })} />
        {(['low', 'high'] as const).map((k) => (
          <Slider
            key={k} label={k === 'low' ? t('Low code') : t('High code')} value={g[k]} min={0} max={4095} step={1} show={g[k]} reset={null}
            onChange={(c) => set({ [k]: k === 'low' ? Math.min(c, g.high) : Math.max(c, g.low), prof: 'CUST' })}
          />
        ))}
        <p className="flex gap-1.5 text-[11px] text-muted">
          <Info size={13} className="shrink-0" />
          {t('Raw DAC codes 0–4095. This generator has no voltage calibration; measure the output with the scope.')}
        </p>
      </div>
    </Panel>
  );
}

function OutputPanel({ g, dev, over, set }: { g: Gen; dev: Device; over: boolean; set: SetGen }) {
  return (
    <Panel title={t('Output')}>
      <button
        onClick={() => set({ out: !g.out })}
        disabled={over}
        className={clsx(
          'flex w-full items-center justify-center gap-2 rounded-lg border py-4 text-base font-bold transition-all disabled:opacity-40',
          g.out ? 'border-success bg-success/15 text-success shadow-[0_0_24px_color-mix(in_srgb,var(--color-success)_var(--glow-box),transparent)]' : 'border-border bg-canvas text-muted hover:text-fg',
        )}
      >
        <Power size={18} /> {g.out ? t('ON') : t('OFF')}
      </button>
      <p className="mt-2 text-[11px] text-muted">{t('Output keeps running when you switch to another view.')}</p>
      {genHalved(dev, g) && <p className="mt-2 flex gap-1.5 text-[11px] text-amber"><Info size={13} className="shrink-0" /> {t(HALVED_NOTE)}</p>}
    </Panel>
  );
}

// The 'amp' level (ZT706S module): 0.1 V steps, capped by shape and frequency (ampLimit).
function AmplitudePanel({ g, set }: { g: Gen; set: SetGen }) {
  const gen = genSpec(useDevice()), cap = ampLimit(gen, g.shape, g.freq), dp = ampDp(gen), a = gen.amp;
  return (
    <Panel title={t('Amplitude')}>
      <div className="space-y-3">
        <Slider
          label={t('Amplitude')} value={Math.min(g.amp, cap)} min={a?.min ?? 0} max={cap} step={a?.step ?? 0.1} reset={null}
          show={<span className={clsx(g.amp > cap && 'text-danger')}>{g.amp.toFixed(dp)} V</span>} onChange={(v) => set({ amp: +v.toFixed(dp) })}
        />
        <p className="flex gap-1.5 text-[11px] text-muted">
          <Info size={13} className="shrink-0" />
          {a && t(a.note.text, { cap: cap.toFixed(dp) })}
        </p>
      </div>
    </Panel>
  );
}

// SOUR:VOLT:OFFS (contract GENOFF).
function OffsetPanel({ g, o, set }: { g: Gen; o: { min: number; max: number; step: number }; set: SetGen }) {
  const dp = stepDp(o.step);
  return (
    <Panel title={t('DC offset')}>
      <Slider label={t('DC offset')} value={g.offset} min={o.min} max={o.max} step={o.step} show={`${g.offset.toFixed(dp)} V`} onChange={(v) => set({ offset: +v.toFixed(dp) })} />
    </Panel>
  );
}

// ZT702S: a square wave at a fixed logic level, nothing to set (SOUR:VOLT is refused with -241).
function LogicLevelPanel({ dev }: { dev: Device }) {
  return (
    <Panel title={t('Level')}>
      <p className="flex gap-1.5 text-[11px] text-muted">
        <Info size={13} className="shrink-0" />
        {fixedLevelNote(dev)}
      </p>
    </Panel>
  );
}
