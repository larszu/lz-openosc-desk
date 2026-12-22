// Desktop shell for the panel. The renderer is the same Vite build as the web app; Web Serial
// runs in Chromium, so the shell only has to grant the serial permission and pick the port.
// CommonJS on purpose: the packed package.json must not make Node parse this as ESM.
const { app, BrowserWindow, dialog, ipcMain, protocol, net, session, shell, Menu } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const mcp = require('./mcp-server.cjs');
const firmware = require('./firmware.cjs');
const games = require('./games.cjs');
const { autoPort, chooser } = require('./serial.cjs');
const { createUpdater, packageArch, registerUpdates } = require('./updates.cjs');

const DIST = path.join(__dirname, '..', 'dist');
const DEV_URL = process.env.OPENOSC_DEV_URL; // e.g. http://localhost:4199 while developing
// Window and task bar icon on Windows and Linux (macOS takes the bundle icon). public/icon.png is
// the padded app version from larszu/lz-icons; Vite copies it into dist/.
const ICON = fs.existsSync(path.join(DIST, 'icon.png'))
  ? path.join(DIST, 'icon.png')
  : path.join(__dirname, '..', 'public', 'icon.png');

// Web Serial needs a secure context: serve dist/ from a privileged app:// origin instead of file://.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

function wireSerial(ses) {
  ses.setPermissionCheckHandler((_wc, permission) => permission === 'serial' || permission === 'clipboard-sanitized-write');
  ses.setDevicePermissionHandler((d) => d.deviceType === 'serial');
  let all = false; // "Show all serial ports" is on for the next request (src/io/index.ts pickPort)
  ipcMain.handle('serial:all', () => { all = true; });
  ses.on('select-serial-port', (event, portList, _wc, callback) => {
    event.preventDefault();
    if (!all) return callback(autoPort(portList));
    all = false;
    dialog.showMessageBox(win0(), chooser(portList)).then(({ response }) => callback(portList[response]?.portId ?? ''), () => callback(''));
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
let saving = 0; // exports still being written: the app must not quit for an update then
function wireDownloads(ses) {
  ses.on('will-download', (_event, item) => {
    saving++;
    item.once('done', () => { saving--; });
    item.setSavePath(freePath(app.getPath('downloads'), item.getFilename()));
  });
}

// Updates of this app (issue #179); what the renderer is busy with, it checks itself (src/io/appUpdate.ts).
const updater = createUpdater({
  version: app.getVersion(), packaged: app.isPackaged, platform: process.platform, env: process.env,
  arch: packageArch(process.platform, process.arch, app.runningUnderARM64Translation),
  dir: () => app.getPath('downloads'), freePath, get: firmware.get, open: firmware.open, run: firmware.run,
  openPath: (file) => shell.openPath(file), showItem: (file) => shell.showItemInFolder(file), quit: () => app.quit(),
  busy: () => (saving ? 'An export is still being saved' : null),
});

// The page asks before it drops a DMM log or Bode result (beforeunload in src/pwa.ts). Electron shows no question for
// that, it just doesn't close: ask here.
function wireUnload(win) {
  win.webContents.on('will-prevent-unload', (event) => {
    const leave = dialog.showMessageBoxSync(win, {
      type: 'warning', buttons: ['Stay', 'Leave'], defaultId: 0, cancelId: 0,
      message: 'Leave without exporting?', detail: 'The DMM log or the last Bode result has not been exported.',
    });
    if (leave === 1) event.preventDefault(); // lets the page go
  });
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
    icon: ICON,
    backgroundColor: '#0b1220',
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: path.join(__dirname, 'preload.cjs') },
  });
  // A reload or a closed window never answers its pending agent calls; it registers its catalog again.
  win.webContents.on('did-start-loading', () => agent.reset('The app window reloaded'));
  wireUnload(win);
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
  registerUpdates(ipcMain, updater);
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
