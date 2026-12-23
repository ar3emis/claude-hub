'use strict';
// No Electron, real CLI, workboard, process enumeration or user data.
const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const root = fs.mkdtempSync(path.join(require('os').tmpdir(), 'hub-life-'));
process.env.CLAUDEHUB_SLOTDIR = root;
const life = require('../src/engine/lifecycle');
const events = [];
const state = { sessions: [], settings: {} };
const pt = { file: 'test', snapAt: Date.now(), live: () => [], track() {}, save() {} };
const fake = (name, exports) => {
  const id = require.resolve('../src/engine/' + name);
  require.cache[id] = { id, loaded: true, exports };
};
for (const name of ['usage', 'router', 'autonote', 'local', 'share', 'review']) fake(name, {});
fake('tools', { serversFor: () => ({}), describe: () => '' });
fake('manager', { lessonsPrompt: () => '' });
fake('store', { DIR: root, SCRATCH: root, state, save() {}, project() {}, uid: randomUUID,
  session: id => state.sessions.find(x => x.id === id), readEvents: () => events,
  appendEvent: (_, e) => events.push(e) });
fake('proctrack', pt);
let cli;
fake('claude', { envFor: (_, env) => env, spawn: (_, args, opts) => {
  cli = Object.assign(new EventEmitter(), { pid: 42, stdout: new EventEmitter(), stderr: new EventEmitter(),
    stdin: { end() {} }, opts });
  return cli;
} });
const runner = require('../src/engine/runner');
require('../src/engine/runner').liveInput = false; // the stand-ins have no open input; that is test/live.js
runner.scheduleUsage = () => {};
runner.syncHomeCopy = async () => {};
const slots = require('../src/engine/slots');
const now = Date.now(), min = 60000;
const h = { owner: 'capture', mode: 'gui', project: 'D:/Test.uproject', since: new Date(now - 60 * min).toISOString(),
  ueOpen: true, uePid: 51, procs: [{ pid: 51, gui: true }], wd: { at: new Date(now).toISOString(), pid: 51, progress: false, logQuietMin: 17, script: false } };
const slot = { holder: { ...h, pid: 51, members: [{ owner: h.owner }] } };
test('write failure survives unrelated log noise and is scoped to the current grant', () => {
  const tail = '[2026.12.20-02.30.45:859][983]LogFileManager: Error: Error writing to file: K:/my shots/00708.png (112: There is not enough space on the disk.)\nLogAudioMixer: underrun';
  assert.equal(life.diskFailure(tail, '2026-12-20T02:29:00Z').file, 'K:/my shots/00708.png');
  assert.equal(life.diskFailure(tail, '2026-12-20T03:30:00Z'), null);
});
test('idle editor with waiters can yield despite repetitive chat activity', () => {
  const plan = (extra, s = {}) => slots.holderPlan({ ...h, ...extra }, { turnEndAt: now - 3 * min, ...s },
    { items: [{ state: 'waiting', project: 'D:/Other.uproject' }] }, now, false).do;
  assert.equal(plan({}), 'release');
  assert.equal(plan({ wd: { script: true, logQuietMin: 15, progress: true } }), 'wait');
  assert.equal(plan({ wd: { ...h.wd, rendering: true } }), 'wait'); // a movie render writes no log
  assert.equal(plan({}, { paused: true }), 'wait');
  assert.equal(plan({ wd: { why: 'you are working in it' } }), 'wait');
});
test('release requires fresh, matching, sole, idle ownership and no active workers', () => {
  assert.ok(life.canRelease(h, slot, [], now));
  for (const live of [null, [{ pid: 43 }]]) assert.ok(!life.canRelease(h, slot, live, now));
  for (const changes of [{ pid: 99 }, { since: 'new' }, { external: true }, { members: [{owner:h.owner, job:23}] }, {members:[{},{}]}])
    assert.ok(!life.canRelease(h, { holder: { ...slot.holder, ...changes } }, [], now));
  for (const wd of [{rendering:true}, {script:true}, {progress:true}, {at: 'invalid'}, {pid: 52}, {why:'you are using it'}])
    assert.ok(!life.canRelease({ ...h, wd: { ...h.wd, ...wd } }, slot, [], now));
  assert.equal(life.workers(pt, 'x', pt.snapAt + 11000), null);
});
test('actual runner closes consistently for error results, nonzero exit, absent result and success', async () => {
  for (const [code, error, ok] of [[1,false,false],[0,true,false],[0,null,false],[0,false,true]]) {
    events.length = 0;
    const s = { id: randomUUID(), autoTitled:true };
    state.sessions = [s];
    const turn = runner.spawnTurn(s, {id:'mock'}, 'test', {model:'mock'}, {auto:true});
    assert.equal(cli.opts.env.CLAUDEHUB_TEMP, path.join(root, 'disposable', s.id));
    if (error !== null) cli.stdout.emit('data', JSON.stringify({ type:'result', result:'ALL DONE', is_error:error }) + '\n');
    cli.emit('close', code);
    assert.equal((await turn).ok, ok);
    assert.equal(s.autoDone, ok);
    assert.equal(s.status, ok ? 'idle' : 'error');
  }
});
test('restart waits for survivors, respects pauses and retries a failed dispatch once', async () => {
  const make = () => ({id:randomUUID(), cliSessionId:randomUUID(), started:true, status:'running', currentPrompt:'capture'});
  const s = make(), paused = { ...make(), paused:true };
  state.sessions = [s, paused];
  const timers = [], original = global.setTimeout;
  let sends = 0;
  runner.listClaudeProcs = async () => [];
  runner.send = async () => ++sends === 1 ? {error:'no account'} : {ok:true};
  global.setTimeout = fn => timers.push(fn);
  try {
    pt.live = () => [{pid:55,name:'renderer'}];
    assert.deepEqual(runner.resumeInterrupted(), [s.id]);
    await timers.shift()();
    assert.equal(sends, 0);
    pt.live = () => [];
    await timers.shift()();
    await Promise.resolve();
    await timers.shift()();
    assert.equal(sends, 2);
    assert.equal(paused.paused, true);
  } finally { global.setTimeout = original; }
});
test('cleanup preserves young, busy, unowned, linked and unfinished data', () => {
  const s = {id:randomUUID(), status:'idle', autoDone:true, disposable:true, turnEndAt:now-2*86400000};
  const dir = life.prepare(root, s.id), file = path.join(dir, 'part');
  fs.writeFileSync(file,'test');
  const future = now + 2*86400000;
  assert.equal(life.prepare(root,'../escape'), null);
  assert.equal(life.cleanup(root,s,[],null,now),false);
  for (const extra of [{bgPending:true},{disposable:false},{autoDone:false},{status:'running'},{queue:[{}]}])
    assert.equal(life.cleanup(root,{...s,...extra},[],null,future),false);
  assert.equal(life.cleanup(root,s,[{}],null,future),false);
  assert.equal(life.cleanup(root,s,[],slot,future),false);
  const target = path.join(root,'keep');
  fs.mkdirSync(target);
  const link = path.join(dir,'link');
  fs.symlinkSync(target,link,'junction');
  assert.equal(life.cleanup(root,s,[],null,future),false);
  assert.ok(fs.existsSync(file));
  fs.unlinkSync(link);
  assert.ok(life.cleanup(root,s,[],null,future));
  assert.ok(fs.existsSync(target) && !fs.existsSync(dir));
});
test.after(() => {
  // Only remove the empty fixture folders this test created.
  for (const dir of fs.readdirSync(path.join(root,'disposable'))) { const d = path.join(root,'disposable',dir); if (fs.existsSync(path.join(d,'tmp'))) fs.rmdirSync(path.join(d,'tmp')); fs.rmdirSync(d); }
  fs.rmSync(path.join(root,'mcp'), { recursive: true, force: true }); // the turns' prompt files
  for (const dir of ['disposable','images','keep']) fs.rmdirSync(path.join(root,dir));
  fs.rmdirSync(root);
});
test('a script that got Unreal for an idle chat: the chat is woken, or Unreal is passed on without quota', () => {
  const at = now - 10 * min, g = { ...h, mode: 'headless', state: 'active', since: new Date(at).toISOString(), procs: [{ pid: 51, gui: false }] };
  const wd = (o) => ({ ...h.wd, script: true, progress: true, logQuietMin: 6, ...o }), wait = { items: [{ state: 'waiting', project: 'D:/Other.uproject' }] };
  const plan = (o, s, room, st = wait) => slots.holderPlan({ ...g, wd: wd(o) }, { turnEndAt: at - min, ...s }, st, now, room).do;
  assert.equal(plan({}, {}, true), 'wake');
  assert.equal(plan({ logQuietMin: 0 }, {}, true), 'wake');
  assert.equal(plan({}, {}, false), 'release');
  assert.equal(plan({}, {}, false, { items: [] }), 'wait');
  assert.equal(plan({ rendering: true }, {}, false), 'wait');
  assert.equal(plan({ logQuietMin: 1 }, { autoDone: true }, true), 'wait'); // its script works for a finished chat
  assert.equal(plan({}, { autoDone: true }, true), 'wake');
  assert.equal(plan({}, { paused: true }, true), 'wait');
  assert.equal(plan({}, { turnEndAt: now - 3 * min }, true), 'wait'); // left running by a turn that had Unreal: a job with pauses
  const own = { holder: { owner: h.owner, since: g.since, members: [{ owner: h.owner, job: 51 }] } };
  assert.ok(life.canPassOn({ ...g, wd: wd({}) }, own, now));
  for (const o of [{ rendering: true }, { logQuietMin: 2 }, { pid: 9 }, { why: 'you are using it' }]) assert.ok(!life.canPassOn({ ...g, wd: wd(o) }, own, now));
  assert.ok(!life.canPassOn({ ...g, wd: wd({}) }, { holder: { ...own.holder, members: [{ owner: h.owner }, { owner: 'mate' }] } }, now));
});
test('a finished chat keeps its place while its own script still asks', () => {
  const s = { turnEndAt: now - 60 * min }, iso = (m) => new Date(now - m * min).toISOString();
  assert.ok(slots.stillAsks({ lastPoll: iso(1) }, s, now));
  assert.ok(!slots.stillAsks({ lastPoll: iso(1), kept: true }, s, now)); // only the Hub kept it
  assert.ok(!slots.stillAsks({ lastPoll: iso(61) }, s, now));
  assert.ok(!slots.stillAsks({ lastPoll: iso(20) }, s, now));
  const was = { sid: 'x', seen: now - min };
  const e = (o) => slots.endedPlan({ ...was, ...o }, null, { id: 'x', autoDone: true, turnEndAt: now - 60 * min }, { items: [] }, now, true, false);
  assert.equal(e({ late: true }), 'wake');
  assert.equal(e({}), null);
});
test('unstarted grant expires after ten idle minutes without quota', () => {
  const start = { ...h, state:'starting', uePid:null, ueOpen:false, wd:null };
  const plan = minutes => slots.holderPlan(start, {turnEndAt:now-minutes*min}, {items:[]}, now, false).do;
  assert.equal(plan(9), 'wait');
  assert.equal(plan(11), 'release');
  assert.ok(life.canRelease(start,{holder:{...slot.holder,pid:0}},[],now));
});
test('successful replacement settles the original limit error only once', async () => {
  const s = {id:randomUUID(),autoTitled:true};
  state.sessions = [s];
  let count = 0;
  runner.once('turn-done', () => count++);
  runner.onLimit = async () => {
    const next = runner.spawnTurn(s,{id:'next'},'continue',{model:'mock'},{auto:true});
    cli.stdout.emit('data', JSON.stringify({type:'result',result:'ALL DONE'}) + '\n');
    cli.emit('close',0);
    return next;
  };
  const first = runner.spawnTurn(s,{id:'first'},'test',{model:'mock'},{auto:true});
  s.limitHit = true;
  cli.emit('close',1);
  assert.equal((await first).ok,true);
  assert.equal(count,1);
  assert.equal(s.status,'idle');
  assert.ok(s.autoDone);
});
