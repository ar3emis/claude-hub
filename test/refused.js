'use strict';
// Offline: a reply stopped by the safety filter continues by itself on Sonnet, then Fable, then waits for the user.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert'), cp = require('child_process');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-refused-')); process.env.CLAUDEHUB_DATA = D; process.env.CLAUDEHUB_NO_WISP = '1';
const claude = require('../src/engine/claude'); const got = path.join(D, 'got.txt'); const argsSeen = [];
let mode = 'refuse', left = 9;
const code = (m) => `process.stdin.resume().on('end',()=>{require('fs').appendFileSync(${JSON.stringify(got)},'1\\n');console.log(JSON.stringify(${m==='refuse'?"{type:'result',is_error:true,result:'API Error: stopped. See https://www.anthropic.com/legal/aup Details: [general_harms]'}":"{type:'result',is_error:false,result:'done'}"}))});`;
let last; claude.spawn = (exe, args, o) => { argsSeen.push(args); return (last = cp.spawn(process.execPath, ['-e', code(left-- > 0 ? mode : 'ok')], { stdio: o.stdio, windowsHide: true })); };
claude.run = async () => ({ out: '{}' });
const store = require('../src/engine/store'), runner = require('../src/engine/runner'); runner.liveInput = false; // the stand-in reads its input to the end; open input: test/live.js
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 15000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timeout: ' + f); await wait(50); } };
(async () => {
  store.state.accounts.push({ id: 'a', label: 'a', color: '#fff', configDir: path.join(D, 'acct'), enabled: true, signedIn: true, cooldownUntil: 0, usage: { five: { pct: 0 }, week: { pct: 0 }, scoped: {} } });
  runner.scheduleUsage = () => {}; runner.stopOutsideCopies = async () => []; runner.syncHomeCopy = async () => {};
  const router = require('../src/engine/router');
  const mk = () => { const s = runner.createSession({ modelMode: 'opus', title: 't' }); s.titleManual = true; s.autoTitled = true; s.cwd = D; return s; };
  const ev = (s, k) => store.readEvents(s.id).filter((e) => e.k === k);
  const models = () => argsSeen.map((a) => a[a.indexOf('--model') + 1]);
  let s = mk(); left = 1; await runner.send(s.id, 'BUILD IT'); await until(() => models().length === 2 && !runner.procs.has(s.id)); await wait(300);
  assert.deepStrictEqual(models(), [router.TIERS.opus.id, router.TIERS.sonnet.id]); assert.strictEqual(ev(s, 'error').length, 0); assert.strictEqual(s.status, 'idle'); assert.ok(!s.fallback && !s.filtered);
  argsSeen.length = 0; s = mk(); left = 9; await runner.send(s.id, 'BUILD IT'); await until(() => ev(s, 'error').length); await wait(800);
  assert.deepStrictEqual(models(), [router.TIERS.opus.id, router.TIERS.sonnet.id, router.TIERS.fable.id], 'each once, then stop'); assert.ok(/Press Continue/.test(ev(s, 'error')[0].text)); assert.strictEqual(ev(s, 'error').length, 1);
  argsSeen.length = 0; left = 0; await runner.send(s.id, 'next'); await until(() => models().length === 1); assert.strictEqual(models()[0], router.TIERS.opus.id, 'the chosen model is back for the next message');
  console.log('REFUSED OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
