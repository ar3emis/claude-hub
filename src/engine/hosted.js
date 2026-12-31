'use strict';
// Claude turns that survive a Hub restart (asked 2026-12-22: "can't you update just the app without interrupting any of the
// chats"). Each turn runs under its own small host process (turnhost.js); the Hub only reads the files it writes, and after
// a restart reads on from where it was. The object returned here looks like a child process to the runner.
const fs = require('fs'), path = require('path'), cp = require('child_process'), EventEmitter = require('events'), later = require('./later');
const store = require('./store');
const HOST = path.join(store.DIR, 'host');
const SCRIPT = path.join(HOST, 'turnhost.js'), MCP = path.join(HOST, 'hub-mcp.js'), LAZY = path.join(HOST, 'lazy-mcp.js'), FARM = path.join(HOST, 'farm.js');
// Its own copy of Node under its own name: an update that stops "Claude Hub" and a chat that stops "node" both miss it.
const EXE = path.join(HOST, process.platform === 'win32' ? 'ClaudeHubTurn.exe' : 'ClaudeHubTurn');
const LIVE = path.join(store.DIR, 'live');

function findNode() {
  const c = [process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'nodejs', 'node.exe'),
    ...String(process.env.PATH || '').split(path.delimiter).map((d) => d && path.join(d, process.platform === 'win32' ? 'node.exe' : 'node'))];
  return c.find((x) => x && fs.existsSync(x)) || null;
}
// Copies the pieces that must outlive the app files. False = not possible here, turns then run as children as before.
function install() {
  try {
    fs.mkdirSync(HOST, { recursive: true }); fs.mkdirSync(LIVE, { recursive: true });
    for (const [from, to] of [[path.join(__dirname, 'turnhost.js'), SCRIPT], [path.join(__dirname, '..', 'mcp', 'hub-mcp.js'), MCP], [path.join(__dirname, '..', 'mcp', 'lazy-mcp.js'), LAZY], [path.join(__dirname, '..', 'mcp', 'farm.js'), FARM]]) {
      const src = fs.readFileSync(from);
      let cur = null; try { cur = fs.readFileSync(to); } catch {}
      if (!cur || !cur.equals(src)) fs.writeFileSync(to, src);
    }
    const node = findNode();
    const same = () => { try { return !node || fs.statSync(EXE).size === fs.statSync(node).size; } catch { return false; } };
    if (!same()) { try { fs.copyFileSync(node, EXE); } catch {} } // in use while turns run: the old copy stays
    return fs.existsSync(EXE);
  } catch { return false; }
}

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
function writeAtomic(p, text) { fs.writeFileSync(p + '.tmp', text); fs.renameSync(p + '.tmp', p); }

class HostedProc extends EventEmitter {
  constructor(dir, pid, meta, saved) {
    super();
    Object.assign(this, { dir, pid, meta, saved: saved || null, off: (saved && saved.offset) || 0, errOff: 0, ticks: 0, closed: false, fds: {} });
    this.stdout = new EventEmitter(); this.stderr = new EventEmitter();
    this.stdout.destroy = this.stderr.destroy = () => {};
    this.stdin = { end: (text) => writeAtomic(path.join(dir, 'in.txt'), String(text == null ? '' : text)) };
    this.live = !!meta.live;
    this.state = () => ({});
    this.timer = setInterval(() => this.tick(), 120);
  }
  open() { return !fs.existsSync(path.join(this.dir, 'closed')) && !fs.existsSync(path.join(this.dir, 'exit.json')); }
  // Adds to the open input of a running turn (turnhost.js passes it on). False = it takes nothing more.
  push(text) {
    if (!this.live || this.closed || !this.open()) return false;
    try { fs.appendFileSync(path.join(this.dir, 'more.jsonl'), text); return true; } catch { return false; }
  }
  // Each output file is opened once and kept open. Opening them on every look blocked the whole app: with 30 chats writing,
  // the virus scanner checks a growing file at each open, and the window stayed empty (2026-12-24: 50 s of every minute).
  read(name, from, wholeLines) {
    let fd = this.fds[name];
    if (fd === undefined) { try { fd = this.fds[name] = fs.openSync(path.join(this.dir, name), 'r'); } catch { return null; } }
    const size = fs.fstatSync(fd).size; if (size <= from) return null;
    let b = Buffer.alloc(Math.min(size - from, 8 << 20)); fs.readSync(fd, b, 0, b.length, from);
    if (wholeLines) { const i = b.lastIndexOf(10); if (i < 0) { if (b.length < 8 << 20) return null; } else b = b.subarray(0, i + 1); }
    return b;
  }
  release() { for (const fd of Object.values(this.fds)) { try { fs.closeSync(fd); } catch {} } this.fds = {}; }
  drain(final) {
    const e = this.read('err.txt', this.errOff, !final); if (e) { this.errOff += e.length; this.stderr.emit('data', e); }
    let moved = false;
    for (let b; (b = this.read('out.jsonl', this.off, !final)); ) { this.off += b.length; this.stdout.emit('data', b); moved = true; }
    // Remember how far the chat has taken the output, so a restarted Hub reads on from there.
    if (moved && !final) { try { later.save(path.join(this.dir, 'state.json'), JSON.stringify(Object.assign({ offset: this.off }, this.state()))); } catch {} }
  }
  tick() {
    if (this.closed) return;
    try {
      let x = ++this.ticks % 4 === 0 ? readJson(path.join(this.dir, 'exit.json')) : null; // twice a second is soon enough
      if (!x && this.ticks % 8 === 0) {
        let age = 0; try { age = Date.now() - fs.statSync(path.join(this.dir, 'beat')).mtimeMs; } catch {}
        // A late heartbeat alone is no end: on an overloaded disk a working host fell silent for over a minute, the chat was
        // continued and ran twice (2026-12-30). A host that is stuck for good is ended first, then reported.
        if (!alive(this.pid)) x = readJson(path.join(this.dir, 'exit.json')) || { code: -1 }; // the host was ended from outside
        else if (age > (this.stuckMs || 15 * 60000)) this.kill();
      }
      this.drain(false);
      if (x) { this.drain(true); this.close(x.code); }
    } catch (e) { this.emit('error', e); }
  }
  close(code) {
    if (this.closed) return; this.closed = true; clearInterval(this.timer); this.release();
    this.emit('exit', code); this.emit('close', code);
  }
  kill() { require('./off').execFile('taskkill', ['/pid', String(this.pid), '/t', '/f'], { windowsHide: true }, () => {}); return true; }
  dispose() {
    clearInterval(this.timer); this.release(); later.drop(path.join(this.dir, 'state.json')); const rm = () => fs.rmSync(this.dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    try { rm(); } catch { setTimeout(() => { try { rm(); } catch {} }, 1500); } // the host may still be closing
  }
}

// env goes to the host process itself (it can hold sign-in settings), never to a file.
function start(exe, args, { cwd, env, meta }) {
  const dir = path.join(LIVE, store.uid()); fs.mkdirSync(dir, { recursive: true });
  writeAtomic(path.join(dir, 'spec.json'), JSON.stringify({ exe, args, cwd, live: !!meta.live }));
  const c = cp.spawn(EXE, [SCRIPT, dir], { cwd, env, detached: true, stdio: 'ignore', windowsHide: true });
  c.on('error', () => {}); c.unref();
  if (!c.pid) { fs.rmSync(dir, { recursive: true, force: true }); throw new Error('the chat process could not start'); }
  writeAtomic(path.join(dir, 'meta.json'), JSON.stringify(Object.assign({ pid: c.pid }, meta)));
  return new HostedProc(dir, c.pid, meta);
}
// A silent host after a restart: still ours, or has the number gone to another program?
function isHost(pid) {
  try { return cp.execFileSync('tasklist', ['/FI', 'PID eq ' + Number(pid), '/FO', 'CSV', '/NH'], { windowsHide: true, encoding: 'utf8', timeout: 30000 }).toLowerCase().includes('"' + path.basename(EXE).toLowerCase() + '"'); }
  catch { return true; } // cannot tell: keeping it never makes a second copy
}
// Turns left running (or finished meanwhile) by the previous Hub. Folders whose host is gone without a result are removed.
function survivors() {
  let names = []; try { names = fs.readdirSync(LIVE); } catch {}
  const out = [];
  for (const n of names) {
    const dir = path.join(LIVE, n), meta = readJson(path.join(dir, 'meta.json'));
    let age = Infinity; try { age = Date.now() - fs.statSync(path.join(dir, 'beat')).mtimeMs; } catch {}
    if (meta && (fs.existsSync(path.join(dir, 'exit.json')) || (alive(meta.pid) && (age < 60000 || isHost(meta.pid))))) out.push(new HostedProc(dir, meta.pid, meta, readJson(path.join(dir, 'state.json'))));
    else { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
  }
  return out;
}
module.exports = { SCRIPT, FARM, findNode, install, start, survivors, EXE, MCP, LAZY, LIVE };
