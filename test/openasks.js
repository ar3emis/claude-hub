'use strict';
// Offline: interrupting a running turn keeps its request; the next turn is told to finish both. A stand-in replaces the Claude CLI.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert'), cp = require('child_process');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-asks-')); process.env.CLAUDEHUB_DATA = D; process.env.CLAUDEHUB_NO_WISP = '1';
const claude = require('../src/engine/claude'); const got = path.join(D, 'got.txt');
const fake = `let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{require('fs').appendFileSync(${JSON.stringify(got)},JSON.stringify(t)+'\\n');setTimeout(()=>{console.log(JSON.stringify({type:'result',is_error:false,result:'done'}));process.exit(0)},/FIRST JOB$/.test(t)?60000:300)})`;
claude.spawn = (exe, args, o) => cp.spawn(process.execPath, ['-e', fake], { stdio: o.stdio, windowsHide: true });
claude.run = async () => ({ out: '{}' });
const store = require('../src/engine/store'), runner = require('../src/engine/runner'); runner.liveInput = false; // the stand-in reads its input to the end; open input: test/live.js
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  store.state.accounts.push({ id: 'a', label: 'a', color: '#fff', configDir: path.join(D, 'acct'), enabled: true, signedIn: true, cooldownUntil: 0, usage: { five: { pct: 0 }, week: { pct: 0 }, scoped: {} } });
  const s = runner.createSession({ modelMode: 'sonnet', title: 't' }); s.titleManual = true; s.autoTitled = true; s.cwd = D;
  runner.scheduleUsage = () => {}; runner.stopOutsideCopies = async () => []; runner.syncHomeCopy = async () => {};
  const lines = () => { try { return fs.readFileSync(got, 'utf8').trim().split('\n').filter(Boolean); } catch { return []; } }, until = async (f) => { for (let i = 0; i < 900 && !f(); i++) await wait(100); await wait(300); }; // a busy disk makes a start slow
  runner.send(s.id, 'FIRST JOB'); await until(() => lines().length === 1 && runner.procs.get(s.id));
  runner.procs.get(s.id).rest = true; // only a turn that merely lingers is ended for a message
  await runner.send(s.id, 'SECOND JOB', { now: true }); await until(() => lines().length === 2 && !runner.procs.has(s.id) && !s.openAsks.length);
  const l = fs.readFileSync(got, 'utf8').trim().split('\n').map((x) => JSON.parse(x));
  assert.strictEqual(l.length, 2); assert.ok(/SECOND JOB[\s\S]*1\. FIRST JOB/.test(l[1]), 'second turn carries the first request');
  assert.deepStrictEqual(s.openAsks, [], 'cleared once a turn finished');
  assert.deepStrictEqual(store.readEvents(s.id).filter((e) => e.k === 'user').map((e) => e.text), ['FIRST JOB', 'SECOND JOB'], 'chat shows only what was typed');
  await runner.send(s.id, 'THIRD'); await until(() => lines().length === 3);
  assert.strictEqual(JSON.parse(fs.readFileSync(got, 'utf8').trim().split('\n').pop()).trim(), 'THIRD', 'nothing extra after finished work');
  console.log('OPENASKS OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
