'use strict';
// A chat whose account runs out while its background commands still run does not stand still: its process is ended and it goes
// on with another account; when every account is out it goes on by itself once one has quota. A stand-in replaces the CLI.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert'), cp = require('child_process');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-quota-')); process.env.CLAUDEHUB_DATA = D; process.env.CLAUDEHUB_NO_WISP = '1';
const claude = require('../src/engine/claude'), GOT = path.join(D, 'got.txt'); claude.run = async () => ({ out: '{}' });
const usage = require('../src/engine/usage'); usage.fetchUsage = async (a) => a.usage;
require('../src/engine/nighthold').active = () => false;
const store = require('../src/engine/store'), runner = require('../src/engine/runner'), loc = require('../src/engine/local'); loc.workerReady = () => false; require('../src/engine/providers').pick = () => null;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 15000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timed out: ' + what); await wait(50); } };
let out = new Set(['a']);
// Out of quota: says so and then waits for a background command, like Claude Code does.
const code = (acct) => `process.stdin.once('data',d=>{require('fs').appendFileSync(${JSON.stringify(GOT)},JSON.stringify({a:${JSON.stringify(acct)},t:String(d)})+'\\n');` + (out.has(acct)
  ? "console.log(JSON.stringify({type:'result',is_error:true,result:\"You've hit your 5-hour limit · resets 5:30pm\"}));setTimeout(()=>{},60000)"
  : "console.log(JSON.stringify({type:'result',is_error:false,result:'done'}));process.exit(0)") + '});';
claude.envFor = (a) => ({ ...process.env, WHO: a.id });
claude.spawn = (exe, args, o) => cp.spawn(process.execPath, ['-e', code(o.env.WHO)], { stdio: o.stdio, windowsHide: true });
(async () => {
  const acct = (id) => ({ id, label: id, color: '#fff', configDir: path.join(D, id), enabled: true, signedIn: true, cooldownUntil: 0, usage: { five: { pct: 0 }, week: { pct: 0 }, scoped: {} } });
  store.state.accounts.push(acct('a'), acct('b'));
  Object.assign(runner, { scheduleUsage() {}, stopOutsideCopies: async () => [], syncHomeCopy: async () => {}, moveTo: async (sid, id) => { store.session(sid).accountId = id; return {}; }, quotaGrace: 300 });
  const got = () => { try { return fs.readFileSync(GOT, 'utf8').trim().split('\n').map((x) => JSON.parse(x)); } catch { return []; } };
  const mk = () => { const s = runner.createSession({ modelMode: 'sonnet', title: 't' }); s.titleManual = s.autoTitled = true; s.cwd = D; s.accountMode = 'a'; s.accountId = 'a'; return s; };
  let s = mk(); runner.send(s.id, 'LONG JOB'); await until(() => got().length === 2 && !runner.procs.size, 'moved on');
  assert.deepStrictEqual(got().map((x) => x.a), ['a', 'b']); assert.ok(/LONG JOB[\s\S]*background/.test(got()[1].t)); assert.strictEqual(s.status, 'idle'); assert.ok(!s.quotaWait);

  out = new Set(['a', 'b']); for (const a of store.state.accounts) a.cooldownUntil = 0; fs.writeFileSync(GOT, '');
  s = mk(); runner.send(s.id, 'JOB TWO'); await until(() => s.quotaWait && !runner.procs.size, 'waits for quota');
  const n = got().length; assert.strictEqual(runner.resumeQuota(), 0, 'nothing has quota'); assert.ok(s.quotaWait);
  out = new Set(); store.state.accounts[1].cooldownUntil = 0; s.userStopped = false;
  assert.strictEqual(runner.resumeQuota(), 1); await until(() => got().length === n + 1 && !runner.procs.size, 'goes on'); assert.ok(/quota again[\s\S]*JOB TWO/.test(got()[n].t)); assert.ok(!s.quotaWait); assert.strictEqual(s.status, 'idle');
  s.quotaWait = { at: Date.now(), tier: 'sonnet', prompt: 'x' }; s.userStopped = true; assert.strictEqual(runner.resumeQuota(), 0); assert.ok(!s.quotaWait, 'a stopped chat stays stopped');
  console.log('QUOTA OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
