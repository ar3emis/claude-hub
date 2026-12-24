'use strict';
// Offline: which chat an entry of the Unreal queue belongs to. 2026-12-24: a filming script asked under the name of its chat
// without a chat id, an older chat that had used the same name was taken for the owner and woken in the middle of the job.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-so-')); process.env.CLAUDEHUB_DATA = D; process.env.CLAUDEHUB_NO_WISP = '1'; process.env.CLAUDEHUB_SLOTDIR = path.join(D, 'slot');
const OWNERS = path.join(D, 'slot-owners.json');
const store = require('../src/engine/store');
fs.mkdirSync(D, { recursive: true }); fs.writeFileSync(OWNERS, JSON.stringify({ film: 'old', other: 'old' })); // as saved before: links that may be guesses
const slots = require('../src/engine/slots');
(async () => {
  const mk = (id, cli) => { const s = { id, cliSessionId: cli, title: 'Same title', kind: 'chat', started: true, status: 'idle', turnEndAt: Date.now() - 60 * 60e3 }; store.state.sessions.push(s); return s; };
  const old = mk('old', 'cli-old'), now = mk('new', 'cli-new'), runner = { procs: new Map() }, raw = { procs: [] };
  const oldFile = path.join(D, 'cli-old.jsonl'); fs.writeFileSync(oldFile, '{"type":"user","message":{"content":"film"}}\n');
  slots.named.set('film', { file: oldFile, at: Date.now() }); // the old chat's transcript mentions the name
  const script = { owner: 'film', sid: '', cpid: 0 };

  let i = await slots.owner('film', raw, runner, script);
  assert.ok(i.byName, 'a match by name is marked as a guess');
  i = await slots.owner('film', raw, runner, { owner: 'film', sid: 'cli-new' });
  assert.ok(i.hubSid === 'new' && !i.byName, 'the id in the entry decides'); slots.own('film', i.hubSid);
  i = await slots.owner('film', raw, runner, script);
  assert.ok(i.hubSid === 'new' && !i.byName, 'its script counts as the chat that asked last, not as the older one');
  now.status = 'running'; assert.ok((await slots.owner('film', raw, runner, script)).alive, 'its chat is at work');
  const f = JSON.parse(fs.readFileSync(OWNERS, 'utf8')); assert.deepStrictEqual(f.film, { id: 'new', sure: true }); assert.strictEqual(f.other, 'old', 'an unproven link stays unproven');

  const t = Date.now(), was = (o) => ({ owner: 'film', sid: 'old', seen: t - 60e3, ...o }), st = { items: [] };
  const plan = (w, cur, s) => slots.endedPlan(w, cur, s, st, t, true, false);
  assert.strictEqual(plan(was(), { owner: 'film', sid: 'new' }, old), null, 'never while the same name still has Unreal');
  assert.strictEqual(plan(was(), null, old), null, 'never an older chat of that name');
  now.status = 'idle'; assert.strictEqual(plan(was({ sid: 'new' }), null, now), 'wake', 'the owner itself is told when its work has ended');
  assert.strictEqual(plan(was({ sid: 'new' }), { owner: 'film', sid: '' }, now), null);
  console.log('SLOTOWNER OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
