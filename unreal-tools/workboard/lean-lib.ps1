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
# What kind of run this is: UE_RUN_KIND when the caller says it, else read from the command (its script, -game, -run=).
function Get-RunKind($extra) {
  $k = "$env:UE_RUN_KIND".Trim().ToLower() -replace '[^\w.-]', ''
  if ($k) { return $k }
  $all = "$($extra -join ' ')"
  if ($all -match '(?i)([\w.-]+)\.py\b') { return "py:$($Matches[1])".ToLower() }
  if ($all -match '(?i)(^| )-game( |$)') { return '-game' }
  if ($all -match '(?i)-run=(\w+)') { return "run:$($Matches[1])".ToLower() }
  ''
}
# How much a run of this kind needs, in GB (ram; all = with what the page file backs, 0 = not known), from earlier runs of
# the same kind. One size for every run of a project locked it out for good (2026-12-30): its biggest job did not fit any
# more, so nothing ran, and that job never left the list. A kind not seen yet goes by the last day's runs without a kind,
# then by the middle of what is on record: the lower middle and never more than 12 GB of RAM and 16 GB in all, because it is
# a guess. (2027-01-02: with two runs on record the guess was the bigger one, a character build, and a first import
# could not start, so it never got a size of its own.)
function Get-RunNeed($project, $kind) {
  $runs = @((Read-Lean $project).runs); $middle = $false
  $use = @(if ($kind) { $runs | Where-Object { $_.kind -eq $kind } })
  if (-not $use.Count) { $use = @($runs | Where-Object { -not $_.kind -and ((Get-Date) - [datetime]$_.at).TotalHours -lt 24 }) }
  if (-not $use.Count) { $use = $runs; $middle = $true }
  $pick = { param($name, $none, $most)
    $v = @($use | ForEach-Object { $_.$name } | Where-Object { $_ } | Sort-Object)
    if (-not $v.Count) { return $none }
    $mb = if ($middle) { $v[[math]::Floor(($v.Count - 1) / 2)] } else { $v[-1] }
    $gb = [math]::Round($mb / 1024 + 1, 1)
    if ($middle) { [math]::Min([double]$most, [math]::Max(8.0, [double]$gb)) } else { $gb }
  }
  @{ ram = (& $pick 'peakMb' 8 12); all = (& $pick 'commitMb' 0 16); guess = $middle }
}
# A run that failed naming something that was off gets it back for good on this project.
function Add-LeanRun($project, $peakMb, $exit, $applied, $commitMb = 0, $kind = '') {
  $l = Read-Lean $project; $back = @()
  if ($exit -ne 0 -and $applied) {
    $errors = @(Get-LogText $project | Where-Object { $_ -match 'Error:|Fatal|missing|Unable to load' }) -join "`n"
    $back = @($l.off | Where-Object { $errors -match "\b$([regex]::Escape($_))\b" })
    if ($back.Count) { $l.off = @($l.off | Where-Object { $back -notcontains $_ }); $l.keep = @(@($l.keep) + $back | Select-Object -Unique) }
  }
  $new = @{ at = (Get-Date).ToString('s'); peakMb = $peakMb; commitMb = $commitMb; exit = $exit; off = $(if ($applied) { @(Get-LeanOff $l).Count } else { 0 }) }
  if ($kind) { $new.kind = $kind }
  # The last ten of every kind: many small runs do not push out what a rare big one needs.
  # (Counted from the newest back, keeping the order: sorting by time mixed up runs of the same second.)
  $all = @(@($l.runs) + $new); $seen = @{}; $keep = @()
  for ($i = $all.Count - 1; $i -ge 0; $i--) { $k = "$($all[$i].kind)"; $seen[$k] = 1 + $seen[$k]; if ($seen[$k] -le $(if ($k) { 10 } else { 20 })) { $keep = @($all[$i]) + $keep } }
  $l.runs = @($keep | Select-Object -Last 100)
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
