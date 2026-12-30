'use strict';
// Stands in for one tool server (Blender, Houdini, a desktop helper ...) until a chat really uses it. Every chat used to
// start all of them at once, and most chats never call most of them: measured on one PC, a single desktop helper took
// close to 1 GB per chat. This small process answers "who are you" and "which tools do you have" from what the real
// server said last time, and starts the real one on the first call that needs it. With nothing remembered yet (or a
// newer protocol version) it starts the real server at once, passes everything through and remembers the answers.
const fs = require('fs'), path = require('path'), { spawn } = require('child_process');

const cfg = JSON.parse(process.env.HUB_LAZY || '{}');
const LISTS = new Set(['tools/list', 'resources/list', 'resources/templates/list', 'prompts/list']);
const readCache = () => { try { const c = JSON.parse(fs.readFileSync(cfg.cache, 'utf8')); return c && c.v === 1 && c.init && c.lists && c.lists['tools/list'] ? c : null; } catch { return null; } };
function writeCache(c) {
  try { fs.mkdirSync(path.dirname(cfg.cache), { recursive: true }); const tmp = `${cfg.cache}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify(c)); fs.renameSync(tmp, cfg.cache); } catch {}
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const out = (m) => { try { process.stdout.write(JSON.stringify(m) + '\n'); } catch {} };

let cache = readCache();
let mode = 'wait';         // wait: nothing asked yet · lazy: answering from memory · live: the real server runs
let child = null, ready = false, initReq = null, gotInitialized = false, ending = false;
const held = [];           // what the chat sent while the real server was starting
const asked = new Map();   // id of a request passed through -> its method (to remember the answer)
const rec = { v: 1, protocolVersion: null, init: null, lists: {} };

// A bare name ("uvx", "python") is looked up the way a shell would; .cmd and .bat files need the shell to run.
function resolve(cmd) {
  if (process.platform !== 'win32' || /[\\/]/.test(cmd)) return cmd;
  const exts = path.extname(cmd) ? [''] : ['.exe', '.com', '.cmd', '.bat'];
  for (const ext of exts) for (const d of String(process.env.PATH || '').split(path.delimiter)) {
    if (!d) continue; const f = path.join(d, cmd + ext); try { if (fs.statSync(f).isFile()) return f; } catch {}
  }
  return cmd;
}
function start() {
  if (child) return;
  const env = Object.assign({}, process.env, cfg.env || {}); delete env.HUB_LAZY;
  if (!(cfg.env && cfg.env.ELECTRON_RUN_AS_NODE)) delete env.ELECTRON_RUN_AS_NODE;
  const file = resolve(cfg.command), args = (cfg.args || []).map(String);
  const shell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(file);
  const q = (a) => (/[\s"&|<>^()%!]/.test(a) || !a ? `"${a.replace(/"/g, '""')}"` : a);
  try {
    child = shell ? spawn([file, ...args].map(q).join(' '), [], { env, cwd: cfg.cwd || undefined, shell: true, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] })
      : spawn(file, args, { env, cwd: cfg.cwd || undefined, windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] });
  } catch (e) { return fail(e); }
  child.on('error', fail);
  child.on('exit', (code) => { if (!ending) { if (!ready) fail(new Error('it ended with code ' + code)); else process.exit(code == null ? 1 : code); } });
  child.stdin.on('error', () => {});
  let buf = '';
  child.stdout.on('data', (d) => { buf += d.toString('utf8'); let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (l) fromServer(l); } });
}
const toServer = (m) => { try { child.stdin.write(JSON.stringify(m) + '\n'); } catch {} };
// The real server could not start: every call that waits for it gets a plain answer instead of hanging.
function fail(e) {
  const text = `Could not start the ${cfg.name || 'tool'} server: ${(e && e.message) || e}`;
  for (const m of held.splice(0)) if (m.id != null && m.method) out({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: text } });
  process.stderr.write(text + '\n');
  ending = true; setTimeout(() => process.exit(1), 50);
}

function fromServer(line) {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.id === '__lazy_init') { // the real server is up for a chat that was answered from memory
    if (m.error) return fail(new Error((m.error && m.error.message) || 'it refused to start'));
    ready = true;
    if (cache && !same(cache.init, m.result)) { cache.init = m.result; writeCache(cache); }
    toServer({ jsonrpc: '2.0', method: 'notifications/initialized' });
    toServer({ jsonrpc: '2.0', id: '__lazy_tools', method: 'tools/list' });
    for (const h of held.splice(0)) toServer(h);
    return;
  }
  if (m.id === '__lazy_tools') { // its tools changed since last time: remember, and tell the chat
    if (m.result && !m.result.nextCursor && cache && !same(cache.lists['tools/list'], m.result)) {
      cache.lists['tools/list'] = m.result; writeCache(cache);
      out({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
    }
    return;
  }
  if (m.id != null && !m.method && asked.has(m.id)) { // an answer worth remembering for the next chat
    const method = asked.get(m.id); asked.delete(m.id);
    if (m.result && method === 'initialize') rec.init = m.result;
    else if (m.result && !m.result.nextCursor) rec.lists[method] = m.result;
    if (rec.init && rec.lists['tools/list'] && rec.protocolVersion) writeCache(rec);
  }
  out(m);
}

function wake() { // first call that needs the real server
  mode = 'live'; start();
  if (child) toServer({ jsonrpc: '2.0', id: '__lazy_init', method: 'initialize', params: initReq.params });
}
function fromClient(line) {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (mode === 'wait') {
    if (m.method === 'initialize' && cache && m.params && cache.protocolVersion === m.params.protocolVersion && !cfg.off) {
      mode = 'lazy'; initReq = m; out({ jsonrpc: '2.0', id: m.id, result: cache.init }); return;
    }
    mode = 'live'; ready = true; cache = null; start(); // nothing remembered: straight through, and remember
  }
  if (mode === 'lazy') {
    if (m.method && m.id != null) {
      if (m.method === 'ping') return out({ jsonrpc: '2.0', id: m.id, result: {} });
      if (LISTS.has(m.method) && cache.lists[m.method] && !(m.params && m.params.cursor)) return out({ jsonrpc: '2.0', id: m.id, result: cache.lists[m.method] });
      held.push(m); return wake();
    }
    if (m.method === 'notifications/initialized') gotInitialized = true;
    return; // other notes mean nothing to a server that is not running
  }
  if (!child) return;
  if (!ready) { if (m.method && m.id != null) held.push(m); return; } // starting: calls wait, notes are dropped
  if (m.method && m.id != null && (m.method === 'initialize' || (LISTS.has(m.method) && !(m.params && m.params.cursor)))) {
    asked.set(m.id, m.method);
    if (m.method === 'initialize') rec.protocolVersion = m.params && m.params.protocolVersion;
  }
  toServer(m);
}

let inBuf = '';
process.stdin.on('data', (d) => { inBuf += d.toString('utf8'); let i; while ((i = inBuf.indexOf('\n')) >= 0) { const l = inBuf.slice(0, i).trim(); inBuf = inBuf.slice(i + 1); if (l) fromClient(l); } });
// The chat is done: the real server gets a moment to end by itself, then it and what it started are closed (by its own id).
function end() {
  if (ending) return; ending = true;
  if (!child || child.exitCode != null) return process.exit(0);
  try { child.stdin.end(); } catch {}
  const t = setTimeout(() => {
    if (process.platform === 'win32') { try { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('exit', () => process.exit(0)).on('error', () => process.exit(0)); } catch { process.exit(0); } setTimeout(() => process.exit(0), 3000); }
    else { try { child.kill(); } catch {} process.exit(0); }
  }, 2500);
  child.on('exit', () => { clearTimeout(t); process.exit(0); });
}
process.stdin.on('end', end); process.stdin.on('close', end);
process.stdout.on('error', end);
void gotInitialized;
