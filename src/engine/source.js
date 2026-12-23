'use strict';
// Follows the Hub's own source on GitHub. An installation made from a clone (scripts/hub.js install) knows its folder; every
// half hour it looks for changes published from another computer, builds them, and installs them once nobody is at the keyboard.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const store = require('./store');
const FILE = path.join(store.DIR, 'source.json');
const read = () => { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return null; } };
const script = (j) => j && j.dir && path.join(j.dir, 'scripts', 'hub.js');
let busy = null, swapping = false, tell = () => {}, told = '';

function status() {
  const j = read(); if (!j || !fs.existsSync(script(j) || '')) return null;
  return { on: !!j.autoUpdate, dir: j.dir, commit: String(j.installedCommit || '').slice(0, 7), checkedAt: j.checkedAt || 0, state: j.state || '', text: j.text || '', busy: !!busy, owner: !!j.owner };
}
function set(on) { const j = read(); if (!j) return null; j.autoUpdate = !!on; fs.writeFileSync(FILE, JSON.stringify(j, null, 2)); return status(); }
function hub(cmd) {
  const node = require('./hosted').findNode(), j = read();
  if (!node) return Promise.reject(new Error('Node.js was not found on this computer'));
  return new Promise((res, rej) => cp.execFile(node, [script(j), cmd], { cwd: j.dir, windowsHide: true, timeout: 20 * 60e3, maxBuffer: 1 << 26 }, (e, out, err) => (e ? rej(new Error(String(out || err || e.message).trim().slice(-600))) : res(out))));
}
function check() {
  if (!status()) return Promise.resolve(null);
  if (!busy) busy = hub('sync').catch(() => {}).then(() => {
    busy = null; const s = status();
    if (s && ['error', 'waiting'].includes(s.state) && told !== s.text) { told = s.text; tell({ title: 'Update from GitHub', body: s.text.split('\n')[0], kind: 'info' }); }
    return s;
  });
  return busy;
}
function swap() {
  const node = require('./hosted').findNode(), j = read(); if (swapping || !node || !j) return; swapping = true;
  const line = `${path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'conhost.exe')} --headless "${node}" "${script(j)}" swap`;
  cp.execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine='${line.replace(/'/g, "''")}'}`], { windowsHide: true }, () => setTimeout(() => { swapping = false; }, 120e3));
}
// away(): nobody at the keyboard and nothing running that a restart would cut off.
function start(notify, away) {
  tell = notify; const on = () => { const s = status(); return s && s.on ? s : null; };
  setTimeout(() => { if (on()) check(); }, 90e3); setInterval(() => { if (on()) check(); }, 30 * 60e3);
  setInterval(() => { const s = on(); const j = read() || {}; if (s && s.state === 'ready' && j.installedCommit !== j.buildCommit && !busy && away()) swap(); }, 30e3);
}
module.exports = { raw: read, status, set, check, swap, start };
