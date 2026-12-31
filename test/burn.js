'use strict';
// Offline: Auto uses first the quota that would otherwise expire (weekly resets and free resets with a use-by date).
const assert = require('assert');
const router = require('../src/engine/router');
const now = new Date('2026-12-22T14:30:00+05:30').getTime(), at = (s) => new Date(s + '+05:30').getTime();
const G = at('2026-12-25T13:29:00');
const acct = (id, week, reset, grant, five = 0, fable = week) => ({ id, label: id, enabled: true, signedIn: true, cooldownUntil: 0, usage: { five: { pct: five, resetsAt: now + 3 * 3600e3 }, week: { pct: week, resetsAt: at(reset) }, scoped: { fable: { pct: fable, resetsAt: at(reset) } }, resets: grant ? { grants: [{ id: 'g', left: 1, endsAt: G }] } : undefined } });
const near = (x, y) => assert(Math.abs(x - y) < 1, `${x} is not about ${y}`);
const c1 = acct('c1', 100, '2026-12-22T17:30:00', true), s2 = acct('claude2', 92, '2026-12-26T18:30:00', true, 1, 96);
const c3 = acct('claude3', 4, '2026-12-29T11:30:00', true, 35), c4 = acct('claude4', 29, '2026-12-25T08:30:00', false, 79, 5), c5 = acct('claude5', 3, '2026-12-24T05:30:00', false, 2, 0);
near(router.burnNeed(c5, null, now), 97 / 1.625);   // all of it by Thursday
near(router.burnNeed(c3, null, now), 96 / 2.957);   // this week's by the free reset's use-by date
near(router.burnNeed(s2, null, now), 108 / 4.167);  // 8% plus a whole free reset by Saturday
near(router.burnNeed(c1, null, now), 100 / 2.957); // today's reset, then all of it before the free reset expires
assert(router.finishing(s2, now)); assert(!router.finishing(c1, now), 'resets by itself today: do not spend the free one'); assert(!router.finishing(c3, now));
const all = [c1, s2, c3, c4, c5], running = {}, order = [];
for (let i = 0; i < 4; i++) { const r = router.plan({ prompt: 'fix the bug in app.js', accounts: all, running, now }); order.push(r.account.id); running[r.account.id] = (running[r.account.id] || 0) + 1; if (!i) console.log(r.reasons.join(' | ')); }
console.log(order.join(' > '));
// the lowest account is used up to 100% by one chat at a time; the others go to the one expiring soonest
assert.deepStrictEqual(order, ['claude2', 'claude5', 'claude5', 'claude5']);
s2.usage.week.pct = 99; assert.strictEqual(router.plan({ prompt: 'fix it', accounts: all, running: {}, now }).account.id, 'claude2', '1% left is still used');
s2.usage.week.pct = 100; assert.strictEqual(router.plan({ prompt: 'fix it', accounts: all, running: {}, now }).account.id, 'claude5', 'not claude4: its 5-hour window is nearly full');
c4.usage.five.pct = 100; assert.strictEqual(router.plan({ prompt: 'fix it', accounts: all, running: {}, now }).account.id, 'claude5');
// real work is lifted to a stronger model while quota is expiring; a simple question is not; a relaxed week is not
assert.strictEqual(router.plan({ prompt: 'fix the bug in app.js', accounts: [c5], now }).tier, 'opus');
assert.strictEqual(router.plan({ prompt: 'what is this', accounts: [c5], now }).tier, 'haiku');
const calm = acct('calm', 60, '2026-12-27T14:30:00', false);
assert.strictEqual(router.plan({ prompt: 'fix the bug in app.js', accounts: [calm], now }).tier, 'sonnet');
assert.strictEqual(router.plan({ prompt: 'fix the bug in app.js', accounts: [c5], forceTier: 'sonnet', now }).tier, 'sonnet');
// after 17:30 today the refilled account joins in
const later = at('2026-12-22T18:00:00'); assert(router.plan({ prompt: 'fix it', accounts: [c1], now: later }).account.id === 'c1'); near(router.burnNeed(c1, null, later), 100 / 2.81);
console.log('BURN OK');
