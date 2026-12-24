'use strict';
// A delegated task survives the Hub restarting: chats still on the old port are answered, and the same call sent again
// joins the task it already started instead of starting a second one.
const os = require('os'), path = require('path'), fs = require('fs'), net = require('net'), cp = require('child_process'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-delegate-')); process.env.CLAUDEHUB_DATA = D; process.env.CLAUDEHUB_NO_WISP = '1';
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
    createSession: (o) => { const s = Object.assign({ id: 'c' + store.state.sessions.length, status: 'idle' }, o); store.state.sessions.push(s); return s; },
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
  console.log('DELEGATE OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
