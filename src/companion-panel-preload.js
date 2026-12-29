'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('panel', {
  get: () => ipcRenderer.invoke('panel:get'), onRow: (cb) => ipcRenderer.on('panel:row', (_e, x) => cb(x)), onName: (cb) => ipcRenderer.on('panel:name', (_e, x) => cb(x)),
  type: (t) => ipcRenderer.send('panel:type', t), open: (url) => ipcRenderer.send('panel:link', url), copy: (t) => ipcRenderer.send('panel:copy', t), close: () => ipcRenderer.send('panel:close') });
