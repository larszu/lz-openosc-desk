// The protocol layer: SerialByte streams (device decoder or host UART decoder) read as broadcast
// and AV control protocols. Pure functions, no SCPI.
import type { SerialByte } from '../decode/bytes';
import { parseDmx, DMX_LINE } from './dmx';
import { type LineFrame } from './frame';
import { B4LENS_LINE, parseB4Lens } from './b4lens';
import { parsePelcoD, PELCOD_LINE } from './pelcod';
import { parsePelcoP, PELCOP_LINE } from './pelcop';
import { parseProbel, PROBEL_LINE } from './probel';
import { parseSony9, SONY9_LINE } from './sony9';
import { parseTsl, parseTsl5, TSL5_LINE, TSL_LINE } from './tsl';
import type { Packet, ProtoId } from './types';
import { parseVisca, VISCA_LINE } from './visca';
import { PANAPTZ_LINE, parsePanaPtz } from './panaptz';
import { LANC_LINE, parseLanc } from './lanc';
import { ASCII_LINE, parseAscii, type Term } from './asciiline';
import { MIDI_LINE, parseMidi } from './midi';

// What the panel offers. TSL 3.1 and 4.0 are one entry: the decoder tells them apart per packet
// (proto 'tsl31' / 'tsl4'). frame: the line settings the protocol document gives.
export const PROTOCOLS: { id: Exclude<ProtoId, 'tsl4' | 'custom'>; label: string; defaultBaud: number; frame: LineFrame }[] = [
  { id: 'sony9', label: 'Sony 9-pin', defaultBaud: SONY9_LINE.baud, frame: SONY9_LINE.frame },
  { id: 'visca', label: 'VISCA', defaultBaud: VISCA_LINE.baud, frame: VISCA_LINE.frame },
  { id: 'pelcod', label: 'Pelco-D', defaultBaud: PELCOD_LINE.baud, frame: PELCOD_LINE.frame },
  { id: 'pelcop', label: 'Pelco-P', defaultBaud: PELCOP_LINE.baud, frame: PELCOP_LINE.frame },
  { id: 'tsl31', label: 'TSL UMD 3.1 / 4.0', defaultBaud: TSL_LINE.baud, frame: TSL_LINE.frame },
  { id: 'tsl5', label: 'TSL UMD 5.0 (DLE/STX)', defaultBaud: TSL5_LINE.baud, frame: TSL5_LINE.frame },
  { id: 'dmx', label: 'DMX512', defaultBaud: DMX_LINE.baud, frame: DMX_LINE.frame },
  { id: 'probel', label: 'Probel SW-P-08', defaultBaud: PROBEL_LINE.baud, frame: PROBEL_LINE.frame },
  { id: 'panaptz', label: 'Panasonic PTZ', defaultBaud: PANAPTZ_LINE.baud, frame: PANAPTZ_LINE.frame },
  { id: 'lanc', label: 'LANC (Control-L)', defaultBaud: LANC_LINE.baud, frame: LANC_LINE.frame },
  { id: 'ascii', label: 'ASCII line (RS-232)', defaultBaud: ASCII_LINE.baud, frame: ASCII_LINE.frame },
  { id: 'b4lens', label: 'B4 lens (Fujinon L10)', defaultBaud: B4LENS_LINE.baud, frame: B4LENS_LINE.frame },
  { id: 'midi', label: 'MIDI (31250)', defaultBaud: MIDI_LINE.baud, frame: MIDI_LINE.frame },
];

// baud: the line's rate, for the idle gap that splits telegrams; the protocol's default if left out.
// DMX512 is split by BREAKs, not gaps; LANC by its own sync gap at its fixed 9600; MIDI by its status
// bytes alone. asciiTerm: the panel's terminator override for ASCII lines (else found per wire).
export function interpret(id: ProtoId, bytes: SerialByte[], baud?: number, opts: { asciiTerm?: Term } = {}): Packet[] {
  switch (id) {
    case 'sony9': return parseSony9(bytes, baud);
    case 'visca': return parseVisca(bytes, baud);
    case 'pelcod': return parsePelcoD(bytes, baud);
    case 'pelcop': return parsePelcoP(bytes, baud);
    case 'tsl31': case 'tsl4': return parseTsl(bytes, baud);
    case 'tsl5': return parseTsl5(bytes, baud);
    case 'dmx': return parseDmx(bytes);
    case 'probel': return parseProbel(bytes, baud);
    case 'panaptz': return parsePanaPtz(bytes, baud);
    case 'lanc': return parseLanc(bytes);
    case 'ascii': return parseAscii(bytes, baud, opts.asciiTerm);
    case 'midi': return parseMidi(bytes);
    case 'b4lens': return parseB4Lens(bytes, baud);
    case 'custom': return [];
  }
}
