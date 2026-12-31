'use strict';
// A chat whose working folder moved to another drive goes on there with its history; one whose folder is gone still answers.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-workdir-')); process.env.CLAUDEHUB_DATA = path.join(D, 'data'); process.env.CLAUDEHUB_NO_WISP = '1';
require('../src/engine/claude').run = async () => ({ out: '{}' });
const store = require('../src/engine/store'), runner = require('../src/engine/runner'), hosted = require('../src/engine/hosted'), W = require('../src/engine/workdir');
// Folders that stand in for drives.
const drv = (n) => path.join(D, 'drive' + n) + path.sep;
W.roots = () => ['1', '2', '3', '4'].map(drv); W.rootOf = (p) => W.roots().find((r) => (p + path.sep).startsWith(r)) || path.parse(p).root;
const put = (f, t) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t || 'x'); return f; };
const GOT = path.join(D, 'got.txt'), FAKE = put(path.join(D, 'fake.js'), `const fs=require('fs');let b='';process.stdin.on('data',(d)=>{b+=d;if(!b.includes('\\n'))return;const m=JSON.parse(b.split('\\n')[0]);
fs.appendFileSync(${JSON.stringify(GOT)},JSON.stringify({cwd:process.cwd(),args:process.argv.slice(2),text:m.message.content})+'\\n');console.log(JSON.stringify({type:'result',result:'ok'}));process.exit(0)});`);
(async () => {
  assert.ok(hosted.install()); runner.hosting = true; runner.hostCmd = (a) => [process.execPath, [FAKE, ...a]];
  runner.scheduleUsage = () => {}; runner.syncHomeCopy = async () => {}; runner.stopOutsideCopies = async () => [];
  const cfg = path.join(D, 'acct');
  store.state.accounts.push({ id: 'a', label: 'a', color: '#fff', configDir: cfg, enabled: true, signedIn: true, cooldownUntil: 0, usage: { five: { pct: 0 }, week: { pct: 0 }, scoped: {} } });
  for (const n of '134') fs.mkdirSync(drv(n), { recursive: true });
  const old = path.join(drv(1), 'My Films'), now = path.join(drv(2), 'My Films'); put(path.join(now, 'one', 'a.txt')); put(path.join(drv(1), 'Else', 'b.txt'));
  store.state.projects.push({ id: 'p', name: 'Films', path: old });
  const mk = (cwd, o) => { const s = runner.createSession({ modelMode: 'sonnet', title: 't' }); s.titleManual = s.autoTitled = true; s.cwd = cwd; return Object.assign(s, o); };
  const talk = (s, cwd) => { s.started = true; s.cliSessionId = store.uid(); return put(path.join(cfg, 'projects', W.nameFor(cwd), s.cliSessionId + '.jsonl'), '{"type":"user"}\n'); };
  const last = () => JSON.parse(fs.readFileSync(GOT, 'utf8').trim().split('\n').pop()), notes = (s) => store.readEvents(s.id).filter((e) => e.k === 'notice').map((e) => e.text);
  const real = (p) => fs.realpathSync.native(p).toLowerCase();
  const s = mk(old), sub = mk(path.join(old, 'one')), lost = mk(path.join(old, 'two')), other = mk(path.join(drv(1), 'Else')), viaProject = mk(null, { projectId: 'p' });
  const file = talk(s, old); put(path.join(cfg, 'projects', W.nameFor(old), 'memory', 'note.md'), 'remember');

  await runner.send(s.id, 'continue');
  let g = last(); assert.strictEqual(real(g.cwd), real(now)); assert.strictEqual(s.cwd, now); assert.strictEqual(s.status, 'idle');
  assert.ok(g.args.includes('--resume') && g.args.includes(s.cliSessionId), 'keeps its history');
  assert.strictEqual(fs.statSync(path.join(cfg, 'projects', W.nameFor(now), s.cliSessionId + '.jsonl')).ino, fs.statSync(file).ino, 'one conversation file');
  assert.strictEqual(fs.readFileSync(path.join(cfg, 'projects', W.nameFor(now), 'memory', 'note.md'), 'utf8'), 'remember');
  assert.ok(g.text.includes(old) && g.text.includes(now) && g.text.endsWith('continue'), g.text); assert.strictEqual(notes(s).filter((t) => /moved/.test(t)).length, 1);
  assert.strictEqual(store.project('p').path, now); assert.strictEqual(sub.cwd, path.join(now, 'one')); assert.strictEqual(lost.cwd, path.join(old, 'two'), 'did not arrive: not claimed'); assert.strictEqual(other.cwd, path.join(drv(1), 'Else'));
  await runner.send(s.id, 'again'); assert.strictEqual(last().text, 'again', 'told once');
  await runner.send(viaProject.id, 'hi'); assert.strictEqual(real(last().cwd), real(now));

  // Gone: it answers from the Hub's folder and is told, once; when the folder is back it works there again.
  talk(lost, lost.cwd); await runner.send(lost.id, 'go'); g = last();
  assert.strictEqual(real(g.cwd), real(store.SCRATCH)); assert.ok(/no longer exists/.test(g.text) && /Do not recreate/.test(g.text) && g.args.includes('--resume')); assert.ok(!fs.existsSync(lost.cwd));
  assert.ok(notes(lost).some((t) => t.includes(lost.cwd))); assert.ok(!store.readEvents(lost.id).some((e) => e.k === 'error'));
  await runner.send(lost.id, 'go on'); assert.strictEqual(last().text, 'go on');
  fs.mkdirSync(lost.cwd, { recursive: true }); await runner.send(lost.id, 'back'); assert.strictEqual(real(last().cwd), real(lost.cwd)); assert.ok(!lost.folderGone);

  // Two places it could be, or its drive not connected: named, not guessed.
  for (const n of '34') put(path.join(drv(n), 'Twice', 'c.txt')); const two = mk(path.join(drv(1), 'Twice')); await runner.send(two.id, 'x');
  assert.strictEqual(two.cwd, path.join(drv(1), 'Twice')); assert.ok(last().text.includes(path.join(drv(3), 'Twice')) && last().text.includes(path.join(drv(4), 'Twice')));
  put(path.join(drv(3), 'Away', 'd.txt')); fs.rmSync(drv(4), { recursive: true }); const away = mk(path.join(drv(4), 'Away')); await runner.send(away.id, 'x');
  assert.strictEqual(away.cwd, path.join(drv(4), 'Away')); assert.ok(/not connected/.test(last().text));
  console.log('WORKDIR OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e.stack); process.exit(1); });
