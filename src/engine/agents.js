'use strict';
// agent_status: what was sent to the agents a chat works with, and what they did with it. Answers "was it sent,
// is it running, where are the results" from evidence instead of guesses (2026-12-13: a chat told the user "you
// pasted it here, nothing was sent" while the Unreal Canvas agent had in fact received the request and was cut off
// when its editor closed).
// - Unreal Canvas agents (the agent panel inside Unreal Canvas runs Claude Code; its conversations live under
//   <account>/projects/*merlin-local-agents*): each conversation's requests, last reply, whether it is working, was
//   interrupted or hit a credit/limit error.
// - Unreal itself: which editor is open, and where the project stands in the Unreal queue.
// - This chat's delegated tasks.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const store = require('./store');
const review = require('./review');
const pt = require('./proctrack');
const slots = require('./slots');

const HOME = os.homedir();
const arr = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);
const clip = (t, n) => { t = String(t || '').replace(/\s+\n/g, '\n').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };
const local = (ms) => (ms ? new Date(ms).toLocaleString() : null);
const PREAMBLE = /^(Current conversation settings|Unreal Canvas skills|Resume the saved assignment|Project review memory|Current contextual feedback|App notice|Your previous turn|Your agent session's canvas view|<local-command|<command-|<system-reminder)/;
const ERR = /(credit balance|out of credits|usage limit|rate.?limit|limit reached|quota|overloaded|API Error|authentication_error|invalid api key)/i;

function canvasRoots() {
  const out = new Set();
  for (const r of review.roots()) out.add(r.dir);
  for (const base of [path.join(HOME, '.claude-hub')]) { try { for (const n of fs.readdirSync(base)) if (fs.existsSync(path.join(base, n, 'projects'))) out.add(path.join(base, n)); } catch {} }
  return [...out];
}
async function canvasFiles(days) {
  const since = Date.now() - days * 864e5; const out = [];
  for (const dir of canvasRoots()) {
    let subs = []; try { subs = await fsp.readdir(path.join(dir, 'projects')); } catch {}
    for (const sub of subs.filter((x) => /merlin-local-agents/i.test(x))) {
      let names = []; try { names = await fsp.readdir(path.join(dir, 'projects', sub)); } catch {}
      for (const n of names) if (n.endsWith('.jsonl')) {
        const f = path.join(dir, 'projects', sub, n);
        try { const st = await fsp.stat(f); if (st.mtimeMs >= since) out.push({ f, m: st.mtimeMs, size: st.size, account: path.basename(dir) }); } catch {}
      }
    }
  }
  return out.sort((a, b) => b.m - a.m);
}
// One Canvas conversation, read from its transcript (the newest few MB is plenty).
async function readCanvas(x) {
  const max = 24 << 20; let text;
  if (x.size > max) { const fh = await fsp.open(x.f, 'r'); try { const b = Buffer.alloc(max); await fh.read(b, 0, max, x.size - max); text = b.toString('utf8'); text = text.slice(text.indexOf('\n') + 1); } finally { await fh.close(); } }
  else text = await fsp.readFile(x.f, 'utf8');
  const requests = []; let reply = null, lastTool = null, lastAt = 0, lastKind = '', errors = [], toolsSinceReq = 0, model = null;
  for (const l of text.split('\n')) {
    if (!l || (l[0] !== '{')) continue;
    let j; try { j = JSON.parse(l); } catch { continue; }
    if (j.type !== 'user' && j.type !== 'assistant') continue;
    if (j.isSidechain) continue;
    const t = Date.parse(j.timestamp || '') || 0; const m = j.message || {};
    let c = m.content; if (typeof c === 'string') c = [{ type: 'text', text: c }]; if (!Array.isArray(c)) continue;
    if (j.type === 'assistant' && m.model && m.model !== '<synthetic>') model = m.model;
    for (const b of c) {
      if (j.type === 'user' && b.type === 'text') {
        const s = String(b.text || '').replace(/\nMessage context \(data\):[\s\S]*$/, ''); // the panel appends canvas data to each request
        const g = /^Goal:\s*([\s\S]*)/.exec(s);
        if (g) { requests.push({ at: t, text: clip(g[1], 1500) }); toolsSinceReq = 0; continue; }
        if (!PREAMBLE.test(s) && s.trim()) { requests.push({ at: t, text: clip(s, 1500) }); toolsSinceReq = 0; continue; }
        const o = /Original human scope:\s*\n([\s\S]*?)(\nSaved assign|\n\n|$)/.exec(s);
        if (o && !requests.some((r) => r.scope)) requests.push({ at: t, scope: true, text: clip(o[1], 600) });
      } else if (j.type === 'user' && b.type === 'tool_result') {
        lastAt = t; lastKind = 'tool result';
        const s = typeof b.content === 'string' ? b.content : JSON.stringify(b.content || '');
        if (b.is_error && ERR.test(s)) errors.push({ at: t, text: clip(s, 300) });
      } else if (j.type === 'assistant' && b.type === 'text' && String(b.text || '').trim()) {
        reply = { at: t, text: clip(b.text, 1500) }; lastAt = t; lastKind = 'reply';
        if (j.isApiErrorMessage || ERR.test(b.text) && String(b.text).length < 400) errors.push({ at: t, text: clip(b.text, 300) });
      } else if (j.type === 'assistant' && b.type === 'tool_use') {
        lastTool = { at: t, name: b.name }; lastAt = t; lastKind = 'tool call'; toolsSinceReq++;
      } else if (j.type === 'assistant' && b.type === 'thinking') { lastAt = t; lastKind = 'thinking'; }
    }
  }
  const lastReq = requests.filter((r) => !r.scope).pop() || null;
  const active = Date.now() - x.m < 2 * 60e3;
  const answered = !!(reply && lastReq && reply.at >= lastReq.at && lastKind === 'reply');
  let state;
  if (active) state = 'working now';
  else if (lastReq && !reply) state = 'never replied';
  else if (answered) state = 'finished its turn (see lastReply)';
  else if (lastReq && lastKind !== 'reply') state = `interrupted mid-step (last activity: ${lastKind}${lastTool ? ' ' + lastTool.name : ''}) — the editor or the agent panel closed, or it ran out of credits`;
  else state = 'idle';
  return {
    conversation: path.basename(x.f, '.jsonl'), account: x.account, file: x.f, model, updated: local(x.m), state,
    lastRequest: lastReq && { sent: local(lastReq.at), text: lastReq.text },
    originalScope: (requests.find((r) => r.scope) || {}).text || null,
    earlierRequests: requests.filter((r) => !r.scope && r !== lastReq).slice(-3).map((r) => ({ sent: local(r.at), text: clip(r.text, 300) })),
    lastReply: reply && { at: local(reply.at), text: reply.text }, stepsSinceLastRequest: toolsSinceReq,
    lastActivity: local(lastAt), errors: errors.slice(-3).map((e) => ({ at: local(e.at), text: e.text })),
  };
}
async function unrealNow() {
  try { await pt.snap(); } catch {}
  const raw = (slots.raw && slots.raw()) || {}; const ue = arr(raw.ue); const sl = raw.slot || {};
  const eds = [...pt.procs.values()].filter((p) => /^UnrealEditor(-Cmd)?\.exe$/i.test(p.name)).map((p) => {
    const u = ue.find((x) => x.pid === p.pid) || {};
    return { pid: p.pid, project: u.project ? path.basename(String(u.project)).replace(/\.uproject$/i, '') : '(unknown)', headless: /Cmd/i.test(p.name), windowOpen: !!p.win, started: local(p.start - 11644473600000) };
  });
  const h = sl.holder;
  return {
    openEditors: eds,
    slot: h ? { holder: h.owner, project: h.project ? path.basename(String(h.project)) : null, external: !!h.external } : 'free',
    queue: arr(sl.queue).slice(0, 12).map((q, i) => `${i + 1}. ${q.owner} (${q.project ? path.basename(String(q.project)) : '?'})`),
  };
}
async function status(a) {
  const out = {};
  const want = String(a.agent || 'all').toLowerCase();
  if (want === 'all' || want === 'canvas') {
    const files = (await canvasFiles(a.days || 7)).filter((x) => !a.conversation || path.basename(x.f).startsWith(a.conversation)).slice(0, a.limit || 4);
    out.canvasAgents = [];
    for (const x of files) { try { out.canvasAgents.push(await readCanvas(x)); } catch (e) { out.canvasAgents.push({ file: x.f, error: String(e.message || e) }); } }
    if (!files.length) out.canvasAgents = 'No Unreal Canvas agent conversation in the last ' + (a.days || 7) + ' days.';
  }
  if (want === 'all' || want === 'unreal' || want === 'canvas') out.unreal = await unrealNow();
  if (want === 'all' || want === 'delegates') {
    const me = a.me;
    out.delegates = me ? store.state.sessions.filter((s) => s.parentId === me.id).slice(-8).map((s) => {
      const evs = store.readEvents(s.id, 200); const last = evs.slice().reverse().find((e) => e.k === 'result' || e.k === 'text');
      return { title: s.title, status: s.userStopped ? 'stopped by the user' : s.status, lastReport: last ? clip(last.text, 600) : null };
    }) : [];
  }
  out.note = 'Answer the user from this evidence. A request is "sent" only if it appears in that agent\'s conversation (lastRequest / earlierRequests).';
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// agent_send: put a request into the Unreal Canvas agent chat that the editor's Canvas panel shows, with no focus and
// no global input (the user's rule: never SetForegroundWindow, SendKeys, mouse_event or a clipboard paste).
// The panel is an off-screen Chromium page inside the editor (no native window, so UI Automation cannot see its chat
// box). The one background route into it is Chromium's DevTools protocol, which the editor opens on 127.0.0.1 when it
// is started with -cefdebug=<port>. The request is typed into that page's own chat box and its Send button pressed
// inside the page (DOM only, nothing reaches Windows input), then the agent's transcript is checked for it.
const http = require('http');
const { execFile } = require('child_process');

function editorPorts() {
  const cmd = "Get-CimInstance Win32_Process -Filter \"Name='UnrealEditor.exe'\" | ForEach-Object { [string]$_.ProcessId + ' ' + $_.CommandLine }";
  return new Promise((resolve) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd], { windowsHide: true, timeout: 20000 }, (err, out) => {
    const eds = [];
    for (const l of String(out || '').split(/\r?\n/)) {
      const m = /^(\d+)\s+(.*)$/.exec(l.trim()); if (!m) continue;
      const port = (/-cefdebug=(\d+)/i.exec(m[2]) || [])[1];
      eds.push({ pid: +m[1], port: port ? +port : null, project: (/([^"\\/]+)\.uproject/i.exec(m[2]) || [])[1] || null });
    }
    resolve(eds);
  }));
}
function getJson(url, ms = 4000) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, (res) => { let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(e); } }); });
    req.setTimeout(ms, () => req.destroy(new Error('timeout'))); req.on('error', reject);
  });
}
function cdpEval(wsUrl, expression, ms = 20000) {
  return new Promise((resolve, reject) => {
    let ws, done = false;
    const fin = (e, v) => { if (done) return; done = true; clearTimeout(t); try { ws.close(); } catch {} e ? reject(e) : resolve(v); };
    const t = setTimeout(() => fin(new Error('the Canvas page did not answer in time')), ms);
    try { ws = new WebSocket(wsUrl); } catch (e) { return fin(e); }
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    ws.onmessage = (m) => {
      let j; try { j = JSON.parse(String(m.data)); } catch { return; }
      if (j.id !== 1) return;
      if (j.error) return fin(new Error(j.error.message || 'DevTools error'));
      const r = j.result || {};
      if (r.exceptionDetails) return fin(new Error('page script failed: ' + (((r.exceptionDetails.exception || {}).description) || r.exceptionDetails.text)));
      fin(null, (r.result || {}).value);
    };
    ws.onerror = () => fin(new Error('could not connect to the Canvas page'));
    ws.onclose = () => fin(new Error('the Canvas page closed the connection'));
  });
}
// Runs inside the Canvas page. Touches only the chat box the panel shows, and refuses rather than overwrite a draft
// or cut into the user's own typing.
const SEND_JS = async (text, agent, check) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const norm = (s) => String(s || '').toLowerCase().replace(/…$/, '').replace(/\s+/g, ' ').trim();
  const name = (e) => String(e.getAttribute('aria-label') || '').replace(/^Message\s+/, '');
  const vis = (e) => !!(e.offsetWidth || e.offsetHeight || e.getClientRects().length);
  const boxes = [...document.querySelectorAll('[contenteditable="true"][aria-label^="Message "]')].filter(vis);
  if (!boxes.length) return { ok: false, code: 'no-chat', error: 'No agent chat is open in the Unreal Canvas panel (its Agents panel is closed or shows no chat).' };
  let ed = boxes[0];
  if (agent) {
    const a = norm(agent);
    ed = boxes.find((e) => { const n = norm(name(e)); return n && (n.includes(a) || a.startsWith(n)); });
    if (!ed) return { ok: false, code: 'other-chat', error: 'The Canvas panel shows a different agent chat. Not switching the user\'s view.', visible: boxes.map(name) };
  }
  const chat = name(ed);
  if ((ed.textContent || '').trim()) return { ok: false, code: 'draft', chat, error: 'The chat box already holds unsent text (the user\'s draft). Not touching it.' };
  const act = document.activeElement;
  if (document.hasFocus() && act && act !== document.body && (act.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(act.tagName)))
    return { ok: false, code: 'user-typing', chat, error: 'The user is typing in the Canvas panel right now. Try again in a minute.' };
  const scope = ed.closest('form') || ed.parentElement.parentElement || document;
  const busy = !![...scope.querySelectorAll('button')].find((b) => /^(stop|interrupt)/i.test(b.getAttribute('aria-label') || b.title || ''));
  if (check) return { ok: true, check: true, chat, busy, chats: boxes.map(name) };
  const back = () => { try { if (act && act !== document.body && act.focus) act.focus(); else ed.blur(); } catch {} };
  ed.focus();
  document.execCommand('insertText', false, text);
  await sleep(300);
  const btn = scope.querySelector('button[aria-label="Send"]') || scope.querySelector('button[type="submit"]');
  if (!btn || btn.disabled) {
    ed.focus(); document.execCommand('selectAll'); document.execCommand('delete'); back();
    return { ok: false, code: 'cannot-send', chat, busy, error: 'The chat\'s Send button is ' + (btn ? 'disabled' : 'missing') + ' (the agent may be disconnected or busy).' };
  }
  btn.click();
  for (let i = 0; i < 20 && (ed.textContent || '').trim(); i++) await sleep(150);
  // While the agent works the panel shows "Stop agent" instead of Send; a request sent then waits in the chat box and
  // goes in when the current step ends (the panel's own queue: clearing it would drop the request).
  if ((ed.textContent || '').trim() && busy) { back(); return { ok: true, chat, busy, queued: true }; }
  for (let i = 0; i < 20 && (ed.textContent || '').trim(); i++) await sleep(150);
  const left = (ed.textContent || '').trim();
  if (left && left === text.trim()) { ed.focus(); document.execCommand('selectAll'); document.execCommand('delete'); }
  back();
  return left ? { ok: false, code: 'not-taken', chat, error: 'Send was pressed but the panel did not take the request (removed it from the chat box again).' } : { ok: true, chat, busy };
};

async function pages(port) {
  const list = await getJson(`http://127.0.0.1:${port}/json/list`);
  return (Array.isArray(list) ? list : []).filter((p) => p.type === 'page' && /^Unreal Canvas$/i.test(String(p.title || '').trim()) && /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]):\d+\//i.test(p.url || '') && p.webSocketDebuggerUrl);
}
// The request is delivered only once it shows up in the agent's own transcript.
async function confirm(text, since, ms = 30000) {
  const needle = JSON.stringify(text.slice(0, 120)).slice(1, -1);
  const end = Date.now() + ms;
  while (Date.now() < end) {
    for (const x of (await canvasFiles(1)).filter((x) => x.m >= since - 2000).slice(0, 6)) {
      try {
        const fh = await fsp.open(x.f, 'r'); let s;
        try { const n = Math.min(x.size, 4 << 20); const b = Buffer.alloc(n); await fh.read(b, 0, n, x.size - n); s = b.toString('utf8'); } finally { await fh.close(); }
        if (s.includes(needle)) return { conversation: path.basename(x.f, '.jsonl'), account: x.account, file: x.f };
      } catch {}
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  return null;
}
async function send(a) {
  const text = String(a.text || '').trim();
  if (!text && !a.check) return { ok: false, error: 'text is empty' };
  let targets;
  const envPort = +process.env.CLAUDEHUB_CANVAS_DEVTOOLS || 0; // a Canvas page outside the editor (tests, web mode)
  if (a.port || envPort) targets = [{ port: +a.port || envPort }];
  else {
    const eds = await editorPorts();
    if (!eds.length) return { ok: false, code: 'no-editor', error: 'No Unreal editor is open, so there is no Canvas panel to send to. Nothing was sent.' };
    targets = eds.filter((e) => e.port);
    if (!targets.length) return { ok: false, code: 'no-debug-port', editors: eds.map((e) => ({ pid: e.pid, project: e.project })), error: 'The open Unreal editor was started without -cefdebug=<port>, so its Canvas panel cannot be reached without taking focus or typing into the desktop. Nothing was sent. Tell the user; do not fall back to clicking or pasting into the editor.' };
  }
  const tried = [];
  for (const t of targets) {
    let ps; try { ps = await pages(t.port); } catch (e) { tried.push({ port: t.port, error: 'DevTools not reachable: ' + (e.message || e) }); continue; }
    if (!ps.length) { tried.push({ port: t.port, project: t.project, error: 'no Unreal Canvas page (the Canvas panel is not open in this editor)' }); continue; }
    for (const p of ps) {
      const since = Date.now(); let r;
      try { r = await cdpEval(p.webSocketDebuggerUrl, `(${SEND_JS.toString()})(${JSON.stringify(text)}, ${JSON.stringify(String(a.agent || ''))}, ${a.check ? 'true' : 'false'})`); }
      catch (e) { tried.push({ port: t.port, page: p.url, error: String(e.message || e) }); continue; }
      if (r && r.ok && r.check) return { ok: true, check: true, canSendNow: true, chat: r.chat, agentBusy: !!r.busy, editor: t.project || null, devtoolsPort: t.port, note: 'Nothing was sent (check only).' + (r.busy ? ' The agent is working: a request now would wait in the panel until its current step ends.' : '') };
      if (!r || !r.ok) { tried.push(Object.assign({ port: t.port, project: t.project }, r || { error: 'no answer from the page' })); if (r && /draft|user-typing|cannot-send|not-taken/.test(r.code)) break; continue; }
      const got = a.confirm === false ? null : await confirm(text, since, (a.waitSeconds || 30) * 1000);
      return {
        ok: true, chat: r.chat, editor: t.project || null, agentWasBusy: !!r.busy, queued: !!r.queued,
        delivered: got ? Object.assign({ at: local(Date.now()) }, got) : null,
        note: got ? 'The request is in the Canvas agent\'s conversation. Use agent_status with this conversation id to follow it.'
          : r.queued ? 'The agent was busy: the request waits in the panel\'s chat box and goes in when its current step ends. Check agent_status later before saying it was delivered.'
            : 'The panel took the request (its chat box emptied) but it is not in a transcript yet. Check agent_status in a minute before saying it was delivered.',
      };
    }
  }
  return { ok: false, error: 'Nothing was sent.', tried };
}

module.exports = { status, send, canvasFiles, readCanvas, SEND_JS };
