'use strict';
// Offline: a job sent to "another computer" (a server on this one) runs there and its files come back.
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-farm-')); process.env.CLAUDEHUB_DATA = D; process.env.CLAUDEHUB_FARM_NO_QUEUE = '1'; process.env.CLAUDEHUB_FAKE_DISK_GB = '500'; // not this computer's real free space
const store = require('../src/engine/store'), farm = require('../src/engine/farm'), cli = require('../src/mcp/farm');
(async () => {
  const key = 'ab'.repeat(32), sent = [];
  const srv = http.createServer((req, res) => { if (req.headers['x-hub-key'] !== key) { res.writeHead(401); return res.end(); } const u = new URL(req.url, 'http://x'); if (req.method === 'PUT') sent.push(u.searchParams.get('p')); farm.handle(req, res, u); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  process.env.CLAUDEHUB_FARM_LINK = `http://127.0.0.1:${srv.address().port}/#k=${key}`;
  farm.start(); const keep = setInterval(() => farm.pump(), 200);
  const src = path.join(D, 'project'), out = path.join(D, 'results'); fs.mkdirSync(path.join(src, 'tex'), { recursive: true }); fs.mkdirSync(path.join(src, 'Saved'));
  fs.writeFileSync(path.join(src, 'tex', 'a.txt'), 'hello'); fs.writeFileSync(path.join(src, 'Saved', 'no.txt'), 'x');
  fs.writeFileSync(path.join(src, 'render.js'), "const fs=require('fs');const [,, i, o]=process.argv;fs.writeFileSync(o+'/frame.txt', fs.readFileSync(i,'utf8').toUpperCase());console.log('rendered')");
  const go = () => cli.run(cli.parse(['--root', src, '--out', out, '--', 'node', path.join(src, 'render.js'), '{root}/tex/a.txt', '{out}']), () => {}, { pause: 100 });
  assert.equal(await go(), 0);
  assert.equal(fs.readFileSync(path.join(out, 'frame.txt'), 'utf8'), 'HELLO');
  assert.deepEqual(sent.sort(), ['render.js', 'tex/a.txt'], 'the Saved folder stays home');
  sent.length = 0; fs.writeFileSync(path.join(src, 'tex', 'a.txt'), 'again!');
  assert.equal(await go(), 0); assert.deepEqual(sent, ['tex/a.txt'], 'only the changed file goes again');
  assert.equal(fs.readFileSync(path.join(out, 'frame.txt'), 'utf8'), 'AGAIN!');
  // nothing leaves its folder, only known programs run, and lending can be switched off
  for (const bad of ['../x', 'C:/x', '/x', 'a/../../x', 'a:b']) assert.equal(farm.inside(D, bad), null, bad);
  assert.throws(() => farm.program('cmd'), /cannot run/); assert.throws(() => farm.program('blender:0.1'), /has no blender 0\.1/);
  await assert.rejects(cli.run(cli.parse(['--out', out, '--', 'cmd', '/c', 'dir']), () => {}), /cannot run/);
  assert.equal(await cli.run(cli.parse(['--out', out, '--', 'node', '-e', 'process.exit(7)']), () => {}, { pause: 100 }), 1);
  store.state.settings.farmLend = false;
  await assert.rejects(go(), (e) => e.code === 3);
  store.state.settings.tempDir = path.join(D, 'ClaudeTemp'); assert.equal(farm.root(), path.join(D, 'ClaudeTemp', 'farm'), 'with the other temporary files');
  clearInterval(keep); srv.close(); console.log('FARM OK'); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
