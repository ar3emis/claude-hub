'use strict';
// Render power lent to your other computers (worker side). Another Hub with the pairing key sends a job's files into a
// workspace here, this computer runs the program (Blender, ffmpeg, Unreal ...) and hands back what it wrote.
// - A workspace is kept between jobs: only changed files are sent again, and a project's caches survive.
// - One job at a time. It runs under turnhost.js, so a Hub restart or update does not stop it.
// - On disk: <farm>/ws/<name> (+ <name>.json: what was sent), <farm>/jobs/<id>/{job.json, spec.json, out/, out.jsonl, err.txt, exit.json}
const fs = require('fs'), path = require('path'), os = require('os'), cp = require('child_process'), { pipeline } = require('stream/promises');
const store = require('./store'), off = require('./off');
const fsp = fs.promises;
const settings = () => store.state.settings;
const root = () => (settings().farmDir && path.isAbsolute(settings().farmDir) ? settings().farmDir : path.join(require('./tempstore').root() || store.DIR, 'farm')); // with everything else that is temporary
const lend = () => settings().farmLend !== false;
const wsDir = (n) => path.join(root(), 'ws', n), jobDir = (id) => path.join(root(), 'jobs', id);
const NAME = /^[\w][\w.-]{0,79}$/, ID = /^[a-z0-9]{6,40}$/;
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const writeJson = (p, v) => { fs.writeFileSync(p + '.tmp', JSON.stringify(v)); fs.renameSync(p + '.tmp', p); };

// A path inside `base`, or null: what another computer names must never leave its folder.
function inside(base, rel) {
  if (typeof rel !== 'string' || !rel || /^[\\/]|^[a-z]:|\0|:/i.test(rel)) return null;
  const p = path.resolve(base, rel);
  return p.startsWith(path.resolve(base) + path.sep) ? p : null;
}

// ---------- what this computer has ----------
const dirs = (d) => { try { return fs.readdirSync(d); } catch { return []; } };
const onPath = (exe) => String(process.env.PATH || '').split(path.delimiter).map((d) => d && path.join(d, exe)).find((p) => p && fs.existsSync(p)) || null;
const exe = (n) => (process.platform === 'win32' ? n + '.exe' : n);
function versions(bases, re, file) {
  const out = {};
  for (const b of bases) for (const n of dirs(b)) { const m = re.exec(n); const p = m && path.join(b, n, ...file); if (p && fs.existsSync(p)) out[m[1]] = p; }
  return out;
}
let TOOLS = null, toolsAt = 0;
function tools() {
  if (TOOLS && Date.now() - toolsAt < 10 * 60e3) return TOOLS;
  const pf = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
  const drives = process.platform === 'win32' ? 'CDEFGHIJKLMN'.split('').map((d) => d + ':\\') : [];
  const blender = versions([...pf.map((p) => path.join(p, 'Blender Foundation')), ...drives.map((d) => path.join(d, 'Blender Foundation'))], /^Blender (\d+\.\d+)/, [exe('blender')]);
  const unreal = versions([...pf.map((p) => path.join(p, 'Epic Games')), ...drives.flatMap((d) => [path.join(d, 'Epic Games'), d])], /^UE_(\d+\.\d+)$/, ['Engine', 'Binaries', 'Win64', exe('UnrealEditor-Cmd')]);
  const one = {};
  const winget = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links');
  for (const n of ['ffmpeg', 'ffprobe', 'python', 'node']) {
    const p = onPath(exe(n)) || [winget && path.join(winget, exe(n)), n === 'node' && process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'nodejs', exe(n))].find((x) => x && fs.existsSync(x));
    if (p && !/WindowsApps/i.test(p)) one[n] = p; // the Store stub only opens the Store
  }
  toolsAt = Date.now();
  return (TOOLS = { versioned: { blender, unreal }, one });
}
const newest = (o) => Object.keys(o).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();
// "blender", "blender:4.5": the version asked for or nothing, never another one in its place.
function program(want) {
  const [name, ver] = String(want || '').split(':'), t = tools();
  if (t.versioned[name]) {
    const have = t.versioned[name], v = ver || newest(have);
    if (!have[v]) throw new Error(`${os.hostname()} has no ${name}${ver ? ' ' + ver : ''}${Object.keys(have).length ? ' (it has ' + Object.keys(have).join(', ') + ')' : ''}`);
    return have[v];
  }
  if (t.one[name]) return t.one[name];
  throw new Error(`${os.hostname()} cannot run "${want}". It runs: blender, unreal, ffmpeg, ffprobe, python, node.`);
}
let gpuAt = 0, gpuWas = [];
function gpus() {
  if (Date.now() - gpuAt < 5000) return Promise.resolve(gpuWas);
  return new Promise((res) => off.execFile('nvidia-smi', ['--query-gpu=name,memory.total,memory.free,utilization.gpu', '--format=csv,noheader,nounits'], { windowsHide: true, timeout: 15000 }, (e, out) => {
    gpuAt = Date.now();
    gpuWas = e ? [] : String(out).trim().split('\n').map((l) => { const [name, total, free, load] = l.split(',').map((x) => x.trim()); return { name, totalGb: +(total / 1024).toFixed(1), freeGb: +(free / 1024).toFixed(1), load: +load }; });
    res(gpuWas);
  }));
}
function freeGb(dir) { if (process.env.CLAUDEHUB_FAKE_DISK_GB) return +process.env.CLAUDEHUB_FAKE_DISK_GB; for (let d = dir; ; d = path.dirname(d)) { try { const s = fs.statfsSync(d); return Math.round(s.bavail * s.bsize / 1024 ** 3); } catch { if (path.dirname(d) === d) return null; } } }
async function info() {
  const t = tools();
  return {
    name: os.hostname(), lend: lend(), gpus: await gpus(), cpu: (os.cpus()[0] || {}).model, threads: os.cpus().length,
    ramGb: Math.round(os.totalmem() / 1024 ** 3), freeRamGb: Math.round(os.freemem() / 1024 ** 3), diskFreeGb: freeGb(root()),
    tools: [...Object.entries(t.versioned).filter(([, v]) => Object.keys(v).length).map(([n, v]) => `${n} ${Object.keys(v).join('/')}`), ...Object.keys(t.one)],
    jobs: jobs().filter((j) => j.state === 'queued' || j.state === 'running').map((j) => ({ id: j.id, name: j.name, state: j.state, from: j.from })),
  };
}

// ---------- jobs ----------
function state(id) {
  const d = jobDir(id), j = readJson(path.join(d, 'job.json'));
  if (!j) return null;
  const x = readJson(path.join(d, 'exit.json'));
  if (j.cancelled) return Object.assign(j, { state: 'failed', code: -1, why: 'cancelled' });
  if (x) return Object.assign(j, { state: x.code === 0 ? 'done' : 'failed', code: x.code });
  if (!j.pid) return Object.assign(j, { state: j.why ? 'failed' : 'queued' });
  let age = Infinity; try { age = Date.now() - fs.statSync(path.join(d, 'beat')).mtimeMs; } catch {}
  let alive = false; try { process.kill(j.pid, 0); alive = true; } catch (e) { alive = e.code === 'EPERM'; }
  // A fresh start has no beat yet; a computer that was restarted left neither process nor result.
  if (!alive || (age > 15 * 60e3 && Date.now() - j.startedAt > 15 * 60e3)) { const late = readJson(path.join(d, 'exit.json')); return Object.assign(j, late ? { state: late.code === 0 ? 'done' : 'failed', code: late.code } : { state: 'failed', code: -1, why: 'the job process ended (was that computer restarted?)' }); }
  return Object.assign(j, { state: 'running' });
}
const jobs = () => dirs(path.join(root(), 'jobs')).filter((n) => ID.test(n)).map(state).filter(Boolean).sort((a, b) => a.at - b.at);
const save = (j) => { const { state: _s, code: _c, ...keep } = j; writeJson(path.join(jobDir(j.id), 'job.json'), keep); };

function host() {
  const h = require('./hosted');
  if (h.install()) return { exe: h.EXE, script: h.SCRIPT, env: {} };
  return { exe: process.execPath, script: path.join(__dirname, 'turnhost.js'), env: { ELECTRON_RUN_AS_NODE: '1' } };
}
const unrealOpen = () => new Promise((res) => (process.platform !== 'win32' ? res(false) : off.execFile('tasklist', ['/FO', 'CSV', '/NH'], { windowsHide: true, timeout: 20000, maxBuffer: 1 << 22 }, (e, out) => res(!e && /"UnrealEditor[^"]*\.exe"/i.test(String(out))))));
let pumping = false, awake = () => {};
// Told when a job starts and when the last one ended: the computer must not fall asleep over a render.
const onBusy = (f) => { awake = f; };
async function pump() {
  if (pumping) return; pumping = true;
  try {
    const all = jobs();
    awake(all.some((j) => j.state === 'running' || j.state === 'queued'));
    if (all.some((j) => j.state === 'running')) return;
    const j = all.find((x) => x.state === 'queued'); if (!j) return;
    if (/^unreal/.test(j.program) && await unrealOpen()) { if (!j.waits) { j.waits = 'Unreal is open on that computer'; save(j); } return; } // one Unreal at a time
    const d = jobDir(j.id), ws = wsDir(j.workspace), out = path.join(d, 'out');
    try {
      const fill = (a) => String(a).split('{root}').join(ws).split('{out}').join(out);
      let bin = program(j.program), args = j.args.map(fill);
      // Where the user's own job queue exists on this computer, the job waits in it like every other heavy job.
      const q = path.join(os.homedir(), '.claude', 'tools', 'job-run.ps1');
      if (j.ram && process.platform === 'win32' && !process.env.CLAUDEHUB_FARM_NO_QUEUE && fs.existsSync(q)) {
        args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', q, '-Ram', String(j.ram), '-Vram', String(j.vram || 0), '-Wait', '100000', '-Name', 'farm ' + j.name, '--', bin, ...args]; bin = 'powershell.exe';
      }
      const cwd = j.cwd ? inside(ws, j.cwd) || ws : ws;
      writeJson(path.join(d, 'spec.json'), { exe: bin, args, cwd });
      fs.writeFileSync(path.join(d, 'in.txt'), '');
      const h = host();
      const c = cp.spawn(h.exe, [h.script, d], { cwd: d, env: Object.assign({}, process.env, h.env), detached: true, stdio: 'ignore', windowsHide: true });
      c.on('error', () => {}); c.unref();
      if (!c.pid) throw new Error('the job process could not start');
      delete j.waits; j.pid = c.pid; j.startedAt = Date.now(); save(j);
    } catch (e) { j.why = String(e.message || e); save(j); }
  } finally { pumping = false; }
}

// ---------- files ----------
const manifestPath = (name) => path.join(root(), 'ws', name + '.json');
const busyWs = (name) => jobs().some((j) => j.workspace === name && (j.state === 'running' || j.state === 'queued'));
// files: [{p, size, sha}] as the other computer has them. Answers which of them it has to send.
async function sync(name, files) {
  if (!NAME.test(name)) throw new Error('bad workspace name');
  if (busyWs(name)) return { busy: true };
  const ws = wsDir(name); await fsp.mkdir(ws, { recursive: true });
  const had = readJson(manifestPath(name)) || {}, now = {}, missing = [];
  let bytes = 0;
  for (const f of files) {
    const p = inside(ws, f.p); if (!p) throw new Error('bad file name: ' + f.p);
    const h = had[f.p]; let st = null; try { st = await fsp.stat(p); } catch {}
    if (h && st && h.sha === f.sha && st.size === f.size && st.mtimeMs === h.mtime) now[f.p] = h;
    else { missing.push(f.p); bytes += f.size; }
  }
  // Files sent before and gone since are removed; what a render made there itself (caches) stays.
  const keep = new Set(files.map((f) => f.p));
  for (const rel of Object.keys(had)) if (!keep.has(rel)) { const p = inside(ws, rel); if (p) await fsp.rm(p, { force: true }).catch(() => {}); }
  writeJson(manifestPath(name), now);
  const free = freeGb(ws);
  if (free != null && bytes / 1024 ** 3 > free - 20) throw new Error(`not enough room on ${os.hostname()}: ${Math.ceil(bytes / 1024 ** 3)} GB to send, ${free} GB free`);
  return { missing };
}
async function put(name, rel, sha, req) {
  if (!NAME.test(name)) throw new Error('bad workspace name');
  const p = inside(wsDir(name), rel); if (!p) throw new Error('bad file name');
  if (busyWs(name)) throw new Error('a job is using this workspace');
  await fsp.mkdir(path.dirname(p), { recursive: true });
  const hash = require('crypto').createHash('sha256'), tmp = p + '.hubpart';
  await pipeline(req, async function* (src) { for await (const c of src) { hash.update(c); yield c; } }, fs.createWriteStream(tmp));
  if (hash.digest('hex') !== sha) { await fsp.rm(tmp, { force: true }); throw new Error('the file arrived damaged: ' + rel); }
  await fsp.rename(tmp, p);
  const m = readJson(manifestPath(name)) || {}; m[rel] = { sha, mtime: (await fsp.stat(p)).mtimeMs }; writeJson(manifestPath(name), m);
  return { ok: true };
}
async function outputs(id) {
  const base = path.join(jobDir(id), 'out'), list = [], todo = [base];
  while (todo.length) {
    const d = todo.pop(); let es = []; try { es = await fsp.readdir(d, { withFileTypes: true }); } catch { continue; }
    for (const e of es) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) todo.push(p);
      else if (e.isFile()) { try { const st = await fsp.stat(p); list.push({ p: path.relative(base, p).replace(/\\/g, '/'), size: st.size, mtime: st.mtimeMs }); } catch {} }
    }
  }
  return list;
}
function tail(file, n = 6000) {
  try { const fd = fs.openSync(file, 'r'); try { const size = fs.fstatSync(fd).size, b = Buffer.alloc(Math.min(n, size)); fs.readSync(fd, b, 0, b.length, size - b.length); return b.toString('utf8'); } finally { fs.closeSync(fd); } } catch { return ''; }
}
function submit(m, from) {
  if (!NAME.test(m.workspace || '')) throw new Error('bad workspace name');
  if (!Array.isArray(m.args)) throw new Error('no arguments');
  program(m.program); // said now, not after waiting in line
  const id = store.uid().replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 16), d = jobDir(id);
  fs.mkdirSync(path.join(d, 'out'), { recursive: true }); fs.mkdirSync(wsDir(m.workspace), { recursive: true });
  writeJson(path.join(d, 'job.json'), { id, at: Date.now(), from: String(from || '').slice(0, 80), name: String(m.name || m.program).slice(0, 80), workspace: m.workspace, program: String(m.program), args: m.args.map(String), cwd: m.cwd || '', ram: +m.ram || 0, vram: +m.vram || 0 });
  pump().catch(() => {});
  return { id };
}
async function cancel(id) {
  const j = state(id); if (!j) return { ok: true };
  if (j.state === 'running') await new Promise((res) => off.execFile('taskkill', ['/pid', String(j.pid), '/t', '/f'], { windowsHide: true }, () => res()));
  if (j.state === 'running' || j.state === 'queued') { j.cancelled = true; save(j); }
  return { ok: true };
}
// Finished jobs go after 7 days (at once when the other computer has taken the files), workspaces after 30 unused days.
async function tidy(now = Date.now()) {
  for (const j of jobs()) if ((j.state === 'done' || j.state === 'failed') && now - j.at > 7 * 864e5) await fsp.rm(jobDir(j.id), { recursive: true, force: true }).catch(() => {});
  const used = new Set(jobs().map((j) => j.workspace));
  for (const n of dirs(path.join(root(), 'ws'))) {
    if (n.endsWith('.json') || n.endsWith('.tmp') || used.has(n)) continue;
    try { if (now - (await fsp.stat(manifestPath(n))).mtimeMs > 30 * 864e5) { await fsp.rm(wsDir(n), { recursive: true, force: true }); await fsp.rm(manifestPath(n), { force: true }); } } catch {}
  }
}

// ---------- the calls of another computer (remote.js has checked the pairing key) ----------
const body = async (req, limit = 32 << 20) => { const parts = []; let n = 0; for await (const d of req) { n += d.length; if (n > limit) throw new Error('too big'); parts.push(d); } return JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); };
async function handle(req, res, u) {
  const json = (code, v) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(v)); };
  const q = (k) => u.searchParams.get(k) || '';
  try {
    const [, , what, id, sub] = u.pathname.split('/');
    if (what === 'info') return json(200, await info());
    if (!lend()) return json(403, { error: `${os.hostname()} does not lend its power (Claude Hub > Computers there).` });
    if (what === 'sync' && req.method === 'POST') { const m = await body(req); return json(200, await sync(m.workspace, m.files || [])); }
    if (what === 'file' && req.method === 'PUT') return json(200, await put(q('ws'), q('p'), q('sha'), req));
    if (what === 'job' && !id && req.method === 'POST') return json(200, submit(await body(req), q('from')));
    if (what !== 'job' || !ID.test(id || '')) return json(404, { error: 'unknown call' });
    if (req.method === 'DELETE') { await cancel(id); if (q('drop')) await fsp.rm(jobDir(id), { recursive: true, force: true, maxRetries: 3 }).catch(() => {}); return json(200, { ok: true }); }
    const j = state(id); if (!j) return json(404, { error: 'no such job there' });
    if (sub === 'file') {
      const p = inside(path.join(jobDir(id), 'out'), q('p')); let st = null; try { st = p && await fsp.stat(p); } catch {}
      if (!st || !st.isFile()) return json(404, { error: 'no such file' });
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(st.size) });
      return await pipeline(fs.createReadStream(p, { end: Math.max(0, st.size - 1) }), res);
    }
    const d = jobDir(id);
    return json(200, { id, name: j.name, state: j.state, code: j.code, why: j.why || j.waits, log: tail(path.join(d, 'out.jsonl')), err: tail(path.join(d, 'err.txt'), 3000), outputs: await outputs(id) });
  } catch (e) { if (res.headersSent) res.destroy(); else json(400, { error: String(e.message || e) }); }
}
let timer = null;
function start() {
  if (timer) return;
  timer = setInterval(() => pump().catch(() => {}), 2000); timer.unref();
  setInterval(() => tidy().catch(() => {}), 6 * 3600e3).unref();
}
module.exports = { handle, start, onBusy, info, sync, submit, cancel, state, pump, tidy, inside, program, root };
