'use strict';
// Which account a turn runs on, and what happens when one hits its limit. No Claude call is made.
//   node test/accounts.js      (uses a throwaway data folder; safe while the Hub runs)
const os = require('os'), path = require('path'), fs = require('fs');
process.env.CLAUDEHUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-acct-'));
const store = require('../src/engine/store'); const runner = require('../src/engine/runner');
const now = Date.now(), wk = now + 3 * 86400e3; let bad = 0;
const mk = (id, label, weekPct, cool) => ({ id, label, enabled: true, signedIn: true, configDir: 'x', color: '#888', cooldownUntil: cool || 0, usage: { five: { pct: 10, resetsAt: now + 3600e3 }, week: { pct: weekPct, resetsAt: wk }, scoped: {} } });
const set = (...a) => { store.state.accounts.length = 0; store.state.accounts.push(...a); };
const check = (name, got, want) => { const ok = got === want; if (!ok) bad++; console.log((ok ? 'ok   ' : 'FAIL ') + name + ' -> ' + got + (ok ? '' : '   (expected ' + want + ')')); };
set(mk('A', 'claude2', 100, wk), mk('B', 'claude3', 20), mk('C', 'claude4', 97));
// claude4 has 3% left: whenever the Hub chooses by itself, that one is finished first.
const route = (s) => { const r = runner.routeFor(s, 'continue the trailer work'); return r ? r.account.label + (r.move ? ' moved' : '') : 'none'; };
check('started on claude2 (out), box says claude3', route({ id: '1', started: true, accountId: 'A', accountMode: 'B', turns: 3, modelMode: 'fable' }), 'claude3 moved');
check('started on claude2 (out), box says Auto', route({ id: '2', started: true, accountId: 'A', accountMode: 'auto', turns: 3, modelMode: 'fable' }), 'claude4 moved');
check('started on claude3, box says claude3', route({ id: '3', started: true, accountId: 'B', accountMode: 'B', turns: 3, modelMode: 'fable' }), 'claude3');
check('started on claude3 (healthy), box says claude2 (out): stays off the one that is out', route({ id: '4', started: true, accountId: 'B', accountMode: 'A', turns: 3, modelMode: 'fable' }), 'claude4 moved');
check('new chat, box says claude2 (out): switches before the turn', route({ id: '6', started: false, accountMode: 'A', turns: 0, modelMode: 'auto' }), 'claude4 moved');
check('new chat, box says claude4 (low, not out): the pick is kept', route({ id: '5', started: false, accountMode: 'C', turns: 0, modelMode: 'auto' }), 'claude4');
check('started on claude2, box names a removed account', route({ id: '7', started: true, accountId: 'A', accountMode: 'ZZ', turns: 3, modelMode: 'fable' }), 'claude4 moved');
const ev = []; runner.emitEv = (sid, e) => ev.push(e); runner.copyTranscript = () => true; runner.touch = () => {}; let spawned = null; runner.spawnTurn = async (s, a) => { spawned = a.label; };
const limit = async (accts, sess) => { set(...accts); store.state.sessions.length = 0; store.state.sessions.push(sess); ev.length = 0; spawned = null; await runner.onLimit(sess, accts[0], "You've hit your weekly limit", 'continue', {}); return (spawned || 'nobody') + ' | ' + (ev.filter((e) => e.k === 'error').map((e) => e.text)[0] || 'no error'); };
(async () => {
  const p1 = { id: 's1', started: true, accountId: 'A', accountMode: 'A', modelMode: 'fable', cliSessionId: 'c' };
  check('limit on the picked account: continues on the free account', await limit([mk('A', 'claude2', 100, wk), mk('B', 'claude3', 20)], p1), 'claude3 | no error');
  check('   and the box now shows that account', p1.accountMode + '/' + p1.accountId, 'B/B');
  check('limit on the picked account, all out: says who is back first', (await limit([mk('A', 'claude2', 100, wk), mk('B', 'claude3', 100, now + 2 * 3600e3)], { id: 's4', started: true, accountId: 'A', accountMode: 'A', modelMode: 'fable', cliSessionId: 'c' })).replace(/claude3, .*/, 'claude3'), 'nobody | No account has quota left for this right now. The first one back is claude3');
  check('limit on Auto: continues on the free account', await limit([mk('A', 'claude2', 100, wk), mk('B', 'claude3', 20)], { id: 's2', started: true, accountId: 'A', accountMode: 'auto', modelMode: 'fable', cliSessionId: 'c' }), 'claude3 | no error');
  check('limit on Auto, all out: says who is back first', (await limit([mk('A', 'claude2', 100, wk), mk('B', 'claude3', 100, now + 2 * 3600e3)], { id: 's3', started: true, accountId: 'A', accountMode: 'auto', modelMode: 'fable', cliSessionId: 'c' })).replace(/claude3, .*/, 'claude3'), 'nobody | No account has quota left for this right now. The first one back is claude3');
  console.log(bad ? bad + ' FAILED' : 'ALL PASS'); process.exit(bad ? 1 : 0);
})();
