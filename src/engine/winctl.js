'use strict';
// The window's own controls. In full screen (F11, or a video that took the screen) Windows draws no title bar, so there
// was no button to minimise, no way back to a normal window and no taskbar (2027-01-01). These work in every state.
const state = (w) => ({ full: !!w && !w.isDestroyed() && w.isFullScreen(), max: !!w && !w.isDestroyed() && w.isMaximized() });
// what: min | max (maximise, or back to its own size) | full (on/off) | window (leave full screen) | state
function act(w, what) {
  if (!w || w.isDestroyed()) return state(w);
  if (what === 'min') w.minimize();
  else if (what === 'window') { if (w.isFullScreen()) w.setFullScreen(false); }
  else if (what === 'full') w.setFullScreen(!w.isFullScreen());
  else if (what === 'max') { if (w.isFullScreen()) w.setFullScreen(false); else if (w.isMaximized()) w.unmaximize(); else w.maximize(); }
  return state(w);
}
// F11 switches full screen on and off; Esc leaves it (and still reaches the page, which closes its panels with it).
// Returns true when the key is used up.
function key(w, k) {
  if (!w || w.isDestroyed() || !k || k.type !== 'keyDown' || k.control || k.alt || k.meta) return false;
  if (k.key === 'F11') { w.setFullScreen(!w.isFullScreen()); return true; }
  if (k.key === 'Escape' && w.isFullScreen()) w.setFullScreen(false);
  return false;
}
// The app menu (the button in the top bar). more: { zoom(step), reload(), quit() }
function menu(w, more) {
  const s = state(w);
  return [
    { label: 'Minimize', click: () => act(w, 'min') },
    { label: s.max && !s.full ? 'Restore window size' : 'Maximize', click: () => act(w, 'max') },
    { label: 'Full screen', type: 'checkbox', checked: s.full, accelerator: 'F11', registerAccelerator: false, click: () => act(w, 'full') },
    { type: 'separator' },
    { label: 'Zoom in', accelerator: 'Ctrl+Plus', registerAccelerator: false, click: () => more.zoom(0.05) },
    { label: 'Zoom out', accelerator: 'Ctrl+-', registerAccelerator: false, click: () => more.zoom(-0.05) },
    { label: 'Normal size', accelerator: 'Ctrl+0', registerAccelerator: false, click: () => more.zoom(0) },
    { type: 'separator' },
    { label: 'Reload the window', click: () => more.reload() },
    { label: 'Quit Claude Hub', click: () => more.quit() },
  ];
}
module.exports = { state, act, key, menu };
