'use strict';
// A message that waited and was then read shows once. The window gets the message and the list of waiting ones separately, and
// the list can come later: the message says which waiting one it was (qid), and that one is no longer drawn.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert'), vm = require('vm');
process.env.CLAUDEHUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-once-')); process.env.CLAUDEHUB_NO_WISP = '1';
const store = require('../src/engine/store'), runner = require('../src/engine/runner');
const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8'), at = src.indexOf('function stillWaiting('), box = {};
vm.runInNewContext(src.slice(at, src.indexOf('\n}', at) + 2) + '; out.f = stillWaiting;', { out: box, Set }); const left = (q, e) => [...box.f(q, e)].map((x) => x.id);
const s = { id: 'aaaaaaaa-1', title: 'One', kind: 'chat', status: 'running', queue: [] }; store.state.sessions.push(s);
const evs = []; runner.on('ev', (sid, e) => evs.push(e));
const old = () => JSON.parse(JSON.stringify(s.queue)); // the list as the window still has it
// read while it works
let told = 0; runner.on('state', () => { told++; });
const a = runner.enqueue(s, 'Make it blue', {}), b = runner.enqueue(s, 'Make it blue', {}); let q = old();
assert.deepStrictEqual(left(q, evs), [a.id, b.id]); told = 0; runner.delivered(s, a.id, true); assert.ok(told, 'the list is sent at once'); assert.strictEqual(s.openAsks.length, 1);
assert.strictEqual(evs[evs.length - 1].text, 'Make it blue'); assert.deepStrictEqual(left(q, evs), [b.id], 'the same words sent twice on purpose: the other one still waits');
// goes in with a new turn, or is the next turn itself
q = old(); runner.takeWaiting(s, 'go on'); assert.deepStrictEqual(left(q, evs), []);
const c = runner.enqueue(s, 'And then green', {}); let n = runner.takeNext(s); assert.strictEqual(n.opts.qid, c.id);
// automatic ones that go in together
runner.enqueue(s, 'The slot is yours', { auto: true, from: 'Manager' }); runner.enqueue(s, 'A task has ended', { auto: true, from: 'Hub' }); q = old(); n = runner.takeNext(s);
assert.deepStrictEqual(left(q, [{ k: 'auto', qid: n.opts.qid }]), []); assert.deepStrictEqual(left(q, undefined), q.map((x) => x.id)); assert.ok(!runner.enqueue(s, 'x', n.opts).opts.qid, 'not carried over');
console.log('ONCETOLD OK'); process.exit(0);
