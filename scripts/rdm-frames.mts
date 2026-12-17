// RDM (ANSI E1.20) wire bytes for the checks (check-logic.mts) and the example captures
// (examples/make-captures.mts), built from the standard's layout so both use the same frames.

// A UID as its six bytes: 16-bit manufacturer ID, 32-bit device ID, MSB first.
export const h2 = (v: number[]) => v.map((b) => b.toString(16).padStart(2, '0')).join(' ');
export const uidBytes = (mid: number, dev: number) => [mid >> 8, mid & 0xFF, dev >>> 24, (dev >> 16) & 0xFF, (dev >> 8) & 0xFF, dev & 0xFF];

// Clause 6.2: START 0xCC, sub-START 0x01, message length, destination and source UID, TN, port ID
// (request) or response type (response, 0x00 ACK), message count, sub-device, command class, PID,
// PDL, parameter data; then the 16-bit sum of all bytes before it, MSB first.
export function rdmMessage(dst: number[], src: number[], tn: number, cc: number, pid: number, pd: number[] = [], port = 0x01): number[] {
  const v = [0xCC, 0x01, 24 + pd.length, ...dst, ...src, tn, port, 0x00, 0x00, 0x00, cc, pid >> 8, pid & 0xFF, pd.length, ...pd];
  const sum = v.reduce((a, b) => a + b, 0) & 0xFFFF;
  return [...v, sum >> 8, sum & 0xFF];
}

// Clause 7.5 / Table 7-1: the DISC_UNIQUE_BRANCH answer is seven 0xFE, the separator 0xAA, each UID
// byte b as (b | 0xAA, b | 0x55), then the 16-bit sum of those 12 bytes encoded the same way.
export function dubAnswer(uid: number[]): number[] {
  const e = uid.flatMap((b) => [b | 0xAA, b | 0x55]), sum = e.reduce((a, b) => a + b, 0) & 0xFFFF;
  return [...Array(7).fill(0xFE), 0xAA, ...e, ...[sum >> 8, sum & 0xFF].flatMap((b) => [b | 0xAA, b | 0x55])];
}
