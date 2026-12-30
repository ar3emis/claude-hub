'use strict';
// Tool servers start only when a chat uses them: the stand-in answers "which tools" from memory and starts the real
// server on the first call. Uses a small fake server; nothing of the real PC.
const fs = require('fs'), os = require('os'), path = require('path'), { spawn } = require('child_process');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'lazytools-'));
const fake = path.join(T, 'fake.js'), started = path.join(T, 'started.txt'), toolsFile = path.join(T, 'tools.json');
fs.writeFileSync(toolsFile, JSON.stringify(['alpha']));
fs.writeFileSync(fake, `
const fs = require('fs'); fs.appendFileSync(${JSON.stringify(started)}, 'x');
const tools = () => JSON.parse(fs.readFileSync(${JSON.stringify(toolsFile)}, 'utf8')).map((n) => ({ name: n, inputSchema: { type: 'object' } }));
let buf = ''; process.stdin.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) { const m = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
  const r = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n');
  if (m.method === 'initialize') r({ protocolVersion: m.params.protocolVersion, capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'fake', version: '1' }, instructions: 'hello ' + process.env.FAKE_NOTE });
  else if (m.method === 'tools/list') r({ tools: tools() });
  else if (m.method === 'tools/call') r({ content: [{ type: 'text', text: 'called ' + m.params.name }] });
} });
process.stdin.on('end', () => process.exit(0));
`);
const lazy = require('../src/engine/lazytools');
const wrapped = lazy.wrap({ fake: { command: process.execPath, args: [fake], env: { FAKE_NOTE: 'there' } }, hub: { command: 'x', args: [] }, web: { type: 'http', url: 'http://localhost' } },
  { exe: process.execPath, script: path.join(__dirname, '..', 'src', 'mcp', 'lazy-mcp.js'), cacheDir: path.join(T, 'cache') });
const ok = (c, what) => { if (!c) { console.error('LAZYTOOLS FAILED: ' + what); process.exit(1); } };
ok(wrapped.hub.command === 'x' && wrapped.web.url && wrapped.fake.args[0].endsWith('lazy-mcp.js'), 'only local servers other than the hub are wrapped');

function client() {
  const p = spawn(wrapped.fake.command, wrapped.fake.args, { env: Object.assign({}, process.env, wrapped.fake.env), stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  const got = []; const waits = []; let buf = '';
  p.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { got.push(JSON.parse(buf.slice(0, i))); buf = buf.slice(i + 1); for (const w of waits.splice(0)) w(); } });
  const until = async (f) => { for (const t0 = Date.now(); Date.now() - t0 < 15000;) { const m = got.find(f); if (m) return m; await new Promise((r) => { waits.push(r); setTimeout(r, 200); }); } throw new Error('no answer'); };
  let id = 0;
  const ask = (method, params) => { const n = ++id; p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n'); return until((m) => m.id === n); };
  const note = (method) => p.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n');
  const close = () => new Promise((r) => { p.on('exit', r); p.stdin.end(); });
  return { ask, note, close, until, got };
}
const starts = () => { try { return fs.readFileSync(started, 'utf8').length; } catch { return 0; } };
const INIT = { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } };
(async () => {
  // first chat: nothing remembered, the real server runs and its answers are remembered
  let c = client();
  let r = await c.ask('initialize', INIT); c.note('notifications/initialized');
  ok(r.result.instructions === 'hello there', 'first chat talks to the real server');
  r = await c.ask('tools/list'); ok(r.result.tools[0].name === 'alpha' && starts() === 1, 'first chat lists the real tools');
  await c.close();
  ok(fs.readdirSync(path.join(T, 'cache')).length === 1, 'answers are remembered');

  // second chat: answered from memory, the real server is not started
  c = client();
  r = await c.ask('initialize', INIT); c.note('notifications/initialized');
  const l = await c.ask('tools/list'); const pg = await c.ask('ping');
  ok(r.result.instructions === 'hello there' && l.result.tools[0].name === 'alpha' && pg.result && starts() === 1, 'second chat is answered without starting the server');
  // first real call starts it; its tool list changed meanwhile, so the chat is told
  fs.writeFileSync(toolsFile, JSON.stringify(['alpha', 'beta']));
  r = await c.ask('tools/call', { name: 'alpha', arguments: {} });
  ok(r.result.content[0].text === 'called alpha' && starts() === 2, 'the first call starts the real server');
  await c.until((m) => m.method === 'notifications/tools/list_changed');
  r = await c.ask('tools/list'); ok(r.result.tools.length === 2, 'the chat gets the new tool list');
  await c.close();

  // another protocol version: not answered from memory
  c = client();
  r = await c.ask('initialize', Object.assign({}, INIT, { protocolVersion: '2099-01-01' }));
  ok(r.result.protocolVersion === '2099-01-01' && starts() === 3, 'a newer protocol goes straight to the real server');
  await c.close();

  // a server that cannot start answers the call with an error instead of hanging
  const bad = lazy.wrap({ fake: { command: path.join(T, 'missing.exe'), args: [] } }, { exe: process.execPath, script: wrapped.fake.args[0], cacheDir: path.join(T, 'cache2') });
  const key = JSON.parse(bad.fake.env.HUB_LAZY).cache; fs.mkdirSync(path.dirname(key), { recursive: true });
  fs.copyFileSync(path.join(T, 'cache', fs.readdirSync(path.join(T, 'cache'))[0]), key);
  wrapped.fake = bad.fake; c = client();
  await c.ask('initialize', INIT); r = await c.ask('tools/call', { name: 'alpha', arguments: {} });
  ok(r.error && /Could not start/.test(r.error.message), 'a server that cannot start gives an error');
  fs.rmSync(T, { recursive: true, force: true });
  console.log('LAZYTOOLS OK');
})().catch((e) => { console.error('LAZYTOOLS FAILED', e); process.exit(1); });
