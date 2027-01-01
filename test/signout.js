'use strict';
// A sign-in has an end date: it is shown ahead of time, and a chat that finds its account signed out goes on with another.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-signout-')); process.env.CLAUDEHUB_DATA = D; process.env.CLAUDEHUB_NO_WISP = '1';
const claude = require('../src/engine/claude'); claude.run = async () => ({ out: '{}' }); claude.authStatus = async () => ({ loggedIn: true });
const usage = require('../src/engine/usage'); usage.fetchUsage = async () => ({ five: { pct: 0 }, week: { pct: 0 }, scoped: {} });
const store = require('../src/engine/store'), runner = require('../src/engine/runner'), router = require('../src/engine/router'), hosted = require('../src/engine/hosted');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 300000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timed out: ' + what); await wait(50); } };
const FAKE = path.join(D, 'fake.js'), N = path.join(D, 'runs');
fs.writeFileSync(FAKE, `const fs=require('fs');fs.appendFileSync(${JSON.stringify(N)},'x');const n=fs.readFileSync(${JSON.stringify(N)},'utf8').length;
process.stdin.once('data',()=>{console.log(JSON.stringify(n===1?{type:'result',is_error:true,result:'Failed to authenticate: this login reached its time limit and cannot be renewed.'}:{type:'result',result:'done'}));setTimeout(()=>process.exit(n===1?1:0),100)});`);
const acct = (id, days) => { const configDir = path.join(D, id); fs.mkdirSync(configDir, { recursive: true }); fs.writeFileSync(path.join(configDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { refreshToken: 'x', refreshTokenExpiresAt: Date.now() + days * 864e5 } })); return { id, label: id, color: '#fff', configDir, enabled: true, signedIn: true, cooldownUntil: 0, usage: { five: { pct: 0 }, week: { pct: 0 }, scoped: {} } }; };
(async () => {
  const notes = []; runner.on('hub-notify', (n) => notes.push(n.title));
  const soon = acct('soon', 2), gone = acct('gone', -1), fine = acct('fine', 20);
  for (const a of [soon, gone, fine]) { await runner.refreshAccount(a); await runner.refreshAccount(a); }
  assert.deepStrictEqual(notes, ['soon: sign in again soon', 'gone is signed out'], 'each is said once');
  assert.ok(soon.signedIn && fine.signedIn && !gone.signedIn);
  assert.strictEqual(router.headroom({ enabled: true, signedIn: true, loginEnds: Date.now() - 1000 }, 'sonnet').blocked, 'signed out');

  assert.ok(hosted.install()); runner.hosting = true; runner.hostCmd = () => [process.execPath, [FAKE]];
  runner.scheduleUsage = () => {}; runner.syncHomeCopy = async () => {}; runner.stopOutsideCopies = async () => []; runner.copyTranscript = () => true;
  store.state.accounts.push(acct('a', 20), acct('b', 20));
  const s = runner.createSession({ modelMode: 'sonnet', title: 't', accountMode: 'a' }); s.titleManual = s.autoTitled = true; s.cwd = D;
  runner.send(s.id, 'JOB');
  await until(() => store.readEvents(s.id).some((e) => e.k === 'result' && e.ok), 'the other account finishes the job'); await until(() => !runner.procs.size, 'ended');
  assert.strictEqual(s.accountId, 'b'); assert.strictEqual(store.account('a').signedIn, false); assert.strictEqual(s.status, 'idle');
  const ev = store.readEvents(s.id); assert.ok(ev.some((e) => e.k === 'notice' && /a is signed out/.test(e.text))); assert.ok(!ev.some((e) => e.k === 'error'), JSON.stringify(ev.filter((e) => e.k === 'error')));
  // one passing "Not logged in" with a good login saved: the same account tries again and stays signed in
  fs.writeFileSync(N, ''); fs.writeFileSync(FAKE, fs.readFileSync(FAKE, 'utf8').replace('Failed to authenticate: this login reached its time limit and cannot be renewed.', 'Not logged in \u00b7 Please run /login'));
  runner.dropWait = 0;
  const t = runner.createSession({ modelMode: 'sonnet', title: 'u', accountMode: 'b' }); t.titleManual = t.autoTitled = true; t.cwd = D;
  runner.send(t.id, 'JOB');
  await until(() => store.readEvents(t.id).some((e) => e.k === 'result' && e.ok), 'the retry finishes'); await until(() => !runner.procs.size, 'ended');
  assert.strictEqual(store.account('b').signedIn, true, 'not signed out'); assert.strictEqual(t.accountId, 'b');
  // signing in again is seen even while a chat is counted on the account
  const b = store.account('b'); b.signedIn = false; runner.running.b = 1; await runner.refreshAccount(b); assert.ok(b.signedIn, 'asked again while busy'); runner.running.b = 0;
  console.log('SIGNOUT OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e.stack); process.exit(1); });
