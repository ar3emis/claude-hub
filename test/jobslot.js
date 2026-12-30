'use strict';
// Heavy jobs wait in line until RAM and VRAM have room, with a floor kept free. Offline, with made-up memory figures.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert'), cp = require('child_process');
if (process.platform !== 'win32') { console.log('JOBSLOT skipped (Windows only)'); process.exit(0); }
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-job-'));
const script = path.join(__dirname, '..', 'unreal-tools', 'job-run.ps1');
const env = (free) => Object.assign({}, process.env, { CLAUDEHUB_JOBDIR: D, CLAUDEHUB_FAKE_FREE_GB: String(free), CLAUDEHUB_RAM_FLOOR: '10', CLAUDEHUB_JOB_MAX: '3', CLAUDEHUB_FAKE_GPUS: '[{"index":0,"free":20,"total":24}]' });
const args = (more) => ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...more];
const run = (free, more) => cp.spawnSync('powershell.exe', args(more), { env: env(free), encoding: 'utf8', timeout: 120000 });
const jobs = () => { try { return [].concat(JSON.parse(fs.readFileSync(path.join(D, 'jobs.json'), 'utf8').replace(/^\uFEFF/, '') || '[]')); } catch { return []; } };
const job = path.join(D, 'job.js'); fs.writeFileSync(job, 'console.log("ran")');
const hold = path.join(D, 'hold.js'); fs.writeFileSync(hold, `const f=require('fs');const t=setInterval(()=>{if(f.existsSync(${JSON.stringify(path.join(D, 'go'))}))clearInterval(t)},200)`);
let r = run(40, ['-Ram', '8', '-Wait', '0', '--', process.execPath, job]);
assert.ok(r.status === 0 && /ran/.test(r.stdout), r.stdout + r.stderr);
assert.strictEqual(jobs().length, 0, 'a finished job gives its room back');
r = run(15, ['-Ram', '8', '-Wait', '0', '--', process.execPath, job]);
assert.ok(r.status === 3 && /needs 8 GB of RAM/.test(r.stdout) && !/^ran/m.test(r.stdout), 'the floor is kept: ' + r.stdout);
// Nothing else running: after its wait one job starts although the floor cannot be kept, but never with next to nothing free.
const patient = (free) => cp.spawnSync('powershell.exe', args(['-Ram', '8', '-Wait', '0', '--', process.execPath, job]), { env: Object.assign(env(free), { CLAUDEHUB_JOB_PATIENCE: '0' }), encoding: 'utf8', timeout: 120000 });
assert.strictEqual(patient(5).status, 0, 'a lone job is not kept waiting for ever');
assert.strictEqual(patient(3).status, 3);
// Plenty of RAM, but the page file would fill its drive.
const drive = (gb) => cp.spawnSync('powershell.exe', args(['-Ram', '8', '-Wait', '0', '--', process.execPath, job]), { env: Object.assign(env(40), { CLAUDEHUB_FAKE_COMMIT_GB: gb }), encoding: 'utf8', timeout: 120000 });
r = drive('5'); assert.ok(r.status === 3 && /page file/.test(r.stdout), r.stdout + r.stderr);
assert.strictEqual(drive('9').status, 0);
r = run(40, ['-Ram', '8', '-Vram', '22', '-Wait', '0', '--', process.execPath, job]);
assert.ok(r.status === 3 && /VRAM/.test(r.stdout), r.stdout);
const first = cp.spawn('powershell.exe', args(['-Ram', '20', '-Wait', '1', '--', process.execPath, hold]), { env: env(40), stdio: 'ignore' });
for (let i = 0; i < 300 && !jobs().some((j) => j.running); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
r = run(40, ['-Ram', '15', '-Wait', '0', '--', process.execPath, job]);
assert.ok(r.status === 3 && /1 job\(s\) running/.test(r.stdout), 'what a running job asked for is kept for it: ' + r.stdout);
// While it waits it says so (the Unreal guard keeps its slot with this).
const tickFile = path.join(D, 'ticks.txt'), lib = path.join(__dirname, '..', 'unreal-tools', 'job-lib.ps1');
r = cp.spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', `. '${lib}'; $ok = Wait-JobRoom 'tick-test' 30 0 'Unreal headless T' 0.03 0 { Add-Content -Path '${tickFile}' -Value 1 }; "fits=$ok"`], { env: Object.assign(env(12), { CLAUDEHUB_JOB_POLL: '0.3' }), encoding: 'utf8', timeout: 60000 });
assert.ok(/fits=False/.test(r.stdout) && fs.readFileSync(tickFile, 'utf8').trim().split(/\r?\n/).length >= 2, 'ticks while waiting: ' + r.stdout + r.stderr);
// Two at most: a second ordinary job waits, Unreal does not.
const two = (more) => cp.spawnSync('powershell.exe', args([...more, '--', process.execPath, job]), { env: Object.assign(env(60), { CLAUDEHUB_JOB_MAX: '2' }), encoding: 'utf8', timeout: 120000 });
r = two(['-Ram', '1', '-Wait', '0']);
assert.ok(r.status === 3 && /1 at most/.test(r.stdout), 'one job beside Unreal: ' + r.stdout);
r = two(['-Ram', '1', '-Wait', '0', '-Name', 'Unreal headless X']);
assert.strictEqual(r.status, 0, 'Unreal is not held back by other jobs: ' + r.stdout);
fs.writeFileSync(path.join(D, 'go'), '');
first.on('exit', (code) => {
  assert.strictEqual(code, 0); r = run(40, ['-Ram', '15', '-Wait', '0', '--', process.execPath, job]);
  assert.strictEqual(r.status, 0, 'it runs after the first has ended: ' + r.stdout);
  console.log('JOBSLOT OK'); process.exit(0);
});
