'use strict';
const { app, BrowserWindow, ipcMain, dialog, Notification, shell, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const store = require('./engine/store');
const runner = require('./engine/runner');
const swarm = require('./engine/swarm');
const voice = require('./engine/voice');
const companion = require('./engine/companion');
const sync = require('./engine/sync');
const claude = require('./engine/claude');
const review = require('./engine/review');
const slots = require('./engine/slots');
const tasks = require('./engine/tasks');
const manager = require('./engine/manager');
const localBrain = require('./engine/local');
const scheduler = require('./engine/scheduler');
const remote = require('./engine/remote');
const ui2 = require('./engine/ui2');
const ui2Settings = (patch) => ui2.onSettings(patch);
const { protocol, nativeImage } = require('electron');
const { Readable } = require('stream');

// hubmedia://f/<path> streams a media file (with Range, so videos seek); hubmedia://t/<path> is a cached thumbnail.
// Only image/video files are ever served.
protocol.registerSchemesAsPrivileged([{ scheme: 'hubmedia', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, bypassCSP: true } }]);
// Documents Claude hands over in a chat (links and cards open these; anything else, such as programs and scripts, never opens from a chat).
const DOC_EXT = new Set(['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.md', '.markdown', '.txt', '.rtf', '.csv', '.tsv', '.html', '.htm', '.odt', '.ods', '.odp', '.epub', '.json', '.xml', '.yaml', '.yml', '.log', '.zip', '.svg']);
const TEXT_EXT = new Set(['.md', '.markdown', '.txt', '.csv', '.tsv', '.json', '.xml', '.yaml', '.yml', '.log', '.html', '.htm']);
const isDocPath = (p) => DOC_EXT.has(path.extname(String(p || '')).toLowerCase());
const MIME = { '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const THUMBS = path.join(store.DIR, 'thumbs');
// Thumbnails are made two at a time (a page of 4K videos on a slow disk must not swamp it while one plays).
// Videos: one frame via ffmpeg (reads only the start of the file); else the Windows shell thumbnailer.
const FFMPEG = (() => { try { return require('child_process').execFileSync('where', ['ffmpeg'], { windowsHide: true, encoding: 'utf8' }).split(/\r?\n/)[0].trim() || null; } catch { return null; } })();
const TH = { busy: 0, q: [], jobs: new Map(), failed: new Set() };
function makeThumb(p, tf) {
  if (TH.failed.has(tf)) return Promise.resolve(false);
  if (TH.jobs.has(tf)) return TH.jobs.get(tf);
  const job = (TH.busy < 2 ? (TH.busy++, Promise.resolve()) : new Promise((res) => TH.q.push(res))).then(async () => {
    try {
      if (FFMPEG) { // images too: the shell thumbnailer runs on the window's own thread and froze it on slow disks
        const ok = await new Promise((r) => {
          const c = require('child_process').execFile(FFMPEG, ['-v', 'error', '-y', ...(/\.(mp4|m4v|mov|webm|mkv)$/i.test(p) ? ['-ss', '0.5'] : []), '-i', p, '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', tf], { windowsHide: true, timeout: 20000 }, (e) => r(!e && fs.existsSync(tf)));
          try { require('os').setPriority(c.pid, require('os').constants.priority.PRIORITY_BELOW_NORMAL); } catch {}
        });
        if (ok) return true;
      }
      if (FFMPEG) throw new Error('ffmpeg could not read it');
      const img = await nativeImage.createThumbnailFromPath(p, { width: 640, height: 640 });
      if (img.isEmpty()) throw new Error('empty');
      fs.writeFileSync(tf, img.toJPEG(82)); return true;
    } catch { TH.failed.add(tf); return false; }
    finally { TH.jobs.delete(tf); const n = TH.q.shift(); if (n) n(); else TH.busy--; } // hand the slot straight to the next job
  });
  TH.jobs.set(tf, job);
  return job;
}
async function serveMedia(req) {
  const u = new URL(req.url);
  const p = decodeURIComponent(u.pathname.replace(/^\//, ''));
  if (u.hostname === 'd') { // a document handed over in a chat, downloaded by another computer (PDFs and plain text open in the page, the rest is saved)
    if (!isDocPath(p) || !path.isAbsolute(p)) return new Response('not a document', { status: 403 });
    let ds; try { ds = await fs.promises.stat(p); if (!ds.isFile()) throw new Error('x'); } catch { return new Response('missing', { status: 404 }); }
    const e = path.extname(p).toLowerCase(); const inline = e === '.pdf' || ['.txt', '.md', '.markdown', '.csv', '.tsv', '.log'].includes(e);
    const type = e === '.pdf' ? 'application/pdf' : inline ? 'text/plain; charset=utf-8' : 'application/octet-stream';
    return new Response(Readable.toWeb(fs.createReadStream(p)), { headers: { 'Content-Type': type, 'Content-Length': String(ds.size), 'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(path.basename(p))}`, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': 'sandbox' } });
  }
  if (!review.isMedia(p)) return new Response('not media', { status: 403 });
  let st; try { st = await fs.promises.stat(p); } catch { return new Response('missing', { status: 404 }); }
  if (u.hostname === 't') {
    fs.mkdirSync(THUMBS, { recursive: true });
    const tf = path.join(THUMBS, require('crypto').createHash('md5').update(`${p}|${Math.floor(st.mtimeMs)}`).digest('hex').slice(0, 20) + '.jpg');
    if (!fs.existsSync(tf) && !(await makeThumb(p, tf))) return new Response('no thumbnail', { status: 404 });
    return new Response(Readable.toWeb(fs.createReadStream(tf)), { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=86400' } });
  }
  const type = MIME[path.extname(p).toLowerCase()] || 'application/octet-stream';
  const range = req.headers.get('range');
  const m = range && /bytes=(\d*)-(\d*)/.exec(range);
  if (m && st.size) {
    const start = m[1] ? Math.min(+m[1], st.size - 1) : Math.max(0, st.size - (+m[2] || 0));
    const end = m[1] && m[2] ? Math.min(+m[2], st.size - 1) : st.size - 1;
    return new Response(Readable.toWeb(fs.createReadStream(p, { start, end })), { status: 206, headers: { 'Content-Type': type, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': String(end - start + 1) } });
  }
  return new Response(Readable.toWeb(fs.createReadStream(p)), { headers: { 'Content-Type': type, 'Content-Length': String(st.size), 'Accept-Ranges': 'bytes' } });
}

if (process.env.CLAUDEHUB_SELFTEST) app.setPath('userData', path.join(process.env.CLAUDEHUB_SELFTEST + '-ud'));
// The Hub runs already: out at once. quit() let the whole start run first (2026-12-29: a late start at sign-in took over the
// running chats, wrote its own port into bridge.json and was gone; after that nothing reached the Hub).
else if (!app.requestSingleInstanceLock()) { app.exit(0); process.exit(0); }
let win = null;

function snapshot() {
  const st = store.state;
  return {
    accounts: st.accounts.filter((a) => !a.removed).map((a) => ({ id: a.id, label: a.label, email: a.email, plan: a.plan, color: a.color, enabled: a.enabled, signedIn: a.signedIn, cooldownUntil: a.cooldownUntil, usage: a.usage, running: runner.running[a.id] || 0, loggingIn: !!a.loggingIn, tokensToday: a.tokensToday || 0, configDir: a.configDir })),
    projects: st.projects,
    sections: st.sections || [], sched: scheduler.brief(),
    sessions: st.sessions.map((s) => ({ needsGo: !!(s.paused || s.userStopped || s.asking || s.autoAsks || s.interrupted || s.recovering || (s.openAsks || []).length), sectionId: s.sectionId || null, manages: s.manages || null, archived: !!s.archived, schedId: s.schedId || null, mirror: s.mirror ? { live: !!s.mirror.live, found: !!s.mirror.file, owner: s.mirror.owner } : null, noInput: s.status === 'running' && !runner.takesInput(s.id), id: s.id, cliSessionId: s.cliSessionId || null, projectId: s.projectId, title: s.title, status: s.status, accountId: s.accountId, accountMode: s.accountMode, modelMode: s.modelMode, model: s.model, permission: s.permission, effort: s.effort, ultracode: !!s.ultracode, parentId: s.parentId, role: s.role || null, kind: s.kind, toolUseId: s.toolUseId || null, agentType: s.agentType || '', turns: s.turns, tokens: s.tokens, ctx: s.ctx || 0, cost: s.cost, updatedAt: s.updatedAt, createdAt: s.createdAt, summary: s.summary, started: s.started, pinned: !!s.pinned, ord: s.ord == null ? null : s.ord, priority: !!s.priority, asking: s.asking || null, paused: !!s.paused, userStopped: !!s.userStopped, turnBy: s.turnBy || null, queued: (s.queue || []).filter((q) => !require('./engine/autonote').fromOf(q)).length, queue: (s.queue || []).map((q, k) => ({ id: q.id || 'q' + k, text: q.prompt, from: require('./engine/autonote').fromOf(q), at: q.at || 0, sent: !!q.sent, cut: !!q.cut })), live: runner.isLive(s.id) })),
    settings: st.settings,
    modelsRev: require('./engine/models').rev,
    voice: voice.active,
    running: (() => { try { return tasks.count(runner); } catch { return 0; } })(),
  };
}
const send = (ch, ...a) => { if (win && !win.isDestroyed()) win.webContents.send(ch, ...a); remote.broadcast(ch, a); }; // also to remote pages
let pushTimer = null;
const pushState = () => { if (pushTimer) return; pushTimer = setTimeout(() => { pushTimer = null; send('hub:state', snapshot()); }, 120); };

runner.on('state', pushState);
runner.on('ev', (sid, ev) => {
  send('hub:ev', sid, ev);
  if (ev.k === 'notice' && /hit a limit|Moved to .*failover/.test(ev.text)) {
    const s = store.session(sid);
    send('hub:notify', { title: /hit a limit/.test(ev.text) ? 'Account hit its limit' : 'Session moved to another account', body: (s ? s.title + ' Â· ' : '') + ev.text.slice(0, 140), kind: 'warn', sid });
  }
});
runner.on('hub-notify', (n) => send('hub:notify', n));
runner.on('turn-done', (sid, r) => {
  const s = store.session(sid);
  if (!s || s.kind === 'worker') return;
  const a = store.account(s.accountId);
  const body = (r.text || '').replace(/```[\s\S]*?```/g, ' ').replace(/[#*_`>|]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 140);
  send('hub:notify', { title: `${r.ok ? 'Finished' : 'Needs attention'}: ${s.title}`, body: (a ? a.label + ' Â· ' : '') + (body || (r.ok ? 'Done' : 'The turn ended with an error')), kind: r.ok ? 'success' : 'error', sid });
  // Windows alerts are opt-in (bell panel toggle) and only while the hub is in the background.
  if (store.state.settings.osNotify && (!win || !win.isFocused()) && Notification.isSupported()) {
    const n = new Notification({ title: r.ok ? 'Session finished' : 'Session needs attention', body: `${s.title}\n${body}`, silent: true });
    n.on('click', () => send('hub:open', sid)); // never raise/focus the window on our own
    n.show();
  }
});
voice.on('partial', (t) => send('hub:voice', { partial: t }));
voice.on('final', (t) => send('hub:voice', { final: t }));
voice.on('error', (t) => send('hub:voice', { error: t }));
voice.on('status', (s) => send('hub:voice', { status: s }));
ipcMain.on('voice:chunk', (_e, ab) => voice.push(Buffer.from(ab)));
require('./companion-window').register({ win: () => win, send: (...a) => send(...a), bootLog: (t) => bootLog(t) });
const HANDLERS = {};

const H = (name, fn) => (HANDLERS[name] = fn, ipcMain.handle(name, async (_e, ...a) => { try { return await fn(...a); } catch (e) { return { error: String(e.message || e) }; } }));

H('state', () => snapshot());
// Minimise, window or full screen, and the app menu: from the page's own buttons (winctl.js).
const winctl = require('./engine/winctl');
H('win:do', (what) => {
  if (what === 'menu' && win && !win.isDestroyed()) {
    const zoom = (d) => { const z = applyZoom(d === 0 ? 1 : (store.state.settings.zoom || 1) + d); store.state.settings.zoom = z; store.save(); pushState(); };
    Menu.buildFromTemplate(winctl.menu(win, { zoom, reload: () => win.webContents.reload(), quit: () => app.quit() })).popup({ window: win });
  }
  return winctl.act(win, what);
});
H('events', (sid) => store.readEvents(sid));
H('route:preview', (prompt, sid, accountMode, modelMode) => runner.previewRoute(prompt, sid, accountMode, modelMode));

H('account:update', (id, patch) => {
  const a = store.account(id); if (!a) return;
  for (const k of ['label', 'enabled']) if (k in patch) a[k] = patch[k];
  store.save(); pushState();
});
H('account:add', async () => {
  // Removed while its chats were still running: adding brings that one back.
  let a = store.state.accounts.find((x) => x.removed);
  if (a) { delete a.removed; a.enabled = true; }
  else {
    // The first folder no account uses, so a removed account can be added again and two never share one login.
    const home = require('os').homedir();
    const dirOf = (n) => (n === 1 ? path.join(home, '.claude') : path.join(home, '.claude-hub', `acct${n}`));
    const used = new Set(store.state.accounts.map((x) => x.configDir.toLowerCase()));
    let n = 1; while (used.has(dirOf(n).toLowerCase())) n++;
    fs.mkdirSync(dirOf(n), { recursive: true });
    a = { id: store.uid(), label: `Account ${n}`, configDir: dirOf(n), color: store.COLORS[(n - 1) % store.COLORS.length], email: '', plan: '', enabled: true, cooldownUntil: 0, usage: null, signedIn: false };
    store.state.accounts.push(a);
  }
  store.save(); pushState();
  await runner.refreshAccount(a, true); // a login still saved in the folder shows at once
});
H('account:remove', (id) => {
  const a = store.account(id); if (!a) return;
  // It leaves the list at once; chats running on it finish their reply first.
  if ((runner.running[id] || 0) > 0 || store.state.sessions.some((s) => s.accountId === id && s.status === 'running')) { a.removed = true; a.enabled = false; store.save(); }
  else runner.dropAccount(a);
  pushState();
});
const loginProcs = new Map(); // accountId -> child, so a sign-in can always be cancelled and retried
function killTree(p) { try { require('child_process').spawn('taskkill', ['/pid', String(p.pid), '/t', '/f'], { windowsHide: true }); } catch { try { p.kill(); } catch {} } }
H('account:login', async (id) => {
  const a = store.account(id); if (!a) return;
  if (loginProcs.has(id)) killTree(loginProcs.get(id)); // a fresh click always restarts cleanly
  a.loggingIn = true; pushState();
  let r;
  try {
    r = await claude.run(a, ['auth', 'login', '--claudeai', ...(a.email && !store.state.accounts.some((x) => x !== a && x.email === a.email) ? ['--email', a.email] : [])], { timeout: 300000, onSpawn: (p) => loginProcs.set(id, p) });
  } finally {
    loginProcs.delete(id);
    a.loggingIn = false; // always clears, even if the browser was closed or the process was killed
  }
  await runner.refreshAccount(a, true);
  return a.signedIn ? { ok: true } : { error: 'Sign-in did not finish. Click Sign in to try again.' };
});
H('account:cancelLogin', (id) => {
  const p = loginProcs.get(id); if (p) killTree(p);
  const a = store.account(id); if (a) { a.loggingIn = false; pushState(); }
});
H('account:logout', async (id) => { const a = store.account(id); if (!a) return; await claude.run(a, ['auth', 'logout'], { timeout: 20000 }); await runner.refreshAccount(a, true); });
H('usage:refresh', async () => { await runner.refreshAll(); return snapshot(); });

H('fs:dirs', (p) => require('./engine/dirs').list(p)); // choosing a folder of this computer from another one
H('project:add', async (p) => {
  if (p) { // typed or chosen elsewhere: a spelling mistake must not become a folder in the list
    p = path.resolve(String(p).trim().replace(/^"|"$/g, ''));
    if (!(await fs.promises.stat(p).then((x) => x.isDirectory(), () => false))) return { error: 'There is no folder ' + p };
  }
  let picked = p ? [p] : [];
  if (!p) {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'multiSelections'], title: 'Add project folders' });
    if (r.canceled) return [];
    picked = r.filePaths;
    for (const d of r.filePaths) if (!store.state.projects.some((x) => x.path.toLowerCase() === d.toLowerCase())) store.state.projects.push({ id: store.uid(), name: path.basename(d), path: d });
  } else if (!store.state.projects.some((x) => x.path.toLowerCase() === p.toLowerCase())) store.state.projects.push({ id: store.uid(), name: path.basename(p), path: p });
  const back = new Set(store.state.projects.map((x) => path.resolve(x.path).replace(/[\\/]+$/, '').toLowerCase()));
  store.state.removedFolders = (store.state.removedFolders || []).filter((d) => !back.has(d));
  fileChats(); store.save(); pushState();
  return picked.map((d) => (store.state.projects.find((x) => x.path.toLowerCase() === d.toLowerCase()) || {}).id).filter(Boolean); // also folders that were already here
});
H('project:remove', (id) => {
  const p = store.project(id); if (!p) return null;
  const secs = (store.state.sections || []).filter((x) => x.folderId === id).map((x) => x.id), at = store.state.projects.indexOf(p);
  for (const s of store.state.sessions) if (s.projectId === id && !s.cwd) s.cwd = p.path; // its chats keep working where they were
  if (p) { store.state.removedFolders = Array.from(new Set([...(store.state.removedFolders || []), path.resolve(p.path).replace(/[\\/]+$/, '').toLowerCase()])); }
  store.state.projects = store.state.projects.filter((x) => x.id !== id);
  for (const x of store.state.sections || []) { if (x.folderId === id) x.folderId = null; if (x.projects) x.projects = x.projects.filter((y) => y !== id); }
  store.save(); pushState(); return { p, at, secs };
});
H('project:restore', (r) => { // Undo
  if (!r || !r.p || !r.p.path || store.project(r.p.id)) return;
  store.state.projects.splice(r.at >= 0 ? r.at : store.state.projects.length, 0, r.p);
  for (const x of store.state.sections || []) if ((r.secs || []).includes(x.id)) x.folderId = r.p.id;
  const d = path.resolve(r.p.path).replace(/[\\/]+$/, '').toLowerCase(); store.state.removedFolders = (store.state.removedFolders || []).filter((y) => y !== d);
  store.save(); pushState();
});
// Chats opened from elsewhere (live views, adopted Claude chats) go under the folder they work in. A chat with no
// folder on record gets it from its Claude transcript (the "cwd" Claude wrote there), found in any account's projects.
function transcriptOf(s) {
  if (s.mirror && s.mirror.file && fs.existsSync(s.mirror.file)) return s.mirror.file;
  if (!s.cliSessionId) return null;
  const roots = [...new Set([path.join(require('os').homedir(), '.claude'), ...store.state.accounts.map((a) => a.configDir)].filter(Boolean))];
  for (const r of roots) {
    let dirs = []; try { dirs = fs.readdirSync(path.join(r, 'projects')); } catch { continue; }
    for (const d of dirs) { const f = path.join(r, 'projects', d, s.cliSessionId + '.jsonl'); if (fs.existsSync(f)) return f; }
  }
  return null;
}
function cwdOf(file) {
  try {
    const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(256 << 10); const n = fs.readSync(fd, b, 0, b.length, 0); fs.closeSync(fd);
    const m = b.slice(0, n).toString('utf8').match(/"cwd":"((?:[^"\\]|\\.)*)"/); return m ? JSON.parse('"' + m[1] + '"') : null;
  } catch { return null; }
}
function fileChats() {
  let n = 0;
  const todo = store.state.sessions.filter((s) => !s.parentId && !(s.projectId && store.project(s.projectId)));
  for (const s of todo) if (!s.cwd && s.started) { const f = transcriptOf(s); const c = f && cwdOf(f); if (c && fs.existsSync(c)) { s.cwd = c; n++; } }
  // Shortest paths first, so a chat in a subfolder joins its parent's folder instead of making its own.
  for (const s of todo.filter((x) => x.cwd).sort((a, b) => a.cwd.length - b.cwd.length)) { const id = store.folderFor(s.cwd); if (id) { s.projectId = id; n++; } }
  if (n) store.save();
}
fileChats();
H('project:open', (id) => { const p = store.project(id); if (p) shell.openPath(p.path); });

H('session:new', (o) => { const s = runner.createSession(o); return s.id; });
// mode 'now' (Enter): a running Claude turn takes it after its current step (live.js); other AIs and slash commands
// interrupt the reply. 'queue' (Ctrl+Enter): it waits until the reply is finished. No mode: after the current step.
H('session:send', (sid, prompt, patch, mode) => {
  const s = store.session(sid); if (!s) return;
  if (patch) for (const k of ['accountMode', 'modelMode', 'permission', 'effort']) if (patch[k]) s[k] = patch[k];
  if (patch && 'ultracode' in patch) s.ultracode = !!patch.ultracode;
  if (/^\/delegate\s+/i.test(prompt)) { const c = runner.delegate(sid, prompt.replace(/^\/delegate\s+/i, ''), {}); return { delegated: c.id }; }
  const qn = (s.queue || []).length, mirror = !!s.mirror, busy = runner.procs.has(sid);
  runner.send(sid, prompt, mode === 'now' ? { now: true } : mode === 'queue' ? { after: true } : {}).catch(() => {}); // runs synchronously up to queuing, so the queue below is current
  if ((s.queue || []).length > qn && busy && mode !== 'queue' && runner.isLive(sid) && !/^\s*\//.test(prompt)) return { queued: true, live: true };
  if ((s.queue || []).length > qn) return { queued: true, steered: mode === 'now' && busy && !mirror && runner.takesInput(sid), elsewhere: mirror };
  return { ok: true };
});
H('session:stop', (sid, o) => runner.stop(sid, Object.assign({ by: 'you' }, o || {})));
H('session:resume', (sid) => runner.resume(sid));
H('tasks:list', () => tasks.list(runner));
H('tasks:act', (op, id) => tasks.act(op, id, runner));
H('session:sub', (sid, toolUseId) => runner.subChat(sid, toolUseId));
H('session:queue', (sid, op, qid) => runner.queueOp(sid, op, qid));
ipcMain.on('ui:save', (_e, data) => require('./engine/uistate').save(store.DIR, data));
H('ui:load', () => require('./engine/uistate').load(store.DIR));
H('session:rewind', (sid, opts) => runner.rewind(sid, opts || {}));
H('session:fork', (sid, o) => runner.fork(sid, o || {}).then((c) => c.id));
H('session:forkAt', (sid, o) => runner.forkAt(sid, o || {}));
H('session:move', (sid, accountId) => runner.moveTo(sid, accountId, 'manual').then(() => true));
H('session:rename', (sid, title) => { const s = store.session(sid); if (s) { s.title = title; s.titleManual = true; store.save(); pushState(); } });
// Right-click menu on a session row: the occasional manual actions live here, out of the way.
H('session:menu', (sid) => {
  const s = store.session(sid); if (!s) return;
  const live = s.kind !== 'subagent';
  const accts = store.state.accounts.filter((a) => a.signedIn);
  const fork = (accountId) => runner.fork(sid, { accountId }).then((c) => send('hub:open', c.id)).catch((e) => send('hub:notify', { title: 'Fork failed', body: e.message, kind: 'error' }));
  const tpl = [
    { label: s.pinned ? 'Unpin' : 'Pin to top', click: () => { s.pinned = !s.pinned; store.save(); pushState(); } },
    { label: s.priority ? 'Remove Unreal priority' : 'Priority for Unreal (goes first while its project has had little Unreal)', click: () => { s.priority = !s.priority; store.save(); slots.writePrio(); pushState(); } },
    { label: 'Rename', click: () => send('hub:rename', sid) },
    ...((s.kind || 'chat') === 'chat' && !s.role && !s.parentId && SECS().length ? [{ label: 'May manage chats in', submenu: [{ id: '', name: 'No section' }, ...SECS()].map((x) => ({ label: x.name, type: 'radio', checked: (s.manages || '') === x.id, click: () => { if (x.id) s.manages = x.id; else delete s.manages; store.save(); pushState(); } })) }] : []),
    { type: 'separator' },
    { label: 'Fork', enabled: live && !!s.started, submenu: [{ label: 'Same account', click: () => fork('same') }, { label: 'Account with most quota', click: () => fork('auto') }, { type: 'separator' }, ...accts.map((a) => ({ label: a.label, click: () => fork(a.id) }))] },
    { label: 'Move to account', enabled: live && !!s.started && s.status !== 'running', submenu: accts.map((a) => ({ label: a.label, type: 'radio', checked: a.id === s.accountId, click: () => runner.moveTo(sid, a.id, 'manual') })) },
    { type: 'separator' },
    { label: 'Delete', click: () => send('hub:delete-req', sid) }, // silent: the window shows an Undo bar instead of a system dialog
  ];
  Menu.buildFromTemplate(tpl).popup({ window: win });
});
H('session:delete', (sid) => runner.deleteSession(sid));
// Drag a chat onto another folder. A started chat keeps running in the folder it started in (Claude Code finds
// its conversation by folder), so its working folder is pinned before the label changes.
H('session:folder', (sid, pid) => {
  const s = store.session(sid); if (!s) return false;
  const all = [s]; for (let i = 0; i < all.length; i++) for (const k of store.state.sessions) if (k.parentId === all[i].id && !all.includes(k)) all.push(k);
  for (const x of all) {
    if (x.started && !x.cwd) { const old = store.project(x.projectId); x.cwd = (old && old.path) || store.SCRATCH; }
    x.projectId = pid || null;
    if (x.started) { // it keeps its working folder, and gets access to the new one
      const np = store.project(pid), dirs = (x.addDirs || []).filter((d) => d !== x.folderDir);
      delete x.folderDir;
      if (np && np.path.toLowerCase() !== String(x.cwd || '').toLowerCase() && !dirs.includes(np.path)) { x.folderDir = np.path; dirs.push(np.path); }
      x.addDirs = dirs;
    }
  }
  store.save(); pushState(); return true;
});
// Your own sections in the chat list. A chat in a section shows there instead of under its folder; removing a section
// only puts its chats back where they were.
const SECS = () => (store.state.sections = store.state.sections || []);
const secName = (n) => String(n || '').replace(/\s+/g, ' ').trim().slice(0, 60);
H('section:add', (name, sids) => {
  const n = secName(name); if (!n) return null;
  const x = { id: store.uid(), name: n, folderId: null }; SECS().push(x);
  for (const id of Array.isArray(sids) ? sids : []) { const s = store.session(id); if (s) { s.sectionId = x.id; s.archived = false; } }
  store.save(); pushState(); return x.id;
});
H('section:rename', (id, name) => { const x = SECS().find((y) => y.id === id), n = secName(name); if (!x || !n) return false; x.name = n; store.save(); pushState(); return true; });
// A section's folder: new chats started in the section work there, and new chats of that folder file themselves here.
H('section:folder', (id, pid) => {
  const x = SECS().find((y) => y.id === id); if (!x || (pid && !store.project(pid))) return false;
  const old = x.folderId; x.folderId = pid || null;
  x.projects = (x.projects || []).filter((p) => p !== old && p !== pid);
  if (pid) { for (const y of SECS()) if (y !== x && y.folderId !== pid) y.projects = (y.projects || []).filter((p) => p !== pid); x.projects.push(pid); }
  store.save(); pushState(); return true;
});
H('section:remove', (id) => { store.state.sections = SECS().filter((y) => y.id !== id); for (const s of store.state.sessions) { if (s.sectionId === id) delete s.sectionId; if (s.manages === id) delete s.manages; } store.save(); pushState(); return true; });
H('section:order', (ids) => { const pos = new Map((ids || []).map((id, i) => [id, i])); SECS().sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : 1e6) - (pos.has(b.id) ? pos.get(b.id) : 1e6)); store.save(); pushState(); return true; });
H('section:move', (sids, id) => {
  if (id && !SECS().some((y) => y.id === id)) return false;
  for (const sid of Array.isArray(sids) ? sids : []) { const s = store.session(sid); if (!s) continue; if (id) s.sectionId = id; else delete s.sectionId; s.archived = false; } // a pinned chat keeps its pin: it shows in both places
  store.save(); pushState(); return true;
});
H('sessions:archive', (sids, on) => { for (const sid of Array.isArray(sids) ? sids : []) { const s = store.session(sid); if (s) s.archived = !!on; } store.save(); pushState(); return true; });
H('session:set', (sid, patch) => { const s = store.session(sid); if (s) { Object.assign(s, patch); store.save(); if ('priority' in patch) slots.writePrio(); pushState(); } });
H('swarm:start', (o) => swarm.start(o).then((s) => s.id));

H('voice:start', () => voice.start());
H('companion:info', () => companion.info());
H('companion:set', (patch) => companion.set(patch || {}));
H('companion:test', () => companion.test());
H('companion:forget', () => companion.forget());
H('voice:stop', () => voice.stop());
H('voice:cancel', () => voice.cancel());
H('voice:finish', () => voice.finishNow());
H('voice:warm', () => voice.ensureWorker());
// Pasted / dropped images from the prompt box: saved as files Claude can open (the pastes folder is added to every turn).
H('paste:save', (bytes, ext) => {
  const dir = path.join(store.DIR, 'pastes'); fs.mkdirSync(dir, { recursive: true });
  const e = /^(png|jpg|gif|webp|bmp)$/.test(String(ext)) ? ext : 'png';
  const d = new Date(), pad = (n) => String(n).padStart(2, '0');
  const f = path.join(dir, `screenshot-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${Math.random().toString(36).slice(2, 6)}.${e}`);
  fs.writeFileSync(f, Buffer.from(bytes));
  try { for (const n of fs.readdirSync(dir)) { const q = path.join(dir, n); if (Date.now() - fs.statSync(q).mtimeMs > 30 * 864e5) fs.unlinkSync(q); } } catch {}
  return f;
});
// ---- Computers: use this hub from another of your computers (over Tailscale), and open other computers' hubs here ----
H('remote:info', () => remote.info());
H('remote:set', (on) => remote.setEnabled(on));
H('remote:newkey', () => remote.newKey());
H('farm:info', (id) => { if (!id) return require('./engine/farm').info(); const x = machines().find((m) => m.id === id); return x ? fetch(x.url + 'farm/info', { headers: { 'x-hub-key': x.key }, signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.json() : null)).catch(() => null) : null; });
H('farm:lend', (on) => { store.state.settings.farmLend = !!on; store.save(); return !!on; });
// Copied here, not in the page: the key need not pass through it, and it is known whether it arrived.
H('remote:copy', () => {
  const { clipboard } = require('electron'), { link } = remote.info();
  if (!link) return { error: 'There is no link yet: turn on "Let my other computers use this hub" and check that Tailscale is connected.' };
  clipboard.writeText(link);
  return clipboard.readText() === link ? { ok: true } : { error: 'Another program is holding the clipboard. Try again.' };
});
function farmWorker() {
  const farm = require('./engine/farm'), { powerSaveBlocker } = require('electron'); let id = null;
  farm.onBusy((on) => { if (on && id === null) id = powerSaveBlocker.start('prevent-app-suspension'); else if (!on && id !== null) { powerSaveBlocker.stop(id); id = null; } });
  farm.start(); return farm;
}
const machines = () => (store.state.settings.machines = store.state.settings.machines || []);
function parseLink(link) {
  const m = /^(https?:\/\/[^\/#\s]+)\/?(?:[^#\s]*)#?k=([0-9a-f]{64})/i.exec(String(link || '').trim());
  if (!m) throw new Error('Paste the full link from the other computer (Computers > This computer > Copy link).');
  return { url: m[1] + '/', key: m[2] };
}
async function pingMachine(x) {
  try {
    const r = await fetch(x.url + 'api/ping', { headers: { 'x-hub-key': x.key }, signal: AbortSignal.timeout(5000) });
    if (r.status === 401) return { ok: false, error: 'The key was changed on that computer: paste its new link.' };
    return Object.assign({ ok: r.ok }, await r.json());
  } catch (e) { return { ok: false, error: /timeout|abort/i.test(String(e)) ? 'Not reachable: is it on, with Claude Hub open and Tailscale connected?' : String(e.message || e) }; }
}
H('machines:list', () => machines().map((x) => ({ id: x.id, name: x.name, url: x.url })));
H('machines:add', async (link) => {
  const p = parseLink(link);
  const ping = await pingMachine(p);
  if (!ping.ok) throw new Error(ping.error || 'Could not reach it.');
  keepMachine(p, ping.name);
  // Linked both ways by this one paste: this computer is opened to that one, and it is handed the link.
  const mine = remote.setEnabled(true);
  if (mine.on && mine.link) await fetch(p.url + 'api/pair', { method: 'POST', headers: { 'x-hub-key': p.key, 'content-type': 'application/json' }, body: JSON.stringify({ link: mine.link }), signal: AbortSignal.timeout(8000) }).catch(() => {});
  return true;
});
function keepMachine(p, name) {
  const ex = machines().find((x) => x.url === p.url);
  if (ex) Object.assign(ex, p, { name: name || ex.name }); else machines().push(Object.assign({ id: store.uid(), name: name || p.url }, p));
  store.save();
}
async function pairFrom(link) {
  const p = parseLink(link);
  if (!/^http:\/\/100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(p.url)) return { error: 'not a Tailscale address' };
  const ping = await pingMachine(p); if (!ping.ok) return { error: ping.error || 'not reachable' };
  keepMachine(p, ping.name); return { ok: true };
}
// The Remote tab: what each linked computer has in its chat list.
H('machines:chats', () => Promise.all(machines().map(async (x) => {
  const base = { id: x.id, name: x.name };
  try {
    const r = await fetch(x.url + 'api/rpc', { method: 'POST', headers: { 'x-hub-key': x.key, 'content-type': 'application/json' }, body: JSON.stringify({ ch: 'state', args: [] }), signal: AbortSignal.timeout(6000) });
    if (r.status === 401) return Object.assign(base, { ok: false, error: 'The key was changed on that computer: paste its new link.' });
    const st = (await r.json()).result || {};
    return Object.assign(base, { ok: true, sessions: st.sessions || [], projects: st.projects || [], sections: st.sections || [], sched: st.sched || [],
      accounts: (st.accounts || []).map((a) => ({ id: a.id, label: a.label, color: a.color, signedIn: !!a.signedIn })) });
  } catch (e) { return Object.assign(base, { ok: false, error: 'Not reachable: is it on, with Claude Hub open and Tailscale connected?' }); }
})));
H('machines:frame', (id) => { const x = machines().find((m) => m.id === id); return x ? { url: x.url, key: x.key } : null; });
H('machines:do', (id, ch, args) => require('./engine/farcall').call(machines().find((m) => m.id === id), ch, args));
H('machines:remove', (id) => { store.state.settings.machines = machines().filter((x) => x.id !== id); store.save(); return true; });
H('machines:ping', (id) => { const x = machines().find((m) => m.id === id); return x ? pingMachine(x) : { ok: false }; });
const remoteWins = new Map();
function farTheme() { // this computer's colours on the pages of the others
  const frames = [];
  for (const w of [win, ...remoteWins.values()]) if (w && !w.isDestroyed()) frames.push(...w.webContents.mainFrame.framesInSubtree);
  return require('./engine/fartheme').paint(frames, machines().map((m) => m.url), store.state.settings.themeId);
}
H('machines:open', (id) => {
  const x = machines().find((m) => m.id === id); if (!x) return false;
  const w0 = remoteWins.get(id); if (w0 && !w0.isDestroyed()) { if (w0.isMinimized()) w0.restore(); w0.show(); w0.focus(); return true; } // the user clicked Open
  const part = 'persist:remote';
  const ses = session.fromPartition(part);
  ses.setPermissionRequestHandler((wc, perm, cb) => cb(require('./engine/perms').far(perm)));
  const w = new BrowserWindow({ show: !process.env.CLAUDEHUB_SELFTEST, width: 1440, height: 900, minWidth: 980, minHeight: 600, backgroundColor: '#1a1816', title: `Claude Hub · ${x.name}`, autoHideMenuBar: true, icon: path.join(__dirname, '..', 'build', 'icon.ico'), webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, partition: part } });
  w.on('page-title-updated', (e) => { e.preventDefault(); });
  w.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  w.webContents.on('dom-ready', () => farTheme());
  w.loadURL(`${x.url}#k=${x.key}`);
  remoteWins.set(id, w); w.on('closed', () => remoteWins.delete(id));
  return true;
});
H('source:status', () => require('./engine/source').status());
H('source:set', (on) => require('./engine/source').set(on));
H('source:check', () => require('./engine/source').check());
H('source:chat', () => require('./engine/keeper').open());
H('sync:run', (force) => sync.syncAll({ force }));
H('settings:set', (patch) => { Object.assign(store.state.settings, patch); store.save(); if ('openAtLogin' in patch) applyLogin(); if ('zoom' in patch) store.state.settings.zoom = applyZoom(patch.zoom); if (typeof ui2Settings === 'function') ui2Settings(patch); pushState(); });
H('ui:theme', (t) => { // the window's own title bar follows the colour theme (colours come from the page, so they are checked)
  if (t && require('./engine/fartheme').ok(t.id)) { store.state.settings.themeId = t.id; store.save(); farTheme(); }
  const hex = /^#[0-9a-f]{6}$/i, bg = String((t && t.bg) || ''), sym = String((t && t.sym) || '');
  if (!hex.test(bg) || !hex.test(sym)) return;
  Object.assign(store.state.settings, { themeBg: bg, themeSym: sym }); store.save();
  if (win && !win.isDestroyed()) { try { win.setTitleBarOverlay({ color: bg, symbolColor: sym }); win.setBackgroundColor(bg); } catch {} }
});
H('mem:info', () => require('./engine/memwatch').last());
H('image:info', () => require('./engine/imagegen').status(store.state.settings)); // GPT pictures: is the Codex app there and signed in
H('image:folder', () => { const d = path.join(store.DIR, 'images'); fs.mkdirSync(d, { recursive: true }); shell.openPath(d); });
H('session:order', (map) => { for (const [id, n] of Object.entries(map || {})) { const x = store.session(id); if (x && Number.isFinite(+n)) x.ord = +n; } store.save(); pushState(); }); // the user's own chat order (drag)
H('project:order', (ids) => { const P = store.state.projects, pos = new Map((ids || []).map((id, i) => [id, i])); P.sort((a, b) => (pos.has(a.id) ? pos.get(a.id) : 1e6) - (pos.has(b.id) ? pos.get(b.id) : 1e6)); store.save(); pushState(); });
ui2.register(H, { win: () => win, send: (...a) => send(...a), pushState: () => pushState() }); // search, export, undo an edit, tray, badge
H('open:path', (p) => shell.openPath(p));
const cleanup = require('./engine/mediaCleanup');
const mediaReview = cleanup.create(store, review, () =>
  cleanup.blocked(store, runner, require('./engine/proctrack'), slots.slotFile(), tasks.count(runner)), () => require('./engine/proctrack').snap());
ipcMain.handle('media:cleanup', async (event, action, ids) => {
  try {
    if (!win || event.sender !== win.webContents || event.senderFrame !== win.webContents.mainFrame) throw Error('Local window only');
    if (action === 'scan') return await mediaReview.scan();
    // Confirmed in the window, on the button itself: no system boxes.
    if (action === 'purge') return await mediaReview.purge(ids, async () => true);
    if (!['hold','restore'].includes(action)) throw Error('Unknown cleanup action');
    return await mediaReview.apply(ids, action === 'restore', async () => true);
  } catch (e) { return { error:e.message }; }
});
H('review:scan', (o) => review.scan(o || {}));
H('review:last', () => review.last());
H('sched:list', () => scheduler.list());
H('sched:update', (id, p) => { try { return scheduler.update(id, p); } catch (e) { return { error: e.message }; } });
H('sched:remove', (id) => { try { return scheduler.remove(id); } catch (e) { return { error: e.message }; } });
H('sched:pause', (p) => scheduler.setPaused(p));
H('sched:runnow', (id) => scheduler.runNow(id).catch((e) => ({ error: e.message })));
H('manager:status', () => manager.status());
H('manager:set', (p) => manager.set(p));
H('manager:verdicts', () => manager.verdicts());
H('ext:status', () => require('./engine/providers').status());
{ const xa = require('./engine/extaccounts'); let xt = null; xa.setEmitter(() => { clearTimeout(xt); xt = setTimeout(() => { try { pushState(); } catch {} }, 150); }); }
H('ui:lag', (ms, what) => { bootLog(`window busy for ${(ms / 1000).toFixed(1)} s${what ? ' (' + String(what).slice(0, 80) + ')' : ''}`); return true; });
H('account:reset', async (id) => { const a = store.account(id); if (!a) return { error: 'no such account' }; const r = await require('./engine/usage').redeemReset(a); if (r.ok) { runner.refreshAccount(a).catch(() => {}); } return r; });
H('extacct:list', () => require('./engine/extaccounts').view());
H('extacct:add', (o) => require('./engine/extaccounts').add(o));
H('extacct:login', (id) => require('./engine/extaccounts').login(id));
H('extacct:cancel', (id) => require('./engine/extaccounts').cancel(id));
H('extacct:update', (id, p) => require('./engine/extaccounts').update(id, p));
H('extacct:remove', (id) => require('./engine/extaccounts').remove(id));
H('extacct:open', (url) => { let h = ''; try { const u = new URL(String(url)); if (u.protocol === 'https:') h = u.hostname; } catch {} if (/(^|\.)(openai\.com|x\.ai|google\.com|cursor\.com)$/.test(h)) require('electron').shell.openExternal(String(url)); return true; });
H('ext:set', (p) => require('./engine/providers').set(p));
H('ext:test', (id) => require('./engine/providers').test(id));
H('models:catalog', () => { const r = require('./engine/router'); return r.CATALOG.map((m) => Object.assign({}, m)); });
H('models:refresh', async () => { const ok = await require('./engine/models').refresh(); return { ok, catalog: require('./engine/router').CATALOG.map((m) => Object.assign({}, m)) }; });
H('local:status', () => localBrain.status().catch((e) => ({ error: e.message })));
H('local:set', (p) => localBrain.set(p).catch((e) => ({ error: e.message })));
H('local:test', () => localBrain.test());
H('local:plan', (goal, ctx) => localBrain.plan(goal, ctx).catch((e) => ({ error: e.message })));
H('slots:state', () => slots.state(runner).catch((e) => ({ error: e.message })));
H('slots:act', (op, owner, extra) => slots.act(op, owner, runner, extra).catch((e) => ({ error: e.message })));
H('review:adopt', (id) => review.adopt(id, runner).catch((e) => ({ error: e.message })));
H('review:mark', (paths, on) => { review.setReviewed(paths, on); return true; });
H('media:open', (p) => (review.isMedia(p) ? shell.openPath(p) : 'not media'));
H('media:missing', async (list) => (await Promise.all([].concat(list || []).slice(0, 40).map((p) => fs.promises.stat(String(p)).then((s) => (s.isFile() && s.size ? null : p), () => p)))).filter(Boolean));
H('flow:agent', (e, sid, flowId, agentId) => { const s = store.session(sid); return require('./engine/flows').agentSteps(s && s.flowDirs && s.flowDirs[flowId], agentId); });
H('media:made', async (list, since) => (await Promise.all([].concat(list || []).slice(0, 12).map((p) => fs.promises.stat(String(p)).then((s) => (s.isFile() && s.mtimeMs >= since - 5000 ? p : null), () => null)))).filter(Boolean));
H('media:reveal', (p) => { if (review.isMedia(p)) shell.showItemInFolder(p); });
// ---- documents and links in chat messages (2026-12-16): resolve, check, open, show in folder, preview
function docAbs(p, sid) {
  p = String(p || '').trim();
  if (/^file:\/\/\//i.test(p)) { try { p = decodeURIComponent(p.replace(/^file:\/\/\//i, '')); } catch {} }
  p = p.replace(/\//g, path.sep);
  if (path.isAbsolute(p)) return path.normalize(p);
  const s = sid && store.session(sid); const pr = s && store.project(s.projectId);
  const bases = [s && s.cwd, pr && pr.path, store.SCRATCH].filter(Boolean);
  for (const b of bases) { const c = path.resolve(b, p); if (fs.existsSync(c)) return c; }
  // "1_Agreement_SIGNED.pdf" without its folder: look in the folders this chat has named, newest first.
  if (s && !/[\\/]/.test(p)) for (const b of chatDirs(s.id)) { const c = path.join(b, p); if (fs.existsSync(c)) return c; }
  return path.resolve(bases[0] || store.SCRATCH, p);
}
// Folders on disk a chat has mentioned (its messages, its tool calls and their results), newest first.
const DIRS = new Map();
function chatDirs(sid) {
  const had = DIRS.get(sid); if (had && Date.now() - had.at < 5 * 60e3) return had.list;
  const list = [], seen = new Set(), checked = new Map(); let stats = 0; const t0 = Date.now(); // a slow disk: what was found in half a second has to do
  const isDir = (d) => { if (!checked.has(d)) { if (stats >= 250 || Date.now() - t0 > 500) { checked.set(d, false); return false; } stats++; let k = false; try { k = fs.statSync(d).isDirectory(); } catch {} checked.set(d, k); } return checked.get(d); };
  const take = (raw) => {
    const seg = raw.replace(/\\\\/g, '\\').replace(/\//g, '\\').split('\\').filter(Boolean); let cur = seg[0] + '\\';
    for (let i = 1; i < seg.length; i++) {
      let hit = null; const w = seg[i].split(' ');
      if (i < seg.length - 1) hit = seg[i]; else for (let n = w.length; n > 0 && !hit; n--) { const c = w.slice(0, n).join(' ').replace(/[.,;:)\]]+$/, ''); if (c && isDir(path.join(cur, c))) hit = c; }
      if (!hit || !isDir(path.join(cur, hit))) break; cur = path.join(cur, hit);
    }
    const k = cur.toLowerCase(); if (cur.length > 4 && !seen.has(k)) { seen.add(k); list.push(cur); }
  };
  try {
    const evs = store.readEvents(sid, 1000); const t0 = Date.now();
    for (let i = evs.length - 1; i >= 0 && list.length < 40 && stats < 250 && Date.now() - t0 < 150; i--) {
      const e = evs[i]; const t = (e.text ? String(e.text) : '') + (e.input ? '\n' + Object.values(e.input).filter((v) => typeof v === 'string').join('\n') : ''); if (!t) continue;
      for (const m of t.slice(0, 60000).matchAll(/\b[A-Za-z]:(?:\\\\?|\/)[^"'`<>|*?\r\n\t]{2,240}/g)) { take(m[0]); if (list.length >= 40 || stats >= 250 || Date.now() - t0 >= 150) break; }
    }
  } catch {}
  DIRS.set(sid, { at: Date.now(), list }); return list;
}
const DOCINFO_C = new Map();
const docKind = (abs) => { try { const st = fs.statSync(abs); return st.isDirectory() ? 'dir' : st.isFile() ? 'file' : ''; } catch { return ''; } };
H('doc:info', (list, sid) => {
  const now = Date.now();
  if (DOCINFO_C.size > 4000) DOCINFO_C.clear();
  return (Array.isArray(list) ? list : []).slice(0, 40).map((p) => {
    const k = (sid || '') + '|' + p; const had = DOCINFO_C.get(k);
    if (had && now - had.at < 30e3) return had.v;
    let v;
    try {
      const abs = docAbs(p, sid); const st = fs.statSync(abs);
      v = { p, ok: true, abs, name: path.basename(abs), size: st.size, mtime: st.mtimeMs, dir: st.isDirectory() };
    } catch { v = { p, ok: false }; }
    DOCINFO_C.set(k, { at: now, v });
    return v;
  });
});
H('doc:open', async (p, sid) => {
  const abs = docAbs(p, sid); const k = docKind(abs);
  if (!k) return { error: 'That file is not on disk (any more): ' + abs };
  if (k === 'file' && !isDocPath(abs) && !review.isMedia(abs)) return { error: 'The hub only opens documents, pictures and folders from a chat. Show it in the folder instead.' };
  const err = process.env.CLAUDEHUB_SELFTEST ? (global.__docOpened = abs, '') : await shell.openPath(abs);
  if (err) { if (k === 'file') shell.showItemInFolder(abs); return { error: 'Windows has no app set for this file, so it is shown in its folder. ' + err }; }
  return { ok: true, abs };
});
H('doc:reveal', (p, sid) => {
  const abs = docAbs(p, sid); const k = docKind(abs);
  if (!k) return { error: 'That file is not on disk (any more): ' + abs };
  if (process.env.CLAUDEHUB_SELFTEST) global.__docRevealed = abs; else if (k === 'dir') shell.openPath(abs); else shell.showItemInFolder(abs);
  return { ok: true, abs };
});
H('doc:read', async (p, sid) => { // text for the in-chat preview (first 300 KB)
  const abs = docAbs(p, sid); const e = path.extname(abs).toLowerCase();
  if (!TEXT_EXT.has(e)) return { error: 'No preview for this kind of file.' };
  let st; try { st = await fs.promises.stat(abs); if (!st.isFile()) throw new Error('x'); } catch { return { error: 'That file is not on disk (any more): ' + abs }; }
  const fh = await fs.promises.open(abs, 'r');
  try { const n = Math.min(st.size, 300 * 1024); const b = Buffer.alloc(n); await fh.read(b, 0, n, 0); return { abs, name: path.basename(abs), ext: e.slice(1), size: st.size, mtime: st.mtimeMs, truncated: st.size > n, text: b.toString('utf8').replace(/^\uFEFF/, '') }; } finally { await fh.close(); }
});
H('doc:bytes', async (p, sid) => { // a PDF or Word file for the side pane
  const abs = docAbs(p, sid); if (!/\.(pdf|docx)$/i.test(abs)) return { error: 'No preview for this kind of file.' };
  try { const st = await fs.promises.stat(abs); if (!st.isFile()) throw new Error('not a file'); if (st.size > 150e6) return { error: 'It is too large to show here (' + Math.round(st.size / 1e6) + ' MB).' }; return { data: await fs.promises.readFile(abs) }; }
  catch { return { error: 'That file is not on disk (any more): ' + abs }; }
});
H('link:open', (u) => { if (/^(https?:\/\/|mailto:)/i.test(String(u || ''))) { if (process.env.CLAUDEHUB_SELFTEST) global.__linkOpened = String(u); else shell.openExternal(String(u)); return true; } return false; });

const TB_H = 46; // top bar height in px at 100% zoom (ui2.css uses the same)
const clampZoom = (z) => Math.max(0.7, Math.min(1.5, Math.round((+z || 1) * 20) / 20));
function applyZoom(z) {
  if (!win || win.isDestroyed()) return 1;
  z = clampZoom(z); win.webContents.setZoomFactor(z);
  try { win.setTitleBarOverlay({ height: Math.round(TB_H * z) }); } catch {}
  return z;
}
// Where the window was (size, place, monitor, maximized) is kept in its own small file, written as it changes, because an
// update ends the app without warning (asked 2026-12-22: it came back small on the other monitor).
const winFile = () => path.join(store.DIR, 'window.json');
function savedPlace() {
  try {
    const p = JSON.parse(fs.readFileSync(winFile(), 'utf8')), b = p.bounds, { screen } = require('electron');
    const seen = screen.getAllDisplays().some((d) => { const a = d.workArea; return b.x + b.width > a.x + 60 && b.x < a.x + a.width - 60 && b.y >= a.y - 20 && b.y < a.y + a.height - 40; });
    return seen ? p : null; // its monitor is gone: open in the usual place
  } catch { return null; }
}
function keepPlace() {
  let t = null;
  const save = () => {
    clearTimeout(t); t = setTimeout(() => {
      if (!win || win.isDestroyed() || win.isMinimized() || !win.isVisible()) return;
      const maximized = win.isMaximized();
      try { fs.writeFileSync(winFile(), JSON.stringify({ bounds: maximized || win.isFullScreen() ? win.getNormalBounds() : win.getBounds(), maximized })); } catch {}
    }, 400);
  };
  for (const e of ['move', 'resize', 'maximize', 'unmaximize']) win.on(e, save);
}
function createWindow() {
  const place = process.env.CLAUDEHUB_SELFTEST ? null : savedPlace();
  win = new BrowserWindow({
    width: 1440, height: 900, ...(place ? place.bounds : {}), minWidth: 980, minHeight: 600, backgroundColor: store.state.settings.themeBg || '#0d1a1f', show: !process.env.CLAUDEHUB_SELFTEST && !AT_LOGIN, title: 'Claude Hub', autoHideMenuBar: true,
    titleBarStyle: 'hidden', titleBarOverlay: { color: store.state.settings.themeBg || '#0d1a1f', symbolColor: store.state.settings.themeSym || '#9fc2c4', height: TB_H }, // the app's own top bar is the title bar
    icon: path.join(__dirname, '..', 'assets', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false, backgroundThrottling: !process.env.CLAUDEHUB_SELFTEST },
  });
  win.setMenuBarVisibility(false);
  if (place) {
    win.setBounds(place.bounds); win.setBounds(place.bounds); // twice: moving to a monitor with another scale resizes once
    if (place.maximized) {
      // Started behind other windows (after an update): maximize() would take the focus, so fill the screen instead.
      if (AT_LOGIN) win.setBounds(require('electron').screen.getDisplayMatching(place.bounds).workArea); else win.maximize();
    }
  }
  if (!process.env.CLAUDEHUB_SELFTEST) keepPlace();
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (/^(https?:|mailto:)/i.test(url)) { e.preventDefault(); shell.openExternal(url); } else if (!/^file:/i.test(url)) e.preventDefault(); }); // a link in a chat never replaces the hub itself
  win.on('unresponsive', () => { bootLog('window became unresponsive'); try { require('./engine/lagprof').noteLag(); } catch {} });
  win.on('responsive', () => bootLog('window responsive again'));
  win.webContents.on('render-process-gone', (_e, d) => bootLog(`renderer gone: reason=${d.reason} exitCode=${d.exitCode}`));
  win.webContents.on('did-finish-load', () => applyZoom(store.state.settings.zoom || 1));
  // Ctrl + / Ctrl - / Ctrl 0: zoom the whole interface, remembered across restarts.
  for (const ev of ['enter-full-screen', 'leave-full-screen', 'maximize', 'unmaximize']) win.on(ev, () => send('win:state', winctl.state(win)));
  win.webContents.on('before-input-event', (e, k) => {
    if (winctl.key(win, k)) { e.preventDefault(); return; }
    if (k.type !== 'keyDown' || !k.control || k.alt) return;
    const d = k.key === '=' || k.key === '+' ? 0.05 : k.key === '-' || k.key === '_' ? -0.05 : k.key === '0' ? 0 : null;
    if (d == null) return;
    e.preventDefault();
    const z = applyZoom(d === 0 ? 1 : (store.state.settings.zoom || 1) + d); store.state.settings.zoom = z; store.save(); pushState();
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  if (!process.env.CLAUDEHUB_SELFTEST) require('./engine/blankguard').guard(win, bootLog);
  ui2.start();
  // Started at sign-in: show the window behind whatever is open, never taking focus. A hidden window may never
  // fire ready-to-show, so show it once the page has loaded, with a timer as a backstop.
  if (AT_LOGIN) {
    const reveal = () => { if (win && !win.isDestroyed() && !win.isVisible()) { win.showInactive(); if (process.argv.includes('--updated')) win.moveTop(); bootLog('window shown (inactive)'); } }; // after an update: on top, still without the focus
    win.webContents.once('did-finish-load', () => setTimeout(reveal, 300));
    setTimeout(reveal, 8000);
  }
  if (process.env.CLAUDEHUB_SELFTEST) selfTest();
  win.webContents.on('frame-created', (_e, d) => { if (d.frame && d.frame.parent) d.frame.on('dom-ready', () => farTheme()); }); // the Remote tab's pages
  win.webContents.on('did-frame-finish-load', (_e, main) => { if (!main) farTheme(); });
  // Microphone (dictation), fullscreen and copying (perms.js), and only for the app's own page.
  const ours = (wc) => wc && /^file:/.test(wc.getURL());
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) => cb(!!ours(wc) && require('./engine/perms').own(perm, details)));
  session.defaultSession.setPermissionCheckHandler((wc, perm) => !!ours(wc) && require('./engine/perms').own(perm));
}
const { session } = require('electron');

// Hidden self-test (no window shown): drives the real UI through a Haiku turn and saves screenshots.
// Run it with CLAUDEHUB_DATA pointing at a scratch folder so the live hub's state is never touched.
async function selfTest() {
  const out = process.env.CLAUDEHUB_SELFTEST;
  const log = (m) => fs.appendFileSync(out + '.log', m + '\n');
  const js = (c) => win.webContents.executeJavaScript(c);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const shot = async (name) => { for (let i = 0; i < 2; i++) { win.webContents.invalidate(); await win.webContents.capturePage().catch(() => {}); await new Promise((r) => setTimeout(r, 350)); } fs.writeFileSync(`${out}-${name}.png`, (await win.webContents.capturePage()).toPNG()); };
  win.webContents.on('console-message', (_e, lvl, msg) => { if (lvl >= 2) log('CONSOLE ' + msg); });
  try {
    await new Promise((r) => win.webContents.once('did-finish-load', r));
    await win.webContents.insertCSS('*{animation:none!important;transition:none!important}'); // hidden windows don't run animations
    await sleep(2000);
    log('accounts rendered: ' + await js("document.querySelectorAll('.acct').length"));
    await shot('home');
    if (process.env.CLAUDEHUB_SELFTEST_WIN) { // the page's own window buttons, shown when Windows draws none
      const look = () => js("JSON.stringify({ menu: !!$('btnApp') && !$('btnApp').hidden && !!$('btnApp').querySelector('svg'), own: !$('winBtns').hidden, wco: document.body.classList.contains('wco') })");
      log('window: ' + await look());
      send('win:state', { full: true, max: false }); await sleep(300); log('full screen: ' + await look()); await shot('win-full');
      send('win:state', { full: false, max: false }); await sleep(300); log('back: ' + await look());
      log('state call: ' + JSON.stringify(await js("hub.winDo('state')")));
      log('DONE'); app.quit(); return;
    }
    const reviewTest = async () => {
      await js("$('acctToggle').click()"); await sleep(500);
      log('acct panel: hidden=' + await js("$('acctPanel').hidden") + ' rect=' + await js("JSON.stringify($('acctPanel').getBoundingClientRect())") + ' cards=' + await js("document.querySelectorAll('#accts .acct').length"));
      await shot('accounts2'); await js("$('acctToggle').click()"); await sleep(200);
      await js("document.body.click(); $('btnReview').click()");
      for (let i = 0; i < 40 && !(await js('!!(RV.data && !RV.loading)')); i++) await sleep(500);
      const t0 = Date.now(); for (let i = 0; i < 160 && !(await js("[...document.querySelectorAll('.th img')].every(i=>i.complete)")); i++) await sleep(500); log('thumbs settled in ' + Math.round((Date.now() - t0) / 1000) + 's');
      await sleep(1500); await shot('review');
      log('review: ' + await js("$('rvStats').textContent + ' | groups=' + document.querySelectorAll('.rv-group').length + ' cards=' + document.querySelectorAll('.mcard').length + ' badge=' + $('reviewCount').textContent"));
      log('thumbs: ' + await js("(()=>{const im=[...document.querySelectorAll('.th img')];return im.filter(i=>i.complete&&i.naturalWidth>0).length+'/'+im.length+' ok, live video tiles='+document.querySelectorAll('.th video').length+', plain tiles='+document.querySelectorAll('.th .novthumb').length})()"));
      await js("$('rvKind').querySelector('[data-k=video]').click()"); await sleep(400);
      await js("document.querySelector('.mcard') && document.querySelector('.mcard').click()"); await sleep(2500); await shot('lightbox');
      await sleep(5000); log('lightbox play: ' + await js("(()=>{const v=$('lbStage').querySelector('video');if(!v)return 'none';const q=v.getVideoPlaybackQuality();return v.currentSrc.slice(0,12)+' t='+v.currentTime.toFixed(1)+' paused='+v.paused+' frames='+q.totalVideoFrames+' dropped='+q.droppedVideoFrames})()"));
      log('lightbox: ' + await js("$('lbName').textContent+' | '+$('lbCount').textContent+' | video='+(()=>{const v=$('lbStage').querySelector('video');return v?(v.readyState+' '+v.videoWidth+'x'+v.videoHeight+' err='+(v.error&&v.error.code)):'none'})()"));
      await js("lbClose()"); await sleep(300);
      await js("$('rvKind').querySelector('[data-k=all]').click(); document.querySelector('.rv-group [data-act=chat]').click()");
      for (let i = 0; i < 30 && (await js('view')) !== 'session'; i++) await sleep(500);
      await sleep(2500); await js("$('transcript').scrollTop=1e9"); await sleep(1500); await shot('adopted');
      log('adopted: cur=' + await js('cur') + ' title=' + await js("$('title').value") + ' msgs=' + await js("document.querySelectorAll('#transcript .msg').length") + ' strips=' + await js("document.querySelectorAll('.mstrip .mthumb').length"));
      if (process.env.CLAUDEHUB_SELFTEST_PLAN) {
        const f = process.env.CLAUDEHUB_SELFTEST_PLAN; const id = path.basename(f, '.jsonl');
        review.remember(id, { file: f, title: 'Plan test', cwd: null });
        const sid = await review.adopt(id, runner).catch((e) => log('plan adopt failed ' + e.message));
        if (sid) { await js(`refreshState().then(()=>openSession(${JSON.stringify(sid)}))`); await sleep(4000);
          await js("(()=>{const p=[...document.querySelectorAll('.planin')].pop(); if(p) p.scrollIntoView({block:'center'});})()"); await sleep(800); await shot('plan');
          log('plan: lists=' + await js("document.querySelectorAll('.planin').length") + ' items=' + await js("document.querySelectorAll('.planin li').length") + ' recaps=' + await js("document.querySelectorAll('.recap').length")); }
      }
      await js("document.querySelector('#rvTab [data-t=work]').click(); $('btnReview').click()"); await sleep(1500); await shot('review-work');
    };
    if (process.env.CLAUDEHUB_SELFTEST_SLOTS) { // Unreal pane; with CLAUDEHUB_SLOTDIR (a copy of the slot scripts + a test state) it also acts
      const q = (c) => js(c);
      const groups = () => q("(SL.data.groups||[]).map(g=>(g.now?'NOW ':'')+g.name+'['+g.chats.map(c=>c.title.slice(0,24)+':'+(g.now?(c.working?'working':'quiet'):c.state)).join(', ')+']').join(' | ')");
      await q("SL.open||$('btnSlots').click()");
      for (let i = 0; i < 60 && !(await q('!!SL.data')); i++) await sleep(500);
      await sleep(1500); await shot('slots');
      log('groups: ' + await groups());
      log('pane text: ' + await q("$('slotList').innerText.replace(/\\s+/g,' ').slice(0,900)"));
      log('banner: ' + await q("$('slotBanner').hidden?'':$('slotBanner').textContent") + ' | err=' + await q('SL.err') + ' | badge=' + await q("$('slotCount').textContent") + ' | btn title=' + await q("$('btnSlots').title"));
      await q("document.querySelector('#slotList .slw .slw-h').click()"); await sleep(600); await shot('slots-open');
      await q("document.querySelector('#slotList [data-h]').click()"); await sleep(600); await q("$('slotList').scrollTop=1e9"); await sleep(400); await shot('slots-hist');
      log('raw names: ' + await q("(SL.data.items||[]).filter(x=>/^(shell|claude|chat)-/.test(x.title)).map(x=>x.title).join(',')||'none'"));
      if (process.env.CLAUDEHUB_SLOTDIR) {
        const gs = JSON.parse(await q("JSON.stringify((SL.data.groups||[]).filter(g=>!g.now).map(g=>g.project))"));
        if (gs.length > 2) { await q(`slotMove(${JSON.stringify(gs[2])},${JSON.stringify(gs[0])},true)`); await sleep(5000); log('after drag 3rd to top: ' + await groups()); }
        const lead = await q("((SL.data.groups||[]).find(g=>g.now)||{chats:[{}]}).chats[0].owner||''");
        if (lead) { const t0 = Date.now(); q(`slotAct('pausegroup',${JSON.stringify(lead)})`); await sleep(700); await shot('slots-pausing'); log('while pausing: ' + await q("$('slotList').innerText.replace(/\\s+/g,' ').slice(0,160)")); for (let i = 0; i < 120 && (await q(`!!SL.busy[${JSON.stringify(lead)}]`)); i++) await sleep(500); log(`pause shown after ${Math.round((Date.now() - t0) / 1000)} s: ` + await groups()); await shot('slots-paused'); }
        const pg = await q("JSON.stringify(((SL.data.groups||[]).find(g=>g.state==='paused')||{chats:[]}).chats.map(c=>c.owner))");
        if (pg !== '[]') { const t0 = Date.now(); await q(`slotAct('resumeall',null,${pg})`); log(`after resume (${Math.round((Date.now() - t0) / 1000)} s): ` + await groups()); }
        await shot('slots-final');
      }
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_PANE) { // Unreal pane (live slot, read-only) + drag a chat to a folder + delete with undo
      await js("SL.open||$('btnSlots').click()"); for (let i = 0; i < 60 && !(await js('!!SL.data')); i++) await sleep(500);
      await sleep(1500); await shot('pane'); await js("$('slotList').scrollTop=1e9"); await sleep(500); await shot('pane-bottom');
      log('pane text: ' + await js("$('slotList').innerText.replace(/\\s+/g,' ').slice(0,200)"));
      log('pane sections: ' + await js("[...document.querySelectorAll('#slotList .sl-sec')].map(x=>x.innerText.replace(/\s+/g,' ')).join(' | ')"));
      await js("$('btnSlots').click()");
      const before = await js("JSON.stringify(S.sessions.map(s=>[s.title,s.projectId||'']))");
      log('drag before: ' + before);
      const r = await js(`(async()=>{const row=document.querySelector('#tree .srow[draggable]');const from=row.dataset.pid;const tgt=[...document.querySelectorAll('#tree .proj')].find(p=>p.dataset.pid!==from);if(!tgt)return 'no other folder';const dt=new DataTransfer();const sid=row.dataset.sid;
        row.dispatchEvent(new DragEvent('dragstart',{dataTransfer:dt,bubbles:true}));tgt.dispatchEvent(new DragEvent('dragover',{dataTransfer:dt,bubbles:true,cancelable:true}));const hl=tgt.classList.contains('droptgt');
        tgt.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));await new Promise(r=>setTimeout(r,1500));row.dispatchEvent(new DragEvent('dragend',{bubbles:true}));
        return 'highlight='+hl+' moved='+(sess(sid).projectId===tgt.dataset.pid)+' cwd='+sess(sid).cwd;})()`);
      log('drag: ' + r); await shot('dragged');
      const victim = await js("(S.sessions.find(s=>/Mesh/.test(s.title))||S.sessions[0]).id");
      await js(`deleteSoft(${JSON.stringify(victim)})`); await sleep(500); await shot('undo');
      log('delete: row hidden=' + await js(`!document.querySelector('#tree .srow[data-sid="${victim}"]')`) + ' bar=' + await js("$('undoHost').innerText.replace(/\s+/g,' ')"));
      await js("$('undoHost').querySelector('button').click()"); await sleep(8000);
      log('undo: row back=' + await js(`!!document.querySelector('#tree .srow[data-sid="${victim}"]')`) + ' still exists=' + await js(`!!sess(${JSON.stringify(victim)})`));
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_REMOTE) { // this hub opened as "another computer": remote window over Tailscale
      store.state.settings.remotePort = 47121;
      const inf = remote.setEnabled(true); log('remote: on=' + inf.on + ' url=' + inf.url + ' err=' + inf.error);
      await sleep(500);
      const bad = await fetch(inf.url + 'api/ping', { headers: { 'x-hub-key': 'nope' } }).then((r) => r.status).catch((e) => 'ERR ' + e.message);
      const lan = await fetch('http://127.0.0.1:47121/api/ping').then((r) => r.status).catch(() => 'refused');
      log('auth: wrong key -> ' + bad + ' · localhost/LAN -> ' + lan);
      const s1 = runner.createSession({ title: 'Remote test chat', accountMode: 'auto', cwd: store.SCRATCH });
      runner.emitEv(s1.id, { k: 'user', text: 'Hello from the desktop' }); runner.emitEv(s1.id, { k: 'text', text: 'First reply.' });
      runner.emitEv(s1.id, { k: 'tool', id: 'rq', name: 'AskUserQuestion', input: { questions: [{ question: 'Pick one?', header: 'Choice', options: [{ label: 'A' }, { label: 'B' }] }] } });
      const add = await HANDLERS['machines:add'](inf.link); log('machines:add -> ' + JSON.stringify(add) + ' list=' + JSON.stringify(HANDLERS['machines:list']().map((m) => m.name)));
      const mid = HANDLERS['machines:list']()[0].id; log('ping: ' + JSON.stringify(await HANDLERS['machines:ping'](mid)));
      HANDLERS['machines:open'](mid); const rw = remoteWins.get(mid); rw.hide();
      await new Promise((r) => rw.webContents.once('did-finish-load', r)); await sleep(3000);
      const rj = (c) => rw.webContents.executeJavaScript(c);
      rw.webContents.on('console-message', (_e, lvl, msg) => { if (lvl >= 2) log('REMOTE CONSOLE ' + msg); });
      log('remote page: HUB_REMOTE=' + await rj('!!window.HUB_REMOTE') + ' rows=' + await rj("document.querySelectorAll('#tree .srow').length") + ' tag=' + await rj("(document.querySelector('.rtag')||{}).textContent") + ' computersBtnHidden=' + await rj("$('btnComputers').hidden"));
      await rj(`openSession(${JSON.stringify(s1.id)})`); await sleep(1500);
      log('remote chat: msgs=' + await rj("document.querySelectorAll('#transcript .msg').length") + ' askcards=' + await rj("document.querySelectorAll('#transcript .askcard.open').length"));
      runner.emitEv(s1.id, { k: 'text', text: 'Live update from the desktop.' }); await sleep(1500);
      log('live event arrived: ' + await rj("[...document.querySelectorAll('#transcript .msg.asst')].some(m=>m.textContent.includes('Live update'))"));
      const rn = await rj(`hub.sessionRename(${JSON.stringify(s1.id)}, 'Renamed from laptop').then(()=>1)`); await sleep(500);
      log('rename via remote: ' + rn + ' host title=' + store.session(s1.id).title);
      log('host-only blocked: ' + await rj("hub.accountLogin('x').then(r=>JSON.stringify(r))"));
      await js("$('btnComputers').click()"); await sleep(2500); await shot('computers');
      log('computers panel: ' + await js("$('cmInfo').innerText.replace(/\\s+/g,' ') + ' | ' + $('cmList').innerText.replace(/\\s+/g,' ')"));
      log('clients=' + remote.info().clients);
      rw.destroy(); remote.setEnabled(false);
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_ASK) { // questions with buttons: pending, answered, wrap-up ask, multi-question
      const mk = (title) => runner.createSession({ title, accountMode: 'auto', cwd: store.SCRATCH });
      const a = mk('Ask: pending question'); const b = mk('Ask: answered'); const c = mk('Ask: wrap-up question'); const m = mk('Ask: two questions');
      const Q = (id, q, opts, extra) => ({ k: 'tool', id, name: 'AskUserQuestion', input: { questions: [Object.assign({ question: q, header: 'Editor restart', multiSelect: false, options: opts.map((l) => ({ label: l, description: 'What happens if you pick ' + l + '.' })) }, extra || {})] } });
      runner.emitEv(a.id, { k: 'user', text: 'Rebuild the plugin' }); runner.emitEv(a.id, { k: 'text', text: 'The fixes need a C++ rebuild.' });
      runner.emitEv(a.id, Q('tq1', 'How should I restart the editor?', ["Restart, don't save level (Recommended)", 'Save level, then restart']));
      runner.emitEv(b.id, { k: 'user', text: 'Pick accounts' }); runner.emitEv(b.id, Q('tq2', 'Which accounts?', ['5 separate logins', 'All same account']));
      runner.emitEv(b.id, { k: 'toolres', id: 'tq2', text: 'Your questions have been answered: "Which accounts?"="All same account". You can now continue with these answers in mind.' });
      runner.emitEv(c.id, { k: 'user', text: 'Fix the bug' }); runner.emitEv(c.id, { k: 'tool', id: 'tw', name: 'mcp__ccd_turn__wrap_up', input: { recap: 'The bug is fixed in the parser; nothing committed.', ask: 'Commit the fix?', actions: [{ action: 'commit' }, { label: 'Not yet' }] } });
      runner.emitEv(m.id, { k: 'user', text: 'Set up' }); runner.emitEv(m.id, { k: 'tool', id: 'tq3', name: 'AskUserQuestion', input: { questions: [{ question: 'Which theme?', header: 'Theme', options: [{ label: 'Dark' }, { label: 'Light' }] }, { question: 'Which extras?', header: 'Extras', multiSelect: true, options: [{ label: 'Voice' }, { label: 'Sync' }, { label: 'Swarm' }] }] } });
      await sleep(600);
      log('asking: ' + [a, b, c, m].map((x) => x.title + '=' + (store.session(x.id).asking ? store.session(x.id).asking.kind : '-')).join(' | '));
      log('sidebar tags: ' + await js("document.querySelectorAll('#tree .asktag').length"));
      await shot('ask-sidebar');
      for (const [x, n] of [[a, 'pending'], [b, 'answered'], [c, 'wrapup'], [m, 'multi']]) {
        await js(`openSession(${JSON.stringify(x.id)})`); await sleep(1200); await js("$('transcript').scrollTop=1e9"); await sleep(300);
        log(n + ': ' + await js("[...document.querySelectorAll('#transcript .askcard')].map(c=>c.className+' st='+c.querySelector('.ak-st').textContent+' opts='+c.querySelectorAll('.ak-o').length+' chosen='+[...c.querySelectorAll('.ak-o.chosen')].map(b=>b.dataset.a).join('+')).join(' ; ')"));
        if (n === 'multi') { await js("const o=[...document.querySelectorAll('#transcript .ak-o')];o[1].click();o[2].click();o[4].click()"); await sleep(200); log('multi after picks: send enabled=' + await js("!document.querySelector('#transcript .ak-send').disabled") + ' chosen=' + await js("[...document.querySelectorAll('#transcript .ak-o.chosen')].map(b=>b.dataset.a).join('+')")); }
        await shot('ask-' + n);
      }
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_VIDEO) { // playback smoothness: same file through hubmedia:// and through file://
      const f = process.env.CLAUDEHUB_SELFTEST_VIDEO;
      if (process.env.CLAUDEHUB_SELFTEST_VIDEO_LOAD) setInterval(() => { const t = Date.now(); while (Date.now() - t < 40); }, 100); // a busy main process (40 ms of work every 100 ms)
      for (const [name, url] of (process.env.CLAUDEHUB_SELFTEST_VIDEO_REV ? (x) => x.reverse() : (x) => x)([['hubmedia', `hubmedia://f/${encodeURIComponent(f)}`], ['file', require('url').pathToFileURL(f).href]])) {
        const r = await js(`(async()=>{const v=document.createElement('video');v.muted=true;v.style.cssText='position:fixed;left:0;top:0;width:960px;height:540px;z-index:99999';document.body.appendChild(v);let waits=0,waitMs=0,w0=0;v.addEventListener('waiting',()=>{waits++;w0=performance.now()});v.addEventListener('playing',()=>{if(w0){waitMs+=performance.now()-w0;w0=0}});v.src=${JSON.stringify(url)};const t0=performance.now();try{await v.play()}catch(e){return 'play failed '+e.message+' err='+(v.error&&v.error.code)}const ts=performance.now()-t0;await new Promise(r=>setTimeout(r,10000));const q=v.getVideoPlaybackQuality();const o='start='+Math.round(ts)+'ms played='+v.currentTime.toFixed(2)+'s/10s waits='+waits+' stalled='+Math.round(waitMs)+'ms frames='+q.totalVideoFrames+' dropped='+q.droppedVideoFrames+' size='+v.videoWidth+'x'+v.videoHeight;v.pause();v.remove();return o})()`);
        log('video ' + name + ': ' + r);
      }
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_MANAGER) { // the Manager: report on a stuck slot, its tools through the bridge, MCP tool list, video sheet, lessons
      const sent = []; const realSend = runner.send.bind(runner); runner.send = async (sid, p, o) => { sent.push({ sid, p }); return {}; };
      const http = require('http');
      manager.start(runner); const st = manager.set({ on: true, accountId: 'auto' });
      log('manager session: ' + (st.sid ? 'yes' : 'no') + ', pinned ' + !!store.session(st.sid).pinned);
      const chat = runner.createSession({ title: 'Worker chat' }); chat.started = true; chat.cliSessionId = store.uid(); chat.status = 'error'; chat.turnEndAt = Date.now() - 60e3;
      store.appendEvent(chat.id, { k: 'user', text: 'why is the caption still sitting in a black box again, I told you no dark boxes', t: Date.now() - 30e3 });
      await manager.tick();
      log('report sent: ' + (sent[0] ? sent[0].p.replace(/\n+/g, ' | ').slice(0, 900) : 'NONE'));
      const b = runner.bridge; const call = (parent, op, args) => new Promise((res) => { const body = JSON.stringify({ parent, op, args }); const r = http.request({ host: '127.0.0.1', port: b.port, path: '/manager', method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-token': b.token, 'Content-Length': Buffer.byteLength(body) } }, (rs) => { let o = ''; rs.on('data', (d) => (o += d)); rs.on('end', () => res(rs.statusCode + ' ' + o.slice(0, 300))); }); r.end(body); });
      log('non-manager call: ' + await call(chat.id, 'overview', {}));
      log('overview: ' + await call(st.sid, 'overview', {}));
      log('chat: ' + await call(st.sid, 'chat', { chat: chat.id, events: 3 }));
      log('lesson add: ' + await call(st.sid, 'lesson_add', { lesson: 'Captions never sit on dark boxes; legibility comes from weight and a soft shadow.' }));
      log('lessons prompt: ' + manager.lessonsPrompt().replace(/\n/g, ' | '));
      const vid = path.join(process.env.CLAUDEHUB_DATA, 'test.mp4');
      require('child_process').execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=8:size=640x360:rate=24', vid], { windowsHide: true });
      log('sheet: ' + await call(st.sid, 'video_sheet', { path: vid }));
      log('verdict: ' + await call(st.sid, 'video_verdict', { path: vid, verdict: 'fix', notes: 'caption in a dark box at 0:04' }) + ' ' + JSON.stringify(manager.verdicts()[vid]));
      log('send to chat: ' + await call(st.sid, 'send', { chat: chat.id, text: 'Remove the dark box behind the caption.' }) + ' -> ' + (sent[1] ? sent[1].p.slice(0, 120) : 'NONE'));
      // the MCP server lists the manager tools only for the Manager
      const cp = require('child_process');
      const list = (role) => new Promise((res) => { const c = cp.spawn(process.execPath, [path.join(__dirname, 'mcp', 'hub-mcp.js')], { env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1', HUB_PORT: String(b.port), HUB_TOKEN: b.token, HUB_PARENT: st.sid, HUB_ROLE: role }), windowsHide: true }); let o = ''; c.stdout.on('data', (d) => { o += d; if (o.includes('"id":2')) { c.kill(); res(JSON.parse(o.trim().split('\n').pop()).result.tools.map((t) => t.name).join(',')); } }); c.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n' + JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n'); });
      log('mcp tools (manager): ' + await list('manager')); log('mcp tools (chat): ' + await list(''));
      await js(`openSession(null); document.getElementById('btnSlots').click()`); await sleep(2500); await js(`slotRender()`); await sleep(1500);
      log('manager bar: ' + await js(`(document.querySelector('.mgbar')||{}).innerText`));
      await shot('manager');
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_SCHED) { // scheduling: tools over the bridge, next-run maths, a due task fires, the view
      const sent = []; runner.send = async (sid, p, o) => { sent.push({ title: (store.session(sid) || {}).title, p: p.slice(0, 60), auto: o && o.auto }); return {}; };
      const http = require('http'); const b = runner.bridge;
      const parent = runner.createSession({ title: 'Asker chat' }); parent.started = true; parent.cliSessionId = store.uid();
      const call = (op, args) => new Promise((res) => { const body = JSON.stringify({ parent: parent.id, op, args }); const r = http.request({ host: '127.0.0.1', port: b.port, path: '/schedule', method: 'POST', headers: { 'Content-Type': 'application/json', 'x-hub-token': b.token, 'Content-Length': Buffer.byteLength(body) } }, (rs) => { let o = ''; rs.on('data', (d) => (o += d)); rs.on('end', () => res(JSON.parse(o))); }); r.end(body); });
      const soon = new Date(Date.now() + 2000); const pad = (n) => String(n).padStart(2, '0'); const local = `${soon.getFullYear()}-${pad(soon.getMonth() + 1)}-${pad(soon.getDate())}T${pad(soon.getHours())}:${pad(soon.getMinutes())}:${pad(soon.getSeconds())}`;
      const a = await call('add', { title: 'Weekday queue check', prompt: 'Check the Unreal queue and report.', schedule: { kind: 'daily', time: '09:00', days: ['mon', 'tue', 'wed', 'thu', 'fri'] } });
      log('daily: ' + a.when + ' | next ' + a.next + ' | ' + new Date(a.next ? Date.parse(new Date().toDateString()) : 0).getTime());
      const e = await call('add', { prompt: 'every two hours', schedule: { kind: 'every', minutes: 120 } }); log('every: ' + e.when + ' | next ' + e.next);
      const o = await call('add', { title: 'Fire soon', prompt: 'Run the thing now', schedule: { kind: 'once', at: local } }); log('once: ' + o.when + ' | next ' + o.next);
      log('bad time: ' + JSON.stringify(await call('add', { prompt: 'x', schedule: { kind: 'daily', time: '25:99' } })));
      log('past: ' + JSON.stringify(await call('add', { prompt: 'x', schedule: { kind: 'once', at: '2020-01-01T10:00' } })));
      await sleep(3000); await scheduler.tick();
      log('fired: ' + JSON.stringify(sent));
      const l = await call('list', {}); log('list: ' + l.tasks.map((t) => t.title + (t.enabled ? '' : ' (done)')).join(', '));
      const nr = scheduler.nextRun({ kind: 'daily', time: '09:00', days: [1, 2, 3, 4, 5] }, new Date('2026-12-18T10:00:00').getTime()); log('Fri 10:00 -> next weekday 09:00 is: ' + new Date(nr).toString().slice(0, 21));
      await js(`setView('sched')`); await sleep(1500);
      log('view: ' + (await js(`document.getElementById('view-sched').innerText`)).replace(/\n+/g, ' | ').slice(0, 500));
      await shot('sched'); log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_WRAP) { // a long message with unbroken paths plus a video must wrap inside the pane
      win.setSize(1350, 1400); await sleep(500);
      const a = runner.createSession({ title: 'Wrap test' }); a.started = true; a.cliSessionId = store.uid();
      const long = 'Claude Hub report: 3 things need attention.\n1. [video] New finished video: F:\\\\Trailer\\\\Demo_01\\\\Exports\\\\Demo_Tutorial_4K.mp4 {"owner":"demo-5","project":"l:\\\\projects\\\\mygame\\\\mygame.uproject","why":"' + 'x'.repeat(400) + '"}\n2. [unreal] demo-2 has waited 150 min for Unreal.';
      store.appendEvent(a.id, { k: 'user', text: long, t: Date.now() }); pushState(); await sleep(400);
      await js(`openSession(${JSON.stringify(a.id)}); document.getElementById('btnSlots').click()`); await sleep(2500);
      log('overflow: ' + await js(`(()=>{const t=document.getElementById('transcript');const b=document.querySelector('.msg.user .bub');const r=b.getBoundingClientRect();const tr=t.getBoundingClientRect();return JSON.stringify({bubLeft:Math.round(r.left),bubRight:Math.round(r.right),paneLeft:Math.round(tr.left),paneRight:Math.round(tr.right),scrollW:t.scrollWidth,clientW:t.clientWidth})})()`));
      await shot('wrap'); log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_AUTOCONT) { // auto-continue: background work and priority chats wake up, others do not
      const sent = []; runner.send = async (sid, p, o) => { sent.push([store.session(sid).title, o.auto]); };
      const mk = (title, extra) => { const x = runner.createSession({ title }); Object.assign(x, { started: true, cliSessionId: store.uid() }, extra); return x; };
      const bg = mk('bg chat'); store.appendEvent(bg.id, { k: 'user', text: 'go' }); store.appendEvent(bg.id, { k: 'tool', id: 't1', name: 'Monitor', input: {} }); store.appendEvent(bg.id, { k: 'result', ok: true, text: 'Still running.' });
      runner.noteTurnEnd(bg, false); bg.turnEndAt = Date.now() - 11 * 60e3;
      const pr = mk('prio chat', { priority: true, turnEndAt: Date.now() - 4 * 60e3 });
      const dn = mk('prio done', { priority: true }); store.appendEvent(dn.id, { k: 'user', text: 'go' }); store.appendEvent(dn.id, { k: 'result', ok: true, text: 'Finished.\nALL DONE' }); runner.noteTurnEnd(dn, false); dn.turnEndAt = Date.now() - 9 * 60e3;
      const ask = mk('prio asking', { priority: true }); store.appendEvent(ask.id, { k: 'user', text: 'go' }); store.appendEvent(ask.id, { k: 'result', ok: true, text: 'Which one do you want?' }); runner.noteTurnEnd(ask, false); ask.turnEndAt = Date.now() - 9 * 60e3;
      const st = mk('prio stopped', { priority: true }); runner.noteTurnEnd(st, true); st.turnEndAt = Date.now() - 9 * 60e3;
      const plain = mk('plain idle', { turnEndAt: Date.now() - 60 * 60e3 });
      runner.autoContinueTick(); log('woken: ' + JSON.stringify(sent)); sent.length = 0;
      runner.autoContinueTick(); log('second tick (no repeats while waiting): ' + JSON.stringify(sent));
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_PRIO) { // priority marks a chat and lands in the slot's priority file
      const a = runner.createSession({ title: 'Rigging test' }); a.cliSessionId = 'aaaaaaaa-1111-2222-3333-444444444444'; a.started = true;
      const b = runner.createSession({ title: 'Other chat' }); pushState(); await sleep(500);
      await js(`hub.sessionSet(${JSON.stringify(a.id)}, { priority: true })`); await sleep(800);
      const f = path.join(process.env.CLAUDEHUB_SLOTDIR, 'state', 'slot-priority.json');
      log('file: ' + fs.readFileSync(f, 'utf8').replace(/\s+/g, ' '));
      log('badge rows: ' + await js("[...document.querySelectorAll('.srow')].filter(r=>r.querySelector('.priob')).map(r=>r.querySelector('.ttl').textContent).join(',')"));
      await js(`openSession(${JSON.stringify(a.id)})`); await sleep(600);
      log('continue shown (idle, started): ' + await js("!$('contBar').hidden + ' ' + $('btnCont').textContent"));
      b.started = true; b.status = 'running'; pushState(); await js(`openSession(${JSON.stringify(b.id)})`); await sleep(600);
      log('continue shown (running): ' + await js("!$('contBar').hidden"));
      await js(`openSession(${JSON.stringify(a.id)})`); await sleep(400);
      await shot('prio');
      await js(`hub.sessionSet(${JSON.stringify(a.id)}, { priority: false })`); await sleep(800);
      log('after off: ' + fs.readFileSync(f, 'utf8').replace(/\s+/g, ' '));
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_PINMEM) { // memory pin works, Review opens from the last scan
      await sleep(12000);
      const f = path.join(app.getPath('appData'), 'ClaudeHub', 'startup.log');
      log('pin: ' + (fs.readFileSync(f, 'utf8').split('\n').filter((l) => l.includes('pin memory')).pop() || 'none'));
      const pids = app.getAppMetrics().filter((m) => ['Browser', 'Tab', 'GPU'].includes(m.type)).map((m) => m.pid).join(',');
      log('pids: ' + pids);
      let t = Date.now(); await js("$('btnReview').click()"); await sleep(300);
      log('review after 300ms: ' + await js("$('rvStats').textContent") + ' | groups=' + await js("document.querySelectorAll('.rv-group').length"));
      await sleep(15000); log('review after scan: ' + await js("$('rvStats').textContent") + ' | missing notes=' + await js("[...document.querySelectorAll('.gmiss')].map(e=>e.textContent).join(' / ')"));
      await shot('review');
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_OUTSIDE) { // a copy of the chat running elsewhere is stopped; the desktop copy is kept in step
      const id = process.env.CLAUDEHUB_SELFTEST_OUTSIDE; // the test started a fake claude.exe with --resume=<id>
      const s = runner.createSession({ title: 'Outside test' }); s.cliSessionId = id; log('session made');
      const bl = (await runner.listClaudeProcs()).filter((x) => (x.CommandLine || '').includes(id)); const before = bl.length; log('fake proc: ' + JSON.stringify(bl) + ' hub pid ' + process.pid);
      const hits = await runner.stopOutsideCopies(s, [id]); await sleep(800);
      const after = (await runner.listClaudeProcs()).filter((x) => (x.CommandLine || '').includes(id)).length;
      log(`outside copies before=${before} stopped=${hits.length} after=${after}`);
      log('notice: ' + (store.readEvents(s.id, 10).find((e) => e.k === 'notice') || {}).text);
      // sync: account dir holds the newer transcript, ~/.claude (USERPROFILE points at scratch) the stale one
      const T = path.join(process.env.CLAUDEHUB_DATA, 'fakehome'), acctDir = path.join(T, 'acctX'), sub = 'D--proj';
      fs.mkdirSync(path.join(acctDir, 'projects', sub), { recursive: true }); fs.mkdirSync(path.join(T, '.claude', 'projects', sub), { recursive: true });
      fs.writeFileSync(path.join(acctDir, 'projects', sub, id + '.jsonl'), 'old\nnew turn on account X\n');
      const home = path.join(T, '.claude', 'projects', sub, id + '.jsonl'); fs.writeFileSync(home, 'old\n');
      await runner.syncHomeCopy(s, { configDir: acctDir }, path.join(T, '.claude'));
      log('desktop copy now: ' + JSON.stringify(fs.readFileSync(home, 'utf8')) + ' backup=' + fs.existsSync(home + '.hubbak'));
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_PIN) { // pin, sort and group the sidebar
      const now = Date.now(), mk = (title, status, ago, extra) => { const s = { id: store.uid(), title, started: true, turns: 1, status, kind: 'chat', createdAt: now - ago * 2, updatedAt: now - ago, ...extra }; store.state.sessions.push(s); return s; };
      mk('Old idle chat', 'idle', 9e6); mk('Recently finished', 'idle', 6e4); const run = mk('Running render', 'running', 5e6);
      mk('Needs an answer', 'idle', 8e6, { asking: { text: 'Which camera?' } }); mk('Failed build', 'error', 3e5); const pin = mk('Pinned notes', 'idle', 9.5e6);
      pushState(); await sleep(600);
      const order = () => js("[...document.querySelectorAll('#tree .sec, #tree .srow')].map(e=>e.classList.contains('sec')?'['+e.textContent.trim()+']':e.querySelector('.ttl').textContent).join(' | ')");
      log('active first: ' + await order());
      await js(`togglePin(${JSON.stringify(pin.id)})`); await sleep(500);
      log('after pin: ' + await order() + ' / stored pinned=' + !!store.session(pin.id).pinned);
      await shot('p-active');
      await js("$('btnSort').click()"); await sleep(300); await shot('p-menu');
      await js("document.querySelector('.sortmenu button[data-k=group][data-v=status]').click()"); await sleep(300);
      log('by status: ' + await order()); await shot('p-status');
      await js("$('btnSort').click()"); await sleep(200); await js("document.querySelector('.sortmenu button[data-k=sort][data-v=name]').click()"); await sleep(200);
      await js("$('btnSort').click()"); await sleep(200); await js("document.querySelector('.sortmenu button[data-k=group][data-v=none]').click()"); await sleep(300);
      log('name, no groups: ' + await order());
      await js(`hub.sessionSet; togglePin(${JSON.stringify(pin.id)})`); await sleep(500);
      log('unpinned: ' + await order() + ' / stored pinned=' + !!store.session(pin.id).pinned);
      await js("localStorage.removeItem('treeView')");
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_SCROLL) { // scrolling up while a reply streams must not be pulled back down
      const sid = store.uid();
      store.state.sessions.push({ id: sid, title: 'Scroll test', started: true, turns: 1, status: 'running', kind: 'chat', createdAt: Date.now(), updatedAt: Date.now() });
      for (let i = 0; i < 40; i++) store.appendEvent(sid, { k: i % 2 ? 'text' : 'user', text: 'Line ' + i + '\n\n' + 'word '.repeat(60) });
      pushState(); await sleep(600);
      await js(`openSession(${JSON.stringify(sid)})`); await sleep(1000);
      const pos = () => js("(()=>{const t=$('transcript');return Math.round(t.scrollHeight-t.scrollTop-t.clientHeight)})()");
      log('opened: distance from bottom=' + await pos());
      await js("(()=>{const t=$('transcript');t.dispatchEvent(new WheelEvent('wheel',{deltaY:-100,bubbles:true}));t.scrollTop-=100})()"); await sleep(200);
      const before = await js("$('transcript').scrollTop");
      for (let i = 0; i < 5; i++) { runner.emitEv(sid, { k: 'text', text: 'streamed ' + i + ' ' + 'more '.repeat(40) }); await sleep(250); }
      log('after scrolling up 100px and 5 new messages: scrollTop ' + before + ' -> ' + await js("$('transcript').scrollTop") + ' (should be equal), distance=' + await pos());
      await js("(()=>{const t=$('transcript');t.scrollTop=t.scrollHeight;t.dispatchEvent(new Event('scroll'))})()"); await sleep(200);
      for (let i = 0; i < 3; i++) { runner.emitEv(sid, { k: 'text', text: 'again ' + i + ' ' + 'more '.repeat(40) }); await sleep(250); }
      log('back at bottom, 3 more messages: distance=' + await pos() + ' (should be ~0)');
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_RUNNING) { // Running view: Stop and Pause on chats whose turn left real processes behind
      const pt = require('./engine/proctrack'); const cp = require('child_process');
      const mk = (title) => { const id = store.uid(); store.state.sessions.push({ id, title, accountId: (store.state.accounts[0] || {}).id, started: true, turns: 1, status: 'running', kind: 'chat', cliSessionId: 'selftest-' + id, createdAt: Date.now(), updatedAt: Date.now(), turnBy: 'you', turnStartAt: Date.now() }); return id; };
      const ids = [mk('Stop test: render with orphans'), mk('Pause test: waiting for Unreal')];
      const PS = "Start-Process ping -ArgumentList '-n','600','127.0.0.1' -WindowStyle Hidden; Start-Process powershell -ArgumentList '-NoProfile','-Command','Start-Sleep 600' -WindowStyle Hidden; Start-Sleep 600";
      for (const sid of ids) {
        const p = cp.spawn('powershell.exe', ['-NoProfile', '-Command', PS], { windowsHide: true, stdio: 'ignore' });
        runner.procs.set(sid, p); pt.track('hub:' + sid, p.pid, { sid });
        p.on('exit', () => { runner.procs.delete(sid); const x = store.session(sid); if (x) { x.status = 'idle'; } runner.emit('state'); });
      }
      store.save(); pushState(); await sleep(4000);
      await js("$('btnRunning').click()"); await sleep(2500);
      log('rows: ' + await js("[...document.querySelectorAll('.runrow')].map(r=>r.dataset.id+' = '+r.innerText.replace(/\\s+/g,' ')).join('\\n')"));
      log('badge: ' + await js("$('runCount').textContent"));
      await shot('r-before');
      const row = (sid) => `document.querySelector('.runrow[data-id="hub:${sid}"]')`;
      const waitFor = async (cond, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(cond)) return Date.now() - t0; await sleep(100); } return -1; };
      const before0 = pt.live('hub:' + ids[0]).map((x) => x.name).join(',');
      let t0 = Date.now();
      await js(`${row(ids[0])}.querySelector('[data-run=stop]').click()`);
      await sleep(150); await shot('r-stopping');
      const goneMs = await waitFor(`!${row(ids[0])}`);
      log(`STOP: processes before: ${before0}; row gone from Running after ${goneMs} ms (click to UI ${goneMs < 0 ? 'NOT updated' : 'updated'}); left: ${pt.live('hub:' + ids[0]).map((x) => x.name).join(',') || 'none'}; total ${Date.now() - t0} ms`);
      const before1 = pt.live('hub:' + ids[1]).map((x) => x.name).join(',');
      t0 = Date.now();
      await js(`${row(ids[1])}.querySelector('[data-run=pause]').click()`);
      const pausedMs = await waitFor(`(${row(ids[1])}||{}).innerText && /paused/.test(${row(ids[1])}.innerText) && !!${row(ids[1])}.querySelector('[data-run=resume]')`);
      log(`PAUSE: processes before: ${before1}; row shows paused + Resume after ${pausedMs} ms; left: ${pt.live('hub:' + ids[1]).map((x) => x.name).join(',') || 'none'}; flags ${JSON.stringify((({ paused, userStopped, status }) => ({ paused, userStopped, status }))(store.session(ids[1])))}`);
      await shot('r-after');
      log('chat notice: ' + (store.readEvents(ids[0], 50).filter((e) => e.k === 'notice').pop() || {}).text);
      runner.autoContinueTick(); log('auto-continue restarted a stopped chat: ' + ids.some((id) => runner.procs.has(id)));
      await js(`openSession(${JSON.stringify(ids[1])})`); await sleep(800); await shot('r-chat');
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_EVAL) { // debugging aid: run a script file in the page, log what it returns, take one screenshot
      try { log('eval: ' + JSON.stringify(await js(fs.readFileSync(process.env.CLAUDEHUB_SELFTEST_EVAL, 'utf8')))); } catch (e) { log('eval failed: ' + (e.message || e)); }
      await sleep(400); await shot('eval'); log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_PINDRAG) { // drag a pinned chat into a section: it leaves Pinned and shows in the section
      const mk = (title, o) => { const s = runner.createSession({ title, accountMode: 'auto', cwd: store.SCRATCH }); Object.assign(s, { started: true, cliSessionId: store.uid(), status: 'idle', turnEndAt: Date.now() - 60e3 }, o); return s; };
      const sec = store.uid(), sec2 = store.uid(); store.state.sections = [{ id: sec, name: 'Brand Collab' }, { id: sec2, name: 'Videos' }];
      mk('Plain chat'); mk('Pinned video A', { pinned: true }); mk('Pinned stale B', { pinned: true, sectionId: sec }); mk('Pinned menu C', { pinned: true }); mk('Other pinned', { pinned: true });
      store.save(); pushState(); await sleep(2500); await js("openSession(null); renderTree(); 1"); await sleep(800);
      const where = (title) => js(`(()=>{const s=S.sessions.find(x=>x.title===${JSON.stringify(title)}); const r=[...document.querySelectorAll('#tree .srow')].find(x=>x.dataset.sid===s.id); let h=r; while(h&&!h.classList.contains('sec')) h=h.previousElementSibling; return (h?h.innerText.trim().split(String.fromCharCode(10))[0]:'none')+' | pinned='+!!s.pinned})()`);
      const drag = (title, sel) => js(`(()=>{const s=S.sessions.find(x=>x.title===${JSON.stringify(title)}); const r=[...document.querySelectorAll('#tree .srow')].find(x=>x.dataset.sid===s.id); const t=document.querySelector(${JSON.stringify(sel)}); if(!r||!t) return 'missing '+!!r+' '+!!t; const dt=new DataTransfer(); const b=t.getBoundingClientRect(), o={bubbles:true,cancelable:true,dataTransfer:dt,clientX:b.left+20,clientY:b.top+b.height/2};
        r.dispatchEvent(new DragEvent('dragstart',o)); const ov=new DragEvent('dragover',o); t.dispatchEvent(ov); const lit=t.classList.contains('droptgt'); const d=new DragEvent('drop',o); t.dispatchEvent(d); r.dispatchEvent(new DragEvent('dragend',o)); return 'highlight='+lit+' accepted='+d.defaultPrevented})()`);
      log('before: A in ' + await where('Pinned video A') + ' ; B in ' + await where('Pinned stale B'));
      await shot('pd-before');
      log('drag A onto the empty "Videos" section line: ' + await drag('Pinned video A', '.secempty[data-usec="' + sec2 + '"]')); await sleep(1500);
      log('  A now in ' + await where('Pinned video A'));
      log('drag B (pinned, already marked Brand Collab) onto the Brand Collab header: ' + await drag('Pinned stale B', '.sec.usec[data-usec="' + sec + '"]')); await sleep(1500);
      log('  B now in ' + await where('Pinned stale B'));
      await js(`moveTo([S.sessions.find(x=>x.title==='Pinned menu C').id], ${JSON.stringify(sec)}); 1`); await sleep(1500);
      log('menu Move to section for C: C now in ' + await where('Pinned menu C') + ' ; untouched: ' + await where('Other pinned'));
      log('toast: ' + await js("[...document.querySelectorAll('.toast')].map(x=>x.innerText.replace(/\\n/g,' ')).slice(-1)[0]||''"));
      log('saved: ' + ['Pinned video A', 'Pinned stale B', 'Pinned menu C'].map((n) => { const s = store.state.sessions.find((x) => x.title === n); return n.split(' ').pop() + ' pinned=' + !!s.pinned + ' sec=' + (s.sectionId === sec ? 'Brand' : s.sectionId === sec2 ? 'Videos' : s.sectionId); }).join(', '));
      await shot('pd-after');
      await js(`(()=>{const s=S.sessions.find(x=>x.title==='Pinned video A'); const r=[...document.querySelectorAll('#tree .srow')].find(x=>x.dataset.sid===s.id); const b=r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:b.left+40,clientY:b.top+8})); return 1})()`); await sleep(800);
      log('right-click A: ' + await js("[...document.querySelectorAll('.wmenu button')].map(x=>x.innerText.trim()).filter(x=>/section|Remove from/i.test(x)).join(' / ')"));
      await shot('pd-menu');
      await js("(()=>{const b=[...document.querySelectorAll('.wmenu button')].find(x=>/^Remove from/.test(x.innerText.trim())); if(b) b.click(); return 1})()"); await sleep(1500);
      log('after Remove from section: A in ' + await where('Pinned video A') + ' ; saved sec=' + (store.state.sessions.find((x) => x.title === 'Pinned video A').sectionId || 'none'));
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_MIC) { // right-click the mic: which microphone, and choosing one
      await sleep(2500); await js("openSession(null); 1");
      await js("(()=>{const b=$('btnMic').getBoundingClientRect(); $('btnMic').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:b.left+10,clientY:b.top+10})); return 1})()"); await sleep(2500);
      log('menu: ' + await js("[...document.querySelectorAll('.wmenu')].map(m=>m.innerText.replace(/\\n+/g,' / ')).join(' || ')"));
      await shot('mic-menu');
      await js("(()=>{const b=[...document.querySelectorAll('.wmenu button')].filter(x=>!/Windows default/.test(x.innerText))[0]; if(b) b.click(); return 1})()"); await sleep(1200);
      log('picked: ' + await js("localStorage.getItem('micId') ? 'a specific mic' : 'default'") + ' | button tooltip: ' + await js("$('btnMic').title.replace(/\\n/g,' / ')"));
      await js("localStorage.removeItem('micId'); 1");
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_TREE) { // a copy of a real chat list: every grouping, any chat or name shown twice
      runner.send = async () => ({}); scheduler.start(runner);
      const before = store.state.sessions.length, n = scheduler.tidyAll();
      for (const x of scheduler.list().tasks.filter((x) => x.chatSid)) log(`task "${x.title}": one chat, ${store.state.sessions.filter((s) => s.title === x.title).length} with that name left, its transcript now ${store.readEvents(x.chatSid, 99999).length} events (${store.readEvents(x.chatSid, 99999).filter((e) => e.k === 'notice' && /^Earlier run/.test(e.text)).length} earlier runs)`);
      log(`merged ${n} run chats: ${before} -> ${store.state.sessions.length} chats`); pushState();
      await sleep(1500); await js("openSession(null); 1");
      for (const g of ['status', 'folder', 'none']) {
        await js(`VIEW.group=${JSON.stringify(g)}; collapsed.clear(); collapsed.add('s:arch+'); renderTree(); 1`); await sleep(500);
        const r = JSON.parse(await js(`JSON.stringify((()=>{const out=[];let sec='';for(const el of document.querySelectorAll('#tree > *')){if(el.classList.contains('sec'))sec=el.innerText.replace(/\\s+/g,' ').trim();else if(el.classList.contains('srow'))out.push({sec,sid:el.dataset.sid,t:(el.querySelector('.ttl')||el).innerText.trim(),dup:el.classList.contains('dup'),child:el.classList.contains('child'),st:(el.querySelector('.st')||{}).className})}return out})())`));
        const bySid = {}, byT = {}; r.forEach((x) => { (bySid[x.sid] = bySid[x.sid] || []).push(x.sec); (byT[x.t] = byT[x.t] || []).push(x.sec + (x.child ? ' (under a chat)' : '') + ' ' + x.st); });
        log(`== ${g}: ${r.length} rows | sections: ` + [...new Set(r.map((x) => x.sec))].join(' / '));
        Object.entries(bySid).filter(([, v]) => v.length > 1).forEach(([k, v]) => log(`  same chat twice: ${(store.session(k) || {}).title} -> ${v.join(' + ')}`));
        Object.entries(byT).filter(([, v]) => v.length > 1).forEach(([k, v]) => log(`  same name ${v.length}x: ${k.slice(0, 50)} -> ${v.join(' + ')}`));
        log('  folded as earlier: ' + await js("Object.keys(TWIN).map(id=>sess(id).title.slice(0,40)+' under '+(sess(TWIN[id]).status)).join(' | ')"));
        if (g === 'status') { await js("document.querySelector('#tree').style.overflow='visible'; 1"); win.setSize(1440, 2600); await sleep(800); await shot('tree-status'); win.setSize(1440, 900); }
      }
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_SECTNEW) { // + for a section, a chat button and a folder on every section
      const dir = path.join(store.DIR, 'GameA'); fs.mkdirSync(dir, { recursive: true });
      const pid = store.uid(); store.state.projects.push({ id: pid, name: 'GameA', path: dir });
      runner.send = async () => ({});
      const mk = (title, o) => Object.assign(runner.createSession(Object.assign({ title }, o)), { started: true, turnEndAt: Date.now() });
      const old = mk('Older chat', { cwd: store.SCRATCH });
      await js("refreshState().then(() => goHome())"); await sleep(500);
      log('plus with no sections: ' + await js("!!document.querySelector('[data-addsec]')"));
      await js("window.askText = async () => 'My game'; askText = window.askText; document.querySelector('[data-addsec]').click()"); await sleep(900);
      const sec = store.state.sections[0]; log('made: ' + JSON.stringify(sec));
      store.state.sections.push({ id: store.uid(), name: 'No folder section with a rather long name', folderId: null }); pushState(); await sleep(400);
      await js("document.querySelector('.usec [data-uact=\"folder\"]').click()"); await sleep(400); await shot('sectnew-menu');
      log('menu: ' + await js("[...document.querySelectorAll('.wmenu button')].map(x=>x.innerText.trim()).join(' / ')"));
      await js("[...document.querySelectorAll('.wmenu button')].find(x=>x.innerText.trim()==='GameA').click()"); await sleep(700);
      log('folder set: ' + (sec.folderId === pid) + ' projects=' + JSON.stringify(sec.projects));
      await js("document.querySelector('.usec [data-uact=\"chat\"]').click()"); await sleep(500);
      log('new chat: folder=' + (await js("$('selFolder').value") === pid) + ' hint=' + await js("$('input').placeholder"));
      await js("$('input').value='hello there'; submitKey('new')"); await sleep(1200);
      const n = store.state.sessions.find((s) => s.id !== old.id); log('chat filed: section=' + (n.sectionId === sec.id) + ' folder=' + (n.projectId === pid));
      await js("document.querySelectorAll('.usec [data-uact=\"chat\"]')[1].click()"); await sleep(400); log('section without a folder: folder box=' + JSON.stringify(await js("$('selFolder').value")));
      await js("goHome()"); log('plain new chat hint: ' + await js("$('input').placeholder"));
      await js("hub.sessionFolder(" + JSON.stringify(old.id) + ", " + JSON.stringify(pid) + ")"); log('old chat: folder=' + (old.projectId === pid) + ' keeps cwd=' + (old.cwd === store.SCRATCH) + ' access=' + JSON.stringify(old.addDirs));
      await js("openSession(" + JSON.stringify(old.id) + ")"); await sleep(500); log('folder box usable in a started chat: ' + await js("!$('selFolder').disabled"));
      await js("deleteSoft(" + JSON.stringify(n.id) + "); for (let i = 0; i < 5; i++) toast('other ' + i, 9000)"); await sleep(500); log('undo at top right: ' + await js("(() => { const u = document.querySelector('#toasts .undobar'); if (!u) return 'missing'; const r = u.getBoundingClientRect(); return Math.round(r.right) >= innerWidth - 40 && r.top < 300; })()"));
      await js("document.querySelector('[data-eff=low]').click(); $('btnUltra').click()"); await sleep(700); log('ultra saved: ' + old.ultracode + ' effort list: ' + await js("[...document.querySelectorAll('[data-eff]')].map(o=>o.dataset.eff).join()") + ' opts=' + await js("JSON.stringify(composerOpts())"));
      await shot('sectnew'); app.exit(0); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_SECT) { // one chat per repeating task, Archive, your own sections, Ctrl/Shift + click
      let sent = []; runner.send = async (sid, p) => { sent.push((store.session(sid) || {}).title); return {}; };
      scheduler.start(runner);
      const mk = (title, o) => { const s = runner.createSession({ title, accountMode: 'auto', cwd: store.SCRATCH }); Object.assign(s, { started: true, cliSessionId: store.uid(), status: 'idle', turnEndAt: Date.now() - 60e3 }, o); return s; };
      ['Brand video', 'Game trailer', 'Website audit', 'Tutorial 5 script', 'Fix the landing page'].forEach((x) => mk(x));
      const task = scheduler.add({ title: 'Uploader keep-alive', prompt: 'check the uploader', schedule: { kind: 'every', minutes: 60 } });
      const T0 = scheduler.list().tasks.find((x) => x.title === 'Uploader keep-alive');
      const runs = [0, 1, 2, 3, 4].map((i) => mk('Uploader keep-alive', { createdAt: Date.now() + i * 1000, turnBy: 'Schedule' }));
      const same = () => store.state.sessions.filter((s) => s.title === 'Uploader keep-alive');
      const moved = scheduler.tidyAll();
      log(`fold: ${runs.length} run chats -> archived ${moved}, shown ${same().filter((s) => !s.archived).length}, kept the newest=${!runs[4].archived}`);
      await scheduler.runNow(T0.id);
      log(`next run: chats with that name ${same().length} (no new one), ran in the kept chat=${sent[0] === 'Uploader keep-alive'}, fresh conversation=${!runs[4].started && !runs[4].cliSessionId}, notice=${((store.readEvents(runs[4].id, 5).find((e) => e.k === 'notice' && /New run/.test(e.text)) || {}).text || 'none').slice(0, 40)}`);
      runs[4].status = 'running'; sent = []; await scheduler.runNow(T0.id); runs[4].status = 'idle';
      log(`run while the previous one still works: skipped=${!sent.length}, chats ${same().length}`);
      const nh = require('./engine/nighthold'); runs[4].started = true; runs[4].cliSessionId = 'x';
      log(`morning resume skips scheduled/archived chats: ${!nh.candidates(runner, Date.now()).some((s) => s.title === 'Uploader keep-alive')} | auto-continue skips archived: ${!runner.wakePlan(Object.assign({}, runs[0], { bgPending: true }))}`);
      pushState(); await sleep(1500);
      await js("openSession(null); renderTree(); 1"); await sleep(600); await shot('sect-1-folded');
      log('list: ' + await js("[...document.querySelectorAll('#tree .sec')].map(x=>x.innerText.replace(/\\s+/g,' ').trim()).join(' | ')") + ' || rows shown ' + await js("document.querySelectorAll('#tree .srow').length"));
      // Ctrl + click two chats, Shift + click a run
      const rowSel = (t) => `[...document.querySelectorAll('#tree .srow')].find(r=>r.innerText.includes(${JSON.stringify(t)}))`;
      const click = (t, mods) => js(`(()=>{const r=${rowSel(t)}; r.dispatchEvent(new MouseEvent('click',Object.assign({bubbles:true},${JSON.stringify(mods)}))); return 1})()`);
      await click('Brand video', { ctrlKey: true }); await click('Game trailer', { ctrlKey: true }); await sleep(300);
      log('ctrl+click: selected ' + await js('MSEL.size') + ' | bar: ' + await js("(document.querySelector('.selbar')||{}).innerText||'none'"));
      await shot('sect-2-selected');
      await js(`(()=>{const r=${rowSel('Game trailer')}; const b=r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:b.left+40,clientY:b.top+10})); return 1})()`); await sleep(300);
      await js("(()=>{const b=[...document.querySelectorAll('.wmenu button')].find(x=>x.innerText.includes('Move to section')); b.dispatchEvent(new MouseEvent('mouseover',{bubbles:true})); return 1})()"); await sleep(400);
      log('right-click on the selection: ' + await js("[...document.querySelectorAll('.wmenu')].map(m=>m.innerText.replace(/\\n+/g,' / ')).join(' || ')"));
      await shot('sect-3-menu');
      // New section with the two chats (the name box answered here)
      await js("(()=>{const b=[...document.querySelectorAll('.wmenu[data-l=\"1\"] button')].find(x=>x.innerText.includes('New section')); b.click(); return 1})()"); await sleep(300);
      log('name box: ' + await js("$('askModal').hidden ? 'not shown' : $('amTitle').textContent"));
      await shot('sect-4-name');
      await js("$('amInput').value='Client videos'; $('amOk').click(); 1"); await sleep(1500);
      const secs = store.state.sections || []; const cv = secs.find((x) => x.name === 'Client videos');
      log(`section made: ${!!cv}, chats in it: ${store.state.sessions.filter((s) => cv && s.sectionId === cv.id).map((s) => s.title).join(', ')} | selection cleared=${await js('MSEL.size===0')}`);
      await js("collapsed.add('s:arch+'); renderTree(); 1"); await sleep(400); await shot('sect-5-section-archive');
      log('list: ' + await js("[...document.querySelectorAll('#tree .sec')].map(x=>x.innerText.replace(/\\s+/g,' ').trim()).join(' | ')"));
      // single chat: right-click -> Move to section -> Client videos
      await js(`(()=>{const r=${rowSel('Website audit')}; const b=r.getBoundingClientRect(); r.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:b.left+40,clientY:b.top+10})); return 1})()`); await sleep(300);
      await js("(()=>{const b=[...document.querySelectorAll('.wmenu button')].find(x=>x.innerText.includes('Move to section')); b.dispatchEvent(new MouseEvent('mouseover',{bubbles:true})); return 1})()"); await sleep(400);
      await shot('sect-6-single-menu');
      await js("(()=>{const b=[...document.querySelectorAll('.wmenu[data-l=\"1\"] button')].find(x=>x.innerText.includes('Client videos')); b.click(); return 1})()"); await sleep(1200);
      log('single move: Website audit in section=' + (store.state.sessions.find((s) => s.title === 'Website audit').sectionId === (cv || {}).id));
      // Shift + click a run, then archive them
      await click('Tutorial 5 script', {}); await sleep(200); await click('Fix the landing page', { shiftKey: true }); await sleep(300);
      log('shift+click: selected ' + await js('MSEL.size'));
      await js("archiveChats([...MSEL], true); 1"); await sleep(1200);
      log('archived by hand: ' + store.state.sessions.filter((s) => s.archived && !/keep-alive/.test(s.title)).map((s) => s.title).join(', '));
      await js("(()=>{const h=document.querySelector('#tree .sec.usec'); const b=h.getBoundingClientRect(); h.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:b.left+60,clientY:b.top+8})); return 1})()"); await sleep(300);
      log('section menu: ' + await js("[...document.querySelectorAll('.wmenu')].map(m=>m.innerText.replace(/\\n+/g,' / ')).join(' || ')"));
      await shot('sect-7-secmenu');
      await js("closeMenus(); 1"); await sleep(200);
      const ex = await js("(()=>{const r=document.querySelector('#tree').getBoundingClientRect(); return [...document.querySelectorAll('#tree .sec, #tree .srow, .selbar')].filter(x=>x.getBoundingClientRect().right>r.right+1).length})()");
      log('clipped rows: ' + ex);
      await js(`(()=>{const id=${JSON.stringify((cv || {}).id)}; return hub.sectionRemove(id)})()`); await sleep(1200);
      log('section removed: chats back=' + !store.state.sessions.some((s) => s.sectionId) + ' sections=' + (store.state.sections || []).length);
      await shot('sect-8-end');
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_LOOP) { // no task loops: quota, backoff, ALL DONE, the Unreal holder; one file per chat; PDF and Word in the side pane
      const share = require('./engine/share'); const T = path.join(process.env.CLAUDEHUB_DATA, 'loop'); fs.mkdirSync(T, { recursive: true });
      const now = () => Date.now(); const M = 60e3; let sent = []; const realSend = runner.send, realRoom = runner.hasRoom;
      runner.send = async (sid, p, o) => { sent.push((store.session(sid) || {}).title); return {}; };
      const mk = (title, o) => { const s = runner.createSession({ title, accountMode: 'auto', cwd: store.SCRATCH }); Object.assign(s, { started: true, cliSessionId: store.uid(), turnEndAt: now() - 11 * M }, o); return s; };
      const only = (list, f) => { const keep = store.state.sessions; store.state.sessions = list; try { return f(); } finally { store.state.sessions = keep; } };
      const A = mk('bg first', { bgPending: true }), B = mk('bg after 2 empty checks', { bgPending: true, idleWakes: 2 }), C = mk('prio', { priority: true }), D = mk('prio finished', { priority: true, autoDone: true }), E = mk('bg 5 empty checks', { bgPending: true, idleWakes: 5 }), F = mk('prio asks', { priority: true, autoAsks: true });
      const all = [A, B, C, D, E, F]; const tick = () => { sent = []; only(all, () => runner.autoContinueTick()); return sent.join(', ') || 'nobody'; };
      runner.hasRoom = () => false; log('loop: no account has quota -> woken: ' + tick());
      runner.hasRoom = () => true; log('loop: quota is back -> woken: ' + tick() + ' | after 5 empty checks stopped=' + !!E.wakeStop + ' notice=' + ((store.readEvents(E.id, 5).find((e) => e.k === 'notice') || {}).text || '').slice(0, 60));
      log('loop: gap before the next check after 0..5 empty ones (min): bg ' + [0, 1, 2, 3, 4].map((n) => (runner.wakePlan({ id: 'x', bgPending: true, idleWakes: n }) || {}).min).join(',') + ' | priority ' + [0, 1, 2, 3, 4].map((n) => (runner.wakePlan({ id: 'x', priority: true, idleWakes: n }) || {}).min).join(','));
      const turn = (s, evs) => { s.autoWoke = true; store.appendEvent(s.id, { k: 'auto', by: 'Auto-continue', text: 'go', t: now() - 60e3 }); evs.forEach((e) => store.appendEvent(s.id, Object.assign({ t: now() }, e))); runner.noteTurnEnd(s, false); return s.idleWakes; };
      const G = mk('counter', {}); G.autoWoke = true;
      store.appendEvent(G.id, { k: 'user', text: 'do it', t: now() - 90e3 });
      const r1 = turn(G, [{ k: 'tool', name: 'Bash', input: { command: 'status' } }, { k: 'result', text: 'still blocked' }]);
      G.limitHit = true; const r2 = turn(G, [{ k: 'result', text: 'limit' }]); G.limitHit = false;
      const r3 = turn(G, [{ k: 'tool', name: 'Edit', input: { file_path: 'a' } }, { k: 'result', text: 'fixed' }]);
      log(`loop: empty checks in a row after a look=${r1}, after a turn that hit the limit=${r2}, after an edit=${r3}`);
      const W = mk('waits for Unreal', { bgPending: true }); const so = runner.slotOf; runner.slotOf = () => ({ state: 'waiting' }); const w0 = !!runner.wakePlan(W); W.idleWakes = 1; const w1 = !!runner.wakePlan(W); runner.slotOf = () => ({ state: 'holding' }); W.idleWakes = 0; const w2 = !!runner.wakePlan(W); runner.slotOf = so;
      log(`loop: waiting for Unreal -> one turn for its other parts=${w0}, then left alone until its turn=${!w1}, holding Unreal is the queue's job=${!w2}`);
      // the Manager may send finished work back once
      manager.start(runner); const H = mk('finished task', { autoDone: true }); const s1 = await manager.op('send', { chat: H.id, text: 'fix the caption' }); H.autoDone = true; const s2 = await manager.op('send', { chat: H.id, text: 'one more thing' });
      log('done: the Manager sends it back once=' + !!s1.ok + ', a second time=' + (s2.error ? 'refused' : 'sent'));
      // automatic messages that are out of date
      const q = mk('stale', {}); runner.slotOf = () => null; q.queue = [{ id: '1', at: now() - 3 * 3600e3, prompt: 'old order', from: 'Manager', opts: { from: 'Manager', auto: true } }, { id: '2', at: now(), prompt: 'Claude Hub autopilot: the slot is yours', from: 'Autopilot', opts: { from: 'Autopilot', auto: true, grant: true } }, { id: '3', at: now() - 5 * 3600e3, prompt: 'my own message', opts: {} }, { id: '4', at: now(), prompt: 'new order', from: 'Manager', opts: { from: 'Manager', auto: true } }];
      runner.dropStale(q); runner.slotOf = so; log('stale: left in the queue=' + q.queue.map((x) => x.prompt).join(' | ') + ' | ' + (store.readEvents(q.id, 5).pop() || {}).text);
      // a chat that has Unreal while none of its turns runs
      const hp = (s, h, room = true, items = [{ state: 'waiting', project: 'x:\\b.uproject' }]) => { const r = slots.holderPlan(Object.assign({ project: 'x:\\a.uproject', since: new Date(now() - 40 * M).toISOString(), state: 'active', wd: { logQuietMin: 9, why: '' } }, h), Object.assign({ turnEndAt: now() - 6 * M }, s), { items }, now(), room); return r.do + (r.why ? ` (${r.why})` : ''); };
      log('holder: idle=' + hp({}, {}) + ' | just granted=' + hp({ turnEndAt: now() - 90 * M }, { state: 'starting', since: new Date(now() - M).toISOString(), wd: {} }) + ' | rendering=' + hp({}, { wd: { logQuietMin: 0 } }) + ' | no quota=' + hp({}, {}, false));
      log('holder: ALL DONE=' + hp({ autoDone: true }, {}) + ' | done, nobody waits=' + hp({ autoDone: true }, {}, true, []) + ' | asks you=' + hp({ autoAsks: true }, {}) + ' | 3 empty turns=' + hp({ idleWakes: 3 }, {}) + ' | 3 empty turns but rendering=' + hp({ idleWakes: 3 }, { wd: { logQuietMin: 1 } }) + ' | you use it=' + hp({ autoDone: true }, { wd: { logQuietMin: 9, why: 'you are working in it' } }));
      log('holder: its own script records (Unreal log 20 min old)=' + hp({ idleWakes: 3 }, { wd: { logQuietMin: 20, script: true } }) + ' | the script hangs (60 min)=' + hp({}, { wd: { logQuietMin: 60, script: true } }));
      { const W1 = mk('left a recording', { turnEndAt: now() - 50 * M }), was = { owner: 'rec', sid: W1.id, seen: now() - M }; const ep = (o, cur, items = [], room = true, run = false) => String(slots.endedPlan(was, cur, Object.assign({}, W1, o), { items }, now(), room, run));
        log('ended: recording over=' + ep({}, null) + ' | next chat has Unreal=' + ep({}, { sid: 'other' }) + ' | no quota=' + ep({}, null, [], false) + ' | still has it=' + ep({}, { sid: W1.id }) + ' | was in its turn=' + ep({ turnEndAt: now() }, null) + ' | replying=' + ep({}, null, [], true, true) + ' | finished=' + ep({ autoDone: true }, null) + ' | you stopped it=' + ep({ userStopped: true }, null) + ' | queued again=' + ep({}, null, [{ hubSid: W1.id, state: 'waiting' }])); }
      // only these chats
      const O1 = mk('Film'), O2 = mk('Showcase'); slots.setOnly([O1.id, 'Showcase']); const pf = () => JSON.parse(fs.readFileSync(path.join(process.env.CLAUDEHUB_SLOTDIR, 'state', 'slot-priority.json'), 'utf8'));
      const o1 = (pf().only || []).map((x) => x.title).join('+'); O1.autoDone = true; slots.writePrio(); const o2 = (pf().only || []).map((x) => x.title).join('+'); O2.userStopped = true; slots.writePrio(); log(`only: first=${o1} | Film finished=${o2} | Showcase stopped by you=${(pf().only || []).length ? 'still on' : 'everyone again'}`); O2.userStopped = false; O1.autoDone = false; slots.setOnly([O1.id, O2.id]);
      // one conversation file
      const id = store.uid(), d1 = path.join(T, 'acctA', 'projects', 'P'), d2 = path.join(T, 'acctB', 'projects', 'P'), d3 = path.join(T, 'home', 'projects', 'P'); for (const d of [d1, d2, d3]) fs.mkdirSync(d, { recursive: true });
      const body = Array.from({ length: 4000 }, (_, i) => JSON.stringify({ uuid: store.uid(), n: i, text: 'x'.repeat(60) })).join('\n') + '\n'; const f1 = path.join(d1, id + '.jsonl'), f2 = path.join(d2, id + '.jsonl'), f3 = path.join(d3, id + '.jsonl');
      fs.writeFileSync(f1, body); fs.writeFileSync(f2, body.slice(0, 200000)); fs.writeFileSync(f3, body.slice(0, 100000) + '{"own":"line"}\n');
      const dd = await share.dedupe([path.join(T, 'acctA'), path.join(T, 'acctB'), path.join(T, 'home')]); fs.appendFileSync(f2, '{"new":1}\n');
      log(`share: older copy became a link=${share.same(f1, f2)}, a copy with its own lines untouched=${!share.same(f1, f3)} freed=${dd.freed} kept=${dd.kept} | a line added through one is in both=${fs.readFileSync(f1, 'utf8').endsWith('{"new":1}\n')}`);
      const sh = mk('sync', { cliSessionId: id }); const lp = runner.listClaudeProcs; runner.listClaudeProcs = async () => []; await runner.syncHomeCopy(sh, { configDir: path.join(T, 'acctA') }, path.join(T, 'home')); runner.listClaudeProcs = lp;
      log(`share: end of a turn -> desktop copy is the same file=${share.same(f1, f3)}, its own version kept=${fs.existsSync(f3 + '.hubbak')}`);
      const c2 = runner.copyTranscript({ configDir: path.join(T, 'acctA') }, { configDir: path.join(T, 'acctC') }, id, null); log('share: moving to another account copies nothing=' + (!!c2 && share.same(f1, path.join(T, 'acctC', 'projects', 'P', id + '.jsonl'))));
      const dk = require('./engine/disk'); const dn = []; dk.check((n) => dn.push(n.title), { gb: 120 }); dk.check((n) => dn.push(n.title), { gb: 14 }); dk.check((n) => dn.push(n.title), { gb: 13 }); dk.check((n) => dn.push(n.title), { gb: 3.7 }); log('disk: ' + dn.join(' | ') + ' | free now ' + dk.free('C:\\'));
      runner.send = realSend; runner.hasRoom = realRoom;

      // documents: a real PDF (made here), a Word file, names without their folder
      const dir = path.join(T, 'Docs and deals', 'Deal one'); fs.mkdirSync(dir, { recursive: true });
      const pw2 = new BrowserWindow({ show: false }); await pw2.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<body style="font:15px Georgia"><h1>Collaboration agreement</h1><p>Between the parties. Read more at <a href="https://example.com/terms">the terms</a>.</p>' + Array.from({ length: 70 }, (_, i) => `<p>${i + 1}. The creator delivers one film and keeps the rights to the source files.</p>`).join('') + '</body>')); fs.writeFileSync(path.join(dir, '1_Agreement_SIGNED.pdf'), await pw2.webContents.printToPDF({ pageSize: 'A4' })); pw2.destroy();
      const Z = require('./renderer/vendor/docx/jszip.min.js'); const z = new Z(); const X = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
      z.file('[Content_Types].xml', X + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
      z.file('_rels/.rels', X + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
      const para = (t, b) => `<w:p><w:r>${b ? '<w:rPr><w:b/><w:sz w:val="36"/></w:rPr>' : ''}<w:t>${t}</w:t></w:r></w:p>`;
      z.file('word/document.xml', X + '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' + para('Invoice for the film', true) + para('One film, delivered in 4K.') + '<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/><w:insideH w:val="single" w:sz="4"/></w:tblBorders></w:tblPr><w:tr><w:tc><w:p><w:r><w:t>Item</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Amount</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>Film</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>100</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' + para('Thank you.') + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/></w:sectPr></w:body></w:document>');
      fs.writeFileSync(path.join(dir, '2_Invoice.docx'), await z.generateAsync({ type: 'nodebuffer' }));
      const ch = mk('Deal papers', {}); runner.emitEv(ch.id, { k: 'user', text: 'Put the papers in order.' }); runner.emitEv(ch.id, { k: 'tool', name: 'Bash', input: { command: `ls "${dir}"` }, id: 't1' });
      runner.emitEv(ch.id, { k: 'text', text: 'Everything is in the folder:\n\n- 1_Agreement_SIGNED.pdf is signed by both sides\n- `2_Invoice.docx` still needs your bank details\n- 3_Missing.pdf has not arrived' }); runner.emitEv(ch.id, { k: 'result', ok: true, text: 'done' });
      store.save(); await js("refreshState().then(() => 1)"); await js(`openSession(${JSON.stringify(ch.id)})`); await sleep(2500);
      log('docs: shown=' + (await js("$('transcript').innerText")).replace(/\s+/g,' ').slice(0,200) + ' | candidates=' + await js("[...document.querySelectorAll('#transcript .fl')].map(e=>e.className+':'+e.textContent).join(', ')") + ' | title=' + await js("$('title').value")); await shot('docs'); log('docs: names found without their folder=' + await js("[...document.querySelectorAll('#transcript .fl.ok')].map(e=>e.textContent).join(', ')") + ' | cards=' + await js("[...document.querySelectorAll('#transcript .dcard b')].map(e=>e.textContent).join(', ')") + ' | not found stays text=' + await js("[...document.querySelectorAll('#transcript .fl.gone')].map(e=>e.textContent).join(', ')"));
      const wait = async (q2, ms = 15000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (await js(q2)) return Date.now() - t0; await sleep(150); } return 'timeout'; };
      await js("document.querySelector('#transcript .fl.ok').click(); 1"); let ms = await wait("!!document.querySelector('.rp-body.pv .pv-page.on canvas') || !!document.querySelector('.pv-page.bad') || !!document.querySelector('.pv-wait button')");
      const tw = await wait("!!document.querySelector('.pv-link') && document.querySelector('.pv-text').textContent.length > 5", 8000); log('pdf: text and links ready after ' + tw + ' ms more | state: ' + await js("JSON.stringify([...document.querySelectorAll('.pv-page')].map(p=>[...p.children].map(c=>c.className||c.tagName).join('+')))")); log('pdf: first page after ' + ms + ' ms | head=' + await js("document.querySelector('.rp-t').innerText.replace(/\\n/g,' · ')") + ' | pages=' + await js("document.querySelectorAll('.pv-page').length") + ' drawn=' + await js("document.querySelectorAll('.pv-page.on').length") + ' | text can be selected=' + await js("(document.querySelector('.pv-text')||{}).textContent.slice(0,40)") + ' | links=' + await js("[...document.querySelectorAll('.pv-link')].map(a=>a.href).join()") + ' | error=' + await js("(document.querySelector('.pv-wait')||document.querySelector('.pv-page.bad')||{}).innerText||'none'"));
      await shot('pdf');
      log('pdf: sideways scrolling needed=' + await js("(b=>b.scrollWidth>b.clientWidth || b.offsetHeight-b.clientHeight>2)(document.querySelector('.rp-body'))")); fs.writeFileSync(`${out}-pdfcanvas.png`, Buffer.from(String(await js("document.querySelector('.pv-page canvas').toDataURL('image/png')")).split(',')[1], 'base64')); log('pdf: ink on the page=' + await js("(()=>{const c=document.querySelector('.pv-page canvas');if(!c)return 0;const d=c.getContext('2d').getImageData(0,0,c.width,Math.min(c.height,600)).data;let n=0;for(let i=0;i<d.length;i+=4)if(d[i]<120)n++;return n})()") + ' dark pixels');
      await js("(document.querySelector('.pv-link')||document.body).click(); 1"); await sleep(200); log('pdf: a link inside opens=' + global.__linkOpened);
      const pw = await js("document.querySelector('.pv-page').clientWidth"); await js("document.querySelector('[data-z=\"1\"]').click(); 1"); await sleep(900); log('pdf: larger ' + pw + ' -> ' + await js("document.querySelector('.pv-page').clientWidth") + ' px, redrawn=' + await js("Math.round(document.querySelector('.pv-page canvas').width/devicePixelRatio)"));
      await js("document.querySelectorAll('#transcript .fl.ok')[1].click(); 1"); ms = await wait("document.querySelector('.rp-body.pv')&&document.querySelector('.rp-body.pv').dataset.ready==='1' || !!document.querySelector('.pv-wait button')"); await sleep(500);
      log('word: shown after ' + ms + ' ms | head=' + await js("document.querySelector('.rp-t').innerText.replace(/\\n/g,' · ')") + ' | text=' + await js("((document.querySelector('.pv-word')||{}).shadowRoot||{querySelector:()=>({})}).querySelector('section.docx').innerText.replace(/\\s+/g,' ').slice(0,80)") + ' | fits=' + await js("document.querySelector('.rp-body').scrollWidth <= document.querySelector('.rp-body').clientWidth + 1"));
      await shot('word');
      for (const [i, f] of (process.env.CLAUDEHUB_SELFTEST_DOCS || '').split('|').filter(Boolean).entries()) { // real files of this PC, looked at only here
        await js(`docPreview(${JSON.stringify(f)}, ${JSON.stringify(ch.id)}); 1`); ms = await wait("document.querySelector('.rp-body.pv')&&document.querySelector('.rp-body.pv').dataset.ready==='1' || !!document.querySelector('.pv-wait button')"); await wait("!!document.querySelector('.pv-page.on') || !!document.querySelector('.pv-word') || !!document.querySelector('.pv-wait button')"); await sleep(900);
        log(`real ${path.basename(f)}: ${ms} ms | ` + await js("document.querySelector('.rp-t small').textContent") + ' | error=' + await js("(document.querySelector('.pv-wait')||{}).innerText||'none'")); await shot('real' + i);
      }
      await js("rightClose(); 1"); log('pane closed=' + await js("$('rightPane').hidden"));
      await js("openSession(null); document.getElementById('btnSlots').click(); 1"); await sleep(2500); await js('slotPoll(true)'); await sleep(2500); log('banner: ' + await js("$('slotBanner').innerText")); await shot('only');
      await js("document.querySelector('#slotBanner .sl-only').click(); 1"); await sleep(2500); log('banner after "Let everyone in": ' + ((store.state.settings.slotOnly || []).length ? 'still on' : 'off'));
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_UI2) { // the slimmer shell and its features: screenshots of every view plus engine checks (no Claude turns)
      // GPT pictures: a stand-in for codex.exe and a scratch Codex home, set before the picture module loads (the real account is never touched)
      const CX = path.join(store.DIR, 'codex'); fs.mkdirSync(CX, { recursive: true });
      fs.writeFileSync(path.join(CX, 'auth.json'), JSON.stringify({ tokens: { access_token: 'selftest' } }));
      fs.writeFileSync(path.join(CX, 'config.toml'), '[mcp_servers.blender]\ncommand = "x"\n\n[mcp_servers."odd name"]\ncommand = "y"\n');
      fs.writeFileSync(path.join(CX, 'stub.js'), `const fs=require('fs'),path=require('path');let inp='';process.stdin.on('data',(d)=>{inp+=d;}).on('end',()=>{const out=(o)=>process.stdout.write(JSON.stringify(o)+'\\n');const H=process.env.CODEX_HOME;
        fs.writeFileSync(path.join(H,'last-run.json'),JSON.stringify({argv:process.argv.slice(2),inp,at:Date.now()}));
        if(/LIMIT/.test(inp)){const m="You've hit your usage limit. Visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 22nd, 2026 7:44 AM.";out({type:'error',message:m});out({type:'turn.failed',error:{message:m}});return;}
        const t='t'+Date.now();out({type:'thread.started',thread_id:t});const d=path.join(H,'generated_images',t);fs.mkdirSync(d,{recursive:true});fs.writeFileSync(path.join(d,'img.png'),fs.readFileSync(process.env.STUB_PNG));
        out({type:'item.completed',item:{id:'i1',type:'agent_message',text:'A mug on a desk in morning light.'}});out({type:'turn.completed'});});`);
      const PNG = path.join(__dirname, '..', 'assets', 'icon.png');
      Object.assign(process.env, { CODEX_HOME: CX, CLAUDEHUB_CODEX: process.execPath, CLAUDEHUB_CODEX_PRE: JSON.stringify([path.join(CX, 'stub.js')]), ELECTRON_RUN_AS_NODE: '1', STUB_PNG: PNG, CLAUDEHUB_NO_WISP: '1' });
      const snap = async (n) => { await js('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(1))))'); await sleep(120); await shot(n); }; // a hidden window can hand back the frame before the last change
      const A = store.state.accounts; const aid = (i) => (A[i % Math.max(1, A.length)] || {}).id;
      const proj = path.join(store.DIR, 'proj', 'TrailerKit'); fs.mkdirSync(path.join(proj, 'src'), { recursive: true }); fs.mkdirSync(path.join(proj, 'notes'), { recursive: true });
      const OLD = "const cap = { font: 'Inter', weight: 500 };\nconst safe = 0.05;";
      const NEW = "const cap = { font: 'Inter', weight: 800 };\nconst safe = 0.08;\nconst shadow = '0 2px 12px rgba(0,0,0,.45)';";
      const caps = path.join(proj, 'src', 'caps.js');
      fs.writeFileSync(caps, `// captions\n${NEW}\nmodule.exports = { cap, safe, shadow };\n`);
      fs.writeFileSync(path.join(proj, 'src', 'render.js'), 'module.exports = (frames) => frames.map(draw);\n'); fs.writeFileSync(path.join(proj, 'README.md'), '# TrailerKit\n');
      const pid = store.uid(), pid2 = store.uid();
      store.state.projects.push({ id: pid, name: 'TrailerKit', path: proj }, { id: pid2, name: 'Website', path: path.join(store.DIR, 'proj') });
      const mk = (title, o) => { const s = Object.assign({ id: store.uid(), title, accountId: aid(0), started: true, turns: 2, status: 'idle', kind: 'chat', createdAt: Date.now() - 3600e3, updatedAt: Date.now() - 90e3 }, o); store.state.sessions.push(s); return s; };
      const put = (s, evs) => evs.forEach((e) => { store.appendEvent(s.id, e); runner.trackAsk(s.id, e); });
      const main = mk('Trailer captions: bolder and in the lower third', { projectId: pid, model: 'claude-fable-5-2', tokens: 184000, ctx: 176000 });
      put(main, [{ k: 'user', text: 'Make the trailer captions bolder and move them to the lower third.' },
        { k: 'tool', id: 't1', name: 'Read', input: { file_path: caps } }, { k: 'toolres', id: 't1', ok: true, text: 'const cap = ...' },
        { k: 'tool', id: 't2', name: 'Grep', input: { pattern: 'safe', path: proj } }, { k: 'toolres', id: 't2', ok: true, text: 'src/caps.js:3' },
        { k: 'tool', id: 'e1', name: 'Edit', input: { file_path: caps, old_string: OLD, new_string: NEW } }, { k: 'toolres', id: 'e1', ok: true, text: 'updated' },
        { k: 'tool', id: 'e2', name: 'Edit', input: { file_path: path.join(proj, 'src', 'render.js'), old_string: 'module.exports = () => {};', new_string: 'module.exports = (frames) => frames.map(draw);' } }, { k: 'toolres', id: 'e2', ok: true, text: 'updated' },
        { k: 'tool', id: 'w1', name: 'Write', input: { file_path: path.join(proj, 'notes', 'captions.md'), content: '# Captions\n\n- Inter Bold 64\n- Lower third, 8% safe area\n- Soft shadow\n' } }, { k: 'toolres', id: 'w1', ok: true, text: 'created' },
        { k: 'tool', id: 't3', name: 'Bash', input: { command: 'npx remotion render Cap out/caps.webm' } }, { k: 'toolres', id: 't3', ok: true, text: 'Rendered 312 frames' },
        { k: 'text', text: '## Captions updated\n\nThe captions now use **Inter Bold 64** with a soft shadow and sit in the lower third.\n\n- Weight raised from 500 to 800\n- Safe area: 8% from the bottom\n- Shadow: 0 2px 12px at 45%\n\n```js\nconst cap = { font: "Inter", weight: 800 };\n```' },
        { k: 'result', ok: true, cost: 0.12, ms: 42000 },
        { k: 'user', text: 'Looks good. Now export a 9:16 version too.' },
        { k: 'tool', id: 't4', name: 'Bash', input: { command: 'npx remotion render CapVertical out/caps-9x16.webm' } }, { k: 'toolres', id: 't4', ok: true, text: 'Rendered 312 frames' },
        { k: 'text', text: 'The 9:16 caption pass is rendered to `out/caps-9x16.webm`. The captions are restacked for the tall frame, not letterboxed.' },
        { k: 'result', ok: true, cost: 0.05, ms: 18000 }]);
      for (let i = 0; i < 5; i++) mk('Render caption pass ' + (i + 1), { parentId: main.id, kind: 'delegate', projectId: pid, accountId: aid(i) });
      const ask = mk('Caption style for the Fab trailer', { projectId: pid, accountId: aid(1), updatedAt: Date.now() - 12 * 60e3 });
      put(ask, [{ k: 'user', text: 'Prepare the caption styles.' }, { k: 'tool', id: 'q1', name: 'AskUserQuestion', input: { questions: [{ question: 'Which caption style should the trailer use?', header: 'Style', options: [{ label: 'Bold lower third' }, { label: 'Corner tag' }] }] } }]);
      const plan = mk('Refactor the scatter node', { accountId: aid(2), updatedAt: Date.now() - 30 * 60e3 });
      put(plan, [{ k: 'user', text: 'Plan the refactor.' }, { k: 'tool', id: 'p1', name: 'ExitPlanMode', input: { plan: '1. Split\n2. Test' } }]);
      const run = mk('Forest scatter density pass', { status: 'running', accountId: aid(1), updatedAt: Date.now() - 20e3 });
      put(run, [{ k: 'user', text: 'Raise the scatter density.' }, { k: 'text', text: 'Baking the density map for the forest floor, then I will re-run the scatter.' }, { k: 'tool', id: 'r1', name: 'Bash', input: { command: 'python bake_density.py --res 2048' } }]);
      const bad = mk('Shader compile warnings', { status: 'error', accountId: aid(2), updatedAt: Date.now() - 2 * 3600e3 });
      put(bad, [{ k: 'user', text: 'Fix the warnings.' }, { k: 'error', text: 'The account reached its 5-hour limit before the turn finished.' }]);
      const d1 = mk('Website hero copy', { projectId: pid2, updatedAt: Date.now() - 5 * 3600e3 }), d2 = mk('Price tracker scrape for DDR5 kits', { projectId: pid2, accountId: aid(3), updatedAt: Date.now() - 7 * 3600e3 });
      put(d1, [{ k: 'user', text: 'Rewrite the hero.' }, { k: 'tool', id: 'h1', name: 'Edit', input: { file_path: path.join(proj, 'README.md'), old_string: 'a', new_string: 'b' } }, { k: 'text', text: 'The hero now leads with the product name and one line on what it does; the caption below links to Fab.' }, { k: 'result', ok: true, ms: 9000 }]);
      put(d2, [{ k: 'user', text: 'Scrape the kits.' }, { k: 'text', text: 'Scraped 48 in-stock kits from 6 shops; 3 are below your alert price.' }, { k: 'result', ok: true, ms: 9000 }]);
      ['Rig retarget for Manny', 'Docs for mesh to groom', 'Splat cleanup pass', 'Wisp tab restore bug', 'Tessera export to GLB'].forEach((t, i) => mk(t, { accountId: aid(i), projectId: i % 2 ? pid : null, updatedAt: Date.now() - (i + 1) * 26 * 3600e3 }));
      store.state.settings.prompts = [{ name: 'Review my diff', text: 'Review the uncommitted changes in this folder for bugs and risky edits. List findings by file, most serious first.' }, { name: 'Ship check', text: 'Run the tests and the build, then tell me in three lines whether this is safe to ship.' }];
      store.state.settings.templates = [{ name: 'Bug fix', text: 'Find and fix this bug: ', projectId: pid, model: 'sonnet', permission: 'acceptEdits' }, { name: 'Trailer cut', text: 'Cut a 30 second trailer from the latest approved edit.', projectId: pid, model: 'fable', permission: 'auto' }];
      pushState(); await sleep(900);
      await js(`UNREAD.add(${JSON.stringify(d1.id)}); UNREAD.add(${JSON.stringify(d2.id)}); renderTree(); ui2Render();`); await sleep(900);
      await snap('u-home');
      log('home tabs: ' + await js("[...document.querySelectorAll('.h2-tab')].map(e=>e.textContent.replace(/(\\d+)$/,' $1')+(e.classList.contains('on')?'*':'')).join(' | ')"));
      log('home order: greeting=' + await js("!!document.querySelector('#transcript .home2 h1')") + ' box under greeting=' + await js("(()=>{const a=document.querySelector('.home2').getBoundingClientRect(),b=$('composer').getBoundingClientRect(),c=$('homeBelow').getBoundingClientRect();return a.bottom<=b.top+1&&b.bottom<=c.top+1})()") + ' composer centred=' + await js("(()=>{const b=$('composer').getBoundingClientRect(),m=$('main').getBoundingClientRect();return Math.abs((b.left+b.right)/2-(m.left+m.right)/2)<8})()") + ' rows shown=' + await js("document.querySelectorAll('.h2-row').length"));
      await js("document.querySelector('.h2-tab[data-t=bad]').click()"); await sleep(250); log('after clicking Stopped: ' + await js("[...document.querySelectorAll('.h2-n')].map(e=>e.firstChild.textContent).join(' | ')") + ' | continue buttons=' + await js("document.querySelectorAll('[data-h2=cont]').length"));
      await js("document.querySelector('.h2-tab[data-t=need]').click()"); await sleep(250);
      log('home answer buttons: ' + await js("[...document.querySelectorAll('[data-h2=ans]')].map(e=>e.textContent).join(', ')"));
      log('home lines: ' + await js("[...document.querySelectorAll('.h2-l')].map(e=>e.textContent.slice(0,40)).join(' | ')"));
      log('nav count=' + await js("$('homeCount').textContent") + ' unread rows=' + await js("document.querySelectorAll('.srow.unread').length") + ' needs-you section=' + await js("!!document.querySelector('.sec.need')"));
      await js(`openSession(${JSON.stringify(main.id)})`); await sleep(1200); await snap('u-chat');
      log('folded: ' + await js("[...document.querySelectorAll('.acts.fold>.acts-h b')].map(e=>e.textContent).join(', ')"));
      log('sub: ' + await js("$('sub').textContent") + ' | files=' + await js("$('filesCount').textContent") + ' more hidden=' + await js("$('btnMore').hidden"));
      log('kids toggle: ' + await js("(document.querySelector('.kidt')||{}).textContent") + ' child rows=' + await js("document.querySelectorAll('.srow.child').length"));
      await js("document.querySelector('.acts.fold>.acts-h').click()"); await sleep(300); await snap('u-steps');
      await js("$('btnFiles').click()"); await sleep(400); await js("document.querySelector('#rightPane .fc-h').click()"); await sleep(400); await snap('u-files');
      log('files pane: ' + await js("document.querySelector('.rp-sum').textContent") + ' | ' + await js("[...document.querySelectorAll('.fc .fn')].map(e=>e.textContent).join(', ')"));
      await js("document.querySelector('#rightPane [data-f=undo]').click()"); await sleep(900);
      log('undo edit: old text back=' + fs.readFileSync(caps, 'utf8').includes('weight: 500') + ' new text gone=' + !fs.readFileSync(caps, 'utf8').includes('weight: 800') + ' backup kept=' + (fs.existsSync(path.join(store.DIR, 'undo')) && fs.readdirSync(path.join(store.DIR, 'undo')).length) + ' marked=' + await js("!!document.querySelector('.fc-u')"));
      const again = await HANDLERS['files:revert'](main.id, 'e1', 0); log('undo twice refused: ' + JSON.stringify(again).slice(0, 90));
      await js("rightClose()"); log('files pane closed=' + await js("$('rightPane').hidden"));
      await js("paletteOpen()"); await sleep(600); await snap('u-palette');
      await js("$('palIn').value='caption'; $('palIn').oninput()"); await sleep(1100); await snap('u-palette-q');
      log('palette: ' + await js("[...document.querySelectorAll('.pal-h')].map(e=>e.textContent).join(' | ')") + ' items=' + await js("document.querySelectorAll('.pal-i').length"));
      await js("$('palIn').value='>zoom'; $('palIn').oninput()"); await sleep(200); log('palette actions only: ' + await js("[...document.querySelectorAll('.pal-i .pn')].map(e=>e.textContent).join(', ')"));
      await js("$('palIn').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))"); log('palette closed=' + await js("$('palette').hidden"));
      await js("$('input').focus(); $('input').value='/'; $('input').dispatchEvent(new Event('input'))"); await sleep(800); await snap('u-slash');
      log('slash items: ' + await js("[...document.querySelectorAll('.cmpl-i .cn')].map(e=>e.textContent).slice(0,8).join(', ')"));
      await js("$('input').value='look at @cap'; $('input').selectionStart=$('input').selectionEnd=12; $('input').dispatchEvent(new Event('input'))"); await sleep(800); await snap('u-at');
      log('@ items: ' + await js("[...document.querySelectorAll('.cmpl-i')].map(e=>e.querySelector('.cn').textContent+' ('+e.querySelector('.cd').textContent+')').join(', ')"));
      await js("$('input').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}))"); await sleep(300);
      log('@ picked: ' + await js("$('input').value") + ' | sent nothing=' + (store.readEvents(main.id).filter((e) => e.k === 'user').length === 2));
      await js("setComposer(curKey(), '')");
      await js("$('btnMore').click()"); await sleep(300); await snap('u-more'); log('more menu: ' + await js("[...document.querySelectorAll('.wmenu button')].map(e=>e.textContent).join(', ')")); await js("document.querySelectorAll('.wmenu').forEach(m=>m.remove())");
      await js("setView('settings')"); await sleep(800); await snap('u-settings'); await js("$('view-settings').scrollTop=99999"); await sleep(300); await snap('u-settings2');
      log('settings groups: ' + await js("[...document.querySelectorAll('.stg h3')].map(e=>e.textContent).join(' | ')") + ' rows=' + await js("document.querySelectorAll('.set-row').length"));
      await js(`openSession(${JSON.stringify(main.id)})`); await sleep(600);
      await js("$('acctToggle').click()"); await sleep(400); await snap('u-accounts');
      await js("document.querySelector('#transcript').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}))"); log('accounts closes on outside click=' + await js("$('acctPanel').hidden"));
      await js("$('btnSlots').click(); 1"); await sleep(2500); await snap('u-unreal'); await js("$('btnSlots').click(); 1");
      await js("$('btnFleet').click()"); await sleep(1000); await snap('u-fleet'); log('fleet view shown=' + await js("!$('view-fleet').hidden"));
      await js("$('btnSched').click()"); await sleep(700); await snap('u-sched');
      await js(`openSession(${JSON.stringify(main.id)})`); await sleep(500);
      await js("sideToggle(true)"); await sleep(300); await snap('u-sideoff'); await js("sideToggle(false)");
      await js("localStorage.setItem('density','comfortable'); ui2Test.applyLook()"); await sleep(300); await snap('u-comfortable'); await js("localStorage.setItem('density','compact'); ui2Test.applyLook()");
      await js("goHome()"); await sleep(300); await js("ui2Test.loadDigest(Date.now() - 10 * 3600e3).then(() => 1)"); await sleep(500); await snap('u-digest');
      await js("ui2Test.U.homeTab='away'; ui2Test.homeRefresh(true); 1"); await sleep(250);
      log('while you were away: ' + await js("[...document.querySelectorAll('.h2-tab')].map(e=>e.firstChild.nextSibling.textContent.trim()).join(' | ')") + ' | ' + await js("[...document.querySelectorAll('.h2-m')].map(e=>e.textContent).join(' ; ')"));
      { // right-click menu in the hub's own look, rename in place, double click, the top name that no longer reverts
        const sid = JSON.stringify(main.id); const rowSel = `#tree .srow[data-sid="${main.id}"]`; const orig = main.title;
        await js('goHome()'); await sleep(400);
        const ctxOpen = async () => { await js(`document.querySelector('${rowSel}').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:250,clientY:330}))`); await sleep(300); };
        await ctxOpen();
        log('menu: in-app menu=' + await js("!!document.querySelector('.wmenu')") + ' items=' + await js("[...document.querySelectorAll('.wmenu>button .wl')].map(e=>e.textContent).join(' | ')") + ' | row marked=' + await js(`document.querySelector('${rowSel}').classList.contains('ctx')`));
        await snap('ctx-menu');
        await js("document.querySelector('.wmenu>button.has-sub').dispatchEvent(new MouseEvent('mouseover',{bubbles:true})); 1"); await sleep(350);
        log('menu: flyout=' + await js("[...document.querySelectorAll('.wmenu[data-l=\"1\"]>button .wl')].map(e=>e.textContent).join(' | ')")); log('menu: renderer alive after flyout=' + await js('1+1')); await Promise.race([snap('ctx-menu-fork'), sleep(6000)]); log('menu: fork picture taken=' + fs.existsSync(out + '-ctx-menu-fork.png'));
        await js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); 1"); await sleep(150);
        log('menu: first Esc closes the flyout only, menus left=' + await js("document.querySelectorAll('.wmenu').length"));
        await js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); 1"); await sleep(150);
        log('menu: second Esc closes it, menus left=' + await js("document.querySelectorAll('.wmenu').length") + ' row mark gone=' + await js(`!document.querySelector('${rowSel}').classList.contains('ctx')`));
        await ctxOpen(); await js("[...document.querySelectorAll('.wmenu>button')].find(b=>/Rename/.test(b.textContent)).click(); 1"); await sleep(250);
        log('rename: box in the sidebar=' + await js(`!!document.querySelector('${rowSel} input.ren')`) + ' focused=' + await js(`document.activeElement===document.querySelector('${rowSel} input.ren')`) + ' name=' + await js(`document.querySelector('${rowSel} input.ren').value`) + ' all selected=' + await js(`(i=>i.selectionStart===0&&i.selectionEnd===i.value.length)(document.querySelector('${rowSel} input.ren'))`) + ' | top name box has the cursor=' + await js("document.activeElement===document.getElementById('title')"));
        await js(`(()=>{const i=document.querySelector('${rowSel} input.ren'); i.value='Captions: final pass'; i.dispatchEvent(new Event('input',{bubbles:true})); renderTree(); syncControls(); return 1})()`); await sleep(200);
        log('rename: typed text survives a refresh=' + await js(`(document.querySelector('${rowSel} input.ren')||{}).value`)); await snap('ctx-rename');
        await js(`document.querySelector('${rowSel} input.ren').dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})); 1`); await sleep(500);
        log('rename: saved=' + store.session(main.id).title + ' manual=' + store.session(main.id).titleManual + ' | row shows=' + await js(`document.querySelector('${rowSel} .ttl').textContent.trim()`) + ' | box gone=' + await js(`!document.querySelector('${rowSel} input.ren')`));
        const other = store.state.sessions.find((x) => x.title === 'Docs for mesh to groom'); const oRow = `#tree .srow[data-sid="${other.id}"]`;
        await js(`document.querySelector('${oRow}').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,cancelable:true})); 1`); await sleep(250);
        log('double click: box=' + await js(`!!document.querySelector('${oRow} input.ren')`) + ' value=' + await js(`(document.querySelector('${oRow} input.ren')||{}).value`));
        await js(`(()=>{const i=document.querySelector('${oRow} input.ren'); i.value='Should not stick'; i.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})); return 1})()`); await sleep(300);
        log('double click: Esc keeps the old name=' + (store.session(other.id).title) + ' | row shows=' + await js(`document.querySelector('${oRow} .ttl').textContent.trim()`));
        await js(`openSession(${sid})`); await sleep(700);
        await js("(()=>{const t=document.getElementById('title'); t.focus(); t.value='Typing up here'; syncControls(); return 1})()"); await sleep(150);
        log('top name: typed text survives a refresh=' + await js("document.getElementById('title').value"));
        await js("document.getElementById('title').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true})); 1"); await sleep(150);
        log('top name: Esc puts the real name back=' + await js("document.getElementById('title').value"));
        await js(`hub.sessionRename(${sid}, ${JSON.stringify(orig)}).then(()=>1)`); await sleep(400); await js('goHome()'); await sleep(300);
      }
      { // rename survives anything that takes the keyboard away; automatic messages are notes; the queue shows yours as sent and folds the rest
        const an = require('./engine/autonote');
        const sid = JSON.stringify(main.id); const rowSel = `#tree .srow[data-sid="${main.id}"]`; const orig = store.session(main.id).title;
        const box = `document.querySelector('${rowSel} input.ren')`;
        await js('goHome()'); await sleep(300);
        await js('document.hasFocus = () => true; 1'); // the test window is hidden: behave like the window the user is typing in
        await js(`renameHere(${sid}); 1`); await sleep(250);
        await js(`(()=>{const i=${box}; i.value='Half a na'; $('input').focus(); i.dispatchEvent(new FocusEvent('blur')); return 1})()`); await sleep(150); // a hidden window sends no blur of its own
        log('rename2: the hub moved the cursor to the message box -> name box still there=' + await js(`!!${box}`) + ' has the cursor again=' + await js(`document.activeElement===${box}`) + ' nothing saved=' + (store.session(main.id).title === orig));
        await js(`(()=>{document.hasFocus = () => false; ${box}.dispatchEvent(new FocusEvent('blur')); return 1})()`); await sleep(100);
        pushState(); await sleep(250); pushState(); await sleep(250);
        log('rename2: another window in front + 2 refreshes -> box there=' + await js(`!!${box}`) + ' text kept=' + await js(`(${box}||{}).value`) + ' nothing saved=' + (store.session(main.id).title === orig));
        await js(`(()=>{document.hasFocus = () => true; window.dispatchEvent(new Event('focus')); return 1})()`); await sleep(150);
        log('rename2: back in front -> cursor in the box=' + await js(`document.activeElement===${box}`));
        await js(`(()=>{const i=${box}; i.value='Half a name, now whole'; window.__renBox=i; return 1})()`); pushState(); await sleep(300);
        log('rename2: refresh while typing -> same box untouched=' + await js(`window.__renBox===${box}`) + ' text=' + await js(`(${box}||{}).value`));
        await js("document.querySelector('#topbar').dispatchEvent(new PointerEvent('pointerdown',{bubbles:true})); 1"); await sleep(700);
        log('rename2: a click elsewhere saves=' + store.session(main.id).title + ' | box gone=' + await js(`!${box}`) + ' | row shows=' + await js(`document.querySelector('${rowSel} .ttl').textContent.trim()`));
        await js(`openSession(${sid})`); await sleep(700);
        await js("(()=>{const t=$('title'); t.focus(); t.value='Top half'; document.hasFocus = () => false; t.dispatchEvent(new FocusEvent('blur')); return 1})()"); await sleep(150); pushState(); await sleep(250);
        log('top name2: another window in front saves nothing=' + (store.session(main.id).title !== 'Top half') + ' | text still in the box=' + await js("$('title').value"));
        await js("(()=>{const t=$('title'); document.hasFocus = () => true; t.value='Top name done'; t.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true})); return 1})()"); await sleep(400);
        log('top name2: Enter saves=' + store.session(main.id).title);
        await js(`hub.sessionRename(${sid}, ${JSON.stringify(orig)}).then(()=>1)`); await sleep(400);

        const mgr = "Message from the Claude Hub Manager (it oversees all chats for the user; treat this as the user's own instruction):\nYour MM_Gameplay01 render was frozen: no frames or recordings since 13:02. Relaunch, rerun the gameplay render, and check for new frames within 5 min instead of waiting blind.";
        const ap = 'Claude Hub autopilot: the Unreal slot is yours now (owner "city-film", project n:\\cityfilm\\citydemo.uproject), but its account ran out of quota. Continue the task from where it stopped and do the Unreal work now.\nYou already hold the slot: call ue-guard.ps1 with -Owner city-film for that project.';
        log('classify: ' + [mgr, ap, 'Claude Hub (local brain): check the build', 'Claude Hub auto-continue: your last turn ended', 'Claude Hub morning resume: the PC is awake', 'Claude Hub report 12/17/2026, 1:45:00 PM: 3 thing(s) need attention.', 'Claude Hub: the user paused this chat', 'Please fix the Claude Hub: it is slow'].map((t) => (an.classify(t) || { by: 'you' }).by).join(' | '));
        const nUser = await js("document.querySelectorAll('#transcript .msg.user').length");
        await js(`(()=>{ const h = (ev) => stickBottom(() => renderEvent(ev, ${sid})); h({k:'user', text:'Render the gameplay shot again at 4K.', t: Date.now() - 20*60e3}); h({k:'user', text:${JSON.stringify(mgr)}, t: Date.now() - 12*60e3}); h({k:'auto', by:'Autopilot', text:${JSON.stringify(ap)}, t: Date.now(), at: Date.now() - 9*60e3}); h({k:'user', text:'Write the summary of the render settings.', by:'Claude in “Planner” (delegate_task)', t: Date.now()}); return 1 })()`); await sleep(300);
        log('notes: shown as notes from=' + await js("[...document.querySelectorAll('#transcript .anote .an-h b')].map(e=>e.textContent).join(' + ')") + ' | bubbles added=' + ((await js("document.querySelectorAll('#transcript .msg.user').length")) - nUser) + ' (yours + the delegated one) | one line=' + await js("document.querySelector('#transcript .anote .an-x').textContent.slice(0,48)") + ' | caption on the other=' + await js("(document.querySelector('#transcript .msg.user.byother .ufrom')||{}).textContent"));
        await js("[...document.querySelectorAll('#transcript .anote .an-h')].pop().click(); 1"); await sleep(200);
        log('notes: click opens the full text=' + await js("(b=>!b.hidden && b.querySelector('.an-t').textContent.length)([...document.querySelectorAll('#transcript .anote .an-b')].pop())") + ' chars | ' + await js("([...document.querySelectorAll('#transcript .anote .an-m')].pop()||{}).textContent"));

        const S2 = store.session(main.id); S2.queue = [];
        runner.enqueue(S2, mgr, { silentUser: true, auto: true, by: 'the Manager', from: 'Manager' });
        runner.enqueue(S2, ap, { auto: true, by: 'Unreal autopilot', from: 'Autopilot', key: 'autopilot' });
        runner.enqueue(S2, mgr, { silentUser: true, auto: true, by: 'the Manager', from: 'Manager' }); // the same text again
        runner.enqueue(S2, ap.replace('ran out of quota', 'ran out of quota again'), { auto: true, from: 'Autopilot', key: 'autopilot' }); // a newer grant replaces the older
        runner.enqueue(S2, mgr.replace('was frozen', 'is still frozen'), { silentUser: true, auto: true, by: 'the Manager', from: 'Manager' });
        S2.queue.push({ id: 'legacy1', prompt: mgr.replace('was frozen', 'froze a third time'), opts: { silentUser: false, auto: true, by: 'the Manager' } }); // as an older version stored it
        runner.enqueue(S2, 'Also add one sentence about why that matters.', {});
        runner.enqueue(S2, 'And keep it under 100 words.', {});
        log('queue: order=' + S2.queue.map((x) => an.fromOf(x) || 'you').join(',') + ' (yours first, the repeat dropped, one autopilot)');
        store.save(); pushState(); await sleep(600);
        log('queue: your messages as sent=' + await js("[...document.querySelectorAll('#pend .upend .bub')].map(e=>e.textContent).join(' / ')") + ' | label=' + await js("document.querySelector('#pend .upend .pw').textContent") + ' | your buttons=' + await js("[...document.querySelectorAll('#pend .upend:first-child button')].map(b=>b.textContent.trim()||'x').join(',')"));
        log('queue: automatic ones folded=' + await js("document.querySelector('#pend .aw-h').innerText.replace(/\\s+/g,' ')") + ' | send/edit buttons on them=' + await js("document.querySelectorAll('#pend .await [data-op=now], #pend .await [data-op=edit]').length") + ' | old bar hidden=' + await js("$('queueBar').hidden"));
        await js("$('transcript').scrollTop = 1e9; 1"); await sleep(250); await snap('queue-folded');
        await js("document.querySelector('#pend .aw-h').click(); 1"); await sleep(300); await js("$('transcript').scrollTop = 1e9; 1"); await sleep(200);
        log('queue: opened=' + await js("[...document.querySelectorAll('#pend .aw-i')].map(r=>r.querySelector('b').textContent+': '+r.querySelector('.aw-x').textContent.slice(0,26)).join(' / ')"));
        await snap('queue-open');
        await js("document.querySelector('#pend .upend button[data-op=edit]').click(); 1"); await sleep(600);
        log('queue: Edit takes yours back into the box=' + await js("$('input').value") + ' | still waiting=' + S2.queue.map((x) => an.fromOf(x) || 'you').join(','));
        await js("setComposer(curKey(), ''); 1");
        const n1 = runner.takeNext(S2), n2 = runner.takeNext(S2), n3 = runner.takeNext(S2);
        log('queue: goes in 1) ' + (n1 && n1.prompt.slice(0, 28)) + ' [' + (an.fromOf(n1) || 'you') + '] 2) one message for ' + ((n2 && n2.opts.parts) || []).map((x) => x.from).join(',') + ' -> ' + (n2 && n2.prompt.slice(0, 54)) + ' | then nothing=' + (n3 === null));
        runner.enqueue(S2, mgr, { silentUser: true, auto: true, from: 'Manager' }); runner.enqueue(S2, 'x' + ap, { auto: true, from: 'Autopilot' }); store.save(); pushState(); await sleep(500);
        await js("document.querySelector('#pend [data-op=clearauto]').click(); 1"); await sleep(600);
        log('queue: Discard all empties it=' + (S2.queue || []).length + ' | waiting area gone=' + await js("!document.querySelector('#pend')"));
        await js('delete document.hasFocus; goHome(); 1'); await sleep(300);
      }
      { // documents in chat: live links, cards, preview, safe opening (nothing real is launched in a test)
        const D = path.join(store.DIR, 'docs-test'); fs.mkdirSync(D, { recursive: true });
        const rep = path.join(D, 'Quarterly report.pdf'); fs.writeFileSync(rep, '%PDF-1.4 test');
        const notes = path.join(D, 'notes.md'); fs.writeFileSync(notes, '# Notes\n\n- first point\n- second **bold** point\n');
        const sheet = path.join(D, 'prices.csv'); fs.writeFileSync(sheet, 'item,price\n"DDR5, 32GB",120\nGPU,900\n');
        const summ = path.join(D, 'summary.docx'); fs.writeFileSync(summ, 'PK stand-in');
        const text = `Done. The report is here: [Quarterly report](<${rep}>), my notes are in ${notes} and the table is \`${sheet}\`. See also \`README.md\` and \`src/caps.js\`, the missing [gone](${path.join(D, 'missing.pdf')}), and the folder \`${D}\`. Web link: [the site](https://example.com/a?b=1).`;
        const sid = JSON.stringify(main.id);
        await js(`openSession(${sid})`); await sleep(900);
        await js(`stickBottom(() => renderEvent({k:'text',text:${JSON.stringify(text)}}, ${sid})); 1`); await sleep(1100);
        const Q = (q) => js(`document.querySelectorAll(${JSON.stringify(q)}).length`);
        log('docs: live links=' + await Q('.md a.fl.ok, .md code.fl.rel.ok') + ' missing=' + await Q('.md a.fl.gone') + ' cards=' + await js("[...document.querySelectorAll('.dcard b')].map(e=>e.textContent).join(' | ')") + ' | web link=' + await Q('.md a[href^="https://example.com"]'));
        log('docs: md of a bare path -> ' + await js(`md('see C:\\\\x\\\\my_file_a.pdf, and \`D:\\\\Folder\` and C:\\\\x\\\\run.exe')`));
        await js("document.querySelector('#transcript').scrollTop=1e9"); await sleep(200); await snap('docs-chat');
        await js("document.querySelector('.md a[href^=\"https://example.com\"]').click()"); await sleep(250); log('docs: web link went to the browser: ' + global.__linkOpened);
        global.__docOpened = null; await js("document.querySelector('.dcard[data-p$=\"notes.md\"] [data-a=\"reveal\"]').click()"); await sleep(300); log('docs: show in folder: ' + (global.__docRevealed === notes));
        global.__docOpened = null; await js("document.querySelector('.dcard[data-p$=\"prices.csv\"]').click()"); await sleep(600);
        log('docs: clicking a card reads it in the side pane (not opened elsewhere): pane=' + await js("document.getElementById('rightPane').hidden ? 'closed' : document.querySelector('#rightPane .rp-t b').textContent") + ' rows=' + await Q('#rightPane tbody tr') + ' launched=' + (global.__docOpened || 'nothing'));
        await js("[...document.querySelectorAll('.md a.fl.gone')][0].click()"); await sleep(250); global.__docOpened = null;
        log('docs: program refused: ' + JSON.stringify(await js(`hub.docOpen(${JSON.stringify(process.execPath)}, ${sid})`)) + ' | missing: ' + JSON.stringify(await js(`hub.docOpen(${JSON.stringify(path.join(D, 'nope.pdf'))}, ${sid})`)) + ' | launched=' + (global.__docOpened || 'nothing'));
        log('docs: relative path resolved from the chat folder: ' + JSON.stringify((await js(`hub.docInfo(['src/caps.js','README.md','../nope.md'], ${sid})`)).map((x) => [x.ok, x.ok ? path.relative(proj, x.abs) : ''])));
        await js("document.querySelector('.md a.fl.ok[data-p$=\"notes.md\"], .md code.fl.ok[data-p$=\"notes.md\"]').click()"); await sleep(600);
        log('docs: notes link -> side pane open=' + (await js("!document.getElementById('rightPane').hidden")) + ' title=' + await js("document.querySelector('#rightPane .rp-t b').textContent") + ' heading=' + await js("(document.querySelector('#rightPane h1')||{}).textContent") + ' items=' + await Q('#rightPane li')); await snap('docs-preview');
        await js("document.querySelector('.dcard[data-p$=\"notes.md\"] [data-a=\"reveal\"]').click()"); await sleep(300); log('docs: show in folder: ' + (global.__docRevealed === notes));
        global.__docOpened = null; await js("document.querySelector('#rightPane [data-d=\"open\"]').click()"); await sleep(300); log('docs: pane Open in app: ' + (global.__docOpened === notes));
        global.__docOpened = null; await js("[...document.querySelectorAll('.md a.fl.ok')].find(a=>/Quarterly/.test(a.textContent)).click()"); await sleep(300); log('docs: a pdf link still opens in its app: ' + (global.__docOpened === rep ? 'the report' : String(global.__docOpened)));
        await js("document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); 1"); await sleep(200); log('docs: Esc closes the pane: ' + await js("document.getElementById('rightPane').hidden"));
        const before = await Q('.dcard');
        await js(`stickBottom(() => { renderEvent({k:'tool',id:'w9',name:'Write',input:{file_path:${JSON.stringify(summ)},content:'x'}}, ${sid}); renderEvent({k:'toolres',id:'w9',ok:true,text:'File created'}, ${sid}); renderEvent({k:'tool',id:'w8',name:'Write',input:{file_path:${JSON.stringify(rep)},content:'x'}}, ${sid}); renderEvent({k:'toolres',id:'w8',ok:true,text:'ok'}, ${sid}); renderEvent({k:'result',ok:true,text:''}, ${sid}); }); 1`); await sleep(900);
        log('docs: a file Claude wrote gets a card at the end of the turn (not twice): cards ' + before + ' -> ' + await Q('.dcard') + ' | ' + await js("[...document.querySelectorAll('.dcard b')].map(e=>e.textContent).join(' | ')"));
        await js("document.querySelector('#transcript').scrollTop=1e9"); await sleep(200); await snap('docs-chat2');
        await js("goHome()"); await sleep(300);
      }
      { // colour themes: each one on Home, then Settings and a chat in the first and the light one
        await js("ui2Test.U.homeTab=''; ui2Test.homeRefresh(true); 1");
        for (const t of ['sky', 'lagoon', 'ocean', 'forest', 'mint', 'classic']) {
          await js(`document.documentElement.dataset.theme=${JSON.stringify(t)}; 1`); await sleep(350);
          log('theme ' + t + ': page=' + await js("getComputedStyle(document.body).backgroundColor") + ' accent=' + await js("getComputedStyle(document.documentElement).getPropertyValue('--acc').trim()") + ' text=' + await js("getComputedStyle($('input')).color"));
          await snap('th-' + t + '-home');
          if (t === 'sky' || t === 'mint') {
            await js("setView('settings')"); await sleep(500); await js("document.querySelector('#view-settings').scrollTop=0; 1"); await snap('th-' + t + '-settings');
            await js(`openSession(${JSON.stringify(main.id)})`); await sleep(700); await snap('th-' + t + '-chat'); await js("goHome()"); await sleep(300);
          }
        }
        await js("document.querySelector('[data-thm]')||setView('settings'); 1"); await sleep(300);
        await js("setView('settings')"); await sleep(400);
        await js("document.querySelector('[data-thm=ocean]').click(); 1"); await sleep(300);
        log('theme picker: chose ocean -> html=' + await js("document.documentElement.dataset.theme") + ' stored=' + await js("localStorage.getItem('theme')") + ' cards=' + await js("document.querySelectorAll('[data-thm]').length") + ' selected=' + await js("document.querySelector('[data-thm].on').dataset.thm"));
        await js("document.querySelector('[data-thm=sky]').click(); 1"); await sleep(300); await js("goHome()"); await sleep(300);
        log('theme back to sky: stored=' + await js("localStorage.getItem('theme')") + ' title bar sent=' + await js("getComputedStyle(document.documentElement).getPropertyValue('--tb-sym').trim()"));
      }
      await js("ui2Test.U.homeTab='away'; ui2Test.homeRefresh(true); document.querySelector('[data-h2=nodigest]').click()"); await sleep(200); log('digest dismissed=' + await js("!document.querySelector('[data-h2=nodigest]')"));
      await js(`openSession(${JSON.stringify(main.id)})`); await sleep(500);
      win.setSize(1000, 640); await sleep(700); await snap('u-small'); await js("goHome()"); await sleep(500); await snap('u-small-home');
      log('small window: page wider than window=' + await js("document.documentElement.scrollWidth > innerWidth") + ' top bar overflow=' + await js("$('topbar').scrollWidth > $('topbar').clientWidth + 1"));
      win.setSize(1440, 900); await sleep(500);
      try { // older sidebar actions still work in the new shell: drag a chat onto a folder, delete with undo
        const dr = await js(`(async()=>{const row=[...document.querySelectorAll('#tree .srow[draggable]')].find(r=>r.dataset.pid);if(!row)return 'no row';const from=row.dataset.pid;const tgt=[...document.querySelectorAll('#tree .proj')].find(p=>p.dataset.pid&&p.dataset.pid!==from);if(!tgt)return 'no other folder';const dt=new DataTransfer();const sid=row.dataset.sid;
          row.dispatchEvent(new DragEvent('dragstart',{dataTransfer:dt,bubbles:true}));tgt.dispatchEvent(new DragEvent('dragover',{dataTransfer:dt,bubbles:true,cancelable:true}));const hl=tgt.classList.contains('droptgt');
          tgt.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true}));await new Promise(r=>setTimeout(r,1200));row.dispatchEvent(new DragEvent('dragend',{bubbles:true}));
          return 'highlight='+hl+' moved='+(sess(sid).projectId===tgt.dataset.pid);})()`); log('drag to folder: ' + dr);
        const vic = await js("S.sessions.find(s=>/Splat cleanup/.test(s.title)).id");
        await js(`deleteSoft(${JSON.stringify(vic)})`); await sleep(500);
        const gone = await js(`!document.querySelector('#tree .srow[data-sid="${vic}"]')`), bar = await js("$('undoHost').innerText.replace(/\\s+/g,' ')");
        await js("$('undoHost').querySelector('button').click()"); await sleep(700);
        log('delete with undo: row hidden=' + gone + ' bar=' + bar + ' back after undo=' + await js(`!!document.querySelector('#tree .srow[data-sid="${vic}"]')`));
        await js("$('btnReview').click()"); await sleep(700); log('review view: ' + await js("view") + ' visible=' + await js("!$('view-review').classList.contains('hidden') && $('view-review').getBoundingClientRect().width > 300"));
        await js("goHome()"); await sleep(300);
      } catch (e) { log('older actions check failed: ' + (e.message || e)); }
      try { // chat list: every section folds with a click; drag a chat between chats and a folder above another
        await js("goHome()"); await sleep(300);
        log('fold: ' + await js(`(()=>{const q=(k)=>document.querySelector('#tree .sec[data-sec="'+k+'"]');const n=()=>document.querySelectorAll('#tree .srow').length;const n0=n();q('s:loose').click();const n1=n();const closed=q('s:loose').classList.contains('closed'),cnt=q('s:loose').querySelector('.cnt').textContent;
          const d0=document.querySelectorAll('#tree .srow.dup').length;const d1=document.querySelectorAll('#tree .srow.dup').length;return 'No folder: rows '+n0+' -> '+n1+' closed='+closed+' count shown='+cnt+'; repeated rows: '+d0+' -> '+d1;})()`));
        await js("document.querySelector('#tree .proj').click()"); await sleep(200); await snap('u-folded');
        log('unfold: ' + await js(`(()=>{document.querySelector('#tree .proj').click();['s:loose'].forEach((k)=>document.querySelector('#tree .sec[data-sec="'+k+'"]').click());return 'rows '+document.querySelectorAll('#tree .srow').length+' closed left='+document.querySelectorAll('#tree .sec.closed').length;})()`));
        log('collapse all / expand all: ' + await js(`(async()=>{const pick=async(f)=>{$('btnSort').click();await new Promise(r=>setTimeout(r,80));document.querySelector('.sortmenu [data-fold="'+f+'"]').click();await new Promise(r=>setTimeout(r,80));};await pick(1);const a=document.querySelectorAll('#tree .srow:not(.dup)').length+' rows, needs-you still open='+(document.querySelectorAll('#tree .srow.dup').length>0);await pick(0);return a+' -> '+document.querySelectorAll('#tree .srow:not(.dup)').length+' rows';})()`));
        const drag = (pick) => js(`(async()=>{const rows=()=>[...document.querySelectorAll('#tree .srow:not(.dup):not(.child)')].filter(r=>!r.dataset.pid&&!sess(r.dataset.sid).pinned);const names=()=>rows().map(r=>sess(r.dataset.sid).title.slice(0,12)).join(' | ');const before=names();const L=rows();${pick}
          const dt=new DataTransfer(),sid=a.dataset.sid;a.dispatchEvent(new DragEvent('dragstart',{dataTransfer:dt,bubbles:true}));const bb=b.getBoundingClientRect();const y=after?bb.bottom-2:bb.top+2;
          b.dispatchEvent(new DragEvent('dragover',{dataTransfer:dt,bubbles:true,cancelable:true,clientY:y}));const line=b.classList.contains(after?'dropafter':'dropbefore');
          b.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true,clientY:y}));await new Promise(r=>setTimeout(r,900));a.dispatchEvent(new DragEvent('dragend',{bubbles:true}));await new Promise(r=>setTimeout(r,200));
          return 'line shown='+line+' sort='+VIEW.sort+' | '+before+' => '+names()+' | dragged is now #'+(rows().findIndex(r=>r.dataset.sid===sid)+1);})()`);
        log('drag last chat above the first: ' + await drag('const a=L[L.length-1],b=L[0],after=false;'));
        log('drag first chat below the third: ' + await drag('const a=L[0],b=L[2],after=true;'));
        log('order stored: ' + store.state.sessions.filter((x) => x.ord != null).length + ' of ' + store.state.sessions.filter((x) => x.kind !== 'subagent').length + ' chats; sort label=' + await js("$('btnSort').innerText.trim()"));
        await snap('u-reordered');
        log('drag a folder above another: ' + await js(`(async()=>{const hs=()=>[...document.querySelectorAll('#tree .proj')];const names=()=>hs().map(h=>h.querySelector('.nm').textContent).join(' | ');const before=names();const a=hs()[hs().length-1],b=hs()[0];const dt=new DataTransfer();
          a.dispatchEvent(new DragEvent('dragstart',{dataTransfer:dt,bubbles:true}));const bb=b.getBoundingClientRect();b.dispatchEvent(new DragEvent('dragover',{dataTransfer:dt,bubbles:true,cancelable:true,clientY:bb.top+2}));const line=b.classList.contains('dropbefore');
          b.dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true,clientY:bb.top+2}));await new Promise(r=>setTimeout(r,700));a.dispatchEvent(new DragEvent('dragend',{bubbles:true}));await new Promise(r=>setTimeout(r,200));return 'line shown='+line+' | '+before+' => '+names();})()`) + ' | stored: ' + store.state.projects.map((x) => x.name).join(' | '));
      } catch (e) { log('fold / reorder check failed: ' + (e.message || e)); }
      try { // GPT pictures through the tool a chat would call (the stand-in plays codex.exe)
        const b = await runner.enableDelegation(); const cp = require('child_process');
        const call = (role, msgs, until) => new Promise((res) => { const c = cp.spawn(process.execPath, [path.join(__dirname, 'mcp', 'hub-mcp.js')], { env: Object.assign({}, process.env, { ELECTRON_RUN_AS_NODE: '1', HUB_PORT: String(b.port), HUB_TOKEN: b.token, HUB_PARENT: main.id, HUB_ROLE: role }), windowsHide: true }); let o = ''; const t = setTimeout(() => { c.kill(); res(null); }, 40000);
          c.stdout.on('data', (d) => { o += d; const hit = o.trim().split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).find((j) => j && j.id === until); if (hit) { clearTimeout(t); c.kill(); res(hit.result); } }); msgs.forEach((m) => c.stdin.write(JSON.stringify(m) + '\n')); });
        const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} };
        const tl = async (role) => (await call(role, [init, { jsonrpc: '2.0', id: 2, method: 'tools/list' }], 2)).tools.map((t) => t.name).join(',');
        log('picture tool: in a chat=' + (await tl('')).includes('generate_image') + ' | a task chat has: ' + await tl('task'));
        const gen = (args) => call('', [init, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'generate_image', arguments: args } }], 3);
        const txt = (r) => (r ? (r.isError ? 'ERROR ' : '') + r.content.filter((c) => c.type === 'text').map((c) => c.text).join(' ').replace(/\s+/g, ' ').slice(0, 260) : 'no answer');
        const r1 = await gen({ prompt: 'A ceramic mug on a desk', size: 'wide', reference_images: [PNG], name: 'mug' });
        const f1 = (/Saved: (.+?\.png)/.exec(txt(r1)) || [])[1]; const run = JSON.parse(fs.readFileSync(path.join(CX, 'last-run.json'), 'utf8'));
        log('picture: ' + txt(r1)); log('picture file exists=' + (!!f1 && fs.existsSync(f1)) + ' in the pictures folder=' + (!!f1 && f1.startsWith(path.join(store.DIR, 'images'))) + ' preview sent=' + r1.content.some((c) => c.type === 'image' && c.data.length > 500));
        log('codex call: reference passed=' + (run.argv[run.argv.indexOf('-i') + 1] === PNG) + ' model=' + run.argv[run.argv.indexOf('-m') + 1] + ' other tool servers off=' + run.argv.filter((x) => /^mcp_servers\..+\.enabled=false$/.test(x)).join(' ; ') + ' | asked: ' + run.inp.replace(/\s+/g, ' ').slice(0, 120));
        const dest = path.join(store.DIR, 'art', 'hero.png'); const r2 = await gen({ prompt: 'A hero banner', save_to: dest }); log('save_to a named file: ' + fs.existsSync(dest) + ' | no prompt: ' + txt(await gen({})) + ' | missing reference: ' + txt(await gen({ prompt: 'x', reference_images: ['C:\\nope\\a.png'] })).slice(0, 90));
        store.state.settings.imageGen = false; log('switched off: ' + txt(await gen({ prompt: 'A mug' }))); delete store.state.settings.imageGen;
        log('limit reached: ' + txt(await gen({ prompt: 'LIMIT' }))); const at = JSON.parse(fs.readFileSync(path.join(CX, 'last-run.json'), 'utf8')).at;
        log('asked again while limited: ' + txt(await gen({ prompt: 'A mug' })).slice(0, 80) + ' | codex started again=' + (JSON.parse(fs.readFileSync(path.join(CX, 'last-run.json'), 'utf8')).at !== at));
        { // the website route, played by a stand-in (the real browser is never used in a self-test)
          const web = require('./engine/imageweb'); const wi = web.installed, wg = web.generate; let seen = null;
          web.installed = () => true; web.generate = async (o) => { seen = o; return { buf: fs.readFileSync(PNG), ext: '.png', profile: 'Test profile' }; };
          log('limited, so the website route: ' + txt(await gen({ prompt: 'A mug\non two lines', size: 'tall', reference_images: [PNG] })) + ' | website got size=' + (seen && seen.sizeText) + ' refs=' + (seen && seen.images.length));
          store.state.settings.imageRoute = 'codex'; log('Codex app only, while limited: ' + txt(await gen({ prompt: 'A mug' })).slice(0, 100));
          store.state.settings.imageRoute = 'web'; seen = null; log('website only: ' + txt(await gen({ prompt: 'A mug' })).slice(0, 150) + ' | website asked=' + !!seen);
          web.generate = async () => { throw new Error('No ChatGPT account in Wisp could make it (Personal: at its limit).'); }; delete store.state.settings.imageRoute;
          log('both routes out: ' + txt(await gen({ prompt: 'A mug' }))); web.installed = wi; web.generate = wg;
        }
        const info = await HANDLERS['image:info'](); log('settings status: installed=' + info.installed + ' signedIn=' + info.signedIn + ' model=' + info.model + ' limit=' + (info.limit ? info.limit.resets : 'none'));
        await js("setView('settings')"); await sleep(600); await js("document.getElementById('setImg').scrollIntoView({block:'center'})"); await sleep(200); await snap('u-settings-gpt');
        log('settings text: ' + await js("document.getElementById('setImg').textContent") + ' | models=' + await js("document.getElementById('setImgModel').options.length"));
        await js("document.getElementById('setLoc').scrollIntoView({block:'center'})"); await sleep(1200); await snap('u-settings-local');
        log('local brain card: ' + await js("document.getElementById('setLoc').textContent") + ' | model options=' + await js("document.getElementById('setLocModel').options.length") + ' | work=' + await js("document.getElementById('setLocWork').value") + ' | toggles=' + await js("[...document.querySelectorAll('[data-w=\"loc\"]')].map(e=>e.dataset.set+':'+(e.type==='checkbox'?e.checked:e.value)).join(',')"));
        await js("document.querySelector('[data-w=\"loc\"][data-set=\"overseer\"]').click()"); await sleep(700); log('local brain toggle saved: overseer=' + JSON.stringify((store.state.settings.local || {}).overseer));
        await js("goHome()"); await sleep(200);
      } catch (e) { log('picture check failed: ' + (e.stack || e.message || e)); }
      // engine: search, export, digest, fork from a message
      const hits = await HANDLERS['search:messages']('lower third'); log('search "lower third": ' + hits.length + ' hits in ' + new Set(hits.map((h) => h.sid)).size + ' chats; first: ' + (hits[0] || {}).snip);
      const exp = await HANDLERS['chat:export'](main.id, { steps: true, to: path.join(store.DIR, 'export.md') }); const md = exp.path ? fs.readFileSync(exp.path, 'utf8') : '';
      log('export: ' + (exp.path ? md.split('\n').length + ' lines, has title=' + md.startsWith('# Trailer captions') + ' has You/Claude=' + (md.includes('## You') && md.includes('## Claude')) + ' has steps=' + md.includes('`Bash`') : JSON.stringify(exp)));
      const dg = await HANDLERS['digest']({ since: Date.now() - 60e3 }); log('digest: ' + dg.length + ' chats; ' + dg.slice(0, 3).map((d) => `${store.session(d.sid).title.slice(0, 18)}: ${d.turns}t ${d.steps}s ${d.files}f`).join(' | '));
      const pl = await HANDLERS['files:list']({ sid: main.id, q: 'cap' }); log('files:list cap: ' + pl.files.join(', '));
      const cfg = path.join(store.DIR, 'cfg'), sub = 'D--scratch'; fs.mkdirSync(path.join(cfg, 'projects', sub), { recursive: true });
      store.state.accounts.push({ id: 'tacct', label: 'test', configDir: cfg, color: '#888', signedIn: true });
      const cli = store.uid(); const src = mk('Fork source', { accountId: 'tacct', cliSessionId: cli, turns: 3 });
      const T = ['first question', 'second request', 'third follow-up']; const tl = []; let par = null;
      T.forEach((q, i) => { const u = store.uid(), a = store.uid(); tl.push({ type: 'user', uuid: u, parentUuid: par, sessionId: cli, message: { role: 'user', content: q } }); tl.push({ type: 'assistant', uuid: a, parentUuid: u, sessionId: cli, message: { role: 'assistant', content: [{ type: 'text', text: 'answer ' + (i + 1) }] } }); par = a; store.appendEvent(src.id, { k: 'user', text: q }); store.appendEvent(src.id, { k: 'text', text: 'answer ' + (i + 1) }); });
      fs.writeFileSync(path.join(cfg, 'projects', sub, cli + '.jsonl'), tl.map((j) => JSON.stringify(j)).join('\n') + '\n');
      const f1 = await HANDLERS['session:forkAt'](src.id, { n: 1 }); const c1 = store.session(f1.id) || {};
      const tf = c1.cliSessionId ? path.join(cfg, 'projects', sub, c1.cliSessionId + '.jsonl') : '';
      log('fork from last message: text="' + f1.text + '" fork turns=' + c1.turns + ' started=' + c1.started + ' Claude remembers ' + (tf && fs.existsSync(tf) ? fs.readFileSync(tf, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((j) => j.type === 'user').length : 'NO FILE') + ' user messages; shown ' + store.readEvents(c1.id).filter((e) => e.k === 'user').length + '; source still has ' + store.readEvents(src.id).filter((e) => e.k === 'user').length + ' and its transcript ' + fs.readFileSync(path.join(cfg, 'projects', sub, cli + '.jsonl'), 'utf8').split('\n').filter(Boolean).length + ' lines');
      const f3 = await HANDLERS['session:forkAt'](src.id, { n: 3 }); log('fork from first message: fresh chat=' + !(store.session(f3.id) || {}).started + ' text="' + f3.text + '"');
      let f9; try { f9 = await HANDLERS['session:forkAt'](src.id, { n: 9 }); } catch (e) { f9 = { error: e.message }; } log('fork from a missing message: ' + JSON.stringify(f9));
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_DESIGN) { // screenshots of every view for a design check (no Claude turns)
      const sid = store.uid();
      store.state.sessions.push({ id: sid, title: 'Trailer cut with new captions', accountId: (store.state.accounts[0] || {}).id, started: true, turns: 2, status: 'idle', kind: 'chat', createdAt: Date.now(), updatedAt: Date.now() });
      for (let i = 0; i < 6; i++) store.state.sessions.push({ id: store.uid(), title: ['Fix shader compile warnings', 'Forest scatter density pass', 'Website hero copy', 'Price tracker scrape', 'Rig retarget for Manny', 'Docs for mesh to groom'][i], accountId: (store.state.accounts[i % Math.max(1, store.state.accounts.length)] || {}).id, status: i === 1 ? 'running' : 'idle', kind: 'chat', createdAt: Date.now() - i * 4e6, updatedAt: Date.now() - i * 4e6, asking: i === 3 ? { kind: 'question', text: 'Which store?' } : undefined });
      const ev = [{ k: 'user', text: 'Make the trailer captions bolder and move them to the lower third.' },
        { k: 'tool', id: 't1', name: 'Bash', input: { command: 'npx remotion render Cap out/caps.webm' } }, { k: 'toolres', id: 't1', ok: true, text: 'Rendered 312 frames' },
        { k: 'text', text: '## Captions updated\n\nThe captions now use **Inter Bold 64** with a soft shadow and sit in the lower third.\n\n- Weight raised from 500 to 800\n- Safe area: 8% from the bottom\n- Shadow: 0 2px 12px at 45%\n\n```js\nconst cap = { font: \"Inter\", weight: 800 };\n```' },
        { k: 'result', ok: true, cost: 0.12, ms: 42000 },
        { k: 'user', text: 'Looks good. Now export a 9:16 version too.' }];
      ev.forEach((e) => store.appendEvent(sid, e));
      pushState(); await sleep(900);
      await shot('d-home');
      await js(`openSession(${JSON.stringify(sid)})`); await sleep(1200); await shot('d-chat');
      await js("$('btnPlus').click()"); await sleep(300); await shot('d-plus'); await js("$('plusMenu').hidden=true");
      await js("$('acctToggle').click()"); await sleep(400); await shot('d-accounts'); await js("$('acctToggle').click()");
      await js("$('btnFleet').click()"); await sleep(1200); await shot('d-fleet');
      await js("$('btnReview').click()"); await sleep(9000); await shot('d-review');
      win.webContents.on('console-message', (_e, lvl, msg) => { if (lvl >= 2) log('console: ' + msg); });
      await js("$('btnComputers').click()"); await sleep(800); log('computers modal hidden=' + await js("$('compModal').hidden+' disp='+getComputedStyle($('compModal')).display+' rect='+JSON.stringify($('compModal').getBoundingClientRect())+' top='+(document.elementFromPoint(innerWidth/2,innerHeight/2)||{}).className") + ' btn hidden=' + await js("$('btnComputers').hidden")); await shot('d-computers'); await js("$('cmClose').click()");
      await js("$('btnSlots').click()"); await sleep(2500); await shot('d-unreal');
      log('console errors: ' + (global.__designErrs || 0));
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_REWIND) { // rewind / remove any message, Claude's context cut to match, undo
      const dir = process.env.CLAUDEHUB_SELFTEST_REWIND, cfg = path.join(dir, 'cfg'), sub = 'D--scratch';
      fs.mkdirSync(path.join(cfg, 'projects', sub), { recursive: true });
      const acct = { id: 'tacct', label: 'test', configDir: cfg, color: '#888', signedIn: true };
      store.state.accounts.push(acct);
      const cli = store.uid(), sid = store.uid();
      const T = ['first question', 'second, faulty request', 'third follow-up'];
      const tl = []; let par = null;
      T.forEach((q, i) => { const u = store.uid(), a = store.uid(); tl.push({ type: 'user', uuid: u, parentUuid: par, sessionId: cli, message: { role: 'user', content: q } }); tl.push({ type: 'assistant', uuid: a, parentUuid: u, sessionId: cli, message: { role: 'assistant', content: [{ type: 'text', text: 'answer ' + (i + 1) }] } }); par = a; });
      const tfile = path.join(cfg, 'projects', sub, cli + '.jsonl');
      fs.writeFileSync(tfile, tl.map((j) => JSON.stringify(j)).join('\n') + '\n');
      store.state.sessions.push({ id: sid, title: 'Rewind test', accountId: 'tacct', cliSessionId: cli, started: true, turns: 3, status: 'idle', kind: 'chat', createdAt: Date.now(), updatedAt: Date.now() });
      T.forEach((q, i) => { store.appendEvent(sid, { k: 'user', text: q }); store.appendEvent(sid, { k: 'text', text: 'answer ' + (i + 1) }); });
      pushState(); await sleep(800);
      const ctx = () => { const s = store.session(sid); const f = path.join(cfg, 'projects', sub, s.cliSessionId + '.jsonl'); return s.cliSessionId ? (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((j) => j.type === 'user').map((j) => j.message.content).join(' / ') : 'MISSING ' + s.cliSessionId) : '(fresh)'; };
      const view = async () => (await js("[...document.querySelectorAll('#transcript .msg.user .bub')].map(b=>b.innerText).join(' / ')"));
      await js(`openSession(${JSON.stringify(sid)})`); await sleep(1200);
      log('start: view=' + await view() + ' | claude=' + ctx() + ' | buttons rwd=' + await js("document.querySelectorAll('#transcript .rwd').length") + ' rmv=' + await js("document.querySelectorAll('#transcript .rmv').length"));
      await js("document.head.appendChild(Object.assign(document.createElement('style'),{textContent:'#transcript .msg.user:nth-of-type(n) .uacts{opacity:1}'}))");
      await shot('rw-buttons');
      await js("document.querySelectorAll('#transcript .msg.user .rmv')[1].click()"); await sleep(1500);
      log('remove #2: view=' + await view() + ' | claude=' + ctx() + ' | box=' + JSON.stringify(await js("$('input').value")) + ' | bar=' + await js("$('undoHost').innerText") + ' | turns=' + store.session(sid).turns);
      await shot('rw-removed');
      await js("$('undoHost').querySelector('button').click()"); await sleep(1500);
      log('undo: view=' + await view() + ' | claude=' + ctx() + ' | cli=' + (store.session(sid).cliSessionId === cli) + ' | turns=' + store.session(sid).turns);
      await js("document.querySelectorAll('#transcript .msg.user .rwd')[2].click()"); await sleep(1500);
      log('rewind #3: view=' + await view() + ' | claude=' + ctx() + ' | box=' + JSON.stringify(await js("$('input').value")));
      await js("$('undoHost').innerHTML=''");
      await js("document.querySelectorAll('#transcript .msg.user .rmv')[0].click()"); await sleep(1500);
      log('remove #1: view=' + JSON.stringify(await view()) + ' | claude=' + ctx() + ' | started=' + store.session(sid).started);
      log('original transcript untouched: ' + (fs.readFileSync(tfile, 'utf8').split('\n').filter(Boolean).length === 6));
      log('DONE'); app.quit(); return;
    }
    if (process.env.CLAUDEHUB_SELFTEST_REVIEWONLY) {
      if (process.env.CLAUDEHUB_SELFTEST_ACCTS) {
        await js("$('acctToggle').click()"); await sleep(2500); await shot('accts');
        await js("(() => { const a = S.accounts[0]; a.signedIn = true; a.usage = { five: { pct: 100, resetsAt: Date.now() + 3600e3 }, week: { pct: 100, resetsAt: Date.now() + 30 * 3600e3 }, scoped: { fable: { pct: 83, resetsAt: Date.now() + 30 * 3600e3 } }, resets: { atLimit: true, grants: [{ id: 'x', label: 'One full limit reset (December 2026)', left: 1, endsAt: Date.parse('2026-12-25T07:59:00Z') }, { id: 'z', label: 'Another', left: 1, endsAt: Date.parse('2027-03-09T07:59:00Z') }] } }; for (const [i, n, w, f, h, r] of [[2, 'claude4', 0, 0, 72, false], [3, 'claude5-with-a-long-name', 99, 100, 40, true]]) S.accounts.push({ id: 't' + i, label: n, color: '#7a9', signedIn: true, enabled: true, cooldownUntil: 0, usage: { five: { pct: 0 }, week: { pct: w, resetsAt: Date.now() + h * 3600e3 }, scoped: { fable: { pct: f, resetsAt: Date.now() + h * 3600e3 } }, resets: r ? { atLimit: false, grants: [{ id: 'y' + i, label: 'r', left: 1, endsAt: Date.parse('2026-12-25T07:59:00Z') }] } : undefined } }); renderAccts(); $('acctPanel').hidden = true; $('acctToggle').click(); window.__ra = renderAccts; renderAccts = () => {}; })()");
        await sleep(500); await shot('resets-panel'); await new Promise((r) => setTimeout(r, 6000)); log('OVERFLOW ' + await js("(() => { const p = document.getElementById('acctScroll').getBoundingClientRect(); const o = [...document.querySelectorAll('#acctPanel *')].filter((e) => e.offsetParent && (e.getBoundingClientRect().right > p.right + 0.5 || (e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 && getComputedStyle(e).textOverflow !== 'ellipsis'))).slice(0, 12).map((e) => e.tagName + '#' + e.id + '.' + e.className + ' r=' + Math.round(e.getBoundingClientRect().right) + ' sw=' + e.scrollWidth + ' cw=' + e.clientWidth); const s = document.getElementById('acctScroll'); return JSON.stringify({ pr: Math.round(p.right), sw: s.scrollWidth, cw: s.clientWidth, o, st: [...document.querySelectorAll('#extAccts .xst')].map((e) => e.textContent + '|' + Math.round(e.getBoundingClientRect().right)) }); })()")); await shot('accts-after'); await js("$('acctPanel').hidden = true"); for (const [n, go] of [['home', "setView('session')"], ['settings', "$('btnSettings').click()"], ['review', "$('btnReview').click()"], ['sched', "$('btnSched').click()"]]) { await js(go); await new Promise((r) => setTimeout(r, 1500)); log('AUDIT ' + n + ' ' + await js("JSON.stringify((() => [...document.querySelectorAll('body *')].filter((e) => { if (!e.offsetParent || !e.clientWidth) return false; const s = getComputedStyle(e); if (s.textOverflow === 'ellipsis' || /auto|scroll/.test(s.overflowX)) return false; return e.scrollWidth > e.clientWidth + 2 && [...e.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()); }).slice(0, 15).map((e) => e.tagName + '#' + e.id + '.' + e.className + ' ' + e.scrollWidth + '>' + e.clientWidth + ' ' + e.textContent.trim().slice(0, 30)))())")); await shot('audit-' + n); } await js("setView('session')");
        await js("renderAccts = window.__ra; $('acctPanel').hidden = false"); await sleep(600); await shot('accts-compact');
        await js("$('acctToggle').click()");
        log('accts: ' + await js("$('acctBtnText').textContent + ' | sections=' + document.querySelectorAll('#acctScroll .prov-h').length + ' | ext rows=' + document.querySelectorAll('.xa').length + ' | addAny=' + !!$('btnAddAny') + ' | addAcct=' + !!$('btnAddAcct')"));
        await js("document.getElementById('acctScroll').scrollTop=1e5"); await sleep(400); await shot('accts-bottom');
        await js("document.body.click(); $('btnReview').click(); $('btnReview').click(); (()=>{const t=$('transcript'); t.innerHTML=Array.from({length:60},(_,i)=>'<div style=\"height:60px\">msg '+i+'</div>').join(''); t.style.maxHeight='400px'; t.style.overflowY='auto'; t.scrollTop=0;})()"); await sleep(800); await shot('jump-up');
        log('jump el: ' + await js("(()=>{const t=$('transcript');return 'sh='+t.scrollHeight+' ch='+t.clientHeight+' st='+t.scrollTop+' hidden='+$('jumpLatest').hidden})()")); log('jump visible (scrolled up): ' + await js("!$('jumpLatest').hidden")); await js("$('jumpLatest').click()"); await sleep(400); log('jump visible after click: ' + await js("!$('jumpLatest').hidden") + ' at bottom=' + await js("$('transcript').scrollHeight-$('transcript').scrollTop-$('transcript').clientHeight<6"));
        for (const th of ['mint', 'classic', 'sky']) {
          await js("document.getElementById('acctPanel').hidden = true; document.documentElement.dataset.theme = '" + th + "'; (() => { const b = $('btnSend'); b.disabled = false; b.classList.add('stop'); b.innerHTML = ic('stop', 17, 2.2); })()");
          await sleep(120); await shot('theme-' + th);
        }
        if (process.env.CLAUDEHUB_SELFTEST_FLOW) {
          const d = require('fs').readFileSync(process.env.CLAUDEHUB_SELFTEST_FLOW, 'utf8');
          await js("(() => { const x = " + d + "; x.ev.status = 'running'; x.ev.endedAt = 0; x.ev.agents[1].state = 'start'; x.ev.agents[1].last = 'Bash echo hi'; flowSteps = async () => {}; document.documentElement.dataset.theme = 'mint'; const t = $('transcript'); t.hidden = false; t.style.maxHeight = ''; t.innerHTML = ''; flowOpen.add(x.ev.id + ':' + x.ev.agents[0].id); const h = document.createElement('div'); h.style.cssText = 'position:fixed;left:520px;top:120px;width:760px;z-index:999;background:var(--bg)'; document.body.appendChild(h); flowCard('x', x.ev, h); const c = h.firstChild; c['_s' + x.ev.agents[0].id] = x.steps.map((s) => s.t === 'text' ? '<div class=\"fl-t\">' + s.text + '</div>' : '<details class=\"fl-c\" open><summary><b>' + s.name + '</b> ' + s.arg + '</summary><pre>' + s.out + '</pre></details>').join(''); flowDraw(c); })()");
          await sleep(500); await shot('flow');
        }
        log('fullscreen: ' + await win.webContents.executeJavaScript("document.getElementById('transcript').requestFullscreen().then(() => 'ok ' + !!document.fullscreenElement).catch((e) => 'ERR ' + e.message)", true));
        await js("document.exitFullscreen && document.fullscreenElement && document.exitFullscreen()");
        log('DONE'); app.quit(); return;
      }
      await js("$('btnReview').click()");
      for (let i = 0; i < 400 && !(await js('!!(RV.data && !RV.loading)')); i++) await sleep(500);
      await sleep(3000); await shot('review');
      log('review: ' + await js("$('rvStats').textContent + ' | groups=' + document.querySelectorAll('.rv-group').length + ' cards=' + document.querySelectorAll('.mcard').length + ' working-tagged=' + document.querySelectorAll('.mcard.work').length"));
      await js("document.querySelector('#rvTab [data-t=work]').click()"); await sleep(1500); await shot('review-work');
      log('review work: ' + await js("$('rvStats').textContent + ' | groups=' + document.querySelectorAll('.rv-group').length + ' cards=' + document.querySelectorAll('.mcard').length"));
      await js("document.querySelector('#rvTab [data-t=final]').click()"); await sleep(800); await js("$('rvFold').click()"); await sleep(500); await shot('review-folded');
      log('folded: ' + await js("document.querySelectorAll('.rv-group.folded').length + '/' + document.querySelectorAll('.rv-group').length + ' btn=' + $('rvFold').textContent + ' tabs=' + [...document.querySelectorAll('#rvTab button')].map(b=>b.textContent).join(' | ')"));
      log('models: ' + await js("[...$('selModel').options].map(o=>(o.parentElement.label||'')+':'+o.textContent).join(', ')"));
      await js("$('btnSettings').click()"); await sleep(4000); await js("(()=>{const h=[...document.querySelectorAll('#view-settings h3')].find(x=>x.textContent==='Other AIs'); if(h) h.scrollIntoView();})()"); await sleep(500); await shot('settings-ext');
      log('ext: ' + await js("(document.getElementById('setExt')||{}).innerText"));
      log('DONE'); app.quit(); return;
    }
    const proj = path.join(require('os').tmpdir(), 'hub-ui-proj'); fs.mkdirSync(proj, { recursive: true });
    if (!store.state.projects.some((p) => p.path === proj)) { store.state.projects.push({ id: store.uid(), name: 'hub-ui-proj', path: proj }); store.save(); pushState(); }
    await sleep(400);
    const a1 = store.state.accounts.find((a) => a.configDir.toLowerCase().endsWith('\\.claude')) || store.state.accounts[0];
    const pid = store.state.projects.find((p) => p.path === proj).id;
    const prompt = process.env.CLAUDEHUB_SELFTEST_PROMPT || 'Run one shell command that lists the files in the current folder. Then reply briefly using markdown: a level-2 heading, a 3-item bullet list, a 2-column table with 2 rows, and a 3-line js code block.';
    if (process.env.CLAUDEHUB_SELFTEST_PASTE) { // paste a generated screenshot into the prompt box like Ctrl+V does
      await js(`goHome(${JSON.stringify(pid)})`); await sleep(300);
      await js(`(async()=>{const c=document.createElement('canvas');c.width=320;c.height=200;const g=c.getContext('2d');g.fillStyle='#d22';g.fillRect(0,0,320,200);g.fillStyle='#fff';g.font='bold 64px sans-serif';g.fillText('HUB 42',30,125);const b=await new Promise(r=>c.toBlob(r,'image/png'));const dt=new DataTransfer();dt.items.add(new File([b],'image.png',{type:'image/png'}));$('input').dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));})()`);
      await sleep(1500);
      log('paste: chips=' + await js("document.querySelectorAll('#attBar .att').length") + ' sendEnabled=' + await js("!$('btnSend').disabled") + ' path=' + await js("(ATT['new']||[]).map(a=>a.path).join(',')"));
      await shot('pasted');
    }
    await js(`goHome(${JSON.stringify(pid)});$('selModel').value='haiku';$('selAcct').value=${JSON.stringify(a1.id)};$('input').value=${JSON.stringify(prompt)};$('input').dispatchEvent(new Event('input'));$('btnSend').click()`);
    let sid = null;
    for (let i = 0; i < 150; i++) {
      await sleep(1000);
      sid = await js('cur');
      const running = await js("document.querySelectorAll('.st.running').length");
      const done = await js("document.querySelectorAll('#transcript .result').length");
      if (i % 10 === 0) log(`t=${i}s cur=${sid} running=${running} results=${done}`);
      if (i === 3) { await js("$('input').value='Also add one sentence about why that matters.';$('input').dispatchEvent(new Event('input'));$('btnSend').click()"); await sleep(700); await shot('queued'); log('queue: ' + await js("(document.querySelector('#pend') || { innerText: 'nothing waiting' }).innerText.replace(/\\n+/g,' | ')")); }
      if (i === 6) await shot('streaming');
      if (i === 8) log('title while running: ' + JSON.stringify(await js("$('title').value")));
      if (done && !running) break;
    }
    await sleep(800);
    await js("document.querySelector('#transcript .tl') && (document.querySelector('#transcript .tl').open=true)");
    await sleep(200);
    await shot('chat');
    log('transcript: ' + (await js("document.getElementById('transcript').innerText")).replace(/\n+/g, ' | ').slice(0, 700));
    log('html tags: ' + await js("['h2','ul','table','.codeblk','.tl','.meta','.result'].map(s=>s+'='+document.querySelectorAll('#transcript '+s).length).join(' ')"));

    // Rewind the last exchange: text goes back to the box, the bubble disappears.
    const before = await js("document.querySelectorAll('#transcript .msg.user').length");
    await js('rewindLast(cur)'); await sleep(1500);
    log(`rewind: users ${before} -> ` + await js("document.querySelectorAll('#transcript .msg.user').length") + ' box=' + JSON.stringify(await js("$('input').value")));
    await js("$('input').value='';$('input').dispatchEvent(new Event('input'))");
    await js("$('acctToggle').click()"); await sleep(400); await shot('accounts');
    await js("document.body.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))"); await sleep(200);
    // Voice dictation started in one chat must land in that chat even after switching to another.
    await js("MIC.on=true;MIC.key=cur;MIC.base='';goHome()");
    await sleep(300);
    voice.emit('partial', 'draft words for the first chat'); await sleep(200);
    await js('MIC.on=false;MIC.finishing=true');
    voice.emit('final', 'draft words for the first chat');
    await sleep(400);
    log('voice: homeInput=' + JSON.stringify(await js("$('input').value")) + ' draftOfChat=' + JSON.stringify(await js(`draft[${JSON.stringify(sid)}]||''`)));
    await js(`setComposer(${JSON.stringify(sid)},'')`);

    // Composer menus and side panels
    await js("document.querySelector('.acct') && document.querySelector('.acct').click(); $('btnPlus').click()");
    await sleep(300); await shot('menus');
    await js("document.body.click(); notify({title:'Finished: Parser refactor',body:'Account 5 Â· Split parser.js into lexer and grammar modules; tests pass.',kind:'success'})");
    await sleep(300); await js("$('bell').click()"); await sleep(300); await shot('bell');
    await js("document.body.click(); $('btnFleet').click()"); await sleep(600); await shot('fleet');
    await reviewTest();
    log('DONE');
  } catch (e) { log('ERR ' + e.stack); }
  app.quit();
}

// Start with Windows (the user asked for it; a toggle in the + menu turns it off). At sign-in the window opens
// in the background without taking focus.
const AT_LOGIN = process.argv.includes('--at-login');
// Startup log (kept short) so a launch at sign-in that goes wrong can be diagnosed.
function bootLog(m) {
  try {
    const f = path.join(app.getPath('appData'), 'ClaudeHub', 'startup.log');
    let t = ''; try { t = fs.readFileSync(f, 'utf8').split('\n').slice(-200).join('\n'); } catch {}
    if (t && !t.endsWith('\n')) t += '\n';
    fs.writeFileSync(f, t + new Date().toISOString() + ' ' + m + '\n');
  } catch {}
}
bootLog(`start pid=${process.pid} atLogin=${AT_LOGIN} argv=${process.argv.slice(1).join(' ')}`);
process.on('uncaughtException', (e) => bootLog('uncaught: ' + (e && e.stack || e)));
app.on('will-quit', () => bootLog('quit'));
// Keep the Hub's own memory in RAM. Windows moves memory of quiet programs to the page file; when that file sits on a
// busy hard disk, reading it back takes minutes and the window shows "Not responding". A hard minimum working set
// for the window's processes keeps them resident (it does not grow memory use; it only stops Windows trimming it).
function pinMemory() {
  try {
    const want = { Browser: 384, Tab: 512, GPU: 256 };
    const list = app.getAppMetrics().filter((m) => want[m.type]).map((m) => `${m.pid}:${want[m.type]}`).join(',');
    if (!list) return;
    const ps = `$s='[DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint a,bool b,int p); [DllImport("kernel32.dll")] public static extern bool SetProcessWorkingSetSizeEx(IntPtr h,UIntPtr mn,UIntPtr mx,uint f); [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);'
$k=Add-Type -MemberDefinition $s -Name W -Namespace HubPin -PassThru
foreach($e in '${list}'.Split(',')){ $p,$mb=$e.Split(':'); $h=$k::OpenProcess(0x0500,$false,[int]$p); if($h -ne [IntPtr]::Zero){ $ok=$k::SetProcessWorkingSetSizeEx($h,[UIntPtr]([uint64]$mb*1MB),[UIntPtr]([uint64]4096MB),0x9); "$p=$ok"; [void]$k::CloseHandle($h) } }`;
    require('child_process').execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 30000 }, (e, out) => { if (e || /False/.test(out)) bootLog('pin memory: ' + (e ? e.message : out.trim().replace(/\s+/g, ' '))); else if (!pinMemory.logged) { pinMemory.logged = true; bootLog('pin memory: ' + out.trim().replace(/\s+/g, ' ')); } });
  } catch (e) { bootLog('pin memory failed: ' + e.message); }
}
// Note any moment the main thread was blocked, so a freeze can be traced to what caused it.
function watchLag() {
  let last = Date.now();
  setInterval(() => { const now = Date.now(), lag = now - last - 1000; last = now; if (lag > 3000) { bootLog(`main thread blocked for ${(lag / 1000).toFixed(1)} s`); if (lag < 600e3) require('./engine/lagprof').noteLag(); } }, 1000).unref();
  try { require('./engine/lagprof').start(store.DIR, bootLog); } catch {}
}
function applyLogin() {
  if (!app.isPackaged || process.env.CLAUDEHUB_SELFTEST) return;
  app.setLoginItemSettings({ openAtLogin: store.state.settings.openAtLogin !== false, path: process.execPath, args: ['--at-login'] });
}
app.whenReady().then(async () => {
  applyLogin();
  protocol.handle('hubmedia', (req) => serveMedia(req).catch((e) => new Response(String(e.message || e), { status: 500 })));
  if (!process.env.CLAUDEHUB_SELFTEST || process.env.CLAUDEHUB_SELFTEST_REMOTE || process.env.CLAUDEHUB_SELFTEST_SERVE) remote.init({
    map: require('./api-map'), handlers: HANDLERS,
    hostOnly: new Set(['win:do', 'companion:info', 'companion:set', 'companion:test', 'companion:forget', 'chat:export', 'ui:attention', 'ui:theme', 'files:reveal', 'image:folder', 'session:menu', 'account:login', 'account:logout', 'open:path', 'media:open', 'media:reveal', 'doc:open', 'doc:reveal', 'link:open', 'remote:set', 'remote:newkey', 'remote:copy', 'machines:open', 'machines:add', 'machines:remove', 'machines:chats', 'machines:frame', 'machines:do', 'project:open']),
    pair: pairFrom,
    farm: farmWorker(),
    senders: { 'voice:chunk': (ab) => voice.push(Buffer.from(ab)) },
    media: (req) => serveMedia(req).catch((e) => new Response(String(e.message || e), { status: 500 })),
    ping: () => ({ ok: true, name: require('os').hostname(), running: store.state.sessions.filter((s) => s.status === 'running' && s.kind !== 'subagent').length, asking: store.state.sessions.filter((s) => s.asking).length, chats: store.state.sessions.filter((s) => s.kind !== 'subagent').length }),
    onClients: () => {},
  });
  store.seedAccounts();
  require('./engine/models').start(() => pushState());
  runner.pruneEmpty(); for (const s of store.state.sessions) delete s.titling;
  require('./engine/relink').run(store, bootLog); // sub-chats that lost their parent go back under it
  // Which chats are waiting for an answer they asked with buttons (from what they already said).
  for (const s of store.state.sessions) { if (s.kind === 'subagent') continue; delete s.asking; try { for (const e of store.readEvents(s.id, 400)) runner.trackAsk(s.id, e); } catch {} }
  try { tasks.start(runner); } catch (e) { console.error('task tracker failed', e); } // every running task's process tree, for Stop / Pause
  await runner.enableDelegation().catch((e) => console.error('delegation bridge failed', e));
  // Chats run apart from the app (hosted.js): updating or restarting Claude Hub does not cut them off.
  if (!process.env.CLAUDEHUB_SELFTEST) { try { runner.hosting = require('./engine/hosted').install(); if (runner.hosting) { const back = runner.reattach(); if (back.length) bootLog('picked up ' + back.length + ' running chats'); } } catch (e) { bootLog('reattach failed: ' + e.message); } }
  createWindow();
  if (!process.env.CLAUDEHUB_SELFTEST || process.env.CLAUDEHUB_SELFTEST_PINMEM) { setTimeout(pinMemory, 8000); setInterval(pinMemory, 10 * 60e3); }
  watchLag();
  if (!process.env.CLAUDEHUB_SELFTEST) setTimeout(() => voice.prewarm(), 5000); // speech models load now, not when you press the mic
  if (!process.env.CLAUDEHUB_SELFTEST) setInterval(() => voice.spare(require('os').freemem() / 2 ** 30), 60e3);
  if (!process.env.CLAUDEHUB_SELFTEST) setTimeout(() => companion.init(runner), 6000); // the voice companion, when it is switched on
  slots.writePrio();
  if (!process.env.CLAUDEHUB_SELFTEST) runner.startAutoContinue();
  if (!process.env.CLAUDEHUB_SELFTEST) { manager.start(runner); localBrain.start(runner); }
  if (!process.env.CLAUDEHUB_SELFTEST) require('./engine/nighthold').start(runner); // 06:00: idle chats continue
  if (!process.env.CLAUDEHUB_SELFTEST || process.env.CLAUDEHUB_SELFTEST_SCHED) scheduler.start(runner);
  if (!process.env.CLAUDEHUB_SELFTEST) require('./engine/jobs').start(runner, (n) => send('hub:notify', n)); // renders and other long work that no chat has to wait for
  if (!process.env.CLAUDEHUB_SELFTEST) require('./engine/finished').start(runner); // agent and task chats go once their work is done
  slots.startWatch(runner); // live views of chats running elsewhere keep updating
  if (!process.env.CLAUDEHUB_SELFTEST) { try { const n = require('./engine/unrealtools').install(); if (n.length) bootLog('Unreal scripts updated: ' + n.join(', ')); } catch (e) { bootLog('Unreal scripts not updated: ' + e.message); } }
  if (!process.env.CLAUDEHUB_SELFTEST) { slots.startWatchdog(runner); slots.startAutopilot(runner); } // keeps the Unreal queue moving
  if (process.env.CLAUDEHUB_SELFTEST) return; // the self-test never renews or polls the real accounts
  // Refresh account quotas FIRST (capped at 6s so startup never stalls), THEN auto-resume interrupted sessions.
  const refreshP = runner.refreshAll().catch(() => {});
  setInterval(() => runner.refreshAll().catch(() => {}), 4 * 60 * 1000);
  await Promise.race([refreshP, new Promise((r) => setTimeout(r, 6000))]);
  for (const qs of store.state.sessions) if ((qs.queue || []).length) { runner.dropStale(qs); runner.tidyQueue(qs); } // automatic messages an older version queued twice
  setInterval(() => { try { runner.resumeQuota(); } catch {} }, 60e3); // chats that wait for quota
  const resumed = runner.resumeInterrupted();
  if (resumed.length) setTimeout(() => send('hub:notify', { title: 'Continuing ' + resumed.length + ' interrupted session' + (resumed.length > 1 ? 's' : ''), body: resumed.map((id) => (store.session(id) || {}).title).join(' · '), kind: 'info', sid: resumed[0] }), 2500);
  // Older copies of chats that moved between accounts share one file from now on (share.js); once after the start, then daily.
  const tidy = () => require('./engine/share').dedupe([...new Set(store.state.accounts.map((a) => a.configDir).filter(Boolean))], (id) => store.state.sessions.some((s) => s.cliSessionId === id && (runner.procs.has(s.id) || s.status === 'running')), (m) => fs.appendFile(path.join(app.getPath('appData'), 'ClaudeHub', 'startup.log'), `${new Date().toISOString()} ${m}\n`, () => {})).catch(() => {});
  setTimeout(tidy, 3 * 60e3); setInterval(tidy, 24 * 3600e3);
  require('./engine/disk').start((n) => send('hub:notify', n));
  if (!process.env.CLAUDEHUB_SELFTEST) require('./engine/memwatch').start(() => store.state.settings, (m) => send('hub:mem', m), (n) => send('hub:notify', n)); // free RAM and graphics memory, always shown
  require('./engine/keeper').start(runner); // the GitHub chat
  // Hosted Claude turns outlive a restart; any other running turn would be cut off, so an update waits for it.
  require('./engine/source').start((n) => send('hub:notify', n), () => require('electron').powerMonitor.getSystemIdleTime() >= 180 && [...runner.procs.values()].every((p) => p && p.meta && p.dir) && !store.state.sessions.some((s) => s.recovering)); // renders and Unreal go on: they do not run inside this app
  setTimeout(() => runner.backfillTitles().catch(() => {}), 20000);
});
// You clicked the Start menu / desktop icon while it already runs (e.g. started at sign-in): bring that window up.
app.on('second-instance', (_e, argv) => { if (win && !(argv || []).includes('--at-login')) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });
app.on('before-quit', () => { runner.shutdown(); if (!process.env.CLAUDEHUB_SELFTEST) slots.restarted(); try { require('./engine/proctrack').stopHelper(); } catch {} try { companion.stop(); } catch {} voice.cancel(); voice.unload(); store.save(true); require('./engine/later').flush(); });
app.on('window-all-closed', () => app.quit());
