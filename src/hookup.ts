// Where to clip the probes, per protocol (#13). The inputs are not isolated: CH1, CH2 and USB share
// ground, so the warning is fixed text and every protocol carries its own pinout.
import type { ProtoId } from './protocol/types';

type Pin = { pin: string; signal: string; probe: string };
type Hookup = { connector: string; pins: Pin[]; note: string };

export const HOOKUP_WARNING =
  'The inputs are not isolated: CH1, CH2 and USB share ground. Run the laptop on battery or via an isolated USB hub, and never clip the probe ground to a different potential (mains-powered deck or console while the laptop is on mains: ground loop or worse).';

const diff = 'One direction: CH1 on the + line, CH2 on the − line, decoded as CH1 − CH2. Both directions: one line each against signal ground (TX on CH1, RX on CH2).';

export const HOOKUPS: Record<Exclude<ProtoId, 'tsl4' | 'custom'>, Hookup> = {
  sony9: {
    connector: 'DE-9 (controller side)',
    pins: [
      { pin: '3', signal: 'TX+', probe: 'CH1 (one direction: +)' }, { pin: '8', signal: 'TX−', probe: 'CH2 (one direction: −)' },
      { pin: '2', signal: 'RX+', probe: 'CH2 (both directions: RX vs ground)' }, { pin: '7', signal: 'RX−', probe: 'not used single-ended' },
      { pin: '4', signal: 'GND', probe: 'probe ground' }, { pin: '6', signal: 'GND', probe: 'probe ground (same net as 4)' },
    ],
    note: diff,
  },
  visca: {
    connector: 'RJ45 / Phoenix (common PTZ) or mini-DIN-8 (RS-232)',
    pins: [
      { pin: 'RS-422 TX+ / TX−', signal: 'camera RX pair', probe: 'CH1 / CH2 (one direction)' },
      { pin: 'RS-422 RX+ / RX−', signal: 'camera TX pair', probe: 'CH1 / CH2 (other direction)' },
      { pin: 'mini-DIN-8 3 / 5', signal: 'RS-232 TXD / RXD', probe: 'CH1 / CH2 against pin 4 (GND)' },
      { pin: 'mini-DIN-8 4', signal: 'GND', probe: 'probe ground' },
    ],
    note: `${diff} RS-232 is TTL-like single-ended: probe each line against GND.`,
  },
  pelcod: {
    connector: 'RS-485 terminals (A/B)',
    pins: [{ pin: 'A (+)', signal: 'RS-485 A', probe: 'CH1' }, { pin: 'B (−)', signal: 'RS-485 B', probe: 'CH2' }, { pin: 'GND', signal: 'signal ground', probe: 'probe ground' }],
    note: 'One shared pair, decoded as CH1 − CH2.',
  },
  pelcop: {
    connector: 'RS-485 terminals (A/B)',
    pins: [{ pin: 'A (+)', signal: 'RS-485 A', probe: 'CH1' }, { pin: 'B (−)', signal: 'RS-485 B', probe: 'CH2' }, { pin: 'GND', signal: 'signal ground', probe: 'probe ground' }],
    note: 'One shared pair, decoded as CH1 − CH2.',
  },
  tsl31: {
    connector: 'DE-9 (RS-422 UMD)',
    pins: [{ pin: '3', signal: 'TX+', probe: 'CH1' }, { pin: '8', signal: 'TX−', probe: 'CH2' }, { pin: '4', signal: 'GND', probe: 'probe ground' }],
    note: 'TSL sends one way: CH1 − CH2 on the pair.',
  },
  tsl5: {
    connector: 'DE-9 (RS-422 UMD) or UDP',
    pins: [{ pin: '3', signal: 'TX+', probe: 'CH1' }, { pin: '8', signal: 'TX−', probe: 'CH2' }, { pin: '4', signal: 'GND', probe: 'probe ground' }],
    note: 'Serial TSL 5.0 only; the UDP variant cannot be probed.',
  },
  dmx: {
    connector: 'XLR-5 / XLR-3',
    pins: [{ pin: '1', signal: 'GND (shield)', probe: 'probe ground' }, { pin: '2', signal: 'Data−', probe: 'CH2' }, { pin: '3', signal: 'Data+', probe: 'CH1' }],
    note: 'Decoded as CH1 − CH2. XLR-5 pins 4 and 5 are the optional second pair.',
  },
  probel: {
    connector: 'DE-9 (RS-422)',
    pins: [{ pin: '3', signal: 'TX+', probe: 'CH1' }, { pin: '8', signal: 'TX−', probe: 'CH2' }, { pin: '4', signal: 'GND', probe: 'probe ground' }],
    note: diff,
  },
  panaptz: {
    connector: 'RS-422 terminals (AW-RP50 / camera)',
    pins: [{ pin: 'TX+ / TX−', signal: 'controller pair', probe: 'CH1 / CH2' }, { pin: 'GND', signal: 'signal ground', probe: 'probe ground' }],
    note: diff,
  },
  lanc: {
    connector: '2.5 mm LANC jack',
    pins: [{ pin: 'Signal', signal: 'Control-L', probe: 'CH1' }, { pin: 'Ground', signal: 'GND', probe: 'probe ground' }],
    note: 'Single wire, 9600 Bd; the camera supplies power on the jack, keep the probe off the supply pin.',
  },
  ascii: {
    connector: 'DE-9 RS-232 or TTL header',
    pins: [{ pin: '3 (DTE TX)', signal: 'TXD', probe: 'CH1 against GND' }, { pin: '2 (DTE RX)', signal: 'RXD', probe: 'CH2 against GND' }, { pin: '5', signal: 'GND', probe: 'probe ground' }],
    note: 'RS-232 swings about ±5 to ±12 V; check the range before clipping.',
  },
  b4lens: {
    connector: 'Lens RS-232 port (box lens DE-9, handheld 10-pin Hirose) or 12-pin Hirose (B4 lens)',
    pins: [{ pin: 'RS-232 port 2 (RxD)', signal: 'host to lens', probe: 'CH1 against GND' }, { pin: 'RS-232 port 3 (TxD)', signal: 'lens to host', probe: 'CH2 against GND' }, { pin: 'RS-232 port 5', signal: 'GND', probe: 'probe ground' },
      { pin: 'serial TX line', signal: 'camera to lens', probe: 'CH1 against GND' }, { pin: 'serial RX line', signal: 'lens to camera', probe: 'CH2 against GND' }, { pin: 'GND', signal: 'signal ground', probe: 'probe ground' }],
    note: 'The RS-232 port pins are those of the Fujinon L10 specification. For the 12-pin connector the pin numbers are in the lens manual; the lines are TTL or RS-232 level (check with the RS-232 line check before assuming one), and the lens supply is on the same connector: keep the probe off it.',
  },
  midi: {
    connector: 'DIN-5 (current loop)',
    pins: [{ pin: '4', signal: 'current source (+5 V via 220 Ω)', probe: 'CH1' }, { pin: '5', signal: 'sink', probe: 'CH2 / reference' }, { pin: '2', signal: 'shield', probe: 'probe ground (not tied at the receiver)' }],
    note: 'The MIDI loop is opto-isolated; measure across the loop on the sender side only.',
  },
};
