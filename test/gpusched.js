'use strict';
// Two graphics cards (made up here): a second project gets its own card, GPU jobs are spread, and a computer's own
// Unreal scripts are never overwritten. Runs a throwaway copy of the queue with Unreal never started.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert'), cp = require('child_process');
if (process.platform !== 'win32') { console.log('GPUSCHED skipped (Windows only)'); process.exit(0); }
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-gpu-')), T = path.join(D, 'tools');
const tools = require('../src/engine/unrealtools');
assert.ok(tools.install(T).includes('ue-guard.ps1'), 'a new computer gets the scripts');
assert.deepStrictEqual(tools.install(T), []);
const own = path.join(D, 'own'); fs.mkdirSync(own); fs.writeFileSync(path.join(own, 'ue-guard.ps1'), 'mine');
assert.deepStrictEqual(tools.install(own), []); assert.strictEqual(fs.readFileSync(path.join(own, 'ue-guard.ps1'), 'utf8'), 'mine', 'own scripts stay');

const card = (i, name, gb) => ({ id: 'nv' + i, vendor: 'nvidia', index: i, name, total: gb, free: gb, temp: 50 });
const env = Object.assign({}, process.env, { SLOT_DRYRUN: '1', CLAUDEHUB_FAKE_GPUS: JSON.stringify([card(0, 'Small', 16), card(1, 'Big', 24)]) });
const state = path.join(T, 'workboard', 'state'); fs.mkdirSync(state, { recursive: true });
fs.writeFileSync(path.join(state, 'gpus.json'), JSON.stringify({ Small: [0], Big: [1] }));
const project = (n) => { const d = path.join(D, n); fs.mkdirSync(d, { recursive: true }); const f = path.join(d, n + '.uproject'); fs.writeFileSync(f, '{"EngineAssociation":"5.7"}'); return f; };
const ps = (script, args) => { const r = cp.spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(T, script), ...args], { env, encoding: 'utf8', timeout: 120000 }); return { out: r.stdout + r.stderr, code: r.status }; };
// The engine folder is looked for before a run: a machine without it still shows who got the slot and the card.
const slot = () => JSON.parse(fs.readFileSync(path.join(state, 'unreal-slot.json'), 'utf8').replace(/^\uFEFF/, ''));
const engine = fs.existsSync('C:\\Program Files\\Epic Games\\UE_5.7\\Engine\\Binaries\\Win64');
const A = project('A'), B = project('B'), C = project('C');
if (engine) {
  const dead = path.join(state, 'dead-procs.json'); fs.writeFileSync(dead, JSON.stringify({ count: 3, gb: 20.3, pids: [7, 8, 9] }));
  const n = ps('ue-guard.ps1', ['headless', A, '-run=x', '-Owner', 'n']); assert.ok(n.code === 0 && /NOTE: 3 ended Unreal process\(es\) \(pid 7, 8, 9\) still hold 20\.3 GB/.test(n.out), 'ended processes that hold memory are named: ' + n.out);
  ps('ue-guard.ps1', ['stop', A, '-Owner', 'n']); fs.unlinkSync(dead);
  const a = ps('ue-guard.ps1', ['headless', A, '-run=x', '-Owner', 'a']); assert.strictEqual(a.code, 0, a.out); assert.ok(/graphicsadapter=1/.test(a.out), 'the first gets the big card: ' + a.out);
  const b = ps('ue-guard.ps1', ['headless', B, '-run=x', '-Owner', 'b']); assert.strictEqual(b.code, 0, b.out); assert.ok(/graphicsadapter=0/.test(b.out), 'the second project runs beside it: ' + b.out);
  const c = ps('ue-guard.ps1', ['headless', C, '-run=x', '-Owner', 'c']); assert.strictEqual(c.code, 3, 'no third card: ' + c.out);
  assert.deepStrictEqual([slot().holder.owner, slot().more[0].owner], ['a', 'b']);
  ps('ue-guard.ps1', ['stop', A, '-Owner', 'a']); assert.strictEqual(slot().holder.owner, 'b', 'the other one goes on'); assert.strictEqual((slot().more || []).length, 0);
  const runs = path.join(D, 'runs.txt'); fs.writeFileSync(runs, '-run=one\n-run=two\n');
  const p = ps('ue-guard.ps1', ['parallel', B, runs, '-Owner', 'b']); assert.ok(/RUN 1[\s\S]*graphicsadapter[\s\S]*RUN 2[\s\S]*2 run\(s\) done/.test(p.out), p.out);
}
const job = path.join(D, 'job.js'); fs.writeFileSync(job, 'console.log("sees card " + process.env.CUDA_VISIBLE_DEVICES)');
const run = (gb) => ps('gpu-run.ps1', ['-Vram', String(gb), '--', process.execPath, job]);
const big = run(20); assert.ok(big.code === 0 && /sees card 1/.test(big.out), 'a big job goes to the big card: ' + big.out);
const none = run(30); assert.ok(none.code === 3 && /no card here has 30 GB/.test(none.out), none.out);
assert.deepStrictEqual([].concat(JSON.parse(fs.readFileSync(path.join(state, 'gpu-jobs.json'), 'utf8') || '[]')), [], 'finished jobs give the card back');
console.log('GPUSCHED OK' + (engine ? '' : ' (Unreal part skipped: no engine)')); process.exit(0);
