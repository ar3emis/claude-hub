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
// Open input: the first message, then whatever Claude Hub adds to more.jsonl. It is closed when the answer is there, every
// added message has been read and no background work is left (at most 10 minutes later); "closed" tells the Hub that
// nothing more goes in. Closing while a message was unread left a working turn that took no further messages (2026-12-25).
function feed(p) {
  p.stdin.on('error', () => {}); p.stdin.write(fs.readFileSync(f('in.txt')));
  let inAt = 0, outAt = 0, rest = '', bg = 0, restAt = 0;
  const owed = new Set(); // added messages Claude has not repeated back yet
  const sent = (text) => { for (const l of text.split('\n')) { let m; try { m = JSON.parse(l); } catch { continue; }
    if (m.type === 'user' && m.uuid) owed.add(m.uuid); else if (m.request && m.request.subtype === 'cancel_async_message') owed.delete(m.request.message_uuid); } };
  const tail = (name, at) => { let fd; try { fd = fs.openSync(f(name), 'r'); } catch { return null; } try { const n = Math.min(fs.fstatSync(fd).size - at, 4 << 20); if (n <= 0) return null; const b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, at); return b; } finally { fs.closeSync(fd); } };
  const t = setInterval(() => {
    try {
      let b = tail('more.jsonl', inAt); if (b) { const i = b.lastIndexOf(10); if (i >= 0) { p.stdin.write(b.subarray(0, i + 1)); sent(b.toString('utf8', 0, i + 1)); inAt += i + 1; } }
      while ((b = tail('out.jsonl', outAt))) {
        outAt += b.length; const ls = (rest + b.toString('latin1')).split('\n'); rest = ls.pop();
        for (const l of ls) {
          if (!/"type":"(result|assistant|system)"/.test(l.slice(0, 40)) && !l.includes('"type":"result"') && !l.includes('"isReplay":true')) continue;
          let m; try { m = JSON.parse(l); } catch { continue; }
          if (m.type === 'result') restAt = Date.now(); else if (m.type === 'assistant' || m.subtype === 'init') restAt = 0; else if (m.isReplay) owed.delete(m.uuid); else if (m.subtype === 'background_tasks_changed') bg = (m.tasks || []).length;
        }
      }
      if (restAt && ((!bg && !owed.size) || Date.now() - restAt > 600e3)) { clearInterval(t); fs.writeFileSync(f('closed'), ''); p.stdin.end(); }
    } catch {}
  }, 200);
}
const t0 = Date.now();
const wait = setInterval(() => {
  if (!fs.existsSync(f('in.txt'))) { if (Date.now() - t0 > 60000) done(-1, 'turn host: no message arrived'); return; }
  clearInterval(wait);
  try {
    const env = Object.assign({}, process.env); delete env.ELECTRON_RUN_AS_NODE;
    const stdio = [spec.live ? 'pipe' : fs.openSync(f('in.txt'), 'r'), fs.openSync(f('out.jsonl'), 'a'), fs.openSync(f('err.txt'), 'a')];
    const p = cp.spawn(spec.exe, spec.args, { cwd: spec.cwd, env, windowsHide: true, stdio });
    p.on('error', (e) => done(-1, String(e.message || e)));
    if (spec.live) feed(p);
    p.on('exit', (code) => done(code == null ? -1 : code));
  } catch (e) { done(-1, 'turn host: ' + e.message); }
}, 30);
