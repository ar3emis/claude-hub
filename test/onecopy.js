'use strict';
// A chat is never continued while a claude process of its session still works, and a host that is only late with its
// heartbeat is not taken for dead. Offline, with a stand-in process list.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-onecopy-'));
process.env.CLAUDEHUB_DATA = D;
const store = require('../src/engine/store'), runner = require('../src/engine/runner'), hosted = require('../src/engine/hosted');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  store.state.accounts.push({ id: 'a', label: 'a', color: '#fff', configDir: path.join(D, 'acct'), enabled: true, signedIn: true, cooldownUntil: 0, usage: { five: { pct: 0 }, week: { pct: 0 }, scoped: {} } });
  runner.scheduleUsage = () => {}; runner.copyWait = 20;
  const s = runner.createSession({ modelMode: 'sonnet', title: 't' }); Object.assign(s, { titleManual: true, autoTitled: true, cwd: D, started: true, cliSessionId: 'abc-123' });
  const spawned = []; runner.spawnTurn = async (x, acc, prompt) => { spawned.push(prompt); return { ok: true }; };
  let copy = true; runner.listClaudeProcs = async () => (copy ? [{ ProcessId: 4242, ParentProcessId: 1, CommandLine: 'claude.exe -p --resume abc-123' }] : []);

  const woke = runner.send(s.id, 'WAKE', { auto: true, silentUser: true });
  await wait(200);
  assert.strictEqual(spawned.length, 0, 'waits while the first copy works');
  assert.deepStrictEqual(await runner.send(s.id, 'SECOND', { auto: true }), { queued: true }, 'a second wake queues behind it');
  copy = false; await woke;
  assert.strictEqual(spawned.length, 1, 'continued once the copy ended');
  assert.ok(spawned[0].includes('WAKE'));

  copy = true; s.queue = [];
  const stopped = runner.send(s.id, 'AGAIN', { auto: true, silentUser: true });
  await wait(60); s.userStopped = true;
  assert.ok((await stopped).error, 'stopping the chat ends the wait');
  assert.strictEqual(spawned.length, 1);

  const dir = path.join(hosted.LIVE, 'x'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ pid: process.pid, sid: s.id }));
  fs.writeFileSync(path.join(dir, 'beat'), '1');
  const [p] = hosted.survivors(); assert.ok(p, 'turn found');
  let closed = false; p.on('close', () => { closed = true; });
  const old = new Date(Date.now() - 5 * 60000); fs.utimesSync(path.join(dir, 'beat'), old, old);
  await wait(2500);
  assert.strictEqual(closed, false, 'five silent minutes with the host alive is no end');
  console.log('onecopy ok'); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
