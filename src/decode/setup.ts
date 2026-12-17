// Setting up the instrument's protocol decoder over SCPI (DEC:* writes, bve/OpenOSC a9afd46,
// docs/SCPI_DESKTOP.md "Protocol decoder setup"). Pure: the field table mirrors the firmware's Node
// table (src/scpi/decode_settings.cpp) so a value it would refuse (-222) is caught before it is sent.
// Firmware 0.21.19 has no setter (every DEC: setting is -113): io/decode.ts probes which one runs.
import { parseSI } from '../format';

export const SETUP_PROTOCOLS = ['UART', 'RS232', 'RS485', 'DMX512', 'I2C', 'SPI', 'LIN', 'CAN'] as const;
export type DecProtocol = (typeof SETUP_PROTOCOLS)[number];
const PROTOCOL_LABEL: Record<DecProtocol, string> = {
  UART: 'UART (TTL)', RS232: 'RS-232', RS485: 'RS-485 / RS-422', DMX512: 'DMX512', I2C: 'I²C', SPI: 'SPI', LIN: 'LIN', CAN: 'CAN / CAN FD',
};

// RS-422 has no decoder of its own in the firmware: the RS-485 decoder reads it with the same settings,
// CH1 − CH2 on one pair (bve/OpenOSC docs/DECODER_RS485_DMX512.md, "RS-422"). So it is offered as its
// own choice that sets up the RS-485 decoder differentially.
export const RS422_HINT = 'RS-422 = differential like RS-485; one pair per direction';
export type DecChoice = DecProtocol | 'RS422';
type Choice = { id: DecChoice; label: string };
export const DEC_CHOICES: readonly Choice[] = SETUP_PROTOCOLS.flatMap((p): Choice[] =>
  p === 'RS485' ? [{ id: p, label: 'RS-485' }, { id: 'RS422', label: 'RS-422' }] : [{ id: p, label: PROTOCOL_LABEL[p] }]);
// The decoder protocol a choice runs on.
export const choiceProtocol = (c: DecChoice): DecProtocol => (c === 'RS422' ? 'RS485' : c);
// The choice a form shows: the device only knows RS485, so RS-422 is what the user picked (rs422).
export const choiceOf = (p: DecProtocol | null, rs422: boolean): DecChoice | null => (p === 'RS485' && rs422 ? 'RS422' : p);

// Short-form keywords, the way queries answer them.
const CHANNELS = ['CHAN1', 'CHAN2'] as const;
const PARITIES = ['NONE', 'EVEN', 'ODD', 'MARK', 'SPAC'] as const;
const ORDERS = ['LSBF', 'MSBF'] as const;
const POLARITIES = ['NORM', 'INV'] as const;
const RS485_SOURCES = ['DIFF', 'CHAN1', 'CHAN2'] as const;
const CAN_SOURCES = ['CHAN1', 'CHAN2', 'DIFF'] as const;
const CHECKSUMS = ['CLAS', 'ENH'] as const;
const WORD_STARTS = ['PAUS', 'MAN'] as const;
const HYST_MODES = ['AUTO', 'MAN'] as const;
type Of<T extends readonly string[]> = T[number];

// Every setting the decoder keeps, in display units (V, %, s, stop bits as 1/1.5/2). Settings are shared
// between protocols as on the instrument: UART, RS-232 and RS-485 share the framing; UART, RS-232, LIN
// and an RS-485 receiver share `channel`. protocol: null while the decoder is off, since DEC:PROT?
// then answers OFF and the kept protocol is not readable.
export type DecSettings = {
  protocol: DecProtocol | null; on: boolean;
  baud: number; bits: number; parity: Of<typeof PARITIES>; stop: number; uartOrder: Of<typeof ORDERS>;
  uartPolarity: Of<typeof POLARITIES>; channel: Of<typeof CHANNELS>; rs232Thr: number;
  rs485Source: Of<typeof RS485_SOURCES>; rs485Polarity: Of<typeof POLARITIES>; rs485Thr: number;
  i2cSda: Of<typeof CHANNELS>;
  spiSclk: Of<typeof CHANNELS>; spiMode: number; spiBits: number; spiOrder: Of<typeof ORDERS>;
  spiWord: Of<typeof WORD_STARTS>; spiPause: number; spiPoint: number;
  linBaud: number; linChecksum: Of<typeof CHECKSUMS>;
  canSource: Of<typeof CAN_SOURCES>; canBitrate: number; canSample: number; fdBitrate: number; fdSample: number; canThr: number;
  thr1: number; thr2: number; hystMode: Of<typeof HYST_MODES>; hyst: number;
};
type FieldKey = Exclude<keyof DecSettings, 'protocol' | 'on'>;
export type DecEdits = Partial<DecSettings>;

// The firmware's defaults (the decoder starts off, with no protocol).
export const SETUP_DEFAULTS: DecSettings = {
  protocol: null, on: false,
  baud: 115200, bits: 8, parity: 'NONE', stop: 1, uartOrder: 'LSBF', uartPolarity: 'NORM', channel: 'CHAN1', rs232Thr: 0,
  rs485Source: 'DIFF', rs485Polarity: 'NORM', rs485Thr: 0, i2cSda: 'CHAN1',
  spiSclk: 'CHAN2', spiMode: 0, spiBits: 8, spiOrder: 'MSBF', spiWord: 'PAUS', spiPause: 10e-6, spiPoint: 0,
  linBaud: 19200, linChecksum: 'ENH',
  canSource: 'CHAN1', canBitrate: 500000, canSample: 75, fdBitrate: 2000000, fdSample: 75, canThr: 0.7,
  thr1: 1.65, thr2: 1.65, hystMode: 'AUTO', hyst: 0.2,
};

// scale: display unit → the firmware's whole unit (mV, half stop bits, ‰, ns); a value must be a whole
// one of those (the firmware refuses one between two steps with -222).
type Kind = 'choice' | 'int' | 'volt' | 'stop' | 'pct' | 'sec';
const SCALE: Record<Kind, number> = { choice: 1, int: 1, volt: 1e3, stop: 2, pct: 10, sec: 1e9 };
export type SetupField = { key: FieldKey; header: string; label: string; kind: Kind; tokens?: readonly string[]; low: number; high: number };
const BAUD = { low: 50, high: 20_000_000 }, MV = 400;
const f = (key: FieldKey, header: string, label: string, kind: Kind, low = 0, high = 0, tokens?: readonly string[]): SetupField =>
  ({ key, header, label, kind, low, high, ...(tokens ? { tokens } : {}) });
const choice = (key: FieldKey, header: string, label: string, tokens: readonly string[]) => f(key, header, label, 'choice', 0, tokens.length - 1, tokens);

// In the firmware's table order. LIN:SOUR and UART:SOUR are one setting (channel), as on the instrument.
const F = {
  thr1: f('thr1', 'DEC:THR:CHAN1', 'CH1 threshold (V)', 'volt', -MV, MV),
  thr2: f('thr2', 'DEC:THR:CHAN2', 'CH2 threshold (V)', 'volt', -MV, MV),
  hystMode: choice('hystMode', 'DEC:HYST:MODE', 'Hysteresis', HYST_MODES),
  hyst: f('hyst', 'DEC:HYST', 'Hysteresis band (V)', 'volt', 0, 100),
  baud: f('baud', 'DEC:UART:BAUD', 'Baud', 'int', BAUD.low, BAUD.high),
  bits: f('bits', 'DEC:UART:BITS', 'Data bits', 'int', 5, 9),
  parity: choice('parity', 'DEC:UART:PAR', 'Parity', PARITIES),
  stop: f('stop', 'DEC:UART:STOP', 'Stop bits', 'stop', 1, 2),
  uartOrder: choice('uartOrder', 'DEC:UART:BITO', 'Bit order', ORDERS),
  uartPolarity: choice('uartPolarity', 'DEC:UART:POL', 'Polarity', POLARITIES),
  uartSource: choice('channel', 'DEC:UART:SOUR', 'Source', CHANNELS),
  rs232Thr: f('rs232Thr', 'DEC:RS232:THR', 'Threshold (V)', 'volt', -25, 25),
  rs485Source: choice('rs485Source', 'DEC:RS485:SOUR', 'Source', RS485_SOURCES),
  rs485Polarity: choice('rs485Polarity', 'DEC:RS485:POL', 'Polarity', POLARITIES),
  rs485Thr: f('rs485Thr', 'DEC:RS485:THR', 'Differential threshold (V)', 'volt', -MV, MV),
  i2cSda: choice('i2cSda', 'DEC:I2C:SDA', 'SDA on (SCL on the other)', CHANNELS),
  spiSclk: choice('spiSclk', 'DEC:SPI:SCLK', 'Clock on (data on the other)', CHANNELS),
  spiMode: f('spiMode', 'DEC:SPI:MODE', 'Mode', 'int', 0, 3),
  spiBits: f('spiBits', 'DEC:SPI:BITS', 'Bits a word', 'int', 4, 16),
  spiOrder: choice('spiOrder', 'DEC:SPI:BITO', 'Bit order', ORDERS),
  spiWord: choice('spiWord', 'DEC:SPI:WORD', 'Word start', WORD_STARTS),
  spiPause: f('spiPause', 'DEC:SPI:PAUS', 'Pause', 'sec', 1e-9, 0.1),
  spiPoint: f('spiPoint', 'DEC:SPI:POIN', 'First word at point', 'int', 0, 2147483647),
  linBaud: f('linBaud', 'DEC:LIN:BAUD', 'Baud', 'int', BAUD.low, BAUD.high),
  linChecksum: choice('linChecksum', 'DEC:LIN:CHEC', 'Checksum', CHECKSUMS),
  linSource: choice('channel', 'DEC:LIN:SOUR', 'Source', CHANNELS),
  canSource: choice('canSource', 'DEC:CAN:SOUR', 'Source', CAN_SOURCES),
  canBitrate: f('canBitrate', 'DEC:CAN:BITR', 'Bit rate', 'int', 5000, 1_000_000),
  canSample: f('canSample', 'DEC:CAN:SAMP', 'Sample point (%)', 'pct', 10, 90),
  fdBitrate: f('fdBitrate', 'DEC:CAN:FD:BITR', 'FD data bit rate', 'int', 5000, 10_000_000),
  fdSample: f('fdSample', 'DEC:CAN:FD:SAMP', 'FD sample point (%)', 'pct', 10, 90),
  canThr: f('canThr', 'DEC:CAN:THR', 'Differential threshold (V)', 'volt', -MV, MV),
} as const;

// The fields each protocol decodes with, in the firmware's table order. RS-232 has no single-ended
// threshold (its own ±25 V one) and a fixed inverted polarity; DMX512 is fixed at 250k 8N2.
const SINGLE = [F.thr1, F.thr2];
const HYST = [F.hystMode, F.hyst];
const FRAMING = [F.baud, F.bits, F.parity, F.stop, F.uartOrder];
const RS485 = [F.rs485Source, F.rs485Polarity, F.rs485Thr];
export const FIELDS: Record<DecProtocol, readonly SetupField[]> = {
  UART: [...SINGLE, ...HYST, ...FRAMING, F.uartPolarity, F.uartSource],
  RS232: [...HYST, ...FRAMING, F.uartSource, F.rs232Thr],
  RS485: [...SINGLE, ...HYST, ...FRAMING, ...RS485],
  DMX512: [...SINGLE, ...HYST, ...RS485],
  I2C: [...SINGLE, ...HYST, F.i2cSda],
  SPI: [...SINGLE, ...HYST, F.spiSclk, F.spiMode, F.spiBits, F.spiOrder, F.spiWord, F.spiPause, F.spiPoint],
  LIN: [...SINGLE, ...HYST, F.linBaud, F.linChecksum, F.linSource],
  CAN: [...SINGLE, ...HYST, F.canSource, F.canBitrate, F.canSample, F.fdBitrate, F.fdSample, F.canThr],
};

// The fields the setup form shows: the band only in manual hysteresis, the SPI pause or start point
// only for the word start that uses it. Hidden ones are still kept and sent when changed.
export function shownFields(s: DecSettings): readonly SetupField[] {
  if (!s.protocol) return [];
  return FIELDS[s.protocol].filter((x) => !(x.key === 'hyst' && s.hystMode === 'AUTO') && !(x.key === 'spiPause' && s.spiWord === 'MAN') && !(x.key === 'spiPoint' && s.spiWord === 'PAUS'));
}

// A value as the form shows it: times in µs, volts to the mV.
export function fieldText(x: SetupField, v: string | number): string {
  if (x.kind === 'sec') return `${trim(((v as number) * 1e6).toFixed(3))} us`;
  return x.kind === 'choice' ? String(v) : argText(x, v);
}

// ---------------------------------------------------------------- presets

// rs422: an RS-422 link (point to point, one pair per direction), set up as the RS-485 decoder on CH1 − CH2.
export type Preset = { id: string; label: string; protocol: DecProtocol; values: DecEdits; rs422?: true };
const RS485_DIFF: DecEdits = { rs485Source: 'DIFF', rs485Polarity: 'NORM', rs485Thr: 0 };

// The edits a choice makes: its protocol, switched on; RS-422 also the differential source, since a
// receiver output (RO on CH1 or CH2) is an RS-485 bus tap, not an RS-422 pair. Polarity is kept: it
// is set from the idle line, as for RS-485.
export const choiceEdits = (c: DecChoice): DecEdits =>
  c === 'RS422' ? { protocol: 'RS485', on: true, rs485Source: 'DIFF', rs485Thr: 0 } : { protocol: c, on: true };
const frame = (baud: number, parity: DecSettings['parity']): DecEdits => ({ baud, bits: 8, parity, stop: 1, uartOrder: 'LSBF' });
const pelco = (baud: number): Preset => ({ id: `pelcod-${baud}`, label: `Pelco-D ${baud} 8N1`, protocol: 'RS485', values: { ...RS485_DIFF, ...frame(baud, 'NONE') } });
export const SETUP_PRESETS: readonly Preset[] = [
  { id: 'sony9', label: 'Sony 9-pin (RS-422, 38400 8O1)', protocol: 'RS485', values: { ...RS485_DIFF, ...frame(38400, 'ODD') }, rs422: true },
  { id: 'visca', label: 'VISCA (RS-232, 9600 8N1)', protocol: 'RS232', values: frame(9600, 'NONE') },
  pelco(2400), pelco(4800), pelco(9600),
  { id: 'tsl31', label: 'TSL 3.1 (RS-422, 38400 8E1)', protocol: 'RS485', values: { ...RS485_DIFF, ...frame(38400, 'EVEN') }, rs422: true },
  { id: 'dmx', label: 'DMX512 (RS-485, 250k 8N2)', protocol: 'DMX512', values: RS485_DIFF },
  { id: 'probel', label: 'Probel SW-P-08 (RS-422/485, 38400 8N1)', protocol: 'RS485', values: { ...RS485_DIFF, ...frame(38400, 'NONE') } },
  { id: 'panaptz', label: 'Panasonic PTZ (RS-422, 9600 8N1)', protocol: 'RS485', values: { ...RS485_DIFF, ...frame(9600, 'NONE') }, rs422: true },
  { id: 'ascii', label: 'ASCII line (RS-232, 9600 8N1)', protocol: 'RS232', values: frame(9600, 'NONE') },
  { id: 'midi', label: 'MIDI (TTL after opto, 31250 8N1)', protocol: 'UART', values: { ...frame(31250, 'NONE'), uartPolarity: 'NORM' } },
];

// The edits a preset makes: its protocol, switched on, with its framing.
export const presetEdits = (p: Preset): DecEdits => ({ ...p.values, protocol: p.protocol, on: true });

// The preset for a protocol-panel or Identify id (src/protocol/index.ts PROTOCOLS). Pelco-D runs at
// 2400, 4800 or 9600: the one matching the line's rate, else its standard 2400.
export function presetForProtocol(id: string, baud?: number): Preset | null {
  const key = id === 'pelcod' ? `pelcod-${[2400, 4800, 9600].includes(baud ?? 0) ? baud : 2400}` : id === 'tsl' ? 'tsl31' : id;
  return SETUP_PRESETS.find((p) => p.id === key) ?? null;
}

// ---------------------------------------------------------------- commands

const whole = (v: number, kind: Kind) => Math.round(v * SCALE[kind]);
// On a step: the scaled value within a rounding hair of a whole one (decode_settings.cpp whole()).
const onStep = (v: number, kind: Kind) => Math.abs(v * SCALE[kind] - whole(v, kind)) <= 1e-6 * Math.max(1, Math.abs(v * SCALE[kind]));
const trim = (x: string) => x.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');

// A value as the command's argument: volts and percent in decimal, times in ns with their unit (never
// in exponent notation), stop bits as 1/1.5/2.
export function argText(field: SetupField, v: string | number): string {
  if (field.kind === 'choice') return String(v);
  const n = v as number;
  if (field.kind === 'volt') return trim((whole(n, 'volt') / 1e3).toFixed(3));
  if (field.kind === 'pct') return trim((whole(n, 'pct') / 10).toFixed(1));
  if (field.kind === 'sec') return `${whole(n, 'sec')}NS`;
  if (field.kind === 'stop') return trim((whole(n, 'stop') / 2).toFixed(1));
  // Rounded like every other kind: validateSetup lets a hair off a whole count through (38400.01), which
  // the firmware's own tolerance (8 ulp) would refuse with -222.
  return String(whole(n, 'int'));
}

const fieldLine = (field: SetupField, s: DecSettings) => `${field.header} ${argText(field, s[field.key])}`;
const differs = (field: SetupField, a: DecSettings, b: DecSettings) =>
  field.kind === 'choice' ? a[field.key] !== b[field.key] : whole(a[field.key] as number, field.kind) !== whole(b[field.key] as number, field.kind);

// The DEC: lines that take the decoder from prev to next: only the fields next's protocol uses that
// changed, in the firmware's order. Switching off goes first (nothing re-decodes after each line);
// selecting the protocol goes last, so the decoder turns on with the final framing. CAN FD: the data
// rate may never be below the nominal one (-221), so raising the nominal rate sets FD first, lowering it
// sets the nominal rate first.
export function setupCommands(prev: DecSettings, next: DecSettings): string[] {
  const out: string[] = [];
  if (prev.on && !next.on) out.push('DEC:PROT OFF');
  if (next.protocol) {
    const changed = FIELDS[next.protocol].filter((x) => differs(x, prev, next));
    if (next.canBitrate > prev.canBitrate) {
      const fd = changed.findIndex((x) => x.key === 'fdBitrate'), nominal = changed.findIndex((x) => x.key === 'canBitrate');
      if (fd > nominal && nominal >= 0) changed.splice(nominal, 0, changed.splice(fd, 1)[0]);
    }
    out.push(...changed.map((x) => fieldLine(x, next)));
  }
  if (next.on && next.protocol && (!prev.on || prev.protocol !== next.protocol)) out.push(`DEC:PROT ${next.protocol}`);
  return out;
}

// What the firmware would refuse, said per field before anything is sent. Empty when all is fine.
export function validateSetup(s: DecSettings): string[] {
  if (!s.protocol) return s.on ? ['Choose a protocol to switch the decoder on'] : [];
  const out: string[] = [];
  for (const x of FIELDS[s.protocol]) {
    const v = s[x.key];
    if (x.kind === 'choice') { if (!x.tokens!.includes(v as string)) out.push(`${x.label}: one of ${x.tokens!.join(', ')}`); continue; }
    const n = v as number;
    const ok = Number.isFinite(n) && onStep(n, x.kind) && n >= x.low - 1e-12 && n <= x.high + 1e-12 && (x.kind !== 'stop' || [1, 1.5, 2].includes(n));
    if (!ok) out.push(`${x.label}: ${rangeText(x)}`);
  }
  if (s.protocol === 'CAN' && s.fdBitrate < s.canBitrate) out.push('FD data bit rate: not below the nominal bit rate');
  return out;
}

function rangeText(x: SetupField): string {
  if (x.kind === 'stop') return '1, 1.5 or 2';
  if (x.kind === 'sec') return '1 ns to 100 ms in 1 ns steps';
  const step = { int: 'whole numbers', volt: '1 mV steps', pct: '0.1 % steps' }[x.kind as 'int' | 'volt' | 'pct'];
  return `${x.low} to ${x.high}, ${step}`;
}

// A typed value in the field's display unit: counts take k/M/G (38.4k), volts V/mV, times s/ms/us/ns,
// percent an optional %. Null when it is no number.
export function parseFieldInput(x: SetupField, text: string): number | null {
  // parseSI strips a unit the text ends with: '' would match every text, so counts get one no text has.
  const unit = { int: '\0', volt: 'V', pct: '%', sec: 's', stop: '\0', choice: '\0' }[x.kind];
  const v = parseSI(text, unit);
  return v === null ? null : x.kind === 'int' ? +v.toFixed(6) : v;
}

// ---------------------------------------------------------------- readback

// The queries that read a protocol's settings, with the switch first.
export const setupQueries = (p: DecProtocol | null) => ['DEC:STAT?', 'DEC:PROT?', ...(p ? FIELDS[p].map((x) => `${x.header}?`) : [])];

// One reply in the field's display unit; null for NAN or anything else the field cannot hold.
function parseValue(x: SetupField, reply: string): string | number | null {
  const r = reply.trim().toUpperCase();
  if (x.kind === 'choice') return x.tokens!.includes(r) ? r : null;
  const n = Number(r);
  return r === '' || !Number.isFinite(n) ? null : n;
}

const ALL_FIELDS: readonly SetupField[] = Object.values(F);
const isProtocol = (r: string): r is DecProtocol => (SETUP_PROTOCOLS as readonly string[]).includes(r);
// DEC:PROT?'s answer as a protocol; null for OFF or NAN.
export const asProtocol = (reply: string): DecProtocol | null => { const r = reply.trim().toUpperCase(); return isProtocol(r) ? r : null; };

// The replies to setupQueries onto base: a reply that is not a value leaves base's. DEC:PROT? says
// OFF while the decoder is off; the protocol kept then is base's (unknown after a connect).
export function parseSetupReplies(base: DecSettings, queries: string[], replies: string[]): DecSettings {
  const s: DecSettings = { ...base };
  const edit = s as Record<FieldKey, string | number>;
  queries.forEach((q, i) => {
    const r = (replies[i] ?? '').trim().toUpperCase();
    if (q === 'DEC:STAT?') { if (r === '0' || r === '1') s.on = r === '1'; return; }
    if (q === 'DEC:PROT?') { if (isProtocol(r)) s.protocol = r; else if (r === 'OFF') s.on = false; return; }
    const x = ALL_FIELDS.find((y) => `${y.header}?` === q);
    const v = x ? parseValue(x, r) : null;
    if (x && v !== null) edit[x.key] = v;
  });
  return s;
}

// Whether the firmware takes DEC: settings, from the probe DEC:UART:BAUD? then SYST:ERR?: a number
// means yes; 0.21.19 answers NAN and queues -113 (decode.cpp falls through to an unknown header).
export const probeSupports = (reply: string) => /^\d+$/.test(reply.trim());

// ---------------------------------------------------------------- errors

const ERRORS: Record<number, string> = {
  [-104]: 'the number is malformed or has an unsupported unit',
  [-108]: 'a query was sent with a value',
  [-109]: 'the value is missing',
  [-113]: 'this firmware does not take decoder settings (set it up on Analyze -> Decoder)',
  [-221]: 'the values are in range but not together: a CAN FD data rate below the nominal one, or switching on with no protocol chosen',
  [-222]: 'the value is outside its range or between two steps',
  [-224]: 'unknown keyword',
};
// The device's error-queue line ('-222,"Data out of range"') in words.
export function setupError(code: number): string {
  return ERRORS[code] ?? `device error ${code}`;
}
export const errorCode = (line: string) => parseInt(line, 10);

// ---------------------------------------------------------------- agent arguments

type Args = Record<string, unknown>;
type Route = Partial<Record<DecProtocol, FieldKey>>;
const UARTS = (k: FieldKey): Route => ({ UART: k, RS232: k, RS485: k });
// Each agent argument and the setting it is for each protocol; an argument a protocol has no setting for
// is refused rather than ignored.
const ARG_ROUTES: Record<string, Route> = {
  baud: { ...UARTS('baud'), LIN: 'linBaud' },
  data_bits: { ...UARTS('bits'), SPI: 'spiBits' },
  parity: UARTS('parity'),
  stop_bits: UARTS('stop'),
  bit_order: { ...UARTS('uartOrder'), SPI: 'spiOrder' },
  polarity: { UART: 'uartPolarity', RS485: 'rs485Polarity', DMX512: 'rs485Polarity' },
  source: { UART: 'channel', RS232: 'channel', LIN: 'channel', RS485: 'rs485Source', DMX512: 'rs485Source', CAN: 'canSource', I2C: 'i2cSda', SPI: 'spiSclk' },
  threshold_v: { RS232: 'rs232Thr', RS485: 'rs485Thr', DMX512: 'rs485Thr', CAN: 'canThr' },
  threshold_ch1_v: { UART: 'thr1', RS485: 'thr1', DMX512: 'thr1', I2C: 'thr1', SPI: 'thr1', LIN: 'thr1', CAN: 'thr1' },
  threshold_ch2_v: { UART: 'thr2', RS485: 'thr2', DMX512: 'thr2', I2C: 'thr2', SPI: 'thr2', LIN: 'thr2', CAN: 'thr2' },
  spi_mode: { SPI: 'spiMode' },
  checksum: { LIN: 'linChecksum' },
  bitrate: { CAN: 'canBitrate' },
  sample_point_pct: { CAN: 'canSample' },
  fd_bitrate: { CAN: 'fdBitrate' },
  fd_sample_point_pct: { CAN: 'fdSample' },
};
export const SETUP_ARGS = Object.keys(ARG_ROUTES);

// The protocol the arguments name: CANFD is the CAN decoder, RS422 the RS-485 one on CH1 − CH2; a preset
// gives its own, and both must agree.
function argProtocol(a: Args): { protocol?: DecProtocol; preset: Preset | null } | { error: string } {
  const preset = a.preset === undefined ? null : SETUP_PRESETS.find((p) => p.id === a.preset) ?? null;
  if (a.preset !== undefined && !preset) return { error: `unknown preset ${String(a.preset)}` };
  const named = a.protocol === 'CANFD' ? 'CAN' : a.protocol === 'RS422' ? 'RS485' : (a.protocol as DecProtocol | undefined);
  if (preset && named && named !== preset.protocol) return { error: `preset ${preset.id} is for ${preset.protocol}, not ${String(a.protocol)}` };
  return { protocol: named ?? preset?.protocol, preset };
}

// The framing arguments onto edits, each to the protocol's own setting; one it has none for is refused.
function routeArgs(a: Args, protocol: DecProtocol | undefined, edits: DecEdits): string | null {
  const out = edits as Record<string, unknown>;
  for (const [arg, route] of Object.entries(ARG_ROUTES)) {
    if (a[arg] === undefined) continue;
    const key = protocol ? route[protocol] : undefined;
    if (!key) return `${arg} does not apply to ${protocol ?? 'no protocol'}`;
    out[key] = typeof a[arg] === 'string' ? (a[arg] as string).toUpperCase() : a[arg];
  }
  return null;
}

// The decoder_setup tool's arguments as edits: protocol or a preset, on (default true), the framing
// arguments, hysteresis_v (manual band) or hysteresis_auto. The firmware's ranges are checked later, on
// the merged settings.
export function setupFromArgs(a: Args): { edits: DecEdits } | { error: string } {
  const named = argProtocol(a);
  if ('error' in named) return named;
  const { protocol, preset } = named;
  const edits: DecEdits = { ...(preset ? presetEdits(preset) : {}), ...(a.protocol === 'RS422' ? choiceEdits('RS422') : protocol ? { protocol } : {}), on: a.on !== false };
  if (!protocol && edits.on) return { error: 'give a protocol or a preset (or on:false to switch the decoder off)' };
  const routed = routeArgs(a, protocol, edits);
  if (routed) return { error: routed };
  if (a.hysteresis_v !== undefined && a.hysteresis_auto === true) return { error: 'hysteresis_v and hysteresis_auto:true exclude each other' };
  if (a.hysteresis_v !== undefined) Object.assign(edits, { hystMode: 'MAN', hyst: a.hysteresis_v });
  if (a.hysteresis_auto === true) edits.hystMode = 'AUTO';
  return { edits };
}
