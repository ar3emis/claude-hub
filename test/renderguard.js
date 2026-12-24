'use strict';
// A running render is never closed (2026-12-23: a 4K render was closed at frame 897, because Movie Render Queue writes no log
// line while it renders). Runs copies of the slot scripts in a folder of their own, against stand-ins for Unreal under another
// program name, so that neither the real queue nor a real Unreal is touched. Skipped where the scripts are not installed.
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process'), assert = require('assert');
const SRC = path.join(os.homedir(), '.claude', 'tools', 'workboard');
if (process.platform !== 'win32' || !fs.existsSync(path.join(SRC, 'slot-work.ps1'))) { console.log('renderguard: skipped (the Unreal slot scripts are not installed here)'); process.exit(0); }
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'rguard-')), ST = path.join(D, 'state'), kids = [];
fs.mkdirSync(ST);
const real = /UnrealEditor|ShaderCompileWorker|CrashReportClient|UnrealLightmass|UnrealBuildTool|\bffmpeg\b/g;
for (const f of ['slot-lib', 'slot-work', 'slot-watchdog', 'slot-admin']) {
  const t = fs.readFileSync(path.join(SRC, f + '.ps1'), 'utf8').replace(real, (m) => 'Rg' + m).replace(/-notmatch '\^Shader'/, "-notmatch '^RgShader'");
  fs.writeFileSync(path.join(D, f + '.ps1'), '\uFEFF' + t.replace(/^\uFEFF/, ''));
}
fs.writeFileSync(path.join(D, 'ue_save_quit.py'), "import sys, os\np = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'renders')\nsys.exit(3 if os.path.exists(p) and '--force' not in sys.argv else (0 if '--ask' in sys.argv else 2))\n");
const EXE = path.join(D, 'RgUnrealEditor.exe'); fs.copyFileSync(process.execPath, EXE);
const proj = path.join(D, 'Film', 'Film.uproject'), LOG = path.join(D, 'Film', 'Saved', 'Logs', 'Film.log');
fs.mkdirSync(path.dirname(LOG), { recursive: true }); fs.writeFileSync(proj, '{}');
const stamp = (min) => { const d = new Date(Date.now() - min * 60e3); return new Date(d - d.getTimezoneOffset() * 60e3).toISOString().slice(0, 19); };
const W = (f, o) => fs.writeFileSync(path.join(ST, f), JSON.stringify(o)), R = (f) => JSON.parse(fs.readFileSync(path.join(ST, f), 'utf8').replace(/^\uFEFF/, ''));
// writes: MB a second it writes; the stand-in ends by itself after 10 minutes at the latest
function start(writes) {
  const js = `const fs=require('fs');setTimeout(()=>process.exit(),600000);const b=Buffer.alloc(${Math.round(writes * 1048576) || 1});setInterval(()=>{if(${writes})try{fs.writeFileSync(${JSON.stringify(path.join(D, 'out.bin').replace(/\\/g, '/'))},b)}catch{}},1000)`;
  const k = cp.spawn(EXE, ['-', proj], { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }); k.stdin.end(js); kids.push(k); return k;
}
const ps = (f, ...a) => { const r = cp.spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(D, f), ...a], { encoding: 'utf8', windowsHide: true, timeout: 240e3 }); return (r.stdout || '') + (r.stderr || ''); };
const alive = (k) => { try { process.kill(k.pid, 0); return k.exitCode === null; } catch { return false; } };
// It has had Unreal for 133 minutes, a chat of another project waits, and its log has been quiet for 40 minutes.
function scene(k, extra = {}) {
  const me = { owner: 'film', mode: 'gui', sid: '', cpid: 0, since: stamp(133), seen: stamp(1), job: 0 };
  W('unreal-slot.json', { holder: { owner: 'film', project: proj.toLowerCase(), mode: 'gui', pid: k.pid, since: stamp(133), members: [me] }, queue: [{ owner: 'other', project: 'c:\\other.uproject', mode: 'gui', since: stamp(60), lastPoll: stamp(0) }], userHold: null, paused: false, ...extra });
  const len = fs.statSync(LOG).size;
  W('slot-watchdog.json', { at: stamp(1), actions: [], samples: { [k.pid]: [] }, logs: { [k.pid]: { off: len, last: stamp(40), seen: [] } }, work: { [k.pid]: { at: stamp(1), last: stamp(40), wr: 0, cpu: 0, render: false } } });
}
// The watchdog lets every Unreal run for 20 minutes first; the stand-ins are new.
{ const f = path.join(D, 'slot-watchdog.ps1'); const t = fs.readFileSync(f, 'utf8'); const n = t.replace(/\$ageMin -lt 20/g, '$ageMin -lt 0'); assert.notEqual(n, t); fs.writeFileSync(f, n); }
const row = () => { const u = R('slot-watchdog.json').unreal; return Array.isArray(u) ? u[0] : u; };
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  try {
    // 1. Writes 4 MB frames, log silent: works, stays open. This is the case of 18:19.
    fs.writeFileSync(LOG, 'LogInit: x\n'); let k = start(4); for (let i = 0; i < 60 && !fs.existsSync(path.join(D, 'out.bin')); i++) await nap(500); await nap(2500); // a busy computer starts it late
    scene(k); const o1 = ps('slot-watchdog.ps1');
    assert(alive(k), `a render that writes frames was closed (exit ${k.exitCode}, ${k.signalCode}): ` + o1 + fs.readFileSync(path.join(ST, 'slot-watchdog.json'), 'utf8').slice(0, 1500)); assert.equal(row().progress, true); assert.equal(row().logQuietMin, 0);
    // 2. Pause while it writes: it waits, nothing is closed; when the render has ended it is carried out by the watchdog.
    scene(k); const said = ps('slot-admin.ps1', 'pause', 'film');
    assert(/^rendering/m.test(said), said); assert(alive(k)); assert.equal(R('unreal-slot.json').holder.pauseAfter.owner, 'film');
    k.kill(); await nap(500); ps('slot-watchdog.ps1');
    let s = R('unreal-slot.json'); assert([].concat(s.pausedOwners).some((p) => p.owner === 'film'), 'the waiting pause was not carried out'); assert.notEqual((s.holder || {}).owner, 'film');
    // 3. Nothing written for a while, but a movie render is open in the log: one frame can take minutes.
    k = start(0); await nap(1500); scene(k); fs.appendFileSync(LOG, '[2026.12.23-12.00.00:000][  0]LogMovieRenderPipeline: MoviePipelineLinearExecutorBase starting 1 jobs.\n');
    const o3 = ps('slot-watchdog.ps1'); assert(alive(k), 'an open movie render was closed'); assert.equal(row().rendering, true, o3 + JSON.stringify(R('slot-watchdog.json')));
    // ... with -Force the user's pause closes it all the same.
    scene(k); fs.writeFileSync(path.join(D, 'renders'), ''); { const o = ps("slot-admin.ps1", "pause", "film"); assert(/^rendering/m.test(o), "open render paused: " + o); } assert(alive(k));
    ps('slot-admin.ps1', 'pause', 'film', '-Force'); await nap(500); assert(!alive(k), 'a forced pause left it open'); fs.unlinkSync(path.join(D, 'renders'));
    // 4. No log, no files, no render: that one is idle and still makes room for the others.
    k = start(0); await nap(1500); fs.writeFileSync(LOG, 'LogInit: x\n'); scene(k); ps('slot-watchdog.ps1'); await nap(500);
    assert(!alive(k), 'an idle Unreal was kept while others wait');
    // 5. A Hub restart: waiting chats that could not ask keep their place; long after one they do not.
    const q = [{ owner: 'other', project: 'c:\\other.uproject', mode: 'gui', since: stamp(90), lastPoll: stamp(25) }];
    const gone = { owner: 'film', mode: 'gui', sid: '', cpid: 999999, since: stamp(20), seen: stamp(5), job: 0 }, holder = () => ({ owner: 'film', project: proj.toLowerCase(), mode: 'gui', pid: 0, since: stamp(1), members: [gone] });
    W('unreal-slot.json', { holder: holder(), queue: q, userHold: null, paused: false }); W('hub-restart.json', { at: stamp(2) }); ps('slot-admin.ps1', 'state');
    s = R('unreal-slot.json'); assert.equal([].concat(s.queue).length, 1, 'a restart dropped a waiting chat'); assert.equal([].concat(s.holder.members).length, 1, 'a restart took a chat off its project');
    W('unreal-slot.json', { holder: holder(), queue: q, userHold: null, paused: false }); W('hub-restart.json', { at: stamp(40) }); ps('slot-admin.ps1', 'state');
    s = R('unreal-slot.json'); assert.equal([].concat(s.queue || []).filter(Boolean).length, 0);
    // 6. A priority chat that asks stands ahead of the others at once.
    W('unreal-slot.json', { holder: { ...holder(), pid: process.pid }, queue: ['a', 'b'].map((o) => ({ owner: o, project: 'c:\\' + o + '.uproject', mode: 'gui', since: stamp(9), lastPoll: stamp(0) })), userHold: null, paused: false });
    W('slot-priority.json', { items: [{ owner: 'first', sid: '' }] });
    fs.writeFileSync(path.join(D, 'ask.ps1'), ". (Join-Path $PSScriptRoot 'slot-lib.ps1')\nSlot-TryAcquire 'first' 'c:\\first.uproject' 'gui' @()\n"); const w = ps('ask.ps1');
    assert.deepEqual(R('unreal-slot.json').queue.map((x) => x.owner), ['first', 'a', 'b'], w);
    console.log('renderguard ok');
  } catch (e) { try { console.log(fs.readFileSync(path.join(ST, 'unreal-slot.log'), 'utf8').slice(-1500)); } catch {} console.error(e); process.exitCode = 1; }
  finally { for (const k of kids) try { k.kill(); } catch {} await nap(500); try { fs.rmSync(D, { recursive: true, force: true }); } catch {} }
})();
