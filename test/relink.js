'use strict';
// Sub-chats that lost their parent (a rebuilt chat list) go back under the chat whose history started them; your own chats stay.
const assert = require('assert');
const relink = require('../src/engine/relink');
const ev = (...l) => l.map((e) => JSON.stringify(e)).join('\n') + '\n';
const tool = (id, name, input, t) => ({ k: 'tool', id, name, input, t });
const H = {
  boss: ev({ k: 'user', text: 'Make the film' }, tool('t1', 'Agent', { description: 'Cut the film', subagent_type: 'general-purpose', prompt: 'You  cut the film.\nAll of it.' }, 1000),
    tool('t2', 'Agent', { description: 'Cut the film', prompt: 'You cut part two.' }, 2000), tool('t3', 'mcp__hub__delegate_task', { task: 'Build the house', title: 'House' }, 3000), tool('t4', 'Bash', { command: 'Agent' }, 1)),
  a1: ev({ k: 'user', text: 'You cut the film. All of it.' }, tool('t9', 'Task', { description: 'Check frames', prompt: 'Check the frames' }, 1500)),
  a2: ev({ k: 'user', text: 'You cut part two.' }), a3: ev({ k: 'user', text: 'Check the frames' }),
  d1: ev({ k: 'user', by: 'Claude in “Film” (delegate_task)', text: 'Build the house' }),
  own: ev({ k: 'user', text: 'Build the house' }), ownBare: ev({ k: 'user', text: 'Something else' }), pin: ev({ k: 'user', text: 'You cut part two.' }),
  loopA: ev({ k: 'user', text: 'ping' }, tool('l1', 'Agent', { prompt: 'pong' }, 1)), loopB: ev({ k: 'user', text: 'pong' }, tool('l2', 'Agent', { prompt: 'ping' }, 1)),
};
const mk = (id, more) => Object.assign({ id, kind: 'chat', parentId: null, title: id, createdAt: 0 }, more);
const L = [mk('boss', { started: true, cliSessionId: 'c', projectId: 'p', cwd: 'D:/x', accountId: 'acc', title: 'Film' }), mk('a1', { createdAt: 1001, title: 'You cut the film. All of it.', sectionId: 'sec', ord: 4 }), mk('a2', { createdAt: 2001 }), mk('a3', { createdAt: 1501 }),
  mk('d1', { started: true, cliSessionId: 'x', retitle: true, title: 'Build the house' }), mk('own', { started: true, cliSessionId: 'y' }), mk('ownBare'), mk('pin', { pinned: true }), mk('loopA'), mk('loopB'), mk('nofile')];
let full = 0; const read = (id) => { full++; return H[id] || ''; };
const links = relink.plan(L, read, (id) => H[id] || '');
assert.strictEqual(relink.apply(L, links), 5);
const s = (id) => L.find((x) => x.id === id);
assert.deepStrictEqual([s('a1').parentId, s('a1').kind, s('a1').toolUseId, s('a1').agentType, s('a1').title], ['boss', 'subagent', 't1', 'general-purpose', 'Cut the film']);
assert.deepStrictEqual([s('a1').projectId, s('a1').cwd, s('a1').accountId, s('a1').sectionId, s('a1').ord], ['p', 'D:/x', 'acc', undefined, undefined]); assert.strictEqual(s('boss').sectionId, 'sec', 'the pair stays in the section');
assert.deepStrictEqual([s('a2').parentId, s('a2').toolUseId, s('a2').title], ['boss', 't2', 'Cut the film (2)'], 'two of one name are not taken for duplicates');
assert.deepStrictEqual([s('a3').parentId, s('a3').kind], ['a1', 'subagent'], 'a helper of a helper');
assert.deepStrictEqual([s('d1').parentId, s('d1').kind, s('d1').title, s('d1').toolUseId], ['boss', 'delegate', 'House', undefined]);
for (const id of ['own', 'ownBare', 'pin', 'nofile']) assert.strictEqual(s(id).parentId, null, id + ' stays a chat of its own');
assert.ok(!(s('loopA').parentId && s('loopB').parentId), 'never a circle');
assert.ok(L.every((x) => x.parentId || x.linkChecked || x.pinned));
full = 0; L.push(mk('later', { started: true, cliSessionId: 'z' })); H.later = ev({ k: 'user', text: 'hello' });
assert.deepStrictEqual(relink.plan(L, read, (id) => H[id] || ''), []); assert.strictEqual(full, 0, 'nothing is read through when no chat looks orphaned');
console.log('RELINK OK');
