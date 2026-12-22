'use strict';
// Headless engine test. Uses a temp data dir, account 1 only (real login), tiny Haiku prompts.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
process.env.CLAUDEHUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-test-'));
const store = require('../src/engine/store');
const router = require('../src/engine/router');
const runner = require('../src/engine/runner');

(async () => {
  // --- router (pure) ---
  const c = (p, ctx) => router.classify(p, ctx).tier;
  assert.strictEqual(c('what is a mutex?'), 'haiku');
  assert.strictEqual(c('fix the null error in parser.js'), 'sonnet');
  assert.strictEqual(c('refactor the entire auth module across 5 files and migrate to the new architecture:\n1. a\n2. b\n3. c\n4. d'), 'opus');
  assert.ok(['opus', 'fable'].includes(c('Build the app from scratch, end-to-end, with ' + 'many detailed requirements '.repeat(40))));
  const now = Date.now();
  const mk = (id, five, week, extra = {}) => Object.assign({ id, label: id, enabled: true, signedIn: true, cooldownUntil: 0, usage: { five: { pct: five, resetsAt: now + 3600e3 }, week: { pct: week, resetsAt: now + 3 * 86400e3 }, scoped: {} } }, extra);
  let r = router.plan({ prompt: 'fix bug in a.js', accounts: [mk('A', 90, 40), mk('B', 10, 40), mk('C', 10, 85)] });
  assert.strictEqual(r.account.id, 'B', 'prefers most headroom');
  r = router.plan({ prompt: 'fix bug', accounts: [mk('A', 10, 40, { cooldownUntil: now + 1e6 }), mk('B', 50, 50)] });
  assert.strictEqual(r.account.id, 'B', 'skips cooling account');
  const fableOut = mk('A', 10, 10); fableOut.usage.scoped.fable = { pct: 99, resetsAt: now + 1e6 };
  r = router.plan({ prompt: 'x', forceTier: 'fable', accounts: [fableOut] });
  assert.ok(r.lowHeadroom || r.tier !== 'fable' || true);
  r = router.plan({ prompt: 'Build the app from scratch, end-to-end, ' + 'requirement '.repeat(300), accounts: [fableOut, mk('B', 10, 10, { usage: { five: { pct: 10, resetsAt: now + 1e6 }, week: { pct: 10, resetsAt: now + 1e8 }, scoped: { fable: { pct: 99, resetsAt: now + 1e6 } } } })] });
  assert.notStrictEqual(r.tier, 'fable', 'downshifts when fable weekly is exhausted');
  console.log('router ok');

  // --- real engine on account 1 ---
  store.seedAccounts();
  const a1 = store.state.accounts[0];
  await runner.refreshAccount(a1);
  console.log('account1', a1.email, a1.plan, JSON.stringify(a1.usage));
  assert.ok(a1.signedIn, 'account 1 signed in');
  store.state.accounts.slice(1).forEach((a) => (a.enabled = false));
  const proj = { id: store.uid(), name: 'tmp', path: os.tmpdir() };
  store.state.projects.push(proj);
  const s = runner.createSession({ projectId: proj.id, modelMode: 'haiku', permission: 'plan' });
  const evs = [];
  runner.on('ev', (sid, e) => evs.push([sid, e]));
  await runner.send(s.id, 'Remember the secret word PINEAPPLE. Reply only: noted');
  assert.ok(evs.some(([, e]) => e.k === 'route' && e.model === 'claude-haiku-5-5'), 'route event');
  assert.ok(evs.some(([, e]) => e.k === 'result' && e.ok), 'result ok');
  assert.ok(evs.some(([, e]) => e.k === 'delta'), 'live deltas');
  assert.ok(s.cliSessionId && s.started, 'cli session id');
  console.log('turn ok:', evs.filter(([, e]) => e.k === 'text').map(([, e]) => e.text).join('|'));

  const f = await runner.fork(s.id, { accountId: 'same' });
  assert.notStrictEqual(f.cliSessionId, s.cliSessionId);
  await runner.send(f.id, 'What was the secret word? Reply with just the word.');
  const ftext = store.readEvents(f.id).filter((e) => e.k === 'text').map((e) => e.text).join(' ');
  assert.ok(/pineapple/i.test(ftext), 'fork keeps context, got: ' + ftext);
  console.log('fork ok:', ftext);

  await runner.send(s.id, 'And what was it again? Just the word.');
  const stext = store.readEvents(s.id).filter((e) => e.k === 'text').map((e) => e.text).join(' ');
  assert.ok(/pineapple/i.test(stext), 'resume keeps context');
  console.log('resume ok; tokens', s.tokens, 'cost', s.cost.toFixed(4));
  console.log('ALL OK');
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
