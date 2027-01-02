'use strict';
// Background jobs run apart from any chat: they finish and the chat is told, a failed one is tried again, one whose
// process vanished is started again, and a stopped one stays stopped. Offline, throwaway folder.
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-jobs-'));
process.env.CLAUDEHUB_DATA = D;
const store = require('../src/engine/store'), jobs = require('../src/engine/jobs'), hosted = require('../src/engine/hosted');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  if (!hosted.install()) { console.log('JOBS SKIPPED (no Node to host them)'); process.exit(0); }
  store.state.sessions.push({ id: 'chat-1', title: 'Film', kind: 'chat' });
  const sent = [], notes = []; jobs.start({ send: async (id, text) => { sent.push([id, text]); } }, (n) => notes.push(n));
  const until = async (id, state) => { for (let i = 0; i < 300; i++) { jobs.tick(); const j = jobs.list().jobs.find((x) => x.id === id); if (j.state === state) return j; await wait(200); } throw new Error('job never got ' + state); };
  const node = process.execPath;
  const ok = jobs.add({ title: 'ok', program: node, args: ['-e', 'console.log("frame 1 done")'], cwd: D }, 'chat-1'); assert.ok(ok.id, JSON.stringify(ok));
  await until(ok.id, 'done'); assert.strictEqual(sent.length, 1); assert.ok(sent[0][0] === 'chat-1' && /"ok" has finished[\s\S]*frame 1 done/.test(sent[0][1]), sent[0][1]);
  // fails twice, then works: tried again by itself
  const flag = path.join(D, 'count');
  const flaky = jobs.add({ program: node, args: ['-e', `const fs=require('fs');fs.appendFileSync(${JSON.stringify(flag)},'x');process.exit(fs.statSync(${JSON.stringify(flag)}).size<3?1:0)`], cwd: D }, 'chat-gone');
  const f = await until(flaky.id, 'done'); assert.strictEqual(f.tries, 2); assert.strictEqual(sent.length, 1, 'a deleted chat is not written to'); assert.strictEqual(notes.length, 2);
  const bad = jobs.add({ program: node, args: ['-e', 'process.exit(7)'], cwd: D }, 'chat-1'); const b = await until(bad.id, 'failed'); assert.ok(b.code === 7 && b.tries === 3);
  // its process vanished without a result (a restart of the PC): started again; stopped: not again
  const long = jobs.add({ program: node, args: ['-e', 'setTimeout(()=>{},60000)'], cwd: D }, 'chat-1');
  const file = path.join(jobs.DIR, long.id, 'job.json'), read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
  const first = read().pid; await wait(1000); require('child_process').execFileSync('taskkill', ['/pid', String(first), '/t', '/f'], { windowsHide: true, stdio: 'ignore' }); await wait(500);
  jobs.tick(Date.now() + 120e3); assert.ok(read().pid !== first && read().state === 'running' && read().deaths === 1);
  await wait(500); assert.strictEqual(jobs.stop(long.id).state, 'stopped'); await wait(2000); jobs.tick(Date.now() + 120e3); assert.strictEqual(read().state, 'stopped');
  assert.ok(jobs.add({}, 'chat-1').error);
  try { fs.rmSync(D, { recursive: true, force: true }); } catch {}
  console.log('JOBS OK'); process.exit(0);
})().catch((e) => { console.error('JOBS FAILED', e); process.exit(1); });
