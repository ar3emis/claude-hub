'use strict';
// A run is sized from earlier runs of its own kind: one big job does not lock out the small ones. Unreal is never started.
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert'), cp = require('child_process');
if (process.platform !== 'win32') { console.log('RUNKIND skipped (Windows only)'); process.exit(0); }
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-kind-')), lib = path.join(__dirname, '..', 'unreal-tools', 'workboard', 'lean-lib.ps1');
const script = path.join(D, 't.ps1');
fs.writeFileSync(script, `$ErrorActionPreference = 'Stop'
. '${lib}'
$LeanDir = '${D}'; $p = 'X:\\None\\Game.uproject'; $out = [ordered]@{}
function Need($k) { $n = Get-RunNeed $p $k; "$($n.ram)/$($n.all)" }
$out.empty = Need 'film'
foreach ($i in 1..3) { Add-LeanRun $p 5120 0 $false 10240 | Out-Null }
Add-LeanRun $p 17408 0 $false 22528 | Out-Null
$out.nokind = Need ''; $out.unseen = Need 'film'
Add-LeanRun $p 6144 0 $false 11264 'film' | Out-Null
$out.film = Need 'film'
Add-LeanRun $p 17408 0 $false 22528 'assemble' | Out-Null
foreach ($i in 1..30) { Add-LeanRun $p 4096 0 $false 7168 'film' | Out-Null }
$out.assemble = Need 'assemble'; $out.filmLater = Need 'film'
$l = Read-Lean $p; $out.kept = @($l.runs).Count
foreach ($r in $l.runs) { if (-not $r.kind) { $r.at = '2020-01-01T00:00:00' } }; Save-Lean $l
$out.old = Need 'other'
$p = 'X:\\None\\Two.uproject'; Add-LeanRun $p 9545 0 $false 10824 'py:visit' | Out-Null; Add-LeanRun $p 16099 0 $false 28132 'py:visit' | Out-Null
$out.two = Need 'import'; $out.own = Need 'py:visit'
$p = 'X:\\None\\One.uproject'; Add-LeanRun $p 20000 0 $false 30000 'build' | Out-Null; $out.capped = Need 'import'
$env:UE_RUN_KIND = ''; $out.k1 = Get-RunKind @('/Game/M', '-game', '-x'); $out.k2 = Get-RunKind @('-ExecCmds=py F:/a/Skin_In.py A'); $out.k3 = Get-RunKind @('-run=Cook'); $out.k4 = Get-RunKind @('-x')
$env:UE_RUN_KIND = 'Film'; $out.k5 = Get-RunKind @('-game')
ConvertTo-Json $out -Compress
`);
const r = cp.spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], { encoding: 'utf8', timeout: 120000 });
assert.strictEqual(r.status, 0, r.stdout + r.stderr);
assert.deepStrictEqual(JSON.parse(r.stdout), {
  empty: '8/0', nokind: '18/23', unseen: '18/23', film: '7/12', assemble: '18/23', filmLater: '5/8', kept: 15, old: '8/8', two: '10.3/11.6', own: '16.7/28.5', capped: '12/16',
  k1: '-game', k2: 'py:skin_in', k3: 'run:cook', k4: '', k5: 'film' });
console.log('RUNKIND OK'); process.exit(0);
