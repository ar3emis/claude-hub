'use strict';
// Offline: any chat finds, reads and writes to any other one, across sections, and hears the answer.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
process.env.CLAUDEHUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-peers-')); process.env.CLAUDEHUB_NO_WISP = '1';
const store = require('../src/engine/store'), runner = require('../src/engine/runner'), peers = require('../src/engine/peers');
const bad = (r, re) => assert.ok(r.error && re.test(r.error), JSON.stringify(r));
(async () => {
  const acc = { id: 'a', label: 'a', configDir: path.join(process.env.CLAUDEHUB_DATA, 'a'), enabled: true, signedIn: true }; store.state.accounts.push(acc);
  store.state.sections = [{ id: 's1', name: 'One' }, { id: 's2', name: 'Two' }];
  const got = {};
  runner.routeFor = () => ({ account: acc, model: 'm', tier: 't', reasons: [] }); runner.autoTitle = async () => {};
  runner.spawnTurn = (s, a, prompt) => { got[s.id] = prompt; runner.procs.set(s.id, { live: true, push: () => true }); s.status = 'running'; setTimeout(() => { runner.emitEv(s.id, { k: 'result', ok: true, text: 'answer of ' + s.title }); runner.procs.delete(s.id); s.status = 'idle'; }, 100); return new Promise(() => {}); };
  const mk = (title, o) => Object.assign(runner.createSession({ title }), o);
  const me = mk('Lead', { sectionId: 's1' }), near = mk('Near', { sectionId: 's1' }), far = mk('Far', { sectionId: 's2' }), held = mk('Held', { sectionId: 's2', userStopped: true });
  const child = mk('Task', { kind: 'delegate', parentId: far.id });
  const op = (n, x, who = me) => peers.op(runner, who, n, x);
  assert.deepStrictEqual((await op('list')).chats.map((c) => c.title), ['Near']);
  assert.deepStrictEqual((await op('list', { section: 'all' })).chats.map((c) => c.title).sort(), ['Far', 'Held', 'Near']);
  assert.strictEqual((await op('list', { search: 'task' , section: 'all' })).chats[0].of, 'Far');
  assert.ok((await op('read', { chat: child.id })).events);
  const note = peers.prompt(me); assert.ok(/section "One"/.test(note) && note.includes(near.id) && !note.includes(far.id), note);
  mk('Later', { sectionId: 's1' }); assert.strictEqual(peers.prompt(me), note, 'the note stays as written'); me.sectionId = 's2'; assert.ok(peers.prompt(me).includes(far.id)); me.sectionId = 's1';
  let r = await op('send', { chat: 'Far', text: 'what did you decide', wait: true, pollMs: 40 });
  assert.ok(r.ok && r.reply === 'answer of Far', JSON.stringify(r)); assert.ok(/not from the user/.test(got[far.id]) && got[far.id].includes('what did you decide'));
  r = await op('send', { chat: child.id, text: 'go' }); assert.ok(r.ok && r.delivery === 'now' && !r.reply, JSON.stringify(r)); assert.ok(got[child.id].includes(me.id), 'says where to answer');
  bad(await op('send', { chat: held.id, text: 'x' }), /only the user/); bad(await op('send', { chat: me.id, text: 'x' }), /no such chat/); bad(await op('set', { chat: near.id, model: 'opus' }), /may not manage/);
  // a task that asks the chat which is waiting for it does not wait, or neither would end
  runner.procs.set(child.id, {}); r = await op('send', { chat: far.id, text: 'q', wait: true, pollMs: 40 }, child); assert.ok(r.ok && !r.reply && /not waited/.test(r.note), JSON.stringify(r)); runner.procs.delete(child.id);
  // clearing up the list: only when the user asked, never a running chat or a task
  me.turnBy = 'Schedule'; bad(await op('archive', { chats: [near.id] }), /only when the user asks/); assert.ok(!near.archived);
  me.turnBy = 'you'; runner.procs.set(far.id, {}); r = await op('archive', { chats: [near.id, 'Held', far.id, child.id, me.id] }); runner.procs.delete(far.id);
  assert.deepStrictEqual(r.archived, ['Near', 'Held']); assert.strictEqual(r.refused.length, 3); assert.ok(near.archived && held.archived && !far.archived && !child.archived && !me.archived);
  bad(await op('archive', { chats: [near.id] }, child), /not a task/);
  r = await op('archive', { chats: [near.id], archived: false }); assert.ok(r.ok && !near.archived);
  me.peerSends = 20; bad(await op('send', { chat: near.id, text: 'x' }), /report to the user/);
  // the same three tools reach the chats of a linked computer, with its key, and nothing else there
  const calls = [], evs = [{ k: 'result', text: 'old answer', t: 1 }], far1 = { id: 'far-chat-1', title: 'Over there', status: 'idle', sectionId: 'z' };
  const srv = require('http').createServer((q, w) => { let b = ''; q.on('data', (d) => { b += d; }).on('end', () => {
    if (q.headers['x-hub-key'] !== 'k') { w.writeHead(401); return w.end('{}'); }
    const { ch, args } = JSON.parse(b); calls.push(ch); let result = { ok: true };
    if (ch === 'state') result = { sections: [{ id: 'z', name: 'Zed' }], projects: [], sessions: [far1, { id: 'far-chat-2', title: 'Stopped', status: 'idle', userStopped: true }] };
    if (ch === 'events') result = evs;
    if (ch === 'session:send') { far1.got = args[1]; far1.status = 'running'; setTimeout(() => { evs.push({ k: 'result', text: 'new answer', t: 2 }); far1.status = 'idle'; }, 80); }
    w.end(JSON.stringify({ result })); }); });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  store.state.settings.machines = [{ id: 'm1', name: 'LAP', url: `http://127.0.0.1:${srv.address().port}/`, key: 'k' }]; me.peerSends = 0;
  assert.deepStrictEqual((await op('list')).otherComputers, ['LAP']);
  r = await op('list', { computer: 'lap' }); assert.deepStrictEqual(r.chats.map((c) => c.section), ['Zed', 'no section'], JSON.stringify(r));
  assert.ok(/old answer/.test((await op('read', { computer: 'LAP', chat: 'Over there' })).events[0]));
  r = await op('send', { computer: 'LAP', chat: 'far-chat-1', text: 'how far', wait: true, pollMs: 40 }); assert.ok(r.ok && r.reply === 'new answer' && /not typed by the user/.test(far1.got) && me.peerSends === 1, JSON.stringify(r));
  bad(await op('send', { computer: 'LAP', chat: 'Stopped', text: 'x' }), /only the user/); bad(await op('list', { computer: 'other' }), /linked: LAP/); bad(await op('archive', { computer: 'LAP', chats: ['far-chat-1'] }), /only chat_list/);
  me.peerSends = 20; bad(await op('send', { computer: 'LAP', chat: 'far-chat-1', text: 'x' }), /report to the user/);
  store.state.settings.machines[0].key = 'old'; bad(await op('list', { computer: 'LAP' }), /key was changed/); assert.strictEqual(calls.filter((c) => c === 'session:send').length, 1);
  console.log('PEERS OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
setTimeout(() => { console.error('FAIL: timed out'); process.exit(1); }, 30000);
