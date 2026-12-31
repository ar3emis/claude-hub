'use strict';
// Offline: a chat the user lets manage one section reaches that section's chats and nothing else.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert'), http = require('http'), cp = require('child_process');
process.env.CLAUDEHUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-sec-')); process.env.CLAUDEHUB_NO_WISP = '1';
const store = require('../src/engine/store'), runner = require('../src/engine/runner'), section = require('../src/engine/section');
const bad = (r, re) => assert.ok(r.error && re.test(r.error), JSON.stringify(r));
(async () => {
  const acc = { id: 'a', label: 'a', configDir: path.join(process.env.CLAUDEHUB_DATA, 'a'), enabled: true, signedIn: true }; store.state.accounts.push(acc);
  store.state.sections = [{ id: 's1', name: 'One' }, { id: 's2', name: 'Two' }];
  const seen = [];
  runner.routeFor = () => ({ account: acc, model: 'm', tier: 't', reasons: [] }); runner.autoTitle = async () => {};
  runner.spawnTurn = (s) => { seen.push(s.id); runner.procs.set(s.id, { live: true, push: () => true }); s.status = 'running'; return new Promise(() => {}); };
  const mk = (title, o) => Object.assign(runner.createSession({ title }), o);
  const me = mk('Lead', {}), a = mk('A', { sectionId: 's1', modelMode: 'haiku' }), out = mk('B', { sectionId: 's2' }), held = mk('C', { sectionId: 's1', userStopped: true });
  const lead2 = mk('Lead two', { sectionId: 's1', manages: 's2' }), child = mk('Task', { sectionId: 's1', kind: 'delegate', parentId: a.id }), done = mk('D', { sectionId: 's1', autoDone: true, reopens: 1 });
  const op = (n, x) => section.op(runner, me, n, x);
  for (const n of ['list', 'read', 'send', 'set']) bad(await op(n, { chat: a.id, text: 'x', model: 'opus' }), /may not manage/); // not allowed yet
  assert.strictEqual(section.prompt(me), ''); assert.strictEqual(a.modelMode, 'haiku');
  me.manages = 's1';
  assert.deepStrictEqual((await op('list')).chats.map((c) => c.title).sort(), ['A', 'C', 'D']);
  for (const x of [me, out, lead2, child]) for (const n of ['read', 'send', 'set']) bad(await op(n, { chat: x.id, text: 'x', model: 'opus' }), /no such chat/);
  bad(await op('set', { chat: '', model: 'opus' }), /no such chat/);
  const r = await op('set', { chat: a.id, model: 'opus', effort: 'high' }); assert.ok(r.ok && a.modelMode === 'opus' && a.effort === 'high');
  bad(await op('set', { chat: a.id, model: 'ext:x' }), /model must/); bad(await op('set', { chat: a.id, effort: 'huge' }), /effort must/); bad(await op('set', { chat: a.id, manages: 's1' }), /nothing to change/); assert.ok(!a.manages);
  bad(await op('send', { chat: held.id, text: 'go' }), /only the user/); bad(await op('send', { chat: done.id, text: 'go' }), /already sent back/); assert.strictEqual(seen.length, 0);
  let s = await op('send', { chat: 'A', text: 'go on' }); assert.ok(s.ok && s.delivery === 'now' && seen.join() === a.id, JSON.stringify(s));
  s = await op('send', { chat: a.id, text: 'and this' }); assert.ok(s.ok && s.delivery === 'next step' && seen.length === 1, JSON.stringify(s));
  bad(await op('set', { chat: a.id, archived: true }), /is running/);
  assert.ok((await op('set', { chat: held.id, archived: true })).ok && held.archived); bad(await op('send', { chat: held.id, text: 'x' }), /archived/);
  assert.ok((await op('set', { chat: held.id, archived: false })).ok && !held.archived);
  // the tools exist only for that chat, and the bridge asks the Hub's own state, not the caller
  const b = await require('../src/engine/bridge').start(runner);
  const mcp = (parent, on, msg) => new Promise((res) => { const c = cp.spawn(process.execPath, [path.join(__dirname, '..', 'src', 'mcp', 'hub-mcp.js')], { env: Object.assign({}, process.env, { HUB_PORT: String(b.port), HUB_TOKEN: b.token, HUB_PARENT: parent, HUB_ROLE: '', HUB_SECTION: on }), windowsHide: true }); let o = ''; c.stdout.on('data', (d) => { o += d; if (o.includes('\n')) { c.kill(); res(JSON.parse(o).result); } }); c.stdin.write(JSON.stringify(Object.assign({ jsonrpc: '2.0', id: 1 }, msg)) + '\n'); });
  const names = async (on) => (await mcp(me.id, on, { method: 'tools/list' })).tools.map((t) => t.name).filter((n) => /^chat_/.test(n));
  assert.deepStrictEqual(await names(''), ['chat_list', 'chat_read', 'chat_send', 'chat_archive']); assert.deepStrictEqual(await names('1'), ['chat_list', 'chat_read', 'chat_send', 'chat_archive', 'chat_set']);
  const call = { method: 'tools/call', params: { name: 'chat_set', arguments: { chat: a.id, model: 'haiku' } } };
  assert.ok(!(await mcp(me.id, '1', call)).isError); assert.ok((await mcp(out.id, '1', call)).isError, 'only the managing chat changes others');
  me.role = 'x'; bad(await op('list'), /may not manage/);
  console.log('SECTION OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
setTimeout(() => { console.error('FAIL: timed out'); process.exit(1); }, 30000);
