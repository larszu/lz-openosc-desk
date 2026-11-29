// One received character from a serial line, from the device decoder (DEC:DATA?) or the host
// decoder (src/decode/uart.ts). The protocol layer (src/protocol/) reads only this shape.
// err 'break': the line held SPACE for at least a frame (value 0); it separates DMX512 packets.
export type SerialByte = { t: number; value: number; line: string; err?: 'framing' | 'parity' | 'break' };
