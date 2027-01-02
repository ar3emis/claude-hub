'use strict';
// Agent and task chats are deleted once done; your chats, open work and real pauses stay.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-fin-')); process.env.CLAUDEHUB_DATA = D;
fs.writeFileSync(path.join(D, 'state.json'), JSON.stringify({ sessions: [
  { id: 'rebuilt', paused: true, userStopped: true }, { id: 'mine', paused: true, userStopped: true, pausedAt: 1 }] }));
const store = require('../src/engine/store'), F = require('../src/engine/finished');
assert.ok(!store.session('rebuilt').paused && !store.session('rebuilt').userStopped, 'a mark nobody made is dropped');
assert.ok(store.session('mine').paused && store.session('mine').userStopped, 'your own pause stays');

const now = Date.now(), old = now - 3600e3;
const chat = (id, more) => Object.assign({ id, status: 'idle', queue: [], createdAt: old, turnEndAt: old }, more);
store.state.sessions = [
  chat('parent'), chat('caller', { status: 'running' }),
  chat('task', { parentId: 'parent', kind: 'delegate' }), chat('agent', { parentId: 'task', kind: 'subagent' }),
  chat('cut', { parentId: 'parent', kind: 'delegate' }), chat('asks', { parentId: 'parent', kind: 'delegate', asking: { text: '?' } }),
  chat('fresh', { parentId: 'parent', kind: 'subagent', turnEndAt: now }), chat('looked', { parentId: 'parent', kind: 'subagent', openedAt: now }),
  chat('waits', { parentId: 'caller', kind: 'subagent' }), chat('pinned', { parentId: 'parent', kind: 'delegate', pinned: true }),
  chat('fork', { parentId: 'parent' }), chat('queued', { parentId: 'parent', kind: 'delegate' }),
];
for (const s of store.state.sessions) store.appendEvent(s.id, { k: s.id === 'cut' ? 'tool' : 'result', text: s.id });
store.appendEvent('task', { k: 'notice', text: 'n' });
const drop = (id) => { store.state.sessions = store.state.sessions.filter((s) => s.id !== id); store.deleteEvents(id); };
const busy = (s) => s.status === 'running' || s.id === 'queued';
assert.deepStrictEqual(F.sweep({ busy, drop, now }).sort(), ['agent', 'task']);
assert.ok(fs.existsSync(path.join(D, 'deleted-chats', 'task.jsonl')), 'a copy is kept');
assert.strictEqual(store.state.sessions.length, 10);
F.sweep({ busy, drop, now: now + 31 * 24 * 3600e3 });
assert.ok(!fs.existsSync(path.join(D, 'deleted-chats', 'task.jsonl')), 'the copy expires');
console.log('finished ok'); process.exit(0);
