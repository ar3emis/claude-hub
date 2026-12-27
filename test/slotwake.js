'use strict';
// A chat granted Unreal while idle is woken at once, each of a group, one time. Works on a slot file in a temp folder.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-wake-'));
process.env.CLAUDEHUB_DATA = path.join(D, 'data'); process.env.CLAUDEHUB_SLOTDIR = D;
fs.mkdirSync(path.join(D, 'state'), { recursive: true });
const store = require('../src/engine/store');
const slots = require('../src/engine/slots');
const chat = (n, more) => Object.assign({ id: n.repeat(8) + '-0000', title: n, queue: [], status: 'idle', turnEndAt: Date.now() - 600e3 }, more);
store.state.sessions.push(chat('a'), chat('b'), chat('c', { status: 'running' }), chat('d', { userStopped: true }), chat('e'), chat('f', { turnStartAt: Date.now() }));
const iso = (ms) => new Date(Date.now() - ms).toISOString();
const since = iso(5000);
const m = (n, more) => Object.assign({ owner: 'hub-' + n.repeat(8), since, seen: since, job: 0 }, more);
const file = path.join(D, 'state', 'unreal-slot.json');
const put = (x) => fs.writeFileSync(file, JSON.stringify(x));
const woken = [];
const runner = { procs: new Map(), quitting: false, room: true, hasRoom() { return this.room; }, emit() {} };
const tick = () => slots.grantTick(runner, async (it) => { woken.push(it.owner[4]); });
(async () => {
  // e's own script is still asking for it: it was polled long after the chat's turn ended.
  put({ queue: [{ owner: 'hub-eeeeeeee', lastPoll: iso(6000) }] });
  await tick();
  put({ holder: { owner: 'hub-aaaaaaaa', project: 'x.uproject', pid: 0, since, members: ['a', 'b', 'c', 'd', 'e', 'f'].map((n) => m(n)) } });
  runner.room = false; await tick();
  assert.deepStrictEqual(woken, [], 'without quota it waits');
  runner.room = true; await tick(); await tick();
  assert.deepStrictEqual(woken, ['a', 'b'], 'the idle ones, each once');
  store.state.sessions[2].status = 'idle'; await tick();
  assert.deepStrictEqual(woken, ['a', 'b', 'c'], 'one that was busy at the grant and never used it, after its turn');
  woken.length = 0;
  const later = iso(1000);
  put({ holder: { owner: 'hub-aaaaaaaa', project: 'x.uproject', pid: 77, since: later, members: [m('a', { since: later, seen: later }), m('b', { since: later, seen: later, job: 5 })] } });
  store.state.sessions.forEach((s) => { s.turnStartAt = 0; });
  await tick();
  assert.deepStrictEqual(woken, [], 'an open editor or a running job is in use');
  console.log('slotwake ok'); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
