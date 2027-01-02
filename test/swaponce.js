'use strict';
// A version that is installed is not installed again: that restarted the Hub every 50 seconds. The build folder does not exist, so
// even without the check nothing here can close or change the real Hub.
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process'), assert = require('assert');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-swap-')), F = path.join(D, 'source.json');
const swap = (o) => { fs.writeFileSync(F, JSON.stringify({ build: path.join(D, 'none'), state: 'ready', ...o })); return cp.spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'hub.js'), 'swap'], { encoding: 'utf8', windowsHide: true, env: { ...process.env, CLAUDEHUB_DATA: D } }); };
const r = swap({ buildCommit: 'a', installedCommit: 'a' });
assert.equal(r.status, 0, r.stdout + r.stderr); assert(/already installed/.test(r.stdout)); assert.equal(JSON.parse(fs.readFileSync(F, 'utf8')).state, 'current');
// A running render does not hold a new build back: it goes on to install (here there is no build, so it says that).
const w = swap({ buildCommit: 'b', installedCommit: 'a' });
assert(/no build to install/.test(w.stdout + w.stderr), w.stdout + w.stderr);
console.log('swaponce ok');
