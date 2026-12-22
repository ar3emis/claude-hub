'use strict';
// Runs one Claude turn apart from Claude Hub, so the app can be closed, updated and started again while the chat goes on.
// Started detached with a folder: spec.json (program, arguments, folder), in.txt (the message, appears a moment later).
// Claude writes straight into out.jsonl / err.txt; exit.json is written when it ends. "beat" shows this host is alive.
// No dependencies: it runs as a copy outside the app files, which an update replaces.
const fs = require('fs'), path = require('path'), cp = require('child_process');
const dir = process.argv[2]; const f = (n) => path.join(dir, n);
const beat = () => { try { fs.writeFileSync(f('beat'), String(Date.now())); } catch {} };
beat(); setInterval(beat, 3000);
let ended = false;
function done(code, why) {
  if (ended) return; ended = true;
  try { if (why) fs.appendFileSync(f('err.txt'), why + '\n'); fs.writeFileSync(f('exit.tmp'), JSON.stringify({ code })); fs.renameSync(f('exit.tmp'), f('exit.json')); } catch {}
  process.exit(0);
}
let spec; try { spec = JSON.parse(fs.readFileSync(f('spec.json'), 'utf8')); } catch (e) { done(-1, 'turn host: ' + e.message); }
const t0 = Date.now();
const wait = setInterval(() => {
  if (!fs.existsSync(f('in.txt'))) { if (Date.now() - t0 > 60000) done(-1, 'turn host: no message arrived'); return; }
  clearInterval(wait);
  try {
    const env = Object.assign({}, process.env); delete env.ELECTRON_RUN_AS_NODE;
    const stdio = [fs.openSync(f('in.txt'), 'r'), fs.openSync(f('out.jsonl'), 'a'), fs.openSync(f('err.txt'), 'a')];
    const p = cp.spawn(spec.exe, spec.args, { cwd: spec.cwd, env, windowsHide: true, stdio });
    p.on('error', (e) => done(-1, String(e.message || e)));
    p.on('exit', (code) => done(code == null ? -1 : code));
  } catch (e) { done(-1, 'turn host: ' + e.message); }
}, 30);
