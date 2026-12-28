'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const on = (ch) => (cb) => ipcRenderer.on(ch, (_e, x) => cb(x));
contextBridge.exposeInMainWorld('comp', { onUi: on('comp:ui'), onPlay: on('comp:play'), onHush: on('comp:hush'),
  hello: () => ipcRenderer.send('comp:hello'), chunk: (b) => ipcRenderer.send('comp:chunk', b), played: () => ipcRenderer.send('comp:played'), mic: (e) => ipcRenderer.send('comp:mic', e),
  over: (v) => ipcRenderer.send('comp:over', v), click: () => ipcRenderer.send('comp:click'), menu: () => ipcRenderer.send('comp:menu'), move: (x, y, done) => ipcRenderer.send('comp:move', x, y, done) });
