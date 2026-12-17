// A fake ZT703S for the standalone MCP server (scripts/check-mcp-stdio.mjs). Loaded as a preload:
//   node --import ./scripts/mcp/mock-device.mjs dist-mcp/stdio.mjs
// it sets globalThis.__lzOscOpenPort/__lzOscListPorts, which src/mcp/stdio.ts uses instead of serialport.
// Like fakePort in scripts/check-link.mts it answers one command at a time, in order, and only after the
// previous answer; it plays the meter profile (XDM1041, OpenOSC 0.21.19) with the SCPI subset the
// check calls. LZ_OSC_MOCK=busy: the opener throws as serialport does when the app holds the port.
import { EventEmitter } from 'node:events';

// LZ_OSC_MOCK=oldfw: a firmware below FW.min (0.21.4), which the server must decline, not hang on.
const IDN = `OpenOSC,XDM1041,TEST0001,${process.env.LZ_OSC_MOCK === 'oldfw' ? '0.21.3' : '0.21.19'}`;
const NO_ERROR = '0,"No error"';

// DISP:DATA?: the live screen as the firmware sends it, a 320x240 RGB565 bitfield BMP, top-down
// (OpenOSC src/screenshot/bmp.cpp), in an IEEE block. Here: a white frame with one red pixel.
function screenBlock() {
  const w = 320, h = 240, head = Buffer.alloc(66);
  head.write('BM', 0, 'latin1');
  head.writeUInt32LE(66 + w * h * 2, 2); head.writeUInt32LE(66, 10); head.writeUInt32LE(40, 14);
  head.writeInt32LE(w, 18); head.writeInt32LE(-h, 22); head.writeUInt16LE(1, 26); head.writeUInt16LE(16, 28);
  head.writeUInt32LE(3, 30); head.writeUInt32LE(w * h * 2, 34);
  head.writeUInt32LE(0xf800, 54); head.writeUInt32LE(0x07e0, 58); head.writeUInt32LE(0x001f, 62);
  const px = Buffer.alloc(w * h * 2, 0xff);
  px.writeUInt16LE(0xf800, 0);
  const bmp = Buffer.concat([head, px]);
  return Buffer.concat([Buffer.from(`#${String(bmp.length).length}${bmp.length}`, 'latin1'), bmp, Buffer.from('\n')]);
}

function device() {
  let err = NO_ERROR, ese = '0', seq = 0, pending = '', busy = Promise.resolve();
  const config = {
    '*IDN?': IDN, 'SYST:REM?': '0', 'SYST:MODE?': 'DMM',
    'FUNC?': '"VOLT"', 'SYST:DMM:RANG:LIST?': '3,2.5,25,250', 'AUTO?': '1', 'SYST:DMM:HOLD?': '0', 'SYST:DMM:REL?': '0',
    'SYST:DMM:HOLD:MODE?': 'AUTO', 'SYST:DMM:TEMP:CJUN?': 'NAN', 'SYST:DMM:TEMP:UNIT?': 'C',
    'SOUR:FUNC?': 'SIN', 'SOUR:FREQ?': '1000', 'SOUR:PULS:DCYC?': '50', 'OUTP?': '0', 'OUTP:STAR?': '0',
    'SOUR:LEV:PROF?': '0', 'SOUR:LEV:LOW?': '0', 'SOUR:LEV:HIGH?': '3.3', 'SOUR:SQU:DRIV?': 'PP',
    '*OPC?': '1',
  };
  const answer = (cmd) => {
    if (cmd === '*CLS') { err = NO_ERROR; return null; }
    if (cmd.startsWith('*ESE ')) { ese = cmd.slice(5); return null; } // the link's handshake mark
    if (cmd === '*ESE?') return ese;
    if (cmd === 'SYST:ERR?') { const e = err; err = NO_ERROR; return e; }
    if (cmd === 'SOUR:VOLT?') { err = '-241,"Hardware missing"'; return 'NAN'; } // a ZT703S, not a ZT706S
    // SYST:DMM:RES?: func id, value, status, sec value, sec qty, range idx, range mode, HOLD, REL, seq, ts
    if (cmd === 'SYST:DMM:RES?') { seq++; return `0,${(1.5 + seq * 0.001).toFixed(4)},0,NAN,0,1,1,0,0,${seq},${seq * 330}`; }
    if (cmd === 'DISP:DATA?') return screenBlock();
    if (cmd === 'WAV:MEAS? REC') return '1000,2,0.7,0.001,0,-1,1,0.7,50,20,NAN,1000.5,2,1,-1,0,EDGE';
    if (cmd.startsWith('SOUR:FREQ ')) { config['SOUR:FREQ?'] = cmd.slice(10); return null; }
    if (cmd.startsWith('SYST:KEY ')) return null;
    if (cmd in config) return config[cmd];
    if (cmd.includes('?')) { err = '-113,"Undefined header"'; return 'NAN'; }
    return null;
  };

  const port = new EventEmitter();
  port.isOpen = false;
  port.open = (cb) => { port.isOpen = true; setImmediate(() => cb(null)); };
  port.close = (cb) => { port.isOpen = false; setImmediate(() => { port.emit('close'); cb(null); }); };
  port.write = (data, cb) => {
    pending += Buffer.from(data).toString('latin1');
    for (let i = pending.indexOf('\n'); i >= 0; i = pending.indexOf('\n')) {
      const cmd = pending.slice(0, i).replace(/\r$/, '');
      pending = pending.slice(i + 1);
      busy = busy.then(async () => {
        await new Promise((r) => setImmediate(r));
        const a = answer(cmd);
        if (a !== null && port.isOpen) port.emit('data', Buffer.isBuffer(a) ? a : Buffer.from(`${a}\n`, 'latin1'));
      });
    }
    setImmediate(() => cb(null));
    return true;
  };
  return port;
}

const MOCK_PATH = '/dev/mock-zt703s';
globalThis.__lzOscListPorts = async () => [
  { path: '/dev/cu.Bluetooth-Incoming-Port' },
  { path: MOCK_PATH, vendorId: '0483', productId: '572A', serialNumber: 'TEST0001' },
];
globalThis.__lzOscOpenPort = (path) => {
  if (process.env.LZ_OSC_MOCK === 'busy') throw new Error(`Error Resource temporarily unavailable Cannot lock port ${path}`);
  return device();
};
