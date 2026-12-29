'use strict';
// The companion's own small window: a round orb in the corner that is also her ears and mouth (microphone and loudspeaker
// in one page, so Chromium takes her voice out of what the microphone hears). It never takes the focus, lets clicks through
// everywhere but on the orb, and does not show up in screen recordings.
const { BrowserWindow, ipcMain, screen, globalShortcut, Menu, MessageChannelMain, shell, clipboard } = require('electron');
const path = require('path');
const companion = require('./engine/companion');
const W = 380, H = 150;
let ctx = {}, w = null, p = null, key = '';

// Her chat window, above the orb. It comes up without taking the focus; like the orb it is left out of screen recordings.
function panelBounds() {
  const c = companion.cfg.panel, at = place(), a = screen.getDisplayNearestPoint({ x: c ? c[0] : at.x, y: c ? c[1] : at.y }).workArea;
  const width = Math.min(c ? c[2] : 440, a.width), height = Math.min(c ? c[3] : 560, a.height);
  const x = c ? c[0] : at.x + W - width, y = c ? c[1] : at.y + H - 70 - height;
  return { x: Math.round(Math.min(Math.max(x, a.x), a.x + a.width - width)), y: Math.round(Math.min(Math.max(y, a.y), a.y + a.height - height)), width: Math.round(width), height: Math.round(height) };
}
function openPanel() {
  if (p && !p.isDestroyed()) { p.showInactive(); p.moveTop(); return; }
  p = new BrowserWindow({ ...panelBounds(), minWidth: 300, minHeight: 260, show: false, frame: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, backgroundColor: '#0e1b20', title: 'Claude Hub voice chat',
    webPreferences: { preload: path.join(__dirname, 'companion-panel-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true } });
  p.setContentProtection(true);
  p.webContents.on('will-navigate', (e) => e.preventDefault()); p.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  p.once('ready-to-show', () => { if (p && !p.isDestroyed()) p.showInactive(); });
  const keep = () => { if (!p || p.isDestroyed()) return; const b = p.getBounds(); companion.set({ panel: [b.x, b.y, b.width, b.height] }); };
  p.on('moved', keep); p.on('resized', keep); p.on('closed', () => { p = null; });
  p.loadFile(path.join(__dirname, 'renderer', 'companion-panel.html'));
}
const closePanel = () => { if (p && !p.isDestroyed()) p.destroy(); p = null; };
const panelTell = (ch, x) => { if (p && !p.isDestroyed()) p.webContents.send(ch, x); };

function place() {
  const p = companion.cfg.pos, a = (p ? screen.getDisplayNearestPoint({ x: p[0] + W, y: p[1] + H }) : screen.getPrimaryDisplay()).workArea;
  const x = p ? p[0] : a.x + a.width - W - 12, y = p ? p[1] : a.y + a.height - H - 12;
  return { x: Math.round(Math.min(Math.max(x, a.x), a.x + a.width - W)), y: Math.round(Math.min(Math.max(y, a.y), a.y + a.height - H)), width: W, height: H };
}
function open() {
  if (w && !w.isDestroyed()) return;
  w = new BrowserWindow({ ...place(), show: false, frame: false, transparent: true, resizable: false, maximizable: false, minimizable: false, focusable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, title: 'Claude Hub voice',
    webPreferences: { preload: path.join(__dirname, 'companion-preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' } });
  w.setAlwaysOnTop(true, 'floating'); w.setContentProtection(true); w.setIgnoreMouseEvents(true, { forward: true });
  w.webContents.on('will-navigate', (e) => e.preventDefault()); w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.webContents.on('render-process-gone', (_e, d) => { ctx.bootLog('voice window gone: ' + d.reason); const old = w; w = null; try { old.destroy(); } catch {} setTimeout(sync, 1000); });
  w.once('ready-to-show', () => { if (w && !w.isDestroyed()) w.showInactive(); });
  w.on('closed', () => { w = null; });
  w.loadFile(path.join(__dirname, 'renderer', 'companion.html'));
}
const close = () => { if (w && !w.isDestroyed()) w.destroy(); w = null; };
// Sound and state go between the window and her process directly: a busy Hub does not hold them up.
function join() { if (!w || w.isDestroyed() || !companion.host) return; const c = new MessageChannelMain(); companion.tell({ t: 'window', pid: w.webContents.getOSProcessId() }, [c.port1]); w.webContents.postMessage('comp:port', null, [c.port2]); }
const tell = (ch, x) => { if (w && !w.isDestroyed()) w.webContents.send(ch, x); };
function sync() {
  const on = companion.cfg.on && !!companion.host; if (on) open(); else close();
  if (!companion.cfg.on) closePanel(); else panelTell('panel:name', companion.cfg.name);
  const want = on ? String(companion.cfg.hotkey || '') : '';
  if (want !== key) { if (key) { try { globalShortcut.unregister(key); } catch {} } key = ''; if (want) { try { if (globalShortcut.register(want, () => companion.set({ muted: !companion.cfg.muted }))) key = want; } catch {} } }
}
function register(c) {
  ctx = c;
  const mine = (e) => w && !w.isDestroyed() && e.sender === w.webContents;
  companion.on('cfg', sync);
  companion.on('ui', (m) => { tell('comp:ui', m); c.send('hub:companion', m); });
  companion.on('host', () => { sync(); if (w && !w.webContents.isLoading()) join(); });
  companion.on('open', (sid) => { const m = c.win(); if (!m || m.isDestroyed()) return; if (m.isMinimized()) m.restore(); m.show(); m.focus(); c.send('hub:open', sid); }); // only when the user asked to see it
  companion.on('panel', openPanel);
  companion.on('note', (r) => panelTell('panel:row', r));
  const theirs = (e) => p && !p.isDestroyed() && e.sender === p.webContents;
  ipcMain.handle('panel:get', (e) => (theirs(e) ? { name: companion.cfg.name, rows: companion.recent } : { name: '', rows: [] }));
  ipcMain.on('panel:type', (e, t) => { if (theirs(e)) companion.typed(t); });
  ipcMain.on('panel:link', (e, url) => { if (theirs(e) && /^https?:\/\//i.test(url)) shell.openExternal(url); });
  ipcMain.on('panel:copy', (e, t) => { if (theirs(e)) clipboard.writeText(String(t)); });
  ipcMain.on('panel:close', (e) => { if (theirs(e)) closePanel(); });
  ipcMain.on('comp:chat', (e) => { if (mine(e)) openPanel(); });
  ipcMain.on('comp:hello', (e) => { if (mine(e)) { join(); companion.ui(); } });
  ipcMain.on('comp:mic', (e, err) => { if (!mine(e)) return; const was = companion.problem; companion.problem = err ? 'Microphone unavailable: ' + String(err).slice(0, 120) : /^Microphone/.test(was) ? '' : was; if (was !== companion.problem) companion.ui(); });
  ipcMain.on('comp:over', (e, on) => { if (mine(e)) w.setIgnoreMouseEvents(!on, { forward: true }); });
  ipcMain.on('comp:click', (e) => { if (mine(e)) companion.set({ muted: !companion.cfg.muted }); });
  ipcMain.on('comp:move', (e, x, y, done) => { if (!mine(e)) return; w.setBounds({ x: Math.round(x), y: Math.round(y), width: W, height: H }); if (done) { companion.set({ pos: [Math.round(x), Math.round(y)] }); w.setBounds(place()); } });
  ipcMain.on('comp:menu', (e) => {
    if (!mine(e)) return; const m = companion.cfg.muted;
    Menu.buildFromTemplate([
      { label: 'Open the chat window', click: openPanel },
      { label: m ? 'Listen again' : 'Stop listening', click: () => companion.set({ muted: !m }) },
      ...(m ? [] : [{ label: 'Stop listening for an hour', click: () => { companion.set({ muted: true }); companion.wake = setTimeout(() => companion.set({ muted: false }), 3600e3); } }]),
      { label: 'Turn the voice companion off', click: () => companion.set({ on: false }) },
    ]).popup({ window: w });
  });
  const hook = setInterval(() => { const m = c.win(); if (m) { clearInterval(hook); m.on('closed', () => { close(); closePanel(); }); } }, 1000); hook.unref(); // the Hub's window is gone: so is this one, or the app would never quit
}
module.exports = { register };
