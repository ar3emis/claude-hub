'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const on = (ch) => (cb) => ipcRenderer.on(ch, (_e, x) => cb(x));
let port = null; const to = { ui: () => {}, play: () => {}, hush: () => {}, mic: () => {}, skip: () => {}, renew: () => {} }, send = (m) => { if (port) port.postMessage(m); }; // straight to her process (engine/companion-host.js)
ipcRenderer.on('comp:port', (e) => { if (port) port.close(); port = e.ports[0]; port.onmessage = (x) => { const f = to[x.data.k]; if (f) f(x.data); }; });
contextBridge.exposeInMainWorld('comp', { onUi: on('comp:ui'), on: (k, cb) => { to[k] = cb; },
  hello: () => ipcRenderer.send('comp:hello'), chunk: (b) => send({ k: 'pcm', b: new Uint8Array(b) }), played: () => send({ k: 'played' }), mic: (e) => { ipcRenderer.send('comp:mic', e); send({ k: 'opened' }); },
  over: (v) => ipcRenderer.send('comp:over', v), click: () => ipcRenderer.send('comp:click'), chat: () => ipcRenderer.send('comp:chat'), menu: () => ipcRenderer.send('comp:menu'), move: (x, y, done) => ipcRenderer.send('comp:move', x, y, done) });
