// Sony 9-pin Device Type: which machine, or which emulation of one, answers 00 11 with 12 11 and
// two ID bytes. Emulations differ in the commands they take, so knowing the deck explains a NAK.
// Pure. Only IDs a citable source lists are here; any other ID stays "unknown", never guessed.
//
// ID: DATA-1 << 8 | DATA-2, in the order the deck sends them. The sources write the 525/625 variant
// into the low nibble of DATA-1 ("1X 1C", "2X 25"): Sony 9-967-242-01 has NTSC as 10.1C and PAL as
// 11.1C; the belle-nuit summary says "X=0 for NTSC/PAL-M (525) models and 1 for PAL/SECAM models".
// Where a source gives the X form, both IDs are listed; where it gives one fixed pair (a P, PM or S
// model, or a vendor table without X), only that pair is. Blackmagic adds a third value, 2 for 24P.
import type { SonyPair } from './sony9timing';
import type { Packet } from './types';

// name: model and, where the ID tells it, the line standard. unsupported: commands (by their
// sony9.ts names) the source says this model does not take. takes: or the other way round, every command the
// source says it does take. unsupportedPer: that source, short.
type SonyDevice = {
  id: number; name: string; family?: string; unsupported?: string[]; takes?: ReadonlySet<number>; unsupportedPer?: string; source: string;
};

// Sony "Protocol of Remote-1 (9 Pin) Connector", 1st edition, 9-967-242-01 (1989): command table
// pages 5-7 (DEVICE TYPE column "UPPER:NTSC LOWER:PAL") and 12.11 DEVICE TYPE RETURN, page 8
// (bitsavers.org/pdf/sony/u-matic/9-967-242-01_U-matic_9-Pin_Remote_Protocol_1989.pdf). Its
// table marks with "x" the commands a model answers with "11.12.01 NAK UNDEFINED".
const SONY_1989 = 'Sony 9-967-242-01 (1989), command table pp. 5-7 and 12.11 DEVICE TYPE RETURN p. 8';
const SONY_1989_SHORT = 'Sony 9-967-242-01 command table';
// "Sony 9-Pin Remote Protocol" summary, updated 6/16/96, 12.11 Device Type table
// (http://www.belle-nuit.com/archives/9pin.html; mirrored in JokerSync/Joker SONY9PIN_SPECIFICATION.md).
// It lists 21 2D for both BVW-75S and WBR-700, so that ID is left out: it names no single model.
const BELLE_NUIT = 'Sony 9-Pin Remote Protocol summary (6/16/96), 12.11 Device Type, belle-nuit.com/archives/9pin.html';
// Drastic Technologies "DRASTIC VVCR 9-PIN REMOTE CONNECTOR PROTOCOL (Partial)" (1994), 12.11 DEVICE
// TYPE table (drastic.tv/support-59/legacysoftwarehardware/37-miscellaneous-legacy/180-vvcr-422-serial-protocol).
// No 525/625 split there, so each pair is listed as given.
const DRASTIC = 'Drastic VVCR 9-pin protocol (1994), 12.11 DEVICE TYPE table, drastic.tv';
// Blackmagic Design "HyperDeck Disk Recorders" manual, March 2020, "Supported RS-422 Commands",
// pp. 30-34: 00 11 DeviceTypeRequest returns NTSC 0xF0E0, PAL 0xF1E0, 24P 0xF2E0. The manual calls
// that section "the full list of supported RS-422 commands", so a command the list leaves out is one
// the HyperDeck does not take. The same manual of February 2026 (pp. 60-63) has the same
// IDs, adds 82 02, 87 04, 85 05 and 80 06 and leaves out 21 38 and 21 39. The ID doesn't tell the two generations
// apart, so only a command that neither list has counts as unsupported.
const BMD = 'Blackmagic HyperDeck manual (March 2020), Supported RS-422 Commands, pp. 30-34';
const BMD_SHORT = 'Blackmagic HyperDeck manual, Supported RS-422 Commands';
// Group << 8 | CMD2, as sony9.ts keys them: the data count is left out. With the whole CMD1 instead where an edit
// controller sends the same CMD2 with another count as another command (40 42, 40 44, 44 16).
const group = (g: number, ...cmd2: number[]) => cmd2.map((c) => (g << 8) | c);
const HYPERDECK_TAKES: ReadonlySet<number> = new Set([
  ...group(0, 0x02, 0x11),
  ...group(2, 0x00, 0x01, 0x02, 0x04, 0x05, 0x0F, 0x10, 0x11, 0x12, 0x13, 0x20, 0x21, 0x22, 0x23, 0x29, 0x30, 0x31,
    0x34, 0x38, 0x39, 0x40, 0x41, 0x43, 0x5C, 0x5D, 0x60, 0x61, 0x63),
  ...group(4, 0x10, 0x11, 0x14, 0x15, 0x18, 0x19, 0x1A, 0x1B, 0x20, 0x21, 0x22, 0x23, 0x31, 0x37, 0x40, 0x41),
  ...group(0x41, 0x42, 0x44), ...group(0x4F, 0x16),
  ...group(6, 0x0A, 0x0C, 0x10, 0x11, 0x12, 0x13, 0x20, 0x2B, 0x2E, 0x31, 0x36, 0x3E),
  ...group(8, 0x02, 0x03, 0x04, 0x05, 0x06), ...group(10, 0x01, 0x15),
]);

// The 525 (X = 0) and 625 (X = 1) entries of one "nX mm" source row.
const both = (hi: number, lo: number, model: string, source: string, extra: Partial<SonyDevice> = {}): SonyDevice[] => [
  { id: (hi << 8) | lo, name: `${model}, 525`, source, ...extra },
  { id: ((hi | 1) << 8) | lo, name: `${model}, 625`, source, ...extra },
];
const one = (id: number, model: string, source: string, extra: Partial<SonyDevice> = {}): SonyDevice => ({ id, name: model, source, ...extra });

const U_MATIC = { family: 'Sony U-matic' };
const BETACAM = { family: 'Sony Betacam' };
const D1 = { family: 'Sony D-1' };
// x marks in the Sony 1989 table, all of them: 61.0A TC GEN DATA SENSE (BVU-900,
// BVU-920, VO-9800), 20.6A/6B FREEZE OFF/ON (VO-9850, VO-9800), 41.35 COLOR FRAME SELECT (VO-9800).
const nak1989 = (unsupported: string[]) => ({ ...U_MATIC, unsupported, unsupportedPer: SONY_1989_SHORT });

export const SONY9_DEVICES: SonyDevice[] = [
  ...both(0x10, 0x1C, 'Sony BVU-950', SONY_1989, U_MATIC),
  ...both(0x10, 0x19, 'Sony BVU-920', SONY_1989, nak1989(['TC Gen Sense'])),
  ...both(0x10, 0x80, 'Sony BVU-900', SONY_1989, nak1989(['TC Gen Sense'])),
  ...both(0x10, 0x4C, 'Sony VO-9850', SONY_1989, nak1989(['Freeze Off', 'Freeze On'])),
  ...both(0x10, 0x48, 'Sony VO-9800', SONY_1989, nak1989(['Freeze Off', 'Freeze On', 'Color Frame Select', 'TC Gen Sense'])),
  one(0x1000, 'Sony BVU-800', BELLE_NUIT, U_MATIC),
  ...both(0x20, 0x00, 'Sony BVW-10', BELLE_NUIT, BETACAM),
  ...both(0x20, 0x02, 'Sony BVW-11', BELLE_NUIT, BETACAM),
  ...both(0x20, 0x03, 'Sony BVW-15', BELLE_NUIT, BETACAM),
  ...both(0x20, 0x10, 'Sony BVW-35', BELLE_NUIT, BETACAM),
  ...both(0x20, 0x01, 'Sony BVW-40', BELLE_NUIT, BETACAM),
  ...both(0x20, 0x30, 'Sony BVW-50', BELLE_NUIT, BETACAM),
  ...both(0x20, 0x20, 'Sony BVW-60', BELLE_NUIT, BETACAM),
  ...both(0x20, 0x21, 'Sony BVW-65', BELLE_NUIT, BETACAM),
  ...both(0x20, 0x22, 'Sony BVW-95', BELLE_NUIT, BETACAM),
  ...both(0x20, 0x23, 'Sony BVW-96', BELLE_NUIT, BETACAM),
  ...both(0x20, 0x24, 'Sony BVW-70', BELLE_NUIT, BETACAM),
  // 20 25 also in the Drastic table ("Sony BVW-75 20 25"): the ID most decks and servers emulate.
  ...both(0x20, 0x25, 'Sony BVW-75', `${BELLE_NUIT}; ${DRASTIC}`, BETACAM),
  ...both(0x20, 0x46, 'Sony BVW-D75', BELLE_NUIT, BETACAM),
  ...both(0x20, 0x47, 'Sony BVW-9000', BELLE_NUIT, BETACAM),
  ...both(0x20, 0x40, 'Sony PVW-2600', BELLE_NUIT, BETACAM),
  ...both(0x20, 0x41, 'Sony PVW-2800', `${BELLE_NUIT}; ${DRASTIC}`, BETACAM),
  one(0x2018, 'Sony BVW-35PM', BELLE_NUIT, BETACAM),
  one(0x2029, 'Sony BVW-65PM', BELLE_NUIT, BETACAM),
  one(0x202A, 'Sony BVW-95PM', BELLE_NUIT, BETACAM),
  one(0x202D, 'Sony BVW-75PM', BELLE_NUIT, BETACAM),
  one(0x2126, 'Sony BVW-85P', BELLE_NUIT, BETACAM),
  one(0x212C, 'Sony BVW-70S', BELLE_NUIT, BETACAM),
  ...both(0x30, 0x10, 'Sony DVR-2000', BELLE_NUIT, D1),
  ...both(0x30, 0x11, 'Sony DVR-2100', BELLE_NUIT, D1),
  one(0xFE01, 'Drastic VVCR', DRASTIC, { family: 'Drastic' }),
  one(0xF01F, 'JVC BR-S822U', DRASTIC, { family: 'JVC' }),
  one(0xA081, 'Panasonic AG-7750', DRASTIC, { family: 'Panasonic' }),
  one(0xA015, 'Panasonic AU-65', DRASTIC, { family: 'Panasonic' }),
  one(0xF015, 'Pioneer VDR-1000A', DRASTIC, { family: 'Pioneer' }),
  ...['NTSC', 'PAL', '24P'].map((std, x) => one(0xF0E0 | x << 8, `Blackmagic HyperDeck, ${std}`, BMD,
    { family: 'Blackmagic HyperDeck', takes: HYPERDECK_TAKES, unsupportedPer: BMD_SHORT })),
];

const BY_ID = new Map(SONY9_DEVICES.map((d) => [d.id, d]));
const hex4 = (id: number) => `0x${id.toString(16).toUpperCase().padStart(4, '0')}`;

// text: the deck's name with its ID, "unknown (0x....)", or why the reply cannot name one.
type SonyDeviceName = { text: string; known: boolean; short: boolean; id?: number; entry?: SonyDevice };

// The device from 12 11 DATA-1, DATA-2. A reply with more than two bytes is named from the first
// two; its wrong length is the reply check's to report.
export function sonyDeviceName(data: number[]): SonyDeviceName {
  if (data.length < 2) return { text: 'Device Type reply too short', known: false, short: true };
  const id = (data[0] << 8) | data[1], entry = BY_ID.get(id);
  return entry
    ? { text: `${entry.name} (${hex4(id)})`, known: true, short: false, id, entry }
    : { text: `unknown (${hex4(id)})`, known: false, short: false, id };
}

const isNak = (p: Packet) => p.bytes[0] >> 4 === 1 && p.bytes[1] === 0x12;
// A 1n 11 that framed. The reply check turns a wrong-length one bad with its own "expected ..."
// error; that reply still carries the deck's bytes. One bad from the parser (checksum, torn) does not.
const isDeviceType = (p: Packet) => p.proto === 'sony9' && p.bytes[0] >> 4 === 1 && p.bytes[1] === 0x11
  && (p.check === 'ok' || !!p.err?.startsWith('expected '));

// The deck as the last Device Type reply in the list names it; null when there is none.
export function sonyDeckOf(packets: Packet[]): SonyDeviceName | null {
  const p = packets.findLast(isDeviceType);
  return p ? sonyDeviceName(p.bytes.slice(2, -1)) : null;
}

// Commands the source says the deck does not take, that the capture shows going unanswered: a NAK
// reply (pairs: command and reply positions in packets, from sonyTiming) or the timing's "no reply"
// mark on the command. One line per command, with the source, so a field engineer sees the NAK is
// the emulation's documented limit and not a wiring or timing fault.
export function unsupportedNotes(deck: SonyDevice | undefined, packets: Packet[], pairs: SonyPair[]): string[] {
  if (!deck || !(deck.takes || deck.unsupported)) return [];
  const takes = ([cmd1, cmd2]: number[]) => deck.takes?.has(((cmd1 >> 4) << 8) | cmd2) || deck.takes?.has((cmd1 << 8) | cmd2);
  const listed = (c: Packet) => (deck.takes ? !takes(c.bytes) : !!deck.unsupported?.includes(c.name));
  const hits = new Map<string, { naks: number; missing: number }>();
  const hit = (name: string) => hits.get(name) ?? hits.set(name, { naks: 0, missing: 0 }).get(name)!;
  for (const { cmd, reply } of pairs) {
    const c = packets[cmd], r = packets[reply];
    if (c && r && listed(c) && isNak(r)) hit(c.name).naks++;
  }
  // sonyTiming marks a command with no deck reply by "no reply" in its detail.
  for (const p of packets) {
    if (p.kind === 'command' && listed(p) && p.detail.split(' · ').includes('no reply')) hit(p.name).missing++;
  }
  return [...hits].map(([name, h]) => {
    const what = [...(h.naks ? [`NAK x${h.naks}`] : []), ...(h.missing ? [`no reply x${h.missing}`] : [])].join(', ');
    return `${name}: ${what} (not supported by ${deck.name} per ${deck.unsupportedPer ?? deck.source})`;
  });
}
