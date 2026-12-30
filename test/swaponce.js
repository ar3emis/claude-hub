'use strict';
// A version that is installed is not installed again: that restarted the Hub every 50 seconds. The build folder does not exist, so
// even without the check nothing here can close or change the real Hub.
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-swap-')), F = path.join(D, 'source.json');
const J = path.join(D, 'jobs'); fs.mkdirSync(J);
const swap = (o) => { fs.writeFileSync(F, JSON.stringify({ build: path.join(D, 'none'), state: 'ready', ...o })); return cp.spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'hub.js'), 'swap'], { encoding: 'utf8', windowsHide: true, env: { ...process.env, CLAUDEHUB_DATA: D, CLAUDEHUB_JOBDIR: J } }); };
const r = swap({ buildCommit: 'a', installedCommit: 'a' });
assert.equal(r.status, 0, r.stdout + r.stderr); assert(/already installed/.test(r.stdout)); assert.equal(JSON.parse(fs.readFileSync(F, 'utf8')).state, 'current');
// A new build is not put in place while a heavy job (Unreal, a render) runs: it stays ready for later.
fs.writeFileSync(path.join(J, 'jobs.json'), '\uFEFF' + JSON.stringify([{ pid: process.pid, running: true, name: 'a render' }, { pid: process.pid, running: false, name: 'waiting' }]));
const w = swap({ buildCommit: 'b', installedCommit: 'a' });
assert.equal(w.status, 0, w.stdout + w.stderr); assert(/heavy jobs are running/.test(w.stdout), w.stdout); assert.equal(JSON.parse(fs.readFileSync(F, 'utf8')).state, 'ready');
console.log('swaponce ok');
