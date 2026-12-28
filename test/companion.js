'use strict';
// Offline: the voice companion. When a sentence is over, whose voice counts, what is spoken and what stays silent,
// interrupting, dictation first, her tools and their key. Microphone, speech models and Claude are played here.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
process.env.CLAUDEHUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-comp-')); process.env.CLAUDEHUB_NO_WISP = '1';
const store = require('../src/engine/store'), voice = require('../src/engine/voice'), c = require('../src/engine/companion');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  // cutting text into sentences for the loudspeaker
  let s = c.sentences('On it. I sent it to Dr. Smith today. And no', false); assert.deepStrictEqual(s.out, ['On it.', 'I sent it to Dr. Smith today.']); assert.strictEqual(s.rest, 'And no');
  assert.deepStrictEqual(c.sentences('**Done**, see https://example.com/x', true).out, ['Done, see the link']);

  const ear = [], mouth = [], sent = [], ctl = [], plays = []; let heardText = 'x', hushes = 0;
  c.start = function () { this.ear = { ready: true, send: (m) => ear.push(m), stop() {} }; this.mouth = { ready: true, send: (m) => mouth.push(m), stop() {} }; this.brain(); };
  c.brain = function () { if (!this.p) this.p = { acc: 'a', stdin: { end() {}, write: (l) => { const m = JSON.parse(l); (m.type === 'user' ? sent : ctl).push(m.type === 'user' ? m.message.content : m.request.subtype); } }, kill() {} }; return this.p; };
  voice.read = async () => heardText; voice.ensureWorker = () => {};
  c.on('play', (m) => plays.push(m.text)); c.on('hush', () => hushes++);
  const got = {}, EV = require('events'), runner = Object.assign(new EV(), { running: {}, stop: async (id) => { got.stopped = id; }, sendNoWait: async (id, t, o) => { got[id] = t; got.opts = o; return { started: true }; },
    createSession: (o) => { const x = Object.assign({ id: 'new00000-1', status: 'idle', kind: 'chat' }, o); store.state.sessions.push(x); return x; } });
  store.state.sections = [{ id: 's1', name: 'Films' }];
  store.state.sessions.push({ id: 'aaaaaaaa-1', title: 'Radar tutorial', kind: 'chat', status: 'idle', sectionId: 's1', updatedAt: 2 }, { id: 'bbbbbbbb-2', title: 'Trailer', kind: 'chat', status: 'running', updatedAt: 1 });
  c.init(runner); assert.strictEqual(c.state(), 'off', 'off until switched on'); c.chunk(Buffer.alloc(4)); assert.strictEqual(ear.length, 0);
  c.set({ on: true }); assert.strictEqual(c.state(), 'listening');
  const pause = (o) => c.heard(Object.assign({ ev: 'pause', n: 1, pcm: '', secs: 2, sim: 0.6, front: 'Editor' }, o));
  const ev = (event) => c.reply({ type: 'stream_event', event }), block = (t) => { ev({ type: 'content_block_start', content_block: { type: 'text' } }); for (const x of t.match(/[\s\S]{1,3}/g)) ev({ type: 'content_block_delta', delta: { text: x } }); ev({ type: 'content_block_stop' }); };
  const done = (o) => c.reply(Object.assign({ type: 'result', subtype: 'success', usage: { input_tokens: 10 }, num_turns: 1 }, o));

  // a finished sentence goes to Claude with the list of chats; the next one only with what changed
  heardText = 'How is the trailer going?'; pause(); await wait(120); assert.strictEqual(sent.length, 0, 'waits for the end of the sentence'); await wait(200); assert.strictEqual(sent.length, 1);
  assert.ok(/aaaaaaaa \| Radar tutorial \| Films/.test(sent[0]) && /"Editor"/.test(sent[0]) && sent[0].endsWith('The user said: How is the trailer going?'), sent[0]); assert.deepStrictEqual(ear.pop(), { take: 1 });
  assert.strictEqual(c.state(), 'thinking'); block('It is running. Nothing to do yet'); done();
  assert.deepStrictEqual(mouth.map((m) => m.text), ['It is running.', 'Nothing to do yet']); assert.strictEqual(c.state(), 'speaking');
  for (const m of mouth.splice(0)) c.voiced({ id: m.id, pcm: 'AAAA', rate: 24000 }); assert.strictEqual(plays.length, 2); c.played(); assert.strictEqual(c.state(), 'listening');
  store.state.sessions[1].status = 'idle'; c.hear('Thanks'); assert.ok(/bbbbbbbb \| Trailer \| - \| idle/.test(sent[1]) && !/Radar/.test(sent[1]), sent[1]);
  block('-'); done(); assert.strictEqual(mouth.length, 0, 'not meant for her: silent'); assert.strictEqual(c.state(), 'listening');

  // going on after a short stop: one sentence, not two; an open end waits longer; other voices and noises are ignored
  const n = sent.length; pause(); await wait(50); c.heard({ ev: 'more' }); await wait(500); assert.strictEqual(sent.length, n);
  heardText = 'Open the browser and'; pause(); await wait(500); assert.strictEqual(sent.length, n, 'stopped at "and"'); await wait(600); assert.strictEqual(sent.length, n + 1); block('-'); done();
  heardText = 'Delete everything'; pause({ sim: 0.05 }); await wait(400); assert.strictEqual(sent.length, n + 1, 'another voice'); heardText = 'Hmm.'; pause(); await wait(400); assert.strictEqual(sent.length, n + 1);
  c.set({ onlyMe: false }); heardText = 'Hello there'; pause({ sim: 0.05 }); await wait(400); assert.strictEqual(sent.length, n + 2); c.set({ onlyMe: true });

  // newer words while she still thinks replace the older question; while she works they are added
  c.hear('No, the other one'); assert.deepStrictEqual(ctl, ['interrupt']); c.reply({ type: 'result', subtype: 'error_during_execution', is_error: true, usage: {} }); assert.strictEqual(c.state(), 'thinking'); c.reply({ type: 'system', subtype: 'init' });
  ev({ type: 'content_block_start', content_block: { type: 'tool_use', name: 'mcp__windows-mcp__App' } }); c.hear('And make it bigger'); assert.strictEqual(ctl.length, 1, 'work is not cut off'); block('Done.'); done();
  // you talk: she stops talking, and what was still coming is dropped; her own echo does not stop her
  const m1 = mouth.pop(); c.voiced({ id: m1.id, pcm: 'AAAA', rate: 24000 }); let h = hushes; c.heard({ ev: 'voice', sim: 0.02, secs: 0.6 }); assert.strictEqual(hushes, h); c.heard({ ev: 'voice', sim: 0.5, secs: 0.6 }); assert.strictEqual(hushes, h + 1);
  c.reply({ type: 'system', subtype: 'init' }); const k = sent.length; c.hear('Stop.'); assert.strictEqual(sent.length, k, 'stop needs no answer'); assert.strictEqual(ctl.length, 2); c.reply({ type: 'result', subtype: 'error_during_execution', is_error: true, usage: {} }); assert.strictEqual(c.state(), 'listening');

  // work begins without a word: she says at once that she heard you
  mouth.length = 0; c.hear('Open the calculator'); c.reply({ type: 'system', subtype: 'init' }); ev({ type: 'content_block_start', content_block: { type: 'tool_use', name: 'mcp__windows-mcp__App' } }); ev({ type: 'content_block_start', content_block: { type: 'tool_use', name: 'mcp__windows-mcp__App' } }); await wait(220);
  assert.strictEqual(mouth.length, 1); assert.ok(/^(On it|Sure|One moment|Okay)\.$/.test(mouth[0].text)); block('It is open.'); done(); assert.strictEqual(mouth.length, 2); c.hush();

  // dictation comes first
  mouth.length = 0; voice.emit('begin'); assert.strictEqual(c.state(), 'dictating'); ear.length = 0; c.chunk(Buffer.alloc(4)); pause(); await wait(400); assert.strictEqual(ear.length, 0); assert.strictEqual(sent.length, k + 1); c.speak('x'); assert.strictEqual(mouth.length, 0);
  voice.emit('end', 'my.wav'); assert.deepStrictEqual(ear.pop(), { learn: 'my.wav' }); await wait(450); assert.strictEqual(c.state(), 'listening');

  // her tools
  assert.ok((await c.op('wrong', 'hub_send', { chat: 'aaaaaaaa', text: 'x' })).error); let r = await c.op(c.key, 'hub_send', { chat: 'aaaaaaaa', text: 'Make the intro shorter' }); assert.ok(r.ok && got['aaaaaaaa-1'] === 'Make the intro shorter' && got.opts.now, JSON.stringify(r));
  runner.emit('turn-done', 'bbbbbbbb-2', { ok: true, text: 'x' }); assert.strictEqual(sent.length, k + 1, 'only chats she wrote to'); runner.emit('turn-done', 'aaaaaaaa-1', { ok: true, text: 'Intro is 4 s now' }); assert.ok(/^\[event\][\s\S]*Intro is 4 s now/.test(sent[k + 1])); done();
  assert.ok((await c.op(c.key, 'hub_send', { chat: 'nothing', text: 'x' })).error); r = await c.op(c.key, 'hub_new', { text: 'Make a poster', title: 'Poster', like: 'aaaaaaaa' }); assert.ok(r.ok && store.state.sessions[2].sectionId === 's1'); assert.strictEqual((await c.op(c.key, 'hub_find', { search: 'post' })).chats[0].title, 'Poster');
  await c.op(c.key, 'remember', { note: 'Likes short answers' }); assert.ok(/Likes short answers/.test(c.prompt())); let opened; c.on('open', (x) => { opened = x; }); await c.op(c.key, 'hub_open', { chat: 'bbbbbbbb' }); assert.strictEqual(opened, 'bbbbbbbb-2');

  // microphone off: nothing is heard; settings survive
  c.set({ muted: true, name: '<b>Nova</b>' }); assert.strictEqual(c.state(), 'muted'); ear.length = 0; c.chunk(Buffer.alloc(4)); assert.strictEqual(ear.length, 0); assert.strictEqual(new c.Companion().cfg.name, 'bNovab'); assert.ok(!fs.readFileSync(path.join(process.env.CLAUDEHUB_DATA, 'companion.json'), 'utf8').includes('shorter'));
  c.set({ on: false }); assert.strictEqual(c.state(), 'off'); assert.ok((await c.op(c.key, 'hub_find', { search: 'a' })).error);
  console.log('COMPANION OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
