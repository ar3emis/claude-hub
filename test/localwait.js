'use strict';
// Offline: the local model leaves the graphics card to a running Unreal render, and goes on afterwards.
const os = require('os'), path = require('path'), fs = require('fs'), http = require('http'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-lw-')); process.env.CLAUDEHUB_DATA = D; process.env.CLAUDEHUB_NO_WISP = '1'; process.env.CLAUDEHUB_SLOTDIR = D;
fs.mkdirSync(path.join(D, 'state'));
const store = require('../src/engine/store'), loc = require('../src/engine/local');
const W = (f, o) => fs.writeFileSync(path.join(D, 'state', f), '\uFEFF' + JSON.stringify(o));
const slot = (mode, pid = process.pid) => W('unreal-slot.json', { holder: mode && { owner: 'film', mode, pid, members: [] }, queue: [] });
const chats = [], unloads = []; let during = null;
const srv = http.createServer((q, r) => { let b = ''; q.on('data', (d) => (b += d)); q.on('end', () => {
  const j = b ? JSON.parse(b) : {}, a = (o) => r.end(JSON.stringify(o));
  if (q.url === '/api/tags') return a({ models: [{ name: 'qwen3:8b', size: 5e9 }] });
  if (q.url === '/api/generate') { unloads.push(j); return a({ done: true }); }
  if (q.url === '/api/chat') { chats.push(j); if (during) during(); return a({ message: { content: JSON.stringify({ action: 'leave', message: '', why: 'x' }) } }); }
  a({ version: '1' }); }); });
srv.listen(0, '127.0.0.1', async () => { try {
  store.state.settings.local = { url: `http://127.0.0.1:${srv.address().port}`, where: 'cpu' };
  const runner = { procs: new Map() }, end = Date.now() - 3600e3;
  for (const id of ['a', 'b']) store.state.sessions.push({ id, title: id, kind: 'chat', started: true, status: 'idle', turnEndAt: end, queue: [] });
  slot('headless'); W('slot-watchdog.json', { unreal: [] });
  assert.ok(loc.rendering()); assert.deepStrictEqual(await loc.oversee(runner), []);
  assert.ok(!chats.length && store.state.sessions.every((s) => !s.brainSeen && s.brainWait === end), 'nothing is asked during a render, and nothing is forgotten');
  await loc.plan('x'); assert.ok(chats.length === 1 && chats[0].keep_alive === 0, 'what the user asks for still works and leaves memory at once'); chats.length = 0;
  slot('gui'); assert.ok(!loc.rendering(), 'an open editor alone is no render'); W('slot-watchdog.json', { unreal: { pid: process.pid, rendering: true } }); assert.ok(loc.rendering()); W('slot-watchdog.json', { unreal: [] });
  slot('headless', 2 ** 30); assert.ok(!loc.rendering(), 'an Unreal that has gone does not count');
  slot('gui'); during = () => slot('headless'); // a render starts while the first chat is judged
  assert.strictEqual((await loc.oversee(runner)).length, 1); assert.strictEqual(chats.length, 1, 'the second one waits');
  assert.ok(await loc.yieldGpu()); assert.deepStrictEqual(unloads, [{ model: 'qwen3:8b', keep_alive: 0 }]); assert.ok(!(await loc.yieldGpu()));
  during = null; slot(null); store.state.sessions.forEach((s) => { if (!s.brainSeen) s.turnEndAt = s.brainWait = Date.now() - 20 * 3600e3; });
  assert.strictEqual((await loc.oversee(runner)).length, 1, 'judged after the render, also a long one');
  console.log('LOCALWAIT OK'); process.exit(0);
} catch (e) { console.error('FAIL', e); process.exit(1); } });
