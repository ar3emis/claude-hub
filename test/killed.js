'use strict';
// Offline: a chat whose process is killed from outside says so in one line and continues by itself (at most 3 times), Stop does not,
// a real failure still shows its error, and the system prompt is not on the command line. A stand-in replaces the Claude CLI.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert'), cp = require('child_process');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-kill-')); process.env.CLAUDEHUB_DATA = D; process.env.CLAUDEHUB_NO_WISP = '1';
const claude = require('../src/engine/claude'); const got = path.join(D, 'got.txt'); const argsSeen = [];
const life = require('../src/engine/lifecycle');
assert.ok(life.killedOutside(4294967295, false, 'x') && life.killedOutside(1, false, 'Warning: sign-in ends soon\n') && !life.killedOutside(1, false, 'No conversation found') && !life.killedOutside(1, true, ''));
let mode = 'hang';
const code = (m) => `let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{require('fs').appendFileSync(${JSON.stringify(got)},JSON.stringify(t)+'\\n');` +
  (m === 'hang' ? 'setTimeout(()=>{},60000)' : m === 'fail' ? "process.stderr.write('Real failure text');process.exitCode=1" : "console.log(JSON.stringify({type:'result',is_error:false,result:'done'}))") + '});';
let last; claude.spawn = (exe, args, o) => { argsSeen.push(args); return (last = cp.spawn(process.execPath, ['-e', code(mode)], { stdio: o.stdio, windowsHide: true })); };
claude.run = async () => ({ out: '{}' });
const store = require('../src/engine/store'), runner = require('../src/engine/runner'); runner.liveInput = false; // the stand-in reads its input to the end; open input: test/live.js
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 120000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timeout: ' + f); await wait(50); } };
const lines = () => { try { return fs.readFileSync(got, 'utf8').trim().split('\n').map((x) => JSON.parse(x)); } catch { return []; } };
const kill = () => cp.execFileSync('powershell.exe', ['-NoProfile', '-Command', `Stop-Process -Id ${last.pid} -Force`], { windowsHide: true });
(async () => {
  store.state.accounts.push({ id: 'a', label: 'a', color: '#fff', configDir: path.join(D, 'acct'), enabled: true, signedIn: true, cooldownUntil: 0, usage: { five: { pct: 0 }, week: { pct: 0 }, scoped: {} } });
  const mk = () => { const s = runner.createSession({ modelMode: 'sonnet', title: 't' }); s.titleManual = true; s.autoTitled = true; s.cwd = D; return s; };
  runner.scheduleUsage = () => {}; runner.stopOutsideCopies = async () => []; runner.syncHomeCopy = async () => {}; runner.killWait = 300;
  const ev = (s, k) => store.readEvents(s.id).filter((e) => e.k === k).map((e) => e.text);
  let s = mk(); runner.send(s.id, 'MAKE A REMOTION CLIP'); await until(() => lines().length === 1);
  mode = 'ok'; kill(); await until(() => lines().length === 2 && !runner.procs.has(s.id));
  await wait(300);
  assert.ok(/stopped from outside[\s\S]*MAKE A REMOTION CLIP/.test(lines()[1])); assert.deepStrictEqual(ev(s, 'error'), []);
  assert.deepStrictEqual(ev(s, 'notice').filter((x) => /process was stopped/.test(x)), ['Chat process was stopped. Continuing.']);
  assert.deepStrictEqual(ev(s, 'user'), ['MAKE A REMOTION CLIP']); assert.strictEqual(s.status, 'idle'); assert.deepStrictEqual(s.openAsks, []);
  const a = argsSeen[0], i = a.indexOf('--append-system-prompt-file'); assert.ok(i > 0 && fs.readFileSync(a[i + 1], 'utf8').length > 100 && !a.includes('--append-system-prompt'));
  assert.ok(a.join(' ').length < 4000, 'command line stays short: ' + a.join(' ').length);
  // repeated kills: stops after three continues
  s = mk(); mode = 'hang'; let n = lines().length; runner.send(s.id, 'LOOP');
  for (let k = 1; k <= 4; k++) { await until(() => lines().length === n + k); kill(); await wait(200); }
  await wait(1500); assert.strictEqual(lines().length, n + 4, 'no fifth run'); assert.ok(!/stopped from outside[\s\S]*stopped from outside/.test(lines().pop()), 'prompt does not nest');
  assert.strictEqual(ev(s, 'error').length, 0); assert.ok(/Press Continue/.test(ev(s, 'notice').pop())); assert.strictEqual(runner.procs.has(s.id), false);
  // Stop stays stopped
  s = mk(); n = lines().length; runner.send(s.id, 'STOPME'); await until(() => lines().length === n + 1);
  await runner.stop(s.id); await wait(2500); assert.strictEqual(lines().length, n + 1, 'Stop does not continue'); assert.ok(!ev(s, 'notice').some((x) => /process was stopped/.test(x)));
  // a real failure shows its text
  s = mk(); mode = 'fail'; runner.send(s.id, 'FAIL'); await until(() => ev(s, 'error').length); assert.ok(/Real failure text/.test(ev(s, 'error')[0]));
  console.log('KILLED OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
