'use strict';
// Priority goes first but does not hold Unreal for good, and a run that is stuck is found. Unreal is never started.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert'), cp = require('child_process');
if (process.platform !== 'win32') { console.log('SLOTTURN skipped (Windows only)'); process.exit(0); }
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-turn-')), T = path.join(D, 'tools');
require('../src/engine/unrealtools').install(T);
const state = path.join(T, 'workboard', 'state'); fs.mkdirSync(state, { recursive: true });
const project = (n) => { const d = path.join(D, n); fs.mkdirSync(d, { recursive: true }); const f = path.join(d, n + '.uproject'); fs.writeFileSync(f, '{"EngineAssociation":"0.0"}'); return f; };
const A = project('A'), B = project('B');
const old = new Date(Date.now() - 5 * 3600e3).toISOString(), now = new Date().toISOString();
const file = path.join(state, 'unreal-slot.json');
const slot = () => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const hold = () => fs.writeFileSync(file, JSON.stringify({ holder: { owner: 'a', project: A, since: old, lastUse: now, started: [11] }, queue: [{ owner: 'b', project: B, since: now, lastPoll: now }] }));
fs.writeFileSync(path.join(state, 'slot-priority.json'), JSON.stringify({ items: [{ owner: 'a' }] }));
const run = (pid, more) => Object.assign({ pid, gui: false, project: A, started: old, orphan: false, cmd: '-game' }, more);
const ps = (script, args, ue) => { const r = cp.spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(T, script), ...args], { env: Object.assign({}, process.env, { SLOT_DRYRUN: '1', CLAUDEHUB_FAKE_GPUS: '[]', SLOT_FAKE_UE: JSON.stringify(ue) }), encoding: 'utf8', timeout: 120000 }); return { out: r.stdout + r.stderr, code: r.status }; };
const log = () => { try { return fs.readFileSync(path.join(state, 'unreal-slot.log'), 'utf8'); } catch { return ''; } };
const guard = (owner, p, ue) => ps('ue-guard.ps1', ['headless', p, '-run=x', '-Owner', owner], ue);

hold();
let r = guard('a', A, [run(11)]);
assert.ok(r.code === 3 && /no new run starts/.test(r.out), 'over its turn, with a run going, no further run starts: ' + r.out);
assert.strictEqual(slot().holder.owner, 'a');
r = guard('a', A, []);
assert.ok(r.code === 3, 'a priority chat gives up Unreal after its turn: ' + r.out);
assert.ok(!slot().holder, 'the slot is free');
guard('b', B, []);
assert.ok(/GRANTED b /.test(log()), 'the one that waited gets it: ' + log()); // (with no such engine installed it is given back at once)
assert.deepStrictEqual([].concat(slot().yield || []), [], 'then priority is first again');

hold();
const ue = [run(11), run(12, { orphan: true }), run(13), run(14, { orphan: true, cmd: '-run=Cook' }), run(15, { gui: true, orphan: true }), run(16, { orphan: true, started: now })];
r = ps('workboard/slot-watchdog.ps1', [], ue);
const stuck = [...log().matchAll(/STUCK RUN stopped: (\d+)/g)].map((m) => +m[1]);
assert.deepStrictEqual(stuck, [11, 12], 'old runs of the slot and old abandoned ones only: ' + stuck + r.out);
// Background runs that have gone stale are closed whoever started them; what ended but stays listed is reported.
const long = new Date(Date.now() - 3600e3).toISOString();
const bg = [run(21, { project: B, cpu: 5 }), run(22, { project: B, cpu: 5, orphan: true }), run(23, { project: B, cpu: 900 }), run(24, { project: B, cpu: 5, gui: true })];
const seenAt = (u, min) => [u.pid + '|' + u.started, { cpu: 5, at: new Date(Date.now() - 60e3).toISOString(), quietSince: new Date(Date.now() - min * 60e3).toISOString() }];
const stale = path.join(state, 'stale.json');
fs.writeFileSync(stale, JSON.stringify({ runs: Object.fromEntries([seenAt(bg[0], 40), seenAt(bg[1], 12), seenAt(bg[2], 40), seenAt(bg[3], 40)]), dead: { ['31|' + old]: long } }));
process.env.SLOT_FAKE_DEAD = JSON.stringify([{ pid: 31, started: old, gb: 8.5 }, { pid: 32, started: old, gb: 2 }]);
fs.rmSync(path.join(state, 'unreal-slot.log'));
r = ps('workboard/slot-watchdog.ps1', [], bg);
assert.deepStrictEqual([...log().matchAll(/STALE RUN closed: (\d+)/g)].map((m) => +m[1]), [21, 22], 'idle background runs only: ' + log() + r.out);
const dead = JSON.parse(fs.readFileSync(path.join(state, 'dead-procs.json'), 'utf8').replace(/^\uFEFF/, ''));
assert.deepStrictEqual([dead.count, dead.gb], [1, 8.5], 'one just ended is not reported yet');
// Fair shares: priority jumps the queue only while its project has had little; short jobs go before long ones.
const C = project('C'), D2 = project('E'), at = new Date().toISOString();
const q = (owner, p, more) => Object.assign({ owner, project: p, since: at, lastPoll: at }, more);
const order = (queue, usage, manual) => {
  fs.writeFileSync(file, JSON.stringify({ queue, usage, manual }));
  const x = cp.spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `. '${path.join(T, 'workboard', 'slot-lib.ps1')}'; @(Get-Ordered (Read-Slot) | ForEach-Object { $_.owner }) -join ','`], { env: Object.assign({}, process.env, { SLOT_DRYRUN: '1' }), encoding: 'utf8', timeout: 120000 });
  return (x.stdout + x.stderr).trim();
};
const waiting = [q('a', A), q('b', B), q('c', C), q('s', D2, { need: 10 })];
const used = (p, min) => ({ project: p, min, at });
assert.strictEqual(order(waiting, []), 'a,s,b,c', 'priority first, then the short job');
assert.strictEqual(order(waiting, [used(A, 150), used(B, 40)]), 's,c,b,a', 'who had the most waits longest, priority or not');
assert.strictEqual(order(waiting, [used(A, 150)], ['c']), 'c,s,b,a', 'what the user dragged up goes first');
// A free slot waits for 8 GB only for a while, and never starts when there is really no room.
const room = (ram, usage) => {
  fs.writeFileSync(file, JSON.stringify({ queue: [], usage }));
  const x = cp.spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `. '${path.join(T, 'workboard', 'slot-lib.ps1')}'; Test-Room (Read-Slot)`], { env: Object.assign({}, process.env, { SLOT_DRYRUN: '1', SLOT_FAKE_RAM: ram }), encoding: 'utf8', timeout: 120000 });
  return (x.stdout + x.stderr).trim();
};
const freed = (min) => [{ project: A, min: 5, at: new Date(Date.now() - min * 60e3).toISOString() }];
assert.deepStrictEqual([room('9,20', freed(0)), room('5,20', freed(1)), room('5,20', freed(6)), room('3,20', freed(6)), room('5,5', freed(6))], ['True', 'False', 'True', 'False', 'False']);
// An engine on another drive is found, and a missing one is reported with where the others are.
const eng = path.join(D, 'Other', 'Epic Games'), exe = path.join(eng, 'UE_9.9', 'Engine', 'Binaries', 'Win64'); fs.mkdirSync(exe, { recursive: true }); fs.writeFileSync(path.join(exe, 'UnrealEditor-Cmd.exe'), '');
const P9 = path.join(D, 'N', 'N.uproject'); fs.mkdirSync(path.dirname(P9)); fs.writeFileSync(P9, '{"EngineAssociation":"9.9"}');
const start = (roots) => { fs.writeFileSync(file, '{}'); const x = cp.spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(T, 'ue-guard.ps1'), 'headless', P9, '-run=x', '-Owner', 'n'], { env: Object.assign({}, process.env, { SLOT_DRYRUN: '1', CLAUDEHUB_FAKE_GPUS: '[]', UE_ENGINE_ROOTS: roots }), encoding: 'utf8', timeout: 120000 }); return { out: x.stdout + x.stderr, code: x.status }; };
r = start(eng); assert.ok(r.code === 0 && /EXIT 0 \(dry run\)/.test(r.out), 'an engine outside the usual folder is used: ' + r.out);
r = start(''); assert.ok(r.code === 2 && /not found \(9\.9\)\. Installed: /.test(r.out), r.out); assert.ok(!slot().holder, 'and the slot is given back');
console.log('SLOTTURN OK'); process.exit(0);
