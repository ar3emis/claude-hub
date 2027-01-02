'use strict';
// Offline: auto routing picks the account that has quota (no real accounts or turns used).
const assert = require('assert');
const router = require('../src/engine/router');
const now = Date.now(), H = 3600e3;
const acct = (id, week, five = 0, extra = {}) => Object.assign({ id, label: id, enabled: true, signedIn: true, cooldownUntil: 0,
  usage: { five: { pct: five, resetsAt: now + 2 * H }, week: { pct: week, resetsAt: now + 48 * H }, scoped: {} } }, extra);

// 1) An account whose week is nearly used up is finished first, down to its last percent, by one chat at a time.
let r = router.plan({ prompt: 'fix the bug in app.js', accounts: [acct('fresh', 10), acct('almostOut', 99)], now });
assert.strictEqual(r.account.id, 'almostOut', 'low account used up first'); assert.strictEqual(!!r.lowHeadroom, false); console.log('1 ok', r.reasons.join(' | '));
r = router.plan({ prompt: 'fix the bug in app.js', accounts: [acct('fresh', 10), acct('almostOut', 99)], running: { almostOut: 1 }, now }); assert.strictEqual(r.account.id, 'fresh', 'not a second chat beside it');
r = router.plan({ prompt: 'fix the bug in app.js', accounts: [acct('fresh', 10), acct('fullWindow', 30, 85)], now }); assert.strictEqual(r.account.id, 'fresh', 'not into a 5-hour window that is nearly full');
r = router.plan({ prompt: 'fix the bug in app.js', accounts: [acct('gone', 100), acct('fullWindow', 30, 85)], now }); assert.strictEqual(r.account.id, 'fullWindow', 'still better than one that is out');

// 2) The 2026-12-15 case: the chat's own account hit its weekly limit (cooling down), another still has ~5%.
const out = acct('claude3', 100, 0, { cooldownUntil: now + 3 * H }), low = acct('claude2', 95), dead = acct('claude4', 100);
const session = { started: true, turns: 3, accountId: 'claude3', accountMode: 'auto', lastTier: 'sonnet' };
const cur = router.plan({ prompt: 'continue', session, accounts: [out, low, dead], forceAccount: 'claude3', now });
assert.ok(cur.blocked && cur.lowHeadroom, 'own account reported as out');
const alt = router.plan({ prompt: 'continue', session, accounts: [low, dead], now });
assert.strictEqual(alt.account.id, 'claude2'); assert.ok(router.better(alt, cur, now), 'moves to the one with quota'); console.log('2 ok', alt.reasons.join(' | '));

// 3) Fresh chat when everything is low: least-bad pick is never a cooling-down account.
r = router.plan({ prompt: 'hello', accounts: [out, dead, low], now });
assert.strictEqual(r.account.id, 'claude2'); console.log('3 ok', r.reasons.join(' | '));

// 4) Sticky account fine: no move.
const ok = router.plan({ prompt: 'continue', session, accounts: [acct('claude3', 20)], forceAccount: 'claude3', now });
assert.ok(!ok.lowHeadroom); console.log('4 ok');

// 5) Pinned account at 99% weekly / 2% 5h / 100% Fable (claude5 case): stays on claude5, downshifts fable -> opus, not lowHeadroom.
const c5 = acct('claude5', 99, 2); c5.usage.scoped = { fable: { pct: 100, resetsAt: now + 24 * H } };
const c4 = acct('claude4', 2, 12); c4.usage.scoped = { fable: { pct: 3, resetsAt: now + 48 * H } };
const fablePrompt = 'architect and redesign the entire distributed system end-to-end across a.js b.js c.js\n1. one\n2. two\n3. three\n4. four\n```\ncode\n```\n' + 'word '.repeat(90);
r = router.plan({ prompt: fablePrompt, session: { turns: 5, lastTier: 'fable' }, accounts: [c5, c4], forceTier: null, forceAccount: 'claude5', pinned: true, now });
assert.strictEqual(r.account.id, 'claude5', 'pinned claude5 honored at 99%');
assert.strictEqual(r.tier, 'opus', 'downshifts exhausted fable to opus on pinned account');
assert.ok(r.reasons.some((x) => /using Opus/.test(x)), 'actually started at fable and downshifted to opus');
assert.strictEqual(!!r.lowHeadroom, false, 'pinned account with 1% left is not marked lowHeadroom');
assert.strictEqual(r.avail, 1);
assert.ok(r.reasons.some((x) => x.includes('(pinned)')), 'reason marks pinned');
console.log('5 ok', r.reasons.join(' | '));

// 6) Pinned account at 99% weekly with forced fable (100% used): lowHeadroom true so runner can move to c4.
r = router.plan({ prompt: 'continue', session: { turns: 5 }, accounts: [c5, c4], forceTier: 'fable', forceAccount: 'claude5', pinned: true, now });
assert.strictEqual(!!r.lowHeadroom, true, 'exhausted forced tier on pinned account reports lowHeadroom');
assert.strictEqual(r.avail, 0); console.log('6 ok', r.reasons.join(' | '));

// 7) Pinned account at 100% weekly (avail 0): lowHeadroom true even without cooldown.
const c5Out = acct('claude5', 100, 2);
r = router.plan({ prompt: 'hi', session: { turns: 1 }, accounts: [c5Out, c4], forceAccount: 'claude5', pinned: true, now });
assert.strictEqual(!!r.lowHeadroom, true, '100% used pinned account reports lowHeadroom');
assert.strictEqual(r.avail, 0); console.log('7 ok', r.reasons.join(' | '));

// 8) runner.routeFor honors pinned claude5 at 99% without diverting to Gemini or local, even on haiku/auto.
const store = require('../src/engine/store');
const runner = require('../src/engine/runner');
const providers = require('../src/engine/providers');
const local = require('../src/engine/local');
const origAccounts = store.state.accounts, origPick = providers.pick, origLocal = local.workerReady;
let extCalled = 0;
try {
  store.state.accounts = [c5, c4];
  providers.pick = (rr, cls) => { extCalled++; if (!rr || rr.blocked || rr.lowHeadroom || (cls && cls.tier === 'haiku' && (rr.avail || 0) < 30)) return { external: 'gemini', model: 'gemini', account: { id: 'ext-gemini', label: 'Gemini' }, reasons: ['stub'] }; return null; };
  local.workerReady = () => true;
  const sess = { started: true, turns: 2, accountId: 'claude5', accountMode: 'claude5', modelMode: 'auto', lastTier: 'sonnet' };
  const rAuto = runner.routeFor(sess, 'what is 2+2');
  assert.strictEqual(rAuto.account.id, 'claude5', 'routeFor keeps pinned claude5 on haiku/auto');
  assert.strictEqual(extCalled, 0, 'ext.pick skipped for honored pinned account');
  // Pinned claude5 at 100% switches to c4 cleanly (still no Gemini).
  store.state.accounts = [c5Out, c4];
  const rMove = runner.routeFor(sess, 'fix the bug');
  assert.strictEqual(rMove.account.id, 'claude4', 'routeFor moves off 100% pinned account to c4');
  assert.strictEqual(rMove.move, true);
  // Switching from another started account onto pinned claude5 at 99% moves to claude5 without Gemini.
  extCalled = 0;
  store.state.accounts = [c5, c4];
  const sessSwitch = { started: true, turns: 2, accountId: 'claude4', accountMode: 'claude5', modelMode: 'auto', lastTier: 'sonnet' };
  const rSw = runner.routeFor(sessSwitch, 'fix the bug');
  assert.strictEqual(rSw.account.id, 'claude5', 'routeFor moves onto pinned claude5 at 99%');
  assert.strictEqual(rSw.move, true);
  assert.strictEqual(extCalled, 0, 'ext.pick skipped when switching onto pinned claude5');
  console.log('8 ok');
  // 9) Between two turns a chat leaves an account whose 5-hour window is about to run out, unless the user picked it.
  store.state.accounts = [acct('claude3', 20, 93), acct('claude4', 10, 5)];
  const nine = { started: true, turns: 2, accountId: 'claude3', accountMode: 'auto', modelMode: 'auto', lastTier: 'sonnet' };
  const r9 = runner.routeFor(nine, 'fix the bug'); assert.strictEqual(r9.account.id, 'claude4'); assert.ok(r9.move && /5-hour/.test(r9.moveWhy));
  assert.strictEqual(runner.routeFor(Object.assign({}, nine, { accountMode: 'claude3' }), 'fix the bug').account.id, 'claude3');
  store.state.accounts = [acct('claude3', 20, 93), acct('claude4', 10, 90)]; assert.strictEqual(runner.routeFor(nine, 'fix the bug').account.id, 'claude3', 'no point in moving to one that is just as full');
  console.log('9 ok');
} finally {
  store.state.accounts = origAccounts;
  providers.pick = origPick;
  local.workerReady = origLocal;
}
assert.ok(router.classify('continue', { turns: 3, lastTier: 'local' }).tier, 'a chat the local model answered last can be written to');
console.log('ROUTE OK');
