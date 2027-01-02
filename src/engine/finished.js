'use strict';
// A chat that another chat started for a piece of work (agent, delegated task, split-task worker) is deleted once that
// work is done: they piled up and buried the chats you use (asked 2027-01-02). A copy stays in "deleted-chats" for a
// month. Chats you opened yourself are never touched.
const fs = require('fs'), path = require('path');
const store = require('./store');
const MIN = 60e3, QUIET = 30 * MIN, UNDER_WORK = 180 * MIN, KEEP = 30 * 24 * 60 * MIN;
const BIN = () => path.join(store.DIR, 'deleted-chats');

const spawned = (s) => {
  if (!s.parentId || s.role || s.manages || s.pinned) return false;
  if (s.kind === 'subagent' || s.kind === 'delegate' || s.kind === 'worker' || s.toolUseId) return true;
  const p = store.session(s.parentId); return !!p && p.kind === 'swarm';
};
// A subagent ends with its caller's turn. Anything else must have ended its last turn with a result.
const completed = (s) => {
  if (s.kind === 'subagent' || s.toolUseId) return true;
  const e = store.readEvents(s.id, 60).filter((x) => x.k !== 'notice' && x.k !== 'route').pop();
  return !!e && e.k === 'result';
};
function over(s, busy, now) {
  if (!spawned(s) || s.status === 'running' || s.status === 'error' || (s.queue || []).length) return false;
  if (s.asking || s.recovering || s.interrupted || s.bgPending || s.quotaWait || s.paused || s.userStopped) return false;
  // A subagent under a caller that still works may be answered again: it waits longer. A task has handed in its report.
  const p = store.session(s.parentId), held = (s.kind === 'subagent' || s.toolUseId) && p && (p.status === 'running' || busy(p, true));
  if (now - Math.max(s.turnEndAt || 0, s.updatedAt || 0, s.openedAt || 0, s.createdAt || 0) < (held ? UNDER_WORK : QUIET)) return false;
  return !busy(s) && completed(s);
}

function keep(s, now) {
  fs.mkdirSync(BIN(), { recursive: true });
  fs.writeFileSync(path.join(BIN(), s.id + '.json'), JSON.stringify(Object.assign({}, s, { autoDeleted: now })));
  const log = path.join(store.DIR, 'sessions', s.id + '.jsonl');
  if (fs.existsSync(log)) fs.copyFileSync(log, path.join(BIN(), s.id + '.jsonl'));
}
// Only the copies made here expire; what you or Iris deleted stays.
function expire(now) {
  let list; try { list = fs.readdirSync(BIN()).filter((n) => n.endsWith('.json')); } catch { return; }
  for (const n of list) {
    try {
      const f = path.join(BIN(), n), at = JSON.parse(fs.readFileSync(f, 'utf8')).autoDeleted;
      if (at && now - at > KEEP) { fs.rmSync(f.slice(0, -5) + '.jsonl', { force: true }); fs.rmSync(f); }
    } catch {}
  }
}

// busy(chat, asParent): it runs or something of it still does. drop(id): remove the chat.
function sweep({ busy, drop, now = Date.now() }) {
  const gone = [];
  for (let again = true; again;) { // deepest first: a chat goes once the ones under it have gone
    again = false;
    for (const s of [...store.state.sessions]) {
      if (store.state.sessions.some((c) => c.parentId === s.id) || !over(s, busy, now)) continue;
      try { keep(s, now); } catch { continue; } // no copy, no delete
      drop(s.id); gone.push(s.id); again = true;
    }
  }
  expire(now);
  return gone;
}

function start(runner) {
  const busy = (s, asParent) => {
    if (runner.procs.has(s.id)) return true;
    if (asParent) return false; // an idle caller's own queue or render says nothing about its finished tasks
    const T = require('./tasks'), e = T.slotEntries(T.hubOwners(s), T.hubSids(s));
    return !!((e.h && !e.h.external) || e.members.length || e.queue.length) // an editor you opened yourself is nobody's work
      || require('./jobs').busy(s.id) || require('./proctrack').live('hub:' + s.id).some((p) => !/^(conhost|openconsole)\.exe$/i.test(p.name));
  };
  const run = () => { try { sweep({ busy, drop: (id) => runner.deleteSession(id) }); } catch (e) { console.error('finished chats:', e.message); } };
  setTimeout(run, 2 * MIN).unref();
  setInterval(run, 10 * MIN).unref();
}
module.exports = { sweep, start, spawned };
