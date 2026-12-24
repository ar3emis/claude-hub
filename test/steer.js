'use strict';
// Offline: a working turn is never ended for a message, even one that cannot take input; one that has already answered
// and only lingers is. No real Claude turn is started.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert'), cp = require('child_process');
process.env.CLAUDEHUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-steer-'));
const store = require('../src/engine/store'), runner = require('../src/engine/runner');
(async () => {
  const s = runner.createSession({});
  const p = cp.spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { windowsHide: true });
  runner.procs.set(s.id, p); s.status = 'running';
  let r = await runner.send(s.id, 'later please');
  assert.ok(r.queued && !s.steer, 'queue mode waits'); assert.strictEqual(s.queue.length, 1);
  r = await runner.send(s.id, 'do this first', { now: true });
  assert.ok(r.queued && !s.steer && !s.stopRequested && p.exitCode === null, 'nothing is interrupted');
  s.queue = s.queue.filter((x) => x.prompt !== 'do this first'); p.rest = true;
  r = await runner.send(s.id, 'do this now', { now: true });
  assert.ok(r.steered && s.steer && s.stopRequested, 'an answered turn makes way');
  assert.deepStrictEqual(s.queue.map((x) => x.prompt), ['do this now', 'later please'], 'steer message goes first');
  const code = await new Promise((res) => { p.on('exit', (c) => res(c)); setTimeout(() => res('alive'), 8000); });
  assert.notStrictEqual(code, 'alive', 'running turn was ended');
  console.log('STEER OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
