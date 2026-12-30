'use strict';
// A slot lock that stays busy is tried again: the waiting chat does not lapse. Runs the shipped PowerShell on a copy.
if (process.platform !== 'win32') { console.log('slotlock skipped'); process.exit(0); }
const os = require('os'), path = require('path'), fs = require('fs'), assert = require('assert'), cp = require('child_process');
const D = fs.mkdtempSync(path.join(os.tmpdir(), 'hub-slotlock-'));
fs.cpSync(path.join(__dirname, '..', 'unreal-tools', 'workboard'), D, { recursive: true });
const script = (name, text) => { const f = path.join(D, name); fs.writeFileSync(f, text); return ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', f]; };
const env = Object.assign({}, process.env, { SLOT_DRYRUN: '1', SLOT_LOCK_MS: '2000' });
const flag = path.join(D, 'held');
const holder = cp.spawn('powershell', script('hold.ps1', `$m = New-Object Threading.Mutex($false, 'Global\\ClaudeUnrealSlotTest'); [void]$m.WaitOne(); Set-Content -Path '${flag}' 1; Start-Sleep 7; $m.ReleaseMutex()`), { env, windowsHide: true });
(async () => {
  for (let i = 0; !fs.existsSync(flag); i++) { assert.ok(i < 600, 'holder never started'); await new Promise((r) => setTimeout(r, 100)); }
  const out = cp.execFileSync('powershell', script('take.ps1', `. (Join-Path $PSScriptRoot 'slot-lib.ps1'); Invoke-Slot { param($s) 'got it' }`), { env, windowsHide: true, encoding: 'utf8', timeout: 120000 });
  assert.match(out, /got it/);
  console.log('slotlock ok'); holder.kill(); process.exit(0);
})().catch((e) => { console.error(e.message); holder.kill(); process.exit(1); });
