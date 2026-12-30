'use strict';
// A message sent while Claude is inside a long tool call goes in when that call returns, in the same process; and what
// still waits survives Stop and goes in with the next turn. A stand-in replaces the Claude CLI, under the real turn host.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-live-')); process.env.CLAUDEHUB_DATA = D; process.env.CLAUDEHUB_NO_WISP = '1';
require('../src/engine/claude').run = async () => ({ out: '{}' });
const store = require('../src/engine/store'), runner = require('../src/engine/runner'), hosted = require('../src/engine/hosted');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 150000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timed out: ' + what); await wait(50); } };
const FAKE = path.join(D, 'fake.js'), GOT = path.join(D, 'got.txt'), GO = path.join(D, 'go');
fs.writeFileSync(FAKE, `const fs=require('fs');let q=[],busy=false,ended=false,b='';const out=(o)=>console.log(JSON.stringify(o));const got=(x)=>fs.appendFileSync(${JSON.stringify(GOT)},JSON.stringify({pid:process.pid,x})+'\\n');
const replay=(m)=>{out({type:'user',isReplay:true,uuid:m.uuid,message:m.message});got(m.message.content)};
const run=()=>{if(busy)return;const m=q.shift();if(!m){if(ended)process.exit(0);return}busy=true;replay(m);out({type:'assistant',message:{content:[{type:'tool_use',id:'t1',name:'Bash',input:{command:'long'}}]}});
const t=setInterval(()=>{if(!fs.existsSync(${JSON.stringify(GO)}))return;clearInterval(t);out({type:'user',message:{content:[{type:'tool_result',tool_use_id:'t1',content:'ok'}]}});q.splice(0).forEach(replay);
setTimeout(()=>{out({type:'result',result:'done'});busy=false;run()},300)},50)};
process.stdin.on('data',(d)=>{b+=d;let i;while((i=b.indexOf('\\n'))>=0){const m=JSON.parse(b.slice(0,i));b=b.slice(i+1);if(m.type==='control_request')q=q.filter((x)=>x.uuid!==m.request.message_uuid);else{q.push(m);setTimeout(run,20)}}}).on('end',()=>{ended=true;run()});`);
(async () => {
  assert.ok(hosted.install()); runner.hosting = true; runner.hostCmd = () => [process.execPath, [FAKE]];
  runner.scheduleUsage = () => {}; runner.syncHomeCopy = async () => {}; runner.stopOutsideCopies = async () => []; runner.listClaudeProcs = async () => [];
  store.state.accounts.push({ id: 'a', label: 'a', color: '#fff', configDir: path.join(D, 'acct'), enabled: true, signedIn: true, cooldownUntil: 0, usage: { five: { pct: 0 }, week: { pct: 0 }, scoped: {} } });
  const s = runner.createSession({ modelMode: 'sonnet', title: 't' }); s.titleManual = s.autoTitled = true; s.cwd = D;
  const got = () => { try { return fs.readFileSync(GOT, 'utf8').trim().split('\n').map((x) => JSON.parse(x)); } catch { return []; } };
  const ev = (k) => store.readEvents(s.id).filter((e) => e.k === k);

  runner.send(s.id, 'JOB'); await until(() => got().length === 1, 'first message'); const pid = got()[0].pid;
  const r = await runner.send(s.id, 'CORRECTION', { now: true }); assert.ok(r.live && r.queued);
  await runner.send(s.id, 'Message from the Claude Hub Manager (x):\nNOTE', { auto: true, silentUser: true, from: 'Manager' });
  await runner.send(s.id, 'Claude Hub autopilot: go on', { auto: true, from: 'Autopilot' });
  await runner.send(s.id, 'NEVER MIND'); const nm = s.queue.find((x) => x.prompt === 'NEVER MIND'); assert.strictEqual(runner.queueOp(s.id, 'edit', nm.id), 'NEVER MIND');
  await wait(700); assert.strictEqual(got().length, 1, 'waits for the step'); assert.deepStrictEqual(s.queue.map((x) => !!x.sent), [true, true, false], 'shown as waiting until it is read');
  fs.writeFileSync(GO, ''); await until(() => ev('auto').length, 'delivered');
  assert.deepStrictEqual(got().slice(0, 3).map((x) => x.pid), [pid, pid, pid], 'same process'); assert.ok(/^CORRECTION\n[\s\S]*ADDITION/.test(got()[1].x)); assert.ok(/NOTE/.test(got()[2].x));
  assert.deepStrictEqual(ev('user').map((e) => [e.text, !!e.mid]), [['JOB', false], ['CORRECTION', true]]);
  await until(() => !runner.procs.size && !(s.queue || []).length, 'the automatic one gets the next turn'); assert.ok(!got().some((x) => /NEVER MIND/.test(x.x)), 'taken back');
  assert.ok(ev('result').length >= 2);

  fs.unlinkSync(GO); fs.writeFileSync(GOT, ''); runner.send(s.id, 'JOB 2'); await until(() => fs.readFileSync(GOT, 'utf8'), 'second job');
  await runner.send(s.id, 'ALSO THIS'); await wait(400); await runner.stop(s.id, { by: 'the Manager' }); await until(() => !runner.procs.size, 'stopped');
  assert.deepStrictEqual(s.queue.map((x) => [x.prompt, !!x.sent]), [['ALSO THIS', false]], 'Stop keeps it');
  fs.writeFileSync(GO, ''); fs.writeFileSync(GOT, ''); await runner.send(s.id, 'Claude Hub (the app running this session) restarted', { auto: true, silentUser: true });
  assert.ok(/restarted[\s\S]*waiting[\s\S]*from the user[\s\S]*ALSO THIS/.test(got()[0].x), 'a resume carries what waited'); assert.strictEqual(s.queue.length, 0);

  // Ctrl+Enter: not read in the middle of the reply. It takes a turn of its own once that reply is finished.
  fs.unlinkSync(GO); fs.writeFileSync(GOT, ''); runner.send(s.id, 'JOB 3'); await until(() => fs.readFileSync(GOT, 'utf8'), 'third job');
  await runner.send(s.id, 'LATER', { after: true }); await runner.send(s.id, 'NOW', { now: true }); await wait(700);
  assert.deepStrictEqual(s.queue.map((x) => [x.prompt, !!x.sent]), [['LATER', false], ['NOW', true]], 'Ctrl+Enter is held back');
  const before = ev('result').length; fs.writeFileSync(GO, ''); await until(() => ev('result').length >= before + 2 && !runner.procs.size, 'its own turn');
  const users = ev('user').slice(-3).map((e) => [e.text, !!e.mid]); assert.deepStrictEqual(users, [['JOB 3', false], ['NOW', true], ['LATER', false]]);

  // A turn that starts while the list of processes is being read is not taken for a stray copy (it was, until 2026-12-23).
  const R = Object.getPrototypeOf(runner); let killed = 0; const cp = require('child_process'), old = cp.spawnSync; cp.spawnSync = () => { killed++; return {}; };
  runner.listClaudeProcs = async () => { runner.procs.set(s.id, { pid: 777 }); return [{ ProcessId: 778, ParentProcessId: 777, CommandLine: 'claude --resume abc' }]; };
  await R.stopOutsideCopies.call(runner, s, ['abc']); cp.spawnSync = old; assert.strictEqual(killed, 0);
  console.log('LIVE OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
