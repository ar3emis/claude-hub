'use strict';
// The turn host keeps the input open while an added message is still unread, although a reply has just ended: Claude takes
// it as a further turn, and what is written during that turn must still go in. A stand-in replaces the Claude CLI.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-openinput-')); process.env.CLAUDEHUB_DATA = D; process.env.CLAUDEHUB_NO_WISP = '1';
const hosted = require('../src/engine/hosted'), live = require('../src/engine/live');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what, ms = 90000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timed out: ' + what); await wait(50); } };
const id = (n) => `00000000-0000-0000-0000-00000000000${n}`;
const FAKE = path.join(D, 'fake.js');
// The first turn ends before the added message is read; the second turn reads it and takes 2 seconds.
fs.writeFileSync(FAKE, `let n=0,b='';const out=(o)=>console.log(JSON.stringify(o));
process.stdin.on('data',(d)=>{b+=d;let i;while((i=b.indexOf('\\n'))>=0){const m=JSON.parse(b.slice(0,i));b=b.slice(i+1);n++;
if(n===2){out({type:'result',result:'one'});setTimeout(()=>{out({type:'system',subtype:'init'});out({type:'user',isReplay:true,uuid:m.uuid,message:m.message});setTimeout(()=>out({type:'result',result:'two'}),2000)},800)}}})
.on('end',()=>process.exit(0));`);
(async () => {
  assert.ok(hosted.install());
  const p = hosted.start(process.execPath, [FAKE], { cwd: D, env: process.env, meta: { live: true } });
  let text = '', code = null; p.stdout.on('data', (d) => { text += d; }); p.on('close', (c) => { code = c; });
  p.stdin.end(live.line(id(1), 'JOB'));
  assert.ok(p.push(live.line(id(2), 'MORE')));
  await until(() => /isReplay/.test(text), 'the added message is read');
  assert.ok(p.open(), 'input open during the further turn'); assert.ok(p.push(live.line(id(3), 'AND THIS')) && p.push(live.cancel(id(3))), 'takes another message');
  await until(() => code !== null, 'ends by itself');
  assert.strictEqual(code, 0); assert.ok(/"two"/.test(text));
  p.dispose(); console.log('OPEN INPUT OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
