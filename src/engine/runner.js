'use strict';
// Runs Claude Code turns on the right account, streams events live, handles queueing, failover, fork and move.
const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const store = require('./store');
const claude = require('./claude');
const router = require('./router');
const usage = require('./usage');
// A title that is really a reply ("I can't see the earlier request…") or a sentence.
const badTitle = (t) => !t || t.length < 3 || t.split(/\s+/).length > 9 || /^(i|i'm|i’m|sorry|sure|here|unfortunately|it seems|could you|please)/i.test(t) || /not logged in|\/login|rate limit|^error/i.test(t);
const tools = require('./tools');
const pt = require('./proctrack');
const life = require('./lifecycle');
const tempstore = require('./tempstore');
const loc = require('./local');
const an = require('./autonote');
const share = require('./share');
const live = require('./live');
const isAsk = (e) => e.k === 'user' || e.k === 'auto'; // the user's message, or an automatic one
const startsTurn = (e) => isAsk(e) && !e.mid; // mid: it went into a turn that was already running
const ownMsg = (e) => e.k === 'user' && !an.classify(e.text); // a message the user wrote (old chats hold automatic ones as plain messages)

const DELEGATE_PROMPT = `You are running inside Claude Hub, which has several Claude accounts, each with its own usage quota.
The tool mcp__hub__delegate_task starts a separate Claude session on whichever account has the most quota free, runs one task there to completion and returns its final report.
Use it when the work splits into independent parts that can run at the same time (separate modules, files, features, or research alongside implementation): call it several times in the same message so the parts run in parallel on different accounts, then integrate the reports. Prefer it over the built-in Task/Agent tool for substantial parallel work, since it does not use this account's quota.
Each delegated session starts with no context and works in the same folder: give it complete instructions, the files it owns, and tell it not to touch other parts. Pick model "haiku" for simple chores, "sonnet" for normal coding, "opus" for hard reasoning, or "auto".
Do small or tightly coupled work yourself.`;

// 2026-12-13: a chat answered "Where are these? I still see the old video" (with the request pasted above it) with
// "You pasted the prompt here, but nothing has been sent", then opened Unreal and other work on its own.
const STATUS_PROMPT = `Status questions come first. When the user asks what became of something ("where are these?", "is it done?", "did it run?", "I still see the old video"), or pastes an earlier request together with such a question, they want a status report about that request, not new work and not a correction.
- Find out from evidence before you answer: this conversation, the files and output folders, running processes, and the other agent's own conversation (for an Unreal Canvas agent use mcp__hub__agent_status).
- Then answer plainly, first thing: was it sent or started (when, by whom, to which agent), is it still running, did it fail or stop (the exact reason), and where the results are (full paths). If nothing was ever sent, say who was supposed to send it and that it has not happened, without blaming the user.
- Never assume the user made a mistake ("you pasted it here"). A pasted request with a question means "what happened to this?".
- In that reply do not start, open, close or redo anything. End with the one next step you suggest, and do it when they say so.
Requests to another agent or app: "ask it / tell it / have it do X" means the user wants you to deliver X to that agent yourself when you have any way to (for the Unreal Canvas agent: mcp__hub__agent_send, never clicks, keystrokes or clipboard pastes into the editor). Do not hand them a prompt to paste as if that were the delivery; if you truly cannot deliver it, say so plainly with the reason the tool gave.
"Continue" is a go-ahead: when the user writes "continue" (or "go on", "carry on"), it is always a yes. If you asked a question or proposed an action, take the answer as positive, do the option you recommended and do not ask again; otherwise carry on with the work where it stopped. This is about the user's own messages: an automatic resume notice from Claude Hub approves nothing new.`;

// Told only where another computer is linked: its power is there for long renders.
function farmNote(hosting) {
  const list = store.state.settings.machines || []; if (!list.length || store.state.settings.farmUse === false) return '';
  const script = hosting ? require('./hosted').FARM : path.join(__dirname, '..', 'mcp', 'farm.js').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  return `Render power: the user's other computer${list.length > 1 ? 's' : ''} (${list.map((m) => m.name).join(', ')}) can run long renders and other temporary heavy jobs for this chat while the project and the results stay here. Use it for a long Blender, Unreal or ffmpeg job, or when this computer is busy. `
    + `"node \"${script}\" status" shows whether it is on and what it has. Then: node \"${script}\" run --root <project folder> [--send <file or folder>]... --out <folder here> -- blender -b {root}/scene.blend -o {out}/frame_ -a (also unreal, ffmpeg, python, node; :version to insist on one). `
    + 'Only changed files are sent; {root} and {out} are the folders over there; textures and caches must be inside --root (relative or packed paths). Results arrive while it renders. Run it in the background and stay in the turn until it ends. It needs no job queue or Unreal slot here. Exit 3 = no computer available now: render here as usual, or wait, and say which you did.';
}
const TURN_PROMPT = `How turns work in Claude Hub: when your turn ends, your process exits. Monitors, background commands and agents you left behind are stopped or can no longer reach you, so a turn that ends "waiting for" something usually just stops the task.
- Run subagents and long commands in the background (run_in_background) so you can answer the user while they work. A message that arrives while you work is an addition: answer it right away and carry on; never stop or redo running work because of it.
- Wait inside the turn: run the long step in the foreground (up to 10 minutes per command, repeat as needed) and carry on when it is done.
- Unreal is shared by many chats, so hold it only while you run it: write the scripts, prepare the files and plan before you call ue-guard, run your Unreal steps back to back, review and document afterwards, then ue-guard.ps1 stop at once so the next chat gets it. When nothing of yours runs in Unreal for a few minutes while others wait, the slot is given to them; call ue-guard.ps1 again and you are first in line. Keep each project lean in memory: after your first run, see ue-guard.ps1 lean <project.uproject> (where the guard has it) and switch off the loaded plugins this job does not use, with: lean <project.uproject> off NameA,NameB (on NameA brings one back). Never switch off a plugin whose assets or code the project or the job uses; it applies to your runs only and changes no project file, and renders and cooks run complete. Stay in the turn until your Unreal steps are finished. An editor that nobody drives is closed.
- RAM and the graphics card are shared, and some RAM must always stay free. Start every heavy job outside Unreal (renders, bakes, AI generation, video encoding, builds, any script that may take 2 GB or more) through the one job queue: powershell -NoProfile -File ~/.claude/tools/job-run.ps1 -Ram <GB it needs> -Vram <GB on the graphics card, or 0> -Wait 9 -- <program> <arguments>. It starts the job when there is room and otherwise waits in line; say the RAM it needs honestly, run parts one after another rather than many processes at once, and on exit 3 call it again. Unreal started by ue-guard is in the same queue. Separate shots, frame ranges or checks of one project can run side by side with ue-guard.ps1 parallel <project.uproject> <file with one argument line per run>, never runs that save the same assets.
- When ue-guard says BLOCKED (Unreal slot): do the parts that need no Unreal, then end your turn. Claude Hub keeps your place in the queue and wakes you when Unreal is yours. Do not poll for it and do not leave a waiting script or monitor behind.
- Say how long you need: add -Need <minutes> to ue-guard.ps1 calls (the Unreal time your job still needs, honestly). Jobs of 20 minutes or less go ahead of long ones, and your turn is cut to about what you said. Do long work in short runs, and between turns do the parts that need no Unreal.
- Prefer one complete result over many restarts: finish and check the current version before starting another one.
- Review Media shows the user only finished results: the videos and images whose full paths you name in your final report at the end of a turn. Name every finished deliverable there with its exact full path. Keep drafts, test renders, frames, stills, contact sheets and reference pictures out of that report (mention them mid-turn if useful, and save them in a drafts/work folder or CLAUDEHUB_TEMP\\media); they appear under Review Media > Working & references.`;

// Claude's safety filter ending a reply: the CLI prints a long block with request ids, several times. The chat shows one plain line.
const BG_NOTE = '\n\n(Commands you had left running in the background may still be running or may have ended: check them first and do not start them twice.)';
const REFUSED_RE = /^\s*API Error:[\s\S]*(legal\/aup|Start a new session to continue)/i;
const plain = (t) => { if (!REFUSED_RE.test(t || '')) return t; const why = (/Details:\s*`?\[?([\w, ]+)/.exec(t) || [])[1]; return `Claude's safety filter stopped this reply${why ? ` (${why.trim()})` : ''}. Your chat and files are kept.`; };
// The reply itself saying the account has no quota left ("You've hit your 5-hour limit · resets …").
// The connection to Claude failed or its servers hiccuped: nothing is wrong with the chat or the account, so it is tried
// again by itself (2026-12-24: one reset connection showed three error lines and left the chat marked failed).
const DROP_RE = /^\s*API Error:[\s\S]{0,200}?(ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|ENETUNREACH|Connection (error|dropped|closed|reset)|socket hang ?up|fetch failed|network error|Request timed out|terminated|overloaded|Internal server error|\b(500|502|503|504|529)\b)/i;
const HANDOFF_NOTE = '\n\n[Claude Hub: your previous reply was ended between two steps so that you could read this. The task you were on is not finished: deal with the message, then carry on from where you were. Check what is already done; a command you had left in the background has ended with that reply.]';
const DROPS = 5; // within half an hour; after that the error is shown and it waits
const SIGNED_OUT_RE = /^\s*(Error: )?(Failed to authenticate|Not logged in|API Error: 401|OAuth token (has )?(expired|been revoked))/i;
const SPENT_RE = /(you['’]ve hit your [\w -]{0,30}limit|usage limit reached|limit will reset)/i;
const LIMIT_RE = /(hit your [\w -]{0,30}limit|usage limit|rate.?limit|limit reached|limit will reset|exceeded .*limit|quota|overloaded|credit balance|too many requests|\b429\b|\b529\b)/i;

// Text of a message the person typed in a Claude transcript line, or null (tool results, meta, reminders, sidechains).
function realUserText(j) {
  if (!j || j.type !== 'user' || !j.message || j.isMeta || j.isSidechain) return null;
  const c = j.message.content;
  const x = typeof c === 'string' ? c : Array.isArray(c) && !c.some((b) => b && b.type === 'tool_result') ? c.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n') : null;
  return x != null && !/^\s*<(command|local-command|system-reminder|task-notification)/.test(x) ? x : null;
}

// A time for messages: only the hour when it is today, otherwise with the day.
const whenText = (t) => { const d = new Date(t), today = d.toDateString() === new Date().toDateString(); return d.toLocaleString([], today ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };

class Runner extends EventEmitter {
  constructor() {
    super();
    this.procs = new Map();      // sessionId -> child
    this.liveInput = true;       // running turns take new messages between their steps (live.js)
    this.running = {};           // accountId -> count
    this.usageTimers = {};
    this.spentWait = 1500; this.subOf = {};             // Task/Agent tool_use id -> subagent session id
    this.bridge = null;          // {port, token} once delegation is enabled
  }
  async enableDelegation() { if (!this.bridge) this.bridge = await require('./bridge').start(this); return this.bridge; }

  // ---------- events ----------
  emitEv(sid, ev, persist = true) {
    if (ev && !ev.t) ev.t = Date.now();
    if (persist) store.appendEvent(sid, ev);
    if (ev && ev.k === 'tool') pt.poke(); // a tool may start a short-lived launcher: look before it exits, so what it starts is tracked
    this.emit('ev', sid, ev);
    if (this.trackAsk(sid, ev)) this.emit('state');
  }
  // A chat that asked the user something with buttons (AskUserQuestion, a plan to approve, a wrap-up question)
  // and has not had an answer yet: shown as "waiting for you" in the sidebar and as buttons in the chat.
  trackAsk(sid, ev) {
    const s = store.session(sid); if (!s || !ev || ev.parent) return false;
    const was = s.asking ? s.asking.id : null; const i = ev.input || {};
    if (ev.k === 'tool' && ev.name === 'AskUserQuestion') s.asking = { id: ev.id, kind: 'question', text: String(((i.questions || [])[0] || {}).question || 'A question for you'), at: ev.t, opts: (i.questions || []).length === 1 && !i.questions[0].multiSelect ? (i.questions[0].options || []).map((o) => String(o.label || '')).filter(Boolean).slice(0, 4) : [] };
    else if (ev.k === 'tool' && /ExitPlanMode$/.test(ev.name || '')) s.asking = { id: ev.id, kind: 'plan', text: 'A plan is ready for your approval', at: ev.t, opts: [] };
    else if (ev.k === 'tool' && /__wrap_up$/.test(ev.name || '') && i.ask && Array.isArray(i.actions) && i.actions.length) s.asking = { id: ev.id, kind: 'ask', text: String(i.ask), at: ev.t, acts: i.actions.slice(0, 3).map((x) => ({ action: x.action || null, label: String(x.label || '') })) };
    else if (ev.k === 'toolres' && s.asking && s.asking.kind !== 'ask' && ev.id === s.asking.id) delete s.asking;
    else if (isAsk(ev) && s.asking) delete s.asking;
    else if (ev.k === 'tool' && s.asking && s.asking.kind === 'ask') delete s.asking; // it went on working
    return (s.asking ? s.asking.id : null) !== was;
  }
  touch(s) { s.updatedAt = Date.now(); store.save(); this.emit('state'); }
  setStatus(s, status) { s.status = status; this.touch(s); }

  // ---------- usage ----------
  // full: after a sign-in or sign-out, ask about the login itself even while chats run on the account.
  async refreshAccount(a, full) {
    if (!a) return;
    const busy = (this.running[a.id] || 0) > 0;
    const put = (u) => { if (!u.pending || !a.usage || a.usage.error) a.usage = u; if (u.authExpired) a.signedIn = false; };
    if (busy && a.signedIn && !full) { put(await usage.fetchUsage(a, true)); this.emit('state'); return; }
    const st = await claude.authStatus(a);
    const ends = usage.loginEnds(a); a.loginEnds = ends;
    a.signedIn = !!st.loggedIn && !(ends && ends <= Date.now()); // the CLI still says "logged in" after the sign-in has run out
    this.warnSignIn(a);
    if (!a.signedIn) { a.usage = null; store.save(); this.emit('state'); return; }
    if (st.email) { a.email = st.email; store.autoLabel(a); }
    if (st.subscriptionType) a.plan = st.subscriptionType + (st.orgName ? ` · ${st.orgName}` : '');
    put(await usage.fetchUsage(a, busy));
    { const u2 = a.usage, lp = (w) => (w && (!w.resetsAt || w.resetsAt > Date.now()) ? w.pct : 0); if (a.cooldownUntil > Date.now() && u2 && !u2.error && u2.five && u2.week && lp(u2.five) < 98 && lp(u2.week) < 98) a.cooldownUntil = 0; } // reset somewhere else (Claude app, claude.ai): the account is usable again
    store.save();
    this.emit('state');
  }
  // Takes a removed account out of the saved list once no chat is running on it. Its login files stay on disk.
  dropAccount(a) {
    const i = store.state.accounts.indexOf(a);
    if (i >= 0) store.state.accounts.splice(i, 1);
    if (store.state.settings.masterAccountId === a.id) store.state.settings.masterAccountId = (store.state.accounts.find((x) => !x.removed) || {}).id;
    store.save(); this.emit('state');
  }
  // Says it ahead of time, three days and again six hours before: signing in again meanwhile loses nothing.
  warnSignIn(a) {
    const left = a.loginEnds - Date.now(), stage = !a.loginEnds || left > 3 * 864e5 ? 0 : left > 6 * 3600e3 ? 1 : left > 0 ? 2 : 3;
    if (!stage) { delete a.warned; return; }
    if (a.warned === stage) return; a.warned = stage;
    this.emit('hub-notify', { title: stage === 3 ? `${a.label} is signed out` : `${a.label}: sign in again soon`, kind: 'warn',
      body: stage === 3 ? 'Its sign-in ran out. Sign it in under Accounts.' : `Its sign-in ends ${whenText(a.loginEnds)}. Accounts > ${a.label} > Sign in again.` });
  }

  // One "Not logged in" is not a sign-out: chats sharing an account can read the login file while it is being renewed.
  async stillSignedIn(account, text) {
    if (/time limit|revoked/i.test(text)) return false;
    const c = usage.readCreds(account), ends = usage.loginEnds(account);
    if (!c || !c.refreshToken || (ends && ends <= Date.now())) return false;
    return !!(await claude.authStatus(account)).loggedIn;
  }

  // A turn that found its account signed out goes on with another one.
  async afterSignOut(s, account, text, prompt, opts, resolve) {
    const sid = s.id;
    account.signedIn = false; account.usage = null; account.loginEnds = usage.loginEnds(account); store.save(); this.emit('state');
    this.emitEv(sid, { k: 'notice', text: `${account.label} is signed out (${text.replace(/\s+/g, ' ').slice(0, 120)}). Sign it in again under Accounts.` });
    if ((opts.failovers || 0) >= 3 || s.userStopped || s.paused || s.archived || this.quitting) return false;
    const r = router.plan({ prompt, session: s, accounts: store.state.accounts, running: this.running, forceTier: null });
    if (!r || r.blocked || !r.account || r.account.id === account.id) return false;
    if (this.procs.has(sid)) { resolve({ ok: false, superseded: true }); return true; }
    try {
      await this.moveTo(sid, r.account.id, `${account.label} is signed out`, true);
      if (s.started && !this.findTranscript(r.account, s.cliSessionId)) { s.started = false; s.cliSessionId = null; } // it failed before anything was saved
      this.emitEv(sid, { k: 'route', tier: r.tier, model: r.model, account: r.account.label, accountId: r.account.id, color: r.account.color, reasons: ['signed out', ...r.reasons] });
      s.accountId = r.account.id; s.model = r.model; s.lastTier = r.tier;
      resolve(await this.spawnTurn(s, r.account, prompt, r, Object.assign({}, opts, { failovers: (opts.failovers || 0) + 1 }))); return true;
    } catch (e) { this.emitEv(sid, { k: 'error', text: 'Could not continue on another account: ' + e.message }); return false; }
  }

  // One refresh pass at a time; a second request while one runs just waits for it.
  refreshAll() {
    if (!this._refreshing) this._refreshing = Promise.all(store.state.accounts.map((a) => this.refreshAccount(a))).finally(() => { this._refreshing = null; });
    return this._refreshing;
  }
  scheduleUsage(a) {
    clearTimeout(this.usageTimers[a.id]);
    this.usageTimers[a.id] = setTimeout(async () => {
      if (a.signedIn) { const u = await usage.fetchUsage(a, (this.running[a.id] || 0) > 0); if (!u.pending || !a.usage || a.usage.error) a.usage = u; }
      this.emit('state');
    }, 4000);
  }

  // ---------- routing ----------
  routeFor(s, prompt) {
    const accounts = store.state.accounts;
    const ext = require('./providers');
    if (ext.isExt(s.modelMode)) return ext.forced(s.modelMode); // Gemini / GPT / Cursor picked in the model box
    const forceTier = router.modeTier(s.modelMode);
    const exact = router.modeModel(s.modelMode); // an exact (older) model picked under More models
    let forceAccount = null;
    // The account the user picked in the box always wins, also for a chat that started on another account: its history
    // is copied over first (2026-12-16: a chat set to claude3 kept running on claude2, which was out for the week).
    const pick = s.accountMode && s.accountMode !== 'auto' ? accounts.find((a) => a.id === s.accountMode && a.enabled !== false && a.signedIn) : null;
    if (pick) forceAccount = pick.id;
    else if (s.accountId && s.started) forceAccount = s.accountId;      // otherwise a resume stays with the account holding the transcript
    else if (s.accountMode && s.accountMode !== 'auto') forceAccount = s.accountMode;
    let r = router.plan({ prompt, session: s, accounts, running: this.running, forceTier, forceAccount, pinned: !!pick });
    if (r && pick && s.started && s.accountId && s.accountId !== pick.id) { r.move = true; r.moveWhy = 'the account you picked'; }
    // The picked account is out (it hit a limit, or its usage is used up): switch by itself to one with quota instead of
    // sending a turn that can only fail. moveTo then puts the new account in the box (2026-12-16).
    if (r && pick && (r.blocked || r.lowHeadroom || pick.cooldownUntil > Date.now())) {
      const alt = router.plan({ prompt, session: s, accounts: accounts.filter((a) => a.id !== pick.id), running: this.running, forceTier });
      if (alt && !alt.blocked && router.better(alt, r)) { alt.move = true; alt.moveWhy = `${pick.label} is out of quota${pick.cooldownUntil > Date.now() ? ` until ${whenText(pick.cooldownUntil)}` : ''}`; r = alt; }
    }
    // Sticky account is out (limit / cooling down / low): with no usable pick, hand the session to a better one. One that
    // still has a little quota beats one that has none.
    if (r && !pick && forceAccount && s.started && (r.lowHeadroom || r.account.cooldownUntil > Date.now())) {
      const alt = router.plan({ prompt, session: s, accounts: accounts.filter((a) => a.id !== s.accountId), running: this.running, forceTier });
      if (alt && router.better(alt, r)) { alt.move = true; alt.moveWhy = `${r.account.label} ${!r.blocked && (r.avail || 0) > 0 && !(r.account.cooldownUntil > Date.now()) ? `is low on quota (${Math.round(r.avail)}% left)` : 'is out of quota'}`; r = alt; }
    }
    // Its 5-hour window is about to run out: change now, between two turns, not in the middle of the next one.
    if (r && !pick && !r.move && forceAccount && s.started && !r.lowHeadroom && !r.blocked) {
      const left = (a, t) => { const h = router.headroom(a, t); return h.unknown || h.blocked ? null : h.hour; }, mine = left(r.account, r.tier);
      if (mine != null && mine <= 10) {
        const alt = router.plan({ prompt, session: s, accounts: accounts.filter((a) => a.id !== r.account.id), running: this.running, forceTier });
        if (alt && !alt.blocked && !alt.lowHeadroom && left(alt.account, alt.tier) > router.LOW) { alt.move = true; alt.moveWhy = `${r.account.label} is close to its 5-hour limit`; r = alt; }
      }
    }
    // A chat on Auto that has been quiet for over an hour (its prompt cache is gone, so moving costs nothing extra) goes to
    // the account whose quota is clearly more at risk of expiring.
    if (r && !pick && !r.move && s.started && s.accountId && !r.blocked && s.turnEndAt && Date.now() - s.turnEndAt > 3600e3) {
      const alt = router.plan({ prompt, session: s, accounts, running: this.running, forceTier });
      const val = (id) => { const x = ((alt && alt.ranked) || []).find((k) => k.id === id); return x ? x.score : -1000; };
      if (alt && !alt.lowHeadroom && alt.account.id !== s.accountId && val(alt.account.id) > val(s.accountId) + 15) { alt.move = true; alt.moveWhy = alt.low ? 'it is low on quota: using it up first' : 'its quota expires sooner'; r = alt; }
    }
    if (r && exact) r.model = exact;
    if (r && s.fallback) Object.assign(r, { tier: s.fallback.tier, model: router.TIERS[s.fallback.tier].id, reasons: [...(r.reasons || []), 'continuing after the safety filter stopped a reply'] });
    if (r && (!s.modelMode || s.modelMode === 'auto') && s.refused && Date.now() - s.refused.at < 24 * 3600e3 && r.model === s.refused.model) {
      const tier = r.tier === 'sonnet' ? 'opus' : 'sonnet';
      Object.assign(r, { tier, model: router.TIERS[tier].id, reasons: [...(r.reasons || []), `${router.modelName(s.refused.model)} stopped a reply in this chat: using ${router.TIERS[tier].label}`] });
    }
    // A manually pinned account with quota left (>0%) stays on that account until it actually hits 100% or a limit.
    const honorPin = !!(pick && r && r.account && r.account.id === pick.id && !r.blocked && !r.lowHeadroom && !(pick.cooldownUntil > Date.now()));
    // Auto and every Claude account is out (or Claude is low and the task is simple): another AI (Gemini, GPT, Cursor)
    // takes the turn. Then the local model. Not when the user chose a model themselves; not for the Manager (it needs the
    // hub tools).
    const autoModel = !s.modelMode || s.modelMode === 'auto';
    if (autoModel && s.role !== 'manager' && !s.noExt && !honorPin) { const e = ext.pick(r, r && router.classify(prompt, { turns: s.turns || 0, lastTier: s.lastTier })); if (e) return e; }
    if ((!r || r.blocked || r.lowHeadroom) && autoModel && s.role !== 'manager' && !honorPin && loc.workerReady()) return loc.route(loc.ALIAS);
    return r;
  }

  previewRoute(prompt, sessionId, accountMode, modelMode) {
    const s = sessionId ? store.session(sessionId) : { turns: 0, modelMode: modelMode || 'auto', accountMode: accountMode || 'auto' };
    const probe = Object.assign({}, s, { modelMode: modelMode || s.modelMode, accountMode: accountMode || s.accountMode });
    const r = this.routeFor(probe, prompt);
    if (r && r.error) return { error: r.error };
    return r && { tier: r.tier, model: r.model, accountId: r.account.id, account: r.account.label, reasons: r.reasons, score: r.score, move: !!r.move };
  }

  // ---------- turns ----------
  async send(sid, prompt, opts = {}) {
    const s = store.session(sid);
    if (!s) throw new Error('no such session');
    if (s.kind === 'subagent') { const r = this.toSubagent(s, prompt, opts); if (r) return r; }
    if (s.recovering && opts.auto && !opts.recovery) return { error: 'restart recovery pending' };
    if (opts.recovery && (!s.recovering || s.paused || s.userStopped || s.archived)) return { error: 'recovery cancelled' };
    if (!opts.auto) delete s.recovering;
    if (!opts.auto) { delete s.fallback; delete s.filtered; s.userStopped = false; s.autoRun = 0; s.idleWakes = 0; s.reopens = 0; delete s.wakeStop; delete s.redo; delete s.peerSends; s.paused = false; delete s.pausedAt; } // the user wrote: auto-continue may resume after this turn
    if (s.mirror) { // replying to a live view: the chat continues here from now on
      const now = opts.now && s.cliSessionId;
      if (!now && (s.status === 'running' || !s.cliSessionId)) { // still mid-step elsewhere: it goes in the moment that step ends
        this.enqueue(s, prompt, opts);
        store.save(); this.emit('state');
        return { queued: true, elsewhere: true };
      }
      if (now && s.status === 'running') s.forkNext = true; // it is still busy elsewhere: reply on a branch so the two never write over each other
      s.desktopId = s.desktopId || s.cliSessionId; delete s.mirror; s.status = 'idle';
    }
    if (this.procs.has(sid) && this.procs.get(sid).spent) { this.enqueue(s, prompt, opts); store.save(true); this.emit('state'); return { queued: true }; } // goes on the next account in a moment
    if (this.procs.has(sid)) {
      // Send now (Enter): steer. It goes first and the current step is cut short (the turn keeps what it did so far); a turn
      // that already answered and only lingers (background work, MCP servers closing) just ends.
      if (this.isLive(sid) && !/^\s*\//.test(prompt)) { // goes into the running process: after the current step, or at once (Enter)
        const urgent = !!(opts.now && !opts.auto && !opts.from);
        const item = this.enqueue(s, prompt, opts);
        if (urgent && !item.from) item.cut = true;
        this.pushWaiting(s);
        const cut = !!(item.cut && item.sent && this.cut(s));
        if (urgent) require('./bridge').release(sid); // a delegated task it is waiting for goes on by itself
        store.save(true); this.emit('state');
        return { queued: true, live: true, steered: cut };
      }
      // Only a turn that has already answered and merely lingers is ended for a message; working ones are never cut.
      if (opts.now && this.procs.get(sid).rest) { this.enqueue(s, prompt, opts, true); store.save(); this.emit('state'); this.steerNow(sid); return { steered: true }; }
      this.enqueue(s, prompt, opts, !!opts.now); // Queue (Ctrl+Enter), or a turn that cannot take input: goes in when the current reply finishes
      store.save(); this.emit('state');
      return { queued: true };
    }
    if (this.rewinds) this.rewinds.delete(sid); // a new message makes the last rewind final
    // Nothing continues or wakes a chat by itself while a claude process of its session still works: two copies drove the
    // same Unreal (2026-12-30). It waits for that one to end.
    if (opts.auto && s.cliSessionId) {
      this.checking = this.checking || new Set();
      if (this.checking.has(sid)) { this.enqueue(s, prompt, opts); store.save(); this.emit('state'); return { queued: true }; }
      this.checking.add(sid);
      let clear = false;
      // It counts as running while it is checked: a restart now picks the message up again instead of losing it.
      const before = s.status; s.currentPrompt = opts.killReq || prompt; this.setStatus(s, 'running');
      try { clear = await this.waitForCopies(s); } finally { this.checking.delete(sid); }
      if (!this.quitting && !this.procs.has(sid)) { s.currentPrompt = null; this.setStatus(s, before === 'running' ? 'idle' : before); }
      if (!clear) return { error: opts.recovery ? 'recovery cancelled' : 'cancelled while waiting for the running copy' };
      if (this.procs.has(sid)) return this.send(sid, prompt, opts); // you wrote meanwhile: it goes into that turn
    }
    // Only so many chats work at once (Settings > Chats): one that starts by itself waits for a free place.
    if (this.placeGated(s, opts)) {
      const w = await this.waitPlace(s, prompt, opts); if (w) return w;
      if (this.procs.has(sid)) return this.send(sid, prompt, opts); // you wrote meanwhile: it goes into that turn
    }
    // What the chat shows for this turn: the user's own message as theirs; anything automatic as a note that says who sent it.
    if (opts.parts) for (const pt2 of opts.parts) this.emitEv(sid, { k: 'auto', by: pt2.from, text: pt2.text, at: pt2.at || undefined, qid: opts.qid });
    else if (opts.from) this.emitEv(sid, { k: 'auto', by: opts.from, text: prompt, at: opts.at || undefined, qid: opts.qid });
    else if (!opts.silentUser) this.emitEv(sid, Object.assign({ k: 'user', text: prompt, qid: opts.qid }, opts.by && !/^you\b/i.test(opts.by) ? { by: opts.by } : {}));
    if (!s.title || s.title === 'New session') s.title = prompt.replace(/\s+/g, ' ').slice(0, 64);
    // Name the chat from what was asked right away (like Claude's apps), not after the turn finishes.
    if (!s.autoTitled && !s.titleManual && !opts.silentUser && !opts.from && !opts.parts) this.autoTitle(s, prompt).catch(() => {});
    const r = this.routeFor(s, prompt);
    if (!r) { this.emitEv(sid, { k: 'error', text: 'No signed-in account available. Sign in to an account first.' }); return { error: 'no account' }; }
    if (r.error) { this.emitEv(sid, { k: 'error', text: r.error }); return { error: r.error }; }
    { const w = this.takeWaiting(s, prompt); if (w.length) prompt = live.withWaiting(prompt, w); }
    prompt = require('./openasks').begin(s, prompt, !opts.auto && !opts.silentUser && !opts.from && !opts.parts); // unfinished earlier requests stay part of the job
    prompt = (await require('./workdir').ensure(s, (text) => this.emitEv(sid, { k: 'notice', text }))) + prompt; // its folder may have moved or be gone
    if (r.external) { // Gemini / GPT / Cursor: the chat keeps its Claude account and session for the next Claude turn
      s.turnBy = opts.by || (opts.auto ? 'Claude Hub (automatic)' : 'you');
      this.emitEv(sid, { k: 'route', tier: 'ext', model: r.model, account: r.account.label, accountId: r.account.id, color: r.account.color, reasons: r.reasons });
      return require('./providers').run(this, s, r, prompt, opts);
    }
    if (r.local) {
      try { await loc.ensureAlias(); }
      catch (e) { this.emitEv(sid, { k: 'error', text: `No account has quota left and the local model is not ready: ${e.message}` }); return { error: 'local model not ready' }; }
    } else if (r.move) await this.moveTo(sid, r.account.id, r.moveWhy || 'auto-failover', true);
    if (!r.local) { s.accountId = r.account.id; s.lastTier = r.baseTier || r.tier; prompt = loc.noteFor(s) + require('./providers').noteFor(s) + prompt; }
    if (s.adoptNote) { prompt = s.adoptNote + prompt; delete s.adoptNote; } // a local turn keeps the chat's own account and tier
    s.model = r.model;
    s.turnBy = opts.by || (opts.auto ? 'Claude Hub (automatic)' : 'you'); // shown in Running: who started this turn
    this.emitEv(sid, { k: 'route', tier: r.tier, model: r.model, account: r.account.label, accountId: r.account.id, color: r.account.color, reasons: r.reasons, low: !!r.lowHeadroom });
    if (opts.recovery && (!s.recovering || s.paused || s.userStopped || s.archived || this.procs.has(sid) || this.quitting)) return { error: 'recovery cancelled' };
    if (!this.hostCmd && !claude.ready()) { // an update swaps claude.exe: it is back within moments
      for (let i = 0; i < 20 && !claude.ready(); i++) await new Promise((res) => setTimeout(res, 1000));
      if (this.procs.has(sid)) return this.send(sid, prompt, Object.assign({}, opts, { silentUser: true }));
      if (!claude.ready()) { this.emitEv(sid, { k: 'error', text: 'Claude Code is not installed on this PC any more (claude.exe was not found). Install it again, then write "continue".' }); return { error: 'claude.exe not found' }; }
    }
    return this.spawnTurn(s, r.account, prompt, r, opts);
  }

  // send() answers when the whole turn has ended. This one answers as soon as the message is queued or its turn runs
  // (2026-12-24: the Manager's hub_send stood still for 30 minutes on every idle chat). Later errors show in the chat.
  async sendNoWait(sid, prompt, opts = {}, max = 20e3) {
    const was = this.procs.get(sid); let out = null;
    this.send(sid, prompt, opts).then((r) => { out = r || {}; }, (e) => { out = { error: String(e.message || e) }; });
    for (const t0 = Date.now(); ; await new Promise((r) => setTimeout(r, 50))) {
      if (out) return out;
      const p = this.procs.get(sid);
      if (p && p !== was) return { started: true };
      if (Date.now() - t0 > max) return { starting: true };
    }
  }

  // Writing to a subagent. While it works, its caller hands the message over (Enter) or it waits here until the work is
  // done. A finished one becomes a chat of its own that remembers its work; send() then goes on as for any chat.
  toSubagent(s, prompt, opts) {
    const owner = store.session(this.ownerOf(s.id));
    if (s.status === 'running' && owner && this.procs.has(owner.id)) {
      if (opts.now && s.agentId && s.parentId === owner.id && this.isLive(owner.id) && !/^\s*\//.test(prompt)) {
        this.emitEv(s.id, { k: 'user', text: prompt });
        this.emitEv(s.id, { k: 'notice', text: `Handed over through “${owner.title}”: this subagent reads it after its current step.` });
        this.send(owner.id, require('./subchats').relay(s, prompt), { by: 'you', now: true }).catch(() => {});
        return { relayed: true };
      }
      this.enqueue(s, prompt, opts); store.save(true); this.emit('state');
      return { queued: true };
    }
    this.adoptSub(s, owner);
    return null;
  }
  adoptSub(s, owner) {
    const subs = require('./subchats'), p = store.session(s.parentId) || owner || {}, o = owner || p;
    const signed = store.account(s.accountId) || store.account(o.accountId) || store.state.accounts[0];
    const roots = [...new Set([path.join(require('os').homedir(), '.claude'), ...store.state.accounts.map((a) => a.configDir)].filter(Boolean))];
    const id = store.uid(); let kept = false;
    try { const file = subs.find(roots, [o.cliSessionId, o.desktopId, o.localCli].filter(Boolean), s.toolUseId); kept = !!(file && signed && subs.adopt(file, signed.configDir, id)); } catch {}
    s.adoptNote = subs.note(p.title || 'another chat') + (kept ? '' : 'What you did there:\n\n' + subs.retell(store.readEvents(s.id, 1e9)) + '\n\n---\n\n');
    if (signed) s.accountId = signed.id;
    s.kind = 'delegate'; s.status = 'idle'; s.started = kept; s.cliSessionId = kept ? id : null; delete s.fromDisk; // a chat under its caller, like a delegated task
    this.touch(s);
  }
  // Its work is done: what was written to it meanwhile goes in now.
  drainSub(cid) {
    setTimeout(() => {
      const c = store.session(cid); if (!c || c.kind !== 'subagent' || c.status === 'running' || this.quitting) return;
      const next = this.takeNext(c); if (next) this.send(cid, next.prompt, Object.assign({}, next.opts, { silentUser: false })).catch(() => {});
    }, this.subWait == null ? 1500 : this.subWait); // its last lines are being saved
  }

  spawnTurn(s, account, prompt, r, opts) {
    const sid = s.id;
    const workdir = require('./workdir'), cwd = workdir.cwdOf(s);
    const LOCALRUN = !!account.local; let stdinText = prompt; const liveIn = this.liveInput && !LOCALRUN;
    const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--model', r.model];
    if (liveIn) args.push('--input-format', 'stream-json', '--replay-user-messages');
    const perm = s.permission || store.state.settings.defaultPermission || 'auto';
    args.push('--permission-mode', perm);
    if (perm === 'bypassPermissions') args.push('--allow-dangerously-skip-permissions');
    if (!LOCALRUN) args.push('--effort', require('./efforts').fit(s.effort, require('./efforts').CLAUDE));
    if (s.ultracode && !LOCALRUN) { // a switch of its own, at any effort level: self-started multi-agent workflows
      const f = path.join(store.DIR, 'ultracode.json'); try { fs.writeFileSync(f, '{"ultracode":true}'); args.push('--settings', f); } catch {}
      if (/haiku/i.test(r.model)) args[args.indexOf('--model') + 1] = 'sonnet'; // Haiku does not support it
      args.push('--forward-subagent-text');
    }
    if (LOCALRUN) { // a fresh local session seeded with a digest of the chat; later local turns resume it
      const hasLocal = s.localCli && this.findTranscript(loc.ACCOUNT, s.localCli);
      if (hasLocal) args.push('--resume', s.localCli);
      else { s.localCli = store.uid(); args.push('--session-id', s.localCli); stdinText = loc.seed(s, prompt); }
    }
    else if (s.started && s.cliSessionId) { args.push('--resume', s.cliSessionId); if (s.forkNext) { args.push('--fork-session'); s.forkNext = false; } }
    else {
      // A chat that so far ran on another AI has no Claude conversation yet: Claude starts one and is told what happened.
      if (s.started) stdinText = `[Claude Hub: another AI worked on this chat so far. What happened:\n${loc.digest(s, 30).asText()}]\n\n` + stdinText;
      s.cliSessionId = s.cliSessionId || store.uid(); args.push('--session-id', s.cliSessionId);
    }
    { const id = args[args.indexOf('--resume') + 1], t = account.configDir && args.includes('--resume') && this.findTranscript(account, id); if (t) workdir.carryTalk(account.configDir, id, t.file, cwd); }
    for (const d of s.addDirs || []) if (fs.existsSync(d)) args.push('--add-dir', d);
    args.push('--add-dir', path.join(store.DIR, 'pastes')); // screenshots pasted into the prompt box
    { const im = path.join(store.DIR, 'images'); try { fs.mkdirSync(im, { recursive: true }); } catch {} args.push('--add-dir', im); } // pictures made by mcp__hub__generate_image
    let sys = LOCALRUN ? loc.NOTE : s.appendPrompt || '';
    // Every turn gets the user's own tool servers (Wisp, Tessera, Blender, Houdini, Unreal, Windows ...). The local model
    // gets none: a small model with dozens of tool schemas in its prompt does worse, and its context is short.
    let servers = LOCALRUN ? {} : tools.serversFor(account, cwd);
    // The user's tool servers start when the chat first calls them, not with every turn (lazy-mcp.js).
    if (store.state.settings.lazyTools !== false && !process.env.CLAUDEHUB_NO_LAZY) {
      const H = require('./hosted'), script = this.hosting ? H.LAZY : path.join(__dirname, '..', 'mcp', 'lazy-mcp.js').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
      if (fs.existsSync(script)) servers = require('./lazytools').wrap(servers, { exe: this.hosting ? H.EXE : process.execPath, script, cacheDir: path.join(store.DIR, 'mcp-cache') });
    }
    const allow = perm === 'manual' ? [] : Object.keys(servers).map((n) => `mcp__${n}`);
    // Top-level sessions also get the hub's delegate tool: Claude decides itself when to fan work out to other accounts.
    if (LOCALRUN) { /* built-in tools only */ }
    else if (this.bridge && (s.kind || 'chat') === 'chat') {
      const script = path.join(__dirname, '..', 'mcp', 'hub-mcp.js').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
      servers.hub = { type: 'stdio', command: this.hosting ? require('./hosted').EXE : process.execPath, args: [this.hosting ? require('./hosted').MCP : script], env: { ELECTRON_RUN_AS_NODE: '1', HUB_PORT: String(this.bridge.port), HUB_BRIDGE: path.join(store.DIR, 'bridge.json'), HUB_TOKEN: this.bridge.token, HUB_PARENT: sid } };
      allow.push('mcp__hub__delegate_task');
      sys = DELEGATE_PROMPT + (s.role !== 'manager' ? '\n\n' + STATUS_PROMPT + '\n\n' + TURN_PROMPT : '') + (sys ? '\n\n' + sys : '');
      allow.push('mcp__hub__agent_status', 'mcp__hub__agent_send');
      allow.push('mcp__hub__schedule_task', 'mcp__hub__list_schedules', 'mcp__hub__cancel_schedule');
      allow.push('mcp__hub__generate_image');
      if (s.role !== 'manager') { allow.push('mcp__hub__chat_list', 'mcp__hub__chat_read', 'mcp__hub__chat_send', 'mcp__hub__chat_archive'); sys += '\n\n' + require('./peers').prompt(s); }
      sys = sys + '\n\n' + require('./scheduler').promptNote();
      if (s.role === 'manager') { servers.hub.env.HUB_ROLE = 'manager'; allow.push('mcp__hub'); }
      const sec = require('./section').prompt(s);
      if (sec) { servers.hub.env.HUB_SECTION = '1'; allow.push('mcp__hub__chat_set'); sys += '\n\n' + sec; }
    }
    else if (this.bridge && s.kind !== 'subagent') { // task chats: only the picture tool
      const script = path.join(__dirname, '..', 'mcp', 'hub-mcp.js').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
      servers.hub = { type: 'stdio', command: this.hosting ? require('./hosted').EXE : process.execPath, args: [this.hosting ? require('./hosted').MCP : script], env: { ELECTRON_RUN_AS_NODE: '1', HUB_PORT: String(this.bridge.port), HUB_BRIDGE: path.join(store.DIR, 'bridge.json'), HUB_TOKEN: this.bridge.token, HUB_PARENT: sid, HUB_ROLE: 'task' } };
      allow.push('mcp__hub__generate_image', 'mcp__hub__chat_list', 'mcp__hub__chat_read', 'mcp__hub__chat_send');
      sys = (sys ? sys + '\n\n' : '') + require('./peers').prompt(s);
    }
    if (!LOCALRUN) { const F = farmNote(this.hosting); if (F) sys = (sys ? sys + '\n\n' : '') + F; }
    if (!LOCALRUN) { const L = require('./manager').lessonsPrompt(); if (L && s.role !== 'manager') sys = (sys ? sys + '\n\n' : '') + L; } // the user's standing corrections, for every chat
    const toolNote = tools.describe(Object.keys(servers).filter((n) => n !== 'hub'));
    if (toolNote) sys = toolNote + (sys ? '\n\n' + sys : '');
    if (Object.keys(servers).length) {
      const cfgFile = path.join(store.DIR, 'mcp', `${sid}.json`);
      fs.mkdirSync(path.dirname(cfgFile), { recursive: true });
      fs.writeFileSync(cfgFile, JSON.stringify({ mcpServers: servers }));
      args.push('--mcp-config', cfgFile);
      if (allow.length) args.push('--allowedTools', allow.join(','));
    }
    // The local model gets a short own prompt, six tools and no slash commands: Claude Code's full prompt is ~19k tokens,
    // which takes minutes to read on a local model; this one is ~8k.
    if (LOCALRUN) args.push('--tools', 'Bash,Read,Edit,Write,Glob,Grep', '--strict-mcp-config', '--disable-slash-commands');
    let temp, tempWas;
    try { temp = tempstore.forChat(sid); tempWas = tempstore.earlier(sid, temp); } catch {}
    if (temp) {
      s.disposable = true;
      args.push('--add-dir', temp); if (tempWas) args.push('--add-dir', tempWas);
      sys += tempstore.rule(temp, tempWas);
    }
    sys += '\nBefore large renders check free space on the output drive. Bound waits for files and child processes. Verify output before completion. On write failure report the path and release your own Unreal reservation once safe. Never interrupt another job.';
    // In a file, not on the command line: there every word of it is visible to "kill everything matching X" commands
    // (2026-12-22: a chat stopped all processes matching "remotion" and took six running chats with it).
    {
      const pf = path.join(store.DIR, 'mcp', `${sid}.prompt.txt`);
      try { fs.mkdirSync(path.dirname(pf), { recursive: true }); fs.writeFileSync(pf, sys); args.push(LOCALRUN ? '--system-prompt-file' : '--append-system-prompt-file', pf); }
      catch { args.push(LOCALRUN ? '--system-prompt' : '--append-system-prompt', sys); }
    }

    delete s.recovering; delete s.quotaWait;
    delete s.recoveryAlert;
    s.autoDone = false;
    s.started = true;
    s.turns = (s.turns || 0) + 1;
    s.currentPrompt = prompt; s.interrupted = false;
    this.running[account.id] = (this.running[account.id] || 0) + 1;
    this.setStatus(s, 'running');
    s.limitHit = false;
    s.lastResultError = false;

    // Delegated tasks can run for a long time; don't let the MCP call time out under them.
    const env = claude.envFor(account, Object.assign({ MCP_TOOL_TIMEOUT: '86400000', WORKBOARD_OWNER: 'hub-' + sid.slice(0, 8) }, LOCALRUN ? loc.env() : {}));
    if (temp) Object.assign(env, tempstore.env(temp, env));
    s.turnStartAt = Date.now();
    let p = null;
    if (this.hosting && !LOCALRUN) { // apart from this app, so it can restart without cutting the chat off (hosted.js)
      try {
        const [exe, a2] = this.hostCmd ? this.hostCmd(args) : [claude.CLAUDE, args];
        p = require('./hosted').start(exe, a2, { cwd, env, meta: { sid, accountId: account.id, prompt, opts, turnStartAt: s.turnStartAt, live: liveIn } });
      } catch (e) { p = null; }
    }
    if (!p) {
      p = claude.spawn(claude.CLAUDE, args, { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      if (liveIn) { p.live = p.child = true; p.push = (t) => { if (!p.live || p.stdin.destroyed || p.stdin.writableEnded) return false; p.stdin.write(t); return true; }; }
    }
    s.midAsks = [];
    const done = this.follow(s, account, p, prompt, opts); // registers it first: what follows kills copies that are not ours
    if (!opts.auto && s.cliSessionId && !LOCALRUN) this.stopOutsideCopies(s, [s.cliSessionId, s.desktopId]).catch(() => {});
    if (opts.handoff) stdinText += HANDOFF_NOTE;
    if (!liveIn) p.stdin.end(stdinText);
    else if (p.child) { p.stdin.on('error', () => {}); p.stdin.write(live.line(store.uid(), stdinText)); }
    else p.stdin.end(live.line(store.uid(), stdinText));
    this.pushWaiting(s);
    return done;
  }

  // Listens to a turn's process until it ends. Also used for turns still running after a restart (reattach).
  follow(s, account, p, prompt, opts) {
    const sid = s.id; const LOCALRUN = !!account.local;
    this.procs.set(sid, p);
    try { pt.track('hub:' + sid, p.pid, { kind: s.kind || 'chat', sid, title: s.title }); } catch {}
    // The turn's process is gone but a grandchild still holds its output pipe: end the turn anyway, so a stopped chat
    // never shows as running.
    p.on('exit', () => setTimeout(() => { if (this.procs.get(sid) === p) { try { p.stdout.destroy(); p.stderr.destroy(); } catch {} } }, 3000));
    let buf = '', errBuf = '', gotResult = false, resultText = '';
    if (p.saved) { gotResult = !!p.saved.gotResult; resultText = p.saved.resultText || ''; s.lastResultError = !!p.saved.lastResultError; }
    p.state = () => ({ gotResult, resultText, lastResultError: s.lastResultError });
    if (gotResult) p.rest = true;
    const calls = new Set(); // the chat's own tool calls that have no result yet
    // One move is not always enough: with two commands asked for at once, the second starts when the first is moved aside
    // (2026-12-26: a message waited 10 minutes behind it). Ask again for as long as your message is unread and a call runs.
    const recut = setInterval(() => { if (calls.size && (s.queue || []).some((x) => x.cut && x.sent)) this.cut(s); }, this.recutMs || 5000);
    recut.unref(); p.on('close', () => clearInterval(recut));
    const handle = (line) => {
      let m; try { m = JSON.parse(line); } catch { return; }
      if (p.spent && m.type === 'result') return; // background tasks reporting back to a turn that is over
      // Work that goes on beside the reply: subagents, and commands moved to the background for a message of yours. The
      // input stays open while there is any, so what you write is answered at once, and the work is not ended.
      const beside = () => (p.bg || []).some((t) => t.task_type !== 'local_bash' || (p.moved && p.moved.has(t.task_id)));
      const owed = () => (s.queue || []).some((x) => x.sent); // sent in, not read yet: a turn for it follows
      const shut = (now) => { if (p.child && p.live && (now || !owed())) { p.live = false; p.stdin.end(); } };
      const later = () => setTimeout(() => { if (this.procs.get(sid) === p && p.rest && !beside()) shut(true); }, this.restWait || 60000).unref();
      if (m.type === 'system') {
        if (m.subtype === 'init') p.rest = false;
        else if (m.subtype === 'task_updated' && m.patch && m.patch.is_backgrounded) (p.moved = p.moved || new Set()).add(m.task_id);
        else if (m.subtype === 'background_tasks_changed') {
          p.bg = m.tasks || [];
          if (p.rest && !beside()) later(); // normally a last reply follows and ends it
        }
      }
      const res = this.onMessage(s, account, m);
      if (!m.parent_tool_use_id && (m.type === 'assistant' || m.type === 'user')) {
        const c = m.message && Array.isArray(m.message.content) ? m.message.content : [];
        for (const b of c) { if (b.type === 'tool_use') calls.add(b.id); else if (b.type === 'tool_result') calls.delete(b.tool_use_id); }
        if (m.type === 'user' && !calls.size && c.some((b) => b.type === 'tool_result')) this.handOff(s, p);
      }
      // Out of quota: end this process now. With subagents or background work it can stay open for hours, and the move
      // to another account only happens once it has ended (2026-12-23: chats sat "running" on a used-up account).
      if (m.type === 'result' && m.is_error && !LOCALRUN && (s.limitHit || SPENT_RE.test(m.result || ''))) this.endSpent(s, p, res);
      if (m.type === 'result') { gotResult = true; resultText = res || ''; p.rest = true; if (m.is_error) shut(true); else if (!beside()) { shut(); if (p.live && owed()) later(); } }
      else if (m.type === 'assistant') p.rest = false;
      else if (m.type === 'user' && m.isReplay && m.uuid) this.delivered(s, m.uuid, !p.rest);
    };
    p.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) handle(l); }
    });
    p.stderr.on('data', (d) => { errBuf = (errBuf + d.toString('utf8')).replace(/^\[claude-code:\w+\].*(\r?\n|$)/gm, ''); });
    p.on('error', (e) => { errBuf += String(e); });
    const done = new Promise((resolve) => {
      p.on('close', async (code) => {
        if (buf.trim()) handle(buf.trim());
        this.procs.delete(sid);
        if (p.spent) { s.lastResultError = true; resultText = p.spent; gotResult = true; } // whatever came after, this turn ran out of quota
        if (!this.quitting) { p.live = false; for (const x of s.queue || []) delete x.sent; prompt = [prompt, ...(s.midAsks || [])].join('\n\n[Added while you were working:]\n'); s.midAsks = []; } // what was read in this turn belongs to it if it has to be repeated
        if (this.quitting) { resolve({ ok: false, interrupted: true }); return; } // app closing: stays "interrupted" for the next start
        if (p.dispose) p.dispose();
        s.currentPrompt = null;
        this.running[account.id] = Math.max(0, (this.running[account.id] || 1) - 1);
        if (account.removed && !this.running[account.id]) this.dropAccount(account);
        const stopped = s.stopRequested && !p.spent; s.stopRequested = false;
        const steer = s.steer && !p.spent; s.steer = false; // a message sent meanwhile stays queued and goes on the next account
        const { ok, errored } = life.outcome(code, gotResult, s.lastResultError, stopped);
        require('./openasks').end(s, { answered: gotResult && !s.lastResultError && !p.handoff, errored, stopped, steered: steer });
        const dropped = !s.limitHit && !stopped && !LOCALRUN && DROP_RE.test((s.lastResultError && resultText) || '');
        const limitish = !dropped && (s.limitHit || LIMIT_RE.test(errBuf) || (gotResult && s.lastResultError && LIMIT_RE.test(resultText)));
        if (stopped && steer) { if (!gotResult && !p.handoff) this.emitEv(sid, { k: 'notice', text: 'Interrupted to take your new message.' }); } // a stop says what it ended itself
        else if (errored && !limitish && life.killedOutside(code, gotResult, errBuf)) {
          if (await this.afterKill(s, account, prompt, opts, resolve)) return;
        }
        else if (errored && dropped && this.canRetryDrop(s)) {
          if (await this.afterDrop(s, account, prompt, opts, resolve)) return;
        }
        else if (errored && !LOCALRUN && SIGNED_OUT_RE.test(s.lastResultError && resultText || errBuf)) {
          const why = String(s.lastResultError && resultText || errBuf).trim();
          if ((opts.authTries || 0) < 2 && this.canRetryDrop(s) && await this.stillSignedIn(account, why)) {
            if (await this.afterDrop(s, account, prompt, Object.assign({}, opts, { authTries: (opts.authTries || 0) + 1 }), resolve, `${account.label} did not answer with its sign-in for a moment. Trying again.`)) return;
          }
          if (await this.afterSignOut(s, account, why, prompt, opts, resolve)) return;
          this.emitEv(sid, { k: 'error', text: why.slice(0, 1500) });
        }
        else if (errored && !LOCALRUN && REFUSED_RE.test(s.lastResultError && resultText || errBuf)) {
          if (await this.afterRefusal(s, account, plain(resultText || errBuf), prompt, opts, resolve)) return;
        }
        else if (errored) {
          const text = plain((s.lastResultError && resultText || errBuf || 'CLI exited with code ' + code + (gotResult ? '' : ' without a result')).trim()).slice(0, 1500);
          if (limitish && !LOCALRUN) {
            try {
              const replacement = await this.onLimit(s, account, text, prompt + (p.spent ? BG_NOTE : ''), opts);
              if (replacement) { resolve(replacement); return; }
            } catch (e) { this.emitEv(sid, { k: 'error', text: 'Failover failed: ' + e.message }); }
          }
          else this.emitEv(sid, { k: 'error', text });
        }
        if (this.procs.has(sid)) { resolve({ ok, superseded: true }); return; }
        s.lastResultError = false;
        if (!errored && !stopped) { delete s.fallback; delete s.filtered; }
        // Subagents still marked running when their parent's turn ended are finished one way or another.
        for (const cid of Object.values(this.subOf)) { const c = store.session(cid); if (c && c.kind === 'subagent' && c.status === 'running' && this.ownerOf(cid) === sid) { this.setStatus(c, 'idle'); if (!stopped || steer) this.drainSub(cid); } }
        if (!errored && !stopped && !s.autoTitled && !LOCALRUN) this.autoTitle(s, prompt, resultText).catch(() => {});
        if (LOCALRUN) {
          if (errored && /No conversation found with session ID/i.test(resultText + '\n' + errBuf)) s.localCli = null;
          if (!errored && !stopped && resultText) s.localNote = { model: s.model, text: resultText.trim().slice(-1500) };
        }
        else { this.scheduleUsage(account); if (!opts.auto) this.syncHomeCopy(s, account).catch(() => {}); }
        this.noteTurnEnd(s, stopped, errored);
        const next = (!stopped || steer) ? this.takeNext(s) : null;
        if (!this.procs.has(sid)) this.setStatus(s, errored ? 'error' : 'idle');
        if (next) this.send(sid, next.prompt, Object.assign({}, next.opts, { silentUser: false, handoff: !!p.handoff }));
        else {
          this.emit('turn-done', sid, { ok, text: resultText });
          if (!stopped && !errored) this.redelegate(s);
        }
        resolve({ ok });
      });
    });
    return done;
  }

  // The account of this running turn has no quota left: end the process, so the chat moves on.
  endSpent(s, p, text) {
    if (p.spent) return;
    p.spent = String(text || 'You’ve hit your limit'); p.live = false; s.limitHit = true;
    setTimeout(() => {
      if (this.procs.get(s.id) !== p) return;
      this.endCli(p);
    }, this.spentWait);
  }

  // Ends only Claude Code itself; commands it left running in the background (a render) are not touched.
  async endCli(p) {
    try {
      if (p.child) { p.kill(); return; }
      const all = await this.listClaudeProcs(true);
      const mine = (all || []).filter((x) => x.ParentProcessId === p.pid);
      if (mine.length) { for (const x of mine) process.kill(x.ProcessId); return; }
    } catch {}
    p.kill();
  }

  // Stop (or pause) a chat now: its whole process tree (claude, every MCP server, whatever it left running in the
  // background, Unreal it started) and its running delegated tasks; its Unreal slot entries are released (a pause
  // saves and closes its Unreal and keeps its place). Nothing restarts it by itself afterwards (auto-continue, the
  // Unreal autopilot, the Manager): only the user, by writing to it or pressing Resume.
  async stop(sid, opts = {}) {
    const s = store.session(sid); if (!s) return { error: 'no such chat' };
    const p = this.procs.get(sid);
    const pause = !!opts.pause;
    delete s.recovering;
    s.queue = (s.queue || []).filter(live.counts); // what you or the Manager wrote stays, and goes in when the chat goes on
    s.userStopped = true; s.bgPending = false; s.paused = pause;
    if (pause) s.pausedAt = Date.now(); else delete s.pausedAt;
    if (p) s.stopRequested = true;
    s.stopping = Date.now(); store.save(); this.emit('state');
    const kids = store.state.sessions.filter((c) => c.parentId === sid && c.kind !== 'subagent' && !c.toolUseId && (this.procs.has(c.id) || pt.has('hub:' + c.id)));
    await Promise.all(kids.map((c) => this.stop(c.id, { pause, by: `its parent chat being ${pause ? 'paused' : 'stopped'}` }).catch(() => null)));
    if (p && !pt.keys.has('hub:' + sid)) pt.track('hub:' + sid, p.pid, { sid });
    let r;
    try { r = await require('./tasks').stopHub(sid, pause ? 'pause' : 'stop'); }
    catch (e) {
      r = { killed: [], kept: [], text: `process list unavailable (${e.message}); ended its main process tree` };
      if (p) { try { require('child_process').spawn('taskkill', ['/pid', String(p.pid), '/t', '/f'], { windowsHide: true }); } catch { try { p.kill(); } catch {} } }
    }
    s.stopping = 0;
    if (!this.procs.has(sid) && s.status === 'running') this.setStatus(s, 'idle');
    const note = `${pause ? 'Paused' : 'Stopped'} by ${opts.by || 'you'}: ${r.text}` +
      (kids.length ? `; ${kids.length} delegated task${kids.length > 1 ? 's' : ''} ${pause ? 'paused' : 'stopped'} with it` : '') +
      (r.slotNote ? '; ' + r.slotNote : '') +
      (pause ? '. Press Resume or write to it to continue.' : '. It does not restart by itself.');
    if (!opts.quiet) this.emitEv(sid, { k: 'notice', text: note });
    if (r.slotP) r.slotP.then(() => this.emit('state'));
    store.save(); this.emit('state');
    return { ok: true, text: note };
  }
  // Continue a paused chat (its Unreal place is resumed too).
  async resume(sid) {
    const s = store.session(sid); if (!s) return { error: 'no such chat' };
    if (this.procs.has(sid)) return { ok: true, note: 'it is running' };
    const T = require('./tasks');
    const e = T.slotEntries(T.hubOwners(s), T.hubSids(s));
    const po = [...new Set(e.paused.map((x) => x.owner))];
    if (po.length) await T.admin(['resume', po.join(',')]).catch(() => {});
    s.paused = false; delete s.pausedAt; s.userStopped = false; store.save();
    this.emitEv(sid, { k: 'notice', text: 'Resumed by you.' });
    const prompt = 'Claude Hub: the user paused this chat earlier and has now pressed Resume. Continue the task from where it stopped. Check what was already done (files, processes, output) before redoing anything.' +
      (po.length ? ` Your place in the Unreal queue was kept under the owner name ${po.join(', ')}: call ue-guard.ps1 again with that -Owner and -Wait when you need Unreal.` : '');
    this.send(sid, prompt, { silentUser: true, by: 'you (Resume)' }).catch(() => {});
    return { ok: true };
  }
  // End the running turn so the first queued message goes in next (its process tree is killed; the close handler sends it).
  steerNow(sid) {
    const s = store.session(sid); const p = this.procs.get(sid); if (!s || !p) return false;
    s.stopRequested = true; s.steer = true;
    try { require('child_process').spawn('taskkill', ['/pid', String(p.pid), '/t', '/f'], { windowsHide: true }); } catch { try { p.kill(); } catch {} }
    return true;
  }
  // Enter means now, and nothing that runs is ever interrupted (2026-12-24). Claude Code is asked to move the running
  // command or subagent to the background (its Ctrl+B): the work goes on, and the message is read at once beside it.
  cut(s) {
    const p = this.procs.get(s.id); if (!p || !p.live || p.rest) return false;
    return p.push(JSON.stringify({ type: 'control_request', request_id: 'b-' + store.uid(), request: { subtype: 'background_tasks' } }) + '\n');
  }

  // A working turn whose input is closed would leave your messages unread for as long as it goes on (2026-12-25: a chat
  // retried one command for 20 minutes). Between two steps, when nothing of it is running, it is carried on in a new
  // process that gets them. A background command left over holds this back for 5 minutes, subagents for as long as they work.
  handOff(s, p) {
    if (p.handoff || p.spent || p.rest || this.procs.get(s.id) !== p || !(p.child || (p.meta && p.meta.live)) || this.isLive(s.id)) return false;
    const waiting = (s.queue || []).filter((x) => live.midTurn(x)); if (!waiting.length) return false;
    const bg = p.bg || [];
    if (bg.some((t) => t.task_type !== 'local_bash')) return false;
    if (bg.length && Date.now() - Math.min(...waiting.map((x) => x.at || 0)) < 5 * 60e3) return false;
    p.handoff = true;
    this.emitEv(s.id, { k: 'notice', text: 'This reply could not take your message, so the chat carries on in a new one that reads it.' });
    return this.steerNow(s.id);
  }

  // ---- messages for a chat that is working (live.js) ----
  isLive(sid) { const p = this.procs.get(sid); return !!(p && p.live && !(p.open && !p.open())); }
  // False only for a turn that is still working and can take no more messages: they go in when it ends.
  takesInput(sid) { const p = this.procs.get(sid); return !p || !!p.rest || this.isLive(sid); }
  pushWaiting(s) {
    const p = this.procs.get(s.id); if (!p || !p.live) return;
    for (const x of s.queue || []) if (!x.sent && live.midTurn(x)) {
      if (!/^[0-9a-f-]{36}$/i.test(x.id || '')) x.id = store.uid();
      if (!p.push(live.line(x.id, live.wrap(x)))) { p.live = false; return; }
      x.sent = Date.now();
    }
  }
  // Claude has read it: it leaves the queue and shows in the chat where it went in.
  delivered(s, id, mid) {
    let x = (s.queue || []).find((q) => q.id === id), late = false;
    if (!x) { x = this.taken && this.taken.get(id); late = !!x; if (!x) return; this.taken.delete(id); }
    s.queue = (s.queue || []).filter((q) => q !== x);
    this.emitEv(s.id, Object.assign(an.eventOf(x), { text: x.prompt, at: x.at || undefined, qid: x.id }, mid ? { mid: true } : {}));
    if (late) this.emitEv(s.id, { k: 'notice', text: 'That message had already gone in when you took it back.' });
    s.midAsks = (s.midAsks || []).concat(x.prompt);
    if (s.currentPrompt) s.currentPrompt += '\n\n[Added while you were working:]\n' + x.prompt;
    if (!an.fromOf(x)) s.openAsks = (s.openAsks || []).concat([{ text: String(x.prompt).slice(0, 2000), at: x.at || Date.now() }]).slice(-8);
    store.save(true); this.emit('state');
  }
  // Everything of yours and the Manager's that still waits when a new turn starts goes in with it.
  takeWaiting(s, prompt) {
    if (/^\s*\//.test(prompt) || !(s.queue || []).length) return [];
    this.dropStale(s);
    const w = s.queue.filter((x) => live.counts(x) && !(x.opts && x.opts.after) && !/^\s*\//.test(x.prompt)); s.queue = s.queue.filter((x) => !w.includes(x));
    for (const x of w) this.emitEv(s.id, Object.assign(an.eventOf(x), { text: x.prompt, at: x.at || undefined, mid: true, qid: x.id }));
    return w;
  }
  // ---- messages waiting for the running reply to end ----
  // The user's own wait in the order they were sent, ahead of anything automatic. Automatic ones (the Manager, the
  // Unreal autopilot, the local brain, the hub) are kept apart: the same text waits once, a newer "the slot is yours"
  // replaces the older, and when their turn comes they all go in together as one message.
  enqueue(s, prompt, opts, front) {
    s.queue = s.queue || [];
    const item = { id: store.uid(), at: Date.now(), prompt, opts: Object.assign({}, opts, { silentUser: false, now: false, qid: undefined }) }; // opts.after (Ctrl+Enter) stays with it
    const from = opts.from || ((opts.silentUser || opts.auto || opts.parts) ? ((an.classify(prompt) || {}).by || (opts.silentUser ? String(opts.by || 'Claude Hub') : '')) : '');
    if (from) { item.from = from; item.opts.from = from; item.opts.at = item.at; s.queue.push(item); this.tidyQueue(s); }
    else if (front) s.queue.unshift(item);
    else { const i = s.queue.findIndex((x) => an.fromOf(x)); if (i < 0) s.queue.push(item); else s.queue.splice(i, 0, item); }
    return item;
  }
  tidyQueue(s) {
    const q = s.queue || []; if (!q.length) return;
    const keyOf = (x, f) => (x.opts && x.opts.key) || (f === 'Autopilot' ? 'autopilot' : null);
    const last = new Map(); q.forEach((x, i) => { const f = an.fromOf(x); const k = f && keyOf(x, f); if (k) last.set(k, i); });
    const seen = new Set();
    s.queue = q.filter((x, i) => { const f = an.fromOf(x); if (!f) return true; const k = keyOf(x, f); if (k && last.get(k) !== i) return false; if (seen.has(x.prompt)) return false; seen.add(x.prompt); return true; });
  }
  // An automatic message that waited too long, or that hands over an Unreal slot the chat no longer has, is not
  // delivered: on 2026-12-17 a chat got three orders of the Manager 3 to 6 hours late and redid finished work.
  dropStale(s) {
    const now = Date.now(); const old = [];
    s.queue = (s.queue || []).filter((x) => {
      if (!an.fromOf(x)) return true;
      const gone = now - (x.at || now) > 90 * 60e3 || (x.opts && x.opts.grant && this.slotOf && (this.slotOf(s) || {}).state !== 'holding');
      if (gone) old.push(x); return !gone;
    });
    if (old.length) this.emitEv(s.id, { k: 'notice', text: `${old.length} automatic message${old.length > 1 ? 's were' : ' was'} dropped because ${old.length > 1 ? 'they were' : 'it was'} out of date (${[...new Set(old.map((x) => an.fromOf(x)))].join(', ')}).` });
    return old.length;
  }
  // opts.qid: which waiting message it was, so that no window shows it both as waiting and as read.
  takeNext(s) {
    this.dropStale(s); this.tidyQueue(s);
    const q = s.queue || []; if (!q.length) return null;
    const ui = q.findIndex((x) => !an.fromOf(x));
    if (ui >= 0) { const x = q.splice(ui, 1)[0]; x.opts = Object.assign({}, x.opts, { qid: x.id }); return x; }
    s.queue = [];
    if (q.length === 1 && !(q[0].opts && q[0].opts.parts)) { const x = q[0]; x.opts = Object.assign({}, x.opts, { from: an.fromOf(x), at: x.at || undefined, qid: x.id }); return x; }
    const m = an.merge(q);
    return { id: q[0].id, at: q[0].at, prompt: m.prompt, opts: Object.assign({}, q[0].opts, { auto: true, from: 'Claude Hub', key: undefined, by: 'automatic messages that waited', parts: m.parts, qid: q.map((x) => x.id) }) };
  }
  // Queued follow-ups: send one now (beside the running work, which goes on), pull one back to edit, or drop it.
  queueOp(sid, op, qid) {
    const s = store.session(sid); if (!s) return null;
    if (op === 'clearauto') { s.queue = (s.queue || []).filter((x) => !an.fromOf(x)); store.save(); this.emit('state'); return true; }
    const q = s.queue || []; const i = q.findIndex((x, k) => (x.id || 'q' + k) === qid); if (i < 0) return null;
    const [item] = q.splice(i, 1);
    const running = this.procs.get(sid);
    if (op === 'now' && running && this.isLive(sid) && !/^\s*\//.test(item.prompt)) { // the same as Enter
      if (item.opts) delete item.opts.after; item.cut = true; q.unshift(item);
      if (!item.sent) this.pushWaiting(s);
      this.cut(s); require('./bridge').release(sid);
      store.save(); this.emit('state'); return 'sent';
    }
    if (item.sent && op !== 'now') { const p = this.procs.get(sid); if (p && p.live) p.push(live.cancel(item.id)); (this.taken = this.taken || new Map()).set(item.id, item); } // take it back from Claude too
    if (op === 'now') {
      q.unshift(item);
      if (!running) { q.shift(); this.send(sid, item.prompt, Object.assign({}, item.opts, { now: true })); }
      else if (running.rest) this.steerNow(sid);
      else if (item.opts) { delete item.opts.after; store.save(); this.emit('state'); return 'later'; } // it cannot take input: first in line when this reply finishes
    }
    store.save(); this.emit('state');
    return op === 'edit' ? item.prompt : true;
  }

  // Stream-scan a transcript (safe for multi-GB files) and copy lines before the target user message to a new file.
  async cutTranscriptStream(srcFile, dstFiles, newSid, wantText, n) {
    const readline = require('readline');
    const users = [];
    await new Promise((resolve, reject) => {
      let lineIdx = 0;
      const rl = readline.createInterface({ input: fs.createReadStream(srcFile, { encoding: 'utf8' }), crlfDelay: Infinity });
      rl.on('line', (l) => {
        const i = lineIdx++;
        if (l.includes('"type":"user"')) {
          let j = null; try { j = JSON.parse(l); } catch {}
          const x = j && realUserText(j);
          if (x != null) users.push({ i, x: x.trim() });
        }
      });
      rl.on('close', resolve);
      rl.on('error', reject);
    });
    const want = String(wantText || '').trim(), rank = (k) => users.length - k;
    let best = -1, bestD = 1e9;
    users.forEach((u, k) => {
      if (u.x === want || (want && u.x.startsWith(want.slice(0, 200)))) {
        const d = Math.abs(rank(k) - n);
        if (d < bestD) { best = k; bestD = d; }
      }
    });
    if (best < 0 && users.length >= n) best = users.length - n;
    const cut = best >= 0 ? users[best].i : -1;
    if (cut <= 0 || best === 0) return { cut, best, copied: false };
    const unique = [...new Set(dstFiles.filter(Boolean))];
    const outs = unique.map((f) => { fs.mkdirSync(path.dirname(f), { recursive: true }); return fs.createWriteStream(f, { encoding: 'utf8' }); });
    try {
      await new Promise((resolve, reject) => {
        let lineIdx = 0, done = false;
        const rl = readline.createInterface({ input: fs.createReadStream(srcFile, { encoding: 'utf8' }), crlfDelay: Infinity });
        for (const ws of outs) ws.on('error', reject);
        rl.on('line', (l) => {
          if (done) return;
          const i = lineIdx++;
          if (i >= cut) { done = true; rl.close(); return; }
          let outLine = l;
          if (l.includes('"sessionId"')) {
            try { const j = JSON.parse(l); if (j.sessionId) { j.sessionId = newSid; outLine = JSON.stringify(j); } } catch {}
          }
          const chunk = outLine + '\n';
          for (const ws of outs) {
            if (!ws.write(chunk)) { rl.pause(); ws.once('drain', () => rl.resume()); }
          }
        });
        rl.on('close', resolve);
        rl.on('error', reject);
      });
    } finally {
      await Promise.all(outs.map((ws) => new Promise((r) => ws.end(r))));
    }
    return { cut, best, copied: true };
  }

  // Rewind: take back the last message and everything after it, both in the hub and in Claude's own context.
  // opts.n: which of your messages, counted from the newest (1 = the last one). opts.undo: put back the last rewind.
  // The original Claude transcript is never edited: the chat continues on a copy cut before that message, so Undo
  // only has to point back at the original.
  async rewind(sid, opts = {}) {
    const s = store.session(sid); if (!s) return { error: 'no such chat' };
    this.rewinds = this.rewinds || new Map();
    const evFile = path.join(store.DIR, 'sessions', sid + '.jsonl');
    if (opts.undo) {
      const u = this.rewinds.get(sid); if (!u) return { error: 'Nothing to undo.' };
      if (this.procs.has(sid)) return { error: 'The chat is running again; stop it first.' };
      this.rewinds.delete(sid);
      fs.writeFileSync(evFile, u.events);
      Object.assign(s, u.fields); if (u.mirror) s.mirror = u.mirror;
      this.setStatus(s, 'idle'); this.touch(s); store.save();
      return { ok: true };
    }
    if (this.procs.has(sid)) {
      this.stop(sid, { quiet: true });
      for (let i = 0; i < 100 && this.procs.has(sid); i++) await new Promise((r) => setTimeout(r, 100));
      if (this.procs.has(sid)) return { error: 'The chat did not stop; try again.' };
    }
    const n = Math.max(1, opts.n | 0 || 1);
    const evs = store.readEvents(sid, 1e9);
    let ui = -1; for (let i = evs.length - 1, k = 0; i >= 0; i--) if (ownMsg(evs[i]) && ++k === n) { ui = i; break; }
    if (ui < 0) return { error: 'Nothing to rewind.' };
    if (evs[ui].mid) return { error: 'That message went in while Claude was already working, so it has no point of its own to go back to. Rewind the message above it.' };
    const text = String(evs[ui].text || '');
    const before = evs.filter((e, i) => i < ui && isAsk(e)).length;
    let raw = ''; try { raw = fs.readFileSync(evFile, 'utf8'); } catch {}
    const snap = { events: raw, fields: { cliSessionId: s.cliSessionId, localCli: s.localCli || null, started: s.started, turns: s.turns, forkNext: s.forkNext }, mirror: s.mirror ? JSON.parse(JSON.stringify(s.mirror)) : null };
    // The chat's Claude transcript, wherever it lives (this account, another account, Claude desktop's own folder).
    const t = s.cliSessionId && this.findAnyTranscript(s);
    let warn = null;
    if (!before) { s.started = false; s.cliSessionId = null; } // nothing left: the next message starts a fresh chat
    else if (t) {
      const newSid = store.uid();
      const acct = store.account(s.accountId);
      const dsts = [path.join(path.dirname(t.file), newSid + '.jsonl')];
      if (acct && acct.configDir) dsts.push(path.join(acct.configDir, 'projects', t.sub, newSid + '.jsonl'));
      const res = await this.cutTranscriptStream(t.file, dsts, newSid, text, n - evs.slice(ui).filter((e) => e.mid && ownMsg(e)).length);
      if (!res.copied) { s.started = false; s.cliSessionId = null; if (before) warn = 'Claude starts this chat fresh (the earlier messages are only shown, not remembered).'; }
      else { s.cliSessionId = newSid; s.started = true; s.forkNext = false; }
    } else warn = 'Could not find Claude\'s own copy of this chat, so Claude may still remember the removed part.';
    s.localCli = null;
    fs.writeFileSync(evFile, evs.slice(0, ui).map((e) => JSON.stringify(e)).join('\n') + (ui ? '\n' : ''));
    if (s.mirror) delete s.mirror; // a live view becomes this hub's own chat from the rewound point; the original is untouched
    s.turns = before;
    this.rewinds.set(sid, snap);
    this.setStatus(s, 'idle'); this.touch(s); store.save();
    return { text, warn };
  }
  // Fork from a message: a new chat holding everything before that message (shown, and remembered by Claude);
  // the message's text comes back to be edited and sent there. This chat stays exactly as it is.
  async forkAt(sid, o = {}) {
    const s = store.session(sid);
    if (!s || !s.started) throw new Error('Nothing to fork yet');
    const n = Math.max(1, o.n | 0 || 1);
    const evs = store.readEvents(sid, 1e9);
    let ui = -1; for (let i = evs.length - 1, k = 0; i >= 0; i--) if (ownMsg(evs[i]) && ++k === n) { ui = i; break; }
    if (ui < 0) throw new Error('That message is no longer in this chat.');
    if (evs[ui].mid) throw new Error('That message went in while Claude was already working. Fork at the message above it.');
    const text = String(evs[ui].text || '');
    const before = evs.filter((e, i) => i < ui && isAsk(e)).length;
    const mk = () => this.createSession({ projectId: s.projectId, title: `Fork: ${s.title}`.slice(0, 70), accountMode: s.accountId, modelMode: s.modelMode, permission: s.permission, effort: s.effort, ultracode: s.ultracode, parentId: s.id, cwd: s.cwd, appendPrompt: s.appendPrompt });
    if (!before) { const c = mk(); this.touch(c); return { id: c.id, text }; } // the first message: a fresh chat, same settings
    const t = s.cliSessionId && this.findAnyTranscript(s);
    if (!t) throw new Error('Could not find Claude\'s own copy of this chat.');
    const c = mk();
    let warn = null;
    const newSid = store.uid();
    const acct = store.account(s.accountId);
    const dir = acct && acct.configDir ? path.join(acct.configDir, 'projects', t.sub) : path.dirname(t.file);
    const res = await this.cutTranscriptStream(t.file, [path.join(dir, newSid + '.jsonl')], newSid, text, n - evs.slice(ui).filter((e) => e.mid && ownMsg(e)).length);
    if (!res.copied) warn = 'Claude starts the fork fresh (the earlier messages are only shown, not remembered).';
    else { c.cliSessionId = newSid; c.started = true; c.accountId = s.accountId; c.lastTier = s.lastTier; }
    c.turns = before;
    try { fs.writeFileSync(path.join(store.DIR, 'sessions', c.id + '.jsonl'), evs.slice(0, ui).map((e) => JSON.stringify(e)).join('\n') + '\n'); } catch {}
    this.emitEv(c.id, { k: 'notice', text: `Forked from "${s.title}" at an earlier message. The original chat is unchanged.` });
    this.touch(c);
    return { id: c.id, text, warn };
  }
  findAnyTranscript(s) {
    if (s.mirror && s.mirror.file && fs.existsSync(s.mirror.file)) return { file: s.mirror.file, sub: path.basename(path.dirname(s.mirror.file)) };
    const own = store.account(s.accountId);
    const roots = [...new Set([own && own.configDir, ...store.state.accounts.map((a) => a.configDir), path.join(require('os').homedir(), '.claude')].filter(Boolean))];
    for (const r of roots) { const t = this.findTranscript({ configDir: r }, s.cliSessionId); if (t) return t; }
    return null;
  }

  stopAll() { for (const sid of [...this.procs.keys()]) this.stop(sid); }
  // App is closing (or updating): remember what was running so the next start continues it, then stop the CLIs.
  shutdown() {
    for (const sid of this.procs.keys()) { const s = store.session(sid); if (s) s.interrupted = true; }
    store.save(true);
    this.quitting = true;
    // Stop only the CLI. Reconcile surviving descendants before resuming.
    pt.save();
    for (const p of this.procs.values()) { try { p.kill(); } catch {} }
  }
  // On start: chats that kept running while the app was closed (or finished meanwhile) are picked up where they are.
  reattach() {
    const out = [];
    for (const p of require('./hosted').survivors()) {
      const m = p.meta, s = store.session(m.sid), account = store.account(m.accountId);
      if (!s || !account || this.procs.has(m.sid) || s.userStopped || s.paused) { if (!s || s.userStopped || s.paused) p.kill(); p.dispose(); continue; }
      for (const c of store.state.sessions) if (c.parentId === s.id && c.toolUseId) this.subOf[c.toolUseId] = c.id;
      s.interrupted = false; delete s.recovering; s.currentPrompt = m.prompt; s.turnStartAt = m.turnStartAt;
      this.running[account.id] = (this.running[account.id] || 0) + 1;
      this.setStatus(s, 'running');
      if ((s.midAsks || []).length) s.currentPrompt = [m.prompt, ...s.midAsks].join('\n\n[Added while you were working:]\n');
      this.follow(s, account, p, m.prompt, m.opts || {}).catch(() => {});
      // Already out of quota when the Hub took it over: move it now.
      const last = s.limitHit && account.cooldownUntil > Date.now() && store.readEvents(s.id, 1)[0];
      if (last && last.k === 'result' && SPENT_RE.test(store.readEvents(s.id, 15).map((e) => e.text || '').join('\n'))) this.endSpent(s, p, last.text || 'You’ve hit your limit');
      this.pushWaiting(s);
      out.push(s.id);
    }
    return out;
  }

  // On start: continue every session whose turn was cut off by a restart, update or crash.
  // Staggered so multiple sessions don't collide on startup, with automatic retries instead of swallowing errors.
  resumeInterrupted() {
    for (const s of store.state.sessions) if (s.kind === 'subagent' && s.accountMode === s.accountId) s.accountMode = (store.session(s.parentId) || {}).accountMode || 'auto'; // they were tied to one account while nobody could write to them
    const out = [];
    const RETRIES = [10000, 25000, 60000];
    const tryResume = async (sid, cont, attempt = 0) => {
      const s = store.session(sid);
      if (!s || !s.recovering || this.quitting || s.userStopped || s.paused || s.archived || this.procs.has(sid)) return;
      const copies = await this.listClaudeProcs(true);
      if (!s.recovering || s.userStopped || s.paused || s.archived || this.procs.has(sid) || this.quitting) return;
      const live = copies && life.resumeBlockers(life.workers(pt, sid)); // its own open Unreal editor does not hold it back
      if (live) for (const x of copies) {
        if ([s.cliSessionId, s.desktopId].some(id => id && x.CommandLine?.includes(id))) {
          live.push({ name: 'Claude', pid: x.ProcessId });
        }
      }
      const reservation = this.slotOf?.(s);
      // 2026-12-21: apps the turn started that keep running on their own (CueTwin, a Python server, a console host) held
      // the replay back for good, so a chat never continued after a restart. Wait at most 2 minutes, for anything (a headless
      // Unreal job too); the replay prompt makes Claude check live jobs first and never duplicate them.
      const waitedLong = s.recoveryNotice && Date.now() - s.recoveryNotice > 120e3;
      if (live && live.length && waitedLong) this.emitEv(sid, { k: 'notice', text: 'Still running from before the restart: ' + live.map((x) => x.name + ' ' + x.pid).join(', ') + '. Continuing anyway; Claude checks them first and does not start them twice.' });
      else if (!live && waitedLong) { /* the process list is unavailable: continue rather than wait forever */ }
      else if (!live || live.length) {
        if (!s.recoveryNotice) {
          s.recoveryNotice = Date.now();
          this.emitEv(sid, { k: 'notice', text: live ? 'Waiting for surviving processes before replay: ' + live.map(x => x.name + ' ' + x.pid).join(', ') : 'Waiting for a fresh process snapshot before replay.' });
        }
        if (!s.recoveryAlert && Date.now() - s.recoveryNotice > 15 * 60000) {
          s.recoveryAlert = true;
          this.emit('hub-notify', { title: 'Recovery waiting: ' + s.title, body: 'Could not confirm that prior work has ended. Automatic replay is on hold.', kind: 'ask', sid });
        }
        setTimeout(() => tryResume(sid, cont, attempt), 30000);
        return;
      }
      delete s.recoveryNotice;
      const held = reservation?.state === 'holding' ? `\n\nYou still hold the Unreal slot (owner ${reservation.owner}, ${reservation.project || 'project unknown'}). If your editor is open, reuse it; do not start another. Run ue-guard.ps1 stop as soon as your Unreal work is done, others are waiting.` : '';
      this.send(sid, cont + held, { silentUser: true, auto: true, recovery: true, by: 'Claude Hub restart' })
        .then(res => { if (res?.error) throw new Error(res.error); })
        .catch(err => {
          if (!s.recovering || s.userStopped || s.paused || this.quitting) return;
          if (attempt < RETRIES.length) setTimeout(() => tryResume(sid, cont, attempt + 1), RETRIES[attempt]);
          else {
            delete s.recovering;
            this.setStatus(s, 'error');
            this.emitEv(sid, { k: 'error', text: 'Auto-resume failed after restart: ' + err.message });
          }
        });
    };
    let idx = 0;
    for (const s of store.state.sessions) {
      if (s.mirror) { s.status = 'idle'; continue; } // live views of other chats are not ours to resume
      if (!(s.interrupted || s.recovering || s.status === 'running')) continue;
      if (this.procs.has(s.id) || (s.kind === 'subagent' && this.procs.has(this.ownerOf(s.id)))) continue; // still running: picked up by reattach
      if (s.userStopped || s.paused || s.archived) { delete s.recovering; s.interrupted = false; s.status = 'idle'; continue; }
      const resumable = ((s.kind || 'chat') === 'chat' || s.kind === 'delegate') && s.started && s.cliSessionId;
      s.interrupted = false;
      s.status = 'idle';
      if (!resumable) { // subagents / swarm pieces belong to a parent turn, which redoes or re-delegates them
        this.emitEv(s.id, { k: 'notice', text: 'Interrupted when Claude Hub restarted. The parent session continues the work.' });
        if (s.kind === 'subagent' && (s.queue || []).length) this.drainSub(s.id);
        continue;
      }
      s.recovering = true;
      delete s.recoveryNotice;
      let req = s.currentPrompt;
      if (!req) { const ev = store.readEvents(s.id).filter(startsTurn).pop(); req = ev ? ev.text : ''; }
      out.push(s.id);
      this.emitEv(s.id, { k: 'notice', text: 'Claude Hub restarted while this was running. Continuing automatically where it left off.' });
      const cont = 'Claude Hub (the app running this session) restarted while you were working, so your previous turn was cut off mid-way. ' +
        'Everything you did before that is in this conversation and on disk. Check where you got to, then continue and finish the task without redoing finished work. ' +
        'Check live jobs, slot ownership, logs and output first. Detached or delegated jobs may still be running. Never duplicate them. Resume only missing work.' +
        (req ? '\n\nThe request you were working on:\n\n' + req : '');
      const delay = 2500 + idx * 1200;
      idx++;
      setTimeout(() => tryResume(s.id, cont, 0), delay);
    }
    store.save();
    this.emit('state');
    return out;
  }
  // Empty chats that never got a message are noise (and easy to mistake for a new chat).
  pruneEmpty() {
    const before = store.state.sessions.length;
    store.state.sessions = store.state.sessions.filter((s) => s.started || (s.kind || 'chat') !== 'chat' || (s.queue || []).length || store.readEvents(s.id, 5).length);
    if (store.state.sessions.length !== before) store.save();
  }

  // ---------- stream parsing ----------
  onMessage(s, account, m) {
    const sid = s.id;
    const parent = m.parent_tool_use_id || null;
    switch (m.type) {
      case 'system':
        if (m.subtype === 'init') {
          if (m.session_id) { if (account.local) s.localCli = m.session_id; else s.cliSessionId = m.session_id; }
          s.tools = (m.tools || []).length;
          this.emit('state');
        } else if (/^task_(started|progress|updated|notification)$/.test(m.subtype)) {
          const out = require('./flows').onSystem(this.flows || (this.flows = {}), m);
          if (out) this.routeEv(sid, out.ev, out.persist);
          const child = m.subtype === 'task_notification' && this.subOf[m.tool_use_id];
          if (child) this.closeSub(sid, child, m.tool_use_id, m.summary || '', m.status !== 'completed', null); // a background subagent finished
        } else if (m.subtype === 'post_turn_summary') {
          s.summary = m.status_detail || ''; s.needsAction = !!m.needs_action; this.emit('state');
        }
        return;
      case 'rate_limit_event': {
        const info = m.rate_limit_info || {};
        const st = info.status;
        if (st && !/^allowed/.test(st)) {
          s.limitHit = true;
          // Do not cool down the entire account for a model-scoped limit (e.g. fable 100% while 5h/weekly still have room).
          const isScoped = info.rateLimitType === 'seven_day_opus' || info.rateLimitType === 'seven_day_sonnet' || info.rateLimitType === 'seven_day_fable' || /fable|opus|sonnet/i.test(String(info.rateLimitType || ''));
          const at = info.resetsAt;
          if (at && !isScoped) account.cooldownUntil = at * 1000;
        }
        return;
      }
      case 'stream_event': {
        const e = m.event || {};
        if (e.type === 'content_block_delta' && e.delta) {
          if (e.delta.type === 'text_delta') this.routeEv(sid, { k: 'delta', kind: 'text', text: e.delta.text, parent }, false);
          else if (e.delta.type === 'thinking_delta') this.routeEv(sid, { k: 'delta', kind: 'thinking', text: e.delta.thinking, parent }, false);
        }
        return;
      }
      case 'assistant': {
        const c = (m.message && m.message.content) || [];
        // How full the chat's context is: what the last request sent in (fresh + cached). Subagents have their own.
        { const mu = !parent && m.message && m.message.usage; if (mu) { const n = (mu.input_tokens || 0) + (mu.cache_read_input_tokens || 0) + (mu.cache_creation_input_tokens || 0); if (n > 0 && n !== s.ctx) { s.ctx = n; this.emit('state'); } } }
        for (const b of c) {
          if (b.type === 'text' && b.text) { if (!REFUSED_RE.test(b.text) && !DROP_RE.test(b.text) && !(b.text.length < 200 && /^\s*you['’]ve hit your [\w -]{0,30}limit/i.test(b.text))) this.routeEv(sid, { k: 'text', text: b.text, parent }); } // a refusal is shown once, by the error line
          else if (b.type === 'thinking' && b.thinking) this.routeEv(sid, { k: 'thinking', text: b.thinking, parent });
          else if (b.type === 'tool_use') {
            this.routeEv(sid, { k: 'tool', id: b.id, name: b.name, input: b.input, parent });
            if (/^(Task|Agent)$/.test(b.name)) this.spawnSubagentView(s, account, b, parent);
            // Who in this chat uses Unreal and for what: the Unreal panel names the subagent and opens it.
            const cmd = /^(Bash|PowerShell)$/.test(b.name) && b.input && String(b.input.command || '');
            if (cmd && /ue-guard\.ps1[\\"']*\s+(?:editor|headless)\s/i.test(cmd)) { s.ueUse = { by: (parent && this.subOf[parent]) || null, what: String(b.input.description || '').slice(0, 120), at: Date.now() }; this.touch(s); }
          }
        }
        return;
      }
      case 'user': {
        const c = (m.message && m.message.content) || [];
        if (Array.isArray(c)) for (const b of c) {
          if (b.type === 'tool_result') {
            let t = b.content;
            if (Array.isArray(t)) t = t.map((x) => x.text || (x.type === 'image' ? '[image]' : '')).join('\n');
            t = String(t || '');
            const tr = m.tool_use_result || {};
            if (tr.transcriptDir && tr.taskId) { (s.flowDirs || (s.flowDirs = {}))[tr.taskId] = tr.transcriptDir; this.touch(s); }
            if (tr.status === 'async_launched' && this.subOf[b.tool_use_id]) { const cs = store.session(this.subOf[b.tool_use_id]); if (cs && tr.agentId) { cs.agentId = tr.agentId; this.touch(cs); } continue; } // still working: closed by its task_notification
            this.routeEv(sid, { k: 'toolres', id: b.tool_use_id, text: t.slice(0, 6000), isError: !!b.is_error, parent });
            const child = this.subOf[b.tool_use_id];
            if (child) { // a subagent finished: close out its own session view
              const cs = store.session(child);
              if (cs && cs.kind !== 'subagent') continue; // you took it over: it has turns of its own
              this.emitEv(child, { k: 'result', ok: !b.is_error, text: t.slice(0, 6000) });
              if (cs) { this.setStatus(cs, b.is_error ? 'error' : 'idle'); this.emit('turn-done', child, { ok: !b.is_error, text: t }); this.drainSub(child); }
            }
          }
        }
        return;
      }
      case 'result': {
        const u = m.usage || {};
        const tokens = (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_creation_input_tokens || 0);
        s.tokens = (s.tokens || 0) + tokens;
        s.cost = (s.cost || 0) + (m.total_cost_usd || 0);
        account.tokensToday = (account.tokensToday || 0) + tokens;
        s.lastResultError = !!m.is_error;
        if (m.is_error && REFUSED_RE.test(m.result || '')) s.refused = { model: s.model, at: Date.now() };
        if (m.is_error && !s.limitHit && !account.local && DROP_RE.test(m.result || '') && this.canRetryDrop(s)) { this.touch(s); return m.result; } // tried again in a moment
        if (!m.is_error) delete s.drops;
        this.emitEv(sid, { k: 'result', ok: !m.is_error, limit: (m.is_error && !account.local && SPENT_RE.test(m.result || '')) || undefined, text: plain(m.result || ''), cost: m.total_cost_usd, tokens, ms: m.duration_ms, turns: m.num_turns });
        this.touch(s);
        return m.result || '';
      }
    }
  }

  closeSub(sid, child, toolId, text, bad, parent) {
    this.routeEv(sid, { k: 'toolres', id: toolId, text: String(text).slice(0, 6000), isError: bad, parent });
    const cs = store.session(child);
    if (!cs || cs.kind !== 'subagent' || cs.status !== 'running') return;
    this.emitEv(child, { k: 'result', ok: !bad, text: String(text).slice(0, 6000) });
    this.setStatus(cs, bad ? 'error' : 'idle'); this.emit('turn-done', child, { ok: !bad, text }); this.drainSub(child);
  }

  // ---------- subagents: each one Claude starts gets its own session in the sidebar ----------
  // Events carry the id of the Task/Agent call they belong to; send them to that subagent's session.
  // The sub chat of one Task/Agent call of a chat. The live ones exist already; any other is filled in from disk.
  subChat(sid, toolUseId) {
    const p = store.session(sid); if (!p || !toolUseId) return null;
    let child = store.state.sessions.find((x) => x.toolUseId === toolUseId);
    if (child && (!child.fromDisk || child.kind !== 'subagent')) return { id: child.id };
    const subs = require('./subchats');
    const parentEvents = store.readEvents(p.id, 1e9);
    const call = parentEvents.find((e) => e.k === 'tool' && e.id === toolUseId);
    const roots = [...new Set([path.join(require('os').homedir(), '.claude'), ...store.state.accounts.map((a) => a.configDir)].filter(Boolean))];
    const file = subs.find(roots, [p.cliSessionId, p.desktopId, p.localCli].filter(Boolean), toolUseId);
    const evs = file ? subs.events(file) : subs.fromParent(parentEvents, toolUseId);
    if (!evs.length) return null;
    if (!child) {
      const i = (call && call.input) || {};
      child = this.createSession({ projectId: p.projectId, title: String(i.description || i.subagent_type || 'Subagent').slice(0, 70), parentId: p.id, kind: 'subagent', permission: p.permission, cwd: p.cwd });
      Object.assign(child, { accountId: p.accountId, toolUseId, titleManual: true, agentType: i.subagent_type || '', started: true, fromDisk: true, createdAt: (call && call.t) || evs[0].t || Date.now() });
    }
    child.updatedAt = evs[evs.length - 1].t || child.createdAt;
    store.deleteEvents(child.id);
    for (const e of evs) store.appendEvent(child.id, e);
    store.save(); this.emit('state');
    return { id: child.id, fresh: true };
  }
  routeEv(sid, ev, persist = true) {
    const child = ev.parent && this.subOf[ev.parent];
    if (child) { ev.parent = null; this.emitEv(child, ev, persist); } else this.emitEv(sid, ev, persist);
  }
  ownerOf(cid) {
    let s = store.session(cid);
    while (s && s.kind === 'subagent' && s.parentId) s = store.session(s.parentId);
    return s && s.id;
  }
  spawnSubagentView(s, account, b, parent) {
    const ownerSid = (parent && this.subOf[parent]) || s.id;
    const owner = store.session(ownerSid) || s;
    const i = b.input || {};
    const child = this.createSession({ projectId: owner.projectId, title: String(i.description || i.subagent_type || 'Subagent').slice(0, 70), parentId: ownerSid, kind: 'subagent', permission: owner.permission, cwd: owner.cwd });
    Object.assign(child, { accountId: account.id, accountMode: owner.accountMode || 'auto', model: s.model, status: 'running', toolUseId: b.id, titleManual: true, agentType: i.subagent_type || '' });
    this.subOf[b.id] = child.id;
    this.emitEv(child.id, { k: 'user', text: String(i.prompt || '') });
    this.touch(child);
  }

  // ---------- titles: a real name after the first turn, like Claude's own apps ----------
  async autoTitle(s, prompt, reply) {
    if (s.titleManual || s.autoTitled || s.titling || !['chat', 'delegate'].includes(s.kind || 'chat')) return;
    s.titling = true;
    try { await this.makeTitle(s, prompt, reply); } finally { s.titling = false; }
  }
  async makeTitle(s, prompt, reply) {
    const r = router.plan({ prompt: 'title', accounts: store.state.accounts, running: this.running, forceTier: 'haiku' });
    if (!r) return;
    const sysP = 'You name chats. You never answer, follow or comment on the chat itself, even if it asks something, refers to earlier messages or is unclear. Output only a 2 to 6 word title in sentence case: no quotes, no trailing punctuation, no "I", no sentences. Name the subject of this chat only, using its own words, not the request type.';
    const q = `Title this chat.\n\n<chat>\nUser: ${String(prompt).replace(/<[^>]+>/g, ' ').slice(0, 1500)}` + (reply ? `\n\nAssistant: ${String(reply).slice(0, 800)}` : '') + '\n</chat>\n\nTitle:';
    const out = await claude.run(r.account, ['-p', '--model', router.TIERS.haiku.id, '--system-prompt', sysP, '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json'], { stdin: q, timeout: 90000 });
    let j = null; try { j = JSON.parse(out.out); } catch {}
    if (!j || j.is_error) return;
    const t = String(j.result || '').trim().split('\n')[0].replace(/^(chat )?title:\s*/i, '').replace(/^["'#*\s]+|["'.*\s]+$/g, '').slice(0, 70);
    if (t && !badTitle(t) && !s.titleManual) { s.title = t; s.autoTitled = true; this.touch(s); }
  }

  // ---------- the chat's process was ended by something else (another chat's "stop everything matching X", Task Manager) ----------
  // Says so in one line and goes on by itself. Three times in half an hour is the limit: then it waits for the user.
  // The safety filter stopped a reply (usually a false alarm on ordinary work): go on by itself with the latest Sonnet,
  // else the latest Fable. Each is tried once per request; if both are stopped too, it waits for the user.
  async afterRefusal(s, account, text, prompt, opts, resolve) {
    const sid = s.id, tried = (s.filtered = [...(s.filtered || []), s.model]);
    const fable = account.usage && account.usage.scoped && account.usage.scoped.fable;
    const tier = ['sonnet', 'fable'].find((t) => !tried.includes(router.TIERS[t].id) && !(t === 'fable' && fable && fable.pct >= 95 && !(fable.resetsAt < Date.now())));
    if (!tier || tried.length > 2 || s.userStopped || s.paused || s.archived || this.quitting) {
      delete s.fallback;
      this.emitEv(sid, { k: 'error', text: text + ' Press Continue, or reword the request.' });
      return false;
    }
    if (this.procs.has(sid)) { resolve({ ok: false, superseded: true }); return true; }
    s.fallback = { tier };
    this.emitEv(sid, { k: 'notice', text: `${router.modelName(s.model)}'s safety filter stopped that reply. Continuing on ${router.TIERS[tier].label}.` });
    const req = opts.refusedReq || prompt;
    const cont = 'Your previous reply was cut off before it finished. Check where you got to, then finish the task without redoing finished work.\n\nThe request you were working on:\n\n' + req;
    try {
      const r = await this.send(sid, cont, Object.assign({}, opts, { silentUser: true, auto: true, recovery: false, now: false, from: undefined, parts: undefined, refusedReq: req, by: 'Claude Hub (safety filter)' }));
      if (r && r.error) throw new Error(r.error);
      resolve(r); return true;
    } catch (e) { delete s.fallback; this.emitEv(sid, { k: 'error', text: text + ' Press Continue. ' + e.message }); return false; }
  }

  canRetryDrop(s) { return !s.userStopped && !s.paused && !s.archived && (s.drops || []).filter((t) => Date.now() - t < 30 * 60e3).length < DROPS; }
  async afterDrop(s, account, prompt, opts, resolve, note) {
    const sid = s.id, now = Date.now();
    s.drops = (s.drops || []).filter((t) => now - t < 30 * 60e3).concat(now);
    this.emitEv(sid, { k: 'notice', text: note || 'The connection to Claude dropped. Trying again.' });
    const req = opts.dropReq || prompt;
    s.currentPrompt = req; store.save(); // a Hub restart meanwhile still picks it up
    await new Promise((r) => setTimeout(r, this.dropWait == null ? Math.min(60e3, 5000 * 2 ** (s.drops.length - 1)) : this.dropWait));
    if (this.quitting) { resolve({ ok: false, interrupted: true }); return true; }
    if (this.procs.has(sid)) { resolve({ ok: false, superseded: true }); return true; }
    if (s.userStopped || s.paused || s.archived) { s.currentPrompt = null; return false; }
    if (!account.local && s.started && !this.findTranscript(account, s.cliSessionId)) { s.started = false; s.cliSessionId = null; }
    const cont = 'Claude Hub: the connection dropped in the middle of your previous turn. Everything before that is in this conversation and on disk. Check where you got to, then finish the task without redoing finished work.\n\nThe request you were working on:\n\n' + req;
    try {
      const r = await this.send(sid, cont, Object.assign({}, opts, { silentUser: true, auto: true, recovery: false, now: false, from: undefined, parts: undefined, dropReq: req, by: 'Claude Hub (connection dropped)' }));
      if (r && r.error) throw new Error(r.error);
      resolve(r); return true;
    } catch (e) { this.emitEv(sid, { k: 'error', text: 'Could not continue: ' + e.message }); return false; }
  }

  async afterKill(s, account, prompt, opts, resolve) {
    const sid = s.id, now = Date.now();
    s.kills = (s.kills || []).filter((t) => now - t < 30 * 60e3).concat(now);
    const again = s.kills.length <= 3 && !s.userStopped && !s.paused && !s.archived;
    this.emitEv(sid, { k: 'notice', text: again ? 'Chat process was stopped. Continuing.' : 'Chat process was stopped. Press Continue to go on.' });
    if (!again) return false;
    const req = opts.killReq || prompt;
    s.currentPrompt = req; store.save(); // a Hub restart in these seconds still picks it up
    await new Promise((r) => setTimeout(r, this.killWait || 4000)); // let the sweep that hit it finish
    if (this.quitting) { resolve({ ok: false, interrupted: true }); return true; }
    if (this.procs.has(sid)) { resolve({ ok: false, superseded: true }); return true; } // the user wrote meanwhile: that turn carries the open request
    if (s.userStopped || s.paused || s.archived) { s.currentPrompt = null; return false; }
    if (!account.local && s.started && !this.findTranscript(account, s.cliSessionId)) { s.started = false; s.cliSessionId = null; } // stopped before anything was saved
    const cont = 'Claude Hub: the process of this chat was stopped from outside while you were working, so your previous turn was cut off. ' +
      'Everything before that is in this conversation and on disk. Check where you got to (files, live jobs, output), then finish the task without redoing finished work. ' +
      'If a command of yours stopped processes by a name or text pattern, it may have hit this chat too: stop only exact process ids you started.' +
      '\n\nThe request you were working on:\n\n' + req;
    try {
      const r = await this.send(sid, cont, Object.assign({}, opts, { silentUser: true, auto: true, recovery: false, now: false, from: undefined, parts: undefined, killReq: req, by: 'Claude Hub (process was stopped)' }));
      if (r && r.error) throw new Error(r.error);
      resolve(r); return true;
    } catch (e) { this.emitEv(sid, { k: 'error', text: 'Could not continue: ' + e.message }); return false; }
  }

  // ---------- limits & failover ----------
  async onLimit(s, account, text, prompt, opts) {
    const sid = s.id, most = Math.max(3, store.state.accounts.length); // every account gets its try
    const u = await usage.fetchUsage(account, false, true).catch(() => null);
    if (u && !u.error) account.usage = u;
    const modelScopedMsg = /switch to another model/i.test(text);
    const fullWindows = u && !u.error ? [u.five, u.week].filter((x) => x && x.pct >= 99) : [];
    const scopedHit = modelScopedMsg || (u && !u.error && !fullWindows.length && u.scoped && Object.values(u.scoped).some((x) => x && x.pct >= 99));
    if (scopedHit) {
      const hit = s.lastTier || (s.model && /fable/i.test(s.model) ? 'fable' : s.model && /opus/i.test(s.model) ? 'opus' : 'sonnet');
      const w0 = account.usage && account.usage.scoped && account.usage.scoped[hit];
      if (w0) w0.pct = 100; // the CLI says it is out: a meter still showing 99% must not send it straight back
      // Only a single model tier is out (e.g. Fable weekly limit): keep the account available for other models!
      if (account.cooldownUntil && account.cooldownUntil > Date.now() && !fullWindows.length) account.cooldownUntil = 0;
      const tier = s.lastTier || (s.model && /fable/i.test(s.model) ? 'fable' : s.model && /opus/i.test(s.model) ? 'opus' : 'sonnet');
      this.emitEv(sid, { k: 'notice', text: `${account.label} hit its ${tier} model limit (${text.slice(0, 140)}). Switching to another model or account.` });
      if ((opts.failovers || 0) < most) {
        const r = router.plan({ prompt, session: s, accounts: store.state.accounts, running: this.running, forceTier: null });
        if (r && !r.blocked && !(r.account.id === account.id && r.tier === tier)) {
          if (r.account.id !== account.id) await this.moveTo(sid, r.account.id, `${account.label} hit its ${tier} limit`, true);
          this.emitEv(sid, { k: 'route', tier: r.tier, model: r.model, account: r.account.label, accountId: r.account.id, color: r.account.color, reasons: ['failover', ...r.reasons] });
          s.accountId = r.account.id; s.model = r.model; s.lastTier = r.tier;
          const cont = `Continue the task from where you left off. The previous model hit a usage limit mid-task, and this session was switched to ${r.model}. The last request was:\n\n${prompt}`;
          return await this.spawnTurn(s, r.account, cont, r, Object.assign({}, opts, { failovers: (opts.failovers || 0) + 1 }));
        }
      }
    } else if (!account.cooldownUntil || account.cooldownUntil < Date.now()) {
      const w = Math.max(0, ...fullWindows.map((x) => x.resetsAt || 0)); // both full: it is back when the later one is
      account.cooldownUntil = w || Date.now() + 20 * 60000;
      this.emitEv(sid, { k: 'notice', text: `${account.label} hit a limit (${text.slice(0, 140)}). It is not used again until ${whenText(account.cooldownUntil)}.` });
    } else {
      this.emitEv(sid, { k: 'notice', text: `${account.label} hit a limit (${text.slice(0, 140)}). It is not used again until ${whenText(account.cooldownUntil)}.` });
    }
    const when = whenText;
    const others = store.state.accounts.filter((a) => a.id !== account.id);
    const tier = router.modeTier(s.modelMode) || s.lastTier || 'sonnet';
    // Also when the user picked this very account for the chat: it switches by itself, and the box follows (moveTo).
    if ((opts.failovers || 0) < most) {
      const r = router.plan({ prompt, session: s, accounts: others, running: this.running, forceTier: router.modeTier(s.modelMode) });
      if (r && router.modeModel(s.modelMode)) r.model = router.modeModel(s.modelMode);
      if (r && !r.blocked) { // even a nearly-out account beats the one that just hit its limit
        await this.moveTo(sid, r.account.id, `${account.label} hit its limit`, true);
        this.emitEv(sid, { k: 'route', tier: r.tier, model: r.model, account: r.account.label, accountId: r.account.id, color: r.account.color, reasons: ['failover', ...r.reasons] });
        s.accountId = r.account.id; s.model = r.model; s.lastTier = r.tier;
        const cont = `Continue the task from where you left off. The previous account hit a usage limit mid-task, and this session was moved here with its full history. The last request was:\n\n${prompt}`;
        return await this.spawnTurn(s, r.account, cont, r, Object.assign({}, opts, { failovers: (opts.failovers || 0) + 1 }));
      }
    }
    // No other account has room: another AI (Gemini, GPT, Cursor) carries on when one is ready (Auto model only).
    if ((opts.failovers || 0) < most && (!s.modelMode || s.modelMode === 'auto') && s.role !== 'manager') {
      const e = require('./providers').pick(null, null);
      if (e) {
        this.emitEv(sid, { k: 'route', tier: 'ext', model: e.model, account: e.account.label, accountId: e.account.id, color: e.account.color, reasons: ['failover', ...e.reasons] });
        const cont = `Continue the task from where it stopped. The Claude account hit a usage limit mid-task and no other Claude account has room. The last request was:\n\n${prompt}`;
        return await require('./providers').run(this, s, e, cont, Object.assign({}, opts, { failovers: (opts.failovers || 0) + 1 }));
      }
    }
    // No other account has room: the local model carries on when it is on (not when the user chose the model themselves, and never for Manager which needs hub tools).
    if ((opts.failovers || 0) < most && (!s.modelMode || s.modelMode === 'auto') && s.role !== 'manager' && loc.workerReady()) {
      try {
        await loc.ensureAlias();
        this.emitEv(sid, { k: 'route', tier: 'local', model: loc.ALIAS, account: loc.ACCOUNT.label, accountId: loc.ACCOUNT.id, color: loc.ACCOUNT.color, reasons: ['failover', 'every Claude account is out of quota'] });
        s.model = loc.ALIAS;
        const cont = `Continue the task from where you left off. The Claude account hit a usage limit mid-task and no other account has room. The last request was:\n\n${prompt}`;
        return await this.spawnTurn(s, loc.ACCOUNT, cont, loc.route(loc.ALIAS), Object.assign({}, opts, { failovers: (opts.failovers || 0) + 1 }));
      } catch (e) { this.emitEv(sid, { k: 'notice', text: `The local model could not take over: ${e.message}` }); }
    }
    // Nothing took over: say exactly why and what helps, instead of a generic line.
    const free = others.filter((a) => { const h = router.headroom(a, tier); return !h.blocked && h.avail > 0; }).map((a) => a.label);
    const back = store.state.accounts.filter((a) => a.enabled !== false && a.signedIn && a.cooldownUntil > Date.now()).sort((x, y) => x.cooldownUntil - y.cooldownUntil)[0];
    const text2 = free.length
      ? `This chat changed account ${opts.failovers || 0} times in a row and hit a limit each time, so it stopped. ${free.join(', ')} still ${free.length > 1 ? 'show' : 'shows'} quota: send again to try there.`
      : `No account has quota left for this right now.${back ? ` The first one back is ${back.label}, ${when(back.cooldownUntil)}.` : ''} This chat goes on by itself as soon as one has.`;
    if (!free.length) { s.quotaWait = { at: Date.now(), tier, prompt: String(prompt).slice(0, 20000) }; store.save(); }
    this.emitEv(sid, { k: 'error', text: text2 });
  }
  // Every account was out: the chat goes on as soon as one has quota again. Not one the user stopped, paused or archived.
  resumeQuota() {
    if (this.quitting || require('./nighthold').active()) return 0;
    let n = 0;
    for (const s of store.state.sessions.filter((x) => x.quotaWait)) {
      const w = s.quotaWait;
      if (s.userStopped || s.paused || s.archived || Date.now() - w.at > 8 * 86400e3) { delete s.quotaWait; store.save(); continue; }
      if (this.procs.has(s.id) || s.status === 'running') continue;
      if (!store.state.accounts.some((a) => { const h = router.headroom(a, w.tier); return !h.blocked && h.avail > 0; })) continue;
      delete s.quotaWait; store.save(); n++;
      const cont = `An account has quota again. Continue the task from where you left off. The last request was:\n\n${w.prompt}`;
      this.send(s.id, cont, { silentUser: true, auto: true, by: 'Claude Hub (quota is back)' }).catch((e) => this.emitEv(s.id, { k: 'error', text: 'Could not continue: ' + e.message }));
      if (n >= 3) break; // the rest a minute later, so they do not all start at once
    }
    return n;
  }

  // ---------- transcripts: fork & move across accounts ----------
  findTranscript(account, cliSid) {
    const root = path.join(account.configDir, 'projects');
    try {
      for (const d of fs.readdirSync(root)) {
        const f = path.join(root, d, cliSid + '.jsonl');
        if (fs.existsSync(f)) return { file: f, sub: d };
      }
    } catch {}
    return null;
  }
  copyTranscript(srcAcct, dstAcct, cliSid, newSid) {
    const t = this.findTranscript(srcAcct, cliSid);
    if (!t) return null;
    const dstDir = path.join(dstAcct.configDir, 'projects', t.sub);
    fs.mkdirSync(dstDir, { recursive: true });
    const dst = path.join(dstDir, (newSid || cliSid) + '.jsonl');
    if (!newSid) { // the same file in both accounts (share.js): nothing is copied
      if (share.same(t.file, dst)) return cliSid;
      const tmp = dst + '.tmp';
      try { fs.unlinkSync(tmp); } catch {}
      try { fs.linkSync(t.file, tmp); fs.renameSync(tmp, dst); } catch { try { fs.unlinkSync(tmp); } catch {} fs.copyFileSync(t.file, dst); }
      return cliSid;
    }
    const out = fs.readFileSync(t.file, 'utf8').split('\n').map((l) => {
      if (!l.trim()) return l;
      try { const j = JSON.parse(l); if (j.sessionId) j.sessionId = newSid; return JSON.stringify(j); } catch { return l; }
    }).join('\n');
    fs.writeFileSync(dst, out);
    return newSid;
  }

  // One conversation must run in one place. When the hub runs a turn for a chat, a copy of the same conversation that
  // is still running elsewhere (the Claude desktop app, or a terminal) is stopped, and the chat says so.
  listClaudeProcs(strict = false) {
    return new Promise((resolve) => {
      const ps = "Get-CimInstance Win32_Process -Filter \"Name='claude.exe'\" | Select-Object ProcessId,ParentProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress";
      require('./off').execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { windowsHide: true, timeout: 20000, maxBuffer: 16 << 20 }, (err, out) => {
        if (err) return resolve(strict ? null : []);
        if (!out.trim()) return resolve([]);
        try { const j = JSON.parse(out); resolve(Array.isArray(j) ? j : [j]); } catch { resolve(strict ? null : []); }
      });
    });
  }
  // Resolves true once no claude process of this chat's session runs apart from the turns this Hub follows; false when the
  // chat was stopped, paused or the Hub is quitting meanwhile. Without a process list it gives up after some 10 minutes.
  async waitForCopies(s) {
    const was = [!!s.userStopped, !!s.paused, !!s.archived];
    const ids = [s.cliSessionId, s.desktopId].filter(Boolean);
    for (let n = 0, blind = 0, told = false; ; n++) {
      const procs = await this.listClaudeProcs(true);
      if (this.quitting || (s.userStopped && !was[0]) || (s.paused && !was[1]) || (s.archived && !was[2])) return false;
      if (this.procs.has(s.id)) return true;
      const ours = new Set([...this.procs.values()].map((p) => p.pid));
      const copy = (procs || []).find((x) => x.CommandLine && !ours.has(x.ProcessId) && !ours.has(x.ParentProcessId)
        && ids.some((id) => new RegExp(`--(resume|session-id)[= ]"?${id}\\b`).test(x.CommandLine)));
      if (procs) { blind = 0; if (!copy) return true; }
      else if (++blind >= 20) return true;
      if (copy && !told && n >= 2) { told = true; this.emitEv(s.id, { k: 'notice', text: `This chat is still working in another process (claude ${copy.ProcessId}). It is continued when that one has ended.` }); }
      await new Promise((r) => setTimeout(r, (this.copyWait || 2000) * Math.min(n + 1, 15)));
    }
  }
  async stopOutsideCopies(s, ids) {
    ids = [...new Set(ids.filter(Boolean))]; if (!ids.length) return [];
    const procs = await this.listClaudeProcs();
    // Looked up after the list: a turn started meanwhile is ours too (until 2026-12-23 it was ended as a stray copy).
    const ours = new Set([...this.procs.values()].map((p) => p.pid)); // a hosted turn's claude is our host's child
    const hits = procs.filter((x) => x.CommandLine && x.ProcessId !== process.pid && x.ParentProcessId !== process.pid && !ours.has(x.ProcessId) && !ours.has(x.ParentProcessId)
      && ids.some((id) => new RegExp(`--(resume|session-id)[= ]"?${id}\\b`).test(x.CommandLine)));
    for (const x of hits) {
      await new Promise((r) => require('./off').execFile('taskkill', ['/pid', String(x.ProcessId), '/t', '/f'], { windowsHide: true, timeout: 60e3 }, () => r()));
      const prof = /ClaudeProfiles[\\/]([^\\/]+)/i.exec(x.ExecutablePath || x.CommandLine || '');
      const where = prof ? `the Claude desktop app (profile ${prof[1]})` : /AnthropicClaude|Claude[\\/]claude-code/i.test(x.ExecutablePath || '') ? 'the Claude desktop app' : 'another window';
      this.emitEv(s.id, { k: 'notice', text: `Stopped the copy of this chat that was still running in ${where}. It continues only here now; opening it there later shows everything done here.` });
    }
    return hits;
  }
  // The desktop app shows a conversation from ~/.claude. After the hub moved it to another account, bring that copy up
  // to date at the end of every turn, so opening the chat there shows what happened here instead of a stale history.
  async syncHomeCopy(s, account, home = path.join(require('os').homedir(), '.claude')) {
    if (!s.cliSessionId) return;
    const cur = this.findTranscript(account, s.cliSessionId); if (!cur) return;
    if (path.resolve(account.configDir).toLowerCase() === path.resolve(home).toLowerCase()) return;
    const dst = path.join(home, 'projects', cur.sub, s.cliSessionId + '.jsonl');
    if (!fs.existsSync(dst) && !s.desktopId) return; // never was a desktop chat: nothing to keep in step
    if (this.procs.has(s.id)) return; // another turn already started
    if ((await this.stopOutsideCopies(s, [s.cliSessionId])).length) await new Promise((r) => setTimeout(r, 800));
    if (share.same(cur.file, dst)) return;
    // The desktop's own version is kept once, and only when it holds something this chat does not.
    if (fs.existsSync(dst) && !fs.existsSync(dst + '.hubbak') && !(await share.within(dst, cur.file))) fs.renameSync(dst, dst + '.hubbak');
    await share.share(cur.file, dst);
  }

  // Move a session's transcript to another account so the conversation continues there.
  async moveTo(sid, accountId, why, quiet) {
    const s = store.session(sid); const dst = store.account(accountId); const src = store.account(s.accountId);
    if (!dst) throw new Error('no such account');
    if (src && src.id !== dst.id && s.started && s.cliSessionId) {
      const ok = this.copyTranscript(src, dst, s.cliSessionId, null);
      if (!ok) { this.emitEv(sid, { k: 'notice', text: 'Could not find the transcript to move; continuing with a fresh context.' }); s.started = false; s.cliSessionId = null; }
    }
    s.accountId = dst.id;
    if (s.accountMode && s.accountMode !== 'auto') s.accountMode = dst.id; // a chat on Auto stays on Auto
    this.emitEv(sid, { k: 'notice', text: `Moved to ${dst.label}${why ? ` (${why})` : ''}.` });
    this.touch(s);
    return s;
  }

  // Chats from before auto titles (or whose title call failed) still carry their raw first line: name them now, one at a time.
  async backfillTitles() {
    const raw = (s) => { const u = store.readEvents(s.id, 400).find((e) => e.k === 'user'); return u && (s.retitle || s.title === String(u.text).replace(/\s+/g, ' ').slice(0, 64)) ? u.text : null; };
    for (const s of store.state.sessions) if (s.autoTitled && badTitle(s.title)) { s.autoTitled = false; s.retitle = true; } // earlier titles that came out as a reply
    const todo = store.state.sessions.filter((s) => (s.kind || 'chat') === 'chat' && !s.titleManual && !s.autoTitled && s.started).slice(-40);
    for (const s of todo) { const p = raw(s); if (p) { try { await this.autoTitle(s, p); } catch {} } }
  }

  // ---------- auto-continue ----------
  // 1. A turn that ended with background work still going (a Monitor, a background command or agent) never hears
  //    back here: the CLI exits with the turn, so its task notifications are lost (2026-12-11: a chat waited 6 h on
  //    a monitor that had died with its turn). Such a chat is woken ~10 min later to check on that work.
  // 2. A Priority chat that went idle is woken after 3 min to keep going until it says ALL DONE.
  // Never when the user stopped it, when it is asking the user something, or after 3 woken turns in a row did nothing.
  redelegate(s) {
    const evs = store.readEvents(s.id, 4000).filter((e) => !s.turnStartAt || e.t >= s.turnStartAt);
    const prompt = require('./redelegate').ask(s, evs);
    if (!prompt) return;
    store.save();
    this.emitEv(s.id, { k: 'notice', text: 'Delegated tasks failed: asked to start them again.' });
    this.send(s.id, prompt, { silentUser: true, auto: true, by: 'Claude Hub (automatic)' }).catch(() => {});
  }
  noteTurnEnd(s, stopped, errored = false) {
    s.turnEndAt = Date.now();
    if (stopped) { s.userStopped = true; return; }
    const evs = store.readEvents(s.id, 4000);
    let i = evs.length - 1; while (i >= 0 && !startsTurn(evs[i])) i--;
    const turn = evs.slice(i + 1).filter((e) => !e.parent && (!s.turnStartAt || e.t >= s.turnStartAt));
    const tools = turn.filter((e) => e.k === 'tool');
    const bg = tools.some((e) => e.name === 'Monitor' || (e.input && (e.input.run_in_background === true || e.input.run_in_background === 'true')));
    const last = [...turn].reverse().find((e) => e.k === 'result' || e.k === 'text');
    const text = String((last && last.text) || '');
    s.autoDone = !errored && /(^|\n)\s*\**ALL DONE\**\s*\.?\s*$/i.test(text.trim());
    s.autoAsks = !!s.asking || /\?\s*$/.test(text.trim().split('\n').pop() || '');
    s.bgPending = bg && !s.autoDone;
    // Real work: more than a look around, a file written, or a turn that lasted (it waited for something in the foreground).
    const t0 = s.turnStartAt || (evs[i] && evs[i].t) || 0; const worked = tools.length > 3 || tools.some((e) => /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(e.name || '')) || (t0 && Date.now() - t0 > 4 * 60e3 && tools.length > 0);
    if (s.autoWoke) {
      s.autoRun = tools.length ? 0 : (s.autoRun || 0) + 1; s.autoWoke = false;
      if (!s.limitHit) s.idleWakes = worked ? 0 : (s.idleWakes || 0) + 1; // out of quota says nothing about the task
    } else if (worked) s.idleWakes = 0;
    if (s.autoDone) { s.idleWakes = 0; delete s.wakeStop; }
    store.save();
  }
  // Can this chat run a turn on a real account now? Nothing is woken without quota: on 2026-12-16 the Priority chats
  // were started every 4 minutes all evening while every account was at its limit.
  // Turns that start by themselves wait while less than the floor of RAM is free; what the user sends always starts.
  ramRoom() { return path.resolve(store.DIR) !== path.resolve(process.env.APPDATA || require('os').homedir(), 'ClaudeHub') || require('os').freemem() / 2 ** 30 >= (+store.state.settings.ramFloorGb || 10); }
  // How many chats may work at the same time. 0 = no limit. Unset: one per 10 GB of RAM, at least 3. What the user
  // writes always starts, and so do interrupted turns, role chats and a chat whose turn at Unreal has come; a chat that
  // only waits for the task it delegated does not count.
  maxChats() {
    const v = store.state.settings.maxChats;
    if (v === 0 || v === '0') return 0;
    if (+v > 0) return Math.round(+v);
    if (path.resolve(store.DIR) !== path.resolve(process.env.APPDATA || require('os').homedir(), 'ClaudeHub')) return 0;
    return Math.max(3, Math.round(require('os').totalmem() / 2 ** 30 / 10));
  }
  busyChats() {
    const br = require('./bridge'); let n = 0;
    for (const id of this.procs.keys()) if (!(br.isHolding && br.isHolding(id))) n++;
    for (const [id, at] of this.placeStarting || []) { if (this.procs.has(id) || Date.now() - at > 60e3) this.placeStarting.delete(id); else n++; }
    return n;
  }
  placeFree() { const max = this.maxChats(); return !max || (this.busyChats() < max && !(this.placeQ && this.placeQ.length)); }
  placeGated(s, opts) {
    const mine = !opts.auto && !opts.from && !opts.parts && (!opts.by || /^you\b/i.test(opts.by));
    return !mine && !opts.recovery && !opts.grant && !s.role && !!this.maxChats();
  }
  async waitPlace(s, prompt, opts) {
    this.placeQ = this.placeQ || []; this.placeStarting = this.placeStarting || new Map();
    const sid = s.id, go = () => { this.placeStarting.set(sid, Date.now()); return null; };
    if (this.placeFree()) return go();
    if (this.placeQ.includes(sid)) { this.enqueue(s, prompt, opts); store.save(); this.emit('state'); return { queued: true }; }
    this.placeQ.push(sid);
    const leave = () => { const i = this.placeQ.indexOf(sid); if (i >= 0) this.placeQ.splice(i, 1); };
    const stopped0 = !!s.userStopped, paused0 = !!s.paused;
    this.emitEv(sid, { k: 'notice', text: `Waiting for a free place: ${this.busyChats()} chats are working and the limit is ${this.maxChats()} (Settings > Chats). It starts by itself.` });
    for (;;) {
      await new Promise((r) => setTimeout(r, this.placePollMs || 1500));
      if (this.quitting || !store.session(sid) || s.archived || (s.userStopped && !stopped0) || (s.paused && !paused0)) { leave(); return { error: 'cancelled while waiting for a free place' }; }
      if (this.procs.has(sid)) { leave(); return null; }
      const max = this.maxChats();
      if (!max || (this.placeQ[0] === sid && this.busyChats() < max)) { leave(); return go(); }
    }
  }
  hasRoom(s) { const r = this.routeFor(s, 'continue'); return !!(r && !r.local && !r.blocked && !r.lowHeadroom); }
  // Why and when an idle chat is continued by itself; null when it is not. Checks that find nothing to do come further
  // and further apart (10, 20, 40, 60 min) and stop after five: 820 of 1058 background checks up to 2026-12-17 did nothing.
  wakePlan(s) {
    const n = s.idleWakes || 0, at = (l) => l[Math.min(n, l.length - 1)];
    if (s.recovering || s.userStopped || s.paused || s.autoDone || s.autoAsks || s.asking || s.wakeStop || s.archived || (s.autoRun || 0) >= 3) return null;
    const slot = this.slotOf ? this.slotOf(s) : null;
    if (slot && slot.state === 'holding') return null;         // slots.js keeps a chat that has Unreal working
    if (slot && n >= 1) return null;                           // it only waits for Unreal: woken the moment it is its turn
    if (s.bgPending) return { why: 'bg', min: at([10, 20, 40, 60, 60]) };
    if (s.priority) return { why: 'prio', min: at([3, 10, 20, 40, 60]) };
    return null;
  }
  autoContinueTick() {
    if (store.state.settings && store.state.settings.autoContinue === false) return;
    if (require('./nighthold').active()) return; // the PC is finishing for the night
    const now = Date.now(); const due = [];
    for (const s of store.state.sessions) {
      if ((s.kind || 'chat') !== 'chat' || !s.started || !s.cliSessionId || s.mirror) continue;
      if (this.procs.has(s.id) || s.status === 'running' || (s.queue || []).length) continue;
      const end = s.turnEndAt || s.updatedAt || 0; if (!end) continue;
      if ((s.idleWakes || 0) >= 5 && !s.wakeStop && (s.bgPending || s.priority) && !s.autoDone) {
        s.wakeStop = true; store.save();
        this.emitEv(s.id, { k: 'notice', text: 'Not continued by itself any more: five checks in a row found nothing to do. It goes on when you write here, or when it gets Unreal.' });
        continue;
      }
      const w = this.wakePlan(s); if (!w || now - end <= w.min * 60e3) continue;
      const day = (s.autoWakes || []).filter((t) => now - t < 864e5);
      if (day.length >= 40) continue;
      due.push({ s, why: w.why, day, end });
    }
    due.sort((x, y) => (!!y.s.priority - !!x.s.priority) || (x.end - y.end));
    let started = 0;
    for (const { s, why, day } of due) {
      if (started >= 2) break;                                  // not all at once when quota comes back
      if (!s.priority && this.procs.size >= 6) break;
      if (!this.hasRoom(s) || !this.ramRoom() || !this.placeFree()) continue;       // waits for quota and free RAM, then goes on at once
      started++;
      s.autoWakes = [...day, now]; s.autoWoke = true; s.bgPending = false; s.turnEndAt = now; store.save(); // a failed send waits a full interval before the next try
      const prompt = why === 'bg'
        ? 'Claude Hub auto-continue: your last turn ended while background work was still going (a monitor, a background command or agent). Background-task notifications are not delivered here once a turn ends, so check on that work now and carry on with the task. If it is still running, do what you can meanwhile and wait for it inside this turn with foreground commands (up to 10 minutes each, repeat as needed) instead of ending the turn. When the whole task is finished, say so and end your reply with the line: ALL DONE'
        : 'Claude Hub auto-continue: this chat is marked Priority, so the user wants this task finished as soon as possible. Continue from where you stopped without waiting for the user, unless you truly need a decision only they can make (then ask it plainly). Use the Unreal slot only for the steps that need Unreal. If it is busy, do the other parts, then end your turn: Claude Hub keeps your place and wakes you when Unreal is yours. When the whole task is finished, say so and end your reply with the line: ALL DONE';
      this.emitEv(s.id, { k: 'notice', text: why === 'bg' ? 'Continued automatically: its background work from the last turn may have finished.' : 'Continued automatically: this chat has Priority.' });
      this.send(s.id, prompt, { silentUser: true, auto: true, by: why === 'bg' ? 'auto-continue (checks on background work)' : 'auto-continue (Priority chat)' }).catch(() => {});
    }
  }
  startAutoContinue() { if (!this.acT) this.acT = setInterval(() => { try { this.autoContinueTick(); } catch {} }, 60e3); }

  createSession(o) {
    const s = {
      id: store.uid(), projectId: o.projectId || (!o.parentId && store.folderFor(o.cwd)) || null, title: o.title || 'New session', accountMode: o.accountMode || 'auto', accountId: null,
      ultracode: !!o.ultracode, modelMode: o.modelMode || 'auto', permission: o.permission || store.state.settings.defaultPermission, effort: o.effort && o.effort !== 'default' ? o.effort : 'medium',
      status: 'idle', createdAt: Date.now(), updatedAt: Date.now(), parentId: o.parentId || null, kind: o.kind || 'chat',
      started: false, cliSessionId: null, turns: 0, tokens: 0, cost: 0, cwd: o.cwd || null, appendPrompt: o.appendPrompt || null, queue: [],
    };
    // A new chat files itself into the section that holds its project (2026-12-22: the chat list had become unreadable).
    if (o.sectionId && (store.state.sections || []).some((x) => x.id === o.sectionId)) s.sectionId = o.sectionId;
    if (!s.sectionId && !s.parentId && s.projectId) { const sec = (store.state.sections || []).find((x) => (x.projects || []).includes(s.projectId)); if (sec) s.sectionId = sec.id; }
    store.state.sessions.push(s);
    store.save();
    this.emit('state');
    return s;
  }

  // Fork: full copy of the conversation as a new session, on the same or another account.
  async fork(sid, o = {}) {
    const s = store.session(sid);
    if (!s || !s.started) throw new Error('Nothing to fork yet');
    const target = o.accountId && o.accountId !== 'same' ? o.accountId : s.accountId;
    const child = this.createSession({ projectId: s.projectId, title: `Fork: ${s.title}`.slice(0, 70), accountMode: o.accountId === 'auto' ? 'auto' : target, modelMode: s.modelMode, permission: s.permission, effort: s.effort, ultracode: s.ultracode, parentId: s.id, cwd: s.cwd, appendPrompt: s.appendPrompt });
    const srcA = store.account(s.accountId);
    const dstA = store.account(o.accountId === 'auto' ? s.accountId : target);
    const newSid = store.uid();
    if (!this.copyTranscript(srcA, dstA, s.cliSessionId, newSid)) { store.state.sessions.splice(store.state.sessions.indexOf(child), 1); throw new Error('Transcript not found'); }
    child.cliSessionId = newSid; child.started = true; child.accountId = dstA.id; child.turns = s.turns; child.lastTier = s.lastTier;
    this.emitEv(child.id, { k: 'notice', text: `Forked from "${s.title}" on ${dstA.label}. Full history carried over.` });
    this.emitEv(s.id, { k: 'notice', text: `Forked to "${child.title}" on ${dstA.label}.` });
    this.touch(child);
    if (o.prompt) this.send(child.id, o.prompt);
    return child;
  }

  // Delegate: fresh sub-session (own context, auto-routed), result is posted back into the parent.
  delegate(parentId, task, o = {}) {
    const p = store.session(parentId);
    const child = this.createSession({ projectId: p.projectId, title: `Sub: ${task.slice(0, 50)}`, parentId, accountMode: o.accountId || 'auto', modelMode: o.modelMode || 'auto', permission: p.permission, cwd: p.cwd });
    this.emitEv(parentId, { k: 'notice', text: `Delegated to a sub-session: ${task.slice(0, 120)}` });
    const onDone = (id, r) => {
      if (id !== child.id) return;
      this.removeListener('turn-done', onDone);
      this.emitEv(parentId, { k: 'notice', text: `Sub-session finished (${store.account(child.accountId) ? store.account(child.accountId).label : '?'}): ${(r.text || '').slice(0, 600)}` });
    };
    this.on('turn-done', onDone);
    this.send(child.id, task, { by: `delegated from “${p.title}”` });
    return child;
  }

  deleteSession(sid) {
    const gone = store.session(sid), stopped = this.stop(sid, { quiet: true }).catch(() => {});
    if (gone) require('./slots').forget(gone, this, stopped); // off Unreal and out of its queue too
    const i = store.state.sessions.findIndex((x) => x.id === sid);
    if (i >= 0) store.state.sessions.splice(i, 1);
    store.deleteEvents(sid); store.save(); this.emit('state');
  }
}

module.exports = new Runner();
