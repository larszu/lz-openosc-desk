// Wiring diagnosis: when a line decodes into framing/parity errors, re-decode the record already on
// hand with the usual wiring mistakes undone (A/B swapped, wrong baud, wrong framing) and name the
// one that decodes cleanly. Pure, host-side: it reads only volts already fetched, never the device.
import type { SerialByte } from './bytes';
import { autoBaud, autoLevels, BAUDS, decodeLine, levels, type Level, type LineResult, type LineSource, type UartCfg } from './uart';
import { identifyProtocol } from '../protocol/identify';

type Cfg = Omit<UartCfg, 'threshold' | 'hysteresis'>;
export type Fix = Partial<Pick<UartCfg, 'baud' | 'bits' | 'parity' | 'stop' | 'inverted'>>;
type Protocol = { id: string; label: string; score: number };
export type Diagnosis = { fix: Fix; text: string; framingBefore: number; framingAfter: number; protocol?: Protocol; passes: number };

// More than this share of bad characters is a setting or wiring fault, not noise on a good line.
const NEEDS_RATE = 0.2;
// A candidate under this share, with at least CLEAN_MIN characters, decodes cleanly: a few errors
// at the record's cut edges or from one glitch must not disqualify the right setting.
const CLEAN_RATE = 0.02;
const CLEAN_MIN = 8;
// The framings the studio protocols here use (DMX 8N2, TSL 8E1, Sony 9-pin 8O1, the rest 8N1).
const FRAMINGS: Pick<UartCfg, 'bits' | 'parity' | 'stop'>[] = [
  { bits: 8, parity: 'N', stop: 2 }, { bits: 8, parity: 'E', stop: 1 }, { bits: 8, parity: 'O', stop: 1 }, { bits: 8, parity: 'N', stop: 1 },
];

// Characters only: a BREAK is a line state, neither right nor wrong under any setting.
const chars = (bytes: SerialByte[]) => bytes.filter((b) => b.err !== 'break').length;
const lineErrs = (l: LineResult) => l.errors.framing + l.errors.parity;
const errsOf = (lines: LineResult[]) => lines.reduce((n, l) => n + lineErrs(l), 0);
const charsOf = (lines: LineResult[]) => lines.reduce((n, l) => n + chars(l.bytes), 0);
const bytesOf = (lines: LineResult[]) => lines.flatMap((l) => l.bytes);

// A line read with the wrong polarity sits in SPACE between bursts: it decodes as breaks with few or
// no characters, which an error rate alone would miss.
function lineNeeds(l: LineResult): boolean {
  const n = chars(l.bytes);
  return n ? lineErrs(l) / n > NEEDS_RATE : l.errors.break > 0;
}

// identify: an Identify result already scored on these lines' bytes. Without one only the error rate
// decides, so a view can ask on every render without running the decoders.
export function needsDiagnosis(lines: LineResult[], identify?: { verdict: 'ok' | 'not-enough' }): boolean {
  if (lines.some(lineNeeds)) return true;
  return identify?.verdict === 'not-enough' && charsOf(lines) > 0;
}

const fmt = (c: Pick<UartCfg, 'bits' | 'parity' | 'stop'>) => `${c.bits}${c.parity}${c.stop}`;

// The parts of a candidate setting that differ from the current one.
function diff(cfg: Cfg, next: Cfg): Fix {
  const fix: Fix = {};
  for (const k of ['inverted', 'baud', 'bits', 'parity', 'stop'] as const) if (next[k] !== cfg[k]) Object.assign(fix, { [k]: next[k] });
  return fix;
}

function framingText(cfg: Cfg, fix: Fix): string | null {
  const next = { ...cfg, ...fix };
  if (fix.bits === undefined && fix.parity === undefined && fix.stop === undefined) return null;
  if (fix.bits === undefined && fix.stop === undefined) return next.parity === 'N' ? `Frames carry no parity bit: ${fmt(next)}` : `Frames carry a parity bit: ${fmt(next)}`;
  if (fix.bits === undefined && fix.parity === undefined) return next.stop === 2 ? `Two stop bits: ${fmt(next)}` : `${next.stop} stop bit${next.stop === 1 ? '' : 's'}: ${fmt(next)}`;
  return `Frame is ${fmt(next)}, not ${fmt(cfg)}`;
}

// Plain English for one fix; the protocol, when Identify named one, says what the clean decode is.
// pair: the lines are a differential pair (CH1 − CH2, RS-485 or one RS-422 pair); else each line is one
// wire against ground (RS-422 full duplex, TTL, RS-232), where "swapped" means the probe is on the B wire.
export function fixText(cfg: Cfg, fix: Fix, protocol?: { label: string }, pair = true): string {
  const as = protocol ? ` as ${protocol.label}` : '';
  const parts: string[] = [];
  if (fix.inverted === true && pair) parts.push(`Data+ and Data− are swapped (or the line is inverted): decodes cleanly${as} with Inverted on`);
  if (fix.inverted === true && !pair) parts.push(`The probe is on the B (−) wire, or the line is inverted: decodes cleanly${as} with Inverted on (RS-422: probe A (+) against ground)`);
  if (fix.inverted === false) parts.push(`The line is not inverted (idle high): decodes cleanly${as} with Inverted off`);
  if (fix.baud !== undefined) parts.push(`Baud is ${fix.baud}, not ${cfg.baud}`);
  const framing = framingText(cfg, fix);
  if (framing) parts.push(framing);
  if (protocol && fix.inverted === undefined) parts.push(`decodes cleanly${as}`);
  return parts.join('; ');
}

// The standard rates either side of the current one; an off-standard rate has the nearest ones.
function neighbours(baud: number): number[] {
  const below = BAUDS.filter((b) => b < baud).at(-1), above = BAUDS.find((b) => b > baud);
  return [below, above].filter((b): b is number => b !== undefined);
}

// Run lengths do not depend on polarity, so the rate measured on a wrongly inverted line is still right.
function measuredBaud(src: LineSource | undefined, cfg: Cfg, lv: Record<string, Level | null>): number | null {
  if (!src) return null;
  const l = lv[src.line] ?? autoLevels(src.volts);
  return autoBaud(levels(src.volts, l.threshold, l.hysteresis, cfg.inverted), src.dt)?.baud ?? null;
}

type Tried = { cfg: Cfg; fix: Fix; lines: LineResult[]; errs: number; rate: number; ok: boolean; protocol?: Protocol };

function verdictOf(lines: LineResult[], baud: number): { ok: boolean; protocol?: Protocol } {
  const id = identifyProtocol(bytesOf(lines), baud), top = id.candidates[0];
  return id.verdict === 'ok' && top ? { ok: true, protocol: { id: top.id, label: top.label, score: top.score } } : { ok: false };
}

const isClean = (t: Pick<Tried, 'lines' | 'rate'>) => charsOf(t.lines) >= CLEAN_MIN && t.rate < CLEAN_RATE;
const changed = (f: Fix) => Object.keys(f).length;
// Identify-confirmed first, then fewer errors, then the smaller change (the current setting has none).
const better = (a: Tried, b: Tried) => (a.ok !== b.ok ? a.ok : a.rate !== b.rate ? a.rate < b.rate : changed(a.fix) < changed(b.fix));

// sources and levels as SerialDecode / decode_uart decode them; maxPasses caps the decodeLine runs,
// one per source per setting tried (the current one included), so a long duplex record stays bounded.
export function diagnoseWiring(sources: LineSource[], cfg: Cfg, lv: Record<string, Level | null>, maxPasses = 12): Diagnosis | null {
  let passes = 0;
  const tryCfg = (next: Cfg): Tried | null => {
    if (passes + sources.length > maxPasses) return null;
    passes += sources.length;
    const lines = sources.map((s) => decodeLine(s, next, lv[s.line] ?? null));
    const errs = errsOf(lines), n = charsOf(lines), rate = n ? errs / n : 1;
    const t = { cfg: next, fix: diff(cfg, next), lines, errs, rate, ok: false };
    return isClean(t) ? { ...t, ...verdictOf(lines, next.baud) } : t;
  };
  const base = tryCfg(cfg);
  if (!base || (isClean(base) && base.ok)) return null;
  let best: Tried | null = isClean(base) ? base : null;
  const seen = new Set<string>([JSON.stringify(cfg)]);
  const bauds: Tried[] = [];
  const measured = measuredBaud(sources[0], cfg, lv);
  const attempt = (next: Cfg, isBaud = false): boolean => {
    const key = JSON.stringify(next);
    if (seen.has(key)) return true;
    seen.add(key);
    const t = tryCfg(next);
    if (!t) return false;
    if (isBaud) bauds.push(t);
    if (isClean(t) && (!best || better(t, best))) best = t;
    // Nothing later can beat a confirmed, error-free single change: the candidates run smallest change first.
    return !(best && best.ok && best.errs === 0 && changed(best.fix) <= 1);
  };
  const steps: (() => boolean)[] = [
    () => attempt({ ...cfg, inverted: !cfg.inverted }),
    () => measured === null || measured === cfg.baud || attempt({ ...cfg, baud: measured }, true),
    ...neighbours(cfg.baud).map((b) => () => attempt({ ...cfg, baud: b }, true)),
    ...FRAMINGS.map((f) => () => attempt({ ...cfg, ...f })),
    // Both wrong at once: under the wrong polarity every rate decodes badly, so the measured rate (run
    // lengths ignore polarity) is the best baud; without one, the neighbour that came out least bad.
    () => {
      const rated = bauds.reduce<Tried | null>((m, t) => (!m || t.rate < m.rate ? t : m), null);
      const baud = measured !== null && measured !== cfg.baud ? measured : rated?.cfg.baud;
      return baud === undefined || attempt({ ...cfg, baud, inverted: !cfg.inverted });
    },
  ];
  for (const step of steps) if (!step()) break;
  const pick = best as Tried | null;
  if (!pick || pick === base) return null;
  return {
    fix: pick.fix, text: fixText(cfg, pick.fix, pick.protocol, sources.every((x) => x.line.includes('-'))), framingBefore: base.errs, framingAfter: pick.errs, passes,
    ...(pick.protocol ? { protocol: pick.protocol } : {}),
  };
}
