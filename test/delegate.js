'use strict';
// A delegated task survives the Hub restarting: chats still on the old port are answered, and the same call sent again
// joins the task it already started instead of starting a second one.
const os = require('os'), path = require('path'), fs = require('fs'), net = require('net'), cp = require('child_process'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-delegate-')); process.env.CLAUDEHUB_DATA = D; process.env.CLAUDEHUB_NO_WISP = '1'; process.env.CLAUDEHUB_RETRY_MS = '50'; process.env.CLAUDEHUB_GUARD_MS = '200';
const store = require('../src/engine/store'), bridge = require('../src/engine/bridge');
const freePort = () => new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const old = await freePort();
  fs.mkdirSync(path.join(D, 'mcp'), { recursive: true });
  fs.writeFileSync(path.join(D, 'mcp', 'a.json'), JSON.stringify({ mcpServers: { hub: { env: { HUB_PORT: String(old) } } } }));
  let sends = 0;
  const parent = { id: 'p', title: 'parent' }; store.state.sessions.push(parent);
  const runner = {
    procs: new Map(),
    createSession: (o) => { const s = Object.assign({ id: 'c' + store.state.sessions.length, status: 'idle', createdAt: Date.now() }, o); store.state.sessions.push(s); return s; },
    send: async (id) => { sends++; await wait(300); store.appendEvent(id, { k: 'result', ok: true, text: 'report' }); },
  };
  const b = await bridge.start(runner);
  await wait(200);
  // A chat's tool that knows only the old port, and one that knows a dead port but can read the file with the live one.
  const call = (env) => new Promise((res, rej) => {
    const p = cp.spawn(process.execPath, [path.join(__dirname, '..', 'src', 'mcp', 'hub-mcp.js')], { env: Object.assign({}, process.env, { HUB_TOKEN: b.token, HUB_PARENT: 'p', HUB_BRIDGE: '' }, env), stdio: ['pipe', 'pipe', 'inherit'] });
    let out = ''; const timer = setTimeout(() => { p.kill(); rej(new Error('no answer')); }, 20000);
    p.stdout.on('data', (d) => { out += d; if (out.includes('\n')) { clearTimeout(timer); p.kill(); res(JSON.parse(out.split('\n')[0]).result); } });
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'delegate_task', arguments: { task: 'do it', title: 'T' } } }) + '\n');
  });
  const viaOld = await call({ HUB_PORT: String(old) });
  assert.ok(!viaOld.isError && /report/.test(viaOld.content[0].text), 'the old port is still answered');
  const viaFile = await call({ HUB_PORT: String(await freePort()), HUB_BRIDGE: path.join(D, 'bridge.json') });
  assert.ok(!viaFile.isError && /report/.test(viaFile.content[0].text), 'the port in use is read from the file');
  // Another program wrote a port nobody listens on into the file: this chat still gets through, and the Hub puts its own back.
  const wrong = path.join(D, 'wrong.json'); fs.writeFileSync(wrong, JSON.stringify({ port: await freePort(), token: b.token }));
  const viaOwn = await call({ HUB_PORT: String(b.port), HUB_BRIDGE: wrong });
  assert.ok(!viaOwn.isError && /report/.test(viaOwn.content[0].text), 'a wrong file does not cut a chat off');
  const right = path.join(D, 'bridge.json'); fs.writeFileSync(right, JSON.stringify({ port: 1, token: 'x' }));
  for (let i = 0; i < 100 && JSON.parse(fs.readFileSync(right, 'utf8') || '{}').port !== b.port; i++) await wait(50);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(right, 'utf8')), { port: b.port, token: b.token }, 'the Hub keeps the file right');
  const post = (body) => fetch(`http://127.0.0.1:${b.port}/delegate`, { method: 'POST', headers: { 'x-hub-token': b.token }, body: JSON.stringify(body) }).then((r) => r.json());
  sends = 0; const n = store.state.sessions.length;
  const [x, y] = [post({ parent: 'p', task: 'once', call: 'k1' }), (async () => { await wait(100); return post({ parent: 'p', task: 'once', call: 'k1' }); })()];
  await Promise.all([x, y]);
  assert.strictEqual(sends, 1, 'sent once'); assert.strictEqual(store.state.sessions.length, n + 1, 'one task chat');
  const listed = await new Promise((res) => {
    const p = cp.spawn(process.execPath, [path.join(__dirname, '..', 'src', 'mcp', 'hub-mcp.js')], { env: Object.assign({}, process.env, { HUB_TOKEN: b.token, HUB_PARENT: 'p' }) });
    let out = ''; p.stdout.on('data', (d) => { out += d; if (out.includes('\n')) { p.kill(); res(JSON.parse(out.split('\n')[0]).result.tools); } });
    p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) + '\n');
  });
  assert.ok(listed.find((x) => x.name === 'delegate_task').annotations.readOnlyHint, 'several tasks sent at once start together');
  // A report that never arrived: the same task asked again joins the chat that has it.
  const lost = store.state.sessions[store.state.sessions.length - 1]; lost.delivered = false; sends = 0;
  const count = store.state.sessions.length;
  await post({ parent: 'p', task: 'once', call: 'k2' });
  assert.ok(sends === 0 && store.state.sessions.length === count, 'joined, not started twice');
  // A run that fails is gone on with before the caller hears of it.
  let runs = 0; runner.send = async (id) => { runs++; store.appendEvent(id, { k: 'result', ok: runs > 1, text: runs > 1 ? 'fixed' : 'broke' }); };
  const again = await post({ parent: 'p', task: 'flaky', call: 'k3' });
  assert.ok(again.ok && again.result === 'fixed' && runs === 2, 'retried by itself');
  // A message from the user while a task runs: the call returns at once, the task goes on, its report follows as a message.
  const sent = []; let done;
  runner.send = async (id, text, o) => { sent.push({ id, text, o }); if (id !== 'p') { store.session(id).status = 'running'; done = () => { store.appendEvent(id, { k: 'result', ok: true, text: 'late report' }); store.session(id).status = 'idle'; }; } };
  const held = post({ parent: 'p', task: 'long one', call: 'k4' }); await wait(400);
  bridge.release('p'); const early = await held;
  assert.ok(early.ok && /Still working/.test(early.result), JSON.stringify(early));
  done(); await wait(1500);
  const rep = sent.find((x) => x.id === 'p');
  assert.ok(rep && /late report/.test(rep.text) && rep.o.from && rep.o.auto, 'the report reaches the chat: ' + JSON.stringify(sent));
  const redo = require('../src/engine/redelegate');
  const call1 = { k: 'tool', name: 'mcp__hub__delegate_task', id: '1', input: { title: 'A' } }, bad = { k: 'toolres', id: '1', isError: true, text: 'Connection closed' };
  const chat = {};
  assert.ok(/failed before reporting: A\./.test(redo.ask(chat, [call1, bad])), 'asked again');
  assert.ok(redo.ask(chat, [call1, bad]) && !redo.ask(chat, [call1, bad]), 'not for ever');
  assert.deepStrictEqual(redo.failed([call1, bad, Object.assign({}, call1, { id: '2' }), { k: 'toolres', id: '2', text: 'report' }]), [], 'made good in the same turn');
  console.log('DELEGATE OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
