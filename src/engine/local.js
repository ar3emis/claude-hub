'use strict';
// The local brain (2026-12-17): a language model that runs on this PC through the Ollama install that is already
// here. Nothing is downloaded and nothing leaves the machine. It does three jobs, all optional (Settings > Local brain):
//   1. Oversee: every few minutes it reads the end of each stopped chat and decides to resume it (with a concrete
//      message), leave it, call it done or say the user is needed. Cheap structured calls, no quota used.
//   2. Plan: turns a goal into steps (palette: "Plan with the local model").
//   3. Work when every Claude account is out: the same Claude Code CLI the hub always runs, pointed at the local model
//      (Ollama speaks the Anthropic API). The chat gets a fresh local session, seeded with a digest of the chat, and the
//      next real turn is told what the local model did.
// It never runs at sign-in. Ollama is only started when the brain is on and something needs it; the model unloads
// itself a few minutes after the last call so the GPU goes back to Unreal.
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process'), { execFile } = require('./off');
const store = require('./store');

const DEF = { on: true, url: 'http://127.0.0.1:11434', model: 'auto', workModel: 'auto', where: 'auto', overseer: true, fallback: false };
const cfg = () => Object.assign({}, DEF, (store.state.settings || {}).local || {});
const LOG = [];
const log = (what, extra) => { LOG.push(Object.assign({ at: new Date().toISOString(), what }, extra || {})); if (LOG.length > 80) LOG.shift(); };

// Best first; the first installed one wins. Measured on this PC (RTX 4080 SUPER shared with Unreal, 2026-12-17):
// qwen3.5:9b needs 6 GB of graphics memory, answers structured (JSON) questions correctly and calls tools, so it is the
// brain. gpt-oss:20b gave broken JSON under a schema, so it is only a last resort there. For the worker (Claude Code on
// a local model) the mixture-of-experts models are the strong ones that stay usable from RAM: they activate ~3B
// parameters per token.
const BRAIN = ['qwen3.5:9b', 'qwen3:8b', 'qwen3.5:4b', 'gemma4:e4b', 'mistral:7b', 'gpt-oss:20b'];
// Prefer fast models that fit in GPU VRAM so local turns finish in seconds instead of timing out on CPU.
const WORK = ['qwen3.5:9b', 'qwen3:8b', 'qwen3.5:4b', 'mistral:7b', 'qwen3-coder:30b', 'gpt-oss:20b'];

// ---------- the Ollama client ----------
function call(p, body, o = {}) {
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(cfg().url + p); } catch (e) { return reject(e); }
    const data = body ? JSON.stringify(body) : null;
    const rq = http.request({ hostname: u.hostname, port: u.port || 80, path: u.pathname, method: o.method || (data ? 'POST' : 'GET'), timeout: o.timeout || 120000,
      headers: data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {} }, (res) => {
      let b = ''; res.setEncoding('utf8'); res.on('data', (d) => (b += d));
      res.on('end', () => { let j = null; try { j = JSON.parse(b); } catch {} if (res.statusCode >= 400) return reject(Object.assign(new Error((j && j.error) || `HTTP ${res.statusCode}`), { status: res.statusCode })); j ? resolve(j) : reject(new Error('unreadable reply: ' + b.slice(0, 100))); });
    });
    rq.on('timeout', () => rq.destroy(new Error('timed out')));
    rq.on('error', reject);
    if (data) rq.write(data);
    rq.end();
  });
}
const ollamaExe = () => {
  const c = [path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe'), 'C:\\Program Files\\Ollama\\ollama.exe'];
  for (const f of c) if (fs.existsSync(f)) return f;
  for (const d of (process.env.PATH || '').split(path.delimiter)) { const f = path.join(d, 'ollama.exe'); if (d && fs.existsSync(f)) return f; }
  return null;
};
let starting = null;
async function up() { try { await call('/api/version', null, { timeout: 2500 }); return true; } catch { return false; } }
async function ensureServer() {
  if (await up()) return true;
  if (starting) return starting;
  const exe = ollamaExe(); if (!exe) return false;
  starting = (async () => {
    try { const p = spawn(exe, ['serve'], { windowsHide: true, detached: true, stdio: 'ignore' }); p.unref(); log('started Ollama (it was not running)'); } catch { return false; }
    for (let i = 0; i < 40; i++) { await new Promise((r) => setTimeout(r, 500)); if (await up()) return true; }
    return false;
  })().finally(() => { starting = null; });
  return starting;
}
let tagCache = null;
async function models(force) {
  if (!force && tagCache && Date.now() - tagCache.at < 30e3) return tagCache.list;
  const r = await call('/api/tags', null, { timeout: 8000 });
  tagCache = { at: Date.now(), list: (r.models || []).filter((m) => !/:cloud$/.test(m.name) && !/^hub-local/.test(m.name)).map((m) => ({ name: m.name, gb: Math.round(m.size / 1e8) / 10 })) };
  return tagCache.list;
}
// Free graphics memory (MB); null when it cannot be read.
let vramCache = { at: 0, v: null };
function freeVram() {
  if (Date.now() - vramCache.at < 15e3) return Promise.resolve(vramCache.v);
  return new Promise((resolve) => execFile('nvidia-smi', ['--query-gpu=memory.free', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 6000 }, (err, out) => {
    const v = err ? null : parseInt(String(out).trim().split(/\r?\n/)[0], 10); vramCache = { at: Date.now(), v: Number.isFinite(v) ? v : null }; resolve(vramCache.v);
  }));
}
async function pick(kind, list) {
  const c = cfg(), want = kind === 'work' ? c.workModel : c.model;
  if (want && want !== 'auto' && list.some((m) => m.name === want)) return want;
  const order = kind === 'work' ? WORK : BRAIN;
  if (c.where !== 'cpu') {
    const free = await freeVram();
    if (free != null) {
      const fits = order.find((n) => { const m = list.find((x) => x.name === n); return m && free >= m.gb * 1024 + 1024; });
      if (fits) return fits;
    }
  }
  return order.find((n) => list.some((m) => m.name === n)) || (list[0] && list[0].name) || null;
}
// GPU when the model fits in what is free (with some room for Unreal and the desktop), otherwise from RAM.
async function placement(model, list) {
  const w = cfg().where; if (w === 'gpu') return { gpu: true }; if (w === 'cpu') return { gpu: false };
  const m = list.find((x) => x.name === model), free = await freeVram();
  return { gpu: !!(m && free != null && free >= m.gb * 1024 + 1024), free };
}
const thinkFor = (m) => (/^gpt-oss/.test(m) ? 'low' : false);

// Is Unreal rendering or recording? (2026-12-24: the overseer judged a night's worth of stopped chats while a film recorded
// and took most of the graphics card: under 1 picture a second instead of 8. Ollama reads prompts on the card even when the
// model itself sits in RAM, so only waiting helps.) A headless job counts, and an editor that renders or is driven by a script.
const SLOT = path.join(process.env.CLAUDEHUB_SLOTDIR || path.join(os.homedir(), '.claude', 'tools', 'workboard'), 'state');
function rendering() {
  const read = (f) => { try { return JSON.parse(fs.readFileSync(path.join(SLOT, f), 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } };
  const h = (read('unreal-slot.json') || {}).holder; if (!h || !h.pid) return false;
  try { process.kill(h.pid, 0); } catch (e) { if (e.code !== 'EPERM') return false; }
  if ([h, ...[].concat(h.members || [])].some((m) => m && m.mode === 'headless')) return true;
  const w = [].concat((read('slot-watchdog.json') || {}).unreal || []).find((x) => x && x.pid === h.pid);
  return !!(w && (w.rendering || w.script));
}
// The model the Hub loaded leaves memory at once when a render has started; it would stay for minutes otherwise.
let loaded = null;
async function yieldGpu() {
  if (!loaded || busy || !rendering()) return false;
  const m = loaded; loaded = null;
  await one(() => call('/api/generate', { model: m, keep_alive: 0 }, { timeout: 20000 })).catch(() => {});
  log('unloaded ' + m + ': Unreal is rendering'); return true;
}

// One model call at a time: the GPU/CPU is shared with real work.
let chain = Promise.resolve();
const one = (fn) => { const p = chain.then(fn, fn); chain = p.catch(() => {}); return p; };
let last = null;

async function chat(messages, o = {}) {
  if (!cfg().on && !o.force) throw new Error('the local brain is off');
  if (!(await ensureServer())) throw new Error('Ollama is not installed or would not start');
  return one(async () => {
    const film = rendering();
    if (film && o.background) throw Object.assign(new Error('Unreal is rendering'), { later: true });
    const list = await models(); const model = o.model || (await pick(o.kind || 'brain', list)); if (!model) throw new Error('no local model is installed');
    const pl = await placement(model, list);
    const body = { model, messages, stream: false, think: thinkFor(model), keep_alive: film ? 0 : o.keepAlive || '6m',
      options: Object.assign({ temperature: 0, num_ctx: o.ctx || 8192 }, pl.gpu ? {} : { num_gpu: 0, num_thread: 6 }) };
    if (o.format) body.format = o.format;
    if (o.tools) body.tools = o.tools;
    const t = Date.now(); let r;
    try { r = await call('/api/chat', body, { timeout: o.timeout || 300000 }); }
    catch (e) { if (e.status === 400 && /think/i.test(e.message)) { delete body.think; r = await call('/api/chat', body, { timeout: o.timeout || 300000 }); } else throw e; }
    loaded = film ? null : model;
    const ms = Date.now() - t, tps = r.eval_count && r.eval_duration ? Math.round((r.eval_count / (r.eval_duration / 1e9)) * 10) / 10 : null;
    last = { at: Date.now(), model, ms, tps, gpu: pl.gpu };
    return { text: (r.message && r.message.content) || '', tools: (r.message && r.message.tool_calls) || [], model, ms, tps, gpu: pl.gpu };
  });
}
async function json(system, user, schema, o = {}) {
  const r = await chat([{ role: 'system', content: system }, { role: 'user', content: user }], Object.assign({ format: schema }, o));
  let j; try { j = JSON.parse(r.text); } catch { throw new Error('the model did not answer in JSON: ' + r.text.slice(0, 100)); }
  return Object.assign(j, { _model: r.model, _ms: r.ms });
}

// ---------- 1. overseer ----------
const DECIDE = { type: 'object', properties: { action: { type: 'string', enum: ['resume', 'leave', 'done', 'ask_user'] }, message: { type: 'string' }, why: { type: 'string' } }, required: ['action', 'message', 'why'] };
const DECIDE_SYS = `You supervise coding chats for a busy user. Each chat is a Claude Code session working on a task. You see the original request and the last steps of ONE chat that is not running now. Decide:
- resume: the task is clearly unfinished and nothing needs the user: it stopped because of a usage limit or rate limit (the hub only resumes when an account has room again, so a limit is NEVER a reason to ask the user), an API error such as 529 overloaded or a network error, a crash, a restart, an error or a failed tool, or it said it would continue, retry or check back later. "message" = one short, concrete instruction telling the chat to continue from where it stopped (name the blocker you can see).
- done: the task is finished, or the last message reports it complete.
- ask_user: the chat asks the user a question, needs a decision, a password, an approval or a file only the user has.
- leave: unclear, risky, or waiting on something outside the chat: the Unreal slot being held by another project, another chat, a render or download that is still running. A chat that says it will wait for such a thing is waiting, not stopped: leave it.
When unsure, choose leave. Never invent new work. Answer with JSON only.`;
const clip = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n) + '…' : t; };
function digest(s, n = 40) {
  const evs = store.readEvents(s.id, 400).filter((e) => !e.parent);
  const first = evs.find((e) => e.k === 'user');
  const rows = [];
  for (const e of evs.slice(-n)) {
    if (e.k === 'user') rows.push('[user] ' + clip(e.text, 500));
    else if (e.k === 'text' || e.k === 'result') rows.push('[claude] ' + clip(e.text, 600));
    else if (e.k === 'tool') rows.push('[tool] ' + e.name + ' ' + clip(e.input && (e.input.command || e.input.file_path || e.input.pattern || e.input.description || JSON.stringify(e.input)), 100));
    else if (e.k === 'error' || e.k === 'notice') rows.push(`[${e.k}] ` + clip(e.text, 300));
  }
  return { first: first ? clip(first.text, 700) : '', rows: rows.slice(-14), asText: () => `Original request: ${first ? clip(first.text, 700) : '(none)'}\n\nLast steps:\n${rows.slice(-14).join('\n')}` };
}
const DAY = 864e5;
function candidates(runner) {
  const now = Date.now();
  return store.state.sessions.filter((s) => {
    if ((s.kind || 'chat') !== 'chat' || s.role === 'manager' || s.role === 'github' || !s.started || s.mirror) return false;
    if (runner.procs.has(s.id) || s.status === 'running' || (s.queue || []).length) return false;
    if (s.userStopped || s.paused || s.autoDone || s.autoAsks || s.asking || s.bgPending || s.priority) return false; // the rules in runner.js own those
    const end = s.turnEndAt || 0; if (!end || now - end < 4 * 60e3 || now - end > (s.brainWait === end ? 36 : 12) * 3600e3) return false; // one that had to wait for a render is still judged after it
    if (s.brainSeen === end) return false; // already judged this stop
    if ((s.brainPokes || []).filter((t) => now - t < 12 * 3600e3).length >= 2) return false;
    return true;
  }).sort((a, b) => (b.turnEndAt || 0) - (a.turnEndAt || 0));
}
let busy = false;
async function oversee(runner, o = {}) {
  const c = cfg(); if (busy || !c.on || !c.overseer || process.env.CLAUDEHUB_SELFTEST && !o.test) return [];
  if (require('./nighthold').active()) return [];
  if (rendering()) { // nobody waits for this: later
    const w = candidates(runner).filter((s) => s.brainWait !== s.turnEndAt);
    if (w.length) { for (const s of w) s.brainWait = s.turnEndAt; store.save(); log(`${w.length} stopped chat${w.length > 1 ? 's wait' : ' waits'}: Unreal is rendering`); }
    return [];
  }
  busy = true; const out = [];
  try {
    for (const s of candidates(runner).slice(0, o.max || 3)) {
      const end = s.turnEndAt; s.brainSeen = end; store.save();
      const d = digest(s);
      if (/BLOCKED \(Unreal slot\)/.test(d.rows.join('\n'))) { log('left alone (waiting for the Unreal slot, its autopilot handles it)', { chat: s.title }); continue; }
      let v; try { v = await json(DECIDE_SYS, `Chat: "${s.title}"\nStatus: ${s.status}, stopped ${Math.round((Date.now() - end) / 60e3)} min ago.\n\n${d.asText()}`, DECIDE, { background: true }); }
      catch (e) { if (e.later) { delete s.brainSeen; s.brainWait = end; store.save(); break; } log('could not judge: ' + e.message, { chat: s.title }); break; }
      const rec = { chat: s.title, sid: s.id, action: v.action, why: clip(v.why, 200), model: v._model, ms: v._ms }; log('judged', rec); out.push(rec);
      if (v.action === 'done') { s.autoDone = true; store.save(); continue; }
      if (v.action === 'ask_user') { s.autoAsks = true; store.save(); continue; }
      if (v.action !== 'resume' || !String(v.message || '').trim()) continue;
      const msg = clip(v.message, 600);
      if (o.dry) continue;
      const route = runner.routeFor(s, msg);
      if (!route || ((route.blocked || route.lowHeadroom) && !route.local)) { log('wanted to resume but no account has room', { chat: s.title }); continue; }
      s.brainPokes = [...(s.brainPokes || []).filter((t) => Date.now() - t < DAY), Date.now()]; s.autoWoke = true; store.save();
      runner.emitEv(s.id, { k: 'notice', text: `Continued by the local brain (${v._model}): ${clip(v.why, 160)}` });
      runner.send(s.id, `Claude Hub (local brain): ${msg}`, { silentUser: true, auto: true, by: 'Local brain', from: 'Local brain' }).catch(() => {});
    }
  } finally { busy = false; }
  return out;
}

// ---------- 2. planner ----------
const PLAN = { type: 'object', properties: { title: { type: 'string' }, steps: { type: 'array', items: { type: 'object', properties: { title: { type: 'string' }, detail: { type: 'string' }, needs_unreal: { type: 'boolean' } }, required: ['title', 'detail', 'needs_unreal'] } } }, required: ['title', 'steps'] };
async function plan(goal, ctx) {
  const r = await json('You plan work for a developer who uses Claude Code chats. Turn the goal into at most 7 concrete, ordered steps, each doable in one chat turn. "detail" is one sentence saying exactly what to do and how to know it is done. Mark needs_unreal only for steps that must open Unreal Engine. Answer with JSON only.', `Goal: ${clip(goal, 1500)}${ctx ? '\n\nContext: ' + clip(ctx, 1500) : ''}`, PLAN, { force: true });
  return { title: r.title, steps: (r.steps || []).slice(0, 7), model: r._model, ms: r._ms };
}

// ---------- 3. worker: Claude Code on the local model when every account is out ----------
const ACCOUNT = { id: 'local', label: 'Local model', color: '#8b92a5', enabled: true, signedIn: true, local: true, get configDir() { return path.join(store.DIR, 'local-claude'); } };
const ALIAS = 'hub-local';
let aliasKey = null;
// An Ollama alias of the chosen model with a context window big enough for Claude Code (its own prompt is ~15k tokens).
// It shares the model's weights: nothing is downloaded or copied.
async function ensureAlias() {
  if (!(await ensureServer())) throw new Error('Ollama is not available');
  const list = await models(true); const base = await pick('work', list); if (!base) throw new Error('no local model is installed');
  let have = false; try { await call('/api/show', { model: ALIAS }, { timeout: 8000 }); have = true; } catch {}
  const pl = await placement(base, list), ctx = pl.gpu ? 16384 : 8192, threads = Math.max(6, Math.min(12, (os.cpus().length || 8) - 2));
  const key = `${base}|${pl.gpu ? 'gpu' : 'ram'}|${ctx}`;
  if (have && aliasKey === key) return ALIAS;
  await call('/api/create', { model: ALIAS, from: base, parameters: Object.assign({ num_ctx: ctx }, pl.gpu ? {} : { num_gpu: 0, num_thread: threads }), stream: false }, { timeout: 120000 });
  aliasKey = key; tagCache = null; log(`prepared the local worker (${base}, ${pl.gpu ? 'graphics card' : 'RAM'}, ${Math.round(ctx / 1024)}k context)`);
  return ALIAS;
}
// Is the local worker usable for a turn right now? (cheap and synchronous: set by status refreshes)
const state = { reachable: false, models: [], at: 0 };
function workerReady() { const c = cfg(); return !!(c.on && c.fallback && state.reachable && state.models.length); }
function env() { return { ANTHROPIC_BASE_URL: cfg().url, ANTHROPIC_AUTH_TOKEN: 'ollama', ANTHROPIC_API_KEY: '', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1', DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_ATTRIBUTION_HEADER: '0' }; }
const NOTE = 'You are a coding agent running on a small local model because every Claude account is out of quota. Work in the current folder with your tools (Bash, Read, Edit, Write, Glob, Grep), step by step. Keep answers short and say plainly when something is beyond you. End with a 2-4 line report of what you did and what is left, so the next session can carry on.';
function seed(s, prompt) {
  const d = digest(s, 30);
  return `Claude Hub: this chat was running on a Claude account that is out of quota, so you are continuing it. What happened so far:\n\nOriginal request: ${d.first || '(none)'}\n\nLast steps:\n${d.rows.join('\n')}\n\nNow the user (or Claude Hub) says:\n${prompt}`;
}
// What the next real turn is told about the local model's work.
function noteFor(s) { const n = s.localNote; if (!n) return ''; delete s.localNote; return `[Claude Hub: while no Claude account had quota, a local model (${n.model}) worked on this chat. Its report: ${n.text}]\n\n`; }
function route(model) {
  return { tier: 'local', local: true, model, account: ACCOUNT, score: 0, reasons: ['every Claude account is out of quota: running on the local model'], avail: 0, ranked: [] };
}

// ---------- status, test, timers ----------
async function refresh() {
  const c = cfg(); const o = { on: c.on, url: c.url, reachable: false, models: [], model: null, workModel: null, installed: !!ollamaExe() };
  try { o.reachable = await up(); if (o.reachable) { o.models = await models(true); o.model = await pick('brain', o.models); o.workModel = await pick('work', o.models); } } catch {}
  state.reachable = o.reachable; state.models = o.models; state.at = Date.now();
  return o;
}
async function status() {
  const o = await refresh(); const c = cfg();
  return Object.assign(o, { overseer: c.overseer, fallback: c.fallback, where: c.where, cfgModel: c.model, cfgWorkModel: c.workModel, last, freeVramMb: await freeVram(), log: LOG.slice(-14) });
}
function set(patch) {
  const c = cfg(); const next = Object.assign({}, (store.state.settings || {}).local || {});
  for (const k of ['on', 'overseer', 'fallback']) if (patch && k in patch) next[k] = !!patch[k];
  for (const k of ['model', 'workModel', 'where']) if (patch && typeof patch[k] === 'string') next[k] = patch[k];
  store.state.settings.local = Object.assign({}, c, next); store.save();
  if (cfg().on) refresh().catch(() => {});
  return status();
}
async function test() {
  const t = Date.now();
  try {
    const v = await json(DECIDE_SYS, 'Chat: "Render the trailer"\nStatus: error, stopped 30 min ago.\n\nOriginal request: Render a 20 second trailer and export it to out/trailer.mp4.\n\nLast steps:\n[tool] Bash ffmpeg -i caps.webm out/trailer.mp4\n[error] API Error: usage limit reached, resets at 9:00 pm', DECIDE, { force: true });
    return { ok: true, model: v._model, ms: v._ms, total: Date.now() - t, decided: v.action, why: v.why, last };
  } catch (e) { return { ok: false, error: e.message }; }
}
let timer = null, runnerRef = null;
function start(runner) {
  runnerRef = runner; if (timer) return;
  timer = setInterval(() => { if (cfg().on) { refresh().catch(() => {}); oversee(runnerRef).catch(() => {}); } }, 5 * 60e3);
  setInterval(() => yieldGpu().catch(() => {}), 20e3);
  setTimeout(() => { if (cfg().on) refresh().catch(() => {}); }, 15e3);
}

module.exports = { rendering, yieldGpu, ACCOUNT, ALIAS, cfg, status, set, test, plan, oversee, candidates, digest, start, refresh, workerReady, ensureAlias, env, seed, noteFor, route, pick, models, NOTE, ensureServer, chat, json, log };
