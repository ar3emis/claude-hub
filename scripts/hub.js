'use strict';
// Everything around the code: install, test, publish and stay up to date.
//   node scripts/hub.js install          first time on a computer: build, install, start (also: reinstall this folder)
//   node scripts/hub.js ship -m "what"   after a change: get GitHub's changes, test, leak check, build, push, install here
//   node scripts/hub.js sync             get GitHub's changes, test and build them (the Hub runs this by itself)
//   node scripts/hub.js swap             put the last build in place and restart the Hub (Claude chats keep running)
//   node scripts/hub.js voice            optional: Python packages and speech models for dictation
//   node scripts/hub.js test | check | status
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process'), crypto = require('crypto');
const ROOT = path.join(__dirname, '..'), WIN = process.platform === 'win32';
const DATA = process.env.CLAUDEHUB_DATA || path.join(process.env.APPDATA || os.homedir(), 'ClaudeHub');
const INFO = path.join(DATA, 'source.json'), LOCK = path.join(DATA, 'source.lock'), LOG = path.join(DATA, 'update.log');
const PROGRAMS = path.join(process.env.LOCALAPPDATA || os.homedir(), 'Programs', 'claude-hub');
const APP = 'Claude Hub.exe';
const durable = require('../src/engine/durable');
// Copied program files are flushed to the disk: a crash right after an update left them full of zeros (2026-12-30).
function flush(p) {
  if (fs.statSync(p).isDirectory()) { for (const n of fs.readdirSync(p)) flush(path.join(p, n)); return; }
  const fd = fs.openSync(p, 'r+'); try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
// Offline tests: throwaway data folders, no account and no quota used.
const TESTS = ['syntax', 'signout', 'workdir', 'offmain', 'farm', 'typed', 'lazytools', 'memlimit', 'copylink', 'remotetab', 'fartheme', 'relink', 'dragscroll', 'hands', 'blankguard', 'renderguard', 'delegate', 'live', 'openinput', 'handoff', 'gpusched', 'slotturn', 'uistate', 'modelbox', 'swaponce', 'spent', 'quota', 'tempstore', 'voicefast', 'companion', 'companionear', 'subchats', 'subreply', 'hubsend', 'section', 'peers', 'slotowner', 'slotgone', 'slotdone', 'slotwake', 'slotlock', 'autoclean', 'jobslot', 'winctl', 'runkind', 'extquota', 'cut', 'localwait', 'schedlist', 'keeper', 'efforts', 'refused', 'drop', 'burn', 'route-quota', 'hosted', 'recover', 'onecopy', 'killed', 'steer', 'oncetold', 'openasks', 'flows', 'reset', 'lifecycle', 'nighthold', 'prune', 'mediapath', 'accounts', 'media-cleanup', 'durable'];

const say = (m) => { console.log(m); try { fs.mkdirSync(DATA, { recursive: true }); fs.appendFileSync(LOG, `${new Date().toISOString()} ${m}\n`); } catch {} };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
const info = () => readJson(INFO);
function setInfo(patch) { fs.mkdirSync(DATA, { recursive: true }); const j = Object.assign(info(), patch); durable.write(INFO, JSON.stringify(j, null, 2)); return j; }
function run(cmd, args, o) {
  const r = cp.spawnSync(cmd, args, Object.assign({ cwd: ROOT, encoding: 'utf8', windowsHide: true, maxBuffer: 1 << 28 }, o));
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${cmd} ${args.slice(0, 3).join(' ')} failed: ${String(r.stderr || r.stdout || '').trim().slice(-1500)}`);
  return String(r.stdout || '').trim();
}
const git = (...a) => run('git', a, { env: Object.assign({}, process.env, { GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }) });
const quiet = (f, d) => { try { return f(); } catch { return d; } };
const npm = (...a) => run(WIN ? 'cmd.exe' : 'npm', WIN ? ['/d', '/s', '/c', 'npm', ...a] : a);
const head = () => git('rev-parse', 'HEAD');
const dirty = () => git('status', '--porcelain') !== '';

async function locked(fn) { // one install, ship or sync at a time
  fs.mkdirSync(DATA, { recursive: true });
  for (let i = 0; ; i++) {
    try { fs.writeFileSync(LOCK, String(process.pid), { flag: 'wx' }); break; } catch {
      const pid = +quiet(() => fs.readFileSync(LOCK, 'utf8'), 0);
      const alive = pid && quiet(() => (process.kill(pid, 0), true), false);
      if (!alive) { quiet(() => fs.unlinkSync(LOCK)); continue; }
      if (i > 150) throw new Error('another update is still running');
      await sleep(2000);
    }
  }
  try { return await fn(); } finally { quiet(() => fs.unlinkSync(LOCK)); }
}

// This folder's git: the leak check before each commit, and a public identity without an email address.
function setupGit() {
  if (!fs.existsSync(path.join(ROOT, '.git'))) return false;
  git('config', 'core.hooksPath', '.githooks');
  git('config', 'core.fsync', 'committed,reference'); // git keeps what it says it wrote, also through a power cut
  const me = quiet(() => JSON.parse(run('gh', ['api', 'user'])), null);
  if (me && me.login) { git('config', 'user.name', me.login); git('config', 'user.email', `${me.id}+${me.login}@users.noreply.github.com`); }
  const owner = (/github\.com[/:]([^/]+)\//.exec(quiet(() => git('remote', 'get-url', 'origin'), '')) || [])[1];
  return !!(me && owner && me.login.toLowerCase() === owner.toLowerCase());
}
function deps() {
  const want = crypto.createHash('sha1').update(fs.readFileSync(path.join(ROOT, 'package-lock.json'))).digest('hex');
  const mark = path.join(ROOT, 'node_modules', '.hub-lock');
  if (quiet(() => fs.readFileSync(mark, 'utf8'), '') === want) return;
  say('Installing packages...'); npm('ci', '--no-audit', '--no-fund'); fs.writeFileSync(mark, want);
}
async function test() {
  say(`Running ${TESTS.length} tests...`);
  // Everything the tests write goes into one folder that is removed afterwards: left behind, it was 0.6 GB a run and
  // helped fill the drive (2026-12-30: 21.7 GB). A folder of a run that was cut off goes at the next one.
  const tmp = os.tmpdir(), wipe = (d) => quiet(() => fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }));
  for (const n of quiet(() => fs.readdirSync(tmp), [])) if (/^hub-tests-/.test(n) && Date.now() - quiet(() => fs.statSync(path.join(tmp, n)).mtimeMs, Date.now()) > 6 * 3600e3) wipe(path.join(tmp, n));
  const own = fs.mkdtempSync(path.join(tmp, 'hub-tests-'));
  try { await testIn(Object.assign({}, process.env, { TEMP: own, TMP: own, TMPDIR: own })); } finally { wipe(own); }
}
async function testIn(env) {
  let bad = [];
  const left = TESTS.slice();
  const one = (t, limit) => new Promise((res) => cp.execFile(process.execPath, [path.join('test', t + '.js')], { cwd: ROOT, env, windowsHide: true, timeout: limit, maxBuffer: 1 << 26 }, (e, out, err) => { if (e) bad.push({ t, why: `${t}: ${e.killed ? `stopped after ${limit / 1000} s. ` : ''}${String(err || out || e.message).trim().slice(-600)}` }); res(); }));
  await Promise.all(Array.from({ length: 6 }, async () => { while (left.length) { const t = left.shift(); await one(t, t === 'renderguard' ? 900e3 : 180e3); } }));
  // A busy computer makes tests run out of time. What failed runs again, one at a time; only a third failure counts.
  if (bad.length) {
    const again = bad.map((b) => b.t); bad = [];
    say(`Running ${again.join(', ')} again, one at a time...`);
    for (const t of again) { // disks stay full for a minute or two at a time: wait a little and give it one more go
      const n = bad.length; await one(t, 900e3); if (bad.length > n) { bad.length = n; await sleep(45e3); await one(t, 900e3); }
    }
  }
  if (bad.length) throw new Error('Tests failed:\n' + bad.map((b) => b.why).join('\n---\n'));
  say('Tests passed.');
}
function build() {
  let out = 'dist-hub';
  try { fs.rmSync(path.join(ROOT, out), { recursive: true, force: true }); } catch { out = 'dist-hub-' + Date.now(); } // in use: build beside it
  say('Building...');
  // The builder may download parts. Node gives up on an address after 250 ms, too soon for a slow connection.
  const slow = '--network-family-autoselection-attempt-timeout';
  const env = Object.assign({}, process.env, process.allowedNodeEnvironmentFlags.has(slow) ? { NODE_OPTIONS: `${process.env.NODE_OPTIONS || ''} ${slow}=10000`.trim() } : {});
  for (let i = 1; ; i++) {
    try { run(process.execPath, [path.join(ROOT, 'node_modules', 'electron-builder', 'cli.js'), '--win', 'dir', '--x64', '--publish', 'never', `--config.directories.output=${out}`], { env }); break; } catch (e) {
      if (i >= 3 || !/RequestError|ETIMEDOUT|ECONNRESET|ENOTFOUND|EAI_AGAIN/.test(e.message)) throw e;
      say('A download failed. Trying the build again...');
    }
  }
  const dir = path.join(ROOT, out, 'win-unpacked');
  const asar = require(path.join(ROOT, 'node_modules', '@electron', 'asar')); const f = path.join(dir, 'resources', 'app.asar');
  (function same(d) { // the build holds exactly this source
    for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
      const r = path.join(d, e.name); if (e.name === '__pycache__') continue; if (e.isDirectory()) { same(r); continue; }
      if (!asar.extractFile(f, r).equals(fs.readFileSync(path.join(ROOT, r)))) throw new Error('the build differs from the source: ' + r);
    }
  })('src');
  setInfo({ dir: ROOT, build: dir, buildCommit: quiet(head, '') });
}

const ps = (script) => run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script]);
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
const running = () => quiet(() => run('tasklist', ['/FI', `IMAGENAME eq ${APP}`, '/NH']).includes(APP), false);
function target() { // where the Hub is installed on this computer
  const known = info().exe; if (known && fs.existsSync(known)) return path.dirname(known);
  const old = quiet(() => fs.readdirSync(PROGRAMS), []).filter((d) => /^app(-|$)/.test(d) && fs.existsSync(path.join(PROGRAMS, d, APP))).sort((a, b) => fs.statSync(path.join(PROGRAMS, b)).mtimeMs - fs.statSync(path.join(PROGRAMS, a)).mtimeMs)[0];
  return path.join(PROGRAMS, old || 'app');
}
// Started apart from the Hub and from any chat, because it restarts the Hub.
function swapLater() {
  const line = `${path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'conhost.exe')} --headless "${process.execPath}" "${__filename}" swap`;
  const r = ps(`(Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine=${q(line)}}).ReturnValue`);
  if (r !== '0') throw new Error('could not start the installer (' + r + ')');
}
// The visible part of an update: a small window with a progress bar (update-window.ps1), fed through a status file.
function progressWindow() {
  const file = path.join(DATA, 'update-progress.json');
  const step = (pct, text, more) => quiet(() => fs.writeFileSync(file, JSON.stringify(Object.assign({ pct, text }, more))));
  step(5, 'Getting ready');
  if (WIN) quiet(() => cp.spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', path.join(__dirname, 'update-window.ps1'), '-Status', file, '-Installer', String(process.pid)], { detached: true, stdio: 'ignore' }).unref());
  return step;
}
// A restart waits while you type or dictate (uistate.js), however long you keep at it, up to an hour. A Hub from before
// that file existed cannot say: then it waits until the keyboard and mouse have been quiet for 2 minutes.
async function whenNotTyping() {
  { const j = info(); if (j.buildCommit && j.installedCommit === j.buildCommit) return; } // nothing to install: no reason to wait
  if (!FORCE && heavyJobs().length) return; // swap() leaves the Hub alone then: no reason to wait either
  const ui = require('../src/engine/uistate'); let said = false;
  for (const t0 = Date.now(); running() && Date.now() - t0 < 60 * 60e3; await sleep(2000)) {
    const now = ui.load(DATA);
    if (now ? !ui.busy(now) : idleSeconds() >= 120) return;
    if (!said) { said = true; say('Waiting to restart: someone is typing.'); }
  }
}
const idleSeconds = () => quiet(() => +ps("Add-Type 'using System;using System.Runtime.InteropServices;public class I{[StructLayout(LayoutKind.Sequential)]public struct L{public uint s;public uint t;}[DllImport(\"user32.dll\")]public static extern bool GetLastInputInfo(ref L l);public static uint S(){L l=new L();l.s=8;GetLastInputInfo(ref l);return ((uint)Environment.TickCount-l.t)/1000;}}'; [I]::S()"), 1e9);
// Heavy jobs that run now (Unreal, renders: the list job-run.ps1 keeps). The Hub is not restarted under them: a restart
// costs memory at the worst moment and the chat that drives the job loses touch with it for a while.
function heavyJobs() {
  try {
    const f = path.join(process.env.CLAUDEHUB_JOBDIR || path.join(os.homedir(), '.claude', 'tools', 'jobs'), 'jobs.json');
    const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
    return [].concat(JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, ''))).filter((j) => j && j.running && +j.pid && alive(+j.pid)).map((j) => String(j.name || 'a heavy job'));
  } catch { return []; }
}
const FORCE = process.argv.includes('--force');
async function swap(first) {
  // Installed already: no restart (2026-12-23: the state stayed "ready" after an update, so the Hub put the same build in place
  // again and again while nobody was at the keyboard). "install" does it anyway.
  { const j = info(); if (!first && j.buildCommit && j.installedCommit === j.buildCommit) { setInfo({ state: 'current', text: 'Up to date.' }); say('This version is already installed.'); return; } }
  if (!first && !FORCE) { const h = heavyJobs(); if (h.length) { setInfo({ state: 'ready', text: `A new version is ready. It installs when the running jobs are done (${h.length} now: Unreal or a render).` }); say('Not restarting the Hub now: heavy jobs are running. It installs by itself when they are done.'); return; } }
  const show = first ? () => {} : progressWindow();
  try { await replace(first, show); } catch (e) { show(100, 'The update did not go through: ' + e.message, { done: true, failed: true }); throw e; }
}
async function replace(first, show) {
  const j = info(), to = target(), res = path.join(to, 'resources'), from = j.build;
  if (!from || !fs.existsSync(path.join(from, 'resources', 'app.asar'))) throw new Error('there is no build to install');
  if (!first) for (let i = 8; i > 0; i--) { show(5 + (8 - i), `Restarting in ${i} s. Chats keep running, and the Hub opens again by itself.`); await sleep(1000); } // lets the chat or window that asked finish its line
  const was = running();
  if (!first) await whenNotTyping(); // you may have started again during the countdown
  show(20, 'Closing Claude Hub');
  for (let i = 0; i < 60 && running(); i++) { quiet(() => run('taskkill', ['/F', '/IM', APP])); await sleep(1000); }
  if (running()) throw new Error('Claude Hub did not close');
  const engine = (d) => quiet(() => crypto.createHash('sha1').update(fs.readFileSync(path.join(d, 'v8_context_snapshot.bin'))).digest('hex'), '');
  const asar = path.join(res, 'app.asar'), prev = path.join(DATA, 'previous-build');
  const full = engine(from) !== engine(to);
  const put = async (src, dst) => { for (let i = 0; ; i++) { try { fs.cpSync(src, dst, { recursive: true, force: true }); flush(dst); return; } catch (e) { if (i > 15) throw e; await sleep(1000); } } };
  show(35, 'Keeping a copy of the current version');
  if (!full) { fs.rmSync(prev, { recursive: true, force: true }); fs.mkdirSync(prev, { recursive: true }); for (const n of ['app.asar', 'app.asar.unpacked']) if (fs.existsSync(path.join(res, n))) await put(path.join(res, n), path.join(prev, n)); }
  show(55, 'Installing the new version');
  if (full) await put(from, to); else for (const n of ['app.asar', 'app.asar.unpacked']) await put(path.join(from, 'resources', n), path.join(res, n));
  const exe = path.join(to, APP);
  setInfo({ exe, installedCommit: j.buildCommit, installedAt: Date.now(), state: 'current', text: 'Up to date.' });
  show(75, 'Opening Claude Hub');
  const start = () => cp.spawn(exe, !first ? ['--at-login', '--updated'] : was ? ['--at-login'] : [], { detached: true, stdio: 'ignore', cwd: to, env: Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'ELECTRON_RUN_AS_NODE')) }).unref();
  start();
  for (let i = 1; i <= 15; i++) { await sleep(1000); show(75 + Math.round(i * 1.5), 'Opening Claude Hub'); }
  if (!running() && !full && fs.existsSync(path.join(prev, 'app.asar'))) { // it does not start: back to the version that did
    for (const n of ['app.asar', 'app.asar.unpacked']) if (fs.existsSync(path.join(prev, n))) await put(path.join(prev, n), path.join(res, n));
    setInfo({ failedCommit: j.buildCommit, installedCommit: '' }); start(); throw new Error('the new version did not start; the previous one is back');
  }
  show(100, 'Updated. Claude Hub is open.', { done: true });
  say(`Installed ${String(j.buildCommit).slice(0, 7)} in ${to}`);
}

function pull() { // GitHub's changes under ours; a real conflict is left for a person (or a chat) to solve
  git('fetch', '--quiet', 'origin', 'main');
  if (git('rev-list', '--count', 'HEAD..origin/main') === '0') return false;
  try { git('pull', '--quiet', '--rebase', '--autostash', 'origin', 'main'); } catch (e) { quiet(() => git('rebase', '--abort')); throw new Error('GitHub has changes that conflict with the ones here. Merge them by hand, then ship again.\n' + e.message); }
  if (git('ls-files', '-u')) throw new Error('GitHub has changes that conflict with the uncommitted ones here. Solve the marked files, then ship again.');
  return true;
}
async function ship(msg) {
  setInfo({ owner: setupGit() }); say('Getting changes from GitHub...'); pull(); deps(); await test();
  if (dirty()) {
    if (!msg) throw new Error('say what changed: node scripts/hub.js ship -m "what changed"');
    git('add', '-A'); say(run(process.execPath, [path.join(__dirname, 'check-private.js'), '--staged'])); git('commit', '-q', '-m', msg);
  }
  build(); git('push', '-q', 'origin', 'HEAD:main'); say(`Pushed ${head().slice(0, 7)} to GitHub.`);
  if (WIN && !FORCE && heavyJobs().length) { setInfo({ state: 'ready', text: 'A new version is ready. It installs when the running Unreal and render jobs are done.' }); say('Unreal or a render is running: the Hub is not restarted now. This version installs by itself when they are done and you are away from the keyboard.'); }
  else if (WIN) { swapLater(); say('The Hub restarts with this version in about 10 seconds. Claude chats keep running.'); }
}
async function sync() {
  const st = (state, text) => { setInfo({ checkedAt: Date.now(), state, text }); return state; };
  git('fetch', '--quiet', 'origin', 'main');
  const behind = +git('rev-list', '--count', 'HEAD..origin/main'), ahead = +git('rev-list', '--count', 'origin/main..HEAD');
  if (dirty()) return st(behind ? 'waiting' : 'current', behind ? 'GitHub has a newer version, but this folder has unfinished changes. Publish them first.' : 'This folder has unfinished changes.');
  if (behind) pull();
  if (ahead) git('push', '-q', 'origin', 'HEAD:main');
  const j = info(), h = head();
  if (j.failedCommit === h) return st('error', 'The newest version did not start here, so the previous one was kept.');
  if (j.installedCommit === h) return st('current', 'Up to date.');
  if (j.buildCommit !== h || !fs.existsSync(path.join(j.build || '', 'resources', 'app.asar'))) { deps(); await test(); build(); }
  return st('ready', 'A new version is ready and installs when you are away from the computer for a moment.');
}
async function install() {
  if (!WIN) throw new Error('installing works on Windows only; "npm start" runs the app from this folder');
  const owner = setupGit(); setInfo({ owner }); deps(); build();
  if (info().autoUpdate == null) setInfo({ autoUpdate: owner });
  await swap(true);
  const exe = info().exe, lnk = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Claude Hub.lnk');
  ps(`$s=(New-Object -ComObject WScript.Shell).CreateShortcut(${q(lnk)}); $s.TargetPath=${q(exe)}; $s.WorkingDirectory=${q(path.dirname(exe))}; $s.Save()`);
  say('Claude Hub is installed and in the Start menu. ' + (info().autoUpdate ? 'It follows GitHub by itself.' : 'Automatic updates are off (Settings > More).'));
}
function voice() {
  const o = { stdio: 'inherit' };
  run('python', ['-m', 'pip', 'install', 'faster-whisper', 'numpy', 'sherpa-onnx', 'onnxruntime', 'ptts', 'comtypes', ...(quiet(() => run('nvidia-smi', ['-L']), '') ? ['nvidia-cublas-cu12', 'nvidia-cudnn-cu12'] : [])], o);
  const dir = path.join(PROGRAMS, 'speech-models');
  for (const m of ['large-v3-turbo', 'small.en']) if (!fs.existsSync(path.join(dir, m, 'model.bin'))) run('python', ['-c', 'import sys;from faster_whisper.utils import download_model;download_model(sys.argv[1],output_dir=sys.argv[2])', m, path.join(dir, m)], o);
  const fast = path.join(dir, 'parakeet-v3'); // reads everything; the two above only step in when it cannot
  if (!fs.existsSync(path.join(fast, 'encoder.int8.onnx'))) run('python', ['-c', [
    'import sys,tarfile,urllib.request,os,shutil', 'n="sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8"; d=sys.argv[1]; t=d+".part"', 'shutil.rmtree(t,ignore_errors=True); os.makedirs(t)',
    'r=urllib.request.urlopen("https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/"+n+".tar.bz2")', 'a=tarfile.open(fileobj=r,mode="r|bz2")',
    'for m in a:', '    if m.isfile() and "/test_wavs/" not in m.name: open(os.path.join(t,os.path.basename(m.name)),"wb").write(a.extractfile(m).read())', 'shutil.rmtree(d,ignore_errors=True); os.rename(t,d)'].join('\n'), fast], o);
  const comp = path.join(dir, 'companion'); // the voice companion: finding speech, telling voices apart, hearing that you have finished, speaking (Phonon)
  run('python', ['-c', [
    'import sys,urllib.request,os', 'd=sys.argv[1]; g="https://github.com/k2-fsa/sherpa-onnx/releases/download/"; h="https://huggingface.co/"', 'm=h+"gradium/phonon-31m-en/resolve/92741c5b07d085ff840e26fea8ce43110b87852f/"; v=h+"gradium/phonon-voices/resolve/48cc4f312168a83651a71485b58640f09ad4bc36/voices/"',
    'f={"silero_vad.onnx":g+"asr-models/silero_vad.onnx","speaker.onnx":g+"speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx","smart-turn.onnx":h+"pipecat-ai/smart-turn-v3/resolve/main/smart-turn-v3.2-cpu.onnx"}',
    'f.update({"phonon/"+n:m+n for n in ("config.json","model.q8.gguf","tokenizer.json","default-voice.safetensors")})',
    'f.update({"phonon/voices/"+n+".safetensors":v+i+".safetensors" for n,i in (("delia","nGzMHMPAWGaJFHOo"),("hadley","bXwrkHhURL1VFJdG"),("zoey","NbpkqMVS3CJeq2j8"),("everly","vjFyp2BcCyTlUmYb"),("maeve","6PWnV0Nq4wu7RVBT"),("lottie","m9MxpY6IUGXtWp76"))})',
    'for n,u in f.items():', '    p=os.path.join(d,*n.split("/"))', '    if not os.path.exists(p): os.makedirs(os.path.dirname(p),exist_ok=True); urllib.request.urlretrieve(u,p+".part"); os.replace(p+".part",p)'].join('\n'), comp], o);
  // Hindi and Bengali for the voice companion: a small Whisper to tell the language and AI4Bharat's recognizers (MIT), and,
  // with an NVIDIA card, OmniVoice to speak them in her voice (code Apache 2.0, weights CC BY-NC), in a Python of its own.
  run('python', ['-c', [
    'import sys,os', 'from huggingface_hub import hf_hub_download as get', 'd=sys.argv[1]',
    'for n in ("encoder","decoder"): get("csukuangfj/sherpa-onnx-whisper-tiny","tiny-"+n+".int8.onnx",local_dir=os.path.join(d,"lang-id"))',
    'for f in ("tokens.txt","hi/model.int8.onnx","bn/model.int8.onnx"): get("NiranjanYadavIN/indicconformer-sherpa-onnx",f,local_dir=os.path.join(d,"indic-asr"))'].join('\n'), dir], o);
  if (quiet(() => run('nvidia-smi', ['-L']), '')) {
    const venv = path.join(dir, 'indic-venv'), py = path.join(venv, ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']));
    if (!fs.existsSync(py)) run('python', ['-m', 'venv', venv], o);
    run(py, ['-m', 'pip', 'install', 'torch', 'torchaudio', '--index-url', 'https://download.pytorch.org/whl/cu128'], o);
    run(py, ['-m', 'pip', 'install', 'omnivoice', 'soundfile'], o);
    run('python', ['-c', 'import sys;from huggingface_hub import snapshot_download;snapshot_download("k2-fsa/OmniVoice",local_dir=sys.argv[1])', path.join(dir, 'omnivoice')], o);
  } else say('No NVIDIA card: she understands Hindi and Bengali, but cannot speak them.');
  say('Speech is ready. Restart Claude Hub.');
}

(async () => {
  const [cmd, ...a] = process.argv.slice(2); const mi = a.findIndex((x) => x === '-m' || x === '--message');
  if (cmd === 'ship') await locked(() => ship(mi >= 0 ? a[mi + 1] : ''));
  else if (cmd === 'sync') { try { say('sync: ' + await locked(sync)); } catch (e) { setInfo({ checkedAt: Date.now(), state: 'error', text: e.message.slice(0, 600) }); throw e; } }
  else if (cmd === 'swap') { await whenNotTyping(); await locked(() => swap(false)); } // waits before taking the lock, so publishing is not held up
  else if (cmd === 'install') await locked(install);
  else if (cmd === 'test') await test();
  else if (cmd === 'check') console.log(run(process.execPath, [path.join(__dirname, 'check-private.js')]));
  else if (cmd === 'voice') voice();
  else if (cmd === 'status') console.log(JSON.stringify(info(), null, 2));
  else { console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 9).map((l) => l.replace(/^\/\/ ?/, '')).join('\n')); process.exitCode = cmd ? 1 : 0; }
})().catch((e) => { say('Failed: ' + e.message); process.exit(1); });
