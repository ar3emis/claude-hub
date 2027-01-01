'use strict';
// Offline: a turn whose connection dropped is tried again by itself, quietly; only if it keeps failing is it shown.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert'), cp = require('child_process');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-drop-')); process.env.CLAUDEHUB_DATA = D; process.env.CLAUDEHUB_NO_WISP = '1';
const claude = require('../src/engine/claude');
let left = 0, runs = 0;
const E = 'API Error: Connection dropped (ECONNRESET). Check your network.';
const code = (bad) => `process.stdin.resume().on('end',()=>{console.log(JSON.stringify(${bad ? `{type:'assistant',message:{content:[{type:'text',text:${JSON.stringify(E)}}]}}` : `{type:'system'}`}));console.log(JSON.stringify(${bad ? `{type:'result',is_error:true,result:${JSON.stringify(E)}}` : `{type:'result',is_error:false,result:'done'}`}))});`;
claude.spawn = (exe, args, o) => { runs++; return cp.spawn(process.execPath, ['-e', code(left-- > 0)], { stdio: o.stdio, windowsHide: true }); };
claude.run = async () => ({ out: '{}' });
const store = require('../src/engine/store'), runner = require('../src/engine/runner'); runner.liveInput = false; runner.dropWait = 20;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 120000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timeout: ' + f); await wait(50); } };
(async () => {
  store.state.accounts.push({ id: 'a', label: 'a', color: '#fff', configDir: path.join(D, 'acct'), enabled: true, signedIn: true, cooldownUntil: 0, usage: { five: { pct: 0 }, week: { pct: 0 }, scoped: {} } });
  runner.scheduleUsage = () => {}; runner.stopOutsideCopies = async () => []; runner.syncHomeCopy = async () => {}; runner.findTranscript = () => true;
  const mk = () => { const s = runner.createSession({ modelMode: 'opus', title: 't' }); s.titleManual = true; s.autoTitled = true; s.cwd = D; return s; };
  const ev = (s, k) => store.readEvents(s.id).filter((e) => e.k === k);
  let s = mk(); left = 2; await runner.send(s.id, 'BUILD IT'); await until(() => runs === 3 && !runner.procs.has(s.id) && s.status === 'idle');
  assert.strictEqual(ev(s, 'error').length, 0); assert.strictEqual(ev(s, 'text').length, 0); assert.deepStrictEqual(ev(s, 'result').map((e) => e.ok), [true]); assert.ok(!store.state.accounts[0].cooldownUntil);
  runs = 0; s = mk(); left = 99; await runner.send(s.id, 'BUILD IT'); await until(() => ev(s, 'error').length && s.status === 'error'); await wait(300);
  assert.strictEqual(runs, 6, 'five tries after the first, then it waits'); assert.strictEqual(ev(s, 'error').length, 1); assert.ok(!store.state.accounts[0].cooldownUntil, 'a dropped connection does not rest the account');
  console.log('DROP OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
setTimeout(() => { console.error('FAIL: timed out'); process.exit(1); }, 300000);
