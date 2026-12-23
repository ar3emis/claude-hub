'use strict';
// Main-process side of the 2026-12-16 interface work: search inside messages, export a chat, undo one edit,
// composer helpers (/ prompts, @ files), tray icon, taskbar badge and the optional global shortcut.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { app, dialog, shell, Tray, Menu, nativeImage, globalShortcut } = require('electron');
const store = require('./store');

let ctx = null;          // { win: () => BrowserWindow|null, send, pushState }
let tray = null, quitting = false, hotkey = '';
let ATT = { need: 0, done: 0, failed: 0, working: 0 };
const SELFTEST = !!process.env.CLAUDEHUB_SELFTEST;
const win = () => { const w = ctx && ctx.win(); return w && !w.isDestroyed() ? w : null; };
const evFile = (sid) => path.join(store.DIR, 'sessions', sid + '.jsonl');

// ---------- search inside messages ----------
async function searchMessages(q) {
  q = String(q || '').trim().toLowerCase();
  if (q.length < 3) return [];
  const out = [];
  const ids = store.state.sessions.filter((s) => s.kind !== 'subagent').sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).map((s) => s.id);
  for (const id of ids) {
    if (out.length >= 40) break;
    let txt; try { txt = await fs.promises.readFile(evFile(id), 'utf8'); } catch { continue; }
    if (!txt.toLowerCase().includes(q)) continue;
    let n = 0;
    for (const line of txt.split('\n')) {
      if (n >= 3) break;
      if (!line || !line.toLowerCase().includes(q)) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      if ((e.k !== 'user' && e.k !== 'text') || e.parent) continue;
      const t = String(e.text || ''); const i = t.toLowerCase().indexOf(q); if (i < 0) continue;
      out.push({ sid: id, k: e.k, t: e.t || 0, snip: (i > 50 ? '…' : '') + t.slice(Math.max(0, i - 50), i + q.length + 110).replace(/\s+/g, ' ') });
      n++;
    }
  }
  return out;
}

// ---------- export a chat as Markdown ----------
function toMarkdown(sid, withSteps) {
  const s = store.session(sid); if (!s) return null;
  const evs = store.readEvents(sid, 1e9);
  const a = store.account(s.accountId);
  const L = [`# ${s.title || 'Chat'}`, '', `_Exported from Claude Hub on ${new Date().toLocaleString()}${a ? ' · ' + a.label : ''}${s.turns ? ' · ' + s.turns + ' turns' : ''}_`, ''];
  let who = '';
  const head = (w) => { if (who !== w) { who = w; L.push('', `## ${w}`, ''); } };
  for (const e of evs) {
    if (e.parent) continue;
    const au = e.k === 'auto' ? { by: e.by || 'Claude Hub', body: (require('./autonote').classify(e.text) || { body: e.text }).body } : e.k === 'user' ? require('./autonote').classify(e.text) : null;
    if (au) { head('Automatic message · ' + au.by); L.push(String(au.body || ''), ''); }
    else if (e.k === 'user') { head(e.by ? 'Sent by ' + e.by : 'You'); L.push(String(e.text || ''), ''); }
    else if (e.k === 'text') { head('Claude'); L.push(String(e.text || ''), ''); }
    else if (e.k === 'tool' && withSteps) {
      head('Claude'); const i = e.input || {};
      const arg = i.command || i.file_path || i.path || i.pattern || i.url || i.query || i.description || '';
      L.push(`- \`${e.name}\`${arg ? ' ' + String(arg).replace(/\s+/g, ' ').slice(0, 200) : ''}`);
    } else if (e.k === 'error') { L.push('', `> Error: ${String(e.text || '').replace(/\n/g, ' ')}`, ''); }
  }
  return { md: L.join('\n').replace(/\n{4,}/g, '\n\n\n') + '\n', name: (s.title || 'chat').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) + '.md' };
}
async function chatExport(sid, o = {}) {
  const r = toMarkdown(sid, !!o.steps); if (!r) return { error: 'no such chat' };
  let file = SELFTEST && o.to ? o.to : null;
  if (!file) {
    const res = await dialog.showSaveDialog(win(), { title: 'Export chat', defaultPath: path.join(app.getPath('documents'), r.name), filters: [{ name: 'Markdown', extensions: ['md'] }] });
    if (res.canceled || !res.filePath) return { canceled: true };
    file = res.filePath;
  }
  fs.writeFileSync(file, r.md, 'utf8');
  return { path: file };
}

// ---------- undo one edit a chat made (only an Edit whose new text is still in the file exactly once) ----------
function filesRevert(sid, toolId, idx) {
  const evs = store.readEvents(sid, 1e9);
  const ev = evs.find((e) => e.k === 'tool' && e.id === toolId && /^(Edit|MultiEdit)$/.test(e.name));
  if (!ev) return { error: 'That edit is no longer in this chat.' };
  const i = ev.input || {};
  const ed = ev.name === 'MultiEdit' ? (i.edits || [])[idx | 0] : i;
  if (!ed || ed.old_string == null || ed.new_string == null) return { error: 'Nothing to undo for that edit.' };
  const file = i.file_path; if (!file || !fs.existsSync(file)) return { error: 'The file is gone: ' + file };
  let txt = fs.readFileSync(file, 'utf8');
  let nw = String(ed.new_string), old = String(ed.old_string);
  const count = (h, n) => (n ? h.split(n).length - 1 : 0);
  if (count(txt, nw) === 0 && txt.includes('\r\n')) { nw = nw.replace(/\r?\n/g, '\r\n'); old = old.replace(/\r?\n/g, '\r\n'); }
  const c = count(txt, nw);
  if (c !== 1) return { error: c === 0 ? 'The file has changed since: that text is no longer in it.' : `That text now appears ${c} times in the file, so it is not safe to undo automatically.` };
  // The file as it was before the undo is kept in the hub's own folder, never beside the project's files.
  const bdir = path.join(store.DIR, 'undo'); fs.mkdirSync(bdir, { recursive: true });
  const backup = path.join(bdir, Date.now() + '-' + path.basename(file));
  fs.copyFileSync(file, backup);
  fs.writeFileSync(file, txt.replace(nw, () => old), 'utf8');
  return { ok: true, backup };
}

// ---------- composer helpers ----------
const baseDir = (o) => {
  const s = o && o.sid && store.session(o.sid);
  const p = store.project((s && s.projectId) || (o && o.projectId));
  return (s && s.cwd) || (p && p.path) || null;
};
const SKIP = new Set(['node_modules', 'Intermediate', 'Saved', 'DerivedDataCache', 'Binaries', 'dist', 'build', 'out', '__pycache__', 'venv', 'target', 'obj']);
const listCache = new Map(); // dir -> { at, files }
async function walk(root) {
  const hit = listCache.get(root); if (hit && Date.now() - hit.at < 30000) return hit.files;
  const files = []; const t0 = Date.now(); let q = [['', 0]];
  while (q.length && files.length < 20000 && Date.now() - t0 < 500) {
    const [rel, d] = q.shift();
    let ents; try { ents = await fs.promises.readdir(path.join(root, rel), { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (e.name.startsWith('.') || SKIP.has(e.name)) continue;
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) { if (d < 6) q.push([r, d + 1]); } else files.push(r);
    }
  }
  listCache.set(root, { at: Date.now(), files });
  return files;
}
async function filesList(o = {}) {
  const root = baseDir(o); if (!root) return { root: null, files: [] };
  const q = String(o.q || '').toLowerCase();
  const all = await walk(root);
  const score = (f) => { const b = f.slice(f.lastIndexOf('/') + 1).toLowerCase(); return (b.startsWith(q) ? 0 : b.includes(q) ? 1 : 2) * 1000 + f.length; };
  const hits = (q ? all.filter((f) => f.toLowerCase().includes(q)) : all.slice(0, 200)).sort((a, b) => score(a) - score(b)).slice(0, 20);
  return { root, files: hits };
}
let promptCache = { at: 0, key: '', list: [] };
function promptsList(o = {}) {
  const s = o.sid && store.session(o.sid);
  const a = store.account((s && s.accountId) || store.state.settings.masterAccountId) || store.state.accounts[0];
  const cfg = (a && a.configDir) || path.join(os.homedir(), '.claude');
  const cwd = baseDir(o);
  const key = cfg + '|' + (cwd || '');
  if (promptCache.key === key && Date.now() - promptCache.at < 60000) return promptCache.list;
  const out = []; const seen = new Set();
  const desc = (file) => { try { const t = fs.readFileSync(file, 'utf8').slice(0, 2000); const m = /^description:\s*(.+)$/m.exec(t); return m ? m[1].trim().replace(/^["']|["']$/g, '').slice(0, 160) : (t.replace(/^---[\s\S]*?---/, '').trim().split('\n')[0] || '').replace(/^#+\s*/, '').slice(0, 160); } catch { return ''; } };
  const add = (name, file, kind) => { if (seen.has(name)) return; seen.add(name); out.push({ name, desc: desc(file), kind }); };
  for (const base of [cwd && path.join(cwd, '.claude'), cfg].filter(Boolean)) {
    try { for (const d of fs.readdirSync(path.join(base, 'skills'), { withFileTypes: true })) if (d.isDirectory() && fs.existsSync(path.join(base, 'skills', d.name, 'SKILL.md'))) add(d.name, path.join(base, 'skills', d.name, 'SKILL.md'), 'skill'); } catch {}
    try { for (const f of fs.readdirSync(path.join(base, 'commands'))) if (/\.md$/i.test(f)) add(f.replace(/\.md$/i, ''), path.join(base, 'commands', f), 'command'); } catch {}
  }
  out.sort((x, y) => x.name.localeCompare(y.name));
  promptCache = { at: Date.now(), key, list: out };
  return out;
}

// ---------- digest: what each chat did since a moment (its last words, steps, files, how it ended) ----------
function digest(o = {}) {
  const since = +o.since || 0; const ids = Array.isArray(o.ids) ? new Set(o.ids) : null; const out = [];
  for (const s of store.state.sessions) {
    if (s.kind === 'subagent') continue;
    if (ids ? !ids.has(s.id) : (s.updatedAt || 0) < since) continue;
    let evs; try { evs = store.readEvents(s.id, 800); } catch { continue; }
    let last = '', steps = 0, turns = 0, err = '', ok = null, when = 0, ask = ''; const files = new Set();
    for (const e of evs) {
      if (e.parent || (since && (e.t || 0) < since)) continue;
      if (e.k === 'text') { last = String(e.text || ''); when = e.t || when; }
      else if (e.k === 'tool') { steps++; const f = e.input && (e.input.file_path || e.input.notebook_path); if (f && /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(e.name)) files.add(f); }
      else if (e.k === 'result') { turns++; ok = e.ok !== false; when = e.t || when; if (ok) err = ''; }
      else if (e.k === 'error') { err = String(e.text || '').slice(0, 200); ok = false; when = e.t || when; }
      else if (e.k === 'user' || e.k === 'auto') { last = ''; }
    }
    if (!turns && !steps && !last && !err) continue;
    out.push({ sid: s.id, when: when || s.updatedAt || 0, turns, steps, files: files.size, ok, err, last: last.replace(/```[\s\S]*?```/g, ' ').replace(/[#*_`>]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 260) });
  }
  return out.sort((a, b) => b.when - a.when).slice(0, 60);
}

// ---------- tray icon, taskbar badge, global shortcut ----------
function showWindow() { const w = win(); if (!w) return; if (w.isMinimized()) w.restore(); w.show(); w.focus(); }
function trayTip() {
  const bits = [];
  if (ATT.need) bits.push(`${ATT.need} need${ATT.need === 1 ? 's' : ''} you`);
  if (ATT.failed) bits.push(`${ATT.failed} failed`);
  if (ATT.working) bits.push(`${ATT.working} working`);
  if (ATT.done) bits.push(`${ATT.done} finished`);
  return 'Claude Hub' + (bits.length ? ': ' + bits.join(' · ') : '');
}
function syncTray() {
  const want = !SELFTEST && store.state.settings.tray !== false;
  if (!want) { if (tray) { tray.destroy(); tray = null; } return; }
  if (!tray) {
    try {
      const img = nativeImage.createFromPath(path.join(__dirname, '..', '..', 'assets', 'icon.png')).resize({ width: 16, height: 16 });
      tray = new Tray(img);
      tray.on('click', showWindow);
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Open Claude Hub', click: showWindow },
        { label: 'New chat', click: () => { showWindow(); ctx.send('hub:ui', { act: 'new' }); } },
        { type: 'separator' },
        { label: 'Quit Claude Hub', click: () => { quitting = true; app.quit(); } },
      ]));
    } catch { tray = null; return; }
  }
  tray.setToolTip(trayTip());
}
function syncHotkey() {
  const want = SELFTEST ? '' : String(store.state.settings.hotkey || '');
  if (want === hotkey) return;
  if (hotkey) { try { globalShortcut.unregister(hotkey); } catch {} }
  hotkey = '';
  if (want) { try { if (globalShortcut.register(want, showWindow)) hotkey = want; } catch {} }
}
function attention(a) {
  ATT = Object.assign({ need: 0, done: 0, failed: 0, working: 0 }, a || {});
  const w = win();
  if (w && process.platform === 'win32') {
    try {
      if (a && a.badge) w.setOverlayIcon(nativeImage.createFromDataURL(a.badge), trayTip());
      else w.setOverlayIcon(null, '');
    } catch {}
  }
  if (tray) tray.setToolTip(trayTip());
  return true;
}
function onSettings(patch) { if (!patch) return; if ('tray' in patch) syncTray(); if ('hotkey' in patch) syncHotkey(); }

function register(H, c) {
  ctx = c;
  H('search:messages', (q) => searchMessages(q));
  H('chat:export', (sid, o) => chatExport(sid, o));
  H('chat:exportText', (sid, o) => { const r = toMarkdown(sid, !!(o && o.steps)); return r || { error: 'no such chat' }; });
  H('digest', (o) => digest(o));
  H('files:revert', (sid, toolId, idx) => filesRevert(sid, toolId, idx));
  H('files:reveal', (p) => { if (p && fs.existsSync(p)) shell.showItemInFolder(path.normalize(p)); });
  H('files:list', (o) => filesList(o));
  H('prompts:list', (o) => promptsList(o));
  H('ui:attention', (a) => attention(a));
  H('app:info', () => ({ version: app.getVersion(), dataDir: store.DIR, temp: require('./tempstore').info(), hotkey }));
  app.on('before-quit', () => { quitting = true; });
  app.on('will-quit', () => { try { globalShortcut.unregisterAll(); } catch {} });
}
// Called once the window exists.
function start() {
  const w = win(); if (!w) return;
  // "Keep running when the window is closed": the window hides, chats go on, the tray icon brings it back.
  w.on('close', (e) => { if (!quitting && !SELFTEST && store.state.settings.closeToTray && store.state.settings.tray !== false) { e.preventDefault(); w.hide(); } });
  syncTray(); syncHotkey();
}

module.exports = { register, start, onSettings, searchMessages, toMarkdown, filesRevert, filesList, promptsList, digest };
