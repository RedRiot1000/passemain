const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pm', {
  send: (msg) => ipcRenderer.send('pm', msg),
  on: (cb) => ipcRenderer.on('pm', (_e, msg) => cb(msg)),
});
