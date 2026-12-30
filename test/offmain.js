'use strict';
// Nothing small may hold the app up: helper programs start from a thread of their own, state files are written in the
// background, newest text last, and nothing is lost when the app closes.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
const off = require('../src/engine/off'), later = require('../src/engine/later');
const run = (file, args, opts) => new Promise((r) => off.execFile(file, args, opts, (e, out, err) => r({ e, out, err }))), wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const N = process.execPath;
  let r = await run(N, ['-e', 'process.stdin.on("data",(d)=>process.stdout.write(String(d).toUpperCase()));'], { input: 'hello' }); assert.strictEqual(r.e, null); assert.strictEqual(r.out, 'HELLO');
  r = await run(N, ['-e', 'console.error("bad"); process.exit(3)']); assert.strictEqual(r.e.code, 3); assert.ok(/bad/.test(r.err));
  r = await run(path.join(os.tmpdir(), 'no-such-program.exe'), []); assert.ok(r.e && r.e.code === 'ENOENT', 'a missing program is an answer, not a crash');
  r = await run(N, ['-e', 'setInterval(()=>{},1000)'], { timeout: 400 }); assert.ok(r.e && r.e.killed, 'stopped after its time');
  r = await run(N, ['-e', 'console.log(process.env.OFF_TEST+process.cwd())'], { env: Object.assign({}, process.env, { OFF_TEST: 'yes' }), cwd: os.tmpdir() }); assert.ok(r.out.startsWith('yes') && r.out.length > 6);
  assert.strictEqual((await Promise.all([1, 2, 3].map((i) => run(N, ['-e', `console.log(${i})`])))).map((x) => x.out.trim()).join(''), '123');

  const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-later-')), f = path.join(D, 'a.json');
  const real = fs.writeFileSync; let sync = 0; fs.writeFileSync = (...a) => { sync++; return real(...a); };
  for (let i = 0; i <= 200; i++) later.save(f, 'v' + i);
  assert.strictEqual(later.peek(f), 'v200', 'readable at once'); assert.strictEqual(sync, 0, 'nothing written in place');
  for (let i = 0; i < 100 && !(fs.existsSync(f) && fs.readFileSync(f, 'utf8') === 'v200'); i++) await wait(20); assert.strictEqual(fs.readFileSync(f, 'utf8'), 'v200');
  later.save(f, 'closing'); later.flush(); assert.strictEqual(fs.readFileSync(f, 'utf8'), 'closing', 'written at once when the app closes'); await wait(200); assert.strictEqual(fs.readFileSync(f, 'utf8'), 'closing');
  const g = path.join(D, 'gone', 'x.json'); later.save(g, '1'); await wait(100); later.drop(g); assert.strictEqual(later.peek(g), null);
  fs.writeFileSync = real; fs.rmSync(D, { recursive: true, force: true });
  console.log('OFFMAIN OK'); process.exit(0);
})().catch((e) => { console.error('OFFMAIN FAILED', e); process.exit(1); });
