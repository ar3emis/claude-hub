'use strict';
// A finished or deleted chat's files are removed; what it named, marked or still needs stays.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert'), { randomUUID } = require('crypto');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-clean-')); process.env.CLAUDEHUB_DATA = path.join(D, 'data');
const store = require('../src/engine/store'), A = require('../src/engine/autoclean');
const base = path.join(D, 'hub'), now = Date.now(), MIN = 60e3;
const put = (...p) => { const f = path.join(base, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'xx'); return f; };
const has = (...p) => fs.existsSync(path.join(base, ...p));
const [done, open, asks, gone, kept] = [1, 2, 3, 4, 5].map(() => randomUUID());
const chat = (id, more) => Object.assign({ id, status: 'idle', queue: [], turnEndAt: now }, more);
store.state.sessions.push(chat(done, { autoDone: true }), chat(open), chat(asks, { autoAsks: true }), chat(kept, { autoDone: true }));
const final = put(done, 'final-name.mp4');
for (const id of [done, open, asks, gone]) { put(id, 'tmp', 't.bin'); put(id, 'script.py'); put(id, 'media', 'shot.png'); }
put(done, 'render.mp4'); put(done, 'checkpoint.json'); put(kept, 'KEEP.txt'); put(kept, 'a.bin');
const mine = path.join(D, 'mine'); fs.mkdirSync(mine); fs.writeFileSync(path.join(mine, 'x'), 'x'); fs.symlinkSync(mine, path.join(base, done, 'link'), 'junction');
store.readEvents = (id) => (id === done ? [{ k: 'text', text: `Saved ${final.replace(/\\/g, '/')}` }] : []);
const run = (min) => A.sweep([base], () => false, { now: now + min * MIN });
(async () => {
  await run(5); assert.ok(has(done, 'script.py') && has(gone, 'script.py'), 'nothing that is new');
  await run(70);
  assert.ok(!has(done, 'script.py') && !has(done, 'tmp') && !has(done, 'render.mp4') && !has(done, 'link'));
  assert.ok(has(done, 'final-name.mp4') && has(done, 'checkpoint.json') && has(done, 'media', 'shot.png'));
  assert.ok(fs.existsSync(path.join(mine, 'x')), 'a link is not followed');
  assert.ok(!has(gone) && has(open, 'tmp', 't.bin') && has(kept, 'a.bin'));
  await run(25 * 60);
  assert.ok(!has(done, 'media') && !has(open, 'tmp', 't.bin') && has(open, 'script.py') && has(open, 'media', 'shot.png') && has(asks, 'tmp', 't.bin'));
  console.log('autoclean ok'); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
