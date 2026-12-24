'use strict';
// A turn that goes on working with its input closed does not sit on your message: between two steps the chat carries on in
// a new process that reads it. A stand-in replaces the Claude CLI, under the real turn host.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-handoff-')); process.env.CLAUDEHUB_DATA = D; process.env.CLAUDEHUB_NO_WISP = '1';
require('../src/engine/claude').run = async () => ({ out: '{}' });
const store = require('../src/engine/store'), runner = require('../src/engine/runner'), hosted = require('../src/engine/hosted');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 120000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timed out: ' + what); await wait(50); } };
const FAKE = path.join(D, 'fake.js'), GOT = path.join(D, 'got.txt'), GO = path.join(D, 'go');
// The first job: a reply ends, the input is closed, then it takes up a command and after that works on for ever.
fs.writeFileSync(FAKE, `const fs=require('fs');let b='',first=true;const out=(o)=>console.log(JSON.stringify(o));
process.stdin.on('data',(d)=>{b+=d;let i;while((i=b.indexOf('\\n'))>=0){const m=JSON.parse(b.slice(0,i));b=b.slice(i+1);if(!first||m.type!=='user')continue;first=false;
fs.appendFileSync(${JSON.stringify(GOT)},JSON.stringify(m.message.content)+'\\n');
if(!/^JOB/.test(m.message.content)){out({type:'result',result:'read'});return process.stdin.on('end',()=>process.exit(0))}
out({type:'result',result:'one'});
setTimeout(()=>{out({type:'system',subtype:'init'});out({type:'assistant',message:{content:[{type:'tool_use',id:'t1',name:'Bash',input:{command:'x'}}]}});
const t=setInterval(()=>{if(!fs.existsSync(${JSON.stringify(GO)}))return;clearInterval(t);out({type:'user',message:{content:[{type:'tool_result',tool_use_id:'t1',content:'ok'}]}});setInterval(()=>{},1000)},50)},900)}});`);
(async () => {
  assert.ok(hosted.install()); runner.hosting = true; runner.hostCmd = () => [process.execPath, [FAKE]];
  runner.scheduleUsage = () => {}; runner.syncHomeCopy = async () => {}; runner.stopOutsideCopies = async () => [];
  store.state.accounts.push({ id: 'a', label: 'a', color: '#fff', configDir: path.join(D, 'acct'), enabled: true, signedIn: true, cooldownUntil: 0, usage: { five: { pct: 0 }, week: { pct: 0 }, scoped: {} } });
  const s = runner.createSession({ modelMode: 'sonnet', title: 't' }); s.titleManual = s.autoTitled = true; s.cwd = D;
  const got = () => { try { return fs.readFileSync(GOT, 'utf8').trim().split('\n').map((x) => JSON.parse(x)); } catch { return []; } };
  runner.send(s.id, 'JOB'); await until(() => !runner.takesInput(s.id), 'input closed while it works');
  await runner.send(s.id, 'CORRECTION', { now: true }); await wait(600);
  assert.strictEqual(got().length, 1, 'the running command is left alone'); assert.strictEqual(s.queue.length, 1);
  fs.writeFileSync(GO, ''); await until(() => got().length === 2 && !runner.procs.size, 'read by a new process');
  assert.ok(/^CORRECTION/.test(got()[1]) && /not finished/.test(got()[1]) && /JOB/.test(got()[1]), got()[1]);
  assert.strictEqual(s.queue.length, 0); assert.strictEqual(s.status, 'idle');
  const ev = store.readEvents(s.id); assert.ok(ev.some((e) => e.k === 'user' && e.text === 'CORRECTION')); assert.ok(!ev.some((e) => e.k === 'error' || /Interrupted/.test(e.text || '')), JSON.stringify(ev));
  console.log('HANDOFF OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
