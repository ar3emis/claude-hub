# Lean runs: what is switched off for one Unreal run of a project, to save memory, learned per project (2026-12-25).
# No project file is changed: it goes on the command line (-DisablePlugins=), which never touches a plugin the .uproject
# lists itself, and a plugin that another one needs is loaded all the same. Renders, cooks and games run complete.
$LeanDir = Join-Path $PSScriptRoot 'state\lean'
# Editor helpers only: they hold no asset types, so nothing in a project can depend on them.
$LeanBase = 'Fab', 'Bridge', 'PerforceSourceControl', 'SubversionSourceControl', 'PlasticSourceControl', 'GitSourceControl',
  'VisualStudioSourceCodeAccess', 'VisualStudioCodeSourceCodeAccess', 'RiderSourceCodeAccess', 'CLionSourceCodeAccess'
function Get-LeanFile($project) {
  $md5 = [Security.Cryptography.MD5]::Create()
  $h = [BitConverter]::ToString($md5.ComputeHash([Text.Encoding]::UTF8.GetBytes($project.ToLower()))).Replace('-', '').Substring(0, 8)
  Join-Path $LeanDir "$([IO.Path]::GetFileNameWithoutExtension($project))-$h.json"
}
function Read-Lean($project) {
  $l = @{ project = $project; off = @(); keep = @(); runs = @() }
  $f = Get-LeanFile $project
  if (Test-Path $f) { $j = Get-Content $f -Raw | ConvertFrom-Json; foreach ($k in 'off', 'keep', 'runs') { $l[$k] = @($j.$k | Where-Object { $_ }) } }
  $l
}
function Save-Lean($l) {
  New-Item -ItemType Directory -Force $LeanDir | Out-Null
  [IO.File]::WriteAllText((Get-LeanFile $l.project), (ConvertTo-Json $l -Depth 4), (New-Object Text.UTF8Encoding $false))
}
function Get-LeanOff($l) { @(@($LeanBase) + @($l.off) | Select-Object -Unique | Where-Object { $l.keep -notcontains $_ }) }
# The command line arguments a run gets. Nothing for work whose result must be complete, or when the caller chose itself.
function Get-LeanArgs($project, $extra) {
  $all = "$($extra -join ' ')"
  if ($all -match '(?i)DisablePlugins=|MoviePipeline|MovieSceneCapture|-run=(Cook|Package|DerivedDataCache|ResavePackages|FixupRedirects)|(^| )-game( |$)') { return @() }
  $off = @(Get-LeanOff (Read-Lean $project))
  if (-not $off.Count) { return @() }
  @("-DisablePlugins=$($off -join ',')")
}
function Get-LogText($project) {
  $f = Join-Path (Split-Path $project) "Saved\Logs\$([IO.Path]::GetFileNameWithoutExtension($project)).log"
  if (-not (Test-Path $f)) { return @() }
  $s = New-Object IO.StreamReader((New-Object IO.FileStream($f, 'Open', 'Read', 'ReadWrite')))
  try { $s.ReadToEnd() -split "`n" } finally { $s.Dispose() }
}
# A run that failed naming something that was off gets it back for good on this project.
function Add-LeanRun($project, $peakMb, $exit, $applied, $commitMb = 0) {
  $l = Read-Lean $project; $back = @()
  if ($exit -ne 0 -and $applied) {
    $errors = @(Get-LogText $project | Where-Object { $_ -match 'Error:|Fatal|missing|Unable to load' }) -join "`n"
    $back = @($l.off | Where-Object { $errors -match "\b$([regex]::Escape($_))\b" })
    if ($back.Count) { $l.off = @($l.off | Where-Object { $back -notcontains $_ }); $l.keep = @(@($l.keep) + $back | Select-Object -Unique) }
  }
  $l.runs = @(@($l.runs) + @{ at = (Get-Date).ToString('s'); peakMb = $peakMb; commitMb = $commitMb; exit = $exit; off = $(if ($applied) { @(Get-LeanOff $l).Count } else { 0 }) } | Select-Object -Last 20)
  Save-Lean $l
  if ($back.Count) { "LEAN: switched back on for this project, the failed run names it: $($back -join ', ')" }
}
function Show-Lean($project) {
  $l = Read-Lean $project
  "Off for runs of this project: $((Get-LeanOff $l) -join ', ')"
  if ($l.keep.Count) { "Kept on (needed here): $($l.keep -join ', ')" }
  $last = @($l.runs | Select-Object -Last 5)
  if ($last.Count) { "Peak memory of the last headless runs: $(($last | ForEach-Object { '{0:n1} GB ({1} off{2})' -f ($_.peakMb / 1024), $_.off, $(if ($_.exit -ne 0) { ', failed' }) }) -join ' | ')" }
  $on = @(Get-LogText $project | ForEach-Object { if ($_ -match 'Mounting (?:Engine|Project|External) plugin (\S+)') { $Matches[1] } } | Select-Object -Unique)
  if ($on.Count) { "Loaded in the last run ($($on.Count)): $($on -join ', ')" }
}
