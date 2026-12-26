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
console.log('SLOTTURN OK'); process.exit(0);
