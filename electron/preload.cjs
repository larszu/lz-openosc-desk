// The renderer's only door to Electron main. Sandboxed: it may require 'electron' and nothing else.
const { contextBridge, ipcRenderer } = require('electron');

// Agent access (MCP, issue #91; src/mcp/bridge.ts): main hosts the server and forwards each tool call.
contextBridge.exposeInMainWorld('openoscMcp', {
  info: () => ipcRenderer.invoke('mcp:info'),
  setCatalog: (tools) => ipcRenderer.invoke('mcp:catalog', tools),
  onCall: (cb) => {
    const h = (_e, call) => cb(call);
    ipcRenderer.on('mcp:call', h);
    return () => ipcRenderer.removeListener('mcp:call', h);
  },
  result: (id, result) => ipcRenderer.invoke('mcp:result', { id, result }),
});

// Firmware update (issue #88; electron/firmware.cjs, src/io/firmware.ts); the browser / PWA build has none.
contextBridge.exposeInMainWorld('openoscFirmware', {
  releases: (channel) => ipcRenderer.invoke('fw:releases', channel),
  download: (url) => ipcRenderer.invoke('fw:download', url),
  openLocal: () => ipcRenderer.invoke('fw:openLocal'),
  volumes: () => ipcRenderer.invoke('fw:volumes'),
  stageRecovery: (a) => ipcRenderer.invoke('fw:stageRecovery', a),
  onProgress: (cb) => {
    const fn = (_e, p) => cb(p);
    ipcRenderer.on('fw:progress', fn);
    return () => ipcRenderer.removeListener('fw:progress', fn);
  },
});

// Games mode (issue #89; electron/games.cjs, src/io/games.ts): the Retro-Go library on the Recovery drive.
contextBridge.exposeInMainWorld('openoscGames', {
  releases: () => ipcRenderer.invoke('games:releases'),
  download: (source, tag, name) => ipcRenderer.invoke('games:download', source, tag, name),
  drive: () => ipcRenderer.invoke('games:drive'),
  addFiles: (kind) => ipcRenderer.invoke('games:addFiles', kind),
  installCore: (source, tag, name, bytes) => ipcRenderer.invoke('games:installCore', source, tag, name, bytes),
  backup: () => ipcRenderer.invoke('games:backup'),
  restore: () => ipcRenderer.invoke('games:restore'),
});

// "Show all serial ports": the shell asks which port instead of taking the OpenOSC one (electron/serial.cjs).
contextBridge.exposeInMainWorld('openoscSerial', { all: () => ipcRenderer.invoke('serial:all') });

// Updates of the app itself (issue #179; electron/updates.cjs, src/io/appUpdate.ts).
contextBridge.exposeInMainWorld('openoscUpdate', {
  check: (auto) => ipcRenderer.invoke('app-update:check', auto),
  download: () => ipcRenderer.invoke('app-update:download'),
  cancel: () => ipcRenderer.invoke('app-update:cancel'),
  install: () => ipcRenderer.invoke('app-update:install'),
  onProgress: (cb) => {
    const fn = (_e, p) => cb(p);
    ipcRenderer.on('app-update:progress', fn);
    return () => ipcRenderer.removeListener('app-update:progress', fn);
  },
});
