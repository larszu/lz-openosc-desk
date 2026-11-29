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
