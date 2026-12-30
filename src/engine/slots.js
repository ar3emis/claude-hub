// The machine-wide Unreal slot (owned by ~/.claude/tools/workboard/slot-lib.ps1): who holds Unreal, who waits, who was
// paused or interrupted, and which chat each entry belongs to. Changes go through slot-admin.ps1, which takes the
// same named mutex as every ue-guard call.
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const { execFile } = require('./off');
const store = require('./store');
const share = require('./share');
const review = require('./review');
const life = require('./lifecycle');
const tempstore = require('./tempstore');
const pt = require('./proctrack');

const WB = path.join(os.homedir(), '.claude', 'tools', 'workboard');
const SLOTDIR = process.env.CLAUDEHUB_SLOTDIR || WB; // the self-test points this at a copy, never the live slot
const ADMIN = path.join(SLOTDIR, 'slot-admin.ps1');
const LOG = path.join(SLOTDIR, 'state', 'unreal-slot.log');
const TASKS = path.join(WB, 'state', 'tasks.json');
// A self-test runs against a copy of the slot: its scripts then never close, kill or reopen a real Unreal process
// (SLOT_DRYRUN) and no real chat is woken or continued (2026-12-12: a test pause reached another chat's real job).
const TEST = path.resolve(SLOTDIR).toLowerCase() !== path.resolve(WB).toLowerCase();
const PSENV = TEST ? Object.assign({}, process.env, { SLOT_DRYRUN: '1' }) : process.env;

function ps(args, timeout = 60000) {
  return new Promise((res, rej) => {
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ADMIN, ...args], { windowsHide: true, timeout, maxBuffer: 16 << 20, env: PSENV }, (e, out, err) => {
      if (e) return rej(new Error((err || e.message || '').trim().split('\n').slice(-3).join(' ')));
      res(String(out).trim());
    });
  });
}

const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
const norm = (p) => String(p || '').replace(/\//g, '\\').toLowerCase();
const CASE = new Map();
const REAL = (p) => { if (!CASE.has(p)) { let r = p; try { r = fs.realpathSync.native(p); } catch {} CASE.set(p, r); } return CASE.get(p); };
const projBase = (p) => (p ? path.basename(REAL(p)).replace(/\.uproject$/i, '') : '');
// The slot stores lowercase paths: show the folder's real spelling. Three projects all called "MyProject" are
// told apart by the nearest folder that is not a generic one ("MyProject · demo two").
const GENERIC = /^(project|projects|proj|unreal|ue\d*|game|games|source|content|projects|workinprogress|existingproducts|tutorials)$/i;
function projLabel(p, all) {
  if (!p) return '';
  const base = projBase(p);
  const twins = (all || []).filter((x) => x && normProj(x) !== normProj(p) && projBase(x).toLowerCase() === base.toLowerCase());
  if (!twins.length) return base;
  let d = path.dirname(REAL(p));
  for (let n = 0; n < 4 && d && path.dirname(d) !== d; n++, d = path.dirname(d)) {
    const name = path.basename(d);
    if (!GENERIC.test(name) && name.toLowerCase() !== base.toLowerCase()) return `${base} · ${name.replace(/[_-]+20\d{6}$/, '').replace(/[_-]+/g, ' ')}`;
  }
  return base;
}
const projName = (p) => projBase(p);

// ---- transcripts -------------------------------------------------------------------------------------------------
const FILE_OF = new Map(); // cli session id -> transcript path
const META = new Map(); // transcript path -> {mtime, title, cwd}
async function findTranscript(id) {
  // The newest one: a chat that moved between accounts left older copies behind, and reading one of those made a chat
  // that was working look idle for hours (2026-12-17), so it was woken again or its Unreal was taken away.
  const seen = FILE_OF.get(id);
  if (seen && Date.now() - seen.at < 10 * 60e3) return share.newest(seen.all);
  const all = [];
  for (const r of review.roots()) {
    let subs = []; try { subs = await fsp.readdir(path.join(r.dir, 'projects')); } catch {}
    await Promise.all(subs.map(async (sub) => { const f = path.join(r.dir, 'projects', sub, id + '.jsonl'); try { await fsp.access(f); all.push(f); } catch {} })); // not in place: hundreds of looks on a busy disk stopped the app for 19 s (2026-12-30)
  }
  if (!all.length) return null;
  FILE_OF.set(id, { all, at: Date.now() });
  return share.newest(all);
}
const rootOf = (file) => review.roots().find((r) => norm(file).startsWith(norm(r.dir) + '\\'));
async function meta(file) {
  let st; try { st = await fsp.stat(file); } catch { return null; }
  const m = META.get(file);
  if (m && m.mtime === st.mtimeMs) return m;
  const head = await review.readSlice(file, 0, Math.min(st.size, 96 * 1024));
  const tail = st.size > 96 * 1024 ? await review.readSlice(file, Math.max(0, st.size - 96 * 1024), 96 * 1024) : '';
  let title = '';
  for (const x of (head + '\n' + tail).matchAll(/"type":"(?:custom-title|ai-title)"[^\n]*?"(?:customTitle|aiTitle|title)":"((?:[^"\\]|\\.)*)"/g)) { try { title = JSON.parse(`"${x[1]}"`); } catch {} }
  let prompt = false;
  if (!title) { title = review.titleFrom(head); prompt = true; }
  if (prompt && /^(you are|claude hub|continue|<)/i.test(title || '')) title = ''; // a worker's instructions are not a name
  const cwdM = head.match(/"cwd":"((?:[^"\\]|\\.)*)"/);
  let cwd = null; try { cwd = cwdM ? JSON.parse(`"${cwdM[1]}"`) : null; } catch {}
  const r = { mtime: st.mtimeMs, title, cwd, prompt };
  META.set(file, r);
  return r;
}

// The parts of a transcript's commands that can name a slot owner, cached by file size (transcripts only grow).
// Only short pieces around ue-guard / Owner / -Name / WORKBOARD_OWNER are kept (with the line's timestamp): keeping
// whole command lines of every chat from the last 24 h ran the Hub out of memory (2 GB) on 2026-12-12.
// A chat that works on the slot tooling itself mentions every name: it is only flagged, nothing of it is kept.
const CMDS = new Map();
const KEYS = /ue-guard|owner|-Name\b/gi;
const TOOLING = /slot-admin\.ps1|engine[\\/]+slots\.js|findowner\.js|ClaudeHub[\\/]+src/;
function fragments(l) {
  const ts = (l.match(/"timestamp":"([^"]+)"/) || [])[1];
  const wins = [];
  for (const m of l.matchAll(KEYS)) {
    const nameOnly = /^-name$/i.test(m[0]);
    const a = Math.max(0, m.index - (nameOnly ? 0 : 200)), b = Math.min(l.length, m.index + (nameOnly ? 90 : 420));
    const last = wins[wins.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b); else wins.push([a, b]);
    if (wins.length >= 24) break;
  }
  if (!wins.length) return null;
  return (ts ? `"timestamp":"${ts}" ` : '') + wins.map(([a, b]) => l.slice(a, b)).join(' \u2026 ');
}
async function commandLines(f) {
  const st = await fsp.stat(f);
  const c = CMDS.get(f);
  if (c && c.size === st.size) return c;
  const start = c && c.size < st.size ? c.size : 0;
  const out = { size: st.size, tooling: !!(start && c.tooling), lines: start && !c.tooling ? c.lines.slice() : [] };
  await new Promise((res, rej) => {
    const rl = require('readline').createInterface({ input: fs.createReadStream(f, { start, encoding: 'utf8' }), crlfDelay: Infinity });
    rl.on('line', (l) => {
      if (out.tooling || !l.includes('"tool_use"') || !l.includes('"input":{"command"') || !l.includes('"type":"assistant"')) return;
      if (TOOLING.test(l)) { out.tooling = true; out.lines = []; return; }
      const fr = fragments(l); if (fr) out.lines.push(fr);
    });
    rl.on('close', res); rl.on('error', rej);
  });
  CMDS.set(f, out);
  return out;
}

// Named owners ("my-game") are chosen by the session itself (-Owner / WORKBOARD_OWNER): find the transcript that says so.
const ARG = /(?:-Name|-Owner|WORKBOARD_OWNER\s*=)\s*[\\"']*([A-Za-z0-9][\w.-]{2,60})/g; // a name passed as the caller's identity
const CALL = /ue-guard\.ps1[\\"']*\s+(?:editor|headless)\s/i; // a real guard call, not a search for one
const NAMED = new Map(); // owner -> {file, at}
let namedBusy = false;
async function resolveNamed(list) {
  const proj = new Map(list.map((x) => [x.o, x.p]));
  const sinceOf = new Map(list.map((x) => [x.o, x.since ? new Date(x.since).getTime() : 0]));
  const owners = list.map((x) => x.o);
  const todo = owners.filter((o) => { const n = NAMED.get(o); return !n || (!n.file && Date.now() - n.at > 3 * 60e3); });
  if (!todo.length || namedBusy) return;
  namedBusy = true;
  try {
    const files = [];
    for (const r of review.roots()) {
      let subs = []; try { subs = await fsp.readdir(path.join(r.dir, 'projects')); } catch {}
      for (const sub of subs) {
        let names = []; try { names = await fsp.readdir(path.join(r.dir, 'projects', sub)); } catch {}
        for (const n of names) {
          if (!n.endsWith('.jsonl')) continue;
          const f = path.join(r.dir, 'projects', sub, n);
          try { const st = await fsp.stat(f); if (Date.now() - st.mtimeMs < 24 * 3600e3 && st.size < 2e9) files.push({ f, m: st.mtimeMs }); } catch {}
        }
      }
    }
    files.sort((a, b) => b.m - a.m);
    const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const res = todo.map((o) => {
      const pb = path.basename(proj.get(o) || '');
      return { o, re: new RegExp('(?:-Owner|WORKBOARD_OWNER)[^\\n]{0,16}?' + esc(o) + '(?![\\w-])'), pre: pb ? new RegExp('ue-guard\\.ps1[\\\\"\']*\\s+(?:editor|headless)\\s+[\\\\"\']*[A-Za-z]:[^"\\n]{0,240}?' + esc(pb), 'i') : null, hit: null, byProj: null, bestD: Infinity, since: sinceOf.get(o) };
    });
    const known = new Set(list.map((x) => x.o.toLowerCase()));
    for (const x of res) { x.own = new RegExp('\\$?Owner\\s*=\\s*[\\\\"\']*' + esc(x.o) + '(?![\\w-])', 'i'); x.word = new RegExp('(?<![\\w-])' + esc(x.o) + '(?![\\w-])'); x.best = 0; x.pb = path.basename(proj.get(x.o) || '').toLowerCase(); }
    for (const { f } of files) { // newest first, so among equally good matches the most recently active chat wins
      if (res.every((x) => x.best >= 5)) break;
      // Transcripts can be hundreds of MB: stream them and keep only the chat's own commands.
      let cl; try { cl = await commandLines(f); } catch { continue; }
      // Chats that work on the slot tooling itself (reading its state, debugging it) mention every name: skip them.
      if (cl.tooling) continue;
      // only the chat's own commands count, not text it read (another chat's state, logs, quoted examples)
      const cmds = cl.lines;
      if (!cmds.length) continue;
      if (!res.some((x) => cmds.some((l) => l.includes(x.o) || (x.pb && l.toLowerCase().includes(x.pb))))) continue;
      // A coordinator that seeds a queue or relays for others passes many different names: it is not any of them.
      const ids = new Set(); for (const l of cmds) for (const m of l.matchAll(ARG)) ids.add(m[1].toLowerCase());
      const named = [...ids].filter((n) => known.has(n)).length; // only names that are in the slot (not -Name UnrealEditor etc.)
      for (const x of res) {
        if (x.best >= 5) continue;
        let sc = 0;
        if (ids.has(x.o.toLowerCase())) sc += 3; // passes it as its own name: rec-queue.ps1 wait -Name procedural-vines
        if (cmds.some((l) => l.includes(x.o) && x.re.test(l) && CALL.test(l))) sc += 2; // ue-guard ... -Owner procedural-vines
        if (cmds.some((l) => l.includes(x.o) && x.own.test(l))) sc += 3; // a launcher script it wrote: param([string]$Owner = 'forest-scene')
        if (sc && x.pb && cmds.some((l) => l.toLowerCase().includes(x.pb))) sc += 1;
        if (named >= 2) sc -= 3; // passes two or more queue names: a coordinator, not one of them
        if (sc >= 3 && sc > x.best) { x.best = sc; x.hit = f; }
      }
      for (const x of res) {
        if (x.hit) continue;
        const lines = cmds.filter((l) => l.includes('ue-guard'));
        for (const l of lines) {
          // No owner name in the call: the chat whose guard call on this project came closest before it queued.
          if (x.pre && x.since && x.pre.test(l)) {
            const ts = Date.parse((l.match(/"timestamp":"([^"]+)"/) || [])[1] || '');
            const d = x.since - ts;
            if (ts && d > -90e3 && d < 30 * 60e3 && (!x.byProj || d < x.bestD)) { x.byProj = f; x.bestD = d; }
          }
        }
      }
    }
    // A guess by project never takes a chat that another queue name was matched to for certain.
    const sure = new Set(res.filter((x) => x.hit).map((x) => x.hit));
    for (const [o, n] of NAMED) if (n.file && !n.guess && !res.some((x) => x.o === o)) sure.add(n.file);
    for (const x of res) { if (!x.hit && x.byProj && sure.has(x.byProj)) x.byProj = null; NAMED.set(x.o, { file: x.hit || x.byProj, guess: !x.hit && !!x.byProj, at: Date.now() }); }
  } finally { namedBusy = false; }
}

// ---- Claude desktop chats: their own titles live in claude-code-sessions/**/local_*.json -------------------------
const DESK = new Map(); // cli session id -> {title, at}
let deskAt = 0;
async function desktopIndex() {
  if (Date.now() - deskAt < 60e3) return; deskAt = Date.now();
  const dirs = [path.join(process.env.APPDATA || '', 'Claude', 'claude-code-sessions')];
  try { for (const p of await fsp.readdir(path.join(os.homedir(), 'ClaudeProfiles'))) dirs.push(path.join(os.homedir(), 'ClaudeProfiles', p, 'claude-code-sessions')); } catch {}
  const walk = async (d, depth) => {
    let ents = []; try { ents = await fsp.readdir(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const f = path.join(d, e.name);
      if (e.isDirectory() && depth < 3) await walk(f, depth + 1);
      else if (e.isFile() && e.name.startsWith('local_') && e.name.endsWith('.json')) {
        try {
          const st = await fsp.stat(f); if (Date.now() - st.mtimeMs > 7 * 86400e3) continue;
          const j = JSON.parse(await fsp.readFile(f, 'utf8'));
          for (const id of [j.cliSessionId, j.lastAssistantCliSessionId]) if (id && j.title && (!DESK.has(id) || DESK.get(id).at < st.mtimeMs)) DESK.set(id, { title: j.title, at: st.mtimeMs });
        } catch {}
      }
    }
  };
  for (const d of dirs) await walk(d, 0);
}

// ---- workboard ---------------------------------------------------------------------------------------------------
function wbTasks() { try { return JSON.parse(fs.readFileSync(TASKS, 'utf8')).tasks || {}; } catch { return {}; } }

// ---- typical hold time, for "starts in about …" ------------------------------------------------------------------
function holdMinutes() {
  let lines = []; try { const t = fs.readFileSync(LOG, 'utf8'); lines = t.split('\n').slice(-3000); } catch {}
  const start = new Map(); const d = [];
  for (const l of lines) {
    const m = l.match(/^(\S+ \S+)\s+(granted|released|freed|paused holder): (?:holder )?(\S+)/); if (!m) continue;
    const t = new Date(m[1].replace(' ', 'T')).getTime();
    if (m[2] === 'granted') start.set(m[3], t);
    else if (start.has(m[3])) { const min = (t - start.get(m[3])) / 60e3; start.delete(m[3]); if (min > 0.5 && min < 240) d.push(min); }
  }
  const last = d.slice(-25).sort((a, b) => a - b);
  const med = last.length ? last[Math.floor(last.length / 2)] : 20;
  return Math.min(90, Math.max(5, med));
}

// ---- priority ------------------------------------------------------------------------------------------------------
// Chats marked Priority get the Unreal slot before everyone else (slot-lib.ps1 reads state\slot-priority.json).
// Hub chats are marked on the chat itself; chats from elsewhere by their queue name / conversation id.
function prioList() {
  const out = [];
  for (const x of store.state.sessions) if (x.priority) {
    out.push({ owner: 'hub-' + x.id.slice(0, 8), sid: x.cliSessionId || '', title: x.title || '' });
    if (x.desktopId && x.desktopId !== x.cliSessionId) out.push({ owner: '', sid: x.desktopId, title: x.title || '' });
  }
  for (const e of arr((store.state.settings || {}).slotPrio)) out.push({ owner: e.owner || '', sid: e.sid || '', title: e.title || '' });
  return out;
}
function prioSet() { const l = prioList(); return { owners: new Set(l.map((e) => e.owner).filter(Boolean)), sids: new Set(l.map((e) => e.sid).filter(Boolean)) }; }
// "Give Unreal to nobody until these are finished" (2026-12-17). Settings.slotOnly holds the chats; one
// that finishes (ALL DONE), or that the user stops, leaves the list, and an empty list lets everyone in again. The slot
// scripts read it from slot-priority.json; it lapses 30 min after Claude Hub last wrote it.
function onlyList() {
  const set = store.state.settings || {}; const ids = arr(set.slotOnly); if (!ids.length) return [];
  return ids.map((id) => store.session(id)).filter((s) => s && !s.userStopped && !s.paused && !(s.autoDone && s.status !== 'running'));
}
function setOnly(list) {
  const find = (id) => store.session(id) || store.state.sessions.find((x) => x.cliSessionId === id || (x.title || '').toLowerCase() === String(id).toLowerCase()) || store.session(OWN.get(id));
  const ss = arr(list).map(find).filter(Boolean);
  store.state.settings = store.state.settings || {}; store.state.settings.slotOnly = [...new Set(ss.map((s) => s.id))]; store.save(); writePrio();
  return ss.map((s) => s.title);
}
let PRIO_LAST = null, PRIO_AT = 0;
function writePrio() {
  const only = onlyList();
  if (arr((store.state.settings || {}).slotOnly).length !== only.length) { store.state.settings.slotOnly = only.map((s) => s.id); store.save(); }
  const names = (s) => [{ owner: 'hub-' + s.id.slice(0, 8), sid: s.cliSessionId || '', title: s.title || '' }, ...(s.desktopId && s.desktopId !== s.cliSessionId ? [{ owner: '', sid: s.desktopId, title: s.title || '' }] : []), ...[...OWN].filter(([, id]) => id === s.id).map(([o]) => ({ owner: o, sid: '', title: s.title || '' }))];
  const body = JSON.stringify(Object.assign({ items: prioList() }, only.length ? { only: only.flatMap(names), onlyUntil: Math.floor(Date.now() / 1000) + 1800 } : {}, { updated: new Date().toISOString() }), null, 1);
  const key = body.replace(/"updated":.*/, '').replace(/"onlyUntil":.*/, '');
  if (key === PRIO_LAST && !(only.length && Date.now() - PRIO_AT > 10 * 60e3)) return;
  PRIO_AT = Date.now();
  try { fs.mkdirSync(path.join(SLOTDIR, 'state'), { recursive: true }); fs.writeFileSync(path.join(SLOTDIR, 'state', 'slot-priority.json'), body); PRIO_LAST = key; } catch {}
}
function togglePrio(it, on) {
  if (it.hubSid) { const x = store.session(it.hubSid); if (x) { x.priority = on; store.save(); } }
  else {
    const st = store.state.settings; st.slotPrio = arr(st.slotPrio).filter((e) => e.owner !== it.owner && !(it.cliId && e.sid === it.cliId));
    if (on) st.slotPrio.push({ owner: it.owner, sid: it.cliId || '', title: it.title || '' });
    store.save();
  }
  writePrio();
}

// ---- state -------------------------------------------------------------------------------------------------------
let LAST = null; // last raw admin state
// A Claude Hub chat that waits for Unreal does not have to keep asking: the Hub keeps its place and wakes it the moment
// Unreal is its turn. Before this, waiting chats were woken every 10 minutes only to ask again and find it busy.
// Owner name in the queue -> Claude Hub chat id. Kept on disk: a detached script asks for Unreal under its owner name only
// (no chat id), also after the Hub restarted, and must still count as its chat (2026-12-18: "city-film").
const OWN_FILE = path.join(store.DIR, 'slot-owners.json');
// SURE: the chat itself asked under that name (its id was in the entry). Only such a link may wake a chat, and nothing
// weaker replaces it (2026-12-24: a script's entry without an id was matched by name to an older chat, which was woken
// while the real one was filming). Links saved before that date count as not sure until the chat asks again.
const SURE = new Set();
const OWN = new Map((() => { try { return Object.entries(JSON.parse(fs.readFileSync(OWN_FILE, 'utf8'))).map(([o, v]) => { if (v && v.sure) SURE.add(o); return [o, v && v.id || v]; }); } catch { return []; } })());
function own(owner, id) {
  if (!owner || (OWN.get(owner) === id && SURE.has(owner))) return;
  OWN.delete(owner); OWN.set(owner, id); SURE.add(owner);
  while (OWN.size > 300) { const o = OWN.keys().next().value; OWN.delete(o); SURE.delete(o); }
  try { fs.writeFileSync(OWN_FILE, JSON.stringify(Object.fromEntries([...OWN].map(([o, v]) => [o, SURE.has(o) ? { id: v, sure: true } : v])), null, 1)); } catch {}
}
function chatWants(s) { return !!(s && !s.recovering && !s.archived && !s.userStopped && !s.paused && !s.autoDone && !s.autoAsks && !s.asking && !s.mirror); }
function parked(runner) {
  if (!autopilotOn()) return [];
  const q = arr((LAST && LAST.slot && LAST.slot.queue));
  return q.filter((e) => { const s = e && store.session(OWN.get(e.owner)); return s && chatWants(s) && !runner.procs.has(s.id) && s.status !== 'running'; }).map((e) => e.owner);
}
// Where a Claude Hub chat stands in the Unreal queue: { state: holding | waiting | paused, owner, project }, or null.
function slotOf(s, f = slotFile()) {
  if (!f || !s) return null;
  const mine = (e) => e && (OWN.get(e.owner) === s.id || (e.sid && (e.sid === s.cliSessionId || e.sid === s.desktopId)) || e.owner === 'hub-' + s.id.slice(0, 8));
  const h = f.holder;
  if (h && (mine(h) || arr(h.members).some(mine))) return { state: 'holding', pid: h.pid, owner: (arr(h.members).find(mine) || h).owner, project: h.project };
  const q = arr(f.queue).find(mine); if (!q) return null;
  return { state: arr(f.pausedOwners).some((p) => p.owner === q.owner) ? 'paused' : 'waiting', owner: q.owner, project: q.project };
}
async function owner(o, raw, runner, ent) {
  const procs = arr(raw.procs);
  const alivePid = (pid) => procs.some((p) => p.pid === pid);
  const aliveSid = (sid) => sid && procs.some((p) => p.sid === sid);
  const info = { owner: o, kind: 'unknown', title: o, cliId: null, hubSid: null, task: null, alive: null, file: null, account: null };
  let m;
  if ((m = o.match(/^hub-([0-9a-z]{8})/i))) {
    const s = store.state.sessions.find((x) => x.id.startsWith(m[1]));
    if (s) Object.assign(info, { kind: 'hub', hubSid: s.id, title: s.title, cliId: s.cliSessionId || null, alive: runner.procs.has(s.id) });
  } else if ((m = o.match(/^wb-(.+)$/))) {
    const t = wbTasks()[m[1]];
    info.kind = 'workboard'; info.task = m[1];
    if (t) {
      info.title = t.task || t.project || m[1];
      const ses = arr(t.sessions); const last = ses[ses.length - 1];
      if (last && last.path) { info.file = last.path; info.cliId = last.id; }
      info.alive = !!(t.live || (last && aliveSid(last.id)));
    }
  } else if ((m = o.match(/^claude-(\d+)$/))) {
    info.kind = 'chat';
    const p = procs.find((x) => x.pid === +m[1]);
    info.alive = alivePid(+m[1]);
    if (p && p.sid) info.cliId = p.sid;
    else { const known = LAST_OWNER.get(o); if (known) info.cliId = known; }
  } else if (o === 'user') {
    Object.assign(info, { kind: 'user', title: 'You' });
  } else if (/^chat-[0-9a-f]{8}$/i.test(o) || /^shell-\d+$/.test(o)) {
    info.kind = 'chat';
  } else {
    info.kind = 'chat';
    const n = NAMED.get(o); if (n && n.file) { info.file = n.file; info.cliId = path.basename(n.file, '.jsonl'); info.byName = true; }
  }
  // An entry without a chat id (a script the chat left running): the chat that last asked under this name itself.
  const mine = info.kind === 'chat' && !(ent && ent.sid) && !/^claude-\d+$/.test(o) && SURE.has(o) && store.session(OWN.get(o));
  if (mine) Object.assign(info, { hubSid: mine.id, title: mine.title, cliId: mine.cliSessionId || null, file: null, byName: false, alive: runner.procs.has(mine.id) || mine.status === 'running' });
  if (ent && ent.sid) info.byName = false;
  if (ent && ent.sid && ent.sid !== info.cliId && info.kind !== 'hub') { // the guard recorded exactly which chat called it
    info.cliId = ent.sid; info.file = null; info.alive = alivePid(ent.cpid) || aliveSid(ent.sid);
    if (info.kind === 'unknown') info.kind = 'chat';
  }
  if (info.cliId && !info.file) info.file = await findTranscript(info.cliId);
  if (info.cliId) {
    LAST_OWNER.set(o, info.cliId);
    const hub = store.state.sessions.find((x) => x.cliSessionId === info.cliId);
    if (hub && !info.hubSid) { info.hubSid = hub.id; if (info.kind !== 'workboard') info.title = hub.title; }
    info.alive = !!(info.alive || aliveSid(info.cliId) || (hub && runner.procs.has(hub.id)));
  }
  if (info.file) {
    const mt = await meta(info.file);
    if (mt) {
      const dk = info.cliId && DESK.get(info.cliId);
      if (info.kind !== 'workboard' && !info.hubSid) info.title = (dk && dk.title) || (mt.prompt && !/^(shell|claude|chat|hub)-|^user$/.test(o) ? '' : mt.title) || info.title;
      if (NAMED.get(o) && NAMED.get(o).guess && !(ent && ent.sid)) info.guess = true;
      info.cwd = mt.cwd; info.lastActive = mt.mtime;
      if (info.alive == null) info.alive = Date.now() - mt.mtime < 3 * 60e3;
    }
    const r = rootOf(info.file); if (r) info.account = r.label;
  }
  if (!info.title || info.title === o) info.title = readableName(o, info);
  return info;
}
// Never show a machine name ("shell-73272", "claude-18448"): a name the chat chose is tidied, the rest say what they are.
function readableName(o, info) {
  if (o === 'outside the slot') return 'Opened outside the queue';
  if (/^(shell|claude)-\d+$|^chat-[0-9a-f]{8}$|^hub-[0-9a-z]{8}$/i.test(o)) return info && info.cwd ? `Chat in ${path.basename(info.cwd)}` : 'Chat (title not found yet)';
  const s = o.replace(/^wb-/, '').replace(/[_-]+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}
const LAST_OWNER = new Map();

// One state read at a time: the pane, the autopilot, the Manager and the live views all ask, and every read starts a
// PowerShell process. Callers that ask while one runs share its answer.
let STATE_P = null, STATE_DIRTY = false, QUICK = false;
// Right after a click (pause, resume, reorder) the pane is redrawn from the slot file itself, which the action has just
// written: a full read starts PowerShell and lists processes (~12 s on a busy machine). The next poll reads in full.
function state(runner) {
  if (QUICK && LAST) { QUICK = false; STATE_DIRTY = true; return stateNow(runner, true).catch(() => state(runner)); }
  if (STATE_P && !STATE_DIRTY) return STATE_P;
  STATE_DIRTY = false; // something changed (a pause, a reorder): the read in flight is stale, read again after it
  const before = STATE_P || Promise.resolve();
  const mine = before.catch(() => {}).then(() => stateNow(runner)).finally(() => { if (STATE_P === mine) STATE_P = null; });
  STATE_P = mine;
  return mine;
}
function slotFile() { try { return JSON.parse(fs.readFileSync(path.join(SLOTDIR, 'state', 'unreal-slot.json'), 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } }
async function stateNow(runner, quick) {
  let raw;
  if (quick) { const f = slotFile(); if (!f) throw new Error('slot file unreadable'); raw = Object.assign({}, LAST, { slot: Object.assign({ pausedOwners: [], dropped: [] }, f) }); }
  else { const keep = parked(runner); raw = JSON.parse(await ps(keep.length ? ['state', keep.join(',')] : ['state'])); LAST = raw; }
  const s = raw.slot || {};
  writePrio();
  const PR = prioSet();
  const isPrio = (q) => PR.owners.has(q.owner) || (q.sid && PR.sids.has(q.sid));
  const lent = new Set(arr(s.lent).map((l) => l.owner)), rest = arr(s.queue).filter((q) => !isPrio(q));
  // As the slot serves them: priority chats, then those that lent it out while not using it, then the others.
  const served = [...arr(s.queue).filter(isPrio), ...rest.filter((q) => lent.has(q.owner)), ...rest.filter((q) => !lent.has(q.owner))];
  const last = new Set(arr(s.yield)), mine = [...served.filter((q) => !last.has(q.owner)), ...served.filter((q) => last.has(q.owner))];
  // The scripts say who is served next; the order above is for a computer whose own scripts do not.
  const rank = new Map(arr(s.order).map((o, i) => [o, i])), queue = rank.size ? [...mine].sort((a, b) => (rank.get(a.owner) ?? 1e9) - (rank.get(b.owner) ?? 1e9)) : mine;
  const paused = new Set(arr(s.pausedOwners).map((p) => p.owner));
  const h = s.holder || null;
  const more = arr(s.more); // further projects, each on a graphics card of its own
  // The chats on the project that has Unreal (a holder written by older code counts its owner as the one member).
  const members = h ? (Array.isArray(h.members) ? h.members : h.members ? [h.members] : (h.external && h.owner === 'outside the slot' ? [] : [{ owner: h.owner, mode: h.mode, since: h.since, sid: h.sid, cpid: h.cpid }])) : [];
  const all = [...more.map((m) => m.owner), ...members.map((m) => m.owner), ...queue.map((q) => q.owner), ...arr(s.dropped).map((d) => d.owner)].filter(Boolean);
  const ent = new Map([...arr(s.dropped), ...queue, ...more, ...members].filter(Boolean).map((x) => [x.owner, x]));
  const named = all.filter((o) => !/^(hub-|wb-|claude-\d|chat-[0-9a-f]{8}$|shell-\d|user$)/.test(o)).map((o) => ({ o, p: (ent.get(o) || {}).project || (h && h.project), since: (ent.get(o) || {}).since }));
  resolveNamed(named).catch(() => {}); // fills in over the next polls
  await desktopIndex();
  const ue = arr(raw.ue);
  const wd = await readWatchdog();
  const wdRow = (pid, proj) => arr(wd.unreal).find((r) => (pid && r.pid === pid) || (proj && normProj(r.project) === normProj(proj))) || null;
  const hold = holdMinutes();
  const now = Date.now();
  const items = [];
  let eta = 0;
  let unreal = null; // what is open for the holder's project, shared by its chats
  if (h) {
    const u = ue.find((x) => x.pid === h.pid);
    const elapsed = (now - new Date(h.since).getTime()) / 60e3;
    eta = Math.max(2, hold - elapsed);
    unreal = { project: h.project, since: h.since, turnMin: h.turnMin || null, idleMin: h.idleMin || null, gpu: more.length ? h.gpuName || '' : '', uePid: h.pid || null, ueMb: u ? u.mb : null, mode: h.mode, state: h.pid ? 'active' : 'starting', procs: ue.filter((x) => normProj(x.project) === normProj(h.project)).map((x) => ({ pid: x.pid, gui: x.gui, mb: x.mb })) };
    if (u) {
      unreal.ueBoot = u.boot || ''; unreal.ueStarted = u.started || h.since;
      const prev = CPU.get(u.pid); CPU.set(u.pid, { cpu: u.cpu, t: now });
      if (prev && now > prev.t) unreal.ueCpu = Math.round(((u.cpu - prev.cpu) / ((now - prev.t) / 1000)) * 100 / require('os').cpus().length);
    }
    if (h.external) unreal.external = true; // Unreal was started outside the slot and counted as this project's
    unreal.ueOpen = ue.some((x) => normProj(x.project) === normProj(h.project));
    if (h.noUeSince) unreal.noUeMin = Math.max(0, (now - new Date(h.noUeSince).getTime()) / 60e3);
    const w = wdRow(u && u.pid, h.project);
    if (w) unreal.wd = { ...w, at: wd.at };
    if (h.pauseAfter) unreal.pauseAfter = true; // Pause was pressed while it renders: carried out when that has ended
    try { // Unreal's own log: proof the job is (or is not) still doing something, whatever its chats say
      const lf = path.join(path.dirname(h.project), 'Saved', 'Logs', path.basename(h.project, path.extname(h.project)) + '.log');
      const st = await fsp.stat(lf);
      if (st.mtimeMs >= new Date(h.since).getTime() - 60e3) {
        const tail = await review.readSlice(lf, Math.max(0, st.size - 16384), Math.min(st.size, 16384));
        const ln = tail.split(/\r?\n/).map((l) => l.replace(/^\[[^\]]*\]\[[^\]]*\]/, '').trim()).filter((l) => l && !/^Log(Slate|Tick|Stats|RHI|D3D|Shader|Derived|Streaming)/.test(l)).pop() || '';
        unreal.ueLog = { at: st.mtimeMs, line: ln.slice(0, 220) };
        unreal.writeFailure = life.diskFailure(tail, h.since);
      }
    } catch {}
    for (const m of members) {
      const i = await owner(m.owner, raw, runner, m);
      const it = { ...i, ...unreal, state: unreal.state, mode: m.mode || h.mode, since: h.since, joined: m.since || h.since, lead: m.owner === h.owner, member: true, sessionGone: i.alive === false, job: m.job || 0 };
      if (m.owner === h.owner && i.lastActive && i.lastActive < new Date(h.since).getTime() + 30e3) it.bgJob = true; // got the slot from a background command and has not written since
      const hs = i.hubSid && store.session(i.hubSid), use = hs && hs.ueUse;
      if (use && now - use.at < 4 * 3600e3) { const c = use.by && store.session(use.by); it.use = { sid: c ? c.id : hs.id, agent: c ? c.title : '', what: use.what }; }
      it.working = !!((i.lastActive && now - i.lastActive < 10 * 60e3) || (m.job && ue.some((x) => x.pid === m.job)));
      items.push(it);
    }
    if (!members.length) items.push({ owner: h.owner, kind: 'unknown', title: readableName(h.owner, null), ...unreal, state: unreal.state, mode: h.mode, since: h.since, lead: true, member: true, nobody: true });
  }
  for (const m of more) {
    const i = await owner(m.owner, raw, runner, m);
    const u = ue.find((x) => x.pid === m.pid);
    items.push({ ...i, state: m.pid ? 'active' : 'starting', project: m.project, mode: m.mode, since: m.since, joined: m.since, lead: true, member: true, lane: m.owner, ueMb: u ? u.mb : null, working: !!(u || (i.lastActive && now - i.lastActive < 10 * 60e3)) });
  }
  let k = 0;
  for (const q of queue) {
    const i = await owner(q.owner, raw, runner, q);
    const pollAge = (now - new Date(q.lastPoll).getTime()) / 60e3;
    const relaunch = !!(q.relaunch && q.relaunch.exe);
    let st = paused.has(q.owner) ? 'paused' : (i.alive === false && pollAge > 3 && !relaunch) ? 'interrupted' : (pollAge > 3 && !relaunch) ? 'stalled' : 'waiting';
    const it = { ...i, state: st, project: q.project, mode: q.mode, since: q.since, lastPoll: q.lastPoll };
    const hubChat = i.hubSid && store.session(i.hubSid);
    if (hubChat && hubChat.status === 'running' && (st === 'interrupted' || st === 'stalled')) st = 'waiting'; // it is working right now
    // A chat that wrote in the last 10 min, or whose turn runs, is at work between two asks, not stopped.
    if ((st === 'interrupted' || st === 'stalled') && (i.lastActive && now - i.lastActive < 10 * 60e3 || i.hubSid && runner.procs.has(i.hubSid))) it.state = st = 'waiting';
    if (st === 'interrupted') it.reason = 'its chat is not running any more';
    if (st === 'stalled') {
      const act = await chatActivity(i);
      it.chat = act;
      it.reason = `its chat stopped asking ${Math.round(pollAge)} min ago${act.label ? ' · ' + act.label : ''}`;
    }
    items.push(it);
  }
  for (const d of arr(s.dropped)) {
    if (items.some((x) => x.owner === d.owner)) continue;
    const i = await owner(d.owner, raw, runner, d);
    if (i.hubSid && (store.session(i.hubSid) || {}).status === 'running') continue; // back at work: the old note is out of date
    items.push({ ...i, state: 'interrupted', project: d.project, mode: d.mode, since: d.since, at: d.at, reason: d.reason });
  }
  for (const it of items) if (it.hubSid && !it.byName) own(it.owner, it.hubSid);
  for (const it of items) it.prio = PR.owners.has(it.owner) || (it.cliId && PR.sids.has(it.cliId)) || (it.hubSid && !!(store.session(it.hubSid) || {}).priority);
  const chatKey = (x) => (!x.guess && (x.file || x.cliId)) || (/^shell-/.test(x.owner) ? 'shell:' + x.project : x.owner);
  { const seen = new Set(); for (let n = 0; n < items.length; n++) { const key = chatKey(items[n]); if (seen.has(key)) items.splice(n--, 1); else seen.add(key); } }
  // Free slot with chats queued: let the admin script move idle entries out of the way and reopen a resumed editor.
  if (!h && !s.userHold && queue.length && !ue.length && Date.now() - KICKED > 20e3) { KICKED = Date.now(); ps(['kick'], 60e3).catch(() => {}); }
  const finished = (await recentFinished(items.map((x) => x.owner), raw, runner)).filter(function (x) { const key = chatKey(x); if (this.has(key)) return false; this.add(key); return true; }, new Set(items.map(chatKey)));
  // Names: same-named projects get the folder that tells them apart.
  const projs = [...new Set([...items, ...finished].map((x) => x.project).filter(Boolean))];
  for (const x of [...items, ...finished]) x.projectName = projLabel(x.project, projs);
  // Groups for the pane: the project that has Unreal, then one entry per waiting project in queue order.
  const groups = [];
  if (h) groups.push({ project: h.project, name: projLabel(h.project, projs), now: true, ...unreal, chats: items.filter((x) => x.member && !x.lane) });
  for (const m of more) groups.push({ project: m.project, name: projLabel(m.project, projs), now: true, since: m.since, mode: m.mode, gpu: m.gpuName || '', state: m.pid ? 'active' : 'starting', procs: ue.filter((x) => normProj(x.project) === normProj(m.project)), ueOpen: ue.some((x) => normProj(x.project) === normProj(m.project)), idleMin: m.idleMin || null, turnMin: m.turnMin || null, chats: items.filter((x) => x.lane === m.owner) });
  let g = 0;
  for (const it of items.filter((x) => !x.member && x.state !== 'interrupted')) {
    let grp = groups.find((x) => !x.now && normProj(x.project) === normProj(it.project));
    if (!grp) { grp = { project: it.project, name: projLabel(it.project, projs), chats: [] }; groups.push(grp); }
    grp.chats.push(it);
  }
  for (const grp of groups.filter((x) => !x.now)) {
    grp.state = grp.chats.some((x) => x.state === 'waiting') ? 'waiting' : grp.chats.every((x) => x.state === 'paused') ? 'paused' : 'stalled';
    if (grp.state === 'waiting') { grp.etaMin = Math.round(eta + g * hold); g++; }
    grp.prio = grp.chats.some((x) => x.prio);
    grp.since = grp.chats.map((x) => x.since).sort()[0];
  }
  const managed = new Set([h && h.pid, ...more.map((m) => m.pid)].filter(Boolean));
  const holderProj = h ? normProj(h.project) : null;
  return {
    items, groups, finished, holdMin: Math.round(hold), userHold: s.userHold || null, boardPaused: !!s.paused, dead: await readDead().then((d) => d && deadText(d)), blocked: blockedText(s, os.freemem() / 2 ** 30, await readDead(), raw.top),
    unmanaged: ue.filter((u) => !managed.has(u.pid) && normProj(u.project) !== holderProj && !more.some((m) => normProj(m.project) === normProj(u.project))).map((u) => { const w = wdRow(u.pid); return { pid: u.pid, gui: u.gui, project: u.project, projectName: projLabel(u.project, projs), mb: u.mb, wd: w ? { cpuPct: w.cpuPct, why: w.why, ageMin: w.ageMin } : null }; }),
    wdActions: arr(wd.actions).filter((a) => now - new Date(a.at).getTime() < 3 * 3600e3).slice(-3),
    autopilot: { on: autopilotOn(), log: AP.log.slice(-8) },
    only: onlyList().map((s) => ({ sid: s.id, title: s.title })),
  };
}

let KICKED = 0; const CPU = new Map();
const normProj = (p) => String(p || '').replace(/\//g, '\\').toLowerCase();
async function readWatchdog() {
  try { return JSON.parse((await fsp.readFile(path.join(SLOTDIR, 'state', 'slot-watchdog.json'), 'utf8')).replace(/^\uFEFF/, '')) || {}; } catch { return {}; }
}
// slot-watchdog.ps1 keeps the Unreal queue moving: a holder with no Unreal for 10 min loses the slot, an abandoned
// Unreal (idle, its chat quiet, the user away, others waiting) is saved and closed. The Agent Shutdown Monitor runs it
// at night too; a mutex keeps it to one run at a time.
let wdT = null, DEAD_TOLD = 0, BLOCKED_SINCE = 0, BLOCKED_TOLD = false;
// Unreal is free and projects wait, yet none can start: the queue hands it out only with 8 GB of RAM free.
function blockedText(slot, freeGb, dead, top) {
  if (!slot || slot.holder || slot.userHold || !arr(slot.queue).length || freeGb >= 8) return null;
  // Under 8 GB but at least 4: the scripts start the next one after a few minutes, so that is not being stuck.
  if (freeGb >= 4) return null;
  const big = arr(top).length ? ` Holding the most now: ${arr(top).map((t) => `${t.name} ${t.gb} GB`).join(', ')}.` : '';
  return `Unreal is free but nothing can start: only ${freeGb.toFixed(1)} GB of RAM is free and at least 4 GB is needed. ${dead ? deadText(dead) : ''}${big}`;
}
// Unreal processes that have ended but still hold memory (slot-watchdog.ps1 lists them): nothing can close those.
async function readDead() {
  try { const d = JSON.parse((await fsp.readFile(path.join(SLOTDIR, 'state', 'dead-procs.json'), 'utf8')).replace(/^\uFEFF/, '')); return d.count ? { count: d.count, gb: d.gb } : null; } catch { return null; }
}
// The slot scripts give chats 15 minutes after a restart before a missed call costs them their place.
function restarted() { try { fs.writeFileSync(path.join(SLOTDIR, 'state', 'hub-restart.json'), JSON.stringify({ at: new Date().toISOString() })); } catch {} }
const deadText = (d) => `${d.count} Unreal process${d.count === 1 ? ' has' : 'es have'} ended but Windows cannot free ${d.count === 1 ? 'it' : 'them'} (${d.gb} GB reserved). Only a restart of the PC does.`;
function startWatchdog(runner) {
  if (wdT) return;
  restarted();
  let running = false;
  const run = () => {
    if (running) return; running = true;
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(SLOTDIR, 'slot-watchdog.ps1')], { windowsHide: true, timeout: 8 * 60e3, killSignal: 'SIGKILL', env: PSENV }, async () => {
      running = false;
      const d = await readDead();
      // Said when it first happens and again only when more have got stuck.
      if (d && d.count > DEAD_TOLD && runner) runner.emit('hub-notify', { title: 'Restart the PC to free memory', body: deadText(d), kind: 'ask', ms: 20000 });
      DEAD_TOLD = d ? d.count : 0;
      // Memory comes and goes: only a shortage that has lasted 10 minutes is said, once.
      const why = blockedText(slotFile(), os.freemem() / 2 ** 30, d);
      if (!why) { BLOCKED_SINCE = 0; BLOCKED_TOLD = false; return; }
      BLOCKED_SINCE = BLOCKED_SINCE || Date.now();
      if (!BLOCKED_TOLD && runner && Date.now() - BLOCKED_SINCE >= 10 * 60e3) { BLOCKED_TOLD = true; runner.emit('hub-notify', { title: 'Unreal is waiting for memory', body: why, kind: 'ask', ms: 20000 }); }
    });
  };
  setTimeout(run, 15e3);
  wdT = setInterval(run, 60e3);
}

// ---- autopilot: the queue keeps moving to real completion without anyone pressing anything ----------------------
// 1. A chat that got Unreal but is not using it (its chat closed, ended its turn, or its account ran out of quota)
//    is woken here in Claude Hub within ~4 min of the grant, on an account that still has quota.
// 2. When nobody live is waiting, chats that stopped waiting (closed, interrupted, idle) are restarted one at a
//    time, oldest first, so they rejoin the queue and finish.
// Each slot grant / each stopped chat is handled once; everything it does is listed in the Unreal pane.
const AP_FILE = path.join(store.DIR, 'autopilot.json');
const AP = (() => { try { const j = JSON.parse(fs.readFileSync(AP_FILE, 'utf8')); return { done: j.done || {}, log: j.log || [], tries: j.tries || {}, held: j.held || null, ended: j.ended || null }; } catch { return { done: {}, log: [], tries: {} }; } })();
const apSave = () => { const cut = Date.now() - 3 * 864e5; for (const k of Object.keys(AP.done)) if (AP.done[k] < cut) delete AP.done[k]; for (const k of Object.keys(AP.tries)) { AP.tries[k] = AP.tries[k].filter((x) => x > cut); if (!AP.tries[k].length) delete AP.tries[k]; } AP.log = AP.log.slice(-40); try { fs.writeFileSync(AP_FILE, JSON.stringify(AP)); } catch {} };
// How often the autopilot already poked this chat (woken or restarted) in the last hours. city-film was woken or
// restarted 12 times on 2026-12-11/12 and got the slot 14 times: a chat is poked at most twice per 12 h.
const apKey = (x) => x.cliId || x.hubSid || x.owner;
const apTries = (x, hours = 12) => (AP.tries[apKey(x)] || []).filter((t) => Date.now() - t < hours * 3600e3).length;
const apTry = (x) => { (AP.tries[apKey(x)] = AP.tries[apKey(x)] || []).push(Date.now()); };

// What the chat last heard from ue-guard: still queued for Unreal ("BLOCKED (Unreal slot)") or not any more (it got
// Unreal, finished, stopped it). Only chats that are still waiting are ever restarted.
async function guardState(i) {
  if (!i || !i.file) return 'unknown';
  let st; try { st = await fsp.stat(i.file); } catch { return 'unknown'; }
  const n = Math.min(st.size, 3 << 20);
  let lines; try { lines = (await review.readSlice(i.file, st.size - n, n)).split('\n'); } catch { return 'unknown'; }
  for (let k = lines.length - 1; k >= 0; k--) {
    const l = lines[k]; if (!l.includes('"type":"user"') && !l.includes('"type":"queue-operation"')) continue;
    if (/BLOCKED \(Unreal slot\)/.test(l)) return 'waiting';
    if (/STARTED GUI editor|REUSE: |JOINED: |SHARED: |LEFT: |Stopped \d+ Unreal process|"EXIT -?\d+|\\nEXIT -?\d+/.test(l)) return 'done';
  }
  return 'unknown';
}
// Did this owner get Unreal after its entry was made? Its transcript alone cannot say: the "STARTED" of an earlier job is
// still in it when it queues again for new work (2026-12-27: chats that had just queued were taken off the list).
function grantedSince(owner, since, logText) {
  const from = new Date(since).getTime(); if (!owner || !from) return false;
  let t = logText;
  if (t === undefined) { try { t = fs.readFileSync(path.join(SLOTDIR, 'state', 'unreal-slot.log'), 'utf8').slice(-400000); } catch { return false; } }
  return t.split('\n').some((l) => {
    const m = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)\s+(?:granted|joined): (\S+)/.exec(l);
    return !!m && m[3] === owner && new Date(m[1] + 'T' + m[2]).getTime() >= from;
  });
}
const autopilotOn = () => !(store.state.settings && store.state.settings.unrealAutopilot === false);
let apBusy = false, apLast = 0;
const GRANTED = (o, proj, why) => `Claude Hub autopilot: the Unreal slot is yours now (owner "${o}"${proj ? `, project ${proj}` : ''}), but ${why}. Continue the task from where it stopped and do the Unreal work now.
You already hold the slot: call ue-guard.ps1 with -Owner ${o} for that project (it returns at once), work, save often, and run ue-guard.ps1 stop for the project the moment you are finished so the next chat gets it. If you need to wait for something else, release the slot first. Do not ask the user anything about the slot.`;
// A chat the user stopped or paused in Claude Hub stays stopped: nothing automatic continues it.
function userHeld(it) {
  const s = (it.hubSid && store.session(it.hubSid)) || (it.cliId && store.state.sessions.find((x) => x.cliSessionId === it.cliId || x.desktopId === it.cliId));
  return !!(s && (s.userStopped || s.paused));
}
const DRIVE = (o, proj, n) => `Claude Hub autopilot: you still hold Unreal (owner "${o}"${proj ? `, project ${proj}` : ''}) and your turn ended. Other work waits for it, so carry on with the Unreal steps now and stay in this turn until they are finished: wait for renders, compiles and captures in the foreground (up to 10 minutes per command, repeat as needed).
When the Unreal steps are finished, run ue-guard.ps1 stop for the project. When the whole task is finished, say where the result is and end your reply with the line: ALL DONE. If you need a decision only the user can make, run ue-guard.ps1 stop first, then ask it plainly.${n ? ` Your last ${n === 1 ? 'turn' : n + ' turns'} changed nothing: find out why before you repeat a step, and take another way if the same step keeps failing.` : ''}`;
// A script the chat left running got Unreal for it after its turn had ended, and opened it.
const late = (h, s) => !!(h.uePid || h.ueOpen) && (s.turnEndAt || 0) < new Date(h.since).getTime();
// The entry of a finished chat is dropped, unless a script it left running still asks for Unreal itself (2026-12-23: a chat's
// filming script was taken off the list every minute, queued again at the end each time and would never have had a turn).
// Entries the Hub keeps alive for a chat (kept) are not such a script.
function stillAsks(q, s, now) { const p = q ? new Date(q.lastPoll).getTime() : 0; return !!q && !q.kept && p > (s.turnEndAt || 0) + 30e3 && now - p < 15 * 60e3; }
const LAUNCHED = (o, proj) => `Claude Hub autopilot: the script you left running got Unreal (owner "${o}"${proj ? `, project ${proj}` : ''}) and opened it. Nobody uses it until you do, and other projects wait.
Look first at what your script does with it. If it does the Unreal work by itself, let it, wait for it in this turn and check the result. If the open editor waits for you, continue the task in it now. Do not start a second one.
When the Unreal steps are finished, run ue-guard.ps1 stop for the project. When the whole task is finished, say where the result is and end your reply with the line: ALL DONE.`;
// What to do about a chat of Claude Hub that has Unreal while no turn of it runs. Returns { do: 'wait' | 'wake' | 'release', why }.
function holderPlan(h, s, st, now, room) {
  const wd = h.wd || {}; const since = new Date(h.since).getTime();
  const quiet = (now - Math.max(s.turnEndAt || 0, since)) / 60e3;
  const others = st.items.some((x) => x.state === 'waiting' && normProj(x.project) !== normProj(h.project));
  const mates = st.items.some((x) => x.member && x.owner !== h.owner && x.working);
  const user = /you are (using|working)/.test(wd.why || '');
  // Unreal itself is working: a render, a compile. Or a script the chat left running drives it (a recording, a chain of
  // renders): such a job has pauses, so it counts until Unreal has been silent for 45 min.
  const lq = wd.logQuietMin; const busy = !!wd.rendering || lq != null && (lq < 3 || (!late(h, s) && !!wd.script && lq < 45));
  if (user) return { do: 'wait', why: 'you are using it' };
  if (s.userStopped || s.paused || s.archived) return { do: 'wait' };
  if (!mates && h.state === 'starting' && !h.uePid && !h.ueOpen && quiet >= 10 && !room)
    return { do: 'release', why: 'the reservation expired before an editor started', stuck: true };
  // Opened by its script while the chat was idle: that chat is woken for it, or the next project gets its turn when no account
  // has quota (2026-12-23: such an editor stood unused for 28 min while 20 chats waited).
  if (late(h, s) && !mates && !s.autoAsks && !s.asking && h.state !== 'starting') {
    if (busy && s.autoDone) return { do: 'wait' }; // the script does the work of a finished chat
    if (room) return (now - since) / 60e3 < 1 ? { do: 'wait' } : { do: 'wake', why: 'its script got Unreal', late: true };
    return !busy && others && lq >= 5 ? { do: 'release', why: 'no account has quota to use it', late: true } : { do: 'wait', why: 'no account has quota' };
  }
  if (s.autoDone) return busy || mates || quiet < (others ? 2 : 30) ? { do: 'wait' } : { do: 'release', why: 'its task is finished' };
  if (s.autoAsks || s.asking) return others && !busy && quiet >= 5 && !mates ? { do: 'release', why: 'it waits for your answer' } : { do: 'wait' };
  if ((s.idleWakes || 0) >= 3) return busy || mates ? { do: 'wait' } : { do: 'release', why: 'three turns in a row did nothing with it', stuck: true };
  // Tool calls and a long conversation do not renew a silent editor's lease.
  if (!mates && !busy && wd.progress === false && wd.logQuietMin >= 15 && quiet >= 2 &&
      (others || wd.logQuietMin >= 30)) return { do: 'release', why: 'Unreal stopped making progress', stuck: true };
  if (quiet < (busy ? 90 : h.state === 'starting' ? 0.5 : 2)) return { do: 'wait' };
  if (!room) return { do: 'wait', why: 'no account has quota' };
  return { do: 'wake', why: h.state === 'starting' ? 'Unreal is its turn' : 'it still had Unreal' };
}
// A chat often starts a long Unreal job (a recording, a chain of renders) on its own, ends its turn and relies on being
// told when it is over. Nobody told it: the video stayed half done until the user asked. was: who had Unreal at the last
// look (and when); cur: who has it now. Returns 'wake' | 'later' | null (nothing to do).
function endedPlan(was, cur, s, st, now, room, running) {
  if (!was || (cur && (cur.sid === was.sid || cur.owner === was.owner))) return null; // still at it, also through another chat or a script
  if (SURE.has(was.owner) && OWN.get(was.owner) !== was.sid) return null; // that name belongs to a newer chat now
  // A finished chat too, when the script it left running did the work: its result still has to be looked at.
  const wants = chatWants(s) || !!(was.late && s && s.autoDone && !s.userStopped && !s.paused && !s.archived && !s.mirror);
  if (!s || now - was.seen > 14 * 3600e3 || !wants || s.wakeStop) return null;
  if (running || (s.queue || []).length || (s.turnEndAt || 0) > was.seen) return null; // it was there when it ended
  if (st.items.some((x) => x.hubSid === s.id && x.state === 'waiting')) return null; // queued again: it goes on by itself
  return room ? 'wake' : 'later';
}
const ENDED = (o, proj, at) => `Claude Hub autopilot: the Unreal work you left running (owner "${o}"${proj ? `, project ${proj}` : ''}) has ended; Unreal was given back at about ${at}. Look at its log and output now, check the result yourself, and go on with the task until the finished result exists.
If it needs Unreal again, ask for it with ue-guard.ps1 (your place is kept when it says BLOCKED). When the whole task is finished, say where the result is and end your reply with the line: ALL DONE.`;
async function ended(h, st, runner, note) {
  const cur = h && !h.external && h.kind !== 'user' && (h.hubSid && !h.byName || AP.held && AP.held.owner === h.owner) ? h.byName || !h.hubSid ? { ...AP.held, seen: Date.now() } : { owner: h.owner, sid: h.hubSid, project: h.project, seen: Date.now(), late: late(h, store.session(h.hubSid) || {}) } : null;
  const list = [AP.ended, AP.held].filter(Boolean); AP.held = cur; AP.ended = null;
  for (const was of list) {
    const s = store.session(was.sid); const p = endedPlan(was, cur, s, st, Date.now(), !!s && runner.hasRoom(s), !!s && (runner.procs.has(s.id) || s.status === 'running'));
    if (p === 'later') AP.ended = was; // no account has quota: as soon as one has
    if (p !== 'wake') continue;
    s.autoWoke = true; s.bgPending = false; s.turnEndAt = Date.now(); store.save();
    const it = { owner: was.owner, title: s.title, hubSid: s.id, kind: 'chat' };
    try { await wake(it, ENDED(was.owner, was.project, new Date(was.seen).toTimeString().slice(0, 5)), runner, false); note(it, 'Its Unreal work ended: continued', s.id); } catch (e) { note(it, `Its Unreal work ended, but it could not be continued (${e.message})`, s.id); }
  }
  apSave();
}
async function holder(h, st, runner, note) {
  const s = store.session(h.hubSid); if (!s || s.mirror) return false;
  const now = Date.now();
  const warn = (key, text) => {
    const id = [key, h.owner, h.since].join('|');
    if (AP.done[id]) return;
    AP.done[id] = now;
    note(h, text, s.id);
    runner.emitEv(s.id, { k: 'notice', text });
    runner.emit('hub-notify', { title: 'Unreal needs attention: ' + s.title, body: text, kind: 'ask', sid: s.id });
  };
  if (h.writeFailure) warn('disk', 'Unreal reported a full disk writing ' + h.writeFailure.file + '. Check the output before retrying.');
  const quiet = h.wd?.logQuietMin;
  if (quiet >= 30 && !h.wd?.rendering && st.items.some(x => x.state === 'waiting')) {
    warn('quiet', 'Unreal has logged no new work for ' + quiet + ' minutes. Other projects are waiting. Check the job and its output.');
  }
  if (runner.procs.has(s.id) || s.status === 'running' || s.archived || (s.queue || []).length) return true;
  if (now - (AP.done[grantKey(h.owner, h.since)] || 0) < 2 * 60e3) return true; // just woken for this grant; its turn is starting
  const live = life.workers(pt, s.id);
  const p = holderPlan(h, s, st, now, runner.hasRoom(s));
  if (p.do === 'release') {
    if (!(p.late ? life.canPassOn(h, slotFile(), now) : life.canRelease(h, slotFile(), live, now))) {
      if (p.late) return true; // looked at again in a minute
      warn('unsafe', 'Automatic release deferred. Could not confirm sole ownership and an idle editor with no other workers.');
      return true;
    }
    let result;
    try { result = await ps(['release', h.owner], 6 * 60e3); }
    catch (e) { warn('failed', 'Unreal release failed: ' + e.message); return true; }
    if (/still working/.test(result)) return true; // a render or its files: it is asked again later
    const after = slotFile();
    if (!after || after.holder?.owner === h.owner || /fail|denied|could not|does not have/i.test(result)) {
      warn('failed', 'Could not verify Unreal release: ' + String(result).slice(0, 160));
      return true;
    }
    note(h, 'Gave Unreal back: ' + p.why, s.id);
    runner.emitEv(s.id, { k: 'notice', text: 'Unreal reservation ended: ' + p.why + '.' });
    if (p.stuck) {
      s.wakeStop = true;
      store.save();
      warn('stuck', 'Unreal released after inactivity. Check unfinished work before requesting it again.');
    }
    log('release ' + h.owner + ': ' + String(result).slice(0, 160));
    return true;
  }
  if (s.recovering || s.userStopped || s.paused) return true;
  const failedWrite = h.writeFailure && quiet >= 3 && !s.userStopped && !s.paused && !s.autoDone &&
    !s.asking && !s.autoAsks && !s.archived && !/you are (using|working)/i.test(h.wd?.why || '') &&
    !AP.done['check|' + h.owner + '|' + h.since] && runner.hasRoom(s);
  if (failedWrite && live && !live.some(x => x.root)) {
    const key = 'check|' + h.owner + '|' + h.since;
    AP.done[key] = now; apSave();
    try {
      await wake(h, 'Unreal reported a disk write failure. Inspect the latest log, free space, existing processes and actual output first. Do not restart, duplicate, stop or interrupt live work. If stalled, report the checkpoint and recovery needed. Release only an unused reservation with no live job.', runner, true);
    } catch (e) { note(h, 'Failed to check disk error: ' + e.message, s.id); }
    return true;
  }
  if (p.do === 'wake') {
    if (!p.late && (!live || live.some(x => x.pid !== h.uePid) || h.wd?.script && h.wd.progress)) return true;
    const first = h.state === 'starting' || (s.turnEndAt || 0) < new Date(h.since).getTime();
    s.autoWoke = true; s.bgPending = false; s.turnEndAt = Date.now(); delete s.wakeStop; store.save();
    try { await wake(h, p.late ? LAUNCHED(h.owner, h.project) : first ? GRANTED(h.owner, h.project, 'no turn of yours was running') : DRIVE(h.owner, h.project, s.idleWakes || 0), runner, true); note(h, p.late ? 'Its script got Unreal: woken to use it' : first ? 'Unreal is its turn: woken to do its Unreal work' : 'Still had Unreal: continued', s.id); }
    catch (e) { note(h, `Has Unreal but could not be woken (${e.message})`); }
  }
  return true;
}
const log = (m) => { AP.log.push({ at: new Date().toISOString(), owner: '', title: 'Unreal queue', what: m, sid: null }); apSave(); };
async function wake(it, prompt, runner, grant) {
  if (TEST) throw new Error('self-test: no chat is woken');
  if (it.byName) throw new Error('only its name suggests which chat it is');
  if (userHeld(it)) throw new Error('the user stopped it in Claude Hub; only the user continues it');
  if (it.kind === 'workboard' && it.task) {
    const wt = wbTasks()[it.task]; if (!wt || !['queued', 'running'].includes(wt.state)) throw new Error(`its workboard task is ${wt ? wt.state : 'gone'}`);
    await new Promise((res) => execFile('python', [path.join(WB, 'wb.py'), 'run', it.task], { windowsHide: true, timeout: 60000, cwd: WB }, () => res()));
    return null;
  }
  let sid = it.hubSid;
  if (!sid) {
    if (!it.cliId || !it.file) throw new Error('its conversation was not found');
    const r = rootOf(it.file); const mt = await meta(it.file);
    for (const x of store.state.sessions) if (x.mirror && x.mirror.file === it.file) { delete x.mirror; x.status = 'idle'; }
    review.remember(it.cliId, { file: it.file, accountId: r && r.id, cwd: mt && mt.cwd, title: (mt && mt.title) || it.title });
    sid = await review.adopt(it.cliId, runner);
  }
  const s = store.session(sid); if (s) { s.accountMode = 'auto'; store.save(); } // out of quota: it moves to an account that has some
  // send() resolves at CLI close. A long turn must not block every subsequent watchdog poll.
  if (s?.recovering || runner.procs.has(sid)) throw new Error('already running or recovering');
  runner.send(sid, prompt, { auto: true, by: 'Unreal autopilot', from: 'Autopilot', key: 'autopilot', grant: !!grant })
    .then(result => { if (result?.error || result?.ok === false) throw new Error(result.error || 'turn failed'); })
    .catch(e => {
      if (s && !runner.procs.has(sid) && !s.userStopped && !s.paused && !s.autoDone) {
        s.bgPending = true;
        store.save();
      }
      log('Could not continue ' + it.owner + ': ' + e.message);
    });
  return sid;
}
async function autopilot(runner) {
  if (apBusy || !autopilotOn() || process.env.CLAUDEHUB_SELFTEST || require('./nighthold').imminent()) return;
  apBusy = true;
  try {
    const st = await state(runner); const s = (LAST && LAST.slot) || {};
    if (s.userHold) return;
    const now = Date.now();
    const note = (it, what, sid) => { AP.log.push({ at: new Date().toISOString(), owner: it.owner, title: it.title || it.owner, what, sid: sid || null }); apSave(); runner.emit('state'); };
    writePrio(); // finished chats leave the priority lists
    const h = st.items.find((x) => x.state === 'active' || x.state === 'starting');
    await ended(h, st, runner, note);
    // A chat of Claude Hub that said ALL DONE is finished: nothing puts it back in the Unreal queue.
    for (const x of st.items.filter((y) => y.hubSid && !y.byName && !y.member)) {
      const xs = store.session(x.hubSid);
      if (xs && xs.autoDone && xs.status !== 'running' && !runner.procs.has(xs.id) && !stillAsks(arr(s.queue).find((q) => q.owner === x.owner), xs, now)) { await ps(['remove', x.owner]).catch(() => {}); note(x, 'Taken off the Unreal list: its task is finished', xs.id); return; }
    }
    if (h && h.byName) { /* only a guess by its name whose it is: nobody is woken, nothing is released */ }
    else if (h && h.hubSid && !h.external && h.kind !== 'user' && await holder(h, st, runner, note)) { /* handled */ }
    else if (h && h.kind !== 'user' && !h.external && (h.cliId || h.task || h.hubSid) && !userHeld(h)) {
      const key = 'grant|' + h.owner + '|' + h.since; const since = new Date(h.since).getTime();
      if (!AP.done[key] && now - since > 4 * 60e3 && apTries(h) < 2) {
        const act = await chatActivity(h);
        const quiet = !h.lastActive || h.lastActive < since + 30e3;
        const working = h.wd && ((h.wd.progress && !(h.wd.ageMin < 20 && quiet)) || h.wd.rendering || (h.wd.logQuietMin != null && h.wd.logQuietMin < 10)); // Unreal itself is doing the work
        let why = null;
        if (act.limit) why = 'its account ran out of quota';
        else if (h.alive === false && !working) why = 'its chat had closed';
        else if (quiet && act.status !== 'working' && !(h.wd && h.wd.logQuietMin != null && h.wd.logQuietMin < 10)) why = 'its chat had gone idle and was not using it';
        if (why) {
          AP.done[key] = now; apTry(h); apSave();
          try { const sid = await wake(h, GRANTED(h.owner, h.project, why), runner); note(h, `Got Unreal but ${why}: woken to do its Unreal work now`, sid); }
          catch (e) { note(h, `Got Unreal but ${why}; could not wake it (${e.message}). Its Unreal is closed automatically if it stays idle.`); }
          return;
        }
      }
    }
    // Chats that stopped waiting but had already got Unreal and finished with it: take them off the list for good.
    let cleared = 0;
    for (const x of st.items.filter((y) => (y.state === 'stalled' || y.state === 'interrupted') && y.kind !== 'user' && !y.byName)) {
      if (cleared >= 6) break;
      if (!grantedSince(x.owner, x.since) || (await guardState(x)) !== 'done') continue;
      const act = await chatActivity(x); if (act.status === 'working') continue;
      await ps(['remove', x.owner]).catch(() => {}); cleared++;
      note(x, 'Taken off the Unreal list: it had already got Unreal and finished with it');
    }
    if (cleared) return;
    // A chat of Claude Hub that fell out of the queue while it still waits for Unreal gets its place back. That costs no
    // turn: it is woken when Unreal is its turn. All of them in one look (one a minute left Unreal to others for a
    // quarter of an hour after many fell out together).
    let back = 0;
    for (const x of st.items.filter((y) => y.state === 'interrupted' && y.hubSid && !y.byName && now - new Date(y.at || y.since).getTime() < 24 * 3600e3)) {
      const xs = store.session(x.hubSid); const key = 'requeue|' + x.owner + '|' + (x.at || x.since);
      if (!chatWants(xs) || AP.done[key] || xs.status === 'running' || (await guardState(x)) !== 'waiting') continue;
      AP.done[key] = now; apSave(); await ps(['resume', x.owner]).catch(() => {}); note(x, 'Back in the Unreal queue at its old place', xs.id); back++;
    }
    if (back) return;
    // Nobody live is waiting and Unreal is free or unused: restart the oldest chat that stopped waiting.
    const liveWaiting = st.items.some((x) => x.state === 'waiting');
    const holderBusy = h && (h.state === 'starting' || (h.wd && h.wd.progress) || (h.lastActive && now - h.lastActive < 10 * 60e3));
    // A priority chat that stopped waiting is restarted even while others wait: it goes first anyway.
    const prioStalled = st.items.some((x) => x.prio && (x.state === 'stalled' || x.state === 'interrupted'));
    if ((!prioStalled && (liveWaiting || holderBusy)) || now - apLast < 3 * 60e3) return;
    const cand = st.items.filter((x) => (x.state === 'stalled' || (x.state === 'interrupted' && /stopped waiting|not running/.test(x.reason || ''))) && x.kind !== 'user' && x.kind !== 'workboard' && x.cliId && !x.hubSid && !x.byName)
      .filter((x) => now - new Date(x.at || x.since).getTime() < 24 * 3600e3)
      .filter((x) => x.prio || !prioStalled)
      .filter((x) => !userHeld(x))
      .sort((a, b) => (b.prio - a.prio) || (new Date(a.since) - new Date(b.since)));
    for (const c of cand) {
      const key = 'restart|' + c.owner + '|' + (c.at || c.since); if (AP.done[key]) continue;
      if (apTries(c, 24) >= 2) continue; // poked twice already: it waits for the user (Resume) instead of looping
      if ((await guardState(c)) !== 'waiting') continue; // it is not waiting for Unreal any more (finished, or unknown)
      const act = await chatActivity(c);
      if (act.status === 'working' || act.status === 'needs-you') continue; // busy, or waiting for the user's answer
      AP.done[key] = now; apTry(c); apLast = now; apSave();
      try {
        if (c.state !== 'stalled') await ps(['resume', c.owner]).catch(() => {});
        const sid = await wake(c, CONTINUE(c.owner, c.project).replace('The user pressed Resume.', 'Claude Hub restarted it automatically because Unreal is free.'), runner);
        note(c, act.limit ? 'Restarted on an account with quota (its own ran out); it rejoins the Unreal queue' : 'Restarted automatically because Unreal was free; it rejoins the queue', sid);
      } catch (e) { note(c, `Could not restart it: ${e.message}`); }
      return;
    }
  } catch {} finally { apBusy = false; }
}
// Every chat that was just granted Unreal while no turn of it runs gets its turn at once, each of a group, one time per
// grant. The autopilot below looks once a minute, skips a chat with a leftover process and only ever woke the first of a
// group (2026-12-27: granted chats sat idle until someone wrote to them).
const grantKey = (owner, since) => 'grant1|' + owner + '|' + since;
function chatOf(owner, sid) {
  const all = store.state.sessions;
  return (SURE.has(owner) && store.session(OWN.get(owner))) || all.find((s) => /^hub-[0-9a-f]{8}$/.test(owner) && owner === 'hub-' + s.id.slice(0, 8)) || (sid && all.find((s) => s.cliSessionId === sid)) || null;
}
// f: the slot file; asked: each owner's last queue entry; busy(s): a turn of it runs.
function grantPlan(f, asked, busy, now) {
  if (!f || f.userHold) return [];
  const h = f.holder, paused = new Set(arr(f.pausedOwners).map((p) => p.owner)), out = [];
  const list = h && !h.external ? arr(h.members).map((m) => ({ m, project: h.project, pid: m.owner === h.owner ? h.pid : 0, since: m.since })) : [];
  for (const m of arr(f.more)) list.push({ m, project: m.project, pid: m.pid, since: m.since });
  for (const { m, project, pid, since } of list) {
    const at = new Date(since).getTime(), s = m && chatOf(m.owner, m.sid);
    if (!s || !chatWants(s) || paused.has(m.owner) || !(now - at < 15 * 60e3)) continue;
    if (busy(s) || (s.queue || []).length || (s.turnStartAt || 0) > at + 1000) continue; // it is at work, or had a turn since
    if (pid || m.job || m.graceAt || arr(m.jobs).length || new Date(m.seen).getTime() > at + 2000) continue; // it is being used
    if (stillAsks(asked.get(m.owner), s, at)) continue; // a script it left running asked for it and goes on by itself
    out.push({ owner: m.owner, project, since, sid: s.id, key: grantKey(m.owner, since) });
  }
  return out;
}
const ASKED = new Map();
async function grantTick(runner, doWake = wake) {
  if (!autopilotOn() || runner.quitting || require('./nighthold').imminent()) return;
  const f = slotFile(); if (!f) return;
  for (const q of arr(f.queue)) if (q) ASKED.set(q.owner, q);
  for (const g of grantPlan(f, ASKED, (s) => s.recovering || runner.procs.has(s.id) || s.status === 'running', Date.now())) {
    const s = store.session(g.sid);
    if (AP.done[g.key] || !runner.hasRoom(s)) continue; // no account has quota: looked at again in a moment
    AP.done[g.key] = Date.now();
    s.autoWoke = true; s.bgPending = false; s.turnEndAt = Date.now(); delete s.wakeStop; store.save();
    const it = { owner: g.owner, title: s.title, hubSid: s.id, kind: 'chat' };
    let what = 'Unreal is its turn: woken to do its Unreal work';
    try { await doWake(it, GRANTED(g.owner, g.project, 'no turn of yours was running'), runner, true); }
    catch (e) { what = `Has Unreal but could not be woken (${e.message})`; }
    AP.log.push({ at: new Date().toISOString(), owner: g.owner, title: s.title, what, sid: s.id }); apSave(); runner.emit('state');
  }
}
let apT = null, cleaning = false;
// The "only these chats" rule is renewed every minute, at night too (autopilot itself rests then).
function startAutopilot(runner) {
  runner.slotOf = slotOf;
  if (apT) return;
  apT = setInterval(() => { try { writePrio(); } catch {} autopilot(runner).catch(() => {}); }, 60e3);
  setInterval(() => { if (!runner.quitting && !TEST && goneList().length) purge(runner); }, 60e3); // also with the autopilot off
  setTimeout(() => autopilot(runner).catch(() => {}), 45e3);
  setInterval(() => grantTick(runner).catch(() => {}), 3000);
  const sweep = () => {
    if (TEST || runner.quitting || cleaning) return;
    const snapshot = slotFile();
    if (!snapshot) return;
    const busy = (s) => { const live = life.workers(pt, s.id); return runner.procs.has(s.id) || !live || live.length > 0 || !!slotOf(s, snapshot); };
    cleaning = true;
    require('./autoclean').sweep(tempstore.bases(), busy, { notify: (s, text) => runner.emitEv(s.id, { k: 'notice', text }) })
      .catch((e) => console.warn('Cleanup', e.message)).finally(() => { cleaning = false; });
  };
  const inUse = (sid) => { const s = store.session(sid); return !!s && (runner.procs.has(sid) || s.status === 'running' || !!s.recovering || !!s.interrupted || !!s.bgPending || !!s.quotaWait || (s.queue || []).length > 0 || pt.has('hub:' + sid)); };
  const trim = () => { if (!TEST && !runner.quitting) tempstore.trim(inUse).catch(() => {}); };
  setTimeout(trim, 10 * 60e3); setInterval(trim, 3 * 3600e3);
  setTimeout(sweep, 120000);
  setInterval(sweep, 10 * 60e3);
}

// What a chat is doing now, from its transcript: working, waiting for the user's reply, finished, or closed.
async function chatActivity(i) {
  const out = { status: 'unknown', label: '', last: '' };
  if (!i.file) { out.status = i.alive === false ? 'closed' : 'unknown'; out.label = i.alive === false ? 'chat closed' : ''; return out; }
  let st; try { st = await fsp.stat(i.file); } catch { return out; }
  const age = (Date.now() - st.mtimeMs) / 60e3;
  let evs = []; try { const t = await review.readSlice(i.file, Math.max(0, st.size - 400000), Math.min(400000, st.size)); const ls = t.split('\n'); if (st.size > 400000) ls.shift(); evs = review.parseLines(ls); } catch {}
  const top = evs.filter((e) => !e.parent);
  const lastText = [...top].reverse().find((e) => e.k === 'text');
  const lastAny = top[top.length - 1];
  out.last = lastText ? String(lastText.text).replace(/\s+/g, ' ').trim().slice(0, 240) : '';
  const tailTxt = [...top].slice(-3).map((e) => String(e.text || '')).join(' ');
  if (/hit your (usage |weekly |session )?limit|usage limit (reached|will reset)|limit reached|out of (extra )?usage|credit balance is too low/i.test(tailTxt)) { out.status = 'limit'; out.label = 'its account ran out of quota'; out.limit = true; return out; }
  if (age < 1.5) { out.status = 'working'; out.label = 'working right now'; return out; }
  if (i.alive === false) { out.status = 'closed'; out.label = 'chat closed'; return out; }
  const asks = lastText && /\?\s*$|\b(should I|do you want|want me to|which (one|option)|let me know|confirm|approve|your call)\b/i.test(String(lastText.text).slice(-600));
  // Asked with buttons (AskUserQuestion / plan approval / a wrap-up question) and not answered yet: it waits for the user.
  const lastTool = [...top].reverse().find((e) => e.k === 'tool');
  if (lastAny && lastAny.k === 'tool' && (lastAny.name === 'AskUserQuestion' || /ExitPlanMode$/.test(lastAny.name || ''))) { out.status = 'needs-you'; out.label = 'asked you a question with buttons'; return out; }
  if (lastTool && /__wrap_up$/.test(lastTool.name || '') && lastTool.input && lastTool.input.ask && (lastTool.input.actions || []).length && top.indexOf(lastTool) > top.map((e) => e.k).lastIndexOf('user')) { out.status = 'needs-you'; out.label = 'asked: ' + String(lastTool.input.ask).slice(0, 120); return out; }
  if (lastAny && lastAny.k === 'tool') { out.status = 'stuck'; out.label = `no activity for ${Math.round(age)} min in the middle of a step`; return out; }
  if (asks) { out.status = 'needs-you'; out.label = 'waiting for your reply'; return out; }
  out.status = 'done'; out.label = `finished, idle ${age < 90 ? Math.round(age) + ' min' : Math.round(age / 60) + ' h'}`;
  return out;
}

// Chats that held Unreal in the last 12 h and are no longer in the queue: finished, waiting on the user, or stopped.
async function recentFinished(skip, raw, runner) {
  let lines = []; try { lines = fs.readFileSync(LOG, 'utf8').split('\n').slice(-3000); } catch {}
  const since = Date.now() - 12 * 3600e3; const seen = new Map();
  for (const l of lines) {
    const m = l.match(/^(\S+ \S+)\s+(released|left|freed|paused holder|removed by the user \(Claude Hub\)):?\s+(?:holder )?(outside the slot|\S+)/i); if (!m) continue;
    m[4] = (l.match(/([A-Za-z]:[\\/][^"()\r\n]*?\.uproject)/i) || [])[1];
    const t = new Date(m[1].replace(' ', 'T')).getTime(); if (t < since) continue;
    const proj = m[4] || (seen.get(m[3]) || {}).project || '';
    if (/^shell-/.test(m[3])) for (const [k, v] of seen) if (/^shell-/.test(k) && v.project === proj) seen.delete(k); // same chat, new shell name
    seen.set(m[3], { at: t, how: m[2].toLowerCase(), project: proj });
  }
  const out = [];
  for (const [o, e] of [...seen].sort((a, b) => b[1].at - a[1].at).slice(0, 12)) {
    if (skip.includes(o)) continue;
    const i = await owner(o, raw, runner, null);
    const act = await chatActivity(i);
    out.push({ ...i, state: 'finished', chat: act, at: new Date(e.at).toISOString(), how: e.how, project: e.project, projectName: projName(e.project) });
  }
  return out;
}

const CONTINUE = (o, proj) => `Claude Hub: your Unreal work was interrupted while you were waiting for, or using, the Unreal slot. The user pressed Resume. Continue the task from where it stopped.
Your place in the slot queue was kept under the owner name "${o}": call ue-guard.ps1 again with -Owner ${o}${proj ? ` for ${proj}` : ''} and -Wait (repeat until granted), do any non-Unreal parts meanwhile, and start the Unreal work the moment the slot is yours. Do not ask the user about waiting.`;

// ---- live view: the chat behind a slot entry, shown in the hub and updated as that chat works -------------------
const entOf = (o) => { const sl = (LAST && LAST.slot) || {}; return [sl.holder, ...arr(sl.queue), ...arr(sl.dropped)].find((x) => x && x.owner === o) || null; };
const acctFor = (file) => {
  const r = file && rootOf(file); if (r && r.id) return r.id;
  const home = path.join(os.homedir(), '.claude').toLowerCase();
  const a = store.state.accounts.find((x) => x.configDir.toLowerCase() === home); return a ? a.id : 'auto';
};
async function attach(s, i, runner) {
  const st = await fsp.stat(i.file);
  let evs = await review.transcriptEvents(i.file);
  // Big tool outputs can fill the tail: read further back until there is enough conversation to follow.
  for (const mb of [24, 96]) { if (evs.filter((e) => e.k === 'text' || e.k === 'user').length >= 25 || st.size <= mb / 4 * 1048576) break; evs = await review.transcriptEvents(i.file, mb * 1048576); }
  Object.assign(s.mirror, { file: i.file, offset: st.size, mtime: st.mtimeMs, live: Date.now() - st.mtimeMs < 90e3 || i.alive !== false });
  Object.assign(s, { started: true, cliSessionId: i.cliId, accountId: acctFor(i.file) });
  if (i.title && i.title !== s.mirror.owner) s.title = i.title.slice(0, 70);
  const where = i.hubSid ? 'Claude Hub' : i.account && i.account !== 'Claude desktop' ? `${i.account}'s Claude` : 'Claude Desktop';
  runner.emitEv(s.id, { k: 'notice', text: `Live view of “${i.title || s.mirror.owner}”, a chat running in ${where}. It updates here as that chat works.` });
  for (const e of evs) runner.emitEv(s.id, e);
  s.turns = evs.filter((e) => e.k === 'user').length;
  s.status = Date.now() - st.mtimeMs < 90e3 ? 'running' : 'idle';
}
// Quiet file but the last thing written is a tool call (or its result): the chat is waiting on a long tool, not on the user.
async function midStep(file, size) {
  try {
    const n = Math.min(size, 256 << 10);
    const lines = (await review.readSlice(file, size - n, n)).split('\n').filter(Boolean).reverse();
    for (const l of lines) {
      let j; try { j = JSON.parse(l); } catch { continue; }
      const c = j.message && j.message.content;
      if (j.type === 'assistant') return Array.isArray(c) && c.some((x) => x.type === 'tool_use');
      if (j.type === 'user') return Array.isArray(c) && c.some((x) => x.type === 'tool_result');
    }
  } catch {}
  return false;
}
async function watchChat(o, runner) {
  if (!LAST) await state(runner);
  const ent = entOf(o);
  const i = await owner(o, LAST, runner, ent);
  if (i.hubSid) return i.hubSid;
  let s = store.state.sessions.find((x) => x.mirror && (x.mirror.owner === o || (i.file && x.mirror.file === i.file)));
  if (!s) {
    s = runner.createSession({ title: (i.title || o).slice(0, 70), accountMode: acctFor(i.file), cwd: (i.cwd && fs.existsSync(i.cwd)) ? i.cwd : null });
    Object.assign(s, { titleManual: true, mirror: { owner: o, file: null, offset: 0, project: ent && ent.project } });
    if (!i.file) runner.emitEv(s.id, { k: 'notice', text: `“${o}” is in the Unreal queue for ${projName(ent && ent.project) || 'a project'}. Its conversation has not been found yet: it shows here as soon as that chat calls the slot again (within a minute or two while it waits).` });
  }
  if (i.file && !s.mirror.file) await attach(s, i, runner);
  store.save(); runner.emit('state');
  startWatch(runner);
  return s.id;
}
let watchT = null; let watchN = 0;
function startWatch(runner) {
  if (watchT) return;
  watchT = setInterval(() => tick(runner).catch(() => {}), 2000);
}
let ticking = false;
async function tick(runner) {
  if (ticking) return; ticking = true;
  try {
    watchN++;
    const ms = store.state.sessions.filter((x) => x.mirror);
    if (!ms.length) return;
    if (watchN % 15 === 1) await state(runner).catch(() => {}); // fresh process list: is each watched chat still open?
    const procs = arr(LAST && LAST.procs);
    let changed = false;
    for (const s of ms) {
      const m = s.mirror;
      if (!m.file) { // still looking for it
        if (watchN % 5 === 0) {
          if (watchN % 15 === 0 || !LAST) await state(runner).catch(() => {});
          const i = await owner(m.owner, LAST, runner, entOf(m.owner)).catch(() => null);
          if (i && i.file) { await attach(s, i, runner); changed = true; }
        }
        continue;
      }
      let st; try { st = await fsp.stat(m.file); } catch { continue; }
      if (st.size > m.offset) {
        const text = await review.readSlice(m.file, m.offset, Math.min(st.size - m.offset, 8 << 20));
        const cut = text.lastIndexOf('\n');
        if (cut >= 0) {
          const chunk = text.slice(0, cut + 1);
          m.offset += Buffer.byteLength(chunk, 'utf8');
          for (const e of review.parseLines(chunk.split('\n'))) runner.emitEv(s.id, e);
          changed = true;
        }
      }
      m.mtime = st.mtimeMs;
      const busy = Date.now() - st.mtimeMs < 90e3; // writing right now
      const live = busy || procs.some((p) => p.sid && p.sid === s.cliSessionId); // still open somewhere, maybe waiting
      const mid = !busy && (s.queue || []).length ? await midStep(m.file, st.size) : false;
      if (live !== m.live || s.status !== (busy || mid ? 'running' : 'idle')) { m.live = live; s.status = busy || mid ? 'running' : 'idle'; changed = true; }
      if ((s.queue || []).length && s.status === 'idle' && s.cliSessionId) { // it finished its step: the reply typed here goes in now
        const q = runner.takeNext(s); changed = true;
        if (q) runner.send(s.id, q.prompt, Object.assign({}, q.opts, { now: true })).catch((e) => runner.emitEv(s.id, { k: 'error', text: String(e.message || e) }));
      }
    }
    if (changed) { store.save(); runner.emit('state'); }
  } finally { ticking = false; }
}

async function act(op, o, runner, extra) {
  if (['pause', 'pausegroup', 'resume', 'remove'].includes(op) && !o) return { error: 'no owner given' };
  try { return await actNow(op, o, runner, extra); } finally { STATE_DIRTY = true; QUICK = true; }
}
// ---- deleted chats -----------------------------------------------------------------------------------------------
// A deleted chat leaves Unreal and the queue by itself (2026-12-24: its entries stayed, and the one holding Unreal could
// not be removed at all). Remembered for two days: a script it left running may ask again.
const goneList = () => arr(store.state.slotGone).filter((g) => Date.now() - g.at < 48 * 3600e3);
const entries = (f) => ({ on: [...(f.holder ? [f.holder, ...arr(f.holder.members)] : []), ...arr(f.more)].filter(Boolean), off: [...arr(f.queue), ...arr(f.pausedOwners), ...arr(f.dropped)].filter(Boolean) });
// Which entries belong to chats that no longer exist. An entry with a chat id goes by that id alone.
function gonePlan(f, gone = goneList(), sessions = store.state.sessions) {
  const none = { release: [], remove: [] }; if (!f) return none;
  const idsOf = (s) => [s.cliSessionId, s.desktopId, s.localCli].filter(Boolean);
  const live = new Set(sessions.flatMap(idsOf)), here = new Set(sessions.map((s) => s.id));
  const dead = new Set(gone.flatMap((g) => g.ids).filter((i) => i && !live.has(i)));
  const names = new Set(gone.flatMap((g) => g.owners).filter((o) => !(SURE.has(o) && here.has(OWN.get(o)))));
  const orphan = (e) => {
    if (e.sid) return dead.has(e.sid) || /^hub-[0-9a-f]{8}$/.test(e.owner) && !live.has(e.sid) && !sessions.some((s) => e.owner === 'hub-' + s.id.slice(0, 8));
    return names.has(e.owner) || /^hub-[0-9a-f]{8}$/.test(e.owner) && !sessions.some((s) => e.owner === 'hub-' + s.id.slice(0, 8));
  };
  const { on, off } = entries(f), release = [...new Set(on.filter(orphan).map((e) => e.owner))];
  // a name another chat also waits under is left alone
  const kept = new Set([...on, ...off].filter((e) => e.sid && !orphan(e)).map((e) => e.owner));
  return { release: release.filter((o) => !kept.has(o)), remove: [...new Set(off.filter(orphan).map((e) => e.owner))].filter((o) => !kept.has(o)) };
}
let purging = false;
async function purge(runner, run = ps, read = slotFile) {
  if (purging) return; purging = true;
  try {
    const p = gonePlan(read());
    if (p.remove.length) await run(['remove', p.remove.join(',')]);
    for (const o of p.release) await run(['release', o], 6 * 60e3); // saves and closes its editor, unless others use it or it still renders: asked again later
    if (p.remove.length || p.release.length) { STATE_DIRTY = true; QUICK = true; runner.emit('state'); }
  } catch (e) { log('could not take a deleted chat off Unreal: ' + e.message); } finally { purging = false; }
}
// Called while the chat is being deleted; stopped is its stop().
function forget(s, runner, stopped) {
  const owners = ['hub-' + s.id.slice(0, 8), ...[...OWN].filter(([o, id]) => id === s.id && SURE.has(o)).map(([o]) => o)];
  store.state.slotGone = [...goneList(), { at: Date.now(), ids: [s.cliSessionId, s.desktopId, s.localCli].filter(Boolean), owners }];
  store.save();
  return Promise.resolve(stopped).catch(() => {}).then(() => purge(runner));
}

async function actNow(op, o, runner, extra) {
  if (op === 'only') return { only: setOnly(extra) };
  if (op === 'order') return ps(['order', arr(extra).join(',')]);
  if (op === 'remove') {
    const f = slotFile();
    if (f && entries(f).on.some((e) => e.owner === o)) { // the one that has Unreal: it gives it back first
      const r = await ps(['release', o], 6 * 60e3);
      if (/still working/.test(r)) throw new Error('its Unreal is still rendering or writing files; try again when that has ended, or pause it');
    }
    return ps(['remove', o]);
  }
  if (op === 'pause' || op === 'pausegroup') return ps([op, o, ...(extra === 'force' ? ['-Force'] : [])], 6 * 60e3);
  if (op === 'removeall') return ps(['remove', arr(extra).join(',')]);
  if (op === 'resumeall') { const r = await ps(['resume', arr(extra).join(',')]); runner.emit('state'); return r; }
  if (op === 'open') return { sid: await watchChat(o, runner) };
  if (op === 'prio') { const st = await state(runner); const it = st.items.concat(st.finished || []).find((x) => x.owner === o) || { owner: o }; togglePrio(it, !it.prio); runner.emit('state'); return { prio: !it.prio }; }
  if (op === 'resume') {
    const st = await state(runner);
    const it = st.items.find((x) => x.owner === o);
    await ps(['resume', o]);
    if (TEST || !it || it.alive !== false) return { resumed: 'slot' }; // its chat is still running: it simply gets its turn again
    if (it.kind === 'workboard' && it.task) {
      await new Promise((res) => execFile('python', [path.join(WB, 'wb.py'), 'run', it.task], { windowsHide: true, timeout: 60000, cwd: WB }, () => res()));
      return { resumed: 'workboard' };
    }
    if (!it.cliId || !it.file) throw new Error('Its conversation has not been found yet, so it cannot be continued. Open it to watch for it.');
    const r = rootOf(it.file); const mt = await meta(it.file);
    for (const x of store.state.sessions) if (x.mirror && x.mirror.file === it.file) { delete x.mirror; x.status = 'idle'; } // the live view becomes the chat
    review.remember(it.cliId, { file: it.file, accountId: r && r.id, cwd: mt && mt.cwd, title: (mt && mt.title) || it.title });
    const sid = await review.adopt(it.cliId, runner);
    { const r = await runner.sendNoWait(sid, CONTINUE(o, it.project), { by: 'you (Resume in the Unreal pane)' }); if (r.error) throw new Error(r.error); }
    return { resumed: 'chat', sid };
  }
  throw new Error('unknown op ' + op);
}

module.exports = { grantPlan, grantTick, grantedSince, gonePlan, purge, forget, owner, own, named: NAMED, stillAsks, slotFile, holderPlan, endedPlan, slotOf, parked, setOnly, onlyList, state, act, startWatch, startWatchdog, restarted, startAutopilot, writePrio, guardState, raw: () => LAST, userHeld };
