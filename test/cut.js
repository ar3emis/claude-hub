'use strict';
// Enter on a working chat cuts the current step short in the same process; Ctrl+Enter waits; a render or working
// subagents are not cut. A stand-in replaces the Claude CLI, under the real turn host.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-cut-')); process.env.CLAUDEHUB_DATA = D; process.env.CLAUDEHUB_NO_WISP = '1';
require('../src/engine/claude').run = async () => ({ out: '{}' });
const store = require('../src/engine/store'), runner = require('../src/engine/runner'), hosted = require('../src/engine/hosted');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 150000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timed out: ' + what); await wait(50); } };
const FAKE = path.join(D, 'fake.js'), GOT = path.join(D, 'got.txt'), GO = path.join(D, 'go');
fs.writeFileSync(FAKE, `const fs=require('fs');let q=[],busy=false,ended=false,b='',t=null;const out=(o)=>console.log(JSON.stringify(o));
const replay=(m)=>{out({type:'user',isReplay:true,uuid:m.uuid,message:m.message});fs.appendFileSync(${JSON.stringify(GOT)},JSON.stringify({pid:process.pid,x:m.message.content})+'\\n')};
const end=(o)=>{clearInterval(t);out(Object.assign({type:'result'},o));busy=false;run()};
const run=()=>{if(busy)return;if(!q.length){if(ended)process.exit(0);return}busy=true;q.splice(0).forEach(replay);out({type:'assistant',message:{content:[{type:'tool_use',id:'t1',name:'Bash',input:{command:'long'}}]}});
t=setInterval(()=>{if(!fs.existsSync(${JSON.stringify(GO)}))return;q.splice(0).forEach(replay);end({result:'done'})},50)};
process.stdin.on('data',(d)=>{b+=d;let i;while((i=b.indexOf('\\n'))>=0){const m=JSON.parse(b.slice(0,i));b=b.slice(i+1);if(m.type==='control_request'){if(m.request.subtype==='interrupt')end({subtype:'error_during_execution',is_error:true});}else{q.push(m);setTimeout(run,20)}}}).on('end',()=>{ended=true;run()});`);
const got = () => { try { return fs.readFileSync(GOT, 'utf8').trim().split('\n').map(JSON.parse); } catch { return []; } };
(async () => {
  assert.ok(hosted.install()); runner.hosting = true; runner.hostCmd = () => [process.execPath, [FAKE]];
  runner.scheduleUsage = () => {}; runner.syncHomeCopy = async () => {}; runner.stopOutsideCopies = async () => [];
  store.state.accounts.push({ id: 'a', label: 'a', color: '#fff', configDir: path.join(D, 'acct'), enabled: true, signedIn: true, cooldownUntil: 0, usage: { five: { pct: 0 }, week: { pct: 0 }, scoped: {} } });
  const s = runner.createSession({}); s.titleManual = true;
  runner.send(s.id, 'FIRST'); await until(() => got().length === 1, 'turn started');
  await runner.send(s.id, 'LATER', { after: true }); await wait(300); assert.strictEqual(got().length, 1, 'Ctrl+Enter waits');
  runner.slotOf = () => ({ state: 'holding' }); runner.rendering = () => true;
  const held = await runner.send(s.id, 'DURING RENDER', { now: true }); await wait(400);
  assert.ok(held.live && !held.steered && got().length === 1, 'a render is not cut');
  runner.slotOf = () => null;
  const r = await runner.send(s.id, 'NOW', { now: true }); assert.ok(r.steered);
  await until(() => got().some((g) => g.x.startsWith('NOW')), 'taken at once, with the step still running');
  assert.ok(/cut short/.test(got().find((g) => g.x.startsWith('NOW')).x));
  assert.ok(got().every((g) => g.pid === got()[0].pid), 'same process');
  fs.writeFileSync(GO, '1'); await until(() => got().some((g) => g.x.startsWith('LATER')) && !runner.procs.has(s.id), 'the queued one follows');
  assert.ok(!store.readEvents(s.id).some((e) => e.k === 'error' || (e.k === 'result' && !e.ok)), 'no error shown for the cut step');
  console.log('CUT OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e, got(), store.state.sessions[0] && store.readEvents(store.state.sessions[0].id)); process.exit(1); });
