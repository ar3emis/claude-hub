'use strict';
// Accounts for the other AIs (2026-12-21), each through the app that already holds the sign-in:
//   GPT    - the Codex app (its CLI). Any number of ChatGPT accounts: each gets its own Codex home and a device-code sign-in.
//   Gemini - the Antigravity app (its `agy` CLI). The account is the Antigravity sign-in on this PC; "Add" opens the app.
//   Cursor - the Cursor CLI sign-in.
// Chat turns and pictures use the first ready account of an AI and move to the next one when it hits its limit.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process'), { execFile } = require('./off');
const store = require('./store');

const HOME = os.homedir();
const LOCAL = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const isFile = (p) => { try { return !!p && fs.statSync(p).isFile(); } catch { return false; } };
const newestDir = (dir, file) => { let best = null, t0 = 0; try { for (const d of fs.readdirSync(dir)) { const p = path.join(dir, d, file); try { const t = fs.statSync(p).mtimeMs; if (t > t0) { best = p; t0 = t; } } catch {} } } catch {} return best; };
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

const META = {
  codex: { name: 'GPT', color: '#10a37f', via: 'Codex app', login: true, loginText: 'Sign in with ChatGPT', images: true },
  gemini: { name: 'Gemini', color: '#4f8df5', via: 'Antigravity app', login: false, openApp: true, openText: 'Sign in through Antigravity', images: true },
  cursor: { name: 'Cursor', color: '#8a8f98', via: 'Cursor', login: true, loginText: 'Sign in to Cursor', images: false },
};
const PROVIDERS = Object.keys(META);

const codexExe = () => [process.env.CLAUDEHUB_CODEX, newestDir(path.join(LOCAL, 'OpenAI', 'Codex', 'bin'), 'codex.exe'), path.join(LOCAL, 'OpenAI', 'Codex', 'bin', 'codex.exe')].find(isFile) || null;
const AGY = path.join(HOME, '.gemini', 'bin', 'agy.exe');
const ANTIGRAVITY_APP = path.join(LOCAL, 'Programs', 'antigravity', 'Antigravity.exe');

const list = () => { const s = store.state.settings; if (!Array.isArray(s.extAccounts)) s.extAccounts = []; return s.extAccounts; };
const get = (id) => list().find((a) => a.id === id);
const ofProvider = (p) => list().filter((a) => a.provider === p);

// ---- how much of its plan an account has used (shown like the Claude accounts) -------------------------------------
// GPT: the Codex app's own server answers it (it uses its sign-in itself; no token is read here). Gemini: `agy usage`.
const win = (used, at) => ({ pct: Math.max(0, Math.min(100, Math.round(used))), resetsAt: at || 0 });
function codexUsage(r) {
  const l = r && r.rateLimits; if (!l) return null;
  const u = { plan: l.planType || '' };
  for (const w of [l.primary, l.secondary]) if (w) u[w.windowDurationMins <= 600 ? 'five' : 'week'] = win(w.usedPercent, w.resetsAt * 1000);
  return u.five || u.week ? u : null;
}
function agyUsage(text) {
  const rows = [...String(text).matchAll(/^(.*?)[ \t]+(Weekly|Five Hour) Limit Remaining[ \t]+(\d+)%[ \t]+(\S+)/gim)];
  if (!rows.length) return null;
  const mine = rows.filter((m) => /gemini/i.test(m[1])); const u = {};
  for (const m of mine.length ? mine : rows) u[/week/i.test(m[2]) ? 'week' : 'five'] = win(100 - +m[3], Date.parse(m[4]) || 0);
  return u;
}
const quotas = new Map(); // account id -> { at, usage }
function codexQuota(a) {
  const c = quotas.get(a.id) || { at: 0, usage: null };
  const exe = codexExe();
  if (Date.now() - c.at < 5 * 60e3 || !exe || process.env.CLAUDEHUB_SELFTEST) return c.usage;
  c.at = Date.now(); quotas.set(a.id, c);
  const e = Object.assign({}, process.env, env(a));
  for (const k of Object.keys(e)) if (/^(CLAUDECODE|CLAUDE_CODE_|ANTHROPIC_)/.test(k)) delete e[k];
  let p; try { p = spawn(exe, ['app-server'], { env: e, windowsHide: true, cwd: os.tmpdir() }); } catch { return c.usage; }
  const send = (o) => { try { p.stdin.write(JSON.stringify(o) + '\n'); } catch {} };
  const done = () => { clearTimeout(timer); try { p.kill(); } catch {} };
  const timer = setTimeout(done, 60000);
  let buf = '';
  p.on('error', done); p.stdin.on('error', () => {});
  p.stdout.on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      let m; try { m = JSON.parse(buf.slice(0, i)); } catch {} buf = buf.slice(i + 1);
      if (!m) continue;
      if (m.id === 1) { send({ method: 'initialized' }); send({ id: 2, method: 'account/rateLimits/read' }); }
      if (m.id === 2) { const u = codexUsage(m.result); if (u) { c.usage = u; emit(); } done(); }
    }
  });
  send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'claude-hub', title: 'Claude Hub', version: '1' } } });
  return c.usage;
}
function usageOf(a) { return !signedIn(a) ? null : a.provider === 'codex' ? codexQuota(a) : a.provider === 'gemini' ? agyProbe().usage || null : null; }

// ---- is this account signed in? (cheap, cached for the CLIs that need a process to answer) ----
const cache = { gemini: { at: 0, ok: false, resets: 0, limited: false }, cursor: { at: 0, ok: false } };
function agyProbe() {
  const c = cache.gemini; if (Date.now() - c.at < 5 * 60e3 || !isFile(AGY)) return c;
  c.at = Date.now();
  execFile(AGY, ['usage'], { windowsHide: true, timeout: 40000, cwd: os.tmpdir() }, (e, out, errOut) => {
    const t = String(out || '') + String(errOut || '');
    c.ok = /Limit Remaining|Weekly Limit/i.test(t);
    c.usage = agyUsage(t);
    // Weekly and five-hour limits: out when any is at 0%; it is back when the last of those resets
    const out0 = [...t.matchAll(/Limit Remaining\s+(\d+)%\s+(\S+)/gi)].filter((m) => +m[1] <= 0);
    c.limited = out0.length > 0; c.resets = c.limited ? Math.max(0, ...out0.map((m) => Date.parse(m[2]) || 0)) : 0;
    emit();
  });
  return c;
}
function cursorProbe() {
  const c = cache.cursor; if (Date.now() - c.at < 10 * 60e3) return c;
  c.at = Date.now();
  const f = require('./providers').P.cursor.find();
  if (f) execFile(f.exe, [...f.pre, 'status'], { windowsHide: true, timeout: 40000 }, (e, out) => { const t = String(out || ''); c.ok = !/not logged in/i.test(t) && /logged in|signed in|@/i.test(t); c.email = (/([^\s]+@[^\s]+)/.exec(t) || [])[1] || ''; emit(); });
  return c;
}
function signedIn(a) {
  if (a.provider === 'codex') { const j = readJson(path.join(a.home || path.join(HOME, '.codex'), 'auth.json')); return !!(j && j.tokens && (j.tokens.access_token || j.tokens.refresh_token)); }
  if (a.provider === 'gemini') return agyProbe().ok;
  if (a.provider === 'cursor') return cursorProbe().ok;
  return false;
}
// "resets 2026-12-21T12:46:36Z" in Antigravity's usage text -> a time; otherwise an hour from now.
const resetFrom = (t) => { const m = /(\d{4}-\d\d-\d\dT[\d:]+Z)/.exec(String(t || '')); const d = m && Date.parse(m[1]); return d && d > Date.now() ? d : Date.now() + 60 * 60e3; };

// Env for running that AI's CLI as this account.
function env(a) { return a && a.provider === 'codex' && a.home ? { CODEX_HOME: a.home } : a && a.provider === 'cursor' && a.home ? { CURSOR_CONFIG_DIR: a.home } : {}; }
function cooling(a) {
  if (a.cooldownUntil > Date.now()) return a.cooldownUntil;
  if (a.provider === 'gemini') { const c = agyProbe(); if (c.limited && c.resets > Date.now()) return c.resets; }
  return 0;
}
const usable = (a) => a.enabled !== false && signedIn(a) && !cooling(a);
function pickFor(provider, skip = []) { return ofProvider(provider).filter((a) => !skip.includes(a.id) && usable(a))[0] || null; }

// The sign-ins already on this PC show up as accounts by themselves, once. Accounts of earlier versions of this panel
// (Grok, API keys, and placeholders that were created before their sign-in finished) are dropped.
function detect() {
  const s = store.state.settings; const seen = (s.extSeen = s.extSeen || {}); let changed = false;
  const before = list().length;
  s.extAccounts = list().filter((a) => {
    const keep = META[a.provider] && a.mode !== 'key' && !(a.mode === 'login' && !signedIn(a));
    if (!keep && a.home && a.home.startsWith(path.join(store.DIR, 'ext-accounts'))) { try { fs.rmSync(a.home, { recursive: true, force: true }); } catch {} }
    return keep;
  });
  if (s.extAccounts.length !== before) changed = true;
  const add = (o) => { list().push(Object.assign({ id: store.uid(), enabled: true, added: Date.now() }, o)); changed = true; };
  if (!seen.codex && signedIn({ provider: 'codex' })) { seen.codex = 1; add({ provider: 'codex', label: codexEmail(null) || 'ChatGPT (Codex app)', home: null, mode: 'default' }); }
  if (!seen.agy && isFile(AGY) && agyProbe().ok) { seen.agy = 1; add({ provider: 'gemini', label: 'Antigravity', mode: 'default' }); }
  if (!seen.cursor2 && cursorProbe().ok) { seen.cursor2 = 1; add({ provider: 'cursor', label: cache.cursor.email || 'Cursor', home: null, mode: 'default' }); }
  // the Codex app's own account is named by its email once that is known
  for (const a of ofProvider('codex')) if (a.mode === 'default' && a.label === 'ChatGPT (Codex app)') { const e = codexEmail(null); if (e) { a.label = e; changed = true; } }
  try { for (const d of fs.readdirSync(path.join(store.DIR, 'ext-accounts'))) { const full = path.join(store.DIR, 'ext-accounts', d); if (!list().some((a) => a.home === full) && ![...pending.values()].some((x) => x.home === full)) { try { fs.rmSync(full, { recursive: true, force: true }); } catch {} } } } catch {}
  if (changed) store.save();
}
// The email of a ChatGPT sign-in: from the id token the Codex CLI saved (only the email is read, nothing is sent anywhere).
function codexEmail(home) {
  const j = readJson(path.join(home || path.join(HOME, '.codex'), 'auth.json'));
  const tok = j && j.tokens && j.tokens.id_token; if (!tok) return '';
  try { const p = JSON.parse(Buffer.from(String(tok).split('.')[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')); return p.email || (p['https://api.openai.com/profile'] || {}).email || ''; } catch { return ''; }
}

// A sign-in that is still going on. It is not an account: the account is added only when the sign-in has finished.
const pending = new Map(); // pending id -> { id, provider, home, url, code, state, at, proc }
let emit = () => {};
function view() {
  detect();
  const prov = require('./providers').P;
  return {
    pending: [...pending.values()].map((x) => ({ id: x.id, provider: x.provider, name: META[x.provider].name, url: x.url, code: x.code, state: x.state, msg: x.msg || '' })),
    providers: PROVIDERS.map((p) => ({
      id: p, name: META[p].name, color: META[p].color, via: META[p].via, images: META[p].images,
      installed: p === 'gemini' ? isFile(AGY) : !!prov[p].find(),
      accounts: ofProvider(p).map((a) => ({ id: a.id, label: a.label, mode: a.mode, enabled: a.enabled !== false, signedIn: signedIn(a), cooldownUntil: cooling(a), cooldownWhy: a.cooldownWhy || (p === 'gemini' && cooling(a) ? 'Antigravity limit' : ''), lastTest: a.lastTest || null, usage: usageOf(a) })),
    })),
  };
}

// Add an account of an AI: GPT and Cursor start their sign-in (the page opens in the browser by itself); Gemini opens
// the Antigravity app, where its sign-in lives.
function add(o) {
  const p = o && o.provider; if (!META[p]) throw new Error('unknown AI');
  if (p === 'gemini') {
    cache.gemini.at = 0;
    try { if (isFile(ANTIGRAVITY_APP)) spawn(ANTIGRAVITY_APP, [], { detached: true, stdio: 'ignore' }).unref(); } catch {}
    return { opened: 'Antigravity' };
  }
  for (const x of pending.values()) if (x.provider === p && x.state !== 'failed') return { pending: x.id }; // one sign-in at a time per AI
  let exe, args, pre = [];
  if (p === 'codex') { exe = codexExe(); args = ['login', '--device-auth']; }
  else { const f = require('./providers').P.cursor.find(); exe = f && f.exe; pre = f ? f.pre : []; args = ['login']; }
  if (!exe) throw new Error(`${META[p].name} is not installed on this PC.`);
  const id = store.uid();
  const home = path.join(store.DIR, 'ext-accounts', `${p}-${id.slice(0, 8)}`); fs.mkdirSync(home, { recursive: true });
  const x = { id, provider: p, home, url: '', code: '', state: 'starting', at: Date.now() };
  pending.set(id, x);
  const e = Object.assign({}, process.env, p === 'codex' ? { CODEX_HOME: home } : { CURSOR_CONFIG_DIR: home }, { NO_OPEN_BROWSER: '1', NO_COLOR: '1' });
  for (const k of Object.keys(e)) if (/^(CLAUDECODE|CLAUDE_CODE_|ANTHROPIC_)/.test(k)) delete e[k];
  const proc = spawn(exe, [...pre, ...args], { env: e, windowsHide: true, cwd: home });
  x.proc = proc; emit();
  let out = '', opened = false;
  const read = (d) => {
    out += String(d).replace(/\x1b\[[0-9;]*m/g, '');
    const url = ((/(https:\/\/\S+)/.exec(out) || [])[1] || '').replace(/[)\].,]+$/, '');
    const code = p === 'codex' ? (/\b([A-Z0-9]{4}-[A-Z0-9]{4,5})\b/.exec(out) || [])[1] || '' : '';
    if (url && (url !== x.url || code !== x.code)) {
      Object.assign(x, { url, code, state: 'waiting' });
      if (!opened && (p !== 'codex' || code)) { opened = true; try { require('electron').shell.openExternal(url); } catch {} } // straight to the sign-in page
      emit();
    }
  };
  proc.stdout.on('data', read); proc.stderr.on('data', read);
  const timer = setTimeout(() => cancel(id), 16 * 60e3);
  proc.on('close', () => {
    clearTimeout(timer);
    if (!pending.has(id)) return; // cancelled
    const probe = { provider: p, home };
    const ok = p === 'codex' ? signedIn(probe) : /logged in|success|signed in|authenticated/i.test(out);
    if (ok) {
      pending.delete(id);
      const email = p === 'codex' ? codexEmail(home) : ((/(?:as|account:?)\s+([^\s]+@[^\s]+)/i.exec(out) || [])[1] || '');
      const dup = email && list().find((a) => a.provider === p && a.label === email);
      if (dup) { try { fs.rmSync(home, { recursive: true, force: true }); } catch {} } // that account is here already
      else list().push({ id: store.uid(), provider: p, label: email || `${META[p].name} account`, home, mode: 'login', enabled: true, added: Date.now() });
      if (p === 'cursor') cache.cursor = { at: Date.now(), ok: true };
      store.save();
    } else {
      x.state = 'failed'; x.msg = out.split('\n').map((l) => l.trim()).filter(Boolean).slice(-2).join(' ').slice(0, 200);
      try { fs.rmSync(home, { recursive: true, force: true }); } catch {}
      setTimeout(() => { pending.delete(id); emit(); }, 60e3);
    }
    emit();
  });
  return { pending: id };
}
function login(id) { const a = get(id); return a ? add({ provider: a.provider }) : { error: 'no such account' }; }
function cancel(id) {
  const x = pending.get(id); if (!x) return { ok: true };
  pending.delete(id);
  if (x.proc) { try { execFile('taskkill', ['/pid', String(x.proc.pid), '/T', '/F'], { windowsHide: true }, () => {}); } catch {} }
  setTimeout(() => { try { fs.rmSync(x.home, { recursive: true, force: true }); } catch {} }, 1500);
  emit(); return { ok: true };
}
function update(id, patch) {
  const a = get(id); if (!a) return { error: 'no such account' };
  if (patch && typeof patch.label === 'string' && patch.label.trim()) a.label = patch.label.trim().slice(0, 40);
  if (patch && 'enabled' in patch) a.enabled = !!patch.enabled;
  if (patch && patch.clearCooldown) { delete a.cooldownUntil; cache.gemini.at = 0; }
  store.save(); emit(); return { ok: true };
}
function remove(id) {
  const l = list(); const i = l.findIndex((a) => a.id === id); if (i < 0) return { error: 'no such account' };
  const [a] = l.splice(i, 1);
  if (a.home && a.home.startsWith(path.join(store.DIR, 'ext-accounts'))) { try { fs.rmSync(a.home, { recursive: true, force: true }); } catch {} }
  store.save(); emit(); return { ok: true };
}
function cool(id, until, why) { const a = get(id); if (!a) return; if (a.provider === 'gemini') cache.gemini.at = 0; a.cooldownUntil = until; a.cooldownWhy = String(why || '').slice(0, 200); store.save(); emit(); }
function noteTest(id, r) { const a = get(id); if (!a) return; a.lastTest = { at: Date.now(), ok: !!r.ok, text: String(r.ok ? r.text : r.error || '').slice(0, 200) }; store.save(); emit(); }
function setEmitter(fn) { emit = fn; }

module.exports = { codexUsage, agyUsage, cooling, META, PROVIDERS, list, get, ofProvider, signedIn, env, usable, pickFor, view, add, login, cancel, update, remove, cool, noteTest, setEmitter, detect, codexExe, resetFrom, AGY };
