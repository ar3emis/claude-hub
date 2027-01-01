'use strict';
// A chat keeps running while Claude Hub is killed and started again; nothing is lost, repeated or run twice.
// Real processes: a stand-in "hub" is started, ended by force in the middle of a turn, and started again on the same data.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert'), cp = require('child_process');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const phase = process.argv[2];
if (phase) { // ---- the stand-in hub
  const D = process.env.CLAUDEHUB_DATA;
  require('../src/engine/claude').run = async () => ({ out: '{}' });
  const store = require('../src/engine/store'), runner = require('../src/engine/runner'), hosted = require('../src/engine/hosted'); runner.liveInput = false; // the stand-in reads its input to the end; open input: test/live.js
  runner.scheduleUsage = () => {}; runner.syncHomeCopy = async () => {};
  // Looking for stray copies must come after the new turn is registered, or the turn itself is killed as one.
  runner.stopOutsideCopies = async (x) => { if (!runner.procs.has(x.id)) fs.writeFileSync(path.join(D, 'unregistered.txt'), x.id); return []; };
  assert.ok(hosted.install(), 'host installed'); runner.hosting = true;
  const fake = `let t='';process.stdin.on('data',d=>t+=d).on('end',()=>{const fs=require('fs');fs.appendFileSync(${JSON.stringify(path.join(D, 'runs.txt'))},t.trim()+'\\n');let i=0;const say=()=>{if(++i<=+process.argv[1]){console.log(JSON.stringify({type:'assistant',message:{role:'assistant',content:[{type:'text',text:'step '+i+' é✓'}]}}));setTimeout(say,500)}else console.log(JSON.stringify({type:'result',is_error:false,result:'done'}))};say()})`;
  runner.hostCmd = () => [process.execPath, ['-e', fake, process.env.STEPS]];
  const finished = async () => { while (runner.procs.size) await wait(100); await wait(800); store.save(true); process.exit(0); };
  if (phase === 'first') {
    store.state.accounts.push({ id: 'a', label: 'a', color: '#fff', configDir: path.join(D, 'acct'), enabled: true, signedIn: true, cooldownUntil: 0, usage: { five: { pct: 0 }, week: { pct: 0 }, scoped: {} } });
    const s = runner.createSession({ modelMode: 'sonnet', title: 't' }); s.titleManual = true; s.autoTitled = true; s.cwd = D;
    runner.send(s.id, 'LONG JOB'); setInterval(() => {}, 1000);
  } else {
    const back = runner.reattach(), again = runner.resumeInterrupted();
    fs.writeFileSync(path.join(D, 'back.json'), JSON.stringify({ back, again }));
    finished();
  }
} else (async () => {
  for (const [name, steps, down] of [['restart while working', 10, 1000], ['finished while the app was closed', 4, 5000]]) {
    const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-hosted-')); const env = Object.assign({}, process.env, { CLAUDEHUB_DATA: D, CLAUDEHUB_NO_WISP: '1', STEPS: String(steps) });
    const hub = (p) => cp.spawn(process.execPath, [__filename, p], { env, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
    const events = () => { const d = path.join(D, 'sessions'); const f = fs.readdirSync(d)[0]; return f ? fs.readFileSync(path.join(d, f), 'utf8').trim().split('\n').map((x) => JSON.parse(x)) : []; };
    const one = hub('first'); const t0 = Date.now();
    for (;;) { await wait(200); try { if (events().some((e) => e.k === 'text' && /step 2/.test(e.text))) break; } catch {} assert.ok(Date.now() - t0 < 300000, 'never started'); }
    // How far the chat was read is saved in the background (later.js). A normal quit writes it out; ended by force before that,
    // the last step would show twice, so wait until it is on disk.
    const saved = () => { const l = path.join(D, 'live'), d = path.join(l, fs.readdirSync(l)[0]); return JSON.parse(fs.readFileSync(path.join(d, 'state.json'), 'utf8')).offset === fs.statSync(path.join(d, 'out.jsonl')).size; };
    for (const t1 = Date.now(); ; await wait(20)) { try { if (saved()) break; } catch {} assert.ok(Date.now() - t1 < 30000, 'position never saved'); }
    process.kill(one.pid); // like the installer: the app only, not what it started
    await wait(down);
    const two = hub('second'); const code = await new Promise((r) => { const k = setTimeout(() => { two.kill(); r('timeout'); }, 180000); two.on('exit', (c) => { clearTimeout(k); r(c); }); });
    assert.strictEqual(code, 0, name + ': second hub ' + code);
    const ev = events(), texts = ev.filter((e) => e.k === 'text').map((e) => e.text);
    assert.deepStrictEqual(texts, Array.from({ length: steps }, (_, i) => `step ${i + 1} é✓`), name + ': every step once ' + JSON.stringify(texts));
    assert.strictEqual(ev.filter((e) => e.k === 'result').length, 1); assert.deepStrictEqual(ev.filter((e) => e.k === 'error' || /restarted/i.test(e.text || '')), []);
    assert.strictEqual(fs.readFileSync(path.join(D, 'runs.txt'), 'utf8').trim(), 'LONG JOB', name + ': ran once');
    assert.ok(!fs.existsSync(path.join(D, 'unregistered.txt')), 'new turn registered before the stray-copy check');
    const b = JSON.parse(fs.readFileSync(path.join(D, 'back.json'))); assert.strictEqual(b.back.length, 1); assert.deepStrictEqual(b.again, []);
    const st = JSON.parse(fs.readFileSync(path.join(D, 'state.json'))); assert.strictEqual(st.sessions[0].status, 'idle');
    await wait(1800); assert.deepStrictEqual(fs.readdirSync(path.join(D, 'live')), [], 'turn folder removed');
    console.log('  ' + name + ': ok');
  }
  console.log('HOSTED OK'); process.exit(0);
})().catch((e) => { console.error('FAIL', e.message); process.exit(1); });
