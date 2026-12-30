'use strict';
// Puts sub-chats back under the chat that started them. The link is one field in state.json; when that file was rebuilt
// from the chat histories (2026-12-30) every subagent and delegated task since the last backup stood in the list as a chat
// of its own. The histories still say who started what: the caller's Agent / Task / delegate_task call carries the very
// text the sub-chat begins with. Checked once per chat (linkChecked), so a start costs nothing when all is in order.
const fs = require('fs'), path = require('path');

const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, 4000);
const CALLS = /"name":"(Agent|Task|mcp__hub__delegate_task)"/;
// Every call in a history that starts a sub-chat: [{ key, sid, id, sub, title, type, t }]
function calls(sid, text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!CALLS.test(line)) continue;
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (e.k !== 'tool' || !e.input) continue;
    const sub = e.name !== 'mcp__hub__delegate_task', key = norm(sub ? e.input.prompt : e.input.task);
    if (key) out.push({ key, sid, id: e.id || '', sub, title: String(e.input.description || e.input.title || '').replace(/\s+/g, ' ').slice(0, 70), type: e.input.subagent_type || '', t: e.t || 0 });
  }
  return out;
}
// What a chat begins with: { key, by }.
function opening(text) {
  for (const line of text.split('\n', 40)) {
    let e; try { e = JSON.parse(line); } catch { continue; }
    if (e.k === 'user' || e.k === 'auto') return { key: norm(e.text), by: String(e.by || '') };
  }
  return null;
}
const candidate = (s) => !s.parentId && !s.linkChecked && !s.role && !s.mirror && !s.schedId && !s.pinned && ['chat', 'delegate', 'subagent'].includes(s.kind || 'chat');

// A chat you wrote yourself that happens to repeat a task's words stays where it is: it must look like a started task.
const made = (s, o) => !!o && !!o.key && (/\(delegate_task\)\s*$/.test(o.by) || (!o.by && !s.cliSessionId && !s.started) || (!!s.kind && s.kind !== 'chat'));
// sessions: the chats; read(sid): the raw history of one, '' when there is none; head(sid): its beginning (enough for the
// first message). Returns [{ child, parent, call, fresh }]. The histories are only read through when a chat looks orphaned.
function plan(sessions, read, head = read) {
  const open = new Map();
  for (const s of sessions.filter(candidate)) { const o = opening(String(head(s.id) || '').slice(0, 200000)); if (made(s, o)) open.set(s.id, o); }
  const todo = sessions.filter((s) => open.has(s.id)); if (!todo.length) return [];
  const by = new Map(), ids = new Map(sessions.map((s) => [s.id, s]));
  for (const s of sessions) {
    const text = read(s.id); if (!text) continue;
    for (const c of calls(s.id, text)) { if (!by.has(c.key)) by.set(c.key, []); by.get(c.key).push(c); }
  }
  const taken = new Set(sessions.map((s) => s.toolUseId).filter(Boolean)), out = [], up = new Map();
  const under = (a, b) => { for (let x = b, n = 0; x && n < 50; x = up.get(x) || (ids.get(x) || {}).parentId, n++) if (x === a) return true; return false; }; // is b a itself, or inside a
  for (const s of todo.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))) {
    const o = open.get(s.id);
    const list = (by.get(o.key) || []).filter((c) => c.sid !== s.id && ids.has(c.sid) && !under(s.id, c.sid));
    if (!list.length) continue;
    const near = (c) => Math.abs((c.t || 0) - (s.createdAt || 0));
    const call = list.filter((c) => !c.id || !taken.has(c.id)).sort((a, b) => near(a) - near(b))[0] || list.sort((a, b) => near(a) - near(b))[0];
    const fresh = call.id && !taken.has(call.id); if (fresh) taken.add(call.id);
    up.set(s.id, call.sid); out.push({ child: s.id, parent: call.sid, call, fresh });
  }
  return out;
}

function apply(sessions, links) {
  const ids = new Map(sessions.map((s) => [s.id, s]));
  for (const { child, parent, call, fresh } of links) {
    const s = ids.get(child), p = ids.get(parent); if (!s || !p) continue;
    s.parentId = p.id; s.kind = call.sub ? 'subagent' : 'delegate';
    if (call.sub && fresh) { s.toolUseId = call.id; if (call.type) s.agentType = call.type; }
    for (const k of ['projectId', 'cwd', 'accountId']) if (!s[k] && p[k]) s[k] = p[k];
    const raw = !s.titleManual && (s.retitle || !s.autoTitled || /^(You |Task\b|Read |Goal\b)/.test(s.title || ''));
    if (call.title && (raw || call.sub)) {
      let t = call.title; const used = (x) => sessions.some((y) => y !== s && y.parentId === p.id && String(y.title || '').trim().toLowerCase() === x.toLowerCase());
      for (let n = 2; used(t); n++) t = `${call.title.slice(0, 64)} (${n})`; // two with one name under one parent count as duplicates
      s.title = t; s.titleManual = true; delete s.retitle;
    }
    if (s.sectionId && !p.sectionId && !p.parentId) p.sectionId = s.sectionId; // the section it was filed in keeps the pair
    delete s.sectionId; delete s.ord; // it sits where its parent sits
  }
  for (const s of sessions) if (candidate(s)) s.linkChecked = true;
  return links.length;
}

// At start. Never throws: the list as it is beats no list.
function run(store, log = () => {}) {
  try {
    const L = store.state.sessions; if (!L.some(candidate)) return 0;
    const dir = path.join(store.DIR, 'sessions');
    const file = (sid) => path.join(dir, sid + '.jsonl');
    const head = (sid) => { let fd; try { fd = fs.openSync(file(sid), 'r'); const b = Buffer.alloc(65536); return b.toString('utf8', 0, fs.readSync(fd, b, 0, b.length, 0)); } catch { return ''; } finally { if (fd !== undefined) fs.closeSync(fd); } };
    const links = plan(L, (sid) => { try { return fs.readFileSync(file(sid), 'utf8'); } catch { return ''; } }, head);
    const n = apply(L, links); store.save(true);
    if (n) log(`relinked ${n} sub-chats to their parents`);
    return n;
  } catch (e) { log('relink failed: ' + e.message); return 0; }
}
module.exports = { plan, apply, run, candidate };
