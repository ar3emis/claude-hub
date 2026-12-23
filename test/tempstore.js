'use strict';
// One folder for everything temporary: where chats get theirs, the fallback, and the size limit (oldest first, never a
// chat that works, a KEEP mark or what a link points to).
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert'), { randomUUID } = require('crypto');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-temp-')); process.env.CLAUDEHUB_DATA = path.join(D, 'data'); process.env.CLAUDEHUB_NO_WISP = '1'; delete process.env.CLAUDEHUB_TEMPROOT;
const store = require('../src/engine/store'), T = require('../src/engine/tempstore'), life = require('../src/engine/lifecycle');
const R = path.join(D, 'ClaudeTemp'), put = (f, mb, days) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.alloc(mb << 20)); const t = new Date(Date.now() - days * 864e5); fs.utimesSync(f, t, t); };
const later = Date.now() + 10 * 864e5, MB = 1 << 20; // files are "made" now, so the sweep looks from ten days ahead
(async () => {
  const a = randomUUID(), b = randomUUID(), c = randomUUID();
  assert.strictEqual(T.root(), null, 'a test never uses the real folder');
  const was = T.forChat(a); assert.strictEqual(was, path.join(store.DIR, 'disposable', a));
  store.state.settings.tempDir = 'Z:\\nope\\ClaudeTemp'; assert.strictEqual(T.forChat(a), was, 'drive missing: the data folder');
  store.state.settings.tempDir = path.parse(D).root; assert.strictEqual(T.root(), null, 'never a whole drive');
  fs.mkdirSync(path.join(D, 'Photos')); fs.writeFileSync(path.join(D, 'Photos', 'x.jpg'), 'x'); store.state.settings.tempDir = path.join(D, 'Photos'); assert.strictEqual(T.root(), null, "never someone's own folder");
  store.state.settings.tempDir = R;
  const dir = T.forChat(a); assert.strictEqual(dir, path.join(R, 'hub', a)); assert.strictEqual(T.earlier(a, dir), was); assert.strictEqual(T.forChat('../x'), null);
  const e = T.env(dir, { TORCH_HOME: 'mine' }); assert.strictEqual(e.TEMP, path.join(dir, 'tmp')); assert.strictEqual(e.TMP, e.TEMP); assert.ok(fs.existsSync(e.TEMP)); assert.ok(e.PIP_CACHE_DIR.startsWith(R) && !e.TORCH_HOME);
  assert.ok(T.rule(dir, was).includes(R) && T.rule(dir, was).includes(was) && /root of a drive/.test(T.rule(dir)));

  // cleaning a finished chat covers both places
  const s = { id: a, status: 'idle', autoDone: true, disposable: true, turnEndAt: Date.now() }; fs.writeFileSync(path.join(was, 'old.py'), 'x'); fs.writeFileSync(path.join(dir, 'new.py'), 'x');
  assert.strictEqual(life.cleanup(T.bases(), s, [], null, Date.now()), false); assert.ok(fs.existsSync(dir)); assert.strictEqual(life.cleanup(T.bases(), s, [], null, later), true); assert.ok(!fs.existsSync(dir) && !fs.existsSync(was));

  const mine = path.join(D, 'mine'); put(path.join(mine, 'only copy.bin'), 1, 0);
  for (const x of [b, c]) { T.forChat(x); put(path.join(R, 'hub', x, 'w.bin'), 3, 0); put(path.join(R, 'hub', x, 'tmp', 't.bin'), 1, 0); }
  put(path.join(R, 'older', 'a.bin'), 3, 0); fs.symlinkSync(mine, path.join(R, 'older', 'link'), 'junction'); put(path.join(R, 'kept', 'a.bin'), 3, 0); fs.writeFileSync(path.join(R, 'kept', 'KEEP.txt'), '');
  const inUse = (id) => id === b, has = (...p) => fs.existsSync(path.join(R, ...p));
  let r = await T.trim(inUse, { max: 1000 * MB }); assert.deepStrictEqual(r.removed, [], 'young files stay');
  r = await T.trim(inUse, { max: 1000 * MB, now: later }); assert.ok(!has('hub', c, 'tmp') && has('hub', c, 'w.bin') && has('hub', b, 'tmp', 't.bin'), 'only the TEMP of a quiet chat'); assert.strictEqual(r.over, false);
  r = await T.trim(inUse, { max: 7 * MB, now: later }); assert.ok(!has('hub', c) && !has('older') && has('hub', b, 'w.bin') && has('kept', 'a.bin')); assert.ok(fs.existsSync(path.join(mine, 'only copy.bin')), 'links are not followed');
  assert.ok(fs.readFileSync(path.join(store.DIR, 'temp-clean.log'), 'utf8').includes('older'));
  fs.rmSync(D, { recursive: true, force: true }); console.log('TEMPSTORE OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
