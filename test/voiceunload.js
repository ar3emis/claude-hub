'use strict';
// Speech models give their memory back when it is short, also one stuck on a job, and nothing is done twice.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
process.env.CLAUDEHUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-vu-'));
const voice = require('../src/engine/voice');
const fake = () => ({ killed: 0, ended: 0, stdin: { end() {} }, kill() { this.killed++; } });
const old = Date.now() - 20 * 60e3, q = voice.quick, c = voice.careful;
q.p = fake(); q.ready = true; q.readyAt = old; c.dead = false; c.p = fake(); c.ready = true; c.readyAt = old; c.busy = { t1: old, kind: 'seg' };
voice.spare(12); assert.ok(!q.unloading && !c.unloading, 'enough memory: they stay');
voice.spare(5); assert.ok(q.unloading && c.unloading, 'short of memory: both go, the stuck one too'); assert.strictEqual(c.busy, null);
const log = () => fs.readFileSync(path.join(process.env.CLAUDEHUB_DATA, 'voice.log'), 'utf8').split('\n').filter((l) => /unloaded/.test(l));
assert.strictEqual(log().length, 1); assert.match(log()[0], /unloaded quick and careful: only 5\.0 GB/);
voice.spare(5); voice.spare(5); assert.strictEqual(log().length, 1, 'said once, not every minute');
q.unloading = false; q.busy = { t1: Date.now(), kind: 'seg' }; voice.spare(5); assert.ok(!q.unloading, 'a job that is being read is left alone');
console.log('VOICEUNLOAD OK'); process.exit(0);
