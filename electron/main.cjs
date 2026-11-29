// Desktop shell for the panel. The renderer is the same Vite build as the web app; Web Serial
// runs in Chromium, so the shell only has to grant the serial permission and pick the port.
// CommonJS on purpose: the packed package.json must not make Node parse this as ESM.
const { app, BrowserWindow, ipcMain, protocol, net, session, shell, Menu } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const mcp = require('./mcp-server.cjs');
const firmware = require('./firmware.cjs');
const games = require('./games.cjs');

const VID = 0x0483; // OpenOSC CDC/USBTMC (STM32 VID)
const PID = 0x572a;
const DIST = path.join(__dirname, '..', 'dist');
const DEV_URL = process.env.OPENOSC_DEV_URL; // e.g. http://localhost:4199 while developing

// Web Serial needs a secure context: serve dist/ from a privileged app:// origin instead of file://.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

// Electron reports vendorId/productId as strings; accept decimal and hex spellings.
const id = (v) => {
  if (v == null) return NaN;
  const s = String(v);
  return /^0x/i.test(s) || /[a-f]/i.test(s) ? parseInt(s, 16) : parseInt(s, 10);
};
const isOpenOsc = (p) => {
  const v = id(p.vendorId), d = id(p.productId);
  return (v === VID || parseInt(String(p.vendorId), 16) === VID) && (d === PID || parseInt(String(p.productId), 16) === PID);
};

function wireSerial(ses) {
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'serial' || permission === 'clipboard-sanitized-write');
  ses.setDevicePermissionHandler((d) => d.deviceType === 'serial');
  ses.on('select-serial-port', (event, portList, _wc, callback) => {
    event.preventDefault();
    const hit = portList.find(isOpenOsc) ?? portList.find((p) => id(p.vendorId) === VID);
    callback(hit ? hit.portId : ''); // '' = "No port selected", which the panel reports quietly
  });
}

// The renderer saves exports as <a download> of a blob. Electron's default asks with a native save
// dialog per file, titled with the blob: URL; save into Downloads as a browser does, never overwriting.
function freePath(dir, name) {
  const ext = /(\.[^.]+)?\.gz$/i.exec(name)?.[0] ?? path.extname(name), stem = name.slice(0, name.length - ext.length); // CAP1.CSV (1).GZ reads badly
  let file = path.join(dir, name);
  for (let i = 1; fs.existsSync(file); i++) file = path.join(dir, `${stem} (${i})${ext}`);
  return file;
}
function wireDownloads(ses) {
  ses.on('will-download', (_event, item) => item.setSavePath(freePath(app.getPath('downloads'), item.getFilename())));
}

// Agent access (MCP, issue #91): the server runs here, the tools in the renderer (src/mcp/bridge.ts).
const win0 = () => BrowserWindow.getAllWindows().find((w) => !w.isDestroyed());
const agent = mcp.createForwarder({
  ipcMain,
  isOurs: (e) => e.sender === win0()?.webContents,
  send: (ch, msg) => { const w = win0(); if (!w) return false; w.webContents.send(ch, msg); return true; },
});
let mcpInfo = null, mcpStarted = false; // null until started: the renderer asks again
ipcMain.handle('mcp:info', () => mcpInfo);
async function startMcp() {
  if (mcpStarted) return;
  mcpStarted = true;
  const { port, token } = mcp.loadConfig(app.getPath('userData'));
  try {
    const s = await mcp.createMcpServer({ catalog: agent.catalog, call: agent.call, token, port, version: app.getVersion() });
    mcpInfo = { port: s.port, token, url: s.url };
  } catch (e) {
    mcpInfo = { error: `MCP server not started: ${e.message}` };
  }
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: 'LZ OpenOSC Desk',
    backgroundColor: '#0b1220',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: path.join(__dirname, 'preload.cjs') },
  });
  // A reload or a closed window never answers its pending agent calls; it registers its catalog again.
  win.webContents.on('did-start-loading', () => agent.reset('The app window reloaded'));
  win.on('closed', () => agent.reset('The app window was closed'));
  win.webContents.once('did-finish-load', () => void startMcp());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  void win.loadURL(DEV_URL ?? 'app://openosc/index.html');
  return win;
}

app.whenReady().then(() => {
  protocol.handle('app', (req) => {
    const rel = decodeURIComponent(new URL(req.url).pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.normalize(path.join(DIST, rel));
    if (!file.startsWith(DIST)) return new Response('forbidden', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  wireSerial(session.defaultSession);
  wireDownloads(session.defaultSession);
  firmware.register();
  games.registerGames();
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
