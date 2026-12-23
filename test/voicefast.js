'use strict';
// Dictation with Parakeet: one worker does it all, live text covers the last words so stopping waits for nothing, a pause to
// think does not cut a sentence, and when it fails Whisper reads what was waiting. The worker process is played here.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-voice-')); process.env.CLAUDEHUB_DATA = D;
const v = require('../src/engine/voice'), wait = (ms) => new Promise((r) => setTimeout(r, ms));
const jobs = []; let ms = 20;
v.useFast('model'); v.quick.start = function () { if (!this.p) { this.p = { stdin: { write: (l) => { const j = JSON.parse(l), kind = this.busy.kind, secs = this.busy.secs; jobs.push({ kind, secs, fast: !!this.fast }); setTimeout(() => { const job = this.busy; this.busy = null; this.lastDone = Date.now(); this.emit('result', job, { id: j.id, text: 'words' + jobs.length }); this.flush(); }, ms); }, end() {} }, kill() {} }; this.ready = true; } };
v.careful.start = function () { this.started = !this.dead; };
const tone = Buffer.alloc(6400), quiet = Buffer.alloc(6400); for (let i = 0; i < 3200; i++) tone.writeInt16LE(Math.round(8000 * Math.sin(i / 5)), i * 2); // 0.2 s
const say = async (b, n) => { for (let i = 0; i < n; i++) { v.push(b); v.tick(); await wait(25); } };
(async () => {
  let fin = null; v.on('final', (t) => { fin = t; }); v.on('error', (e) => { throw new Error(e); });
  v.start(); assert.ok(v.careful.dead && !v.careful.started, 'the graphics card is not used');
  await say(tone, 10); await say(quiet, 5); await say(tone, 5); await wait(40);
  assert.ok(jobs.length > 5 && jobs.every((j) => j.kind !== 'seg'), 'a pause of a second does not cut the sentence');
  await say(tone, 1); await wait(60); const t = Date.now(); v.stop(); if (fin == null) await wait(80); assert.ok(fin && Date.now() - t < 200, 'final at once'); assert.strictEqual(v.parts.length, 1);
  fin = null; v.start(); await say(tone, 45); await say(quiet, 6); await say(tone, 5); v.stop(); await wait(300); assert.strictEqual(v.parts.length, 2, 'a long phrase ends at a pause'); assert.ok(fin);
  // it dies in the middle: what waits is read by Whisper, nothing is lost
  fin = null; ms = 1e6; v.start(); await say(tone, 5); v.stop(); const q = v.quick; if (q.busy) { q.queue.unshift(q.busy); q.busy = null; } q.p = null; q.ready = false; q.dead = true; ms = 10; q.emit('fatal', 'x'); q.flush();
  assert.ok(!v.fast && !v.careful.dead && v.careful.started); await wait(2500); assert.ok(fin, 'finished with Whisper'); assert.strictEqual(jobs[jobs.length - 1].fast, false);
  v.cancel(); console.log('VOICEFAST OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
