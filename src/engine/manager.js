'use strict';
// The Manager: one Claude chat (on an account you pick) that oversees everything so you do not have to.
// Claude Hub watches cheaply in code every 3 min; only when something is wrong (Unreal slot stuck or idle, a chat
// waiting too long, a chat stuck mid-step or failed, a new finished video, a correction you typed) does it hand the
// Manager a report. The Manager has its own tools (mcp/hub-mcp.js, HUB_ROLE=manager) to look into chats, message them,
// pause/resume/reorder the Unreal queue, review videos frame by frame, and keep the lessons list that every chat gets.
const fs = require('fs');
const path = require('path');
const { execFile } = require('./off');
const store = require('./store');
const slots = require('./slots');
const review = require('./review');
const night = require('./nighthold');

const DIR = path.join(store.DIR, 'manager');
fs.mkdirSync(DIR, { recursive: true });
const durable = require('./durable');
const FILE = path.join(DIR, 'manager.json');
const LESSONS = path.join(store.DIR, 'lessons.md');
const M = (() => { try { const j = durable.read(FILE); return { handled: j.handled || {}, log: j.log || [], seenUser: j.seenUser || {}, videos: j.videos || {}, since: j.since || Date.now() }; } catch { return { handled: {}, log: [], seenUser: {}, videos: {}, since: Date.now() }; } })();
const save = () => { const cut = Date.now() - 3 * 864e5; for (const k of Object.keys(M.handled)) if (M.handled[k] < cut) delete M.handled[k]; M.log = M.log.slice(-200); try { durable.write(FILE, JSON.stringify(M)); } catch {} };
const cfg = () => Object.assign({ on: false, accountId: 'auto' }, (store.state.settings || {}).manager || {});
const FFMPEG = (() => { try { return require('child_process').execFileSync('where', ['ffmpeg'], { windowsHide: true, encoding: 'utf8' }).split(/\r?\n/)[0].trim() || null; } catch { return null; } })();
const FFPROBE = FFMPEG && FFMPEG.replace(/ffmpeg\.exe$/i, 'ffprobe.exe');

const PROMPT = `You are the Manager in Claude Hub. The user does not want to babysit their chats: you oversee all of them and make sure work actually gets finished, with the Unreal slot first.

How you work
- Claude Hub sends you a report when something needs attention. Handle every issue in it, using your mcp__hub__ tools: look first (hub_overview, hub_chat), then act. Finish each issue in one go; do not leave anything for "later" unless it is genuinely waiting on something.
- Escalation ladder for a stuck or slow item:
  1. Diagnose: read the chat (hub_chat) and, for Unreal, the slot state and Unreal log line in hub_overview. Find the real cause (waiting on itself, idle editor, crashed tool, out of quota, a question nobody answered, a wrong path, a loop of the same failing command...).
  2. Fix: tell that chat exactly what is wrong and what to do (hub_send, short and concrete), or act yourself: pause (saves and closes) an editor that holds Unreal without using it, resume or reorder the queue, continue a chat that stopped, move it to another account (hub_send with account "auto" when it ran out of quota).
  3. If it cannot be fixed right now: move it out of the way (slot pause) so the next one runs, tell its chat what to do when it gets Unreal back, and note it.
  4. Ask the user (hub_notify) only for a decision only they can make. Never for things you can check or decide.
- Never stop or kill processes other than through slot_act. Never delete files. Never post, publish or send anything outside Claude Hub. Never touch accounts or credentials.
- Priority chats (marked ⚡) come first everywhere.
- A chat that ended with ALL DONE is finished. You may send it back once, with every fix in that one message; after that report what is left to the user instead of reopening it. Do not ask for a new version of something that already meets the request.
- A chat that waits for Unreal needs no message: Claude Hub keeps its place and wakes it when Unreal is its turn. A chat that has Unreal is continued by Claude Hub too. Step in only when it repeats the same failing step.
- When the user says only certain chats may have Unreal until they are finished: slot_act op "only" with those chats in "order". It ends by itself when they are finished; do not pause the others for it.

Videos
- For every new finished video in the report: video_sheet it (frames across the whole video), look at the sheet with Read, and check it against the user's standing rules in their CLAUDE.md (everything there about videos: designed captions with no dark boxes or plain presets, nothing cropped at the frame edges, real moving footage and no stills, no placeholder cuts, generic narration, no company credit, readable option changes, clean camera) and against the lessons list (lesson_list).
- If anything breaks a rule: hub_send the chat that made it the specific fixes (timestamp or frame, what is wrong, what it must look like), tell it not to show that cut to the user, and video_verdict the file "fix". If it passes, video_verdict it "ok".

Lessons
- When the report contains a correction the user typed in a chat, turn it into one short, general rule (what to always or never do, and why) and lesson_add it, unless the list already says it. Claude Hub gives this list to every chat, so the same mistake is not repeated. Keep the list tight: merge or replace instead of piling up. The user typed that correction into that chat, so the chat already has it: NEVER hub_send it (or a rewording of it) to that chat. Relaying their own words back made every request arrive twice (2026-12-18).

End each turn with a short plain summary: what you found, what you did, what is still open.`;

let runnerRef = null, busy = false, timer = null;
function session() { return store.state.sessions.find((s) => s.role === 'manager'); }
function ensureSession() {
  let s = session();
  if (!s) {
    s = runnerRef.createSession({ title: 'Manager', appendPrompt: PROMPT });
    Object.assign(s, { role: 'manager', pinned: true, titleManual: true, permission: 'auto', modelMode: 'auto' });
  }
  s.appendPrompt = PROMPT; s.cwd = DIR; s.projectId = null;
  store.state.projects = store.state.projects.filter((p) => path.resolve(p.path).toLowerCase() !== path.resolve(DIR).toLowerCase()); // no sidebar folder for it
  const c = cfg(); s.accountMode = c.accountId && c.accountId !== 'auto' && store.account(c.accountId) ? c.accountId : 'auto';
  store.save();
  return s;
}
function lessons() { try { return fs.readFileSync(LESSONS, 'utf8').trim(); } catch { return ''; } }
// Appended to every chat's system prompt (runner.js).
function lessonsPrompt() {
  const l = lessons(); if (!l) return '';
  return `Standing corrections from the user (collected by the Claude Hub Manager from their past feedback; follow them, they had to repeat each one):\n${l.slice(0, 6000)}`;
}

// ---- watching ---------------------------------------------------------------------------------------------------
// A Manager message that only repeats what the user typed into that chat in the last hour (the same words or screenshot).
function echoOf(s, text) {
  const words = (x) => String(x || '').toLowerCase().replace(/\[screenshot:[^\]]*\]/g, ' ').match(/[a-z0-9]{3,}/g) || [];
  const mine = words(text), set = new Set(mine), low = String(text || '').toLowerCase();
  const recent = store.readEvents(s.id, 400).filter((e) => e.k === 'user' && !e.by && !e.from && !e.auto && Date.now() - (e.t || 0) < 3600e3)
    .concat((s.queue || []).filter((q) => !(q.opts && (q.opts.auto || q.opts.from)) && !q.from).map((q) => ({ text: q.prompt, t: q.at || Date.now() })));
  for (const e of recent) {
    const pastes = String(e.text || '').match(/[a-z]:\\[^\]\n"]*?\.(png|jpe?g|webp)/gi) || [];
    if (pastes.some((p) => low.includes(p.toLowerCase()))) return e; // the same screenshot passed on again
    const w = words(e.text); if (w.length < 3) continue;
    if (w.filter((x) => set.has(x)).length / w.length >= 0.6) return e; // the same words passed on again
  }
  return null;
}
const COMPLAINT = /\b(why|again|still|every ?time|same (mistake|issue)|not (working|showing|what)|wrong|broken|stop doing|don'?t|never|fix|ugly|dull|cropped|cut off|placeholder|fuck|wtf|nonsense|kidding)\b/i;
// Did the user type this themselves? Not what a schedule, the Hub or another chat put into the chat.
function typed(e, scheduled) {
  return e.k === 'user' && !!e.text && !e.by && !e.from && !e.auto && !/^Claude Hub/.test(e.text) && !/^Message from (another chat|the Claude Hub Manager)\b/.test(e.text) && !scheduled.has(e.text.trim());
}
async function gather() {
  const now = Date.now();
  const st = await slots.state(runnerRef).catch(() => null);
  const issues = [];
  const add = (key, kind, text, extra) => issues.push(Object.assign({ key, kind, text }, extra || {}));
  if (st && st.items) {
    const holder = st.items.find((x) => (x.state === 'active' || x.state === 'starting') && x.lead) || st.items.find((x) => x.state === 'active' || x.state === 'starting');
    const waiting = st.items.filter((x) => x.state === 'waiting');
    const bucket = (min, size) => Math.floor(min / size);
    if (holder && waiting.length) {
      const mins = (now - new Date(holder.since).getTime()) / 60e3;
      const wd = holder.wd || {};
      const idle = wd.idle || (holder.noUeMin != null && holder.noUeMin >= 5) || (wd.logQuietMin != null && wd.logQuietMin >= (wd.script ? 45 : 20) && !(holder.lastActive && now - holder.lastActive < 10 * 60e3));
      if (idle) add(`slot-idle|${holder.owner}|${holder.since}|${bucket(mins, 30)}`, 'unreal', `${holder.title || holder.owner} has held Unreal for ${Math.round(mins)} min and looks idle (${wd.why || 'no new Unreal log lines for ' + wd.logQuietMin + ' min'}) while ${waiting.length} wait.`, { owner: holder.owner });
      else if (mins > 90) add(`slot-long|${holder.owner}|${holder.since}|${bucket(mins, 60)}`, 'unreal', `${holder.title || holder.owner} has held Unreal for ${Math.round(mins)} min while ${waiting.length} wait. Check it is really making progress and will finish.`, { owner: holder.owner });
    }
    if (!holder && waiting.length && st.items.every((x) => x.state !== 'starting')) add(`slot-free|${bucket(now / 60e3, 10)}`, 'unreal', `Unreal is free but nobody has taken it while ${waiting.length} wait (next: ${waiting[0].title || waiting[0].owner}).`);
    for (const w of waiting) {
      const mins = (now - new Date(w.since).getTime()) / 60e3;
      if (w.hubSid && slots.onlyList().length) continue; // the user said who goes first
      if (mins > 90) add(`wait-long|${w.owner}|${w.since}|${bucket(mins, 120)}`, 'unreal', `${w.title || w.owner}${w.prio ? ' (⚡ priority)' : ''} has waited ${Math.round(mins)} min for Unreal.`, { owner: w.owner });
    }
    // Only chats that are really still waiting for Unreal: one that already got it and finished is not continued
    // (2026-12-12: finished chats were restarted again and again and kept rejoining the queue).
    for (const x of st.items.filter((y) => y.state === 'stalled' || y.state === 'interrupted')) {
      if (x.hubSid && (store.session(x.hubSid) || {}).autoDone) continue; // finished
      if (slots.userHeld && slots.userHeld(x)) continue; // the user stopped or paused it: it stays that way
      if ((await slots.guardState(x)) !== 'waiting') continue;
      add(`slot-stopped|${x.owner}|${x.at || x.since}`, 'unreal', `${x.title || x.owner}${x.prio ? ' (⚡ priority)' : ''} stopped while still waiting for Unreal (${x.reason || x.state}). Continue it only if its task is not done yet.`, { owner: x.owner });
    }
  }
  let scheduled = new Set(); try { scheduled = new Set(require('./scheduler').list().tasks.map((t) => String(t.prompt || '').trim()).filter(Boolean)); } catch {}
  for (const s of store.state.sessions) {
    if ((s.kind || 'chat') !== 'chat' || s.role === 'manager' || !s.started) continue;
    const held = s.userStopped || s.paused; // stopped or paused by the user: never reported for a restart
    const evs = store.readEvents(s.id, 300);
    const lastT = Math.max(0, ...evs.map((e) => e.t || 0));
    if (s.status === 'running' && lastT && now - lastT > 25 * 60e3) add(`chat-stuck|${s.id}|${lastT}`, 'chat', `"${s.title}" is running but has shown nothing for ${Math.round((now - lastT) / 60e3)} min.`, { sid: s.id });
    if (!held && s.status === 'error' && s.turnEndAt && now - s.turnEndAt < 6 * 3600e3) add(`chat-error|${s.id}|${s.turnEndAt}`, 'chat', `"${s.title}" ended its last turn with an error.`, { sid: s.id });
    // Corrections the user typed: material for the lessons list.
    const seen = M.seenUser[s.id] || 0;
    for (const e of evs) if (typed(e, scheduled) && (e.t || 0) > seen && (e.t || 0) > M.since && e.text.length > 25 && COMPLAINT.test(e.text)) add(`lesson|${s.id}|${e.t}`, 'lesson', `User correction in "${s.title}" (they typed it into that chat, so it already has it: only lesson_add; do not send it there): ${String(e.text).slice(0, 1200)}`, { sid: s.id });
    const ut = Math.max(seen, ...evs.filter((e) => e.k === 'user').map((e) => e.t || 0)); if (ut) M.seenUser[s.id] = ut;
  }
  // New finished videos (files a chat named as its result).
  const last = review.last();
  for (const g of (last && last.groups) || []) for (const it of g.items || []) {
    if (!it.final || it.kind !== 'video' || !it.mtime || it.mtime < M.since) continue;
    const mt = Math.floor(it.mtime); const k = `video|${it.path}|${mt}`;
    if (M.videos[it.path] && M.videos[it.path].mtime === mt) continue;
    add(k, 'video', `New finished video from "${g.title}": ${it.path}`, { path: it.path, chat: g.title, cliId: g.id, sid: g.hubSession || null });
  }
  return { issues, slot: st };
}
async function tick() {
  if (busy || !cfg().on || !runnerRef || night.active()) return;
  busy = true;
  try {
    const s = ensureSession();
    if (runnerRef.procs.has(s.id) || s.status === 'running') return;
    const { issues } = await gather();
    const fresh = issues.filter((i) => !M.handled[i.key]);
    save();
    if (!fresh.length) return;
    fresh.sort((a, b) => ['unreal', 'chat', 'video', 'lesson'].indexOf(a.kind) - ['unreal', 'chat', 'video', 'lesson'].indexOf(b.kind));
    const now = Date.now();
    for (const i of fresh) M.handled[i.key] = now;
    M.log.push({ at: new Date().toISOString(), what: `report: ${fresh.length} issue(s)`, keys: fresh.map((i) => i.kind) }); save();
    const lines = fresh.slice(0, 25).map((i, n) => `${n + 1}. [${i.kind}] ${i.text}${i.sid ? ` (chat id ${i.sid})` : ''}${i.owner ? ` (slot owner ${i.owner})` : ''}`);
    const prompt = `Claude Hub report ${new Date().toLocaleString()}: ${fresh.length} thing(s) need attention.\n\n${lines.join('\n')}${fresh.length > 25 ? `\n…and ${fresh.length - 25} more (hub_overview shows everything).` : ''}\n\nHandle each one (Unreal first), then summarise.`;
    await runnerRef.send(s.id, prompt, { auto: true, by: 'Manager check-in', from: 'Check-in' });
  } catch (e) { M.log.push({ at: new Date().toISOString(), what: 'error: ' + e.message }); save(); }
  finally { busy = false; }
}
function start(runner) {
  runnerRef = runner;
  if (timer) return;
  timer = setInterval(() => tick().catch(() => {}), 3 * 60e3);
  setTimeout(() => tick().catch(() => {}), 60e3);
}
function set(patch) {
  store.state.settings.manager = Object.assign(cfg(), patch || {});
  if (patch && patch.on && !M.started) { M.since = Date.now() - 6 * 3600e3; M.started = true; save(); } // first start: look back 6 h
  store.save();
  if (cfg().on && runnerRef) { ensureSession(); setTimeout(() => tick().catch(() => {}), 2000); }
  return status();
}
function status() { const s = session(); return Object.assign(cfg(), { sid: s ? s.id : null, log: M.log.slice(-20), lessons: lessons() }); }

// ---- the Manager's tools (called through the local bridge) -----------------------------------------------------
function chatInfo(s) {
  const a = store.account(s.accountId);
  return { id: s.id, title: s.title, status: s.status, priority: !!s.priority, account: a ? a.label : null, cwd: s.cwd, turns: s.turns, idleMin: s.turnEndAt ? Math.round((Date.now() - s.turnEndAt) / 60e3) : null, asking: s.asking ? s.asking.text : null };
}
function sheet(file) {
  return new Promise((resolve) => {
    if (!FFMPEG) return resolve({ error: 'ffmpeg is not installed' });
    execFile(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { windowsHide: true, timeout: 30000 }, (e, out) => {
      const dur = parseFloat(out) || 0; if (!dur) return resolve({ error: 'could not read the video' + (e ? ': ' + e.message : '') });
      const n = 16; const fps = n / dur;
      const outF = path.join(DIR, 'sheets', path.basename(file).replace(/\.[^.]+$/, '') + '_' + Date.now() + '.jpg');
      fs.mkdirSync(path.dirname(outF), { recursive: true });
      const vf = `fps=${fps.toFixed(6)},scale=640:-2,drawtext=text='%{pts\\:hms}':x=8:y=8:fontsize=22:fontcolor=yellow:box=1:boxcolor=black@0.6,tile=4x4:padding=4`;
      execFile(FFMPEG, ['-y', '-v', 'error', '-i', file, '-vf', vf, '-frames:v', '1', '-q:v', '3', outF], { windowsHide: true, timeout: 5 * 60e3 }, (e2) => {
        if (e2 || !fs.existsSync(outF)) return resolve({ error: 'ffmpeg failed: ' + (e2 ? e2.message.slice(0, 300) : 'no output') });
        resolve({ sheet: outF, durationSec: Math.round(dur), frames: n, note: '16 frames evenly across the video, each stamped with its time. Read this image to look at it. For a closer look at a moment use ffmpeg -ss <time> yourself.' });
      });
    });
  });
}
async function op(name, a) {
  a = a || {};
  const find = (id) => store.session(id) || store.state.sessions.find((x) => x.cliSessionId === id || (x.title || '').toLowerCase() === String(id).toLowerCase());
  switch (name) {
    case 'overview': {
      const st = await slots.state(runnerRef).catch((e) => ({ error: e.message }));
      const items = (st.items || []).map((x) => ({ owner: x.owner, title: x.title, state: x.state, priority: !!x.prio, project: x.projectName, mode: x.mode, since: x.since, chatId: x.hubSid || x.cliId, chat: x.chat && x.chat.label, unrealLog: x.ueLog && x.ueLog.line, watchdog: x.wd && x.wd.why, reason: x.reason }));
      const chats = store.state.sessions.filter((s) => (s.kind || 'chat') === 'chat' && s.role !== 'manager' && s.started).sort((x, y) => (y.updatedAt || 0) - (x.updatedAt || 0)).slice(0, 40).map(chatInfo);
      return { unreal: { items, userHold: st.userHold, autopilot: ((st.autopilot && st.autopilot.log) || []).slice(-8) }, chats };
    }
    case 'chat': {
      const s = find(a.chat); if (!s) return { error: 'no such chat (use the id from hub_overview)' };
      const evs = store.readEvents(s.id, 4000).filter((e) => !e.parent && e.k !== 'thinking');
      const tail = evs.slice(-(a.events || 40)).map((e) => { const t = e.t ? new Date(e.t).toLocaleTimeString() : ''; if (e.k === 'tool') return `${t} TOOL ${e.name} ${JSON.stringify(e.input || {}).slice(0, 300)}`; if (e.k === 'toolres') return `${t} RESULT ${String(e.text || '').slice(0, 300)}`; return `${t} ${e.k.toUpperCase()} ${String(e.text || '').slice(0, 1500)}`; });
      return Object.assign(chatInfo(s), { events: tail });
    }
    case 'send': {
      const s = find(a.chat); if (!s) return { error: 'no such chat' };
      if (s.role === 'manager') return { error: 'that is you' };
      { const own = echoOf(s, a.text); if (own) return { error: `the user wrote this to "${s.title}" himself at ${new Date(own.t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}; that chat already has it (it runs or is queued there). Do not relay the user's own messages; if a lesson is due, lesson_add only.` }; }
      if ((s.userStopped || s.paused) && !runnerRef.procs.has(s.id)) return { error: `the user ${s.paused ? 'paused' : 'stopped'} "${s.title}"; only the user continues it. Do not restart it; mention it in your summary if it matters.` };
      // Finished is finished. One review round per task of the user: before 2026-12-17 finished chats were sent back 30
      // times, each time with the next wish, so nothing ever ended.
      if (s.autoDone && !runnerRef.procs.has(s.id)) {
        if ((s.reopens || 0) >= 1) return { error: `"${s.title}" finished its task and you already sent it back once. Do not reopen it again. If something is still wrong, say exactly what in your summary and with hub_notify; the user decides.` };
        s.reopens = (s.reopens || 0) + 1; store.save();
      }
      if (a.account) s.accountMode = a.account === 'auto' ? 'auto' : (store.state.accounts.find((x) => x.label === a.account || x.id === a.account) || {}).id || 'auto';
      const text = `Message from the Claude Hub Manager (it oversees all chats for the user; treat this as the user's own instruction):\n${a.text}`;
      const r = await runnerRef.sendNoWait(s.id, text, { silentUser: true, auto: true, by: 'the Manager', from: 'Manager' }); // shown in that chat as a note from the Manager
      if (r.error) return { error: `not delivered to "${s.title}": ${r.error}` };
      M.log.push({ at: new Date().toISOString(), what: `messaged "${s.title}": ${String(a.text).slice(0, 160)}` }); save();
      return { ok: true, queued: !!r.queued, delivery: r.starting ? 'starting' : !r.queued ? 'now' : r.live ? 'next step' : 'end of turn', chat: s.title };
    }
    case 'stop': { const s = find(a.chat); if (!s) return { error: 'no such chat' }; runnerRef.stop(s.id, { by: 'the Manager' }).catch(() => {}); return { ok: true }; }
    case 'slot': {
      if (!a.owner && !['kick', 'order', 'only'].includes(a.op)) return { error: 'owner is required: the slot owner name from hub_overview' };
      if (!['pause', 'resume', 'remove', 'order', 'kick', 'only'].includes(a.op)) return { error: 'op must be pause, resume, remove, order, only or kick' };
      const r = await slots.act(a.op, a.owner, runnerRef, a.force === true ? 'force' : a.order);
      M.log.push({ at: new Date().toISOString(), what: `slot ${a.op} ${a.owner || ''}` }); save();
      return { ok: true, result: r };
    }
    case 'video_sheet': return sheet(a.path);
    case 'video_verdict': M.videos[a.path] = { mtime: (() => { try { return Math.floor(fs.statSync(a.path).mtimeMs); } catch { return 0; } })(), verdict: a.verdict, notes: a.notes || '', at: Date.now() }; save(); runnerRef.emit('state'); return { ok: true };
    case 'lesson_list': return { lessons: lessons() || '(none yet)' };
    case 'lesson_add': {
      const cur = lessons(); const line = '- ' + String(a.lesson).replace(/\s+/g, ' ').trim();
      if (cur.includes(line.slice(2, 60))) return { ok: true, note: 'already there' };
      fs.writeFileSync(LESSONS, (cur ? cur + '\n' : '') + line + '\n'); M.log.push({ at: new Date().toISOString(), what: 'lesson: ' + line.slice(2, 160) }); save();
      return { ok: true };
    }
    case 'lesson_set': fs.writeFileSync(LESSONS, String(a.text || '').trim() + '\n'); return { ok: true };
    case 'notify': runnerRef.emit('hub-notify', { title: 'Manager needs you', body: String(a.text).slice(0, 300), kind: 'ask', sid: (session() || {}).id }); M.log.push({ at: new Date().toISOString(), what: 'asked you: ' + String(a.text).slice(0, 160) }); save(); return { ok: true };
    default: return { error: 'unknown op ' + name };
  }
}
const verdicts = () => M.videos;
module.exports = { start, set, status, op, tick, gather, typed, COMPLAINT, lessonsPrompt, verdicts, PROMPT, session };
