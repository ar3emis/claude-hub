'use strict';
// Offline: the Manager's hub_send answers as soon as the turn runs or the message waits, never when the turn ends.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
process.env.CLAUDEHUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-hs-')); process.env.CLAUDEHUB_NO_WISP = '1';
const store = require('../src/engine/store'), runner = require('../src/engine/runner'), manager = require('../src/engine/manager');
(async () => {
  store.state.settings.manager = false; manager.start(runner);
  const acc = { id: 'a', label: 'a', configDir: path.join(process.env.CLAUDEHUB_DATA, 'a'), enabled: true, signedIn: true }; store.state.accounts.push(acc);
  let route = { account: acc, model: 'm', tier: 't', reasons: [] }, turns = 0;
  runner.routeFor = () => route; runner.autoTitle = async () => {};
  runner.spawnTurn = (s) => { turns++; runner.procs.set(s.id, { live: true, push: () => true }); s.status = 'running'; return new Promise(() => {}); }; // a turn that never ends
  const s = runner.createSession({ title: 'target chat' }), t0 = Date.now();
  let r = await manager.op('send', { chat: s.id, text: 'do it' });
  assert.ok(r.ok && !r.queued && r.delivery === 'now' && turns === 1, JSON.stringify(r));
  r = await manager.op('send', { chat: s.id, text: 'and that' });
  assert.ok(r.ok && r.queued && r.delivery === 'next step' && turns === 1, JSON.stringify(r));
  route = null; const n = runner.createSession({ title: 'no account' });
  r = await manager.op('send', { chat: n.id, text: 'x' }); assert.ok(/no account/.test(r.error), 'a message that did not go in is not called delivered');
  assert.ok(Date.now() - t0 < 60000, 'answered at once');
  console.log('HUBSEND OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
setTimeout(() => { console.error('FAIL: hub_send waits for the turn'); process.exit(1); }, 120000);
