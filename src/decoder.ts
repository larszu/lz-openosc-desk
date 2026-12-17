// The meter's protocol decoder without SCPI traffic: its setup fields and protocols (DEC:*, from FW.v022), the
// result and event types io/decoder.ts reads into the store, and how the events table shows and filters them.
import { N_, t } from './i18n';
import { fwHas, ONE_INPUT, oneInput, type Model } from './device';

// The meter's decoder (io/decoder.ts readDecoder): `on` its DEC:STAT?, `res` its DEC:RES? (null: no result),
// `table` the events of the last revision downloaded, `offAtMeter` the meter switched it off while shown.
// Replaced at most twice a second, never per frame.
export type DecRes = { status: string; protocol: string; events: number; lost: number; dropped: number; hash: string; revision: number };
// id: id_hex, '' when none; extra: the protocol's own non-empty columns (io/decoder.ts parseDecCsv).
export type DecEvent = { start: number; kind: string; id: string; hex: string; ascii: string; flags: string; extra: Record<string, string> };
export type DecTable = { revision: number; events: DecEvent[]; csv: string }; // csv: DEC:DATA? as sent (the CSV button)
export type Decoder = { on: boolean; res: DecRes | null; table: DecTable | null; offAtMeter: boolean };

// ---- The meter's protocol decoder setup (DEC:*, from FW.v022). Source: OpenOSC src/scpi/decode_settings.cpp
// (same nodes 0.22.12 … 0.23.18) and docs/SCPI_DESKTOP.md → Protocol decoder setup. Keywords are the short
// forms the DEC:…? queries answer with; a refused value changes nothing at the meter.
type Opt = { id: string; label: string };
export type DecField = { label: string; path: string } & (
  | { kind: 'choice'; options: readonly Opt[]; def: string }
  | { kind: 'int' | 'volt' | 'time' | 'pct'; min: number; max: number; def: number }
);
const opts = (...ids: string[]): Opt[] => ids.map((id) => ({ id, label: id }));
const CHANS: Opt[] = [{ id: 'CHAN1', label: 'CH1' }, { id: 'CHAN2', label: 'CH2' }];
const ORDER: Opt[] = [{ id: 'LSBF', label: N_('LSB first') }, { id: 'MSBF', label: N_('MSB first') }];
const IDLE: Opt[] = [{ id: 'NORM', label: N_('Idle high') }, { id: 'INV', label: N_('Idle low') }];
const VOLT = (max: number, def: number, min = -max) => ({ kind: 'volt', min, max, def }) as const;
const BAUD = (def: number) => ({ kind: 'int', min: 50, max: 20_000_000, def }) as const;
export const DEC_FIELDS = {
  src: { label: N_('Source'), path: 'DEC:UART:SOUR', kind: 'choice', options: CHANS, def: 'CHAN1' }, // LIN:SOUR is the same field
  baud: { label: N_('Baud'), path: 'DEC:UART:BAUD', ...BAUD(115_200) },
  bits: { label: N_('Data bits'), path: 'DEC:UART:BITS', kind: 'choice', options: opts('5', '6', '7', '8', '9'), def: '8' },
  par: { label: N_('Parity'), path: 'DEC:UART:PAR', kind: 'choice', options: [{ id: 'NONE', label: N_('None') }, { id: 'EVEN', label: N_('Even') }, { id: 'ODD', label: N_('Odd') }, { id: 'MARK', label: N_('Mark') }, { id: 'SPAC', label: N_('Space') }], def: 'NONE' },
  stop: { label: N_('Stop bits'), path: 'DEC:UART:STOP', kind: 'choice', options: opts('1', '1.5', '2'), def: '1' },
  order: { label: N_('Bit order'), path: 'DEC:UART:BITO', kind: 'choice', options: ORDER, def: 'LSBF' },
  pol: { label: 'Polarity', path: 'DEC:UART:POL', kind: 'choice', options: IDLE, def: 'NORM' },
  rs232Thr: { label: N_('Threshold'), path: 'DEC:RS232:THR', ...VOLT(25, 0) },
  rs485Src: { label: N_('Source'), path: 'DEC:RS485:SOUR', kind: 'choice', options: [{ id: 'DIFF', label: 'CH1 − CH2' }, { id: 'CHAN1', label: 'RO on CH1' }, { id: 'CHAN2', label: 'RO on CH2' }], def: 'DIFF' },
  rs485Pol: { label: 'Polarity', path: 'DEC:RS485:POL', kind: 'choice', options: IDLE, def: 'NORM' },
  rs485Thr: { label: N_('Threshold CH1 − CH2'), path: 'DEC:RS485:THR', ...VOLT(400, 0) },
  i2cSda: { label: 'SDA', path: 'DEC:I2C:SDA', kind: 'choice', options: CHANS, def: 'CHAN1' },
  spiSclk: { label: N_('Clock'), path: 'DEC:SPI:SCLK', kind: 'choice', options: CHANS, def: 'CHAN2' },
  spiMode: { label: N_('Mode'), path: 'DEC:SPI:MODE', kind: 'choice', options: opts('0', '1', '2', '3'), def: '0' },
  spiBits: { label: N_('Bits a word'), path: 'DEC:SPI:BITS', kind: 'choice', options: opts(...Array.from({ length: 13 }, (_, i) => String(i + 4))), def: '8' },
  spiOrder: { label: N_('Bit order'), path: 'DEC:SPI:BITO', kind: 'choice', options: ORDER, def: 'MSBF' },
  spiWord: { label: N_('Word starts'), path: 'DEC:SPI:WORD', kind: 'choice', options: [{ id: 'PAUS', label: N_('After a pause') }, { id: 'MAN', label: N_('At a point') }], def: 'PAUS' },
  spiPause: { label: N_('Pause'), path: 'DEC:SPI:PAUS', kind: 'time', min: 1e-9, max: 0.1, def: 10e-6 },
  spiPoint: { label: N_('First word at point'), path: 'DEC:SPI:POIN', kind: 'int', min: 0, max: 2_147_483_647, def: 0 },
  linBaud: { label: N_('Baud'), path: 'DEC:LIN:BAUD', ...BAUD(19_200) },
  linChk: { label: N_('Checksum'), path: 'DEC:LIN:CHEC', kind: 'choice', options: [{ id: 'CLAS', label: N_('Classic') }, { id: 'ENH', label: N_('Enhanced') }], def: 'ENH' },
  canSrc: { label: N_('Source'), path: 'DEC:CAN:SOUR', kind: 'choice', options: [{ id: 'CHAN1', label: N_('RXD on CH1') }, { id: 'CHAN2', label: N_('RXD on CH2') }, { id: 'DIFF', label: N_('CANH − CANL') }], def: 'CHAN1' },
  canRate: { label: N_('Bit rate'), path: 'DEC:CAN:BITR', kind: 'int', min: 5000, max: 1_000_000, def: 500_000 },
  canSamp: { label: N_('Sample point %'), path: 'DEC:CAN:SAMP', kind: 'pct', min: 10, max: 90, def: 75 },
  fdRate: { label: N_('FD data rate'), path: 'DEC:CAN:FD:BITR', kind: 'int', min: 5000, max: 10_000_000, def: 2_000_000 },
  fdSamp: { label: N_('FD sample point %'), path: 'DEC:CAN:FD:SAMP', kind: 'pct', min: 10, max: 90, def: 75 },
  canThr: { label: N_('Threshold CANH − CANL'), path: 'DEC:CAN:THR', ...VOLT(400, 0.7) },
  thr1: { label: N_('CH1 threshold'), path: 'DEC:THR:CHAN1', ...VOLT(400, 1.65) },
  thr2: { label: N_('CH2 threshold'), path: 'DEC:THR:CHAN2', ...VOLT(400, 1.65) },
  hystMode: { label: N_('Hysteresis'), path: 'DEC:HYST:MODE', kind: 'choice', options: [{ id: 'AUTO', label: 'Auto' }, { id: 'MAN', label: N_('Manual') }], def: 'AUTO' },
  hyst: { label: N_('Hysteresis band'), path: 'DEC:HYST', ...VOLT(100, 0.2, 0) },
  sbusPol: { label: 'Polarity', path: 'DEC:SBUS:POL', kind: 'choice', options: IDLE, def: 'INV' },
  dshotMode: { label: N_('Mode'), path: 'DEC:DSHOT:MODE', kind: 'choice', options: [{ id: 'NORM', label: N_('Unidirectional') }, { id: 'BID', label: N_('Bidirectional') }], def: 'NORM' },
} as const satisfies Record<string, DecField>;
export type DecKey = keyof typeof DEC_FIELDS;
type DecValues = Record<DecKey, string | number>; // a choice's keyword, else the value in V, s, % or baud
export type DecSetup = { prot: string } & DecValues; // prot: DEC:PROT? (the protocol while on, else OFF)
export const DEC_DEFAULTS = Object.fromEntries(Object.entries(DEC_FIELDS).map(([k, f]) => [k, f.def])) as DecValues;

// `lines`: the single-ended inputs it decodes, whose thresholds (DEC:THR:CHANn) apply: its source, both
// channels, or a source that may be differential (CH1 − CH2 uses the protocol's own threshold). RS-232 has its own.
// `newer`: a label from a later firmware level on (IR gained RC-5/RC-6).
type DecProtocol = { id: string; label: string; fw: 'v022' | 'v023' | 'rcDec'; newer?: ['rcDec', string]; lines: 'src' | 'both' | 'rs485' | 'can' | 'none'; fields: readonly DecKey[]; labels?: Partial<Record<DecKey, string>> };
const SERIAL: DecKey[] = ['baud', 'bits', 'par', 'stop', 'order'];
const RS485: DecKey[] = ['rs485Src', 'rs485Pol', 'rs485Thr'];
// ponytail: LIN's per-ID frame length (DEC:LIN:LENG, 64 IDs, default unknown) is left to the meter's menu.
export const DEC_PROTOCOLS: readonly DecProtocol[] = [
  { id: 'UART', label: 'UART', fw: 'v022', lines: 'src', fields: ['src', ...SERIAL, 'pol'] },
  { id: 'I2C', label: 'I²C', fw: 'v022', lines: 'both', fields: ['i2cSda'] },
  { id: 'SPI', label: 'SPI', fw: 'v022', lines: 'both', fields: ['spiSclk', 'spiMode', 'spiBits', 'spiOrder', 'spiWord', 'spiPause', 'spiPoint'] },
  { id: 'LIN', label: 'LIN', fw: 'v022', lines: 'src', fields: ['src', 'linBaud', 'linChk'] },
  { id: 'CAN', label: N_('CAN / CAN FD'), fw: 'v022', lines: 'can', fields: ['canSrc', 'canRate', 'canSamp', 'fdRate', 'fdSamp', 'canThr'] }, // CANFD is an alias: never sent
  { id: 'RS232', label: 'RS-232', fw: 'v022', lines: 'none', fields: ['src', ...SERIAL, 'rs232Thr'] },
  { id: 'RS485', label: 'RS-485 / 422', fw: 'v022', lines: 'rs485', fields: [...RS485, ...SERIAL] },
  { id: 'DMX512', label: 'DMX512', fw: 'v022', lines: 'rs485', fields: RS485 },
  { id: 'ONEWIRE', label: '1-Wire', fw: 'v023', lines: 'src', fields: ['src'] },
  { id: 'MODBUS', label: N_('Modbus RTU'), fw: 'v023', lines: 'rs485', fields: [...RS485, 'baud', 'par', 'stop'] },
  { id: 'WS2812', label: 'WS2812', fw: 'v023', lines: 'src', fields: ['src'] },
  { id: 'IR', label: N_('IR (NEC)'), fw: 'v023', newer: ['rcDec', 'IR (NEC, RC-5, RC-6)'], lines: 'src', fields: ['src'] },
  { id: 'MDIO', label: 'MDIO', fw: 'v023', lines: 'both', fields: ['src'], labels: { src: 'MDC' } },
  // Framing fixed by the firmware: MAVLink 8N1 at UART's baud, CRSF 420 kbaud 8N1, SBUS 100 kbaud 8E2; DShot finds its rate.
  { id: 'MAVLINK', label: 'MAVLink', fw: 'rcDec', lines: 'src', fields: ['src', 'baud', 'pol'] },
  { id: 'SBUS', label: 'SBUS', fw: 'rcDec', lines: 'src', fields: ['src', 'sbusPol'] },
  { id: 'CRSF', label: 'CRSF', fw: 'rcDec', lines: 'src', fields: ['src', 'pol'] },
  { id: 'DSHOT', label: 'DShot', fw: 'rcDec', lines: 'src', fields: ['src', 'dshotMode'] },
];
export const decProtocols = (fw: string | undefined) =>
  DEC_PROTOCOLS.filter((p) => fwHas(fw, p.fw)).map((p) => (p.newer && fwHas(fw, p.newer[0]) ? { ...p, label: p.newer[1] } : p));
// One input (ZT702S): protocols on both lines and sources other than CH1 are refused (-221).
export const decOptions = (f: DecField & { kind: 'choice' }, model: Model): (Opt & { disabled?: boolean; title?: string })[] =>
  oneInput(model) && /:(SOUR|SDA|SCLK)$/.test(f.path)
    ? f.options.map((o) => (o.id === 'CHAN1' ? o : { ...o, disabled: true, title: ONE_INPUT }))
    : [...f.options];
export const decProtocol = (id: string) => DEC_PROTOCOLS.find((p) => p.id === id);

export const decReadFields = (p: DecProtocol): DecKey[] => [...p.fields, 'thr1', 'thr2', 'hystMode', 'hyst'];

// The settings in force for this protocol and these values, in form order (a field another one switches
// off, such as SPI's pause in point mode, is left out).
export function decFields(prot: string, v: DecValues): DecKey[] {
  const p = decProtocol(prot);
  if (!p) return [];
  const chan = (src: string | number) => (src === 'CHAN1' ? ['thr1' as const] : src === 'CHAN2' ? ['thr2' as const] : []);
  const lines = { src: chan(v.src), both: ['thr1', 'thr2'] as const, rs485: chan(v.rs485Src), can: chan(v.canSrc), none: [] }[p.lines];
  const off: Partial<Record<DecKey, boolean>> = {
    rs485Thr: v.rs485Src !== 'DIFF', canThr: v.canSrc !== 'DIFF', spiPause: v.spiWord !== 'PAUS', spiPoint: v.spiWord !== 'MAN',
  };
  return [...p.fields.filter((k) => !off[k]), ...lines, 'hystMode', ...(v.hystMode === 'MAN' ? ['hyst' as const] : [])];
}

const DEC_STEP = { int: 1, volt: 1e-3, time: 1e-9, pct: 0.1 };
const DEC_UNIT = { int: '', volt: ' V', time: ' s', pct: ' %' };
// Why the meter would refuse this value (-222 range/step, -221 the CAN FD rate below the nominal), else null.
export function decRefusal(k: DecKey, v: number, cur: DecValues): string | null {
  const f: DecField = DEC_FIELDS[k];
  if (f.kind === 'choice') return null;
  if (!Number.isFinite(v) || v < f.min || v > f.max) return t('{label}: {min} to {max}', { label: t(f.label), min: `${f.min}${DEC_UNIT[f.kind]}`, max: `${f.max}${DEC_UNIT[f.kind]}` });
  const steps = v / DEC_STEP[f.kind];
  if (Math.abs(steps - Math.round(steps)) > 1e-6 * Math.max(1, Math.abs(steps))) return t('{label}: in steps of {step}', { label: t(f.label), step: `${DEC_STEP[f.kind]}${DEC_UNIT[f.kind]}` });
  if (k === 'fdRate' && v < +cur.canRate) return t("The FD data rate can't be below the bit rate ({rate})", { rate: cur.canRate });
  if (k === 'canRate' && v > +cur.fdRate) return t("The bit rate can't be above the FD data rate ({rate}): raise that first", { rate: cur.fdRate });
  return null;
}

// The SCPI argument: a keyword as is, numbers on the field's step (time in ns, an exact integer).
export function decArg(k: DecKey, v: string | number): string {
  const f: DecField = DEC_FIELDS[k];
  if (f.kind === 'choice') return String(v);
  return f.kind === 'time' ? `${Math.round(+v * 1e9)}NS` : f.kind === 'int' ? String(Math.round(+v)) : (+v).toFixed(f.kind === 'volt' ? 3 : 1);
}

// A DEC:…? reply as the field's value; undefined when it isn't one (NAN, an unknown keyword).
export function decValue(k: DecKey, reply: string): string | number | undefined {
  const f: DecField = DEC_FIELDS[k];
  if (f.kind === 'choice') return f.options.find((o) => o.id === reply.trim().toUpperCase())?.id;
  const v = parseFloat(reply);
  return Number.isFinite(v) ? v : undefined;
}

// A whole WS2812 pixel (`ws2812_led`: id_hex = LED number, data_hex = "GG RR BB", the wire's order) as the meter's
// table shows it: LED number in decimal, colour as #RRGGBB (table_text.cpp). A partial pixel: null, shown raw.
export function ws2812Led(e: DecEvent) {
  const m = e.kind === 'ws2812_led' ? /^([0-9A-F]{2}) ([0-9A-F]{2}) ([0-9A-F]{2})$/i.exec(e.hex) : null;
  return m && /^[0-9A-F]+$/i.test(e.id) ? { led: parseInt(e.id, 16), rgb: `#${m[2]}${m[1]}${m[3]}`.toUpperCase() } : null;
}

// An SBUS frame's channels (data_hex "03E0 0400 …", one 11-bit value each) in decimal, as RC tools show them.
export const sbusChannels = (e: DecEvent) =>
  e.kind === 'sbus_frame' && /^[0-9A-F]{4}( [0-9A-F]{4})*$/i.test(e.hex) ? e.hex.split(' ').map((h) => parseInt(h, 16)).join(' ') : null;

export const decDetails = (extra: Record<string, string>) => Object.entries(extra).map(([k, v]) => `${k}=${v}`).join(' ');

// The table filter: `text` in any shown cell (start time aside), case ignored; `flagged`: only rows with flags.
export function decMatch(e: DecEvent, text: string, flagged: boolean) {
  if (flagged && !e.flags) return false;
  const q = text.trim().toLowerCase();
  const ws = ws2812Led(e);
  return !q || [e.kind, e.id, e.hex, sbusChannels(e) ?? '', e.ascii, e.flags, decDetails(e.extra), ws ? `led ${ws.led} ${ws.rgb}` : ''].some((c) => c.toLowerCase().includes(q));
}
