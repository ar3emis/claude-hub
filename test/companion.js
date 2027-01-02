'use strict';
// Offline: the voice companion. Whose words count, what is spoken and what stays silent, interrupting, dictation first,
// parts that hang, her tools and their key. Microphone, speech models and Claude are played here.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
process.env.CLAUDEHUB_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-comp-')); process.env.CLAUDEHUB_NO_WISP = '1';
const store = require('../src/engine/store'), voice = require('../src/engine/voice'), c = require('../src/engine/companion'), H = require('../src/engine/companion-host');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  // cutting text into pieces for the loudspeaker
  let s = H.sentences('On it. I sent it to Dr. Smith today. And no', false); assert.deepStrictEqual(s.out, ['On it.', 'I sent it to Dr. Smith today.']); assert.strictEqual(s.rest, 'And no');
  assert.deepStrictEqual(H.sentences('**Done**, see https://example.com/x', true).out, ['Done, see the link']);
  assert.deepStrictEqual(H.firstPiece('The render you started this morning is still running, about'), { out: ['The render you started this morning is still running,'], rest: 'about' }); assert.strictEqual(H.firstPiece('It is still running, about'), null, 'a short sentence is spoken in one go');

  // ---- her process, with played parts
  const ear = [], mouth = [], sent = [], ctl = [], plays = [], up = [], win = []; let hushes = 0, brains = 0, killed = 0;
  const e = new H.Engine({ hub: (m) => up.push(m), window: (m) => { win.push(m); if (m.k === 'play') plays.push(m.text); if (m.k === 'hush') hushes++; } }, { dir: process.env.CLAUDEHUB_DATA });
  const part = (l) => ({ ready: true, send: (m) => l.push(m), stop() {}, check() {} });
  e.start = function () { this.ear = part(ear); this.mouth = part(mouth); this.brain(true); this.last = Date.now(); };
  e.brain = function () { if (!this.p) { brains++; this.p = { acc: 'a' + brains, born: 0, stdin: { end() {}, write: (l) => { const m = JSON.parse(l); (m.type === 'user' ? sent : ctl).push(m.type === 'user' ? m.message.content : m.request.subtype); } }, kill() { killed++; } }; } return this.p; };
  const cfg = (o) => e.hub({ t: 'cfg', cfg: Object.assign({ on: true, muted: false, name: 'Iris', voice: 'delia', speed: 1, model: 'sonnet', onlyMe: true }, o) });
  const rows = (x) => e.hub({ t: 'chats', rows: [['a', 'aaaaaaaa | Radar tutorial | Films | idle'], ['b', 'bbbbbbbb | Trailer | - | ' + x]], place: '"Trailer" (bbbbbbbb)' });
  const said = (text, o) => e.heard(Object.assign({ ev: 'said', text, secs: 2, sim: 0.6, front: 'Editor', ms: 60 }, o));
  const ev = (event) => e.reply({ type: 'stream_event', event }), block = (t) => { ev({ type: 'content_block_start', content_block: { type: 'text' } }); for (const x of t.match(/[\s\S]{1,3}/g)) ev({ type: 'content_block_delta', delta: { text: x } }); ev({ type: 'content_block_stop' }); };
  const tool = (name) => ev({ type: 'content_block_start', content_block: { type: 'tool_use', name } }), init = () => e.reply({ type: 'system', subtype: 'init' });
  const done = (o) => e.reply(Object.assign({ type: 'result', subtype: 'success', usage: { input_tokens: 10 }, num_turns: 1 }, o)), cut = () => done({ subtype: 'error_during_execution', is_error: true, usage: {} });
  const texts = () => mouth.splice(0).filter((m) => m.text).map((m) => m.text);

  e.chunk(Buffer.alloc(4)); assert.strictEqual(ear.length, 0, 'off until switched on'); rows('working'); cfg(); mouth.length = 0; assert.strictEqual(e.state(), 'listening');
  e.chunk(new Uint8Array([1, 2, 3, 4])); assert.deepStrictEqual(ear.pop(), { pcm: 'AQIDBA==' });

  // a sentence goes to Claude at once with the list of chats; the next one only with what changed
  said('How is the trailer going?'); assert.strictEqual(sent.length, 1); assert.ok(/aaaaaaaa \| Radar tutorial \| Films/.test(sent[0]) && /"Editor"/.test(sent[0]) && /open in the Hub: "Trailer"/.test(sent[0]) && sent[0].endsWith('The user said: How is the trailer going?'), sent[0]);
  assert.strictEqual(e.state(), 'thinking'); init(); block('It is still running, nothing to do yet. Fine'); done();
  const q = mouth.splice(0); assert.deepStrictEqual(q.map((m) => m.text), ['It is still running, nothing to do yet.', 'Fine']); assert.strictEqual(e.state(), 'speaking');
  assert.strictEqual(q[0].voice, 'delia'); for (const m of q) { e.voiced({ id: m.id, pcm: 'AAAA', rate: 24000 }); e.voiced({ id: m.id, pcm: 'AAAA', rate: 24000 }); assert.strictEqual(e.state(), 'speaking'); e.voiced({ id: m.id, end: 1 }); }
  assert.strictEqual(plays.length, 5, 'four pieces and the end'); assert.strictEqual(win.filter((m) => m.her).length, 2, 'the text shows once per sentence'); e.played(); assert.strictEqual(e.state(), 'listening');
  rows('idle'); e.spokeAt = e.playedAt = 0; said('Thanks, Iris'); assert.ok(/bbbbbbbb \| Trailer \| - \| idle/.test(sent[1]) && !/Radar/.test(sent[1]), sent[1]); init();
  block('-'); done(); assert.strictEqual(texts().length, 0, 'not meant for her: silent'); assert.strictEqual(e.state(), 'listening'); assert.ok(up.some((m) => m.t === 'log' && /not meant for her/.test(m.line)) && win.some((m) => m.k === 'skip'));
  let n = sent.length; said('Hmm.'); said(''); e.heard({ ev: 'other', secs: 3, sim: 0.1 }); assert.strictEqual(sent.length, n);

  // newer words while she still thinks replace the older question; while she works they are added
  said('Open the trailer, Iris'); init(); said('No, the other one'); assert.deepStrictEqual(ctl, ['interrupt']); assert.ok(/Open the trailer, Iris[\s\S]*No, the other one/.test(e.pending)); cut(); assert.strictEqual(e.state(), 'thinking'); init();
  tool('mcp__windows-mcp__App'); said('And make it bigger please'); assert.strictEqual(ctl.length, 1, 'work is not cut off'); block('Opened.'); done(); init(); block('Bigger.'); done(); assert.deepStrictEqual(texts().slice(-2), ['Opened.', 'Bigger.']);
  // while you talk, what she understood so far shows; her laugh is heard and not written; she makes a sound while thinking only when you two are talking
  e.hearing = true; win.length = 0; e.heard({ ev: 'words', text: 'Open the' }); assert.ok(win[0].live && win[0].you === 'Open the'); e.hearing = false; e.speak('[laugh] That was fun!'); e.voiced({ id: mouth.pop().id, pcm: 'AAAA', rate: 24000 }); assert.strictEqual(win.pop().her, 'That was fun!'); e.hush(); mouth.length = 0;
  said('Do you like it?'); await wait(520); assert.strictEqual(texts().length, 0, 'no filler sounds'); assert.ok(e.t0); init(); block('I do.'); done(); assert.ok(ear.some((m) => m.adapt), 'learns your voice from an order'); texts(); e.hush(); mouth.length = 0; e.hushed = 0;

  // ---- whose turn it is: a sentence that sounds finished is prepared, and heard only when you have really stopped
  const hears = (x, text) => e.heard({ ev: x, text, secs: 2, sim: 0.6, front: 'Editor', ms: 60 }); let k = sent.length, i0 = ctl.length;
  hears('me'); hears('draft', 'What time is it?'); assert.strictEqual(sent.length, k + 1); init(); block('Half past two.'); done(); assert.strictEqual(texts().length, 0, 'silent while you may go on');
  hears('said', 'What time is it?'); assert.strictEqual(sent.length, k + 1, 'asked once'); assert.deepStrictEqual(texts(), ['Half past two.']); e.queue = [];
  // you go on: that answer is never heard, and Claude gets the whole of it, told that it is one
  hears('me'); hears('draft', 'I finished it, Iris.'); init(); block('Oh nice!'); hears('on'); assert.strictEqual(ctl.length, i0 + 1); cut(); assert.strictEqual(texts().length, 0);
  hears('draft', 'I finished it, Iris. Now open the next one.'); assert.ok(/had not finished[\s\S]*The user said: I finished it, Iris\. Now open the next one\.$/.test(sent[sent.length - 1])); assert.ok(!/I finished it, Iris\.\n/.test(e.pending), 'not twice');
  // an order: no tool runs before you have stopped, then it is done, with no filler
  init(); tool('mcp__windows-mcp__App'); assert.ok(!e.acted); assert.strictEqual(ctl.length, i0 + 2); cut(); k = sent.length; hears('said', 'I finished it, Iris. Now open the next one.'); assert.strictEqual(sent.length, k + 1); assert.strictEqual(texts().length, 0, 'no filler before the real answer'); init(); tool('mcp__windows-mcp__App'); assert.ok(e.acted); await wait(120); assert.strictEqual(texts().length, 0, 'only once');
  // you talk while she works: the outcome waits until you have finished
  e.queue = []; hears('me'); block('It is open.'); done(); assert.strictEqual(texts().length, 0); hears('other'); assert.deepStrictEqual(texts(), ['It is open.']); e.queue = [];
  // you go on while she still thinks about the first part: one answer to both. Only a noise: the question stands
  said('Where is the report'); init(); hears('me'); cut(); hears('said', 'the one from Monday'); assert.ok(/Where is the report[\s\S]*the one from Monday/.test(e.pending)); init(); hears('me'); cut(); k = sent.length; hears('said', 'Hmm.'); assert.strictEqual(sent.length, k + 1); assert.ok(/from Monday/.test(sent[k])); init(); block('On your desk.'); done(); assert.deepStrictEqual(texts(), ['On your desk.']); e.queue = [];
  // you talk on and on: nothing is sent before the end, then all of it
  k = sent.length; hears('me'); hears('part', 'First part.'); hears('part', 'Second part.'); assert.strictEqual(sent.length, k); hears('said', 'The end.'); assert.strictEqual(sent.length, k + 1); assert.ok(sent[k].endsWith('The user said: First part. Second part. The end.')); init(); block('Okay.'); done(); texts(); e.queue = [];
  // a long stop in the middle of a thought: nothing is said into it
  hears('me'); hears('pause'); assert.strictEqual(texts().length, 0); hears('other');
  // dictation or the switch in the middle of a sentence: nothing of it comes later
  hears('me'); hears('draft', 'Tell me a good joke.'); init(); block('Why not.'); e.hub({ t: 'hold', on: true }); e.hub({ t: 'hold', on: false }); done(); assert.ok(!e.hearing && e.draft == null && !e.later.length); assert.strictEqual(texts().length, 0); e.told = ''; e.hushed = 0; ctl.length = 1;
  // you talk: she stops talking, and what was still coming is dropped
  e.speak('Long story'); const m1 = mouth.filter((m) => m.text).pop(); e.voiced({ id: m1.id, pcm: 'AAAA', rate: 24000 }); let h = hushes; e.heard({ ev: 'me', sim: 0.5 }); assert.strictEqual(hushes, h + 1); assert.strictEqual(e.state(), 'hearing');
  said('Tell me more, Iris'); init(); n = sent.length; said('Stop.'); assert.strictEqual(sent.length, n, 'stop needs no answer'); assert.strictEqual(ctl.length, 2); cut(); assert.strictEqual(e.state(), 'listening');

  // work begins: no canned "on it", her first words are the real ones; when she forgets the outcome, it is said
  texts(); said('Open the calculator, Iris'); init(); tool('mcp__windows-mcp__App'); tool('mcp__windows-mcp__App'); await wait(120); let t = texts(); assert.strictEqual(t.length, 0); block('It is open.'); done(); assert.deepStrictEqual(texts(), ['It is open.']);
  said('Close it, Iris'); init(); tool('mcp__windows-mcp__App'); e.reply({ type: 'user', message: { content: [{ type: 'tool_result', content: 'no window', is_error: true }] } }); done(); assert.deepStrictEqual(texts().slice(-1), ["Hmm, sorry, that didn't work."]); assert.ok(up.some((m) => m.t === 'log' && /tool windows-mcp App: .*failed: no window/.test(m.line)));
  assert.ok(!up.some((m) => m.t === 'log' && /calculator|trailer/i.test(m.line)), 'what was said is never logged');

  // Claude hangs: another process gets the same words; twice in vain: she says so
  e.hush(); e.queue = []; let b = brains; n = sent.length; said('What time is it now, please'); e.checked = 0; e.check(Date.now()); assert.strictEqual(brains, b); e.checked = 0; e.check(Date.now() + 26e3); assert.strictEqual(brains, b + 1); assert.ok(sent.length === n + 2 && /What time is it/.test(sent[n + 1]));
  e.checked = 0; e.check(Date.now() + 26e3); assert.ok(brains >= b + 2); e.checked = 0; e.check(Date.now() + 26e3); assert.ok(texts().some((x) => /Say it again/.test(x)), 'says that it failed'); assert.strictEqual(e.pending, null);
  // the microphone sends nothing any more: opened again
  e.chunkAt = Date.now() - 12e3; e.micAt = 0; win.length = 0; e.checked = 0; e.check(); assert.ok(win.some((m) => m.k === 'mic')); e.chunkAt = Date.now();
  // out of quota: the next account hears the same words
  e.brains = [{}, {}]; said('Play some music, Iris'); init(); b = brains; n = sent.length; done({ is_error: true, result: 'limit' }); assert.strictEqual(brains, b + 1); assert.ok(/Play some music/.test(sent[n])); init(); block('Sure thing.'); done(); texts();

  // news from a chat: progress never talks over anybody, an outcome waits until you have finished
  n = sent.length; e.played(); e.queue = []; e.hearing = true; e.hub({ t: 'event', soft: true, text: '[event] half' }); e.hub({ t: 'event', text: '[event] all done' }); assert.strictEqual(sent.length, n); e.hearing = false; e.checked = 0; e.check(); assert.strictEqual(sent.length, n + 1); assert.ok(/all done/.test(sent[n])); init(); block('It is done.'); done(); assert.deepStrictEqual(texts(), ['It is done.']); e.queue = [];
  // dictation comes first; microphone off
  e.hub({ t: 'hold', on: true }); assert.strictEqual(e.state(), 'dictating'); ear.length = 0; n = sent.length; e.chunk(Buffer.alloc(4)); said('x y'); assert.strictEqual(ear.length, 0); assert.strictEqual(sent.length, n); e.speak('x'); assert.strictEqual(texts().length, 0);
  e.hub({ t: 'hold', on: false, learn: 'my.wav' }); assert.deepStrictEqual(ear.pop(), { learn: 'my.wav' }); assert.deepStrictEqual(texts(), ['x'], 'told afterwards'); e.queue = []; assert.strictEqual(e.state(), 'listening');
  // another program has the microphone: what you say to it is not hers, also when it began in the middle of a sentence
  e.heard({ ev: 'me', sim: 0.6 }); e.heard({ ev: 'draft', text: 'What is the plan?', secs: 2, sim: 0.6 }); init(); block('Lunch.'); e.heard({ ev: 'mic', who: ['ChatGPT'] }); done(); assert.strictEqual(e.state(), 'waiting'); assert.strictEqual(win.filter((m) => m.k === 'ui').pop().who, 'ChatGPT');
  ear.length = 0; n = sent.length; e.chunk(Buffer.alloc(4)); said('Write me a poem'); e.heard({ ev: 'pause' }); assert.ok(!ear.length && sent.length === n && !texts().length); e.hub({ t: 'hold', on: true }); e.hub({ t: 'hold', on: false }); assert.strictEqual(e.state(), 'waiting', 'dictation in between changes nothing');
  e.heard({ ev: 'mic', who: [] }); e.heard({ ev: 'mic', who: ['ChatGPT'] }); await wait(900); assert.strictEqual(e.state(), 'waiting', 'opened again at once'); e.heard({ ev: 'mic', who: [] }); await wait(900); assert.strictEqual(e.state(), 'listening'); assert.strictEqual(texts().length, 0);
  cfg({ yields: false }); e.heard({ ev: 'mic', who: ['OBS'] }); assert.strictEqual(e.state(), 'listening'); cfg({ yields: true }); assert.strictEqual(e.state(), 'waiting'); e.others([]); await wait(900);
  cfg({ muted: true }); assert.strictEqual(e.state(), 'muted'); ear.length = 0; e.chunk(Buffer.alloc(4)); assert.strictEqual(ear.length, 0); cfg({ on: false }); assert.strictEqual(e.state(), 'off');

  // typed in her window: it reaches Claude also with the microphone off, and is answered in writing only
  e.cfg = { on: true, muted: true, name: 'Iris', voice: 'delia', speed: 1 }; e.ear = part(ear); e.mouth = part(mouth); e.pending = null; e.turn = false; n = sent.length; mouth.length = 0; up.length = 0; e.hub({ t: 'typed', text: 'List my chats' });
  assert.ok(sent.length === n + 1 && /typed in your chat window[^\n]*: List my chats$/.test(sent[n])); init(); block('Here they are.'); done(); assert.strictEqual(texts().length, 0); assert.ok(up.some((m) => m.t === 'note' && m.row.text === 'Here they are.'));
  assert.ok(/mcp__hub__show/.test(e.prompt()) && /Never open Notepad/.test(e.prompt()));

  // ---- meant for her or not: her name, misheard too, but not a word that only looks like it
  for (const x of ['Iris, stop', 'Hey Iris yes please', 'Aris, what time is it?', 'A wrist, what time is it?', 'A rith what time is it', 'Thanks, Eris.', 'Yes, Iris', "Is that Iris's chat window"]) assert.ok(H.named(x, 'Iris'), x);
  for (const x of ['Hello', 'Yes', 'I was in Paris last year with friends', 'The virus is gone now', 'I hurt my left wrist playing tennis', 'He is an Irish man', 'Always', 'Arrange it']) assert.ok(!H.named(x, 'Iris'), x);
  for (const x of ['Adish, what is the status of the graphics card I ordered?', 'Hey Adish, open my mail please', 'What is the status of my order, Alish?', 'Anis. Can you check my mail?']) assert.ok(H.nearName(x, 'Iris'), x);
  for (const x of ['Iris, stop', 'Always, I think', 'Yes, this is fine', 'English is hard to learn', 'Rahul, what is the status of the order?', 'I like the Irish man', 'Unless you mean it, no', 'Actually, open it']) assert.ok(!H.nearName(x, 'Iris'), x);
  assert.ok(!H.nearName('Adish, open it', 'Nova'));
  assert.ok(H.named('Hey nova, open it', 'Nova') && !H.named('No way', 'Nova') && H.short('Yes.') && H.short('Send it now') && H.short('Hello, how are you doing today?') && H.short("Yeah, that's fine, thank you, bye") && !H.short('Can you open the browser for me'));
  { cfg({ on: false }); e.reset(); Object.assign(e, { queue: [], playing: false, hearing: false, more: null, spokeAt: 0, playedAt: 0, told: '', question: false, talked: 0, asides: [], voices: [], p: null }); cfg(); e.pending = null; e.turn = false; texts(); up.length = 0; win.length = 0; ctl.length = 0;
    const quiet = (x, o) => { const k0 = sent.length; hears('me'); e.heard(Object.assign({ ev: 'draft', text: x, secs: 1, sim: 0.6 }, o)); said(x, o); assert.strictEqual(sent.length, k0, 'left alone: ' + x); assert.strictEqual(e.state(), 'listening'); assert.strictEqual(texts().length, 0); };
    for (const x of ['Hello', 'Yes', 'Yes, please.', 'Okay, thank you.', 'Hello, how are you?', 'Send it']) quiet(x);
    assert.ok(up.some((m) => m.t === 'log' && /without her name/.test(m.line)) && !up.some((m) => m.t === 'note'), 'nothing of it is kept');
    let k0 = sent.length; said('Yes, Iris'); assert.strictEqual(sent.length, k0 + 1); assert.ok(/\[Signs: they said your name; you two were not talking; 6 things they said in the last two minutes were not for you\]/.test(sent[k0]), sent[k0]);
    init(); block('Should I send it?'); done(); texts(); e.queue = []; e.played(); win.length = 0; k0 = sent.length; said('Yes'); assert.strictEqual(sent.length, k0 + 1, 'an answer to her question needs no name'); assert.ok(/short and came right after you spoke/.test(sent[k0])); init(); block('-'); done(); assert.strictEqual(sent.length, k0 + 2, 'silent on a follow-up: asked again'); init(); block('Done.'); done(); texts(); e.queue = []; win.length = 0; e.question = true; e.talked = Date.now(); e.spokeAt = e.playedAt = Date.now() - 120e3; quiet('Yes'); assert.ok(win.some((m) => /Say “Iris, …”/.test(m.her || '')), 'shows how to answer her');
    // longer speech reaches Claude with what else is known; what the PC plays is told
    k0 = sent.length; said('Can you check why the render from last night has stopped', { pc: 'in this video I will show you' }); assert.ok(/your name was not said; you two last exchanged words \d+ s ago, your last words were a question; .*the PC is playing sound that says: "in this video/.test(sent[k0]), sent[k0]); assert.strictEqual(e.sure, false, 'her idea of your voice is not changed while the PC talks');
    init(); block('-'); done(); assert.ok(!e.recent.some((r) => /render from last night/.test(r.text)), 'what was not for her is forgotten');
    // the PC's own sound: never sent, and an answer in preparation is thrown away
    k0 = sent.length; hears('me'); e.heard({ ev: 'echo', share: 0.9, loud: 0.9, secs: 6 }); assert.strictEqual(sent.length, k0); assert.strictEqual(e.state(), 'listening'); assert.ok(up.some((m) => m.t === 'log' && /PC's own sound/.test(m.line)));
    // "stop" needs no name while she talks or works
    said('Tell me about the project from last week'); init(); tool('mcp__hub__hub_read'); ctl.length = 0; said('Stop.'); assert.deepStrictEqual(ctl, ['interrupt']); cut(); texts(); }

  // ---- a request went to a chat: she asks nothing more about it, only a yes she really needs
  { const pass = (text, res, ask, later) => { if (!later) e.toldAt = 0; e.pending = null; e.turn = false; e.queue = []; e.playing = false; e.t0 = 0; said('Tell the trailer chat to draft a reply and just tell him that the ice can get in'); init(); ev({ type: 'content_block_start', content_block: { type: 'tool_use', name: 'mcp__hub__' + text, id: 't1' } }); clearTimeout(e.acking); e.acking = null; e.reply({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: res }] } }); block(ask); done(); return texts(); };
    const OK = '{"ok":true,"chat":"Trailer"}';
    assert.deepStrictEqual(pass('hub_send', OK, 'Okay, the trailer chat has it. What did you mean with the ice? I missed that.'), ['Okay, the trailer chat has it.']); assert.ok(!/ice/.test(e.recent[e.recent.length - 1].text) && !e.question);
    assert.deepStrictEqual(pass('hub_send', OK, 'What was that last bit?'), ['Okay.']);
    assert.strictEqual(pass('hub_send', OK, "It has it. Should I delete the folder too? Say 'Iris, yes'.").length, 3, 'a yes she needs is asked');
    assert.strictEqual(pass('hub_send', '{"error":"no single chat matches that"}', 'Which chat do you mean?').length, 1); assert.strictEqual(pass('hub_read', OK, 'Which one do you mean?').length, 1);
    assert.ok(/NEVER ask about it/.test(e.prompt()));
    // more feedback for a chat she has just confirmed: sent, not talked about again; a failure is still said
    pass('hub_send', OK, 'The trailer chat has it.'); assert.deepStrictEqual(pass('hub_send', OK, 'Sent that too.', true), []); assert.deepStrictEqual(pass('hub_send', OK, 'Okay.', true), []);
    assert.strictEqual(pass('hub_send', '{"error":"no single chat matches that"}', 'That did not go through.', true).length, 1); }

  // a follow-up of one or two words is never lost: it reaches her, and if she stays quiet she is asked again
  { Object.assign(e, { spokeAt: Date.now(), question: false, queue: [], playing: false, turn: false, pending: null, t0: 0, draft: null, hearing: false, more: null, again: null });
    assert.ok(e.mayBe('show me', {}) && e.mayBe('Okay.', {}) && e.mayBe('show me', { pc: 'some music' }) && !e.mayBe('show me', { pc: 'now show me the menu' }));
    const k0 = sent.length; said('show me'); assert.strictEqual(sent.length, k0 + 1); init(); block('-'); done(); assert.strictEqual(sent.length, k0 + 2); assert.ok(/follow-up to you/.test(JSON.stringify(sent[sent.length - 1])));
    init(); block('Here it is.'); done(); texts(); e.queue = []; e.spokeAt = 0; e.playedAt = 0; }

  // ---- a mood for each sentence: heard, never written; it lasts until the next one
  { e.hush(); Object.assign(e, { pending: null, turn: false, acted: false, queue: [], playing: false, hearing: false, later: [], spokenOf: [], t0: 0, draft: null }); mouth.length = 0; up.length = 0; said('Iris, did the upload work this time?'); init(); block('[sorry] Ah, it broke again. The server hung up. [curious] Should I try the other one?'); done();
    assert.deepStrictEqual(mouth.filter((m) => m.text).map((m) => [m.text, m.mood]), [['Ah, it broke again.', 'sorry'], ['The server hung up.', 'sorry'], ['Should I try the other one?', 'curious']]); assert.ok(up.some((m) => m.t === 'note' && m.row.text === 'Ah, it broke again. The server hung up. Should I try the other one?'));
    const old = e.cfg; e.cfg = Object.assign({}, old, { voice: 'savannah' }); assert.ok(/Your voice can feel/.test(e.prompt())); e.cfg = old; assert.ok(/\[chuckle\]/.test(e.prompt())); e.hush(); mouth.length = 0; }
  // ---- several questions: the older one is never forgotten
  { const clean = () => { e.hush(); Object.assign(e, { pending: null, turn: false, acted: false, queue: [], playing: false, hearing: false, later: [], news: [], more: null, told: '', t0: 0, toldAt: 0, bad: '', spokenOf: [], lost: null, twice: [], cur: '', draft: null }); e.jobs.clear(); clearTimeout(e.slow); clearTimeout(e.still); texts(); ctl.length = 0; }, last = () => sent[sent.length - 1];
    const play = (m) => { e.voiced({ id: m.id, pcm: 'A'.repeat(64000 * 2), rate: 24000 }); e.voiced({ id: m.id, end: 1 }); };
    // you speak while she answers the first one: Claude learns what you have not heard
    clean(); said('Iris, how long does the trailer still need?'); init(); block('The trailer needs another hour. The music is missing.'); done(); play(mouth.filter((m) => m.text)[0]); texts(); e.heard({ ev: 'me', sim: 0.6 }); said('And what is the weather tomorrow in town?');
    assert.ok(/before they heard this part[^\n]*The trailer needs another hour\. The music is missing\./.test(last()), last()); init(); block('Sunny.'); assert.strictEqual(e.lost, null); done();
    // it was only a noise, or not meant for her: she goes on, once
    clean(); said('Iris, how long does the trailer still need?'); init(); block('The trailer needs another hour.'); done(); texts(); e.heard({ ev: 'me', sim: 0.6 }); e.heard({ ev: 'other', secs: 0.4, sim: 0.1 }); assert.deepStrictEqual(texts(), ['The trailer needs another hour.']); e.heard({ ev: 'me', sim: 0.6 }); e.heard({ ev: 'other', secs: 0.4, sim: 0.1 }); assert.deepStrictEqual(texts(), []);
    clean(); said('Iris, how long does the trailer still need?'); init(); block('About an hour for the trailer.'); done(); texts(); e.heard({ ev: 'me', sim: 0.6 }); said('Mom, I will be there in ten minutes or so'); init(); block('-'); done(); assert.deepStrictEqual(texts(), ['About an hour for the trailer.']);
    // what was heard to the end is not said again
    clean(); said('Iris, how long does the trailer still need?'); init(); block('One more hour for the trailer.'); done(); play(mouth.filter((m) => m.text)[0]); texts(); e.played(); e.heard({ ev: 'me', sim: 0.6 }); said('And what is the weather tomorrow in town?'); assert.ok(!/before they heard/.test(last())); init(); block('Sunny.'); done();
    // told to stop: nothing comes back
    clean(); said('Iris, how long does the trailer still need?'); init(); block('The trailer needs two hours.'); done(); texts(); e.heard({ ev: 'me', sim: 0.6 }); said('Stop.'); assert.deepStrictEqual(texts(), []); said('What is the weather tomorrow in town?'); assert.ok(!/before they heard/.test(last())); init(); block('Sunny.'); done();
    // while she works on the first: both are wanted, and she says at once that she heard it
    clean(); H.T.busy = 30; said('Iris, ask the trailer chat for the newest cut'); init(); tool('mcp__hub__hub_send'); said('Iris, what is the weather tomorrow?'); assert.ok(/still working on "Iris, ask the trailer chat for the newest cut"/.test(last()) && !ctl.length, last()); await wait(60); assert.ok(H.CANNED.en.BUSY.includes(texts()[0])); H.T.busy = 2500; clean();
    // a page that takes long is left at once
    said('Iris, open the shop page'); init(); e.reply({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', id: 'w1', name: 'mcp__wisp__wisp_open' } } }); e.jobs.get('w1').at -= 5000; said('Iris, what is the weather tomorrow?'); assert.deepStrictEqual(ctl, ['interrupt']); assert.ok(/unfinished work \("Iris, open the shop page"\)/.test(last()), last()); cut(); clean(); }
  // ---- nothing is said twice: not by her, not as news from a chat, not after you talked over her; asked to, she says it again
  { const N = (a, ...b) => H.nothingNew(a, b.map(H.gist)); assert.ok(N('The trailer render is finished now.', 'Okay, the render of the trailer finished.')); assert.ok(!N('The trailer render is finished now.', 'The radar render is finished.')); assert.ok(!N('The render is at 60 percent.', 'The render is at 50 percent.')); assert.ok(!N("The render didn't finish.", 'The render did finish.')); assert.ok(!N('Okay.', 'Okay.'));
    const clean = () => { e.hush(); Object.assign(e, { pending: null, turn: false, acted: false, queue: [], playing: false, hearing: false, later: [], more: null, t0: 0, toldAt: 0, bad: '', spokenOf: [] }); clearTimeout(e.acking); e.acking = null; texts(); };
    const heardAll = () => { for (const q of e.queue.slice()) { e.voiced({ id: q.id, pcm: 'AAAA', rate: 24000 }); e.voiced({ id: q.id, end: 1 }); } e.played(); };
    const talk = (x, a) => { said(x); init(); block(a); done(); const t = texts(); heardAll(); return t; };
    clean(); assert.deepStrictEqual(talk('Iris, the trailer should get blue titles everywhere', 'The trailer chat is changing the titles.'), ['The trailer chat is changing the titles.']);
    assert.deepStrictEqual(talk('Iris, and I really want those blue titles', 'The titles are changing in the trailer chat. It needs ten minutes.'), ['It needs ten minutes.'], 'only what is new');
    assert.deepStrictEqual(talk('Iris, I want them blue and not green', 'The trailer chat is changing the titles.'), ['Okay.'], 'nothing new: one word');
    assert.deepStrictEqual(talk('Iris, say that again please', 'The trailer chat is changing the titles.'), ['The trailer chat is changing the titles.'], 'asked to');
    e.say2('[event] the trailer chat works on it'); init(); block('The trailer chat is changing the titles.'); done(); assert.deepStrictEqual(texts(), [], 'old news stays silent');
    // stopped before it sounded: it was not heard, so it may still be said
    clean(); said('Iris, how far along is the trailer now'); init(); block('The trailer needs another hour.'); done(); texts(); e.hush(); assert.deepStrictEqual(talk('Iris, go on with the trailer please', 'The trailer needs another hour.'), ['The trailer needs another hour.']);
    // a request for a chat: one word about it, not "on it" and then "it has it". Long work: "still on it" once, not at every step, and nothing canned before it
    clean(); said('Iris, tell the trailer chat to use blue titles'); init(); tool('mcp__hub__hub_send'); await wait(90); assert.deepStrictEqual(texts(), []); block('It has it.'); done(); assert.deepStrictEqual(texts(), ['It has it.']);
    clean(); const st = H.T.still; H.T.still = 90; said('Iris, look through the whole website for me'); init(); for (let i = 0; i < 3; i++) { tool('mcp__wisp__wisp_read'); await wait(140); } H.T.still = st; assert.strictEqual(texts().length, 1, 'still on it, and no "on it" before'); block('All fine there.'); done(); clean(); }

  // ---- follow-ups, and you come before what she waits for
  { const clean = () => { e.hush(); Object.assign(e, { pending: null, turn: false, acted: false, queue: [], playing: false, hearing: false, later: [], news: [], more: null, told: '', t0: 0, toldAt: 0, bad: '', spokenOf: [], question: false }); e.jobs.clear(); clearTimeout(e.acking); clearTimeout(e.slow); e.acking = null; texts(); ctl.length = 0; };
    const use = (name, id, ago) => { ev({ type: 'content_block_start', content_block: { type: 'tool_use', name, id } }); e.jobs.get(id).at -= ago; };
    clean(); said('Iris, how is the trailer going now'); init(); block('It is done.'); done(); texts(); e.queue = []; e.played(); assert.ok(ear.some((m) => m.talk));
    let k0 = sent.length; said('Which one?'); assert.strictEqual(sent.length, k0 + 1, 'a short follow-up needs no name'); init(); block('The second.'); done(); assert.deepStrictEqual(texts(), ['The second.']); e.queue = []; e.played();
    k0 = sent.length; said('Which one?', { pc: 'and which one of these' }); assert.strictEqual(sent.length, k0, 'the PC saying those words is not you'); said('Okay, thank you.'); assert.strictEqual(sent.length, k0 + 1, 'a thanks is answered too'); init(); block('Anytime.'); done(); texts(); e.queue = []; e.played(); k0 = sent.length;
    e.spokeAt = e.playedAt = Date.now() - 120e3; said('Which one?'); assert.strictEqual(sent.length, k0, 'later it needs her name');
    // she waits for a page for a minute: you speak, she leaves it, answers and goes on afterwards
    clean(); said('Iris, ask the page for a long report'); init(); use('mcp__wisp__wisp_wait', 'w1', 20e3); use('mcp__wisp__wisp_eval', 'w2', 20e3); k0 = sent.length; said('And how long will this take you');
    assert.deepStrictEqual(ctl, ['interrupt']); assert.ok(/cut short because the user spoke[\s\S]*how long will this take/.test(sent[k0]), sent[k0]); cut(); assert.ok(e.pending, 'your words are kept'); init(); texts(); block('Two minutes.'); done(); assert.deepStrictEqual(texts(), ['Two minutes.']);
    // real work is not cut off, and somebody else's voice cuts nothing
    clean(); said('Iris, clean up the folder please now'); init(); use('PowerShell', 'w3', 20e3); said('And how long will this take you'); assert.deepStrictEqual(ctl, []); done();
    clean(); said('Iris, ask the page for a long report'); init(); use('mcp__wisp__wisp_wait', 'w4', 20e3); said('And how long will this take you', { sim: 0.1 }); assert.deepStrictEqual(ctl, []); done();
    // Claude is slow: nothing canned is said meanwhile
    clean(); said('Iris, what do you think about the trailer'); await wait(120); assert.strictEqual(texts().length, 0); init(); block('I like it.'); done(); assert.deepStrictEqual(texts(), ['I like it.']);
    // news while she works comes after the work, together; what she could not say for long is not said after your next words
    clean(); said('Iris, open the folder with the trailer'); init(); tool('PowerShell'); k0 = sent.length; e.hub({ t: 'event', text: '[event] one is done' }); e.hub({ t: 'event', text: '[event] two is done' }); assert.strictEqual(sent.length, k0); block('It is open.'); done(); texts(); e.queue = []; e.news[0].at -= 5 * 60e3; e.tellNews(); assert.strictEqual(sent.length, k0 + 1); assert.ok(/5 minutes ago[\s\S]*one is done[\s\S]*two is done/.test(sent[k0])); init(); block('-'); done();
    clean(); e.hearing = true; e.speak('The old answer is here.'); e.later[0].at -= 30e3; said('Iris, show me something else instead please'); assert.ok(/did not hear this[\s\S]*The old answer/.test(sent[sent.length - 1])); assert.deepStrictEqual(texts(), []); init(); block('Here.'); done(); clean(); }

  // ---- does her voice reach the loudspeaker? Silence: opened again without saying it twice, then she writes it; low volume is written
  { cfg({ on: false }); Object.assign(e, { queue: [], playing: false, hearing: false, turn: false, mute: 0, lowSaid: 0 }); cfg(); const says = (o) => { e.speak('The render is done now.'); const id = mouth.filter((m) => m.text).pop().id; mouth.length = 0; ear.length = 0; win.length = 0; e.voiced({ id, pcm: 'A'.repeat(160000), rate: 24000 }); e.voiced({ id, end: 1 }); e.played(); assert.ok(ear.some((m) => m.sound >= 0), 'asks the ear'); e.turn = false; e.heard(Object.assign({ ev: 'sound', name: 'Speakers', vol: 0.5, mute: false, sure: true }, o)); return texts(); };
    assert.deepStrictEqual(says({ level: 0.3 }), []); assert.ok(!win.some((m) => m.k === 'renew'));
    assert.deepStrictEqual(says({ level: 0, sure: false }), []); assert.ok(win.some((m) => m.k === 'renew'), 'not sure: only opened again');
    assert.deepStrictEqual(says({ level: 0 }), [], 'never said twice'); assert.deepStrictEqual(says({ level: 0 }), []); assert.ok(win.some((m) => /No sound comes out/.test(m.her || '')));
    says({ level: 0.3, vol: 0.06 }); assert.ok(win.some((m) => /at 6%/.test(m.her || ''))); says({ level: 0.3, vol: 0.06 }); assert.ok(!win.some((m) => /at 6%/.test(m.her || '')), 'not every time'); assert.deepStrictEqual(says({ level: null }), []); }

  // ---- a helper that hangs or dies comes back
  const log = [], py = path.join(process.env.CLAUDEHUB_DATA, 'part.js'); fs.writeFileSync(py, 'console.log(JSON.stringify({ready:true}));process.stdin.on("data",()=>{});');
  const spawnless = Object.assign(Object.create(H.Helper.prototype), {}); assert.ok(spawnless.check); const hp = new H.Helper({ python: process.execPath, file: py, env: {}, log: (l) => log.push(l) }); hp.start = ((o) => function () { this.starts = (this.starts || 0) + 1; return o.call(this); })(hp.start);
  hp.p.kill(); for (let i = 0; i < 100 && !log.length; i++) await wait(50); hp.over = true; assert.ok(log.length && hp.fails === 1, log.join());
  hp.over = false; hp.p = { kill() { log.push('killed'); }, stdin: { writable: true, write() {} } }; hp.ready = true; hp.asked = 0; hp.check(1000); assert.strictEqual(hp.asked, 1000); hp.check(10000); hp.check(30000); assert.strictEqual(log.pop(), 'killed'); hp.over = true;

  // she does things herself: command line, files, the user's own tool servers; no other program's work is reached without the CARE rules
  const pr = e.prompt(); assert.ok(/DO IT YOURSELF/.test(pr) && /hub_new is the last choice/.test(pr) && /recycle bin/.test(pr));
  { fs.mkdirSync(path.join(process.env.CLAUDEHUB_DATA, 'companion'), { recursive: true }); const conf = path.join(process.env.CLAUDEHUB_DATA, 'acc'); fs.mkdirSync(conf, { recursive: true }); fs.writeFileSync(path.join(conf, '.claude.json'), JSON.stringify({ mcpServers: { painter: { command: 'x' } } }));
    const sp = c.spec({ account: { id: 'z', label: 'z', configDir: conf }, model: 'm' }), after = (k) => sp.args[sp.args.indexOf(k) + 1]; assert.ok(/PowerShell/.test(after('--tools')) && /Edit/.test(after('--allowedTools')) && /mcp__painter/.test(after('--allowedTools')));
    assert.ok(/PowerShell\(\*SendKeys\*\)/.test(after('--disallowedTools'))); const j = JSON.parse(fs.readFileSync(after('--mcp-config'), 'utf8')).mcpServers; assert.ok(!j['windows-mcp'], 'never the tool that moves the real mouse'); assert.ok(j.painter && !j.painter.alwaysLoad && j.hub.alwaysLoad); }

  // ---- the Hub's side
  const told = []; let proc = null; const EV = require('events'); c.spawn = () => { proc = Object.assign(new EV(), { postMessage: (m) => told.push(m), kill() {} }); return proc; };
  const got = {}, runner = Object.assign(new EV(), { running: {}, stop: async (id) => { got.stopped = id; }, sendNoWait: async (id, x, o) => { got[id] = x; got.opts = o; return { started: true }; },
    createSession: (o) => { const x = Object.assign({ id: 'new00000-1', status: 'idle', kind: 'chat' }, o); store.state.sessions.push(x); return x; } });
  store.state.sections = [{ id: 's1', name: 'Films' }];
  store.state.sessions.push({ id: 'aaaaaaaa-1', title: 'Radar tutorial', kind: 'chat', status: 'idle', sectionId: 's1', updatedAt: 2 }, { id: 'bbbbbbbb-2', title: 'Trailer', kind: 'chat', status: 'running', updatedAt: 1 });
  const mk = (d, l) => { for (const f of l) { const x = path.join(process.env.CLAUDEHUB_DATA, 'models', d, f); fs.mkdirSync(path.dirname(x), { recursive: true }); fs.writeFileSync(x, ''); } }; process.env.HUB_MODELS_DIR = path.join(process.env.CLAUDEHUB_DATA, 'models'); process.env.HUB_PYTHON = 'python';
  mk('companion', ['silero_vad.onnx', 'speaker.onnx', 'smart-turn.onnx', 'phonon/model.q8.gguf', 'phonon/voices/delia.safetensors']); mk('parakeet-v3', ['encoder.int8.onnx', 'decoder.int8.onnx', 'joiner.int8.onnx', 'tokens.txt', 'bpe.vocab']);
  c.brains = () => {}; c.init(runner); assert.strictEqual(c.state(), 'off'); c.set({ on: true }); assert.ok(proc); assert.strictEqual(c.state(), 'loading');
  assert.ok(/aaaaaaaa \| Radar tutorial \| Films \| idle/.test(JSON.stringify(told[0].rows))); assert.strictEqual(told[1].t, 'cfg'); proc.emit('message', { t: 'state', state: 'listening', error: '', learned: 3 }); assert.strictEqual(c.state(), 'listening');
  voice.emit('begin'); assert.deepStrictEqual(told.pop(), { t: 'hold', on: true }); voice.emit('end', 'my.wav'); await wait(450); assert.deepStrictEqual(told.pop(), { t: 'hold', on: false, learn: 'my.wav' });
  const first = proc; proc.emit('exit', 1); assert.strictEqual(c.state(), 'loading'); await wait(1700); assert.ok(proc !== first, 'her process comes back'); proc.emit('message', { t: 'state', state: 'listening', error: '', learned: 3 });
  // her tools
  assert.ok((await c.op('wrong', 'hub_send', { chat: 'aaaaaaaa', text: 'x' })).error); let r = await c.op(c.key, 'hub_send', { chat: 'aaaaaaaa', text: 'Make the intro shorter' }); assert.ok(r.ok && got['aaaaaaaa-1'] === 'Make the intro shorter' && got.opts.now, JSON.stringify(r));
  told.length = 0; runner.emit('turn-done', 'bbbbbbbb-2', { ok: true, text: 'x' }); assert.strictEqual(told.length, 0, 'only chats she wrote to'); runner.emit('turn-done', 'aaaaaaaa-1', { ok: true, text: 'Intro is 4 s now' }); assert.ok(/^\[event\][\s\S]*Intro is 4 s now/.test(told[0].text));
  // a chat works for minutes: what it finds is told on the way, not too often; its question is asked; a restart forgets nothing
  await c.op(c.key, 'hub_send', { chat: 'aaaaaaaa', text: 'Check it' }); told.length = 0; const say = (x) => runner.emit('ev', 'aaaaaaaa-1', { k: 'text', text: x }); say('The disk is full and slows it all down'); assert.strictEqual(told.length, 0, 'not in the first seconds');
  c.watch.get('aaaaaaaa-1').told -= 21e3; say('The disk is full and slows it all down'); say('One more thing that it has found'); assert.strictEqual(told.length, 1); assert.ok(told[0].soft && /disk is full/.test(told[0].text)); runner.emit('ev', 'bbbbbbbb-2', { k: 'text', text: 'Not a chat she wrote to, so silent' }); assert.strictEqual(told.length, 1);
  store.state.sessions[0].asking = { id: 'q1', text: 'Delete the cache?' }; c.asks(); c.asks(); assert.strictEqual(told.length, 2); assert.ok(/Delete the cache/.test(told[1].text)); store.state.sessions[0].asking = null;
  assert.ok(/aaaaaaaa-1/.test(fs.readFileSync(path.join(process.env.CLAUDEHUB_DATA, 'companion-watch.json'), 'utf8'))); runner.emit('turn-done', 'aaaaaaaa-1', { ok: true, text: 'Cleaned' }); assert.strictEqual(fs.readFileSync(path.join(process.env.CLAUDEHUB_DATA, 'companion-watch.json'), 'utf8'), '[]');
  assert.ok((await c.op(c.key, 'hub_send', { chat: 'nothing', text: 'x' })).error); r = await c.op(c.key, 'hub_new', { text: 'Make a poster', title: 'Poster', like: 'aaaaaaaa' }); assert.ok(r.ok && store.state.sessions[2].sectionId === 's1'); assert.strictEqual((await c.op(c.key, 'hub_find', { search: 'post' })).chats[0].title, 'Poster');
  // filing chats under sections
  { const m = runner.createSession({ title: 'Jam watch' });
    const move = (x) => c.op(c.key, 'hub_move', Object.assign({ chats: ['Jam watch'] }, x));
    assert.ok(/no section called/.test((await move({ section: 'Jam' })).error) && !m.sectionId);
    let r = await move({ section: 'Jam', create: true }); const sec = store.state.sections.find((x) => x.name === 'Jam'); assert.ok(r.ok && m.sectionId === sec.id, JSON.stringify(r));
    r = await move({ section: 'jam' }); assert.ok(r.ok && store.state.sections.filter((x) => /jam/i.test(x.name)).length === 1);
    assert.ok(/nothing was moved/.test((await c.op(c.key, 'hub_move', { chats: ['Jam watch', 'no such chat 4711'], section: '' })).error) && m.sectionId === sec.id);
    r = await move({ section: '' }); assert.ok(r.ok && !m.sectionId && r.section === 'no section'); }
  // putting chats away: archiving at once, deleting only after a yes, never a busy one, and a copy stays
  { const m = runner.createSession({ title: 'Old check' }); m.id = 'oldcheck-1'; const w = runner.createSession({ title: 'Busy one' }); w.id = 'busyone0-1'; w.status = 'running';
    const kid = runner.createSession({ title: 'Task of old check' }); kid.id = 'oldtask0-1'; kid.parentId = m.id;
    runner.deleteSession = (id) => { store.state.sessions.splice(store.state.sessions.findIndex((x) => x.id === id), 1); };
    const op = (n, x) => c.op(c.key, n, Object.assign({ chats: ['Old check'] }, x));
    let r = await op('hub_archive'); assert.ok(r.ok && m.archived, JSON.stringify(r)); m.archived = false;
    r = await op('hub_archive', { chats: ['Busy one'] }); assert.ok(r.error && /working/.test(r.refused[0].why) && !w.archived);
    r = await op('hub_delete', { confirmed: true }); assert.ok(r.wouldDelete && store.session(m.id), 'a first call never deletes');
    r = await op('hub_delete', { confirmed: true }); assert.ok(r.wouldDelete && store.session(m.id), 'nothing said in between, so no yes');
    await wait(5); c.row({ at: Date.now(), who: 'you', text: 'Iris, yes' });
    r = await op('hub_delete', { confirmed: true }); assert.deepStrictEqual(r.deleted, ['Old check']); assert.ok(!store.session(m.id) && !store.session(kid.id) && store.session(w.id));
    assert.ok(fs.existsSync(path.join(process.env.CLAUDEHUB_DATA, 'deleted-chats', m.id + '.json')));
    w.status = 'idle'; }
  await c.op(c.key, 'remember', { note: 'Likes short answers' }); assert.ok(/Likes short answers/.test(e.prompt())); let opened; c.on('open', (x) => { opened = x; }); await c.op(c.key, 'hub_open', { chat: 'bbbbbbbb' }); assert.strictEqual(opened, 'bbbbbbbb-2');
  // the Hub is away or its file is wrong: she tries both ports, waits for a restart, then keeps the message and the Hub delivers it once
  { const http = require('http'), cp = require('child_process'), D = process.env.CLAUDEHUB_DATA, box = path.join(D, 'companion', 'outbox'), file = path.join(D, 'wrong.json'); let hits = 0;
    const srv = http.createServer((q, a) => { let b = ''; q.on('data', (d) => { b += d; }); q.on('end', () => { hits++; a.end(JSON.stringify({ ok: true, op: JSON.parse(b).op })); }); });
    await new Promise((x) => srv.listen(0, '127.0.0.1', x)); const port = srv.address().port; fs.writeFileSync(file, JSON.stringify({ port: 1 }));
    const tool = (name, args, ms) => new Promise((res, rej) => { const p = cp.spawn(process.execPath, [path.join(__dirname, '..', 'src', 'mcp', 'companion-mcp.js')], { windowsHide: true, env: Object.assign({}, process.env, { HUB_PORT: String(port), HUB_BRIDGE: file, HUB_TOKEN: 't', HUB_COMPANION_KEY: 'k', HUB_OUTBOX: box, HUB_PATIENCE_MS: String(ms) }) }); let o = ''; const t = setTimeout(() => { p.kill(); rej(new Error('no answer')); }, 60000);
      p.stdout.on('data', (d) => { o += d; if (o.includes('\n')) { clearTimeout(t); p.kill(); res(o); } }); p.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) + '\n'); });
    const order = { chat: 'aaaaaaaa', text: 'Use the blue one' }; assert.ok(/hub_send/.test(await tool('hub_send', order, 100))); assert.strictEqual(hits, 1, 'sent once');
    srv.closeAllConnections(); await new Promise((x) => srv.close(x)); const late = tool('hub_find', { search: 'a' }, 30000); await wait(1500); await new Promise((x) => srv.listen(port, '127.0.0.1', x)); assert.ok(/hub_find/.test(await late), 'waits for a restart');
    srv.closeAllConnections(); await new Promise((x) => srv.close(x)); assert.ok(/does not answer/.test(await tool('hub_find', { search: 'a' }, 100))); got['aaaaaaaa-1'] = ''; told.length = 0; assert.ok(/kept/.test(await tool('hub_send', order, 100))); // its own clock may deliver it before the next line does
    await Promise.all([c.outbox(), c.outbox()]); await wait(300); assert.strictEqual(got['aaaaaaaa-1'], 'Use the blue one'); assert.strictEqual(fs.readdirSync(box).length, 0); assert.strictEqual(told.filter((x) => /reached its chat/.test(x.text)).length, 1); }
  // her chat window: what is shown arrives there, and what is typed reaches her as said to her
  { let opens = 0; const rows = []; c.on('panel', () => opens++); c.on('note', (x) => rows.push(x)); assert.ok((await c.op(c.key, 'show', { title: 'Steps', text: '- one' })).ok); assert.ok(opens === 1 && rows[0].who === 'shown' && c.recent[c.recent.length - 1] === rows[0]);
    assert.ok((await c.op(c.key, 'show', {})).ok && rows.length === 1, 'just opens'); assert.ok((await c.op(c.key, 'show', { image: 'x.exe' })).error);
    const png = path.join(process.env.CLAUDEHUB_DATA, 'p.png'); fs.writeFileSync(png, 'x'); await c.op(c.key, 'show', { image: png }); assert.ok(/^data:image\/png;base64,/.test(rows[1].image));
    told.length = 0; assert.ok(c.typed(' hello ')); assert.deepStrictEqual(told.pop(), { t: 'typed', text: 'hello' });
    const md = require('../src/renderer/companion-md'); assert.strictEqual(md('<img src=x> **a**'), '<p>&lt;img src=x&gt; <b>a</b></p>'); assert.ok(/<ol><li>x<\/li>/.test(md('1. x'))); assert.ok(/<table>/.test(md('a|b\n-|-\n1|2'))); }
  c.set({ muted: true, name: '<b>Nova</b>' }); assert.strictEqual(c.state(), 'muted'); assert.strictEqual(new c.Companion().cfg.name, 'bNovab'); assert.ok(!fs.readFileSync(path.join(process.env.CLAUDEHUB_DATA, 'companion.json'), 'utf8').includes('shorter'));
  c.set({ on: false }); assert.strictEqual(c.state(), 'off'); assert.deepStrictEqual(told.pop(), { t: 'quit' }); assert.ok((await c.op(c.key, 'hub_find', { search: 'a' })).error);
  console.log('COMPANION OK'); process.exit(0);
})().catch((x) => { console.error('FAIL', x); process.exit(1); });
