'use strict';
// Everything that runs for the user, in one list with who started it, and Stop / Pause / Resume that act at once:
// - Hub chats and delegated tasks: their whole process tree (claude, every MCP server, anything they left running
//   in the background), plus their Unreal slot entries (released, or paused so they keep their place).
// - Workboard workers: killed and put on hold, so auto-dispatch never restarts them until the user resumes.
// - Unreal and Blender processes nobody here owns (another app's chat, opened outside the queue): who started them
//   is looked up in the chats' own transcripts (Claude and Codex); Stop ends them, Pause saves and closes Unreal
//   through the slot (it keeps its place) or freezes a Blender job until Resume.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { execFile } = require('child_process');
const store = require('./store');
const pt = require('./proctrack');
const slots = require('./slots');
const review = require('./review');

const HOME = os.homedir();
const WB = path.join(HOME, '.claude', 'tools', 'workboard');
const SLOTDIR = process.env.CLAUDEHUB_SLOTDIR || WB;
const TEST = path.resolve(SLOTDIR).toLowerCase() !== path.resolve(WB).toLowerCase();
const ADMIN = path.join(SLOTDIR, 'slot-admin.ps1');
const GUARD = path.join(HOME, '.claude', 'tools', 'ue-guard.ps1');
const TASKS = path.join(WB, 'state', 'tasks.json');
const EPOCH = 11644473600000; // ms from 1601 to 1970: process start times come as ms since 1601
const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
const run = (exe, args, timeout = 120000, cwd) => new Promise((res) => execFile(exe, args, { windowsHide: true, timeout, cwd, maxBuffer: 8 << 20, env: TEST ? Object.assign({}, process.env, { SLOT_DRYRUN: '1' }) : process.env }, (e, out, err) => res({ ok: !e, out: String(out || '').trim(), err: String(err || (e && e.message) || '').trim() })));
const admin = (args, timeout = 120000) => run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ADMIN, ...args], timeout);
const guard = (args, timeout = 180000) => (TEST ? Promise.resolve({ ok: true, out: 'self-test: no guard call' }) : run('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', GUARD, ...args], timeout));
const wb = (args) => (TEST ? Promise.resolve({ ok: true, out: 'self-test' }) : run('python', [path.join(WB, 'wb.py'), ...args], 60000, WB));

function slotFile() { try { return JSON.parse(fs.readFileSync(path.join(SLOTDIR, 'state', 'unreal-slot.json'), 'utf8').replace(/^﻿/, '')); } catch { return {}; } }
function wbTasks() { try { return JSON.parse(fs.readFileSync(TASKS, 'utf8')).tasks || {}; } catch { return {}; } }
const projName = (p) => (p ? path.basename(String(p)).replace(/\.uproject$/i, '') : '');
const notCon = (p) => !/^(conhost|openconsole)\.exe$/i.test(p.name); // console hosts: noise in the list
const busy = new Map(); // task id -> {op, at}: shown as "Stopping…" until it is done

// ---- the Unreal slot entries of a task ----------------------------------------------------------------------------
const hubOwners = (s) => ['hub-' + s.id.slice(0, 8)];
const hubSids = (s) => [s.cliSessionId, s.desktopId].filter(Boolean);
function slotEntries(owners, sids) {
  const s = slotFile(); const h = s.holder || null;
  const mine = (e) => !!(e && (owners.includes(e.owner) || (e.sid && sids.includes(e.sid))));
  const members = h ? arr(h.members).filter(mine) : [];
  return { h, members, queue: arr(s.queue).filter(mine), dropped: arr(s.dropped).filter(mine), paused: arr(s.pausedOwners).filter(mine) };
}
const hasSlot = (e) => e.members.length || e.queue.length || e.dropped.length || e.paused.length;
function slotText(e) {
  if (e.members.length) return `has Unreal (${projName(e.h.project)})`;
  if (e.queue.length) return `waiting for Unreal (${projName(e.queue[0].project)})`;
  return '';
}
// Unreal processes a stop must leave alone: the shared editor while other chats still work in it, their own
// headless jobs, and (for a pause) this task's own editor, which slot-admin saves before it closes it.
function protectFor(e, mode) {
  const keep = new Set(); const h = e.h; if (!h) return keep;
  const mineO = new Set(e.members.map((m) => m.owner));
  const others = arr(h.members).filter((m) => !mineO.has(m.owner));
  if (others.length && h.pid) keep.add(+h.pid);
  for (const m of others) if (m.job) keep.add(+m.job);
  if (mode === 'pause' && e.members.length && h.pid) keep.add(+h.pid);
  if (mode === 'pause') for (const m of e.members) if (m.job) keep.add(+m.job); // a headless render finishes first (slot-admin)
  return keep;
}
// Windowed apps a task may have opened (Blender GUI, Wisp, Tessera, Explorer) stay open: the user may be using them.
// Consoles, scripts, servers, encoders and Unreal are the task's own work and end with it.
const WORK = /^(cmd|powershell|pwsh|conhost|openconsole|windowsterminal|bash|sh|mintty|python|pythonw|py|node|uv|uvx|ffmpeg|ffprobe|ffplay|claude|git|ping|timeout|UnrealEditor|UnrealEditor-Cmd|ShaderCompileWorker|CrashReportClient|CrashReportClientEditor)\.exe$/i;
const keeper = (protect) => (x) => protect.has(x.pid) || (x.win && !WORK.test(x.name));
// Book the slot side of a stop or pause (in the background: the lock and Unreal's own save can take a while).
async function slotRelease(e, mode) {
  const out = [];
  for (const m of e.members) {
    const r = mode === 'pause' ? await admin(['pause', m.owner], 6 * 60e3) : await guard(['stop', e.h.project, '-Owner', m.owner]);
    out.push(`${m.owner}: ${(r.out || r.err).split('\n').pop()}`);
  }
  const rest = [...new Set([...e.queue, ...e.dropped, ...e.paused].map((x) => x.owner))].filter((o) => !e.members.some((m) => m.owner === o));
  if (rest.length) {
    if (mode === 'pause') { for (const o of new Set(e.queue.map((x) => x.owner))) { const r = await admin(['pause', o]); out.push(`${o}: ${r.out || r.err}`); } }
    else { const r = await admin(['remove', rest.join(',')]); out.push(`${rest.join(', ')}: ${r.out || r.err}`); }
  }
  return out;
}
// What a stop or pause does to the task's Unreal entries, in words.
function slotNote(e, mode) {
  const others = e.h ? arr(e.h.members).filter((m) => !e.members.some((x) => x.owner === m.owner)).length : 0;
  if (e.members.length && others) return `it leaves its shared Unreal (${projName(e.h.project)}); ${others} other chat${others > 1 ? 's' : ''} keep working in it`;
  if (e.members.length) return mode === 'pause' ? `its Unreal (${projName(e.h.project)}) is saved and closed (a running render finishes first); it keeps its place in the queue` : `its Unreal (${projName(e.h.project)}) is released to the next in the queue`;
  if (e.queue.length) return mode === 'pause' ? `its place in the Unreal queue (${projName(e.queue[0].project)}) is kept` : `taken out of the Unreal queue (${projName(e.queue[0].project)})`;
  if (e.dropped.length || e.paused.length) return mode === 'pause' ? '' : 'taken off the Unreal list';
  return '';
}
function procSummary(list) {
  const c = new Map(); for (const p of list) { const n = p.name.replace(/\.exe$/i, ''); c.set(n, (c.get(n) || 0) + 1); }
  return [...c].map(([n, k]) => (k > 1 ? `${n} ×${k}` : n)).join(', ');
}
const killedText = (r) => (r.killed.length ? `ended ${r.killed.length} process${r.killed.length > 1 ? 'es' : ''} (${procSummary(r.killed)})` : 'nothing was left running');

// ---- Hub chats -----------------------------------------------------------------------------------------------------
// Called by runner.stop after it has marked the chat stopped. Kills its tree, releases (or pauses) its Unreal entries.
async function stopHub(sid, mode) {
  const s = store.session(sid); // may already be deleted: its processes still end
  const e = s ? slotEntries(hubOwners(s), hubSids(s)) : { h: null, members: [], queue: [], dropped: [], paused: [] };
  const r = await pt.stop('hub:' + sid, keeper(protectFor(e, mode)));
  r.slotP = hasSlot(e) ? slotRelease(e, mode).catch((x) => [String(x.message || x)]) : null;
  r.slot = slotText(e);
  r.slotNote = slotNote(e, mode);
  r.text = killedText(r) + (r.kept.length ? `; left open: ${procSummary(r.kept)}` : '');
  return r;
}

// ---- Workboard workers ---------------------------------------------------------------------------------------------
function syncWorkboard() {
  for (const [id, t] of Object.entries(wbTasks())) {
    if (t.state === 'running' && t.pid && !pt.keys.has('wb:' + id)) pt.track('wb:' + id, t.pid, { kind: 'workboard', task: id, title: t.task || id });
  }
}
async function stopWb(id, mode) {
  const t = wbTasks()[id]; if (!t) throw new Error('no such Workboard task');
  if (t.pid && !pt.keys.has('wb:' + id)) pt.track('wb:' + id, t.pid, { kind: 'workboard', task: id, title: t.task || id });
  const e = slotEntries(['wb-' + id], [t.worker_session].filter(Boolean));
  const r = await pt.stop('wb:' + id, keeper(protectFor(e, mode)));
  const w = await wb(['stop', id, mode === 'pause' ? 'paused by the user (Claude Hub)' : 'stopped by the user (Claude Hub)']);
  r.slotP = hasSlot(e) ? slotRelease(e, mode).catch((x) => [String(x.message || x)]) : null;
  r.text = killedText(r) + (w.ok ? '; on hold, so the Workboard does not restart it' : `; could not put it on hold: ${w.err}`) + (slotNote(e, mode) ? '; ' + slotNote(e, mode) : '');
  return r;
}

// ---- who started a process (Unreal / Blender opened outside the Hub) ----------------------------------------------
// A launch command leaves distinctive words in the chat that ran it: the -log file name, the startup script, the
// project path. The newest transcript (Claude, any account, or Codex) that contains them is the one.
const ORIGIN = new Map(); // "pid:start" -> {label, app, file} | {pending}
const CODEX = path.join(HOME, '.codex', 'sessions');
function tokensOf(cmd) {
  const t = [];
  const log = /-(?:abs)?log=("?)([^"\s]+)\1/i.exec(cmd); if (log) t.push(path.basename(log[2]));
  const py = /ExecCmds="?py\s+([^",]+?\.py)/i.exec(cmd) || /-(?:script|ExecutePythonScript)="?([^"\s]+\.py)/i.exec(cmd); if (py) t.push(path.basename(py[1]));
  const proj = /([A-Za-z]:[\\/][^"]*?\.(?:uproject|blend))/i.exec(cmd); if (proj && !t.length) t.push(path.basename(proj[1]));
  return t.filter((x) => x.length >= 6);
}
async function filesSince(ms) {
  const out = [];
  for (const r of review.roots()) {
    let subs = []; try { subs = await fsp.readdir(path.join(r.dir, 'projects')); } catch {}
    for (const sub of subs) {
      let names = []; try { names = await fsp.readdir(path.join(r.dir, 'projects', sub)); } catch {}
      for (const n of names) if (n.endsWith('.jsonl')) { const f = path.join(r.dir, 'projects', sub, n); try { const st = await fsp.stat(f); if (st.mtimeMs >= ms) out.push({ f, m: st.mtimeMs, app: 'claude', root: r }); } catch {} }
    }
  }
  const day = (d) => path.join(CODEX, String(d.getFullYear()), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0'));
  for (const d of [new Date(ms), new Date()]) {
    let names = []; try { names = await fsp.readdir(day(d)); } catch {}
    for (const n of names) if (n.endsWith('.jsonl')) { const f = path.join(day(d), n); if (out.some((x) => x.f === f)) continue; try { const st = await fsp.stat(f); if (st.mtimeMs >= ms) out.push({ f, m: st.mtimeMs, app: 'codex' }); } catch {} }
  }
  return out.sort((a, b) => b.m - a.m);
}
function fileHas(f, toks) {
  return new Promise((res) => {
    let hit = false, tail = '';
    const s = fs.createReadStream(f, { encoding: 'utf8', highWaterMark: 1 << 20 });
    s.on('data', (d) => { const x = tail + d; if (toks.every((t) => x.includes(t))) { hit = true; s.destroy(); res(true); } tail = x.slice(-400); });
    s.on('close', () => { if (!hit) res(false); }); s.on('error', () => res(false));
  });
}
function codexTitle(file) {
  const id = (/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i.exec(file) || [])[1];
  try {
    const lines = fs.readFileSync(path.join(HOME, '.codex', 'session_index.jsonl'), 'utf8').split('\n');
    for (let i = lines.length - 1; i >= 0; i--) if (lines[i].includes(id)) { const j = JSON.parse(lines[i]); if (j.thread_name) return j.thread_name; }
  } catch {}
  return '';
}
async function whoStarted(p, cmd) {
  const key = p.pid + ':' + p.start;
  if (ORIGIN.has(key)) return ORIGIN.get(key);
  const toks = tokensOf(cmd || ''); if (!toks.length) { ORIGIN.set(key, null); return null; }
  ORIGIN.set(key, { pending: true });
  const startMs = p.start - EPOCH;
  let found = null;
  for (const x of await filesSince(startMs - 10 * 60e3)) {
    if (!(await fileHas(x.f, toks))) continue;
    if (x.app === 'codex') found = { app: 'Codex', label: `Codex chat “${codexTitle(x.f) || path.basename(x.f)}”`, file: x.f };
    else {
      const id = path.basename(x.f, '.jsonl');
      const hub = store.state.sessions.find((s) => s.cliSessionId === id || s.desktopId === id);
      const title = hub ? hub.title : review.titleFrom(await review.readSlice(x.f, 0, 96 * 1024)) || id.slice(0, 8);
      found = { app: hub ? 'Claude Hub' : x.root.label === 'Claude desktop' ? 'Claude desktop' : `Claude (${x.root.label})`, label: `${hub ? 'Hub chat' : 'Claude chat'} “${title}”`, file: x.f, hubSid: hub && hub.id, cliId: id };
    }
    break;
  }
  ORIGIN.set(key, found);
  return found;
}

// ---- the list ------------------------------------------------------------------------------------------------------
let RAW = { ue: [], at: 0 }; // command lines of Unreal processes, from the slot's own process read (slow: WMI)
async function ueInfo(runner) {
  const r = slots.raw && slots.raw();
  if (r && r.ue) RAW = { ue: arr(r.ue), at: Date.now() };
  if (Date.now() - RAW.at > 90e3 && !RAW.reading) { RAW.reading = true; slots.state(runner).catch(() => {}).finally(() => { RAW.reading = false; }); }
  return RAW.ue;
}
const ownerTitle = (o) => {
  let m;
  if ((m = /^hub-([0-9a-z]{8})/i.exec(o))) { const s = store.state.sessions.find((x) => x.id.startsWith(m[1])); return s ? `Hub chat “${s.title}”` : o; }
  if ((m = /^wb-(.+)$/.exec(o))) { const t = wbTasks()[m[1]]; return `Workboard task “${(t && t.task) || m[1]}”`; }
  if (o === 'user') return 'you';
  if (o === 'outside the slot') return '';
  return o;
};
async function list(runner) {
  if (!pt.snapAt || Date.now() - pt.snapAt > 5000) { try { await pt.snap(); } catch {} }
  syncWorkboard();
  const items = []; const now = Date.now();
  const owned = new Set(); for (const k of pt.list()) for (const p of k.procs) owned.add(p.pid);
  // Hub chats, delegated tasks, the Manager
  for (const s of store.state.sessions) {
    if (s.kind === 'subagent' || s.mirror) continue;
    const running = runner.procs.has(s.id);
    const procs = pt.live('hub:' + s.id).filter(notCon);
    const recentPause = s.paused && now - (s.pausedAt || 0) < 3 * 864e5;
    if (!running && !procs.length && !recentPause && !busy.has('hub:' + s.id)) continue;
    const parent = s.parentId && store.session(s.parentId); const a = store.account(s.accountId);
    const e = slotEntries(hubOwners(s), hubSids(s));
    items.push({
      id: 'hub:' + s.id, group: 'hub', sid: s.id, title: s.title,
      kind: s.role === 'manager' ? 'Manager' : s.kind === 'delegate' ? 'Delegated task' : s.kind === 'swarm' || s.kind === 'worker' ? 'Split-task worker' : 'Chat',
      state: busy.has('hub:' + s.id) ? busy.get('hub:' + s.id).op : running ? 'running' : s.paused ? 'paused' : 'background',
      by: s.turnBy || (running ? 'you' : ''), parent: parent ? parent.title : null, account: a ? a.label : null, model: s.model || null,
      since: running ? s.turnStartAt || s.updatedAt : (procs.length ? Math.min(...procs.map((p) => p.start - EPOCH)) : s.pausedAt),
      procs: procSummary(procs), nprocs: procs.length, slot: slotText(e), canResume: !!s.paused && !running,
    });
  }
  // Workboard workers
  for (const [id, t] of Object.entries(wbTasks())) {
    const hist = arr(t.history); const last = hist[hist.length - 1] || {};
    const live = t.state === 'running' && t.pid && pt.procs.has(+t.pid);
    const paused = t.state === 'hold' && /paused by the user/.test(last.event || '') && now / 1000 - (last.at || 0) < 3 * 86400;
    if (!live && !paused && !busy.has('wb:' + id)) continue;
    const procs = pt.live('wb:' + id).filter(notCon);
    const e = slotEntries(['wb-' + id], [t.worker_session].filter(Boolean));
    const start = hist.slice().reverse().find((h) => /^started on/.test(h.event || ''));
    items.push({
      id: 'wb:' + id, group: 'workboard', title: t.task || id, kind: 'Workboard task', task: id,
      state: busy.has('wb:' + id) ? busy.get('wb:' + id).op : live ? 'running' : 'paused',
      by: 'Workboard auto-dispatch' + (start ? ` (${start.event.replace(/^started on /, '')})` : ''), account: t.account || null,
      since: (t.started || 0) * 1000, procs: procSummary(procs), nprocs: procs.length, slot: slotText(e), canResume: paused, project: t.project || '',
    });
  }
  // Unreal and Blender processes no task above owns
  const ue = await ueInfo(runner); const sl = slotFile(); const h = sl.holder;
  for (const p of pt.procs.values()) {
    if (!/^(UnrealEditor|UnrealEditor-Cmd|blender)\.exe$/i.test(p.name) || owned.has(p.pid)) continue;
    const isUe = /^Unreal/i.test(p.name);
    if (!isUe && p.win) continue; // the user's own Blender window
    const u = ue.find((x) => x.pid === p.pid) || {};
    const startMs = p.start - EPOCH;
    let by = '', owners = [];
    if (isUe && h && +h.pid === p.pid) owners = arr(h.members).map((m) => m.owner);
    else if (isUe && h) owners = arr(h.members).filter((m) => +m.job === p.pid).map((m) => m.owner);
    by = owners.map(ownerTitle).filter(Boolean).join(', ');
    if (!by) {
      const o = ORIGIN.get(p.pid + ':' + p.start);
      if (o === undefined && u.cmd) whoStarted(p, u.cmd).then(() => runner.emit('state')).catch(() => {});
      by = o && o.label ? `${o.label} (${o.app})` : o && o.pending ? 'looking it up…' : (h && h.external && +h.pid === p.pid ? 'opened outside the Unreal queue (not found in any chat)' : 'unknown');
    }
    const id = `proc:${p.pid}:${p.start}`;
    const suspended = SUSPENDED.has(id);
    items.push({
      id, group: 'process', pid: p.pid, title: isUe ? `Unreal · ${projName(u.project) || 'project unknown'}` : 'Blender (background)',
      kind: isUe ? (p.name.match(/Cmd/i) ? 'Unreal (headless)' : 'Unreal editor') : 'Blender job',
      state: busy.has(id) ? busy.get(id).op : suspended ? 'paused' : 'running', by, since: startMs,
      slot: isUe && h && +h.pid === p.pid ? (h.external ? 'holds the Unreal slot (opened outside the queue)' : 'holds the Unreal slot') : '',
      boot: u.boot ? path.basename(u.boot) : '', canResume: suspended, slotOwner: isUe && h && +h.pid === p.pid ? h.owner : null,
    });
  }
  return { items, at: now };
}
const SUSPENDED = new Set();

// ---- actions -------------------------------------------------------------------------------------------------------
async function act(op, id, runner) {
  if (busy.has(id)) return { ok: true, note: 'already ' + busy.get(id).op };
  const [kind, ...rest] = id.split(':');
  const mode = op === 'pause' ? 'pause' : 'stop';
  if (op === 'resume') return resume(kind, rest, runner);
  busy.set(id, { op: mode === 'pause' ? 'pausing' : 'stopping', at: Date.now() }); runner.emit('state');
  try {
    if (kind === 'hub') return await runner.stop(rest.join(':'), { pause: mode === 'pause', by: 'you' });
    if (kind === 'wb') {
      const r = await stopWb(rest.join(':'), mode);
      if (r.slotP) r.slotP.then(() => runner.emit('state'));
      return { ok: true, text: r.text };
    }
    if (kind === 'proc') {
      const pid = +rest[0], start = +rest[1];
      const sl = slotFile(); const h = sl.holder;
      if (mode === 'pause') {
        const tree = await pt.treeOf(pid);
        if (/^Unreal/i.test((tree[0] || {}).name || '') && h && +h.pid === pid) { // save and close through the slot: it keeps its place
          busy.set(id, { op: 'pausing (saving and closing Unreal)', at: Date.now() }); runner.emit('state');
          const r = await admin(['pausegroup', h.owner], 6 * 60e3);
          return { ok: r.ok, text: r.out || r.err };
        }
        const r = await pt.suspendList(tree.filter((p) => p.pid !== pid || !start || p.start === start), true);
        SUSPENDED.add(id);
        return { ok: true, text: `paused ${r.filter((x) => x.result === 'suspended').length} process(es)` };
      }
      const tree = await pt.treeOf(pid);
      if (!tree.length || (start && tree[0].start !== start)) return { ok: true, text: 'it had already ended' };
      const r = await pt.killList(tree);
      SUSPENDED.delete(id);
      if (h && +h.pid === pid) admin(['kick']).then(() => runner.emit('state')); // the slot sees its holder is gone and moves on
      return { ok: true, text: `ended ${r.filter((x) => x.result === 'killed').length} process(es)` };
    }
    throw new Error('unknown task ' + id);
  } finally { busy.delete(id); runner.emit('state'); }
}
async function resume(kind, rest, runner) {
  if (kind === 'hub') return runner.resume(rest.join(':'));
  if (kind === 'wb') { const r = await wb(['run', rest.join(':')]); return { ok: r.ok, text: r.out || r.err }; }
  if (kind === 'proc') {
    const id = 'proc:' + rest.join(':'); const pid = +rest[0];
    const r = await pt.suspendList(await pt.treeOf(pid), false); SUSPENDED.delete(id); runner.emit('state');
    return { ok: true, text: `resumed ${r.filter((x) => x.result === 'resumed').length} process(es)` };
  }
  throw new Error('unknown task');
}
// For the sidebar badge: how many things run (cheap, no process reads).
function count(runner) {
  let n = 0;
  for (const s of store.state.sessions) if (s.kind !== 'subagent' && !s.mirror && (runner.procs.has(s.id) || pt.has('hub:' + s.id))) n++;
  for (const t of Object.values(wbTasks())) if (t.state === 'running') n++;
  return n;
}
function start(runner) {
  pt.init(store.DIR);
  pt.on('change', () => runner.emit('state'));
  setInterval(() => { try { syncWorkboard(); } catch {} }, 10e3);
  syncWorkboard();
}

module.exports = { start, list, act, count, stopHub, slotEntries, hubOwners, hubSids, whoStarted, tokensOf, busy, admin };
