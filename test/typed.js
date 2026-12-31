'use strict';
// Only what the user typed counts as a correction of theirs: not the text of a schedule, the Hub or another chat,
// also when that message waited in line before it went in.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
process.env.CLAUDEHUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-typed-')); process.env.CLAUDEHUB_NO_WISP = '1';
const an = require('../src/engine/autonote'), manager = require('../src/engine/manager');
const text = 'Continue the open job if it is not already running: the motion still looks wrong, fix it.';
assert.ok(manager.COMPLAINT.test(text));
assert.deepStrictEqual(an.eventOf({ prompt: text, opts: { auto: true, by: 'Schedule' } }), { k: 'user', by: 'Schedule' }, 'a schedule keeps its name after waiting');
assert.deepStrictEqual(an.eventOf({ prompt: text, opts: {} }), { k: 'user' });
assert.deepStrictEqual(an.eventOf({ prompt: text, opts: { by: 'you (Resume in the Unreal pane)' } }), { k: 'user' });
assert.deepStrictEqual(an.eventOf({ prompt: text, from: 'Manager', opts: { from: 'Manager' } }), { k: 'auto', by: 'Manager' });
const none = new Set(), sched = new Set([text]);
assert.strictEqual(manager.typed({ k: 'user', text }, none), true, 'typed by the user');
assert.strictEqual(manager.typed({ k: 'user', text, by: 'Schedule' }, none), false);
assert.strictEqual(manager.typed({ k: 'user', text, mid: true }, sched), false, 'recorded without a name earlier: known by the text of the schedule');
assert.strictEqual(manager.typed({ k: 'auto', by: 'Manager', text }, none), false);
assert.strictEqual(manager.typed({ k: 'user', text: 'Message from another chat, “A” (id 1, no section). ' + text }, none), false);
assert.strictEqual(manager.typed({ k: 'user', text: 'Claude Hub morning resume: ' + text }, none), false);
console.log('TYPED OK'); process.exit(0);
