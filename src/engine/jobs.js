'use strict';
// Background jobs: long work (a render, a bake, an encode) that belongs to the Hub, not to a chat's turn. Each runs under
// its own small host process (turnhost.js), so it goes on when the chat ends, is stopped or is deleted and while the Hub
// is restarted or reinstalled. A job whose process died (a crash, a restart of the PC) or that failed is started again.
// When it is over, the chat that started it is told. (Asked 2027-01-02: "the work should not depend on the chats".)
const fs = require('fs'), path = require('path'), cp = require('child_process'), os = require('os');
const store = require('./store'), hosted = require('./hosted');
const DIR = path.join(store.DIR, 'jobs');
const FAILS = 3, DEATHS = 10, SILENT = 90e3; // tries after an error, and after the process vanished
let runner = null, timer = null, tell = () => {};

const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const write = (j) => { const f = path.join(DIR, j.id, 'job.json'); fs.writeFileSync(f + '.tmp', JSON.stringify(j, null, 1)); fs.renameSync(f + '.tmp', f); };
const all = () => { let n = []; try { n = fs.readdirSync(DIR); } catch {} return n.map((x) => readJson(path.join(DIR, x, 'job.json'))).filter(Boolean); };
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const tailOf = (f, n) => { try { const fd = fs.openSync(f, 'r'); try { const size = fs.fstatSync(fd).size, b = Buffer.alloc(Math.min(size, n)); fs.readSync(fd, b, 0, b.length, size - b.length); return b.toString('utf8'); } finally { fs.closeSync(fd); } } catch { return ''; } };
const queueTool = () => path.join(os.homedir(), '.claude', 'tools', 'job-run.ps1');

function launch(j) {
  const dir = path.join(DIR, j.id);
  for (const f of ['exit.json', 'beat', 'in.txt']) fs.rmSync(path.join(dir, f), { force: true });
  let exe = j.program, args = j.args;
  // Where this PC has its one queue for heavy jobs, the job waits there for free memory, as long as it takes.
  if ((j.ram || j.vram) && process.platform === 'win32' && fs.existsSync(queueTool())) {
    exe = 'powershell.exe'; args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', queueTool(), '-Ram', String(j.ram || 2), '-Vram', String(j.vram || 0), '-Name', 'hub-' + j.id, '-Wait', '100000', '--', j.program, ...j.args];
  }
  fs.writeFileSync(path.join(dir, 'spec.json'), JSON.stringify({ exe, args, cwd: j.cwd, live: false }));
  fs.writeFileSync(path.join(dir, 'in.txt'), '');
  const env = Object.assign({}, process.env); delete env.ELECTRON_RUN_AS_NODE;
  const c = cp.spawn(hosted.EXE, [hosted.SCRIPT, dir], { cwd: j.cwd, env, detached: true, stdio: 'ignore', windowsHide: true });
  c.on('error', () => {}); c.unref();
  if (!c.pid) throw new Error('the job process could not start');
  Object.assign(j, { state: 'running', pid: c.pid, startedAt: Date.now() }); write(j);
}

const show = (j) => ({ id: j.id, title: j.title, state: j.state, code: j.code, tries: j.tries, startedAt: j.startedAt ? new Date(j.startedAt).toLocaleString() : undefined, output: path.join(DIR, j.id, 'out.jsonl'), errors: path.join(DIR, j.id, 'err.txt') });

function add(a, chat) {
  const program = String((a && a.program) || '').trim(); if (!program) return { error: 'program is required' };
  const cwd = String(a.cwd || (chat && store.session(chat) && store.session(chat).cwd) || DIR);
  if (!hosted.install()) return { error: 'background jobs are not available on this computer' };
  const j = { id: store.uid(), title: String(a.title || path.basename(program)).slice(0, 80), program, args: [].concat(a.args || []).map(String), cwd, ram: +a.ram || 0, vram: +a.vram || 0, chat: chat || null, createdAt: Date.now(), tries: 0, deaths: 0 };
  fs.mkdirSync(path.join(DIR, j.id), { recursive: true });
  try { fs.statSync(cwd); launch(j); } catch (e) { fs.rmSync(path.join(DIR, j.id), { recursive: true, force: true }); return { error: 'not started: ' + e.message }; }
  return show(j);
}

function stop(id) {
  const j = all().find((x) => x.id === id || x.title === id); if (!j) return { error: 'no such job' };
  if (j.state === 'running') { j.state = 'stopped'; write(j); if (alive(j.pid)) require('./off').execFile('taskkill', ['/pid', String(j.pid), '/t', '/f'], { windowsHide: true }, () => {}); }
  return show(j);
}

function finish(j, state, code) {
  Object.assign(j, { state, code, endedAt: Date.now() }); write(j);
  const end = (tailOf(path.join(DIR, j.id, 'out.jsonl'), 1500) + '\n' + tailOf(path.join(DIR, j.id, 'err.txt'), 800)).trim();
  const text = `Background job "${j.title}" ${state === 'done' ? 'has finished' : `failed (exit code ${code}) after ${j.tries} tries`}. Output: ${path.join(DIR, j.id)}\nThe end of what it printed:\n${end}`;
  tell({ title: state === 'done' ? 'Job finished' : 'Job failed', body: j.title, kind: state === 'done' ? 'info' : 'warn' });
  const s = j.chat && store.session(j.chat);
  if (s && !s.archived && !s.userStopped && !s.paused && runner) Promise.resolve(runner.send(s.id, text, { auto: true, silentUser: true, by: 'Claude Hub (background job)' })).catch(() => {});
}

// Every few seconds, and at once after a start of the Hub or the PC.
function tick(now = Date.now()) {
  for (const j of all()) {
    if (j.state !== 'running') { if (now - (j.endedAt || j.createdAt) > 14 * 864e5) fs.rmSync(path.join(DIR, j.id), { recursive: true, force: true }); continue; }
    try {
      const x = readJson(path.join(DIR, j.id, 'exit.json'));
      if (x) {
        if (x.code === 0) finish(j, 'done', 0);
        else if (++j.tries < FAILS) launch(j);
        else finish(j, 'failed', x.code);
        continue;
      }
      let beat = 0; try { beat = fs.statSync(path.join(DIR, j.id, 'beat')).mtimeMs; } catch {}
      if (now - Math.max(beat, j.startedAt) < SILENT || alive(j.pid)) continue;
      if (++j.deaths > DEATHS) finish(j, 'failed', -1); else launch(j);
    } catch (e) { j.note = e.message; try { write(j); } catch {} }
  }
}

function start(r, notify) {
  runner = r; tell = notify || tell;
  if (all().some((j) => j.state === 'running')) hosted.install();
  clearInterval(timer); timer = setInterval(() => { try { tick(); } catch {} }, 15e3); if (timer.unref) timer.unref();
  setTimeout(() => { try { tick(); } catch {} }, 20e3).unref();
}
const busy = (chat) => all().some((j) => j.state === 'running' && j.chat === chat);
module.exports = { add, stop, busy, list: () => ({ jobs: all().sort((a, b) => b.createdAt - a.createdAt).slice(0, 40).map(show) }), tick, start, DIR };
