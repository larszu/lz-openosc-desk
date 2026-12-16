// What every protocol decoder in src/protocol/ returns: one telegram, explained.
export type ProtoId = 'sony9' | 'visca' | 'pelcod' | 'pelcop' | 'tsl31' | 'tsl4' | 'tsl5' | 'dmx' | 'probel' | 'panaptz' | 'lanc' | 'ascii' | 'midi' | 'b4lens' | 'custom';

export type PacketKind = 'command' | 'reply' | 'ack' | 'nak' | 'error' | 'data' | 'unknown';

// t: time of the first byte (seconds, as in SerialByte). check 'none': the protocol carries no
// checksum or terminator to test. err: why check is 'bad'. info: an optional longer explanation
// for the row tooltip, where detail has to stay one short line (e.g. every Sony status bit).
export type Packet = {
  t: number; line: string; bytes: number[]; proto: ProtoId; kind: PacketKind;
  name: string; detail: string; check: 'ok' | 'bad' | 'none'; err?: string; info?: string;
};
