'use strict';
// Offline: a deleted chat leaves Unreal and its queue, and nothing of other chats goes with it.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-sg-')); process.env.CLAUDEHUB_DATA = D; process.env.CLAUDEHUB_NO_WISP = '1'; process.env.CLAUDEHUB_SLOTDIR = D;
const store = require('../src/engine/store'), slots = require('../src/engine/slots');
(async () => {
  const mk = (id, cli) => { const s = { id, cliSessionId: cli, title: id, kind: 'chat' }; store.state.sessions.push(s); return s; };
  const del = mk('aaaaaaaa-1', 'cli-del'), other = mk('bbbbbbbb-1', 'cli-other');
  slots.own('film', del.id); slots.own('shared', del.id); slots.own('shared', other.id);
  const file = { holder: { owner: 'hub-aaaaaaaa', sid: 'cli-del', members: [{ owner: 'hub-aaaaaaaa', sid: 'cli-del' }, { owner: 'hub-bbbbbbbb', sid: 'cli-other' }] },
    queue: [{ owner: 'film' }, { owner: 'shared' }, { owner: 'hub-bbbbbbbb', sid: 'cli-other' }, { owner: 'terminal-job', sid: 'cli-elsewhere' }, { owner: 'hub-cccccccc' }], pausedOwners: [], dropped: [] };
  assert.deepStrictEqual(slots.gonePlan(file, []), { release: [], remove: ['hub-cccccccc'] }, 'a chat deleted earlier is taken off too');
  store.state.sessions.splice(0, 1);
  const calls = [], runner = { emit() {} }, run = async (a) => { calls.push(a); return 'ok'; };
  store.state.slotGone = [{ at: Date.now(), ids: ['cli-del'], owners: ['hub-aaaaaaaa', 'film', 'shared'] }];
  await slots.purge(runner, run, () => file);
  assert.deepStrictEqual(calls, [['remove', 'film,hub-cccccccc'], ['release', 'hub-aaaaaaaa']]);
  store.state.slotGone[0].at -= 49 * 3600e3; assert.deepStrictEqual(slots.gonePlan(file).remove, ['hub-cccccccc'], 'forgotten after two days');
  // forget(): records the chat's ids and names
  store.state.slotGone = []; await slots.forget(other, { emit() {}, quitting: true }, Promise.resolve());
  assert.ok(store.state.slotGone[0].ids.includes('cli-other') && store.state.slotGone[0].owners.includes('hub-bbbbbbbb') && store.state.slotGone[0].owners.includes('shared'));
  console.log('SLOTGONE OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
