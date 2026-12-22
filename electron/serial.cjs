// Which serial port the desktop shell opens. Normally the first OpenOSC port, without asking; with "Show all serial
// ports" (another firmware) the user picks from every port. Pure, so check-logic covers it; main.cjs shows the dialog.
const VID = 0x0483; // OpenOSC CDC/USBTMC (STM32 VID)
const PID = 0x572a;

// Electron reports vendorId/productId as strings; accept decimal and hex spellings.
const id = (v) => {
  if (v == null) return NaN;
  const s = String(v);
  return /^0x/i.test(s) || /[a-f]/i.test(s) ? parseInt(s, 16) : parseInt(s, 10);
};
const is = (v, want) => id(v) === want || parseInt(String(v), 16) === want;

// The port taken without asking; '' = "No port selected", which the panel reports.
const autoPort = (ports) => (ports.find((p) => is(p.vendorId, VID) && is(p.productId, PID)) ?? ports.find((p) => id(p.vendorId) === VID))?.portId ?? '';

// One button per port in the chooser: its name and device path; the last button cancels.
const portLabel = (p) => [p.displayName, p.portName].filter(Boolean).join(' · ') || p.portId;
const chooser = (ports) => ({
  type: 'question',
  title: 'Serial port',
  message: ports.length ? 'Which serial port is the instrument on?' : 'No serial port found.',
  detail: ports.length ? 'All serial ports are listed. The device must follow the SCPI contract in COMMANDS.md.' : 'Check the cable and the driver.',
  buttons: [...ports.map(portLabel), 'Cancel'],
  cancelId: ports.length,
  defaultId: ports.length ? 0 : undefined,
  noLink: true,
});

module.exports = { autoPort, chooser };
