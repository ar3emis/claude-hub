'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const MAP = require('./api-map');
const api = {};
for (const [m, spec] of Object.entries(MAP)) {
  if (spec.inv) api[m] = (...a) => ipcRenderer.invoke(spec.inv, ...a);
  else if (spec.on) api[m] = (cb) => { const f = (_e, ...a) => cb(...a); ipcRenderer.on(spec.on, f); return () => ipcRenderer.removeListener(spec.on, f); };
  else if (spec.send) api[m] = (x) => ipcRenderer.send(spec.send, x);
}
// Desktop only. No remote handler for quarantine or restore.
api.mediaCleanup = (...args) => ipcRenderer.invoke('media:cleanup', ...args);
api.mediaMade = (...args) => ipcRenderer.invoke('media:made', ...args);
contextBridge.exposeInMainWorld('hub', api);
