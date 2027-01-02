'use strict';
// Night hold + morning resume: what is held, which idle chats continue, in which order, and how many at once.
// Uses a throwaway data folder and slot folder; no Claude turn is started.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
process.env.CLAUDEHUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-night-'));
process.env.CLAUDEHUB_SLOTDIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-night-slot-'));
const STATE = path.join(process.env.CLAUDEHUB_SLOTDIR, 'state'); fs.mkdirSync(STATE);
const store = require('../src/engine/store'), runner = require('../src/engine/runner'), night = require('../src/engine/nighthold');
const now = Date.now(), H = 3600e3;
const put = (f, o) => fs.writeFileSync(path.join(STATE, f), JSON.stringify(o));
const hold = (until, age) => put('night-hold.json', { until: now / 1000 + until, at: now / 1000 - age });
const sent = []; let room = true;
runner.send = async (sid, p, o) => { const s = store.session(sid); sent.push(s.title); assert.ok(o.auto); if (!runner.keepIdle) s.status = 'running'; };
runner.routeFor = (s) => ({ lowHeadroom: !room && s.title === 'limit' });
const mk = (title, o) => { const s = runner.createSession({ title }); Object.assign(s, { started: true, cliSessionId: store.uid(), turnEndAt: now - 5 * H }, o); return s; };
const take = () => sent.splice(0);

// the hold
assert.equal(night.active(), false); hold(3600, 10); assert.equal(night.active(), true);
hold(3600, 200); assert.equal(night.active(), false, 'stale'); hold(-1, 5); assert.equal(night.active(), false, 'over');
fs.writeFileSync(path.join(STATE, 'night-hold.json'), '\uFEFF{broken'); assert.equal(night.active(), false);
// auto-continue waits for the morning
const prio = mk('prio', { priority: true });
hold(3600, 10); runner.autoContinueTick(); assert.deepEqual(take(), []);
hold(-1, 5); runner.keepIdle = true; runner.autoContinueTick(); assert.deepEqual(take(), ['prio']); runner.keepIdle = false;

// which chats, in which order
Object.assign(prio, { status: 'idle', turnEndAt: now - 6 * H, autoWakes: [] });
mk('older', { turnEndAt: now - 20 * H }); mk('newer', { turnEndAt: now - 2 * H });
mk('limit', { status: 'error', limitHit: true, autoRun: 3, turnEndAt: now - 30 * H }); mk('background', { bgPending: true, turnEndAt: now - 8 * H });
for (const [t, o] of Object.entries({ stopped: { userStopped: true }, paused: { paused: true }, asking: { asking: {} }, question: { autoAsks: true }, done: { autoDone: true, priority: true },
  old: { turnEndAt: now - 60 * H }, nothingLeft: { autoRun: 1 }, mirror: { mirror: {} }, manager: { role: 'manager' }, fresh: { started: false } })) mk(t, o);
assert.deepEqual(night.candidates(runner, now).map((s) => s.title), ['prio', 'background', 'limit', 'newer', 'older']);

// nothing without a request; while held the request waits
assert.deepEqual(night.tick(runner), []);
put('resume-idle.json', { at: now / 1000 }); hold(3600, 5); night.tick(runner); assert.deepEqual(take(), []);
store.state.settings.resumeSlots = 3; // no limit unless somebody sets one
hold(-1, 5); room = false; night.tick(runner);
assert.deepEqual(take(), ['prio', 'background', 'newer'], '3 at once, the one without quota waits');
assert.equal(fs.existsSync(path.join(STATE, 'resume-idle.json')), false);
night.tick(runner); assert.deepEqual(take(), [], 'slots full');
const by = (t) => store.state.sessions.find((s) => s.title === t);
by('background').status = 'idle'; by('background').autoDone = true; room = true;
night.tick(runner); assert.deepEqual(take(), ['limit'], 'a finished chat frees its slot for the next'); assert.equal(by('limit').autoRun, 0);
by('newer').status = 'idle'; night.tick(runner); assert.deepEqual(take(), ['older'], 'each chat is continued once');
for (const s of store.state.sessions) s.status = 'idle'; night.tick(runner); assert.deepEqual(take(), []);
put('resume-idle.json', { at: now / 1000 - 3 * 3600 }); night.tick(runner); assert.deepEqual(take(), [], 'an old request is ignored');
console.log('nighthold: all passed'); process.exit(0);
