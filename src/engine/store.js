'use strict';
// Persistent state: accounts, projects, sessions (metadata). Event logs live in sessions/<id>.jsonl.
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const durable = require('./durable');

const DIR = process.env.CLAUDEHUB_DATA || path.join(process.env.APPDATA || os.homedir(), 'ClaudeHub');
const SESS = path.join(DIR, 'sessions');
fs.mkdirSync(SESS, { recursive: true });
const FILE = path.join(DIR, 'state.json');
// Working folder for sessions that have no project folder.
const SCRATCH = path.join(os.homedir(), 'ClaudeHub', 'chats');
fs.mkdirSync(SCRATCH, { recursive: true });

const COLORS = ['#d97757', '#6aa6ff', '#7bd88f', '#c792ea', '#ffcb6b', '#ff6e9c', '#4dd0e1', '#a1887f'];
const uid = () => crypto.randomUUID();

function defaults() {
  return {
    v: 1,
    accounts: [],
    projects: [],
    sections: [], // your own groups in the chat list: { id, name }
    sessions: [],
    settings: { defaultPermission: 'auto', masterAccountId: null, maxPerAccount: 3, notify: true },
  };
}

function load() {
  return Object.assign(defaults(), durable.read(FILE));
}

const state = load();
// A real pause records when it was made. A "paused" mark without that was written by a rebuild of the chat list, not by
// you (2027-01-02: nearly every chat showed "paused" and none went on), so it does not count.
for (const s of state.sessions || []) if (s.paused && !s.pausedAt) { s.paused = false; s.userStopped = false; }
// A section made for one project is tied to that project's folder (null = the user chose none).
for (const x of state.sections || []) if (x.folderId === undefined) x.folderId = (x.projects || []).length === 1 ? x.projects[0] : null;
for (const s of state.sessions || []) if (s.effort === 'ultracode') { s.effort = 'xhigh'; s.ultracode = true; } // Ultracode is a switch, not an effort level
for (const s of state.sessions || []) if (!s.effort || s.effort === 'default') s.effort = 'medium'; // there is no "default effort" any more
// Folders the hub added by itself for a chat that is gone (worker and test folders) do not stay in the folder list.
state.projects = (state.projects || []).filter((p) => !p.auto || (state.sessions || []).some((s) => s.projectId === p.id) || (state.sections || []).some((x) => x.folderId === p.id));
let timer = null;

function writeNow() {
  durable.write(FILE, JSON.stringify(state, null, 1));
}
function save(now) {
  if (now) { clearTimeout(timer); timer = null; writeNow(); return; }
  if (timer) return;
  timer = setTimeout(() => { timer = null; try { writeNow(); } catch {} }, 400);
}

// Empty slots that never signed in (no credentials file) and hold no sessions: pure noise, drop them.
function pruneEmptySlots() {
  if (!state.accounts.some((a) => a.signedIn || fs.existsSync(path.join(a.configDir, '.credentials.json')))) return;
  const before = state.accounts.length;
  state.accounts = state.accounts.filter((a) =>
    fs.existsSync(path.join(a.configDir, '.credentials.json')) || state.sessions.some((s) => s.accountId === a.id));
  if (state.accounts.length !== before) {
    if (!account(state.settings.masterAccountId)) state.settings.masterAccountId = state.accounts[0] && state.accounts[0].id;
    save(true);
  }
}

// Automatically delete duplicate chats sharing the same parent scope and title (never deletes running, pinned, asking, or Manager).
function dedupeSessions() {
  const rank = (s) => (s.role === 'manager' ? 0 : s.pinned ? 1 : s.status === 'running' ? 2 : s.asking ? 3 : !s.archived ? 4 : 5);
  const groups = new Map();
  for (const s of state.sessions) {
    const nm = String(s.title || '').trim().toLowerCase();
    if (!nm) continue;
    const key = (s.parentId || 'root') + '|' + nm;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }
  const drop = new Map(); // dupId -> keepId
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => rank(a) - rank(b) || (b.turns || 0) - (a.turns || 0) || (b.updatedAt || 0) - (a.updatedAt || 0));
    const keep = list[0];
    for (const d of list.slice(1)) {
      if (d.role === 'manager' || d.pinned || d.status === 'running' || d.asking) continue;
      drop.set(d.id, keep.id);
    }
  }
  if (!drop.size) return 0;
  for (const s of state.sessions) {
    if (s.parentId && drop.has(s.parentId)) s.parentId = drop.get(s.parentId);
  }
  state.sessions = state.sessions.filter((s) => !drop.has(s.id));
  for (const id of drop.keys()) deleteEvents(id);
  save(true);
  return drop.size;
}

// An account still called "Account N" is named after its sign-in (name@… -> claude2). A name you chose is kept.
function autoLabel(a) { if (a && a.email && /^Account \d+$/.test(a.label || '')) a.label = String(a.email).split('@')[0]; }
function seedAccounts() {
  state.accounts = state.accounts.filter((a) => !a.removed); // removed while a reply was still running
  for (const a of state.accounts) { a.loggingIn = false; autoLabel(a); } // a sign-in never survives a restart
  dedupeSessions();
  if (state.accounts.length) { pruneEmptySlots(); return; }
  const home = os.homedir();
  // One account to start (your existing Claude Code login). Add more with "+" only for genuinely separate logins.
  const slots = [{ label: 'Account 1', configDir: path.join(home, '.claude') }];
  slots.forEach((s, i) => {
    fs.mkdirSync(s.configDir, { recursive: true });
    state.accounts.push({
      id: uid(), label: s.label, configDir: s.configDir, color: COLORS[i % COLORS.length],
      email: '', plan: '', enabled: true, cooldownUntil: 0, usage: null, signedIn: false,
    });
  });
  state.settings.masterAccountId = state.accounts[0].id;
  save(true);
}

const account = (id) => state.accounts.find((a) => a.id === id);
const project = (id) => state.projects.find((p) => p.id === id);
const session = (id) => state.sessions.find((s) => s.id === id);

function appendEvent(sid, ev) {
  ev.t = ev.t || Date.now();
  try { fs.appendFileSync(path.join(SESS, sid + '.jsonl'), JSON.stringify(ev) + '\n'); } catch {}
}
function readEvents(sid, limit = 3000) {
  try {
    const lines = fs.readFileSync(path.join(SESS, sid + '.jsonl'), 'utf8').split('\n').filter(Boolean);
    return lines.slice(-limit).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}
function deleteEvents(sid) { try { fs.unlinkSync(path.join(SESS, sid + '.jsonl')); } catch {} }

// The sidebar folder for a chat's working folder: an existing folder that is (or contains) it, else a new one.
// Folders the user removed are not brought back; the hub's own scratch folder means "no folder".
function folderFor(cwd) {
  if (!cwd) return null;
  const norm = (p) => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
  let d; try { d = norm(cwd); } catch { return null; }
  if (d === norm(SCRATCH) || d.startsWith(norm(SCRATCH) + path.sep)) return null;
  let best = null;
  for (const p of state.projects) { const pp = norm(p.path); if ((d === pp || d.startsWith(pp + path.sep)) && (!best || pp.length > norm(best.path).length)) best = p; }
  if (best) return best.id;
  if ((state.removedFolders || []).includes(d)) return null;
  // Working folders of tools and temporary files are not places the user works in.
  if ([os.tmpdir(), process.env.APPDATA, process.env.LOCALAPPDATA].some((x) => x && (d + path.sep).startsWith(norm(x) + path.sep)) || /[\\/]\.[^\\/]+([\\/]|$)/.test(d)) return null;
  if (!fs.existsSync(cwd)) return null;
  const p = { id: uid(), name: path.basename(path.resolve(cwd)) || cwd, path: path.resolve(cwd), auto: true };
  state.projects.push(p);
  return p.id;
}
module.exports = { folderFor, autoLabel, dedupeSessions, DIR, SCRATCH, state, save, seedAccounts, account, project, session, appendEvent, readEvents, deleteEvents, uid, COLORS };
