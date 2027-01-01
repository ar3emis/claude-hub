'use strict';
// An account runs out in the middle of a turn whose process stays open (subagents, background work): it is ended and the
// chat goes on with another account. A stand-in replaces the Claude CLI, under the real turn host.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-spent-')); process.env.CLAUDEHUB_DATA = D; process.env.CLAUDEHUB_NO_WISP = '1';
require('../src/engine/claude').run = async () => ({ out: '{}' });
require('../src/engine/usage').fetchUsage = async () => ({ five: { pct: 100, resetsAt: Date.now() + 3600e3 }, week: { pct: 10 }, scoped: {} });
const store = require('../src/engine/store'), runner = require('../src/engine/runner'), hosted = require('../src/engine/hosted');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 300000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timed out: ' + what); await wait(50); } };
const FAKE = path.join(D, 'fake.js'), N = path.join(D, 'runs');
fs.writeFileSync(FAKE, `const fs=require('fs');const out=(o)=>console.log(JSON.stringify(o));fs.appendFileSync(${JSON.stringify(N)},'x');const n=fs.readFileSync(${JSON.stringify(N)},'utf8').length;
process.stdin.on('data',()=>{});
if(n===1){out({type:'result',is_error:true,result:"You've hit your 5-hour limit · resets 10pm"});out({type:'result',result:''});setInterval(()=>{},1000)}else{out({type:'result',result:'done'});setTimeout(()=>process.exit(0),200)}`);
(async () => {
  assert.ok(hosted.install()); runner.hosting = true; runner.spentWait = 300; runner.hostCmd = () => [process.execPath, [FAKE]];
  runner.scheduleUsage = () => {}; runner.syncHomeCopy = async () => {}; runner.stopOutsideCopies = async () => []; runner.copyTranscript = () => true;
  for (const id of ['a', 'b']) store.state.accounts.push({ id, label: id, color: '#fff', configDir: path.join(D, id), enabled: true, signedIn: true, cooldownUntil: 0, usage: { five: { pct: 0 }, week: { pct: 0 }, scoped: {} } });
  const s = runner.createSession({ modelMode: 'sonnet', title: 't', accountMode: 'a' }); s.titleManual = s.autoTitled = true; s.cwd = D;
  runner.send(s.id, 'JOB');
  await until(() => store.readEvents(s.id).some((e) => e.k === 'result' && e.ok), 'the other account finishes the job');
  await until(() => !runner.procs.size, 'ended');
  assert.strictEqual(s.accountId, 'b'); assert.strictEqual(s.accountMode, 'b'); assert.ok(store.account('a').cooldownUntil > Date.now());
  assert.ok(store.readEvents(s.id).some((e) => e.k === 'notice' && /Moved to b/.test(e.text)));
  assert.strictEqual(store.readEvents(s.id).filter((e) => e.k === 'result').length, 2, 'no extra Done lines');
  console.log('SPENT OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
