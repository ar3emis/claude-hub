'use strict';
// Offline: when the GitHub chat is woken, and when it is left alone.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert'), cp = require('child_process');
process.env.CLAUDEHUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-keep-'));
require('../src/engine/nighthold').active = () => false; // whatever this computer's night mode says
const store = require('../src/engine/store'), keeper = require('../src/engine/keeper');
(async () => {
  const now = Date.now(), min = 60e3, f = (ago) => [{ f: 'src/a.js', how: 'M', at: now - ago * min }], ok = { state: 'current', text: '', checkedAt: now };
  assert.equal(keeper.decide({ files: f(2), ahead: 0, st: ok, now, seen: {} }), null, 'still being edited');
  const d = keeper.decide({ files: f(20), ahead: 0, st: ok, now, seen: {} }); assert(/src\/a\.js/.test(d.text));
  assert.equal(keeper.decide({ files: f(20), ahead: 0, st: ok, now, seen: { key: d.key, at: now - min } }), null, 'told once');
  assert(keeper.decide({ files: f(20), ahead: 0, st: ok, now, seen: { key: d.key, at: now - 7 * 60 * min } }), 'raised again later');
  assert.equal(keeper.decide({ files: [], ahead: 0, st: ok, now, seen: {} }), null);
  assert(/failed/.test(keeper.decide({ files: [], ahead: 0, st: { state: 'error', text: 'x' }, now, seen: {} }).text)); assert(keeper.decide({ files: [], ahead: 2, st: ok, now, seen: {} }));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-keep-src-')); const git = (...a) => cp.execFileSync('git', a, { cwd: dir, windowsHide: true });
  git('init', '-q', '-b', 'main'); fs.mkdirSync(path.join(dir, 'scripts')); fs.writeFileSync(path.join(dir, 'scripts', 'hub.js'), ''); fs.writeFileSync(path.join(dir, 'a b.txt'), '1');
  git('add', '-A'); git('-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'core.hooksPath=', 'commit', '-qm', 'x'); git('update-ref', 'refs/remotes/origin/main', 'HEAD');
  assert.deepEqual(await keeper.changes(dir), []);
  const src = path.join(store.DIR, 'source.json'), info = { dir, autoUpdate: true, owner: false }; fs.writeFileSync(src, JSON.stringify(info));
  const sent = []; const R = { procs: new Map(), emit() {}, createSession(o) { const s = Object.assign({ id: 's' + store.state.sessions.length, status: 'idle' }, o); store.state.sessions.push(s); return s; }, async send(id, text) { sent.push({ id, text }); } };
  const realTimeout = global.setTimeout, realInterval = global.setInterval; global.setTimeout = global.setInterval = () => 0; keeper.start(R); global.setTimeout = realTimeout; global.setInterval = realInterval;
  await keeper.tick(); assert.equal(sent.length, 0, 'only for someone who can publish');
  fs.writeFileSync(src, JSON.stringify(Object.assign(info, { owner: true }))); await keeper.tick();
  assert.equal(sent.length, 1); assert.equal(keeper.session().title, 'GitHub'); assert(keeper.session().pinned); assert.equal(keeper.session().cwd, dir);
  await keeper.tick(); assert.equal(sent.length, 1, 'nothing to do, no quota used');
  fs.writeFileSync(path.join(dir, 'a b.txt'), '2'); const old = new Date(now - 30 * min); fs.utimesSync(path.join(dir, 'a b.txt'), old, old);
  const other = { id: 'other', status: 'running', cwd: 'C:\\elsewhere' }; store.state.sessions.push(other); store.appendEvent('other', { k: 'tool', name: 'Bash', input: { command: 'cd "' + dir + '" && ls' }, t: now });
  await keeper.tick(); assert.equal(sent.length, 1, 'another chat is working there');
  other.status = 'idle'; await keeper.tick(); assert.equal(sent.length, 2); assert(/a b\.txt/.test(sent[1].text)); await keeper.tick(); assert.equal(sent.length, 2);
  store.state.sessions = store.state.sessions.filter((s) => s.role !== 'github'); await keeper.tick(); assert(!keeper.session(), 'a deleted chat stays deleted'); assert.equal(keeper.open(), keeper.session().id);
  // under the chat named in keeper.json; pinned again when that chat is gone
  fs.writeFileSync(path.join(store.DIR, 'keeper.json'), JSON.stringify({ parent: 'other' })); delete require.cache[require.resolve('../src/engine/keeper')];
  global.setTimeout = global.setInterval = () => 0; const k2 = require('../src/engine/keeper'); k2.start(R); global.setTimeout = realTimeout; global.setInterval = realInterval;
  assert.equal(k2.session().parentId, 'other'); assert.equal(k2.session().pinned, false);
  store.state.sessions = store.state.sessions.filter((s) => s.id !== 'other'); k2.open(); assert.equal(k2.session().parentId, null); assert(k2.session().pinned);
  console.log('KEEPER OK'); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
