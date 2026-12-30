# One queue for everything heavy (2026-12-30): a job starts only when RAM (and VRAM) has room for it and a floor of RAM
# stays free. Jobs that do not fit wait in line and start one after another. Nothing running is ever stopped.
$script:JobDir = if ($env:CLAUDEHUB_JOBDIR) { $env:CLAUDEHUB_JOBDIR } else { Join-Path $PSScriptRoot 'jobs' }
# GB left free beside what runs: 10 on a PC of 48 GB or more (the user's rule), a tenth of the RAM on smaller ones.
$script:JobFloor = if ($env:CLAUDEHUB_RAM_FLOOR) { [double]$env:CLAUDEHUB_RAM_FLOOR }
  else { try { $gb = (Get-CimInstance Win32_OperatingSystem).TotalVisibleMemorySize / 1MB; if ($gb -ge 48) { 10.0 } else { [math]::Round($gb / 10, 1) } } catch { 4.0 } }
# Heavy jobs at once: the user wants as few as possible. One place is always left for Unreal (its queue lets one run at a
# time and passes the turn on when nothing starts), so other jobs may take one less.
$script:JobMax = if ($env:CLAUDEHUB_JOB_MAX) { [int]$env:CLAUDEHUB_JOB_MAX } else { 2 }
# With no other heavy job running, waiting frees nothing: after a short wait one may start when this much is free. The
# wait stays under the Unreal slot's 3 idle minutes, so the slot is not given away meanwhile.
$script:JobAlone = 4.0
$script:JobPatience = if ($env:CLAUDEHUB_JOB_PATIENCE) { [double]$env:CLAUDEHUB_JOB_PATIENCE } else { 2.0 }
function Get-JobFreeRam {
  if ($env:CLAUDEHUB_FAKE_FREE_GB) { return [double]$env:CLAUDEHUB_FAKE_FREE_GB }
  return [math]::Round((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1MB, 1)
}
# Memory Windows can still promise: what is left now, and what a page file it manages itself can grow by on its drive.
# 3 GB of the drive stay free: on 2026-12-30 one run took C: from 8 GB to 0.2, where every chat fails.
$script:JobDriveFloor = 3.0
function Get-JobCommit {
  if ($env:CLAUDEHUB_FAKE_COMMIT_GB) { return [double]$env:CLAUDEHUB_FAKE_COMMIT_GB }
  if ($env:CLAUDEHUB_FAKE_FREE_GB) { return 9999.0 }
  try {
    $left = (Get-CimInstance Win32_OperatingSystem).FreeVirtualMemory / 1MB; $grow = @()
    if ((Get-CimInstance Win32_ComputerSystem).AutomaticManagedPagefile) { $grow = @($env:SystemDrive[0]) }
    else { $grow = @(Get-CimInstance Win32_PageFileSetting | Where-Object { -not $_.MaximumSize } | ForEach-Object { $_.Name[0] }) }
    foreach ($d in $grow) { $left += [math]::Max(0, (New-Object IO.DriveInfo "$d").AvailableFreeSpace / 1GB - $script:JobDriveFloor) }
    return [math]::Round($left, 1)
  } catch { return 9999.0 }
}
function Get-JobCards {
  if ($env:CLAUDEHUB_FAKE_GPUS) { return @($env:CLAUDEHUB_FAKE_GPUS | ConvertFrom-Json | ForEach-Object { $_ }) }
  try {
    return @(& nvidia-smi --query-gpu=index,memory.free,memory.total --format=csv,noheader,nounits 2>$null | Where-Object { $_ -match ',' } | ForEach-Object {
      $f = $_ -split ','; [pscustomobject]@{ index = [int]$f[0]; free = [double]$f[1] / 1024; total = [double]$f[2] / 1024 } })
  } catch { return @() }
}
function Get-JobStart([int]$id) { try { $p = Get-Process -Id $id -ErrorAction Stop; if ($p.HasExited) { return '' }; return "$($p.StartTime.Ticks)" } catch { return '' } }
# What a running job's process tree holds now: only the rest of what it asked for is still to be kept free for it.
function Get-JobUsedRam([int]$root, $procs) {
  $sum = 0.0; $todo = @($root); $seen = @{}
  while ($todo.Count) {
    $id = $todo[0]; $todo = @($todo | Select-Object -Skip 1)
    if ($seen[$id]) { continue }; $seen[$id] = $true
    foreach ($p in $procs) { if ([int]$p.ProcessId -eq $id) { $sum += $p.PrivatePageCount / 1GB }; if ([int]$p.ParentProcessId -eq $id) { $todo += [int]$p.ProcessId } }
  }
  return $sum
}
# Runs $body with the list of jobs while no one else can change it; what it leaves in $script:Jobs is saved.
function Invoke-Jobs([scriptblock]$body) {
  if (-not (Test-Path $script:JobDir)) { New-Item -ItemType Directory -Force $script:JobDir | Out-Null }
  $lock = $null
  for ($i = 0; $i -lt 600 -and -not $lock; $i++) { try { $lock = [IO.File]::Open((Join-Path $script:JobDir 'lock'), 'OpenOrCreate', 'ReadWrite', 'None') } catch { Start-Sleep -Milliseconds 100 } }
  if (-not $lock) { throw 'the job list is locked' }
  try {
    $file = Join-Path $script:JobDir 'jobs.json'
    $list = @(); if (Test-Path $file) { try { $list = @((Get-Content -Raw $file | ConvertFrom-Json) | ForEach-Object { $_ } | Where-Object { $_ }) } catch {} }
    $script:Jobs = @($list | Where-Object { (Get-JobStart ([int]$_.pid)) -eq $_.start })  # an ended process gives its room back
    $r = & $body
    [IO.File]::WriteAllText($file, (ConvertTo-Json -InputObject @($script:Jobs) -Depth 4))
    return $r
  } finally { $lock.Close() }
}
function New-Job([string]$id, [int]$procId, [double]$ram, [double]$vram, [string]$name, [double]$commit = 0) {
  [pscustomobject]@{ id = $id; pid = $procId; start = (Get-JobStart $procId); ram = $ram; commit = [math]::Max($ram, $commit); vram = $vram; name = $name; running = $false; card = -1; since = (Get-Date).ToString('s') }
}
# '' = it may start now (and is marked running), else why it waits. First come, first served.
function Test-JobRoom([string]$id) {
  $me = @($script:Jobs | Where-Object { $_.id -eq $id })[0]
  $isUnreal = "$($me.name)" -like 'Unreal *'
  $line = @($script:Jobs | Where-Object { -not $_.running }); $first = @(@($line | Where-Object { "$($_.name)" -like 'Unreal *' }) + $line)[0]
  if ($first.id -ne $id) { return "$(@($script:Jobs | Where-Object { -not $_.running }).Count - 1) job(s) in line, '$($first.name)' is next" }
  $running = @($script:Jobs | Where-Object { $_.running })
  $others = @($running | Where-Object { "$($_.name)" -notlike 'Unreal *' }).Count
  if (-not $isUnreal -and $others -ge [math]::Max(1, $script:JobMax - 1)) { return "$others heavy job(s) running beside Unreal, $([math]::Max(1, $script:JobMax - 1)) at most" }
  $procs = @(); if ($running.Count -and -not $env:CLAUDEHUB_FAKE_FREE_GB) { $procs = @(Get-CimInstance Win32_Process) }
  # After 10 minutes a job has shown what it uses (that is already gone from the free RAM); children started through Git Bash are not found below it, so at most 4 GB more is kept for it.
  $kept = 0.0; foreach ($j in $running) { $rest = [math]::Max(0, $j.ram - (Get-JobUsedRam ([int]$j.pid) $procs)); if (((Get-Date) - [datetime]$j.since).TotalMinutes -ge 10) { $rest = [math]::Min(4, $rest) }; $kept += $rest }
  $room = (Get-JobFreeRam) - $kept - $script:JobFloor
  $alone = -not $running.Count -and (Get-JobFreeRam) -ge $script:JobAlone -and ((Get-Date) - [datetime]$me.since).TotalMinutes -ge $script:JobPatience
  if ($me.ram -gt $room -and -not $alone) { return ("needs {0} GB of RAM, {1:N1} GB can be used ({2} GB stays free, {3} job(s) running)" -f $me.ram, [math]::Max(0, $room), $script:JobFloor, $running.Count) }
  $promise = (Get-JobCommit) - $kept; $want = [math]::Max($me.ram, [double]$me.commit)
  if ($want -gt $promise) { return ("needs {0} GB of memory in all, Windows can give {1:N1} GB before the page file fills its drive" -f $want, [math]::Max(0, $promise)) }
  if ($me.vram -gt 0) {
    $cards = @(Get-JobCards)
    if ($cards.Count) {
      $best = $null; $most = -1.0
      foreach ($c in $cards) {
        # A job that just started has not filled its card yet, so what it asked for is counted for 3 minutes.
        $new = 0.0; foreach ($j in $running) { if ($j.card -eq $c.index -and ((Get-Date) - [datetime]$j.since).TotalMinutes -lt 3) { $new += $j.vram } }
        if (($c.free - $new) -gt $most) { $most = $c.free - $new; $best = $c }
      }
      if ($me.vram -gt $most) { return ("needs {0} GB of VRAM, the freest card has {1:N1} GB" -f $me.vram, [math]::Max(0, $most)) }
      $me.card = $best.index
    }
  }
  $me.running = $true; $me.since = (Get-Date).ToString('s')
  return ''
}
# Stands in line until there is room. $true = it may start (call Remove-Job2 when done); $false = not in time.
# $tick runs while it waits (every 10 s): the Unreal guard uses it to say that its chat is still there, waiting for memory.
function Wait-JobRoom([string]$id, [double]$ram, [double]$vram, [string]$name, [double]$minutes, [double]$commit = 0, [scriptblock]$tick = $null) {
  $deadline = (Get-Date).AddMinutes($minutes)
  Invoke-Jobs { $script:Jobs = @($script:Jobs) + @(New-Job $id $PID $ram $vram $name $commit) } | Out-Null
  while ($true) {
    $script:JobWhy = Invoke-Jobs { Test-JobRoom $id }
    if (-not $script:JobWhy) { return $true }
    if ((Get-Date) -ge $deadline) { Remove-JobEntry $id; return $false }
    if ($tick) { try { & $tick } catch {} }
    Start-Sleep -Seconds $(if ($env:CLAUDEHUB_JOB_POLL) { [double]$env:CLAUDEHUB_JOB_POLL } else { 10 })
  }
}
function Remove-JobEntry([string]$id) { Invoke-Jobs { $script:Jobs = @($script:Jobs | Where-Object { $_.id -ne $id }) } | Out-Null }
# The entry now stands for another process (an Unreal that was started once there was room).
function Move-JobEntry([string]$id, [int]$procId) { Invoke-Jobs { foreach ($j in $script:Jobs) { if ($j.id -eq $id) { $j.pid = $procId; $j.start = (Get-JobStart $procId) } } } | Out-Null }
