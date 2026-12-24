'use strict';
// Offline: a message to a subagent. Running: handed over by its caller, or kept until it is done. Finished: it goes on as a
// chat of its own, with its work remembered.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-subr-')); process.env.CLAUDEHUB_DATA = D; process.env.CLAUDEHUB_NO_WISP = '1';
const store = require('../src/engine/store'), runner = require('../src/engine/runner');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  const cfg = path.join(D, 'acct'), dir = path.join(cfg, 'projects', 'proj', 'cli-1', 'subagents'); fs.mkdirSync(dir, { recursive: true });
  const acc = { id: 'a', label: 'a', configDir: cfg, enabled: true, signedIn: true }; store.state.accounts.push(acc);
  const line = (type, content, x) => JSON.stringify(Object.assign({ type, isSidechain: true, agentId: '1', sessionId: 'cli-1', message: { role: type, content } }, x));
  const file = (n, tool) => { fs.writeFileSync(path.join(dir, `agent-${n}.meta.json`), JSON.stringify({ toolUseId: tool })); fs.writeFileSync(path.join(dir, `agent-${n}.jsonl`), [line('user', 'look it up'), line('assistant', [{ type: 'text', text: 'found 7' }])].join('\n') + '\n'); };
  const p = runner.createSession({ title: 'caller' }); Object.assign(p, { cliSessionId: 'cli-1', started: true, accountId: 'a', status: 'running' });
  const turns = [], pushed = [];
  runner.subWait = 10; runner.routeFor = () => ({ account: acc, model: 'm', tier: 't', reasons: [] }); runner.autoTitle = async () => {};
  runner.spawnTurn = (s, a, prompt) => { turns.push({ id: s.id, prompt, cli: s.cliSessionId, started: s.started }); s.status = 'running'; return {}; };
  runner.procs.set(p.id, { live: true, push: (x) => { pushed.push(x); return true; } });
  const view = (id) => { runner.spawnSubagentView(p, acc, { id, input: { description: 'sub ' + id, prompt: 'look it up' } }); return store.session(runner.subOf[id]); };

  const a = view('toolu_a'); file(1, 'toolu_a');
  assert.strictEqual(a.accountMode, 'auto', 'not tied to one account');
  a.agentId = 'ag1';
  let r = await runner.send(a.id, 'also check B', { now: true });
  assert.ok(r.relayed && pushed.length === 2 && /ag1/.test(pushed[0]) && /also check B/.test(pushed[0]), 'handed to the caller');
  assert.ok(/background_tasks/.test(pushed[1]), 'read at once: a step the caller waits in moves to the background');
  assert.strictEqual((a.queue || []).length, 0);
  r = await runner.send(a.id, 'and then C', { after: true });
  assert.ok(r.queued && a.queue.length === 1 && !turns.length && a.kind === 'subagent', 'waits until it is done');
  runner.closeSub(p.id, a.id, 'toolu_a', 'found 7', false, null);
  await wait(150);
  assert.strictEqual(turns.length, 1); const t = turns[0];
  assert.ok(t.id === a.id && t.started && /and then C$/.test(t.prompt) && /you worked as a subagent/.test(t.prompt), 'goes in by itself');
  const lines = fs.readFileSync(path.join(cfg, 'projects', 'proj', t.cli + '.jsonl'), 'utf8').trim().split('\n').map((x) => JSON.parse(x));
  assert.ok(lines.length === 2 && lines.every((l) => l.sessionId === t.cli && l.isSidechain === false && !l.agentId), 'its work is a session of its own');
  assert.ok(a.kind === 'delegate' && a.parentId === p.id && !a.adoptNote);
  assert.strictEqual(fs.readFileSync(path.join(dir, 'agent-1.jsonl'), 'utf8').includes('"cli-1"'), true, 'the original is untouched');
  runner.closeSub(p.id, a.id, 'toolu_a', 'late', false, null); assert.strictEqual(a.status, 'running', 'the caller no longer ends it');
  assert.strictEqual(runner.subChat(p.id, 'toolu_a').id, a.id);

  const b = view('toolu_b'); runner.setStatus(b, 'idle'); // no transcript: told from what the chat shows
  await runner.send(b.id, 'why?', { now: true });
  assert.ok(turns.length === 2 && !turns[1].started && /look it up/.test(turns[1].prompt) && /why\?$/.test(turns[1].prompt));

  const c = view('toolu_c'); file(3, 'toolu_c'); // called without background: the caller cannot hand anything over
  r = await runner.send(c.id, 'hm', { now: true }); assert.ok(r.queued && pushed.length === 2);
  runner.procs.delete(p.id); // its caller is gone although it still shows as working
  await runner.send(c.id, 'go on', { now: true }); assert.ok(turns.length === 3 && /go on/.test(turns[2].prompt) && /hm/.test(turns[2].prompt));
  console.log('SUBREPLY OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
