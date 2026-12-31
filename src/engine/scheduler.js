'use strict';
// Scheduled tasks: you tell any chat "every weekday at 9 run X" or "tomorrow 3pm do Y" and it calls the schedule_task
// tool (mcp/hub-mcp.js); this module stores the task and, when it is due, starts a new chat (or continues an existing
// one) with the prompt. Times are the computer's local time. Nothing runs while the master switch is off.
const fs = require('fs');
const path = require('path');
const store = require('./store');

const durable = require('./durable');
const FILE = path.join(store.DIR, 'schedules.json');
const DOW = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const D = (() => { try { const j = durable.read(FILE); return { paused: !!j.paused, tasks: j.tasks || [], log: j.log || [] }; } catch { return { paused: false, tasks: [], log: [] }; } })();
const save = () => { D.log = D.log.slice(-100); try { durable.write(FILE, JSON.stringify(D, null, 1)); } catch {} };
let runnerRef = null, timer = null, busy = false;

const hm = (s) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim()); if (!m) return null; const h = +m[1], mi = +m[2]; return h < 24 && mi < 60 ? [h, mi] : null; };
const fmt = (t) => new Date(t).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// Validate and normalise a schedule: { kind: 'once', at } | { kind: 'every', minutes } | { kind: 'daily', time, days? }
function normSchedule(sc) {
  if (!sc || typeof sc !== 'object') throw new Error('schedule is required');
  if (sc.kind === 'once') {
    const t = new Date(sc.at).getTime(); if (!isFinite(t)) throw new Error('once needs "at" as a local date and time, e.g. 2026-12-16T15:00');
    return { kind: 'once', at: new Date(t).toISOString() };
  }
  if (sc.kind === 'every') {
    const m = Math.round(+sc.minutes); if (!(m >= 5)) throw new Error('every needs "minutes" of at least 5');
    return { kind: 'every', minutes: m };
  }
  if (sc.kind === 'daily') {
    const t = hm(sc.time); if (!t) throw new Error('daily needs "time" as HH:MM (24 h, local)');
    let days = null;
    if (Array.isArray(sc.days) && sc.days.length) { days = [...new Set(sc.days.map((d) => DOW.indexOf(String(d).slice(0, 3).toLowerCase())).filter((d) => d >= 0))]; if (!days.length) throw new Error('days must be mon..sun'); }
    return { kind: 'daily', time: `${String(t[0]).padStart(2, '0')}:${String(t[1]).padStart(2, '0')}`, days };
  }
  throw new Error('schedule.kind must be once, every or daily');
}
// The next run strictly after `from`.
function nextRun(sc, from, anchor) {
  if (sc.kind === 'once') { const t = new Date(sc.at).getTime(); return t > from ? t : null; }
  if (sc.kind === 'every') { const step = sc.minutes * 60e3; const base = anchor || from; return base + Math.max(1, Math.ceil((from - base + 1) / step)) * step; }
  const [h, m] = hm(sc.time);
  for (let i = 0; i < 9; i++) {
    const d = new Date(from); d.setDate(d.getDate() + i); d.setHours(h, m, 0, 0);
    if (d.getTime() > from && (!sc.days || sc.days.includes(d.getDay()))) return d.getTime();
  }
  return null;
}
const describe = (sc) => sc.kind === 'once' ? `once, ${fmt(sc.at)}`
  : sc.kind === 'every' ? `every ${sc.minutes % 60 === 0 ? sc.minutes / 60 + ' h' : sc.minutes + ' min'}`
  : `${!sc.days ? 'every day' : sc.days.length === 5 && [1, 2, 3, 4, 5].every((d) => sc.days.includes(d)) ? 'weekdays' : sc.days.map((d) => DOW[d]).join(', ')} at ${sc.time}`;
function lastOf(t) { // what its last run did, so the page shows the outcome without opening the chat
  const ses = t.lastSid && store.session(t.lastSid); if (!ses) return null;
  const evs = store.readEvents(ses.id, 400); const r = [...evs].reverse().find((e) => e.k === 'result' || e.k === 'error');
  return { sid: ses.id, status: ses.status, text: r ? String(r.text || '').replace(/\s+/g, ' ').slice(0, 300) : '', at: r ? r.t : null };
}
const view = (t) => Object.assign({}, t, { when: describe(t.schedule), next: t.next ? fmt(t.next) : null, last: lastOf(t) });

function add(a, parentSid) {
  const prompt = String(a.prompt || '').trim(); if (!prompt) throw new Error('prompt is required: what the chat should do when it runs');
  const schedule = normSchedule(a.schedule);
  const parent = parentSid && store.session(parentSid);
  const target = a.target === 'this_chat' && parent ? 'chat' : 'new';
  const t = {
    id: store.uid().slice(0, 8), title: String(a.title || prompt).replace(/\s+/g, ' ').slice(0, 60), prompt, schedule, enabled: true,
    target, sid: target === 'chat' ? parent.id : null, projectId: parent ? parent.projectId : null, cwd: parent ? parent.cwd : null,
    permission: (parent && parent.permission) || store.state.settings.defaultPermission, model: ['auto', 'haiku', 'sonnet', 'opus', 'fable'].includes(a.model) ? a.model : 'auto',
    createdAt: Date.now(), lastRun: null, runs: 0, from: parent ? parent.title : null,
  };
  t.next = nextRun(schedule, Date.now(), Date.now());
  if (!t.next) throw new Error('that time is in the past');
  D.tasks.push(t); D.log.push({ at: new Date().toISOString(), what: `scheduled "${t.title}" (${describe(schedule)})` }); save();
  runnerRef && runnerRef.emit('state');
  return view(t);
}
function update(id, patch) {
  const t = D.tasks.find((x) => x.id === id); if (!t) throw new Error('no such task');
  if (patch.enabled !== undefined) { t.enabled = !!patch.enabled; if (t.enabled) t.next = nextRun(t.schedule, Date.now(), t.createdAt) || t.next; }
  if (patch.prompt) t.prompt = String(patch.prompt);
  if (patch.title) t.title = String(patch.title).slice(0, 60);
  if (patch.schedule) { t.schedule = normSchedule(patch.schedule); t.next = nextRun(t.schedule, Date.now(), Date.now()); }
  save(); runnerRef && runnerRef.emit('state'); return view(t);
}
function remove(id) {
  const i = D.tasks.findIndex((x) => x.id === id || x.title.toLowerCase() === String(id).toLowerCase()); if (i < 0) throw new Error('no such task');
  const [t] = D.tasks.splice(i, 1);
  for (const s of store.state.sessions) if (s.schedId === t.id && !s.archived) delete s.schedId; // its chat becomes an ordinary chat
  for (const x of D.tasks) adopt(x); // the same task made again keeps the chat
  store.save(); D.log.push({ at: new Date().toISOString(), what: `removed "${t.title}"` }); save(); runnerRef && runnerRef.emit('state'); return { ok: true, removed: t.title };
}
// For the left panel: every schedule that will still run, or repeats and is paused. Finished one-offs are on the Scheduled page only.
const brief = () => D.tasks.filter((t) => t.enabled || t.schedule.kind !== 'once').map((t) => ({ id: t.id, title: t.title, when: describe(t.schedule), next: t.enabled && !D.paused ? t.next : null, on: t.enabled && !D.paused, sid: (t.target === 'chat' ? t.sid : t.chatSid) || null }));
const list = () => ({ paused: D.paused, tasks: D.tasks.map(view), log: D.log.slice(-15) });
function mapFolders(map) { let n = 0; for (const t of D.tasks) { const c = map(t.cwd); if (c !== t.cwd) { t.cwd = c; n++; } } if (n) save(); } // a working folder moved (workdir.js)
function setPaused(p) { D.paused = !!p; save(); runnerRef && runnerRef.emit('state'); return list(); }

async function fire(t, why) {
  const runner = runnerRef; if (!runner) return;
  const note = `Scheduled task "${t.title}" (${describe(t.schedule)})${why ? ', ' + why : ''}.`;
  let sid = null;
  if (t.target === 'chat' && store.session(t.sid)) sid = t.sid;
  else if (repeats(t)) {
    // A repeating task keeps ONE chat. Every run starts a fresh conversation in it (no growing context); the earlier
    // runs stay readable above. Before 2026-12-18 every run made a new chat: 16 "keep-alive"
    // chats in one day filled the list.
    tidy(t);
    let s = store.session(t.chatSid);
    if (s && (runner.procs.has(s.id) || s.status === 'running')) {
      D.log.push({ at: new Date().toISOString(), what: `skipped "${t.title}": its previous run is still working`, sid: s.id });
      return;
    }
    if (!s) {
      s = runner.createSession({ title: t.title, projectId: t.projectId, cwd: t.cwd, accountMode: 'auto', modelMode: t.model || 'auto', permission: t.permission });
      s.titleManual = true; s.schedId = t.id; t.chatSid = s.id; delete s.sectionId; // shown under Scheduled, not filed by project
    } else if (s.started) {
      Object.assign(s, { started: false, cliSessionId: null, localCli: null, forkNext: false, autoDone: false, autoAsks: false, autoRun: 0, idleWakes: 0, reopens: 0, bgPending: false, archived: false });
      delete s.wakeStop;
      runner.emitEv(s.id, { k: 'notice', text: `New run: Claude starts a fresh conversation here (the runs above are only shown, not remembered).` });
    }
    sid = s.id; store.save();
  } else {
    const s = runner.createSession({ title: t.title, projectId: t.projectId, cwd: t.cwd, accountMode: 'auto', modelMode: t.model || 'auto', permission: t.permission });
    s.titleManual = true; sid = s.id; store.save();
  }
  runner.emitEv(sid, { k: 'notice', text: note });
  // Not awaited: send() lasts as long as the chat's turn, and a long run would hold back every other due task.
  runner.send(sid, t.prompt, { auto: true, by: 'Schedule' }).catch((e) => runner.emitEv(sid, { k: 'error', text: 'Scheduled run could not start: ' + e.message }));
  t.lastRun = Date.now(); t.runs = (t.runs || 0) + 1; t.lastSid = sid;
  D.log.push({ at: new Date().toISOString(), what: `ran "${t.title}"${why ? ' (' + why + ')' : ''}`, sid });
}
const repeats = (t) => t.target !== 'chat' && !!t.schedule && t.schedule.kind !== 'once';
// The chats of a repeating task: the one it runs in is kept, older run chats (from before one chat per task) go to the
// Archive. Nothing is deleted; a chat that is still working is left until it ends.
function tidy(t) {
  if (!repeats(t)) return 0;
  const busy = (s) => (runnerRef && runnerRef.procs.has(s.id)) || s.status === 'running';
  const mine = store.state.sessions.filter((s) => (s.kind || 'chat') === 'chat' && !s.parentId && !s.mirror
    && (s.schedId === t.id || (!s.schedId && s.title === t.title && (s.createdAt || 0) >= (t.createdAt || 0) - 120e3)));
  if (!mine.length) return 0;
  mine.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  let keep = store.session(t.chatSid); if (!keep || !mine.includes(keep)) keep = mine.find((s) => !s.archived) || mine[0];
  t.chatSid = keep.id; keep.schedId = t.id; keep.archived = false;
  const old = mine.filter((s) => s !== keep && !busy(s));
  if (!old.length || busy(keep)) { for (const s of mine) s.schedId = t.id; return 0; } // merged once both have finished
  merge(keep, old);
  return old.length;
}
// Older run chats become part of the task's one chat: their messages go above its own, oldest first, and the chats
// leave the list. Nothing is lost: the event files and chat records are kept in <data>\merged-runs, the conversations
// themselves are not touched.
function merge(keep, old) {
  const dir = path.join(store.DIR, 'sessions'), bak = path.join(store.DIR, 'merged-runs'); fs.mkdirSync(bak, { recursive: true });
  const rd = (id) => { try { return fs.readFileSync(path.join(dir, id + '.jsonl'), 'utf8').split('\n').filter(Boolean); } catch { return []; } };
  const lines = [];
  for (const s of old.slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0))) {
    lines.push(JSON.stringify({ k: 'notice', text: `Earlier run, ${new Date(s.createdAt || 0).toLocaleString([], { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`, t: s.createdAt || 0 }));
    lines.push(...rd(s.id));
  }
  fs.writeFileSync(path.join(bak, `runs-${keep.id}-${Date.now()}.json`), JSON.stringify(old, null, 1));
  fs.writeFileSync(path.join(dir, keep.id + '.jsonl'), lines.concat(rd(keep.id)).join('\n') + '\n');
  for (const s of old) { try { fs.renameSync(path.join(dir, s.id + '.jsonl'), path.join(bak, s.id + '.jsonl')); } catch {} }
  const gone = new Set(old.map((s) => s.id));
  for (const x of store.state.sessions) if (gone.has(x.parentId)) x.parentId = keep.id;
  for (let i = store.state.sessions.length - 1; i >= 0; i--) if (gone.has(store.state.sessions[i].id)) store.state.sessions.splice(i, 1);
  keep.turns = (keep.turns || 0) + old.reduce((n, s) => n + (s.turns || 0), 0);
}
function tidyAll() {
  let n = 0; for (const t of D.tasks) n += tidy(t);
  if (n) { D.log.push({ at: new Date().toISOString(), what: `merged ${n} earlier run chat(s) into their task's chat` }); save(); }
  store.save(); runnerRef && runnerRef.emit('state'); return n;
}
async function tick(first) {
  if (busy || !runnerRef || D.paused || process.env.CLAUDEHUB_SELFTEST && !process.env.CLAUDEHUB_SELFTEST_SCHED) return;
  busy = true;
  try {
    const now = Date.now();
    for (const t of D.tasks) {
      if (!t.enabled || !t.next || t.next > now) continue;
      const late = now - t.next;
      // Missed while the Hub was closed: a one-off still runs; a repeating one runs once if it was missed by under 6 h.
      if (late > 2 * 60e3 && t.schedule.kind !== 'once' && late > 6 * 3600e3) { t.next = nextRun(t.schedule, now, t.createdAt); continue; }
      const why = late > 2 * 60e3 ? `it was due ${fmt(t.next)} while Claude Hub was closed` : '';
      t.next = nextRun(t.schedule, now, t.createdAt);
      if (t.schedule.kind === 'once') { t.enabled = false; t.next = null; }
      save();
      await fire(t, why);
      save(); runnerRef.emit('state');
    }
  } catch (e) { D.log.push({ at: new Date().toISOString(), what: 'error: ' + e.message }); save(); }
  finally { busy = false; }
}
async function runNow(id) { const t = D.tasks.find((x) => x.id === id); if (!t) return { error: 'no such task' }; await fire(t, 'started by you'); save(); runnerRef.emit('state'); return { ok: true, sid: t.lastSid }; }
// A repeating task whose chat is not linked (the task was made again, or its chat lost the link) takes back the chat with its name.
function adopt(t) {
  if (!repeats(t) || store.session(t.chatSid)) return false;
  const s = store.state.sessions.find((x) => (x.kind || 'chat') === 'chat' && !x.parentId && !x.mirror && !x.role && !x.archived && !x.schedId && x.title === t.title); if (!s) return false;
  t.chatSid = s.id; s.schedId = t.id; delete s.sectionId; return true;
}
function toScheduledGroup() {
  let n = 0;
  for (const t of D.tasks) if (adopt(t)) n++;
  if (n) save();
  for (const t of D.tasks) {
    const s = t.chatSid && store.session(t.chatSid);
    if (s && (s.schedId !== t.id || s.sectionId)) { s.schedId = t.id; delete s.sectionId; n++; }
  }
  if (n) store.save();
  return n;
}
function start(runner) { runnerRef = runner; try { toScheduledGroup(); } catch {} if (timer) return; setTimeout(() => { try { tidyAll(); } catch {} }, 5e3); timer = setInterval(() => tick().catch(() => {}), 30e3); setTimeout(() => tick(true).catch(() => {}), 20e3); }

const PROMPT = `Scheduling: when the user asks you to do something later or repeatedly ("tomorrow at 3pm", "every weekday at 9", "every 2 hours", "remind me Friday"), call mcp__hub__schedule_task yourself instead of explaining how. Convert their words to a schedule in the computer's LOCAL time (current local time: {NOW}). Write "prompt" as a complete, self-contained instruction for the chat that will run it (it starts with no memory of this conversation unless target is "this_chat"). Use mcp__hub__list_schedules / cancel_schedule to show or remove them. After scheduling, say in one line what runs and when.`;
const promptNote = () => PROMPT.replace('{NOW}', new Date().toLocaleString([], { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' }));

module.exports = { brief, toScheduledGroup, tidy, tidyAll, runNow, start, add, update, remove, list, setPaused, mapFolders, tick, promptNote, normSchedule, nextRun };
