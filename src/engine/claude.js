'use strict';
// Helpers for running the Claude Code CLI hidden (never opens a console window).
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const os = require('os');

function findClaude() {
  const cands = [
    path.join(os.homedir(), '.local', 'bin', 'claude.exe'),
    path.join(process.env.APPDATA || '', 'npm', 'claude.cmd'),
  ];
  for (const c of cands) if (fs.existsSync(c)) return c;
  for (const d of (process.env.PATH || '').split(path.delimiter)) {
    const p = path.join(d, 'claude.exe');
    if (d && fs.existsSync(p)) return p;
  }
  return 'claude';
}
// Looked up again when it is gone: an update replaces the file, and it can come back somewhere else.
let found = null;
const exe = () => (found && fs.existsSync(found) ? found : (found = findClaude()));

// Each account's CLI must run as a clean, standalone Claude Code. If the hub was started from inside another
// Claude session it inherits that session's variables (host-managed auth refresh, account/org ids, messaging
// socket, entrypoint...), which stop token renewal (-> HTTP 401) and can cross-wire accounts. Drop them all.
const INHERITED = /^(CLAUDECODE|CLAUDE_CODE_|CLAUDE_AGENT_SDK_|CLAUDE_PID$|CLAUDE_PREVIEW_|ANTHROPIC_|MCP_CONNECTION_|MCP_SERVER_CONNECTION_|CCD_)/;
function envFor(account, extra) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!INHERITED.test(k) && k !== 'CLAUDE_CONFIG_DIR') env[k] = v;
  env.CLAUDE_CONFIG_DIR = account.configDir;
  return Object.assign(env, extra || {});
}

function run(account, args, opts = {}) {
  if (!opts.onSpawn) return new Promise((resolve) => require('./off').execFile(exe(), args, { cwd: opts.cwd || os.homedir(), env: envFor(account), timeout: opts.timeout || 0, maxBuffer: 64 << 20, input: opts.stdin }, (e, out, err) => resolve({ code: !e ? 0 : typeof e.code === 'number' ? e.code : e.killed ? null : -1, out, err: err || (e ? e.message : '') })));
  return new Promise((resolve) => {
    let out = '', err = '';
    const p = spawn(exe(), args, { cwd: opts.cwd || os.homedir(), env: envFor(account), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    if (opts.onSpawn) opts.onSpawn(p);
    const to = opts.timeout ? setTimeout(() => { try { p.kill(); } catch {} }, opts.timeout) : null;
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => { clearTimeout(to); resolve({ code: -1, out, err: String(e) }); });
    p.on('close', (code) => { clearTimeout(to); resolve({ code, out, err }); });
    if (opts.stdin != null) p.stdin.end(opts.stdin); else p.stdin.end();
  });
}

// Refresh tokens are single-use: two renewals of the same account at once make one of them fail and can
// log the account out. Every auth call for an account therefore runs one at a time, and calls made
// while one is in flight share its result.
const authLocks = new Map();
function locked(account, kind, fn) {
  const key = account.configDir.toLowerCase();
  const cur = authLocks.get(key);
  if (cur && cur.kind === kind) return cur.p; // same call in flight: share its result
  const p = (cur ? cur.p.catch(() => {}) : Promise.resolve()).then(fn).finally(() => { if (authLocks.get(key) && authLocks.get(key).p === p) authLocks.delete(key); });
  authLocks.set(key, { kind, p });
  return p;
}
// Reports login state only. It does NOT renew an expired access token (CLI 2.1.x), see renew().
function authStatus(account) {
  return locked(account, 'status', async () => {
    const r = await run(account, ['auth', 'status'], { timeout: 45000 });
    try { return JSON.parse(r.out); } catch { return { loggedIn: false }; }
  });
}
// Renews the login the way the CLI does before any request: start a request with a model name that does not
// exist. The CLI refreshes the OAuth token first, then fails locally on the model: no API call, no tokens, no quota.
function renew(account) {
  return locked(account, 'renew', async () => {
    await run(account, ['-p', '--model', 'claude-hub-renew-0', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json'], { timeout: 60000, stdin: 'ok' });
  });
}

// False only while the program is really absent (Claude Code is being updated, or it was removed).
const ready = () => process.platform !== 'win32' || exe() !== 'claude';
module.exports = { ready, get CLAUDE() { return exe(); }, envFor, run, authStatus, renew, spawn };
