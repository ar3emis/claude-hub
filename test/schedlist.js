'use strict';
// Offline: every schedule reaches the left panel, and a task made again keeps its chat.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
process.env.CLAUDEHUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-sl-'));
const store = require('../src/engine/store'), S = require('../src/engine/scheduler');
const daily = { kind: 'daily', time: '10:00' };
const a = S.add({ title: 'Audit', prompt: 'x', schedule: daily }), b = S.add({ title: 'Report', prompt: 'x', schedule: daily });
const once = S.add({ title: 'Once', prompt: 'x', schedule: { kind: 'once', at: new Date(Date.now() + 36e5).toISOString() } });
assert.deepEqual(S.brief().map((t) => t.title), ['Audit', 'Report', 'Once']); assert(S.brief().every((t) => t.next && t.on && !t.sid));
S.update(once.id, { enabled: false }); S.update(b.id, { enabled: false });
assert.deepEqual(S.brief().map((t) => t.title + t.on), ['Audittrue', 'Reportfalse'], 'a paused repeating task stays, a finished one-off goes');
const chat = { id: 'c1', title: 'Audit', kind: 'chat', sectionId: 'x', status: 'idle' }; store.state.sessions.push(chat);
S.toScheduledGroup(); assert.equal(chat.schedId, a.id); assert(!chat.sectionId);
const again = S.add({ title: 'Audit', prompt: 'y', schedule: daily }); S.remove(a.id);
assert.equal(chat.schedId, again.id); assert.equal(S.brief().find((t) => t.id === again.id).sid, 'c1');
console.log('SCHEDLIST OK'); process.exit(0);
