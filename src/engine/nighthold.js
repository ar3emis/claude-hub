'use strict';
// Night hold and morning resume, together with the Agent Shutdown Monitor.
// Night: the Monitor writes night-hold.json while the PC should finish its active work and hibernate. While it counts,
// nothing here starts work by itself (auto-continue, Manager check-ins, Unreal autopilot). What the user sends still
// runs, and so do tasks the user scheduled.
// Morning (06:00): morning_resume.py writes resume-idle.json. The idle chats with unfinished work then take the idle
// slots, Priority first; whenever one finishes, the next one starts.
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('./store');

const STATE = path.join(process.env.CLAUDEHUB_SLOTDIR || path.join(os.homedir(), '.claude', 'tools', 'workboard'), 'state');
const HOLD = path.join(STATE, 'night-hold.json');
const REQUEST = path.join(STATE, 'resume-idle.json');
const FILE = path.join(store.DIR, 'resume-idle.json'); // what is still to be continued, kept across a Hub restart
const H = 3600e3;
const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } };

function active(now = Date.now()) {
  const h = read(HOLD);
  return !!h && h.until * 1000 > now && now - h.at * 1000 < 180e3; // not refreshed for 3 min: the Monitor is closed
}

// The hibernation countdown is running. Unreal work stops only then: the PC can stay on for hours inside the night window,
// and waiting chats go on with their turns meanwhile.
function imminent(now = Date.now()) { return active(now) && !!(read(HOLD) || {}).imminent; }

let D = Object.assign({ at: 0, left: [], log: [] }, read(FILE));
const save = () => { D.log = D.log.slice(-100); try { fs.writeFileSync(FILE, JSON.stringify(D, null, 1)); } catch {} };

const PROMPT = 'Claude Hub morning resume: the PC is awake again and this chat was idle. If work the user asked for here is still unfinished, continue it from where it stopped and finish it; what had to wait for quota, background work or Unreal can go on now. Check what is already done before redoing anything. If everything asked for is done, or the rest needs a decision only the user can make, change nothing and say so in one or two lines. Do not start anything that was not asked for. When the whole task is finished, end your reply with the line: ALL DONE';

const endOf = (s) => s.turnEndAt || s.updatedAt || 0;
const cutOff = (s) => s.status === 'error' || !!s.limitHit || !!s.bgPending; // stopped in the middle of its work
const rank = (s) => (s.priority ? 0 : cutOff(s) ? 1 : 2);
// Idle with something left to do. Never one the user stopped or paused, one that waits for the user's answer, one
// that said ALL DONE, or one that already answered "nothing left" the last time it was continued.
function ready(s, runner, now = Date.now()) {
  if (!s || (s.kind || 'chat') !== 'chat' || s.role === 'manager' || !s.started || !s.cliSessionId || s.mirror) return false;
  if (runner.procs.has(s.id) || s.status === 'running' || (s.queue || []).length) return false;
  if (s.userStopped || s.paused || s.asking || s.autoDone || s.autoAsks || s.archived || s.schedId) return false; // a scheduled chat runs on its schedule
  if (!s.limitHit && (s.autoRun || 0) >= (cutOff(s) || s.priority ? 3 : 1)) return false;
  return now - endOf(s) < (cutOff(s) || s.priority ? 72 : 48) * H;
}
const candidates = (runner, now) => store.state.sessions.filter((s) => ready(s, runner, now)).sort((a, b) => rank(a) - rank(b) || endOf(b) - endOf(a));

function begin(runner, now = Date.now()) {
  const list = candidates(runner, now);
  D.at = now; D.left = list.map((s) => s.id);
  D.log.push({ at: new Date(now).toISOString(), what: `morning resume: ${list.length} idle chat(s)`, titles: list.map((s) => s.title) });
  save();
}

// Fill the idle slots. A chat no account has quota for stays on the list for a later try.
function pump(runner, now = Date.now()) {
  if (!D.left.length || active(now)) return [];
  if (now - D.at > 12 * H) { D.left = []; save(); return []; }
  const busy = store.state.sessions.filter((s) => (s.kind || 'chat') === 'chat' && s.role !== 'manager' && !s.mirror && (runner.procs.has(s.id) || s.status === 'running')).length;
  let free = (store.state.settings.resumeSlots || Infinity) - busy;
  const started = [];
  for (const id of [...D.left]) {
    if (free <= 0) break;
    const s = store.session(id);
    if (!ready(s, runner, now)) { D.left = D.left.filter((x) => x !== id); continue; }
    const r = runner.routeFor(s, PROMPT);
    if (!r || r.lowHeadroom) continue;
    D.left = D.left.filter((x) => x !== id);
    if (s.limitHit) s.autoRun = 0; // those turns did nothing only because the account was out of quota
    s.autoWoke = true; s.bgPending = false; s.turnEndAt = now; store.save();
    runner.emitEv(id, { k: 'notice', text: 'Continued automatically this morning: it was idle with unfinished work.' });
    runner.send(id, PROMPT, { silentUser: true, auto: true, by: 'morning resume (idle chat)', from: 'Morning resume' }).catch(() => {});
    D.log.push({ at: new Date(now).toISOString(), what: `continued "${s.title}"` });
    started.push(id); free--;
  }
  save();
  return started;
}

function tick(runner, now = Date.now()) {
  const req = read(REQUEST);
  if (req) {
    try { fs.unlinkSync(REQUEST); } catch { return []; }
    if (now - req.at * 1000 < 2 * H) begin(runner, now);
  }
  return pump(runner, now);
}
let timer = null;
function start(runner) { if (!timer) timer = setInterval(() => { try { tick(runner); } catch {} }, 20e3); }

module.exports = { active, candidates, tick, start, _state: () => D, imminent };
